/*
 * repair.c - signal repair for poor recordings (part of engine.c's module).
 * Everything here is measured first and applied only where it is needed.
 */
#include <math.h>
#ifndef M_PI
#define M_PI 3.14159265358979323846
#endif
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

/* ------------------------------------------------------------- clipping */

/* Level that |x| reaches in the loudest `frac` of samples (histogram based). */
API(level_at) float level_at(const float *x, int n, float frac) {
  static int h[4096];
  float m = 0;
  for (int i = 0; i < n; i++) { float a = fabsf(x[i]); if (a > m) m = a; }
  if (m <= 0) return 0;
  memset(h, 0, sizeof h);
  for (int i = 0; i < n; i++) h[(int)(fabsf(x[i]) / m * 4095.f)]++;
  double want = (double)frac * n, c = 0;
  for (int i = 4095; i >= 0; i--) { c += h[i]; if (c >= want) return (i + 1) / 4095.f * m; }
  return 0;
}

/*
 * Clipped peaks sit on a plateau: consecutive samples that stay close to the
 * ceiling. Returns the share of samples on such plateaus (0..1).
 */
API(clip_share) float clip_share(const float *x, int n, float ceil_, float tol, int min_run) {
  long hit = 0;
  int run = 0, sign = 0;
  for (int i = 0; i <= n; i++) {
    int s = 0;
    if (i < n && fabsf(x[i]) > ceil_ * tol) s = x[i] > 0 ? 1 : -1;
    if (s && s == sign) { run++; continue; }
    if (sign && run >= min_run) hit += run;
    run = s ? 1 : 0;
    sign = s;
  }
  return n ? (float)((double)hit / n) : 0;
}

/*
 * Replace each plateau with the cubic that leaves and re-enters the waveform
 * with its original slope, i.e. the rounded peak that was cut off.
 */
