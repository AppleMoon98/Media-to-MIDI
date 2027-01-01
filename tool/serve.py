"""
'노래를 MIDI로' 화면(app.html)을 띄우고 변환을 돌리는 작은 서버. '노래를 MIDI로.bat'이 부른다.

  python tool/serve.py [노래 ...]     켜고(이미 켜져 있으면 그대로) 브라우저로 화면을 연다. 노래를 주면 화면에 넣어 둔다
  python tool/serve.py --here        창을 숨기지 않고 여기서 돌린다. 문제를 찾을 때 쓴다

브라우저의 HTML은 그래픽카드 프로그램을 스스로 켤 수 없어서 이 서버가 사이를 잇는다.
이 컴퓨터(127.0.0.1)에서만 열리고, 화면을 모두 닫고 할 일이 없으면 몇 분 뒤 저절로 꺼진다.
실제 변환은 convert.py가, 음 세기 바꾸기는 write.js가 한다. 검은사막 악보를 만들고 고치는 탭은 서버 없이 브라우저 안에서 다 한다.
'고친 내용' 폴더를 만들어 두면 확인 화면에서 고친 내용을 거기에 모은다(gather). 판정기를 채점하고 가르칠 때 쓰려고 둔 것이라 보통은 필요 없다.
"""
import ctypes, filecmp, hashlib, http.server, importlib.util, json, os, re, shutil, subprocess, sys, tempfile, threading, time, urllib.parse, urllib.request, webbrowser
import convert, level
from convert import PLACE, WET

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SONGS, RESULTS, STEMS, FIXED = (os.path.join(ROOT, d) for d in ('자료', 'results', 'stems', '고친 내용'))
PORTS = range(47815, 47825)
KEY = hashlib.sha1(os.path.normcase(ROOT).encode()).hexdigest()[:8]
LOG = os.path.join(tempfile.gettempdir(), f'song-to-midi-{KEY}.log')
NOTE = os.path.join(tempfile.gettempdir(), f'song-to-midi-{KEY}.port')      # 켜져 있는 서버의 포트 번호
IDLE = 180                  # 화면이 모두 닫히고 할 일도 없으면 이만큼(초) 뒤에 끈다
PAGE = '_듣기.html'
HIDE = {'creationflags': subprocess.CREATE_NO_WINDOW} if os.name == 'nt' else {}      # 부르는 프로그램마다 검은 창이 번쩍이지 않게
PYTHON = next((p for p in [os.path.join(os.path.dirname(sys.executable), 'python.exe')] if os.path.exists(p)), sys.executable)      # 창 없이 켜졌을 때(pythonw)도 보통 파이썬으로 부른다
SOUND = {'.mp3', '.wav', '.flac', '.m4a', '.aac', '.ogg', '.oga', '.opus', '.wma', '.aif', '.aiff', '.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi', '.wmv', '.flv', '.ts'}
FILES = re.compile(r'/(midi|loudness|score|scoreui|sounds|sounds/\w+)\.js')      # 화면이 부르는 코드와 악기 소리


class Bad(Exception):
    """화면에 그대로 보여 줄 까닭"""


def have():
    """모델을 받아 두어서 할 수 있는 것. ear(음 듣기 모델과 PyTorch)가 없으면 아무 방식도 못 한다"""
    there = lambda files: all(map(os.path.exists, files))
    return {'ear': there(convert.EAR) and importlib.util.find_spec('torch') is not None, 'drums': there(convert.KIT), **{kind: there(m[:1]) for kind, m in convert.MODEL.items()}}


def kind_of(folder):
    """결과 폴더의 이름으로 어느 방식인지: big 정밀하게, small 보통으로, fast 빠르게"""
    return next((k for k, (_, tail) in PLACE.items() if tail and folder.endswith(tail)), 'big')


# ---------- 노래 파일 ----------
def inside(folder, name):
    """folder 안의 파일이나 폴더만 받는다. 밖을 가리키면 막는다"""
    home, path = os.path.realpath(folder), os.path.realpath(os.path.join(folder, name))
    if not (path + os.sep).startswith(home + os.sep) or not os.path.exists(path):
        raise Bad('파일을 찾지 못했습니다. 옮겼거나 이름이 바뀌었을 수 있습니다.')
    return path


