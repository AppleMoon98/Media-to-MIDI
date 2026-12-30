/*
 * notes.c - decides which activations are real notes (part of engine.c's module).
 *
 * The network marks likely note starts. Many of them are echoes of other notes
 * (an octave up or down, a re-trigger inside a held note). Every candidate is
 * described by a few dozen local measurements - how the key itself behaves, how
 * its octave relatives behave, what the overtones in the spectrum look like -
 * and a small classifier trained on those measurements gives it a probability
 * and a timing correction.
 */
#include <math.h>
#include <stddef.h>
#include <string.h>

#ifndef API
#ifdef __wasm__
#define API(name) __attribute__((export_name(#name), used))
#elif defined(_WIN32)
#define API(name) __declspec(dllexport)
#else
#define API(name) __attribute__((visibility("default"), used))
#endif
#endif

#define M 88
#define ZB 309
#define NF 60
#define AB 40 /* attack bands, see attacks() in repair.c */

API(feature_count) int feature_count(void) { return NF; }

/*
 * Candidate starts: local peaks of the onset map, plus places where a key's
 * activation rises through 0.3 and stays up without any onset peak nearby.
 * out: pairs (frame, key). Ordered by key, then time.
 */
API(candidates) int candidates(const float *A, const float *O, int T, float thr, int *out, int max_out) {
  int n = 0;
  for (int k = 0; k < M; k++) {
    int last = -100;
    for (int t = 0; t < T; t++) {
      float o = O[(size_t)t * M + k];
      int peak = 0;
      if (o >= thr) {
        peak = 1;
        for (int d = 1; d <= 2 && peak; d++) {
          if (t - d >= 0 && O[(size_t)(t - d) * M + k] > o) peak = 0;
          if (t + d < T && O[(size_t)(t + d) * M + k] >= o) peak = 0;
        }
      }
      if (!peak && t > 0 && t + 6 < T && A[(size_t)t * M + k] >= 0.3f && A[(size_t)(t - 1) * M + k] < 0.3f) {
        int stay = 1, near = t - last < 5;
        for (int d = 1; d < 6 && stay; d++) if (A[(size_t)(t + d) * M + k] < 0.3f) stay = 0;
        for (int d = -4; d <= 4 && !near; d++)
          if (t + d >= 0 && t + d < T && O[(size_t)(t + d) * M + k] >= thr) near = 1;
        peak = stay && !near;
      }
      if (peak && n < max_out) {
        out[2 * n] = t;
        out[2 * n + 1] = k;
        n++;
        last = t;
      }
    }
  }
  return n;
}

static int cT;
static const float *cA, *cO, *cC;
static const unsigned char *cZ;

static float mean_(const float *X, int k, int a, int b) {
  if (k < 0 || k >= M) return 0;
  if (a < 0) a = 0;
  if (b >= cT) b = cT - 1;
  if (b < a) return 0;
  float s = 0;
  for (int t = a; t <= b; t++) s += X[(size_t)t * M + k];
  return s / (b - a + 1);
}
static float max_(const float *X, int k, int a, int b) {
  if (k < 0 || k >= M) return 0;
  if (a < 0) a = 0;
  if (b >= cT) b = cT - 1;
  float m = 0;
  for (int t = a; t <= b; t++) if (X[(size_t)t * M + k] > m) m = X[(size_t)t * M + k];
  return m;
}
/* mean spectrum level (0..1) near bin b, taking the best of three neighbours */
static float spec(int b, int a, int e) {
  if (b < 1 || b >= ZB - 1) return 0;
  if (a < 0) a = 0;
  if (e >= cT) e = cT - 1;
  if (e < a) return 0;
  int s = 0;
  for (int t = a; t <= e; t++) {
    const unsigned char *z = cZ + (size_t)t * ZB + b;
    int v = z[0];
    if (z[-1] > v) v = z[-1];
    if (z[1] > v) v = z[1];
    s += v;
  }
  return s / (255.f * (e - a + 1));
}

