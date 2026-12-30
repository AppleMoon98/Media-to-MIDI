"""
드럼을 한 번 더 듣고, MuScriptor가 적은 것과 견줘 고른다. 드럼을 적은 뒤에 convert.py가 부른다.

  MuScriptor      드럼 조각만 듣고 적는다. 심벌의 종류를 잘 가르지만, 하이햇을 빠뜨리거나 지어낼 때가 있고 세기를 모른다
  dettato-drums   원곡과 드럼 조각을 듣고, 0.02초마다 타악기 61가지를 막 쳤을 확률과 그 세기를 매긴다. 하이햇을 잘 듣지만 라이드 심벌을 하이햇으로 보곤 한다

그래서 MuScriptor가 적은 것은 dettato-drums도 어느 만큼 들었을 때만 남기고, 빠뜨린 것은 dettato-drums가 또렷이 들었을 때만 더한다.
버리려던 타격도, 그 순간 다른 타격이 없고 드럼 조각의 소리가 뚜렷이 커졌으면 되살린다(CLEAR). 실제로 난 소리를 비워 두지 않기 위해서다.
세기는 dettato-drums가 매긴 것에, 드럼 조각에서 그 타악기의 대역이 실제로 얼마나 큰지를 조금 섞어 정한다. 이 모델은 높은 소리(7.8~20kHz)까지 보므로, 22kHz로 녹음된 파일처럼 높은 소리가 없는 곡에는 쓰지 않는다.
작은 모델이라 프로세서로 한다. 4분 노래에 30초쯤 걸린다.

MuScriptor는 로그인해서 받아야 하는 큰 모델이라 없어도 된다. 그때는 dettato-drums가 들은 것만으로 적는다. 실제 연주 23곡(MDB Drums)에서
둘을 함께 쓰면 84점, dettato-drums만 쓰면 79점(채점할 곡을 빼고 문턱을 정한 값), MuScriptor만 써도 79점이다.
"""
import hashlib, json, os
import numpy as np

VERSION = 'kit-1'       # 아래의 규칙이나 모델을 바꾸면 이 이름도 바꾼다. 전에 골라 둔 것을 다시 쓰지 않게 된다
LATE = 0.012            # MuScriptor는 이만큼(초) 늦게 적는다. merge.js의 DRUM.late와 같아야 한다
NEAR = 0.045            # 두 모델이 이 시간(초) 안에 같은 종류를 적었으면 같은 타격으로 본다
FAINT = 0.08            # 이보다 낮은 확률의 봉우리는 보지 않는다
HIGH = -55              # 12~16kHz의 소리가 전체보다 이만큼(dB) 넘게 작으면 높은 소리가 없는 곡이다 (22kHz 파일은 -62 아래, 128kbps 파일은 -45 위였다)
FPS, FIRST, KEYS = 50, 27, 61
KIND = {35: '킥', 36: '킥', 37: '스네어', 38: '스네어', 39: '스네어', 40: '스네어', 42: '하이햇', 44: '하이햇', 46: '하이햇', 41: '탐', 43: '탐', 45: '탐', 47: '탐', 48: '탐', 50: '탐',
        49: '심벌', 51: '심벌', 52: '심벌', 53: '심벌', 55: '심벌', 57: '심벌', 59: '심벌'}      # 나머지 건반은 '그 밖'
# 종류마다 dettato-drums의 확률이 이만큼은 있어야 한다: (MuScriptor도 적었을 때, MuScriptor가 적지 않았을 때). 실제 연주 23곡(MDB Drums)으로 정했다
PASS = {'킥': (.1, .9), '스네어': (.05, .5), '하이햇': (.5, .8), '심벌': (.05, .6), '탐': (.05, .5), '그 밖': (0, .8)}
ALONE = {'킥': .6, '스네어': .25, '하이햇': .6, '심벌': .15, '탐': .2, '그 밖': .8}      # MuScriptor가 없을 때의 문턱. 같은 23곡으로 정했다
BAND = {'킥': (30, 130), '스네어': (150, 5000), '하이햇': (6000, 15000), '심벌': (4000, 15000), '탐': (60, 500), '그 밖': (200, 15000)}      # 종류마다 크기를 잴 대역(Hz)
CLEAR = 4, 7            # 되살리려면 소리가 이만큼(dB)은 커져야 하고, 그 종류의 다른 타격들보다 이만큼 넘게 덜 커지지 않아야 한다
CURVE, SHARE = 60, .25  # 모델이 매긴 세기(0~1)를 크기(dB)로 바꾸는 기울기, 잰 크기를 섞는 정도. 정답 세기를 아는 시험곡 12곡으로 정했다


