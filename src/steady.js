/*
 * steady.js: from raw candidates to notes that sit still.
 *
 * The recogniser says which keys sound and roughly when. Written down as is,
 * that jitters: starts scatter by 10-30 ms, chords come apart, a key is struck
 * again before it was released. This file decides
 *   1. when things really start    - from the attack map of the sound itself
 *   2. whether there is a beat     - tempo, where it lies, how it is divided,
 *                                    and in which stretches it does not hold
 *   3. what belongs together       - same key, neighbouring keys, repeated bars
 *   4. how long and how loud
 * It runs in the page (and in Node for the tests); times are in seconds.
 */
const Steady = (() => {
  const SR = 22050, KEYS = 88, FPS = SR / 256, AFPS = SR / 128, BANDS = 40;
  const LATE = 0.003;                        // the attack map peaks this long after the true start
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const bandOf = hz => 20 * Math.log10(hz / 90);
  const PARTS = Array.from({ length: KEYS }, (_, k) => {   // attack bands of a key's first partials
    const f = 440 * 2 ** ((k - 48) / 12), m = new Map();
    for (let h = 1; h <= 8; h++) { const b = Math.floor(bandOf(f * h)); if (b >= 0 && b < BANDS) m.set(b, Math.max(m.get(b) || 0, h < 4 ? 1 : 0.6)); }
    return [...m];
  });

  /* ---------- 1. attacks ---------- */
  function hearAttacks(att) {
    const n = Math.floor(att.length / BANDS), all = new Float32Array(n), low = new Float32Array(n);
    for (let t = 0; t < n; t++) {
      let s = 0, l = 0;
      for (let b = 0; b < BANDS; b++) { const v = att[t * BANDS + b]; s += v; if (b < 6) l += v; }
      all[t] = s; low[t] = l;
    }
    // stand out from the surrounding half second
    const W = 43, nov = new Float32Array(n);
    let sum = 0;
    for (let t = -W; t < n; t++) {
      if (t + W < n) sum += all[t + W];
      if (t - W - 1 >= 0) sum -= all[t - W - 1];
      if (t >= 0) nov[t] = Math.max(0, all[t] - 1.35 * sum / (Math.min(n, t + W + 1) - Math.max(0, t - W)));
    }
    const peaks = [];
    for (let t = 2; t < n - 2; t++) {
      const v = nov[t];
      if (v <= 0 || v < nov[t - 1] || v <= nov[t + 1] || v < nov[t - 2] || v <= nov[t + 2]) continue;
      const a = all[t - 1], c = all[t + 1], d = a - 2 * all[t] + c, f = d < 0 ? clamp(0.5 * (a - c) / d, -0.5, 0.5) : 0;
      peaks.push({ t: (t + f) / AFPS - LATE, w: v, low: low[t] });
    }
    const s = peaks.map(p => p.w).sort((a, b) => a - b), ref = s[Math.floor(s.length * 0.9)] || 1;
    for (const p of peaks) p.w = Math.min(1.5, p.w / ref);
    return { n, att, peaks: peaks.filter(p => p.w > 0.12), ref };
  }

  /* how strongly do a key's own partials start at attack frame i? */
  function strike({ att }, parts, i) {
    let s = 0, all = 0;
    const o = i * BANDS;
    for (const [b, w] of parts) s += w * Math.max(att[o + b], b ? att[o + b - 1] * 0.7 : 0, b < BANDS - 1 ? att[o + b + 1] * 0.7 : 0);
    for (let b = 0; b < BANDS; b++) all += att[o + b];
    return s / parts.length + 0.35 * all / BANDS;
  }

  /*
   * Move a note's start onto the nearest real attack of its own partials. First
   * guesses are late far more often than early, so the search leans backwards.
   */
  function pinStart(ear, key, t) {
    const n = ear.n, c = (t + LATE) * AFPS, a = Math.max(1, Math.floor(c - 10)), z = Math.min(n - 2, Math.ceil(c + 5)), at = i => strike(ear, PARTS[key], i);
    let best = -1, top = 0, v0 = at(a - 1), v1 = at(a);
    for (let i = a; i <= z; i++) {
      const v2 = at(i + 1);
      if (v1 > v0 && v1 >= v2) {
        const s = v1 * Math.exp(-0.5 * ((i - c + 0.8) / (i < c ? 5 : 2.2)) ** 2);
        if (s > top) { top = s; best = i + clamp(0.5 * (v0 - v2) / (v0 - 2 * v1 + v2 - 1e-6), -0.5, 0.5); }
      }
      v0 = v1; v1 = v2;
    }
    return top > 9 ? { t: best / AFPS - LATE, hit: top } : { t, hit: 0 };
  }

  /*
   * In a piece with a steady beat the question is no longer "when did this start?"
   * but "on which line?": the one near the first guess where this key's own sound
   * really sets in. lines(a, b) lists the lines between two times, with a weight
   * for how much each place of the beat is used at all.
   */
  function lineStart(ear, key, t, lines, reach) {
    let best = null;
    for (const l of lines(t - Math.max(0.075, reach), t + Math.max(0.06, reach))) {
      const c = Math.round((l.t + LATE) * AFPS);
      let hit = 0;
      for (let i = Math.max(0, c - 2); i <= Math.min(ear.n - 1, c + 2); i++) hit = Math.max(hit, strike(ear, PARTS[key], i));
      const d = l.t - t + 0.004, s = l.w * (hit + 20) * Math.exp(-0.5 * (d / (d < 0 ? 0.028 : 0.022)) ** 2);
      if (!best || s > best.s) best = { t: l.t, hit, s };
    }
    return best;
  }

  /* ---------- 2. beat ---------- */
  const turn = (ev, pulse, from = -1, to = 1e9) => {      // how well do attacks line up with a pulse (per minute)?
    let x = 0, y = 0, W = 0;
    for (const e of ev) if (e.t >= from && e.t < to) { const a = 2 * Math.PI * e.t * pulse / 60; x += e.w * Math.cos(a); y += e.w * Math.sin(a); W += e.w; }
    return { r: W ? Math.hypot(x, y) / W : 0, a: Math.atan2(y, x), W };
  };
  const PULSES = [2, 3, 4, 6];

  /*
   * rough: tempo suggested by the notes. Good at telling what counts as a beat,
   * not at the exact number, so the attacks have the last word.
   */
  function readBeat(ear, rough, dur, fixed) {
    const ev = ear.peaks;
    if (ev.length < 24 || !(rough > 0)) return null;
    const strong = ev.length > 900 ? [...ev].sort((p, q) => q.w - p.w).slice(0, 900) : ev;
    const pull = (b, set = strong) => { let s = 0; for (const q of PULSES) s = Math.max(s, turn(set, b * q).r); return s; };
    let bpm = rough;
    if (!fixed) {
      const fine = 60 / dur / 24;            // a fraction of a pulse of drift over the piece is the scale that matters
      let best = { s: -1 };
      for (const m of [1, 2, 0.5, 1.5, 2 / 3, 4 / 3, 0.75]) {
        const c = rough * m;
        if (m !== 1 && (c < 62 || c > 185)) continue;
        for (let b = c * 0.97; b <= c * 1.03; b += Math.max(0.006, fine)) { const s = pull(b) * (m === 1 ? 1 : 0.86); if (s > best.s) best = { s, b, k: m === 1 ? 1 : 0.86 }; }
      }
      for (let b = best.b - 2 * fine, z = best.b + 2 * fine; b <= z; b += fine / 6) { const s = pull(b) * best.k; if (s > best.s) best = { ...best, s, b }; }
      bpm = best.b;
      // produced music nearly always runs at a whole number: take it when the sound does not object
      for (const w of [Math.round(bpm), Math.round(bpm * 2) / 2])
        if (Math.abs(w - bpm) <= 0.12 && pull(w) * best.k > best.s * 0.985) { bpm = w; break; }
    }
    let lead = { r: 0 };
    for (const q of PULSES) { const u = turn(ev, bpm * q); if (u.r > lead.r) lead = { ...u, q }; }
    // steady means: the same pulse holds in every stretch, not only on average
    let hold = 0, all = 0;
    for (let a = 0; a < dur; a += 8) {
      const u = turn(ev, bpm * lead.q, a, a + 8);
      if (u.W < 1.5) continue;
      hold += Math.max(0, Math.cos(u.a - lead.a)) * u.r * u.W;
      all += u.r * u.W;
    }
    const steady = all ? hold / all : 0, beat = 60 / bpm, S = 0.010 / beat, off = lead.a / (2 * Math.PI * lead.q);
    // the beat itself: of the candidate positions, the one with the deepest and strongest attacks
    const heard = (o, low) => { let s = 0; for (const e of ev) { const p = e.t / beat - o, d = p - Math.round(p); s += Math.exp(-0.5 * (d / S) ** 2) * (e.w + low * e.low / 400); } return s; };
    let phase = 0, best = -1;
    for (let j = 0; j < lead.q; j++) { const s = heard(off + j / lead.q, 1); if (s > best) { best = s; phase = off + j / lead.q; } }
    phase = ((phase % 1) + 1) % 1 * beat;
    return { bpm, beat, phase, pulse: lead.q, line: lead.r, steady };
  }

  /*
   * How does the piece divide its beat? Each pattern below is fitted to where
   * notes (free: read without a grid) and attacks really fall; the one that
   * explains them best wins, and places nobody uses are dropped from it.
   */
  const PATTERNS = {
    straight: [0, 1 / 4, 1 / 2, 3 / 4],
    shuffle: [0, 1 / 3, 1 / 2, 5 / 6],
    triplet: [0, 1 / 3, 2 / 3],
    sextuplet: [0, 1 / 6, 1 / 3, 1 / 2, 2 / 3, 5 / 6],
    mixed: [0, 1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4],
    fine: [0, 1 / 8, 1 / 4, 3 / 8, 1 / 2, 5 / 8, 3 / 4, 7 / 8],
  };
  function places(ear, beat, free) {
    const B = beat.beat, frac = t => { const p = (t - beat.phase) / B; return p - Math.floor(p); };
    let ev = [];
    for (const n of free) ev.push([frac(n.a), n.p * (n.hit > 0 ? 1 : 0.5), 0.010 / B, (n.hit > 0 ? 0.014 : 0.024) / B]);
    for (const e of ear.peaks) ev.push([frac(e.t), 0.7 * e.w, 0.008 / B, 0.010 / B]);
    if (ev.length > 4000) { const k = Math.ceil(ev.length / 4000); ev = ev.filter((_, i) => i % k === 0); }   // plenty to tell
    const N = ev.reduce((s, e) => s + e[1], 0) || 1;
    let best = null;
    for (const kind in PATTERNS) {
      const L = PATTERNS[kind], n = L.length;
      const like = ev.map(([f, , se, sl]) => L.map(l => { let d = f - l; d -= Math.round(d); return Math.exp(-0.5 * (d / (d < 0 ? se : sl)) ** 2) / ((se + sl) * 1.2533); }));
      let w = L.map(() => 0.95 / n), bg = 0.05, score = 0;
      for (let round = 0; round < 12; round++) {
        const nw = L.map(() => 0);
        let nb = 0;
        score = 0;
        for (let i = 0; i < ev.length; i++) {
          let s = bg;
          for (let j = 0; j < n; j++) s += w[j] * like[i][j];
          for (let j = 0; j < n; j++) nw[j] += ev[i][1] * w[j] * like[i][j] / s;
          nb += ev[i][1] * bg / s;
          score += ev[i][1] * Math.log(s);
        }
        w = nw.map(v => v / N);
        bg = Math.max(0.03, nb / N);
      }
      score -= 0.5 * n * Math.log(N) + 0.012 * N * Math.max(0, n - 4);
      if (!best || score > best.score) best = { kind, score, w, L };
    }
    // places nobody uses are dropped, but the beat and its half always stay
    let lines = best.L.filter((l, i) => l === 0 || l === 1 / 2 || best.w[i] > (best.kind === 'straight' ? 0.015 : 0.008));
    if (best.kind !== 'straight' && lines.every(l => l === 0 || l === 1 / 2)) { lines = [0, 1 / 2]; best.kind = 'straight'; }
    const use = lines.map(l => { const i = best.L.findIndex(x => Math.abs(x - l) < 1e-6); return i < 0 ? 0 : best.w[i]; });
    // three equal pulses without an accent: that is no triplet but a beat counted too slowly
    const at = p => best.w[best.L.findIndex(l => Math.abs(l - p) < 1e-6)] || 0, three = [at(0), at(1 / 3), at(2 / 3)];
    const slow = (best.kind === 'triplet' || best.kind === 'sextuplet') && Math.min(...three) > 0.55 * Math.max(...three);
    return { lines, use, kind: best.kind, slow };
  }

  /*
   * In an echoing room the loudest attacks trail the notes that caused them.
   * Slide the grid by whatever constant distance the notes agree on.
   */
  function align(b, free) {
    const ev = free.map(n => ({ t: n.a, w: n.p * (n.hit > 0 ? 1 : 0.4) }));
    if (ev.length < 24) return;
    const step = b.beat / b.pulse, d = ev.map(e => { const p = (e.t - b.phase) / step; return (p - Math.round(p)) * step; });
    const near = o => { let s = 0; for (let i = 0; i < d.length; i++) { let x = d[i] - o; x -= Math.round(x / step) * step; s += ev[i].w * Math.exp(-0.5 * (x / 0.012) ** 2); } return s; };
    let best = near(0) * 1.12, off = 0;
    for (let o = -step / 2; o < step / 2; o += 0.001) { const s = near(o) * (1 - 0.25 * Math.abs(o) / step); if (s > best) { best = s; off = o; } }
    b.phase = (((b.phase + off) % b.beat) + b.beat) % b.beat;
    b.slid = off;
  }
  /* What share of the notes does the grid explain, beyond what chance would give? */
  function fit(b, free) {
    let s = 0, w = 0, luck = 0;
    const L = [...b.lines, 1];
    for (let i = 1; i < L.length; i++) luck += Math.min(0.04, (L[i] - L[i - 1]) * b.beat) / b.beat;
    for (const n of free) {
      const p = (n.a - b.phase) / b.beat, f = p - Math.floor(p);
      w += n.p;
      if (L.some(l => Math.abs(f - l) * b.beat < 0.02)) s += n.p;
    }
    return w ? (s / w - luck) / (1 - luck) : 0;
  }

  /*
   * A piece can keep time for minutes and then slow down for the ending. Where the
   * lines suddenly explain much less than they do elsewhere, they do not apply.
   * Returns those stretches as [from, to] in seconds.
   */
  function strayed(b, ear, free, dur) {
    const L = [...b.lines, 1], ev = [];
    const add = (t, w) => { const p = (t - b.phase) / b.beat, f = p - Math.floor(p), d = Math.min(...L.map(l => Math.abs(f - l))) * b.beat; ev.push({ t, w, on: Math.exp(-0.5 * (d / 0.015) ** 2) }); };
    for (const n of free) add(n.a, n.p);
    for (const e of ear.peaks) add(e.t, e.w);
    ev.sort((x, y) => x.t - y.t);
    const luck = Math.min(0.9, b.lines.length * 0.0376 / b.beat), level = (s, w) => (s / w - luck) / (1 - luck);
    let S = 0, W = 0, i0 = 0;
    for (const e of ev) { S += e.w * e.on; W += e.w; }
    const usual = W ? level(S, W) : 0, out = [];
    for (let c = 0; c <= dur; c += 0.5) {
      while (i0 < ev.length && ev[i0].t < c - 2.5) i0++;
      let s = 0, w = 0;
      for (let i = i0; i < ev.length && ev[i].t < c + 2.5; i++) { const k = ev[i].w * (1 - Math.abs(ev[i].t - c) / 2.5); s += k * ev[i].on; w += k; }
      if (w < 3 || level(s, w) > 0.4 * usual) continue;
      const l = out[out.length - 1];
      if (l && c - 0.25 <= l[1] + 1) l[1] = c + 0.25; else out.push([c - 0.25, c + 0.25]);
    }
    return out;
  }

  /* tempo, position and division in one go; bpm given by hand is taken as it is */
  function rhythm(ear, rough, dur, free, fixed) {
    const read = (r, f) => { const b = readBeat(ear, r, dur, f); if (b) { align(b, free); Object.assign(b, places(ear, b, free)); b.fit = fit(b, free); b.sure = b.steady > 0.8 && b.line > 0.3 && b.fit + 0.3 * (b.line - 0.5) > 0.5; b.stray = strayed(b, ear, free, dur); } return b; };
    let b = read(rough, fixed);
    if (b && b.slow && !fixed && b.bpm * 1.5 < 190) { const c = read(b.bpm * 1.5, false); if (c && !c.slow && c.line > b.line * 0.85) b = c; }
    return b;
  }
  /*
   * Which of four beats opens the bar? Drums mislead here (the loudest hits are
   * often on two and four); a change of harmony does not.
   */
  function downbeat(beat, list) {
    const B = beat.beat, chord = new Map(), s = [0, 0, 0, 0], many = [0, 0, 0, 0], long = [0, 0, 0, 0];
    for (const n of list) {
      const p = (n.a - beat.phase) / B, i = Math.round(p), r = ((i % 4) + 4) % 4;
      if (Math.abs(p - i) * B < 0.03) { many[r]++; if (n.b - n.a > 1.6 * B) long[r]++; }
      for (let q = Math.floor(p + 0.05); q < (n.b - beat.phase) / B - 0.2; q++) { if (!chord.has(q)) chord.set(q, new Float32Array(12)); chord.get(q)[n.key % 12]++; }
    }
    for (const [i, x] of chord) {
      const y = chord.get(i - 1);
      if (!y) continue;
      let u = 0, p = 0, q = 0;
      for (let c = 0; c < 12; c++) { u += x[c] * y[c]; p += x[c] ** 2; q += y[c] ** 2; }
      s[((i % 4) + 4) % 4] += 1 - u / Math.sqrt(p * q + 1e-9);
    }
    const share = v => { const t = v[0] + v[1] + v[2] + v[3] || 1; return v.map(x => x / t); };
    const c = share(s), m = share(many), l = share(long), all = c.map((x, i) => x + 0.35 * m[i] + 0.15 * l[i]);
    return all.indexOf(Math.max(...all));
  }
  /* every nth of a beat, for a grid picked by hand */
  const evenLines = n => Array.from({ length: n }, (_, i) => i / n);

  /* ---------- repeated passages ---------- */
  /*
   * Produced music repeats itself. Where the same beats return, the recogniser
   * sees the same notes through different accidents; let the sightings vote, so
   * that a phrase comes out the same every time it is played.
   */
  function agree(res, ear, beat) {
    const { byKey, held, T } = res, B = beat.beat, first = -Math.ceil(beat.phase / B), dur = T / FPS;
    const n = Math.floor((dur - beat.phase) / B) - first, SL = 4, D = KEYS * SL + BANDS * SL;
    if (n < 16) return byKey;
    const V = Array.from({ length: n }, (_, i) => {
      const v = new Float32Array(D), t0 = beat.phase + (first + i) * B;
      for (let s = 0; s < SL; s++) {
        const a = Math.max(0, Math.round((t0 + s * B / SL) * FPS)), z = Math.min(T, Math.max(a + 1, Math.round((t0 + (s + 1) * B / SL) * FPS)));
        for (let t = a; t < z; t++) for (let k = 0; k < KEYS; k++) { const h = held[t * KEYS + k]; if (h > 38) v[s * KEYS + k] += (h - 38) / 217 / (z - a); }
        const p = Math.max(0, Math.round((t0 + s * B / SL) * AFPS) - 3), q = Math.min(ear.n, Math.round((t0 + (s + 1) * B / SL) * AFPS) - 3);
        for (let t = p; t < q; t++) for (let b = 0; b < BANDS; b++) { const x = ear.att[t * BANDS + b] / 255; if (x > v[KEYS * SL + s * BANDS + b]) v[KEYS * SL + s * BANDS + b] = x; }
      }
      for (let i2 = KEYS * SL; i2 < D; i2++) v[i2] *= 0.6;
      let e = 0;
      for (const x of v) e += x * x;
      e = Math.sqrt(e) || 1;
      for (let i2 = 0; i2 < D; i2++) v[i2] /= e;
      return v;
    });
    const sim = (i, j) => { const a = V[i], b = V[j]; let s = 0; for (let q = 0; q < D; q++) s += a[q] * b[q]; return s; };
    const S = Array.from({ length: n }, () => new Float32Array(n));
    const far = Math.max(64, Math.floor(8e5 / n));       // very long pieces: look a few minutes around, not everywhere
    for (let i = 0; i < n; i++) for (let j = i + 4; j < n && j - i <= far; j++) S[i][j] = S[j][i] = sim(i, j);
    // a match must hold for the beats around it as well
    const twins = Array.from({ length: n }, (_, i) => {
      const c = [];
      for (let j = 0; j < n; j++) {
        if (Math.abs(i - j) < 4) continue;
        let s = 0, w = 0;
        for (let d = -2; d <= 2; d++) if (i + d >= 0 && j + d >= 0 && i + d < n && j + d < n) { const g = d ? 0.6 : 1; s += g * S[i + d][j + d]; w += g; }
        s /= w;
        if (s > 0.8 && S[i][j] > 0.8) c.push({ j, s });
      }
      return c.sort((a, b) => b.s - a.s).slice(0, 8);
    });
    const logit = p => Math.log(clamp(p, 0.02, 0.98) / (1 - clamp(p, 0.02, 0.98)));
    return byKey.map(list => {
      if (!list.length) return list;
      const at = Array.from({ length: n }, () => []), place = c => ((c.t + c.dt) / FPS - beat.phase) / B - first;
      for (const c of list) { const p = place(c), i = Math.floor(p + 0.06); if (i >= 0 && i < n) at[i].push({ x: p - i, p: c.p }); }
      return list.map(c => {
        const p = place(c), i = Math.floor(p + 0.06);
        if (i < 0 || i >= n || !twins[i].length) return c;
        let s = 0, w = 0;
        for (const { j, s: like } of twins[i]) {
          let q = 0.08;
          for (const o of at[j]) if (Math.abs(o.x - (p - i)) * B < 0.04 && o.p > q) q = o.p;
          const g = clamp((like - 0.8) / 0.12, 0, 1);
          s += g * logit(q); w += g;
        }
        if (w < 0.3) return c;
        // only doubtful notes listen to the others: a variation played on purpose must survive
        const doubt = 4 * c.p * (1 - c.p), v = logit(c.p) + doubt * Math.min(1, w) * clamp(s / w, -2.2, 2.2);
        return { ...c, p: 1 / (1 + Math.exp(-v)) };
      });
    });
  }

  /* ---------- 3 and 4. notes ---------- */
  /*
   * cands : per key, sorted [{t (frames), p, dt, db}]
   * held  : frames x 88, 0..255
   * opt   : { thr, minlen (s), lo, hi, lines (places inside a beat where notes may start; null = leave time free) }
   */
  function settle({ byKey, held, T }, ear, beat, opt) {
    const { thr, minlen, lo, hi, lines } = opt, all = [], B = beat ? beat.beat : 0;
    const own = lines && lines === beat.lines, worth = lines && lines.map((l, i) => (own ? Math.sqrt(Math.max(0.02, beat.use[i])) : 1));
    const between = (a, b) => {
      const r = [];
      for (let w = Math.floor((a - beat.phase) / B); beat.phase + w * B <= b; w++) for (let i = 0; i < lines.length; i++) { const t = beat.phase + (w + lines[i]) * B; if (t >= a && t <= b && t > -0.03) r.push({ t, w: worth[i] }); }
      return r;
    };
    const wide = lines ? Math.max(...lines.map((l, i) => (i + 1 < lines.length ? lines[i + 1] : 1) - l)) * B : 0, reach = wide / 2 + 0.001;
    const nextLine = t => (between(t + 0.001, t + wide + 0.002)[0] || { t: t + wide }).t;
    const nearest = t => { let r = t, d = 9; for (const l of between(t - reach, t + reach)) if (Math.abs(l.t - t) < d) { d = Math.abs(l.t - t); r = l.t; } return r; };
    for (let k = lo - 21; k <= hi - 21; k++) {
      const got = [];
      for (const c of byKey[k]) {
        if (c.p < thr) continue;
        const raw = Math.max(0, c.t + c.dt) / FPS, loose = !lines || (own && beat.stray.some(s => raw > s[0] && raw < s[1]));
        const at = (!loose && lineStart(ear, k, raw, between, reach)) || pinStart(ear, k, raw);
        // the further from the line it was first seen, the less likely it is a note at all
        if (own && !loose && c.p / (c.p + (1 - c.p) * Math.exp(20 * Math.max(0, Math.abs(raw - at.t) - 0.01))) < thr) continue;
        const n = { key: k + 21, a: loose ? Math.max(0, at.t) : at.t, loose, hit: at.hit, p: c.p, db: c.db, f: c.t, id: `${k}:${c.t}` };
        const l = got[got.length - 1], d = l ? n.a - l.a : 9;
        // two sightings of the same stroke
        if (d < 0.045) { if (n.p > l.p) { n.a = Math.min(n.a, l.a); got[got.length - 1] = { ...n, f: l.f }; } continue; }
        // nobody strikes one key twice within a tenth of a second: believe the clearer sighting
        if (d < 0.09) { if (n.p > l.p) got[got.length - 1] = n; continue; }
        got.push(n);
      }
      for (let j = 0; j < got.length; j++) {
        const n = got[j], next = got[j + 1], stop = next ? next.f : T;
        // over once the key drops well below its own strength, or is struck again
        // (a note that fades naturally takes its yardstick down with it)
        let e = n.f + 1, quiet = 0, top = 0;
        while (e < stop && quiet < 6) {
          const h = held[e * KEYS + k], s = (h + held[Math.min(T - 1, e + 1) * KEYS + k]) / 2;
          top = Math.max(s, top * 0.988);
          quiet = e > n.f + 2 && h < Math.max(51, 0.6 * top) ? quiet + 1 : 0;
          e++;
        }
        n.b = (e - quiet) / FPS;
        if (n.b - n.a < Math.max(0.025, minlen)) continue;
        n.b = n.loose ? Math.max(n.a + 0.04, n.b - 0.025) : Math.max(nearest(n.b - 0.04), nextLine(n.a));
        all.push(n);
      }
    }
    all.sort((x, y) => x.a - y.a || x.key - y.key);
    const out = apart(all);
    gather(out.filter(n => n.loose));
    out.sort((x, y) => x.a - y.a || x.key - y.key);
    release(out);
    return loudness(out);
  }

  /* A key is always let go before it is struck again. Overlaps make players cut the second note off. */
  function release(list) {
    const last = new Map();
    for (const n of list) {
      const l = last.get(n.key);
      if (l && l.b > n.a - 0.004) l.b = Math.max(l.a + 0.01, n.a - 0.004);
      last.set(n.key, n);
    }
  }

  /*
   * Two neighbouring keys that start together are almost always one note seen
   * twice: keep the better one. If they start one after the other it is a real
   * step in a melody, and the first simply rang on too long in our reading.
   */
  function apart(list) {
    const drop = new Set(), worth = n => n.p * Math.sqrt(Math.min(1.2, n.b - n.a) + 0.05);
    for (let i = 0; i < list.length; i++) {
      const x = list[i];
      if (drop.has(x)) continue;
      for (let j = i + 1; j < list.length && list[j].a < x.b - 0.01; j++) {
        const y = list[j];
        if (Math.abs(x.key - y.key) !== 1 || drop.has(y)) continue;
        if (y.a - x.a < 0.055) { drop.add(worth(x) >= worth(y) ? y : x); if (drop.has(x)) break; }
        else if (y.p < 0.62 && y.b <= x.b + 0.03) drop.add(y);          // a weak flicker inside a held note
        else x.b = Math.max(x.a + 0.05, y.a);
      }
    }
    return list.filter(n => !drop.has(n));
  }

  /* Without a beat, notes struck together still start together. */
  function gather(list) {
    for (let i = 0; i < list.length;) {
      let j = i + 1;
      while (j < list.length && list[j].a - list[i].a < 0.032) j++;
      if (j - i > 1) {
        let s = 0, w = 0;
        for (let k = i; k < j; k++) { const g = list[k].p * (0.2 + Math.min(60, list[k].hit)); s += g * list[k].a; w += g; }
        for (let k = i; k < j; k++) { const n = list[k], a = s / w; if (n.b - a > 0.02) n.a = a; }
      }
      i = j;
    }
  }

  /* Level at the start is a noisy measure of touch: keep its shape, halve its jumps. */
  function loudness(list) {
    if (!list.length) return list;
    const s = list.map(n => n.db).sort((a, b) => a - b), top = s[Math.floor(s.length * 0.95)];
    const v = list.map(n => 108 * 10 ** ((n.db - top) / 62));
    let i0 = 0, i1 = 0, sum = 0;
    for (let i = 0; i < list.length; i++) {
      while (i1 < list.length && list[i1].a <= list[i].a + 1.5) sum += v[i1++];
      while (list[i0].a < list[i].a - 1.5) sum -= v[i0++];
      const m = sum / (i1 - i0);
      list[i].vel = clamp(Math.round(m + 0.5 * (v[i] - m)), 28, 127);
    }
    return list;
  }

  return { hearAttacks, rhythm, downbeat, agree, settle, evenLines };
})();
if (typeof module !== 'undefined') module.exports = { Steady };
