"""Study-level triage evaluation on simulated routine EEGs (30 min): for seizure recordings the 30 min centred on
the first seizure onset (+-15 min), for seizure-free recordings the first 30 min. Writes results into bundle.json.
python ml/study_level.py models/bundles/current"""
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))
from train import split_of  # noqa: E402
from neuroread.eeg.io import Prepared  # noqa: E402
from neuroread.ml.inference import analyse, load_bundle  # noqa: E402

bdir = sys.argv[1]
b = load_bundle(bdir)
ix = json.load(open("data/chbmit_prep/index.json"))
out = {}
for split in ("val", "test"):
    res = {"with_seizure": {"urgent": 0, "review": 0, "routine": 0}, "seizure_free": {"urgent": 0, "review": 0, "routine": 0}}
    for f in [x for x in ix if split_of(x["patient"]) == split]:
        x = np.load(f["file"]).astype(np.float32)
        a0 = max(0, int(f["seizures"][0][0] * 200) - 900 * 200) if f["seizures"] else 0
        r = analyse(b, Prepared(data=x[:, a0:a0 + 1800 * 200], ch_names=f["channels"], missing=[]))
        res["with_seizure" if f["seizures"] else "seizure_free"][r["priority"]] += 1
    out[split] = res
    print(split, json.dumps(res))
p = os.path.join(bdir, "bundle.json")
meta = json.load(open(p))
meta["metrics"]["study_level"] = {"protocol": "simulated 30-min routine EEGs (seizure recordings: +-15 min around first onset; "
                                              "seizure-free: first 30 min)", **out}
json.dump(meta, open(p, "w"), indent=1)
