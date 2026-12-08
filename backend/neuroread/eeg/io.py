"""Reading EEG files and turning them into model-ready, canonical-montage signals at 200 Hz."""
from __future__ import annotations

import os
import tempfile
from dataclasses import dataclass, field

import numpy as np
from scipy import signal

from .montage import to_double_banana

TARGET_FS = 200
BANDPASS = (0.5, 70.0)
NOTCH = (50.0, 60.0)  # India mains is 50 Hz; 60 Hz notch is harmless and covers imported recordings

ALLOWED_EXT = {".edf", ".bdf"}


@dataclass
class Recording:
    data: np.ndarray            # [channels, samples] in microvolts, original fs, as recorded
    ch_names: list[str]
    fs: float
    duration_s: float
    meta: dict = field(default_factory=dict)


@dataclass
class Prepared:
    data: np.ndarray            # [k, samples] canonical bipolar montage, filtered, 200 Hz, microvolts
    ch_names: list[str]         # canonical names present
    missing: list[str]
    fs: int = TARGET_FS


class EEGReadError(ValueError):
    pass


def read_edf_bytes(blob: bytes, filename: str = "upload.edf") -> Recording:
    """Parse an EDF/EDF+/BDF file from memory. MNE needs a path, so use a private temp file that is
    deleted immediately (plaintext never persists; the encrypted copy is what gets stored)."""
    ext = os.path.splitext(filename)[1].lower()
    if ext not in ALLOWED_EXT:
        raise EEGReadError(f"Unsupported file type '{ext}'. Please upload an EDF or BDF file.")
    if len(blob) < 256 or not blob[:8].strip().isdigit() and blob[:1] not in (b"0", b"\xff"):
        raise EEGReadError("This does not look like an EDF/BDF file (bad header).")
    fd, path = tempfile.mkstemp(suffix=ext)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(blob)
        return read_edf_path(path)
    finally:
        try:
            os.remove(path)
        except OSError:
            pass


def read_edf_path(path: str) -> Recording:
    import mne

    mne.set_log_level("ERROR")
    try:
        if path.lower().endswith(".bdf"):
            raw = mne.io.read_raw_bdf(path, preload=True, verbose="ERROR")
        else:
            raw = mne.io.read_raw_edf(path, preload=True, verbose="ERROR")
    except Exception as e:  # noqa: BLE001 - surface a friendly message
        raise EEGReadError(f"Could not read the EEG file: {e}") from e
    # Drop obvious non-EEG channels
    drop = [c for c in raw.ch_names if c.strip() in {"-", "--", ""} or
            any(k in c.upper() for k in ("ECG", "EKG", "EMG", "EOG", "RESP", "SPO2", "PULSE", "PHOTIC", "EVENT", "ANNOT"))]
    if drop and len(drop) < len(raw.ch_names):
        raw.drop_channels(drop)
    data = raw.get_data() * 1e6  # volts -> microvolts
    fs = float(raw.info["sfreq"])
    meas = raw.info.get("meas_date")
    return Recording(
        data=data.astype(np.float32), ch_names=list(raw.ch_names), fs=fs,
        duration_s=data.shape[1] / fs,
        meta={"meas_date": meas.isoformat() if meas else None, "n_channels_raw": len(raw.ch_names)},
    )


def filter_resample(data: np.ndarray, fs: float) -> np.ndarray:
    """Band-pass 0.5-70 Hz, notch 50/60 Hz, resample to 200 Hz. data: [ch, samples].
    Processed one channel at a time to keep peak memory low on multi-hour recordings."""
    nyq = fs / 2.0
    hi = min(BANDPASS[1], nyq * 0.9)
    sos = signal.butter(4, [BANDPASS[0] / nyq, hi / nyq], btype="band", output="sos")
    notches = [signal.iirnotch(f0, 30.0, fs) for f0 in NOTCH if f0 < nyq * 0.95]
    frac = None
    if abs(fs - TARGET_FS) > 1e-6:
        from fractions import Fraction

        frac = Fraction(TARGET_FS / fs).limit_denominator(1000)
    out = None
    for i in range(data.shape[0]):
        x = signal.sosfiltfilt(sos, data[i].astype(np.float64))
        for b, a in notches:
            x = signal.filtfilt(b, a, x)
        if frac is not None:
            x = signal.resample_poly(x, frac.numerator, frac.denominator)
        if out is None:
            out = np.empty((data.shape[0], x.shape[0]), dtype=np.float32)
        out[i] = x
    return out if out is not None else np.zeros((0, 0), np.float32)


def prepare(rec: Recording) -> Prepared:
    bip, present, missing = to_double_banana(rec.data, rec.ch_names)
    if bip.shape[0] == 0:
        raise EEGReadError(
            "No standard 10-20 channels found. NeuroRead needs scalp EEG with 10-20 electrode names "
            f"(found: {', '.join(rec.ch_names[:12])}{'...' if len(rec.ch_names) > 12 else ''})."
        )
    return Prepared(data=filter_resample(bip, rec.fs), ch_names=present, missing=missing)


def make_windows(x: np.ndarray, win_s: float = 10.0, step_s: float = 5.0, fs: int = TARGET_FS,
                 normalise: bool = True) -> tuple[np.ndarray, np.ndarray]:
    """[ch, samples] -> windows [n, ch, win] (z-scored per channel per window unless normalise=False) and starts (s)."""
    w, s = int(win_s * fs), int(step_s * fs)
    if x.shape[1] < w:
        return np.zeros((0, x.shape[0], w), np.float32), np.zeros(0)
    starts = np.arange(0, x.shape[1] - w + 1, s)
    idx = starts[:, None] + np.arange(w)[None, :]
    win = x[:, idx].transpose(1, 0, 2)  # [n, ch, w]
    return (zscore(win) if normalise else np.ascontiguousarray(win, dtype=np.float32)), starts / fs


def zscore(win: np.ndarray) -> np.ndarray:
    mu = win.mean(-1, keepdims=True)
    sd = win.std(-1, ddof=1, keepdims=True)
    return ((win - mu) / (sd + 1e-6)).astype(np.float32)


def to_edf_bytes_for_tests(data_uv: np.ndarray, ch_names: list[str], fs: float) -> bytes:
    """Write a minimal EDF (used by tests and the demo-data generator)."""
    import mne

    info = mne.create_info(ch_names, fs, ch_types="eeg")
    raw = mne.io.RawArray(data_uv * 1e-6, info, verbose="ERROR")
    with tempfile.TemporaryDirectory() as d:
        p = os.path.join(d, "x.edf")
        mne.export.export_raw(p, raw, fmt="edf", overwrite=True, verbose="ERROR")
        return open(p, "rb").read()


__all__ = ["Recording", "Prepared", "EEGReadError", "read_edf_bytes", "read_edf_path", "prepare",
           "make_windows", "zscore", "filter_resample", "TARGET_FS"]
