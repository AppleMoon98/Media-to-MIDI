/* app.js: the page. Sound work happens in engine.js. */
{
'use strict';
const $ = id => document.getElementById(id);
const SR = 22050, HOP = 256, KEYS = 88, FPS = SR / HOP;
const CORE = 1280, LEAD = 320;      // frames per stretch, and context on each side
const LONGEST = 1200;               // seconds
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const clock = s => { s = Math.max(0, Math.floor(s + 1e-6)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const keyName = m => NAMES[m % 12] + (Math.floor(m / 12) - 1);
const isBlack = m => [1, 3, 6, 8, 10].includes(m % 12);

/* ---------- settings, remembered in this browser ---------- */
const DEFAULTS = { fix: true, sens: 50, minlen: 60, lo: 21, hi: 108, prog: 0, grid: 'auto', src: 'midi' };
const GRIDS = { 8: 2, 16: 4, 32: 8, '8t': 3, '16t': 6 };   // lines per beat for a grid picked by hand
const conf = { ...DEFAULTS };
const adopt = o => {
  if (!o || typeof o !== 'object') return;
  for (const k in DEFAULTS) if (typeof o[k] === typeof DEFAULTS[k] && (typeof o[k] !== 'number' || Number.isFinite(o[k]))) conf[k] = o[k];
  conf.sens = clamp(conf.sens, 0, 100); conf.minlen = clamp(conf.minlen, 0, 400);
  conf.lo = clamp(conf.lo, 21, 108); conf.hi = clamp(conf.hi, conf.lo, 108);
  if (!(conf.grid in GRIDS) && conf.grid !== 'off') conf.grid = 'auto';
};
try { adopt(JSON.parse(localStorage.getItem('sound-to-midi'))); } catch { /* storage may be off */ }
const remember = () => { try { localStorage.setItem('sound-to-midi', JSON.stringify(conf)); } catch { /* same */ } };

/* ---------- workers ---------- */
const bytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
const floats = b64 => new Float32Array(bytes(b64).buffer);
const crew = (() => {
  const kit = { wasm: bytes(ENGINE_DATA.wasm), weights: floats(ENGINE_DATA.weights), clf: ENGINE_DATA.judge ? floats(ENGINE_DATA.judge) : null };
  const cores = navigator.hardwareConcurrency || 2, size = clamp(cores - 1, Math.min(2, cores), 6);
  const hands = [], queue = [];
  let url = '', serial = 0;
  const direct = () => {            // no workers here: same code, same thread
    const a = { onmessage: null, postMessage: d => setTimeout(() => b.onmessage({ data: d }), 0), terminate() {} };
    const b = { onmessage: null, postMessage: d => a.onmessage({ data: d }) };
    engineMain(b);
    return a;
  };
  function hire(w) {
    const h = { w, task: null, ready: false };
    const start = () => {
      h.w.onmessage = ev => {
        const { id, out, error } = ev.data;
        if (id === 0) { if (error) { fail(error); return; } h.ready = true; next(); return; }
        const t = h.task;
        h.task = null;
        if (t && t.id === id) error ? t.no(new Error(error)) : t.ok(out);
        next();
      };
      h.w.postMessage({ id: 0, cmd: 'init', args: kit });
    };
    const fail = why => {           // blocked or broken worker: carry on without it
      if (h.ready || h.direct) { const t = h.task; h.task = null; if (t) t.no(new Error(String(why))); return; }
      h.direct = true;
      h.w = direct();
      start();
    };
    if (w.addEventListener) w.addEventListener('error', e => { e.preventDefault(); fail(e.message || 'worker'); });
    start();
    hands.push(h);
  }
  function grow(n) {
    while (hands.length < n) {
      try {
        url ||= URL.createObjectURL(new Blob([`(${engineMain})(self)`], { type: 'text/javascript' }));
        hire(new Worker(url));
      } catch { hire(direct()); }
      if (hands[0].direct) break;
    }
  }
  function next() {
    for (const h of hands) {
      if (!h.ready || h.task || !queue.length) continue;
      let i = queue.findIndex(t => t.lane === lane);
      if (i < 0) i = 0;
      h.task = queue.splice(i, 1)[0];
      const args = h.task.args(), own = args.pcm || args.x;   // these two are fresh copies, so hand them over
      h.w.postMessage({ id: h.task.id, cmd: h.task.cmd, args }, own ? [own.buffer] : []);
    }
  }
  let lane = '';
  return {
    size,
    warm: () => grow(1),
    prefer(l) { lane = l; },
    forget(job) { for (let i = queue.length - 1; i >= 0; i--) if (queue[i].job !== job) queue.splice(i, 1)[0].no(new Error('stale')); },
    /* args is a function so that long inputs are only copied when their turn comes */
    run(cmd, args, { many = false, job = null, lane: l = '' } = {}) {
      grow(many ? size : 1);
      return new Promise((ok, no) => { queue.push({ id: ++serial, cmd, args, ok, no, job, lane: l }); next(); });
    },
  };
})();

/* ---------- the current file ---------- */
let job = null, notes = [], tempo = { bpm: 120, beat: 0.5, phase: 0, bar: 0, sure: false }, jobs = 0;   // tempo: the rhythm heard, or a stand-in
const onGrid = () => conf.grid in GRIDS || (conf.grid === 'auto' && tempo.sure);
const muted = new Map();            // notes the person took out: "key:frame" -> true
const mode = () => (conf.fix ? 'on' : 'off');
const result = () => job && job.res[mode()];
const status = t => { $('status').textContent = t; };
function say(t) { $('say').textContent = t; $('say').hidden = !t; }

function mixdown(audio, limit) {
  const n = Math.min(audio.length, limit), c = audio.numberOfChannels;
  const L = audio.getChannelData(0);
  if (c === 1) return L.slice(0, n);
  const m = new Float32Array(n), power = [];
  let mix = 0;
  for (let j = 0; j < c; j++) {
    const d = audio.getChannelData(j);
    let e = 0;
    for (let i = 0; i < n; i++) { m[i] += d[i] / c; e += d[i] * d[i]; }
    power.push(e);
  }
  for (let i = 0; i < n; i++) mix += m[i] * m[i];
  const loud = power.indexOf(Math.max(...power));
  // channels that cancel each other out (or a dead one): listen to the loudest alone
  return mix < 0.24 * power[loud] ? audio.getChannelData(loud).slice(0, n) : m;
}

async function openFile(file) {
  if (!file) return;
  stop();
  crew.forget(null);
  const id = ++jobs, name = file.name.replace(/\.[^.]+$/, '') || '소리';
  job = null; notes = []; muted.clear(); say('');
  $('name').textContent = name;
  $('bar').hidden = true;
  status('파일을 읽는 중');
  showFound();
  controls();
  paint();
  let audio;
  try {
    const data = await file.arrayBuffer();
    audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(data);
  } catch {
    if (id !== jobs) return;
    status('열지 못했습니다');
    say('이 파일에서 소리를 읽지 못했습니다. 이 브라우저가 지원하지 않는 형식이거나 손상된 파일입니다. MP3나 WAV로 바꿔 다시 열어 주세요.');
    return;
  }
  if (id === jobs) await begin(id, name, audio, false);
}

async function begin(id, name, audio, demo) {
  const pcm = mixdown(audio, LONGEST * audio.sampleRate);
  job = { id, name, audio, demo, bpm: 0, res: {}, dur: pcm.length / audio.sampleRate, wave: envelope(pcm, audio.sampleRate) };
  const j = job;
  $('name').textContent = name;
  if (!demo) $('title').value = name.slice(0, 80);
  view.t0 = 0; view.follow = true; play.pos = 0;
  fitTime();
  status('음질을 살펴보는 중');
  controls();
  paint();
  try {
    const r = await crew.run('analyse', () => ({ pcm, rate: audio.sampleRate }), { job: id });
    if (j !== job) return;
    Object.assign(j, { raw: r.raw, fixed: r.fixed, noise: r.noise, diag: r.diag, ear: Steady.hearAttacks(r.attacks) });
    showFound();
    if (r.diag.peak < 1e-4) { status('소리가 없는 파일입니다'); return; }
    if (audio.duration > LONGEST + 1) say('20분이 넘는 파일이라 앞 20분만 변환합니다.');
    await convert();
  } catch (e) { trouble(e, j); }
}
function trouble(e, j) {
  if (e.message === 'stale' || j !== job) return;
  console.error(e);
  status('변환하지 못했습니다');
  $('bar').hidden = true;
  say('변환하다가 메모리가 모자라거나 문제가 생겼습니다. 다른 탭을 닫거나, 파일을 짧게 잘라 다시 열어 주세요.');
}

async function convert() {
  const j = job, m = mode();
  if (!j || !j.raw) return;
  crew.prefer(m);
  if (j.res[m]) { refresh(); return; }
  const on = m === 'on', x = on ? j.fixed : j.raw, T = Math.floor(x.length / HOP) + 1;
  const res = j.res[m] = { T, held: new Uint8Array(T * KEYS), byKey: Array.from({ length: KEYS }, () => []), done: 0, total: Math.ceil(T / CORE), clean: on ? new Float32Array(x.length) : null };
  refresh();
  const parts = Array.from({ length: res.total }, (_, i) => i * CORE);
  await Promise.all(parts.map(async first => {
    const core = Math.min(CORE, T - first), lead = Math.min(LEAD, first);
    const r = await crew.run('listen', () => ({
      x: x.slice((first - lead) * HOP, (first + core + LEAD) * HOP), core, lead, first, on,
      cents: on ? j.diag.cents : 0, noise: on ? j.noise : null, drums: on ? j.diag.drums : 0,
      // two attack frames per frame, 40 bands, from 60 frames before the wanted part (see MARGIN in engine.js)
      attacks: j.ear.att.slice(Math.max(0, first - 60) * 80, (first + core + 61) * 80),
    }), { many: true, job: j.id, lane: m });
    if (j !== job) return;
    res.held.set(r.held, first * KEYS);
    for (let i = 0; i < r.cand.length; i += 5) {
      const c = r.cand;
      res.byKey[c[i + 1]].push({ t: c[i], p: c[i + 2], dt: c[i + 3], db: c[i + 4] });
    }
    if (on) blend(res.clean, r.clean, first, core, first + core >= T);
    res.done++;
    for (const k of res.byKey) k.sort((a, b) => a.t - b.t);      // stretches come back in any order
    if (on && res.done === res.total) j.fixBuf = null;
    if (m === mode()) refresh();
  }));
}
/* neighbouring stretches overlap by four hops; fade one into the other */
function blend(all, part, first, core, last) {
  const start = Math.max(0, (first - 2) * HOP), end = (first + core - 2) * HOP, F = 4 * HOP;
  for (let i = 0; i < part.length && start + i < all.length; i++) {
    const s = start + i;
    let w = 1;
    if (first && i < F) w = (i + 0.5) / F;
    if (!last && s >= end) w *= Math.max(0, 1 - (s - end + 0.5) / F);
    all[s] += part[i] * w;
  }
}

/* ---------- candidates -> notes (the work is in steady.js) ---------- */
/* The checker gives every candidate a probability. The sensitivity dial sets how sure it must be. */
const cutoff = s => (s <= 50 ? 0.9 - 0.4 * s / 50 : 0.5 - 0.35 * (s - 50) / 50);
function assemble(res) {
  const opt = { thr: cutoff(conf.sens), minlen: conf.minlen / 1000, lo: conf.lo, hi: conf.hi, lines: null };
  if (res.done < res.total) return Steady.settle(res, job.ear, null, opt);
  // once per result: a first reading without a grid, and the rhythm found in it
  res.free ||= Steady.settle(res, job.ear, null, { thr: 0.5, minlen: 0.05, lo: 21, hi: 108, lines: null });
  if (!res.beat || res.beat.asked !== job.bpm) {
    const rough = job.bpm || findTempo(res.free);
    res.beat = Steady.rhythm(job.ear, rough, job.dur, res.free, !!job.bpm) || { bpm: rough, beat: 60 / rough, phase: 0, sure: false };
    res.beat.asked = job.bpm;
    res.voted = res.beat.sure ? Steady.agree(res, job.ear, res.beat) : res.byKey;
  }
  const b = res.beat, hand = GRIDS[conf.grid];
  opt.lines = hand ? Steady.evenLines(hand) : conf.grid === 'auto' && b.sure ? b.lines : null;
  const list = Steady.settle({ ...res, byKey: conf.grid === 'off' ? res.byKey : res.voted }, job.ear, b, opt);
  if (b.bar === undefined) b.bar = b.sure ? Steady.downbeat(b, list) : 0;
  return list;
}

/* ---------- tempo ---------- */
/* A first idea of the tempo from the notes; the attacks sharpen it in steady.js. */
function findTempo(list) {
  const on = [];                    // chords count once
  for (const n of list) {
    const l = on[on.length - 1], w = n.vel / 100 * n.p;
    if (l && n.a - l.t < 0.035) l.w = Math.min(2, l.w + w * 0.5); else on.push({ t: n.a, w });
  }
  if (on.length < 8) return 120;
  // how often do two starts lie a given time apart?
  const RES = 200, H = new Float32Array(RES * 5);
  for (let i = 0; i < on.length; i++) for (let k = i + 1; k < on.length; k++) {
    const d = on[k].t - on[i].t;
    if (d > 4.8) break;
    const c = d * RES, w = on[i].w * on[k].w;
    for (let q = Math.max(0, Math.floor(c) - 8); q <= c + 8 && q < H.length; q++) H[q] += w * Math.exp(-((q - c) ** 2) / 18);
  }
  const at = s => H[Math.round(s * RES)] || 0;
  let best = 120, top = -1;
  for (let bpm = 45; bpm <= 220; bpm *= 1.004) {
    const b = 60 / bpm;
    let s = 0;
    for (let m = 1; m <= 8 && m * b < 4.8; m++) s += at(m * b) / m ** 0.5;
    s += 0.5 * at(b / 2);
    s *= Math.exp(-0.5 * (Math.log2(bpm / 104) / 0.75) ** 2);
    if (s > top) { top = s; best = bpm; }
  }
  return best;
}

let refreshing = 0;
function refresh() {
  if (refreshing) return;
  refreshing = requestAnimationFrame(() => {
    refreshing = 0;
    const res = result();
    if (!res) return;
    const full = res.done === res.total;
    notes = assemble(res);
    if (full && tempo !== res.beat) { tempo = res.beat; $('bpm').value = +tempo.bpm.toFixed(2); }
    for (const n of notes) n.off = muted.has(n.id);
    $('bar').hidden = full;
    $('bar').firstElementChild.style.width = 100 * res.done / res.total + '%';
    status(full ? `음표 ${kept().length.toLocaleString('ko')}개` : `변환 중 ${Math.round(100 * res.done / res.total)}%`);
    fitKeys();
    showFound();
    controls();
    if (play.on) resync();
    paint();
  });
}
const kept = () => notes.filter(n => !n.off);

/* ---------- roll ---------- */
const roll = $('roll'), map = $('map'), G = roll.getContext('2d'), M = map.getContext('2d');
const view = { t0: 0, pps: 60, lo: 48, hi: 84, w: 0, h: 0, follow: true, keys: 52, top: 84 };
const probe = $('probe'), K = {};
function inks() {
  for (const k of ['roll', 'print', 'hole', 'brass', 'lacquer', 'ivory']) { probe.style.color = `var(--${k})`; K[k] = getComputedStyle(probe).color; }
}
const span = () => (view.w - view.keys) / view.pps;
const lastT = () => Math.max(0, (job ? job.dur : 0) - span() * 0.9);
function fitTime() {
  const w = view.w - view.keys;
  view.pps = job && job.dur < 24 ? w / (job.dur * 1.02) : 84;
  view.t0 = 0;
}
/* fits the notes of both settings, so that switching the repair on and off does not move the paper */
function fitKeys() {
  const other = job.res[conf.fix ? 'off' : 'on'], all = other && other.free ? notes.concat(other.free) : notes;
  if (!all.length) return;
  let lo = 108, hi = 21;
  for (const n of all) { if (n.key < lo) lo = n.key; if (n.key > hi) hi = n.key; }
  const pad = Math.max(2, Math.ceil((30 - (hi - lo)) / 2));
  view.lo = Math.max(18, lo - pad);
  view.hi = Math.min(111, hi + pad);
}
function envelope(x, rate) {
  const step = Math.max(1, Math.round(rate / 200)), n = Math.ceil(x.length / step), e = new Float32Array(n);
  let top = 1e-6;
  for (let i = 0; i < n; i++) {
    let m = 0;
    for (let q = i * step, z = Math.min(x.length, q + step); q < z; q++) { const a = Math.abs(x[q]); if (a > m) m = a; }
    e[i] = m;
    if (m > top) top = m;
  }
  for (let i = 0; i < n; i++) e[i] /= top;
  return { e, rate: rate / step };
}
function resize() {
  const d = Math.min(3, devicePixelRatio || 1);
  for (const [c, g] of [[roll, G], [map, M]]) {
    const w = c.clientWidth, h = c.clientHeight;
    if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
    g.setTransform(d, 0, 0, d, 0, 0);
  }
  const before = view.w;
  view.w = roll.clientWidth; view.h = roll.clientHeight;
  view.keys = view.w < 520 ? 42 : 52;
  if (job && before !== view.w && job.dur < 24) fitTime();
  paint();
}
let frame = 0;
function paint() { frame ||= requestAnimationFrame(draw); }
const X = t => view.keys + (t - view.t0) * view.pps;
const rowH = () => (view.h - view.top - 10) / (view.hi - view.lo + 1);
const Y = key => view.top + (view.hi - key) * rowH();

function draw() {
  frame = 0;
  const { w, h, keys, top } = view, r = rowH(), t = play.on ? now() : play.pos;
  if (play.on && view.follow) { const want = t - span() * 0.35; view.t0 = clamp(want, 0, Math.max(0, lastT())); }
  G.fillStyle = K.roll;
  G.fillRect(0, 0, w, h);
  // printed guide lines: rows of the black keys, and the beat
  G.globalAlpha = 0.16;
  G.fillStyle = K.print;
  for (let k = view.lo; k <= view.hi; k++) if (isBlack(k)) G.fillRect(keys, Y(k), w - keys, r);
  G.globalAlpha = 0.5;
  const beat = 60 / tempo.bpm;
  if (job && notes.length && onGrid() && beat * view.pps > 9)
    for (let b = Math.ceil((view.t0 - tempo.phase) / beat); b * beat + tempo.phase < view.t0 + span(); b++) {
      const at = b * beat + tempo.phase;
      if (conf.grid === 'auto' && tempo.stray.some(s => at > s[0] && at < s[1])) continue;   // no beat to follow here
      G.fillRect(Math.round(X(at)), top, (b - tempo.bar) % 4 === 0 ? 2.5 : 1, h - top);
    }
  G.globalAlpha = 1;
  G.fillRect(keys, top - 1, w - keys, 1);
  // the sound itself, printed along the edge of the paper
  if (job) {
    const { e, rate } = job.wave, mid = top - 25, amp = 21;
    G.beginPath();
    for (let x = keys; x < w; x++) {
      const a = (view.t0 + (x - keys) / view.pps) * rate, b = Math.max(a + 1, a + rate / view.pps);
      if (a >= e.length) break;
      let m = 0;
      for (let i = Math.max(0, Math.floor(a)); i < b && i < e.length; i++) if (e[i] > m) m = e[i];
      const y = Math.max(0.5, m * amp);
      G.rect(x, mid - y, 1, 2 * y);
    }
    G.fill();
  }
  // holes
  const hh = Math.max(3, Math.min(r * 0.78, 15)), inset = (r - hh) / 2, from = view.t0 - 0.05, to = view.t0 + span();
  for (const n of notes) {
    if (n.b < from) continue;
    if (n.a > to) break;
    const x = X(n.a), y = Y(n.key) + inset, l = Math.max(hh * 0.9, (n.b - n.a) * view.pps - 1), rad = Math.min(hh / 2, l / 2);
    if (x + l < keys) continue;
    G.beginPath();
    G.roundRect(x, y, l, hh, rad);
    if (n.off) { G.globalAlpha = 0.9; G.strokeStyle = K.print; G.lineWidth = 1.5; G.stroke(); G.globalAlpha = 1; continue; }
    const live = play.on && t >= n.a && t < n.b;
    G.fillStyle = live ? K.brass : K.hole;
    G.globalAlpha = live ? 1 : 0.4 + 0.6 * clamp((n.p - 0.35) / 0.45, 0, 1);
    G.fill();
    G.globalAlpha = 1;
    // long slots in real rolls keep thin paper bridges so that they do not tear
    if (hh > 5 && l > 34) { G.fillStyle = K.roll; for (let q = x + 17; q < x + l - 8; q += 17) G.fillRect(q, y, 1.5, hh); }
    if (n === hover) { G.beginPath(); G.roundRect(x - 2, y - 2, l + 4, hh + 4, rad + 2); G.strokeStyle = '#fff'; G.lineWidth = 2; G.stroke(); }
  }
  // keyboard
  const down = new Set();
  if (play.on) for (const n of notes) { if (n.a > t) break; if (!n.off && n.b > t) down.add(n.key); }
  G.fillStyle = K.ivory;
  G.fillRect(0, top, keys, h - top);
  for (let k = view.lo; k <= view.hi; k++) if (down.has(k) && !isBlack(k)) { G.fillStyle = K.brass; G.fillRect(0, Y(k) - (isBlack(k + 1) ? r / 2 : 0), keys, r * (1 + (isBlack(k + 1) + isBlack(k - 1)) / 2)); }
  G.fillStyle = 'rgba(0,0,0,.45)';
  for (let k = view.lo; k <= view.hi; k++) if (isBlack(k)) G.fillRect(0, Y(k) + r / 2 - 0.5, keys, 1); else if (k % 12 === 0 || k % 12 === 5) G.fillRect(0, Y(k) + r - 0.5, keys, 1);
  for (let k = view.lo; k <= view.hi; k++) if (isBlack(k)) { G.fillStyle = down.has(k) ? K.brass : '#000'; G.fillRect(0, Y(k) + 0.5, keys * 0.52, Math.max(1, r - 1)); }
  G.fillStyle = '#000';
  G.font = '600 13px "IBM Plex Sans KR",sans-serif';
  G.textBaseline = 'middle';
  G.textAlign = 'right';
  for (let k = Math.ceil(view.lo / 12) * 12; k <= view.hi; k += 12) if (Y(k) > top) G.fillText('C' + (k / 12 - 1), keys - 5, Y(k) + r / 2);
  G.fillStyle = 'rgba(0,0,0,.3)';
  G.fillRect(keys, top, 3, h - top);
  // tracker bar: the brass strip with one hole per key that reads the paper
  if (job) {
    const x = Math.max(X(t), t < view.t0 + 0.02 ? keys + 4 : 0);
    if (x >= keys - 1 && x < w) {
      G.fillStyle = K.brass;
      G.fillRect(x - 1, top - 47, 2, 47);
      G.fillRect(x - 4, top, 8, h - top);
      G.fillStyle = '#000';
      if (r >= 5) for (let k = view.lo; k <= view.hi; k++) { G.beginPath(); G.arc(x, Y(k) + r / 2, Math.min(2, r * 0.22), 0, 7); G.fill(); }
    }
  }
  drawMap(t);
  $('time').textContent = `${clock(t)} / ${clock(job ? job.dur : 0)}`;
  if (play.on) { if (t >= job.dur) { stop(); play.pos = 0; } paint(); }
}
function drawMap(t) {
  const need = !!job && span() < job.dur * 0.98;
  if (map.hidden === need) { map.hidden = !need; if (need) { resize(); return; } }
  if (!need) return;
  const w = map.clientWidth, h = map.clientHeight, { e } = job.wave;
  M.clearRect(0, 0, w, h);
  M.fillStyle = '#fff';
  M.globalAlpha = 0.55;
  for (let x = 0; x < w; x += 2) {
    let m = 0;
    for (let i = Math.floor(x / w * e.length), z = (x + 2) / w * e.length; i < z; i++) if (e[i] > m) m = e[i];
    M.fillRect(x, h / 2 - m * h * 0.45, 1.3, Math.max(1, m * h * 0.9));
  }
  M.globalAlpha = 1;
  const a = view.t0 / job.dur * w, b = Math.min(w, (view.t0 + span()) / job.dur * w);
  M.strokeStyle = K.brass;
  M.lineWidth = 2;
  M.strokeRect(a + 1, 1, Math.max(6, b - a - 2), h - 2);
  M.fillStyle = K.brass;
  M.fillRect(t / job.dur * w - 1, 0, 2, h);
}

/* pointing at the roll */
let hover = null, drag = null;
const noteAt = (x, y) => {
  const r = rowH(), t = view.t0 + (x - view.keys) / view.pps, slack = 4 / view.pps, key = view.hi - Math.floor((y - view.top) / r);
  let hit = null;
  for (const n of notes) { if (n.a - slack > t) break; if (n.key === key && n.b + slack >= t) hit = n; }
  return hit;
};
const spot = ev => { const b = roll.getBoundingClientRect(); return [ev.clientX - b.left, ev.clientY - b.top]; };
roll.addEventListener('pointerdown', ev => { const [x, y] = spot(ev); drag = { x, y, t0: view.t0, moved: false, id: ev.pointerId }; });
roll.addEventListener('pointermove', ev => {
  const [x, y] = spot(ev);
  if (drag) {
    if (!drag.moved && Math.abs(x - drag.x) > 5) { drag.moved = true; view.follow = false; roll.setPointerCapture(drag.id); roll.classList.add('grab'); }
    if (drag.moved) { view.t0 = clamp(drag.t0 - (x - drag.x) / view.pps, 0, lastT()); paint(); }
    return;
  }
  const n = ev.pointerType === 'mouse' && x > view.keys ? noteAt(x, y) : null;
  if (n !== hover) { hover = n; roll.classList.toggle('on', !!n); roll.title = n ? `${keyName(n.key)}, ${n.a.toFixed(2)}초` : ''; paint(); }
});
const drop = () => { drag = null; roll.classList.remove('grab'); };
roll.addEventListener('pointercancel', drop);
roll.addEventListener('pointerleave', () => { if (hover) { hover = null; paint(); } });
roll.addEventListener('pointerup', ev => {
  const d = drag, [x, y] = spot(ev);
  drop();
  if (!d || d.moved || !job || x < view.keys) return;
  const n = noteAt(x, y);
  if (n) {
    n.off = !n.off;
    if (n.off) muted.set(n.id, true); else muted.delete(n.id);
    if (result().done === result().total) status(`음표 ${kept().length.toLocaleString('ko')}개`);
    controls();
    if (play.on) resync();
  } else seek(view.t0 + (x - view.keys) / view.pps);
  paint();
});
roll.addEventListener('wheel', ev => {
  if (!job) return;
  if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); zoom(Math.exp(-ev.deltaY * 0.004), spot(ev)[0]); return; }
  const d = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.shiftKey ? ev.deltaY : 0;
  if (!d) return;
  ev.preventDefault();
  view.follow = false;
  view.t0 = clamp(view.t0 + d / view.pps, 0, lastT());
  paint();
}, { passive: false });
function zoom(f, x = view.keys + (view.w - view.keys) / 2) {
  if (!job) return;
  const t = view.t0 + (x - view.keys) / view.pps;
  view.pps = clamp(view.pps * f, Math.min(20, (view.w - view.keys) / job.dur), 700);
  view.t0 = clamp(t - (x - view.keys) / view.pps, 0, lastT());
  paint();
}
$('in').onclick = () => zoom(1.5);
$('out').onclick = () => zoom(1 / 1.5);
const scrub = ev => {
  const b = map.getBoundingClientRect();
  view.follow = false;
  view.t0 = clamp((ev.clientX - b.left) / b.width * job.dur - span() / 2, 0, lastT());
  paint();
};
map.addEventListener('pointerdown', ev => { if (!job) return; map.setPointerCapture(ev.pointerId); scrub(ev); map.onpointermove = scrub; });
map.addEventListener('pointerup', () => { map.onpointermove = null; });
map.addEventListener('pointercancel', () => { map.onpointermove = null; });
map.addEventListener('dblclick', ev => { const b = map.getBoundingClientRect(); seek((ev.clientX - b.left) / b.width * job.dur); });

/* ---------- listening ---------- */
const INSTRUMENTS = [
  // name, name written into the file, General MIDI program, overtones, attack, decay (0 = holds), release, tone (Hz above which it dulls, x pitch)
  ['피아노', 'Piano', 0, [1, .55, .3, .2, .11, .07, .05, .03], .003, 1.5, .16, 7], ['일렉트릭 피아노', 'Electric Piano', 4, [1, .1, .02, .2, 0, .03], .003, 1.7, .2, 8],
  ['오르간', 'Organ', 19, [1, .7, .35, .4, 0, .2, 0, .16], .02, 0, .08, 12], ['기타', 'Guitar', 24, [1, .7, .45, .3, .18, .12, .08, .05], .002, .9, .14, 7],
  ['베이스', 'Bass', 33, [1, .6, .3, .12, .05], .004, 1.1, .1, 5], ['바이올린', 'Violin', 40, [1, .75, .55, .42, .3, .22, .16, .1], .05, 0, .1, 6],
  ['현악 합주', 'Strings', 48, [1, .6, .42, .3, .2, .13, .08], .09, 0, .22, 5], ['합창', 'Choir', 52, [1, .42, .2, .1, .05], .08, 0, .2, 5],
  ['트럼펫', 'Trumpet', 56, [1, .95, .8, .6, .42, .3, .2, .12], .025, 0, .07, 6], ['색소폰', 'Saxophone', 65, [1, .8, .62, .35, .3, .16, .1], .03, 0, .08, 5],
  ['플루트', 'Flute', 73, [1, .24, .1, .03], .04, 0, .09, 6], ['신시사이저 리드', 'Synth Lead', 81, [1, .5, .33, .25, .2, .167, .143, .125, .11, .1], .005, 0, .06, 8],
];
const play = { on: false, pos: 0, t0: 0, nodes: [], live: new Set(), next: 0, timer: 0 };
let ac = null, bus = null;
function speakers() {
  if (ac) return ac;
  ac = new (window.AudioContext || window.webkitAudioContext)();
  const tame = ac.createDynamicsCompressor();
  tame.connect(ac.destination);
  bus = {};
  for (const k of ['raw', 'fix', 'midi']) { bus[k] = ac.createGain(); bus[k].gain.value = 0; bus[k].connect(k === 'midi' ? tame : ac.destination); }
  return ac;
}
const now = () => clamp(ac.currentTime - play.t0, 0, job ? job.dur : 0);
function source() { return conf.src === 'fix' && !fixReady() ? 'raw' : conf.src; }
const fixReady = () => { const r = job && job.res.on; return !!(conf.fix && r && r.done === r.total); };
function fixBuffer() {
  if (!fixReady()) return null;
  if (!job.fixBuf) {
    const c = job.res.on.clean;
    let e = 0, top = 1e-9;
    for (let i = 0; i < c.length; i++) { e += c[i] * c[i]; const a = Math.abs(c[i]); if (a > top) top = a; }
    const g = Math.min(0.98 / top, 0.14 / Math.sqrt(e / c.length + 1e-12));
    job.fixBuf = new AudioBuffer({ length: c.length, numberOfChannels: 1, sampleRate: SR });
    job.fixBuf.copyToChannel(c.map(v => v * g), 0);
  }
  return job.fixBuf;
}
function mixer(fast) {
  if (!ac) return;
  const s = source();
  for (const k in bus) bus[k].gain.setTargetAtTime(k === s ? 1 : 0, ac.currentTime, fast ? 0.001 : 0.012);
}
function start() {
  if (!job || play.on) return;
  const a = speakers();
  a.resume();
  if (play.pos > job.dur - 0.05) play.pos = 0;
  const when = a.currentTime + 0.07, at = play.pos;
  play.t0 = when - at;
  play.on = true;
  play.nodes = [];
  for (const [buf, to] of [[job.audio, bus.raw], [fixBuffer(), bus.fix]]) {
    if (!buf) continue;
    const s = a.createBufferSource();
    s.buffer = buf; s.connect(to); s.start(when, at);
    play.nodes.push(s);
  }
  play.fixed = !!fixBuffer();
  mixer(true);
  view.follow = true;
  resync();
  play.timer = setInterval(feed, 60);
  controls();
  paint();
}
function hush() { for (const v of play.live) { try { v.g.gain.cancelScheduledValues(0); v.g.gain.setTargetAtTime(0, ac.currentTime, 0.008); v.o.stop(ac.currentTime + 0.06); } catch { /* already over */ } } play.live.clear(); }
function stop() {
  if (!play.on) return;
  play.pos = now();
  play.on = false;
  clearInterval(play.timer);
  for (const s of play.nodes) { try { s.stop(); } catch { /* never started */ } }
  hush();
  controls();
  paint();
}
function seek(t) { const was = play.on; if (was) stop(); play.pos = clamp(t, 0, job ? job.dur : 0); if (was) start(); paint(); }
/* the notes changed, or playback jumped: drop what is sounding and pick up from here */
function resync() {
  hush();
  if (!play.fixed && fixBuffer() && play.on) { const s = ac.createBufferSource(); s.buffer = fixBuffer(); s.connect(bus.fix); const w = ac.currentTime + 0.05; s.start(w, w - play.t0); play.nodes.push(s); play.fixed = true; mixer(); }
  const t = Math.max(play.pos, ac.currentTime - play.t0);
  play.next = 0;
  while (play.next < notes.length && notes[play.next].b <= t) play.next++;
  play.from = t;
  feed();
}
const waves = new Map();
function feed() {
  if (!play.on) return;
  const until = ac.currentTime - play.t0 + 0.25;
  for (; play.next < notes.length && notes[play.next].a < until; play.next++) {
    const n = notes[play.next];
    if (!n.off && n.b > play.from) voice(n);
  }
}
function voice(n) {
  const [, , , partials, attack, decay, release, tone] = INSTRUMENTS[conf.prog], id = conf.prog;
  if (!waves.has(id)) { const im = new Float32Array([0, ...partials]); waves.set(id, ac.createPeriodicWave(new Float32Array(im.length), im)); }
  // match the recording's own tuning so that switching back and forth does not jar
  const cents = job.diag && conf.fix ? job.diag.cents : 0, hz = 440 * 2 ** ((n.key - 69 + cents / 100) / 12);
  const o = ac.createOscillator(), g = ac.createGain(), f = ac.createBiquadFilter();
  const at = Math.max(ac.currentTime + 0.004, play.t0 + n.a), end = Math.max(at + 0.05, play.t0 + n.b), loud = 0.2 * (n.vel / 127) ** 1.6 * (hz < 130 ? 1.3 : 1);
  o.setPeriodicWave(waves.get(id));
  o.frequency.value = hz;
  f.type = 'lowpass'; f.Q.value = 0.3;
  f.frequency.value = Math.min(16000, hz * tone * (0.5 + n.vel / 127));
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(loud, at + attack);
  if (decay) g.gain.setTargetAtTime(0, at + attack, decay * clamp(220 / hz, 0.25, 1.6));
  g.gain.setTargetAtTime(0, end, release / 3);
  o.connect(f).connect(g).connect(bus.midi);
  o.start(at);
  o.stop(end + release * 1.6);
  const v = { o, g };
  play.live.add(v);
  o.onended = () => play.live.delete(v);
}
$('play').onclick = () => (play.on ? stop() : start());
for (const b of document.querySelectorAll('[data-src]')) b.onclick = () => { conf.src = b.dataset.src; remember(); mixer(); controls(); };
addEventListener('keydown', ev => {
  if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey || !job) return;
  const el = ev.target, busy = el.closest && el.closest('input,select,button,a');
  if (ev.code === 'Space' && !busy) { ev.preventDefault(); play.on ? stop() : start(); }
  if ((ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') && !(busy && el.matches('input,select'))) { ev.preventDefault(); seek((play.on ? now() : play.pos) + (ev.key === 'ArrowLeft' ? -5 : 5)); }
});

/* ---------- panels ---------- */
function troubles(d) {
  const c = Math.round(d.cents), pct = v => (v < 0.1 ? (v * 100).toFixed(1) : Math.round(v * 100)) + '%', db = Math.round(20 * Math.log10(d.peak + 1e-9));
  return [
    ['음정', Math.abs(c) >= 6, `기준보다 ${Math.abs(c)}센트 ${c > 0 ? '높음' : '낮음'}`, '기준음에 맞음', '맞춤'],
    ['잡음', d.snr < 22, `연주보다 ${Math.max(0, Math.round(d.snr))}dB 작음`, '적음', '줄임'],
    ['전원 험', d.hum > 0, `${Math.round(d.hum)}Hz로 웅 하는 소리`, '없음', '제거'],
    ['찌그러짐', d.clip > 0.03, `소리의 ${pct(d.clip)}가 잘림`, '없음', '복원'],
    ['드럼', d.drums > 0.15, `소리의 ${pct(d.drums)}`, '적음', '줄임'],
    ['음량', db < -20, `가장 큰 소리가 ${db}dB`, '충분함', '키움'],
  ];
}
function showFound() {
  const d = job && job.diag, box = $('found');
  box.textContent = '';
  if (!d) { $('foundsay').textContent = '파일을 열면 상태를 먼저 살펴봅니다.'; return; }
  const rows = troubles(d), bad = rows.filter(r => r[1]).length;
  $('foundsay').textContent = conf.fix
    ? bad ? `고칠 곳을 ${bad}가지 찾아 보정하고 변환했습니다.` : '눈에 띄는 문제가 없습니다. 울림만 살짝 줄여 변환했습니다.'
    : bad ? `보정을 꺼서 원본 그대로 변환했습니다. 켜면 아래 ${bad}가지를 고칩니다.` : '보정을 꺼서 원본 그대로 변환했습니다. 고칠 곳도 거의 없습니다.';
  for (const [name, is, what, fine, act] of rows) {
    const li = document.createElement('li'), b = document.createElement('b'), em = document.createElement('em'), u = document.createElement('u');
    li.className = is ? (conf.fix ? 'did' : 'todo') : '';
    b.textContent = name; em.textContent = is ? what : fine; u.textContent = is ? (conf.fix ? act : '그대로 둠') : '이상 없음';
    li.append(b, em, u);
    box.append(li);
  }
}
/* what was done about the beat, in plain words */
function rhythmSay() {
  const step = { straight: '16분음표', shuffle: '셔플 16분음표', triplet: '셋잇단음표', sextuplet: '셋잇단 16분음표', mixed: '16분음표와 셋잇단음표', fine: '32분음표' }[tempo.kind];
  if (conf.grid === 'off') return '시작 시각을 원본 그대로 둡니다.';
  if (!onGrid()) return job.bpm ? '입력한 빠르기가 연주와 맞지 않아 시작 시각을 원본 그대로 둡니다.' : '일정한 박자를 찾지 못해 시작 시각을 원본 그대로 둡니다.';
  const from = tempo.phase + tempo.bar * tempo.beat, own = conf.grid === 'auto';
  const free = own ? Math.round(tempo.stray.reduce((s, [a, b]) => s + Math.min(job.dur, b) - Math.max(0, a), 0)) : 0;
  return `${own ? `빠르기가 일정해 ${step}에 맞췄습니다.` : '고른 음표에 맞췄습니다.'}${free ? ` 박자에서 벗어나는 ${free}초는 원본 시각 그대로입니다.` : ''} 첫 마디는 원본의 ${from.toFixed(2)}초 지점입니다.`;
}
function controls() {
  const r = result(), ready = !!r && r.done === r.total, n = kept().length;
  $('fix').setAttribute('aria-checked', conf.fix);
  $('play').disabled = !job;
  $('play').setAttribute('aria-label', play.on ? '멈춤' : '재생');
  $('play').firstElementChild.firstElementChild.setAttribute('d', play.on ? 'M5 3h5v18H5zM14 3h5v18h-5z' : 'M5 3v18l16-9z');
  $('save').disabled = !ready || !n;
  const s = source();
  for (const b of document.querySelectorAll('[data-src]')) { b.setAttribute('aria-pressed', b.dataset.src === s); if (b.dataset.src === 'fix') b.disabled = !fixReady(); }
  $('sens').value = conf.sens; $('sens-o').textContent = conf.sens;
  $('minlen').value = conf.minlen; $('minlen-o').textContent = conf.minlen ? `${(conf.minlen / 1000).toFixed(2)}초` : '모두 남김';
  $('lo').value = conf.lo; $('hi').value = conf.hi; $('prog').value = conf.prog; $('grid').value = conf.grid;
  $('midisay').textContent = ready ? `음표 ${n.toLocaleString('ko')}개, 길이 ${clock(job.dur)}. ${notes.length > n ? `직접 뺀 음 ${notes.length - n}개는 들어가지 않습니다. ` : ''}${rhythmSay()}` : '변환이 끝나면 저장할 수 있습니다.';
  roll.setAttribute('aria-label', job ? `피아노 롤. ${job.name}, 음표 ${n}개` : '피아노 롤');
}
$('fix').onclick = () => {
  conf.fix = !conf.fix;
  if (!conf.fix && conf.src === 'fix') conf.src = 'raw';
  remember();
  muted.clear();
  showFound(); controls();
  if (play.on) mixer();
  const j = job;
  convert().catch(e => trouble(e, j));
};
for (const k of ['sens', 'minlen']) $(k).oninput = () => { conf[k] = +$(k).value; remember(); refresh(); controls(); };
for (let m = 21; m <= 108; m++) for (const id of ['lo', 'hi']) $(id).add(new Option(keyName(m), m));
$('lo').onchange = () => { conf.lo = +$('lo').value; conf.hi = Math.max(conf.hi, conf.lo); remember(); refresh(); controls(); };
$('hi').onchange = () => { conf.hi = +$('hi').value; conf.lo = Math.min(conf.hi, conf.lo); remember(); refresh(); controls(); };
INSTRUMENTS.forEach(([name], i) => $('prog').add(new Option(name, i)));
$('prog').onchange = () => { conf.prog = +$('prog').value; remember(); if (play.on) resync(); };
$('grid').onchange = () => { conf.grid = $('grid').value; remember(); refresh(); controls(); };
function setBpm(v) {
  if (!job || !Number.isFinite(v) || v < 20 || v > 400) { $('bpm').value = +tempo.bpm.toFixed(2); return; }
  job.bpm = Math.round(v * 100) / 100;       // taken as given; only its position is looked up again
  $('bpm').value = job.bpm;
  refresh();
}
$('bpm').onchange = () => setBpm(+$('bpm').value);
$('half').onclick = () => setBpm(tempo.bpm / 2);
$('dbl').onclick = () => setBpm(tempo.bpm * 2);

/* ---------- MIDI file ---------- */
/*MIDI*/
/* Track names stay in plain ASCII: many sequencers show anything else as garbage. */
function midiFile(list, { bpm, program, track, title, shift = 0 }) {
  const PPQ = 480, tick = t => Math.max(0, Math.round((t + shift) * bpm / 60 * PPQ));
  const vlq = v => { const o = [v & 127]; while (v >>= 7) o.unshift(v & 127 | 128); return o; };
  const meta = (type, data) => [0, 255, type, ...vlq(data.length), ...data];
  const chunk = (id, d) => [...[...id].map(c => c.charCodeAt(0)), d.length >>> 24, d.length >>> 16 & 255, d.length >>> 8 & 255, d.length & 255, ...d];
  const us = Math.round(6e7 / bpm), text = s => [...s].map(c => c.charCodeAt(0));
  const head = [...meta(3, text(/^[\x20-\x7e]+$/.test(title) ? title : 'Audio to MIDI')), ...meta(81, [us >> 16, us >> 8 & 255, us & 255]), ...meta(88, [4, 2, 24, 8]), ...meta(47, [])];
  const ev = [];
  for (const n of list) {
    const a = tick(n.a), b = Math.max(a + 10, tick(n.b));
    ev.push([a, 1, n.key, n.vel], [b, 0, n.key, 0]);
  }
  ev.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
  const body = [...meta(3, text(track)), 0, 0xC0, program];
  let last = 0;
  for (const [t, on, key, vel] of ev) { body.push(...vlq(t - last), on ? 0x90 : 0x80, key, on ? vel : 64); last = t; }
  body.push(...meta(47, []));
  const parts = [chunk('MThd', [0, 1, 0, 2, PPQ >> 8, PPQ & 255]), chunk('MTrk', head), chunk('MTrk', body)];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
/*/MIDI*/
/* a .zip with one uncompressed file, for viewers that cannot save .mid */
function zipOne(name, data) {
  let crc = ~0;
  for (const b of data) { crc ^= b; for (let i = 0; i < 8; i++) crc = crc >>> 1 ^ (crc & 1 ? 0xEDB88320 : 0); }
  crc = ~crc >>> 0;
  const nm = new TextEncoder().encode(name), d = new Date();
  const time = d.getHours() << 11 | d.getMinutes() << 5 | d.getSeconds() >> 1, date = d.getFullYear() - 1980 << 9 | d.getMonth() + 1 << 5 | d.getDate();
  const u2 = v => [v & 255, v >>> 8 & 255], u4 = v => [...u2(v), ...u2(v >>> 16)];
  const common = [...u2(20), ...u2(0x800), ...u2(0), ...u2(time), ...u2(date), ...u4(crc), ...u4(data.length), ...u4(data.length), ...u2(nm.length), ...u2(0)];
  const local = [...u4(0x04034b50), ...common, ...nm], start = local.length + data.length;
  const central = [...u4(0x02014b50), ...u2(20), ...common, ...u2(0), ...u2(0), ...u2(0), ...u4(0), ...u4(0), ...nm];
  const end = [...u4(0x06054b50), ...u2(0), ...u2(0), ...u2(1), ...u2(1), ...u4(central.length), ...u4(start), ...u2(0)];
  const out = new Uint8Array(start + central.length + end.length);
  out.set(local); out.set(data, local.length); out.set(central, start); out.set(end, start + central.length);
  return out;
}
let saver = null;
const inClaude = !!(window.claude && window.claude.use);
if (inClaude) window.claude.use('downloads').then(d => { saver = d; }).catch(() => {});
$('save').onclick = async () => {
  const list = kept();
  if (!list.length) return;
  const title = ($('title').value.trim() || job.name.replace(/^예시: /, '')).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim() || 'midi';
  // on a grid the first beat of a bar moves onto a bar line; without one the file starts exactly where the recording does
  let shift = 0;
  if (onGrid()) {
    shift = -(tempo.phase + tempo.bar * tempo.beat);
    while (list[0].a + shift < -1e-6) shift += 4 * tempo.beat;
  }
  const [, track, program] = INSTRUMENTS[conf.prog], data = midiFile(list, { bpm: tempo.bpm, program, track, title, shift });
  if (saver) {
    try {
      await saver.save({ filename: `${title}.zip`, data: zipOne(`${title}.mid`, data) });
      say(`${title}.zip으로 저장했습니다. 압축을 풀면 ${title}.mid가 나옵니다.`);
    } catch (e) {
      const c = e && e.code;
      if (c === 'declined') say('저장을 취소했습니다.');
      else if (c === 'rate_limited') say('저장 창이 이미 열려 있거나 너무 자주 눌렀습니다. 잠시 뒤 다시 눌러 주세요.');
      else say('이 화면에서는 파일을 저장할 수 없습니다. 컴퓨터의 Claude나 브라우저에서 열어 다시 저장해 주세요.');
    }
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], { type: 'audio/midi' }));
  a.download = `${title}.mid`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  say(inClaude ? '이 화면에서는 저장이 막혀 있을 수 있습니다. 파일이 보이지 않으면 컴퓨터의 Claude에서 열어 주세요.' : `${title}.mid로 저장했습니다.`);
};

/* ---------- opening files ---------- */
$('file').onchange = () => { openFile($('file').files[0]); $('file').value = ''; };
let over = 0;
const carries = ev => ev.dataTransfer && [...ev.dataTransfer.types].includes('Files');
addEventListener('dragenter', ev => { if (carries(ev)) { ev.preventDefault(); over++; $('drop').hidden = false; } });
addEventListener('dragover', ev => { if (carries(ev)) ev.preventDefault(); });
addEventListener('dragleave', () => { over = Math.max(0, over - 1); if (!over) $('drop').hidden = true; });
addEventListener('drop', ev => { if (!carries(ev)) return; ev.preventDefault(); over = 0; $('drop').hidden = true; openFile(ev.dataTransfer.files[0]); });

/* ---------- start ---------- */
async function boot(saved) {
  adopt(saved && saved.conf);
  $('fonts').media = 'all';         // loaded without holding up the first paint
  if (document.fonts) document.fonts.addEventListener('loadingdone', () => paint());
  inks(); showFound(); controls(); resize();
  new ResizeObserver(resize).observe(roll);
  const recolour = () => { inks(); paint(); };
  new MutationObserver(recolour).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', recolour);
  crew.warm();
  // open mid-use: a short piece damaged on purpose, converted for real
  const id = ++jobs;
  $('name').textContent = '예시: 엘리제를 위하여';
  $('title').value = '엘리제를 위하여';
  try {
    const { pcm, rate } = await crew.run('example', () => ({}), { job: id });
    if (id !== jobs) return;
    const audio = new AudioBuffer({ length: pcm.length, numberOfChannels: 1, sampleRate: rate });
    audio.copyToChannel(pcm, 0);
    await begin(id, '예시: 엘리제를 위하여', audio, true);
    if (id === jobs) say('음정을 낮추고 잡음을 섞어 일부러 망가뜨린 예시입니다. 위 스위치를 끄고 켜면서 비교해 보세요.');
  } catch (e) { if (id === jobs) trouble(e, job); }
}
const hot = window.claude && window.claude.hot;
if (hot && hot.snapshot) hot.snapshot(() => ({ conf }));
if (hot && hot.ready) hot.ready(boot); else boot(hot && hot.data);
}
