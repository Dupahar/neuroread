"""Inference engine shared by evaluation and the product.

A *bundle* is a directory containing:
  weights.safetensors  - full NeuroReadNet state dict (backbone + heads)
  config.json          - MANAS config incl. electrode position table
  bundle.json          - task, window/step, decision thresholds, metrics, provenance, sha256 of weights
"""
from __future__ import annotations

import hashlib
import json
import os
import threading
from dataclasses import dataclass

import numpy as np
import torch

from ..eeg.io import Prepared, make_windows
from ..eeg.montage import bipolar_positions_cm
from .model import NeuroReadNet, load_backbone_config

WIN_S, STEP_S = 10.0, 5.0


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def pick_device() -> torch.device:
    return torch.device("cuda") if torch.cuda.is_available() else torch.device("cpu")


@torch.no_grad()
def predict_windows(net: NeuroReadNet, x: np.ndarray, ch_names: list[str], table: dict, device: torch.device,
                    task: str = "seizure", win_s: float = WIN_S, step_s: float = STEP_S, batch_size: int = 32):
    """x: [ch, samples] canonical montage at 200 Hz (microvolts). Returns (probs [n], starts_s [n], chan_attn [n, ch])."""
    wins, starts = make_windows(x, win_s, step_s, normalise=False)  # the net z-scores internally
    if len(wins) == 0:
        return np.zeros(0), np.zeros(0), np.zeros((0, len(ch_names)))
    pos = torch.from_numpy(bipolar_positions_cm(ch_names, table)).to(device)
    probs, attns = [], []
    use_amp = device.type == "cuda"
    for i in range(0, len(wins), batch_size):
        xb = torch.from_numpy(wins[i:i + batch_size]).to(device)
        pb = pos.unsqueeze(0).expand(xb.shape[0], -1, -1)
        with torch.autocast(device_type=device.type, dtype=torch.bfloat16, enabled=use_amp):
            logit, attn = net(xb, pb, task)
        probs.append(torch.sigmoid(logit.float()).cpu().numpy())
        attns.append(attn.float().sum(1).cpu().numpy())  # sum over patches -> per channel
    return np.concatenate(probs), starts, np.concatenate(attns)


def smooth(p: np.ndarray, k: int = 3) -> np.ndarray:
    if k <= 1 or len(p) < k:
        return p
    pad = k // 2
    q = np.pad(p, (pad, pad), mode="edge")
    return np.convolve(q, np.ones(k) / k, mode="valid")


def detect_events(probs: np.ndarray, starts: np.ndarray, thr: float, win_s: float = WIN_S,
                  k_smooth: int = 3, min_consec: int = 2, merge_gap_s: float = 10.0) -> list[dict]:
    """Smoothed probability above threshold for >= min_consec windows -> event [start_s, end_s]."""
    if len(probs) == 0:
        return []
    s = smooth(probs, k_smooth)
    above = s >= thr
    events, i = [], 0
    while i < len(above):
        if above[i]:
            j = i
            while j + 1 < len(above) and above[j + 1]:
                j += 1
            if j - i + 1 >= min_consec:
                events.append({"start_s": float(starts[i]), "end_s": float(starts[j] + win_s),
                               "peak": float(probs[i:j + 1].max()), "i0": i, "i1": j})
            i = j + 1
        else:
            i += 1
    merged: list[dict] = []
    for e in events:
        if merged and e["start_s"] - merged[-1]["end_s"] <= merge_gap_s:
            m = merged[-1]
            m["end_s"], m["peak"], m["i1"] = e["end_s"], max(m["peak"], e["peak"]), e["i1"]
        else:
            merged.append(e)
    return merged


@dataclass
class Bundle:
    net: NeuroReadNet
    table: dict
    meta: dict
    device: torch.device
    gbm: object = None          # optional FeatureGBM for the ensemble


def predict_bundle(bundle: "Bundle", x: np.ndarray, ch_names: list[str], task: str = "seizure"):
    """MANAS probabilities, optionally ensembled with the feature model: p = w*p_manas + (1-w)*p_features."""
    meta = bundle.meta
    win_s, step_s = meta.get("win_s", WIN_S), meta.get("step_s", STEP_S)
    probs, starts, attn = predict_windows(bundle.net, x, ch_names, bundle.table, bundle.device, task, win_s, step_s)
    ens = meta.get("ensemble")
    if bundle.gbm is not None and ens and len(probs):
        from .featgbm import features

        wins, _ = make_windows(x, win_s, step_s, normalise=False)
        pf = np.concatenate([bundle.gbm.predict_proba(features(wins[i:i + 256])) for i in range(0, len(wins), 256)])
        w = float(ens["w_manas"])
        probs = w * probs + (1 - w) * pf
    return probs, starts, attn


