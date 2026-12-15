// Named jobs used by the experiment runner and the reference tool.
export const JOBS = {
  default: { kind: 'mandelbrot', width: 2048, height: 2048, maxIter: 20000 },
  medium: { kind: 'mandelbrot', width: 1024, height: 1024, maxIter: 10000 },
  small: { kind: 'mandelbrot', width: 512, height: 512, maxIter: 5000 },
  tiny: { kind: 'mandelbrot', width: 384, height: 384, maxIter: 2500 },
  pi: { kind: 'montecarlo', blocks: 2048, samplesPerBlock: 200000 },
};
