"""Channel-name normalisation and the canonical 18-channel longitudinal bipolar montage ("double banana").

Everything the model sees is expressed in this montage so that training data (CHB-MIT, bipolar) and
clinic uploads (usually referential 10-20) land in the same representation.
"""
from __future__ import annotations

import re

import numpy as np

# Canonical longitudinal bipolar montage (ACNS standard double banana, modern 10-10 names).
DOUBLE_BANANA: list[tuple[str, str]] = [
    ("FP1", "F7"), ("F7", "T7"), ("T7", "P7"), ("P7", "O1"),
    ("FP1", "F3"), ("F3", "C3"), ("C3", "P3"), ("P3", "O1"),
    ("FP2", "F4"), ("F4", "C4"), ("C4", "P4"), ("P4", "O2"),
    ("FP2", "F8"), ("F8", "T8"), ("T8", "P8"), ("P8", "O2"),
    ("FZ", "CZ"), ("CZ", "PZ"),
]
CANONICAL = [f"{a}-{b}" for a, b in DOUBLE_BANANA]
CHAIN_LABELS = {  # for the viewer: group channels into the four chains + midline
    "Left temporal": CANONICAL[0:4], "Left parasagittal": CANONICAL[4:8],
    "Right parasagittal": CANONICAL[8:12], "Right temporal": CANONICAL[12:16], "Midline": CANONICAL[16:18],
}

_OLD_TO_NEW = {"T3": "T7", "T4": "T8", "T5": "P7", "T6": "P8"}
_REF_SUFFIX = re.compile(r"[-_ ]?(REF|LE|AR|AVG|AV|M1|M2|A1A2|CAR)$")


def normalise_electrode(name: str) -> str:
    """'EEG Fp1-REF' -> 'FP1', 'T3' -> 'T7'. Returns '' for non-EEG-looking names."""
    n = name.upper().strip()
    n = re.sub(r"^(EEG|EEG:)\s*", "", n)
    n = _REF_SUFFIX.sub("", n).strip()
    n = n.replace(" ", "")
    return _OLD_TO_NEW.get(n, n)


def normalise_pair(name: str) -> tuple[str, str] | None:
    """'FP1-F7' / 'EEG FP1-F7' / 'T8-P8-0' (MNE duplicate suffix) -> ('FP1','F7'); None if not bipolar."""
    n = re.sub(r"^(EEG|EEG:)\s*", "", name.upper().strip()).replace(" ", "")
    n = re.sub(r"-\d+$", "", n)  # MNE de-duplication suffix
    parts = n.split("-")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        return None
    a, b = (_OLD_TO_NEW.get(p, p) for p in parts)
    if b in {"REF", "LE", "AR", "AVG", "AV", "M1", "M2", "A1A2", "CAR"}:
        return None
    return a, b


def referential_index(ch_names: list[str]) -> tuple[dict[str, int], set[str]]:
    """Electrode -> channel index for referential recordings (incl. 'FP1-A1' / 'F7-CS2' common-reference
    naming), plus the set of common reference electrodes."""
    pairs = [normalise_pair(raw) for raw in ch_names]
    counts: dict[str, int] = {}
    for p in pairs:
        if p is not None:
            counts[p[1]] = counts.get(p[1], 0) + 1
    common = {r for r, n in counts.items() if n >= 4}
    idx: dict[str, int] = {}
    for i, raw in enumerate(ch_names):
        p = pairs[i]
        if p is not None:
            if p[1] in common:
                idx.setdefault(p[0], i)
            continue
        e = normalise_electrode(raw)
        if e:
            idx.setdefault(e, i)
    return idx, common


def to_double_banana(data: np.ndarray, ch_names: list[str]) -> tuple[np.ndarray, list[str], list[str]]:
    """Derive the canonical bipolar channels from whatever was recorded.

    data: [channels, samples]. Returns (bipolar_data [k, samples], present_names, missing_names).
    Bipolar channels already present are used directly; otherwise they are derived from referential
    electrodes (a - b). Channels that cannot be derived are reported as missing and dropped (the
    MANAS encoder accepts a variable channel set).
    """
    bipolar: dict[tuple[str, str], int] = {}
    referential: dict[str, int] = {}
    pairs = [normalise_pair(raw) for raw in ch_names]
    # A "pair" whose second term is shared by many channels is really a common reference
    # (e.g. 'FP1-A1', 'F7-CS2', 'O1-CZ'): treat those channels as referential electrodes.
    second_counts: dict[str, int] = {}
    for p in pairs:
        if p is not None:
            second_counts[p[1]] = second_counts.get(p[1], 0) + 1
    common_refs = {r for r, n in second_counts.items() if n >= 4}
    ref_zero: set[str] = set()
    for i, raw in enumerate(ch_names):
        pair = pairs[i]
        if pair is not None and pair[1] in common_refs:
            referential.setdefault(pair[0], i)
            ref_zero.add(pair[1])  # the reference electrode itself is 0 V relative to itself
            continue
        if pair is not None:
            bipolar.setdefault(pair, i)
            continue
        e = normalise_electrode(raw)
        if e:
            referential.setdefault(e, i)
    zero_row = np.zeros(data.shape[1], dtype=data.dtype)

    def ref_sig(e: str) -> np.ndarray:
        return data[referential[e]] if e in referential else zero_row

    def has_ref(e: str) -> bool:
        return e in referential or e in ref_zero

    rows, present, missing = [], [], []
    for a, b in DOUBLE_BANANA:
        if (a, b) in bipolar:
            rows.append(data[bipolar[(a, b)]])
        elif (b, a) in bipolar:
            rows.append(-data[bipolar[(b, a)]])
        elif has_ref(a) and has_ref(b) and (a in referential or b in referential):
            rows.append(ref_sig(a) - ref_sig(b))
        else:
            missing.append(f"{a}-{b}")
            continue
        present.append(f"{a}-{b}")
    out = np.stack(rows).astype(np.float32) if rows else np.zeros((0, data.shape[1]), np.float32)
    return out, present, missing


def bipolar_positions_cm(names: list[str], electrode_table_m: dict[str, list[float]]) -> np.ndarray:
    """Midpoint of the two electrodes, in cm (the MANAS lookup table is stored in metres)."""
    pos = []
    for n in names:
        a, b = n.split("-")
        pa, pb = np.asarray(electrode_table_m[a]), np.asarray(electrode_table_m[b])
        pos.append((pa + pb) / 2.0 * 100.0)
    return np.asarray(pos, dtype=np.float32)
