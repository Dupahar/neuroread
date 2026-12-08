from __future__ import annotations

import base64
import datetime as dt
import hashlib
import json

import numpy as np
from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session as DBSession

from ..config import get_settings
from ..crypto import blind_index, dec_field, enc_field
from ..db import get_db
from ..models import Patient, Report, Study, User, now
from ..security import audit, full_user, require_roles, upload_limiter
from ..storage import store
from .. import worker

router = APIRouter(prefix="/api", tags=["studies"])
uploader = require_roles("admin", "clinic_admin", "technician")
reader = require_roles("admin", "neurologist")

PRIORITY_ORDER = {"urgent": 0, "review": 1, "routine": 2, None: 3}


def can_view(user: User, st: Study) -> bool:
    if user.role in ("admin", "neurologist"):
        return True
    return user.clinic_id is not None and st.clinic_id == user.clinic_id


def get_study(db: DBSession, user: User, code: str) -> Study:
    st = db.scalar(select(Study).where(Study.code == code))
    if not st or not can_view(user, st):
        raise HTTPException(404, "Study not found")
    return st


def patient_out(p: Patient) -> dict:
    return {"id": p.id, "name": dec_field(p.name_enc, f"patient:{p.id}:name"),
            "mrn": dec_field(p.mrn_enc, f"patient:{p.id}:mrn"), "phone": dec_field(p.phone_enc, f"patient:{p.id}:phone"),
            "sex": p.sex, "age_years": p.age_years}


def study_summary(st: Study, db: DBSession) -> dict:
    tat = None
    if st.signed_at:
        tat = round((st.signed_at - st.created_at).total_seconds() / 3600, 1)
    return {
        "code": st.code, "status": st.status, "priority": st.priority, "created_at": st.created_at.isoformat(),
        "clinic": {"id": st.clinic_id, "name": st.clinic.name, "city": st.clinic.city},
        "patient": patient_out(st.patient), "indication": st.indication, "duration_s": st.duration_s,
        "qc_grade": (st.qc or {}).get("grade"), "ai_events": (st.ai or {}).get("n_events"),
        "ai_max_probability": (st.ai or {}).get("max_probability"),
        "assigned_to": {"id": st.assignee.id, "name": st.assignee.name} if st.assignee else None,
        "uploaded_by": st.uploader.name, "signed_at": st.signed_at.isoformat() if st.signed_at else None,
        "turnaround_h": tat, "error": st.error,
    }


# ------------------------------------------------------------------- upload
@router.post("/studies", status_code=202)
async def upload_study(
    request: Request,
    file: UploadFile = File(...),
    patient_name: str = Form(..., min_length=1, max_length=200),
    patient_mrn: str = Form("", max_length=80),
    patient_age: float | None = Form(None, ge=0, le=120),
    patient_sex: str = Form("", max_length=10),
    patient_phone: str = Form("", max_length=30),
    indication: str = Form("", max_length=2000),
    clinical_notes: str = Form("", max_length=4000),
    medications: str = Form("", max_length=1000),
    recording_conditions: str = Form("{}", max_length=2000),
    consent_recorded: bool = Form(...),
    consent_research: bool = Form(False),
    clinic_id: int | None = Form(None),
    user: User = Depends(uploader),
    db: DBSession = Depends(get_db),
):
    if not consent_recorded:
        raise HTTPException(400, "Patient consent must be recorded before uploading.")
    if not upload_limiter.check(str(user.id)):
        raise HTTPException(429, "Upload limit reached. Please try again later.")
    cid = user.clinic_id if user.role != "admin" else clinic_id
    if not cid:
        raise HTTPException(400, "Choose the clinic this study belongs to.")
    name = (file.filename or "upload.edf").replace("\\", "/").split("/")[-1][:200]
    if not name.lower().endswith((".edf", ".bdf")):
        raise HTTPException(400, "Please upload an EDF or BDF file (export from your EEG machine as EDF/EDF+).")
    limit = get_settings().max_upload_mb * 1024 * 1024
    chunks, size, h = [], 0, hashlib.sha256()
    while chunk := await file.read(1 << 20):
        size += len(chunk)
        if size > limit:
            raise HTTPException(413, f"File is larger than {get_settings().max_upload_mb} MB.")
        h.update(chunk)
        chunks.append(chunk)
    blob = b"".join(chunks)
    if size < 256:
        raise HTTPException(400, "The file is empty or incomplete.")
    sha = h.hexdigest()
    dup = db.scalar(select(Study).where(Study.clinic_id == cid, Study.file_sha256 == sha))
    if dup:
        raise HTTPException(409, f"This exact recording was already uploaded as study {dup.code}.")
    try:
        cond = json.loads(recording_conditions or "{}")
        if not isinstance(cond, dict):
            cond = {}
    except json.JSONDecodeError:
        cond = {}

    # patient: reuse by MRN within the clinic, else create
    patient = None
    mrn = patient_mrn.strip()
    if mrn:
        patient = db.scalar(select(Patient).where(Patient.clinic_id == cid, Patient.mrn_index == blind_index(mrn)))
    if patient is None:
        patient = Patient(clinic_id=cid, name_enc="", sex=patient_sex or None, age_years=patient_age)
        db.add(patient)
        db.flush()
        patient.name_enc = enc_field(patient_name.strip(), f"patient:{patient.id}:name")
        if mrn:
            patient.mrn_index = blind_index(mrn)
            patient.mrn_enc = enc_field(mrn, f"patient:{patient.id}:mrn")
        if patient_phone.strip():
            patient.phone_enc = enc_field(patient_phone.strip(), f"patient:{patient.id}:phone")
    else:
        if patient_age is not None:
            patient.age_years = patient_age
        if patient_sex:
            patient.sex = patient_sex

    st = Study(clinic_id=cid, patient_id=patient.id, uploaded_by=user.id, indication=indication or None,
               clinical_notes=clinical_notes or None, medications=medications or None, recording_conditions=cond,
               consent_recorded=True, consent_research=consent_research, file_name=name, file_key="pending",
               file_sha256=sha, file_size=size)
    db.add(st)
    db.flush()
    st.file_key = store().put(blob, f"study:{st.id}:eeg", "eeg")
    db.commit()
    audit(db, "study.uploaded", user, "study", st.code, request, size=size, consent_research=consent_research)
    worker.enqueue(st.id)
    return study_summary(st, db)


