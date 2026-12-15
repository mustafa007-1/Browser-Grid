// Task scheduling and fault tolerance for one coordinator. Pure logic: no I/O and no clocks, every
// method takes `now` (ms), so the behaviour can be unit-tested and simulated exactly.
//
// Task life cycle: pending -> assigned -> done. A task can have several active attempts (a
// reassignment after a timeout, or a speculative copy near the end); the first result accepted for
// a task wins and every other attempt is cancelled, so each task is counted exactly once.

export const POLICIES = ['dynamic', 'static', 'guided', 'weighted'];

export const SCHED_DEFAULTS = Object.freeze({
  policy: 'dynamic',        // dynamic pull | static equal split | guided self-scheduling
  chunk: 16,                // units per task (dynamic/static); minimum chunk for guided
  maxChunk: 256,            // largest guided chunk (keeps result frames small)
  prefetch: 2,              // tasks a device may hold beyond one per thread
  speculative: true,        // re-run the oldest unfinished tasks when the queue is empty
  heartbeatMs: 2000,        // devices send a heartbeat this often
  lostAfterMs: 6000,        // no message for this long -> device lost
  timeoutFactor: 4,         // task timeout = factor x expected time on that device
  minTimeoutMs: 5000,       // never time out a task sooner than this
  initialTimeoutMs: 60000,  // timeout before a device has any measured speed
  maxDevices: 0,            // use only the first N devices by join order (0 = all) - E1/E2
});

export class Scheduler {
  constructor() {
    this.devices = new Map();   // id -> device record
    this.joinOrder = 0;
    this.job = null;
  }

  // ---------------------------------------------------------------- devices
  addDevice(id, info, now) {
    const dev = {
      id, name: info.name || id, cores: info.cores || 1, threads: Math.max(1, info.threads || 1),
      userAgent: info.userAgent || '', joinedAt: now, joinIndex: this.joinOrder++, lastSeen: now,
      inflight: new Set(),          // taskIds assigned to this device and not yet resolved
      msPerUnit: null,              // smoothed compute time per unit (EMA) - drives timeouts
      unitsDone: 0, tasksDone: 0, computeMs: 0, calibration: null, idleMs: 0, alive: true,
    };
    this.devices.set(id, dev);
    return dev;
  }

  touch(id, now) {
    const d = this.devices.get(id);
    if (d) d.lastSeen = now;
  }

  heartbeat(id, stats, now) {
    const d = this.devices.get(id);
    if (!d) return;
    d.lastSeen = now;
    if (stats && Number.isFinite(stats.idleMs)) d.idleMs = stats.idleMs;
  }

  /** Device left or was declared lost: its unfinished tasks go back to the front of the queue. */
  removeDevice(id, now, reason = 'left') {
    const d = this.devices.get(id);
    if (!d) return [];
    d.alive = false;
    this.devices.delete(id);
    const returned = [];
    if (this.job) {
      const j = this.job;
      j.stats.devicesLost += reason === 'lost' ? 1 : 0;
      for (const taskId of d.inflight) {
        const t = j.tasks.get(taskId);
        if (!t || t.state === 'done') continue;
        for (const [a, att] of t.attempts) if (att.deviceId === id) t.attempts.delete(a);
        if (t.attempts.size === 0) {
          t.state = 'pending';
          j.pending.unshift(taskId);
          j.stats.reassigned++;
          returned.push(taskId);
        }
      }
      // static policy: the device's untouched block becomes available to everyone
      const own = j.staticQueues?.get(id);
      if (own) { j.pending.push(...own); j.staticQueues.delete(id); }
      j.departed.push({ id, name: d.name, unitsDone: d.unitsDone, tasksDone: d.tasksDone, computeMs: d.computeMs,
                        idleMs: d.idleMs, reason });
    }
    return returned;
  }

