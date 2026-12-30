"""
효과(에코, 리버브)를 줄인 소리를 만든다. 듣기 전에 convert.py가 부른다.

에코와 리버브는 음을 번지게 하고, 메아리를 새로 친 음으로 잘못 듣게 한다. 그래서 효과를 줄인 소리를 하나 더 만들어 엔진에 함께 들려준다.
원래 소리와 바꿔치기하지는 않는다. 줄이다 보면 진짜 음도 조금 깎이기 때문이다. 어느 쪽을 믿을지는 judge.js가 두 소리를 견줘 정한다.

  에코    일정한 간격으로 되풀이되는 소리. 간격을 찾고(spacing), 그 간격 앞의 소리로 지금 소리를 어림해 뺀다(cancel)
  리버브  늦게 오는 울림. 0.07~0.45초 앞의 소리로 지금 소리를 어림해 뺀다(dereverb)

둘 다 "앞의 소리로 지금 소리를 어림해 빼기"(WPE라는 방법)이고, 얼마나 앞을 보느냐만 다르다.
"""
import numpy as np
import listen

VERSION = 'dry-1'       # 만드는 법을 바꾸면 이 이름도 바꾼다. 전에 들어 둔 것을 다시 쓰지 않게 된다
MARK = f'{listen.EAR}, {VERSION}'
CLEAR = 40              # 간격의 봉우리가 배경보다 이만큼은 높아야 에코로 본다. 효과가 없는 곡에서도 같은 음을 되풀이해 치면 30배까지 나온다
LEFT = 0.5              # 빼 봤을 때 봉우리가 이보다 많이 남으면 에코가 아니라 곡이 같은 음을 다시 치는 것이다 (에코는 0.11~0.47이 남았다)
BIG = 0.1               # 소리의 이만큼도 안 되는 조각에서는 에코를 찾지 않는다
CHUNK = 60              # 리버브는 이만큼(초)씩 끊어서 줄인다
ROOM = 10_000_000       # 한 번에 다룰 숫자의 수. 그래픽 메모리 0.6GB 안에서 돈다


def ripple(y, rate, lo=0.09, hi=1.1):
    """에코가 있으면 스펙트럼에 일정한 간격의 잔물결이 생긴다(켑스트럼의 봉우리) -> 간격(초)마다 배경의 몇 배로 뚜렷한가"""
    n = 1 << int(np.ceil(np.log2(len(y))))
    P, f = np.abs(np.fft.rfft(y * np.hanning(len(y)), n)) ** 2, np.fft.rfftfreq(n, 1 / rate)
    use, L = (f > 150) & (f < 6500), np.log(P + 1e-12 * P.max() + 1e-30)
    w, i, c = max(1, int(40 * n / rate)), np.arange(len(L)), np.concatenate([[0], np.cumsum(L)])
    a, b = np.clip(i - w, 0, len(L)), np.clip(i + w + 1, 0, len(L))
    c = np.fft.irfft((L - (c[b] - c[a]) / (b - a)).clip(-6, 4) * use, n)[int(lo * rate):int(hi * rate) + 1]
    return c / (1.4826 * np.median(np.abs(c)) + 1e-30), lo


def spacing(y, rate, dev):
    """에코의 간격(초)과 에코를 뺀 소리. 에코가 없으면 (None, 그대로)"""
    z, lo = ripple(y, rate)
    top = int(np.argmax(z))
    if z[top] < CLEAR:
        return None, y
    x = cancel(y, rate, top / rate + lo, dev)
    left = ripple(x, rate)[0][max(0, top - int(0.006 * rate)):top + int(0.006 * rate)].max()
    return (top / rate + lo, x) if left < LEFT * z[top] else (None, y)


def predict(Y, lags, rounds=3, smooth=5):
    """Y(주파수 x 칸)에서 lags칸 앞의 소리로 어림할 수 있는 몫을 뺀다. 조용한 때일수록 울림이 잘 드러나므로 무겁게 본다"""
    import torch
    avg, eye, out = torch.nn.functional.avg_pool1d, torch.eye(len(lags), device=Y.device), []
    for part in Y.split(max(1, ROOM // (len(lags) * Y.shape[1]))):        # 주파수끼리는 서로 상관없으므로 나눠서 셈한다
        S = torch.stack([torch.nn.functional.pad(part, (q, 0))[:, :Y.shape[1]] for q in lags], 1)
        X = part
        for _ in range(rounds):
            P = X.abs().pow(2)
            w = 1 / (avg(P[None], smooth, 1, smooth // 2)[0] + 1e-3 * P.mean(1, keepdim=True) + 1e-10)
            Sw = S.conj() * w[:, None]
            A, b = Sw @ S.transpose(1, 2), (Sw @ part[:, :, None])[:, :, 0]
            A = A + eye * (A.diagonal(dim1=1, dim2=2).real.mean(1)[:, None, None] * 1e-3 + 1e-8)
            X = part - (torch.linalg.solve(A, b)[:, None] @ S)[:, 0]
        out.append(X)
    return torch.cat(out)


def spectra(y, n, hop, dev):
    import torch
    w = torch.hann_window(n, device=dev)
    return torch.stft(torch.as_tensor(np.asarray(y, np.float32), device=dev), n, hop, window=w, return_complex=True), lambda X: torch.istft(X, n, hop, window=w, length=len(y)).cpu().numpy()


def cancel(y, rate, gap, dev):
    """간격의 1, 2, 3배 앞의 소리만 본다. 이어지는 음까지 지우지 않게 그 언저리만"""
    Y, back = spectra(y, 2048, 256, dev)
    return back(predict(Y, [int(round(k * gap * rate / 256)) + j for k in (1, 2, 3) for j in (-1, 0, 1)]))


def dereverb(y, rate, dev):
    import torch
    out, step, lead = np.zeros(len(y), np.float32), CHUNK * rate, 2 * rate
    for a in range(0, len(y), step):
        start = max(0, a - lead)
        part = y[start:a + step + 2048]
        if len(part) < 4096:
            out[a:a + step] = part[a - start:][:step]
            continue
        Y, back = spectra(part, 2048, 512, dev)
        got = back(predict(Y, range(6, 38), smooth=3))[a - start:][:step]
        out[a:a + len(got)] = got
    return out


def make(rest, parts, rate=44100, dev='cuda'):
    """rest: 드럼과 베이스를 뺀 소리, parts: 그 안에 든 조각들 {이름: 소리}. 에코와 리버브를 줄인 rest와, 찾은 에코 {조각: 간격(초)}를 돌려준다"""
    x, total, found = np.array(rest, np.float32), max(1e-12, sum(float(np.mean(np.square(p))) for p in parts.values())), {}
    for name, p in parts.items():
        if float(np.mean(np.square(p))) >= BIG * total and len(p) > 10 * rate:
            gap, q = spacing(p, rate, dev)
            if gap:
                found[name] = round(gap, 4)
                n = min(len(x), len(p))
                x[:n] += (q - p)[:n]
    return dereverb(x, rate, dev), found