# ------------------------------------------------------------------- list / detail
@router.get("/studies")
def list_studies(status: str | None = None, priority: str | None = None, q: str | None = None, mine: bool = False,
                 limit: int = 200, user: User = Depends(full_user), db: DBSession = Depends(get_db)):
    query = select(Study)
    if user.role in ("technician", "clinic_admin"):
        query = query.where(Study.clinic_id == user.clinic_id)
    if status:
        query = query.where(Study.status.in_(status.split(",")))
    if priority:
        query = query.where(Study.priority.in_(priority.split(",")))
    if mine:
        query = query.where(or_(Study.assigned_to == user.id, Study.uploaded_by == user.id))
    rows = list(db.scalars(query.order_by(Study.created_at.desc()).limit(min(limit, 1000))))
    out = [study_summary(s, db) for s in rows]
    if q:
        ql = q.strip().lower()
        out = [s for s in out if ql in s["code"].lower() or ql in (s["patient"]["name"] or "").lower()
               or ql in (s["patient"]["mrn"] or "").lower() or ql in s["clinic"]["name"].lower()]
    if user.role == "neurologist" and status and set(status.split(",")) <= {"awaiting_review", "in_review"}:
        out.sort(key=lambda s: (PRIORITY_ORDER.get(s["priority"], 3), s["created_at"]))
    return out


@router.get("/studies/{code}")
def study_detail(code: str, request: Request, user: User = Depends(full_user), db: DBSession = Depends(get_db)):
    st = get_study(db, user, code)
    d = study_summary(st, db)
    d.update(clinical_notes=st.clinical_notes, medications=st.medications, recording_conditions=st.recording_conditions,
             consent_research=st.consent_research, file_name=st.file_name, file_size=st.file_size,
             file_sha256=st.file_sha256, channels=st.channels, qc=st.qc, ai=st.ai,
             processed_at=st.processed_at.isoformat() if st.processed_at else None)
    if st.signal_key:
        sig = worker.signal_store_for(st)
        d["viewer"] = {"montages": sig.montages(), "duration_s": sig.n / sig.fs, "fs": sig.fs}
    reports = list(db.scalars(select(Report).where(Report.study_id == st.id).order_by(Report.version)))
    d["reports"] = [{"version": r.version, "status": r.status, "signed_at": r.signed_at.isoformat() if r.signed_at else None,
                     "signer": r.signer.name if r.signer else None, "verify_code": r.verify_code} for r in reports]
    audit(db, "study.viewed", user, "study", st.code, request)
    return d


