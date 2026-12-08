"""Download a CHB-MIT subset: every file containing a seizure + N seizure-free files per patient.
Source: PhysioNet CHB-MIT Scalp EEG Database v1.0.0 (ODC-BY). Resumable; verifies size."""
import os, re, sys, time, urllib.parse, urllib.request, concurrent.futures as cf
BASE = os.environ.get("CHBMIT_BASE", "https://physionet-open.s3.amazonaws.com/chbmit/1.0.0/")  # AWS Open Data mirror of PhysioNet
OUT = sys.argv[1]
N_FREE = int(sys.argv[2]) if len(sys.argv) > 2 else 2
UA = {"User-Agent": "python-urllib"}
def get(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=120)


def fetch_retry(rel):
    for attempt in range(4):
        try:
            return fetch(rel)
        except Exception as e:  # noqa: BLE001 - keep going; report at the end
            err = f"{type(e).__name__}: {e}"
            time.sleep(3 * (attempt + 1))
    return rel, "FAILED " + err
def fetch(rel):
    dst = os.path.join(OUT, rel)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with get(BASE + urllib.parse.quote(rel)) as r:  # '+' in names must be %2B on S3
        size = int(r.headers.get("Content-Length", 0))
        if os.path.exists(dst) and os.path.getsize(dst) == size:
            return rel, "skip"
        tmp = dst + ".part"
        with open(tmp, "wb") as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
    os.replace(tmp, dst)
    return rel, size
jobs = []
for p in range(1, 25):
    pid = f"chb{p:02d}"
    rel = f"{pid}/{pid}-summary.txt"
    fetch(rel)
    txt = open(os.path.join(OUT, rel), encoding="latin-1").read()
    blocks = re.split(r"\n(?=File Name:)", txt)
    seiz, free = [], []
    for b in blocks:
        m = re.search(r"File Name:\s*(\S+\.edf)", b)
        if not m: continue
        n = re.search(r"Number of Seizures in File:\s*(\d+)", b)
        (seiz if n and int(n.group(1)) > 0 else free).append(m.group(1))
    # spread seizure-free picks across the recording session
    step = max(1, len(free) // max(1, N_FREE))
    picks = free[::step][:N_FREE]
    jobs += [f"{pid}/{f}" for f in seiz + picks]
print("files to fetch:", len(jobs), flush=True)
done = 0
with cf.ThreadPoolExecutor(8) as ex:
    for rel, st in ex.map(fetch_retry, jobs):
        done += 1
        print(f"[{done}/{len(jobs)}] {rel} {st}", flush=True)
print("DONE")
