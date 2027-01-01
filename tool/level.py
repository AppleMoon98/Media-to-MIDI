"""
원곡에서 드럼이 나머지 악기보다 얼마나 큰지 잰다. 게임에서도 같은 비율로 나도록 악보의 드럼 음량을 정할 때 쓴다(score.js의 setDrum).

  python tool/level.py              나눈 소리가 남아 있는 곡을 모두 재어 둔다 (이미 잰 것은 건너뛴다)
  python tool/level.py 폴더 ...     고른 곡만 (stems 안의, '조각'이 들어 있는 폴더)

나눈 소리를 귀에 들리는 크기에 가깝게 고른 뒤(K 가중) 곡 전체의 에너지를 견준다. 한 곡에 3초쯤 걸린다.
잰 값은 '조각' 옆의 크기.json에 남긴다: {"drums": 드럼 - 나머지 (dB)}. serve.py가 악보를 만들거나 고칠 때 그 곡의 것을 읽고, 없으면 그때 잰다.
"""
import json, os, sys
SAVED, BLOCK = '크기.json', 1 << 16


def energy(y, rate):
    """K 가중한 에너지. 짧게 잘라 주파수마다의 무게를 곱해 더한다"""
    import numpy as np
    f = np.maximum(np.fft.rfftfreq(BLOCK, 1 / rate), 1e-3)
    w = ((1 + (10 ** .2 - 1) * (f / 1500) ** 2 / (1 + (f / 1500) ** 2)) * f ** 2 / (f ** 2 + 38 ** 2)) ** 2
    total = 0.
    for i in range(0, len(y), BLOCK):
        total += float((np.abs(np.fft.rfft(y[i:i + BLOCK], BLOCK, axis=0)) ** 2 * w[:, None]).sum())
    return total


def read(work):
    """재어 둔 값. 없거나 그 뒤에 다시 나눴으면 None. 재어 둔 뒤에 조각을 지운 것은 괜찮다"""
    file, part = os.path.join(work, SAVED), os.path.join(work, '조각', 'drums.flac')
    try:
        if os.path.exists(part) and os.path.getmtime(file) < os.path.getmtime(part):
            return None
        with open(file, encoding='utf-8') as f:
            return float(json.load(f)['drums'])
    except (OSError, ValueError, KeyError, TypeError):
        return None


def measure(work):
    """나눈 소리에서 재어 적어 두고 그 값을 준다. 드럼 조각이 없으면 None"""
    import numpy as np, soundfile as sf
    parts = os.path.join(work, '조각')
    files = [f for f in os.listdir(parts) if f.endswith('.flac')] if os.path.isdir(parts) else []
    if 'drums.flac' not in files or len(files) < 2:
        return None
    drums, rate = sf.read(os.path.join(parts, 'drums.flac'), dtype='float32', always_2d=True)
    rest = np.zeros_like(drums)
    for f in files:
        if f != 'drums.flac':
            y = sf.read(os.path.join(parts, f), dtype='float32', always_2d=True)[0]
            n = min(len(y), len(rest))
            rest[:n] += y[:n]
    a, b = energy(drums, rate), energy(rest, rate)
    level = round(float(10 * np.log10((a + 1e-9) / (b + 1e-9))), 2)
    path = os.path.join(work, SAVED)
    with open(path + '.part', 'w', encoding='utf-8') as f:
        json.dump({'drums': level}, f)
    os.replace(path + '.part', path)
    return level


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    home = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'stems')
    folders = sys.argv[1:] or sorted(b for b, d, f in os.walk(home) if '조각' in d)
    for work in folders:
        level = read(work)
        if level is None:
            level = measure(work)
        print(json.dumps({'folder': os.path.relpath(work, home), 'drums': level}, ensure_ascii=False), flush=True)
