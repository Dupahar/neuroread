# NeuroRead seizure detector: model card

*Generated from the training bundles on 2026-12-06. Reproduce with `ml/train.py`, `ml/baseline.py`, `ml/tune_postproc.py` and `ml/ensemble.py`.*

## What it does
It flags 10-second windows of routine scalp EEG that look like electrographic seizures, groups them into events, and gives each study a worklist priority (urgent / review / routine) with the channels that drove each flag. **It is decision support only.** Every study is read and signed by a neurologist. The AI never makes a diagnosis.

## Shipped model
**NeuroRead seizure detector (MANAS + EEG-feature ensemble)**: MANAS-1 small (40M), full fine-tune, +amplitude & spectral tokens, ensemble w=0.75 with feature model.

- Backbone: `MannasAI/pratibha-1-small-40M` (MANAS-1 EEG foundation model by MannasAI, GPL-3.0), pinned at commit `068ba0b45f62a16b2f734e96bad868cbbfe0a8c5`.
- Input: 18-channel longitudinal bipolar montage, 0.5-70 Hz band-pass, 50/60 Hz notch, 200 Hz. MANAS receives each 10 s window z-scored per channel, as its model card prescribes. Electrode positions are the bipolar midpoints in cm.
- Head: attention pooling over every (1 s patch x channel) token. Each token is MANAS's embedding plus the signal cues that z-scoring removes (amplitude, line length, total power and relative delta/theta/alpha/beta/gamma power). The attention weights give the channels shown to the neurologist.
- Fine-tuning: all layers (38.73M trainable params), layer-wise learning-rate decay, focal loss, balanced sampling, gain jitter and channel dropout; 4 epochs x 600 steps, batch 48, 14.0 min on an RTX 4060 Laptop GPU. The checkpoint was chosen on validation AUPRC.
- Ensemble: final probability = 0.75 x MANAS + 0.25 x feature model (hand-crafted band-power, line-length and variance features with gradient-boosted trees, stored as plain arrays: no pickle, hash-verified). The weight was chosen on validation patients.
- Post-processing (tuned on validation patients only): moving average over 5 window(s), at least 3 consecutive windows, events less than 10 s apart merged. Thresholds: event 0.3, urgent 0.36.

## Data and evaluation protocol
- CHB-MIT Scalp EEG Database v1.0.0 (PhysioNet, ODC-BY), subset: every seizure-containing recording plus 2 seizure-free recordings per patient (187 recordings, 261 h, 198 seizures).
- **Patient-wise split** (no patient appears in two splits; chb01 and chb21 are the same person and both stay in train). Test: chb03, chb05, chb08, chb10, chb19, chb23. Validation: chb02, chb14, chb20. Train: chb01, chb04, chb06, chb07, chb09, chb11, chb12, chb13, chb15, chb16, chb17, chb18, chb21, chb22, chb24.
- Every choice (checkpoint, recipe, ensemble weight, thresholds, post-processing) was made on **validation** patients. Test patients were used only to report the numbers below.
- Event sensitivity: share of annotated seizures overlapped by a detection. False alarm: a detection more than 30 s from any seizure.

## Results

