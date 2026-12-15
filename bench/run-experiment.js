// Runs the experiments of the execution plan (E1-E6) against a running coordinator and appends one
// CSV row per run to results/experiments.csv. Devices must already be connected.
//
//   node bench/run-experiment.js --preset E2 --reps 5          (plan: 5 reps after 1 warm-up run)
//   node bench/run-experiment.js --preset E4 --job small --url http://192.168.1.10:8080
//   node bench/run-experiment.js --preset all --reps 3
//
// --job default   Mandelbrot 2048x2048, maxIter 20000 (the evaluation job, ~37 s serial on a laptop)
// --job small     Mandelbrot 512x512, maxIter 5000 (quick rehearsal)
// --job pi        Monte Carlo pi, 2048 blocks x 200000 samples
// T1 comes from results/reference-*.json on the coordinator; `npm run reference -- --job <name>`
// creates it. Without it speed-ups are left empty.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, RESULTS_DIR } from './reference.js';
import { JOBS } from './jobs.js';

export { JOBS };

const FAULT = { atFraction: 0.5, devices: 1, rejoinAfterMs: 1000, sitOut: true };
const BASE = { policy: 'dynamic', chunk: 16, prefetch: 2, threadsPerDevice: 0, maxDevices: 0, speculative: true };

/** Each preset expands to a list of runs: {name, sched, fault?}. `ctx` describes the connected devices. */
export const PRESETS = {
  // E1: threads on one device (the first one that joined)
  E1: ctx => [1, 2, 4, 8, 16].filter(t => t <= Math.max(...ctx.cores.slice(0, 1)))
    .map(t => ({ name: `threads=${t}`, sched: { ...BASE, maxDevices: 1, threadsPerDevice: t } })),
  // E2: number of devices, all threads each
  E2: ctx => Array.from({ length: ctx.devices }, (_, i) => ({ name: `devices=${i + 1}`, sched: { ...BASE, maxDevices: i + 1 } })),
  // E3: static equal split vs dynamic pull scheduling, all devices
  E3: () => [{ name: 'static', sched: { ...BASE, policy: 'static', speculative: false } },
             { name: 'dynamic', sched: { ...BASE } }],
  // E4: task granularity
  E4: () => [1, 4, 16, 64].map(c => ({ name: `chunk=${c}`, sched: { ...BASE, chunk: c } }))
    .concat([{ name: 'guided', sched: { ...BASE, policy: 'guided', chunk: 4, maxChunk: 256 } },
             { name: 'weighted', sched: { ...BASE, policy: 'weighted', chunk: 4, maxChunk: 256 } }]),
  // E5: prefetch depth (hides network latency)
  E5: () => [0, 1, 2, 4].map(p => ({ name: `prefetch=${p}`, sched: { ...BASE, prefetch: p } })),
  // E6: one device removed at 50% progress. It reconnects after 1 s but sits out the rest of the job,
  // so the run measures recovery with one device fewer, and the next run has every device again.
  E6: ctx => [{ name: 'no fault', sched: { ...BASE } },
              { name: 'no fault, speculation off', sched: { ...BASE, speculative: false } },
              { name: 'fault, speculation on', sched: { ...BASE }, fault: FAULT },
              { name: 'fault, speculation off', sched: { ...BASE, speculative: false }, fault: FAULT }]
    .concat(ctx.devices >= 3 ? [{ name: 'two faults', sched: { ...BASE }, fault: { ...FAULT, devices: 2 } }] : []),
};

const COLUMNS = ['experiment', 'run', 'rep', 'seq', 'job', 'policy', 'chunk', 'prefetch', 'threads_per_device',
  'max_devices', 'speculative', 'fault', 'devices', 'threads', 'makespan_s', 't1_s', 'speedup', 'efficiency_threads',
  's_ideal', 'capacity_efficiency', 'karp_flatt', 'reassigned', 'timeouts', 'speculative_copies', 'duplicates',
  'devices_lost', 'mb_in', 'utilisation', 'idle_thread_s', 'duplicates_checked', 'duplicate_mismatches', 'hash_match', 'timeline_file', 'finished_at'];

export function karpFlatt(speedup, p) {
  if (!speedup || p <= 1) return null;
  return (1 / speedup - 1 / p) / (1 - 1 / p);
}

