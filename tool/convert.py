"""
노래 파일을 MIDI로 바꾼다. 악기를 나누고, 조각마다, 그리고 에코와 리버브를 줄인 소리에서도 음을 들은 뒤(--wet이면 원래 소리만), 진짜 음만 골라 악기를 정하고, 노래가 있으면 보컬을 다듬어 합친다.
보통은 화면(serve.py와 app.html)이 부른다. 명령으로 바로 쓸 수도 있다.

  python tool/convert.py 노래.mp4 [다른노래.mp3 ...]
  python tool/convert.py --pick            창에서 파일 고르기

  --fast       빠른 방식. 12조각 대신 4조각(드럼, 베이스, 보컬, 나머지)으로 나눈다. 게임을 켜 둔 채로도 된다
  --small      보통 방식. 정밀 방식처럼 12조각으로 나누지만 작은 모델을 쓴다. 더 빠르고 그래픽 메모리도 덜 든다
  --no-drums   드럼 트랙을 만들지 않는다
  --wet        리버브와 에코를 줄인 소리를 듣지 않는다. 울림과 메아리도 음으로 적힐 수 있다. 결과 폴더의 이름에 (효과 그대로)가 붙는다
  --again      전에 나눠 둔 조각이 있어도 처음부터 다시 나눈다
  --quiet      끝난 뒤 결과 창을 열지 않는다
  --loud 세기   MIDI의 음 세기. keep 그대로(기본), top 가장 센 음을 127로 올리고 그만큼 모두 더하기,
               top:10 유난히 센 음 10%를 빼고 셈하기, all 모두 127
  --split      나누고 듣기만 하고 MIDI는 만들지 않는다
  --stems 폴더  나눈 소리를 둘 곳 (기본은 stems)
  --json       진행 상황을 한 줄에 하나씩 JSON으로 알린다 (화면이 읽는다)

결과는 results/노래이름/ (보통 방식은 results/노래이름 (보통 방식)/, 빠른 방식은 results/노래이름 (빠른 방식)/) 에, 나눈 소리는 stems/노래이름/ 에 남는다.
--wet으로 만든 것은 results/노래이름 (효과 그대로)/, results/노래이름 (효과 그대로) (보통 방식)/ 처럼 따로 남는다. 나눈 소리는 함께 쓴다.
같은 노래를 다시 넣으면 나누기와 듣기를 건너뛴다.
필요한 것: NVIDIA 그래픽카드, PyTorch(CUDA), Node.js, ffmpeg. 모델은 models/ 에 있어야 한다('처음 설치.bat'이 받아 준다).
"""
import argparse, contextlib, gc, hashlib, json, math, os, random, shutil, subprocess, sys, tempfile, time, warnings

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
MODELS = os.path.join(ROOT, 'models')
RATE = 44100
MODEL = {
    # 이름: (파일, 필요한 그래픽 메모리 GB, 나누는 데 걸리는 시간 = 노래 길이의 몇 배)
    'big': (os.path.join(MODELS, 'DeFormer', 'deformer_m.pt'), 5.6, 3.9),
    'small': (os.path.join(MODELS, 'DeFormer', 'deformer_s.pt'), 4.5, 1.6),
    'fast': (os.path.join(MODELS, 'demucs', '955717e8.safetensors'), 2.7, 0.1),
}
PLACE = {'big': ('', ''), 'small': ('보통', ' (보통 방식)'), 'fast': ('빠른', ' (빠른 방식)')}      # 방식마다 나눈 소리를 두는 하위 폴더, 결과 폴더의 이름 뒤에 붙는 말. serve.py도 함께 쓴다
WET = ' (효과 그대로)'      # 리버브와 에코를 줄이지 않고 만든 결과 폴더의 이름에, 방식의 이름 앞에 붙는 말. serve.py도 함께 쓴다
EAR = [os.path.join(MODELS, d, f) for d in ('dettato', 'dettato-grouper') for f in ('model.safetensors', 'config.json')]
DRUMS = [os.path.join(MODELS, 'MuScriptor', f) for f in ('model.safetensors', 'config.json')]      # 없어도 된다. 있으면 드럼이 더 정확하다
KIT = [os.path.join(MODELS, 'dettato-drums', f) for f in ('model.safetensors', 'config.json')]
HEARING, NAMING = 1.8, 1.5      # 효과 줄인 소리 듣기와 악기 정하기에 필요한 그래픽 메모리(GB). 모자라면 프로세서로 한다
QUIET = -30             # 원곡보다 이만큼(dB) 넘게 작은 조각은 비었다고 보고 들려주지 않는다
warnings.filterwarnings('ignore')
sys.path.insert(0, os.path.join(HERE, 'lib'))
sys.path.insert(0, HERE)