  activeDevices() {
    // a device removed by fault injection may reconnect but sits out the rest of that job
    const list = [...this.devices.values()].filter(d => d.sitOutSeq == null || d.sitOutSeq !== this.job?.seq)
      .sort((a, b) => a.joinIndex - b.joinIndex);
    const max = this.job?.cfg.maxDevices || 0;
    return max > 0 ? list.slice(0, max) : list;
  }

  isEligible(dev) {
    return this.activeDevices().some(d => d.id === dev.id);
  }

  // ---------------------------------------------------------------- jobs
  /**
   * Start a job over `totalUnits` units. `doneRanges` (list of [start, count]) are already
   * completed, e.g. restored from a checkpoint.
   */
  startJob(seq, totalUnits, cfg, now, doneRanges = []) {
    cfg = { ...SCHED_DEFAULTS, ...cfg };
    if (!POLICIES.includes(cfg.policy)) throw new Error(`unknown policy ${cfg.policy}`);
    const j = this.job = {
      seq, cfg, totalUnits, startedAt: now, finishedAt: null,
      tasks: new Map(), pending: [], nextTaskId: 1, remaining: [], staticQueues: null,
      unitsDone: 0, departed: [], restoredRanges: doneRanges.map(r => [r[0], r[1]]),
      stats: { reassigned: 0, timeouts: 0, speculative: 0, duplicates: 0, devicesLost: 0, cancelled: 0 },
    };
    // units still to do, as a list of [start, count] ranges
    const done = doneRanges.slice().sort((a, b) => a[0] - b[0]);
    let cursor = 0;
    for (const [s, c] of done) {
      if (s > cursor) j.remaining.push([cursor, s - cursor]);
      cursor = Math.max(cursor, s + c);
      j.unitsDone += c;
    }
    if (cursor < totalUnits) j.remaining.push([cursor, totalUnits - cursor]);
    for (const d of this.devices.values()) {      // per-job counters start from zero
      d.inflight.clear();
      d.unitsDone = 0; d.tasksDone = 0; d.computeMs = 0; d.msPerUnit = null; d.idleMs = 0;
    }

    if (cfg.policy === 'dynamic' || cfg.policy === 'static') {
      // fixed-size tasks, carved up front (guided and weighted carve on demand)
      while (j.remaining.length) this.#pushTask(this.#carve(cfg.chunk));
      if (cfg.policy === 'static') this.#splitStatic();
    }
    return j;
  }

