"""CHB-MIT EDF -> canonical double-banana, filtered, 200 Hz float16 arrays + seizure intervals.

Usage: python ml/prepare_chbmit.py data/chbmit data/chbmit_prep
Output: <out>/<pid>/<file>.npy  [k, samples] float16 (microvolts) and <out>/index.json
"""
import json
import os
import re
import sys
import concurrent.futures as cf

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
from neuroread.eeg.io import prepare, read_edf_path  # noqa: E402


def parse_summary(path: str) -> dict[str, list[tuple[float, float]]]:
    txt = open(path, encoding="latin-1").read()
    out: dict[str, list[tuple[float, float]]] = {}
    for block in re.split(r"\n(?=File Name:)", txt):
        m = re.search(r"File Name:\s*(\S+\.edf)", block)
        if not m:
            continue
        starts = [float(s) for s in re.findall(r"Seizure(?:\s+\d+)?\s+Start Time:\s*(\d+)\s*seconds", block)]
        ends = [float(s) for s in re.findall(r"Seizure(?:\s+\d+)?\s+End Time:\s*(\d+)\s*seconds", block)]
        out[m.group(1)] = list(zip(starts, ends))
    return out


def work(args):
    src, dst, seizures = args
    if os.path.exists(dst):
        meta = json.load(open(dst + ".json"))
        return meta
    try:
        rec = read_edf_path(src)
        prep = prepare(rec)
    except Exception as e:  # noqa: BLE001 - skip unreadable files, report them
        return {"error": f"{src}: {e}"}
    np.save(dst, prep.data.astype(np.float16))
    meta = {"file": os.path.relpath(dst), "channels": prep.ch_names, "missing": prep.missing,
            "n_samples": int(prep.data.shape[1]), "seizures": seizures}
    json.dump(meta, open(dst + ".json", "w"))
    return meta


def main(src_root: str, out_root: str):
    jobs = []
    for pid in sorted(os.listdir(src_root)):
        pdir = os.path.join(src_root, pid)
        summ = os.path.join(pdir, f"{pid}-summary.txt")
        if not os.path.isfile(summ):
            continue
        sz = parse_summary(summ)
        os.makedirs(os.path.join(out_root, pid), exist_ok=True)
        for fn in sorted(os.listdir(pdir)):
            if fn.endswith(".edf") and fn in sz:
                jobs.append((os.path.join(pdir, fn), os.path.join(out_root, pid, fn[:-4] + ".npy"), sz[fn]))
    print("files:", len(jobs), flush=True)
    index = []
    with cf.ProcessPoolExecutor(max_workers=3) as ex:
        for i, meta in enumerate(ex.map(work, jobs)):
            if "error" in meta:
                print("SKIP", meta["error"], flush=True)
                continue
            meta["patient"] = meta["file"].replace("\\", "/").split("/")[-2]
            index.append(meta)
            if i % 10 == 0:
                print(f"[{i + 1}/{len(jobs)}] {meta['file']} ch={len(meta['channels'])} sz={len(meta['seizures'])}", flush=True)
    json.dump(index, open(os.path.join(out_root, "index.json"), "w"), indent=1)
    n_sz = sum(len(m["seizures"]) for m in index)
    hrs = sum(m["n_samples"] for m in index) / 200 / 3600
    print(f"DONE files={len(index)} seizures={n_sz} hours={hrs:.1f}")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
