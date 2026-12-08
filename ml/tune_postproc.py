"""Tune post-processing (threshold, smoothing, minimum event length) on VALIDATION patients only, then report
held-out TEST performance with the chosen setting and write it into the bundle.

python ml/tune_postproc.py models/bundles/seizure-manas1-small-B [--write]

Criterion (validation): highest event sensitivity with <= 1 false alarm/hour; ties -> fewer false alarms.
'Urgent' (high-confidence) threshold: the lowest threshold whose validation false-alarm rate is <= 0.25/h.
"""
import argparse
import itertools
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
from train import FS, split_of, window_labels  # noqa: E402
from sklearn.metrics import average_precision_score, roc_auc_score  # noqa: E402
from neuroread.ml.inference import detect_events, load_bundle, predict_windows  # noqa: E402


def records(bundle, files):
    out = []
    for m in files:
        x = np.load(m["file"]).astype(np.float32)
        p, starts, _ = predict_windows(bundle.net, x, m["channels"], bundle.table, bundle.device, batch_size=64)
        out.append((p, starts, m["seizures"], m["n_samples"] / FS, m["patient"]))
    return out


def events_metrics(recs, thr, k, mc):
    tp = n = fa = 0
    hours = 0.0
    per_patient = {}
    for p, starts, sz, dur, pid in recs:
        ev = detect_events(p, starts, thr, k_smooth=k, min_consec=mc)
        hours += dur / 3600
        n += len(sz)
        d = sum(any(e["start_s"] <= b and e["end_s"] >= a for e in ev) for a, b in sz)
        f = sum(not any(e["start_s"] <= b + 30 and e["end_s"] >= a - 30 for a, b in sz) for e in ev)
        tp += d
        fa += f
        pp = per_patient.setdefault(pid, [0, 0, 0, 0.0])
        pp[0] += d; pp[1] += len(sz); pp[2] += f; pp[3] += dur / 3600
    return {"threshold": float(thr), "k_smooth": k, "min_consec": mc, "event_sensitivity": tp / max(n, 1),
            "seizures": n, "detected": tp, "false_alarms": fa, "fa_per_hour": fa / max(hours, 1e-9), "hours": hours,
            "per_patient": {k2: {"detected": v[0], "seizures": v[1], "false_alarms": v[2], "fa_per_hour": round(v[2] / max(v[3], 1e-9), 2)}
                            for k2, v in per_patient.items()}}


def window_metrics(recs):
    P = np.concatenate([r[0] for r in recs])
    Y = np.concatenate([window_labels(r[1], r[2]) for r in recs])
    return {"auroc": float(roc_auc_score(Y, P)), "auprc": float(average_precision_score(Y, P)),
            "windows": int(len(P)), "pos_windows": int(Y.sum())}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("bundle")
    ap.add_argument("--data", default="data/chbmit_prep")
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--probs-json", help="tune precomputed predictions (e.g. baseline_probs.json) instead of a bundle")
    a = ap.parse_args()
    if a.probs_json:
        d = json.load(open(a.probs_json))
        conv = lambda rr: [(np.array(r["p"]), np.array(r["starts"]), r["seizures"], r["dur"], r["patient"]) for r in rr]  # noqa: E731
        val_r, test_r = conv(d["val"]), conv(d["test"])
    else:
        b = load_bundle(a.bundle)
        index = json.load(open(os.path.join(a.data, "index.json")))
        val_r = records(b, [m for m in index if split_of(m["patient"]) == "val"])
        test_r = None
    val = val_r
    grid = list(itertools.product(np.round(np.arange(0.3, 0.991, 0.01), 3), (1, 3, 5), (2, 3, 4, 6)))
    res = [events_metrics(val, t, k, mc) for t, k, mc in grid]
    ok = [r for r in res if r["fa_per_hour"] <= 1.0]
    best = max(ok, key=lambda r: (r["event_sensitivity"], -r["fa_per_hour"], -r["threshold"]))
    hi = [r for r in res if r["k_smooth"] == best["k_smooth"] and r["min_consec"] == best["min_consec"]
          and r["fa_per_hour"] <= 0.25 and r["threshold"] >= best["threshold"]]
    high = min(hi, key=lambda r: r["threshold"])["threshold"] if hi else min(0.99, best["threshold"] + 0.1)
    print("VAL best", json.dumps({k: best[k] for k in ("threshold", "k_smooth", "min_consec", "event_sensitivity", "fa_per_hour")}),
          "urgent_thr", high)
    test = test_r if test_r is not None else records(b, [m for m in index if split_of(m["patient"]) == "test"])
    tm = events_metrics(test, best["threshold"], best["k_smooth"], best["min_consec"])
    th = events_metrics(test, high, best["k_smooth"], best["min_consec"])
    wm = window_metrics(test)
    print("TEST window", json.dumps(wm))
    print("TEST event ", json.dumps({k: tm[k] for k in ("event_sensitivity", "detected", "seizures", "false_alarms", "fa_per_hour")}))
    print("TEST urgent", json.dumps({k: th[k] for k in ("event_sensitivity", "detected", "seizures", "false_alarms", "fa_per_hour")}))
    print("TEST per patient", json.dumps(tm["per_patient"]))
    if a.probs_json:
        out = {"model": "Hand-crafted features + HistGradientBoosting", "val": {"operating_point": {k: v for k, v in best.items() if k != "per_patient"}},
               "test": {**wm, "operating_point": {k: v for k, v in tm.items() if k != "per_patient"},
                        "urgent_point": {k: v for k, v in th.items() if k != "per_patient"}, "per_patient": tm["per_patient"]}}
        json.dump(out, open(os.path.join(os.path.dirname(a.probs_json), "baseline_metrics.json"), "w"), indent=1)
        print("written baseline_metrics.json (tuned on validation)")
        return
    if a.write:
        p = os.path.join(a.bundle, "bundle.json")
        meta = json.load(open(p))
        meta["k_smooth"], meta["min_consec"] = best["k_smooth"], best["min_consec"]
        meta["thresholds"] = {"event": best["threshold"], "high": float(high),
                              "review": best["threshold"]}
        meta["metrics"]["val"]["operating_point"] = {k: v for k, v in best.items() if k != "per_patient"}
        meta["metrics"]["test"].update(wm)
        meta["metrics"]["test"]["operating_point"] = {k: v for k, v in tm.items() if k != "per_patient"}
        meta["metrics"]["test"]["urgent_point"] = {k: v for k, v in th.items() if k != "per_patient"}
        meta["metrics"]["test"]["per_patient"] = tm["per_patient"]
        meta["postproc_tuned_on"] = "validation patients only"
        json.dump(meta, open(p, "w"), indent=1)
        print("written", p)


if __name__ == "__main__":
    main()
