/*
 * engine.c - audio -> note activations, plus the signal repair used before it.
 *
 * The network is Spotify's Basic Pitch (ICASSP 2022), Copyright 2022 Spotify AB,
 * Apache License 2.0. Weights are theirs, unchanged. This file is an independent
 * re-implementation of its inference (constant-Q front end + small CNN) with no
 * dependencies, so that it runs as a tiny WebAssembly module.
 *
 * Build (browser):  zig cc -target wasm32-wasi -mexec-model=reactor -msimd128 -O3 ...
 * Build (native) :  gcc -O3 -march=native -shared -fPIC ...
 */
#include <math.h>
#include <stddef.h>
#include <string.h>

#ifdef __wasm__
#define API(name) __attribute__((export_name(#name), used))
#elif defined(_WIN32)
#define API(name) __declspec(dllexport)
#else
#define API(name) __attribute__((visibility("default"), used))
#endif

/* Vector width: 4 floats in WebAssembly SIMD, 8 on a desktop build used for tests. */
#ifdef __AVX2__
#define VL 8
#else
#define VL 4
#endif
typedef float vec __attribute__((vector_size(VL * 4), aligned(4)));
#define LD(p) (*(const vec *)(p))
#define ZERO ((vec){0})
#define SPLAT(x) (ZERO + (x))
static inline float hsum(vec a) {
  float s = 0;
  for (int i = 0; i < VL; i++) s += a[i];
  return s;
}

/* ------------------------------------------------------------------ memory */

#ifdef __wasm__
extern unsigned char __heap_base;
static size_t heap_top = 0;
API(mem_reset) void mem_reset(void) { heap_top = (size_t)&__heap_base; }
API(mem_alloc) void *mem_alloc(size_t bytes) {
  if (!heap_top) mem_reset();
  size_t p = (heap_top + 15) & ~(size_t)15;
  size_t end = p + bytes;
  size_t have = (size_t)__builtin_wasm_memory_size(0) << 16;
  if (end > have) {
    size_t pages = (end - have + 65535) >> 16;
    if (__builtin_wasm_memory_grow(0, pages) == (size_t)-1) return 0;
  }
  heap_top = end;
  return (void *)p;
}
API(mem_mark) size_t mem_mark(void) { if (!heap_top) mem_reset(); return heap_top; }
API(mem_release) void mem_release(size_t mark) { heap_top = mark; }
#endif

/* ------------------------------------------------------------- network size */

#define BINS 309   /* constant-Q bins: 3 per semitone from A0 */
#define CBINS 264  /* contour bins */
#define NOTES 88
#define OCT 9
#define KBINS 36
#define KLEN 256
#define HARM 8
#define PADF 19

/* weights.f32 layout */
enum {
  W_A = 0, B_A = W_A + 3 * 39 * 8 * 8,
  W_B = B_A + 8, B_B = W_B + 5 * 5 * 8,
  W_C = B_B + 1, B_C = W_C + 7 * 7 * 32,
  W_D = B_C + 32, B_D = W_D + 7 * 3 * 32,
  W_E = B_D + 1, B_E = W_E + 5 * 5 * 8 * 32,
  W_F = B_E + 32, B_F = W_F + 3 * 3 * 33,
  BN_SCALE = B_F + 1, BN_OFF = BN_SCALE + 1,
  W_LP = BN_OFF + 1, W_TOTAL = W_LP + 256
};

API(weights_len) int weights_len(void) { return W_TOTAL; }

/* ------------------------------------------------------------ constant-Q */

/* Halve the sample rate with the network's own 256-tap low-pass. */
API(halve) int halve(const float *x, int n, float *y, const float *lp) {
  int m = (n - 2) / 2 + 1;
  for (int k = 0; k < m; k++) {
    int s = 2 * k - 127;
    int a = s < 0 ? -s : 0, b = s + 256 > n ? n - s : 256;
    if (a == 0 && b == 256) {
      const float *p = x + s;
      vec s0 = ZERO, s1 = ZERO;
      for (int i = 0; i < 256; i += 2 * VL) {
        s0 += LD(p + i) * LD(lp + i);
        s1 += LD(p + i + VL) * LD(lp + i + VL);
      }
      y[k] = hsum(s0 + s1);
    } else {
      float t = 0;
      for (int i = a; i < b; i++) t += x[s + i] * lp[i];
      y[k] = t;
    }
  }
  return m;
}

