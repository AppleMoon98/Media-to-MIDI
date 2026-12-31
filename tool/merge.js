/*
 * merge.js: 들은 것에서 음을 골라 MIDI로 쓴다. convert.py가 부른다.
 *
 *   node tool/merge.js 작업폴더 결과폴더 곡이름 [원곡파일] [세기] [ask] [wet]      세기: keep, top, top:5(센 음 5%를 빼고), all
 *
 * ask를 붙이면 convert.py에 몇 번 묻는다. 한 줄로 내보내고, 한 줄로 된 답(JSON)을 표준 입력으로 받을 때까지 기다린다.
 *   @음 { notes, left }                             -> { who, left: 음마다 [악기 이름, 크기(dB)], feel } (group.py). notes와 left는 [[시작, 끝, 건반], ...]이고,
 *                                                     left는 버린 음(judge.js의 leftover)이다. feel은 확인 화면에서 비슷한 음을 찾는 데 쓰는 자료다
 *   @가림 [[시작, 끝, 건반, 악기 이름], ...]            -> 다른 악기의 긴 음에 가려져 빠진 가락 (group.py의 beneath). 정밀 방식에서만 묻는다
 *   @노래 [[시작, 끝, 건반, 세기, 악기 이름], ...]       -> 보컬 파트에서 고칠 것 (voice.py). 보컬 음이 있을 때만 묻는다
 * 붙이지 않으면 judge.js가 어림한 악기를 그대로 쓰고, 세기도 그 악기 조각의 순간 크기로 어림한다.
 * wet을 붙이면 에코와 리버브를 줄인 소리를 보지 않고 원래 소리만으로 고른다. 메아리도 음으로 적힐 수 있다.
 *
 * 작업폴더에 있어야 할 것 (소리는 모두 원곡과 길이가 같다)
 *   원본.wav        원곡
 *   정보.json       어떻게 나눴는지. model이 fast면 빠른 방식(4조각), 아니면 정밀 방식(12조각)
 *   조각/이름.flac   나눈 소리. drums는 꼭 있어야 한다
 *   들은것.bin       Dettato가 소리마다 들은 것 (listen.py)
 *   효과줄인것.bin   에코와 리버브를 줄인 소리에서 들은 것 (dry.py). wet이면 없어도 된다
 *   드럼.json        MuScriptor가 드럼 조각을 듣고 적은 것 [[초, 건반], ...]. 없어도 된다
 *   드럼2.json       그것을 dettato-drums가 들은 것과 견줘 고른 것 { hits: [[초, 건반, 크기(dB)], ...] } (kit.py). 없거나 hits가 비었으면 드럼.json을 쓴다
 *
 * 음을 고르는 일은 judge.js가, 파일을 쓰는 일은 write.js가 한다. 기존 변환기의 엔진은 원곡을 한 번 듣고 박자를 찾는 데만 쓴다. 그것이 못 찾으면 findBeat가 한 번 더 찾는다.
 */
'use strict';
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const C = require('../test/core.js'), J = require('./judge.js'), W = require('./write.js'), { Steady } = require('../src/steady.js');
const RANGE = 47;        // 세기: 크기 차이(dB)를 얼마나 살릴지. 작을수록 크게 벌어진다. 실제 곡에서 듣기 좋은 정도로 정했다
const LIFT = 1;          // 높은 음에 한 옥타브마다 보탤 크기(dB). 실제 악기는 같은 세기로 쳐도 높은 음이 이만큼 작게 울린다(공개 악기 소리 21가지로 재서 0.8). 보태지 않으면 가락이 반주에 묻힌다
const CLEAR = 0.7;       // findBeat는 이만큼 또렷이 들린 음만 본다
const SING = { line: 0.052, near: 0.05, least: 0.1, p: 0.8 };   // 채워 넣는 노래 음: 16분음표 선에서 line초 안이면 선에 놓고, near초 안에서 시작하는 보컬 음이 있으면 놓지 않는다. 적어도 least초 울린다. p는 확인 화면에 보일 확신
const DRUM = {
  range: 40,             // 드럼의 RANGE
  late: 0.012,           // MuScriptor는 이만큼(초) 늦게 적는다. kit.py의 LATE와 같아야 한다
  line: 0.04,            // 박자선에서 이 시간 안이면 선에 놓는다
  quiet: -30,            // 그 순간 드럼 조각이 원곡보다 이만큼(dB) 넘게 작으면 헛것이다
  none: -25,             // 드럼 조각 전체가 원곡보다 이만큼 넘게 작으면 드럼이 없는 곡이다. 빈 소리에서도 드럼을 지어내므로 모두 버린다
};

