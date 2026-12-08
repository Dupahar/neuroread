"""MANAS backbone + task heads used for fine-tuning and inference."""
from __future__ import annotations

import json
import os

import torch
import torch.nn as nn
import torch.nn.functional as F

from .manas import Manas1Config, Manas1Model


def zscore_t(x: torch.Tensor) -> torch.Tensor:
    """Per-channel, per-window z-score exactly as the MANAS model card prescribes."""
    return (x - x.mean(-1, keepdim=True)) / (x.std(-1, keepdim=True, correction=1) + 1e-6)


BANDS_HZ = ((1, 4), (4, 8), (8, 13), (13, 30), (30, 70))
_HANN: dict = {}


def amp_tokens(raw_uv: torch.Tensor, version: int = 1) -> torch.Tensor:
    """Signal cues the z-scored MANAS input cannot see, per (1 s patch, channel), aligned with MANAS patches
    (200 samples, stride 180). v1: log-std, log-line-length -> [B,P,C,2].
    v2: + log total power and relative delta/theta/alpha/beta/gamma power -> [B,P,C,8]."""
    patches = raw_uv.unfold(-1, 200, 180)                      # [B, C, P, 200]
    sd = patches.std(-1)
    ll = patches.diff(dim=-1).abs().mean(-1)
    feats = [(torch.log1p(sd) - 3.0) / 1.5, (torch.log1p(ll) - 1.5) / 1.5]
    if version >= 2:
        key = (patches.device, patches.dtype)
        if key not in _HANN:
            _HANN[key] = torch.hann_window(200, device=patches.device, dtype=patches.dtype)
        x = patches - patches.mean(-1, keepdim=True)
        pw = torch.fft.rfft(x * _HANN[key], dim=-1).abs() ** 2   # 1 Hz bins at 200 Hz / 200 samples
        bands = torch.stack([pw[..., a:b].sum(-1) for a, b in BANDS_HZ], -1)
        tot = bands.sum(-1, keepdim=True) + 1e-6
        feats.append((torch.log(tot.squeeze(-1)) - 10.0) / 3.0)
        rel = bands / tot
        feats += [rel[..., i] * 2 - 0.5 for i in range(rel.shape[-1])]
    f = torch.stack(feats, -1)
    return f.permute(0, 2, 1, 3).contiguous()


class AttnPoolHead(nn.Module):
    """Attention pooling over all (patch, channel) tokens -> logit.

    Returns token attention so the UI can show which channels/seconds drove a flag.
    With amp_feats, per-token amplitude features are added before pooling."""

    def __init__(self, dim: int, hidden: int = 256, n_out: int = 1, dropout: float = 0.2, n_amp: int = 0):
        super().__init__()
        self.n_amp = n_amp
        self.amp = nn.Sequential(nn.Linear(n_amp, dim), nn.GELU(), nn.Linear(dim, dim)) if n_amp else None
        self.norm = nn.LayerNorm(dim)
        self.score = nn.Linear(dim, 1)
        self.mlp = nn.Sequential(nn.Linear(2 * dim, hidden), nn.GELU(), nn.Dropout(dropout), nn.Linear(hidden, n_out))

    def forward(self, feats: torch.Tensor, amp: torch.Tensor | None = None):  # feats [B, P, C, D], amp [B, P, C, 2]
        B, P, C, D = feats.shape
        t = feats.reshape(B, P * C, D)
        if self.amp is not None:
            t = t + self.amp(amp.reshape(B, P * C, self.n_amp).to(t.dtype))
        t = self.norm(t)
        a = torch.softmax(self.score(t).squeeze(-1).float(), dim=-1).to(t.dtype)  # [B, N]
        pooled = torch.cat([(a.unsqueeze(-1) * t).sum(1), t.mean(1)], dim=-1)
        return self.mlp(pooled), a.reshape(B, P, C)


