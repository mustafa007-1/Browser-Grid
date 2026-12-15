// End-to-end in Node: real coordinator (HTTP + WebSocket), simulated devices running the same
// DeviceClient as the browser, and faults. Every run must produce the serial result bit for bit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, Coordinator } from '../coordinator/server.js';
import { loadCheckpoint } from '../coordinator/checkpoint.js';
import { makeJob, Aggregator } from '../coordinator/job.js';
import { computeUnits, totalUnits } from '../shared/kernels.js';
import { startSimDevice } from '../bench/sim-devices.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const JOB = { kind: 'mandelbrot', width: 384, height: 384, maxIter: 2500 };

function serialHash(spec) {
  const job = makeJob(spec);
  const agg = new Aggregator(job);
  agg.place(0, totalUnits(job), computeUnits(job, 0, totalUnits(job)).pixels);
  return agg.hash();
}
const EXPECTED = serialHash(JOB);

async function grid(t, { devices = 3, slowdown = 3, checkpointEveryMs = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bg-'));
  const coordinator = new Coordinator({ resultsDir: dir, checkpointDir: join(dir, 'ck'), checkpointEveryMs, log: () => {} });
  const srv = await createServer({ port: 0, host: '127.0.0.1', coordinator });
  const url = `ws://127.0.0.1:${srv.port}/ws/worker`;
  const devs = Array.from({ length: devices }, (_, i) => startSimDevice({ url, name: `sim${i}`, slowdown }));
  t.after(async () => { devs.forEach(d => d.stop()); await srv.close(); rmSync(dir, { recursive: true, force: true }); });
  await waitFor(() => coordinator.sched.devices.size === devices && [...coordinator.sched.devices.values()].every(d => d.calibration));
  return { coordinator, srv, url, devs, dir };
}

async function waitFor(cond, timeoutMs = 30000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error('timed out waiting');
    await sleep(20);
  }
}
const fraction = c => c.sched.progress().fraction;

test('three devices, dynamic policy: result matches the serial run', async t => {
  const { coordinator } = await grid(t);
  coordinator.startJob({ job: JOB, sched: { chunk: 8 } });
  await waitFor(() => coordinator.current.finished);
  const s = coordinator.summary(coordinator.current);
  assert.equal(s.hash, EXPECTED);
  assert.equal(s.devices.filter(d => d.unitsDone > 0).length, 3);
  assert.ok(s.sIdeal > 0);
});

for (const policy of ['static', 'guided']) {
  test(`${policy} policy also produces the serial result`, async t => {
    const { coordinator } = await grid(t, { devices: 2 });
    coordinator.startJob({ job: JOB, sched: { policy, chunk: 8 } });
    await waitFor(() => coordinator.current.finished);
    assert.equal(coordinator.current.hash, EXPECTED);
  });
}

test('a device that closes its tab mid-job: work is reassigned, result unchanged', async t => {
  const { coordinator, devs } = await grid(t);
  coordinator.startJob({ job: JOB, sched: { chunk: 8, speculative: false } });
  await waitFor(() => fraction(coordinator) >= 0.3);
  devs[0].stop();
  await waitFor(() => coordinator.current.finished);
  const s = coordinator.summary(coordinator.current);
  assert.equal(s.hash, EXPECTED);
  assert.ok(s.stats.reassigned > 0, 'tasks held by the departed device were reassigned');
});

test('a suspended device (no heartbeats) is declared lost and its tasks finish elsewhere', async t => {
  const { coordinator, devs } = await grid(t);
  coordinator.startJob({ job: JOB, sched: { chunk: 8, lostAfterMs: 1500, speculative: false } });
  await waitFor(() => fraction(coordinator) >= 0.3);
  devs[1].suspend();
  await waitFor(() => coordinator.current.finished);
  const s = coordinator.summary(coordinator.current);
  assert.equal(s.hash, EXPECTED);
  assert.equal(s.stats.devicesLost, 1);
});

for (const sitOut of [false, true]) {
  test(`fault injection at 50%, device rejoins ${sitOut ? 'but sits out the job' : 'and helps again'}`, async t => {
    const { coordinator } = await grid(t, { slowdown: 6 });
    coordinator.startJob({ job: JOB, sched: { chunk: 8 }, fault: { atFraction: 0.5, devices: 1, rejoinAfterMs: 100, sitOut } });
    await waitFor(() => coordinator.current.fault.fired);
    const victim = coordinator.current.fault.removedIds[0];
    await waitFor(() => coordinator.sched.devices.has(victim) || coordinator.current.finished);
    await waitFor(() => coordinator.current.finished);
    const s = coordinator.summary(coordinator.current);
    assert.equal(s.hash, EXPECTED);
    assert.equal(s.fault.victims.length, 1);
    assert.ok(s.devices.some(d => d.active === false && d.reason === 'injected'));
    await waitFor(() => coordinator.sched.devices.has(victim));     // it reconnected
    if (sitOut) assert.equal(coordinator.sched.devices.get(victim)?.unitsDone ?? 0, 0, 'rejoined device got no work');
  });
}

