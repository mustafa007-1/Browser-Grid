// Dashboard: live image, device table, throughput chart, job controls and run history.
import { decodeBand } from '/shared/protocol.js';

const $ = id => document.getElementById(id);
const TOKEN = new URLSearchParams(location.search).get('token') || '';
const authHeaders = { 'content-type': 'application/json', 'x-grid-token': TOKEN };
const fmt = (x, d = 2) => (x == null || !Number.isFinite(x) ? '–' : x.toFixed(d));
const DEVICE_HUES = [210, 25, 140, 280, 50, 330, 180, 0, 95, 250, 15, 160];

// ---------------------------------------------------------------- image
const canvas = $('image');
const ctx = canvas.getContext('2d');
let image = null;          // {seq, width, height, values: Uint8Array, owner: Uint8Array, imgData}
const palette = new Uint8ClampedArray(256 * 3);
for (let i = 1; i < 256; i++) {          // smooth blue-gold palette; 0 = inside the set (black)
  const t = i / 255;
  palette[i * 3] = 255 * Math.min(1, 9 * (1 - t) * t * t * t + 2.4 * t * t);
  palette[i * 3 + 1] = 255 * Math.min(1, 15 * (1 - t) * (1 - t) * t * t + 0.6 * t);
  palette[i * 3 + 2] = 255 * Math.min(1, 8.5 * (1 - t) ** 3 * t + 0.9 * t);
}
function hsl(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = n => { const k = (n + h / 30) % 12; return 255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))); };
  return [f(0), f(8), f(4)];
}

function ensureImage(seq, job) {
  if (image && image.seq === seq) return image;
  canvas.width = job.width; canvas.height = job.height;
  image = { seq, width: job.width, height: job.height, values: new Uint8Array(job.width * job.height),
            owner: new Uint8Array(job.height).fill(255), imgData: ctx.createImageData(job.width, job.height) };
  ctx.fillStyle = '#111'; ctx.fillRect(0, 0, job.width, job.height);
  return image;
}

