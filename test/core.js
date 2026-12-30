/*
 * core.js: 완성품과 똑같은 변환을 브라우저 없이 Node에서 돌린다. run.js와 convert.js가 쓴다.
 *
 * 엔진과 정리 단계는 src/의 파일을 그대로 부르고, 화면 코드(app.js) 안에 있는 함수는
 * 이름으로 찾아 잘라 온다. 그래서 src/를 고치면 시험 결과에도 바로 반영된다.
 */
'use strict';
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const { engineMain } = require('../src/engine.js');
const { Steady } = require('../src/steady.js');
const HOP = 256, KEYS = 88, SR = 22050;

/* ---------- app.js에서 가져오는 것 ---------- */
const APP = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
function cut(start, end) {
  const a = APP.indexOf(start), b = a < 0 ? -1 : APP.indexOf(end, a);
  if (b < 0) throw new Error(`src/app.js에서 "${start}" 를 찾지 못했습니다. 이름을 바꿨다면 test/core.js도 고치세요.`);
  return APP.slice(a, b + end.length);
}
const from = (code, name, args = {}) => new Function(...Object.keys(args), `${code};return ${name}`)(...Object.values(args));
const { CORE, LEAD } = from(cut('const CORE =', ';'), '{ CORE, LEAD }');
const GRIDS = from(cut('const GRIDS =', '};'), 'GRIDS');
const cutoff = from(cut('const cutoff =', ';\n'), 'cutoff');
const findTempo = from(cut('function findTempo(', '\n}\n'), 'findTempo');
const mixdown = from(cut('function mixdown(', '\n}\n'), 'mixdown');
const { midiFile } = from(cut('/*MIDI*/', '/*/MIDI*/'), '{ midiFile }');
const assembleCode = cut('function assemble(res) {', '\n}\n');
const DEFAULTS = { sens: 50, minlen: 50, lo: 21, hi: 108, grid: 'auto', bpm: 0, fix: false };

