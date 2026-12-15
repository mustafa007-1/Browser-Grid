// Monte Carlo estimation of pi. The job is divided into blocks of `samplesPerBlock` random points;
// a task covers a range of blocks. Each block has its own seed, so the result does not depend on
// how blocks are grouped into tasks or which device runs them.
import { mixSeed, mulberry32 } from './prng.js';

export const MONTECARLO_DEFAULTS = Object.freeze({
  kind: 'montecarlo', blocks: 2048, samplesPerBlock: 200000, seed: 12345,
});

/** Count hits inside the quarter circle for blocks [start, start + count). One uint32 per block. */
export function montecarloBlocks(job, start, count) {
  const hits = new Uint32Array(count);
  for (let b = 0; b < count; b++) {
    const rand = mulberry32(mixSeed(job.seed, start + b));
    let h = 0;
    for (let s = 0; s < job.samplesPerBlock; s++) {
      const x = rand(), y = rand();
      if (x * x + y * y <= 1) h++;
    }
    hits[b] = h;
  }
  return { pixels: new Uint8Array(hits.buffer), iterations: count * job.samplesPerBlock };
}