API(declip) int declip(float *x, int n, float thr, int min_run, float max_gain) {
  int fixed = 0, i = 2;
  while (i < n - 3) {
    if (fabsf(x[i]) <= thr) { i++; continue; }
    float sg = x[i] > 0 ? 1.f : -1.f;
    int a = i;
    while (i < n - 3 && x[i] * sg > thr) i++;
    int b = i; /* [a,b) is over the line */
    int L = b - a;
    if (L < min_run) continue;
    float y0 = x[a - 1] * sg, y1 = x[b] * sg;
    float s0 = (x[a - 1] - x[a - 2]) * sg, s1 = (x[b + 1] - x[b]) * sg;
    float g0 = (x[a - 1] - x[a - 3 < 0 ? 0 : a - 3]) * sg * 0.5f;
    float g1 = (x[b + 2] - x[b]) * sg * 0.5f;
    if (g0 > s0) s0 = g0;
    if (g1 < s1) s1 = g1;
    if (s0 < 0) s0 = 0;
    if (s1 > 0) s1 = 0;
    float W = (float)(L + 1);
    float top = thr * max_gain;
    for (int k = 0; k < L; k++) {
      float t = (k + 1) / W, t2 = t * t, t3 = t2 * t;
      float y = (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * W * s0 + (-2 * t3 + 3 * t2) * y1 +
                (t3 - t2) * W * s1;
      float o = x[a + k] * sg;
      if (y > top) y = top;
      if (y > o) x[a + k] = y * sg;
    }
    fixed += L;
  }
  return fixed;
}

/* ----------------------------------------------------------- resampling */

static float sinc_tab[32 * 256 + 2];
static int sinc_ready = 0;

/* Any rate -> any lower-or-equal rate, 32-lobe Blackman-Harris sinc. */
API(resample) int resample(const float *x, int n, double rin, double rout, float *y, int max_out) {
  if (!sinc_ready) {
    for (int i = 0; i <= 32 * 256; i++) {
      double t = i / 256.0, w = 0.5 + 0.5 * t / 32.0; /* window runs 0.5..1 */
      double a = 2 * M_PI * w;
      double win = 0.35875 - 0.48829 * cos(a) + 0.14128 * cos(2 * a) - 0.01168 * cos(3 * a);
      sinc_tab[i] = (float)((t == 0 ? 1.0 : sin(M_PI * t) / (M_PI * t)) * win);
    }
    sinc_tab[32 * 256 + 1] = 0;
    sinc_ready = 1;
  }
  double step = rin / rout, cut = step > 1 ? 0.95 / step : 0.98; /* of input Nyquist */
  int m = (int)floor(n / step);
  if (m > max_out) m = max_out;
  double half = 32.0 / cut;
  for (int k = 0; k < m; k++) {
    double c = k * step;
    int a = (int)ceil(c - half), b = (int)floor(c + half);
    if (a < 0) a = 0;
    if (b > n - 1) b = n - 1;
    float s = 0;
    double u = (a - c) * cut * 256.0, du = cut * 256.0;
    for (int i = a; i <= b; i++, u += du) {
      float v = (float)(u < 0 ? -u : u);
      int j = (int)v;
      if (j >= 32 * 256) continue;
      float f = v - (float)j;
      s += x[i] * (sinc_tab[j] + f * (sinc_tab[j + 1] - sinc_tab[j]));
    }
    y[k] = s * (float)cut;
  }
  return m;
}

/* ------------------------------------------------------------------ FFT */

#define MAXN 16384
static float tw_re[MAXN / 2], tw_im[MAXN / 2];
static int tw_n = 0;

static void fft_c(float *re, float *im, int n, int inv) {
  if (tw_n != n) {
    for (int i = 0; i < n / 2; i++) {
      tw_re[i] = (float)cos(2 * M_PI * i / n);
      tw_im[i] = (float)-sin(2 * M_PI * i / n);
    }
    tw_n = n;
  }
  for (int i = 1, j = 0; i < n; i++) {
    int b = n >> 1;
    for (; j & b; b >>= 1) j ^= b;
    j ^= b;
    if (i < j) {
      float t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (int len = 2; len <= n; len <<= 1) {
    int h = len >> 1, st = n / len;
    for (int i = 0; i < n; i += len) {
      for (int k = 0; k < h; k++) {
        float wr = tw_re[k * st], wi = inv ? -tw_im[k * st] : tw_im[k * st];
        float ar = re[i + k + h], ai = im[i + k + h];
        float br = ar * wr - ai * wi, bi = ar * wi + ai * wr;
        re[i + k + h] = re[i + k] - br;
        im[i + k + h] = im[i + k] - bi;
        re[i + k] += br;
        im[i + k] += bi;
      }
    }
  }
}

/* Two real frames per complex transform: spectra of a and b, bins 0..n/2 */
static void fft_pair(float *re, float *im, int n, float *ar, float *ai, float *br, float *bi) {
  fft_c(re, im, n, 0);
  for (int k = 0; k <= n / 2; k++) {
    int j = (n - k) & (n - 1);
    ar[k] = 0.5f * (re[k] + re[j]);
    ai[k] = 0.5f * (im[k] - im[j]);
    br[k] = 0.5f * (im[k] + im[j]);
    bi[k] = 0.5f * (re[j] - re[k]);
  }
}

static float fr_re[MAXN], fr_im[MAXN], win_tab[MAXN];
static int win_n = 0, win_kind = -1;
static void make_window(int n, int kind) {
  if (win_n == n && win_kind == kind) return;
  for (int i = 0; i < n; i++) {
    double w = 0.5 - 0.5 * cos(2 * M_PI * i / n);
    win_tab[i] = (float)(kind ? sqrt(w) : w);
  }
  win_n = n;
  win_kind = kind;
}

/* k-th smallest of v (destroys order) */
static float kth(float *v, int n, int k) {
  int lo = 0, hi = n - 1;
  while (lo < hi) {
    float p = v[(lo + hi) >> 1];
    int i = lo, j = hi;
    while (i <= j) {
      while (v[i] < p) i++;
      while (v[j] > p) j--;
      if (i <= j) { float t = v[i]; v[i] = v[j]; v[j] = t; i++; j--; }
    }
    if (k <= j) hi = j; else if (k >= i) lo = i; else break;
  }
  return v[k];
}

/* ------------------------------------------------------------ mains hum */

#define HB 1200 /* bins kept of the 16384-point transform (up to 1615 Hz) */
#define HT 700  /* frames looked at */

/*
 * Looks for lines at multiples of 50 or 60 Hz that never go away. A musical
 * note can sit on the same frequency, but its level moves; hum stays put, so a
 * line only counts when its 20% and 50% quantiles over time are close.
 * out[0] = frequency, out[1] = strength, out[2..17] = dB of each harmonic.
 * scratch: HB*HT + HT + 4*HB floats
 */
API(hum_find) void hum_find(const float *x, int n, int sr, float *out, float *s) {
  const int N = 16384;
  memset(out, 0, 18 * sizeof(float));
  if (n < N * 2) return;
  int T = (n - N) / (N / 4) + 1, skip = 1;
  while (T / skip > HT) skip++;
  T /= skip;
  float *P = s, *col = s + HB * HT, *q = col + HT, *med = q + HB, *tmp = med + HB, *std = tmp + HB;
  make_window(N, 0);
  for (int t = 0; t < T; t++) {
    const float *p = x + (size_t)t * skip * (N / 4);
    for (int i = 0; i < N; i++) { fr_re[i] = p[i] * win_tab[i]; fr_im[i] = 0; }
    fft_c(fr_re, fr_im, N, 0);
    for (int k = 0; k < HB; k++) P[(size_t)k * T + t] = fr_re[k] * fr_re[k] + fr_im[k] * fr_im[k];
  }
  for (int k = 0; k < HB; k++) {
    memcpy(col, P + (size_t)k * T, T * sizeof(float));
    q[k] = kth(col, T, T / 5);
    std[k] = q[k] / (kth(col, T, T / 2) + 1e-20f);
  }
  for (int k = 0; k < HB; k++) {
    int a = k - 15 < 0 ? 0 : k - 15, b = k + 15 > HB - 1 ? HB - 1 : k + 15;
    memcpy(tmp, q + a, (b - a + 1) * sizeof(float));
    med[k] = kth(tmp, b - a + 1, (b - a + 1) / 2);
  }
  for (int c = 0; c < 2; c++) {
    float base = c ? 60.f : 50.f;
    for (int d = -15; d <= 15; d++) {
      float f0 = base * (1.f + d * 0.001f), sum = 0, L[16];
      for (int h = 1; h <= 16; h++) {
        int i = (int)(f0 * h * N / sr + 0.5f);
        float m = 0, steady = 0;
        for (int j = i - 1; j <= i + 1; j++) if (j < HB && q[j] > m) { m = q[j]; steady = std[j]; }
        float l = i < HB && steady > 0.5f ? 10.f * log10f(m / (med[i] + 1e-20f) + 1e-9f) : 0;
        L[h - 1] = l;
        float v = l - 8;
        sum += v < 0 ? 0 : v > 20 ? 20 : v;
      }
      sum -= 0.15f * fabsf((float)d); /* prefer the nominal frequency */
      if (sum > out[1]) { out[0] = f0; out[1] = sum; memcpy(out + 2, L, sizeof L); }
    }
  }
}

/*
 * Zero-phase notch (biquad forwards, then backwards). A filter this narrow needs
 * a while to settle, and until then the hum comes through. So the hum of the
 * first second is measured and run through the filter before the sound begins.
 */
API(notch) void notch(float *x, int n, double f, double sr, double bw) {
  double w = 2 * M_PI * f / sr, r = tan(M_PI * bw / sr);
  double g = 1 / (1 + r), c = -2 * cos(w) * g, d = 2 * g - 1;
  int m = n < sr ? n : (int)sr;
  for (int dir = 0; dir < 2; dir++) {
    double x1 = 0, x2 = 0, y1 = 0, y2 = 0, a = 0, b = 0, s = 1e-9;
    for (int k = 0; k < m; k++) {
      double h = 0.5 - 0.5 * cos(2 * M_PI * (k + 0.5) / m), v = h * x[dir ? n - 1 - k : k];
      a += v * cos(w * k); b += v * sin(w * k); s += h;
    }
    a *= 2 / s; b *= 2 / s;
    for (int k = m < sr / 4 ? 0 : -(int)sr; k < n; k++) {
      int i = dir ? n - 1 - k : k;
      double u = k < 0 ? a * cos(w * k) + b * sin(w * k) : x[i], v = g * u + c * x1 + g * x2 - c * y1 - d * y2;
      x2 = x1; x1 = u; y2 = y1; y1 = v;
      if (k >= 0) x[i] = (float)v;
    }
  }
}

/* --------------------------------------------------------------- tuning */

/*
 * How far the recording sits from A=440 tuning, in cents (-50..50).
 * Interpolated spectral peaks vote on a circle. out[0]=cents, out[1]=agreement.
 */
API(tuning) void tuning(const float *x, int n, int sr, float *out) {
  enum { N = 8192, H = 2048 };
  static float d[N / 2 + 1], m[N / 2 + 1];
  float tmp[64];
  out[0] = out[1] = 0;
  if (n < N) return;
  make_window(N, 0);
  int T = (n - N) / H + 1, skip = 1;
  while (T / skip > 1500) skip++;
  double emax = 0;
  for (int t = 0; t < T; t += skip) {
    double e = 0;
    const float *p = x + (size_t)t * H;
    for (int i = 0; i < N; i += 2) e += p[i] * p[i];
    if (e > emax) emax = e;
  }
  int lo = (int)(80.0 * N / sr), hi = (int)(2500.0 * N / sr);
  double sr_ = 0, si_ = 0, tot = 0;
  for (int t = 0; t < T; t += skip) {
    const float *p = x + (size_t)t * H;
    double e = 0;
    for (int i = 0; i < N; i += 2) e += p[i] * p[i];
    if (e <= emax * 1e-4) continue;
    for (int i = 0; i < N; i++) { fr_re[i] = p[i] * win_tab[i]; fr_im[i] = 0; }
    fft_c(fr_re, fr_im, N, 0);
    float top = -200;
    for (int k = lo - 26; k <= hi + 26; k++) {
      m[k] = sqrtf(fr_re[k] * fr_re[k] + fr_im[k] * fr_im[k]);
      d[k] = 20.f * log10f(m[k] + 1e-9f);
      if (k >= lo && k < hi && d[k] > top) top = d[k];
    }
    float mt = 0;
    static int pk[1024];
    int np = 0;
    for (int k = lo; k < hi && np < 1024; k++) {
      if (!(d[k] > d[k - 1] && d[k] >= d[k + 1] && d[k] > top - 35)) continue;
      memcpy(tmp, d + k - 24, 49 * sizeof(float));
      if (d[k] <= kth(tmp, 49, 24) + 12) continue;
      pk[np++] = k;
      if (m[k] > mt) mt = m[k];
    }
    for (int i = 0; i < np; i++) {
      int k = pk[i];
      float a = d[k - 1], b = d[k], c = d[k + 1];
      double q = k + 0.5 * (a - c) / (a - 2 * b + c);
      double s = 12 * log2(q * sr / N / 440.0), w = sqrt(m[k] / mt);
      double ph = 2 * M_PI * (s - floor(s));
      sr_ += w * cos(ph); si_ += w * sin(ph); tot += w;
    }
  }
  if (tot > 0) {
    out[0] = (float)(atan2(si_, sr_) / (2 * M_PI) * 100);
    out[1] = (float)(sqrt(sr_ * sr_ + si_ * si_) / tot);
  }
}

/* ------------------------------------------- noise floor, echo and drums */

#define SN 2048
#define SH 512
#define SB (SN / 2 + 1)
#define NT 2000

/*
 * Noise power per bin: a low quantile of the time-smoothed spectrum over the
 * whole file. out: SB floats, then out[SB]=signal-to-noise estimate in dB,
 * out[SB+1]=share of drum-like energy, out[SB+2]=highest frequency in use (Hz).
 * scratch: SB*NT + NT + 17*SB floats
 */
API(noise_floor) void noise_floor(const float *x, int n, int sr, float quant, float *out, float *s) {
  int T = (n - SN) / SH + 1;
  memset(out, 0, (SB + 3) * sizeof(float));
  if (T < 8) return;
  int skip = 1;
  while (T / skip > NT) skip++;
  int M = T / skip;
  float *P = s, *col = s + (size_t)SB * NT;
  static float ar[SB], ai[SB], br[SB], bi[SB], sm[SB], hist[5][SB];
  make_window(SN, 1);
  memset(P, 0, (size_t)SB * M * sizeof(float));
  /* 5-frame running mean, sampled every `skip` frames */
  if (skip < 5) {
    memset(sm, 0, sizeof sm);
    memset(hist, 0, sizeof hist);
    int c = 0;
    for (int t = 0; t < T; t += 2) {
      const float *p = x + (size_t)t * SH, *q = t + 1 < T ? p + SH : p;
      for (int i = 0; i < SN; i++) { fr_re[i] = p[i] * win_tab[i]; fr_im[i] = q[i] * win_tab[i]; }
      fft_pair(fr_re, fr_im, SN, ar, ai, br, bi);
      for (int z = 0; z < 2 && t + z < T; z++) {
        const float *r = z ? br : ar, *i_ = z ? bi : ai;
        float *h = hist[c % 5];
        c++;
        for (int k = 0; k < SB; k++) {
          float v = r[k] * r[k] + i_[k] * i_[k];
          sm[k] += v - h[k];
          h[k] = v;
        }
        int u = (t + z) / skip;
        if ((t + z) % skip == 0 && u < M) {
          float g = 1.f / (c < 5 ? c : 5);
          for (int k = 0; k < SB; k++) P[(size_t)k * M + u] = sm[k] > 0 ? sm[k] * g : 0;
        }
      }
    }
  } else {
    for (int u = 0; u < M; u++) {
      for (int z = 0; z < 5; z++) {
        int t = u * skip + z;
        if (t >= T) break;
        const float *p = x + (size_t)t * SH;
        for (int i = 0; i < SN; i++) { fr_re[i] = p[i] * win_tab[i]; fr_im[i] = 0; }
        fft_c(fr_re, fr_im, SN, 0);
        for (int k = 0; k < SB; k++)
          P[(size_t)k * M + u] += 0.2f * (fr_re[k] * fr_re[k] + fr_im[k] * fr_im[k]);
      }
    }
  }
  double sig = 0, noi = 0;
  float tot = 0;
  static float mean[SB];
  for (int k = 0; k < SB; k++) {
    float *r = P + (size_t)k * M;
    double a = 0;
    for (int u = 0; u < M; u++) a += r[u];
    a /= M;
    memcpy(col, r, M * sizeof(float));
    float f = kth(col, M, (int)(quant * (M - 1))) * 1.75f;
    out[k] = f;
    mean[k] = (float)a;
    if (k > 2) { sig += a; noi += f < a ? f : a; }
  }
  for (int k = 0; k < SB; k++) tot += mean[k];
  double left = sig - noi;
  out[SB] = (float)(10 * log10((left > 0 ? left : 1e-20) / (noi + 1e-20) + 1e-9));
  /* bandwidth: last bin within 60 dB of the strongest third-octave */
  float mx = 0;
  for (int k = 4; k < SB; k++) if (mean[k] > mx) mx = mean[k];
  int top = 0;
  for (int k = 4; k < SB - 4; k++) {
    float v = 0;
    for (int j = -4; j <= 4; j++) v += mean[k + j];
    if (v / 9 > mx * 1e-6f) top = k;
  }
  out[SB + 2] = (float)top * sr / SN;
}

static float med17(const float *v) {
  float a[17];
  memcpy(a, v, sizeof a);
  return kth(a, 17, 8);
}

/* how much of the energy belongs to vertical (drum-like) structures */
API(drum_share) float drum_share(const float *x, int n, float *s) {
  int T = (n - SN) / SH + 1;
  if (T < 40) return 0;
  /* a few 60-frame excerpts spread over the file are enough */
  int parts = T / 60 < 24 ? T / 60 : 24;
  if (parts < 1) parts = 1;
  float *M = s; /* 60*SB */
  double a = 0, b = 0;
  make_window(SN, 1);
  for (int q = 0; q < parts; q++) {
    int t0 = parts > 1 ? (int)((double)(T - 60) * q / (parts - 1)) : 0;
    int F = T - t0 < 60 ? T - t0 : 60;
    for (int t = 0; t < F; t++) {
      const float *p = x + (size_t)(t0 + t) * SH;
      for (int i = 0; i < SN; i++) { fr_re[i] = p[i] * win_tab[i]; fr_im[i] = 0; }
      fft_c(fr_re, fr_im, SN, 0);
      for (int k = 0; k < SB; k++) M[t * SB + k] = sqrtf(fr_re[k] * fr_re[k] + fr_im[k] * fr_im[k]);
    }
    float c[17];
    for (int t = 8; t < F - 8; t += 2)
      for (int k = 8; k < SB - 8; k += 2) {
        for (int j = 0; j < 17; j++) c[j] = M[(t - 8 + j) * SB + k];
        float h = med17(c), v = med17(M + t * SB + k - 8);
        float e = M[t * SB + k] * M[t * SB + k], w = v * v / (h * h + v * v + 1e-20f);
        a += e * w;
        b += e;
      }
  }
  return b > 0 ? (float)(a / b) : 0;
}

/*
 * One block of cleaning. Combines three gentle gains per time-frequency cell:
 * steady noise (decision-directed Wiener), late echo (what the last 50 ms
 * predict), and - if `drums` > 0 - vertical transients.
 * x: n samples, y: n samples out (overlap-add over the block, normalised).
 * scratch: 3*T*SB + 4*n... see clean_scratch
 */
API(clean_scratch) int clean_scratch(int n) {
  int T = (n + SN) / SH + 2;
  return 4 * T * SB + 2 * (n + 4 * SN) + 8 * SB;
}
API(clean) void clean(const float *x, int n, const float *noise, float n_floor, float e_floor,
                      float rt, float drums, float *y, float *s) {
  int L = n + 2 * SN, T = (L - SN) / SH + 1;
  float *Xr = s, *Xi = Xr + (size_t)T * SB, *P = Xi + (size_t)T * SB, *G = P + (size_t)T * SB;
  float *buf = G + (size_t)T * SB, *acc = buf + L, *prev = acc + L, *t0 = prev + SB, *t1 = t0 + SB;
  memset(buf, 0, L * sizeof(float));
  memcpy(buf + SN, x, n * sizeof(float));
  make_window(SN, 1);
  for (int t = 0; t < T; t += 2) {
    const float *p = buf + (size_t)t * SH, *q = t + 1 < T ? p + SH : p;
    for (int i = 0; i < SN; i++) { fr_re[i] = p[i] * win_tab[i]; fr_im[i] = q[i] * win_tab[i]; }
    size_t a = (size_t)t * SB, b = t + 1 < T ? a + SB : a;
    if (b == a) fft_pair(fr_re, fr_im, SN, Xr + a, Xi + a, t0, t1);
    else fft_pair(fr_re, fr_im, SN, Xr + a, Xi + a, Xr + b, Xi + b);
  }
  size_t all = (size_t)T * SB;
  for (size_t i = 0; i < all; i++) { P[i] = Xr[i] * Xr[i] + Xi[i] * Xi[i]; G[i] = 1.f; }

  if (drums > 0) {
    float c[17];
    for (int t = 0; t < T; t++)
      for (int k = 0; k < SB; k++) {
        for (int j = 0; j < 17; j++) {
          int u = t - 8 + j;
          c[j] = P[(size_t)(u < 0 ? 0 : u >= T ? T - 1 : u) * SB + k];
        }
        float h = med17(c);
        for (int j = 0; j < 17; j++) {
          int u = k - 8 + j;
          c[j] = P[(size_t)t * SB + (u < 0 ? -u : u >= SB ? 2 * (SB - 1) - u : u)];
        }
        float v = med17(c);
        G[(size_t)t * SB + k] = 1.f - drums * v / (h + v + 1e-20f);
      }
    for (size_t i = 0; i < all; i++) P[i] *= G[i] * G[i];
  }

  if (n_floor < 1.f) {
    memset(prev, 0, SB * sizeof(float));
    for (int t = 0; t < T; t++)
      for (int k = 0; k < SB; k++) {
        size_t i = (size_t)t * SB + k;
        float post = P[i] / (noise[k] + 1e-14f), inst = post > 1 ? post - 1 : 0;
        float xi = 0.92f * prev[k] + 0.08f * inst, g = xi / (1 + xi);
        prev[k] = g * g * post;
        if (g < n_floor) g = n_floor;
        G[i] *= g;
        P[i] *= g * g;
      }
  }

  if (e_floor < 1.f) {
    float fps = 22050.f / SH;
    int D = (int)(0.05f * fps + 0.5f);
    if (D < 1) D = 1;
    float dec = powf(10.f, -6.f * D / fps / rt);
    for (int t = T - 1; t >= D; t--) {
      const float *a = P + (size_t)(t - D) * SB, *b = t - D > 0 ? a - SB : a, *c = a + SB;
      const float *p = P + (size_t)t * SB;
      float *g = G + (size_t)t * SB;
      for (int k = 0; k < SB; k++) {
        float late = dec * (a[k] + b[k] + c[k]) / 3.f;
        float v = 1.f - late / (p[k] + 1e-14f);
        t0[k] = sqrtf(v > e_floor * e_floor ? v : e_floor * e_floor);
      }
      for (int k = 0; k < SB; k++) {
        float u = t0[k ? k - 1 : 0], w = t0[k < SB - 1 ? k + 1 : k];
        g[k] *= (u + t0[k] + w) / 3.f;
      }
    }
  }

  memset(acc, 0, L * sizeof(float));
  for (int t = 0; t < T; t += 2) {
    size_t a = (size_t)t * SB, b = a + SB;
    int two = t + 1 < T;
    for (int k = 0; k < SB; k++) {
      float ar = Xr[a + k] * G[a + k], ai = Xi[a + k] * G[a + k];
      float br = two ? Xr[b + k] * G[b + k] : 0, bi = two ? Xi[b + k] * G[b + k] : 0;
      if (k == 0 || k == SB - 1) ai = bi = 0;
      fr_re[k] = ar - bi;
      fr_im[k] = ai + br;
      if (k > 0 && k < SB - 1) { fr_re[SN - k] = ar + bi; fr_im[SN - k] = br - ai; }
    }
    fft_c(fr_re, fr_im, SN, 1);
    float *o = acc + (size_t)t * SH;
    const float g = 1.f / SN / 2.f; /* sqrt-Hann twice at 75% overlap sums to 2 */
    for (int i = 0; i < SN; i++) o[i] += fr_re[i] * win_tab[i] * g;
    if (two) for (int i = 0; i < SN; i++) o[i + SH] += fr_im[i] * win_tab[i] * g;
  }
  memcpy(y, acc + SN, n * sizeof(float));
}

/* -------------------------------------------------------------- attacks */

/*
 * When exactly do sounds start? Rise of energy in 40 bands (90 Hz - 9 kHz,
 * about two per octave-third), every 128 samples (5.8 ms), from a short window.
 * Compared with the loudest neighbour band a moment earlier, so that vibrato
 * and glides do not count as attacks.
 * out: frames x 40, 0..255. Returns the number of frames.
 */
#define AN 1024
#define AH 128
#define AB 40
API(attack_frames) int attack_frames(int n) { return n / AH + 1; }
API(attacks) int attacks(const float *x, int n, int sr, unsigned char *out) {
  static float hist[4][AB + 2], ar[AN / 2 + 1], ai[AN / 2 + 1], br[AN / 2 + 1], bi[AN / 2 + 1];
  static int edge[AB + 1];
  int F = n / AH + 1, fill = 0;
  for (int b = 0; b <= AB; b++) {
    double f = 90.0 * pow(100.0, (double)b / AB);
    int e = (int)(f * AN / sr + 0.5);
    if (b && e <= edge[b - 1]) e = edge[b - 1] + 1;
    edge[b] = e > AN / 2 ? AN / 2 : e;
  }
  memset(hist, 0, sizeof hist);
  make_window(AN, 0);
  /* scale: loudness of the whole file, so that quiet recordings behave alike */
  double e = 0;
  for (int i = 0; i < n; i += 4) e += x[i] * x[i];
  float gain = (float)(1.0 / (sqrt(e * 4 / (n + 1)) * AN * 0.02 + 1e-9));
  for (int t = 0; t < F; t += 2) {
    for (int i = 0; i < AN; i++) {
      int a = t * AH - AN / 2 + i, c = a + AH;
      fr_re[i] = a >= 0 && a < n ? x[a] * win_tab[i] : 0;
      fr_im[i] = c >= 0 && c < n ? x[c] * win_tab[i] : 0;
    }
    fft_pair(fr_re, fr_im, AN, ar, ai, br, bi);
    for (int z = 0; z < 2 && t + z < F; z++) {
      const float *r = z ? br : ar, *m = z ? bi : ai;
      float *now = hist[fill & 3], *old = hist[(fill + 1) & 3]; /* three frames back */
      unsigned char *o = out + (size_t)(t + z) * AB;
      for (int b = 0; b < AB; b++) {
        float s = 0;
        for (int k = edge[b]; k < edge[b + 1]; k++) s += r[k] * r[k] + m[k] * m[k];
        now[b + 1] = logf(1.f + gain * sqrtf(s));
      }
      for (int b = 0; b < AB; b++) {
        float p = old[b + 1];
        if (b && old[b] > p) p = old[b];
        if (b < AB - 1 && old[b + 2] > p) p = old[b + 2];
        float d = (now[b + 1] - p) * 80.f;
        o[b] = d <= 0 ? 0 : d > 255 ? 255 : (unsigned char)d;
      }
      fill++;
    }
  }
  return F;
}
