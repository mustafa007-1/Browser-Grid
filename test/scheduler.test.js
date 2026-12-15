import test from 'node:test';
import assert from 'node:assert/strict';
import { Scheduler, mergeRanges } from '../coordinator/scheduler.js';

function setup(policy, devices = 3, cfg = {}, total = 100) {
  const s = new Scheduler();
  for (let i = 0; i < devices; i++) s.addDevice(`d${i}`, { name: `d${i}`, cores: 2, threads: 2 }, 0);
  s.startJob(1, total, { policy, chunk: 4, prefetch: 1, ...cfg }, 0);
  return s;
}

/** Run the job to completion with devices answering round-robin; returns unit coverage counts. */
function drain(s, { skip = () => false } = {}) {
  const seen = new Uint8Array(s.job.totalUnits);
  let now = 0;
  for (let guard = 0; guard < 10000 && !s.progress().finished; guard++) {
    for (const d of [...s.devices.values()]) {
      if (skip(d)) continue;
      for (const t of s.request(d.id, 8, now)) {
        const r = s.result(d.id, 1, t.taskId, t.attempt, 4 * t.count, now);
        if (r.accepted) for (let u = t.start; u < t.start + t.count; u++) seen[u]++;
      }
    }
    now += 10;
  }
  return seen;
}

for (const policy of ['dynamic', 'static', 'guided', 'weighted']) {
  test(`${policy}: every unit is computed exactly once`, () => {
    const s = setup(policy);
    const seen = drain(s);
    assert.ok(s.progress().finished);
    assert.ok(seen.every(c => c === 1));
  });
}

test('a device never holds more than threads + prefetch tasks', () => {
  const s = setup('dynamic');
  assert.equal(s.request('d0', 50, 0).length, 3);
  assert.equal(s.request('d0', 50, 0).length, 0);
});

test('static: each device gets its own contiguous block', () => {
  const s = setup('static', 2, { speculative: false });
  const a = s.request('d0', 3, 0), b = s.request('d1', 3, 0);
  assert.equal(a[0].start, 0);
  assert.equal(b[0].start, 52);           // 25 tasks of 4 units: d0 gets 13, d1 gets 12
});

test('guided: chunks shrink as work runs out and respect the minimum', () => {
  const s = setup('guided', 2, { maxChunk: 64, speculative: false }, 1000);
  const sizes = [];
  for (let i = 0; i < 40 && !s.progress().finished; i++) {
    for (const t of s.request('d0', 1, 0)) { sizes.push(t.count); s.result('d0', 1, t.taskId, t.attempt, 1, 0); }
  }
  assert.equal(sizes[0], 64);                       // 1000 / (2*2) = 250, clamped to 64
  assert.ok(sizes.at(-1) >= 4 && sizes.at(-1) < 64);
  for (let i = 1; i < sizes.length; i++) assert.ok(sizes[i] <= sizes[i - 1]);
});

test('a device that leaves returns its tasks to the front of the queue', () => {
  const s = setup('dynamic', 2, { speculative: false });
  const held = s.request('d0', 3, 0);
  s.removeDevice('d0', 5, 'left');
  const next = s.request('d1', 3, 10);
  assert.deepEqual(next.map(t => t.taskId).sort(), held.map(t => t.taskId).sort());
  assert.equal(s.job.stats.reassigned, 3);
  assert.ok(next.every(t => t.attempt === 2));
});

test('silent device is declared lost after lostAfterMs and its work reassigned', () => {
  const s = setup('dynamic', 2, { lostAfterMs: 6000, speculative: false });
  s.request('d0', 3, 0);
  s.heartbeat('d1', {}, 5000);
  let r = s.tick(5000);
  assert.deepEqual(r.lost, []);
  s.heartbeat('d1', {}, 7000);
  r = s.tick(7000);
  assert.deepEqual(r.lost, ['d0']);
  assert.equal(s.job.stats.devicesLost, 1);
  assert.equal(s.job.pending.length, 25);
  const seen = drain(s);
  assert.ok(seen.every(c => c === 1));
});