/* One octave: 36 complex kernels of 256 taps, centred on frame*hop, edges
 * mirrored. Writes power * scale into out[frame*BINS + base + k]. */
API(cqt_octave) void cqt_octave(const float *x, int n, int hop, int frames, const float *kc,
                                const float *ks, const float *len, int base, float *out) {
  float tmp[KLEN];
  for (int f = 0; f < frames; f++) {
    int s = f * hop - KLEN / 2;
    const float *p;
    if (s >= 0 && s + KLEN <= n) {
      p = x + s;
    } else {
      for (int i = 0; i < KLEN; i++) {
        int j = s + i;
        if (n > 1) {
          int guard = 0;
          while ((j < 0 || j >= n) && guard++ < 64) {
            if (j < 0) j = -j;
            if (j >= n) j = 2 * (n - 1) - j;
          }
          if (j < 0 || j >= n) j = 0;
        } else {
          j = 0;
        }
        tmp[i] = x[j];
      }
      p = tmp;
    }
    float *o = out + (size_t)f * BINS + base;
    for (int k = 0; k < KBINS; k++) {
      if (base + k < 0) continue;
      const float *c = kc + k * KLEN, *d = ks + k * KLEN;
      vec c0 = ZERO, c1 = ZERO, d0 = ZERO, d1 = ZERO;
      for (int i = 0; i < KLEN; i += 2 * VL) {
        vec a = LD(p + i), b = LD(p + i + VL);
        c0 += a * LD(c + i);
        c1 += b * LD(c + i + VL);
        d0 += a * LD(d + i);
        d1 += b * LD(d + i + VL);
      }
      float re = hsum(c0 + c1), im = hsum(d0 + d1);
      o[k] = (re * re + im * im) * len[base + k];
    }
  }
}

/* power -> dB, same floor as the network was trained with */
API(to_db) void to_db(float *p, int n) {
  for (int i = 0; i < n; i++) p[i] = 10.f * log10f(p[i] + 1e-10f);
}

/* ------------------------------------------------------------------- CNN */

static inline float sigmoid(float x) { return 1.f / (1.f + expf(-x)); }

API(cnn_scratch) int cnn_scratch(int T) {
  int stack = (T + 6) * (CBINS + 2 * PADF) * HARM;
  int a = (T + 6) * (CBINS + 4) * 8;
  int cont = (T + 6) * (CBINS + 8);
  int c = (T + 6) * (NOTES + 2) * 32;
  int e = (T + 6) * (NOTES + 2) * 36;
  return stack + a + cont + c + e + 7488 + 6400 + 64;
}

/*
 * in      : T x BINS, normalised 0..1
 * contour : T x CBINS, note : T x NOTES, onset : T x NOTES
 * Edges are zero padded exactly like the original "SAME" convolutions; when
 * tiling a long file, call with 10 extra frames on both sides and drop them.
 */
