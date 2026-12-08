"""Fine-tune a MANAS backbone for seizure detection on CHB-MIT (patient-wise split) and export a bundle.

python ml/train.py --backbone models/manas1-small --out models/bundles/seizure-manas1-small --epochs 8
python ml/train.py --backbone models/manas1-medium --out models/bundles/seizure-manas1-medium --trainable-top 8 --bs 16

Evaluation is on held-out *patients* (never seen in training). Threshold is chosen on validation patients only.
"""
import argparse
import datetime as dt
import json
import math
import os
import random
import shutil
import sys
import time

import numpy as np
import torch
from sklearn.metrics import average_precision_score, roc_auc_score

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
from neuroread.eeg.io import zscore  # noqa: E402
from neuroread.eeg.montage import CANONICAL, bipolar_positions_cm  # noqa: E402
from neuroread.ml.inference import detect_events, predict_windows, sha256_file  # noqa: E402
from neuroread.ml.model import focal_bce, load_pretrained  # noqa: E402

FS, WIN = 200, 2000
# chb01 and chb21 are the same subject -> kept together in train.
SPLIT = {
    "test": ["chb03", "chb05", "chb08", "chb10", "chb19", "chb23"],
    "val": ["chb02", "chb14", "chb20"],
}


def split_of(pid):
    for k, v in SPLIT.items():
        if pid in v:
            return k
    return "train"


