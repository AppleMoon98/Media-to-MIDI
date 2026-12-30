"""
'처음 설치.bat'이 부르는 설치 프로그램. 여러 번 실행해도 된다. 이미 된 것은 건너뛰고, 모델은 받던 데서 이어서 받는다.

  python tool/setup.py            확인하고, 없는 것을 물어 본 뒤 설치하고 받는다
  python tool/setup.py --check    무엇이 되어 있는지 보기만 한다
  python tool/setup.py --yes      묻지 않고 모두 설치하고 받는다

노래 변환에 필요한 것: NVIDIA 그래픽카드, Node.js, ffmpeg, PyTorch와 파이썬 패키지(requirements.txt), 모델.
검은사막 악보를 만들고 고치는 탭만 쓸 거라면 아무것도 설치하지 않고 tool/app.html을 브라우저로 열면 된다.
"""
import hashlib, importlib.util, os, re, shutil, subprocess, sys, time, urllib.error, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
MODELS = os.path.join(ROOT, 'models')
SITE = os.environ.get('HF_ENDPOINT', 'https://huggingface.co').rstrip('/')
TORCH = '2.9.1'
NEED = {'numpy': 'numpy', 'soundfile': 'soundfile', 'soxr': 'soxr', 'safetensors': 'safetensors', 'einops': 'einops', 'omegaconf': 'omegaconf', 'yaml': 'PyYAML', 'huggingface_hub': 'huggingface_hub', 'tqdm': 'tqdm', 'packaging': 'packaging'}

# 모델: (묶음, 하는 일, 저장소, 판, 폴더, [(파일, 크기, sha256), ...]). 판을 못 박아 두어 나중에 저장소가 바뀌어도 같은 것을 받는다
FILES = [
    ('ear', '음 듣기', 'kobimusic/dettato', 'a0d1e354d282c4ed458b83b287065587979b053e', 'dettato', [
        ('model.safetensors', 61227952, '696d22c5341c6e3df1bdb5670cb7945b65aa36f06811dfa5dfe73dc06cd53be5'),
        ('config.json', 915, 'd56621d0485d9372c96a5a49279217bed7848b3a6c0290af44caf9f63facb0ff'),
    ]),
    ('ear', '악기 정하기', 'kobimusic/dettato-grouper', '5a94cea2329f53228d7bcf1fd6a9f8d9778cc75b', 'dettato-grouper', [
        ('model.safetensors', 11603972, '4d46f18dc59201d4392b5ee31a3e0640ea89268cf1fa7b8b087dcd910193e07c'),
        ('config.json', 2229, '025e37426753b3b6b648d905d004bad94d4bce49f81511d7125fc37dd468e667'),
    ]),
    ('ear', '드럼', 'kobimusic/dettato-drums', '97801f2328e32e4c87b12586aa81121f62cacacb', 'dettato-drums', [
        ('model.safetensors', 20195244, 'fbdf6243f721dc2e445270671a9361104028d331b6b9d4641ce24102cdef9613'),
        ('config.json', 1539, '99e1e546a015c9527cde1e58d52e0a6f00ba41f375c685604abd54dd4a0b61e2'),
    ]),
    ('fast', '악기 나누기 (빠르게)', 'adefossez/HTDemucs', 'cbc8a9b1a87023b7fd74e7b3412e6321c0eab003', 'demucs', [
        ('955717e8.safetensors', 84025440, 'd9fa14133cfcc034a6758923bb3a8ca9f8dfd0b582134643bbf83f72c17576dd'),
    ]),
    ('small', '악기 나누기 (보통으로)', 'facebook/DeFormer', '5e8783ca563f997dc697bc10c0241a1e42d63ee7', 'DeFormer', [
        ('deformer_s.pt', 184163829, 'b29e871046261030f0d8a589d7d5f6db57b5779897cd9c0c4ede0c9f18dd2718'),
    ]),
    ('big', '악기 나누기 (정밀하게)', 'facebook/DeFormer', '5e8783ca563f997dc697bc10c0241a1e42d63ee7', 'DeFormer', [
        ('deformer_m.pt', 610106807, '71e7349625f591af13ecfb2a6dee3411f80609be7066bb278826ef0952d6f7ae'),
    ]),
]
WAYS = {'big': '정밀하게', 'small': '보통으로', 'fast': '빠르게'}
MUS = os.path.join(MODELS, 'MuScriptor')
YES, CHECK = '--yes' in sys.argv, '--check' in sys.argv


