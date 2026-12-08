"""Classic baseline for the benchmark: hand-crafted EEG features + gradient boosting, same split & metrics.
python ml/baseline.py --out models/bundles/baseline_metrics.json"""
import argparse
import json
import os
import sys

import numpy as np
from scipy import signal
from sklearn.ensemble import HistGradientBoostingClassifier

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
from train import FS, WIN, SPLIT, metrics_from_records, split_of, window_labels  # noqa: E402
from neuroread.eeg.montage import CANONICAL  # noqa: E402

BANDS = [(0.5, 4), (4, 8), (8, 13), (13, 30), (30, 70)]


def features(w):  # w: [n, ch, 2000] microvolts
    f, p = signal.welch(w, fs=FS, nperseg=400, axis=-1)
    bp = np.stack([p[..., (f >= a) & (f < b)].sum(-1) for a, b in BANDS], -1)        # [n, ch, 5]
    tot = bp.sum(-1, keepdims=True) + 1e-9
    ll = np.abs(np.diff(w, axis=-1)).mean(-1, keepdims=True)                          # line length
    var = w.var(-1, keepdims=True)
    zc = (np.diff(np.sign(w), axis=-1) != 0).mean(-1, keepdims=True)
    per = np.concatenate([np.log(bp + 1e-9), bp / tot, np.log(ll + 1e-9), np.log(var + 1e-9), zc], -1)  # [n, ch, 13]
    return np.concatenate([per.mean(1), per.max(1), per.min(1), per.std(1)], -1)        # [n, 52]


def export_gbm(clf, path):
    """Pickle-free export: every tree's node arrays + the baseline score (see neuroread.ml.featgbm)."""
    arrs = {"baseline": np.asarray(clf._baseline_prediction, dtype=np.float64).ravel(), "n_trees": np.array([len(clf._predictors)])}
    for i, (pred,) in enumerate(clf._predictors):
        n = pred.nodes
        arrs[f"t{i}_value"] = n["value"].astype(np.float64)
        arrs[f"t{i}_feat"] = n["feature_idx"].astype(np.int64)
        arrs[f"t{i}_thr"] = n["num_threshold"].astype(np.float64)
        arrs[f"t{i}_left"] = n["left"].astype(np.int64)
        arrs[f"t{i}_right"] = n["right"].astype(np.int64)
        arrs[f"t{i}_leaf"] = n["is_leaf"].astype(bool)
        arrs[f"t{i}_mleft"] = n["missing_go_to_left"].astype(bool)
    np.savez_compressed(path, **arrs)


def file_windows(x, step_s):
    st = np.arange(0, x.shape[1] - WIN + 1, int(step_s * FS))
    return st, x[:, st[:, None] + np.arange(WIN)[None]].transpose(1, 0, 2)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data/chbmit_prep")
    ap.add_argument("--out", default="models/bundles/baseline_metrics.json")
    a = ap.parse_args()
    index = json.load(open(os.path.join(a.data, "index.json")))
    by = {k: [m for m in index if split_of(m["patient"]) == k] for k in ("train", "val", "test")}
    X, Y = [], []
    rng = np.random.default_rng(0)
    for m in by["train"]:
        if m["channels"] != CANONICAL:
            continue
        x = np.load(m["file"]).astype(np.float32)
        st, w = file_windows(x, 5)
        y = window_labels(st / FS, m["seizures"])
        keep = (y == 1) | (rng.random(len(y)) < 0.25)   # subsample negatives
        X.append(features(w[keep])), Y.append(y[keep])
    X, Y = np.concatenate(X), np.concatenate(Y)
    print("train", X.shape, "pos", int(Y.sum()))
    clf = HistGradientBoostingClassifier(max_iter=400, learning_rate=0.05, class_weight="balanced", random_state=0)
    clf.fit(X, Y)
    export_gbm(clf, os.path.join(os.path.dirname(a.out), "feature_gbm.npz"))

    def recs(files):
        out = []
        for m in files:
            x = np.load(m["file"]).astype(np.float32)
            idx = [CANONICAL.index(c) for c in m["channels"]] if m["channels"] != CANONICAL else None
            st, w = file_windows(x, 5)
            out.append((clf.predict_proba(features(w))[:, 1], st / FS, m["seizures"], m["n_samples"] / FS, m["patient"]))
        return out

    rv, rt = recs(by["val"]), recs(by["test"])
    json.dump({split: [{"p": r[0].round(5).tolist(), "starts": r[1].tolist(), "seizures": r[2], "dur": r[3], "patient": r[4]}
                       for r in rr] for split, rr in (("val", rv), ("test", rt))},
              open(os.path.join(os.path.dirname(a.out), "baseline_probs.json"), "w"))
    val = metrics_from_records([r[:4] for r in rv])
    thr = val["operating_point"]["threshold"]
    test = metrics_from_records([r[:4] for r in rt], thr)
    res = {"model": "Hand-crafted features + HistGradientBoosting",
           "val": {k: val[k] for k in ("auroc", "auprc", "operating_point")},
           "test": {k: test[k] for k in ("auroc", "auprc", "operating_point", "windows", "pos_windows")}}
    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    json.dump(res, open(a.out, "w"), indent=1)
    print("VAL", json.dumps({k: res["val"][k] for k in ("auroc", "auprc")}), json.dumps(res["val"]["operating_point"]))
    print("TEST", json.dumps({k: res["test"][k] for k in ("auroc", "auprc")}), json.dumps(res["test"]["operating_point"]))


if __name__ == "__main__":
    main()
