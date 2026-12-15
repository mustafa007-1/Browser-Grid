// Browser Grid coordinator: HTTP server for the pages, WebSockets for workers (/ws/worker) and
// dashboards (/ws/dash), a small JSON API for the experiment runner, and the job life cycle.
//   node coordinator/server.js [--port 8080] [--cert cert.pem --key key.pem] [--resume] [--token T | --no-token]
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import { readFileSync, writeFileSync, existsSync, statSync, appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { join, extname, dirname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { randomBytes } from 'node:crypto';
import { Scheduler, SCHED_DEFAULTS, POLICIES } from './scheduler.js';
import { makeJob, Aggregator } from './job.js';
import { saveCheckpoint, loadCheckpoint } from './checkpoint.js';
import { computeUnits, totalUnits, bytesPerUnit } from '../shared/kernels.js';
import { MSG, decodeResult, encodeBand } from '../shared/protocol.js';
import { loadReference, parseArgs } from '../bench/reference.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MAX_THREADS = 16;
// Fixed calibration task: every device renders it with all its threads; the coordinator renders
// it once on one thread. speed_i = refMs / ms_i, and S_ideal = sum of speed_i over the devices used.
export const CALIBRATION_JOB = Object.freeze({ kind: 'mandelbrot', width: 384, height: 384, maxIter: 5000,
                                               cx: -0.75, cy: 0, span: 3 });

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
               '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json',
               '.png': 'image/png', '.ico': 'image/x-icon' };
const STATIC = [
  ['/shared/', join(ROOT, 'shared')],
  ['/vendor/chart.umd.js', join(ROOT, 'node_modules/chart.js/dist/chart.umd.js')],
  ['/', join(ROOT, 'public')],
];

export class Coordinator {
  constructor({ resultsDir = join(ROOT, 'results'), checkpointDir = join(ROOT, 'checkpoints'),
                checkpointEveryMs = 5000, now = () => Date.now(), log = console.log } = {}) {
    this.sched = new Scheduler();
    this.sockets = new Map();      // deviceId -> ws
    this.dashboards = new Set();
    this.resultsDir = resultsDir;
    this.checkpointDir = checkpointDir;
    this.checkpointEveryMs = checkpointEveryMs;
    this.now = now;
    this.log = log;
    this.seq = 0;
    this.current = null;           // running or last job
    this.history = [];
    this.timeline = [];
    this.refCalibrationMs = this.#measureReferenceCalibration();
    this.timer = setInterval(() => this.tick(), 250);
  }

  #measureReferenceCalibration() {
    computeUnits(CALIBRATION_JOB, 0, 16);                   // JIT warm-up
    let best = Infinity;                                     // best of 3: the least disturbed measurement
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      computeUnits(CALIBRATION_JOB, 0, CALIBRATION_JOB.height);
      best = Math.min(best, performance.now() - t0);
    }
    return best;
  }

  // ------------------------------------------------------------------ workers
  onWorkerConnection(ws, req) {
    let deviceId = null;
    const remote = req.socket.remoteAddress;
    ws.on('message', (data, isBinary) => {
      if (deviceId) this.sched.touch(deviceId, this.now());
      if (isBinary) return deviceId && this.#onResult(deviceId, data);
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === MSG.HELLO && !deviceId) deviceId = this.#onHello(ws, msg, remote);
      else if (deviceId) this.#onWorkerMessage(deviceId, msg);
    });
    ws.on('close', () => {
      if (!deviceId || this.sockets.get(deviceId) !== ws) return;
      this.sockets.delete(deviceId);
      this.sched.removeDevice(deviceId, this.now(), 'left');
      this.log(`device left: ${deviceId}`);
    });
  }

  #onHello(ws, msg, remote) {
    const id = String(msg.deviceId || '').slice(0, 64) || `dev-${Math.random().toString(36).slice(2, 10)}`;
    if (this.sockets.has(id)) {            // reconnect with the same id: drop the stale session
      this.sockets.get(id).close();
      this.sched.removeDevice(id, this.now(), 'reconnected');
    }
    const cores = clampInt(msg.cores, 1, 256, 1);
    const dev = this.sched.addDevice(id, {
      name: String(msg.name || '').slice(0, 40) || `Device ${this.sched.joinOrder + 1}`,
      cores, threads: threadsFor(cores, this.current && !this.current.finished ? this.current.cfg.threadsPerDevice : 0), userAgent: String(msg.userAgent || '').slice(0, 200),
    }, this.now());
    dev.remote = remote;
    const c = this.current;
    if (c && !c.finished && c.fault?.sitOut && c.fault.removedIds.includes(id)) dev.sitOutSeq = c.seq;
    this.sockets.set(id, ws);
    this.#send(ws, { type: MSG.WELCOME, workerId: id, index: dev.joinIndex, threads: dev.threads, ...this.#jobMessage() });
    this.#send(ws, { type: MSG.CALIBRATE, job: CALIBRATION_JOB, start: 0, count: CALIBRATION_JOB.height });
    this.log(`device joined: ${dev.name} (${cores} cores) from ${remote}`);
    return id;
  }

  #jobMessage() {
    const c = this.current;
    if (!c || c.finished) return { job: null };
    return { job: c.job, jobSeq: c.seq, prefetch: c.cfg.prefetch, threadsCap: c.cfg.threadsPerDevice };
  }

  #onWorkerMessage(id, msg) {
    const now = this.now();
    switch (msg.type) {
      case MSG.CALIBRATED: {
        const dev = this.sched.devices.get(id);
        const ms = Number(msg.ms);
        if (dev && Number.isFinite(ms) && ms > 0) {
          dev.calibration = { ms, threads: clampInt(msg.threads, 1, 256, 1), speed: this.refCalibrationMs / ms };
        }
        break;
      }
      case MSG.REQUEST: {
        const n = clampInt(msg.n, 1, 64, 1);
        const tasks = this.sched.request(id, n, now);
        this.#send(this.sockets.get(id), { type: MSG.TASKS, jobSeq: this.current?.seq ?? 0, tasks });
        break;
      }
      case MSG.HEARTBEAT:
        this.sched.heartbeat(id, { idleMs: Number(msg.idleMs) }, now);
        break;
      default:
        break;
    }
  }

  #onResult(deviceId, data) {
    const c = this.current;
    let r;
    try { r = decodeResult(data); } catch { return; }
    if (!c || c.finished || r.jobSeq !== c.seq) return;
    c.bytesIn += data.byteLength;
    const task = this.sched.job.tasks.get(r.taskId);
    if (!task) return;
    if (task.state !== 'done' && r.payload.byteLength !== task.count * c.agg.unitBytes) {
      c.invalidResults++;                   // malformed: ignore, the attempt will time out
      return;
    }
    const now = this.now();
    const out = this.sched.result(deviceId, r.jobSeq, r.taskId, r.attempt, r.computeMs, now);
    if (!out.accepted) {
      // a late copy of a finished task (speculation or timeout): results are deterministic, so it must
      // equal what was accepted. Comparing costs nothing and checks the devices against each other.
      if (out.reason === 'duplicate' && r.payload.byteLength === task.count * c.agg.unitBytes) {
        const off = task.start * c.agg.unitBytes;
        c.dupChecked++;
        if (Buffer.compare(Buffer.from(r.payload), Buffer.from(c.agg.buffer.subarray(off, off + r.payload.byteLength))) !== 0) {
          c.dupMismatch++;
          this.log(`WARNING: device ${deviceId} returned a different result for task ${r.taskId}`);
        }
      }
      return;
    }
    c.agg.place(task.start, task.count, r.payload);
    c.lastResultAt = now;
    c.progressLog.push({ t: now - c.startedAt, units: this.sched.job.unitsDone });
    for (const x of out.cancel) this.#send(this.sockets.get(x.deviceId), { type: MSG.CANCEL, jobSeq: c.seq, taskId: x.taskId });
    if (c.job.kind === 'mandelbrot' && this.dashboards.size) {
      const dev = this.sched.devices.get(deviceId);
      const band = encodeBand(c.seq, task.start, task.count, dev ? dev.joinIndex : 0, r.payload);
      for (const d of this.dashboards) d.send(band);
    }
    if (out.finished) this.#finishJob();
    else this.#maybeInjectFault();
  }

  // ------------------------------------------------------------------ jobs
  /** Start a job. spec = {job, sched, label, fault: {atFraction, devices, rejoinAfterMs}} */
  startJob(spec = {}, restored = null) {
    if (this.current && !this.current.finished) throw new Error('a job is already running');
    const job = makeJob(spec.job || {});
    const cfg = { ...SCHED_DEFAULTS, threadsPerDevice: 0, checkpoint: true };
    for (const [k, v] of Object.entries(spec.sched || {})) {
      if (!(k in cfg)) throw new Error(`unknown scheduler option "${k}"`);
      if (k === 'policy') { if (!POLICIES.includes(v)) throw new Error(`policy must be one of ${POLICIES}`); cfg.policy = v; }
      else if (typeof cfg[k] === 'boolean') cfg[k] = v === true || v === 'true';
      else cfg[k] = clampNum(v, 0, 1e7, cfg[k]);
    }
    cfg.chunk = Math.max(1, Math.round(cfg.chunk));
    cfg.maxChunk = Math.max(cfg.chunk, Math.round(cfg.maxChunk));
    const maxTaskBytes = 16 * 1024 * 1024;               // one result must fit comfortably in a WebSocket frame
    if (Math.max(cfg.chunk, cfg.policy === 'guided' ? cfg.maxChunk : 0) * bytesPerUnit(job) > maxTaskBytes) {
      throw new Error('chunk too large: one task would return more than 16 MiB');
    }
    const seq = ++this.seq;
    const now = this.now();
    for (const d of this.sched.devices.values()) d.threads = threadsFor(d.cores, cfg.threadsPerDevice);
    const agg = new Aggregator(job);
    if (restored) agg.buffer.set(restored.buffer);
    this.sched.startJob(seq, totalUnits(job), cfg, now, restored?.doneRanges || []);
    const eligible = this.sched.activeDevices();
    this.current = {
      seq, job, cfg, agg, label: String(spec.label || '').slice(0, 80), startedAt: now, lastResultAt: null,
      finished: false, bytesIn: 0, bytesOut: 0, invalidResults: 0, dupChecked: 0, dupMismatch: 0, lastCheckpoint: now,
      fault: spec.fault ? { atFraction: clampNum(spec.fault.atFraction, 0, 1, 0.5),
                            devices: clampInt(spec.fault.devices, 1, 64, 1),
                            rejoinAfterMs: clampInt(spec.fault.rejoinAfterMs, 0, 3_600_000, 0),
                            sitOut: spec.fault.sitOut === true, fired: false, victims: [], removedIds: [] } : null,
      startDevices: eligible.map(d => d.id), // a device capped to fewer threads than it calibrated with (E1) counts pro rata
      startSpeeds: eligible.map(d => d.calibration ? d.calibration.speed * Math.min(1, d.threads / d.calibration.threads) : null),
      startThreads: eligible.reduce((a, d) => a + d.threads, 0),
      reference: loadReference(job), resumed: Boolean(restored), progressLog: [],
    };
    this.timeline = [{ t: 0, units: this.sched.job.unitsDone }];
    for (const [id, ws] of this.sockets) {
      const d = this.sched.devices.get(id);
      this.#send(ws, { type: MSG.JOB, job, jobSeq: seq, prefetch: cfg.prefetch, threads: d.threads });
    }
    // dashboards learn about the job before its first band arrives (same socket, so order is kept)
    this.#broadcastDash({ type: 'state', state: this.state() });
    this.log(`job ${seq} started: ${job.kind} ${JSON.stringify(job)} policy=${cfg.policy} chunk=${cfg.chunk} ` +
             `prefetch=${cfg.prefetch} devices=${eligible.length}`);
    return this.summary(this.current);
  }

  stopJob() {
    const c = this.current;
    if (!c || c.finished) return null;
    c.finished = true;
    c.stopped = true;
    this.sched.job.finishedAt = this.now();
    this.#broadcastWorkers({ type: MSG.DONE, jobSeq: c.seq, stopped: true });
    const s = this.summary(c);
    this.history.push(s);
    return s;
  }

  #finishJob() {
    const c = this.current;
    c.finished = true;
    c.hash = c.agg.hash();
    c.value = c.agg.value();
    this.timeline.push({ t: this.sched.job.finishedAt - c.startedAt, units: this.sched.job.unitsDone });
    const startUnits = this.timeline[0]?.units ?? 0;
    try {                                   // progress-over-time curve, used for the fault-recovery plot (E6)
      const dir = join(this.resultsDir, 'timelines');
      mkdirSync(dir, { recursive: true });
      c.timelineFile = `timelines/${new Date().toISOString().replace(/[:.]/g, '-')}-job${c.seq}.json`;
      writeFileSync(join(this.resultsDir, c.timelineFile), JSON.stringify({ seq: c.seq, label: c.label,
        totalUnits: this.sched.job.totalUnits, fault: c.fault,
        points: [{ t: 0, units: startUnits }, ...c.progressLog] }));
    } catch (e) { this.log(`could not write timeline: ${e.message}`); }
    const s = this.summary(c);
    this.history.push(s);
    this.#broadcastWorkers({ type: MSG.DONE, jobSeq: c.seq, hash: c.hash, makespanMs: s.makespanMs });
    this.#broadcastDash({ type: 'state', state: this.state() });
    try {
      mkdirSync(this.resultsDir, { recursive: true });
      appendFileSync(join(this.resultsDir, 'jobs.jsonl'), JSON.stringify(s) + '\n');
    } catch (e) { this.log(`could not write jobs.jsonl: ${e.message}`); }
    try { rmSync(join(this.checkpointDir, 'current.json'), { force: true }); rmSync(join(this.checkpointDir, 'current.bin'), { force: true }); } catch { /* ignore */ }
    this.log(`job ${c.seq} done in ${(s.makespanMs / 1000).toFixed(2)} s, hash ${c.hash.slice(0, 16)}… ` +
             (s.hashMatch === null ? '(no reference)' : s.hashMatch ? 'MATCHES reference' : 'DOES NOT MATCH reference'));
  }

  summary(c) {
    const j = this.sched.job?.seq === c.seq ? this.sched.job : null;
    const end = j?.finishedAt ?? this.now();
    const makespanMs = end - c.startedAt;
    const devs = [...this.sched.devices.values()].filter(d => d.unitsDone > 0 || c.startDevices.includes(d.id));
    const devices = devs.map(d => ({ name: d.name, index: d.joinIndex, cores: d.cores, threads: d.threads,
      unitsDone: d.unitsDone, tasksDone: d.tasksDone, computeMs: Math.round(d.computeMs), idleMs: Math.round(d.idleMs),
      calibrationMs: d.calibration?.ms ?? null, speed: d.calibration?.speed ?? null, active: true }))
      .concat((j?.departed || []).map(d => ({ name: d.name, unitsDone: d.unitsDone, tasksDone: d.tasksDone,
        computeMs: Math.round(d.computeMs), idleMs: Math.round(d.idleMs), active: false, reason: d.reason })));
    const computeMsTotal = devices.reduce((a, d) => a + (d.computeMs || 0), 0);
    // S_ideal: what the devices present at the start could achieve together, from their calibration
    // speeds (measured relative to one coordinator thread). Unknown if any device was not calibrated yet.
    const sIdeal = c.startSpeeds.length && c.startSpeeds.every(v => v != null)
      ? c.startSpeeds.reduce((a, v) => a + v, 0) : null;
    const t1 = c.reference?.t1Ms ?? null;
    const speedup = c.finished && !c.stopped && t1 ? t1 / makespanMs : null;
    return {
      seq: c.seq, label: c.label, job: c.job, sched: c.cfg, startedAt: new Date(Date.now() - (this.now() - c.startedAt)).toISOString(),
      finished: c.finished, stopped: Boolean(c.stopped), resumed: c.resumed, makespanMs,
      progress: j ? this.sched.progress() : null, stats: j ? { ...j.stats } : null,
      // share of the available thread-time spent computing (the rest is communication, waiting and idling)
      utilisation: c.startThreads && makespanMs > 0 ? computeMsTotal / (makespanMs * c.startThreads) : null,
      duplicatesChecked: c.dupChecked, duplicateMismatches: c.dupMismatch,
      devicesAtStart: c.startDevices.length,
      threadsAtStart: c.startThreads, devices, timelineFile: c.timelineFile ?? null, bytesIn: c.bytesIn, invalidResults: c.invalidResults,
      hash: c.hash ?? null, value: c.value ?? null,
      reference: c.reference ? { t1Ms: c.reference.t1Ms, hash: c.reference.hash } : null,
      hashMatch: c.hash && c.reference ? c.hash === c.reference.hash : null,
      speedup, sIdeal, capacityEfficiency: speedup && sIdeal ? speedup / sIdeal : null,
      refCalibrationMs: this.refCalibrationMs,
      fault: c.fault ? { atFraction: c.fault.atFraction, devices: c.fault.devices, victims: c.fault.victims,
                         atMs: c.fault.atMs ?? null, rejoinAfterMs: c.fault.rejoinAfterMs, sitOut: c.fault.sitOut } : null,
    };
  }

  // ------------------------------------------------------------------ periodic work
  tick() {
    const now = this.now();
    const { lost, cancel } = this.sched.tick(now);
    for (const id of lost) {
      this.log(`device lost (no heartbeat): ${id}`);
      this.sockets.get(id)?.terminate();
      this.sockets.delete(id);
    }
    const c = this.current;
    for (const x of cancel) this.#send(this.sockets.get(x.deviceId), { type: MSG.CANCEL, jobSeq: c?.seq, taskId: x.taskId });
    if (c && !c.finished) {
      this.timeline.push({ t: now - c.startedAt, units: this.sched.job.unitsDone });
      if (this.timeline.length > 2400) this.timeline.splice(0, this.timeline.length - 2400);
      this.#maybeInjectFault();
      if (c.cfg.checkpoint && this.checkpointEveryMs > 0 && now - c.lastCheckpoint >= this.checkpointEveryMs) {
        c.lastCheckpoint = now;
        try {
          saveCheckpoint(this.checkpointDir, { job: c.job, cfg: c.cfg, label: c.label,
            doneRanges: this.sched.doneRanges(), buffer: c.agg.buffer });
        } catch (e) { this.log(`checkpoint failed: ${e.message}`); }
      }
    }
    if (this.dashboards.size) this.#broadcastDash({ type: 'state', state: this.state() });
  }

  #maybeInjectFault() {
    const c = this.current;
    const f = c.fault;
    if (!f || f.fired || this.sched.job.unitsDone / this.sched.job.totalUnits < f.atFraction) return;
    f.fired = true;
    f.atMs = this.now() - c.startedAt;
    // prefer devices holding work (the interesting case); newest first
    const active = this.sched.activeDevices();
    const busy = active.filter(d => d.inflight.size > 0);
    const victims = (busy.length >= f.devices ? busy : active).slice(-f.devices);
    for (const d of victims) {
      f.victims.push(d.name);
      f.removedIds.push(d.id);
      this.log(`fault injection: removing ${d.name}`);
      this.#send(this.sockets.get(d.id), { type: MSG.LEAVE, rejoinAfterMs: f.rejoinAfterMs });
      this.sched.removeDevice(d.id, this.now(), 'injected');
      const ws = this.sockets.get(d.id);
      this.sockets.delete(d.id);
      setTimeout(() => ws?.close(), 50);
    }
  }

  state() {
    const c = this.current;
    return {
      now: Date.now(), refCalibrationMs: this.refCalibrationMs,
      devices: [...this.sched.devices.values()].sort((a, b) => a.joinIndex - b.joinIndex).map(d => ({
        id: d.id, name: d.name, index: d.joinIndex, cores: d.cores, threads: d.threads, inflight: d.inflight.size,
        unitsDone: d.unitsDone, tasksDone: d.tasksDone, msPerUnit: d.msPerUnit, idleMs: Math.round(d.idleMs),
        calibration: d.calibration, eligible: this.sched.job ? this.sched.isEligible(d) : true,
        lastSeenMs: Date.now() - (this.now() - d.lastSeen) })),
      job: c ? this.summary(c) : null,
      timeline: c ? this.timeline.filter((_, i) => i % 2 === 0) : [],
      history: this.history.slice(-30),
    };
  }

  onDashboardConnection(ws) {
    this.dashboards.add(ws);
    ws.on('close', () => this.dashboards.delete(ws));
    this.#send(ws, { type: 'state', state: this.state() });
    const c = this.current;
    if (c && c.job.kind === 'mandelbrot') {
      for (const t of this.sched.job.tasks.values()) {   // replay finished bands for a late dashboard
        if (t.state !== 'done') continue;
        const dev = this.sched.devices.get(t.doneBy);
        const off = t.start * c.agg.unitBytes;
        ws.send(encodeBand(c.seq, t.start, t.count, dev ? dev.joinIndex : 0,
                           c.agg.buffer.subarray(off, off + t.count * c.agg.unitBytes)));
      }
    }
  }

  #send(ws, msg) {
    if (!ws || ws.readyState !== 1) return;
    const text = JSON.stringify(msg);
    if (this.current && msg.type === MSG.TASKS) this.current.bytesOut += text.length;
    ws.send(text);
  }

  #broadcastWorkers(msg) { for (const ws of this.sockets.values()) this.#send(ws, msg); }
  #broadcastDash(msg) { for (const ws of this.dashboards) this.#send(ws, msg); }

  close() {
    clearInterval(this.timer);
    for (const ws of this.sockets.values()) ws.terminate();
    for (const ws of this.dashboards) ws.terminate();
  }
}

