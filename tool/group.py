"""
찾은 음마다 어느 악기의 음인지, 얼마나 큰지 정한다. 음을 고른 뒤에 convert.py가 부른다.

한 음만 보고 정하면 한 가락이 두 악기로 갈라지기 쉽다. 그래서 세 가지를 함께 본다.
  모델       dettato-grouper가 원곡을 듣고 음마다 매긴 악기 이름의 확률
  조각       나눠 놓은 조각 가운데 어디에서 그 음이 뚜렷한가. 들은 확률(들은것.bin)과 그 높이의 배음이 실제로 얼마나 큰지
  비슷한 음  소리가 비슷한 음끼리는 같은 악기로 모은다. 모델이 음마다 뽑은 특징을 견준다

빠른 방식은 조각이 베이스, 보컬, 나머지뿐이므로 나머지 안에서의 갈래는 모델이 정한다.

크기는 그 음의 배음이 모든 조각에서 얼마나 큰지를 더한 값이다. 치는 악기는 막 쳤을 때, 켜거나 불거나 부르는 악기는 다 커졌을 때로 잰다. merge.js가 이것으로 세기를 매긴다.

확인 화면(page.html)에서 음을 짚어 악기를 바꾸면 비슷한 음을 찾아 준다. 거기에 쓸 자료(소리결)도 여기서 만든다.
"""
import base64, hashlib, json, math, os, subprocess, zlib
import numpy as np

KINDS = ['bass', 'vocals', 'piano', 'ac_guitar', 'e_guitar', 'wind', 'pitched_perc', 'keys', 'sitar', 'sfx', 'strings']      # midi.js의 조각 이름
NAMES = {      # 모델이 아는 악기 73가지 -> 조각 이름. 적지 않은 것(오르간, 신시사이저 등)은 keys
    'bass': 'double_bass electric_bass synth_bass', 'vocals': 'voice synth_voice', 'piano': 'piano', 'ac_guitar': 'acoustic_guitar banjo shamisen koto', 'e_guitar': 'electric_guitar', 'sitar': 'sitar',
    'strings': 'violin viola cello string_ensemble synth_strings harp',
    'wind': 'trumpet trombone tuba french_horn brass_section synth_brass soprano_sax alto_sax tenor_sax baritone_sax oboe english_horn bassoon clarinet bagpipe shanai piccolo flute recorder pan_flute blown_bottle shakuhachi whistle ocarina harmonica',
    'pitched_perc': 'celesta glockenspiel music_box vibraphone marimba xylophone tubular_bells dulcimer kalimba tinkle_bell steel_drums timpani agogo woodblock',
    'sfx': 'synth_fx sound_effect reverse_cymbal orchestra_hit taiko melodic_tom synth_drum',
}
MODEL = 0.35            # 모델과 조각 가운데 모델을 믿는 정도
ALIKE = 8.0             # 비슷한 음들의 뜻을 그 음 자신의 근거보다 몇 배 무겁게 볼지
SHARP = 20.0            # 얼마나 비슷해야 비슷한 음으로 칠지. 크면 아주 비슷한 음만 본다
ROUNDS = 2              # 비슷한 음끼리 되풀이해 맞춰 보는 횟수
FEW = 0.01              # 전체 음의 이만큼도 안 되는 악기는 두지 않는다. 음 몇 개짜리 트랙이 생기지 않게 다른 악기로 보낸다
VERSION = 'group-3'     # 위의 규칙이나 모델을 바꾸면 이 이름도 바꾼다. 전에 정해 둔 것을 다시 쓰지 않게 된다
HELD = ('strings', 'wind', 'vocals')      # 소리를 내는 동안 크기가 이어지는 악기(judge.js의 HELD와 같다). 천천히 커지므로 처음 0.24초만 재면 가락이 5~10dB 작게 재진다
LONG = 60               # 그래서 이 악기들의 크기는 음이 이어지는 동안(이만큼의 칸, 1.2초까지)에서 다 커졌을 때로 잰다
SOLO = ('strings', 'wind')      # 가려진 가락을 찾아볼 조각. 보컬은 voice.py가 따로 다듬는다
HIDE = {                # 가려진 음(beneath)으로 볼 조건. 크기는 dB, 시간은 초
    'ring': .5, 'peak': .8, 'long': .12,      # 그 조각에서 울림이 ring을 넘은 동안을 한 토막으로 보고, 가장 뚜렷한 때는 peak, 길이는 long을 넘어야 한다
    'quiet': .35, 'jump': 8,                  # 바로 전에는 울림이 quiet 아래였고, 크기는 jump 넘게 뛰었어야 한다
    'share': 0, 'start': .25, 'sure': 20,     # 다른 조각을 모두 더한 것보다 share 넘게 크고, 시작이 start만큼 들렸거나 아예 sure 넘게 커야 한다
    'apart': .12, 'again': .3,                # 이미 적힌 같은 음의 시작에서 apart 넘게 떨어져야 한다. 같은 악기로 적힌 음에 가렸으면 again 넘게
}
HOP, RATE = 0.02, 44100


