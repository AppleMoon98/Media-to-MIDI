"""
C 소스를 컴파일한다.   준비: pip install ziglang

  python engine/compile.py            engine.wasm        박자를 찾을 때 쓰는 엔진
  python engine/compile.py --native   engine_native.*    판정기를 가르칠 때 쓰는 이 컴퓨터용 라이브러리(가르치는 코드는 들어 있지 않다)

C 파일(engine.c, repair.c, notes.c)을 고쳤을 때만 필요하다.
"""
import os, platform, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
SOURCES = ['engine.c', 'repair.c', 'notes.c']


def zig(out, *flags):
    new = 'new-' + out                      # 끝난 뒤에 바꿔 끼운다: 도는 중인 프로그램이 반쪽 파일을 읽지 않게
    subprocess.run([sys.executable, '-m', 'ziglang', 'cc', '-O3', '-ffast-math', *flags, '-o', new, *SOURCES, '-lm'], cwd=HERE, check=True)
    os.replace(os.path.join(HERE, new), os.path.join(HERE, out))
    print(out, os.path.getsize(os.path.join(HERE, out)), 'bytes')


if '--native' in sys.argv:
    system = platform.system()
    if system == 'Windows':
        zig('engine_native.dll', '-march=native', '-shared')
    else:
        zig('engine_native.' + ('dylib' if system == 'Darwin' else 'so'), '-march=native', '-shared', '-fPIC')
else:
    zig('engine.wasm', '-target', 'wasm32-wasi', '-mexec-model=reactor', '-msimd128', '-Wl,--strip-all')