lengths = {}


def length(path):
    """노래 길이(초). 소리가 없는 파일이면 None"""
    s = os.stat(path)
    key = path, s.st_size, s.st_mtime_ns
    if key not in lengths:
        r = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', path], capture_output=True, text=True, encoding='utf-8', errors='replace', **HIDE)
        try:
            d = json.loads(r.stdout or '{}')
            lengths[key] = float(d['format']['duration']) if d.get('streams') else None
        except (KeyError, ValueError):
            lengths[key] = None
    return lengths[key]


def shelf():
    """자료 폴더(그 안의 폴더 한 겹까지)의 노래"""
    out = []
    for base, dirs, files in os.walk(SONGS):
        if base != SONGS:
            dirs[:] = []
        out += [os.path.relpath(os.path.join(base, f), SONGS) for f in files if os.path.splitext(f)[1].lower() in SOUND]
    return sorted(out, key=str.lower)


def song_name(path):
    return os.path.splitext(os.path.basename(path))[0].strip().rstrip('.')      # convert.py가 결과 폴더에 붙이는 이름과 같다


def take_in(name, stream, size):
    """화면에서 넣은 노래를 자료 폴더에 둔다. 똑같은 파일이 이미 있으면 그것을 쓴다"""
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', os.path.basename(name.replace('\\', '/'))).strip().rstrip('.') or '노래'
    stem, ext = os.path.splitext(name)
    if ext.lower() not in SOUND:
        raise Bad(f'{name}: 노래나 영상 파일이 아닙니다.')
    os.makedirs(SONGS, exist_ok=True)
    fd, temp = tempfile.mkstemp(prefix='.받는 중 ', dir=SONGS)
    try:
        with os.fdopen(fd, 'wb') as f:
            while size > 0:
                chunk = stream.read(min(size, 1 << 20))
                if not chunk:
                    raise Bad(f'{name}: 파일을 끝까지 받지 못했습니다.')
                f.write(chunk)
                size -= len(chunk)
        for old in shelf():
            if os.path.basename(old).lower() == name.lower() and filecmp.cmp(os.path.join(SONGS, old), temp, shallow=False):
                return old
        if length(temp) is None:
            raise Bad(f'{name}: 소리가 들어 있지 않거나 읽을 수 없는 파일입니다.')
        n = 1
        while os.path.exists(os.path.join(SONGS, name)):
            n += 1
            name = f'{stem} ({n}){ext}'
        os.replace(temp, os.path.join(SONGS, name))
        return name
    finally:
        if os.path.exists(temp):
            os.remove(temp)


# ---------- 변환한 곡 ----------
seen = {}


def converted():
    """results 안의 변환한 곡들을 차례로 준다: 음 정보(peek), 폴더, 화면 파일, 만든 때"""
    for base, dirs, files in os.walk(RESULTS):
        pages = [f for f in files if f.endswith(PAGE)]
        if len(pages) != 1:
            continue
        path = os.path.join(base, pages[0])
        s = os.stat(path)
        key = path, s.st_size, s.st_mtime_ns
        if key not in seen:
            try:
                seen[key] = peek(path)
            except (OSError, ValueError, KeyError):
                seen[key] = None                       # 이 도구가 만든 것이 아니거나 망가진 파일
        if seen[key]:
            yield seen[key], os.path.relpath(base, RESULTS), pages[0], s.st_mtime


def results():
    """변환한 곡의 목록. 음 세기는 분포(세기마다 음의 수)로 보내고 화면이 셈한다"""
    out = []
    for info, folder, page, made in converted():
        kind = kind_of(folder)
        out.append({**{k: v for k, v in info.items() if k != 'hits'}, 'folder': folder, 'page': page, 'time': made, 'kind': kind, 'fast': kind == 'fast', 'fixed': os.path.exists(fixed_file(folder))})
    return sorted(out, key=lambda r: -r['time'])


def drums():
    """변환한 곡마다 드럼을 친 때(ms)와 GM 건반. 새로 변환한 것부터. 악보 탭이 어느 노래로 만든 악보인지 찾을 때 쓴다(score.js의 whose)"""
    return [{'folder': folder, 'name': info['name'], 'bpm': info['bpm'], 'hits': info['hits']} for info, folder, page, made in sorted(converted(), key=lambda r: -r[3])]