function paintRows(start, count) {
  const { width, values, owner, imgData } = image;
  const px = imgData.data;
  const byDevice = $('colorBy').value === 'device';
  for (let y = start; y < start + count; y++) {
    const [hr, hg, hb] = byDevice ? hsl(DEVICE_HUES[owner[y] % DEVICE_HUES.length], 0.65, 0.5) : [0, 0, 0];
    for (let x = 0; x < width; x++) {
      const v = values[y * width + x];
      const o = (y * width + x) * 4;
      if (byDevice) {
        const k = v === 0 ? 0.15 : 0.45 + 0.55 * (v / 255);
        px[o] = hr * k; px[o + 1] = hg * k; px[o + 2] = hb * k;
      } else {
        px[o] = palette[v * 3]; px[o + 1] = palette[v * 3 + 1]; px[o + 2] = palette[v * 3 + 2];
      }
      px[o + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0, 0, start, width, count);
}

$('colorBy').onchange = () => { if (image) paintRows(0, image.height); };

// ---------------------------------------------------------------- chart
const chart = new Chart($('chart'), {
  type: 'line',
  data: { labels: [], datasets: [{ label: 'units/s', data: [], borderColor: '#1f5fbf', borderWidth: 2,
                                   pointRadius: 0, tension: 0.25, fill: false }] },
  options: { animation: false, maintainAspectRatio: false, plugins: { legend: { display: false } },
             scales: { x: { type: 'linear', title: { display: true, text: 's' } }, y: { beginAtZero: true } } },
});

function updateChart(timeline) {
  // rate over a sliding 1 s window ending at each sample (samples arrive every ~0.5 s: the coordinator sends every other 250 ms tick)
  const pts = [];
  let j = 0;
  for (let i = 1; i < timeline.length; i++) {
    const b = timeline[i];
    while (j < i - 1 && timeline[j + 1].t <= b.t - 1000) j++;
    const a = timeline[j];
    const dt = (b.t - a.t) / 1000;
    if (dt > 0) pts.push({ x: b.t / 1000, y: (b.units - a.units) / dt });
  }
  chart.data.datasets[0].data = pts;
  chart.update('none');
}

// ---------------------------------------------------------------- state
let currentJob = null;
function renderState(st) {
  const j = st.job;
  currentJob = j;
  // devices
  $('devices').innerHTML = st.devices.map(d => {
    const hue = DEVICE_HUES[d.index % DEVICE_HUES.length];
    const [r, g, b] = hsl(hue, 0.65, 0.5).map(Math.round);
    return `<tr${d.eligible ? '' : ' class="muted"'}>
      <td><span class="swatch" style="background:rgb(${r},${g},${b})"></span>${esc(d.name)}</td>
      <td class="num">${d.threads}/${d.cores}</td>
      <td class="num">${d.calibration ? fmt(d.calibration.speed) + '×' : '…'}</td>
      <td class="num">${d.inflight}</td><td class="num">${d.tasksDone}</td><td class="num">${d.unitsDone}</td>
      <td class="num">${fmt(d.msPerUnit, 1)}</td><td class="num">${fmt(d.idleMs / 1000, 1)} s</td></tr>`;
  }).join('') || '<tr><td colspan="8" class="muted">No devices yet — open the join link on a phone or laptop.</td></tr>';
  // job
  if (j) {
    const p = j.progress;
    const frac = p ? p.fraction : 0;
    $('pct').textContent = `${(frac * 100).toFixed(1)}%`;
    $('bar').style.width = `${frac * 100}%`;
    $('elapsed').textContent = `${(j.makespanMs / 1000).toFixed(1)} s`;
    $('speedup').textContent = j.speedup ? `${fmt(j.speedup)}×` : '–';
    $('sideal').textContent = j.sIdeal ? `${fmt(j.sIdeal)}×` : '–';
    const s = j.stats || {};
    const hashNote = j.hashMatch === null ? (j.finished && !j.stopped ? 'no reference to check against' : '')
      : j.hashMatch ? '<span class="ok">output matches the serial reference ✓</span>'
      : '<span class="bad">output does NOT match the reference</span>';
    $('jobInfo').innerHTML = `Job ${j.seq} · ${j.job.kind} · ${j.sched.policy}, chunk ${j.sched.chunk}, prefetch ${j.sched.prefetch}` +
      ` · reassigned ${s.reassigned ?? 0}, timeouts ${s.timeouts ?? 0}, speculative ${s.speculative ?? 0}, duplicates ${s.duplicates ?? 0}` +
      (j.stopped ? ' · <span class="warn">stopped</span>' : '') + (hashNote ? ` · ${hashNote}` : '');
    $('mcValue').textContent = j.job.kind === 'montecarlo' && j.value ? `π ≈ ${j.value.toFixed(8)}` : '';
    if (j.job.kind === 'mandelbrot') ensureImage(j.seq, j.job);
    $('startBtn').disabled = !j.finished;
    $('stopBtn').disabled = j.finished;
  } else {
    $('stopBtn').disabled = true;
  }
  updateChart(st.timeline);
  $('history').innerHTML = st.history.slice().reverse().map(h => `<tr>
    <td>${h.seq}</td><td>${esc(h.label || '')}</td><td>${h.sched.policy}</td><td class="num">${h.sched.chunk}</td>
    <td class="num">${h.sched.prefetch}</td><td class="num">${h.devicesAtStart}</td>
    <td class="num">${fmt(h.makespanMs / 1000)}</td><td class="num">${fmt(h.speedup)}</td>
    <td class="num">${fmt(h.sIdeal)}</td><td class="num">${fmt(h.capacityEfficiency)}</td>
    <td class="num">${h.stats?.reassigned ?? ''}</td><td class="num">${h.stats?.speculative ?? ''}</td>
    <td>${h.stopped ? '<span class="warn">stopped</span>' : h.hashMatch === null ? '<span class="muted">' + (h.hash || '').slice(0, 10) + '</span>'
      : h.hashMatch ? '<span class="ok">match</span>' : '<span class="bad">MISMATCH</span>'}</td></tr>`).join('');
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------- socket
function connect() {
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/dash`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => { $('conn').textContent = 'live'; $('conn').className = 'sub ok'; };
  ws.onclose = () => { $('conn').textContent = 'disconnected — retrying'; $('conn').className = 'sub bad'; setTimeout(connect, 1500); };
  ws.onmessage = ev => {
    if (typeof ev.data !== 'string') {
      const b = decodeBand(ev.data);
      if (!currentJob || b.jobSeq !== currentJob.seq || currentJob.job.kind !== 'mandelbrot') return;
      const img = ensureImage(b.jobSeq, currentJob.job);
      img.values.set(b.pixels, b.start * img.width);
      img.owner.fill(b.deviceIndex, b.start, b.start + b.count);
      paintRows(b.start, b.count);
      return;
    }
    const msg = JSON.parse(ev.data);
    if (msg.type === 'state') renderState(msg.state);
  };
}

// ---------------------------------------------------------------- controls
const num = id => Number($(id).value);
function syncKind() {
  const mc = $('kind').value === 'montecarlo';
  document.querySelectorAll('.mb').forEach(e => (e.hidden = mc));
  document.querySelectorAll('.mc').forEach(e => (e.hidden = !mc));
}
$('kind').onchange = syncKind;

$('startBtn').onclick = async () => {
  const kind = $('kind').value;
  const job = kind === 'mandelbrot'
    ? { kind, width: num('width'), height: num('height'), maxIter: num('maxIter') }
    : { kind, blocks: num('blocks'), samplesPerBlock: num('samplesPerBlock') };
  const body = { job, label: $('label').value,
    sched: { policy: $('policy').value, chunk: num('chunk'), prefetch: num('prefetch'),
             threadsPerDevice: num('threadsPerDevice'), maxDevices: num('maxDevices'),
             speculative: $('speculative').value === 'true' } };
  if ($('faultAt').value !== '') body.fault = { atFraction: num('faultAt') / 100, devices: 1, rejoinAfterMs: num('rejoin') * 1000, sitOut: true };
  const r = await fetch('/api/job', { method: 'POST', headers: authHeaders, body: JSON.stringify(body) });
  const out = await r.json();
  $('msg').textContent = r.ok ? `job ${out.seq} started` : out.error;
  $('msg').className = r.ok ? 'muted' : 'bad';
};
$('stopBtn').onclick = async () => {
  const r = await fetch('/api/stop', { method: 'POST', headers: authHeaders });
  if (!r.ok) { $('msg').textContent = (await r.json()).error; $('msg').className = 'bad'; }
};

async function setupJoinLink() {
  const { urls } = await (await fetch('/api/urls')).json();
  const here = location.origin;
  const list = urls.length ? urls : [here];
  $('urlPick').innerHTML = list.map(u => `<option>${esc(u)}</option>`).join('');
  const show = () => {
    const url = `${$('urlPick').value}/join`;
    $('joinLink').href = url; $('joinLink').textContent = url;
    $('qr').src = `/api/qr.svg?text=${encodeURIComponent(url)}`;
  };
  $('urlPick').onchange = show;
  show();
}

syncKind();
setupJoinLink();
connect();