test('slow attempts time out (adaptive) and are re-sent elsewhere', () => {
  const s = setup('dynamic', 2, { minTimeoutMs: 1000, timeoutFactor: 4, speculative: false });
  // d0 learns it needs 10 ms/unit -> a 4-unit task times out after max(1000, 160) = 1000 ms
  const [t0] = s.request('d0', 1, 0);
  s.result('d0', 1, t0.taskId, t0.attempt, 40, 0);
  const [t1] = s.request('d0', 1, 0);
  for (const d of ['d0', 'd1']) s.heartbeat(d, {}, 1500);
  const r = s.tick(1500);
  assert.deepEqual(r.cancel, [{ deviceId: 'd0', taskId: t1.taskId }]);
  const again = s.request('d1', 1, 1500);
  assert.equal(again[0].taskId, t1.taskId);
  assert.equal(again[0].attempt, 2);
});

test('first result wins; later copies are duplicates and the loser is cancelled', () => {
  const s = setup('dynamic', 2, {}, 8);
  const a = s.request('d0', 3, 0);                 // takes both tasks
  const spec = s.request('d1', 1, 10);             // nothing new left -> speculative copy of the oldest
  assert.equal(spec.length, 1);
  assert.equal(spec[0].speculative, true);
  const win = s.result('d1', 1, spec[0].taskId, spec[0].attempt, 5, 20);
  assert.ok(win.accepted);
  assert.deepEqual(win.cancel, [{ deviceId: 'd0', taskId: spec[0].taskId }]);
  const lose = s.result('d0', 1, a[0].taskId, a[0].attempt, 5, 30);
  assert.equal(lose.accepted, false);
  assert.equal(lose.reason, 'duplicate');
});

test('results of an old job are ignored', () => {
  const s = setup('dynamic');
  const [t] = s.request('d0', 1, 0);
  assert.equal(s.result('d0', 99, t.taskId, t.attempt, 1, 0).reason, 'stale-job');
});

test('maxDevices limits which devices get work', () => {
  const s = setup('dynamic', 3, { maxDevices: 2 });
  assert.equal(s.request('d2', 3, 0).length, 0);
  assert.ok(s.request('d1', 3, 0).length > 0);
});

test('restoring from done ranges only schedules the rest', () => {
  const s = new Scheduler();
  s.addDevice('d0', { threads: 1 }, 0);
  s.startJob(1, 100, { chunk: 10, speculative: false }, 0, [[0, 30], [50, 20]]);
  assert.equal(s.progress().unitsDone, 50);
  const seen = drain(s);
  assert.equal(seen.slice(0, 30).reduce((a, b) => a + b), 0);
  assert.equal(seen.slice(30, 50).reduce((a, b) => a + b), 20);
  assert.deepEqual(s.doneRanges(), [[0, 100]]);
});

test('mergeRanges joins overlapping and touching ranges', () => {
  assert.deepEqual(mergeRanges([[10, 5], [0, 10], [20, 1], [15, 2]]), [[0, 17], [20, 1]]);
});

test('weighted: a fast device gets a bigger chunk than a slow one', () => {
  const s = new Scheduler();
  s.addDevice('fast', { threads: 1 }, 0);
  s.addDevice('slow', { threads: 1 }, 0);
  s.devices.get('fast').calibration = { speed: 3, threads: 1 };
  s.devices.get('slow').calibration = { speed: 1, threads: 1 };
  s.startJob(1, 1000, { policy: 'weighted', chunk: 4, maxChunk: 1000, prefetch: 0, speculative: false }, 0);
  const [f] = s.request('fast', 1, 0);
  const [w] = s.request('slow', 1, 0);
  assert.equal(f.count, 375);                 // 1000 * 3/4 / 2
  assert.equal(w.count, Math.ceil(625 / 4 / 2));
});
