"""
DeFormer를 그래픽 메모리 8GB에서 돌리기.

원래 코드(lib/deformer)는 12조각을 한꺼번에 풀어내느라 4초짜리 소리에도 20GB 넘게 쓴다. 조각끼리, 또 주의(attention)
계산의 줄끼리는 서로 섞이지 않으므로 나눠서 차례로 계산해도 결과가 같다. 여기서는 그 부분만 바꿔 끼운다: 큰 모델 5.1GB,
작은 모델 3.5GB. lib/deformer는 고치지 않는다.
"""
import torch
from deformer.model import blocks, deformer, layers

ROWS = 48               # 합치기 단계에서 한 번에 계산할 주파수 줄
NUMBERS = 24_000_000    # 주의와 MLP에서 한 번에 다룰 숫자. 더 키우면 메모리가 넘쳐 오히려 열 배 느려진다


def _fuse(self, x, skip):
    B, C, Fr, T = x.shape
    h = torch.stack([x, skip], dim=1).permute(0, 3, 1, 4, 2).reshape(B * Fr, 2 * T, C)
    out = []
    for i in range(0, B * Fr, ROWS):
        g = self.mlp(self.attn(h[i:i + ROWS]))
        n = g.shape[0]
        out.append(self.proj(g.view(n, 2, T, C).permute(0, 2, 1, 3).reshape(n, T, 2 * C)))
    return torch.cat(out).view(B, Fr, T, C).permute(0, 3, 1, 2)


def _decode(self, x, levels, rows_per_item, summed_readout=False):
    outs = []
    for k in range(rows_per_item):              # 묶음은 [곡, 조각] 순서라 k번째 조각은 x[k::조각 수]
        h = x[k::rows_per_item]
        for fusion, up, (skip, sizes, sizes_in) in zip(self.fusions, self.upsamplers, reversed(levels)):
            h = fusion(h, skip)
            h = (up.slots[k] if isinstance(up, blocks.PerSlotReadout) else up)(h, sizes, sizes_in)
        outs.append(h.float())
    return torch.stack(outs, dim=1).flatten(0, 1)


def _attention(self, x):
    step = max(1, NUMBERS // (x.shape[1] * x.shape[2]))
    for i in range(0, x.shape[0], step):
        part = x[i:i + step]
        part += self.attn(self.norm(part), self.ids)
    return x


def _mlp(self, x):
    for y in ([x[i, k] for i in range(x.shape[0]) for k in range(x.shape[1])] if x.dim() == 5 else [x]):
        step = max(1, NUMBERS // (4 * y[0].numel()))
        for i in range(0, y.shape[0], step):
            part = y[i:i + step]
            part += self.mlp(self.norm(part))
    return x


def apply():
    """듣기 전용(torch.no_grad)으로만 쓴다. 제자리에서 고쳐 쓰므로 학습에는 맞지 않는다."""
    blocks.JointFusionLayer._fuse = _fuse
    deformer.DeFormer._decode = _decode
    layers.ResidualAttention.forward = _attention
    layers.ResidualMLP.forward = _mlp
