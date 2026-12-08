from __future__ import annotations

import datetime as dt
import secrets

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session as DBSession

from ..config import get_settings
from ..crypto import token_hash
from ..db import get_db
from ..models import ROLES, AuditEvent, Clinic, Invite, Session, User, now
from ..security import audit, require_roles, verify_audit_chain
from .auth import user_out

router = APIRouter(prefix="/api/admin", tags=["admin"])
admin_only = require_roles("admin")
manager = require_roles("admin", "clinic_admin")


def clinic_out(c: Clinic, db: DBSession) -> dict:
    n_users = db.scalar(select(func.count(User.id)).where(User.clinic_id == c.id)) or 0
    return {"id": c.id, "name": c.name, "city": c.city, "state": c.state, "phone": c.phone, "active": c.active,
            "users": n_users, "created_at": c.created_at.isoformat()}


class ClinicIn(BaseModel):
    name: str = Field(min_length=2, max_length=200)
    city: str | None = Field(default=None, max_length=100)
    state: str | None = Field(default=None, max_length=100)
    phone: str | None = Field(default=None, max_length=40)
    active: bool = True


@router.get("/clinics")
def list_clinics(user: User = Depends(manager), db: DBSession = Depends(get_db)):
    q = select(Clinic).order_by(Clinic.name)
    if user.role == "clinic_admin":
        q = q.where(Clinic.id == user.clinic_id)
    return [clinic_out(c, db) for c in db.scalars(q)]


@router.post("/clinics")
def create_clinic(body: ClinicIn, request: Request, user: User = Depends(admin_only), db: DBSession = Depends(get_db)):
    c = Clinic(**body.model_dump())
    db.add(c)
    db.commit()
    audit(db, "clinic.created", user, "clinic", c.id, request, name=c.name)
    return clinic_out(c, db)


@router.put("/clinics/{cid}")
def update_clinic(cid: int, body: ClinicIn, request: Request, user: User = Depends(admin_only), db: DBSession = Depends(get_db)):
    c = db.get(Clinic, cid) or _404()
    for k, v in body.model_dump().items():
        setattr(c, k, v)
    db.commit()
    audit(db, "clinic.updated", user, "clinic", c.id, request)
    return clinic_out(c, db)


def _404():
    raise HTTPException(404, "Not found")


# ------------------------------------------------------------------- users & invites
@router.get("/users")
def list_users(user: User = Depends(manager), db: DBSession = Depends(get_db)):
    q = select(User).order_by(User.role, User.name)
    if user.role == "clinic_admin":
        q = q.where(User.clinic_id == user.clinic_id)
    out = []
    for u in db.scalars(q):
        d = user_out(u)
        d.update(is_active=u.is_active, last_login_at=u.last_login_at.isoformat() if u.last_login_at else None,
                 locked=bool(u.locked_until and u.locked_until > now()))
        out.append(d)
    return out


class InviteIn(BaseModel):
    email: EmailStr
    name: str | None = Field(default=None, max_length=200)
    role: str
    clinic_id: int | None = None


@router.post("/invites")
def create_invite(body: InviteIn, request: Request, user: User = Depends(manager), db: DBSession = Depends(get_db)):
    if body.role not in ROLES:
        raise HTTPException(400, "Unknown role")
    if user.role == "clinic_admin":
        if body.role not in ("technician", "clinic_admin"):
            raise HTTPException(403, "Clinic admins can invite technicians and clinic admins only.")
        body.clinic_id = user.clinic_id
    if body.role in ("technician", "clinic_admin") and not body.clinic_id:
        raise HTTPException(400, "Choose the clinic this person belongs to.")
    if body.role in ("admin", "neurologist"):
        body.clinic_id = None
    if db.scalar(select(User).where(func.lower(User.email) == body.email.lower())):
        raise HTTPException(409, "A user with this email already exists.")
    token = secrets.token_urlsafe(32)
    inv = Invite(token_hash=token_hash(token), email=body.email.lower(), name=body.name, role=body.role,
                 clinic_id=body.clinic_id, created_by=user.id, expires_at=now() + dt.timedelta(days=7))
    db.add(inv)
    db.commit()
    audit(db, "invite.created", user, "invite", inv.id, request, email=inv.email, role=inv.role)
    link = f"{get_settings().public_url.rstrip('/')}/invite/{token}"
    return {"id": inv.id, "link": link, "expires_at": inv.expires_at.isoformat(),
            "note": "Share this link privately (it works once, for 7 days)."}