/* Attack bands that a key's first partials fall into, with weights. */
static signed char pb[M][8];
static float pw_[M][8], pn[M];
static int pready = 0;
static void partial_bands(void) {
  for (int k = 0; k < M; k++) {
    int c = 0;
    float f0 = 440.f * powf(2.f, (k - 48) / 12.f);
    pn[k] = 0;
    for (int h = 1; h <= 8; h++) {
      int b = (int)floorf(20.f * log10f(f0 * h / 90.f)), dup = 0;
      if (b < 0 || b >= AB) continue;
      for (int j = 0; j < c; j++) if (pb[k][j] == b) dup = 1;
      if (dup) continue;
      pb[k][c] = (signed char)b;
      pw_[k][c] = h < 4 ? 1.f : 0.6f;
      pn[k] += pw_[k][c];
      c++;
    }
    while (c < 8) pb[k][c++] = -1;
  }
  pready = 1;
}
/* rise of energy at this key's partials in attack frame i, 0..1 */
static float strike(const unsigned char *att, int an, int k, int i) {
  if (i < 0 || i >= an || pn[k] <= 0) return 0;
  const unsigned char *o = att + (size_t)i * AB;
  float s = 0;
  for (int j = 0; j < 8 && pb[k][j] >= 0; j++) {
    int b = pb[k][j];
    float v = o[b];
    if (b && o[b - 1] * 0.7f > v) v = o[b - 1] * 0.7f;
    if (b < AB - 1 && o[b + 1] * 0.7f > v) v = o[b + 1] * 0.7f;
    s += pw_[k][j] * v;
  }
  return s / (pn[k] * 255.f);
}
static float bands(const unsigned char *att, int an, int i, int from, int to) {
  if (i < 0 || i >= an) return 0;
  int s = 0;
  for (int b = from; b < to; b++) s += att[(size_t)i * AB + b];
  return s / (255.f * (to - from));
}

/*
 * A, O, C : T x 88 note, onset and contour maps (0..1)
 * Z       : T x 309 spectrum, 0..255
 * att     : an x 40 attack map, two frames per map frame, starting at the same moment
 * cand    : n pairs (frame, key); out: n x NF
 * work    : 3*T floats
 */
API(features) void features(const float *A, const float *O, const float *C, const unsigned char *Z, int T,
                            const unsigned char *att, int an, const int *cand, int n, float *out, float *work) {
  if (!pready) partial_bands();
  cT = T; cA = A; cO = O; cC = C; cZ = Z;
  float *poly = work, *ons = work + T, *flux = work + 2 * (size_t)T;
  for (int t = 0; t < T; t++) {
    float a = 0, o = 0;
    for (int k = 0; k < M; k++) { a += A[(size_t)t * M + k]; o += O[(size_t)t * M + k]; }
    poly[t] = a;
    ons[t] = o;
    int f = 0;
    if (t > 0 && t + 1 < T) {
      const unsigned char *p = Z + (size_t)(t + 1) * ZB, *q = Z + (size_t)(t - 1) * ZB;
      for (int b = 0; b < ZB; b++) if (p[b] > q[b]) f += p[b] - q[b];
    }
    flux[t] = f / (255.f * ZB);
  }
  static const int rel[10] = {-12, 12, -19, 19, -24, 24, -7, 7, -28, -5};
  for (int i = 0; i < n; i++) {
    int t = cand[2 * i], k = cand[2 * i + 1];
    float *f = out + (size_t)i * NF;
    int j = 0;
    /* the key itself */
    f[j++] = O[(size_t)t * M + k];
    f[j++] = max_(O, k, t - 14, t - 4);
    f[j++] = max_(O, k, t + 4, t + 14);
    f[j++] = mean_(O, k, t - 2, t + 2);
    f[j++] = mean_(A, k, t - 6, t - 2);
    f[j++] = mean_(A, k, t + 1, t + 4);
    f[j++] = mean_(A, k, t + 5, t + 12);
    f[j++] = mean_(A, k, t + 13, t + 26);
    f[j++] = max_(A, k, t, t + 10);
    int r = 0;
    while (r < 48 && t + 1 + r < T && A[(size_t)(t + 1 + r) * M + k] > 0.25f) r++;
    f[j++] = r / 48.f;
    r = 0;
    while (r < 24 && t - 2 - r >= 0 && A[(size_t)(t - 2 - r) * M + k] > 0.25f) r++;
    f[j++] = r / 24.f;
    f[j++] = mean_(C, k, t + 1, t + 8);
    f[j++] = mean_(C, k, t - 6, t - 2);
    /* direct neighbours */
    float a1 = mean_(A, k - 1, t + 1, t + 8), a2 = mean_(A, k + 1, t + 1, t + 8);
    f[j++] = a1 > a2 ? a1 : a2;
    a1 = max_(O, k - 1, t - 3, t + 3); a2 = max_(O, k + 1, t - 3, t + 3);
    f[j++] = a1 > a2 ? a1 : a2;
    /* octave relatives: held level and simultaneous start */
    for (int q = 0; q < 6; q++) {
      f[j++] = mean_(A, k + rel[q], t + 1, t + 8);
      f[j++] = max_(O, k + rel[q], t - 3, t + 3);
    }
    f[j++] = mean_(A, k - 12, t - 6, t - 2);
    f[j++] = mean_(A, k + 12, t - 6, t - 2);
    f[j++] = mean_(A, k + rel[6], t + 1, t + 8);
    f[j++] = mean_(A, k + rel[8], t + 1, t + 8);
    /* overtones in the spectrum: level after the start and rise across it */
    int b = 3 * k;
    static const int hs[5] = {0, 36, 57, 72, 84};
    for (int h = 0; h < 5; h++) {
      float now = spec(b + hs[h], t + 1, t + 6);
      f[j++] = now;
      if (h < 4) f[j++] = now - spec(b + hs[h], t - 7, t - 3);
    }
    /* partials that only exist if a lower note is really the source, or ours is */
    f[j++] = spec(b - 36, t + 1, t + 6);
    f[j++] = spec(b - 57, t + 1, t + 6);
    f[j++] = spec(b + 21, t + 1, t + 6);
    f[j++] = spec(b + 48, t + 1, t + 6);
    /* floor right beside the fundamental */
    f[j++] = 0.5f * (spec(b - 5, t + 1, t + 6) + spec(b + 5, t + 1, t + 6));
    /* the moment as a whole */
    f[j++] = poly[t + 3 < T ? t + 3 : T - 1] * 0.1f;
    float o = 0, x = 0;
    for (int d = -2; d <= 2; d++) if (t + d >= 0 && t + d < T) { if (ons[t + d] > o) o = ons[t + d]; if (flux[t + d] > x) x = flux[t + d]; }
    f[j++] = o * 0.2f;
    f[j++] = x * 4.f;
    float before = 0;
    for (int d = -10; d <= -4; d++) if (t + d >= 0 && flux[t + d] > before) before = flux[t + d];
    f[j++] = before * 4.f;
    f[j++] = k / 88.f;
    f[j++] = r > 0 ? 1.f : 0.f;
    /* the attack itself, twice as fine in time: does this key's own sound start here, or just a drum? */
    while (j < 52) f[j++] = 0;
    float hit = 0, prev = 0, next = 0;
    int at = 2 * t;
    for (int i2 = 2 * t - 8; i2 <= 2 * t + 6; i2++) { float v = strike(att, an, k, i2); if (v > hit) { hit = v; at = i2; } }
    for (int i2 = 2 * t - 60; i2 <= 2 * t - 14; i2++) { float v = strike(att, an, k, i2); if (v > prev) prev = v; }
    for (int i2 = 2 * t + 14; i2 <= 2 * t + 40; i2++) { float v = strike(att, an, k, i2); if (v > next) next = v; }
    float wide = bands(att, an, at, 0, AB);
    f[j++] = hit * 2.f;
    f[j++] = (at - 2 * t) / 8.f;
    f[j++] = wide * 2.f;
    f[j++] = hit / (wide + 0.02f) * 0.25f;
    f[j++] = prev * 2.f;
    f[j++] = next * 2.f;
    f[j++] = bands(att, an, at, 0, 6) * 2.f;
    f[j++] = bands(att, an, at, 30, AB) * 2.f;
    while (j < NF) f[j++] = 0;
  }
}