  #carve(size) {
    const j = this.job;
    const r = j.remaining[0];
    const count = Math.min(size, r[1]);
    const task = { start: r[0], count };
    r[0] += count; r[1] -= count;
    if (r[1] === 0) j.remaining.shift();
    return task;
  }

  #pushTask({ start, count }) {
    const j = this.job;
    const t = { id: j.nextTaskId++, start, count, state: 'pending', attempts: new Map(), nextAttempt: 1,
                firstSentAt: null, doneBy: null };
    j.tasks.set(t.id, t);
    j.pending.push(t.id);
    return t;
  }

  /** Static baseline: equal contiguous blocks of tasks for the devices present at the start. */
  #splitStatic() {
    const j = this.job;
    const devs = this.activeDevices();
    j.staticQueues = new Map();
    if (devs.length === 0) return;               // nobody yet: tasks stay in the shared queue
    const ids = j.pending.splice(0);
    const per = Math.ceil(ids.length / devs.length);
    devs.forEach((d, i) => j.staticQueues.set(d.id, ids.slice(i * per, (i + 1) * per)));
  }

  /** Guided self-scheduling: next chunk = remaining units / (2 x devices), clamped. */
  /**
   * guided: chunk = remaining / (2P), shrinking as the job drains (Polychronopoulos & Kuck).
   * weighted: the same, scaled by the requesting device's share of the pool's speed, so a slow phone
   * is not handed a large chunk early on (weighted factoring, Hummel et al.). Speeds come from the
   * calibration, pro rata to the threads in use; uncalibrated devices count as speed 1.
   */
  #carveGuided(dev) {
    const j = this.job;
    const left = j.remaining.reduce((s, r) => s + r[1], 0);
    if (left === 0) return null;
    const active = this.activeDevices();
    let share = 1 / Math.max(1, active.length);
    if (j.cfg.policy === 'weighted') {
      const total = active.reduce((a, d) => a + deviceWeight(d), 0);
      if (total > 0) share = deviceWeight(dev) / total;
    }
    const size = Math.max(j.cfg.chunk, Math.min(j.cfg.maxChunk, Math.ceil((left * share) / 2)));
    return this.#pushTask(this.#carve(size));
  }

  capacity(dev) {
    return dev.threads + this.job.cfg.prefetch;
  }

  /** A device asks for up to n tasks. Returns the assignments to send. */
  request(deviceId, n, now) {
    const j = this.job;
    const dev = this.devices.get(deviceId);
    if (!j || !dev || j.finishedAt !== null || !this.isEligible(dev)) return [];
    const room = Math.min(n, this.capacity(dev) - dev.inflight.size);
    const out = [];
    while (out.length < room) {
      const taskId = this.#nextFor(dev);
      if (taskId == null) break;
      out.push(this.#assign(j.tasks.get(taskId), dev, now));
    }
    // speculative copies once nothing new is left (only for an idle-ish device)
    if (out.length < room && j.cfg.speculative && this.#nothingLeft()) {
      const spec = this.#speculativeCandidate(dev);
      if (spec) {
        j.stats.speculative++;
        out.push(this.#assign(spec, dev, now, true));
      }
    }
    return out;
  }

  #nothingLeft() {
    const j = this.job;
    return j.pending.length === 0 && j.remaining.length === 0 &&
      (!j.staticQueues || [...j.staticQueues.values()].every(q => q.length === 0));
  }

  #nextFor(dev) {
    const j = this.job;
    const own = j.staticQueues?.get(dev.id);
    // reassigned tasks (front of the shared queue) go first, then the device's static block
    while (j.pending.length) {
      const id = j.pending.shift();
      if (j.tasks.get(id).state === 'pending') return id;
    }
    if (own) {
      while (own.length) {
        const id = own.shift();
        if (j.tasks.get(id).state === 'pending') return id;
      }
      return null;
    }
    if (j.cfg.policy === 'guided' || j.cfg.policy === 'weighted') return this.#carveGuided(dev)?.id ?? null;
    return null;
  }

  #speculativeCandidate(dev) {
    let best = null;
    for (const t of this.job.tasks.values()) {
      if (t.state !== 'assigned' || t.attempts.size >= 2) continue;
      if ([...t.attempts.values()].some(a => a.deviceId === dev.id)) continue;
      if (!best || t.firstSentAt < best.firstSentAt) best = t;
    }
    return best;
  }

  #assign(t, dev, now, speculative = false) {
    const attempt = t.nextAttempt++;
    t.attempts.set(attempt, { deviceId: dev.id, sentAt: now, speculative });
    t.state = 'assigned';
    if (t.firstSentAt === null) t.firstSentAt = now;
    dev.inflight.add(t.id);
    return { jobSeq: this.job.seq, taskId: t.id, attempt, start: t.start, count: t.count, speculative };
  }

  /**
   * A result arrived. The first result for a task is accepted (results are deterministic, so any
   * attempt's result is correct); later ones are duplicates. Returns what the server must do.
   */
  result(deviceId, jobSeq, taskId, attempt, computeMs, now) {
    const j = this.job;
    if (!j || jobSeq !== j.seq) return { accepted: false, reason: 'stale-job' };
    const t = j.tasks.get(taskId);
    const dev = this.devices.get(deviceId);
    if (dev) dev.inflight.delete(taskId);
    if (!t) return { accepted: false, reason: 'unknown-task' };
    if (t.state === 'done') { j.stats.duplicates++; return { accepted: false, reason: 'duplicate', task: t }; }

    t.state = 'done';
    t.doneBy = deviceId;
    j.unitsDone += t.count;
    const cancel = [];
    for (const [a, att] of t.attempts) {
      if (att.deviceId !== deviceId) {
        cancel.push({ deviceId: att.deviceId, taskId });
        this.devices.get(att.deviceId)?.inflight.delete(taskId);
        j.stats.cancelled++;
      }
      t.attempts.delete(a);
    }
    if (dev) {
      dev.unitsDone += t.count;
      dev.tasksDone += 1;
      if (Number.isFinite(computeMs) && computeMs > 0) {
        dev.computeMs += computeMs;
        const per = computeMs / t.count;
        dev.msPerUnit = dev.msPerUnit == null ? per : 0.7 * dev.msPerUnit + 0.3 * per;
      }
    }
    const finished = j.unitsDone >= j.totalUnits;
    if (finished && j.finishedAt === null) j.finishedAt = now;
    return { accepted: true, task: t, cancel, finished };
  }

  /** Expected time for a task on a device, and the timeout derived from it. */
  timeoutFor(dev, t) {
    const c = this.job.cfg;
    if (dev?.msPerUnit == null) return c.initialTimeoutMs;
    return Math.max(c.minTimeoutMs, c.timeoutFactor * dev.msPerUnit * t.count);
  }

  /**
   * Periodic check: lost devices (no heartbeat) and timed-out attempts.
   * Returns {lost: [deviceId], cancel: [{deviceId, taskId}]}.
   */
  tick(now) {
    const lost = [];
    const cancel = [];
    const j = this.job;
    const cfg = j?.cfg ?? SCHED_DEFAULTS;
    for (const d of [...this.devices.values()]) {
      if (now - d.lastSeen > cfg.lostAfterMs) { lost.push(d.id); this.removeDevice(d.id, now, 'lost'); }
    }
    if (!j || j.finishedAt !== null) return { lost, cancel };
    for (const t of j.tasks.values()) {
      if (t.state !== 'assigned') continue;
      for (const [a, att] of [...t.attempts]) {
        const dev = this.devices.get(att.deviceId);
        if (now - att.sentAt <= this.timeoutFor(dev, t)) continue;
        t.attempts.delete(a);
        dev?.inflight.delete(t.id);
        j.stats.timeouts++;
        cancel.push({ deviceId: att.deviceId, taskId: t.id });
      }
      if (t.attempts.size === 0) {
        t.state = 'pending';
        j.pending.unshift(t.id);
        j.stats.reassigned++;
      }
    }
    return { lost, cancel };
  }

  /** Completed unit ranges, merged - used for checkpoints. */
  doneRanges() {
    const j = this.job;
    if (!j) return [];
    const ranges = [...j.tasks.values()].filter(t => t.state === 'done').map(t => [t.start, t.count]);
    // units restored from a checkpoint are not tasks of this run, so add them back
    return mergeRanges(ranges.concat(j.restoredRanges));
  }

  progress() {
    const j = this.job;
    if (!j) return null;
    let assigned = 0, pending = j.pending.length;
    for (const t of j.tasks.values()) if (t.state === 'assigned') assigned++;
    if (j.staticQueues) for (const q of j.staticQueues.values()) pending += q.length;
    const uncarved = j.remaining.reduce((s, r) => s + r[1], 0);
    return { unitsDone: j.unitsDone, totalUnits: j.totalUnits, fraction: j.unitsDone / j.totalUnits,
             tasksPending: pending, tasksAssigned: assigned, unitsUncarved: uncarved,
             finished: j.finishedAt !== null };
  }
}

/** Relative speed of a device for weighted scheduling. */
export function deviceWeight(d) {
  const c = d.calibration;
  if (!c || !(c.speed > 0)) return 1;
  return c.speed * Math.min(1, d.threads / (c.threads || d.threads));
}

export function mergeRanges(ranges) {
  const s = ranges.slice().sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, c] of s) {
    const last = out[out.length - 1];
    if (last && a <= last[0] + last[1]) last[1] = Math.max(last[1], a + c - last[0]);
    else out.push([a, c]);
  }
  return out;
}