/* ---------- 엔진 ---------- */
const floats = file => { const b = fs.readFileSync(file); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
async function openEngine(judge = path.join(ROOT, 'engine/judge.f32')) {
  const port = {}, wait = new Map();
  let id = 0;
  port.postMessage = d => { const [ok, no] = wait.get(d.id); wait.delete(d.id); d.error ? no(new Error(d.error)) : ok(d.out); };
  engineMain(port);
  const run = (cmd, args) => new Promise((ok, no) => { wait.set(++id, [ok, no]); port.onmessage({ data: { id, cmd, args } }); });
  await run('init', { wasm: fs.readFileSync(path.join(ROOT, 'engine/engine.wasm')), weights: floats(path.join(ROOT, 'engine/weights.f32')), clf: floats(judge) });
  return run;
}

/* 소리 -> 후보 음. app.js의 begin()과 convert()가 하는 일 */
async function listen(run, audio, fix) {
  const pcm = mixdown(audio, Infinity), dur = pcm.length / audio.sampleRate;
  const a = await run('analyse', { pcm, rate: audio.sampleRate });
  const x = fix ? a.fixed : a.raw, T = Math.floor(x.length / HOP) + 1;
  const res = { T, held: new Uint8Array(T * KEYS), byKey: Array.from({ length: KEYS }, () => []), done: 1, total: 1 };
  for (let first = 0; first < T; first += CORE) {
    const core = Math.min(CORE, T - first), lead = Math.min(LEAD, first);
    const r = await run('listen', {
      x: x.slice((first - lead) * HOP, (first + core + LEAD) * HOP), core, lead, first, on: fix,
      cents: fix ? a.diag.cents : 0, noise: fix ? a.noise : null, drums: fix ? a.diag.drums : 0,
      attacks: a.attacks.slice(Math.max(0, first - 60) * 80, (first + core + 61) * 80),
    });
    res.held.set(r.held, first * KEYS);
    for (let i = 0; i < r.cand.length; i += 5) res.byKey[r.cand[i + 1]].push({ t: r.cand[i], p: r.cand[i + 2], dt: r.cand[i + 3], db: r.cand[i + 4] });
  }
  return { res, ear: Steady.hearAttacks(a.attacks), dur, diag: a.diag };
}

/* 후보 음 -> 음표. beat를 주면 그 박자를 그대로 쓴다(나눈 악기들을 같은 박자에 놓을 때) */
function settle(heard, settings = {}, beat = null) {
  const conf = { ...DEFAULTS, ...settings }, job = { ear: heard.ear, dur: heard.dur, bpm: conf.bpm }, res = { ...heard.res };
  if (beat) {
    const lines = GRIDS[conf.grid] ? Steady.evenLines(GRIDS[conf.grid]) : conf.grid === 'auto' && beat.sure ? beat.lines : null;
    return { notes: Steady.settle(res, job.ear, beat, { thr: cutoff(conf.sens), minlen: conf.minlen / 1000, lo: conf.lo, hi: conf.hi, lines }), beat };
  }
  const assemble = from(assembleCode, 'assemble', { conf, job, Steady, GRIDS, cutoff, findTempo });
  return { notes: assemble(res), beat: res.beat };
}

/* 여러 파일(나눈 악기)에서 나온 음표를 한 줄로 합친다. 같은 건반을 함께 친 것은 하나만 남긴다 */
function merge(lists) {
  const out = [];
  for (const n of lists.flat().sort((x, y) => x.a - y.a || y.p - x.p)) if (!out.some(m => m.key === n.key && Math.abs(m.a - n.a) < 0.045)) out.push({ ...n });
  const last = new Map();
  for (const n of out) { const l = last.get(n.key); if (l && l.b > n.a - 0.004) l.b = Math.max(l.a + 0.01, n.a - 0.004); last.set(n.key, n); }
  return out;
}

/* 음표 -> .mid. app.js의 저장 단추가 하는 일 */
function toMidi(notes, beat, grid = 'auto', title = 'Audio to MIDI') {
  let shift = 0;
  if (GRIDS[grid] || (grid === 'auto' && beat.sure)) {
    shift = -(beat.phase + beat.bar * beat.beat);
    while (notes[0].a + shift < -1e-6) shift += 4 * beat.beat;
  }
  return midiFile(notes, { bpm: beat.bpm, program: 0, track: 'Piano', title, shift });
}

/* ---------- 소리 파일 읽기 ---------- */
function readWav(b) {
  let o = 12, fmt = null, data = null;
  while (o + 8 <= b.length) {
    const id = b.toString('latin1', o, o + 4), n = b.readUInt32LE(o + 4);
    if (id === 'fmt ') fmt = { kind: b.readUInt16LE(o + 8), ch: b.readUInt16LE(o + 10), rate: b.readUInt32LE(o + 12), bits: b.readUInt16LE(o + 22) };
    if (id === 'data') data = b.subarray(o + 8, Math.min(b.length, o + 8 + n));
    o += 8 + n + (n & 1);
  }
  if (!fmt || !data) return null;
  const float = fmt.kind === 3 || (fmt.kind === 0xfffe && fmt.bits === 32), w = fmt.bits / 8, n = Math.floor(data.length / w / fmt.ch), ch = Array.from({ length: fmt.ch }, () => new Float32Array(n));
  if (!float && fmt.bits !== 16) return null;
  for (let i = 0; i < n; i++) for (let c = 0; c < fmt.ch; c++) { const p = (i * fmt.ch + c) * w; ch[c][i] = float ? data.readFloatLE(p) : data.readInt16LE(p) / 32768; }
  return { sampleRate: fmt.rate, length: n, numberOfChannels: fmt.ch, getChannelData: c => ch[c] };
}
/* WAV는 바로 읽고, 나머지는 ffmpeg에 맡긴다 */
function openSound(file) {
  if (/\.wav$/i.test(file)) { const w = readWav(fs.readFileSync(file)); if (w) return w; }
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ar', '44100', '-ac', '2', '-c:a', 'pcm_f32le', '-f', 'wav', '-'], { maxBuffer: 2 ** 31 - 1 });
  if (r.error) throw new Error('WAV가 아닌 파일은 ffmpeg이 있어야 읽습니다. ffmpeg을 설치하거나 WAV로 바꿔 주세요.');
  if (r.status) throw new Error(String(r.stderr));
  // ffmpeg은 파이프로 쓸 때 길이를 비워 두므로 끝까지 읽는다
  const b = r.stdout, at = b.indexOf('data');
  b.writeUInt32LE(b.length - at - 8, at + 4);
  return readWav(b);
}

/* ---------- MIDI를 시퀀서처럼 엄격하게 읽기 ---------- */
/* notes: a, b는 틱, from, to는 초. bad: 재생할 때 문제가 되는 곳 */
function checkMidi(bytes) {
  const b = Buffer.from(bytes), bad = [], notes = [], tempo = [], PPQ = b.readUInt16BE(12);
  let o = 14;
  while (o + 8 <= b.length) {
    const end = o + 8 + b.readUInt32BE(o + 4), down = new Map();
    let p = o + 8, t = 0, st = 0;
    const vlq = () => { let v = 0, c; do { c = b[p++]; v = v << 7 | c & 127; } while (c & 128); return v; };
    while (p < end) {
      t += vlq();
      if (b[p] & 128) st = b[p++];
      if (st === 255) { const kind = b[p++], n = vlq(); if (kind === 81) tempo.push([t, b.readUIntBE(p, 3)]); p += n; continue; }
      if (st === 240 || st === 247) { p += vlq(); continue; }
      const kind = st >> 4, channel = st & 15, key = b[p++], v = kind === 12 || kind === 13 ? 0 : b[p++], id = channel << 8 | key;
      if (kind === 9 && v) { if (down.has(id)) bad.push(`누른 채 다시 누름: 건반 ${key}, 틱 ${t}`); down.set(id, [t, v]); }
      else if (kind === 8 || kind === 9) {
        const d = down.get(id);
        if (!d) { bad.push(`누르지 않은 건반을 뗌: ${key}, 틱 ${t}`); continue; }
        down.delete(id);
        notes.push({ a: d[0], b: t, key, vel: d[1], channel });
        if (t <= d[0]) bad.push(`길이 없음: 건반 ${key}`);
      }
    }
    if (down.size) bad.push(`떼지 않은 건반: ${[...down.keys()].map(k => k & 255)}`);
    o = end;
  }
  tempo.sort((x, y) => x[0] - y[0]);
  const seconds = t => { let s = 0, at = 0, us = 500000; for (const [q, u] of tempo) { if (q >= t) break; s += (q - at) * us; at = q; us = u; } return (s + (t - at) * us) / PPQ / 1e6; };
  for (const n of notes) { n.from = seconds(n.a); n.to = seconds(n.b); }
  notes.sort((x, y) => x.a - y.a || x.key - y.key);
  return { notes, bpm: tempo.length ? 6e7 / tempo[0][1] : 120, bad };
}

module.exports = { ROOT, openEngine, listen, settle, merge, toMidi, openSound, checkMidi, cutoff, GRIDS, Steady };
