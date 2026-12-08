"""Unit tests for the EEG/ML building blocks."""
import os
import sys
import tempfile

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "ml"))

from neuroread.eeg.montage import CANONICAL, to_double_banana  # noqa: E402
from neuroread.ml.featgbm import FeatureGBM  # noqa: E402
from neuroread.ml.inference import detect_events  # noqa: E402

E = ["FP1", "FP2", "F7", "F3", "FZ", "F4", "F8", "T7", "C3", "CZ", "C4", "T8", "P7", "P3", "PZ", "P4", "P8", "O1", "O2"]


def _sig(seed=0):
    rng = np.random.default_rng(seed)
    return {e: rng.normal(size=500) for e in E}


def test_montage_referential_old_names():
    s = _sig()
    old = {"T7": "T3", "T8": "T4", "P7": "T5", "P8": "T6"}
    names = [f"EEG {old.get(e, e).title()}-REF" for e in E]
    out, present, missing = to_double_banana(np.stack([s[e] for e in E]), names)
    assert present == CANONICAL and not missing
    assert np.allclose(out[present.index("T7-P7")], s["T7"] - s["P7"])


def test_montage_common_reference_cz_and_ear():
    s = _sig(1)
    names = [f"{e}-CZ" for e in E if e != "CZ"]
    out, present, _ = to_double_banana(np.stack([s[e] - s["CZ"] for e in E if e != "CZ"]), names)
    assert len(present) == 18
    assert np.allclose(out[present.index("FZ-CZ")], s["FZ"] - s["CZ"])
    assert np.allclose(out[present.index("FP1-F7")], s["FP1"] - s["F7"])
    out, present, _ = to_double_banana(np.stack([s[e] for e in E]), [f"{e}-A1" for e in E])
    assert len(present) == 18


def test_montage_bipolar_passthrough_and_missing():
    rng = np.random.default_rng(2)
    names = ["FP1-F7", "F7-T7", "T7-P7", "P7-O1", "FZ-CZ"]
    out, present, missing = to_double_banana(rng.normal(size=(5, 100)), names)
    assert present == names[:4] + ["FZ-CZ"] and len(missing) == 13


def test_featgbm_matches_sklearn():
    from sklearn.ensemble import HistGradientBoostingClassifier
    from baseline import export_gbm

    rng = np.random.default_rng(0)
    X = rng.normal(size=(600, 6))
    y = (X[:, 0] + 0.5 * X[:, 1] ** 2 + rng.normal(0, 0.3, 600) > 0.5).astype(int)
    X[::17, 2] = np.nan  # missing values follow the learned direction
    clf = HistGradientBoostingClassifier(max_iter=40, random_state=0).fit(X, y)
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "m.npz")
        export_gbm(clf, p)
        g = FeatureGBM(p)
    Xt = rng.normal(size=(200, 6))
    Xt[::11, 2] = np.nan
    assert np.abs(g.predict_proba(Xt) - clf.predict_proba(Xt)[:, 1]).max() < 1e-6


def test_detect_events_min_length_and_merge():
    starts = np.arange(0, 300, 5.0)
    p = np.zeros_like(starts)
    p[10:14] = 0.9     # 4 windows -> event
    p[20] = 0.95       # single-window blip -> ignored with min_consec=2
    ev = detect_events(p, starts, 0.5, k_smooth=1, min_consec=2)
    assert len(ev) == 1 and ev[0]["start_s"] == 50 and ev[0]["end_s"] == 75
    p[16:18] = 0.9     # gap of 10 s to the first event -> merged
    ev = detect_events(p, starts, 0.5, k_smooth=1, min_consec=2)
    assert len(ev) == 1 and ev[0]["end_s"] == 95