def size(n):
    return f'{n / 1e9:.1f}GB' if n >= 1e9 else f'{max(1, round(n / 1e6))}MB'


def line(name, text, ok):
    wide = sum(2 if ord(c) > 0x2e80 else 1 for c in name)      # 한글은 두 칸을 차지한다
    print(f"  {'[됨]  ' if ok else '[없음]'} {name}{' ' * max(1, 26 - wide)}{text}")
    return ok


def ask(text, yes=True):
    if YES:
        return True
    try:
        answer = input(f"{text} [{'Y/n' if yes else 'y/N'}] ").strip().lower()
    except EOFError:
        return False
    return yes if not answer else answer in ('y', 'yes', 'ㅛ', '네', '예')


def output(*cmd):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors='replace', timeout=120)
        return r.stdout.strip() if r.returncode == 0 else ''
    except (OSError, subprocess.TimeoutExpired):
        return ''


# ---------- 이 컴퓨터에 있는 것 ----------
def card():
    """(이름, 메모리 GB, 드라이버의 앞 번호). NVIDIA 그래픽카드가 없으면 None"""
    got = output('nvidia-smi', '--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits', '-i', '0').split(', ')
    return (got[0], round(float(got[1]) / 1024), int(got[2].split('.')[0])) if len(got) == 3 else None


def build(gpu):
    """그래픽카드에 맞는 PyTorch. cu130은 드라이버 580 이상과 GTX 16, RTX 20 시리즈부터 된다. 직접 돌려 본 것은 cu130(RTX 3060 Ti)뿐이다"""
    name, _, driver = gpu
    if re.search(r'GTX (9|10)\d\d|TITAN (X|V)|Quadro (M|P|GV)\d', name, re.I):
        return 'cu126'
    return 'cu130' if driver >= 580 else 'cu128'


def torch_state():
    """(설치된 판, 그래픽카드를 쓸 수 있는가). 없으면 ('', False)"""
    got = output(sys.executable, '-c', 'import torch, torchaudio; print(torch.__version__, torch.cuda.is_available())').split()
    return (got[0], got[1] == 'True') if len(got) == 2 else ('', False)


def lacks():
    return [pip for name, pip in NEED.items() if importlib.util.find_spec(name) is None]


def whole(folder, files):
    """받아 둔 파일이 있고 크기가 맞는가"""
    at = lambda name: os.path.join(MODELS, folder, name)
    return all(os.path.exists(at(name)) and os.path.getsize(at(name)) == n for name, n, _ in files)


def look():
    """지금 상태를 보여 주고 돌려준다"""
    print('\n이 컴퓨터')
    gpu, (torch, cuda), miss = card(), torch_state(), lacks()
    line('그래픽카드', f'{gpu[0]} ({gpu[1]}GB, 드라이버 {gpu[2]})' if gpu else 'NVIDIA 그래픽카드를 찾지 못했습니다', bool(gpu))
    tools = {name: shutil.which(name) for name in ('node', 'ffmpeg', 'ffprobe')}
    line('Node.js', output('node', '--version') or '음을 고르고 MIDI를 쓰는 데 필요합니다', bool(tools['node']))
    line('ffmpeg', '있음' if tools['ffmpeg'] and tools['ffprobe'] else '노래 파일을 읽는 데 필요합니다', bool(tools['ffmpeg'] and tools['ffprobe']))
    line('PyTorch', (torch + ('' if cuda else '  (그래픽카드를 쓰지 못합니다)')) if torch else '악기를 나누고 음을 듣는 데 필요합니다', bool(torch and cuda))
    line('파이썬 패키지', '모두 있음' if not miss else '없는 것: ' + ', '.join(miss), not miss)
    print('\n모델')
    for kind, what, repo, _, folder, files in FILES:
        line(what, f"{repo}  {size(sum(n for _, n, _ in files))}", whole(folder, files))
    mus = all(os.path.exists(os.path.join(MUS, f)) for f in ('model.safetensors', 'config.json'))
    line('드럼을 더 정확하게', 'MuScriptor/muscriptor-medium  1.2GB  (선택, 로그인해서 직접 받아야 합니다)', mus)
    return {'gpu': gpu, 'node': tools['node'], 'ffmpeg': tools['ffmpeg'] and tools['ffprobe'], 'torch': torch and cuda, 'miss': miss, 'mus': mus}


