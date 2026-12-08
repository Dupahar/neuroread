"""Authentication, sessions, CSRF, rate limiting, RBAC and audit logging."""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import secrets
import threading
import time
from collections import defaultdict, deque

import pyotp
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerifyMismatchError
from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from .config import get_settings
from .crypto import dec_field, token_hash
from .db import get_db
from .models import AuditEvent, Session, User, now

ph = PasswordHasher()  # argon2id, library defaults (time_cost=3, memory 64 MiB)
SESSION_COOKIE = "nr_session"
CSRF_COOKIE = "nr_csrf"
MAX_FAILED = 5
LOCK_MINUTES = 15

_COMMON = {"password", "password1", "12345678", "123456789", "qwerty123", "neuroread", "iloveyou", "admin123",
           "welcome1", "letmein1", "abc12345", "password123", "india123", "1234567890"}


# ----------------------------------------------------------------------------- passwords
def password_problems(pw: str, email: str = "", name: str = "") -> list[str]:
    probs = []
    if len(pw) < 10:
        probs.append("Use at least 10 characters.")
    if pw.lower() in _COMMON or len(set(pw)) < 5:
        probs.append("This password is too common or repetitive.")
    local = email.split("@")[0].lower()
    if local and len(local) >= 4 and local in pw.lower():
        probs.append("Do not include your email name in the password.")
    if sum(c.isdigit() for c in pw) == len(pw):
        probs.append("Do not use only numbers.")
    return probs


def hash_password(pw: str) -> str:
    return ph.hash(pw)


def verify_password(user: User, pw: str) -> bool:
    try:
        return ph.verify(user.password_hash, pw)
    except (VerifyMismatchError, InvalidHashError):
        return False


_DUMMY_HASH = ph.hash(secrets.token_urlsafe(16))


def burn_time() -> None:
    """Equalise timing for unknown emails (prevents account enumeration)."""
    try:
        ph.verify(_DUMMY_HASH, "x")
    except VerifyMismatchError:
        pass


# ----------------------------------------------------------------------------- TOTP
def verify_totp(user: User, code: str) -> bool:
    if not user.totp_secret_enc:
        return False
    secret = dec_field(user.totp_secret_enc, f"user:{user.id}:totp")
    code = "".join(c for c in (code or "") if c.isdigit())
    if len(code) != 6:
        return False
    totp = pyotp.TOTP(secret)
    t = int(time.time())
    for drift in (-1, 0, 1):
        step = t // 30 + drift
        if step <= user.totp_last_step:
            continue  # replay protection: a code can be used once
        if secrets.compare_digest(totp.at(step * 30), code):
            user.totp_last_step = step
            return True
    return False


# ----------------------------------------------------------------------------- rate limiting
class RateLimiter:
    """Sliding-window limiter, in-process (swap for Redis when running multiple instances)."""

    def __init__(self, limit: int, window_s: int):
        self.limit, self.window = limit, window_s
        self.hits: dict[str, deque] = defaultdict(deque)
        self.lock = threading.Lock()

    def check(self, key: str) -> bool:
        t = time.monotonic()
        with self.lock:
            q = self.hits[key]
            while q and t - q[0] > self.window:
                q.popleft()
            if len(q) >= self.limit:
                return False
            q.append(t)
            return True


login_limiter = RateLimiter(limit=10, window_s=300)
mfa_limiter = RateLimiter(limit=10, window_s=300)
upload_limiter = RateLimiter(limit=60, window_s=3600)


def client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


# ----------------------------------------------------------------------------- sessions
def create_session(db: DBSession, user: User, request: Request, response: Response, mfa_ok: bool) -> Session:
    s = get_settings()
    token = secrets.token_urlsafe(32)
    csrf = secrets.token_urlsafe(24)
    sess = Session(token_hash=token_hash(token), user_id=user.id, csrf_token=csrf, mfa_ok=mfa_ok,
                   expires_at=now() + dt.timedelta(hours=s.session_absolute_hours),
                   ip=client_ip(request), user_agent=(request.headers.get("user-agent") or "")[:300])
    db.add(sess)
    db.commit()
    set_session_cookies(response, token, csrf)
    return sess