class Stop(Exception):
    """사용자에게 그대로 보여 줄 까닭. more는 화면(--json)에만 함께 보낸다"""

    def __init__(self, text, **more):
        super().__init__(text)
        self.more = more


SCREEN = sys.stdout
JSON = False


def tell(**what):
    print(json.dumps(what, ensure_ascii=False), file=SCREEN, flush=True)


def say(text=''):
    if not JSON:
        print(text, file=SCREEN, flush=True)
    elif text.strip():
        tell(say=text.strip())


@contextlib.contextmanager
def hushed():
    """남의 코드가 줄마다 찍는 안내를 감춘다. 진행 표시는 SCREEN에 바로 쓰므로 그대로 보인다"""
    with open(os.devnull, 'w', encoding='utf-8') as nowhere, contextlib.redirect_stdout(nowhere), contextlib.redirect_stderr(nowhere):
        yield


def clock(sec):
    sec = int(round(sec))
    return f'{sec // 60}분 {sec % 60:02d}초' if sec >= 60 else f'{sec}초'


class Progress:
    """한 줄에 덮어쓰는 진행 표시"""

    def __init__(self, what):
        self.what, self.start, self.shown = what, time.time(), 0

    def at(self, done, total):
        now = time.time()
        if not (JSON or SCREEN.isatty()) or (0 < done < total and now - self.shown < 0.5):
            return
        self.shown = now
        if JSON:
            return tell(step=self.what, done=done, total=total)
        left = (now - self.start) / done * (total - done) if done else 0
        print(f'\r  {self.what}  {100 * done // total:3d}%' + (f'   남은 시간 {clock(left)}' if done and done < total else '') + ' ' * 16, end='', file=SCREEN, flush=True)

    def end(self):
        if JSON:
            return tell(step=self.what, done=1, total=1)
        say(f'\r  {self.what}  끝 ({clock(time.time() - self.start)})' + ' ' * 24 if SCREEN.isatty() else f'  {self.what}  끝 ({clock(time.time() - self.start)})')


# ---------- 준비 ----------
def check(kind, drums):
    for tool, why in (('ffmpeg', '노래 파일을 읽는 데'), ('node', '음을 찾는 데')):
        if not shutil.which(tool):
            raise Stop(f'{tool} 이(가) 없습니다. {why} 필요합니다.')
    need = [MODEL[kind][0], *EAR] + (KIT if drums else [])
    lost = [os.path.relpath(p, ROOT) for p in need if not os.path.exists(p)]
    if lost:
        raise Stop('모델 파일이 없습니다: ' + ', '.join(lost) + "\n'처음 설치.bat'을 실행하면 받을 수 있습니다.")
    try:
        import torch
    except ImportError:
        raise Stop("PyTorch가 없습니다. '처음 설치.bat'을 실행해 주세요.")
    if not torch.cuda.is_available():
        raise Stop('쓸 수 있는 NVIDIA 그래픽카드를 찾지 못했습니다. 프로세서만으로는 너무 오래 걸립니다. NVIDIA 그래픽카드가 있다면 드라이버를 최신으로 올려 주세요.')


