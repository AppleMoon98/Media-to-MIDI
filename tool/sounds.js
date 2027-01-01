/*
 * sounds.js: 음을 실제 악기를 녹음한 소리로 낸다. 확인 화면(page.html)과 악보 만들기(scoreui.js)가 함께 쓴다.
 *
 *   await Real.load(['piano', 'drums'])                          쓸 녹음만 읽는다. 하나라도 쓸 수 있으면 true
 *   Real.stem('strings', 건반), Real.game(18, 건반)               MIDI의 악기나 게임 악기에 맞는 녹음의 이름. 맞는 녹음이 없으면 null
 *   Real.gm(건반), Real.set(13, 건반)                             MIDI의 드럼이나 게임 타악기에 맞는 녹음 [이름, 높이 배수]
 *   Real.ready('piano')                                          읽어 두었는가. 아직이거나 맞는 녹음이 없으면 부른 쪽이 전자음을 낸다
 *   Real.note(c, 나갈 곳, 녹음, 건반, 크기, 시작, 끝, 지난 시간)    -> { o, g }. 이미 다 울린 음이면 null
 *   Real.hit(c, 나갈 곳, [이름, 높이 배수], 크기, 시작)            -> { o, g }
 *
 * 녹음은 sounds 폴더에 악기마다 하나씩 있다. 서버 없이 파일로 연 화면은 소리 파일을 읽을 수 없어서 스크립트로 담아 두었다.
 * 크기 1은 확인 화면의 전자음이 세기 100으로 내는 크기다. 녹음을 만들 때 음마다 거기에 맞춰서, 전자음과 바꿔 들어도 악기 사이의 균형이 같다.
 * VSCO 2, FreePats, VCSL의 녹음이고(모두 CC0) 게임에서 꺼낸 소리가 아니다.
 */
const bring = (me => ({
  // 확인 화면에는 이 코드가 통째로 들어 있으므로, 변환 프로그램이 보여 준 것이 아니면 결과 폴더(results)의 자리로 도구를 찾는다
  real: me && me.src ? new URL('sounds/', me.src).href : /^http/.test(location.protocol) ? '/sounds/' : location.href.slice(0, location.href.lastIndexOf('/results/')) + '/tool/sounds/',
  script(url) { return new Promise((done, fail) => { const s = document.createElement('script'); s.onload = () => { s.remove(); done(); }; s.onerror = () => { s.remove(); fail(new Error(url)); }; s.src = url; document.head.append(s); }); },
  bytes(text) { const t = atob(text), b = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i); return b.buffer; },
}))(document.currentScript);

