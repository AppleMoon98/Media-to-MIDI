/*
 * midi.js: 음표 목록 -> .mid. 도구(write.js)와 확인 화면(page.html)이 함께 쓴다.
 *
 *   Midi.solo(notes)          한 트랙
 *   Midi.each(notes, drums)   악기마다 한 트랙
 *   Midi.band(notes, drums)   검은사막 합주용: 악기 5종 안으로 묶은 것
 *   Midi.boost(notes, how)    음 세기 키우기
 *   Midi.spread(D, MORE)      확인 화면에 담아 둔 음을 목록으로 편다
 *   Midi.mend(D, MORE, fix)   거기에 고친 것을 넣어, 저장할 음과 드럼을 준다
 *   Midi.file(tracks, beat, title) -> Uint8Array
 *
 * 음표는 { a, b (시작과 끝, 초), key, vel, stem }.
 */
const Midi = (() => {
  // 도구의 이름. 결과의 확인 화면에 적어 두고, 이것이 다르면 화면이 '예전 도구로 변환함'이라고 알린다. 변환 결과가 달라지게 고치면 이 이름도 바꾼다
  const MADE = '2026-12-29 가려진 가락';
  // 전의 도구로 만들었어도 지금 도구와 결과가 똑같은 것: 도구의 이름 -> 악기 목록과 빠른 방식인지를 받아 그런지 답한다. 이런 곡까지 다시 변환하라고 하지 않으려고 둔다
  // 가려진 가락은 현악기와 관악기를 따로 나누는 정밀 방식에서만 찾으므로 빠른 방식은 달라지지 않는다. 그보다 전의 도구로 만든 곡은 어떤 악기의 곡이든 달라질 수 있다
  const SAME = { '2026-12-29 가락': (parts, fast) => fast };
  /* 다시 변환하면 결과가 달라지는 곡인가. 악기 목록을 모르면(고치기 전부터 켜져 있던 서버) 알 수 없으므로 아니라고 한다 */
  const stale = (tool, parts, fast) => tool !== MADE && (!SAME[tool] || (!!parts && !SAME[tool](parts, fast)));
  // 조각: [트랙 이름, 한글 이름, General MIDI 악기 번호]
  const PART = {
    vocals: ['Vocals', '보컬', 53], strings: ['Strings', '현악기', 48], wind: ['Wind', '관악기', 73], piano: ['Piano', '피아노', 0], keys: ['Keys', '건반·신시사이저', 4],
    ac_guitar: ['Acoustic Guitar', '통기타', 25], e_guitar: ['Electric Guitar', '전기 기타', 27], pitched_perc: ['Mallets', '실로폰·종', 10], sitar: ['Sitar', '시타르', 104], sfx: ['FX', '효과음', 98], bass: ['Bass', '베이스', 33], other: ['Other', '나머지 악기', 0], mix: ['Other', '그 밖', 0],
  };
  const of = (notes, ...stems) => notes.filter(n => stems.includes(n.stem || 'mix'));
  const drumTrack = drums => ({ name: 'Drums', drum: true, program: 0, notes: drums });

  /* 한 악기가 같은 건반을 겹쳐 치지 않게 한다. 두 조각의 음을 한 트랙에 모을 때 생긴다. 앞 음이 더 오래 울리던 중이면 다시 친 음이 그 끝까지 이어받는다 */
  function tidy(notes) {
    const last = new Map(), out = [];
    for (const n of notes.map(n => ({ ...n })).sort((x, y) => x.a - y.a || y.vel - x.vel)) {
      const l = last.get(n.key);
      if (l && n.a - l.a < 0.045) { l.b = Math.max(l.b, n.b); l.vel = Math.max(l.vel, n.vel); continue; }
      if (l && l.b > n.a - 0.004) { n.b = Math.max(n.b, l.b); l.b = Math.max(l.a + 0.01, n.a - 0.004); }
      last.set(n.key, n); out.push(n);
    }
    return out;
  }
  /* 음 세기 키우기. '검은사막 악보 세기 올리기'와 같은 규칙이다.
   *   way   keep: 그대로   top: 가장 센 음을 127로 올리고, 올라간 만큼 나머지 음에도 똑같이 더한다   all: 모두 127
   *   skip  top일 때 유난히 센 음을 몇 % 빼고 가장 센 음을 찾을지. 뺀 음은 127에서 멈춘다
   * -> { up: 세기 -> 새 세기, of: 음 목록 -> 새 목록, top: 기준 세기, add: 더한 값, mid와 mid2: 앞뒤 가운데값, cap: 127에서 멈춘 음의 수(all이면 127로 바뀐 음의 수) } */
  function boost(notes, { way = 'keep', skip = 0 } = {}) {
    const v = notes.map(n => n.vel).sort((x, y) => x - y), top = v[Math.max(0, Math.ceil(v.length * (100 - skip) / 100) - 1)] ?? 127, add = way === 'top' ? Math.max(0, 127 - top) : 0;
    const up = x => (way === 'all' ? 127 : Math.min(127, x + add)), mid = v[v.length >> 1] ?? 0;
    return { up, of: l => l.map(n => ({ ...n, vel: up(n.vel) })), top, add, mid, mid2: up(mid), cap: v.filter(x => (way === 'all' ? x < 127 : x + add > 127)).length };
  }
  const solo = notes => [{ name: 'Piano', program: 0, notes: tidy(notes) }];
  const each = (notes, drums) => [...Object.keys(PART).map(k => ({ name: PART[k][0], program: PART[k][2], notes: tidy(of(notes, k)) })).filter(t => t.notes.length), ...(drums.length ? [drumTrack(drums)] : [])];

  /* 게임 합주는 5명까지다. 베이스와 건반은 늘 두고, 남는 자리에 음이 많은 무리부터 넣는다 */
  function band(notes, drums, most = 5) {
    const ac = of(notes, 'ac_guitar'), el = of(notes, 'e_guitar');
    const g = {
      bass: { name: 'Bass', program: 33, notes: of(notes, 'bass') }, key: { name: 'Piano', program: 0, notes: of(notes, 'piano', 'keys', 'pitched_perc', 'sitar', 'sfx', 'other', 'mix') },
      guitar: { name: 'Guitar', program: el.length > ac.length ? 27 : 25, notes: [...ac, ...el] }, lead: { name: 'Lead', program: 73, notes: of(notes, 'vocals', 'wind') }, string: { name: 'Strings', program: 48, notes: of(notes, 'strings') },
    };
    for (const k in g) if (!g[k].notes.length) delete g[k];
    const move = (a, b) => { g[b] ||= { name: 'Piano', program: 0, notes: [] }; g[b].notes = g[b].notes.concat(g[a].notes); delete g[a]; };
    while (Object.keys(g).length > most - (drums.length ? 1 : 0)) {
      const small = ['guitar', 'lead', 'string'].filter(k => g[k]).sort((a, b) => g[a].notes.length - g[b].notes.length)[0];
      if (!small) break;
      move(small, small === 'lead' && g.string ? 'string' : small === 'string' && g.lead ? 'lead' : 'key');
    }
    return [...Object.values(g).map(t => ({ ...t, notes: tidy(t.notes) })), ...(drums.length ? [drumTrack(drums)] : [])];
  }

  /* 박자가 일정한 곡은 첫 마디를 마디선에 맞춘다. 아니면 원곡과 같은 시각에 시작한다 */
  function shiftOf(tracks, beat) {
    if (!beat.sure) return 0;
    const first = Math.min(...tracks.flatMap(t => (t.notes.length ? [t.notes.reduce((m, n) => Math.min(m, n.a), Infinity)] : [])));
    let s = -(beat.phase + (beat.bar || 0) * beat.beat);
    while (first + s < -1e-6) s += 4 * beat.beat;
    return s;
  }
  function file(tracks, beat, title) {
    const PPQ = 480, shift = shiftOf(tracks, beat), tick = t => Math.max(0, Math.round((t + shift) * beat.bpm / 60 * PPQ)), us = Math.round(6e7 / beat.bpm);
    const vlq = v => { const o = [v & 127]; while (v >>= 7) o.unshift(v & 127 | 128); return o; }, plain = s => [...s].map(c => c.charCodeAt(0));
    const meta = (type, d) => [0, 255, type, ...vlq(d.length), ...d], chunk = (id, d) => [plain(id), [d.length >>> 24, d.length >>> 16 & 255, d.length >>> 8 & 255, d.length & 255], d];
    const parts = [chunk('MThd', [0, 1, 0, tracks.length + 1, PPQ >> 8, PPQ & 255]), chunk('MTrk', [...meta(3, plain(/^[\x20-\x7e]+$/.test(title) ? title : 'Audio to MIDI')), ...meta(81, [us >> 16, us >> 8 & 255, us & 255]), ...meta(88, [4, 2, 24, 8]), ...meta(47, [])])];
    let ch = 0;
    for (const t of tracks) {
      const c = t.drum ? 9 : ch === 9 ? (ch = 10) : ch, ev = [], last = new Map();
      if (!t.drum) ch++;
      for (const n of t.notes.slice().sort((x, y) => x.a - y.a)) {
        const a = tick(n.a), off = [Math.max(a + 10, tick(n.b)), 0, n.key, 64], l = last.get(n.key);
        if (l && l[0] > a) l[0] = a;                               // 다시 치기 전에 뗀다
        ev.push([a, 1, n.key, n.vel], off); last.set(n.key, off);
      }
      ev.sort((x, y) => x[0] - y[0] || x[1] - y[1] || x[2] - y[2]);
      const d = [...meta(3, plain(t.name)), 0, 0xC0 | c, t.program];
      let at = 0;
      for (const [q, on, key, vel] of ev) { d.push(...vlq(q - at), (on ? 0x90 : 0x80) | c, key, vel); at = q; }
      d.push(...meta(47, []));
      parts.push(chunk('MTrk', d));
    }
    return Uint8Array.from(parts.flat(2));
  }

  /* ---------- 확인 화면(_듣기.html)에 담아 둔 음. 그 화면(page.html)이 펴서 쓰고, 곡 목록(app.html)은 고친 것을 넣어 꺼낸다 ---------- */
  const HELD = ['strings', 'wind', 'vocals'];      // 켜거나 불거나 부르는 악기(group.py)
  /*
   * D는 음 정보, MORE는 버린 음(left)과 음마다의 소리결(feel: 비슷한 음을 찾을 특징 like, 악기마다의 근거 sign, 치는 악기일 때와 켜거나 부는 악기일 때의 세기 vel). MORE는 이 기능이 생기기 전에 변환한 곡에는 없다
   *   N      음. i는 소리결에서의 줄 번호, lost는 변환기가 버린 음, off는 뺀 음(버린 음은 처음부터 뺀 것으로 둔다), was는 처음 값, sure는 직접 고친 음, felt는 소리결이 있는 음
   *   R      드럼
   *   dress  음의 악기를 바꾼다. 치는 악기와 켜거나 부는 악기는 크기를 재는 때가 달라서 세기도 바꿔 준다
   *   least  확신이 낮은 순서로 몇 %를 뺄 때, 남길 음의 가장 낮은 확신
   */
  function spread(D, MORE) {
    const FEEL = (MORE && MORE.feel) || null, bytes = (s, A) => new A(Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer), WIDE = FEEL ? FEEL.wide : 0;
    const like = FEEL && bytes(FEEL.like, Int8Array), sign = FEEL && bytes(FEEL.sign, Uint8Array), vels = FEEL && bytes(FEEL.vel, Uint8Array);
    const note = lost => ([a, b, key, vel, p, s], i) => { if (lost) i += D.notes.length; const stem = D.stems[s]; return { i, a, b, key, vel, p, stem, off: lost, lost, sure: false, was: { stem, vel }, felt: !!like && like.subarray(i * WIDE, (i + 1) * WIDE).some(v => v) }; };
    const N = [...D.notes.map(note(false)), ...(MORE ? MORE.left : []).map(note(true))].sort((x, y) => x.a - y.a), R = D.drums.map(([a, key, vel]) => ({ a, b: a + .08, key, vel, stem: 'drums' })), sorted = D.notes.map(n => n[4]).sort((a, b) => a - b);
    return {
      N, R, FEEL, WIDE, like, sign,
      dress(n, stem) { n.stem = stem; n.vel = stem === n.was.stem || !n.felt ? n.was.vel : vels[2 * n.i + (HELD.includes(stem) ? 1 : 0)]; },
      least: pc => (pc ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * pc / 100))] : 0),
    };
  }
  /* fix: { notes: [[번호, 뺐는가, 악기], ...], muted: 끈 악기, less: 확신이 낮은 음을 몇 % 뺄지 }. page.html이 적고 serve.py가 결과 폴더에 둔다 */
  function mend(D, MORE, fix) {
    const { N, R, dress, least } = spread(D, MORE), by = new Map(N.map(n => [n.i, n])), low = least(fix.less), kept = n => !n.off && !fix.muted.includes(n.stem) && (n.stem === 'drums' || n.lost || n.p >= low);
    for (const [i, off, s] of fix.notes) { const n = by.get(i); if (n && D.stems[s]) { n.off = !!off; dress(n, D.stems[s]); } }
    return { notes: N.filter(kept), drums: R.filter(kept) };
  }
  return { MADE, stale, PART, solo, each, band, boost, file, tidy, spread, mend };
})();
if (typeof module !== 'undefined') module.exports = { Midi };
