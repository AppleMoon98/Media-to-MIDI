/*
 * write.js: 고른 음표를 파일로 쓴다. MIDI 세 가지와 확인 화면. 쓴 MIDI는 다시 읽어 검사한다.
 *
 *   node tool/write.js 결과폴더 keep|top|all [뺄 비율]     이미 만든 결과의 음 세기만 바꿔 다시 쓴다
 *
 * 확인 화면(_듣기.html)에는 음, 박자, 원곡 소리가 모두 들어 있고 세기는 늘 원래 값으로 적어 둔다. 버린 음과 비슷한 음을 찾는 자료(more)도 함께 담는다.
 * 그래서 다시 변환하지 않고도 세기를 바꾸거나 되돌릴 수 있다.
 */
'use strict';
const fs = require('fs'), path = require('path'), { spawnSync } = require('child_process');
const C = require('../test/core.js'), { Midi } = require('./midi.js');
const TAIL = '_듣기.html', KINDS = [['', 'solo'], ['_악기별', 'each'], ['_합주5', 'band']];

/* 쓰다 멈춰도 반쪽 파일이 남지 않게 이름을 나중에 바꾼다 */
function put(file, data) { fs.writeFileSync(file + '.part', data); fs.renameSync(file + '.part', file); return file; }

/*
 * origin(원곡 파일)이나 audio(이미 담아 둔 원곡 소리)가 있으면 확인 화면도 만든다. loud는 Midi.boost의 how, tool은 음을 고른 도구의 이름.
 * wet은 리버브와 에코를 줄이지 않고 골랐는가.
 * left(버린 음)와 feel(음마다의 소리결)은 확인 화면에서 짚어 고칠 때만 쓴다. more는 이미 만든 확인 화면에서 꺼낸 그 자료다
 */
function writeAll({ outDir, name, notes, drums, beat, dur, origin, audio, loud = { way: 'keep', skip: 0 }, tool = Midi.MADE, wet = false, left = [], feel = null, more = null }) {
  const up = Midi.boost([...notes, ...drums], loud), N = up.of(notes), R = up.of(drums), files = KINDS.map(([tail, kind]) => {
    const bytes = Midi.file(kind === 'solo' ? Midi.solo(N) : Midi[kind](N, R), beat, name), { bad } = C.checkMidi(bytes);
    if (bad.length) throw new Error(`${name + tail}.mid: MIDI에 이상이 있어 멈췄습니다 (${bad[0]})`);
    return [path.join(outDir, `${name + tail}.mid`), bytes];
  }), sound = audio || (origin && soundOf(origin));
  if (sound) files.push([path.join(outDir, name + TAIL), review({ name, notes, drums, beat, dur, audio: sound, loud, tool, wet, more: more || moreOf(left, feel) })]);
  return files.map(([f, data]) => put(f, data));
}
const soundOf = origin => {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', origin, '-vn', '-ac', '2', '-ar', '48000', '-c:a', 'libopus', '-b:a', '96k', '-f', 'ogg', '-'], { maxBuffer: 2 ** 30 });
  if (r.error || r.status) throw new Error('확인 화면에 넣을 원곡 소리를 만들지 못했습니다. ' + (r.error ? 'ffmpeg이 없습니다.' : String(r.stderr)));
  return r.stdout.toString('base64');
};
const x = v => +v.toFixed(6), stems = Object.keys(Midi.PART), row = n => [x(n.a), x(n.b), n.key, n.vel, +n.p.toFixed(3), stems.indexOf(n.stem)];
/* 버린 음과 소리결을 확인 화면에 담을 글로. 음 정보(data)와 따로 두어, 곡 목록만 보여 줄 때는 읽지 않아도 되게 한다 */
const moreOf = (left, feel) => (feel || left.length ? JSON.stringify({ left: left.map(row), feel }) : 'null');
/* 원곡 소리까지 한 파일에 담은 확인 화면 */
function review({ name, notes, drums, beat, dur, audio, loud, tool, wet, more }) {
  const data = {
    title: name, tool, dur, beat: { bpm: beat.bpm, beat: beat.beat, phase: beat.phase, bar: beat.bar || 0, sure: !!beat.sure }, stems, loud, ...(wet && { wet }),
    notes: notes.map(row), drums: drums.map(n => [x(n.a), n.key, n.vel]),
  };
  const safe = s => s.replace(/</g, '\\u003c'), code = f => fs.readFileSync(path.join(__dirname, f), 'utf8'), html = code('page.html');
  for (const m of ['/*DATA*/', '/*MORE*/', '/*MIDI*/', '/*SOUND*/', '/*AUDIO*/', '<!--TITLE-->']) if (!html.includes(m)) throw new Error(`page.html에 ${m} 자리가 없습니다`);
  return html.replace('<!--TITLE-->', () => name.replace(/[<>&]/g, ' ')).replace('/*MIDI*/', () => code('midi.js')).replace('/*SOUND*/', () => code('sounds.js')).replace('/*DATA*/', () => safe(JSON.stringify(data))).replace('/*MORE*/', () => safe(more)).replace('/*AUDIO*/', () => audio);
}
/* 확인 화면에서 음과 소리를 도로 꺼낸다 */
function readReview(file) {
  const html = fs.readFileSync(file, 'utf8'), part = id => { const mark = `id="${id}">`, a = html.indexOf(mark); if (a < 0) throw new Error(`${path.basename(file)}: 이 도구가 만든 확인 화면이 아닙니다`); return html.slice(a + mark.length, html.indexOf('</script>', a)); };
  const d = JSON.parse(part('data'));
  return { name: d.title, tool: d.tool || null, wet: !!d.wet, dur: d.dur, beat: d.beat, loud: d.loud, audio: part('audio').trim(), more: html.includes('id="more">') ? part('more') : null, notes: d.notes.map(([a, b, key, vel, p, s]) => ({ a, b, key, vel, p, stem: d.stems[s] })), drums: d.drums.map(([a, key, vel]) => ({ a, b: a + 0.08, key, vel, stem: 'drums' })) };
}
/* 결과 폴더의 음 세기를 바꿔 다시 쓴다 */
function resave(dir, loud) {
  const pages = fs.readdirSync(dir).filter(f => f.endsWith(TAIL));
  if (pages.length !== 1) throw new Error(pages.length ? '확인 화면이 여러 개라 어느 곡인지 알 수 없습니다.' : '확인 화면(_듣기.html)이 없어 세기를 바꿀 수 없습니다.');
  const song = readReview(path.join(dir, pages[0])), name = pages[0].slice(0, -TAIL.length);
  writeAll({ ...song, name, outDir: dir, loud });
  return Midi.boost([...song.notes, ...song.drums], loud);
}
module.exports = { writeAll, readReview, resave };
if (require.main === module) {
  const [dir, way, skip = '0'] = process.argv.slice(2);
  if (!dir || !['keep', 'top', 'all'].includes(way) || !(+skip >= 0 && +skip <= 90)) { console.error('쓰는 법: node tool/write.js 결과폴더 keep|top|all [뺄 비율 0~90]'); process.exit(2); }
  try { const { add, mid, mid2, cap } = resave(dir, { way, skip: way === 'top' ? +skip : 0 }); console.log(JSON.stringify({ add, mid, mid2, cap })); } catch (e) { console.error(String((e && e.message) || e)); process.exit(1); }
}