| Candidate | Val AUPRC | Val sensitivity @ chosen threshold | Val FA/h | **Test AUROC** | **Test AUPRC** | **Test sensitivity** | **Test FA/h** |
|---|---:|---:|---:|---:|---:|---:|---:|
| MANAS-1 small (40M), full fine-tune, no signal features | 0.391 | 42% (8/19) | 0.85 | 0.824 | 0.092 | 85% (29/34) | 4.96 |
| MANAS-1 small (40M), full fine-tune, +amplitude tokens | 0.477 | 53% (10/19) | 1.00 | 0.869 | 0.273 | 94% (32/34) | 5.68 |
| MANAS-1 small (40M), top 4 layers, +amplitude tokens | 0.509 | 58% (11/19) | 0.90 | 0.878 | 0.383 | 100% (34/34) | 5.43 |
| MANAS-1 small (40M), full fine-tune, +amplitude & spectral tokens | 0.538 | 74% (14/19) | 0.90 | 0.879 | 0.255 | 91% (31/34) | 6.68 |
| MANAS-1 small (40M), top 4 layers, +amplitude & spectral tokens | 0.529 | 68% (13/19) | 0.60 | 0.907 | 0.364 | 91% (31/34) | 6.39 |
| MANAS-1 medium (400M), top 8 layers, +amplitude & spectral tokens | 0.453 | 58% (11/19) | 0.90 | 0.918 | 0.382 | 97% (33/34) | 8.66 |
| MANAS-1 small (40M), top 4 layers, +amplitude tokens, ensemble w=0.75 with feature model | 0.490 | 74% (14/19) | 1.00 | 0.904 | 0.449 | 97% (33/34) | 7.09 |
| MANAS-1 small (40M), full fine-tune, +amplitude & spectral tokens, ensemble w=0.75 with feature model **(shipped)** | 0.539 | 84% (16/19) | 0.75 | 0.908 | 0.401 | 100% (34/34) | 4.84 |
| MANAS-1 small (40M), top 4 layers, +amplitude & spectral tokens, ensemble w=0.75 with feature model | 0.539 | 68% (13/19) | 0.60 | 0.926 | 0.475 | 91% (31/34) | 7.75 |
| Baseline: hand-crafted features + gradient boosting | 0.088 | 26% (5/19) | 0.90 | 0.918 | 0.512 | 85% (29/34) | 1.91 |

Test set: 59.1 h of EEG, 34 seizures, 42523 windows.

At the **urgent** threshold the shipped model catches 91% of test seizures at 4.74 false alarms/h.

### Per test patient (shipped model, event threshold)

| Patient | Seizures detected | False alarms / h |
|---|---:|---:|
| chb03 | 7/7 | 0.0 |
| chb05 | 5/5 | 12.28 |
| chb08 | 5/5 | 1.14 |
| chb10 | 7/7 | 8.27 |
| chb19 | 3/3 | 5.48 |
| chb23 | 7/7 | 1.22 |

### Study level: worklist priority for 30-minute routine EEGs

Protocol: simulated 30-min routine EEGs (seizure recordings: +-15 min around first onset; seizure-free: first 30 min).

| Split | Studies | Urgent | Review | Routine |
|---|---|---:|---:|---:|
| test | with a seizure (30) | 30 | 0 | 0 |
| test | seizure-free (12) | 4 | 2 | 6 |
| val | with a seizure (16) | 12 | 4 | 0 |
| val | seizure-free (6) | 1 | 2 | 3 |

## Backbone choice: MANAS-1 small vs medium
Both were fine-tuned with the same head and signal features and judged by the same validation rule. Medium (400M parameters, top 8 layers trained) caught 58% of validation seizures at <=1 false alarm/h, against 84% for the shipped small ensemble. Its best ensemble weight was 1.0 (MANAS only). Small ships. It is also 10x smaller, so it runs quickly on a CPU-only clinic server.

## How to read these results
- Patients differ a lot. Validation and test disagree on which approach is best: the feature baseline is weak on the validation patients and strong on the test patients, and MANAS is the reverse. With 3 validation and 6 test patients, differences of a few points are within noise.
- Most test false alarms come from two patients (chb05, chb10) with long overnight recordings. Sleep patterns are a known seizure mimic. Routine clinic EEGs (20-30 min, awake or drowsy) are expected to produce fewer, but this is **not yet measured**.
- For triage, sensitivity matters most: a neurologist reads every study anyway, and a false flag costs a few seconds of review.

## Limitations (read before use)
- Trained and tested only on CHB-MIT: 22 paediatric patients with intractable epilepsy, recorded in Boston on one system. Performance on Indian adult and paediatric routine EEG from local machines is **unknown** until validated prospectively.
- It detects seizures only, not interictal epileptiform discharges, slowing or other abnormalities. Normal/abnormal triage (TUH Abnormal corpus) is the planned second head.
- 'Routine' priority does **not** mean normal. Every study still gets a full read.
- Not a medical device. Not cleared by CDSCO or any other regulator.

## Integrity
- MANAS + head weights SHA-256 `4705da4a584b1e19b9c4211f1e0802f46d0e4665efd629c19e972f1d2d1e9194`; feature model SHA-256 `e153f0a92399409054d1cde589548bf5187e90adb7385d8620bd90abbf00a7a0`. Both are verified before loading.