/* ---------- 읽기 ---------- */
/* 나눠 둔 FLAC은 한 줄 그대로 읽는다. core.js의 openSound는 두 줄로 늘리면서 3dB를 깎아 원본과 크기를 견줄 수 없다 */
function mono(file) {
  if (/\.flac$/i.test(file)) {
    const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', '44100', '-'], { maxBuffer: 2 ** 31 - 1 });
    if (r.error || r.status) throw new Error(`${path.basename(file)} 을(를) 읽지 못했습니다`);
    return { y: new Float32Array(r.stdout.buffer.slice(r.stdout.byteOffset, r.stdout.byteOffset + (r.stdout.length & ~3))), rate: 44100 };
  }
  const a = C.openSound(file), n = a.length, c = a.numberOfChannels, y = new Float32Array(n);
  for (let j = 0; j < c; j++) { const d = a.getChannelData(j); for (let i = 0; i < n; i++) y[i] += d[i] / c; }
  return { y, rate: a.sampleRate };
}
/* 원곡과 작업폴더 -> judge.js가 쓰는 song. wet: 효과를 줄인 소리를 보지 않는다 */
async function read(file, work, wet = false) {
  const { y, rate } = mono(file), loud = { mix: new J.Loud(y, rate) }, dir = path.join(work, '조각');
  for (const f of fs.readdirSync(dir)) if (/\.flac$/i.test(f)) loud[path.parse(f).name] = new J.Loud(mono(path.join(dir, f)).y);
  const old = await C.listen(await C.openEngine(), { sampleRate: rate, length: y.length, numberOfChannels: 1, getChannelData: () => y }, false), { beat, notes } = C.settle(old, { sens: 50 });
  const heard = J.readHeard(path.join(work, '들은것.bin')), maps = { ...heard, ...(wet ? { dry: J.plain(heard) } : J.readHeard(path.join(work, '효과줄인것.bin'))) }, dur = y.length / rate;
  return { maps, loud, old, beat: beat.sure ? beat : findBeat(maps, rawDrums(work), dur, notes) || beat, dur };
}
/* 드럼 타격 [[초, 건반, 크기(dB, 모르면 없음)], ...] */
function rawDrums(work) {
  const get = f => (fs.existsSync(path.join(work, f)) ? JSON.parse(fs.readFileSync(path.join(work, f), 'utf8')) : null), raw = get('드럼.json'), kit = get('드럼2.json');
  return kit && kit.hits ? kit.hits : (raw || []).map(([t, key]) => [t - DRUM.late, key]);
}

/* ---------- 박자 ---------- */
/*
 * 기존 엔진이 일정한 박자를 못 찾은 곡에서 한 번 더 찾는다. Dettato가 또렷이 들은 음과 드럼은 시작 시각이 훨씬 정확하므로 그것들로 다시 본다.
 * 앞부분만 자유롭게 연주하는 곡도 있으므로, 처음 찾은 박자에서 벗어나는 구간은 빼고 박자선을 다시 정한다. 그래도 일정하지 않으면 null
 */
function findBeat(maps, drums, dur, notes) {
  const hits = [...J.gather(maps).filter(g => g.best.p >= CLEAR).map(g => ({ t: g.x, w: g.best.p, low: g.k < 27 ? 400 : 0 })), ...drums.map(([t]) => ({ t, w: 1, low: 0 }))].sort((a, b) => a.t - b.t);
  if (hits.length < 60) return null;
  // 시작 시각들이 한 박의 2, 4, 6등분 줄에 가장 잘 모이는 빠르기. 넉넉히 훑은 뒤 가까운 곳을 촘촘히 본다
  const some = hits.filter((_, i) => i % Math.ceil(hits.length / 1500) === 0), turn = f => { let x = 0, y = 0; for (const h of some) { const a = 2 * Math.PI * f * h.t; x += h.w * Math.cos(a); y += h.w * Math.sin(a); } return Math.hypot(x, y); };
  let bpm = 0, top = -1;
  const scan = (from, to, step) => { for (let b = from; b < to; b += step) { const s = Math.max(turn(b / 15), 0.97 * turn(b / 10)) + 0.5 * turn(b / 30); if (s > top) { top = s; bpm = b; } } };
  scan(60, 185, 0.02); scan(bpm - 0.02, bpm + 0.02, 0.002);
  if (Math.abs(Math.round(bpm) - bpm) <= 0.06) bpm = Math.round(bpm);          // 만든 음악은 대부분 딱 떨어지는 빠르기다
  const read = l => Steady.rhythm({ peaks: l }, bpm, dur, l.map(h => ({ a: h.t, p: h.w, hit: 1 })), true), first = read(hits);
  if (!first || !first.sure) return null;
  const calm = hits.filter(h => !first.stray.some(s => h.t > s[0] && h.t < s[1])), next = calm.length >= 60 ? read(calm) : null;
  const beat = next && next.sure ? { ...next, stray: [...first.stray, ...next.stray] } : first;
  return { ...beat, bar: Steady.downbeat(beat, notes) };
}

