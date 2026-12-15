// Worker-device logic shared by the browser join page and the Node.js simulated devices.
// It owns one WebSocket, a local task queue and a pool of compute threads (Web Workers in the
// browser, worker_threads in Node). The pool is injected, so the same code runs in both places.
import { MSG, encodeResult } from './protocol.js';

const HEARTBEAT_MS = 2000;
const IDLE_POLL_MS = 400;          // ask again this often when the coordinator had nothing to give
const RECONNECT_MS = 2000;

export class DeviceClient {
  /**
   * @param {object} o
   * @param {string} o.url            ws:// or wss:// URL of /ws/worker
   * @param {Function} o.WebSocket    WebSocket constructor (browser global or the `ws` package)
   * @param {Function} o.createPool   (threads) => pool {size, run(job,start,count) -> Promise<{pixels, ms}>, terminate()}
   * @param {string} o.deviceId, o.name, o.userAgent
   * @param {number} o.cores
   * @param {Function} [o.onUpdate]   called with a status snapshot whenever something changes
   */
  constructor(o) {
    Object.assign(this, { url: o.url, WS: o.WebSocket, createPool: o.createPool, deviceId: o.deviceId,
                          name: o.name, cores: o.cores, userAgent: o.userAgent || '', onUpdate: o.onUpdate || (() => {}),
                          log: o.log || (() => {}) });
    this.ws = null;
    this.pool = null;
    this.threads = 0;
    this.job = null; this.jobSeq = 0; this.prefetch = 0; this.jobActive = false;
    this.queue = []; this.running = new Map();
    this.requestOutstanding = false;
    this.calibrating = false;
    this.stopped = true;
    this.status = 'idle';
    this.stats = { tasksDone: 0, unitsDone: 0, cancelled: 0, idleMs: 0, calibrationMs: null };
    this.idleSince = null;      // accrual point for idle thread-time while a job is active
    this.timers = new Set();
  }

  // ------------------------------------------------------------------ connection
  start() {
    this.stopped = false;
    this.#connect();
  }

  stop() {
    this.stopped = true;
    this.#clearTimers();
    this.ws?.close();
    this.#reset();
    this.pool?.terminate();
    this.pool = null;
    this.#set('stopped');
  }

