// Serial reference: computes a job on one thread in this process, giving T1 (the baseline for
// speedup) and the SHA-256 hash every distributed run must reproduce.
//   node bench/reference.js                         default job (2048x2048, 20,000 iterations)
//   node bench/reference.js --width 512 --height 512 --maxIter 2000
//   node bench/reference.js --kind montecarlo --blocks 512
//   node bench/reference.js --job small                (a named job from bench/jobs.js)
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeUnits, totalUnits } from '../shared/kernels.js';
import { makeJob, jobKey, Aggregator } from '../coordinator/job.js';
import { JOBS } from './jobs.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const RESULTS_DIR = join(ROOT, 'results');

export function referencePath(job) {
  return join(RESULTS_DIR, `reference-${job.kind}-${jobKey(job)}.json`);
}

export function loadReference(job) {
  const p = referencePath(job);
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
}

/** Compute the reference in bands (same units as the grid) and return {t1Ms, hash, value}. */
export function computeReference(job, { bandUnits = 16, onProgress } = {}) {
  const agg = new Aggregator(job);
  const total = totalUnits(job);
  let iterations = 0;
  const t0 = performance.now();
  for (let s = 0; s < total; s += bandUnits) {
    const count = Math.min(bandUnits, total - s);
    const r = computeUnits(job, s, count);
    agg.place(s, count, r.pixels);
    iterations += r.iterations;
    onProgress?.((s + count) / total);
  }
  const t1Ms = performance.now() - t0;
  return { job, key: jobKey(job), t1Ms, hash: agg.hash(), value: agg.value(), iterations,
           createdAt: new Date().toISOString(), host: process.platform, node: process.version };
}

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) continue;
    const key = argv[i].slice(2);
    const next = argv[i + 1];
    out[key] = next === undefined || next.startsWith('--') ? true : (i++, next);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (args.job && !JOBS[args.job]) throw new Error(`unknown job ${args.job} (have ${Object.keys(JOBS).join(', ')})`);
  const job = makeJob(args.job ? JOBS[args.job] : args);
  console.log(`Serial reference for ${JSON.stringify(job)}`);
  let shown = -1;
  const ref = computeReference(job, { onProgress: f => {
    const pct = Math.floor(f * 10) * 10;
    if (pct !== shown) { shown = pct; process.stdout.write(`\r  ${pct}%`); }
  } });
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(referencePath(job), JSON.stringify(ref, null, 2));
  console.log(`\n  T1 = ${(ref.t1Ms / 1000).toFixed(2)} s, ${(ref.iterations / ref.t1Ms / 1000).toFixed(0)} M iterations/s`);
  console.log(`  hash = ${ref.hash}${ref.value !== null ? `\n  value = ${ref.value}` : ''}`);
  console.log(`  saved ${referencePath(job)}`);
}
