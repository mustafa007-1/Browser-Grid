// Mandelbrot kernel shared by the browser workers, the simulated devices and the serial reference.
// Only + - * and comparisons on IEEE-754 doubles are used (no Math.* calls), so every device and
// every JavaScript engine produces bit-identical pixels for the same rows.

/** Default job: compute-heavy relative to its 4 MiB result (see the proposal's Section 8). */
export const MANDELBROT_DEFAULTS = Object.freeze({
  kind: 'mandelbrot', width: 2048, height: 2048, maxIter: 20000, cx: -0.75, cy: 0, span: 3.0,
});

/**
 * Compute `count` rows starting at row `start`.
 * Pixel value: 0 = inside the set (reached maxIter), otherwise 1 + (iterations mod 255).
 * @returns {{pixels: Uint8Array, iterations: number}}
 */
export function mandelbrotRows(job, start, count) {
  const { width, height, maxIter, cx, cy, span } = job;
  const scale = span / width;                       // same step in x and y (square pixels)
  const x0 = cx - span / 2;
  const y0 = cy - (scale * height) / 2;
  const pixels = new Uint8Array(count * width);
  let iterations = 0;
  for (let r = 0; r < count; r++) {
    const ci = y0 + (start + r) * scale;
    const rowOffset = r * width;
    for (let x = 0; x < width; x++) {
      const cr = x0 + x * scale;
      let zr = 0, zi = 0, zr2 = 0, zi2 = 0, i = 0;
      while (i < maxIter && zr2 + zi2 <= 4) {
        zi = 2 * zr * zi + ci;
        zr = zr2 - zi2 + cr;
        zr2 = zr * zr;
        zi2 = zi * zi;
        i++;
      }
      iterations += i;
      pixels[rowOffset + x] = i === maxIter ? 0 : 1 + (i % 255);
    }
  }
  return { pixels, iterations };
}
