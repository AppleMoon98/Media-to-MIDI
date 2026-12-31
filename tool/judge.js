/*
 * judge.js: Dettato가 여러 소리에서 들은 것을 모아 어느 음이 진짜인지 정하고 음표로 만든다. merge.js가 쓴다.
 *
 *   후보 모으기(gather) -> 후보마다 근거 적기(weigh) -> 확률 매기기(Trees) -> 음표로(pick) -> 끝 정하기(endings) -> 빠진 음 되살리기(regain) -> 악기 어림(assign)
 *
 * 음인지 아닌지와 어디서 끝나는지는 정답을 아는 곡으로 따로 가르친 결정나무 묶음(judge.json)이 정한다. weigh와 endings가
 * 적는 근거의 수, 순서, 뜻을 바꾸면 judge.json과 맞지 않게 되어 다시 가르쳐야 한다. 가르치는 코드와 시험곡은 여기에 들어 있지 않다.
 * assign이 정한 악기는 어림이다. 트랙을 나눌 악기와 음의 세기는 group.py가 정하고, 그다음 carry가 다른 악기 때문에 끊긴 음을, sustain이 너무 일찍 끝낸 현악기·관악기·보컬의 음을 이어 준다.
 *
 * song: { maps: 소리 이름 -> 확률 지도, loud: 소리 이름 -> Loud, beat: 박자, old: 기존 엔진이 원곡을 들은 것(되풀이되는 악절 찾기용) }
 */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const { Steady } = require('../src/steady.js');
const HOP = 0.02, KEYS = 88, FPS = 22050 / 256, FULL = 65535;
const FAR = 400;                                           // 음의 끝은 시작에서 이만큼(칸, 8초) 안에서만 찾는다
const STEMS = ['bass', 'vocals', 'piano', 'ac_guitar', 'e_guitar', 'wind', 'pitched_perc', 'keys', 'sitar', 'sfx', 'strings', 'other'];   // other는 빠른 방식에만 있다
const WHOLE = ['mix', 'nodrum', 'rest'];                  // 원곡, 드럼을 뺀 것, 드럼과 베이스를 뺀 것
const HELD = ['strings', 'wind', 'vocals'];                 // 소리를 내는 동안 크기가 이어지는 악기(group.py의 HELD와 같다). 나머지는 치고 나면 사그라진다
const DRY = 'dry';                                        // 드럼과 베이스를 뺀 것에서 에코와 리버브를 줄인 소리 (dry.py)
const RULE = {
  thr: 0.55,       // 이보다 확률이 낮은 후보는 버린다. 높이면 틀린 음이 줄고 빠지는 음이 는다. 0.45~0.55에서 F1이 거의 같고, 들어 보면 깔끔한 쪽이 낫다고 해서 높은 쪽으로 두었다
  faint: 0.06,     // 어느 소리에서도 이만큼 뚜렷하지 않은 봉우리는 후보로도 올리지 않는다
  same: 0.045,     // 같은 건반의 봉우리가 이 시간(초) 안에 있으면 한 음으로 본다
  silence: -60,    // 원곡이 이보다(dB) 조용한 순간에 나온 음은 버린다
  line: 0.042,     // 박자가 일정한 곡에서 시작이 박자선에서 이 시간 안이면 선에 놓는다. 현악기나 보컬처럼 천천히 시작하는 소리는 30~40ms 벗어나 들리므로, 0.03이면 일부만 놓여 화음이 갈라진다
  chord: 0.032,    // 선에 놓지 못한 음은 이 시간 안에 함께 시작한 이웃과 시각을 맞춘다
  least: 0.07,     // 음은 적어도 이만큼(초) 이어진다. 같은 건반을 더 빨리 다시 치면 그때까지
  heard: 0.3,      // 내 악기의 조각에서 시작 확률이 이만큼이면 그 조각에서 들리는 음으로 본다(carry)
  off: 0.2,        // 간단한 규칙(ruleEnd): 끝났다는 신호가 이만큼이면 거기서 끝낸다
  ring: 0.5,       // 간단한 규칙(ruleEnd): 울린다는 확률이 이 아래로 내려가면 끝낸다
  crowd: 0.5,      // 악기를 어림할 때 이웃 음들의 악기를 얼마나 따를지
  few: 0.01,       // 전체 음의 이만큼도 안 되는 악기는 두지 않는다. 음 몇 개짜리 트랙이 생기지 않게 다른 악기로 보낸다
  held: 0.5,       // 되살리기(regain, sustain): 울림이 이보다 뚜렷한 동안을 한 토막으로 본다
  clear: 0.68,     // 되살리기: 토막의 울림(효과를 줄인 소리의 울림과 평균한 것)이 이만큼은 뚜렷해야 진짜 음으로 본다. 정답 곡에서 이 위의 토막은 84%가 진짜였다
  long: 0.16,      // 되살리기: 토막이 이만큼(초)은 이어져야 한다
  // 앞의 같은 음에서 울림이 이어져 온 자리는 그 음의 뒷부분이기 쉽다. 새 음으로 보려면 더 있어야 한다
  just: { p: 0.4, clear: 0.75, long: 0.4 },      // 되살리기: 앞의 음이 막 끝난 자리. 시작한 것 같다는 확률이 p, 울림이 clear, 길이가 long초를 모두 넘을 때만
  went: { p: 0.3, clear: 0.75, long: 0.4, most: 0.8 },      // 되살리기: 앞의 음이 끝나고 조금 지난 자리. 확률이 p를 넘거나, 울림이 clear와 long을 함께 넘거나, most초보다 길면
  still: 0.2,      // 되살리기: 울림이 이 아래로 내려간 적이 없으면 이어져 온 것으로 본다
  maybe: 0.15,     // 버린 음(leftover): 확률이 이만큼은 되는 후보만 확인 화면에 보여 준다. 정답 곡에서 놓친 음의 절반 가까이가 이 안에 있고, 보여 주는 것 가운데 셋 중 하나가 진짜다
  wide: 5,         // 버린 음: 고른 음들의 음역에서 이만큼(건반) 넘게 벗어난 것은 보여 주지 않는다
  fade: 20,        // 되살리기, 잇기: 원곡이 그 음의 가장 큰 때보다 이만큼(dB) 넘게 조용해지면 잔향만 남은 것이므로 거기서 끝낸다
};