test('coordinator crash: a new coordinator resumes from the checkpoint', async t => {
  const first = await grid(t, { checkpointEveryMs: 100, slowdown: 15 });
  first.coordinator.startJob({ job: JOB, sched: { chunk: 8 }, label: 'crash test' });
  await waitFor(() => fraction(first.coordinator) >= 0.3);
  // wait for a checkpoint that already holds some work, then "crash" before the job ends
  let ck = null;
  await waitFor(() => (ck = loadCheckpoint(join(first.dir, 'ck'))) && ck.doneRanges.length > 0);
  assert.equal(first.coordinator.current.finished, false, 'job still running at the crash');
  first.devs.forEach(d => d.stop());
  await first.srv.close();
  const doneUnits = ck.doneRanges.reduce((a, r) => a + r[1], 0);
  assert.ok(doneUnits > 0 && doneUnits < JOB.height);

  const coordinator = new Coordinator({ resultsDir: first.dir, checkpointDir: join(first.dir, 'ck2'), checkpointEveryMs: 0, log: () => {} });
  const srv = await createServer({ port: 0, host: '127.0.0.1', coordinator });
  const url = `ws://127.0.0.1:${srv.port}/ws/worker`;
  const devs = [0, 1].map(i => startSimDevice({ url, name: `late${i}` }));
  t.after(async () => { devs.forEach(d => d.stop()); await srv.close(); });
  await waitFor(() => coordinator.sched.devices.size === 2);
  const s0 = coordinator.startJob({ job: ck.job, sched: ck.cfg, label: ck.label }, ck);
  assert.equal(s0.resumed, true);
  await waitFor(() => coordinator.current.finished);
  assert.equal(coordinator.current.hash, EXPECTED);
  const computed = coordinator.summary(coordinator.current).devices.reduce((a, d) => a + d.unitsDone, 0);
  assert.equal(computed, JOB.height - doneUnits, 'only the missing rows were recomputed');
});

test('HTTP API: start, read state, refuse a second job, bad input is a 400', async t => {
  const { srv, coordinator } = await grid(t, { devices: 1, slowdown: 1 });
  const base = `http://127.0.0.1:${srv.port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  let r = await post('/api/job', { job: { kind: 'mandelbrot', width: 9999999 } });
  assert.equal(r.status, 400);
  r = await post('/api/job', { job: JOB, sched: { policy: 'nope' } });
  assert.equal(r.status, 400);
  r = await post('/api/job', { job: { kind: 'mandelbrot', width: 8192, height: 8192 }, sched: { chunk: 4096 } });
  assert.equal(r.status, 400);
  r = await post('/api/job', { job: JOB, sched: { chunk: 16 }, label: 'api' });
  assert.equal(r.status, 200);
  const { seq } = await r.json();
  r = await post('/api/job', { job: JOB });
  assert.equal(r.status, 400);
  await waitFor(() => coordinator.current.finished);
  const job = await (await fetch(`${base}/api/job/${seq}`)).json();
  assert.equal(job.hash, EXPECTED);
  const state = await (await fetch(`${base}/api/state`)).json();
  assert.equal(state.devices.length, 1);
  assert.equal((await fetch(`${base}/api/qr.svg?text=hello`)).headers.get('content-type'), 'image/svg+xml');
  assert.equal((await fetch(`${base}/join`)).status, 200);
  assert.equal((await fetch(`${base}/shared/kernels.js`)).status, 200);
  assert.equal((await fetch(`${base}/vendor/chart.umd.js`)).status, 200);
  assert.equal((await fetch(`${base}/../package.json`)).status, 404);
  assert.equal((await fetch(`${base}/%2e%2e/package.json`)).status, 404);
  assert.equal((await fetch(`${base}/shared/..%2fcoordinator/server.js`)).status, 404);
});

test('experiment runner: runs a preset through the HTTP API and writes CSV rows', async t => {
  const { srv } = await grid(t, { devices: 2, slowdown: 1 });
  const { runExperiments } = await import('../bench/run-experiment.js');
  const dir = mkdtempSync(join(tmpdir(), 'bg-csv-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const csv = join(dir, 'e.csv');
  const rows = await runExperiments({ url: `http://127.0.0.1:${srv.port}`, preset: 'E3,E6', jobName: 'tiny', reps: 1,
                                      warmup: 0, cooldownMs: 50, csv, log: () => {} });
  assert.equal(rows.length, 6);                      // E3: static, dynamic; E6: 4 runs with 2 devices
  assert.ok(rows.every(r => r.hash === EXPECTED));
  const { readFileSync } = await import('node:fs');
  const lines = readFileSync(csv, 'utf8').trim().split('\n');
  assert.equal(lines.length, 7);
  const head = lines[0].split(',');
  const row = Object.fromEntries(lines[2].split(',').map((v, i) => [head[i], v]));
  assert.equal(row.experiment, 'E3');
  assert.equal(row.run, 'dynamic');
  assert.ok(Number(row.utilisation) > 0 && Number(row.utilisation) <= 1.05);
});

test('with a token, starting a job needs it; joining and reading state do not', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bg-'));
  const coordinator = new Coordinator({ resultsDir: dir, checkpointDir: join(dir, 'ck'), log: () => {} });
  const srv = await createServer({ port: 0, host: '127.0.0.1', coordinator, token: 's3cret' });
  t.after(async () => { await srv.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${srv.port}`;
  const body = JSON.stringify({ job: JOB });
  assert.equal((await fetch(`${base}/api/job`, { method: 'POST', body })).status, 403);
  assert.equal((await fetch(`${base}/api/stop`, { method: 'POST', headers: { 'x-grid-token': 'wrong' } })).status, 403);
  assert.equal((await fetch(`${base}/api/job`, { method: 'POST', body, headers: { 'x-grid-token': 's3cret' } })).status, 200);
  assert.equal((await fetch(`${base}/api/state`)).status, 200);
  assert.equal((await fetch(`${base}/join`)).status, 200);
});