@router.get("/invites")
def list_invites(user: User = Depends(manager), db: DBSession = Depends(get_db)):
    q = select(Invite).where(Invite.used_at.is_(None), Invite.purpose == "invite").order_by(Invite.created_at.desc())
    if user.role == "clinic_admin":
        q = q.where(Invite.clinic_id == user.clinic_id)
    return [{"id": i.id, "email": i.email, "role": i.role, "clinic_id": i.clinic_id,
             "expires_at": i.expires_at.isoformat(), "expired": i.expires_at < now()}
            for i in db.scalars(q)]


@router.delete("/invites/{iid}")
def revoke_invite(iid: int, request: Request, user: User = Depends(manager), db: DBSession = Depends(get_db)):
    inv = db.get(Invite, iid) or _404()
    if user.role == "clinic_admin" and inv.clinic_id != user.clinic_id:
        _404()
    inv.expires_at = now()
    db.commit()
    audit(db, "invite.revoked", user, "invite", inv.id, request)
    return {"ok": True}


class UserPatch(BaseModel):
    is_active: bool | None = None
    reset_mfa: bool | None = None
    unlock: bool | None = None


@router.patch("/users/{uid}")
def patch_user(uid: int, body: UserPatch, request: Request, user: User = Depends(manager), db: DBSession = Depends(get_db)):
    u = db.get(User, uid) or _404()
    if user.role == "clinic_admin" and u.clinic_id != user.clinic_id:
        _404()
    if u.id == user.id and body.is_active is False:
        raise HTTPException(400, "You cannot deactivate your own account.")
    if body.is_active is not None:
        u.is_active = body.is_active
        if not body.is_active:
            for s in db.scalars(select(Session).where(Session.user_id == u.id)):
                s.revoked = True
    if body.reset_mfa:
        if user.role != "admin":
            raise HTTPException(403, "Only administrators can reset two-step verification.")
        u.totp_enabled, u.totp_secret_enc, u.totp_last_step = False, None, 0
    if body.unlock:
        u.locked_until, u.failed_logins = None, 0
    db.commit()
    audit(db, "user.updated", user, "user", u.id, request, **body.model_dump(exclude_none=True))
    return user_out(u)


@router.post("/users/{uid}/reset-link")
def password_reset_link(uid: int, request: Request, user: User = Depends(manager), db: DBSession = Depends(get_db)):
    """One-time password reset link (24 h). Share it privately with the user, e.g. in person or by phone."""
    u = db.get(User, uid) or _404()
    if user.role == "clinic_admin" and (u.clinic_id != user.clinic_id or u.role not in ("technician", "clinic_admin")):
        _404()
    if u.role == "admin" and user.role != "admin":
        raise HTTPException(403, "Only administrators can reset an administrator's password.")
    for old in db.scalars(select(Invite).where(Invite.user_id == u.id, Invite.purpose == "reset", Invite.used_at.is_(None))):
        old.expires_at = now()
    token = secrets.token_urlsafe(32)
    inv = Invite(token_hash=token_hash(token), email=u.email, role=u.role, purpose="reset", user_id=u.id,
                 clinic_id=u.clinic_id, created_by=user.id, expires_at=now() + dt.timedelta(hours=24))
    db.add(inv)
    db.commit()
    audit(db, "user.reset_link_created", user, "user", u.id, request)
    return {"link": f"{get_settings().public_url.rstrip('/')}/reset/{token}", "expires_at": inv.expires_at.isoformat(),
            "note": "Share this link privately with the user. It works once, for 24 hours."}


# ------------------------------------------------------------------- audit
@router.get("/audit")
def list_audit(limit: int = 200, before_id: int | None = None, action: str | None = None,
               user: User = Depends(admin_only), db: DBSession = Depends(get_db)):
    q = select(AuditEvent).order_by(AuditEvent.id.desc()).limit(min(limit, 500))
    if before_id:
        q = q.where(AuditEvent.id < before_id)
    if action:
        q = q.where(AuditEvent.action.like(f"{action}%"))
    return [{"id": e.id, "ts": e.ts.isoformat(), "user": e.user.name if e.user else "system",
             "user_email": e.user.email if e.user else None, "action": e.action, "object_type": e.object_type,
             "object_id": e.object_id, "ip": e.ip, "details": e.details} for e in db.scalars(q)]


@router.get("/audit/verify")
def audit_verify(user: User = Depends(admin_only), db: DBSession = Depends(get_db)):
    return verify_audit_chain(db)
