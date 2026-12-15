// worker_threads compute thread for simulated devices. `slowdown` > 1 makes it behave like a slower
// device: after computing, it waits (slowdown - 1) x the compute time before replying.
import { parentPort, workerData } from 'node:worker_threads';
import { computeUnits } from '../shared/kernels.js';

const slowdown = Math.max(1, workerData?.slowdown || 1);
parentPort.on('message', ({ id, job, start, count }) => {
  try {
    const t0 = performance.now();
    const { pixels } = computeUnits(job, start, count);
    const busy = performance.now() - t0;
    const reply = () => parentPort.postMessage({ id, pixels, ms: performance.now() - t0 }, [pixels.buffer]);
    if (slowdown > 1) setTimeout(reply, busy * (slowdown - 1));
    else reply();
  } catch (e) {
    parentPort.postMessage({ id, error: String(e?.message || e) });
  }
});
