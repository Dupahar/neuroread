"""Hand-crafted EEG features + a gradient-boosted tree model scored in pure numpy (no pickle).

Features per 10 s window (microvolts, 200 Hz), per channel: log band powers (delta..gamma), relative band powers,
log line length, log variance, zero-crossing rate -> aggregated over channels (mean, max, min, std) = 52 values.
"""
from __future__ import annotations

import numpy as np
from scipy import signal

FS = 200
BANDS = [(0.5, 4), (4, 8), (8, 13), (13, 30), (30, 70)]


def features(w: np.ndarray) -> np.ndarray:  # w: [n, ch, 2000] microvolts
    f, p = signal.welch(w, fs=FS, nperseg=400, axis=-1)
    bp = np.stack([p[..., (f >= a) & (f < b)].sum(-1) for a, b in BANDS], -1)
    tot = bp.sum(-1, keepdims=True) + 1e-9
    ll = np.abs(np.diff(w, axis=-1)).mean(-1, keepdims=True)
    var = w.var(-1, keepdims=True)
    zc = (np.diff(np.sign(w), axis=-1) != 0).mean(-1, keepdims=True)
    per = np.concatenate([np.log(bp + 1e-9), bp / tot, np.log(ll + 1e-9), np.log(var + 1e-9), zc], -1)
    return np.concatenate([per.mean(1), per.max(1), per.min(1), per.std(1)], -1)


class FeatureGBM:
    def __init__(self, path: str):
        z = np.load(path, allow_pickle=False)
        self.base = float(z["baseline"][0])
        self.trees = [(z[f"t{i}_value"], z[f"t{i}_feat"], z[f"t{i}_thr"], z[f"t{i}_left"], z[f"t{i}_right"],
                       z[f"t{i}_leaf"], z[f"t{i}_mleft"]) for i in range(int(z["n_trees"][0]))]

    def raw_score(self, X: np.ndarray) -> np.ndarray:
        out = np.full(len(X), self.base)
        rows = np.arange(len(X))
        for value, feat, thr, left, right, leaf, mleft in self.trees:
            node = np.zeros(len(X), dtype=np.int64)
            active = ~leaf[node]
            while active.any():
                nd = node[active]
                x = X[rows[active], feat[nd]]
                go_left = np.where(np.isnan(x), mleft[nd], x <= thr[nd])
                node[active] = np.where(go_left, left[nd], right[nd])
                active = ~leaf[node]
            out += value[node]
        return out

    def predict_proba(self, X: np.ndarray) -> np.ndarray:
        return 1.0 / (1.0 + np.exp(-self.raw_score(X)))
