/*
 * engine.js: everything that happens to the sound, away from the screen.
 *
 * engineMain() is plain code without outside references, so the page can run it
 * inside Web Workers (built from its source text) or, where workers are not
 * allowed, directly. The number crunching itself is in a small WebAssembly
 * module compiled from engine-source.txt.
 *
 *   analyse  sound at its own rate -> 22.05 kHz copies (as is / repaired), what is wrong with it, when sounds start
 *   listen   one stretch of sound (and its attack map, from MARGIN frames before the wanted part)
 *            -> note candidates, held-key map, cleaned sound
 *   example  the built-in demo recording
 */
function engineMain(port) {
  const SR = 22050, HOP = 256, BINS = 309, KEYS = 88, NF = 60;
  const RANGE = 62;            // dB the recogniser may stretch into 0..1
  const MARGIN = 60;           // frames of activations needed around the wanted part
  const CAND = 0.16;           // weakest onset worth a closer look
  let X, pW, pLP, pClf;

  const F = () => new Float32Array(X.memory.buffer);
  const alloc = n => {
    const p = X.mem_alloc(n * 4);
    if (!p) throw new Error('memory');
    return p;
  };
  const put = a => { const p = alloc(a.length); F().set(a, p >> 2); return p; };
  const get = (p, n) => F().slice(p >> 2, (p >> 2) + n);
  const scoped = fn => { const m = X.mem_mark(); try { return fn(); } finally { X.mem_release(m); } };

  async function init({ wasm, weights, clf }) {
    X = (await WebAssembly.instantiate(wasm, {})).instance.exports;
    if (X._initialize) X._initialize();
    X.mem_reset();
    pW = put(weights);
    pLP = pW + (weights.length - 256) * 4;
    pClf = clf ? put(clf) : 0;
    return {};
  }

  /* Constant-Q kernels, shifted by `cents` so that an out-of-tune recording lands on the keys. */
  const Q = 1 / (2 ** (1 / 36) - 1);
  function kernels(cents) {
    const r = 2 ** (cents / 1200), c = new Float32Array(36 * 256), s = new Float32Array(36 * 256), len = new Float32Array(BINS);
    for (let k = 0; k < 36; k++) {
      const f = 27.5 * 256 * 2 ** (-15 / 36) * r * 2 ** (k / 36), l = Math.ceil(Q * SR / f);
      const start = Math.ceil(128 - l / 2) - (l % 2), first = Math.floor(-l / 2);
      let sum = 0;
      const w = [];
      for (let i = 0; i < l; i++) { w.push(0.5 - 0.5 * Math.cos(2 * Math.PI * i / l)); sum += w[i]; }
      for (let i = 0; i < l; i++) {
        const a = 2 * Math.PI * (first + i) * f / SR;
        c[k * 256 + start + i] = w[i] / sum * Math.cos(a);
        s[k * 256 + start + i] = w[i] / sum * Math.sin(a);
      }
    }
    for (let b = 0; b < BINS; b++) len[b] = Math.ceil(Q * SR / (27.5 * 2 ** (b / 36) * r));
    return [c, s, len];
  }

  /* ---- look at the whole file once ---- */
  function analyse({ pcm, rate }) {
    return scoped(() => {
      const n = pcm.length, p = put(pcm);
      let peak = 0, sum = 0;
      for (let i = 0; i < n; i++) { const a = Math.abs(pcm[i]); if (a > peak) peak = a; sum += a * a; }
      const ceiling = X.level_at(p, n, 0.0005), clip = X.clip_share(p, n, ceiling, 0.88, 3);
      const cap = Math.ceil(n * SR / rate) + 8, r = alloc(cap);
      let m = X.resample(p, n, rate, SR, r, cap);
      const raw = get(r, m);
      if (clip > 0.03) {
        X.declip(p, n, ceiling * 0.92, 2, 2.2);
        m = X.resample(p, n, rate, SR, r, cap);
      }
      const h = alloc(18), hs = alloc(1200 * 700 + 700 + 5 * 1200);
      X.hum_find(r, m, SR, h, hs);
      const hum = Array.from(get(h, 18)), lines = [];
      if (hum[1] > 10) for (let i = 0; i < 16; i++) if (hum[2 + i] > 9) { lines.push(i + 1); X.notch(r, m, hum[0] * (i + 1), SR, 2); }
      const t = alloc(2);
      X.tuning(r, m, SR, t);
      const [cents, agree] = get(t, 2);
      const nf = alloc(1028), ns = alloc(1025 * 2000 + 2000 + 17 * 1025);
      X.noise_floor(r, m, SR, 0.12, nf, ns);
      const noise = get(nf, 1028), drums = X.drum_share(r, m, ns);
      const na = X.attack_frames(m) * 40, pa = X.mem_alloc(na);
      X.attacks(r, m, SR, pa);
      return {
        raw, fixed: get(r, m), noise: noise.slice(0, 1025), attacks: new Uint8Array(X.memory.buffer, pa, na).slice(),
        diag: { peak, rms: Math.sqrt(sum / n), clip, hum: lines.length ? hum[0] : 0, lines, cents, agree, snr: noise[1025], drums },
      };
    });
  }

  /* ---- one stretch: spectrum, network, candidates ---- */
  function spectrum(px, n, T, pk) {
    const pw = alloc(T * BINS);
    F().fill(0, pw >> 2, (pw >> 2) + T * BINS);
    let x = px, len = n, hop = HOP, y = alloc((n >> 1) + 4), z = alloc((n >> 2) + 4);
    for (let o = 0; o < 9; o++) {
      X.cqt_octave(x, len, hop, T, pk[0], pk[1], pk[2], BINS - 36 * (o + 1), pw);
      if (o < 8) { len = X.halve(x, len, y, pLP); x = y; [y, z] = [z, y]; hop >>= 1; }
    }
    X.to_db(pw, T * BINS);
    return pw;
  }

  function listen({ x, core, lead, cents, on, noise, drums, first, attacks }) {
    return scoped(() => {
      const n = x.length, T = Math.floor(n / HOP) + 1;
      const pk = kernels(cents).map(put), px = put(x), pass = [px];
      let clean = null;
      if (on) {
        const pz = alloc(n), pn = put(noise), ps = alloc(X.clean_scratch(n));
        X.clean(px, n, pn, 0.25, 0.4, 0.9, drums > 0.15 ? 0.6 : 0, pz, ps);
        pass.push(pz);
        // a little extra on both sides so that neighbouring stretches can be cross-faded
        const a = Math.max(0, (lead - 2) * HOP), b = Math.min(n, (lead + core + 2) * HOP);
        clean = get(pz + a * 4, b - a);
      }
      // activations are needed on [a, b), the wanted part plus a margin
      const a = Math.max(0, lead - MARGIN), b = Math.min(T, lead + core + MARGIN), S = b - a;
      const A = alloc(S * KEYS), O = alloc(S * KEYS), C = alloc(S * KEYS), Z = alloc((S * BINS >> 2) + 1);
      const zsum = new Float32Array(S * BINS);
      F().fill(0, A >> 2, (A >> 2) + S * KEYS);
      F().fill(0, O >> 2, (O >> 2) + S * KEYS);
      F().fill(0, C >> 2, (C >> 2) + S * KEYS);
      const g = 1 / pass.length;
      let level = null;
      for (const p of pass) scoped(() => {
        const db = spectrum(p, n, T, pk), z = alloc(T * BINS), top = alloc(T), tmp = alloc(4 * T);
        if (!level) level = get(db + a * BINS * 4, S * BINS);
        X.normalize(db, T, RANGE, z, top, tmp);
        const TILE = 192, CTX = 10;
        const pc = alloc((TILE + 2 * CTX) * 264), pn = alloc((TILE + 2 * CTX) * KEYS), po = alloc((TILE + 2 * CTX) * KEYS);
        const sc = alloc(X.cnn_scratch(TILE + 2 * CTX));
        for (let s = a; s < b; s += TILE) {
          const e = Math.min(b, s + TILE), u = Math.max(0, s - CTX), v = Math.min(T, e + CTX);
          X.cnn(pW, z + u * BINS * 4, v - u, pc, pn, po, sc);
          const f = F(), off = (s - a) * KEYS;
          for (let i = 0; i < (e - s) * KEYS; i++) {
            f[(A >> 2) + off + i] += g * f[(pn >> 2) + (s - u) * KEYS + i];
            f[(O >> 2) + off + i] += g * f[(po >> 2) + (s - u) * KEYS + i];
          }
          for (let t = 0; t < e - s; t++) {
            const c = (pc >> 2) + (s - u + t) * 264;
            for (let k = 0; k < KEYS; k++) {
              let m = f[c + 3 * k];
              if (k && f[c + 3 * k - 1] > m) m = f[c + 3 * k - 1];
              if (f[c + 3 * k + 1] > m) m = f[c + 3 * k + 1];
              f[(C >> 2) + off + t * KEYS + k] += g * m;
            }
          }
        }
        const f = F();
        for (let i = 0; i < S * BINS; i++) zsum[i] += g * f[(z >> 2) + a * BINS + i];
      });
      const z8 = new Uint8Array(X.memory.buffer, Z, S * BINS);
      for (let i = 0; i < z8.length; i++) z8[i] = Math.round(zsum[i] * 255);

      const maxC = 60000, pcand = alloc(2 * maxC), an = Math.floor(attacks.length / 40), pa = X.mem_alloc(attacks.length + 40);
      new Uint8Array(X.memory.buffer).set(attacks, pa);
      const nc = X.candidates(A, O, S, CAND, pcand, maxC);
      const pf = alloc(Math.max(1, nc) * NF), pw = alloc(3 * S), ps = alloc(Math.max(1, nc) * 2);
      X.features(A, O, C, Z, S, pa, an, pcand, nc, pf, pw);
      if (pClf) X.judge(pClf, pf, nc, ps);
      const f = F(), ci = new Int32Array(X.memory.buffer, pcand, 2 * nc), len = kernels.len || (kernels.len = kernels(0)[2]);
      const out = [];
      for (let i = 0; i < nc; i++) {
        const t = ci[2 * i], k = ci[2 * i + 1];
        if (t + a < lead || t + a >= lead + core) continue;
        // how loud the note starts: strongest moment of its first three partials
        let best = -200;
        for (let d = 0; d < 8 && t + d < S; d++) {
          let e = 0;
          for (const h of [0, 36, 57]) {
            const b = 3 * k + h;
            if (b + 1 >= BINS) continue;
            const o = (t + d) * BINS + b, m = Math.max(level[o], level[o + 1], b ? level[o - 1] : -200);
            e += 10 ** (m / 10) / len[b];
          }
          best = Math.max(best, 10 * Math.log10(e + 1e-12));
        }
        const p = pClf ? f[(ps >> 2) + 2 * i] : f[(pf >> 2) + i * NF], dt = pClf ? f[(ps >> 2) + 2 * i + 1] : 0;
        out.push(first + t + a - lead, k, p, dt, best);
      }
      const held = new Uint8Array(core * KEYS), w = lead - a;
      for (let i = 0; i < held.length; i++) held[i] = Math.round(255 * (f[(A >> 2) + w * KEYS + i] || 0));
      return { first, core, held, cand: new Float32Array(out), clean };
    });
  }

  /* ---- the built-in example ---- */
  // The opening of Beethoven's "Für Elise", played by a simple struck-string model and then
  // spoiled on purpose: slow tape (flat by 42 cents), hiss, mains hum, overdriven peaks.
  function example() {
    const rate = 44100, step = 0.208, y = new Float32Array(Math.round(12.4 * rate));
    const right = '0E5 1D#5 2E5 3D#5 4E5 5B4 6D5 7C5 8A4 11C4 12E4 13A4 14B4 17E4 18G#4 19B4 20C5 23E4 24E5 25D#5 26E5 27D#5 28E5 29B4 30D5 31C5 32A4 35C4 36E4 37A4 38B4 41E4 42C5 43B4 44A4';
    const left = '8A2 9E3 10A3 14E2 15E3 16G#3 20A2 21E3 22A3 32A2 33E3 34A3 38E2 39E3 40G#3 44A2 45E3 46A3';
    const names = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
    let seed = 20251;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    const strike = (word, loud, hold) => {
      const [, at, n, sharp, oct] = word.match(/^(\d+)([A-G])(#?)(\d)$/);
      const key = 12 * (+oct + 1) + names[n] + (sharp ? 1 : 0), f0 = 440 * 2 ** ((key - 69 - 0.42) / 12);
      const a = Math.round((0.25 + at * step + rnd() * 0.012) * rate), len = Math.round((hold * step + (+at >= 44 ? 1.4 : 0)) * rate), v = loud * (0.8 + 0.4 * rnd());
      for (let p = 1; p < 13; p++) {
        const f = p * f0 * Math.sqrt(1 + 0.0004 * p * p);
        if (f > 9000) break;
        const tau = 1.1 * Math.sqrt(220 / f0) / (1 + 0.3 * (p - 1)) * rate, w = 2 * Math.PI * f / rate;
        const r = Math.exp(-1 / tau), c = 2 * r * Math.cos(w), amp = v * p ** -1.15 * (p === 7 ? 0.3 : 1);
        let s1 = -Math.sin(w) / r * amp, s2 = 0;
        s2 = -Math.sin(2 * w) / (r * r) * amp;
        const total = len + Math.round(0.12 * rate);
        for (let i = 0; i < total && a + i < y.length; i++) {
          const s = c * s1 - r * r * s2;
          s2 = s1; s1 = s;
          y[a + i] += s * Math.min(1, i / 130) * (i > len ? Math.exp(-(i - len) / (0.03 * rate)) : 1);
        }
      }
    };
    for (const w of right.split(' ')) strike(w, 1, 1.9);
    for (const w of left.split(' ')) strike(w, 0.62, 2.8);
    let peak = 0;
    for (const v of y) peak = Math.max(peak, Math.abs(v));
    let lp = 0, hiss = 0;
    for (let i = 0; i < y.length; i++) {
      const t = i / rate;
      let v = Math.max(-1, Math.min(1, y[i] / peak * 2.1));
      hiss = 0.35 * hiss + (rnd() + rnd() + rnd() - 1.5) * 0.085;
      const h = 2 * Math.PI * 60 * t;
      v += hiss + 0.05 * Math.sin(h) + 0.045 * Math.sin(2 * h + 1) + 0.04 * Math.sin(3 * h + 2) + 0.022 * Math.sin(5 * h) + 0.012 * Math.sin(7 * h + 1);
      lp += 0.55 * (v - lp);
      y[i] = lp * 0.72;
    }
    return { pcm: y, rate };
  }

  const commands = { init, analyse, listen, example };
  port.onmessage = async ev => {
    const { id, cmd, args } = ev.data;
    try {
      const out = await commands[cmd](args);
      const move = Object.values(out).filter(v => v && v.buffer instanceof ArrayBuffer).map(v => v.buffer);
      port.postMessage({ id, out }, move);
    } catch (e) {
      port.postMessage({ id, error: String(e && e.message || e) });
    }
  };
}
if (typeof module !== 'undefined') module.exports = { engineMain };