/* ---------- 읽기 ---------- */
/* listen.py가 쓴 파일 -> { 이름: { T, on, fr, off } }. 지도는 칸 x 88건반, 0~65535 */
function readHeard(file) {
  const b = fs.readFileSync(file), e = b.indexOf(10), head = JSON.parse(b.toString('utf8', 0, e)), raw = zlib.inflateSync(b.subarray(e + 1)), a = new Uint16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length)), maps = {};
  let o = 0;
  for (const [name, T] of head.sounds) { const n = T * KEYS; maps[name] = { T, on: a.subarray(o, o + n), fr: a.subarray(o + n, o + 2 * n), off: a.subarray(o + 2 * n, o + 3 * n) }; o += 3 * n; }
  return maps;
}
/* 효과를 줄이지 않기로 했을 때 줄인 소리의 자리에 넣을 원래 소리(드럼과 베이스를 뺀 것). 빠른 방식은 그것을 따로 듣지 않으므로, 나머지와 보컬 조각에서 들은 것 가운데 뚜렷한 쪽으로 채운다 */
function plain(maps) {
  if (maps.rest || !maps.other) return maps.rest || maps.nodrum;
  const l = [maps.other, maps.vocals].filter(Boolean), T = Math.min(...l.map(m => m.T)), out = { T };
  for (const w of ['on', 'fr', 'off']) { const to = out[w] = new Uint16Array(T * KEYS); for (const m of l) for (let i = 0; i < to.length; i++) if (m[w][i] > to[i]) to[i] = m[w][i]; }
  return out;
}
const dB = x => 10 * Math.log10(x + 1e-12);
/* 소리의 크기. 1ms마다의 에너지를 쌓아 두어 어느 순간이든 바로 잰다 */
class Loud {
  constructor(y, rate = 44100) {
    const n = Math.floor(y.length / 44), c = this.sum = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) { let e = 0; for (let j = i * 44; j < i * 44 + 44; j++) e += y[j] * y[j]; c[i + 1] = c[i] + e; }
    this.perMs = rate / 44; this.power = c[n] / Math.max(1, n * 44);
  }
  /* t초 바로 앞(20ms)부터 0.2초 뒤까지의 크기(dB) */
  at(t) { const c = this.sum, n = c.length - 1, a = Math.min(n, Math.max(0, Math.round((t - 0.02) * this.perMs))), b = Math.min(n, Math.max(a, Math.round((t + 0.2) * this.perMs))); return dB((c[b] - c[a]) / Math.max(1, (b - a) * 44)); }
}
const levelOf = (song, name, t) => (song.loud[name] ? song.loud[name].at(t) : -120);

/* ---------- 후보 모으기 ---------- */
/* 건반 k가 막 시작한 순간(확률의 봉우리)들. 이웃 칸과 견줘 칸 사이의 시각까지 어림한다 */
function peaks({ T, on }, k, least) {
  const r = [], th = least * FULL;
  for (let t = 0; t < T; t++) {
    const v = on[t * KEYS + k];
    if (v < th) continue;
    const a = t ? on[(t - 1) * KEYS + k] : -1, b = t + 1 < T ? on[(t + 1) * KEYS + k] : -1;
    if (v <= a || v < b) continue;
    const l = a < 0 ? v : a, h = b < 0 ? v : b, d = 2 * (v - Math.min(l, h));
    r.push({ t, x: (t + (d > 1 ? Math.max(-0.5, Math.min(0.5, (h - l) / d)) : 0)) * HOP, p: v / FULL });
  }
  return r;
}
/* 여러 소리에서 같은 건반이 같은 때 시작한 것을 한 후보로 묶는다. { k, x: 시각, by: 소리 이름 -> 봉우리, best, stem: 가장 뚜렷한 조각, whole: 가장 뚜렷한 전체 소리 } */
function gather(maps) {
  const names = [...STEMS, ...WHOLE, DRY].filter(s => maps[s]), out = [];
  for (let k = 0; k < KEYS; k++) {
    const all = names.flatMap(s => peaks(maps[s], k, 0.04).map(p => ({ ...p, s }))).sort((a, b) => b.p - a.p), got = [];
    for (const q of all) {
      let g = null, d = RULE.same;
      for (const o of got) if (Math.abs(o.x - q.x) < d) { d = Math.abs(o.x - q.x); g = o; }
      if (!g) got.push({ k, x: q.x, by: { [q.s]: q }, best: q });
      else if (!g.by[q.s]) g.by[q.s] = q;
    }
    out.push(...got.filter(g => g.best.p >= RULE.faint));
  }
  const top = (g, l) => l.reduce((b, s) => (g.by[s] && (!b || g.by[s].p > b.p) ? g.by[s] : b), null);
  for (const g of out) { g.stem = top(g, STEMS); g.whole = top(g, WHOLE); }
  return out;
}

