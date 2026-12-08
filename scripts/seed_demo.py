"""Create a ready-to-use demo: one clinic, a clinic technician, a neurologist and an admin, plus demo studies
uploaded through the real API (so they are encrypted, QC'd and AI-read exactly like real uploads).

python scripts/seed_demo.py [--studies path1.edf path2.edf ...]

Prints the demo credentials and the neurologist's authenticator secret (add it to Google Authenticator /
Microsoft Authenticator, or run  python scripts/totp.py <email>  on this machine for a code).
DEMO ONLY - never use these accounts with real patient data.
"""
import argparse
import glob
import os
import secrets
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "backend"))
os.chdir(ROOT)

import pyotp  # noqa: E402
from sqlalchemy import select  # noqa: E402

from neuroread.app.crypto import enc_field  # noqa: E402
from neuroread.app.db import Base, SessionLocal, engine  # noqa: E402
from neuroread.app.models import Clinic, User  # noqa: E402
from neuroread.app.security import audit, hash_password  # noqa: E402


def pw():
    return "Demo-" + secrets.token_urlsafe(9)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--studies", nargs="*", default=None)
    a = ap.parse_args()
    Base.metadata.create_all(engine)
    db = SessionLocal()
    creds = []
    clinic = db.scalar(select(Clinic).where(Clinic.name == "Sahyadri Community Clinic (demo)"))
    if not clinic:
        clinic = Clinic(name="Sahyadri Community Clinic (demo)", city="Nashik", state="Maharashtra", phone="+91 00000 00000")
        db.add(clinic)
        db.commit()

    def ensure(email, name, role, clinic_id=None, reg=None, qual=None, mfa=False):
        u = db.scalar(select(User).where(User.email == email))
        if u:
            return u, None, None
        p = pw()
        u = User(email=email, name=name, role=role, clinic_id=clinic_id, password_hash=hash_password(p),
                 registration_no=reg, qualification=qual)
        db.add(u)
        db.flush()
        secret = None
        if mfa:
            secret = pyotp.random_base32()
            u.totp_secret_enc = enc_field(secret, f"user:{u.id}:totp")
            u.totp_enabled = True
        db.commit()
        audit(db, "seed.user_created", None, "user", u.id, role=role)
        return u, p, secret

    for args in [("admin@demo.neuroread.in", "Asha Admin", "admin", None, None, "NeuroRead Ops", True),
                 ("tech@sahyadri-demo.in", "Ravi Technician", "technician", clinic.id, None, None, False),
                 ("dr.mehta@demo.neuroread.in", "Dr. Kavya Mehta", "neurologist", None, "MMC-DEMO-12345", "MD, DM (Neurology)", True)]:
        email, name, role, cid, reg, qual, mfa = args
        u, p, s = ensure(email, name, role, cid, reg, qual, mfa)
        if p:
            creds.append((role, email, p, s))
    db.close()

    path = os.path.join(ROOT, "var", "demo_credentials.txt")
    if creds:
        with open(path, "a", encoding="utf-8") as f:
            for role, email, p, s in creds:
                f.write(f"{role:12s} {email:28s} password: {p}" + (f"   authenticator secret: {s}" if s else "") + "\n")
    print("\nDemo accounts (also saved to var/demo_credentials.txt - delete it after noting them down):")
    print(open(path, encoding="utf-8").read() if os.path.exists(path) else "(already created earlier)")

    files = a.studies
    if files is None:  # default: held-out (test-split) CHB-MIT recordings the model never saw in training,
        # one with a seizure and one without for each of four patients
        names = ["chb05_06", "chb05_01", "chb08_02", "chb08_03", "chb10_12", "chb10_01", "chb23_06", "chb23_07"]
        files = [f for f in (os.path.join(ROOT, "data", "chbmit", n[:5], n + ".edf") for n in names) if os.path.exists(f)]
    if not files:
        return
    tech = [c for c in creds if c[0] == "technician"]
    if not tech:
        print("Technician account already existed; skipping demo uploads (pass a fresh var/ to re-seed).")
        return
    from fastapi.testclient import TestClient

    from neuroread.app.main import app

    with TestClient(app, base_url="http://localhost") as c:
        r = c.post("/api/auth/login", json={"email": tech[0][1], "password": tech[0][2]})
        r.raise_for_status()
        csrf = c.cookies.get("nr_csrf")
        demo_names = ["Sunita Pawar", "Arjun Deshmukh", "Meera Kulkarni", "Imran Shaikh", "Pooja Jadhav", "Vikram Patil", "Kavita Joshi", "Rahul Gaikwad"]
        for i, f in enumerate(files):
            with open(f, "rb") as fh:
                r = c.post("/api/studies", headers={"x-csrf-token": csrf},
                           data={"patient_name": demo_names[i % len(demo_names)] + " (demo)", "patient_mrn": f"DEMO-{1000 + i}",
                                 "patient_age": str(8 + 3 * i), "patient_sex": ["F", "M"][i % 2],
                                 "indication": "Recurrent episodes of unresponsiveness; ? seizures",
                                 "recording_conditions": '{"awake": true, "drowsy": true}',
                                 "consent_recorded": "true", "consent_research": "false"},
                           files={"file": (os.path.basename(f), fh, "application/octet-stream")})
            print("uploaded", os.path.basename(f), r.status_code, r.json().get("code", r.text[:120]))
        print("processing... (QC + AI first read)")
        from neuroread.app import worker

        for _ in range(900):  # wait until nothing is left in 'processing' (max ~30 min)
            if all(s["status"] != "processing" for s in c.get("/api/studies").json()):
                break
            time.sleep(2)
        for s in c.get("/api/studies").json():
            print(f"  {s['code']}  {s['status']:16s} priority={s['priority']}  qc={s['qc_grade']}  events={s['ai_events']}")


if __name__ == "__main__":
    main()
