from __future__ import annotations

import hashlib
import json

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response as RawResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from ..db import get_db
from ..models import Report, Study, User, now, public_code
from ..reportpdf import render_pdf
from ..security import RateLimiter, audit, client_ip, full_user, require_roles, verify_password, verify_totp
from ..storage import store
from .studies import get_study, patient_out

router = APIRouter(prefix="/api", tags=["reports"])
reader = require_roles("admin", "neurologist")
verify_limiter = RateLimiter(limit=30, window_s=60)

TEMPLATES = [
    {"id": "normal_awake", "label": "Normal awake EEG", "content": {
        "background": "Well-organised, symmetric background. Posterior dominant rhythm of 9-10 Hz, reactive to eye opening.",
        "epileptiform": "No epileptiform discharges.", "seizures": "No electrographic seizures recorded.",
        "other": "", "classification": "normal",
        "impression": "Normal awake EEG.",
        "correlation": "A normal EEG does not exclude a clinical diagnosis of epilepsy.",
        "recommendations": "Clinical correlation. Consider sleep-deprived EEG if clinical suspicion persists."}},
    {"id": "focal_ied", "label": "Focal epileptiform discharges", "content": {
        "background": "Background is otherwise well organised with a reactive posterior dominant rhythm.",
        "epileptiform": "Intermittent sharp waves / spikes over the [left/right] [temporal/frontal] region, maximal at [electrode].",
        "seizures": "No electrographic seizures recorded.", "other": "", "classification": "abnormal",
        "impression": "Abnormal EEG due to focal epileptiform discharges over the [region].",
        "correlation": "Findings indicate focal cortical irritability with potential for focal-onset seizures.",
        "recommendations": "Correlate clinically; neuroimaging (MRI brain) recommended if not already done."}},
    {"id": "generalized_sw", "label": "Generalised spike-and-wave", "content": {
        "background": "Background is normal for age.",
        "epileptiform": "Bursts of generalised [3 Hz] spike-and-wave discharges lasting up to [n] s.",
        "seizures": "", "other": "", "classification": "abnormal",
        "impression": "Abnormal EEG due to generalised spike-and-wave discharges.",
        "correlation": "Findings support a generalised epilepsy in the appropriate clinical context.",
        "recommendations": "Clinical correlation and treatment review by the treating physician."}},
    {"id": "seizure_captured", "label": "Electrographic seizure captured", "content": {
        "background": "",
        "epileptiform": "",
        "seizures": "[n] electrographic seizure(s) recorded at [time], arising from the [region], lasting [duration] s, "
                    "with evolution in frequency and amplitude. Clinical correlate: [describe / none observed].",
        "other": "", "classification": "abnormal",
        "impression": "Abnormal EEG with electrographic seizure(s) arising from the [region].",
        "correlation": "Findings confirm ongoing seizure activity.",
        "recommendations": "Urgent review by the treating physician."}},
    {"id": "diffuse_slowing", "label": "Diffuse slowing", "content": {
        "background": "Diffuse theta/delta slowing of the background; posterior dominant rhythm [absent / slow at n Hz].",
        "epileptiform": "No epileptiform discharges.", "seizures": "No electrographic seizures recorded.", "other": "",
        "classification": "abnormal", "impression": "Abnormal EEG due to diffuse slowing.",
        "correlation": "Non-specific; consistent with a diffuse cerebral dysfunction (e.g. encephalopathy).",
        "recommendations": "Clinical correlation."}},
]

FIELDS = ("history", "technical", "background", "epileptiform", "seizures", "other", "ai_agreement", "ai_note",
          "classification", "impression", "correlation", "recommendations")


def _fmt_t(s: float) -> str:
    s = int(s)
    return f"{s // 3600:d}:{s % 3600 // 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60:02d}:{s % 60:02d}"