def drum_level(folder):
    """원곡에서 드럼이 나머지 악기보다 얼마나 큰지(dB). 처음 묻는 곡은 나눈 소리에서 잰다(3초쯤). 나눈 소리를 지웠으면 None"""
    name = os.path.basename(inside(RESULTS, folder))
    kind = kind_of(name)
    song = name.removesuffix(PLACE[kind][1]).removesuffix(WET)
    slow = {'creationflags': subprocess.CREATE_NO_WINDOW | subprocess.BELOW_NORMAL_PRIORITY_CLASS} if os.name == 'nt' else {}
    for k in sorted(PLACE, key=lambda k: k != kind):      # 이 방식으로 나눈 것이 없으면 다른 방식으로 나눈 것
        work = os.path.join(STEMS, song, PLACE[k][0])
        if level.read(work) is None and os.path.exists(os.path.join(work, '조각', 'drums.flac')):
            subprocess.run([PYTHON, os.path.join(HERE, 'level.py'), work], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **slow)
        if (got := level.read(work)) is not None:
            return got
    return None


def peek(path):
    """확인 화면에서 음 정보만 읽는다. 뒤에 붙은 원곡 소리는 커서 읽지 않는다"""
    with open(path, encoding='utf-8') as f:
        text = ''
        while '</script>' not in text[text.find('id="data">') + 1:] or 'id="data">' not in text:
            more = f.read(1 << 18)
            if not more:
                raise ValueError
            text += more
    d = json.loads(text.split('id="data">', 1)[1].split('</script>', 1)[0])
    vel = [0] * 128
    for v in [n[3] for n in d['notes']] + [n[2] for n in d['drums']]:
        vel[v] += 1
    return {'name': d['title'], 'length': d['dur'], 'bpm': d['beat']['bpm'], 'notes': len(d['notes']), 'drums': len(d['drums']), 'hits': [[round(n[0] * 1000), n[1]] for n in d['drums']], 'vel': vel, 'loud': d.get('loud') or {'way': 'keep', 'skip': 0}, 'tool': d.get('tool'), 'wet': bool(d.get('wet')), 'parts': sorted({d['stems'][n[5]] for n in d['notes']})}


def review(path):
    """확인 화면을 지금 모양으로 보여 준다. 저장해 둔 화면에서 음과 소리만 꺼내 새 틀에 끼우므로, 예전에 변환한 곡에서도 새 기능을 쓸 수 있다"""
    with open(path, encoding='utf-8') as f:
        old = f.read()
    part = lambda name: old.split(f'id="{name}">', 1)[1].split('</script>', 1)[0]
    try:
        fill = {'/*DATA*/': part('data'), '/*AUDIO*/': part('audio'), '/*MORE*/': part('more') if 'id="more">' in old else 'null'}      # more(버린 음과 소리결)는 예전에 만든 화면에는 없다
    except IndexError:
        return old.encode()                              # 이 도구가 만든 화면이 아니면 그대로
    fill['<!--TITLE-->'] = re.sub('[<>&]', ' ', os.path.basename(path)[:-len(PAGE)])
    for mark, code in (('/*MIDI*/', 'midi.js'), ('/*SOUND*/', 'sounds.js')):
        with open(os.path.join(HERE, code), encoding='utf-8') as f:
            fill[mark] = f.read()
    with open(os.path.join(HERE, 'page.html'), encoding='utf-8') as f:
        return re.sub('|'.join(map(re.escape, fill)), lambda m: fill[m[0]], f.read()).encode()


def loud_of(d):
    way, skip = d.get('way', 'keep'), d.get('skip', 0)
    if way not in ('keep', 'top', 'all') or type(skip) is not int or not 0 <= skip <= 90:
        raise Bad('음 세기 값이 이상합니다.')
    return way, skip if way == 'top' else 0


def resave(folder, loud):
    path, (way, skip) = inside(RESULTS, folder), loud_of(loud)
    r = subprocess.run(['node', os.path.join(HERE, 'write.js'), path, way, str(skip)], capture_output=True, text=True, encoding='utf-8', errors='replace', **HIDE)
    if r.returncode:
        raise Bad('저장하지 못했습니다. ' + r.stderr.strip()[-300:])


