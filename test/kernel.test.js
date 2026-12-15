import test from 'node:test';
import assert from 'node:assert/strict';
import { computeUnits, totalUnits, bytesPerUnit } from '../shared/kernels.js';
import { makeJob, Aggregator } from '../coordinator/job.js';

const small = makeJob({ kind: 'mandelbrot', width: 64, height: 64, maxIter: 300 });

test('mandelbrot rows are deterministic', () => {
  const a = computeUnits(small, 0, 64).pixels;
  const b = computeUnits(small, 0, 64).pixels;
  assert.deepEqual(a, b);
  assert.equal(a.length, 64 * 64);
});

test('any split of the rows gives the same image', () => {
  const whole = computeUnits(small, 0, 64).pixels;
  const agg = new Aggregator(small);
  for (const [s, c] of [[40, 24], [0, 7], [7, 33]]) assert.ok(agg.place(s, c, computeUnits(small, s, c).pixels));
  assert.deepEqual(agg.buffer, whole);
});

test('points inside the set are 0, escaping points are 1..255', () => {
  const job = makeJob({ kind: 'mandelbrot', width: 32, height: 32, maxIter: 200, cx: -0.75, cy: 0, span: 3 });
  const px = computeUnits(job, 16, 1).pixels;       // middle row crosses the main cardioid
  assert.ok(px.includes(0));
  assert.ok(px.some(v => v > 0));
});

test('monte carlo blocks are independent of how they are grouped', () => {
  const job = makeJob({ kind: 'montecarlo', blocks: 20, samplesPerBlock: 2000 });
  const all = computeUnits(job, 0, 20).pixels;
  const part = computeUnits(job, 10, 5).pixels;
  assert.deepEqual(part, all.subarray(10 * 4, 15 * 4));
  assert.equal(totalUnits(job), 20);
  assert.equal(bytesPerUnit(job), 4);
});

test('monte carlo estimate is close to pi', () => {
  const job = makeJob({ kind: 'montecarlo', blocks: 64, samplesPerBlock: 20000 });
  const agg = new Aggregator(job);
  agg.place(0, 64, computeUnits(job, 0, 64).pixels);
  assert.ok(Math.abs(agg.value() - Math.PI) < 0.01, `got ${agg.value()}`);
});

test('job validation rejects bad input', () => {
  assert.throws(() => makeJob({ kind: 'mandelbrot', width: 1e6 }));
  assert.throws(() => makeJob({ kind: 'mandelbrot', maxIter: 2.5 }));
  assert.throws(() => makeJob({ kind: 'nope' }));
});

test('aggregator rejects a payload of the wrong size', () => {
  const agg = new Aggregator(small);
  assert.equal(agg.place(0, 2, new Uint8Array(10)), false);
});