def prefill(st: Study) -> dict:
    qc, ai = st.qc or {}, st.ai or {}
    cond = st.recording_conditions or {}
    states = [k.replace("_", " ") for k, v in cond.items() if v is True]
    tech = (f"Routine scalp EEG, {round((st.duration_s or 0) / 60, 1)} min, international 10-20 system, "
            f"{len(st.channels or [])} bipolar derivations analysed. "
            f"Recording quality: {qc.get('grade', 'n/a')} (artefact {qc.get('artefact_pct', 'n/a')}%)."
            + (f" Conditions: {', '.join(states)}." if states else ""))
    hist = " ".join(x for x in [st.indication or "", st.clinical_notes or "",
                                f"Medications: {st.medications}." if st.medications else ""] if x).strip()
    ai_note = ""
    if ai and not ai.get("unavailable"):
        if ai.get("events"):
            ai_note = "AI flagged: " + "; ".join(
                f"{_fmt_t(e['start_s'])}-{_fmt_t(e['end_s'])}"
                + (f" peak {_fmt_t(e['peak_s'])}" if "peak_s" in e else "")
                + f" ({e['confidence']}, {', '.join(e['channels'][:2])})"
                for e in ai["events"][:6])
        else:
            ai_note = "AI first read: no seizure-like segments flagged."
    return {"history": hist, "technical": tech, "background": "", "epileptiform": "", "seizures": "", "other": "",
            "ai_agreement": "", "ai_note": ai_note, "classification": "", "impression": "", "correlation": "",
            "recommendations": ""}


def report_out(r: Report | None) -> dict | None:
    if not r:
        return None
    return {"id": r.id, "version": r.version, "status": r.status, "content": r.content, "author": r.author.name,
            "updated_at": r.updated_at.isoformat(), "signed_at": r.signed_at.isoformat() if r.signed_at else None,
            "signer": {"name": r.signer.name, "registration_no": r.signer.registration_no,
                       "qualification": r.signer.qualification} if r.signer else None,
            "verify_code": r.verify_code, "signature_hash": r.signature_hash, "amend_reason": r.amend_reason}


def latest(db: DBSession, st: Study) -> Report | None:
    return db.scalar(select(Report).where(Report.study_id == st.id, Report.status != "superseded")
                     .order_by(Report.version.desc()).limit(1))


@router.get("/report-templates")
def templates(user: User = Depends(reader)):
    return TEMPLATES


@router.get("/studies/{code}/report")
def get_report(code: str, user: User = Depends(full_user), db: DBSession = Depends(get_db)):
    st = get_study(db, user, code)
    r = latest(db, st)
    signed = db.scalar(select(Report).where(Report.study_id == st.id, Report.status == "signed")
                       .order_by(Report.version.desc()).limit(1))
    if user.role not in ("admin", "neurologist"):
        return {"report": report_out(signed), "signed": report_out(signed)}  # clinics only ever see signed reports
    return {"report": report_out(r), "signed": report_out(signed), "prefill": prefill(st)}


class ReportIn(BaseModel):
    content: dict = Field(default_factory=dict)


def _clean(content: dict) -> dict:
    out = {}
    for k in FIELDS:
        v = content.get(k, "")
        out[k] = str(v)[:8000] if v is not None else ""
    if out["classification"] not in ("", "normal", "abnormal"):
        raise HTTPException(400, "Classification must be normal or abnormal.")
    if out["ai_agreement"] not in ("", "agree", "partial", "disagree", "not_used"):
        raise HTTPException(400, "Invalid AI agreement value.")
    return out


@router.put("/studies/{code}/report")
def save_draft(code: str, body: ReportIn, request: Request, user: User = Depends(reader), db: DBSession = Depends(get_db)):
    st = get_study(db, user, code)
    if st.status not in ("awaiting_review", "in_review", "signed"):
        raise HTTPException(409, "This study is not ready for reporting.")
    r = latest(db, st)
    if r and r.status == "signed":
        raise HTTPException(409, "Report already signed. Create an amendment to change it.")
    if st.status in ("awaiting_review", "in_review"):
        if st.assigned_to and st.assigned_to != user.id and st.status == "in_review":
            raise HTTPException(409, f"{st.assignee.name} is reviewing this study.")
        st.assigned_to, st.status = user.id, "in_review"
    content = _clean(body.content)
    if not r:
        r = Report(study_id=st.id, version=1, author_id=user.id, content=content)
        db.add(r)
    else:
        r.content = content
        r.author_id = user.id
    db.commit()
    return {"report": report_out(r)}


class SignIn(BaseModel):
    password: str | None = None
    code: str | None = None