class NeuroReadNet(nn.Module):
    def __init__(self, config: Manas1Config, tasks: tuple[str, ...] = ("seizure",), amp_feats: int = 0):
        super().__init__()
        self.amp_feats = int(amp_feats)          # 0 = none, 1 = amplitude, 2 = amplitude + spectral
        n_amp = {0: 0, 1: 2, 2: 8}[self.amp_feats]
        self.backbone = Manas1Model(config)
        self.heads = nn.ModuleDict({t: AttnPoolHead(config.hidden_size, n_amp=n_amp) for t in tasks})

    def forward(self, eeg_uv: torch.Tensor, positions: torch.Tensor, task: str = "seizure"):
        """eeg_uv: raw (filtered) microvolts [B, C, samples]; z-scoring for MANAS happens here."""
        feats = self.backbone(zscore_t(eeg_uv), positions)
        amp = amp_tokens(eeg_uv.float(), self.amp_feats) if self.amp_feats else None
        logit, attn = self.heads[task](feats, amp)
        return logit.squeeze(-1), attn

    # ------------------------------------------------------------------ fine-tuning helpers
    def param_groups(self, lr_backbone: float, lr_head: float, layer_decay: float = 0.75, weight_decay: float = 0.05):
        """Layer-wise learning-rate decay: top encoder layers adapt more than the patch embedding."""
        layers = self.backbone.encoder.layers
        n = len(layers)
        groups = [{"params": [p for p in self.heads.parameters() if p.requires_grad], "lr": lr_head, "weight_decay": weight_decay}]
        for i, layer in enumerate(layers):
            ps = [p for p in layer.parameters() if p.requires_grad]
            if ps:
                groups.append({"params": ps, "lr": lr_backbone * layer_decay ** (n - 1 - i), "weight_decay": weight_decay})
        rest = [p for name, p in self.backbone.named_parameters()
                if p.requires_grad and not name.startswith("encoder.layers.")]
        if rest:
            groups.append({"params": rest, "lr": lr_backbone * layer_decay ** n, "weight_decay": weight_decay})
        return groups

    def freeze_below(self, n_trainable_top: int):
        """Freeze embedding + all but the top N encoder layers (used for the 400M medium model on 8 GB)."""
        for p in self.backbone.parameters():
            p.requires_grad = False
        layers = self.backbone.encoder.layers
        for layer in layers[len(layers) - n_trainable_top:]:
            for p in layer.parameters():
                p.requires_grad = True
        for p in self.backbone.encoder.final_norm.parameters():
            p.requires_grad = True


def load_backbone_config(src_dir: str) -> tuple[Manas1Config, dict]:
    cfg = json.load(open(os.path.join(src_dir, "config.json"), encoding="utf-8"))
    table = cfg.get("electrode_positions", {})
    keep = {k: cfg[k] for k in ("hidden_size", "num_hidden_layers", "num_attention_heads") if k in cfg}
    return Manas1Config(**keep, electrode_positions=table), table


def load_pretrained(src_dir: str, tasks=("seizure",), amp_feats: int = 0) -> tuple[NeuroReadNet, dict]:
    """Build NeuroReadNet and load the released MANAS encoder weights (safetensors, no code execution)."""
    from safetensors.torch import load_file

    config, table = load_backbone_config(src_dir)
    net = NeuroReadNet(config, tasks, amp_feats=amp_feats)
    sd = load_file(os.path.join(src_dir, "model.safetensors"))
    missing, unexpected = net.backbone.load_state_dict(sd, strict=False)
    if missing:
        raise RuntimeError(f"Backbone weights missing keys: {missing[:5]}...")
    return net, table


def focal_bce(logits: torch.Tensor, y: torch.Tensor, gamma: float = 1.5, pos_weight: float = 1.0) -> torch.Tensor:
    p = torch.sigmoid(logits)
    ce = F.binary_cross_entropy_with_logits(logits, y, reduction="none",
                                            pos_weight=torch.tensor(pos_weight, device=logits.device))
    pt = p * y + (1 - p) * (1 - y)
    return (ce * (1 - pt) ** gamma).mean()
