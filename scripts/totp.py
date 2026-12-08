"""DEMO helper: print the current authenticator code for a local account (reads the encrypted secret).
python scripts/totp.py dr.mehta@demo.neuroread.in      -- only works on the machine holding var/secrets.json"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "backend"))
os.chdir(ROOT)
import pyotp  # noqa: E402
from sqlalchemy import select  # noqa: E402

from neuroread.app.crypto import dec_field  # noqa: E402
from neuroread.app.db import SessionLocal  # noqa: E402
from neuroread.app.models import User  # noqa: E402

db = SessionLocal()
u = db.scalar(select(User).where(User.email == sys.argv[1].lower()))
if not u or not u.totp_secret_enc:
    sys.exit("No such user or two-step verification not set up.")
print(pyotp.TOTP(dec_field(u.totp_secret_enc, f"user:{u.id}:totp")).now())
