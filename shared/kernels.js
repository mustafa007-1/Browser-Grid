// One entry point for every workload: units are image rows (mandelbrot) or sample blocks (montecarlo).
import { mandelbrotRows, MANDELBROT_DEFAULTS } from './mandelbrot.js';
import { montecarloBlocks, MONTECARLO_DEFAULTS } from './montecarlo.js';

export const DEFAULTS = { mandelbrot: MANDELBROT_DEFAULTS, montecarlo: MONTECARLO_DEFAULTS };

/** Total number of schedulable units in a job. */
export function totalUnits(job) {
  return job.kind === 'mandelbrot' ? job.height : job.blocks;
}

/** Bytes of result produced per unit (used to validate results). */
export function bytesPerUnit(job) {
  return job.kind === 'mandelbrot' ? job.width : 4;
}

/** Compute units [start, start + count) of a job. Returns {pixels: Uint8Array, iterations}. */
export function computeUnits(job, start, count) {
  if (job.kind === 'mandelbrot') return mandelbrotRows(job, start, count);
  if (job.kind === 'montecarlo') return montecarloBlocks(job, start, count);
  throw new Error(`unknown job kind: ${job.kind}`);
}