/*
 * The classifier: a two-layer perceptron. Layout of `w`:
 * nf, h1, h2, mean[nf], 1/std[nf], W1[nf*h1], b1[h1], W2[h1*h2], b2[h2], W3[h2*2], b3[2]
 * out: pairs (probability, start correction in frames)
 */
API(judge) void judge(const float *w, const float *x, int n, float *out) {
  int nf = (int)w[0], h1 = (int)w[1], h2 = (int)w[2];
  const float *mu = w + 3, *is = mu + nf, *W1 = is + nf, *b1 = W1 + nf * h1, *W2 = b1 + h1;
  const float *b2 = W2 + h1 * h2, *W3 = b2 + h2, *b3 = W3 + h2 * 2;
  float a[64], b[64];
  for (int i = 0; i < n; i++, x += NF) {
    for (int j = 0; j < h1; j++) a[j] = b1[j];
    for (int k = 0; k < nf; k++) {
      float v = (x[k] - mu[k]) * is[k];
      v = v < -6 ? -6 : v > 6 ? 6 : v;
      const float *r = W1 + k * h1;
      for (int j = 0; j < h1; j++) a[j] += v * r[j];
    }
    for (int j = 0; j < h2; j++) b[j] = b2[j];
    for (int k = 0; k < h1; k++) {
      if (a[k] <= 0) continue;
      const float *r = W2 + k * h2;
      for (int j = 0; j < h2; j++) b[j] += a[k] * r[j];
    }
    float p = b3[0], d = b3[1];
    for (int k = 0; k < h2; k++) if (b[k] > 0) { p += b[k] * W3[2 * k]; d += b[k] * W3[2 * k + 1]; }
    out[2 * i] = 1.f / (1.f + expf(-p));
    out[2 * i + 1] = d;
  }
}
