"""DCR-1: recognition-only text-line recognizer.

Input: normalized grayscale text-line crops [B, 1, H, W].
Output: CTC logits [T, B, vocabulary_size].
This module does NOT detect text or understand document layout.
Requires PyTorch >= 2.3.
"""
from __future__ import annotations

import math
import torch
from torch import nn
from torch.nn import functional as F


class ConvNormAct(nn.Sequential):
    def __init__(self, in_ch: int, out_ch: int, kernel: int = 3,
                 stride: tuple[int, int] = (1, 1), groups: int = 1):
        padding = kernel // 2
        super().__init__(
            nn.Conv2d(in_ch, out_ch, kernel, stride=stride,
                      padding=padding, groups=groups, bias=False),
            nn.BatchNorm2d(out_ch),
            nn.GELU(),
        )


class GlyphFeatureBlock(nn.Module):
    """Multi-receptive-field depthwise block for local glyph morphology."""
    def __init__(self, channels: int, expansion: int = 2):
        super().__init__()
        hidden = channels * expansion
        self.norm = nn.BatchNorm2d(channels)
        self.expand = nn.Conv2d(channels, hidden, 1, bias=False)
        self.dw3 = nn.Conv2d(hidden, hidden, 3, padding=1, groups=hidden, bias=False)
        self.dw5 = nn.Conv2d(hidden, hidden, 5, padding=2, groups=hidden, bias=False)
        self.mix = nn.Conv2d(hidden * 2, channels, 1, bias=False)
        self.scale = nn.Parameter(torch.full((1, channels, 1, 1), 1e-2))
        self.act = nn.GELU()

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        h = self.act(self.expand(self.norm(x)))
        local = self.dw3(h)
        wider = self.dw5(h)
        y = self.mix(torch.cat((local, wider), dim=1))
        return x + self.scale * y


class SequenceMixer(nn.Module):
    """Local horizontal convolution + global width-axis attention."""
    def __init__(self, dim: int, heads: int, mlp_ratio: int = 3,
                 dropout: float = 0.1):
        super().__init__()
        self.norm1 = nn.LayerNorm(dim)
        self.local = nn.Conv1d(dim, dim, kernel_size=5, padding=2,
                               groups=dim, bias=False)
        self.attn = nn.MultiheadAttention(dim, heads, dropout=dropout,
                                          batch_first=True)
        self.norm2 = nn.LayerNorm(dim)
        hidden = dim * mlp_ratio
        self.mlp = nn.Sequential(
            nn.Linear(dim, hidden), nn.GELU(), nn.Dropout(dropout),
            nn.Linear(hidden, dim), nn.Dropout(dropout),
        )
        self.drop = nn.Dropout(dropout)

    def forward(self, x: torch.Tensor,
                key_padding_mask: torch.Tensor | None = None) -> torch.Tensor:
        h = self.norm1(x)
        local = self.local(h.transpose(1, 2)).transpose(1, 2)
        attended, _ = self.attn(h + local, h + local, h,
                                key_padding_mask=key_padding_mask,
                                need_weights=False)
        x = x + self.drop(attended)
        return x + self.mlp(self.norm2(x))


class DCR1(nn.Module):
    """Compact CTC recognizer. Width is the sequence axis; height is collapsed."""
    def __init__(self, vocab_size: int, dim: int = 192,
                 sequence_layers: int = 4, heads: int = 4,
                 dropout: float = 0.1):
        super().__init__()
        if dim % heads:
            raise ValueError("dim must be divisible by heads")
        self.stem = nn.Sequential(
            ConvNormAct(1, 48, 3, (2, 2)),
            ConvNormAct(48, 64, 3, (2, 1)),
            ConvNormAct(64, 96, 3, (2, 1)),
            ConvNormAct(96, dim, 3, (1, 1)),
        )
        self.glyph_blocks = nn.Sequential(
            GlyphFeatureBlock(dim), GlyphFeatureBlock(dim),
        )
        self.sequence = nn.ModuleList([
            SequenceMixer(dim, heads, dropout=dropout)
            for _ in range(sequence_layers)
        ])
        self.final_norm = nn.LayerNorm(dim)
        self.classifier = nn.Linear(dim, vocab_size)
        self.dropout = nn.Dropout(dropout)

    def forward(self, images: torch.Tensor,
                lengths: torch.Tensor | None = None) -> tuple[torch.Tensor, torch.Tensor]:
        # images: [B,1,H,W], grayscale normalized to [-1,1].
        features = self.glyph_blocks(self.stem(images))
        # Collapse vertical feature map, retaining horizontal order.
        sequence = features.mean(dim=2).transpose(1, 2)  # [B,T,C]
        sequence = self.dropout(sequence)
        # Explicit positional signal is essential: CTC needs left-to-right order.
        batch, steps, channels = sequence.shape
        position = torch.arange(steps, device=sequence.device, dtype=sequence.dtype).unsqueeze(1)
        scale = torch.exp(
            torch.arange(0, channels, 2, device=sequence.device, dtype=sequence.dtype)
            * (-math.log(10000.0) / channels)
        )
        positional = torch.zeros((steps, channels), device=sequence.device, dtype=sequence.dtype)
        positional[:, 0::2] = torch.sin(position * scale)
        positional[:, 1::2] = torch.cos(position * scale[:positional[:, 1::2].shape[1]])
        sequence = sequence + positional.unsqueeze(0)

        padding_mask = None
        output_lengths = None
        if lengths is not None:
            # Width is downsampled once by stride 2 in the stem.
            output_lengths = torch.div(lengths + 1, 2, rounding_mode="floor")
            positions = torch.arange(sequence.size(1), device=sequence.device)
            padding_mask = positions.unsqueeze(0) >= output_lengths.unsqueeze(1)

        for block in self.sequence:
            sequence = block(sequence, key_padding_mask=padding_mask)

        logits = self.classifier(self.final_norm(sequence))
        return logits.log_softmax(dim=-1).transpose(0, 1), output_lengths


def ctc_greedy_decode(log_probs: torch.Tensor, blank_id: int = 0) -> list[list[int]]:
    """Decode [T,B,C] CTC probabilities without language-model correction."""
    best = log_probs.argmax(dim=-1).transpose(0, 1)
    decoded: list[list[int]] = []
    for row in best:
        tokens: list[int] = []
        previous = blank_id
        for value in row.tolist():
            if value != blank_id and value != previous:
                tokens.append(value)
            previous = value
        decoded.append(tokens)
    return decoded


def make_ctc_loss(blank_id: int = 0) -> nn.CTCLoss:
    return nn.CTCLoss(blank=blank_id, reduction="mean", zero_infinity=True)