def ffmpeg(*args, data=None):
    r = subprocess.run(['ffmpeg', '-v', 'error', *args, '-f', 'f32le', '-'], input=data, capture_output=True)
    if r.returncode:
        raise RuntimeError(r.stderr.decode(errors='replace')[:300])
    return np.frombuffer(r.stdout, np.float32).copy()


def ask_model(notes, source, models, dev, tell, left=None):
    """
    원곡과 음 -> 음마다 악기 73가지의 확률, 음마다의 특징(길이 1인 벡터), 악기 이름들.
    left(버린 음)를 주면 그것까지 함께 물은 (확률, 특징)을 하나 더 붙인다. 이 모델은 둘레의 음도 보고 답하므로, 섞어 물으면 고른 음의 답까지 달라진다. 그래서 따로 묻는다
    """
    import torch, listen
    from dettato.grouper import Grouper, core, retune
    ear, model = listen.load(models, dev), Grouper.from_pretrained(dev)
    if dev == 'cuda':
        model.batch = 2         # 원래는 24초짜리 창 8개를 한꺼번에 봐서 그래픽 메모리를 3GB 쓴다. 게임을 켜 둔 채로 하면 자리가 모자라 게임이 멈칫한다. 2개씩 보면 1.2GB면 되고 0.5초 더 걸린다. 악기는 18,073음 가운데 4음만 달라졌다
    y = ffmpeg('-i', source, '-ac', '1', '-ar', str(core.SR))
    rate = core.SR / round(core.SR / retune.ratio(y)[3])      # 기준음(A=440)에서 벗어난 곡은 그만큼 빠르기를 바꿔 맞춘 소리로 듣는다
    if rate != 1:
        y = ffmpeg('-f', 'f32le', '-ar', str(core.SR), '-ac', '1', '-i', '-', '-ar', str(round(core.SR / rate)), data=y.tobytes())
    steps = [0, len(range(0, len(y) + 64000, 64000))]

    def tick():
        steps[0] += 1
        tell(min(steps), steps[1])

    ear.tick = tick
    with torch.no_grad():
        run, asked, got = ear.run(y, hop_frac=0.5, batch=1, taps=('hidden', 'stem'), buf_device='cpu'), [], []
        for l in [notes] if left is None else [notes, np.concatenate([notes, left])]:
            order = np.lexsort((l[:, 2], l[:, 0]))
            n = l[order].copy()
            n[:, :2] /= rate
            asked.append((order, model.features_from_run(*run, n, ear)))
        del run                 # 5분 노래에 2GB쯤 되므로 다 뽑았으면 바로 놓아준다
        torch.cuda.empty_cache()      # 듣느라 잡아 둔 그래픽 메모리도 돌려준다
        for order, feats in asked:
            p = model.predict(core._Song(y, *feats))
            probs, alike = np.zeros_like(p['probs']), np.zeros_like(p['emb'])
            probs[order], alike[order] = p['probs'], p['emb']
            got.append((probs, alike))
    return (*got[0], core.INSTRUMENTS, *got[1:])


