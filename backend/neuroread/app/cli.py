"""Server administration CLI (for hosts where the browser first-run setup is not on localhost).
python -m neuroread.app.cli create-admin
python -m neuroread.app.cli verify-audit"""
import getpass
import sys

from sqlalchemy import func, select

from .db import Base, SessionLocal, engine
from .models import User
from .security import audit, hash_password, password_problems, verify_audit_chain


def create_admin():
    Base.metadata.create_all(engine)
    db = SessionLocal()
    email = input("Admin email: ").strip().lower()
    name = input("Full name: ").strip()
    if db.scalar(select(User).where(func.lower(User.email) == email)):
        sys.exit("A user with that email already exists.")
    while True:
        pw = getpass.getpass("Password (min 10 chars): ")
        probs = password_problems(pw, email, name)
        if probs:
            print(" ".join(probs))
            continue
        if getpass.getpass("Repeat password: ") != pw:
            print("Passwords do not match.")
            continue
        break
    u = User(email=email, name=name, role="admin", password_hash=hash_password(pw))
    db.add(u)
    db.commit()
    audit(db, "cli.admin_created", None, "user", u.id)
    print(f"Admin {email} created. Sign in and set up two-step verification.")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if cmd == "create-admin":
        create_admin()
    elif cmd == "verify-audit":
        db = SessionLocal()
        print(verify_audit_chain(db))
    else:
        print(__doc__)
