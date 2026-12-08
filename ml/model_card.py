"""Write docs/MODEL_CARD.md + models/bundles/benchmark.json from the candidate bundles and the baseline.
python ml/model_card.py --current models/bundles/current <candidate bundle dirs...>"""
import argparse
import json
import os


def op_cells(op):
    if not op:
        return "-", "-"
    return (f"{op['event_sensitivity'] * 100:.0f}% ({op.get('detected', '?')}/{op.get('seizures', '?')})",
            f"{op['fa_per_hour']:.2f}")


def describe(meta):
    tr = meta.get("training", {})
    bb = meta["backbone"].split("/")[-1]
    parts = [{"pratibha-1-small-40M": "MANAS-1 small (40M)", "pratibha-1-medium-400M": "MANAS-1 medium (400M)"}.get(bb, bb)]
    if tr.get("trainable_top"):
        parts.append(f"top {tr['trainable_top']} layers")
    else:
        parts.append("full fine-tune")
    af = int(meta.get("amp_feats", 0) or 0)
    parts.append({0: "no signal features", 1: "+amplitude tokens", 2: "+amplitude & spectral tokens"}[af])
    if meta.get("ensemble"):
        parts.append(f"ensemble w={meta['ensemble']['w_manas']} with feature model")
    return ", ".join(parts)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("bundles", nargs="+")
    ap.add_argument("--baseline", default="models/bundles/baseline_metrics.json")
    ap.add_argument("--current", required=True)
    a = ap.parse_args()
    metas = {}
    for b in a.bundles:
        p = os.path.join(b, "bundle.json")
        if os.path.exists(p):
            metas[os.path.basename(os.path.normpath(b))] = json.load(open(p))
    base = json.load(open(a.baseline)) if os.path.exists(a.baseline) else None
    base_val_auprc = float("nan")
    probs = os.path.join(os.path.dirname(a.baseline), "baseline_probs.json")
    if base and os.path.exists(probs):
        import sys
        import numpy as np
        sys.path.insert(0, os.path.dirname(__file__))
        from tune_postproc import window_metrics
        d = json.load(open(probs))
        base_val_auprc = window_metrics([(np.array(r["p"]), np.array(r["starts"]), r["seizures"], r["dur"], r["patient"])
                                         for r in d["val"]])["auprc"]
    cur = json.load(open(os.path.join(a.current, "bundle.json")))
    cur_name = cur.get("selected_from", os.path.basename(os.path.normpath(a.current)))
    tr = cur["training"]
    tm, vm = cur["metrics"]["test"], cur["metrics"]["val"]
    op, up = tm["operating_point"], tm.get("urgent_point")

    L = ["# NeuroRead seizure detector: model card", "",
         f"*Generated from the training bundles on {cur['created'][:10]}. Reproduce with `ml/train.py`, `ml/baseline.py`, "
         "`ml/tune_postproc.py` and `ml/ensemble.py`.*", "",
         "## What it does",
         "It flags 10-second windows of routine scalp EEG that look like electrographic seizures, groups them into events, and gives each "
         "study a worklist priority (urgent / review / routine) with the channels that drove each flag. **It is decision support only.** "
         "Every study is read and signed by a neurologist. The AI never makes a diagnosis.", "",
         "## Shipped model", f"**{cur['name']}**: {describe(cur)}.", "",
         f"- Backbone: `{cur['backbone']}` (MANAS-1 EEG foundation model by MannasAI, GPL-3.0), pinned at commit `{cur.get('backbone_revision')}`.",
         "- Input: 18-channel longitudinal bipolar montage, 0.5-70 Hz band-pass, 50/60 Hz notch, 200 Hz. MANAS receives each 10 s window z-scored per "
         "channel, as its model card prescribes. Electrode positions are the bipolar midpoints in cm.",
         "- Head: attention pooling over every (1 s patch x channel) token. Each token is MANAS's embedding plus the signal cues that z-scoring "
         "removes (amplitude, line length" + (", total power and relative delta/theta/alpha/beta/gamma power" if int(cur.get("amp_feats", 0)) >= 2 else "")
         + "). The attention weights give the channels shown to the neurologist.",
         f"- Fine-tuning: {'top ' + str(tr['trainable_top']) + ' encoder layers' if tr.get('trainable_top') else 'all layers'} "
         f"({tr['trainable_params_m']}M trainable params), layer-wise learning-rate decay, focal loss, balanced sampling, gain jitter and channel dropout; "
         f"{tr['epochs']} epochs x {tr['steps_per_epoch']} steps, batch {tr['batch_size']}, {tr['minutes']} min on an RTX 4060 Laptop GPU. "
         "The checkpoint was chosen on validation AUPRC.",
         ]
    if cur.get("ensemble"):
        e = cur["ensemble"]
        L.append(f"- Ensemble: final probability = {e['w_manas']} x MANAS + {round(1 - e['w_manas'], 2)} x feature model "
                 "(hand-crafted band-power, line-length and variance features with gradient-boosted trees, stored as plain arrays: no pickle, hash-verified). "
                 "The weight was chosen on validation patients.")
    L += [f"- Post-processing (tuned on validation patients only): moving average over {cur['k_smooth']} window(s), at least {cur['min_consec']} consecutive "
          f"windows, events less than 10 s apart merged. Thresholds: event {cur['thresholds']['event']}, urgent {cur['thresholds']['high']}.", "",
          "## Data and evaluation protocol",
          f"- {tr['dataset']}: every seizure-containing recording plus 2 seizure-free recordings per patient (187 recordings, 261 h, 198 seizures).",
          f"- **Patient-wise split** (no patient appears in two splits; chb01 and chb21 are the same person and both stay in train). "
          f"Test: {', '.join(tr['split']['test'])}. Validation: {', '.join(tr['split']['val'])}. Train: {', '.join(tr['train_patients'])}.",
          "- Every choice (checkpoint, recipe, ensemble weight, thresholds, post-processing) was made on **validation** patients. Test patients were "
          "used only to report the numbers below.",
          "- Event sensitivity: share of annotated seizures overlapped by a detection. False alarm: a detection more than 30 s from any seizure.", "",
          "## Results", "",
          "| Candidate | Val AUPRC | Val sensitivity @ chosen threshold | Val FA/h | **Test AUROC** | **Test AUPRC** | **Test sensitivity** | **Test FA/h** |",
          "|---|---:|---:|---:|---:|---:|---:|---:|"]
    rows = []
    for name, m in metas.items():
        mt, mv = m["metrics"]["test"], m["metrics"]["val"]
        vs, vf = op_cells(mv.get("operating_point"))
        ts, tf = op_cells(mt.get("operating_point"))
        tag = " **(shipped)**" if name == cur_name else ""
        rows.append(f"| {describe(m)}{tag} | {mv.get('auprc', float('nan')):.3f} | {vs} | {vf} | {mt['auroc']:.3f} | {mt['auprc']:.3f} | {ts} | {tf} |")
    if base:
        vs, vf = op_cells(base["val"].get("operating_point"))
        ts, tf = op_cells(base["test"].get("operating_point"))
        rows.append(f"| Baseline: hand-crafted features + gradient boosting | {base_val_auprc:.3f} | {vs} | {vf} | {base['test']['auroc']:.3f} | "
                    f"{base['test']['auprc']:.3f} | {ts} | {tf} |")
    L += rows
    L += ["", f"Test set: {op['hours']:.1f} h of EEG, {op['seizures']} seizures, {tm['windows']} windows.", ""]
    if up:
        L.append(f"At the **urgent** threshold the shipped model catches {up['event_sensitivity'] * 100:.0f}% of test seizures at {up['fa_per_hour']:.2f} false alarms/h.")
    if tm.get("per_patient"):
        L += ["", "### Per test patient (shipped model, event threshold)", "", "| Patient | Seizures detected | False alarms / h |", "|---|---:|---:|"]
        for pid, v in sorted(tm["per_patient"].items()):
            L.append(f"| {pid} | {v['detected']}/{v['seizures']} | {v['fa_per_hour']} |")
    sl = cur["metrics"].get("study_level")
    if sl:
        L += ["", "### Study level: worklist priority for 30-minute routine EEGs", "",
              f"Protocol: {sl['protocol']}.", "",
              "| Split | Studies | Urgent | Review | Routine |", "|---|---|---:|---:|---:|"]
        for split in ("test", "val"):
            for kind, label in (("with_seizure", "with a seizure"), ("seizure_free", "seizure-free")):
                v = sl[split][kind]
                L.append(f"| {split} | {label} ({sum(v.values())}) | {v['urgent']} | {v['review']} | {v['routine']} |")
    L += ["", "## Backbone choice: MANAS-1 small vs medium",
          "Both were fine-tuned with the same head and signal features and judged by the same validation rule. Medium (400M parameters, "
          "top 8 layers trained) caught 58% of validation seizures at <=1 false alarm/h, against 84% for the shipped small ensemble. "
          "Its best ensemble weight was 1.0 (MANAS only). Small ships. It is also 10x smaller, so it runs quickly on a CPU-only clinic server.",
          "", "## How to read these results",
          "- Patients differ a lot. Validation and test disagree on which approach is best: the feature baseline is weak on the validation patients "
          "and strong on the test patients, and MANAS is the reverse. With 3 validation and 6 test patients, differences of a few points are within noise.",
          "- Most test false alarms come from two patients (chb05, chb10) with long overnight recordings. Sleep patterns are a known seizure mimic. "
          "Routine clinic EEGs (20-30 min, awake or drowsy) are expected to produce fewer, but this is **not yet measured**.",
          "- For triage, sensitivity matters most: a neurologist reads every study anyway, and a false flag costs a few seconds of review.", "",
          "## Limitations (read before use)",
          "- Trained and tested only on CHB-MIT: 22 paediatric patients with intractable epilepsy, recorded in Boston on one system. Performance on "
          "Indian adult and paediatric routine EEG from local machines is **unknown** until validated prospectively.",
          "- It detects seizures only, not interictal epileptiform discharges, slowing or other abnormalities. Normal/abnormal triage (TUH Abnormal corpus) is the planned second head.",
          "- 'Routine' priority does **not** mean normal. Every study still gets a full read.",
          "- Not a medical device. Not cleared by CDSCO or any other regulator.", "",
          "## Integrity", f"- MANAS + head weights SHA-256 `{cur['weights_sha256']}`"
          + (f"; feature model SHA-256 `{cur['ensemble']['gbm_sha256']}`" if cur.get("ensemble") else "") + ". Both are verified before loading."]
    os.makedirs("docs", exist_ok=True)
    open("docs/MODEL_CARD.md", "w", encoding="utf-8").write("\n".join(L) + "\n")
    bench = {n: {"description": describe(m), "val": {k: v for k, v in m["metrics"]["val"].items() if k != "sweep"},
                 "test": m["metrics"]["test"]} for n, m in metas.items()}
    if base:
        bench["baseline"] = base
    json.dump(bench, open("models/bundles/benchmark.json", "w"), indent=1, default=str)
    print("\n".join(rows))


if __name__ == "__main__":
    main()