# ---------- 고친 내용 모으기 ----------
fixing = threading.Lock()


def fixed_file(folder):
    """결과 폴더의 고친 내용이 모이는 파일. 결과 폴더를 다른 곳으로 옮겨도 같은 파일이 되게 이름만 본다"""
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', re.split(r'[\\/]', folder.rstrip('\\/'))[-1]).strip().rstrip('.')
    return os.path.join(FIXED, (name or 'results') + '.json')      # results 바로 아래에 있는 화면이면 이름이 없다


def gather(folder, record):
    """
    확인 화면에서 저장할 때 고친 내용을 '고친 내용' 폴더에 모은다. 그 폴더가 있을 때만 화면이 보낸다. 나중에 음 고르기를 채점하고 가르치는 데 쓴다. 노래마다 파일 하나이고 보통 방식과 빠른 방식은 따로다.
    같은 변환 결과를 다시 고쳐 저장하면 새것으로 바꾸고(id가 같다), 다시 변환한 결과를 고친 것은 따로 적는다. 고친 것이 없으면 전에 모은 그것을 뺀다.
      notes  변환기가 고른 음과 버린 음 모두: [시작, 끝, 건반, 세기, 확률, 악기, 버린 음인가, 지금 뺀 음인가, 지금 악기]. 악기는 stems의 번호
      heard  1초마다 무엇을 들어 봤나. 1 원곡, 2 MIDI 모두, 4 MIDI의 일부 악기만, 이것들을 더한 숫자. 0인 곳의 음은 맞는지 모르는 것으로 쳐야 한다
    """
    if not os.path.isdir(FIXED):
        raise Bad("'고친 내용' 폴더가 없습니다.")
    path, rows = fixed_file(folder), record['notes']
    if not all(isinstance(n, list) and len(n) == 9 for n in rows):
        raise ValueError
    name, edits = os.path.basename(path)[:-5], sum(n[6] != n[7] or n[5] != n[8] for n in rows)
    kind = kind_of(name)
    song = name.removesuffix(PLACE[kind][1]).removesuffix(WET)
    try:
        with open(os.path.join(STEMS, song, PLACE[kind][0], '정보.json'), encoding='utf-8') as f:
            info = json.load(f)
    except (OSError, ValueError):
        info = {}                                        # 나눈 소리를 지운 곡. 고친 내용만으로도 쓸 수 있다
    with fixing:
        try:
            with open(path, encoding='utf-8') as f:
                old = json.load(f)['saves']
        except FileNotFoundError:
            old = []
        except (ValueError, KeyError, TypeError):
            os.replace(path, path + '.못 읽음')            # 손으로 고치다 망가진 파일. 덮어쓰지 않고 옆에 둔다
            old = []
        saves = [s for s in old if s['id'] != record['id']]
        gone = len(saves) < len(old)
        if edits:
            saves.append({**record, 'time': time.strftime('%Y-%m-%d %H:%M:%S'), 'folder': folder, 'mark': info.get('song'), 'file': info.get('file'), 'model': info.get('model')})
        if saves:
            with open(path + '.part', 'w', encoding='utf-8') as f:
                json.dump({'song': song, 'kind': kind, 'fast': kind == 'fast', 'saves': saves}, f, ensure_ascii=False, separators=(',', ':'))
            os.replace(path + '.part', path)
        elif gone:
            os.remove(path)
        songs = sum(f.endswith('.json') for f in os.listdir(FIXED))
    return {'edits': edits, 'gone': gone and not edits, 'songs': songs}