# ---------- 설치하고 받기 ----------
def pip(*what):
    print()
    return subprocess.run([sys.executable, '-m', 'pip', 'install', '--disable-pip-version-check', *what]).returncode == 0


def fetch(repo, rev, folder, name, total, want):
    """한 파일을 받아 내용을 확인한다. 끊기면 받은 데까지 두었다가 이어서 받는다"""
    path = os.path.join(MODELS, folder, name)
    part, url = path + '.part', f'{SITE}/{repo}/resolve/{rev}/{name}'
    os.makedirs(os.path.dirname(path), exist_ok=True)
    for turn in range(6):
        have = os.path.getsize(part) if os.path.exists(part) else 0
        if have >= total:
            break
        try:
            q = urllib.request.Request(url, headers={'User-Agent': 'song-to-midi-setup', **({'Range': f'bytes={have}-'} if have else {})})
            with urllib.request.urlopen(q, timeout=60) as r, open(part, 'ab' if r.status == 206 else 'wb') as f:
                have, start, shown = f.tell(), time.time(), 0
                begun = have
                while chunk := r.read(1 << 20):
                    f.write(chunk)
                    have += len(chunk)
                    if time.time() - shown > .3 or have >= total:
                        shown = time.time()
                        rate = (have - begun) / max(.1, shown - start)
                        print(f'\r  {name}  {100 * have // total:3d}%  {size(have)} / {size(total)}  1초에 {rate / 1e6:.1f}MB   ', end='', flush=True)
        except urllib.error.HTTPError as e:
            print()
            if e.code in (401, 403, 404):
                raise SystemExit(f'  {url}\n  받을 수 없습니다 (번호 {e.code}). 저장소가 바뀌었을 수 있습니다.')
            time.sleep(3)
        except (OSError, urllib.error.URLError) as e:
            print(f'\n  끊겼습니다. 이어서 받습니다. ({e})')
            time.sleep(3)
    print()
    if not os.path.exists(part) or os.path.getsize(part) < total:
        raise SystemExit(f'  {name}: 받지 못했습니다. 인터넷 연결을 확인하고 다시 실행해 주세요. 받은 데서부터 이어서 받습니다.')
    h = hashlib.sha256()
    with open(part, 'rb') as f:
        while block := f.read(1 << 20):
            h.update(block)
    if h.hexdigest() != want:
        os.remove(part)
        raise SystemExit(f'  {name}: 받은 내용이 원래 파일과 다릅니다. 다시 실행해 주세요. 되풀이되면 저장소가 바뀐 것일 수 있습니다.')
    os.replace(part, path)


def tools(state):
    """Node.js와 ffmpeg. winget이 있으면 물어보고 설치한다. 하나라도 설치했으면 True"""
    did = False
    for key, name, package in (('node', 'Node.js', 'OpenJS.NodeJS.LTS'), ('ffmpeg', 'ffmpeg', 'Gyan.FFmpeg')):
        if state[key]:
            continue
        print(f'\n{name}이(가) 없습니다.')
        if shutil.which('winget') and ask(f'winget으로 설치할까요? (winget install {package})'):
            did |= subprocess.run(['winget', 'install', '--id', package, '-e']).returncode == 0
        else:
            print(f'  명령 프롬프트에서 설치할 수 있습니다:  winget install {package}')
    return did