def spare():
    """비어 있는 그래픽 메모리(GB). 윈도우에서 파이토치는 게임 같은 다른 프로그램이 쓰는 몫을 모르므로 드라이버에 묻는다"""
    import torch
    torch.cuda.empty_cache()
    free = torch.cuda.mem_get_info()[0] / 2**30
    try:
        r = subprocess.run(['nvidia-smi', '--query-gpu=memory.free', '--format=csv,noheader,nounits', '-i', '0'], capture_output=True, text=True, timeout=10)
        return min(free, int(r.stdout.split()[0]) / 1024)
    except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
        return free


def room(kind):
    """그래픽 메모리가 모자라면 기다리거나 다른 방식으로 바꾼다. 모자란 채로 돌리면 수십 배 느려진다"""
    while True:
        free = spare()
        if free >= MODEL[kind][1]:
            return kind
        fits = lambda k: kind != 'fast' and k != kind and os.path.exists(MODEL[k][0]) and free >= MODEL[k][1]
        if JSON:
            raise Stop(f'그래픽 메모리가 모자랍니다. {MODEL[kind][1]}GB가 필요한데 {free:.1f}GB만 비어 있습니다. 게임처럼 그래픽카드를 쓰는 프로그램을 닫고 다시 해 주세요.', short=True, small=fits('small'), fast=fits('fast'))
        say(f'\n  그래픽 메모리가 모자랍니다. {MODEL[kind][1]}GB가 필요한데 {free:.1f}GB만 비어 있습니다.')
        if not sys.stdin or not sys.stdin.isatty():
            if fits('small'):
                say('  보통 방식(작은 모델)으로 바꿔 진행합니다.')
                return 'small'
            raise Stop('게임이나 영상 편집기처럼 그래픽카드를 쓰는 프로그램을 닫고 다시 실행해 주세요.' + (' 켜 둔 채로 하려면 빠른 방식(--fast)을 쓰세요.' if fits('fast') else ''))
        say('  게임이나 영상 편집기처럼 그래픽카드를 쓰는 프로그램을 닫은 뒤 Enter를 누르세요.')
        if fits('small'):
            say('  보통 방식(작은 모델)으로 바로 하려면 s를 쓰고 Enter. (조금 덜 정확함)')
        if fits('fast'):
            say('  빠른 방식으로 바로 하려면 f를 쓰고 Enter. (악기가 베이스, 보컬, 나머지, 드럼으로만 나뉨)')
        answer = {'s': 'small', 'f': 'fast'}.get(input('  > ').strip().lower())
        if answer and fits(answer):
            return answer


def fingerprint(path):
    h = hashlib.sha1(str(os.path.getsize(path)).encode())
    with open(path, 'rb') as f:
        h.update(f.read(4 << 20))
    return h.hexdigest()


def decode(song, out):
    """한 줄이나 두 줄 소리로 푼다. 한 줄짜리를 ffmpeg에 두 줄로 늘려 달라고 하면 3dB 작아지므로 그대로 둔다"""
    r = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', song, '-vn', '-af', 'aformat=channel_layouts=stereo|mono', '-ar', str(RATE), '-c:a', 'pcm_f32le', out], capture_output=True)
    if r.returncode or not os.path.exists(out) or os.path.getsize(out) < 10000:
        raise Stop('이 파일에서 소리를 읽지 못했습니다. 노래나 영상 파일이 맞는지 확인해 주세요.')


# ---------- 나누기 ----------
def save(path, wav):
    """한 줄(모노) 소리를 FLAC으로. 쓰다 멈춘 파일이 온전한 것으로 보이지 않게 이름을 나중에 바꾼다"""
    import soundfile as sf
    y = wav.clamp(-1, 1).cpu().numpy()
    sf.write(path + '.part', y, RATE, format='FLAC', subtype='PCM_16')
    os.replace(path + '.part', path)