  #connect() {
    if (this.stopped) return;
    this.#set('connecting');
    const ws = this.ws = new this.WS(this.url);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      this.#set('connected');
      this.#send({ type: MSG.HELLO, deviceId: this.deviceId, name: this.name, cores: this.cores,
                   userAgent: this.userAgent });
      this.#every(HEARTBEAT_MS, () => this.#heartbeat());
    };
    ws.onmessage = ev => {
      if (typeof ev.data !== 'string') return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      this.#onMessage(msg);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.#clearTimers();
      this.#reset();
      if (this.stopped) return;
      if (this.leftAt) {                    // removed by fault injection: come back later, if asked to
        this.#set('removed');
        if (this.rejoinAfterMs > 0) this.#after(this.rejoinAfterMs, () => { this.leftAt = null; this.#connect(); });
      } else {
        this.#set('reconnecting');
        this.#after(RECONNECT_MS, () => this.#connect());
      }
    };
    ws.onerror = () => {};
  }

  #reset() {
    for (const r of this.running.values()) r.cancelled = true;
    this.queue = [];
    this.requestOutstanding = false;
    this.jobActive = false;
    this.calibrating = false;
    this.idleSince = null;
  }

  #send(obj) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(typeof obj === 'string' || obj instanceof ArrayBuffer ? obj : JSON.stringify(obj));
  }

  // ------------------------------------------------------------------ protocol
  /**
   * Test hook: behave like a phone whose page the OS suspended - the socket stays open but nothing
   * is processed or sent (no heartbeats, no results). The coordinator must notice on its own.
   */
  suspend() {
    this.suspended = true;
    this.#clearTimers();
    this.#set('suspended');
  }

  #onMessage(msg) {
    if (this.suspended) return;
    switch (msg.type) {
      case MSG.WELCOME:
        this.index = msg.index;
        this.calibrating = true;          // a calibrate message always follows; hold work requests until it is done
        this.#setThreads(msg.threads);
        if (msg.job) this.#startJob(msg.job, msg.jobSeq, msg.prefetch);
        break;
      case MSG.CALIBRATE:
        this.#calibrate(msg.job);
        break;
      case MSG.JOB:
        this.#setThreads(msg.threads);
        this.#startJob(msg.job, msg.jobSeq, msg.prefetch);
        break;
      case MSG.TASKS:
        this.requestOutstanding = false;
        if (msg.jobSeq !== this.jobSeq || !this.jobActive) break;
        for (const t of msg.tasks) this.queue.push(t);
        this.#dispatch();
        if (msg.tasks.length === 0) this.#after(IDLE_POLL_MS, () => this.#pump());
        else this.#pump();
        break;
      case MSG.CANCEL: {
        if (msg.jobSeq !== this.jobSeq) break;
        const before = this.queue.length;
        this.queue = this.queue.filter(t => t.taskId !== msg.taskId);
        for (const r of this.running.values()) if (r.task.taskId === msg.taskId) r.cancelled = true;
        if (this.queue.length !== before || [...this.running.values()].some(r => r.cancelled)) this.stats.cancelled++;
        this.#pump();
        break;
      }
      case MSG.DONE:
        if (msg.jobSeq === this.jobSeq) {
          this.#accrueIdle();
          this.jobActive = false;
          this.queue = [];
          this.lastJob = { hash: msg.hash, makespanMs: msg.makespanMs, stopped: msg.stopped };
          this.#set('waiting');
        }
        break;
      case MSG.LEAVE:          // fault injection: drop everything and disconnect
        this.leftAt = Date.now();
        this.rejoinAfterMs = Number(msg.rejoinAfterMs) || 0;
        this.ws.close();
        break;
      default:
        break;
    }
    this.onUpdate(this.snapshot());
  }

  #setThreads(n) {
    n = Math.max(1, n | 0);
    if (this.pool && this.threads === n) return;
    this.pool?.terminate();
    for (const r of this.running.values()) r.cancelled = true;
    this.running.clear();
    this.pool = this.createPool(n);
    this.threads = n;
  }

  #startJob(job, jobSeq, prefetch) {
    this.#accrueIdle();
    for (const r of this.running.values()) r.cancelled = true;
    this.job = job; this.jobSeq = jobSeq; this.prefetch = prefetch | 0;
    this.jobActive = true;
    this.queue = [];
    this.requestOutstanding = false;
    this.stats.idleMs = 0;
    this.idleSince = Date.now();
    this.#set('working');
    this.#pump();
  }

  async #calibrate(job) {
    this.calibrating = true;
    this.#set('calibrating');
    const n = this.pool.size;
    // warm-up so every thread's JIT has compiled the kernel (the coordinator's reference is warm too)
    await Promise.all(Array.from({ length: n }, () => this.pool.run(job, 0, 4)));
    let ms = Infinity;                       // best of 2 runs; 8-row pieces keep every thread busy to the end
    for (let rep = 0; rep < 2; rep++) {
      const t0 = performance.now();
      const parts = [];
      for (let start = 0; start < job.height; start += 8) parts.push(this.pool.run(job, start, Math.min(8, job.height - start)));
      await Promise.all(parts);
      ms = Math.min(ms, performance.now() - t0);
    }
    this.stats.calibrationMs = ms;
    this.calibrating = false;
    this.#send({ type: MSG.CALIBRATED, ms, threads: n });
    this.#set(this.jobActive ? 'working' : 'waiting');
    this.#pump();
  }

  /** Ask for more work when the device holds fewer tasks than threads + prefetch. */
  #pump() {
    if (!this.jobActive || this.calibrating || this.requestOutstanding || !this.ws || this.ws.readyState !== 1) return;
    const inHand = this.queue.length + this.#busy();
    const capacity = this.threads + this.prefetch;
    if (inHand >= capacity) return;
    this.requestOutstanding = true;
    this.#send({ type: MSG.REQUEST, n: capacity - inHand });
  }

  #busy() {
    let n = 0;
    for (const r of this.running.values()) if (!r.cancelled) n++;
    return n;
  }

  #dispatch() {
    while (this.queue.length && this.running.size < this.pool.size) {
      const task = this.queue.shift();
      const key = `${this.jobSeq}:${task.taskId}:${task.attempt}`;
      const entry = { task, cancelled: false, jobSeq: this.jobSeq };
      this.#accrueIdle();
      this.running.set(key, entry);
      this.pool.run(this.job, task.start, task.count).then(res => {
        this.#accrueIdle();
        this.running.delete(key);
        if (!entry.cancelled && !this.suspended && entry.jobSeq === this.jobSeq && this.jobActive) {
          this.#send(encodeResult({ jobSeq: entry.jobSeq, taskId: task.taskId, attempt: task.attempt,
                                    computeMs: res.ms }, res.pixels));
          this.stats.tasksDone++;
          this.stats.unitsDone += task.count;
        }
        this.#dispatch();
        this.#pump();
        this.onUpdate(this.snapshot());
      }, err => {
        this.log(`task failed: ${err?.message || err}`);
        this.running.delete(key);
        this.#dispatch();
      });
    }
  }

  /** Idle thread-time: while a job is active, every thread not computing counts as idle. */
  #accrueIdle() {
    const now = Date.now();
    if (this.jobActive && this.idleSince !== null && this.pool) {
      this.stats.idleMs += (now - this.idleSince) * Math.max(0, this.pool.size - this.running.size);
    }
    this.idleSince = now;
  }

  #heartbeat() {
    this.#accrueIdle();
    this.#send({ type: MSG.HEARTBEAT, busy: this.running.size, inHand: this.queue.length + this.running.size,
                 done: this.stats.tasksDone, idleMs: this.stats.idleMs });
  }

  // ------------------------------------------------------------------ helpers
  #set(status) {
    this.status = status;
    this.onUpdate(this.snapshot());
  }

  snapshot() {
    return { status: this.status, threads: this.threads, jobActive: this.jobActive, jobSeq: this.jobSeq,
             queue: this.queue.length, running: this.running.size, index: this.index, ...this.stats,
             lastJob: this.lastJob || null };
  }

  #after(ms, fn) {
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms);
    this.timers.add(t);
  }

  #every(ms, fn) {
    const t = setInterval(fn, ms);
    this.timers.add(t);
  }

  #clearTimers() {
    for (const t of this.timers) { clearTimeout(t); clearInterval(t); }
    this.timers.clear();
  }
}
