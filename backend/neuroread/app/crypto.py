"""Encryption at rest: AES-256-GCM envelope encryption for files and fields.

Each blob gets its own random data key (DEK), which is wrapped by the master key. The associated data binds
ciphertext to its purpose (e.g. 'study:42:eeg') so blobs cannot be swapped between records.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import os

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .config import get_settings

MAGIC = b"NRE1"


def _master() -> bytes:
    key = base64.b64decode(get_settings().data_key_b64)
    if len(key) != 32:
        raise RuntimeError("Data key must be 32 bytes")
    return key


def encrypt(plaintext: bytes, aad: str) -> bytes:
    dek = AESGCM.generate_key(bit_length=256)
    n1, n2 = os.urandom(12), os.urandom(12)
    wrapped = AESGCM(_master()).encrypt(n1, dek, aad.encode())
    body = AESGCM(dek).encrypt(n2, plaintext, aad.encode())
    return MAGIC + n1 + len(wrapped).to_bytes(2, "big") + wrapped + n2 + body


def decrypt(blob: bytes, aad: str) -> bytes:
    if blob[:4] != MAGIC:
        raise ValueError("Not a NeuroRead encrypted blob")
    n1 = blob[4:16]
    wl = int.from_bytes(blob[16:18], "big")
    wrapped = blob[18:18 + wl]
    n2 = blob[18 + wl:30 + wl]
    body = blob[30 + wl:]
    dek = AESGCM(_master()).decrypt(n1, wrapped, aad.encode())
    return AESGCM(dek).decrypt(n2, body, aad.encode())


def enc_field(value: str | None, aad: str) -> str | None:
    if value is None or value == "":
        return None
    return base64.b64encode(encrypt(value.encode(), aad)).decode()


def dec_field(value: str | None, aad: str) -> str | None:
    if not value:
        return None
    return decrypt(base64.b64decode(value), aad).decode()


def token_hash(token: str) -> str:
    """Store only HMAC-SHA256 of bearer secrets (session ids, invite tokens)."""
    return hmac.new(get_settings().secret_key.encode(), token.encode(), hashlib.sha256).hexdigest()


def blind_index(value: str) -> str:
    """Deterministic keyed hash for searching encrypted fields by exact match (e.g. phone, MRN)."""
    return hmac.new(get_settings().secret_key.encode(), b"bi:" + value.strip().lower().encode(), hashlib.sha256).hexdigest()[:32]