def split12(wav, folder, kind):
    import torch, lowmem
    from deformer import Separator, load_model
    lowmem.apply()
    model = load_model(MODEL[kind][0], device='cuda')
    sep, seg, names = Separator(model, overlap=0.25), model.cfg.segment_samples, model.cfg.sources
    n = wav.shape[-1]
    x = torch.nn.functional.pad(wav, (0, max(0, seg - n)))
    starts, weight = sep._window_starts(x.shape[-1]), torch.hann_window(seg, periodic=True).clamp_min(1e-2)
    acc, norm, bar = torch.zeros(len(names), x.shape[-1]), torch.zeros(x.shape[-1]), Progress('악기 나누기')
    with torch.no_grad():
        for i, s in enumerate(starts):
            bar.at(i, len(starts))
            acc[..., s:s + seg] += model(x[None, :, s:s + seg].cuda()).float().cpu()[0].mean(1) * weight
            norm[s:s + seg] += weight
    acc = (acc / norm.clamp_min(1e-8))[..., :n]
    if not torch.isfinite(acc).all():
        raise Stop('악기를 나누다가 계산이 어긋났습니다. 다시 실행해 주세요.')
    for k, y in zip(names, acc):
        save(os.path.join(folder, k + '.flac'), y)
    bar.end()


def split4(wav, folder):
    """빠른 방식: demucs로 드럼, 베이스, 보컬, 나머지(other)"""
    import torch
    from demucs.apply import apply_model
    from demucs.hf import load_safetensors_model
    bar = Progress('악기 나누기')
    bar.at(0, 1)
    model = load_safetensors_model(MODEL['fast'][0]).cuda().eval()
    mono = wav.mean(0)
    mid, dev = mono.mean(), mono.std() + 1e-8
    random.seed(0)
    torch.manual_seed(0)
    with torch.no_grad():
        out = apply_model(model, ((wav - mid) / dev)[None], device='cuda', shifts=1, split=True, overlap=0.25)[0]
    for k, y in zip(model.sources, out):
        save(os.path.join(folder, k + '.flac'), y.mean(0) * dev)
    bar.end()


# ---------- 듣기 ----------
def hear(source, parts, out, dry_out):
    """원곡, 드럼을 뺀 것, 드럼과 베이스를 뺀 것(정밀 방식만), 조각마다, 그리고 에코와 리버브를 줄인 소리(dry_out이 있을 때만)를 Dettato에 들려준다. 전에 들어 둔 것은 건너뛴다"""
    import numpy as np, soundfile as sf, torch, dry, listen
    read = lambda f: sf.read(f, dtype='float32', always_2d=True)[0].mean(1)
    mix, part = read(source), {f[:-5]: read(os.path.join(parts, f)) for f in sorted(os.listdir(parts)) if f.endswith('.flac')}
    n, power = min(map(len, [mix, *part.values()])), lambda y: 10 * math.log10(float(np.mean(np.square(y, dtype=np.float64))) + 1e-12)
    nodrum = mix[:n] - part['drums'][:n]
    rest, tune = nodrum - part['bass'][:n], {k: y for k, y in part.items() if k != 'drums' and power(y) - power(mix) >= QUIET}
    todo = [] if listen.heard(out) else [(out, {'mix': mix, 'nodrum': nodrum, **({} if 'other' in part else {'rest': rest}), **tune}, listen.EAR, {})]
    dev = 'cuda' if todo or spare() >= HEARING else step_back()
    bar = Progress('음 듣기')
    bar.at(0, 1)
    with hushed():
        if dry_out and not listen.heard(dry_out, dry.MARK):
            quiet, echo = dry.make(rest, {k: y[:n] for k, y in tune.items() if k != 'bass'}, RATE, dev)
            todo.append((dry_out, {'dry': quiet}, dry.MARK, {'echo': echo}))
            torch.cuda.empty_cache()
        ear, total, done = listen.load(MODELS, dev), sum(listen.windows(y) for _, sounds, _, _ in todo for y in sounds.values()), 0
        for path, sounds, mark, more in todo:
            listen.listen(ear, sounds, path, lambda i, _: bar.at(done + i, total), mark, **more)
            done += sum(map(listen.windows, sounds.values()))
    bar.end()