@router.get("/studies/{code}/signal")
def study_signal(code: str, start: float = 0.0, dur: float = 10.0, montage: str = "longitudinal",
                 user: User = Depends(full_user), db: DBSession = Depends(get_db)):
    """One page of EEG for the viewer: int16 little-endian base64, value * scale = microvolts."""
    st = get_study(db, user, code)
    if not st.signal_key:
        raise HTTPException(409, "Signal not ready yet.")
    dur = float(min(max(dur, 1.0), 60.0))
    sig = worker.signal_store_for(st)
    try:
        data, names = sig.page(montage, max(0.0, start), dur)
    except ValueError:
        raise HTTPException(400, "Unknown montage")
    scale = 0.1  # 0.1 uV resolution, range +-3276 uV
    q = np.clip(np.round(data / scale), -32767, 32767).astype("<i2")
    return {"start_s": start, "fs": sig.fs, "n": int(q.shape[1]), "channels": names, "scale": scale,
            "data": [base64.b64encode(row.tobytes()).decode() for row in q]}


@router.get("/studies/{code}/overview")
def study_overview(code: str, user: User = Depends(full_user), db: DBSession = Depends(get_db)):
    st = get_study(db, user, code)
    if not st.signal_key:
        raise HTTPException(409, "Signal not ready yet.")
    return worker.signal_store_for(st).overview()


# ------------------------------------------------------------------- workflow actions
@router.post("/studies/{code}/claim")
def claim(code: str, request: Request, user: User = Depends(reader), db: DBSession = Depends(get_db)):
    st = get_study(db, user, code)
    if st.status not in ("awaiting_review", "in_review"):
        raise HTTPException(409, f"Study is {st.status.replace('_', ' ')} and cannot be claimed.")
    if st.assigned_to and st.assigned_to != user.id and st.status == "in_review":
        raise HTTPException(409, f"{st.assignee.name} is already reviewing this study.")
    st.assigned_to, st.status = user.id, "in_review"
    db.commit()
    audit(db, "study.claimed", user, "study", st.code, request)
    return study_summary(st, db)


@router.post("/studies/{code}/release")
def release(code: str, request: Request, user: User = Depends(reader), db: DBSession = Depends(get_db)):
    st = get_study(db, user, code)
    if st.status != "in_review" or (st.assigned_to != user.id and user.role != "admin"):
        raise HTTPException(409, "You are not reviewing this study.")
    st.assigned_to, st.status = None, "awaiting_review"
    db.commit()
    audit(db, "study.released", user, "study", st.code, request)
    return study_summary(st, db)


@router.post("/studies/{code}/reprocess")
def reprocess(code: str, request: Request, user: User = Depends(require_roles("admin")), db: DBSession = Depends(get_db)):
    st = get_study(db, user, code)
    if st.status == "signed":
        raise HTTPException(409, "Signed studies cannot be reprocessed.")
    st.status, st.error, st.ai, st.qc, st.priority = "processing", None, None, None, None
    db.commit()
    audit(db, "study.reprocess", user, "study", st.code, request)
    worker.enqueue(st.id)
    return study_summary(st, db)


@router.get("/stats")
def stats(user: User = Depends(full_user), db: DBSession = Depends(get_db)):
    q = select(Study.status, Study.priority, func.count(Study.id)).group_by(Study.status, Study.priority)
    if user.role in ("technician", "clinic_admin"):
        q = q.where(Study.clinic_id == user.clinic_id)
    by_status: dict[str, int] = {}
    by_priority: dict[str, int] = {}
    for s, p, n in db.execute(q):
        by_status[s] = by_status.get(s, 0) + n
        if s in ("awaiting_review", "in_review"):
            by_priority[p or "none"] = by_priority.get(p or "none", 0) + n
    since = now() - dt.timedelta(days=30)
    sq = select(Study).where(Study.signed_at.is_not(None), Study.signed_at >= since)
    if user.role in ("technician", "clinic_admin"):
        sq = sq.where(Study.clinic_id == user.clinic_id)
    tats = sorted((s.signed_at - s.created_at).total_seconds() / 3600 for s in db.scalars(sq))
    return {"by_status": by_status, "queue_by_priority": by_priority, "signed_30d": len(tats),
            "median_turnaround_h": round(tats[len(tats) // 2], 1) if tats else None,
            "processing_queue": worker.queue_depth()}
