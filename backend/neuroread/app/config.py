"""Runtime configuration. Secrets come from the environment (cloud) or are generated once into var/secrets.json
(local, file permissions restricted to the current user)."""
from __future__ import annotations

import base64
import json
import os
import secrets
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parents[3]  # .../neuroread


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="NEUROREAD_", env_file=str(ROOT / ".env"), extra="ignore")

    env: str = "local"                          # local | production
    var_dir: Path = ROOT / "var"
    database_url: str = ""                      # default: sqlite in var_dir
    model_bundle: Path = ROOT / "models" / "bundles" / "current"
    frontend_dist: Path = ROOT / "frontend" / "dist"
    public_url: str = "http://localhost:8000"
    timezone: str = "Asia/Kolkata"              # dates printed on reports (stored times are UTC)
    secret_key: str = ""                        # signs nothing user-visible; used for HMAC of tokens
    data_key_b64: str = ""                      # 32-byte AES master key (base64)
    max_upload_mb: int = 600
    session_idle_minutes: int = 30
    session_absolute_hours: int = 12
    require_mfa_roles: tuple[str, ...] = ("admin", "neurologist")
    allowed_hosts: tuple[str, ...] = ("localhost", "127.0.0.1", "testserver")

    @property
    def secure_cookies(self) -> bool:
        return self.public_url.startswith("https://")

    @property
    def db_url(self) -> str:
        return self.database_url or f"sqlite:///{(self.var_dir / 'neuroread.db').as_posix()}"


def _restrict(path: Path) -> None:
    try:
        if os.name == "nt":
            import subprocess

            user = os.environ.get("USERNAME", "")
            if user:
                subprocess.run(["icacls", str(path), "/inheritance:r", "/grant:r", f"{user}:F"],
                               capture_output=True, check=False)
        else:
            os.chmod(path, 0o600)
    except Exception:  # noqa: BLE001
        pass


@lru_cache
def get_settings() -> Settings:
    s = Settings()
    s.var_dir.mkdir(parents=True, exist_ok=True)
    if not (s.secret_key and s.data_key_b64):
        if s.env == "production":
            raise RuntimeError("NEUROREAD_SECRET_KEY and NEUROREAD_DATA_KEY_B64 must be set in production")
        sp = s.var_dir / "secrets.json"
        if sp.exists():
            data = json.loads(sp.read_text())
        else:
            data = {"secret_key": secrets.token_urlsafe(48),
                    "data_key_b64": base64.b64encode(secrets.token_bytes(32)).decode()}
            sp.write_text(json.dumps(data))
            _restrict(sp)
        s.secret_key = s.secret_key or data["secret_key"]
        s.data_key_b64 = s.data_key_b64 or data["data_key_b64"]
    return s