def step_back():
    """그래픽 메모리가 모자라 프로세서로 할 때, 켜 둔 게임이 끊기지 않게 뒤로 물러선다"""
    if os.name == 'nt':
        import ctypes
        k = ctypes.WinDLL('kernel32')       # 손잡이의 형식을 적어 주지 않으면 64비트에서 조용히 실패한다
        k.GetCurrentProcess.restype, k.SetPriorityClass.argtypes = ctypes.c_void_p, (ctypes.c_void_p, ctypes.c_uint32)
        k.SetPriorityClass(k.GetCurrentProcess(), 0x4000)
    return 'cpu'


def write_drums(source, out):
    """노래가 아니라 나눠 놓은 드럼만 들려준다. 시험곡에서 킥과 스네어가 거의 다 맞았고 2.5배 빨랐다"""
    import torch, soundfile as sf
    from muscriptor.events import NoteEndEvent, ProgressEvent
    from muscriptor.transcription_model import TranscriptionModel
    bar = Progress('드럼 적기')
    bar.at(0, 1)
    model = TranscriptionModel.load_model(DRUMS[0], device='cuda')
    y, rate = sf.read(source, dtype='float32', always_2d=True)
    hits = []
    with hushed():
        for e in model.transcribe((torch.from_numpy(y.T.copy()), rate), instruments=['drums']):
            if isinstance(e, ProgressEvent):
                bar.at(e.completed, max(1, e.total))
            elif isinstance(e, NoteEndEvent):
                hits.append([round(e.start_event.start_time, 4), int(e.start_event.pitch)])
    with open(out, 'w', encoding='utf-8') as f:
        json.dump(sorted(hits), f)
    bar.end()


# ---------- 한 곡 ----------
def kept(work, mark, kind):
    """전에 나눠 둔 조각을 그대로 써도 되는가"""
    try:
        with open(os.path.join(work, '정보.json'), encoding='utf-8') as f:
            old = json.load(f)
    except (OSError, ValueError):
        return False
    return old.get('song') == mark and old.get('model') == kind


def convert(song, opt):
    """한 곡을 끝까지. 만든 파일의 목록을 돌려준다"""
    name, mark = os.path.splitext(os.path.basename(song))[0].strip().rstrip('.'), fingerprint(song)
    home = lambda k: os.path.normpath(os.path.join(os.path.abspath(opt.stems), name, PLACE[k][0]))
    kind = 'fast' if opt.fast else 'small' if opt.small else 'big'
    say(f'\n{name}{WET if opt.wet else ""}{PLACE[kind][1]}')
    if opt.again or not kept(home(kind), mark, kind):
        kind = room(kind)
    work, out = home(kind), os.path.join(ROOT, 'results', name + (WET if opt.wet else '') + PLACE[kind][1])
    parts, source = os.path.join(work, '조각'), os.path.join(work, '원본.wav')
    os.makedirs(parts, exist_ok=True)
    try:
        return steps(song, name, mark, kind, opt, work, parts, source, out)
    finally:
        if os.path.exists(source):
            os.remove(source)
        for d in (parts, work, home('big')):          # 시작도 못 했으면 빈 폴더를 남기지 않는다
            if os.path.isdir(d) and not os.listdir(d):
                os.rmdir(d)


