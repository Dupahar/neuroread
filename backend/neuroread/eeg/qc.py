"""Automatic recording-quality checks run on every upload before AI inference.

Output is plain JSON so it can be stored, shown to the technician immediately (so a bad recording can be
re-done while the patient is still in the clinic) and printed on the report.
"""
from __future__ import annotations

import numpy as np
from scipy import signal

from .io import Prepared, Recording

MIN_DURATION_S = 60           # below this the study cannot be read
RECOMMENDED_DURATION_S = 20 * 60
FLAT_UV = 0.5                 # per-second std below this = flat
HIGH_UV = 500.0               # |amplitude| above this = artefact
MAX_MISSING_OK = 2
MAX_MISSING_READABLE = 6


def _line_noise_ratio(rec: Recording) -> float:
    """Median over channels of (power 49-51 Hz + 59-61 Hz) / power 1-40 Hz on the raw signal."""
    fs = rec.fs
    if fs < 130:
        return 0.0
    seg = rec.data[:, : int(min(rec.data.shape[1], fs * 120))]
    f, p = signal.welch(seg, fs=fs, nperseg=int(fs * 2), axis=-1)
    band = p[:, (f >= 1) & (f <= 40)].sum(-1) + 1e-12
    line = p[:, ((f >= 49) & (f <= 51)) | ((f >= 59) & (f <= 61))].sum(-1)
    return float(np.median(line / band))


def run_qc(rec: Recording, prep: Prepared) -> dict:
    x = prep.data
    fs = prep.fs
    n_sec = x.shape[1] // fs
    issues: list[dict] = []

    def issue(level: str, code: str, msg: str, fix: str):
        issues.append({"level": level, "code": code, "message": msg, "fix": fix})

    # --- duration
    dur = rec.duration_s
    if dur < MIN_DURATION_S:
        issue("fail", "too_short", f"Recording is only {dur:.0f} s long.", "Record at least 20 minutes of EEG.")
    elif dur < RECOMMENDED_DURATION_S:
        issue("warn", "short", f"Recording is {dur / 60:.1f} min; 20+ min is recommended for routine EEG.",
              "If possible, extend the recording to at least 20 minutes.")

    # --- channel coverage
    nm = len(prep.missing)
    if nm > MAX_MISSING_READABLE:
        issue("fail", "channels_missing", f"{nm} of 18 standard channels are missing.",
              "Check the electrode cap and channel naming (10-20 system).")
    elif nm > MAX_MISSING_OK:
        issue("warn", "channels_missing", f"{nm} standard channels are missing: {', '.join(prep.missing)}.",
              "Re-check those electrodes if the patient is still available.")

    # --- per-channel flat / high-amplitude, 1-second resolution
    per_channel = []
    bad_seconds = np.zeros(max(n_sec, 1), dtype=bool)
    if n_sec > 0:
        sec = x[:, : n_sec * fs].reshape(x.shape[0], n_sec, fs)
        sd = sec.std(-1)
        peak = np.abs(sec).max(-1)
        flat = sd < FLAT_UV
        high = peak > HIGH_UV
        bad_seconds = (flat | high).mean(0) > 0.25  # >25% of channels bad in that second
        for i, name in enumerate(prep.ch_names):
            fflat, fhigh = float(flat[i].mean()), float(high[i].mean())
            status = "bad" if (fflat > 0.5 or fhigh > 0.3) else ("noisy" if (fflat > 0.1 or fhigh > 0.1) else "good")
            per_channel.append({"name": name, "flat_pct": round(100 * fflat, 1), "artefact_pct": round(100 * fhigh, 1),
                                "rms_uv": round(float(np.sqrt((sec[i] ** 2).mean())), 1), "status": status})
        n_bad = sum(c["status"] == "bad" for c in per_channel)
        if n_bad:
            names = [c["name"] for c in per_channel if c["status"] == "bad"]
            issue("warn" if n_bad <= 3 else "fail", "bad_channels",
                  f"{n_bad} channel(s) flat or saturated: {', '.join(names)}.",
                  "Re-apply paste / check impedance on the electrodes in these channels.")

    artefact_pct = float(100 * bad_seconds.mean()) if n_sec else 100.0
    if artefact_pct > 40:
        issue("fail", "artefact", f"{artefact_pct:.0f}% of the recording is dominated by artefact.",
              "Repeat the recording with the patient relaxed and electrodes re-checked.")
    elif artefact_pct > 15:
        issue("warn", "artefact", f"{artefact_pct:.0f}% of the recording contains heavy artefact.",
              "Acceptable, but note patient movement on the request form.")

    lnr = _line_noise_ratio(rec)
    if lnr > 0.5:
        issue("warn", "line_noise", "Strong mains (50/60 Hz) interference.",
              "Check the ground electrode and move cables away from power sources.")

    if any(i["level"] == "fail" for i in issues):
        grade = "poor"
    elif sum(i["level"] == "warn" for i in issues) >= 2:
        grade = "acceptable"
    elif issues:
        grade = "acceptable"
    else:
        grade = "good"

    return {
        "grade": grade,                      # good | acceptable | poor
        "readable": grade != "poor",
        "duration_s": round(dur, 1),
        "fs_original": rec.fs,
        "channels_present": prep.ch_names,
        "channels_missing": prep.missing,
        "artefact_pct": round(artefact_pct, 1),
        "line_noise_ratio": round(lnr, 3),
        "per_channel": per_channel,
        "issues": issues,
    }