/* ---------- 근거 적기 ---------- */
const STEPS = [-31, -28, -24, -19, -12, -7, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 7, 12, 19, 24, 28];     // 배음 자리와 가까운 건반
const logit = p => { p = Math.min(0.99, Math.max(0.01, p)); return Math.log(p / (1 - p)); };
/* 지도에서 건반 k의 a~b칸을 본다 */
function look(m, which, k, a, b, how = 'mean') {
  if (!m || k < 0 || k >= KEYS) return 0;
  a = Math.max(0, a); b = Math.min(m.T - 1, b);
  if (b < a) return 0;
  let v = 0;
  for (let t = a; t <= b; t++) { const q = m[which][t * KEYS + k]; v = how === 'mean' ? v + q : Math.max(v, q); }
  return (how === 'mean' ? v / (b - a + 1) : v) / FULL;
}
/* 후보마다 한 줄 -> { rows: [Float32Array], names } */
function weigh(song, cands) {
  const { maps, loud, beat } = song, have = STEMS.filter(s => maps[s]), whole = maps.nodrum || maps.mix, byKey = Array.from({ length: KEYS }, () => []), names = [], rows = [];
  for (const g of cands) byKey[g.k].push(g);
  for (const l of byKey) l.sort((a, b) => a.x - b.x);
  const near = (k, x, f) => { let v = 0; if (k >= 0 && k < KEYS) for (const g of byKey[k]) { if (g.x < x - 0.05) continue; if (g.x > x + 0.05) break; v = Math.max(v, f(g)); } return v; };
  // 되풀이되는 악절끼리 견준 확률. 조각에서 들은 것과 전체에서 들은 것을 따로
  for (const [vote, f] of [['vStem', g => (g.stem ? g.stem.p : 0.01)], ['vWhole', g => (g.whole ? g.whole.p : 0.01)]]) {
    const l = byKey.map(l => l.map(g => ({ t: g.x * FPS, dt: 0, p: f(g) }))), v = beat.sure ? Steady.agree({ ...song.old.res, byKey: l }, song.old.ear, beat) : l;
    v.forEach((q, k) => q.forEach((c, i) => { byKey[k][i][vote] = c.p; }));
  }
  const order = cands.slice().sort((a, b) => a.x - b.x), from = x => { let a = 0, b = order.length; while (a < b) { const c = (a + b) >> 1; if (order[c].x < x) a = c + 1; else b = c; } return a; };
  for (const g of cands) {
    const row = [], put = (name, v) => { if (!rows.length) names.push(name); row.push(Number.isFinite(v) ? v : 0); };
    const { k, x } = g, own = g.stem || g.best, t = Math.round(x / HOP), mix = levelOf(song, 'mix', x), ps = have.map(s => (g.by[s] ? g.by[s].p : 0)).sort((a, b) => b - a);
    // 얼마나 뚜렷하게, 몇 군데서 들었나
    for (let i = 0; i < 3; i++) put(`조각 ${i + 1}등`, logit(ps[i] || 0));
    for (const s of [...WHOLE, 'bass']) put(`${s} 확률`, logit(g.by[s] ? g.by[s].p : 0));
    put('되풀이(조각)', logit(g.vStem)); put('되풀이(전체)', logit(g.vWhole));
    put('들린 조각 수', ps.filter(p => p > 0.3).length); put('조각 확률 합', ps.reduce((a, b) => a + b, 0));
    // 그 소리가 얼마나 큰가
    put('조각의 비중', loud[own.s] ? dB(loud[own.s].power / loud.mix.power) : 0); put('순간 크기', loud[own.s] ? levelOf(song, own.s, x) - mix : 0); put('드럼 크기', levelOf(song, 'drums', x) - mix);
    const xs = Object.values(g.by).map(q => q.x); put('시각이 퍼진 정도', Math.max(...xs) - Math.min(...xs));
    // 앞뒤로 어떻게 울리나
    for (const [w, m] of [['조각', maps[own.s]], ['전체', whole]]) {
      put(`${w}: 울림`, look(m, 'fr', k, t + 1, t + 4)); put(`${w}: 긴 울림`, look(m, 'fr', k, t + 5, t + 14)); put(`${w}: 앞 울림`, look(m, 'fr', k, t - 6, t - 2));
      put(`${w}: 끝 신호`, look(m, 'off', k, t - 3, t + 1, 'max')); put(`${w}: 앞 시작`, look(m, 'on', k, t - 12, t - 4, 'max')); put(`${w}: 뒤 시작`, look(m, 'on', k, t + 4, t + 12, 'max'));
    }
    // 에코와 리버브를 줄인 소리에서도 그런가. 메아리는 줄인 소리에서 약해지고, 진짜 음은 그대로 남는다
    const dry = maps[DRY], hit = m => look(m, 'on', k, t - 2, t + 2, 'max'), ring = m => look(m, 'fr', k, t, t + 4);
    put('줄인 소리: 시작', logit(hit(dry))); put('줄인 소리: 시작의 차이', logit(hit(dry)) - logit(hit(whole))); put('줄인 소리: 울림', ring(dry)); put('줄인 소리: 울림의 차이', ring(dry) - ring(whole));
    put('줄인 소리: 앞 울림', look(dry, 'fr', k, t - 6, t - 2)); put('줄인 소리: 앞 시작', look(dry, 'on', k, t - 12, t - 4, 'max')); put('줄인 소리: 뒤 시작', look(dry, 'on', k, t + 4, t + 12, 'max'));
    // 배음 자리와 이웃 건반이 함께 시작했나
    for (const d of STEPS) {
      put(`${d}: 전체`, near(k + d, x, o => (o.whole ? o.whole.p : 0))); put(`${d}: 같은 조각`, near(k + d, x, o => (o.by[own.s] ? o.by[own.s].p : 0)));
      if ([-24, -19, -12, 12, 19].includes(d)) put(`${d}: 울림`, look(maps[own.s], 'fr', k + d, t + 1, t + 5));
    }
    // 같은 건반의 앞뒤 음
    const l = byKey[k], i = l.indexOf(g);
    let before = null, after = null;
    for (let j = i - 1; j >= 0 && x - l[j].x < 1; j--) if (l[j].best.p > 0.35) { before = l[j]; break; }
    for (let j = i + 1; j < l.length && l[j].x - x < 1; j++) if (l[j].best.p > 0.35) { after = l[j]; break; }
    put('앞 음까지', before ? x - before.x : 1); put('앞 음 확률', before ? before.best.p : 0); put('뒤 음까지', after ? after.x - x : 1); put('뒤 음 확률', after ? after.best.p : 0);
    put('박자선까지', beat.sure ? Math.min(0.1, Math.abs(nearLine(beat, x) - x)) : 0.1); put('박자가 일정한가', beat.sure ? 1 : 0);
    let crowd = 0;
    for (let j = from(x - 0.04); j < order.length && order[j].x <= x + 0.04; j++) if (order[j] !== g) crowd += order[j].best.p;
    put('함께 시작한 음', crowd);
    rows.push(Float32Array.from(row));
  }
  return { rows, names };
}
function nearLine(beat, t) {
  const p = (t - beat.phase) / beat.beat, i = Math.floor(p), f = p - i;
  let b = 9;
  for (const l of [...beat.lines, 1]) if (Math.abs(l - f) < Math.abs(b - f)) b = l;
  return beat.phase + (i + b) * beat.beat;
}