def steps(song, name, mark, kind, opt, work, parts, source, out):
    import torch, soundfile as sf, dry, kit, listen
    t0, (note, ears, dried, drums, best) = time.time(), (os.path.join(work, f) for f in ('정보.json', '들은것.bin', '효과줄인것.bin', '드럼.json', '드럼2.json'))
    decode(song, source)
    y, rate = sf.read(source, dtype='float32', always_2d=True)
    wav, sec = torch.from_numpy(y.T.copy()), len(y) / rate
    if JSON:
        tell(length=sec, kind=kind)
    wav = wav.expand(2, -1) if len(wav) == 1 else wav
    if float(wav.abs().max()) < 1e-4:
        raise Stop('소리가 없는 파일입니다.')

    def tidy():
        gc.collect()
        torch.cuda.empty_cache()
    if opt.again or not kept(work, mark, kind):
        for f in [note, ears, dried, drums, best] + [os.path.join(parts, f) for f in os.listdir(parts)]:     # 정보.json을 먼저 지운다: 나누다 멈춰도 반쪽을 온전하다고 여기지 않게
            if os.path.exists(f):
                os.remove(f)
        say(f'  노래 길이 {clock(sec)}. 악기를 나누는 데 {clock(sec * MODEL[kind][2])}쯤 걸립니다.')
        split4(wav, parts) if kind == 'fast' else split12(wav, parts, kind)
        with open(note, 'w', encoding='utf-8') as f:
            json.dump({'song': mark, 'model': kind, 'file': os.path.basename(song)}, f, ensure_ascii=False)
    else:
        say('  전에 나눠 둔 조각을 씁니다. (처음부터 다시 나누려면 --again)')
    tidy()
    if not (listen.heard(ears) and (opt.wet or listen.heard(dried, dry.MARK))):
        hear(source, parts, ears, None if opt.wet else dried)
        tidy()
    if echo := not opt.wet and listen.about(dried).get('echo'):
        say('  에코를 찾아 줄였습니다. (' + ', '.join(f'{g:.2f}초 간격' for g in sorted(set(echo.values()))) + ')')
    if opt.no_drums:
        for f in (drums, best):
            if os.path.exists(f):
                os.remove(f)
    else:
        part = os.path.join(parts, 'drums.flac')
        raw = drums if os.path.exists(drums) or all(map(os.path.exists, DRUMS)) else None      # MuScriptor가 없으면 dettato-drums만으로 적는다
        if raw and not os.path.exists(raw):
            write_drums(part, raw)
            tidy()
        if not kit.done(best, raw):
            bar = Progress('드럼 고르기')
            bar.at(0, 1)
            step_back()
            kit.write(source, part, raw, best, MODELS)
            bar.end()
    made = [] if opt.split else merge(work, out, name, song, opt.loud, opt.wet)
    if JSON:
        tell(made=made, took=round(time.time() - t0))
        return made
    say(f'  모두 {clock(time.time() - t0)} 걸렸습니다.')
    for f in made:
        say('    ' + os.path.relpath(f, ROOT))
    return made


def merge(work, out, name, song, loud, wet=False):
    """음을 고르고(merge.js), 음마다 악기와 크기를 정하고(group.py), 보컬을 다듬고(voice.py), MIDI로 쓴다(다시 merge.js)"""
    import group, voice
    asked = {'@음': ('악기 정하기', lambda d, bar: name_notes(d['notes'], os.path.join(work, '원본.wav'), work, bar.at, d['left'], '악기 (효과 그대로).json' if wet else '악기.json')), '@가림': ('가려진 가락 찾기', lambda notes, bar: group.beneath(notes, work)),
             '@노래': ('보컬 다듬기', lambda notes, bar: voice.mend(notes, work))}
    bar, lines = Progress('음 고르기'), []
    bar.at(0, 1)
    with tempfile.TemporaryFile() as errors:
        p = subprocess.Popen(['node', '--max-old-space-size=6000', os.path.join(HERE, 'merge.js'), work, out, name, song, loud, 'ask', *(['wet'] if wet else [])], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errors, text=True, encoding='utf-8')
        try:
            for line in p.stdout:
                what, _, data = line.partition(' ')
                if what not in asked:
                    lines.append(line.rstrip('\n'))
                    continue
                bar.end()
                step, answer = asked[what]
                bar = Progress(step)
                bar.at(0, 1)
                reply = json.dumps(answer(json.loads(data), bar))
                with contextlib.suppress(OSError):      # merge.js가 먼저 멈췄으면 아래에서 까닭을 알린다
                    p.stdin.write(reply + '\n')
                    p.stdin.flush()
            p.wait()
        finally:
            if p.poll() is None:
                p.kill()
        if p.returncode:
            errors.seek(0)
            raise Stop('음을 고르다가 멈췄습니다. ' + errors.read().decode('utf-8', 'replace').strip()[-600:])
    bar.end()
    say('  ' + next((l for l in lines if l.startswith('음표 ')), ''))
    return [l[4:] for l in lines if l.startswith('@파일 ')]


