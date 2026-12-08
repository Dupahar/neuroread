# NeuroRead

**A neurologist-signed EEG report wherever there is an EEG machine.**

A clinic technician records a routine EEG and uploads it. NeuroRead checks the recording quality straight away, and a
fine-tuned **MANAS** EEG foundation model does an AI first read: it flags seizure-like segments and sets a priority.
A remote neurologist reads the EEG in the browser and signs the report, which goes back to the clinic as a verifiable PDF.

> AI output is decision support only. Every study is reviewed and signed by a neurologist. Not a medical device.

---

## Quick start (this computer)

```powershell
./setup.ps1          # one time: Python env (+CUDA PyTorch if NVIDIA GPU), dependencies, builds the web app
./start.bat          # starts NeuroRead and opens http://localhost:8000
```

On first launch the browser shows **first-time setup**: create the administrator account, then set up two-step
verification with an authenticator app (Google Authenticator, Microsoft Authenticator, etc.).

**Want a ready-made demo instead?** Stop the server and run:

```powershell
.venv\Scripts\python scripts\seed_demo.py   # demo clinic, technician, neurologist, admin + real EEG studies
```

It prints demo logins (also saved to `var/demo_credentials.txt`; delete that file afterwards). For the demo
neurologist and admin, add the printed authenticator secret to your phone, or run
`.venv\Scripts\python scripts\totp.py <email>` on this machine to get the current code.
The demo studies are public CHB-MIT recordings from patients the model never saw during training.

To start completely fresh, stop the server and delete the `var/` folder (this erases all data and keys).

## How each person uses it

| Role | What they do |
|---|---|
| **Technician** (clinic) | **New EEG study** → drop the EDF file → patient details → reason for referral and recording conditions → confirm consent → submit. The quality check appears within seconds. If it fails, the screen says exactly what to fix (e.g. re-check an electrode) while the patient is still there. Signed reports show up as **Report ready** with a PDF button. |
| **Neurologist** (remote) | **Worklist**, sorted urgent → review → routine, then oldest first. Open a study to get the EEG viewer (montages, gain, timebase, keyboard paging, AI events highlighted, AI probability timeline) next to the report editor (templates, autosave). **Sign** with the current authenticator code. Corrections are made as versioned amendments. |
| **Clinic admin** | Invites technicians for their own clinic and sees the clinic's studies and reports. |
| **Administrator** | Clinics, user invitations (one-time links), unlocking or deactivating accounts, resetting 2FA, the audit log with **Verify integrity**, and the model card. |
| **Anyone with a printed report** | Opens `/verify/<code>` to confirm the report is genuine and current (no patient details shown). |

Keyboard shortcuts in the viewer: `←/→` page, `Shift+←/→` 1 s, `↑/↓` gain, `N/P` next/previous AI event.

## What's inside

```
backend/neuroread/
  eeg/        EDF/BDF reading, montage handling (referential -> double banana), filtering, quality checks, viewer montages
  ml/         vendored MANAS-1 encoder (reviewed, GPL-3.0), NeuroRead head, inference + event detection
  app/        FastAPI app: auth/2FA, RBAC, encrypted storage, worker, reports + PDF, audit log, CLI
frontend/     React + TypeScript single-page app (served by the backend)
ml/           CHB-MIT preparation, fine-tuning, baseline, model card generation
models/       MANAS weights (pinned) and trained bundles (models/bundles/current = the one in use)
deploy/       Dockerfile, docker-compose with Caddy (automatic HTTPS)
docs/         SECURITY.md (controls + production checklist), MODEL_CARD.md (data, metrics, limitations)
```

**Pipeline per upload:** encrypted store → parse → 18-channel bipolar montage at 200 Hz → quality check →
MANAS AI read (10 s windows, 5 s step, attention head) → events and priority → encrypted viewer signal →
worklist → neurologist report → re-authenticated signature → PDF + verification code.

## The model

Performance on held-out patients, the comparison of MANAS-1 small vs medium vs a classic baseline, and the
limitations are all in **[docs/MODEL_CARD.md](docs/MODEL_CARD.md)**.

**Shipped:** fine-tuned MANAS-1 small plus an EEG-feature model (ensemble). On 6 patients it never saw (59 h, 34 seizures)
it flagged **all 34 seizures** at 4.8 false alarms/hour. Most false alarms came from two long overnight recordings. In
simulated 30-minute routine EEGs, all 30 with a seizure were marked urgent, and 6 of 12 seizure-free ones were marked
routine. MANAS-1 medium was benchmarked and did worse on validation.

Trained only on CHB-MIT (paediatric, Boston). It must be validated on Indian clinical EEG before its priorities are relied on.

Retrain or reproduce:

```powershell
python -I scripts\fetch_chbmit.py data\chbmit 2                     # public dataset subset (~11 GB)
.venv\Scripts\python scripts\fetch_manas.py small                    # or: medium
.venv\Scripts\python ml\prepare_chbmit.py data\chbmit data\chbmit_prep
.venv\Scripts\python ml\baseline.py                                 # feature model + its window predictions
.venv\Scripts\python ml\tune_postproc.py x --probs-json models\bundles\baseline_probs.json
.venv\Scripts\python ml\train.py --backbone models\manas1-small --out models\bundles\seizure-manas1-small-C --amp-feats 2 --lr-backbone 1e-5 --epochs 4 --steps 600 --bs 48
.venv\Scripts\python ml\tune_postproc.py models\bundles\seizure-manas1-small-C --write
.venv\Scripts\python ml\ensemble.py models\bundles\seizure-manas1-small-C --out models\bundles\seizure-ensemble-small-C
.venv\Scripts\python ml\study_level.py models\bundles\seizure-ensemble-small-C
```

Every choice (checkpoint, ensemble weight, thresholds, post-processing) is made on validation patients. Test
patients are used only for the reported numbers. Put the chosen bundle in `models/bundles/current` and restart. The backend verifies the weights' SHA-256 before loading.

**Next AI task:** normal vs abnormal EEG triage (TUH Abnormal corpus). Register for free at the TUH EEG site, then add a
second head (`NeuroReadNet(tasks=("seizure","abnormal"))`). The product already supports more than one head.

## Security

Two-factor login (mandatory for neurologists and admins), Argon2id passwords, lockout and rate limits, HttpOnly
SameSite sessions with CSRF protection, per-clinic data isolation, AES-256-GCM encryption of EEG, PDFs and patient
identifiers, a hash-chained tamper-evident audit log, re-authentication to sign, immutable signed reports, public
verification codes, strict CSP, and pinned, hash-verified model weights. Details and the **checklist before real
patient data** (DPDP Act, ethics, CDSCO, hosting): **[docs/SECURITY.md](docs/SECURITY.md)**.

Run the tests: `.venv\Scripts\python -m pytest backend\tests -q`

## Deploying to a server

```bash
cp .env.example deploy/.env      # set DOMAIN, NEUROREAD_SECRET_KEY, NEUROREAD_DATA_KEY_B64
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.yml exec app python -m neuroread.app.cli create-admin
```

Caddy obtains the HTTPS certificate automatically. For AWS, see the hosting notes in docs/SECURITY.md (India region,
KMS-held keys, managed Postgres, S3 with SSE-KMS).

## Licences

NeuroRead code: yours. MANAS-1 weights and encoder code: **GPL-3.0** (MannasAI). See the licence note in docs/SECURITY.md
before distributing the software on-premise. CHB-MIT data: Open Data Commons Attribution (PhysioNet). Cite
Shoeb (2009) and Goldberger et al. (2000) if you publish results.