API(cnn) void cnn(const float *W, const float *in, int T, float *contour, float *note, float *onset,
                  float *scratch) {
  static const int shift[HARM] = {-36, 0, 36, 57, 72, 84, 93, 101};
  const int SW = (CBINS + 2 * PADF) * HARM; /* one stacked row */
  float *S = scratch;
  float *A = S + (size_t)(T + 6) * SW;
  const int AW = (CBINS + 4) * 8;
  float *Ct = A + (size_t)(T + 6) * AW;
  const int CW = CBINS + 8;
  float *N = Ct + (size_t)(T + 6) * CW;
  const int NW = (NOTES + 2) * 32;
  float *E = N + (size_t)(T + 6) * NW;
  const int EW = (NOTES + 2) * 36;
  float *KA = E + (size_t)(T + 6) * EW; /* conv A reordered for dot products */
  memset(scratch, 0, sizeof(float) * (size_t)(KA - scratch));

  /* batch-norm + harmonic stacking; rows are offset by 3 for time padding */
  float sc = W[BN_SCALE], of = W[BN_OFF];
  for (int t = 0; t < T; t++) {
    const float *x = in + (size_t)t * BINS;
    float *o = S + (size_t)(t + 3) * SW + PADF * HARM;
    for (int h = 0; h < HARM; h++) {
      int sh = shift[h];
      for (int f = 0; f < CBINS; f++) {
        int g = f + sh;
        if (g >= 0 && g < BINS) o[f * HARM + h] = x[g] * sc + of;
      }
    }
  }

  /* A: 3x39x8 -> 8, relu */
  for (int o = 0; o < 8; o++)
    for (int i = 0; i < 936; i++) KA[o * 936 + i] = W[W_A + i * 8 + o];
  for (int t = 0; t < T; t++) {
    const float *r0 = S + (size_t)(t + 2) * SW;
    const float *r1 = r0 + SW, *r2 = r1 + SW;
    float *out = A + (size_t)(t + 3) * AW + 2 * 8;
    for (int f = 0; f < CBINS; f++) {
      const float *p0 = r0 + f * HARM, *p1 = r1 + f * HARM, *p2 = r2 + f * HARM;
      for (int o = 0; o < 8; o += 2) {
        const float *k = KA + o * 936, *q = k + 936;
        vec a0 = ZERO, a1 = ZERO, a2 = ZERO, b0 = ZERO, b1 = ZERO, b2 = ZERO;
        for (int i = 0; i < 312; i += VL) {
          vec x0 = LD(p0 + i), x1 = LD(p1 + i), x2 = LD(p2 + i);
          a0 += x0 * LD(k + i);
          a1 += x1 * LD(k + i + 312);
          a2 += x2 * LD(k + i + 624);
          b0 += x0 * LD(q + i);
          b1 += x1 * LD(q + i + 312);
          b2 += x2 * LD(q + i + 624);
        }
        float u = hsum(a0 + a1 + a2) + W[B_A + o], v = hsum(b0 + b1 + b2) + W[B_A + o + 1];
        out[f * 8 + o] = u > 0 ? u : 0;
        out[f * 8 + o + 1] = v > 0 ? v : 0;
      }
    }
  }

  /* B: 5x5x8 -> 1, sigmoid = contour */
  for (int t = 0; t < T; t++) {
    float *out = Ct + (size_t)(t + 3) * CW + 2;
    for (int f = 0; f < CBINS; f++) {
      vec s = ZERO;
      for (int dt = 0; dt < 5; dt++) {
        const float *p = A + (size_t)(t + 1 + dt) * AW + f * 8;
        const float *k = W + W_B + dt * 40;
        for (int i = 0; i < 40; i += VL) s += LD(p + i) * LD(k + i);
      }
      float y = sigmoid(hsum(s) + W[B_B]);
      out[f] = y;
      contour[(size_t)t * CBINS + f] = y;
    }
  }

  /* C: 7x7x1 -> 32, stride 3 in frequency, relu */
  for (int t = 0; t < T; t++) {
    float *out = N + (size_t)(t + 3) * NW + 32;
    for (int n = 0; n < NOTES; n++) {
      vec s[32 / VL];
      for (int j = 0; j < 32 / VL; j++) s[j] = LD(W + B_C + j * VL);
      for (int dt = 0; dt < 7; dt++) {
        const float *p = Ct + (size_t)(t + dt) * CW + n * 3;
        const float *k = W + W_C + dt * 7 * 32;
        for (int i = 0; i < 7; i++) {
          vec x = SPLAT(p[i]);
          for (int j = 0; j < 32 / VL; j++) s[j] += x * LD(k + i * 32 + j * VL);
        }
      }
      for (int j = 0; j < 32; j++) {
        float u = s[j / VL][j % VL];
        out[n * 32 + j] = u > 0 ? u : 0;
      }
    }
  }

  /* D: 7x3x32 -> 1, sigmoid = note. Kept as channel 0 of the onset input. */
  for (int t = 0; t < T; t++) {
    float *e = E + (size_t)(t + 3) * EW + 36;
    for (int n = 0; n < NOTES; n++) {
      vec s = ZERO;
      for (int dt = 0; dt < 7; dt++) {
        const float *p = N + (size_t)(t + dt) * NW + n * 32;
        const float *k = W + W_D + dt * 96;
        for (int i = 0; i < 96; i += VL) s += LD(p + i) * LD(k + i);
      }
      float y = sigmoid(hsum(s) + W[B_D]);
      note[(size_t)t * NOTES + n] = y;
      e[n * 36] = y;
    }
  }

  /* E: 5x5x8 -> 32, stride 3, relu */
  for (int t = 0; t < T; t++) {
    float *out = E + (size_t)(t + 3) * EW + 36;
    for (int n = 0; n < NOTES; n++) {
      vec s[32 / VL];
      for (int j = 0; j < 32 / VL; j++) s[j] = LD(W + B_E + j * VL);
      for (int dt = 0; dt < 5; dt++) {
        const float *p = S + (size_t)(t + 1 + dt) * SW + (PADF - 1 + n * 3) * HARM;
        const float *k = W + W_E + dt * 5 * 8 * 32;
        for (int i = 0; i < 40; i++) {
          vec x = SPLAT(p[i]);
          const float *q = k + i * 32;
          for (int j = 0; j < 32 / VL; j++) s[j] += x * LD(q + j * VL);
        }
      }
      for (int j = 0; j < 32; j++) {
        float u = s[j / VL][j % VL];
        out[n * 36 + 1 + j] = u > 0 ? u : 0;
      }
    }
  }

  /* F: 3x3x33 -> 1, sigmoid = onset */
  for (int t = 0; t < T; t++) {
    for (int n = 0; n < NOTES; n++) {
      float s = W[B_F];
      for (int dt = 0; dt < 3; dt++)
        for (int df = 0; df < 3; df++) {
          const float *p = E + (size_t)(t + 2 + dt) * EW + (n + df) * 36;
          const float *k = W + W_F + (dt * 3 + df) * 33;
          vec a = ZERO;
          for (int i = 0; i < 32; i += VL) a += LD(p + i) * LD(k + i);
          s += hsum(a) + p[32] * k[32];
        }
      onset[(size_t)t * NOTES + n] = sigmoid(s);
    }
  }
}