/** Threads a device uses: all its cores (at most 16), or fewer if the job caps it (experiment E1). */
function threadsFor(cores, cap) {
  return Math.max(1, Math.min(cores, MAX_THREADS, cap > 0 ? cap : Infinity));
}

function clampInt(v, lo, hi, dflt) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}
function clampNum(v, lo, hi, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
}

// ------------------------------------------------------------------ HTTP + WebSocket server
export function lanUrls(port, secure) {
  const out = [];
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs || []) if (a.family === 'IPv4' && !a.internal) out.push(`${secure ? 'https' : 'http'}://${a.address}:${port}`);
  }
  return out;
}

function serveStatic(req, res) {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path === '/' || path === '/join') path = '/join.html';
  if (path === '/dashboard') path = '/dashboard.html';
  for (const [prefix, dir] of STATIC) {
    if (!path.startsWith(prefix)) continue;
    const file = prefix.endsWith('.js') ? dir : normalize(join(dir, path.slice(prefix.length)));
    if (file !== dir && !file.startsWith(dir + sep)) break;    // no path traversal
    if (!existsSync(file) || !statSync(file).isFile()) break;
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(readFileSync(file));
    return true;
  }
  return false;
}

async function readBody(req, limit = 64 * 1024) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new Error('request body too large');
  }
  return body ? JSON.parse(body) : {};
}