/* ---------- 세기와 드럼 ---------- */
/* 음마다의 크기(dB)를 세기로 바꾼다. 가장 큰 축에 드는 음(위 5%의 경계)이 108이다. 악기끼리도 한 잣대로 견주므로 작게 깔리는 악기는 작게 남는다 */
const topOf = db => db.slice().sort((a, b) => a - b)[Math.floor(db.length * 0.95)] ?? 0, force = (db, top, range = RANGE) => Math.min(127, Math.max(20, Math.round(108 * 10 ** ((db - top) / range))));
function touch(list, db, range = RANGE) {
  const top = topOf(db);
  return list.map((n, i) => ({ ...n, vel: force(db[i], top, range) }));
}
/* 음마다의 크기를 모를 때의 어림: 그 악기 조각이 그 순간 얼마나 큰가. 함께 친 음이 모두 같은 세기가 되고, 큰 소리와 한 조각에 든 작은 음이 너무 세진다 */
const level = (song, list, range) => touch(list, list.map(n => J.levelOf(song, n.stem, n.a)), range);
function drumNotes(song, raw) {
  const { loud, beat } = song, last = new Map(), out = [];
  if (J.dB(loud.drums.power / loud.mix.power) < DRUM.none) return out;
  for (const [t, key, db] of raw.slice().sort((x, y) => x[0] - y[0])) {
    const a = Math.max(0, J.onLine(beat, t, DRUM.line)), mix = loud.mix.at(a);
    if (a - (last.get(key) ?? -9) < 0.04 || mix < J.RULE.silence || loud.drums.at(a) - mix < DRUM.quiet) continue;
    last.set(key, a);
    out.push({ a, b: a + 0.08, key, stem: 'drums', db });
  }
  // 크기를 모르면 그 순간 드럼 조각의 크기로 어림한다. 그러면 킥과 함께 친 하이햇이 킥만큼 세진다
  return out.every(n => Number.isFinite(n.db)) ? touch(out, out.map(n => n.db), DRUM.range) : level(song, out, DRUM.range);
}

