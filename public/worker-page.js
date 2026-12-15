// Join page: connects this browser tab to the coordinator as a worker device.
import { DeviceClient } from '/shared/device-client.js';
import { ThreadPool } from '/shared/pool.js';

const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);

// One device per tab: the id survives a reload of this tab (sessionStorage) but two tabs are two devices.
function store(key, fallback) {
  try {
    let v = sessionStorage.getItem(key);
    if (!v) { v = fallback(); sessionStorage.setItem(key, v); }
    return v;
  } catch { return fallback(); }
}
const deviceId = params.get('id') || store('bg-device-id', () => 'b-' + crypto.getRandomValues(new Uint32Array(2)).join('-'));
const guessName = () => {
  const ua = navigator.userAgent;
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac/.test(ua) ? 'Mac'
    : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Device';
  return `${os}-${deviceId.slice(-4)}`;
};
let name = params.get('name') || (() => { try { return localStorage.getItem('bg-name'); } catch { return null; } })() || guessName();
$('name').value = name;

const cores = Math.max(1, navigator.hardwareConcurrency || 2);
const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/worker`;
const createPool = n => new ThreadPool(n, () => new Worker('/compute-worker.js', { type: 'module' }));

let client = null;
const STATUS_TEXT = {
  connecting: ['Connecting…', 'muted'], connected: ['Connected', 'ok'], calibrating: ['Measuring speed…', 'warn'],
  waiting: ['Connected — waiting for a job', 'ok'], working: ['Working', 'ok'], reconnecting: ['Reconnecting…', 'warn'],
  removed: ['Removed (fault injection)', 'bad'], stopped: ['Paused', 'muted'], idle: ['Idle', 'muted'],
};

function render(s) {
  const [text, cls] = STATUS_TEXT[s.status] || [s.status, 'muted'];
  const st = $('status');
  st.textContent = s.status === 'connected' && !s.jobActive ? STATUS_TEXT.waiting[0] : text;
  st.className = 'status ' + cls;
  $('threads').textContent = s.threads || '–';
  $('tasks').textContent = s.tasksDone;
  $('units').textContent = s.unitsDone;
  $('busy').textContent = `${s.running} / ${s.queue}`;
  $('calib').textContent = s.calibrationMs ? `${s.calibrationMs.toFixed(0)} ms` : '–';
  if (s.lastJob) $('last').textContent = s.lastJob.stopped ? 'Last job was stopped.'
    : `Last job finished in ${(s.lastJob.makespanMs / 1000).toFixed(2)} s.`;
  document.title = `Browser Grid — ${text}`;
}

function start() {
  client = new DeviceClient({ url: wsUrl, WebSocket, createPool, deviceId, name, cores,
                              userAgent: navigator.userAgent, onUpdate: render });
  client.start();
  $('toggle').textContent = 'Pause';
}

$('toggle').onclick = () => {
  if (client && !client.stopped) { client.stop(); $('toggle').textContent = 'Resume'; }
  else start();
};
$('name').onchange = () => {
  name = $('name').value.trim().slice(0, 40) || guessName();
  try { localStorage.setItem('bg-name', name); } catch { /* private mode */ }
  if (client && !client.stopped) { client.stop(); start(); }
};

// Screen Wake Lock keeps phones from sleeping mid-job. Some browsers allow it only over HTTPS.
let wakeLock = null;
async function keepAwake() {
  if (!('wakeLock' in navigator)) { $('wake').textContent = 'not supported'; return; }
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    $('wake').textContent = 'on';
    $('wake').className = 'ok';
    wakeLock.addEventListener('release', () => { $('wake').textContent = 'released'; $('wake').className = 'warn'; });
  } catch (e) {
    $('wake').textContent = window.isSecureContext ? 'blocked' : 'needs HTTPS';
    $('wake').className = 'warn';
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && (!wakeLock || wakeLock.released)) keepAwake();
});
keepAwake();

window.browserGrid = { get state() { return client?.snapshot(); }, deviceId };
start();