export function csvRow(experiment, run, rep, jobName, s) {
  const p = s.threadsAtStart;
  const v = {
    experiment, run: run.name, rep, seq: s.seq, job: jobName, policy: s.sched.policy, chunk: s.sched.chunk,
    prefetch: s.sched.prefetch, threads_per_device: s.sched.threadsPerDevice, max_devices: s.sched.maxDevices,
    speculative: s.sched.speculative, fault: run.fault ? `at ${run.fault.atFraction}` : '', devices: s.devicesAtStart,
    threads: p, makespan_s: s.makespanMs / 1000, t1_s: s.reference ? s.reference.t1Ms / 1000 : '',
    speedup: s.speedup ?? '', efficiency_threads: s.speedup && p ? s.speedup / p : '',
    s_ideal: s.sIdeal ?? '', capacity_efficiency: s.capacityEfficiency ?? '', karp_flatt: karpFlatt(s.speedup, p) ?? '',
    reassigned: s.stats.reassigned, timeouts: s.stats.timeouts, speculative_copies: s.stats.speculative,
    duplicates: s.stats.duplicates, devices_lost: s.stats.devicesLost, mb_in: s.bytesIn / 1048576,
    utilisation: s.utilisation ?? '', idle_thread_s: s.devices.reduce((a, d) => a + (d.idleMs || 0), 0) / 1000,
    duplicates_checked: s.duplicatesChecked, duplicate_mismatches: s.duplicateMismatches,
    hash_match: s.hashMatch ?? '', timeline_file: s.timelineFile ?? '', finished_at: new Date().toISOString(),
  };
  return COLUMNS.map(k => {
    const x = v[k];
    const str = typeof x === 'number' ? (Number.isInteger(x) ? String(x) : x.toPrecision(6)) : String(x);
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  }).join(',');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function runOne(url, get, body, token) {
  const r = await fetch(url + '/api/job', { method: 'POST', headers: { 'content-type': 'application/json', 'x-grid-token': token || '' },
                                            body: JSON.stringify(body) });
  const started = await r.json();
  if (!r.ok) throw new Error(`could not start ${body.label}: ${started.error}`);
  let s;
  do { await sleep(250); s = await get(`/api/job/${started.seq}`); } while (!s.finished);
  return s;
}

export async function runExperiments({ url, preset, reps = 1, jobName = 'default', cooldownMs = 2000, warmup = 1, token = '',
                                        csv = join(RESULTS_DIR, 'experiments.csv'), log = console.log }) {
  const get = async path => (await fetch(url + path)).json();
  const state = await get('/api/state');
  const devices = state.devices.filter(d => d.calibration);
  if (devices.length === 0) throw new Error('no calibrated devices are connected');
  const ctx = { devices: devices.length, cores: devices.map(d => d.cores) };
  const names = preset === 'all' ? Object.keys(PRESETS) : preset.split(',');
  if (!existsSync(csv)) { mkdirSync(join(csv, '..'), { recursive: true }); writeFileSync(csv, COLUMNS.join(',') + '\n'); }
  const rows = [];
  // one discarded run first: JIT warm-up on every device, phones' CPUs ramped up
  for (let w = 0; w < warmup; w++) {
    const first = PRESETS[names[0]]?.(ctx)?.[0];
    if (!first) break;
    log(`warm-up run (not recorded)…`);
    await runOne(url, get, { job: JOBS[jobName], sched: first.sched, label: 'warm-up' }, token);
    await sleep(cooldownMs);
  }
  for (const name of names) {
    if (!PRESETS[name]) throw new Error(`unknown preset ${name} (have ${Object.keys(PRESETS).join(', ')})`);
    const runs = PRESETS[name](ctx);
    for (let rep = 1; rep <= reps; rep++) {
      for (const run of runs) {
        const body = { job: JOBS[jobName], sched: run.sched, fault: run.fault, label: `${name} ${run.name} #${rep}` };
        const s = await runOne(url, get, body, token);
        const row = csvRow(name, run, rep, jobName, s);
        appendFileSync(csv, row + '\n');
        rows.push(s);
        log(`${body.label.padEnd(34)} ${(s.makespanMs / 1000).toFixed(2).padStart(8)} s` +
            `  S=${s.speedup ? s.speedup.toFixed(2) : '–'}  S/Sideal=${s.capacityEfficiency ? s.capacityEfficiency.toFixed(2) : '–'}` +
            `  ${s.hashMatch === false ? 'HASH MISMATCH' : s.hashMatch ? 'hash ok' : ''}`);
        if (s.hashMatch === false) throw new Error('result does not match the serial reference');
        await sleep(cooldownMs);
        // make sure the removed device is back before the next run
        if (run.fault) await waitForDevices(get, ctx.devices, log);
      }
    }
  }
  return rows;
}

async function waitForDevices(get, n, log) {
  for (let i = 0; i < 120; i++) {
    const st = await get('/api/state');
    if (st.devices.filter(d => d.calibration).length >= n) return;
    if (i === 5) log(`  waiting for ${n} devices to be connected again (reload the removed device's page if it stays out)…`);
    await sleep(1000);
  }
  throw new Error('removed device did not come back');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = parseArgs(process.argv.slice(2));
  if (!a.preset) {
    console.log('usage: node bench/run-experiment.js --preset E1|E2|E3|E4|E5|E6|all [--reps 5] [--warmup 1]\n' +
                '         [--job default|small|tiny|pi] [--url http://localhost:8080] [--token T] [--cooldown 2000]');
    process.exit(1);
  }
  const jobName = a.job || 'default';
  if (!JOBS[jobName]) throw new Error(`unknown job ${jobName}`);
  await runExperiments({ url: (a.url || 'http://localhost:8080').replace(/\/$/, ''), preset: a.preset,
                         reps: Number(a.reps || 1), jobName, cooldownMs: Number(a.cooldown ?? 2000),
                         warmup: Number(a.warmup ?? 1), token: typeof a.token === 'string' ? a.token : '' });
}
