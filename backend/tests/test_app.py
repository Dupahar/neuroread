"""End-to-end and security tests. Run: .venv/Scripts/python -m pytest backend/tests -q"""
import hashlib
import os
import sys
import tempfile
import time

import numpy as np
import pyotp
import pytest

TMP = tempfile.mkdtemp(prefix="nrtest_")
os.environ["NEUROREAD_VAR_DIR"] = TMP
os.environ["NEUROREAD_MODEL_BUNDLE"] = os.environ.get("NEUROREAD_TEST_BUNDLE", os.path.join(TMP, "no-model"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from fastapi.testclient import TestClient  # noqa: E402

from neuroread.app import worker  # noqa: E402
from neuroread.app.crypto import dec_field  # noqa: E402
from neuroread.app.db import SessionLocal  # noqa: E402
from neuroread.app.main import app  # noqa: E402
from neuroread.app.models import AuditEvent, Patient, Study, User  # noqa: E402
from neuroread.eeg.io import to_edf_bytes_for_tests  # noqa: E402

PW = "Correct-Horse-42!"
ELECTRODES = ["Fp1", "Fp2", "F7", "F3", "Fz", "F4", "F8", "T3", "C3", "Cz", "C4", "T4", "T5", "P3", "Pz", "P4", "T6", "O1", "O2"]


def synthetic_edf(minutes=3, fs=256, seed=0, spikes=False) -> bytes:
    rng = np.random.default_rng(seed)
    n = int(minutes * 60 * fs)
    t = np.arange(n) / fs
    alpha = 30 * np.sin(2 * np.pi * 10 * t)
    data = np.stack([alpha * (0.5 if i < 7 else 1.0) + rng.normal(0, 15, n) for i in range(len(ELECTRODES))])
    if spikes:
        for c0 in range(0, n - fs * 12, fs * 30):
            data[:, c0:c0 + fs * 10] += 150 * np.sign(np.sin(2 * np.pi * 3 * t[c0:c0 + fs * 10]))
    return to_edf_bytes_for_tests(data, [f"EEG {e}-REF" for e in ELECTRODES], fs)


class Client:
    def __init__(self):
        self.c = TestClient(app, base_url="http://localhost")

    def _h(self):
        tok = self.c.cookies.get("nr_csrf")
        return {"x-csrf-token": tok} if tok else {}

    def get(self, url, **kw):
        return self.c.get(url, **kw)

    def post(self, url, **kw):
        return self.c.post(url, headers={**self._h(), **kw.pop("headers", {})}, **kw)

    def put(self, url, **kw):
        return self.c.put(url, headers={**self._h(), **kw.pop("headers", {})}, **kw)

    def patch(self, url, **kw):
        return self.c.patch(url, headers={**self._h(), **kw.pop("headers", {})}, **kw)


def wait_processed(code, client, timeout=120):
    t = time.time()
    while time.time() - t < timeout:
        s = client.get(f"/api/studies/{code}").json()
        if s["status"] != "processing":
            return s
        time.sleep(0.5)
    raise AssertionError("processing timed out")


def totp_now(email):
    db = SessionLocal()
    u = db.query(User).filter_by(email=email).one()
    secret = dec_field(u.totp_secret_enc, f"user:{u.id}:totp")
    db.close()
    return pyotp.TOTP(secret)


@pytest.fixture(scope="module")
def world():
    with TestClient(app, base_url="http://localhost"):
        pass  # triggers startup (tables, worker)
    admin = Client()
    r = admin.post("/api/auth/setup", json={"email": "admin@test.in", "name": "Admin", "password": PW, "organisation": "NR"})
    assert r.status_code == 200, r.text
    # admin must enrol 2FA before accessing data
    assert admin.get("/api/admin/users").status_code == 428
    setup = admin.post("/api/auth/mfa/setup").json()
    assert "<svg" in setup["qr_svg"]
    totp = pyotp.TOTP(setup["secret"])
    assert admin.post("/api/auth/mfa/enable", json={"code": totp.now()}).status_code == 200
    clinic = admin.post("/api/admin/clinics", json={"name": "Clinic A", "city": "Pune"}).json()
    clinic_b = admin.post("/api/admin/clinics", json={"name": "Clinic B", "city": "Nagpur"}).json()

    def invite(email, role, cid=None, reg=None):
        r = admin.post("/api/admin/invites", json={"email": email, "role": role, "clinic_id": cid})
        assert r.status_code == 200, r.text
        token = r.json()["link"].rsplit("/", 1)[1]
        c = Client()
        assert c.get(f"/api/auth/invite/{token}").json()["role"] == role
        r = c.post("/api/auth/accept-invite", json={"token": token, "name": email.split("@")[0].title(), "password": PW,
                                                    "registration_no": reg})
        assert r.status_code == 200, r.text
        return c

    tech = invite("tech@a.in", "technician", clinic["id"])
    tech_b = invite("tech@b.in", "technician", clinic_b["id"])
    neuro = invite("neuro@nr.in", "neurologist", reg="MMC-1")
    s = neuro.post("/api/auth/mfa/setup").json()
    ntotp = pyotp.TOTP(s["secret"])
    assert neuro.post("/api/auth/mfa/enable", json={"code": ntotp.now()}).status_code == 200
    return {"admin": admin, "tech": tech, "tech_b": tech_b, "neuro": neuro, "ntotp": ntotp, "clinic": clinic}


def upload(c, blob, name="rec.edf", **extra):
    data = {"patient_name": "Test Patient", "patient_mrn": "MRN-1", "patient_age": "30", "patient_sex": "F",
            "indication": "?seizures", "consent_recorded": "true", **extra}
    return c.post("/api/studies", data=data, files={"file": (name, blob, "application/octet-stream")})


def test_full_workflow(world):
    tech, neuro = world["tech"], world["neuro"]
    r = upload(tech, synthetic_edf(minutes=3, spikes=True))
    assert r.status_code == 202, r.text
    code = r.json()["code"]
    s = wait_processed(code, tech)
    assert s["status"] == "awaiting_review", s
    assert s["qc"]["grade"] in ("good", "acceptable")
    assert len(s["channels"]) == 18  # referential -> double banana
    assert {m["id"] for m in s["viewer"]["montages"]} == {"longitudinal", "transverse", "average", "referential"}

    sig = neuro.get(f"/api/studies/{code}/signal?start=5&dur=10&montage=transverse").json()
    assert sig["n"] == 2000 and len(sig["channels"]) == 18
    assert neuro.get(f"/api/studies/{code}/overview").json()["bins"] == 600

    # technician cannot read clinic report drafts or sign
    assert tech.put(f"/api/studies/{code}/report", json={"content": {}}).status_code == 403

    rep = neuro.get(f"/api/studies/{code}/report").json()
    content = {**rep["prefill"], "background": "Normal background.", "classification": "abnormal",
               "impression": "Abnormal EEG.", "ai_agreement": "not_used"}
    sign_code = world["ntotp"].at(time.time() + 30)  # each code is single-use
    # an incomplete report is refused before the code is checked, so the code is not used up
    assert neuro.put(f"/api/studies/{code}/report", json={"content": {**content, "background": ""}}).status_code == 200
    r = neuro.post(f"/api/studies/{code}/report/sign", json={"code": sign_code})
    assert r.status_code == 400 and "Background activity" in r.json()["detail"]
    assert neuro.put(f"/api/studies/{code}/report", json={"content": content}).status_code == 200
    # signing requires the current authenticator code, not just a session
    assert neuro.post(f"/api/studies/{code}/report/sign", json={"code": "000000"}).status_code == 401
    r = neuro.post(f"/api/studies/{code}/report/sign", json={"code": sign_code})
    assert r.status_code == 200, r.text
    vcode = r.json()["report"]["verify_code"]

    # clinic sees the signed report + PDF
    rr = tech.get(f"/api/studies/{code}/report").json()
    assert rr["signed"]["verify_code"] == vcode and "prefill" not in rr
    pdf = tech.get(f"/api/studies/{code}/report.pdf")
    assert pdf.status_code == 200 and pdf.content[:4] == b"%PDF"

    # public verification works without login and reveals no patient identifiers
    v = Client().get(f"/api/verify/{vcode}").json()
    assert v["valid"] and v["current"] and "patient" not in str(v).lower()

    # signed report is immutable; amendment creates a new version
    assert neuro.put(f"/api/studies/{code}/report", json={"content": content}).status_code == 409
    assert neuro.post(f"/api/studies/{code}/report/amend", json={"reason": "Typo in impression"}).status_code == 200


def test_clinic_isolation(world):
    r = upload(world["tech"], synthetic_edf(minutes=2, seed=5), name="iso.edf")
    code = r.json()["code"]
    assert world["tech_b"].get(f"/api/studies/{code}").status_code == 404
    assert all(s["code"] != code for s in world["tech_b"].get("/api/studies").json())


def test_duplicate_and_bad_files(world):
    blob = synthetic_edf(minutes=2, seed=9)
    assert upload(world["tech"], blob, name="d.edf").status_code == 202
    assert upload(world["tech"], blob, name="d2.edf").status_code == 409
    assert upload(world["tech"], b"hello" * 100, name="x.txt").status_code == 400
    r = upload(world["tech"], b"0       " + b"garbage" * 100, name="bad.edf")
    s = wait_processed(r.json()["code"], world["tech"])
    assert s["status"] == "qc_failed"
    assert upload(world["tech"], blob, name="nc.edf", consent_recorded="false").status_code == 400


def test_csrf_required(world):
    t = world["tech"]
    r = t.c.post("/api/studies", data={"patient_name": "x", "consent_recorded": "true"},
                 files={"file": ("a.edf", b"0" * 300)})
    assert r.status_code == 403


def test_lockout_and_no_enumeration():
    c = Client()
    r1 = c.post("/api/auth/login", json={"email": "nobody@x.in", "password": "wrong"})
    r2 = c.post("/api/auth/login", json={"email": "tech@a.in", "password": "wrong"})
    assert r1.status_code == r2.status_code == 401 and r1.json() == r2.json()
    for _ in range(5):
        c.post("/api/auth/login", json={"email": "tech@a.in", "password": "wrong"})
    r = c.post("/api/auth/login", json={"email": "tech@a.in", "password": PW})
    assert r.status_code in (423, 429)
    db = SessionLocal()
    u = db.query(User).filter_by(email="tech@a.in").one()
    u.locked_until = None
    u.failed_logins = 0
    db.commit()
    db.close()


def test_encryption_at_rest(world):
    db = SessionLocal()
    p = db.query(Patient).first()
    assert "Test Patient" not in (p.name_enc or "")
    st = db.query(Study).first()
    raw = open(os.path.join(TMP, "blobs", st.file_key), "rb").read()
    assert raw[:4] == b"NRE1"
    # no 64-byte chunk of the original file (header, channel labels or samples) appears in the stored blob;
    # a short marker like b"Fp1" can occur in random ciphertext by chance
    plain = synthetic_edf(minutes=3, spikes=True)  # the first study uploaded in test_full_workflow
    assert st.file_sha256 == hashlib.sha256(plain).hexdigest()
    assert not any(plain[i:i + 64] in raw for i in range(0, len(plain) - 64, 4096))
    db.close()


def test_audit_chain_tamper_detection(world):
    admin = world["admin"]
    assert admin.get("/api/admin/audit/verify").json()["ok"]
    db = SessionLocal()
    ev = db.query(AuditEvent).order_by(AuditEvent.id).offset(3).first()
    orig = ev.action
    ev.action = "tampered"
    db.commit()
    assert not admin.get("/api/admin/audit/verify").json()["ok"]
    ev.action = orig
    db.commit()
    db.close()
    assert admin.get("/api/admin/audit/verify").json()["ok"]


def test_security_headers():
    r = Client().get("/api/health")
    assert r.headers["x-frame-options"] == "DENY"
    assert "frame-ancestors 'none'" in r.headers["content-security-policy"]
    assert r.headers["cache-control"] == "no-store"


def test_weak_password_rejected(world):
    r = Client().post("/api/auth/password/check", json={"password": "password1"})
    assert r.json()["problems"]


def test_untrusted_host_rejected():
    c = TestClient(app, base_url="http://evil.example")
    assert c.get("/api/health").status_code == 400


def test_password_reset_profile_and_timestamps(world):
    admin = world["admin"]
    users = admin.get("/api/admin/users").json()
    tech = next(u for u in users if u["email"] == "tech@a.in")
    assert tech["last_login_at"] and tech["last_login_at"].endswith("+00:00")  # set at invite acceptance, tz-aware
    link = admin.post(f"/api/admin/users/{tech['id']}/reset-link").json()["link"]
    token = link.rsplit("/", 1)[1]
    c = Client()
    assert c.get(f"/api/auth/invite/{token}").status_code == 404          # reset token is not an invite
    assert c.get(f"/api/auth/reset/{token}").json()["email"] == "tech@a.in"
    assert c.post("/api/auth/reset", json={"token": token, "password": "short"}).status_code == 400
    new_pw = "Another-Strong-77!"
    assert c.post("/api/auth/reset", json={"token": token, "password": new_pw}).status_code == 200
    assert c.post("/api/auth/reset", json={"token": token, "password": new_pw}).status_code == 404  # one-time
    # old sessions were revoked; the new password works
    assert world["tech"].get("/api/auth/me").status_code == 401
    t2 = Client()
    assert t2.post("/api/auth/login", json={"email": "tech@a.in", "password": new_pw}).status_code == 200
    world["tech"] = t2
    # profile edit
    r = t2.c.patch("/api/auth/me", json={"name": "Ravi K"}, headers={"x-csrf-token": t2.c.cookies.get("nr_csrf")})
    assert r.status_code == 200 and r.json()["user"]["name"] == "Ravi K"
    n = world["neuro"]
    assert n.patch("/api/auth/me", json={"registration_no": ""}).status_code == 400


def test_mfa_setup_reuses_pending_secret():
    c = Client()
    assert c.post("/api/auth/login", json={"email": "tech@b.in", "password": PW}).status_code == 200
    s1 = c.post("/api/auth/mfa/setup").json()["secret"]
    s2 = c.post("/api/auth/mfa/setup").json()["secret"]
    assert s1 == s2


def test_background_requests_do_not_extend_session(world):
    import datetime as dt
    from neuroread.app.crypto import token_hash
    from neuroread.app.models import Session as S
    n = world["neuro"]
    th = token_hash(n.c.cookies.get("nr_session"))
    old = dt.datetime.now(dt.timezone.utc) - dt.timedelta(minutes=5)

    def set_and_get(headers):
        db = SessionLocal()
        sess = db.query(S).filter_by(token_hash=th).one()
        sess.last_seen = old
        db.commit()
        assert n.get("/api/stats", headers=headers).status_code == 200
        db.expire_all()
        seen = db.query(S).filter_by(token_hash=th).one().last_seen
        db.close()
        return seen

    assert abs((set_and_get({"x-background": "1"}) - old).total_seconds()) < 1   # poll: idle timer untouched
    assert (set_and_get({}) - old).total_seconds() > 60                          # user action: refreshed