class Windows(torch.utils.data.Dataset):
    """Training windows from files that have all 18 canonical channels."""

    def __init__(self, files, root):
        self.items, self.arrs, self.root = [], {}, root
        for fi, m in enumerate(files):
            n = m["n_samples"]
            sz = [(int(s * FS), int(e * FS)) for s, e in m["seizures"]]
            # positives: >= 50% overlap with a seizure, 1 s stride
            for s, e in sz:
                for st in range(max(0, s - WIN // 2), min(n - WIN, e - WIN // 2) + 1, FS):
                    self.items.append((fi, st, 1))
            # negatives: 10 s stride, at least 60 s away from any seizure (ambiguous peri-ictal excluded)
            for st in range(0, n - WIN + 1, 10 * FS):
                if all(st + WIN < s - 60 * FS or st > e + 60 * FS for s, e in sz):
                    self.items.append((fi, st, 0))
        self.files = files
        self.labels = np.array([y for _, _, y in self.items])

    def arr(self, fi):
        if fi not in self.arrs:
            self.arrs[fi] = np.load(os.path.join(self.root, self.files[fi]["file"]), mmap_mode="r")
        return self.arrs[fi]

    def __len__(self):
        return len(self.items)

    def __getitem__(self, i):
        fi, st, y = self.items[i]
        x = np.asarray(self.arr(fi)[:, st:st + WIN], dtype=np.float32)  # raw microvolts; the net z-scores
        sd = x.std(-1, keepdims=True) + 1e-6
        x = x + np.random.randn(*x.shape).astype(np.float32) * 0.05 * sd   # light noise augmentation
        x = x * np.float32(np.exp(np.random.uniform(-0.15, 0.15)))         # +-15% gain jitter (amplifier differences)
        return torch.from_numpy(x), torch.tensor(float(y))


def window_labels(starts, seizures):
    return np.array([any(min(s + 10, e) - max(s, b) >= 5 for b, e in seizures) for s in starts], dtype=float)


def metrics_from_records(recs, thr=None):
    """recs: list of (probs, starts_s, seizures, duration_s). Window AUROC/AUPRC + event-level metrics.
    thr=None -> sweep thresholds and choose the operating point (used on validation only)."""
    P = np.concatenate([r[0] for r in recs])
    Y = np.concatenate([window_labels(r[1], r[2]) for r in recs])
    out = {"windows": int(len(P)), "pos_windows": int(Y.sum()),
           "auroc": float(roc_auc_score(Y, P)) if 0 < Y.sum() < len(Y) else float("nan"),
           "auprc": float(average_precision_score(Y, P)) if Y.sum() > 0 else float("nan")}

    def event_metrics(t):
        tp = n_sz = fa = 0
        hours = 0.0
        for p, starts, sz, dur in recs:
            ev = detect_events(p, starts, t)
            hours += dur / 3600
            n_sz += len(sz)
            tp += sum(any(e["start_s"] <= b2 and e["end_s"] >= a2 for e in ev) for a2, b2 in sz)
            fa += sum(not any(e["start_s"] <= b2 + 30 and e["end_s"] >= a2 - 30 for a2, b2 in sz) for e in ev)
        return {"threshold": float(t), "event_sensitivity": tp / max(n_sz, 1), "seizures": n_sz,
                "detected": tp, "false_alarms": fa, "fa_per_hour": fa / max(hours, 1e-9), "hours": hours}

    if thr is None:
        grid = [event_metrics(t) for t in np.round(np.arange(0.2, 0.96, 0.025), 3)]
        out["sweep"] = grid
        # operating point: highest sensitivity with <= 1 false alarm / hour, else best trade-off
        ok = [g for g in grid if g["fa_per_hour"] <= 1.0]
        best = max(ok, key=lambda g: (g["event_sensitivity"], -g["fa_per_hour"])) if ok else             max(grid, key=lambda g: g["event_sensitivity"] - 0.1 * g["fa_per_hour"])
        out["operating_point"] = best
    else:
        out["operating_point"] = event_metrics(thr)
    return out


def evaluate(net, files, root, table, device, thr=None):
    """Continuous 10 s / 5 s windows over whole held-out recordings."""
    net.eval()
    recs = []
    for m in files:
        x = np.load(os.path.join(root, m["file"])).astype(np.float32)
        p, starts, _ = predict_windows(net, x, m["channels"], table, device, batch_size=64)
        recs.append((p, starts, m["seizures"], m["n_samples"] / FS))
    return metrics_from_records(recs, thr)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", default="data/chbmit_prep")
    ap.add_argument("--backbone", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--epochs", type=int, default=8)
    ap.add_argument("--steps", type=int, default=600, help="optimizer steps per epoch")
    ap.add_argument("--bs", type=int, default=48)
    ap.add_argument("--lr-backbone", type=float, default=3e-5)
    ap.add_argument("--lr-head", type=float, default=1e-3)
    ap.add_argument("--trainable-top", type=int, default=0, help="0 = full fine-tune; N = only top N layers")
    ap.add_argument("--pos-frac", type=float, default=0.3)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--amp-feats", type=int, default=0, choices=[0, 1, 2],
                    help="per-token signal features for the head: 0 none, 1 amplitude, 2 amplitude+spectral")
    ap.add_argument("--select", default="auprc", choices=["auprc", "combined"], help="validation checkpoint criterion")
    ap.add_argument("--workers", type=int, default=2, help="DataLoader workers (each maps the dataset; RAM-bound)")
    ap.add_argument("--version", default="1.0.0")
    a = ap.parse_args()

    random.seed(a.seed), np.random.seed(a.seed), torch.manual_seed(a.seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    index = json.load(open(os.path.join(a.data, "index.json")))
    root = "."
    by = {k: [m for m in index if split_of(m["patient"]) == k] for k in ("train", "val", "test")}
    train_files = [m for m in by["train"] if m["channels"] == CANONICAL]
    print({k: (len(v), sum(len(m["seizures"]) for m in v)) for k, v in by.items()}, "train(full-montage):", len(train_files))

    ds = Windows(train_files, root)
    npos = int(ds.labels.sum())
    print(f"train windows: {len(ds)} (pos {npos})")
    w = np.where(ds.labels == 1, a.pos_frac / npos, (1 - a.pos_frac) / (len(ds) - npos))
    sampler = torch.utils.data.WeightedRandomSampler(w, num_samples=a.steps * a.bs, replacement=True)
    dl = torch.utils.data.DataLoader(ds, batch_size=a.bs, sampler=sampler, num_workers=a.workers, persistent_workers=True,
                                     drop_last=True)

    net, table = load_pretrained(a.backbone, amp_feats=a.amp_feats)
    if a.trainable_top:
        net.freeze_below(a.trainable_top)
    net.to(device)
    opt = torch.optim.AdamW(net.param_groups(a.lr_backbone, a.lr_head))
    total = a.epochs * a.steps
    base = [g["lr"] for g in opt.param_groups]
    pos_full = torch.from_numpy(bipolar_positions_cm(CANONICAL, table)).to(device)
    n_tr = sum(p.numel() for p in net.parameters() if p.requires_grad)
    print(f"trainable params: {n_tr / 1e6:.1f}M on {device}")

    best, best_state, history, step = -1, None, [], 0
    t0 = time.time()
    for ep in range(a.epochs):
        net.train()
        run = 0.0
        for xb, yb in dl:
            xb, yb = xb.to(device, non_blocking=True), yb.to(device)
            # channel dropout: drop 0-3 random channels for the whole batch (robustness to missing electrodes)
            keep = torch.ones(18, dtype=torch.bool)
            nd = random.choice([0, 0, 1, 2, 3])
            if nd:
                keep[torch.randperm(18)[:nd]] = False
            xb, pb = xb[:, keep], pos_full[keep].unsqueeze(0).expand(xb.shape[0], -1, -1)
            warm = min(1.0, (step + 1) / 200)
            cos = 0.5 * (1 + math.cos(math.pi * step / total))
            for g, b in zip(opt.param_groups, base):
                g["lr"] = b * warm * cos
            with torch.autocast(device_type=device.type, dtype=torch.bfloat16, enabled=device.type == "cuda"):
                logit, _ = net(xb, pb)
            loss = focal_bce(logit.float(), yb)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(), 1.0)
            opt.step()
            run += loss.item()
            step += 1
            if step % 100 == 0:
                print(f"ep {ep} step {step}/{total} loss {run / 100:.4f} {time.time() - t0:.0f}s", flush=True)
                run = 0.0
        v = evaluate(net, by["val"], root, table, device)
        op = v["operating_point"]
        score = v["auprc"] if a.select == "auprc" else v["auprc"] + 0.5 * op["event_sensitivity"] - 0.05 * op["fa_per_hour"]
        history.append({"epoch": ep, "val_auroc": v["auroc"], "val_auprc": v["auprc"], **{f"val_{k}": op[k] for k in
                        ("threshold", "event_sensitivity", "fa_per_hour")}})
        print("VAL", json.dumps(history[-1]), flush=True)
        if score > best:
            best, best_state, best_val = score, {k: t.detach().cpu().clone() for k, t in net.state_dict().items()}, v

    net.load_state_dict(best_state)
    thr = best_val["operating_point"]["threshold"]
    test = evaluate(net, by["test"], root, table, device, thr=thr)
    print("TEST", json.dumps({k: test[k] for k in ("auroc", "auprc")}), json.dumps(test["operating_point"]))

    # ---------------------------------------------------------------- export bundle
    from safetensors.torch import save_file

    os.makedirs(a.out, exist_ok=True)
    wpath = os.path.join(a.out, "weights.safetensors")
    save_file({k: v.contiguous() for k, v in best_state.items()}, wpath)
    shutil.copy(os.path.join(a.backbone, "config.json"), os.path.join(a.out, "config.json"))
    bmeta = json.load(open(os.path.join(a.backbone, "source.json"))) if os.path.exists(
        os.path.join(a.backbone, "source.json")) else {}
    meta = {
        "name": "NeuroRead seizure detector", "version": a.version, "task": "seizure", "tasks": ["seizure"],
        "backbone": bmeta.get("repo", os.path.basename(a.backbone)), "backbone_revision": bmeta.get("revision"),
        "backbone_licence": "GPL-3.0", "amp_feats": int(a.amp_feats),
        "win_s": 10.0, "step_s": 5.0, "k_smooth": 3, "min_consec": 2,
        "thresholds": {"event": thr, "high": round(min(0.97, thr + 0.2), 3), "review": round(max(0.1, thr - 0.15), 3)},
        "training": {"dataset": "CHB-MIT Scalp EEG Database v1.0.0 (PhysioNet, ODC-BY), subset",
                     "split": SPLIT, "train_patients": sorted({m["patient"] for m in train_files}),
                     "epochs": a.epochs, "steps_per_epoch": a.steps, "batch_size": a.bs,
                     "trainable_top": a.trainable_top, "amp_feats": int(a.amp_feats), "select": a.select, "lr_backbone": a.lr_backbone, "lr_head": a.lr_head,
                     "trainable_params_m": round(n_tr / 1e6, 2), "seed": a.seed, "minutes": round((time.time() - t0) / 60, 1)},
        "metrics": {"val": {k: best_val[k] for k in ("auroc", "auprc", "operating_point")},
                    "test": {k: test[k] for k in ("auroc", "auprc", "operating_point", "windows", "pos_windows")},
                    "history": history},
        "intended_use": "Decision support: prioritise and annotate routine scalp EEG for neurologist review. "
                        "Not a diagnostic device. Validated only on CHB-MIT (paediatric, Boston); not yet on Indian clinical data.",
        "created": dt.datetime.now(dt.timezone.utc).isoformat(),
        "weights_sha256": sha256_file(wpath),
    }
    json.dump(meta, open(os.path.join(a.out, "bundle.json"), "w"), indent=1)
    print("saved", a.out)


if __name__ == "__main__":
    main()
