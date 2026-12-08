"""Download MANAS weights + config pinned to an exact commit; record provenance and sha256.
python scripts/fetch_manas.py small|medium"""
import hashlib, json, os, sys, urllib.request
REPOS = {"small": "MannasAI/pratibha-1-small-40M", "medium": "MannasAI/pratibha-1-medium-400M"}
which = sys.argv[1]; repo = REPOS[which]; out = os.path.join("models", f"manas1-{which}"); os.makedirs(out, exist_ok=True)
UA = {"User-Agent": "python-urllib"}
info = json.loads(urllib.request.urlopen(urllib.request.Request(f"https://huggingface.co/api/models/{repo}", headers=UA), timeout=60).read())
rev = info["sha"]
for fn in ["config.json", "LICENSE", "model.safetensors"]:
    dst = os.path.join(out, fn)
    r = urllib.request.urlopen(urllib.request.Request(f"https://huggingface.co/{repo}/resolve/{rev}/{fn}", headers=UA), timeout=120)
    size = int(r.headers.get("Content-Length", 0))
    if os.path.exists(dst) and os.path.getsize(dst) == size:
        print("have", fn); continue
    h = hashlib.sha256(); n = 0
    with open(dst + ".part", "wb") as f:
        while c := r.read(1 << 20):
            f.write(c); h.update(c); n += len(c)
    os.replace(dst + ".part", dst); print(fn, n, h.hexdigest()[:16], flush=True)
sha = hashlib.sha256(open(os.path.join(out, "model.safetensors"), "rb").read()).hexdigest()
json.dump({"repo": repo, "revision": rev, "license": "GPL-3.0", "model_sha256": sha}, open(os.path.join(out, "source.json"), "w"), indent=1)
print("ok", repo, rev, sha[:16])
