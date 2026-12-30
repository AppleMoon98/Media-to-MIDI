# 함께 들어 있거나 받아 쓰는 것의 라이선스

**비상업용(CC BY-NC 4.0)인 것이 섞여 있습니다.** 이 도구와 그 결과를 돈 버는 일에 쓰면 안 됩니다.

## 이 저장소에 들어 있는 다른 사람의 코드와 자료

| 자리 | 무엇 | 저작권자 | 라이선스 |
|---|---|---|---|
| `tool/lib/deformer` | [DeFormer](https://github.com/facebookresearch/DeFormer) 코드 | Meta Platforms, Inc. | **CC BY-NC 4.0 (비상업용)** |
| `tool/lowmem.py` | DeFormer의 계산을 나눠 하도록 고쳐 쓴 것 | (위와 같음) | **CC BY-NC 4.0 (비상업용)** |
| `tool/lib/demucs` | [Demucs](https://github.com/adefossez/demucs) 코드 | Meta Platforms, Inc. | MIT |
| `tool/lib/julius` | [Julius](https://github.com/adefossez/julius) 코드 | Alexandre Défossez | MIT |
| `tool/lib/dettato` | [Dettato](https://github.com/kobimusic/dettato) 코드 | KobiMusic | Apache 2.0 |
| `tool/lib/muscriptor` | [MuScriptor](https://github.com/muscriptor/muscriptor) 코드 | Kyutai x Mirelo | MIT |
| `tool/lib/mido` | [Mido](https://github.com/mido/mido) 코드 | Ole Martin Bjørndalen | MIT |
| `engine/weights.f32` | [Basic Pitch](https://github.com/spotify/basic-pitch) 신경망의 값 | Spotify AB | Apache 2.0 (`engine/LICENSE-basic-pitch.txt`) |
| `tool/sounds`의 피아노, 하프, 바이올린, 첼로, 콘트라베이스, 플루트, 클라리넷, 호른, 마림바, 종 | [VSCO 2 Community Edition](https://github.com/sgossner/VSCO-2-CE)의 녹음 | Versilian Studios | CC0 1.0 (자유 이용) |
| `tool/sounds`의 통기타, 전기 기타, 베이스 | [FreePats](https://freepats.zenvoid.org/)의 녹음 (Spanish classical guitar, FSBS Electric Guitar Clean #1, Bass Guitar YR) | FreePats | CC0 1.0 (자유 이용) |
| `tool/sounds`의 드럼과 타악기 | [VCSL](https://github.com/sgossner/VCSL)의 녹음 | Versilian Studios | CC0 1.0 (자유 이용) |

`tool/lib`의 코드는 쓰지 않는 파일을 뺀 것 말고는 고치지 않았습니다. 라이선스 전문은 각 폴더의 `LICENSE`에 있습니다. `tool/sounds`의 녹음은 필요한 음만 골라 자르고 높이와 크기를 맞췄습니다. 통기타, 전기 기타, 베이스, 드럼의 파일은 [BDO Music Composer](https://github.com/CocoaMist/BDO_Music_Composer)가 릴리스에 올려 둔 CC0 소리 묶음에서 받았습니다. 게임에서 꺼낸 소리는 들어 있지 않습니다.

## 설치할 때 받는 모델 (이 저장소에는 없습니다)

| 모델 | 하는 일 | 라이선스 |
|---|---|---|
| [facebook/DeFormer](https://huggingface.co/facebook/DeFormer) (`deformer_m.pt`, `deformer_s.pt`) | 악기 나누기 (정밀하게, 보통으로) | **CC BY-NC 4.0 (비상업용)** |
| [adefossez/HTDemucs](https://huggingface.co/adefossez/HTDemucs) | 악기 나누기 (빠르게) | MIT |
| [kobimusic/dettato](https://huggingface.co/kobimusic/dettato) | 음 듣기 | Apache 2.0 |
| [kobimusic/dettato-grouper](https://huggingface.co/kobimusic/dettato-grouper) | 악기 정하기 | Apache 2.0 |
| [kobimusic/dettato-drums](https://huggingface.co/kobimusic/dettato-drums) | 드럼 | Apache 2.0 |
| [MuScriptor/muscriptor-medium](https://huggingface.co/MuScriptor/muscriptor-medium) (선택) | 드럼을 더 정확하게 | **CC BY-NC 4.0 (비상업용)**, 로그인하고 조건에 동의해야 받을 수 있음 |

## 직접 가르친 판정기

`tool/judge.json`(어느 음이 진짜인지, 어디서 끝나는지)과 `engine/judge.f32`(박자를 찾을 때 쓰는 엔진의 판정기)는 이 프로젝트에서 가르쳤습니다. 가르치는 데 쓴 자료는 들어 있지 않습니다.

- BabySlakh: [Slakh2100](http://www.slakh.com/)의 일부. Manilow, Wichern, Seetharaman, Le Roux, "Cutting Music Source Separation Some Slakh", WASPAA 2019. CC BY 4.0
- 공개된 악기 소리(FluidR3_GM, MusyngKite, FatBoy, TimGM6mb)로 만든 시험곡

드럼을 고르는 문턱은 실제 연주 23곡(MDB Drums)으로 정했습니다.

## 검은사막 악보 파일의 형식

`tool/score.js`는 BDO Music Composer를 참고했습니다. 펄어비스와 무관한 비공식 도구입니다.

> MIT License
>
> Copyright (c) 2026 CocoaMist
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