# ---------- 변환 줄 세우기 ----------
class Desk:
    """화면에 보여 줄 모든 것. 바뀔 때마다 no를 올리고 기다리던 화면들을 깨운다"""

    def __init__(self):
        self.cond, self.no, self.rev = threading.Condition(threading.RLock()), 0, 0
        self.tray, self.jobs, self.pages, self.left = [], [], 0, time.time()      # left: 마지막 화면이 닫힌 때
        self.next, self.proc, self.last = 1, None, None      # last: 방금 끝난 일. 화면이 한 번 알린다

    def changed(self):
        with self.cond:
            self.no += 1
            self.cond.notify_all()

    def view(self):
        with self.cond:
            return {'now': time.time(), 'kinds': list(PLACE), 'wet': True, 'have': have(), 'gather': os.path.isdir(FIXED), 'rev': self.rev, 'last': self.last, 'tray': self.tray, 'jobs': [{k: v for k, v in j.items() if k != 'path'} for j in self.jobs]}

    def put(self, name):
        path = inside(SONGS, name)
        sec = length(path)
        if sec is None:
            raise Bad(f'{os.path.basename(name)}: 소리가 들어 있지 않거나 읽을 수 없는 파일입니다.')
        with self.cond:
            if not any(t['file'] == name for t in self.tray):
                self.tray.append({'file': name, 'name': song_name(path), 'length': sec})
        self.changed()

    def start(self, kind, drums, loud, wet=False):
        way, skip = loud_of(loud)
        with self.cond:
            if not self.tray:
                raise Bad('먼저 노래를 넣어 주세요.')
            paths = [inside(SONGS, t['file']) for t in self.tray]      # 하나라도 없으면 아무것도 시작하지 않는다
            for t, path in zip(self.tray, paths):
                self.jobs.append({'id': self.next, 'file': t['file'], 'name': t['name'], 'length': t['length'], 'path': path, 'kind': kind, 'fast': kind == 'fast', 'drums': bool(drums), 'wet': bool(wet), 'way': way, 'skip': skip, 'state': 'wait', 'step': None, 'done': 0, 'total': 1, 'began': None, 'text': ''})
                self.next += 1
            self.tray = []
        self.changed()

    def job(self, no):
        for j in self.jobs:
            if j['id'] == no:
                return j
        raise Bad('이미 없어진 일입니다.')

    def cancel(self, no):
        with self.cond:
            j = self.job(no)
            if j['state'] == 'run' and self.proc:
                j['state'] = 'cancel'
                subprocess.run(['taskkill', '/PID', str(self.proc.pid), '/T', '/F'], capture_output=True, **HIDE)
            elif j['state'] != 'run':
                self.jobs.remove(j)
        self.changed()

    def again(self, no, kind=None):
        with self.cond:
            j = self.job(no)
            if j['state'] == 'stop':
                j.update(state='wait', text='', step=None, done=0, total=1, **({'kind': kind, 'fast': kind == 'fast'} if kind else {}))
        self.changed()

    def busy(self):
        return any(j['state'] in ('wait', 'run') for j in self.jobs)

    def work(self):
        """기다리는 노래를 하나씩 변환한다"""
        while True:
            with self.cond:
                while not (j := next((j for j in self.jobs if j['state'] == 'wait'), None)):
                    self.cond.wait()
                j.update(state='run', began=time.time(), step='준비', stepped=time.time())
            self.changed()
            ctypes.windll.kernel32.SetThreadExecutionState(0x80000001)      # 변환하는 동안 컴퓨터가 잠들지 않게
            try:
                self.run(j)
            except Exception as e:                                        # 한 곡이 잘못돼도 다음 곡은 이어서 한다
                j.update(state='stop', text=f'변환하지 못했습니다. ({e})')
            finally:
                ctypes.windll.kernel32.SetThreadExecutionState(0x80000000)
            with self.cond:
                self.last = {'id': j['id'], 'name': j['name'], 'how': j['state']}
                if j['state'] in ('done', 'cancel'):
                    self.jobs.remove(j)
                self.rev += 1
            self.changed()

    def run(self, j):
        cmd = [PYTHON, '-u', os.path.join(HERE, 'convert.py'), j['path'], '--json', '--quiet', '--loud', f"{j['way']}:{j['skip']}" if j['way'] == 'top' else j['way']]
        cmd += {'small': ['--small'], 'fast': ['--fast']}.get(j['kind'], []) + ['--no-drums'] * (not j['drums']) + ['--wet'] * j['wet']
        with tempfile.TemporaryFile() as err:
            p = self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=err, stdin=subprocess.DEVNULL, text=True, encoding='utf-8', errors='replace', cwd=ROOT, **HIDE)
            made = why = None
            for line in p.stdout:
                try:
                    d = json.loads(line)
                except ValueError:
                    continue
                with self.cond:
                    if 'step' in d:
                        if d['step'] != j['step']:
                            j['stepped'] = time.time()
                        j.update(step=d['step'], done=d['done'], total=max(1, d['total']))
                    made, why = d.get('made', made), d if 'stop' in d else why
                self.changed()
            code = p.wait()
            err.seek(0)
            tail = err.read().decode('utf-8', 'replace').strip().splitlines()[-1:]
        self.proc = None
        if j['state'] == 'cancel':
            sweep(j)
        elif made:
            j['state'] = 'done'
        else:
            text = why['stop'] if why else '변환 프로그램이 멈췄습니다. ' + (tail[0][:300] if tail else f'(번호 {code})')
            j.update(state='stop', text=text, short=bool(why and why.get('short')), mid=bool(why and why.get('small')), quick=bool(why and why.get('fast')))


