// Message formats between the coordinator (C), worker devices (W) and dashboards (D).
// Control messages are JSON text frames; results are binary frames:
//
//   offset  size  field
//   0       4     jobSeq      uint32   job the result belongs to (stale results are ignored)
//   4       4     taskId      uint32
//   8       2     attempt     uint16
//   10      2     reserved
//   12      4     computeMs   float32  time the device spent computing the task
//   16      ...   payload     bytes    count * bytesPerUnit
export const RESULT_HEADER_BYTES = 16;

export const MSG = Object.freeze({
  HELLO: 'hello',          // W→C  {deviceId, name, cores, threads, userAgent}
  WELCOME: 'welcome',      // C→W  {workerId, job|null, prefetch, threads}
  CALIBRATE: 'calibrate',  // C→W  {job, start, count}
  CALIBRATED: 'calibrated',// W→C  {ms, threads}
  JOB: 'job',              // C→W  {job, prefetch, threads}  a new job started
  REQUEST: 'request',      // W→C  {n}
  TASKS: 'tasks',          // C→W  {jobSeq, tasks: [{taskId, attempt, start, count}]}  reply to every request (may be empty)
  CANCEL: 'cancel',        // C→W  {jobSeq, taskId}  completed elsewhere or timed out
  HEARTBEAT: 'hb',         // W→C  {busy, inHand, done, idleMs}
  LEAVE: 'leave',          // C→W  {rejoinAfterMs}  fault injection: disconnect now
  DONE: 'done',            // C→W/D {jobSeq, hash, makespanMs}
});

export function encodeResult({ jobSeq, taskId, attempt, computeMs }, payload) {
  const buf = new ArrayBuffer(RESULT_HEADER_BYTES + payload.byteLength);
  const dv = new DataView(buf);
  dv.setUint32(0, jobSeq, true);
  dv.setUint32(4, taskId, true);
  dv.setUint16(8, attempt, true);
  dv.setFloat32(12, computeMs, true);
  new Uint8Array(buf, RESULT_HEADER_BYTES).set(payload);
  return buf;
}

/** Accepts an ArrayBuffer, a Node Buffer or any Uint8Array view. */
export function decodeResult(data) {
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data)
    : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.byteLength < RESULT_HEADER_BYTES) throw new Error('result frame too short');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    jobSeq: dv.getUint32(0, true),
    taskId: dv.getUint32(4, true),
    attempt: dv.getUint16(8, true),
    computeMs: dv.getFloat32(12, true),
    payload: bytes.subarray(RESULT_HEADER_BYTES),
  };
}

// Dashboard band update (binary): jobSeq u32, start u32, count u32, deviceIndex u32, then pixels.
export const BAND_HEADER_BYTES = 16;
export function encodeBand(jobSeq, start, count, deviceIndex, pixels) {
  const buf = new ArrayBuffer(BAND_HEADER_BYTES + pixels.byteLength);
  const dv = new DataView(buf);
  dv.setUint32(0, jobSeq, true); dv.setUint32(4, start, true);
  dv.setUint32(8, count, true); dv.setUint32(12, deviceIndex, true);
  new Uint8Array(buf, BAND_HEADER_BYTES).set(pixels);
  return buf;
}
export function decodeBand(data) {
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data)
    : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { jobSeq: dv.getUint32(0, true), start: dv.getUint32(4, true), count: dv.getUint32(8, true),
           deviceIndex: dv.getUint32(12, true), pixels: bytes.subarray(BAND_HEADER_BYTES) };
}