/* ---------------------------------------------------------- note decoding */

static void sift(float *v, int *ix, int lo, int n) {
  for (;;) {
    int c = 2 * lo + 1;
    if (c >= n) return;
    if (c + 1 < n && v[c + 1] < v[c]) c++;
    if (v[lo] <= v[c]) return;
    float a = v[lo]; v[lo] = v[c]; v[c] = a;
    int b = ix[lo]; ix[lo] = ix[c]; ix[c] = b;
    lo = c;
  }
}

/* sort descending by v (heap sort, no libc dependency) */
static void sort_desc(float *v, int *ix, int n) {
  for (int i = n / 2 - 1; i >= 0; i--) sift(v, ix, i, n);
  for (int e = n - 1; e > 0; e--) {
    float a = v[0]; v[0] = v[e]; v[e] = a;
    int b = ix[0]; ix[0] = ix[e]; ix[e] = b;
    sift(v, ix, 0, e);
  }
}

/*
 * Turns the note/onset maps into note events, following the published Basic
 * Pitch post-processing (onset peaks first, then the strongest leftovers).
 * scratch: 4*T*NOTES floats. out: rows of 4 floats (start, end, key, strength).
 */
API(decode) int decode(const float *note, const float *onset, int T, float onset_thr, float frame_thr,
                       int min_len, int tol, int infer, int lo, int hi, float *out, int max_out,
                       float *scratch) {
  const int M = NOTES;
  size_t N = (size_t)T * M;
  float *on = scratch, *rem = scratch + N, *val = scratch + 2 * N;
  int *idx = (int *)(scratch + 3 * N);
  int count = 0;
  for (size_t i = 0; i < N; i++) {
    int k = (int)(i % M);
    int in = k >= lo && k <= hi;
    on[i] = in ? onset[i] : 0.f;
    rem[i] = in ? note[i] : 0.f;
  }
  if (infer && T > 3) {
    float mo = 0, md = 0;
    for (size_t i = 0; i < N; i++) if (on[i] > mo) mo = on[i];
    for (int t = 0; t < T; t++)
      for (int k = 0; k < M; k++) {
        float d = 0;
        if (t >= 2) {
          float x = rem[(size_t)t * M + k];
          float a = x - rem[(size_t)(t - 1) * M + k], b = x - rem[(size_t)(t - 2) * M + k];
          d = a < b ? a : b;
          if (d < 0) d = 0;
        }
        val[(size_t)t * M + k] = d;
        if (d > md) md = d;
      }
    if (md > 0)
      for (size_t i = 0; i < N; i++) {
        float d = val[i] * mo / md;
        if (d > on[i]) on[i] = d;
      }
  }
  for (int t = T - 2; t >= 1; t--)
    for (int k = M - 1; k >= 0; k--) {
      float o = on[(size_t)t * M + k];
      if (o < onset_thr || o <= on[(size_t)(t - 1) * M + k] || o <= on[(size_t)(t + 1) * M + k]) continue;
      int i = t + 1, z = 0;
      while (i < T - 1 && z < tol) {
        if (rem[(size_t)i * M + k] < frame_thr) z++; else z = 0;
        i++;
      }
      i -= z;
      if (i - t <= min_len) continue;
      float s = 0;
      for (int j = t; j < i; j++) {
        float *r = rem + (size_t)j * M + k;
        s += note[(size_t)j * M + k];
        r[0] = 0;
        if (k < M - 1) r[1] = 0;
        if (k > 0) r[-1] = 0;
      }
      if (count < max_out) {
        float *q = out + 4 * count++;
        q[0] = (float)t; q[1] = (float)i; q[2] = (float)(k + 21); q[3] = s / (float)(i - t);
      }
    }
  int n = 0;
  for (size_t i = 0; i < N; i++) if (rem[i] > frame_thr) { val[n] = rem[i]; idx[n++] = (int)i; }
  sort_desc(val, idx, n);
  for (int c = 0; c < n; c++) {
    int t = idx[c] / M, k = idx[c] % M;
    if (rem[idx[c]] <= frame_thr) continue;
    rem[idx[c]] = 0;
    int i = t + 1, z = 0;
    while (i < T - 1 && z < tol) {
      float *r = rem + (size_t)i * M + k;
      if (r[0] < frame_thr) z++; else z = 0;
      r[0] = 0;
      if (k < M - 1) r[1] = 0;
      if (k > 0) r[-1] = 0;
      i++;
    }
    int e = i - 1 - z;
    i = t - 1; z = 0;
    while (i > 0 && z < tol) {
      float *r = rem + (size_t)i * M + k;
      if (r[0] < frame_thr) z++; else z = 0;
      r[0] = 0;
      if (k < M - 1) r[1] = 0;
      if (k > 0) r[-1] = 0;
      i--;
    }
    int b = i + 1 + z;
    if (e - b <= min_len) continue;
    float s = 0;
    for (int j = b; j < e; j++) s += note[(size_t)j * M + k];
    if (count < max_out) {
      float *q = out + 4 * count++;
      q[0] = (float)b; q[1] = (float)e; q[2] = (float)(k + 21); q[3] = s / (float)(e - b);
    }
  }
  return count;
}

