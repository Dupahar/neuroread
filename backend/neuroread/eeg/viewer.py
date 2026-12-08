"""Viewer signal store: filtered 200 Hz signals + montage derivations served to the browser in pages."""
from __future__ import annotations

import io

import numpy as np

from .io import Recording, filter_resample
from .montage import CANONICAL, referential_index

TEN_TWENTY = ["FP1", "FP2", "F7", "F3", "FZ", "F4", "F8", "T7", "C3", "CZ", "C4", "T8",
              "P7", "P3", "PZ", "P4", "P8", "O1", "O2"]
TRANSVERSE = [("F7", "FP1"), ("FP1", "FP2"), ("FP2", "F8"), ("F7", "F3"), ("F3", "FZ"), ("FZ", "F4"), ("F4", "F8"),
              ("T7", "C3"), ("C3", "CZ"), ("CZ", "C4"), ("C4", "T8"), ("P7", "P3"), ("P3", "PZ"), ("PZ", "P4"),
              ("P4", "P8"), ("P7", "O1"), ("O1", "O2"), ("O2", "P8")]

MONTAGES = {
    "longitudinal": "Longitudinal bipolar (double banana)",
    "transverse": "Transverse bipolar",
    "average": "Average reference",
    "referential": "Referential (as recorded)",
}


def build_signal_store(rec: Recording, bipolar_200: np.ndarray, bipolar_names: list[str]) -> bytes:
    """Serialise what the viewer needs (float16, compressed). Referential channels are kept when recorded."""
    idx, common = referential_index(rec.ch_names)
    ref_idx = {e: i for e, i in idx.items() if e in TEN_TWENTY}
    payload = {"bip": bipolar_200.astype(np.float16), "bip_names": np.array(bipolar_names)}
    zero_ref = [e for e in common if e in TEN_TWENTY and e not in ref_idx]  # e.g. Cz-referenced: Cz == 0
    if len(ref_idx) >= 10:
        names = [e for e in TEN_TWENTY if e in ref_idx or e in zero_ref]
        rows = [rec.data[ref_idx[e]] if e in ref_idx else np.zeros(rec.data.shape[1], np.float32) for e in names]
        ref = filter_resample(np.stack(rows), rec.fs)
        payload["ref"] = ref.astype(np.float16)
        payload["ref_names"] = np.array(names)
    buf = io.BytesIO()
    np.savez_compressed(buf, **payload)
    return buf.getvalue()


class SignalStore:
    def __init__(self, blob: bytes):
        z = np.load(io.BytesIO(blob), allow_pickle=False)
        self.bip = z["bip"]
        self.bip_names = [str(s) for s in z["bip_names"]]
        self.ref = z["ref"] if "ref" in z.files else None
        self.ref_names = [str(s) for s in z["ref_names"]] if "ref" in z.files else []
        self.fs = 200
        self.n = self.bip.shape[1]

    def montages(self) -> list[dict]:
        out = [{"id": "longitudinal", "label": MONTAGES["longitudinal"]}]
        if self.ref is not None:
            out += [{"id": k, "label": MONTAGES[k]} for k in ("transverse", "average", "referential")]
        return out

    def page(self, montage: str, start_s: float, dur_s: float) -> tuple[np.ndarray, list[str]]:
        a = max(0, int(start_s * self.fs))
        b = min(self.n, a + int(dur_s * self.fs))
        if montage == "longitudinal" or self.ref is None:
            order = [n for n in CANONICAL if n in self.bip_names]
            idx = [self.bip_names.index(n) for n in order]
            return self.bip[idx, a:b].astype(np.float32), order
        ref = self.ref[:, a:b].astype(np.float32)
        ri = {n: i for i, n in enumerate(self.ref_names)}
        if montage == "referential":
            return ref, list(self.ref_names)
        if montage == "average":
            return ref - ref.mean(0, keepdims=True), [f"{n}-AVG" for n in self.ref_names]
        if montage == "transverse":
            rows, names = [], []
            for x, y in TRANSVERSE:
                if x in ri and y in ri:
                    rows.append(ref[ri[x]] - ref[ri[y]])
                    names.append(f"{x}-{y}")
            return np.stack(rows), names
        raise ValueError("unknown montage")

    def overview(self, bins: int = 600) -> dict:
        """Per-bin RMS across channels for the minimap."""
        n = self.n
        edges = np.linspace(0, n, bins + 1).astype(int)
        x = self.bip.astype(np.float32)
        rms = [float(np.sqrt(np.mean(x[:, edges[i]:edges[i + 1]] ** 2))) if edges[i + 1] > edges[i] else 0.0
               for i in range(bins)]
        return {"bins": bins, "duration_s": n / self.fs, "rms": [round(v, 2) for v in rms]}