/* ---------- 처음부터 끝까지 ---------- */
/* 음표 고르기. 확률이나 끝 고르는 법을 주면 그것으로 고른다. seen에는 후보와 확률을 적어 둔다 */
function choose(song, judge, probs = null, end = J.bestEnd(judge.ends), seen = {}) {
  const cands = J.gather(song.maps);
  probs = probs || J.rate(judge.notes, J.weigh(song, cands));
  Object.assign(seen, { cands, probs, end });
  return level(song, J.pick(song, cands, probs, end));
}
/* convert.py에 한 줄로 묻고 한 줄로 답을 받는다 */
let answers = null;
async function consult(what, data) {
  answers ||= require('readline').createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  process.stdout.write(`@${what} ${JSON.stringify(data)}\n`);
  const { value, done } = await answers.next();
  if (done) throw new Error('답을 받지 못했습니다');
  return JSON.parse(value);
}
/* 음마다의 악기와 크기를 물어보고, 다른 악기의 긴 음에 가려진 가락을 더한다 -> { notes, left: 버린 음, feel }. row는 feel에서 그 음의 줄 번호 */
async function ask({ maps, beat }, notes, left) {
  const say = l => l.map(n => [+n.a.toFixed(4), +n.b.toFixed(4), n.key]), got = await consult('음', { notes: say(notes), left: say(left) });
  if (got.who.length !== notes.length || got.left.length !== left.length) throw new Error('악기를 정하지 못했습니다');
  const all = notes.map((n, i) => ({ ...n, stem: got.who[i][0], db: got.who[i][1], row: i })), high = n => LIFT * (n.key - 60) / 12;
  if (maps.strings || maps.wind) for (const [t, end, key, stem, db, p] of await consult('가림', all.map(n => [+n.a.toFixed(4), +n.b.toFixed(4), n.key, n.stem]))) {
    const a = J.onLine(beat, t);
    for (const n of all) if (n.key === key && n.stem === stem && n.a < a && n.b > a - 0.004) n.b = a - 0.004;      // 같은 악기가 내던 음이면 거기서 다시 낸다. 다른 악기의 음은 그대로 함께 울린다
    all.push({ a, b: Math.max(a + J.RULE.least, end), key, stem, db, p });
  }
  all.sort((x, y) => x.a - y.a || x.key - y.key);
  const top = topOf(all.map(n => n.db + high(n))), lost = left.map((n, i) => ({ ...n, stem: got.left[i][0], vel: force(got.left[i][1] + high(n), top), row: notes.length + i }));
  // 악기를 바꾸면 크기를 재는 때도 달라진다(치는 악기는 막 쳤을 때, 켜거나 부는 악기는 다 커졌을 때). 확인 화면이 바꿔 쓸 수 있게 두 가지 세기를 모두 적어 둔다
  const feel = got.feel && { ...got.feel, vel: [...notes, ...left].map((n, i) => got.feel.db[i].map(db => force(db + high(n), top))) };
  return { notes: touch(all, all.map(n => n.db + high(n))), left: lost, feel };
}
/* 확인 화면에 담을 자료를 마지막 음 목록의 순서로 다시 늘어놓는다. 나중에 더한 음처럼 자료가 없는 음은 0으로 채운다 */
function lineUp(feel, list) {
  if (!feel) return null;
  const pack = (bytes, wide) => { const from = Buffer.from(bytes, 'base64'), to = Buffer.alloc(list.length * wide); list.forEach((n, i) => { if (n.row !== undefined) from.copy(to, i * wide, n.row * wide, (n.row + 1) * wide); }); return to.toString('base64'); };
  const vel = Buffer.alloc(list.length * 2); list.forEach((n, i) => { if (n.row !== undefined) vel.set(feel.vel[n.row], i * 2); });
  return { kinds: feel.kinds, wide: feel.wide, like: pack(feel.like, feel.wide), sign: pack(feel.sign, feel.kinds.length), vel: vel.toString('base64') };
}
/* 보컬 파트를 다듬는다. 지금 음의 높이, 시작, 세기는 그대로 두고, 노래가 아닌 음을 빼거나 제 악기로 보내고, 늘어진 꼬리를 자르고, 빈 곳을 채운다 */
async function sing(beat, notes) {
  if (!notes.some(n => n.stem === 'vocals')) return notes;
  const got = await consult('노래', notes.map(n => [+n.a.toFixed(6), +n.b.toFixed(6), n.key, n.vel, n.stem]));
  if (!got) return notes;
  const gone = new Set(got.drop), out = notes.map((n, i) => ({ ...n, b: got.end[i] ?? n.b, stem: got.stem[i] ?? n.stem })).filter((_, i) => !gone.has(i));
  const grid = { ...beat, lines: [0, 0.25, 0.5, 0.75] }, starts = out.filter(n => n.stem === 'vocals').map(n => n.a);      // 노래는 반주보다 잘게 나뉠 수 있어 늘 16분음표 선을 쓴다
  for (const [t, b, key, vel] of got.add) {
    const s = J.onLine(grid, t, SING.line), a = starts.some(q => Math.abs(q - s) < SING.near) ? t : s;
    out.push({ a, b: Math.max(a + SING.least, b), key, vel, p: SING.p, stem: 'vocals' });
  }
  return out.sort((x, y) => x.a - y.a || x.key - y.key);
}
async function main() {
  const [work, outDir, name, origin, force = 'keep', how, wet] = process.argv.slice(2), [way, skip] = force.split(':'), here = f => path.join(work, f), fast = JSON.parse(fs.readFileSync(here('정보.json'), 'utf8')).model === 'fast';
  const song = await read(here('원본.wav'), work, wet === 'wet'), { beat } = song;
  const seen = {};
  let notes = choose(song, J.openJudge(fast ? 'fast' : 'precise'), null, undefined, seen), left = [], feel = null;
  if (!notes.length) throw new Error('음을 하나도 찾지 못했습니다. 소리가 없는 파일이거나 음정이 없는 소리입니다.');
  if (how === 'ask') ({ notes, left, feel } = await ask(song, notes, J.leftover(song, notes, seen.cands, seen.probs, seen.end)));
  notes = J.sustain(song, J.carry(song, notes));
  if (how === 'ask') notes = await sing(beat, notes);
  left = left.filter(n => !notes.some(o => o.key === n.key && Math.abs(o.a - n.a) < 0.055));      // 가려진 가락이나 노래로 이미 채워 넣은 자리
  const drums = drumNotes(song, rawDrums(work));
  fs.mkdirSync(outDir, { recursive: true });
  const made = W.writeAll({ outDir, name, notes, drums, beat, dur: song.dur, origin, loud: { way, skip: +skip || 0 }, wet: wet === 'wet', left, feel: lineUp(feel, [...notes, ...left]) }), say = t => process.stdout.write(t + '\n');
  say(`음표 ${notes.length}개, 드럼 ${drums.length}개, ${+beat.bpm.toFixed(2)} BPM${beat.sure ? '' : ' (일정한 박자를 찾지 못해 시작 시각을 원곡 그대로 둠)'}`);
  for (const f of made) say(`@파일 ${f}`);
}
module.exports = { read, choose, level, drumNotes, mono };
if (require.main === module) main().then(() => process.exit(0), e => { console.error(String(e && e.message || e)); process.exit(1); });
