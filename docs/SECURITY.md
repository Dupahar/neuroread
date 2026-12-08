# NeuroRead security and privacy

NeuroRead handles health data: EEG recordings, patient identifiers and signed medical reports. This document
lists the controls that are implemented and what still has to happen before real patients' data is used.

## Implemented controls

| Area | Control | Where |
|---|---|---|
| Passwords | Argon2id hashing; minimum 10 characters, rejects common passwords and passwords that contain the email name; constant-time handling of unknown emails (no account enumeration) | `app/security.py` |
| Brute force | Login rate limit per IP+email and per IP (10 per 5 min); account locks for 15 min after 5 failures; 2FA rate limit | `security.py`, `routers/auth.py` |
| Two-step verification | TOTP (RFC 6238) with authenticator apps. **Mandatory for admins and neurologists**: data endpoints return HTTP 428 until it is set up. Each code works only once (replay protection) | `security.py` |
| Sessions | Random 256-bit token in an `HttpOnly`, `SameSite=Strict` cookie (`Secure` when served over HTTPS). Only an HMAC of the token is stored. 30 min idle timeout, 12 h absolute. Password change revokes the user's other sessions; deactivation revokes all of them | `security.py` |
| CSRF | Double-submit token (`X-CSRF-Token` header must match the session's token) on every state-changing request | `security.py:get_session` |
| Authorisation | Roles: admin, clinic_admin, technician, neurologist. Clinic staff only ever see their own clinic's studies (other clinics' studies return 404). Clinics see only *signed* reports, never drafts | `routers/*.py` |
| Signing | Signing a report needs a fresh authenticator code (or password) at that moment, plus a medical-council registration number. The signature hash covers the report content, the EEG file's SHA-256, the signer, the time and the AI model version. Signed reports cannot be edited; changes are versioned amendments with a reason | `routers/reports.py` |
| Report authenticity | Every signed PDF carries a verification code. The public `/verify/<code>` page confirms it is genuine and current without showing any patient identifiers | `reports.py:verify` |
| Encryption at rest | AES-256-GCM envelope encryption (a random key per object, wrapped by the master key) for EEG files, viewer signals and PDFs. Patient name, phone and MRN are encrypted per field; MRN lookup uses a keyed blind index. Associated data binds each ciphertext to its record, so blobs can't be swapped | `app/crypto.py`, `app/storage.py` |
| Secrets | Local: generated on first run into `var/secrets.json` (Windows ACL restricted to the current user). Production: must come from the environment (or a KMS/secret manager); the app refuses to start without them | `app/config.py` |
| Audit | Append-only, hash-chained log of logins, failures, lockouts, views, uploads, claims, signatures, downloads and admin actions. Editing or deleting any row is detected by *Admin → Audit → Verify integrity* (and by `python -m neuroread.app.cli verify-audit`) | `security.py:audit` |
| Uploads | EDF/BDF only, header sniffing, size limit (600 MB), duplicate detection by SHA-256, parsed from a private temp file that is deleted immediately; the plaintext is never stored | `routers/studies.py`, `eeg/io.py` |
| Web hardening | Strict CSP (`script-src 'self'`, `frame-ancestors 'none'`, no third-party origins), `X-Frame-Options: DENY`, `nosniff`, `no-referrer`, COOP, HSTS on HTTPS, `no-store` on API responses, Host header allow-list, API docs disabled in production | `app/main.py` |
| Model supply chain | MANAS weights pinned to an exact Hugging Face commit and loaded as safetensors (no pickle). The model code was reviewed and vendored, so `trust_remote_code` is never used. The fine-tuned bundle records its SHA-256 and is verified before loading. The ensemble's feature model is stored as plain numpy arrays (tree nodes), not a pickle, is hash-verified, and is scored by our own code | `scripts/fetch_manas.py`, `ml/inference.py` |
| Network | Binds to `127.0.0.1` by default. The container runs as a non-root user with a read-only filesystem and `no-new-privileges`, behind Caddy with automatic HTTPS | `scripts/serve.py`, `deploy/` |

Automated tests (`backend/tests/test_app.py`) cover lockout, no account enumeration, CSRF, clinic isolation,
re-authenticated signing, immutability of signed reports, encryption at rest, audit tamper detection, security headers and Host checks.

## Before using real patient data (checklist)

1. **Legal and ethics.** Institutional ethics committee approval for any pilot. Review India's Digital Personal Data Protection Act 2023 and DPDP Rules 2025: consent notice in the patient's language, purpose limitation, retention period, breach notification, and a grievance officer. The upload form already records consent; the consent *text* needs legal sign-off.
2. **Regulatory.** AI that triages EEG is likely Software as a Medical Device under CDSCO's Medical Devices Rules. Until it is licensed, keep the current position: decision support, every study read and signed by a neurologist. Telemedicine Practice Guidelines (2020) apply to remote reporting.
3. **Model validation.** The bundled model is trained and evaluated only on CHB-MIT (paediatric, Boston). Validate prospectively on Indian clinical EEG from the target machines before relying on its priorities.
4. **Hosting.** Use an India-region cloud (data localisation expectations). Put the master key in a KMS (e.g. AWS KMS) instead of an env var, use managed Postgres with encryption and automated backups, and S3 with SSE-KMS (the storage interface is designed for this swap). Use a shared rate limiter (e.g. Redis) when running more than one instance.
5. **Operations.** Backups plus a tested restore, log shipping of the audit table, monitoring and alerting, dependency and container scanning in CI, an annual penetration test, and an incident-response runbook.
6. **Email.** Invites are currently shared as one-time links by the admin. Add transactional email (and optionally SMS) for invites and "report ready" notifications.
7. **Licence.** MANAS-1 is GPL-3.0. Hosting it as a service doesn't distribute it, but shipping the software to clinics on-premise would trigger GPL obligations. Get a legal opinion, or switch the backbone to MANAS-2 (Apache-2.0); the backbone is swappable.
