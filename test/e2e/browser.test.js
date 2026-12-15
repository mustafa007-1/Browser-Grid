// Real-browser test: headless Chrome tabs open the join page and become worker devices (module Web
// Workers, WebSocket, binary results), a dashboard tab watches. The output must match the serial run.
//   CHROME_PATH=/path/to/chrome npm run test:e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createServer, Coordinator } from '../../coordinator/server.js';
import { makeJob, Aggregator } from '../../coordinator/job.js';
import { computeUnits, totalUnits } from '../../shared/kernels.js';

const CHROME = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
  .find(p => existsSync(p));
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(cond, timeoutMs = 60000) {
  const t0 = Date.now();
  while (!(await cond())) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${cond.toString().slice(0, 120)}`);
    await sleep(50);
  }
}
function serialHash(spec) {
  const job = makeJob(spec);
  const agg = new Aggregator(job);
  agg.place(0, totalUnits(job), computeUnits(job, 0, totalUnits(job)).pixels);
  return agg.hash();
}

test('browser devices compute a job that matches the serial result', { skip: !CHROME && 'no Chrome found (set CHROME_PATH)' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bg-e2e-'));
  const coordinator = new Coordinator({ resultsDir: dir, checkpointDir: join(dir, 'ck'), log: () => {} });
  const srv = await createServer({ port: 0, host: '127.0.0.1', coordinator });
  const base = `http://127.0.0.1:${srv.port}`;
  const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ['--no-proxy-server'] });
  t.after(async () => { await browser.close(); await srv.close(); rmSync(dir, { recursive: true, force: true }); });

  const errors = [];
  const ctx = await browser.newContext();
  const open = async path => {
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(`${path}: ${e.message}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`${path}: ${m.text()}`); });
    await page.goto(base + path);
    return page;
  };
  const dash = await open('/dashboard');
  const workers = [await open('/join?name=tab-a'), await open('/join?name=tab-b')];
  await waitFor(() => coordinator.sched.devices.size === 2 && [...coordinator.sched.devices.values()].every(d => d.calibration));

  // job 1: everything in the browser, verified against the serial hash
  const JOB = { kind: 'mandelbrot', width: 320, height: 320, maxIter: 2000 };
  const r = await fetch(`${base}/api/job`, { method: 'POST', headers: { 'content-type': 'application/json' },
                                             body: JSON.stringify({ job: JOB, sched: { chunk: 8 }, label: 'e2e' }) });
  assert.equal(r.status, 200);
  await waitFor(() => coordinator.current.finished);
  const s = coordinator.summary(coordinator.current);
  assert.equal(s.hash, serialHash(JOB));
  assert.equal(s.devices.filter(d => d.unitsDone > 0).length, 2, 'both tabs contributed');
  assert.match(await workers[0].textContent('#status'), /waiting|Connected/i);
  await waitFor(async () => /tab-a/.test(await dash.textContent('#devices')));
  await waitFor(async () => /e2e/.test(await dash.textContent('#history')));

  // every row of the dashboard canvas was painted (the empty canvas is filled with #111)
  const painted = await dash.evaluate(() => {
    const c = document.getElementById('image');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (!(d[i] === 17 && d[i + 1] === 17 && d[i + 2] === 17)) n++;
    return n / (c.width * c.height);
  });
  assert.ok(painted > 0.97, `dashboard image is drawn (${(painted * 100).toFixed(1)}% painted)`);
  if (process.env.SCREENSHOT_DIR) await dash.screenshot({ path: join(process.env.SCREENSHOT_DIR, 'dashboard.png'), fullPage: true });

  // job 2: a tab is closed mid-job (like a phone leaving); the other tab finishes it
  const BIG = { kind: 'mandelbrot', width: 512, height: 512, maxIter: 12000 };
  coordinator.startJob({ job: BIG, sched: { chunk: 8 } });
  await waitFor(() => coordinator.sched.progress().fraction > 0.2);
  await workers[1].close();
  await waitFor(() => coordinator.current.finished, 120000);
  const s2 = coordinator.summary(coordinator.current);
  assert.equal(s2.hash, serialHash(BIG));
  assert.ok(s2.devices.some(d => d.active === false), 'closed tab recorded as departed');

  assert.deepEqual(errors, []);
});