def sweep(j):
    """도중에 멈춘 변환이 남긴 반쪽 파일을 치운다"""
    home = os.path.join(STEMS, song_name(j['path']))
    work = os.path.normpath(os.path.join(home, PLACE[j['kind']][0]))
    parts = os.path.join(work, '조각')
    for d in (work, parts):
        for f in os.listdir(d) if os.path.isdir(d) else []:
            if f == '원본.wav' or f.endswith('.part'):
                try:
                    os.remove(os.path.join(d, f))
                except OSError:
                    pass
    if os.path.isdir(parts) and not os.path.exists(os.path.join(work, '정보.json')):      # 나누기를 끝내지 못한 조각은 다시 쓸 수 없다
        shutil.rmtree(parts, ignore_errors=True)
    for d in (work, home):
        if os.path.isdir(d) and not os.listdir(d):
            os.rmdir(d)


def asked(d):
    """화면이 고른 방식. 고르지 않았으면 None. fast는 보통 방식이 생기기 전에 열어 둔 화면이 보낸다"""
    kind = d.get('kind') or {True: 'fast', False: 'big'}.get(d.get('fast'))
    if kind not in (None, *PLACE):
        raise ValueError
    return kind


def watch(desk):
    """화면이 모두 닫히고 할 일도 없으면 끈다"""
    while True:
        time.sleep(5)
        if not desk.pages and not desk.busy() and time.time() - desk.left > IDLE:
            try:
                os.remove(NOTE)
            finally:
                os._exit(0)


def graphics():
    """비어 있는 그래픽 메모리(GB). 화면이 보일 때만 물어 온다. 늘 묻고 있으면 게임이 끊길 수 있다"""
    try:
        r = subprocess.run(['nvidia-smi', '--query-gpu=memory.free', '--format=csv,noheader,nounits', '-i', '0'], capture_output=True, text=True, timeout=10, **HIDE)
        return {'free': round(int(r.stdout.split()[0]) / 1024, 1)}
    except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
        return {}


