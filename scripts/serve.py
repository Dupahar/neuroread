"""Start NeuroRead locally: python scripts/serve.py [--host 127.0.0.1] [--port 8000] [--no-browser]

Binds to localhost by default (not reachable from the network). For clinic/cloud deployment put it behind
HTTPS (see deploy/) and set NEUROREAD_PUBLIC_URL / NEUROREAD_ENV=production with real secrets."""
import argparse
import os
import sys
import threading
import webbrowser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "backend"))
os.chdir(ROOT)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--no-browser", action="store_true")
    a = ap.parse_args()
    if not os.path.isdir(os.path.join(ROOT, "frontend", "dist")):
        print("! Frontend not built yet: run  npm --prefix frontend install && npm --prefix frontend run build")
    url = f"http://localhost:{a.port}"
    print(f"\n  NeuroRead is starting on {url}\n  Press Ctrl+C to stop.\n")
    if not a.no_browser:
        threading.Timer(2.5, lambda: webbrowser.open(url)).start()
    import uvicorn

    # Behind a reverse proxy (Caddy/ALB) set NEUROREAD_TRUSTED_PROXIES to its address(es) so client IPs
    # (used for rate limiting and the audit log) come from X-Forwarded-For. Default: trust nobody.
    trusted = os.environ.get("NEUROREAD_TRUSTED_PROXIES", "")
    uvicorn.run("neuroread.app.main:app", host=a.host, port=a.port, log_level="info", proxy_headers=bool(trusted),
                forwarded_allow_ips=trusted or None, server_header=False)


if __name__ == "__main__":
    main()