def main():
    if sys.stdout:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    if '-h' in sys.argv or '--help' in sys.argv:
        print(__doc__)
        return 0
    print('노래를 MIDI로: 설치')
    state = look()
    if CHECK:
        return 0
    if not state['gpu']:
        print('\nNVIDIA 그래픽카드가 없으면 노래를 변환할 수 없습니다. 악보를 만들고 고치는 탭은 설치 없이 tool\\app.html을 열어 쓸 수 있습니다.')
        if not ask('그래도 설치를 계속할까요?', False):
            return 1
    again = tools(state)
    if state['gpu'] and not state['torch']:
        kind = build(state['gpu'])
        print(f'\nPyTorch {TORCH} ({kind})를 설치합니다. 2GB 안팎을 받습니다.')
        if ask('설치할까요?') and not pip(f'torch=={TORCH}', f'torchaudio=={TORCH}', '--index-url', f'https://download.pytorch.org/whl/{kind}'):
            print('\nPyTorch를 설치하지 못했습니다. 위의 까닭을 확인하고 다시 실행해 주세요.')
            return 1
        if torch_state() != ('', False) and not torch_state()[1]:
            print('\nPyTorch가 그래픽카드를 쓰지 못합니다. NVIDIA 드라이버를 최신으로 올린 뒤 다시 실행해 주세요.')
    if state['miss'] and not pip('-r', os.path.join(ROOT, 'requirements.txt')):
        print('\n파이썬 패키지를 설치하지 못했습니다. 위의 까닭을 확인하고 다시 실행해 주세요.')
        return 1
    todo = [m for m in FILES if not whole(m[4], m[5])]
    if todo:
        print(f"\n모델을 받습니다. 모두 받으면 {size(sum(n for m in todo for _, n, _ in m[5]))}입니다.")
        if any(m[0] in ('big', 'small') for m in todo):
            print('  정밀하게와 보통으로가 쓰는 DeFormer(Meta)는 비상업용(CC BY-NC 4.0)입니다. 결과를 돈 버는 일에 쓰면 안 됩니다.')
        for kind in ('big', 'small', 'fast'):
            mine = [m for m in todo if m[0] == kind]
            if mine and not ask(f"  '{WAYS[kind]}' 모델도 받을까요? ({size(sum(n for m in mine for _, n, _ in m[5]))})"):
                todo = [m for m in todo if m[0] != kind]
        for _, what, repo, rev, folder, files in todo:
            print(f'\n{what}: {repo}')
            for f in files:
                if not whole(folder, [f]):
                    fetch(repo, rev, folder, *f)
    if not state['mus']:
        print('\n드럼은 이대로도 적을 수 있습니다. 더 정확하게 적으려면(실제 연주 23곡에서 79점 → 84점) 모델을 하나 더 받으세요.')
        print('  1. https://huggingface.co/MuScriptor/muscriptor-medium 에 로그인해서 조건에 동의합니다. 비상업용(CC BY-NC 4.0)입니다.')
        print('  2. Files 탭에서 model.safetensors(1.2GB)와 config.json을 받습니다.')
        print(f'  3. 두 파일을 {MUS} 폴더에 넣습니다.')
    state = look()
    if again:
        print("\n새로 설치한 프로그램은 창을 새로 열어야 보입니다. 이 창을 닫고 '처음 설치.bat'을 한 번 더 실행해 확인해 주세요.")
    elif state['node'] and state['ffmpeg'] and state['torch'] and not state['miss'] and all(whole(m[4], m[5]) for m in FILES if m[0] == 'ear') and any(whole(m[4], m[5]) for m in FILES if m[0] in WAYS):
        print("\n다 됐습니다. '노래를 MIDI로.bat'을 두 번 누르면 시작합니다.")
    else:
        print("\n아직 없는 것이 있습니다. 위의 [없음]을 확인하고 '처음 설치.bat'을 다시 실행해 주세요.")
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print('\n멈췄습니다. 다시 실행하면 이어서 합니다.')
        sys.exit(1)