# ---------- 화면과 주고받기 ----------
class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    desk = None

    def log_message(self, *a):
        pass

    def mine(self, writing):
        """다른 웹사이트가 이 서버를 몰래 부르지 못하게 한다"""
        port = self.server.server_address[1]
        homes = {f'127.0.0.1:{port}', f'localhost:{port}'}
        origin = self.headers.get('Origin')
        return self.headers.get('Host') in homes and (origin is None or origin in {'http://' + h for h in homes}) and (not writing or self.headers.get('X-Song') == '1')

    def reply(self, data, kind='application/json', code=200, **head):
        body = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode()
        self.send_response(code)
        for k, v in {'Content-Type': kind, 'Content-Length': str(len(body)), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', **head}.items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urllib.parse.unquote(urllib.parse.urlsplit(self.path).path)
        if not self.mine(False):
            return self.reply({'bad': '이 주소로는 열 수 없습니다.'}, code=403)
        try:
            if path == '/':
                with open(os.path.join(HERE, 'app.html'), 'rb') as f:
                    self.reply(f.read(), 'text/html; charset=utf-8')
            elif FILES.fullmatch(path):
                with open(inside(HERE, path[1:]), 'rb') as f:
                    self.reply(f.read(), 'text/javascript; charset=utf-8')
            elif path == '/api/ping':
                self.reply({'app': 'song-to-midi', 'root': ROOT, 'gather': os.path.isdir(FIXED)})
            elif path == '/api/live':
                self.live()
            elif path == '/api/stay':                       # 확인 화면만 열어 두고 다듬는 동안에도 꺼지지 않게, 그 화면이 1분마다 부른다
                self.desk.left = time.time()
                self.reply({})
            elif path == '/api/gpu':
                self.reply(graphics())
            elif path == '/api/shelf':
                self.reply([{'file': f, 'name': song_name(f), 'length': length(os.path.join(SONGS, f))} for f in shelf()])
            elif path == '/api/results':
                self.reply(results())
            elif path == '/api/drums':
                self.reply(drums())
            elif path.startswith('/results/'):
                file = inside(RESULTS, path[len('/results/'):])
                kind = {'.html': 'text/html; charset=utf-8', '.mid': 'audio/midi'}.get(os.path.splitext(file)[1].lower())
                if not kind or not os.path.isfile(file):
                    raise Bad('열 수 없는 파일입니다.')
                if file.endswith(PAGE):
                    return self.reply(review(file), kind)
                with open(file, 'rb') as f:
                    self.reply(f.read(), kind)
            else:
                self.reply({'bad': '없는 주소입니다.'}, code=404)
        except Bad as e:
            self.reply({'bad': str(e)}, code=404)
        except (ConnectionError, TimeoutError):
            pass

    def live(self):
        """바뀔 때마다 지금 모습을 화면에 보낸다. 연결이 끊기면 화면이 닫힌 것이다"""
        self.send_response(200)
        for k, v in {'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'Connection': 'close'}.items():
            self.send_header(k, v)
        self.end_headers()
        self.close_connection = True
        desk = self.desk
        with desk.cond:
            desk.pages += 1
        try:
            told = -1
            while True:
                with desk.cond:
                    if desk.no == told:
                        desk.cond.wait(15)
                    fresh, told = desk.no != told, desk.no
                self.wfile.write(b'data: ' + json.dumps(desk.view(), ensure_ascii=False).encode() + b'\n\n' if fresh else b': \n\n')
                self.wfile.flush()
                time.sleep(.2)
        except (ConnectionError, TimeoutError, OSError):
            pass
        finally:
            with desk.cond:
                desk.pages -= 1
                desk.left = time.time()

    def do_POST(self):
        url, size, desk = urllib.parse.urlsplit(self.path), int(self.headers.get('Content-Length') or 0), self.desk
        if not self.mine(True):
            self.close_connection = True
            return self.reply({'bad': '이 주소로는 할 수 없습니다.'}, code=403)
        try:
            if url.path == '/api/upload':
                try:
                    file = take_in(urllib.parse.parse_qs(url.query).get('name', [''])[0], self.rfile, size)
                except Bad:
                    self.close_connection = True      # 받다 만 것이 다음 요청에 섞이지 않게 끊는다
                    raise
                desk.put(file)
                return self.reply({'file': file})
            if size > (1 << 24 if url.path == '/api/fixed' else 1 << 20):      # 고친 내용에는 그 곡의 음이 모두 들어 있다(5천 음에 0.3MB)
                self.close_connection = True
                raise ValueError
            d = json.loads(self.rfile.read(size) or b'{}')
            if url.path == '/api/put':
                for f in d['files']:
                    desk.put(f)
            elif url.path == '/api/take':
                with desk.cond:
                    desk.tray = [t for t in desk.tray if t['file'] != d['file']]
                desk.changed()
            elif url.path == '/api/start':
                desk.start(asked(d) or 'big', d['drums'], d['loud'], d.get('wet', False))
            elif url.path == '/api/cancel':
                desk.cancel(d['id'])
            elif url.path == '/api/again':
                desk.again(d['id'], asked(d))
            elif url.path == '/api/loud':
                resave(d['folder'], d['loud'])
                desk.rev += 1
                desk.changed()
            elif url.path == '/api/fixed':
                told = gather(d['folder'], d['record'])
                desk.rev += 1
                desk.changed()
                return self.reply(told)
            elif url.path == '/api/level':
                return self.reply({'drums': drum_level(d['folder'])})
            elif url.path == '/api/open':
                path = inside(RESULTS, d.get('folder', ''))
                mids = [f for f in os.listdir(path) if f.endswith('_합주5.mid')]
                subprocess.Popen(f'explorer /select,"{os.path.join(path, mids[0])}"' if mids else ['explorer', path])
            else:
                return self.reply({'bad': '없는 주소입니다.'}, code=404)
            self.reply({})
        except Bad as e:
            self.reply({'bad': str(e)}, code=400)
        except (KeyError, TypeError, ValueError, AttributeError):
            self.reply({'bad': '요청을 알아듣지 못했습니다.'}, code=400)
        except ConnectionError:
            pass
        except OSError as e:
            self.reply({'bad': f'파일을 다루지 못했습니다. ({e.strerror or e})'}, code=500)


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False             # 윈도우에서는 켜 두면 이미 쓰는 번호에도 겹쳐 열린다

    def handle_error(self, request, client):
        if not isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError)):
            super().handle_error(request, client)