/* ---------------------------------------------------------- normalisation */

/*
 * The network expects 0..1 within a two second window. Instead of hard windows
 * this slides, and it never stretches more than `range` dB: without that limit
 * the hiss in a quiet passage would be blown up into notes.
 * db: T x BINS, z: T x BINS out, top: T out (the reference level in dB)
 * tmp: 4*T floats
 */
API(normalize) void normalize(const float *db, int T, float range, float *z, float *top, float *tmp) {
  float *hi = tmp, *lo = tmp + T, *a = tmp + 2 * (size_t)T, *b = tmp + 3 * (size_t)T;
  for (int t = 0; t < T; t++) {
    const float *p = db + (size_t)t * BINS;
    float u = p[0], v = p[0];
    for (int i = 1; i < BINS; i++) { if (p[i] > u) u = p[i]; if (p[i] < v) v = p[i]; }
    hi[t] = u;
    lo[t] = v;
  }
  for (int t = 0; t < T; t++) {
    float u = -1e9f, v = 1e9f;
    for (int d = -86; d < 86; d++) {
      int s = t + d;
      s = s < 0 ? 0 : s >= T ? T - 1 : s;
      if (hi[s] > u) u = hi[s];
      if (lo[s] < v) v = lo[s];
    }
    a[t] = u;
    b[t] = v;
  }
  for (int t = 0; t < T; t++) {
    double u = 0, v = 0;
    for (int d = -43; d < 43; d++) {
      int s = t + d;
      s = s < 0 ? 0 : s >= T ? T - 1 : s;
      u += a[s];
      v += b[s];
    }
    float mx = (float)(u / 86), mn = (float)(v / 86);
    if (mn < mx - range) mn = mx - range;
    float g = 1.f / (mx - mn > 1e-6f ? mx - mn : 1e-6f);
    const float *p = db + (size_t)t * BINS;
    float *o = z + (size_t)t * BINS;
    for (int i = 0; i < BINS; i++) {
      float w = (p[i] - mn) * g;
      o[i] = w < 0 ? 0 : w > 1 ? 1 : w;
    }
    top[t] = mx;
  }
}