/**
 * token: if set, starting or stopping jobs needs it (header x-grid-token or ?token=). Joining and
 * watching do not. The CLI makes a random one and prints it inside the dashboard link, so other people
 * on the same Wi-Fi can contribute but cannot start or stop jobs.
 */
export function createServer({ port = 8080, host = '0.0.0.0', cert, key, coordinator, token = null } = {}) {
  const coord = coordinator || new Coordinator();
  const secure = Boolean(cert && key);
  const handler = async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    try {
      if (url.pathname === '/api/state' && req.method === 'GET') return json(200, coord.state());
      if (url.pathname === '/api/history' && req.method === 'GET') return json(200, coord.history);
      if (url.pathname === '/api/urls' && req.method === 'GET') return json(200, { urls: lanUrls(server.address().port, secure) });
      if (url.pathname.startsWith('/api/job/') && req.method === 'GET') {
        const seq = Number(url.pathname.split('/').pop());
        const c = coord.current?.seq === seq ? coord.summary(coord.current) : coord.history.find(h => h.seq === seq);
        return c ? json(200, c) : json(404, { error: 'no such job' });
      }
      if (req.method === 'POST' && token && (req.headers['x-grid-token'] || url.searchParams.get('token')) !== token) {
        return json(403, { error: 'this action needs the coordinator token (open the dashboard link the coordinator printed)' });
      }
      if (url.pathname === '/api/job' && req.method === 'POST') return json(200, coord.startJob(await readBody(req)));
      if (url.pathname === '/api/stop' && req.method === 'POST') return json(200, coord.stopJob() || { stopped: false });
      if (url.pathname === '/api/qr.svg' && req.method === 'GET') {
        const text = url.searchParams.get('text') || '';
        res.writeHead(200, { 'content-type': 'image/svg+xml' });
        return res.end(await QRCode.toString(text.slice(0, 300), { type: 'svg', margin: 1 }));
      }
      if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
      if (req.method === 'GET' && serveStatic(req, res)) return;
      json(404, { error: 'not found' });
    } catch (e) {
      json(400, { error: e.message });
    }
  };
  const server = secure ? https.createServer({ cert: readFileSync(cert), key: readFileSync(key) }, handler)
                        : http.createServer(handler);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path !== '/ws/worker' && path !== '/ws/dash') return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => {
      if (path === '/ws/worker') coord.onWorkerConnection(ws, req);
      else coord.onDashboardConnection(ws);
    });
  });
  server.on('close', () => coord.close());
  return new Promise(resolve => server.listen(port, host, () => resolve({ server, coordinator: coord, secure,
    port: server.address().port, close: () => new Promise(r => { coord.close(); wss.close(); server.close(r); }) })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const coordinator = new Coordinator();
  const token = args['no-token'] ? null : (typeof args.token === 'string' ? args.token : randomBytes(9).toString('base64url'));
  const { port, secure } = await createServer({ port: Number(args.port || 8080), cert: args.cert, key: args.key,
                                                coordinator, token });
  console.log(`Browser Grid coordinator on port ${port} (${secure ? 'HTTPS' : 'HTTP'})`);
  console.log(`  reference calibration: ${coordinator.refCalibrationMs.toFixed(0)} ms on one thread`);
  const q = token ? `?token=${token}` : '';
  console.log(`  dashboard (this laptop): ${secure ? 'https' : 'http'}://localhost:${port}/dashboard${q}`);
  for (const u of lanUrls(port, secure)) console.log(`  join (phones, laptops):  ${u}/join`);
  if (token) console.log(`  token for the experiment runner: --token ${token}`);
  if (args.resume) {
    const ck = loadCheckpoint(coordinator.checkpointDir);
    if (ck) {
      const s = coordinator.startJob({ job: ck.job, sched: { ...ck.cfg }, label: ck.label }, ck);
      console.log(`  resumed job ${s.seq} from checkpoint (${ck.doneRanges.reduce((a, r) => a + r[1], 0)} units already done)`);
    } else console.log('  no checkpoint to resume');
  }
}
