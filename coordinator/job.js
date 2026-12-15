// Job definitions, validation and result aggregation.
import { createHash } from 'node:crypto';
import { DEFAULTS, totalUnits, bytesPerUnit } from '../shared/kernels.js';

const LIMITS = {
  mandelbrot: { width: [16, 8192], height: [16, 8192], maxIter: [1, 1_000_000], cx: [-10, 10], cy: [-10, 10],
                span: [1e-12, 20] },
  montecarlo: { blocks: [1, 1_000_000], samplesPerBlock: [1, 100_000_000], seed: [0, 4294967295] },
};
const INTEGER = new Set(['width', 'height', 'maxIter', 'blocks', 'samplesPerBlock', 'seed']);

/** Validate a job spec from the dashboard/API and fill in defaults. Throws on bad input. */
export function makeJob(spec = {}) {
  const kind = spec.kind || 'mandelbrot';
  if (!DEFAULTS[kind]) throw new Error(`unknown job kind "${kind}"`);
  const job = { ...DEFAULTS[kind] };
  for (const [key, [lo, hi]] of Object.entries(LIMITS[kind])) {
    if (spec[key] === undefined || spec[key] === '') continue;
    const v = Number(spec[key]);
    if (!Number.isFinite(v) || v < lo || v > hi || (INTEGER.has(key) && !Number.isInteger(v))) {
      throw new Error(`${key} must be ${INTEGER.has(key) ? 'an integer' : 'a number'} in [${lo}, ${hi}]`);
    }
    job[key] = v;
  }
  return job;
}

/** Stable identifier of a job's parameters (used to find its serial reference). */
export function jobKey(job) {
  const params = Object.keys(job).sort().map(k => `${k}=${job[k]}`).join('&');
  return createHash('sha256').update(params).digest('hex').slice(0, 16);
}

/** Collects task results into the final output and hashes it. */
export class Aggregator {
  constructor(job) {
    this.job = job;
    this.unitBytes = bytesPerUnit(job);
    this.buffer = new Uint8Array(totalUnits(job) * this.unitBytes);
  }

  /** Copy a task's payload into place. Returns false (and copies nothing) if the size is wrong. */
  place(start, count, payload) {
    if (payload.byteLength !== count * this.unitBytes) return false;
    this.buffer.set(payload, start * this.unitBytes);
    return true;
  }

  hash() {
    return createHash('sha256').update(this.buffer).digest('hex');
  }

  /** Workload-specific summary value (pi estimate for Monte Carlo). */
  value() {
    if (this.job.kind !== 'montecarlo') return null;
    const hits = new Uint32Array(this.buffer.buffer, this.buffer.byteOffset, this.buffer.byteLength / 4);
    let sum = 0;
    for (const h of hits) sum += h;
    return 4 * sum / (this.job.blocks * this.job.samplesPerBlock);
  }
}
