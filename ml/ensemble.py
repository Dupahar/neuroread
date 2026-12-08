"""Build a MANAS + feature-model ensemble. Weight and post-processing are chosen on VALIDATION patients only;
held-out TEST metrics are then reported and stored.

python ml/ensemble.py models/bundles/seizure-manas1-small-B --out models/bundles/seizure-ensemble-small-B
"""
import argparse
import itertools
import json
import os
import shutil
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
from train import split_of  # noqa: E402
from tune_postproc import events_metrics, records, window_metrics  # noqa: E402
from neuroread.ml.inference import load_bundle, sha256_file  # noqa: E402


def mix(manas, feat, w):
    out = []
    for (p1, s1, sz, dur, pid), f in zip(manas, feat):
        p2 = np.asarray(f["p"])
        assert len(p2) == len(p1) and f["patient"] == pid, "window grids differ"
        out.append((w * p1 + (1 - w) * p2, s1, sz, dur, pid))
    return out


def choose(recs):
    grid = itertools.product(np.round(np.arange(0.3, 0.991, 0.01), 3), (1, 3, 5), (2, 3, 4, 6))
    res = [events_metrics(recs, t, k, mc) for t, k, mc in grid]
    ok = [r for r in res if r["fa_per_hour"] <= 1.0] or res
    best = max(ok, key=lambda r: (r["event_sensitivity"], -r["fa_per_hour"], -r["threshold"]))
    hi = [r for r in res if r["k_smooth"] == best["k_smooth"] and r["min_consec"] == best["min_consec"]
          and r["fa_per_hour"] <= 0.25 and r["threshold"] >= best["threshold"]]
    high = min(hi, key=lambda r: r["threshold"])["threshold"] if hi else min(0.99, best["threshold"] + 0.1)
    return best, float(high)


def strip(r):
    return {k: v for k, v in r.items() if k != "per_patient"}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("bundle")
    ap.add_argument("--out", required=True)
    ap.add_argument("--probs", default="models/bundles/baseline_probs.json")
    ap.add_argument("--gbm", default="models/bundles/feature_gbm.npz")
    ap.add_argument("--data", default="data/chbmit_prep")
    a = ap.parse_args()
    b = load_bundle(a.bundle)
    feat = json.load(open(a.probs))
    index = json.load(open(os.path.join(a.data, "index.json")))
    by = {k: [m for m in index if split_of(m["patient"]) == k] for k in ("val", "test")}
    mv, mt = records(b, by["val"]), records(b, by["test"])

    table, cands = [], []
    for w in (0.0, 0.25, 0.4, 0.5, 0.6, 0.75, 1.0):
        rv = mix(mv, feat["val"], w)
        best, high = choose(rv)
        wv = window_metrics(rv)
        cands.append((w, best, high, wv))
        table.append({"w_manas": w, "val_auprc": round(wv["auprc"], 4), "val_auroc": round(wv["auroc"], 4),
                      "val_sens": round(best["event_sensitivity"], 3), "val_fa_h": round(best["fa_per_hour"], 3)})
        print("VAL", json.dumps(table[-1]), flush=True)
    # validation criterion: event sensitivity at <=1 FA/h, then window AUPRC
    w, best, high, wv = max(cands, key=lambda c: (round(c[1]["event_sensitivity"], 3), c[3]["auprc"]))
    rt = mix(mt, feat["test"], w)
    tm = events_metrics(rt, best["threshold"], best["k_smooth"], best["min_consec"])
    th = events_metrics(rt, high, best["k_smooth"], best["min_consec"])
    twm = window_metrics(rt)
    print("CHOSEN w_manas", w, json.dumps(strip(best)), "urgent", high)
    print("TEST window", json.dumps(twm))
    print("TEST event ", json.dumps({k: tm[k] for k in ("event_sensitivity", "detected", "seizures", "false_alarms", "fa_per_hour")}))
    print("TEST urgent", json.dumps({k: th[k] for k in ("event_sensitivity", "detected", "seizures", "false_alarms", "fa_per_hour")}))
    print("TEST per patient", json.dumps(tm["per_patient"]))

    os.makedirs(a.out, exist_ok=True)
    for fn in ("weights.safetensors", "config.json"):
        shutil.copy(os.path.join(a.bundle, fn), os.path.join(a.out, fn))
    shutil.copy(a.gbm, os.path.join(a.out, "feature_gbm.npz"))
    meta = json.load(open(os.path.join(a.bundle, "bundle.json")))
    meta["name"] = "NeuroRead seizure detector (MANAS + EEG-feature ensemble)"
    meta["ensemble"] = {"w_manas": w, "feature_model": "hand-crafted EEG features + gradient boosting (pickle-free npz)",
                        "gbm_sha256": sha256_file(os.path.join(a.out, "feature_gbm.npz")), "weight_search": table,
                        "manas_bundle": os.path.basename(a.bundle)}
    meta["k_smooth"], meta["min_consec"] = best["k_smooth"], best["min_consec"]
    meta["thresholds"] = {"event": best["threshold"], "high": high, "review": best["threshold"]}
    meta["metrics"] = {"val": {**wv, "operating_point": strip(best)},
                       "test": {**twm, "operating_point": strip(tm), "urgent_point": strip(th), "per_patient": tm["per_patient"]},
                       "history": meta["metrics"].get("history")}
    meta["postproc_tuned_on"] = "validation patients only"
    json.dump(meta, open(os.path.join(a.out, "bundle.json"), "w"), indent=1)
    print("saved", a.out)


if __name__ == "__main__":
    main()
