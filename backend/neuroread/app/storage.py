"""Encrypted blob storage. Local filesystem now; the same interface can be backed by S3 (SSE-KMS) in the cloud."""
from __future__ import annotations

import os
import re
import secrets
from pathlib import Path

from .config import get_settings
from .crypto import decrypt, encrypt

_KEY_RE = re.compile(r"[a-z0-9_-]{1,40}/[0-9a-f]{32}\.nre")


class LocalEncryptedStorage:
    def __init__(self, root: Path):
        self.root = root
        self.root.mkdir(parents=True, exist_ok=True)

    def _path(self, key: str) -> Path:
        if not _KEY_RE.fullmatch(key or ""):
            raise ValueError("bad storage key")  # keys are generated internally; refuse anything else
        return self.root / key

    def put(self, data: bytes, aad: str, prefix: str) -> str:
        key = f"{prefix}/{secrets.token_hex(16)}.nre"
        p = self._path(key)
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".tmp")
        tmp.write_bytes(encrypt(data, aad))
        os.replace(tmp, p)
        return key

    def get(self, key: str, aad: str) -> bytes:
        return decrypt(self._path(key).read_bytes(), aad)

    def delete(self, key: str) -> None:
        try:
            self._path(key).unlink()
        except FileNotFoundError:
            pass


_store: LocalEncryptedStorage | None = None


def store() -> LocalEncryptedStorage:
    global _store
    if _store is None:
        _store = LocalEncryptedStorage(get_settings().var_dir / "blobs")
    return _store