const Real = (() => {
  const RING = { piano: .18, harp: .8, guitar: .16, eguitar: .16, bass: .12, contrabass: .2, marimba: .5, glock: .7, violin: .2, cello: .24, flute: .13, clarinet: .11, horn: .18 };      // 떼고 나서 사라지는 시간
  const SIDE = { piano: -.12, harp: .3, guitar: .3, eguitar: -.3, violin: .22, cello: .15, flute: -.25, clarinet: -.2, horn: .1, marimba: -.3, glock: .3 };      // 왼쪽(-)과 오른쪽(+)

  /* ---------- 읽기 ---------- */
  // BANK: 녹음의 이름 -> { loud, sounds: [[건반, 파일에서의 자리, 길이, 되풀이할 처음, 되풀이할 끝], ...] } (드럼은 hits: 이름 -> [자리, 길이]). 되풀이할 곳이 없으면 치는 악기다
  const BANK = {}, jobs = {};
  const put = (name, info, data) => { BANK[name] = { ...info, data }; };      // sounds 폴더의 파일이 부른다
  async function open(name) { await bring.script(`${bring.real}${name}.js`); const B = BANK[name], bytes = bring.bytes(B.data); B.data = null; B.buf = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(bytes); }
  const load = async names => (await Promise.all([...new Set(names)].map(k => (jobs[k] ||= open(k).then(() => true, () => { delete jobs[k]; return false; }))))).some(Boolean);      // 못 읽은 것은 다음에 다시 해 본다
  const ready = name => !!(BANK[name] && BANK[name].buf);

  /* ---------- 내기 ---------- */
  const buses = new WeakMap(), way = (c, end, name) => { let m = buses.get(end); if (!m) buses.set(end, m = {}); if (!m[name]) { const p = m[name] = c.createStereoPanner(); p.pan.value = SIDE[name] || 0; p.connect(end); } return m[name]; };
  /* 가장 가까운 녹음을 골라 높이를 맞춰 튼다. since: 이미 울리고 있던 시간(초). 그만큼 지난 자리부터 튼다 */
  function note(c, end, name, key, size, at, stop, since = 0) {
    const B = BANK[name]; let s = B.sounds[0]; for (const q of B.sounds) if (Math.abs(q[0] - key) < Math.abs(s[0] - key)) s = q;
    const [root, from, long, la, lb] = s, rate = 2 ** ((key - root) / 12), off = Math.max(stop, at + .04), ring = RING[name]; let skip = since > .02 ? since * rate : 0;
    if (lb) { if (skip > lb) skip = la + (skip - la) % (lb - la); } else if (skip > long - .05) return null;
    const o = c.createBufferSource(), g = c.createGain(), f = c.createBiquadFilter(), top = B.loud * size * (B.buf.numberOfChannels < 2 ? Math.SQRT2 : 1);      // 한 채널 소리는 좌우로 나뉘며 3dB 작아진다
    o.buffer = B.buf; o.playbackRate.value = rate; f.type = 'lowpass'; f.Q.value = -3; f.frequency.value = Math.min(20000, c.sampleRate / 2, 1200 * 2 ** (Math.min(1.27, size ** .625) / 1.27 * 4));      // 여리게 친 음은 덜 밝게
    if (skip) { g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(top, at + .01); } else g.gain.setValueAtTime(top, at);
    g.gain.setTargetAtTime(0, off, ring / 3);
    if (lb) { o.loop = true; o.loopStart = from + la; o.loopEnd = from + lb; o.start(at, from + skip); } else o.start(at, from + skip, long - skip);
    o.connect(f).connect(g).connect(way(c, end, name)); o.stop(off + ring * 1.6); return { o, g };
  }
  function hit(c, end, [name, rate = 1], size, at) { const B = BANK.drums, [from, long] = B.hits[name], o = c.createBufferSource(), g = c.createGain(); o.buffer = B.buf; o.playbackRate.value = rate; g.gain.value = B.loud * size; o.connect(g).connect(end); o.start(at, from, long); return { o, g }; }

  /* ---------- 어느 녹음으로 낼지 ---------- */
  const low = (a, k, b) => key => (key < k ? a : b), one = a => () => a;
  // 전자 건반, 보컬, 효과음, 마르니언 신시사이저는 맞는 녹음이 없다
  const STEM = { piano: one('piano'), other: one('piano'), mix: one('piano'), strings: low('cello', 55, 'violin'), wind: low('clarinet', 58, 'flute'), ac_guitar: one('guitar'), sitar: one('guitar'), e_guitar: one('eguitar'), bass: one('bass'), pitched_perc: low('marimba', 76, 'glock') };
  const GAME = { 17: one('piano'), 7: one('piano'), 16: one('harp'), 6: one('harp'), 18: low('cello', 53, 'violin'), 8: low('cello', 53, 'violin'), 10: one('guitar'), 0: one('guitar'), 15: one('contrabass'), 11: one('flute'), 1: one('flute'), 2: one('flute'), 39: one('clarinet'), 40: one('horn'), 19: one('marimba'), 14: one('bass'), 36: one('eguitar'), 37: one('eguitar'), 38: one('eguitar') };
  const KICK = ['kick'], SN = ['snare'], CR = ['crash'], RD = ['ride'], T = [['tomL', .84], ['tomL', 1], ['tomL', 1.18], ['tomH', .98], ['tomH', 1.2]];
  const GM = { 35: KICK, 36: KICK, 37: ['rim'], 38: SN, 39: ['snare', 1.2], 40: ['snare', 1.06], 41: T[0], 42: ['hat'], 43: T[1], 44: ['hat', .94], 45: T[2], 46: ['open'], 47: T[3], 48: T[3], 49: CR, 50: T[4], 51: RD, 52: ['crash', .9], 53: ['ride', 1.15], 55: ['crash', 1.35], 57: ['crash', 1.08], 59: ['ride', 1.05], 60: ['bongoH'], 61: ['bongoL'], 62: ['conga', 1.2], 63: ['conga', 1.1], 64: ['conga'],
    54: ['hat', 1.1], 56: ['rim', 1.3], 65: ['tomH', 1.3], 66: ['tomH', 1.1], 67: ['rim', 1.5], 68: ['rim', 1.3], 69: ['hat', .8], 70: ['hat', 1.2], 73: ['hat', .6], 74: ['open', .6], 75: ['rim', 1.4], 76: ['rim', 1.25], 77: ['rim', 1.05], 80: ['ride', 1.5], 81: ['ride', 1.6], 82: ['hat', .9] };      // 흔들고 긁고 두드리는 작은 타악기는 비슷한 것으로
  // 게임 타악기의 건반(score.js의 drumNote): 13 드럼 세트, 4 초보자용 핸드드럼, 5 초보자용 심벌즈
  const SET = { 13: { 48: KICK, 49: ['rim'], 50: SN, 51: ['snare', 1.12], 52: ['snare', .92], 53: T[0], 54: ['hat'], 55: T[1], 56: ['hat', .94], 57: T[2], 58: ['open'], 59: T[3], 60: T[4], 61: CR, 62: RD, 63: ['roll'], 64: ['roll'] },
    4: { 60: ['bongoH'], 65: ['bongoL'], 72: ['conga'], 73: ['bongoH', 1.3], 74: ['bongoH', 1.15], 77: ['conga', .8], 79: ['conga', 1.25] }, 5: { 60: CR, 65: RD, 71: ['open'] } };
  return { put, load, ready, note, hit, stem: (s, key) => STEM[s]?.(key) || null, game: (id, key) => GAME[id]?.(key) || null, gm: k => GM[k] || ['conga', 1.3], set: (id, k) => SET[id]?.[k] || SN };
})();

/* 이 판에는 게임 악기 소리가 없다. 화면이 물으면 없다고 답한다 */
const Game = { open: async () => false };
