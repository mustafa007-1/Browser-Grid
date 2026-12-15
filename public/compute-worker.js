// One compute thread (module Web Worker). Receives {id, job, start, count}, returns the result bytes.
import { computeUnits } from '/shared/kernels.js';

self.onmessage = ({ data }) => {
  const { id, job, start, count } = data;
  try {
    const t0 = performance.now();
    const { pixels } = computeUnits(job, start, count);
    const ms = performance.now() - t0;
    self.postMessage({ id, pixels, ms }, [pixels.buffer]);
  } catch (e) {
    self.postMessage({ id, error: String(e && e.message || e) });
  }
};
