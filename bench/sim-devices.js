// Simulated worker devices: the same DeviceClient the browser uses, with worker_threads instead of
// Web Workers. Used by the tests and for rehearsing experiments without phones.
//   node bench/sim-devices.js --url ws://localhost:8080/ws/worker --devices 3 --threads 1 --slowdown 1,2,4
import { Worker } from 'node:worker_threads';
import WebSocket from 'ws';
import { DeviceClient } from '../shared/device-client.js';
import { ThreadPool } from '../shared/pool.js';
import { parseArgs } from './reference.js';
import { fileURLToPath } from 'node:url';

const THREAD_FILE = new URL('./node-thread.js', import.meta.url);

/** worker_threads Worker wrapped to look like a Web Worker (onmessage receives {data}). */
function spawnThread(slowdown) {
  const w = new Worker(THREAD_FILE, { workerData: { slowdown } });
  const wrapper = {
    onmessage: null,
    postMessage: m => w.postMessage(m),
    terminate: () => w.terminate(),
  };
  w.on('message', data => wrapper.onmessage?.({ data }));
  w.unref();
  return wrapper;
}

/**
 * Start one simulated device. Options: url, name, cores (threads it reports), slowdown, deviceId.
 * Returns the DeviceClient (call .stop() to remove it, like closing the tab).
 */
export function startSimDevice({ url, name, cores = 1, slowdown = 1, deviceId, onUpdate } = {}) {
  const client = new DeviceClient({
    url, WebSocket, deviceId: deviceId || `sim-${name}-${Math.random().toString(36).slice(2, 8)}`,
    name, cores, userAgent: `node-sim slowdown=${slowdown}`, onUpdate,
    createPool: n => new ThreadPool(n, () => spawnThread(slowdown)),
  });
  client.start();
  return client;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const a = parseArgs(process.argv.slice(2));
  const url = a.url || 'ws://localhost:8080/ws/worker';
  const n = Number(a.devices || 2);
  const threads = Number(a.threads || 1);
  const slow = String(a.slowdown || '1').split(',').map(Number);
  const devices = [];
  for (let i = 0; i < n; i++) {
    const slowdown = slow[i % slow.length] || 1;
    devices.push(startSimDevice({ url, name: `sim${i + 1}${slowdown > 1 ? `-x${slowdown}` : ''}`, cores: threads, slowdown }));
  }
  console.log(`${n} simulated devices → ${url} (threads ${threads}, slowdown ${slow.join(',')})`);
  process.on('SIGINT', () => { devices.forEach(d => d.stop()); process.exit(0); });
}