def set_session_cookies(response: Response, token: str, csrf: str) -> None:
    s = get_settings()
    response.set_cookie(SESSION_COOKIE, token, httponly=True, secure=s.secure_cookies, samesite="strict",
                        max_age=s.session_absolute_hours * 3600, path="/")
    response.set_cookie(CSRF_COOKIE, csrf, httponly=False, secure=s.secure_cookies, samesite="strict",
                        max_age=s.session_absolute_hours * 3600, path="/")


def clear_session_cookies(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE, path="/")
    response.delete_cookie(CSRF_COOKIE, path="/")


def _aware(t: dt.datetime) -> dt.datetime:
    return t if t.tzinfo else t.replace(tzinfo=dt.timezone.utc)


def load_session(request: Request, db: DBSession) -> Session | None:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        return None
    sess = db.scalar(select(Session).where(Session.token_hash == token_hash(token)))
    if not sess or sess.revoked:
        return None
    t = now()
    idle = dt.timedelta(minutes=get_settings().session_idle_minutes)
    if _aware(sess.expires_at) < t or t - _aware(sess.last_seen) > idle:
        sess.revoked = True
        db.commit()
        return None
    if not sess.user.is_active:
        return None
    # Automatic background refreshes (X-Background: 1) must not keep an unattended session alive.
    if request.headers.get("x-background") != "1" and (t - _aware(sess.last_seen)).total_seconds() > 30:
        sess.last_seen = t
        db.commit()
    return sess


UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}


def get_session(request: Request, db: DBSession = Depends(get_db)) -> Session:
    sess = load_session(request, db)
    if not sess:
        raise HTTPException(401, "Your session has ended. Please sign in again.")
    if request.method in UNSAFE:
        sent = request.headers.get("x-csrf-token", "")
        if not sent or not secrets.compare_digest(sent, sess.csrf_token):
            raise HTTPException(403, "Security check failed (CSRF). Refresh the page and try again.")
    return sess


def mfa_required_for(user: User) -> bool:
    return user.role in get_settings().require_mfa_roles


def current_user(sess: Session = Depends(get_session)) -> User:
    user = sess.user
    if user.totp_enabled and not sess.mfa_ok:
        raise HTTPException(401, "Two-step verification required.")
    return user


def full_user(user: User = Depends(current_user)) -> User:
    """Like current_user, but also requires that mandatory 2FA has been set up (blocks data access until done)."""
    if mfa_required_for(user) and not user.totp_enabled:
        raise HTTPException(428, "Set up two-step verification to continue.")
    return user


def require_roles(*roles: str):
    def dep(user: User = Depends(full_user)) -> User:
        if user.role not in roles:
            raise HTTPException(403, "You do not have permission to do this.")
        return user
    return dep


# ----------------------------------------------------------------------------- audit
_audit_lock = threading.Lock()


def _hash_event(prev: str, ev: AuditEvent) -> str:
    body = json.dumps({"prev": prev, "ts": _aware(ev.ts).isoformat(), "user": ev.user_id, "action": ev.action,
                       "ot": ev.object_type, "oid": ev.object_id, "ip": ev.ip, "d": ev.details},
                      sort_keys=True, default=str)
    return hashlib.sha256(body.encode()).hexdigest()


def audit(db: DBSession, action: str, user: User | None = None, obj_type: str | None = None,
          obj_id: object = None, request: Request | None = None, **details) -> None:
    with _audit_lock:
        last = db.scalar(select(AuditEvent).order_by(AuditEvent.id.desc()).limit(1))
        prev = last.hash if last else "0" * 64
        ev = AuditEvent(ts=now().replace(microsecond=0), user_id=user.id if user else None, action=action,
                        object_type=obj_type, object_id=str(obj_id) if obj_id is not None else None,
                        ip=client_ip(request) if request else None, details=details or None, prev_hash=prev, hash="")
        ev.hash = _hash_event(prev, ev)
        db.add(ev)
        db.commit()


def verify_audit_chain(db: DBSession) -> dict:
    prev = "0" * 64
    n = 0
    for ev in db.scalars(select(AuditEvent).order_by(AuditEvent.id)):
        if ev.prev_hash != prev or _hash_event(prev, ev) != ev.hash:
            return {"ok": False, "broken_at": ev.id, "checked": n}
        prev = ev.hash
        n += 1
    return {"ok": True, "checked": n}