/* ---------- 확률 매기기 ---------- */
/* 결정나무 묶음. 마디마다: 볼 근거 f(-1이면 잎), 기준 t(이하면 왼쪽), 왼쪽 가지 l(오른쪽은 l + 1), 잎의 값 v */
class Trees {
  constructor(j) {
    const take = (s, A) => { const b = Buffer.from(s, 'base64'); return new A(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
    this.names = j.names || []; this.sets = j.sets.map(s => ({ base: s.base, start: take(s.start, Int32Array), f: take(s.f, Int16Array), t: take(s.t, Float32Array), l: take(s.l, Int16Array), v: take(s.v, Float32Array) }));
  }
  prob(row) {
    let sum = 0;
    for (const { base, start, f, t, l, v } of this.sets) {
      let s = base;
      for (const at of start) { let n = 0; while (f[at + n] >= 0) n = l[at + n] + (row[f[at + n]] <= t[at + n] ? 0 : 1); s += v[at + n]; }
      sum += 1 / (1 + Math.exp(-s));
    }
    return sum / this.sets.length;
  }
}
/* kind: precise(12조각) 또는 fast(4조각) -> { notes: 음인지, ends: 어디서 끝나는지 } */
function openJudge(kind) { const j = JSON.parse(fs.readFileSync(path.join(__dirname, 'judge.json'), 'utf8'))[kind]; return { notes: new Trees(j), ends: new Trees(j.ends) }; }
function rate(trees, { rows, names }) {
  if (names.length && names.join() !== trees.names.join()) throw new Error('judge.js와 judge.json이 서로 맞지 않습니다.');
  return rows.map(r => trees.prob(r));
}

/* ---------- 음표로 ---------- */
/* 박자가 일정한 곡에서 박자선 바로 옆에 시작한 음은 선에 놓는다. 느려지는 끝부분처럼 박자가 흐트러진 곳은 그대로 둔다 */
function onLine(beat, x, reach = RULE.line) {
  if (!beat.sure || (beat.stray || []).some(s => x > s[0] && x < s[1])) return x;
  const t = nearLine(beat, x);
  return Math.abs(t - x) < reach ? t : x;
}
/* 선에 놓지 못한 음도 거의 함께 시작했으면 한 시각에 모은다. 그대로 두면 함께 친 화음이 갈라져 들린다 */
function together(list) {
  list.sort((x, y) => x.a - y.a);
  for (let i = 0, j; i < list.length; i = j) {
    let s = 0, w = 0;
    for (j = i; j < list.length && list[j].a - list[i].a < RULE.chord; j++) { s += list[j].p * list[j].a; w += list[j].p; }
    for (let k = i; k < j; k++) list[k].a = s / w;
  }
}
/* 끝을 정하는 간단한 규칙: 끝 신호가 오거나, 울림이 두 칸 이어 약해지거나, 다시 칠 때(n칸 뒤) 끝난다 */
function ruleEnd(fr, of, n) {
  const at = (x, q) => (q < x.length ? x[q] : 0);
  for (let q = 1; q < n; q++) {
    const o = at(of, q);
    if (q >= 2 && o >= RULE.off && o >= at(of, q - 1) && o > at(of, q + 1)) return q;
    if (at(fr, q) < RULE.ring && at(fr, q + 1) < RULE.ring) return q;
  }
  return n;
}
/*
 * a초에 시작한 건반 k의 음이 끝날 만한 때를 모두 모으고 때마다 근거를 적는다. own은 그 음이 가장 뚜렷한 조각, next는 같은 건반을 다시 치는 때(초).
 * 한 조각만 보면 나누다가 깎인 울림을 끝으로 잘못 보기 쉬우므로 원곡 같은 전체 소리도, 리버브 때문에 늘어진 끝을 알아보게 효과를 줄인 소리도 함께 본다.
 * -> { t0: 시작 칸, ends: 끝까지의 칸 수들, rows: 근거, rule: 규칙(조각과 전체를 함께 본 것)이 고른 끝의 번호 }
 */
function endings(maps, k, a, own, next) {
  const S = STEMS.filter(s => maps[s]), W = WHOLE.filter(s => maps[s]), T = Math.min(...[...S, ...W, DRY].map(s => maps[s].T)), t0 = Math.min(T - 3, Math.max(0, Math.round(a / HOP))), n = Math.min(T - 1, t0 + FAR, Math.round(Math.min(next, 1e6) / HOP)) - t0;
  if (n < 2) return { t0, ends: [Math.max(1, n)], rows: [], rule: 0 };
  const m = Math.min(T, t0 + n + 6) - t0, line = (s, w) => { const x = new Float32Array(m), y = maps[s][w]; for (let q = 0; q < m; q++) x[q] = y[(t0 + q) * KEYS + k] / FULL; return x; };
  const most = l => l.reduce((x, y) => x.map((v, q) => Math.max(v, y[q]))), take = (l, w, s) => (l.includes(s) ? line(s, w) : most(l.map(s => line(s, w))));
  if (!own || !maps[own]) own = S.reduce((b, s) => { const v = look(maps[s], 'on', k, t0 - 1, t0 + 1, 'max'); return v > b.v ? { s, v } : b; }, { s: S[0], v: -1 }).s;
  const seven = w => [line(own, w), most(W.map(s => line(s, w))), most(S.map(s => line(s, w))), ...WHOLE.map(s => take(W, w, s)), line(DRY, w)], fr = seven('fr'), of = seven('off'), on = most([...S, ...W].map(s => line(s, 'on')));
  // 끝날 만한 때: 규칙 두 가지가 고른 때, 다시 치는 때, 끝 신호의 봉우리, 울림이 약해지는 때
  const r1 = ruleEnd(fr[0], of[0], n), r2 = ruleEnd(most([fr[0], fr[1]]), most([of[0], of[1]]), n), must = new Set([n, r1, r2]), c = new Set(must);
  const add = q => { if (!must.has(q - 1) && !must.has(q + 1)) c.add(q); };
  for (const x of of) for (let q = 2; q < n; q++) if (x[q] >= 0.05 && x[q] >= x[q - 1] && x[q] > x[Math.min(q + 1, m - 1)]) add(q);
  for (const x of fr.slice(0, 4)) for (const th of [0.15, 0.3, 0.5, 0.7]) for (let q = 1; q < n; q++) if (x[q] < th && x[Math.min(q + 1, m - 1)] < th) { add(q); break; }
  const ends = [];
  for (const q of [...c].sort((x, y) => x - y)) if (!ends.length || q - ends[ends.length - 1] >= 2 || must.has(q)) ends.push(q);
  const over = (x, a, b, f, none) => { if (b < a) return none; let v = f === 'mean' ? 0 : x[a]; for (let q = a; q <= b; q++) v = f === 'mean' ? v + x[q] : f === 'max' ? Math.max(v, x[q]) : Math.min(v, x[q]); return f === 'mean' ? v / (b - a + 1) : v; };
  const wide = (x, a, b, f) => { let v = f === 'mean' ? 0 : -1; for (let q = a; q <= b; q++) { const y = x[Math.min(m - 1, Math.max(0, q))]; v = f === 'mean' ? v + y : Math.max(v, y); } return f === 'mean' ? v / (b - a + 1) : v; };
  const again = over(on, Math.max(0, n - 1), Math.min(m - 1, n + 1), 'max', 0), rows = ends.map((q, i) => {
    const row = [Math.log(q), q / n, Math.log(n), q === n ? 1 : 0, i, ends.length, k, STEMS.indexOf(own)];
    for (const x of of) row.push(wide(x, q - 1, q + 1, 'max'), over(x, 2, q - 2, 'max', 0), over(x, q + 2, n - 1, 'max', 0));
    for (const x of fr) row.push(wide(x, q - 4, q - 1, 'mean'), wide(x, q + 1, q + 4, 'mean'), over(x, 1, Math.max(1, q - 1), 'min', 0), over(x, q, n - 1, 'mean', 0));
    row.push(wide(on, q, q + 3, 'max'), again);
    for (const r of [r1, r2]) row.push(Math.max(-50, Math.min(50, q - r)), Math.abs(Math.log(q / r)), Math.log(r));
    return Float32Array.from(row);
  });
  return { t0, ends, rows, rule: ends.indexOf(r2) };
}
/* 끝 후보 가운데 가장 그럴듯한 것의 번호 */
const bestEnd = trees => e => e.rows.map(r => trees.prob(r)).reduce((b, p, i, l) => (p > l[b] ? i : b), 0);
/* 확률이 문턱을 넘은 후보 -> 시각 순서의 음표 { a, b, key, p, stem }. 같은 건반은 뗀 뒤에만 다시 누른다. end는 endings에서 끝의 번호를 고르는 함수 */
function pick(song, cands, probs, end, thr = RULE.thr) {
  const { maps, beat } = song, out = [], byKey = Array.from({ length: KEYS }, () => []);
  for (const n of cands.map((g, i) => ({ g, p: probs[i] })).filter(n => n.p >= thr && levelOf(song, 'mix', n.g.x) > RULE.silence).sort((x, y) => x.g.x - y.g.x)) {
    const l = byKey[n.g.k], o = l[l.length - 1];
    if (!o || n.g.x - o.g.x >= 0.055) l.push(n); else if (n.p > o.p) l[l.length - 1] = n;
  }
  const all = byKey.flat();
  for (const n of all) n.a = onLine(beat, n.g.x);
  together(all.filter(n => n.a === n.g.x));
  for (const n of all) n.a = Math.max(0, n.a);
  for (let k = 0; k < KEYS; k++) {
    const l = byKey[k], m = l.filter((n, i) => !i || n.a - l[i - 1].a >= 0.045);
    m.forEach((n, i) => {
      const next = m[i + 1], e = endings(maps, k, n.a, n.g.stem && n.g.stem.s, next ? next.a : Infinity);
      let b = Math.max(n.a + RULE.least, (e.t0 + e.ends[end(e, n)]) * HOP);
      if (next) b = Math.max(n.a + 0.01, Math.min(b, next.a - 0.004));
      out.push({ a: n.a, b, key: k + 21, p: n.p, stem: n.g.stem ? n.g.stem.s : null });
    });
  }
  return assign(song, [...out, ...regain(song, out, cands, probs)].sort((x, y) => x.a - y.a || x.key - y.key));
}
/*
 * 그 건반이 울리고 있나(0~1). 전체 소리 가운데 두 번째로 뚜렷한 것과 조각 가운데 가장 뚜렷한 것을 견줘 작은 쪽을 쓴다. 한 군데서만 들린 것은 믿지 않는다
 */
function ringing(maps) {
  const W = [...new Set([...WHOLE, DRY].map(s => maps[s]).filter(Boolean))].map(m => m.fr), S = STEMS.filter(s => maps[s]).map(s => maps[s].fr);
  const ring = (t, k) => {
    const i = t * KEYS + k;
    let a = 0, b = 0, c = 0;
    for (const m of W) { const v = m[i]; if (v > a) { b = a; a = v; } else if (v > b) b = v; }
    for (const m of S) if (m[i] > c) c = m[i];
    return Math.min(W.length > 1 ? b : a, c) / FULL;
  };
  return { ring, dry: (t, k) => maps[DRY].fr[t * KEYS + k] / FULL };
}
/* 건반 k가 뚜렷이 울리는데 음이 적혀 있지 않은 토막들 { from, to (칸), p }. busy는 그 건반의 음 [[시작, 끝(칸)], ...] */
function gaps({ ring, dry }, k, T, busy) {
  const free = new Uint8Array(T).fill(1), out = [];
  for (const [a, b] of busy) free.fill(0, Math.max(0, a), Math.max(0, Math.min(T, b + 1)));
  for (let t = 0; t < T; t++) {
    if (!free[t] || ring(t, k) <= RULE.held) continue;
    let end = t + 1, sum = 0;
    for (let q = t + 1, miss = 0; q < T && free[q] && miss <= 3; q++) if (ring(q, k) > RULE.held) { miss = 0; end = q + 1; } else miss++;
    for (let q = t; q < end; q++) sum += (ring(q, k) + dry(q, k)) / 2;
    const p = sum / (end - t);
    if ((end - t) * HOP >= RULE.long && p >= RULE.clear) out.push({ from: t, to: end, p });
    t = end;
  }
  return out;
}
const frames = n => [Math.round(n.a / HOP), Math.round(n.b / HOP)];
/* 음이 end칸에 끝난 뒤 from칸까지 울림이 끊기지 않고 이어져 왔나. 막 끝났으면(0.16초, 8칸) 늘 그렇다고 본다 */
const JUST = 8;
function lasting({ ring }, k, end, from) {
  if (end < from - JUST) for (let t = end; t < from; t++) if (ring(t, k) < RULE.still) return false;
  return true;
}
/* a~b초에 이어지는 음이 원곡에서 사그라드는 때. 그런 때가 없으면 b */
function fading(song, a, b) {
  let top = -Infinity;
  for (let t = a; t < b; t += 0.1) { const v = levelOf(song, 'mix', t); if (v < top - RULE.fade) return t; top = Math.max(top, v); }
  return b;
}
/*
 * 시작을 뚜렷이 못 들어 버려진 음을 되살린다. 활로 이어 켜는 바이올린처럼 부드럽게 넘어가는 음은 시작 신호가 약해 판정기가 버리지만, 울림은 여러 소리에서 또렷하다.
 * 앞의 같은 음에서 울림이 이어져 온 자리는 그 음의 뒷부분이기 쉽다(sustain). 하지만 반주가 친 음에 이어 가락이 같은 높이로 들어오기도 하므로, 뚜렷하고 긴 것은 새 음으로 본다
 */
function regain(song, notes, cands, probs) {
  const { maps, beat } = song, ring = ringing(maps), T = Math.min(...Object.values(maps).map(m => m.T)), byKey = Array.from({ length: KEYS }, () => []), near = Array.from({ length: KEYS }, () => []), out = [];
  for (const n of notes) byKey[n.key - 21].push(n);
  cands.forEach((g, i) => { if (probs[i] >= 0.1) near[g.k].push({ x: g.x, p: probs[i] }); });
  for (let k = 0; k < KEYS; k++) {
    const l = byKey[k], busy = l.map(frames);
    for (const { from, to, p } of gaps(ring, k, T, busy)) {
      const t = from * HOP, c = near[k].filter(c => c.x > t - 0.12 && c.x < t + 0.12).reduce((x, y) => (x && x.p >= y.p ? x : y), null), x = c ? c.x : t - 0.03, a = Math.max(0, onLine(beat, x)), next = l.reduce((m, n) => (n.a > a && n.a < m ? n.a : m), Infinity);
      const old = l.filter((n, i) => busy[i][0] < from && lasting(ring, k, busy[i][1], from)), just = old.some(n => frames(n)[1] >= from - JUST), hint = c ? c.p : 0, long = (to - from) * HOP, sure = q => p >= q.clear && long >= q.long;
      if (just ? hint < RULE.just.p || !sure(RULE.just) : old.length && hint < RULE.went.p && !sure(RULE.went) && long < RULE.went.most) continue;
      if (levelOf(song, 'mix', a) <= RULE.silence || l.some(n => Math.abs(n.a - a) < 0.055)) continue;
      for (const n of old) if (n.b > a - 0.004) n.b = Math.max(n.a + 0.01, a - 0.004);
      const b = Math.min(fading(song, a, to * HOP), next - 0.004);
      if (b - a >= RULE.least) out.push({ a, b, key: k + 21, p, stem: null, back: true });
    }
  }
  return out;
}
/*
 * 버린 후보 가운데 그럴듯한 것 -> 음표 { a, b, key, p, stem }. MIDI에는 넣지 않는다. 확인 화면이 흐리게 보여 주고, 사용자가 들어 보고 눌러 살린다.
 * notes는 pick이 고른 음들이다. 그 음과 같은 건반에서 함께 시작한 후보는 같은 소리를 두 번 들은 것이므로 뺀다
 */
function leftover(song, notes, cands, probs, end) {
  const { maps, beat } = song, byKey = Array.from({ length: KEYS }, () => []), kept = Array.from({ length: KEYS }, () => []), starts = notes.map(n => n.a).sort((x, y) => x - y), keys = notes.map(n => n.key - 21), lo = Math.min(...keys) - RULE.wide, hi = Math.max(...keys) + RULE.wide, out = [];
  for (const n of notes) kept[n.key - 21].push(n.a);
  const beside = x => { let i = 0, j = starts.length; while (i < j) { const m = (i + j) >> 1; if (starts[m] < x) i = m + 1; else j = m; } return [starts[i - 1], starts[i]].filter(s => Math.abs(s - x) < RULE.chord).sort((s, t) => Math.abs(s - x) - Math.abs(t - x))[0]; };
  cands.forEach((g, i) => { if (probs[i] >= RULE.maybe && probs[i] < RULE.thr && g.k >= lo && g.k <= hi && levelOf(song, 'mix', g.x) > RULE.silence) byKey[g.k].push({ g, p: probs[i] }); });
  for (let k = 0; k < KEYS; k++) {
    const l = [];
    for (const n of byKey[k].sort((x, y) => x.g.x - y.g.x)) {
      n.a = Math.max(0, beside(n.g.x) ?? onLine(beat, n.g.x));      // 함께 시작한 음이 있으면 그 시각에 맞춘다
      if (kept[k].some(a => Math.abs(a - n.a) < 0.055 || Math.abs(a - n.g.x) < 0.055)) continue;
      const o = l[l.length - 1];
      if (!o || n.a - o.a >= 0.055) l.push(n); else if (n.p > o.p) l[l.length - 1] = n;
    }
    for (const n of l) {
      const next = kept[k].reduce((m, a) => (a > n.a && a < m ? a : m), Infinity), e = endings(maps, k, n.a, n.g.stem && n.g.stem.s, next);
      out.push({ a: n.a, b: Math.max(n.a + 0.01, Math.min(next - 0.004, Math.max(n.a + RULE.least, (e.t0 + e.ends[end(e, n)]) * HOP))), key: k + 21, p: n.p, stem: n.g.stem ? n.g.stem.s : null });
    }
  }
  return out.sort((x, y) => x.a - y.a || x.key - y.key);
}
/* 어느 악기의 음인가: 그 조각에서 뚜렷하게 들렸는지, 그 순간 그 조각이 큰지, 가까운 때에 비슷한 높이를 치는 음들이 어느 조각인지를 함께 본다 */
function assign(song, notes) {
  const K = STEMS.filter(s => song.maps[s]);
  if (!K.length) return notes.map(n => ({ ...n, stem: 'mix' }));
  const own = notes.map(n => { const t = Math.round(n.a / HOP), mix = levelOf(song, 'mix', n.a); return K.map(s => logit(look(song.maps[s], 'on', n.key - 21, t - 2, t + 2, 'max')) + 0.05 * Math.max(-40, levelOf(song, s, n.a) - mix)); });
  let now = notes.map((n, i) => (n.stem ? K.indexOf(n.stem) : own[i].indexOf(Math.max(...own[i])))), open = K.map(() => true);
  const vote = () => {
    let from = 0;
    now = notes.map((n, i) => {
      const votes = new Float64Array(K.length);
      let all = 1e-6, best = -1, top = -Infinity;
      while (notes[from].a < n.a - 4) from++;
      for (let j = from; j < notes.length && notes[j].a <= n.a + 4; j++) if (j !== i) { const g = Math.exp(-0.5 * ((notes[j].key - n.key) / 7) ** 2 - Math.abs(notes[j].a - n.a) / 4); votes[now[j]] += g; all += g; }
      K.forEach((_, s) => { const v = own[i][s] + 4 * RULE.crowd * votes[s] / all; if (open[s] && v > top) { top = v; best = s; } });
      return best;
    });
  };
  for (let round = 0; round < 3; round++) vote();
  const many = K.map((_, s) => now.filter(k => k === s).length >= RULE.few * notes.length);
  if (many.some(m => m) && many.some((m, s) => !m && now.includes(s))) { open = many; vote(); }
  return notes.map((n, i) => ({ ...n, stem: K[now[i]] }));
}

/*
 * 다른 악기 때문에 끊긴 음을 이어 준다. 악기가 정해진 뒤에 부른다.
 *
 * pick은 같은 건반을 다시 치면 앞 음을 끝낸다. 한 악기라면 맞지만, 플루트가 길게 부는 동안 기타가 같은 높이의 음을 치면 플루트의 음까지 끊긴다.
 * 그래서 다음 같은 음이 다른 악기의 것이면, 내 악기의 조각에서 언제 끝나는지 다시 본다. 내 악기가 다시 칠 때(이름이 같은 음이나, 내 조각에서도
 * 새로 시작한 음)까지만 이어 간다. 내 조각이 없거나(빠른 방식) 거기서 들리지 않으면 효과를 줄인 소리에서 보고, 그때는 악기 이름으로만 가른다.
 */
function carry(song, notes) {
  const byKey = new Map();
  for (const n of notes) byKey.set(n.key, [...(byKey.get(n.key) || []), n]);
  return notes.map(n => {
    const k = n.key - 21, t0 = Math.round(n.a / HOP), later = byKey.get(n.key).filter(o => o.a > n.a), next = later[0], onset = (m, t) => look(m, 'on', k, t - 2, t + 2, 'max');
    if (!next || next.stem === n.stem) return n;
    const own = song.maps[n.stem], alone = !!own && onset(own, t0) >= RULE.heard, m = alone ? own : song.maps[DRY];
    if (!alone && onset(m, t0) < RULE.heard) return n;
    const again = later.find(o => o.stem === n.stem || (alone && onset(m, Math.round(o.a / HOP)) >= RULE.heard)), stop = Math.min(m.T - 1, t0 + FAR, again ? Math.round(again.a / HOP) : Infinity);
    const line = w => Float32Array.from({ length: Math.min(m.T, stop + 3) - t0 }, (_, q) => m[w][(t0 + q) * KEYS + k] / FULL), end = t0 + ruleEnd(line('fr'), line('off'), stop - t0), b = again ? Math.min(end * HOP, again.a - 0.004) : end * HOP;
    return b > next.a - 0.02 && b > n.b + 0.05 ? { ...n, b } : n;
  });
}

/*
 * 활로 켜거나 불거나 부르는 음이 아직 울리는데 끝난 것으로 적혔으면, 울림이 그칠 때까지 잇는다. 악기가 정해진 뒤에 부른다.
 * 정답 곡으로 재면 길이가 맞는 음이 조금 준다. 다른 악기가 같은 높이를 이어받은 자리까지 잇기 때문인데, 그때도 그 높이의 소리는 계속 난다.
 * 피아노나 기타처럼 치고 나서 사그라지는 악기는 그대로 둔다(길게 이으면 오히려 듣기 나쁘다)
 */
function sustain(song, notes) {
  const R = ringing(song.maps), T = Math.min(...Object.values(song.maps).map(m => m.T)), byKey = new Map(), longer = new Map();
  for (const n of notes) byKey.set(n.key, [...(byKey.get(n.key) || []), n]);
  for (const [key, l] of byKey) {
    if (!l.some(n => HELD.includes(n.stem))) continue;
    for (const { from, to } of gaps(R, key - 21, T, l.map(frames))) {
      const n = l.filter(n => n.a / HOP < from && Math.abs(n.b / HOP - from) <= JUST).sort((x, y) => y.b - x.b)[0];
      if (!n || !HELD.includes(n.stem)) continue;
      const next = l.reduce((m, o) => (o.a > n.a + 0.01 && o.a < m ? o.a : m), Infinity), b = Math.min(fading(song, n.a, to * HOP), next - 0.004);
      if (b > n.b + 0.05) longer.set(n, b);
    }
  }
  return notes.map(n => (longer.has(n) ? { ...n, b: longer.get(n) } : n));
}

module.exports = { HOP, STEMS, RULE, Loud, dB, levelOf, readHeard, plain, gather, weigh, endings, openJudge, rate, pick, leftover, carry, sustain, bestEnd, onLine };
