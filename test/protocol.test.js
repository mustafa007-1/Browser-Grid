import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeResult, decodeResult, encodeBand, decodeBand, RESULT_HEADER_BYTES } from '../shared/protocol.js';

test('result frame round-trips (ArrayBuffer and Node Buffer)', () => {
  const payload = Uint8Array.from({ length: 50 }, (_, i) => i * 3);
  const buf = encodeResult({ jobSeq: 7, taskId: 123456, attempt: 3, computeMs: 12.5 }, payload);
  assert.equal(buf.byteLength, RESULT_HEADER_BYTES + 50);
  for (const frame of [buf, Buffer.from(buf)]) {
    const r = decodeResult(frame);
    assert.equal(r.jobSeq, 7); assert.equal(r.taskId, 123456); assert.equal(r.attempt, 3);
    assert.equal(r.computeMs, 12.5);
    assert.deepEqual([...r.payload], [...payload]);
  }
});

test('short frames are rejected', () => {
  assert.throws(() => decodeResult(new ArrayBuffer(8)));
});

test('band frame round-trips', () => {
  const px = new Uint8Array([1, 2, 3, 4]);
  const b = decodeBand(encodeBand(2, 100, 2, 5, px));
  assert.deepEqual({ ...b, pixels: [...b.pixels] }, { jobSeq: 2, start: 100, count: 2, deviceIndex: 5, pixels: [1, 2, 3, 4] });
});
