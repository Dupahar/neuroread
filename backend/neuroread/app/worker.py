"""Background processing: decrypt -> read -> montage -> QC -> AI first read -> viewer signal. One GPU worker."""
from __future__ import annotations

import logging
import queue
import threading
import traceback
from collections import OrderedDict

from sqlalchemy import select

from ..eeg.io import EEGReadError, prepare, read_edf_bytes
from ..eeg.qc import run_qc
from ..eeg.viewer import SignalStore, build_signal_store
from .config import get_settings
from .db import SessionLocal
from .models import Study, now
from .security import audit
from .storage import store

log = logging.getLogger("neuroread.worker")
_q: "queue.Queue[int]" = queue.Queue()
_started = False
_bundle_error: str | None = None


def model_status() -> dict:
    path = get_settings().model_bundle
    if not (path / "bundle.json").exists():
        return {"available": False, "reason": "No trained model bundle installed yet."}
    try:
        from ..ml.inference import load_bundle

        b = load_bundle(str(path))
        m = b.meta
        return {"available": True, "name": m.get("name"), "version": m.get("version"), "backbone": m.get("backbone"),
                "device": str(b.device), "thresholds": m.get("thresholds"), "metrics": m.get("metrics"),
                "training": m.get("training"), "intended_use": m.get("intended_use"), "created": m.get("created"),
                "weights_sha256": m.get("weights_sha256")}
    except Exception as e:  # noqa: BLE001
        return {"available": False, "reason": f"Model failed to load: {e}"}


def _process(study_id: int) -> None:
    db = SessionLocal()
    try:
        st = db.get(Study, study_id)
        if not st or st.status != "processing":
            return
        blob = store().get(st.file_key, f"study:{st.id}:eeg")
        try:
            rec = read_edf_bytes(blob, st.file_name)
            prep = prepare(rec)
        except EEGReadError as e:
            st.status, st.error, st.processed_at = "qc_failed", str(e), now()
            st.qc = {"grade": "poor", "readable": False, "issues": [
                {"level": "fail", "code": "unreadable", "message": str(e),
                 "fix": "Export the recording as EDF/EDF+ with standard 10-20 channel names and upload again."}]}
            db.commit()
            audit(db, "study.qc_failed", None, "study", st.code, reason="unreadable")
            return
        qc = run_qc(rec, prep)
        st.qc, st.duration_s, st.channels = qc, rec.duration_s, prep.ch_names
        st.signal_key = store().put(build_signal_store(rec, prep.data, prep.ch_names), f"study:{st.id}:signal", "signal")
        if not qc["readable"]:
            st.status, st.priority, st.processed_at = "qc_failed", None, now()
            db.commit()
            audit(db, "study.qc_failed", None, "study", st.code, grade=qc["grade"])
            return
        ms = model_status()
        if ms["available"]:
            from ..ml.inference import analyse, load_bundle

            st.ai = analyse(load_bundle(str(get_settings().model_bundle)), prep)
            st.priority = st.ai["priority"]
        else:
            st.ai = {"unavailable": True, "reason": ms["reason"],
                     "disclaimer": "AI first read unavailable; study queued for full manual review."}
            st.priority = "review"
        st.status, st.processed_at = "awaiting_review", now()
        db.commit()
        audit(db, "study.processed", None, "study", st.code, priority=st.priority, qc=qc["grade"])
    except Exception as e:  # noqa: BLE001
        log.error("processing failed for %s: %s", study_id, traceback.format_exc())
        db.rollback()
        st = db.get(Study, study_id)
        if st:
            st.status, st.error = "failed", f"Processing error: {type(e).__name__}"
            db.commit()
    finally:
        db.close()


def _loop() -> None:
    while True:
        sid = _q.get()
        try:
            _process(sid)
        finally:
            _q.task_done()


def start() -> None:
    global _started
    if _started:
        return
    _started = True
    threading.Thread(target=_loop, name="neuroread-worker", daemon=True).start()
    db = SessionLocal()
    try:  # resume anything interrupted by a restart
        for sid in db.scalars(select(Study.id).where(Study.status == "processing")):
            _q.put(sid)
    finally:
        db.close()


def enqueue(study_id: int) -> None:
    _q.put(study_id)


def queue_depth() -> int:
    return _q.qsize()


# --------------------------------------------------------------------------- decrypted signal cache for the viewer
_sig_cache: "OrderedDict[int, SignalStore]" = OrderedDict()
_sig_lock = threading.Lock()


def signal_store_for(st: Study) -> SignalStore:
    with _sig_lock:
        if st.id in _sig_cache:
            _sig_cache.move_to_end(st.id)
            return _sig_cache[st.id]
    s = SignalStore(store().get(st.signal_key, f"study:{st.id}:signal"))
    with _sig_lock:
        _sig_cache[st.id] = s
        while len(_sig_cache) > 6:
            _sig_cache.popitem(last=False)
    return s
