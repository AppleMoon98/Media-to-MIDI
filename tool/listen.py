"""
Dettato로 듣기. 소리마다 88건반의 "막 시작했다 / 울리는 중이다 / 끝났다" 확률을 0.02초 간격으로 받아 한 파일에 담는다.
convert.py가 부른다. 이 파일을 읽어 음을 고르는 일은 judge.js가 한다.

파일 모양: 첫 줄은 JSON 머리글 {"ear": 엔진 이름, "sounds": [[소리 이름, 칸 수], ...], 그 밖에 적어 둘 것},
그 뒤는 압축한 uint16 숫자. 소리마다 시작, 울림, 끝의 지도(칸 수 x 88)가 차례로 놓인다.
"""
import json, os, subprocess, zlib
import numpy as np

EAR = 'dettato-1'          # 엔진이나 파일 모양을 바꾸면 이 이름도 바꾼다. 전에 들어 둔 파일을 다시 쓰지 않게 된다
FAINT = 260                # 이보다 작은 확률(0.004)은 0으로 적는다. 파일이 훨씬 작아진다


def load(models, dev=None):
    """들을 준비. models/dettato/ 의 모델을 쓴다. 그래픽 메모리는 0.8GB면 된다"""
    import torch
    os.environ['DETTATO_WEIGHTS'] = models
    from dettato.transcriber import Transcriber

    class Ear(Transcriber):
        def windows(self, *a, **k):
            for w in super().windows(*a, **k):
                self.tick()
                yield w

    ear = Ear.from_pretrained(dev or ('cuda' if torch.cuda.is_available() else 'cpu'))
    ear.tick = lambda: None
    return ear


def to16k(y, rate=44100):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-f', 'f32le', '-ar', str(rate), '-ac', '1', '-i', '-', '-ar', '16000', '-f', 'f32le', '-'], input=np.asarray(y, np.float32).tobytes(), capture_output=True)
    if r.returncode:
        raise RuntimeError(r.stderr.decode(errors='replace')[:300])
    return np.frombuffer(r.stdout, np.float32).copy()


def windows(y):
    """8초 창을 2초씩 옮기며 듣는다. 모두 몇 번인가"""
    return len(range(0, int(len(y) * 16 / 44.1) + 64000, 32000))


def listen(ear, sounds, out, tell=lambda done, total: None, mark=EAR, **more):
    """sounds: {이름: 한 줄 소리(44.1kHz)}. 들은 것을 out에 쓴다. mark는 엔진 이름, more는 머리글에 함께 적어 둘 것"""
    steps = [0, sum(map(windows, sounds.values()))]

    def tick():
        steps[0] += 1
        tell(min(steps), steps[1])
    ear.tick = tick
    head, pack, body = {'ear': mark, 'sounds': [], **more}, zlib.compressobj(3), []
    for name, y in sounds.items():
        m = ear.run(to16k(y), batch=1)[0]
        # 한 건반에 두 악기가 겹친 것(목소리 1, 2)은 하나로 본다
        maps = [np.maximum(m['onset'], m['onset2']), np.maximum(m['frame'], m['frame2']), m['offset']]
        head['sounds'].append([name, len(maps[0])])
        for x in maps:
            v = np.round(x * 65535).astype('<u2')
            v[v < FAINT] = 0
            body.append(pack.compress(v.tobytes()))
    body.append(pack.flush())
    with open(out + '.part', 'wb') as f:
        f.write(json.dumps(head).encode() + b'\n')
        f.writelines(body)
    os.replace(out + '.part', out)


def about(path):
    """들어 둔 파일의 머리글. 없거나 읽을 수 없으면 빈 것"""
    try:
        with open(path, 'rb') as f:
            return json.loads(f.readline())
    except (OSError, ValueError):
        return {}


def heard(path, mark=EAR):
    """이 엔진으로 끝까지 들어 둔 파일인가"""
    return about(path).get('ear') == mark