def bright(y, rate=44100, n=8192):
    """높은 소리가 들어 있는가"""
    P, w = np.zeros(n // 2 + 1), np.hanning(n)
    for i in range(0, len(y) - n, max(n, len(y) // 600)):
        P += np.abs(np.fft.rfft(y[i:i + n] * w)) ** 2
    f = np.fft.rfftfreq(n, 1 / rate)
    return 10 * np.log10(P[(f >= 12000) & (f < 16000)].sum() / max(P.sum(), 1e-12) + 1e-12) > HIGH


def listen(sounds, models):
    """소리마다 듣고 평균 낸다 -> 막 쳤을 확률, 세기 (칸 x 61건반, 1초에 50칸)"""
    import torch
    from dettato.drums.features import features
    from dettato.drums.model import DrumNet
    from safetensors.torch import load_file
    folder = os.path.join(models, 'dettato-drums')
    with open(os.path.join(folder, 'config.json'), encoding='utf-8') as f:
        net = DrumNet(json.load(f)['drum_kit'])
    part = 'drum_kit.'              # 파일에는 오케스트라용 모델도 들어 있지만 쓰지 않는다
    net.load_state_dict({k[len(part):]: v for k, v in load_file(os.path.join(folder, 'model.safetensors')).items() if k.startswith(part)})
    net.eval()
    got = []
    with torch.no_grad():
        for y in sounds:
            x = features(y).astype(np.float32)
            hit, force = net(torch.from_numpy(x[None, :len(x) // 2 * 2, :160]))
            got.append((torch.sigmoid(hit[0]).numpy(), torch.sigmoid(force[0]).numpy()))
    n = min(len(p) for p, _ in got)
    return [sum(g[i][:n] for g in got) / len(got) for i in (0, 1)]


def peaks(p, least, gap=3):
    """확률의 봉우리들 -> [(칸, 이웃 칸과 견줘 어림한 시각(초))]"""
    a, b, out = np.r_[p[:1], p[:-1]], np.r_[p[1:], p[-1:]], []
    for t in np.nonzero((p >= least) & (p >= a) & (p >= b))[0]:
        if not out or t - out[-1][0] >= gap:
            d = 2 * (p[t] - min(a[t], b[t]))
            out.append((int(t), float(t + (np.clip((b[t] - a[t]) / d, -.5, .5) if d > 1e-4 else 0)) / FPS))
    return out


def size(y, t, band, rate=44100, n=3528):
    """t초부터 0.08초 동안 그 대역의 크기(dB)"""
    a = max(0, int((t - .005) * rate))
    z = np.zeros(n)
    z[:len(y[a:a + n])] = y[a:a + n]
    f = np.fft.rfftfreq(n, 1 / rate)
    return 10 * np.log10((np.abs(np.fft.rfft(z * np.hanning(n))) ** 2)[(f >= band[0]) & (f < band[1])].sum() + 1e-6)


def rise(y, t, band, rate=44100, step=220, n=1024):
    """t초에 그 대역의 소리가 갑자기 얼마나 커지나(dB). 0.08~0.02초 앞과 0.015초 앞~0.04초 뒤를 견준다"""
    a = int(round(t * rate / step)) * step - 16 * step - n // 2
    if a < 0 or a + 25 * step + n > len(y):
        return 0.
    f = np.fft.rfftfreq(n, 1 / rate)
    P = np.abs(np.fft.rfft(np.stack([y[a + i * step:a + i * step + n] for i in range(25)]) * np.hanning(n))) ** 2
    E = 10 * np.log10(P[:, (f >= band[0]) & (f < band[1])].sum(1) + 1e-6)
    return float(E[13:].max() - np.median(E[:12]))


def decide(hits, P, V, y):
    """hits: MuScriptor가 적은 [[초, 건반], ...] (그 모델이 없으면 None), y: 드럼 조각 -> 합친 [[초, 건반, 크기(dB)], ...]"""
    lanes = {kind: np.array([k for k in range(KEYS) if KIND.get(k + FIRST, '그 밖') == kind]) for kind in PASS}
    old, out, lost = {kind: [] for kind in PASS}, [], []
    for t, key in sorted(hits or []):
        l = old[KIND.get(key, '그 밖')]
        if not l or t - LATE - l[-1][0] >= .03:
            l.append((t - LATE, key))
    said = lambda kind, t: any(abs(u - t) <= NEAR for u, _ in old[kind])

    def put(kind, t, f, key=None):
        """t초의 타격을 적는다. f는 모델의 칸. 건반을 모르면 그 종류에서 가장 그럴듯한 것으로"""
        best = lanes[kind][P[f, lanes[kind]].argmax()]
        force = (1 - SHARE) * CURVE * np.log10(max(.02, V[max(0, f - 1):f + 2, best].max())) + SHARE * size(y, t, BAND[kind])
        out.append([round(max(0., t), 4), int(key or best + FIRST), round(float(force), 1), kind])

    for kind, (keep, add) in PASS.items():
        add = ALONE[kind] if hits is None else add
        p = P[:, lanes[kind]].max(1)
        found, used = peaks(p, FAINT), set()
        for t, key in old[kind]:
            near = [(abs(s - t), i) for i, (_, s) in enumerate(found) if i not in used and abs(s - t) <= NEAR]
            if near:
                i = min(near)[1]
                used.add(i)
                f, t = found[i]
            else:
                f = min(len(p) - 1, max(0, round(t * FPS)))
                f = max(0, f - 2) + int(p[max(0, f - 2):f + 3].argmax())
            put(kind, t, f, key) if p[f] >= keep else lost.append((kind, t, f, key))
        for i, (f, t) in enumerate(found):
            # MuScriptor가 심벌이라고 들은 자리의 하이햇은 라이드 심벌을 잘못 본 것이기 쉽다
            if i not in used and p[f] >= add and not (kind == '하이햇' and said('심벌', t) and not said('하이햇', t)):
                put(kind, t, f)

    usual, times = {}, np.array([h[0] for h in out])
    for kind in {l[0] for l in lost}:
        r = [rise(y, h[0], BAND[kind]) for h in out if h[3] == kind]
        usual[kind] = float(np.median(r)) if len(r) >= 5 else 15
    for kind, t, f, key in lost:
        if (not len(times) or np.abs(times - t).min() > NEAR) and rise(y, t, BAND[kind]) >= max(CLEAR[0], usual[kind] - CLEAR[1]):
            put(kind, t, f, key)
    return sorted(h[:3] for h in out)


def mark(raw):
    if raw is None:
        return VERSION + ' alone'
    with open(raw, 'rb') as f:
        return hashlib.sha1(VERSION.encode() + f.read()).hexdigest()


def done(out, raw):
    """이 드럼으로 이미 골라 두었는가"""
    try:
        with open(out, encoding='utf-8') as f:
            return json.load(f)['mark'] == mark(raw)
    except (OSError, ValueError, KeyError):
        return False


def write(source, part, raw, out, models):
    """source: 원곡, part: 드럼 조각, raw: MuScriptor가 적은 것(드럼.json, 그 모델이 없으면 None). 고른 것을 out에 쓴다. 높은 소리가 없는 곡이면 hits를 비워 두어 raw를 그대로 쓰게 한다"""
    import soundfile as sf
    read = lambda f: sf.read(f, dtype='float32', always_2d=True)[0].mean(1)
    mix = read(source)
    hits = None
    if raw:
        with open(raw, encoding='utf-8') as f:
            hits = json.load(f)
    drums = read(part)
    got = decide(hits, *listen([mix, drums], models), drums) if raw is None or (hits and bright(mix)) else None
    with open(out + '.part', 'w', encoding='utf-8') as f:
        json.dump({'mark': mark(raw), 'hits': got}, f)
    os.replace(out + '.part', out)