def harmonics(path, dev):
    """소리 -> 칸(0.02초) x 88건반의 배음 1~6번의 세기. 낮은 음은 긴 창으로, 높은 음은 짧은 창으로 본다"""
    import soundfile as sf, torch
    y = torch.from_numpy(sf.read(path, dtype='float32', always_2d=True)[0].mean(1)).to(dev)
    T, hop, f0 = math.ceil(len(y) / RATE / HOP), int(RATE * HOP), 440 * 2 ** ((np.arange(88) + 21 - 69) / 12)
    out = torch.zeros(T, 88, device=dev)
    for n, keys in ((8192, range(0, 28)), (4096, range(28, 88))):
        w = torch.hann_window(n, periodic=False, device=dev)
        frames = torch.nn.functional.pad(y, (n // 4, n)).unfold(0, n, hop)[:T]
        rows = [(k, h, math.floor(f0[k] * h * 2 ** (-.4 / 12) * n / RATE), math.ceil(f0[k] * h * 2 ** (.4 / 12) * n / RATE)) for k in keys for h in range(1, 7) if f0[k] * h <= 9000]
        wide = max(b - a for _, _, a, b in rows) + 1
        at = torch.tensor([[min(a + i, b) for i in range(wide)] for _, _, a, b in rows], device=dev)
        key, gain = torch.tensor([k for k, *_ in rows], device=dev), torch.tensor([h ** -.5 for _, h, *_ in rows], device=dev)
        for i in range(0, len(frames), 256):
            P = torch.fft.rfft(frames[i:i + 256] * w / w.sum()).abs() ** 2
            out[i:i + len(P)].index_add_(1, key, P[:, at].amax(-1) * gain)
    return out.cpu().numpy()


def heard(path):
    """listen.py가 쓴 파일 -> {소리 이름: (시작, 울림) 칸 x 88}"""
    with open(path, 'rb') as f:
        head, a, at, out = json.loads(f.readline()), np.frombuffer(zlib.decompress(f.read()), '<u2'), 0, {}
    for name, T in head['sounds']:
        out[name] = [a[at + z * T * 88:at + (z + 1) * T * 88].reshape(T, 88) for z in (0, 1)]
        at += 3 * T * 88
    return out


def powers(work, dev, keep={}):
    """조각마다의 배음의 세기 {조각 이름: 칸 x 88}. 한 곡에서 두 번 쓰므로 마지막 것을 갖고 있는다"""
    if keep.get('work') != work:
        folder = os.path.join(work, '조각')
        E = {f[:-5]: harmonics(os.path.join(folder, f), dev) for f in sorted(os.listdir(folder)) if f.endswith('.flac') and f != 'drums.flac'}
        T = min(map(len, E.values()))
        keep.update(work=work, E={s: e[:T] for s, e in E.items()})
    return keep['E']


def ask_parts(notes, work, dev):
    """조각마다 그 음이 얼마나 뚜렷한가 -> {조각 이름: 음마다 0~1}, 음마다의 크기(dB): 막 쳤을 때와 다 커졌을 때"""
    maps, parts = heard(os.path.join(work, '들은것.bin')), powers(work, dev)
    t = np.round(notes[:, 0] / HOP).astype(int)
    end, k = np.minimum(t + 12, np.ceil(notes[:, 1] / HOP).astype(int) + 1), notes[:, 2].astype(int) - 21
    own, power, whole = {}, {}, sum(parts.values())
    for s, E in parts.items():
        power[s] = np.array([E[a:max(a + 1, b), c].mean() if a < len(E) else 0. for a, b, c in zip(t, end, k)])
        if s in maps:
            on, ring = maps[s]
            own[s] = np.array([.35 * on[max(0, a - 2):a + 3, c].max(initial=0) + .35 * (ring[a + 1:max(a + 2, b), c].mean() if a + 1 < len(ring) else 0) for a, b, c in zip(t, end, k)]) / 65535
    total = np.maximum(sum(power.values()), 1e-12)
    full = np.array([np.percentile(whole[a + 1:max(a + 2, min(int(e / HOP), a + LONG)), c], 80) if a + 1 < len(whole) else 0. for a, e, c in zip(t, notes[:, 1], k)])
    return {s: own.get(s, 0) + .3 * power[s] / total for s in parts}, 10 * np.log10(total), 10 * np.log10(np.maximum(full, 1e-12))


def beneath(notes, work, dev='cpu'):
    """
    다른 악기의 긴 음에 가려진 가락을 찾는다. 악기가 정해진 뒤에 merge.js가 묻는다. 현악기와 관악기 조각이 있는 정밀 방식에서만 할 수 있다.

    음을 고를 때는 한 건반에 음이 하나뿐이라고 본다. 그래서 피아노가 페달로 길게 울리는 음과 같은 높이로 바이올린이 들어오면, 울리던 음이 이어지는 것으로 여기고 버린다.
    하지만 바이올린 조각만 보면 조용하다가 그때 울리기 시작한다. 그런 곳이 뚜렷할 때만 그 악기의 음을 더한다.
    notes: [[시작, 끝(초), 건반, 조각 이름], ...] -> 더할 음 [[시작, 끝, 건반, 조각 이름, 크기(dB), 뚜렷한 정도], ...]
    """
    maps, E, c, out, byKey = heard(os.path.join(work, '들은것.bin')), powers(work, dev), HIDE, [], {}
    for a, b, key, stem in notes:
        byKey.setdefault(int(key) - 21, []).append((a, b, stem))
    dB, whole = (lambda x: 10 * np.log10(np.maximum(x, 1e-12))), sum(E.values())
    for s in SOLO:
        if s not in maps or s not in E:
            continue
        on, ring = maps[s]
        for k, mine in byKey.items():
            at = np.flatnonzero(ring[:len(whole), k] > c['ring'] * 65535)
            for part in np.split(at, np.flatnonzero(np.diff(at) > 4) + 1) if len(at) else []:      # 잠깐(0.06초) 흐려진 것은 이어진 것으로 본다
                a, b = int(part[0]), int(part[-1]) + 1
                t, r, before = a * HOP, ring[a:b, k] / 65535, slice(max(0, a - 14), max(1, a - 4))
                over = [n for n in mine if n[0] < t - c['apart'] and n[1] > t + .06]
                if not over or (b - a) * HOP < c['long'] or r.max() < c['peak'] or any(abs(n[0] - t) <= (c['again'] if n[2] == s else c['apart']) for n in mine):
                    continue
                level = np.percentile(dB(E[s][a:b, k]), 70)
                share = level - np.percentile(dB(whole[a:b, k] - E[s][a:b, k]), 70)
                if (ring[before, k].mean() / 65535 < c['quiet'] and level - np.median(dB(E[s][before, k])) > c['jump'] and share > c['share']
                        and (share > c['sure'] or on[max(0, a - 6):a + 7, k].max() / 65535 > c['start'])):
                    out.append([round(t, 3), round(b * HOP, 3), k + 21, s, round(float(dB(np.percentile(whole[a + 1:max(a + 2, min(b, a + LONG)), k], 80))), 1), round(float(r.mean()), 3)])
    return out


def signs(probs, names, parts):
    """모델과 조각을 합친 음마다의 근거 -> 음 x KINDS"""
    kind = {n: i for i, k in enumerate(KINDS) for n in NAMES.get(k, '').split()}
    where = np.array([kind.get(n, KINDS.index('keys')) for n in names])
    model = np.stack([probs[:, where == i].sum(1) for i in range(len(KINDS))], 1)
    part = np.stack([parts.get(k, np.zeros(len(probs))) for k in KINDS], 1)
    if 'other' in parts:
        rest = model * [k not in parts for k in KINDS]
        part += rest / np.maximum(rest.sum(1, keepdims=True), 1e-9) * parts['other'][:, None]
    return MODEL * model + (1 - MODEL) * part


def settle(probs, alike, names, parts):
    """세 가지 근거를 합쳐 음마다 하나를 고른다 -> KINDS의 번호"""
    first = x = signs(probs, names, parts)
    for _ in range(ROUNDS):
        x = first + ALIKE * around(alike, x / x.sum(1, keepdims=True).clip(1e-9))
    got = x.argmax(1)
    many = np.bincount(got, minlength=len(KINDS)) >= FEW * len(got)
    return np.where(many, x, -1).argmax(1)


def around(alike, x):
    """소리가 비슷한 음들의 평균. 비슷할수록 무겁게 본다"""
    out = np.zeros_like(x)
    for i in range(0, len(x), 1000):
        w = np.exp(SHARP * (alike[i:i + 1000] @ alike.T - 1))
        w[np.arange(len(w)), np.arange(i, i + len(w))] = 0
        out[i:i + 1000] = w @ x / np.maximum(w.sum(1, keepdims=True), 1e-9)
    return out


def place(first, alike, kinds, all_alike):
    """버린 음의 악기: 제 근거와, 소리가 비슷한 고른 음들의 악기를 함께 본다. 고른 음에 없는 악기로는 보내지 않는다"""
    vote, out = np.eye(len(KINDS))[kinds], np.zeros(len(first), int)
    for i in range(0, len(first), 1000):
        w = np.exp(SHARP * (alike[i:i + 1000] @ all_alike.T - 1))
        x = first[i:i + 1000] / first[i:i + 1000].sum(1, keepdims=True).clip(1e-9) + ALIKE * (w @ vote) / w.sum(1, keepdims=True).clip(1e-9)
        out[i:i + 1000] = np.where(vote.any(0), x, -1).argmax(1)
    return out


def decide(notes, source, work, models, dev='cuda', tell=lambda done, total: None, left=None, saved='악기.json'):
    """
    notes: [[시작, 끝(초), 건반], ...]. 음마다 [조각 이름, 크기(dB)]를 돌려준다. 같은 음을 또 물으면 전에 정해 둔 것(work의 saved)을 쓴다.
    left(버린 음)도 주면 { who: 고른 음마다, left: 버린 음마다, feel: 소리결 }을 돌려준다. 고른 음의 답은 left가 있든 없든 같다.
      소리결은 notes와 left를 이어 붙인 순서다. like: 음마다 특징 wide개(-127~127), sign: 음마다 kinds만큼의 근거(0~255), db: 음마다 [막 쳤을 때, 다 커졌을 때]
    """
    keep = os.path.join(work, saved)
    mark, more = (hashlib.sha1((VERSION + json.dumps(x)).encode()).hexdigest() for x in (notes, [notes, left]))
    try:
        with open(keep, encoding='utf-8') as f:
            old = json.load(f)
        old = old if old['mark'] == mark else None
    except (OSError, ValueError, KeyError):
        old = None
    who = lambda d: [[KINDS[i], db] for i, db in zip(d['kinds'], d['loud'])]
    if old and (left is None or old.get('more') == more):
        return who(old) if left is None else {'who': who(old), 'left': old['left'], 'feel': old['feel']}
    n, m = (np.array(x or [], np.float64).reshape(-1, 3) for x in (notes, left))
    probs, alike, names, *both = ask_model(n, source, models, dev, tell, None if left is None else m)
    parts, struck, full = ask_parts(n, work, dev)
    kinds, held = np.array(old['kinds']) if old else settle(probs, alike, names, parts), [KINDS.index(s) for s in HELD]      # 전에 정해 둔 것이 있으면 버린 음만 새로 정한다
    loud = np.where(np.isin(kinds, held), np.maximum(struck, full), struck).round(1).tolist()
    told = {'mark': mark, 'kinds': kinds.tolist(), 'loud': old['loud'] if old else loud}
    if left is not None:
        (chance, near), (part2, struck2, full2) = both[0], ask_parts(m, work, dev)
        first = np.concatenate([signs(probs, names, parts), signs(chance[len(n):], names, part2)])
        kind2 = place(first[len(n):], near[len(n):], kinds, near[:len(n)])
        low, high = np.concatenate([struck, struck2]), np.concatenate([np.maximum(struck, full), np.maximum(struck2, full2)])
        text = lambda x: base64.b64encode(x.tobytes()).decode()
        told.update(more=more, left=[[KINDS[k], round(float(b if k in held else a), 1)] for k, a, b in zip(kind2, low[len(n):], high[len(n):])],
                    feel={'kinds': KINDS, 'wide': near.shape[1], 'like': text(np.round(near * 127).astype(np.int8)), 'sign': text(np.round(first / first.sum(1, keepdims=True).clip(1e-9) * 255).astype(np.uint8)),
                          'db': np.stack([low, high], 1).round(1).tolist()})
    with open(keep + '.part', 'w', encoding='utf-8') as f:
        json.dump(told, f)
    os.replace(keep + '.part', keep)
    return who(told) if left is None else {'who': who(told), 'left': told['left'], 'feel': told['feel']}
