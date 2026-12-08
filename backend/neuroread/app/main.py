from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import worker
from .config import get_settings
from .db import Base, engine
from .routers import admin, auth, reports, studies

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
settings = get_settings()



@asynccontextmanager
async def lifespan(_app):
    Base.metadata.create_all(engine)
    worker.start()
    yield


app = FastAPI(title="NeuroRead", version="1.0.0", lifespan=lifespan, docs_url="/api/docs" if settings.env != "production" else None,
              redoc_url=None, openapi_url="/api/openapi.json" if settings.env != "production" else None)

hosts = list(settings.allowed_hosts)
try:
    from urllib.parse import urlparse

    h = urlparse(settings.public_url).hostname
    if h and h not in hosts:
        hosts.append(h)
except Exception:  # noqa: BLE001
    pass
app.add_middleware(TrustedHostMiddleware, allowed_hosts=hosts)

CSP = ("default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; "
       "connect-src 'self'; font-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; "
       "form-action 'self'")


@app.middleware("http")
async def security_headers(request: Request, call_next):
    cl = request.headers.get("content-length")
    if cl and cl.isdigit() and int(cl) > (settings.max_upload_mb + 5) * 1024 * 1024:
        return JSONResponse({"detail": "Request too large."}, status_code=413)
    resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "no-referrer"
    resp.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=()"
    resp.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    resp.headers["Content-Security-Policy"] = CSP
    if settings.secure_cookies:
        resp.headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    if request.url.path.startswith("/api/"):
        resp.headers.setdefault("Cache-Control", "no-store")
    return resp


@app.exception_handler(RequestValidationError)
async def validation_handler(request: Request, exc: RequestValidationError):
    msgs = []
    for e in exc.errors():
        loc = ".".join(str(x) for x in e.get("loc", []) if x not in ("body", "query", "path"))
        msgs.append(f"{loc.replace('_', ' ')}: {e.get('msg')}" if loc else e.get("msg"))
    return JSONResponse({"detail": "; ".join(msgs) or "Invalid input."}, status_code=422)


app.include_router(auth.router)
app.include_router(admin.router)
app.include_router(studies.router)
app.include_router(reports.router)


@app.get("/api/health")
def health():
    return {"ok": True, "queue": worker.queue_depth()}


@app.get("/api/model")
def model_info():
    return worker.model_status()


# ------------------------------------------------------------------- SPA
dist: Path = settings.frontend_dist


@app.get("/{path:path}", include_in_schema=False)
def spa(path: str):
    if path.startswith("api/"):
        return JSONResponse({"detail": "Not found"}, status_code=404)
    if dist.exists():
        f = (dist / path).resolve()
        if path and f.is_file() and dist.resolve() in f.parents:
            headers = {"Cache-Control": "public, max-age=31536000, immutable"} if "/assets/" in f.as_posix() else {}
            return FileResponse(f, headers=headers)
        return FileResponse(dist / "index.html", headers={"Cache-Control": "no-cache"})
    return JSONResponse({"detail": "Frontend not built. Run: npm --prefix frontend run build"}, status_code=503)