def name_notes(notes, source, work, tell, left=None, saved='악기.json'):
    """음마다 어느 악기인지, 얼마나 큰지. left(버린 음)도 주면 그것과, 확인 화면에서 비슷한 음을 찾을 자료까지(group.py의 decide). 게임 때문에 그래픽 메모리가 모자라면 프로세서로 한다(4분 노래에 3분쯤 더 걸린다)"""
    import torch, group
    if spare() >= NAMING:
        try:
            with hushed():
                return group.decide(notes, source, work, MODELS, 'cuda', tell, left, saved)
        except torch.cuda.OutOfMemoryError:
            torch.cuda.empty_cache()
    with hushed():
        return group.decide(notes, source, work, MODELS, step_back(), tell, left, saved)


def pick():
    import tkinter
    from tkinter import filedialog
    top = tkinter.Tk()
    top.withdraw()
    top.attributes('-topmost', True)
    songs = os.path.join(ROOT, '자료')
    got = filedialog.askopenfilenames(title='MIDI로 바꿀 노래를 고르세요', initialdir=songs if os.path.isdir(songs) else ROOT,
                                      filetypes=[('소리와 영상', '*.mp3 *.wav *.m4a *.aac *.flac *.ogg *.opus *.wma *.mp4 *.mkv *.webm *.mov *.avi'), ('모든 파일', '*.*')])
    top.destroy()
    return list(got)


def strength(text):
    way, _, skip = text.partition(':')
    if way not in ('keep', 'top', 'all') or (skip and not (way == 'top' and skip.isdigit() and int(skip) <= 90)):
        raise argparse.ArgumentTypeError('keep, top, top:0~90, all 가운데 하나여야 합니다')
    return text


def main():
    global JSON
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('songs', nargs='*')
    for flag in ('pick', 'fast', 'small', 'no-drums', 'wet', 'again', 'quiet', 'split', 'json'):
        p.add_argument('--' + flag, action='store_true')
    p.add_argument('--stems', default=os.path.join(ROOT, 'stems'))
    p.add_argument('--loud', type=strength, default='keep')
    opt = p.parse_args()
    JSON = opt.json
    songs = [os.path.abspath(s) for s in opt.songs] or (pick() if opt.pick else [])
    if not songs:
        say('노래를 고르지 않았습니다.' if opt.pick else __doc__)
        return 0
    failed = 0
    try:
        say('준비하고 있습니다.')
        check('fast' if opt.fast else 'small' if opt.small else 'big', not opt.no_drums)
        for s in songs:
            try:
                if not os.path.isfile(s):
                    raise Stop(f'파일이 없습니다: {s}')
                made = convert(s, opt)
                if made and not opt.quiet:
                    os.startfile(os.path.dirname(made[0]))
                    for f in made:
                        if f.endswith('.html'):
                            os.startfile(f)
            except Stop as e:
                failed += 1
                tell(stop=str(e), **e.more) if JSON else say(f'\n  {os.path.basename(s)}: {e}')
    except Stop as e:
        tell(stop=str(e), **e.more) if JSON else say('\n' + str(e))
        return 1
    except KeyboardInterrupt:
        say('\n멈췄습니다. 다시 실행하면 처음부터 나눕니다.')
        return 1
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
