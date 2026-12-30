"""
보컬 파트를 다듬는다. 음을 고르고 악기와 세기까지 정한 뒤에 convert.py가 부른다. 노래가 없는 곡에서는 아무것도 하지 않는다.

음을 고르는 판정기는 사람 목소리를 거의 배운 적이 없다. 그래서 부드럽게 시작하는 노래 음을 놓치고, 반주가 같은 음을 내고 있으면 끝을 너무 늦게 잡는다.
이미 고른 음의 높이, 시작, 세기는 손대지 않는다. 통째로 다시 적으면 맞던 음까지 바뀌어 더 나쁘게 들린다. 네 가지만 한다.

  채우기    노래하는데 보컬 음이 하나도 없는 곳. 보컬 조각에서 높이의 흐름을 따라가 음으로 나눈 것 가운데 확실한 것만 넣는다
  자르기    목소리는 다음 음으로 넘어갔는데 늘어져 있는 꼬리
  빼기      목소리에 그 높이가 보이지 않는 음. 다른 조각에서 또렷하면 그 악기로 보낸다
  데려오기   다른 악기로 이름이 잘못 붙은 노래 음

함께 부르는 다른 목소리(화음)는 노래의 가락과 높이가 다르다. 보컬 소리에 그 높이가 보이면 빼지 않는다. 애매한 음은 모두 그대로 둔다.
"""
import math, os
import numpy as np

RATE = 16000
STEP, CELL = 0.01, 0.02     # 높이를 재는 간격과, 소리 그림과 들은 확률의 한 칸(초)
TOP = 7600                  # 소리 그림에서 볼 가장 높은 소리(Hz)
FEWEST = 20                 # 보컬 음이 이보다 적으면 손대지 않는다
SINGS = 0.6                 # 보컬 음이 이만큼은 따라간 높이와 맞아야 노래로 본다. 합창 소리를 내는 신시사이저 같은 것을 거른다
hz = lambda k: 440 * 2 ** ((k - 69) / 12)