def serve():
    for port in PORTS:
        try:
            server = Server(('127.0.0.1', port), Handler)
            break
        except OSError:
            continue
    else:
        raise SystemExit('쓸 수 있는 포트가 없습니다.')
    desk = Handler.desk = Desk()
    for job in (desk.work, lambda: watch(desk)):
        threading.Thread(target=job, daemon=True).start()
    with open(NOTE, 'w') as f:
        f.write(str(port))
    print(f'http://127.0.0.1:{port}/', flush=True)
    server.serve_forever()


# ---------- 켜기 ----------
def alive():
    """이 폴더의 서버가 켜져 있으면 그 주소"""
    try:
        with open(NOTE) as f:
            url = f'http://127.0.0.1:{int(f.read())}/'
        with urllib.request.urlopen(url + 'api/ping', timeout=2) as r:
            d = json.loads(r.read())
        return url if d.get('app') == 'song-to-midi' and os.path.normcase(d.get('root', '')) == os.path.normcase(ROOT) else None
    except (OSError, ValueError):
        return None


def start(songs):
    lost = [n for n, why in (('ffmpeg', ''), ('ffprobe', ''), ('node', '')) if not shutil.which(n)]
    if lost:
        print(f"{', '.join(lost)} 이(가) 없습니다. '처음 설치.bat'을 실행하면 무엇이 필요한지 알려 줍니다.")
        return 1
    print('화면을 여는 중입니다...')
    url = alive()
    if not url:
        hidden = os.path.join(os.path.dirname(sys.executable), 'pythonw.exe')
        with open(LOG, 'w', encoding='utf-8') as log:
            subprocess.Popen([hidden if os.path.exists(hidden) else sys.executable, os.path.abspath(__file__), '--here'], stdin=subprocess.DEVNULL, stdout=log, stderr=log, cwd=ROOT, creationflags=subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP, env={**os.environ, 'PYTHONIOENCODING': 'utf-8'})
        if os.path.exists(NOTE):
            os.remove(NOTE)                 # 갑자기 꺼진 서버가 남긴 것
        end = time.time() + 20
        while not (url := alive()):
            if time.time() > end:
                with open(LOG, encoding='utf-8', errors='replace') as log:
                    print('프로그램을 켜지 못했습니다.\n' + log.read()[-1500:])
                return 1
            time.sleep(.2)
    failed = 0
    for s in songs:
        try:
            with open(s, 'rb') as f:
                q = urllib.request.Request(url + 'api/upload?name=' + urllib.parse.quote(os.path.basename(s)), f, {'X-Song': '1', 'Content-Length': str(os.path.getsize(s))})
                urllib.request.urlopen(q).read()
        except urllib.error.HTTPError as e:
            failed = 1
            print(json.loads(e.read()).get('bad', s))
        except OSError as e:
            failed = 1
            print(f'{s}: 열지 못했습니다. ({e.strerror})')
    webbrowser.open(url)
    return failed


if __name__ == '__main__':
    if sys.stdout:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    if '--here' in sys.argv:
        serve()
    else:
        sys.exit(start([a for a in sys.argv[1:] if not a.startswith('--')]))
