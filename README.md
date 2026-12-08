<div align="center">

<img src="docs/assets/banner.svg" alt="NeuroRead" width="100%"/>

<br/>

**Upload an EEG in a clinic. Get an AI first read in minutes. Receive a neurologist-signed, verifiable report.**

<br/>

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-0f9488?style=for-the-badge)](LICENSE)
![Python](https://img.shields.io/badge/Python-3.12-0f2a43?style=for-the-badge&logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-0f2a43?style=for-the-badge&logo=fastapi&logoColor=2dd4bf)
![React](https://img.shields.io/badge/React_19-0f2a43?style=for-the-badge&logo=react&logoColor=61dafb)
![PyTorch](https://img.shields.io/badge/PyTorch-0f2a43?style=for-the-badge&logo=pytorch&logoColor=ee4c2c)
![Docker](https://img.shields.io/badge/Docker-0f2a43?style=for-the-badge&logo=docker&logoColor=2496ed)

[Video](#-launch-video) ·
[Features](#-features) ·
[Screenshots](#-screenshots) ·
[Quick start](#-quick-start) ·
[The model](#-the-model) ·
[Security](#-security) ·
[Deploy](#-deploying-to-a-server) ·
[License](#-license)

</div>

---

## 🎬 Launch video

<div align="center">

<a href="https://dupahar.github.io/neuroread/docs/launch-video/NeuroRead_Launch_Video.mp4">
  <img src="docs/assets/launch-teaser.gif" alt="NeuroRead launch video teaser" width="88%"/>
</a>

**[▶ Watch the full launch video](https://dupahar.github.io/neuroread/docs/launch-video/NeuroRead_Launch_Video.mp4)** · 1 min · 1080p · [download](docs/launch-video/NeuroRead_Launch_Video.mp4)

</div>

<details>
<summary><b>🎞️ The video at a glance</b></summary>
<br/>
<img src="docs/assets/storyboard.png" alt="Storyboard of the NeuroRead launch video, one frame every 4 seconds" width="100%"/>
</details>

## 🩺 What it does

A clinic technician records a routine EEG and uploads it. NeuroRead **checks recording quality immediately**, and a
fine-tuned **MANAS** EEG foundation model does an **AI first read**: it flags seizure-like segments and sets a priority.
A remote neurologist reads the EEG in the browser and signs the report, which goes back to the clinic as a
**verifiable PDF**.

<div align="center">
  <img src="docs/screenshots/03_study_viewer.png" alt="EEG viewer with AI-flagged channels and the report editor" width="92%"/>
  <br/><sub><i>The neurologist's study viewer: AI-flagged channels highlighted next to the structured report editor.</i></sub>
</div>

> [!IMPORTANT]
> AI output is **decision support only**. Every study is reviewed and signed by a neurologist. NeuroRead is **not a medical device**.

## ✨ Features

<table>
<tr>
<td width="33%" valign="top">

### 🧠 AI first read
Fine-tuned **MANAS-1** + EEG-feature ensemble flags seizure-like segments, names the channels that drove each flag and
triages every study as **urgent / review / routine**.

</td>
<td width="33%" valign="top">

### ⚡ Instant quality check
Recording quality is checked within seconds of upload, so the technician can fix an electrode **while the patient is
still in the room**.

</td>
<td width="33%" valign="top">

### 🩺 Browser EEG viewer
Montages, gain, timebase, keyboard paging, AI events highlighted and an AI probability timeline, next to a templated
report editor with autosave.

</td>
</tr>
<tr>
<td valign="top">

### ✍️ Signed, verifiable reports
Re-authenticated signatures, immutable signed reports, versioned amendments, and a public `/verify/<code>` page for
every printed PDF.

</td>
<td valign="top">

### 🔐 Security by default
Mandatory 2FA for clinicians, Argon2id, AES-256-GCM encryption at rest, per-clinic isolation and a hash-chained audit log.

</td>
<td valign="top">

### 🚀 Runs anywhere
One-command local setup on Windows, or Docker Compose + Caddy with automatic HTTPS on a server.

</td>
</tr>
</table>

## 🖼️ Screenshots

<table>
<tr>
<td width="50%"><img src="docs/screenshots/02_worklist.png" alt="Neurologist worklist"/><br/><sub><b>Worklist</b>: urgent first, then longest waiting</sub></td>
<td width="50%"><img src="docs/screenshots/04_ai_event.png" alt="AI event in the EEG viewer"/><br/><sub><b>AI event</b>: flagged segment with the driving channels</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/07_upload.png" alt="Technician upload"/><br/><sub><b>Upload</b>: drop an EDF and fill in the referral</sub></td>
<td><img src="docs/screenshots/08_signed_report.png" alt="Signed report"/><br/><sub><b>Signed report</b>: PDF plus a verification code</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/06_technician_home.png" alt="Technician home"/><br/><sub><b>Technician home</b>: study status at a glance</sub></td>
<td><img src="docs/screenshots/09_blip_panel.png" alt="AI probability panel"/><br/><sub><b>AI first read + QC</b>: probability timeline, near-miss windows, recording quality</sub></td>
</tr>
</table>

<sub>All names and patients in the screenshots are demo data. EEG signals are public CHB-MIT recordings.</sub>

## 🔄 How it works

<div align="center">
  <img src="docs/assets/pipeline.svg" alt="NeuroRead pipeline: clinic upload, encrypted storage, parse and montage, quality check, MANAS AI read, events and priority, neurologist worklist, signed report, PDF with verification code back to the clinic" width="100%"/>
</div>

### Who does what

| Role | What they do |
|---|---|
| 🧑‍🔬 **Technician** (clinic) | **New EEG study** → drop the EDF file → patient details → reason for referral and recording conditions → confirm consent → submit. The quality check appears within seconds; if it fails, the screen says exactly what to fix. Signed reports show up as **Report ready** with a PDF button. |
| 👩‍⚕️ **Neurologist** (remote) | **Worklist** sorted urgent → review → routine, then oldest first. Open a study for the EEG viewer next to the report editor. **Sign** with the current authenticator code. Corrections are versioned amendments. |
| 🏢 **Clinic admin** | Invites technicians for their own clinic and sees the clinic's studies and reports. |
| 🛡️ **Administrator** | Clinics, one-time user invitations, unlocking or deactivating accounts, resetting 2FA, the audit log with **Verify integrity**, and the model card. |
| 🌐 **Anyone with a printed report** | Opens `/verify/<code>` to confirm the report is genuine and current (no patient details shown). |

**Viewer shortcuts:** <kbd>←</kbd>/<kbd>→</kbd> page · <kbd>Shift</kbd>+<kbd>←</kbd>/<kbd>→</kbd> 1 s ·
<kbd>↑</kbd>/<kbd>↓</kbd> gain · <kbd>N</kbd>/<kbd>P</kbd> next/previous AI event

## 🚀 Quick start

> **Requirements:** Windows, Python 3.12, Node.js 22. An NVIDIA GPU is used automatically if present.

```powershell
./setup.ps1          # one time: Python env (+CUDA PyTorch if NVIDIA GPU), dependencies, builds the web app
./start.bat          # starts NeuroRead and opens http://localhost:8000
```

On first launch the browser shows **first-time setup**: create the administrator account, then set up two-step
verification with an authenticator app (Google Authenticator, Microsoft Authenticator, etc.).

<details>
<summary><b>🎬 Want a ready-made demo instead?</b></summary>

<br/>

Stop the server and run:

```powershell
.venv\Scripts\python scripts\seed_demo.py   # demo clinic, technician, neurologist, admin + real EEG studies
```

It prints demo logins (also saved to `var/demo_credentials.txt`; delete that file afterwards). For the demo
neurologist and admin, add the printed authenticator secret to your phone, or run
`.venv\Scripts\python scripts\totp.py <email>` to get the current code.
The demo studies are public CHB-MIT recordings from patients the model never saw during training.

To start completely fresh, stop the server and delete the `var/` folder (this erases all data and keys).

</details>

## 🧠 The model

<div align="center">

| 🎯 Seizures caught | 🚨 False alarms | ⏱️ Held-out EEG | 🧪 Urgent recall (30-min EEGs) |
|:---:|:---:|:---:|:---:|
| **34 / 34** | **4.8 / hour** | **59 h · 6 patients** | **30 / 30** |

</div>

**Shipped:** fine-tuned **MANAS-1 small (40M)** + an EEG-feature gradient-boosting model, ensembled (0.75 / 0.25).
On 6 patients it never saw, it flagged **all 34 seizures**. Most false alarms came from two long overnight
recordings. In simulated 30-minute routine EEGs, all 30 with a seizure were marked urgent, and 6 of 12 seizure-free
ones were marked routine. MANAS-1 medium (400M) was benchmarked and did worse on validation.

Full comparison, protocol and limitations: **[docs/MODEL_CARD.md](docs/MODEL_CARD.md)**.

> [!WARNING]
> Trained only on CHB-MIT (paediatric, Boston). It must be validated on Indian clinical EEG before its priorities are relied on.

<details>
<summary><b>🔁 Retrain or reproduce</b></summary>

<br/>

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

Every choice (checkpoint, ensemble weight, thresholds, post-processing) is made on validation patients. Test patients
are used only for the reported numbers. Put the chosen bundle in `models/bundles/current` and restart. The backend
verifies the weights' SHA-256 before loading.

</details>

**Next AI task:** normal vs abnormal EEG triage (TUH Abnormal corpus). Register for free at the TUH EEG site, then add
a second head (`NeuroReadNet(tasks=("seizure","abnormal"))`). The product already supports more than one head.

## 🗂️ Project structure

```
backend/neuroread/
  eeg/        EDF/BDF reading, montage handling (referential → double banana), filtering, quality checks, viewer montages
  ml/         vendored MANAS-1 encoder (reviewed, GPL-3.0), NeuroRead head, inference + event detection
  app/        FastAPI app: auth/2FA, RBAC, encrypted storage, worker, reports + PDF, audit log, CLI
frontend/     React + TypeScript single-page app (served by the backend)
ml/           CHB-MIT preparation, fine-tuning, baseline, model card generation
models/       trained bundles (models/bundles/current = the one in use); MANAS weights are fetched separately
deploy/       Dockerfile, docker-compose with Caddy (automatic HTTPS)
docs/         SECURITY.md (controls + production checklist), MODEL_CARD.md (data, metrics, limitations)
```

## 🔐 Security

| | |
|---|---|
| **Authentication** | Two-factor login (mandatory for neurologists and admins), Argon2id passwords, lockout and rate limits |
| **Sessions** | HttpOnly SameSite cookies with CSRF protection, strict CSP |
| **Data** | AES-256-GCM encryption of EEG, PDFs and patient identifiers; per-clinic data isolation |
| **Integrity** | Hash-chained tamper-evident audit log, re-authentication to sign, immutable signed reports, public verification codes |
| **Model supply chain** | Pinned, SHA-256-verified model weights; vendored encoder reviewed, no `trust_remote_code` |

Details and the **checklist before real patient data** (DPDP Act, ethics, CDSCO, hosting):
**[docs/SECURITY.md](docs/SECURITY.md)**.

```powershell
.venv\Scripts\python -m pytest backend\tests -q    # run the tests
```

## ☁️ Deploying to a server

```bash
cp .env.example deploy/.env      # set DOMAIN, NEUROREAD_SECRET_KEY, NEUROREAD_DATA_KEY_B64
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.yml exec app python -m neuroread.app.cli create-admin
```

Caddy obtains the HTTPS certificate automatically. For AWS, see the hosting notes in
[docs/SECURITY.md](docs/SECURITY.md) (India region, KMS-held keys, managed Postgres, S3 with SSE-KMS).

## 📜 License

NeuroRead is released under the **[GNU General Public License v3.0](LICENSE)**. Copyright © 2026 Dupahar.

- **MANAS-1** weights and encoder code: GPL-3.0 (MannasAI), vendored in `backend/neuroread/ml/manas/`.
- **CHB-MIT** data: Open Data Commons Attribution (PhysioNet). Cite Shoeb (2009) and Goldberger et al. (2000) if you publish results.

<div align="center">
<br/>
<sub>Built to put a neurologist's read within reach of every EEG machine.</sub>
</div>