# ---------- 노래의 높이 ----------
def echo(y):
    """0.01초마다의 자기상관(주기 0~399칸)과 크기(dB)"""
    n, hop, w = 1024, int(RATE * STEP), np.hanning(2048)
    T = len(y) // hop
    z = np.lib.stride_tricks.sliding_window_view(np.concatenate([np.zeros(n, np.float32), y, np.zeros(2 * n, np.float32)]), 2 * n)
    fade = np.fft.irfft(np.abs(np.fft.rfft(w, 4 * n)) ** 2)[:400]
    A, loud = np.zeros((T, 400), np.float32), np.zeros(T)
    for i in range(0, T, 1000):
        s = z[np.arange(i, min(T, i + 1000)) * hop]
        s = s - s.mean(1, keepdims=True)
        a = np.fft.irfft(np.abs(np.fft.rfft(s * w, 4 * n)) ** 2)[:, :400]
        A[i:i + len(s)] = a / (a[:, :1] + 1e-9) * fade[0] / fade
        loud[i:i + len(s)] = 10 * np.log10((s[:, n // 2:-n // 2] ** 2).mean(1) + 1e-10)
    return A, loud


def pitch(A, loud, low, high):
    """0.01초마다의 높이(건반 번호, 노래가 없으면 nan). 자기상관이 가장 뚜렷하면서 부드럽게 이어지는 길을 고른다"""
    T, K = len(A), np.arange(low, high, .1)
    lag = RATE / hz(K)
    whole, part = lag.astype(int), (lag - lag.astype(int)).astype(np.float32)
    C = A[:, whole] * (1 - part) + A[:, whole + 1] * part
    # 옥타브 아래로 틀리지 않게 높은 쪽을 조금 더 좋아한다. 한 번에 1.2반음까지는 미끄러질 수 있고, 멀리 뛰면 벌점을 준다
    reach, here = 12, np.arange(len(K))
    slide, high_first = .02 * np.abs(np.arange(-reach, reach + 1)), .004 * (85 - K)
    wide, back = np.full(len(K) + 2 * reach, -1e9), np.zeros((T, len(K)), np.int16)
    near, best = np.lib.stride_tricks.sliding_window_view(wide, 2 * reach + 1), C[0] - high_first
    for t in range(1, T):
        wide[reach:-reach] = best
        q = near - slide
        j, top = q.argmax(1), int(best.argmax())
        stay, jump = q[here, j], best[top] - .6
        back[t] = np.where(jump > stay, top, here + j - reach)
        best = C[t] - high_first + np.maximum(stay, jump)
    way, k = np.zeros(T, int), int(best.argmax())
    for t in range(T - 1, -1, -1):
        way[t] = k
        k = int(back[t, k])
    clear = (C[np.arange(T), way] > .6) & (loud > np.percentile(loud, 97) - 32)
    return np.where(clear, K[way], np.nan)


def follow(y):
    """한 번 따라가 부르는 사람의 음역을 안 뒤, 그 안에서 다시 따라간다"""
    A, loud = echo(y)
    for low, high in ((45, 86), (41, 80)):      # 낮은 남자 목소리면 조금 더 낮은 데부터 다시 본다
        f = pitch(A, loud, low, high)
        g = f[~np.isnan(f)]
        if len(g) <= 500 or np.percentile(g, 8) >= 50:
            break
    return (pitch(A, loud, max(low, np.percentile(g, 8) - 6), min(high, np.percentile(g, 97) + 6)) if len(g) > 500 else f), loud


class Voice:
    """보컬 조각 하나에서 알아낸 것"""

    def __init__(self, path, start, ring):
        import soundfile as sf, soxr
        y, rate = sf.read(path, dtype='float32', always_2d=True)
        y = soxr.resample(y.mean(1), rate, RATE) if rate != RATE else y.mean(1)
        self.start, self.ring = start, ring      # Dettato가 이 조각에서 들은 시작과 울림의 확률. 칸 x 88건반
        f, self.loud = follow(y)
        # Dettato가 그 높이를 거의 듣지 못한 곳은 다른 악기가 새어 든 소리로 보고 뺀다
        t = np.minimum(np.arange(len(f)) // 2, len(ring) - 1)
        k = np.clip(np.round(np.nan_to_num(f, nan=60)).astype(int) - 21, 1, 86)
        near = np.max([m[t, k + d] for m in (ring, start) for d in (-1, 0, 1)], 0)
        self.f = np.where(np.convolve(near, np.ones(25) / 25, 'same') > .12, f, np.nan)
        # 소리 그림: 0.02초 칸마다 높이별 크기(dB)
        n, hop = 2048, int(RATE * CELL)
        self.bin = RATE / (4 * n)
        z, w = np.lib.stride_tricks.sliding_window_view(np.concatenate([np.zeros(n // 2, np.float32), y, np.zeros(n, np.float32)]), n), np.hanning(n)
        T, wide = len(y) // hop, int(TOP / self.bin)
        self.P = np.zeros((T, wide), np.float32)
        for i in range(0, T, 1000):
            self.P[i:i + 1000] = 10 * np.log10(np.abs(np.fft.rfft(z[np.arange(i, min(T, i + 1000)) * hop] * w, 4 * n)[:, :wide]) ** 2 + 1e-9)
        self.main = slice(int(90 / self.bin), int(4000 / self.bin))      # 목소리의 배음이 가장 큰 곳
        self.peak = np.percentile(self.P[:, self.main].max(1), 98)

    def sung(self, a, b):
        """a~b초에 부른 높이들"""
        g = self.f[int(a * 100):max(int(a * 100) + 3, int(b * 100))]
        return g[~np.isnan(g)]

    def level(self, a, b, least=3):
        return np.percentile(self.loud[int(a * 100):max(int(a * 100) + least, int(b * 100))], 75)

    def at(self, t, low, high):
        """t칸에서 low~high(Hz)의 가장 큰 소리"""
        return self.P[min(t, len(self.P) - 1), max(0, int(low / self.bin)):int(high / self.bin) + 2].max(initial=-90)

    def seen(self, a, b, k):
        """건반 k의 기음이 소리 그림에 보이는 시간의 비율: 그 순간 가장 큰 배음의 22dB 안이고 옆자리보다 솟아 있다"""
        yes = all_ = 0
        for t in range(int(a / CELL) + 1, max(int(a / CELL) + 2, int(b / CELL))):
            if t >= len(self.P):
                break
            top = self.P[t, self.main].max()
            if top < self.peak - 45:
                continue
            own = max(self.at(t, hz(k + d), hz(k + d + .3)) for d in (-.7, -.4, -.1, .2, .5))
            side = max(np.median(self.P[t, int(hz(k + d) / self.bin):int(hz(k + d + 1) / self.bin) + 2]) for d in (-2.6, 1.6))
            all_ += 1
            yes += own > top - 22 and own > side + 4
        return yes / all_ if all_ else 0.

    def beside(self, a, b, k):
        """함께 부르는 다른 목소리인가: 가락의 배음과 겹치지 않는 제 배음이 둘 넘게 뚜렷하다"""
        tone, yes, all_ = (lambda t, q: self.at(t, q * 2 ** (-.4 / 12), q * 2 ** (.4 / 12))), 0, 0
        for t in range(int(a / CELL) + 2, max(int(a / CELL) + 3, min(int(b / CELL), int(a / CELL) + 20)), 2):
            g = self.f[min(len(self.f) - 1, t * 2)]
            line = [] if np.isnan(g) else [hz(g) * h for h in range(1, 25)]
            top = max([tone(t, hz(k) * h) for h in (1, 2, 3)] + [tone(t, q) for q in line[:3]])
            own = [tone(t, hz(k) * h) - top for h in range(1, 8) if not line or min(abs(math.log2(hz(k) * h / q) * 12) for q in line) > .9]
            all_ += 1
            yes += len(own) >= 2 and sorted(own)[-2] > -20
        return yes / max(1, all_) > .4


# ---------- 높이의 흐름을 음으로 ----------
def odd(others, T, K):
    """앞뒤 4초의 반주에 거의 나오지 않는 음 이름이면 1. 사람은 음과 음 사이를 미끄러지므로, 어중간한 높이는 반주에 어울리는 쪽으로 본다"""
    out = np.zeros((T, len(K)))
    if len(others):
        t, name, weight = others[:, 0], others[:, 2].astype(int) % 12, np.minimum(1, others[:, 1] - others[:, 0])
        for s in range(0, T, 50):
            m = np.abs(t - s * STEP) < 4
            if m.sum() > 12:
                h = np.bincount(name[m], weight[m], 12)
                out[s:s + 50] = (h / h.sum())[K % 12] < .035
    return out


def melody(v, others):
    """부른 음 [[시작, 끝(초), 건반], ...]. 떨림과 미끄러짐은 한 음으로 본다"""
    f, T, K = v.f, len(v.f), np.arange(40, 87)
    voiced, change, least = ~np.isnan(f), 5.5, .13
    # 반음 자리마다 상태를 두고(0은 노래 없음) 가장 그럴듯한 길을 찾는다
    cost = np.zeros((T, len(K) + 1))
    cost[:, 0] = np.where(voiced, 1.2, 0.)
    cost[:, 1:] = np.where(voiced[:, None], np.minimum(((np.nan_to_num(f)[:, None] - K) / .7) ** 2, 9) * .25, 1.) + .35 * odd(others, T, K)
    here, best, back = np.arange(len(K) + 1), cost[0].copy(), np.zeros(cost.shape, np.int16)
    for t in range(1, T):
        j = int(best.argmin())
        move = best[j] + change
        stay = best <= move
        back[t] = np.where(stay, here, j)
        best = np.where(stay, best, move) + cost[t]
    way, k = np.zeros(T, int), int(best.argmin())
    for t in range(T - 1, -1, -1):
        way[t] = k
        k = int(back[t, k])
    # 같은 높이라도 소리가 6dB 넘게 패였다 돌아오거나 Dettato가 새로 시작했다고 들었으면 다시 부른 것이다
    out, t = [], 0
    while t < T:
        if not way[t]:
            t += 1
            continue
        a = t
        while t < T and way[t] == way[a]:
            t += 1
        c, cut = int(K[way[a] - 1]) - 21, {a}
        s = np.convolve(v.loud[a:t], np.ones(3) / 3, 'same') if t - a > 3 else v.loud[a:t]
        for q in range(8, t - a - 8):
            if min(s[q - 8:q].max(), s[q + 1:q + 9].max()) - s[q] > 6 and s[q] == s[max(0, q - 5):q + 6].min():
                cut.add(a + q)
        near = v.start[:, max(0, c - 1):c + 2].max(1)
        for q in range(a // 2 + 4, min(t // 2 - 3, len(near) - 1)):
            if near[q] >= .45 and near[q] == near[q - 1:q + 2].max() and all(abs(q * 2 - z) > 8 for z in cut):
                cut.add(q * 2)
        cut = sorted(cut)
        out += [[x * STEP, y * STEP, c + 21] for x, y in zip(cut, cut[1:] + [t]) if voiced[x:y].sum() >= 4]
    if not out:
        return []
    # 짧은 미끄러짐은 옆 음에 붙인다
    N = [out[0]]
    for a, b, k in out[1:]:
        l = N[-1]
        close = a - l[1] < .03 and abs(k - l[2]) <= 3
        if close and l[1] - l[0] < least + .01:
            N[-1] = [l[0], b, k]
        elif close and b - a < least + .01:
            l[1] = b
        else:
            N.append([a, b, k])
    N = [n for n in N if n[1] - n[0] >= least]
    for l, n in zip(N, N[1:]):
        if 0 < n[0] - l[1] < .07:
            l[1] = n[0]
    # 잠깐 한두 반음 벗어났다 돌아오는 것은 떨림이다
    i = 1
    while i < len(N) - 1:
        p, m, q = N[i - 1:i + 2]
        if m[1] - m[0] < .19 and abs(m[2] - p[2]) in (1, 2) and q[2] == p[2] and m[0] - p[1] < .04 and q[0] - m[1] < .04:
            N[i - 1:i + 2] = [[p[0], q[1], p[2]]]
            i = max(1, i - 1)
        else:
            i += 1
    return N


# ---------- 다듬기 ----------
def shares(folder, names, notes):
    """그 음의 배음이 조각마다 얼마나 들어 있나. 음 x 조각, 더하면 1. group.py의 harmonics와 같은 방법으로, 물어본 음만 잰다"""
    import soundfile as sf
    out = np.zeros((len(notes), len(names)))
    for j, s in enumerate(names):
        y, rate = sf.read(os.path.join(folder, s + '.flac'), dtype='float32', always_2d=True)
        y = np.concatenate([np.zeros(2048, np.float32), y.mean(1), np.zeros(2 * 8192, np.float32)])
        hop, last = int(rate * CELL), math.ceil((len(y) - 2048 - 2 * 8192) / rate / CELL)
        for i, (a, b, key) in enumerate(notes):
            t0, n = int(round(a / CELL)), 8192 if key - 21 < 28 else 4096
            t1 = max(t0 + 1, min(t0 + 12, math.ceil(b / CELL) + 1))
            at = 2048 - n // 4 + np.arange(t0, min(t1, last)) * hop
            if not len(at):
                continue
            w = np.hanning(n)
            P = np.abs(np.fft.rfft(np.stack([y[q:q + n] for q in at]) * w / w.sum())) ** 2
            f0 = hz(key)
            out[i, j] = sum((P[:, math.floor(f0 * h * 2 ** (-.4 / 12) * n / rate):math.ceil(f0 * h * 2 ** (.4 / 12) * n / rate) + 1].max(1) * h ** -.5).mean() for h in range(1, 7) if f0 * h <= 9000)
    return out / np.maximum(out.sum(1, keepdims=True), 1e-15)


def mend(notes, work):
    """
    notes: [[시작, 끝(초), 건반, 세기, 조각 이름], ...]
    -> { drop: 뺄 음의 번호들, stem: 번호 -> 새 조각 이름, end: 번호 -> 새 끝, add: [[시작, 끝, 건반, 세기], ...] }. 손댈 것이 없으면 None
    """
    import group
    label = [n[4] for n in notes]
    mine = [i for i, l in enumerate(label) if l == 'vocals']
    heard = group.heard(os.path.join(work, '들은것.bin'))
    names = [s for s in heard if s not in ('mix', 'nodrum', 'rest')]
    if len(mine) < FEWEST or 'vocals' not in names:
        return None
    N, folder, us = np.array([n[:3] for n in notes], float), os.path.join(work, '조각'), names.index('vocals')
    v = Voice(os.path.join(folder, 'vocals.flac'), *(m / 65535 for m in heard['vocals']))
    fits = lambda n, far, much: (lambda g: len(g) >= 3 and (np.abs(g - n[2]) < far).mean() > much)(v.sung(n[0], n[1]))
    ours = [i for i in mine if fits(N[i], 1.05, .35)]
    if len(ours) < SINGS * len(mine):
        return None
    home = lambda l: names.index(l) if l in names else names.index('other') if 'other' in names else None      # 그 악기가 들어 있는 조각. 빠른 방식에서는 대부분 나머지(other)다
    start = lambda n: np.array([heard[s][0][max(0, int(round(n[0] / CELL)) - 2):int(round(n[0] / CELL)) + 3, int(n[2]) - 21].max(initial=0) / 65535 for s in names])

    # 노래에 맞지 않는 음: 다른 목소리면 그대로, 다른 악기면 보내고, 배음이나 헛음이면 뺀다. 애매하면 그대로
    keep, drop, stem = list(ours), [], {}
    doubt = [i for i in mine if i not in set(ours)]
    P = {i: start(N[i]) for i in doubt}
    alone = [i for i in doubt if not (v.seen(*N[i]) > .35 or (v.beside(*N[i]) and P[i][us] > .3))]
    rooms = sorted({home(l) for l in label if l != 'vocals'} - {None, us})
    for i, q in zip(alone, shares(folder, names, N[alone]) if alone else []):
        p, g = P[i], v.sung(*N[i][:2])
        s = max(rooms, key=lambda r: p[r] + q[r]) if rooms else us
        if s != us and ((p[s] > .5 and p[s] > 1.5 * p[us]) or (q[s] > .6 and p[s] > .3)):
            stem[i] = names[s] if names[s] != 'other' else neighbour(notes, i)
        elif p[us] < .6 and len(g) >= 3 and min(abs(abs(np.median(g) - N[i][2]) - d) for d in (12, 19, 24)) < .8:
            drop.append(i)
        elif p[us] < .3 and len(g) < 3:
            drop.append(i)
    keep = [i for i in mine if i not in stem and i not in set(drop)]
    # 다른 악기로 이름이 잘못 붙은 노래 음
    lost = [i for i, l in enumerate(label) if l != 'vocals' and home(l) is not None and fits(N[i], .8, .5)]
    lost = [i for i in lost if (lambda p: p[us] > .4 and p[home(label[i])] < .3)(start(N[i]))]
    lost = [i for i, q in zip(lost, shares(folder, names, N[lost]) if lost else []) if q[us] > .7]
    stem.update({i: 'vocals' for i in lost})
    keep += lost

    # 늘어진 꼬리
    end = {}
    for i in keep:
        a, b, k = N[i]
        last = a
        for t in range(int(a / CELL), int(b / CELL) + 1):
            g = v.f[t * 2:t * 2 + 4]
            g = g[~np.isnan(g)]
            if (len(g) and np.abs(g - k).min() < 1.05) or v.seen(t * CELL - .01, t * CELL + .05, k) > .5:
                last = t * CELL + .04
            elif t * CELL - last > .22:      # 한 번 끊기면 끝난 것이다. 나중에 같은 자리에 다른 음의 배음이 와도 이어진 것으로 보지 않는다
                break
        if b - last > .15 and last - a > .06:
            end[i] = round(float(last), 3)

    # 빈 곳: 부르기 시작할 때 울리는 보컬 음도, 바로 옆에서 시작하는 음도 없고, 높이가 안정되고 충분히 크고 Dettato도 들은 음만
    S = np.array(sorted([N[i][0], end.get(i, N[i][1]), notes[i][3]] for i in keep))
    add = []
    for a, b, k in melody(v, N[[i for i, l in enumerate(label) if l != 'vocals']]):
        if ((S[:, 0] < a + .03) & (S[:, 1] > a + .03)).any() or (np.abs(S[:, 0] - a) < .09).any():
            continue
        b = min([b] + [S[S[:, 0] > a, 0].min() - .01] if (S[:, 0] > a).any() else [b])
        if b - a < .15:
            continue
        g, t = v.sung(a + .03, b), int(a / CELL)
        near = [v.level(x, y) for x, y, _ in S if abs(x - a) < 3]
        hear = {c: v.start[max(0, t - 3):t + 6, c - 21].max() + v.ring[t + 2:max(t + 3, int(b / CELL)), c - 21].mean() for c in (k - 1, k, k + 1)}
        c = max(hear, key=hear.get)
        if len(g) >= 3 and hear[c] > hear[k] + .25 and abs(np.median(g) - c) < 1.2:      # 높이는 엔진이 뚜렷이 들은 쪽을 따른다
            k = c
        if len(g) < 8 or (np.abs(g - k) < .9).mean() < .6 or hear[k] < .45 or (near and v.level(a, b, 1) < np.median(near) - 9) or v.seen(a, b, k) < .6:
            continue
        around = S[np.abs(S[:, 0] - a) < 2.5, 2]
        add.append([round(a, 3), round(b, 3), int(k), int(np.median(around if len(around) else S[:, 2]))])
    return {'drop': drop, 'stem': stem, 'end': end, 'add': add}


def neighbour(notes, i):
    """가까운 때에 비슷한 높이를 치는 다른 악기. 빠른 방식에서는 조각만 보고 어느 악기인지 알 수 없다"""
    a, _, k = notes[i][:3]
    vote = {}
    for n in notes:
        if n[4] not in ('vocals', 'bass') and abs(n[0] - a) < 4:
            vote[n[4]] = vote.get(n[4], 0) + math.exp(-abs(n[0] - a) - ((n[2] - k) / 7) ** 2 / 2)
    return max(vote, key=vote.get) if vote else 'keys'
