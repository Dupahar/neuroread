from __future__ import annotations

import datetime as dt
import io

import pyotp
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session as DBSession

from ..crypto import dec_field, enc_field, token_hash
from ..db import get_db
from ..models import Clinic, Invite, Session, User, now
from ..security import (MAX_FAILED, LOCK_MINUTES, audit, burn_time, clear_session_cookies, client_ip, create_session,
                        current_user, get_session, hash_password, login_limiter, mfa_limiter, mfa_required_for,
                        password_problems, verify_password, verify_totp, _aware)

router = APIRouter(prefix="/api/auth", tags=["auth"])


def user_out(u: User) -> dict:
    return {"id": u.id, "email": u.email, "name": u.name, "role": u.role, "clinic_id": u.clinic_id,
            "clinic_name": u.clinic.name if u.clinic else None, "totp_enabled": u.totp_enabled,
            "mfa_required": mfa_required_for(u), "registration_no": u.registration_no,
            "qualification": u.qualification}


class LoginIn(BaseModel):
    email: str = Field(min_length=3, max_length=254)  # not EmailStr: never reveal format rules at login
    password: str = Field(min_length=1, max_length=256)


class CodeIn(BaseModel):
    code: str = Field(min_length=6, max_length=10)


@router.post("/login")
def login(body: LoginIn, request: Request, response: Response, db: DBSession = Depends(get_db)):
    email = body.email.lower().strip()
    if not login_limiter.check(f"{client_ip(request)}|{email}") or not login_limiter.check(f"ip|{client_ip(request)}"):
        raise HTTPException(429, "Too many sign-in attempts. Please wait a few minutes and try again.")
    user = db.scalar(select(User).where(func.lower(User.email) == email))
    generic = HTTPException(401, "Email or password is incorrect.")
    if not user:
        burn_time()
        raise generic
    if user.locked_until and _aware(user.locked_until) > now():
        mins = int((_aware(user.locked_until) - now()).total_seconds() // 60) + 1
        raise HTTPException(423, f"Account temporarily locked after repeated failed attempts. Try again in {mins} min.")
    if not verify_password(user, body.password) or not user.is_active:
        user.failed_logins += 1
        locked = user.failed_logins >= MAX_FAILED
        if locked:
            user.locked_until = now() + dt.timedelta(minutes=LOCK_MINUTES)
            user.failed_logins = 0
        db.commit()
        audit(db, "auth.login_failed", user, "user", user.id, request)
        if locked:
            audit(db, "auth.locked", user, "user", user.id, request)
        raise generic
    user.failed_logins = 0
    user.locked_until = None
    db.commit()
    mfa_ok = not user.totp_enabled
    create_session(db, user, request, response, mfa_ok=mfa_ok)
    if mfa_ok:
        user.last_login_at = now()
        db.commit()
        audit(db, "auth.login", user, "user", user.id, request)
    return {"mfa_required": not mfa_ok, "user": user_out(user) if mfa_ok else None,
            "setup_mfa": mfa_ok and mfa_required_for(user) and not user.totp_enabled}


@router.post("/mfa")
def mfa(body: CodeIn, request: Request, sess: Session = Depends(get_session), db: DBSession = Depends(get_db)):
    user = sess.user
    if not mfa_limiter.check(f"{user.id}"):
        raise HTTPException(429, "Too many attempts. Please wait a few minutes.")
    if not verify_totp(user, body.code):
        db.commit()
        audit(db, "auth.mfa_failed", user, "user", user.id, request)
        raise HTTPException(401, "That code didn't work. Enter the current code from your authenticator app (each code works only once).")
    sess.mfa_ok = True
    user.last_login_at = now()
    db.commit()
    audit(db, "auth.login", user, "user", user.id, request, mfa=True)
    return {"user": user_out(user)}


@router.post("/logout")
def logout(request: Request, response: Response, sess: Session = Depends(get_session), db: DBSession = Depends(get_db)):
    sess.revoked = True
    db.commit()
    audit(db, "auth.logout", sess.user, "user", sess.user_id, request)
    clear_session_cookies(response)
    return {"ok": True}


@router.get("/me")
def me(user: User = Depends(current_user)):
    return {"user": user_out(user)}


# ------------------------------------------------------------------- MFA enrolment
@router.post("/mfa/setup")
def mfa_setup(request: Request, user: User = Depends(current_user), db: DBSession = Depends(get_db)):
    if user.totp_enabled:
        raise HTTPException(400, "Two-step verification is already on.")
    # Reuse a pending (not yet confirmed) secret so reloading the page doesn't invalidate a scanned QR code.
    secret = dec_field(user.totp_secret_enc, f"user:{user.id}:totp") if user.totp_secret_enc else None
    if not secret:
        secret = pyotp.random_base32()
        user.totp_secret_enc = enc_field(secret, f"user:{user.id}:totp")
        db.commit()
    uri = pyotp.TOTP(secret).provisioning_uri(name=user.email, issuer_name="NeuroRead")
    import segno

    buf = io.BytesIO()
    segno.make(uri, error="m").save(buf, kind="svg", scale=5, border=2, dark="#0f172a")
    return {"secret": secret, "otpauth_uri": uri, "qr_svg": buf.getvalue().decode()}


@router.post("/mfa/enable")
def mfa_enable(body: CodeIn, request: Request, sess: Session = Depends(get_session), db: DBSession = Depends(get_db)):
    user = sess.user
    if user.totp_enabled:
        raise HTTPException(400, "Two-step verification is already on.")
    if not verify_totp(user, body.code):
        db.commit()
        raise HTTPException(400, "That code didn't match. Make sure your phone's time is correct and try again.")
    user.totp_enabled = True
    sess.mfa_ok = True
    db.commit()
    audit(db, "auth.mfa_enabled", user, "user", user.id, request)
    return {"user": user_out(user)}


# ------------------------------------------------------------------- password
class PasswordIn(BaseModel):
    current_password: str
    new_password: str = Field(min_length=1, max_length=256)


@router.post("/password")
def change_password(body: PasswordIn, request: Request, response: Response, sess: Session = Depends(get_session),
                    db: DBSession = Depends(get_db)):
    user = current_user(sess)
    if not verify_password(user, body.current_password):
        raise HTTPException(400, "Current password is incorrect.")
    probs = password_problems(body.new_password, user.email, user.name)
    if probs:
        raise HTTPException(400, " ".join(probs))
    user.password_hash = hash_password(body.new_password)
    # revoke every other session
    for s in db.scalars(select(Session).where(Session.user_id == user.id, Session.id != sess.id)):
        s.revoked = True
    db.commit()
    audit(db, "auth.password_changed", user, "user", user.id, request)
    return {"ok": True}


@router.post("/password/check")
def check_password(body: dict):
    pw = str(body.get("password", ""))
    return {"problems": password_problems(pw, str(body.get("email", "")))}


# ------------------------------------------------------------------- invites
@router.get("/invite/{token}")
def get_invite(token: str, db: DBSession = Depends(get_db)):
    inv = db.scalar(select(Invite).where(Invite.token_hash == token_hash(token), Invite.purpose == "invite"))
    if not inv or inv.used_at or _aware(inv.expires_at) < now():
        raise HTTPException(404, "This invitation link is invalid or has expired. Ask your administrator for a new one.")
    clinic = db.get(Clinic, inv.clinic_id) if inv.clinic_id else None
    return {"email": inv.email, "name": inv.name, "role": inv.role, "clinic_name": clinic.name if clinic else None}


class AcceptIn(BaseModel):
    token: str
    name: str = Field(min_length=2, max_length=200)
    password: str = Field(min_length=1, max_length=256)
    registration_no: str | None = Field(default=None, max_length=80)
    qualification: str | None = Field(default=None, max_length=120)


@router.post("/accept-invite")
def accept_invite(body: AcceptIn, request: Request, response: Response, db: DBSession = Depends(get_db)):
    inv = db.scalar(select(Invite).where(Invite.token_hash == token_hash(body.token), Invite.purpose == "invite"))
    if not inv or inv.used_at or _aware(inv.expires_at) < now():
        raise HTTPException(404, "This invitation link is invalid or has expired.")
    if db.scalar(select(User).where(func.lower(User.email) == inv.email.lower())):
        raise HTTPException(409, "An account with this email already exists. Please sign in.")
    probs = password_problems(body.password, inv.email, body.name)
    if probs:
        raise HTTPException(400, " ".join(probs))
    if inv.role == "neurologist" and not (body.registration_no or "").strip():
        raise HTTPException(400, "Medical council registration number is required for neurologists.")
    user = User(email=inv.email.lower(), name=body.name.strip(), role=inv.role, clinic_id=inv.clinic_id,
                password_hash=hash_password(body.password), registration_no=(body.registration_no or None),
                qualification=(body.qualification or None), last_login_at=now())
    db.add(user)
    inv.used_at = now()
    db.commit()
    audit(db, "user.created_via_invite", user, "user", user.id, request, role=user.role)
    create_session(db, user, request, response, mfa_ok=True)
    return {"user": user_out(user), "setup_mfa": mfa_required_for(user)}


# ------------------------------------------------------------------- first-run setup
class SetupIn(BaseModel):
    email: EmailStr
    name: str = Field(min_length=2, max_length=200)
    password: str = Field(min_length=1, max_length=256)
    organisation: str = Field(min_length=2, max_length=200)


@router.get("/setup")
def setup_status(db: DBSession = Depends(get_db)):
    return {"needs_setup": (db.scalar(select(func.count(User.id))) or 0) == 0}


@router.post("/setup")
def setup(body: SetupIn, request: Request, response: Response, db: DBSession = Depends(get_db)):
    if (db.scalar(select(func.count(User.id))) or 0) > 0:
        raise HTTPException(403, "Setup has already been completed.")
    if client_ip(request) not in ("127.0.0.1", "::1", "localhost", "testclient"):
        raise HTTPException(403, "First-time setup must be done on the server itself (localhost).")
    probs = password_problems(body.password, body.email, body.name)
    if probs:
        raise HTTPException(400, " ".join(probs))
    user = User(email=body.email.lower(), name=body.name.strip(), role="admin", password_hash=hash_password(body.password),
                qualification=body.organisation.strip(), last_login_at=now())
    db.add(user)
    db.commit()
    audit(db, "setup.admin_created", user, "user", user.id, request)
    create_session(db, user, request, response, mfa_ok=True)
    return {"user": user_out(user), "setup_mfa": True}


# ------------------------------------------------------------------- profile
class ProfileIn(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=200)
    qualification: str | None = Field(default=None, max_length=120)
    registration_no: str | None = Field(default=None, max_length=80)


@router.patch("/me")
def update_profile(body: ProfileIn, request: Request, user: User = Depends(current_user), db: DBSession = Depends(get_db)):
    changes = {}
    for k in ("name", "qualification", "registration_no"):
        v = getattr(body, k)
        if v is not None and v.strip() != (getattr(user, k) or ""):
            changes[k] = v.strip() or None
    if "name" in changes and not changes["name"]:
        raise HTTPException(400, "Name cannot be empty.")
    if user.role == "neurologist" and "registration_no" in changes and not changes["registration_no"]:
        raise HTTPException(400, "Neurologists must keep a medical council registration number.")
    for k, v in changes.items():
        setattr(user, k, v)
    db.commit()
    if changes:
        audit(db, "user.profile_updated", user, "user", user.id, request, fields=sorted(changes))
    return {"user": user_out(user)}


# ------------------------------------------------------------------- password reset (admin-issued one-time link)
def _reset_invite(db: DBSession, token: str) -> Invite:
    inv = db.scalar(select(Invite).where(Invite.token_hash == token_hash(token), Invite.purpose == "reset"))
    if not inv or inv.used_at or _aware(inv.expires_at) < now():
        raise HTTPException(404, "This reset link is invalid or has expired. Ask your administrator for a new one.")
    return inv


@router.get("/reset/{token}")
def get_reset(token: str, db: DBSession = Depends(get_db)):
    inv = _reset_invite(db, token)
    return {"email": inv.email}


class ResetIn(BaseModel):
    token: str
    password: str = Field(min_length=1, max_length=256)


@router.post("/reset")
def do_reset(body: ResetIn, request: Request, db: DBSession = Depends(get_db)):
    inv = _reset_invite(db, body.token)
    user = db.get(User, inv.user_id)
    if not user or not user.is_active:
        raise HTTPException(404, "This reset link is invalid or has expired.")
    probs = password_problems(body.password, user.email, user.name)
    if probs:
        raise HTTPException(400, " ".join(probs))
    user.password_hash = hash_password(body.password)
    user.failed_logins, user.locked_until = 0, None
    inv.used_at = now()
    for sess in db.scalars(select(Session).where(Session.user_id == user.id)):
        sess.revoked = True
    db.commit()
    audit(db, "auth.password_reset", user, "user", user.id, request)
    return {"ok": True, "message": "Password updated. Please sign in."}