_lock = threading.Lock()
_cache: dict[str, Bundle] = {}


def load_bundle(bundle_dir: str, device: torch.device | None = None, verify: bool = True) -> Bundle:
    """Load once per process; verify weight integrity against the hash recorded at training time."""
    from safetensors.torch import load_file

    with _lock:
        if bundle_dir in _cache:
            return _cache[bundle_dir]
        meta = json.load(open(os.path.join(bundle_dir, "bundle.json"), encoding="utf-8"))
        wpath = os.path.join(bundle_dir, "weights.safetensors")
        if verify and meta.get("weights_sha256") and sha256_file(wpath) != meta["weights_sha256"]:
            raise RuntimeError("Model weights failed integrity check (sha256 mismatch). Refusing to load.")
        config, table = load_backbone_config(bundle_dir)
        net = NeuroReadNet(config, tuple(meta.get("tasks", ["seizure"])), amp_feats=int(meta.get("amp_feats", 0)))
        net.load_state_dict(load_file(wpath), strict=True)
        device = device or pick_device()
        net.to(device).eval()
        gbm = None
        if meta.get("ensemble"):
            from .featgbm import FeatureGBM

            gpath = os.path.join(bundle_dir, "feature_gbm.npz")
            if verify and meta["ensemble"].get("gbm_sha256") and sha256_file(gpath) != meta["ensemble"]["gbm_sha256"]:
                raise RuntimeError("Feature model failed integrity check (sha256 mismatch). Refusing to load.")
            gbm = FeatureGBM(gpath)
        b = Bundle(net=net, table=table, meta=meta, device=device, gbm=gbm)
        _cache[bundle_dir] = b
        return b


def analyse(bundle: Bundle, prep: Prepared) -> dict:
    """Full AI first read for one study. Output is JSON-serialisable and stored with the study."""
    meta = bundle.meta
    task = meta.get("task", "seizure")
    thr = meta["thresholds"]
    probs, starts, attn = predict_bundle(bundle, prep.data, prep.ch_names, task)
    events = detect_events(probs, starts, thr["event"], meta.get("win_s", WIN_S),
                           meta.get("k_smooth", 3), meta.get("min_consec", 2))
    win = meta.get("win_s", WIN_S)
    for e in events:
        k = e["i0"] + int(np.argmax(probs[e["i0"]:e["i1"] + 1]))
        e["peak_s"] = round(float(starts[k] + win / 2), 1)   # centre of the most confident window
        a = attn[e["i0"]:e["i1"] + 1].mean(0)
        a = a / (a.sum() + 1e-9)
        top = np.argsort(-a)[:4]
        e["channels"] = [prep.ch_names[t] for t in top]
        e["channel_weights"] = [round(float(a[t]), 3) for t in top]
        e["confidence"] = "high" if e["peak"] >= thr["high"] else "moderate"
        del e["i0"], e["i1"]

    max_p = float(probs.max()) if len(probs) else 0.0
    max_s = round(float(starts[int(np.argmax(probs))] + win / 2), 1) if len(probs) else None
    if any(e["confidence"] == "high" for e in events):
        priority, reason = "urgent", "At least one flagged segment is high-confidence."
    elif events:
        priority, reason = "review", "Segments were flagged with moderate confidence."
    elif max_p >= thr["review"]:
        priority, reason = "review", ("A single brief window crossed the threshold but was too short to count as a segment. "
                                      "Check that part of the recording.")
    else:
        priority, reason = "routine", "Nothing crossed the AI threshold. Routine does not mean normal: read the full recording."
    burden_s = sum(e["end_s"] - e["start_s"] for e in events)
    return {
        "task": task,
        "model": {"name": meta.get("name"), "version": meta.get("version"), "backbone": meta.get("backbone"),
                  "weights_sha256": meta.get("weights_sha256")},
        "priority": priority,                 # urgent | review | routine
        "priority_reason": reason,
        "max_probability": round(max_p, 4),
        "max_probability_s": max_s,          # centre of the most suspicious window
        "n_events": len(events),
        "event_burden_s": round(burden_s, 1),
        "events": events,
        "timeline": {"starts_s": [round(float(s), 2) for s in starts], "probs": [round(float(p), 4) for p in probs],
                     "win_s": meta.get("win_s", WIN_S)},
        "thresholds": thr,
        "disclaimer": "AI output is decision support only. Every study requires review and signature by a neurologist.",
    }