@router.post("/studies/{code}/report/sign")
def sign(code: str, body: SignIn, request: Request, user: User = Depends(require_roles("neurologist")),
         db: DBSession = Depends(get_db)):
    st = get_study(db, user, code)
    r = latest(db, st)
    if not r or r.status != "draft":
        raise HTTPException(409, "There is no draft report to sign.")
    # content checks first, so an incomplete report does not use up the one-time authenticator code
    c = r.content
    missing = [label for k, label in (("classification", "Normal / abnormal classification"), ("impression", "Impression"),
                                      ("background", "Background activity")) if not (c.get(k) or "").strip()]
    if st.ai and not st.ai.get("unavailable") and not c.get("ai_agreement"):
        missing.append("Your assessment of the AI first read")
    if missing:
        raise HTTPException(400, "Please complete: " + ", ".join(missing) + ".")
    if not user.registration_no:
        raise HTTPException(400, "Add your medical council registration number to your profile before signing.")
    # re-authentication at the moment of signing
    ok = verify_totp(user, body.code or "") if user.totp_enabled else verify_password(user, body.password or "")
    db.commit()
    if not ok:
        audit(db, "report.sign_failed", user, "study", st.code, request)
        raise HTTPException(401, "Verification failed. Enter the current code from your authenticator app (each code works only once)."
                            if user.totp_enabled else "Password is incorrect.")
    r.signed_at = now().replace(microsecond=0)
    r.signed_by = user.id
    r.verify_code = public_code("V")
    canonical = json.dumps({"study": st.code, "file_sha256": st.file_sha256, "version": r.version, "content": c,
                            "signer": user.id, "registration_no": user.registration_no,
                            "signed_at": r.signed_at.isoformat(), "ai_model": (st.ai or {}).get("model")},
                           sort_keys=True)
    r.signature_hash = hashlib.sha256(canonical.encode()).hexdigest()
    r.status = "signed"
    for old in db.scalars(select(Report).where(Report.study_id == st.id, Report.status == "signed", Report.id != r.id)):
        old.status = "superseded"
    db.flush()
    pdf = render_pdf(st, r, user, patient_out(st.patient))
    r.pdf_key = store().put(pdf, f"report:{r.id}:pdf", "reports")
    st.status, st.signed_at = "signed", r.signed_at
    db.commit()
    audit(db, "report.signed", user, "study", st.code, request, version=r.version, signature=r.signature_hash[:16],
          classification=c.get("classification"), ai_agreement=c.get("ai_agreement"))
    return {"report": report_out(r)}


class AmendIn(BaseModel):
    reason: str = Field(min_length=5, max_length=1000)


@router.post("/studies/{code}/report/amend")
def amend(code: str, body: AmendIn, request: Request, user: User = Depends(require_roles("neurologist")),
          db: DBSession = Depends(get_db)):
    st = get_study(db, user, code)
    r = latest(db, st)
    if not r or r.status != "signed":
        raise HTTPException(409, "Only a signed report can be amended.")
    new = Report(study_id=st.id, version=r.version + 1, author_id=user.id, content=dict(r.content),
                 amend_reason=body.reason)
    db.add(new)
    db.commit()
    audit(db, "report.amendment_started", user, "study", st.code, request, reason=body.reason)
    return {"report": report_out(new)}


@router.get("/studies/{code}/report.pdf")
def report_pdf(code: str, request: Request, version: int | None = None, user: User = Depends(full_user),
               db: DBSession = Depends(get_db)):
    st = get_study(db, user, code)
    q = select(Report).where(Report.study_id == st.id, Report.status.in_(("signed", "superseded")))
    q = q.where(Report.version == version) if version else q.where(Report.status == "signed")
    r = db.scalar(q.order_by(Report.version.desc()).limit(1))
    if not r or not r.pdf_key:
        raise HTTPException(404, "No signed report yet.")
    audit(db, "report.downloaded", user, "study", st.code, request, version=r.version)
    pdf = store().get(r.pdf_key, f"report:{r.id}:pdf")
    return RawResponse(pdf, media_type="application/pdf", headers={
        "Content-Disposition": f'attachment; filename="NeuroRead_{st.code}_v{r.version}.pdf"',
        "Cache-Control": "no-store"})


@router.get("/verify/{verify_code}")
def verify(verify_code: str, request: Request, db: DBSession = Depends(get_db)):
    """Public: anyone holding a printed report can confirm it is genuine. Discloses no patient identifiers."""
    if not verify_limiter.check(client_ip(request)):
        raise HTTPException(429, "Too many requests.")
    r = db.scalar(select(Report).where(Report.verify_code == verify_code.strip().upper()))
    if not r:
        return {"valid": False}
    return {"valid": True, "current": r.status == "signed", "study_code": r.study.code, "version": r.version,
            "clinic": r.study.clinic.name, "signed_by": r.signer.name if r.signer else None,
            "registration_no": r.signer.registration_no if r.signer else None,
            "signed_at": r.signed_at.isoformat() if r.signed_at else None,
            "classification": r.content.get("classification"), "signature_hash": r.signature_hash}
