#!/usr/bin/env python3
"""ALTREC one-command launcher.

    python run.py            # dev mode  (vite dev server 5173 + API 8000)
    python run.py --prod     # single-port (API serves the built UI on :8000)
    python run.py --train    # retrain models (+ replay) and exit
    python run.py --no-ui    # API only

Works on Windows (subprocess list-args, no shell tricks needed).
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BACKEND = ROOT / "backend"
FRONTEND = ROOT / "frontend"
ARTIFACTS = ROOT / "artifacts"
IS_WIN = os.name == "nt"
# On Windows npm is npm.cmd; resolve the full path so subprocess can launch it
NPM = shutil.which("npm") or "npm"


def log(msg: str) -> None:
    print(f"\033[96m[ALTREC]\033[0m {msg}" if not IS_WIN else f"[ALTREC] {msg}", flush=True)


def run(cmd: list[str], cwd: Path | None = None) -> int:
    log("$ " + " ".join(cmd))
    return subprocess.call(cmd, cwd=str(cwd or ROOT))


def ensure_backend_deps() -> None:
    try:
        import fastapi, uvicorn, xgboost, shap, networkx  # noqa: F401
        return
    except ImportError:
        pass
    log("Installing backend dependencies (requirements.txt)…")
    if run([sys.executable, "-m", "pip", "install", "-r", str(ROOT / "requirements.txt")]) != 0:
        sys.exit("dependency install failed")


def ensure_models() -> None:
    needed = ["xgb_model.ubj", "iso_model.joblib", "calibrator.joblib", "metrics.json",
              "world.json", "engine_state.joblib", "seed_tail.joblib"]
    missing = [f for f in needed if not (ARTIFACTS / f).exists()]
    if missing:
        log(f"models missing ({', '.join(missing)}) -> training (≈20 s)…")
        env = os.environ.copy()
        env.setdefault("MPLCONFIGDIR", str(Path(os.environ.get("TMPDIR", "/tmp")) / "mpl"))
        if subprocess.call([sys.executable, "-m", "backend.ml.train"], cwd=str(ROOT), env=env) != 0:
            sys.exit("training failed")


def ensure_frontend() -> None:
    if shutil.which("npm") is None:
        sys.exit("Node.js/npm not found — install Node 18+ or run with --no-ui to use the API only.")
    if not (FRONTEND / "node_modules").exists():
        log("Installing frontend dependencies (npm install)…")
        if run([NPM, "install", "--no-audit", "--no-fund"], cwd=FRONTEND) != 0:
            sys.exit("npm install failed")


def main() -> None:
    ap = argparse.ArgumentParser(description="ALTREC launcher")
    ap.add_argument("--prod", action="store_true", help="build UI + serve on a single port")
    ap.add_argument("--train", action="store_true", help="(re)train models and exit")
    ap.add_argument("--no-ui", action="store_true", help="API only")
    ap.add_argument("--port", type=int, default=8000)
    args = ap.parse_args()

    os.environ.setdefault("MPLCONFIGDIR", str(Path(os.environ.get("TMPDIR", "/tmp")) / "mpl"))
    ensure_backend_deps()

    if args.train:
        rc = subprocess.call([sys.executable, "-m", "backend.ml.train"], cwd=str(ROOT))
        sys.exit(rc)

    ensure_models()

    api_cmd = [sys.executable, "-m", "uvicorn", "backend.main:app", "--host", "0.0.0.0",
               "--port", str(args.port)]

    procs: list[subprocess.Popen] = []
    try:
        if args.no_ui:
            log(f"API only -> http://localhost:{args.port}/docs")
        elif args.prod:
            ensure_frontend()
            log("Building UI (vite build)…")
            if run([NPM, "run", "build"], cwd=FRONTEND) != 0:
                sys.exit("frontend build failed")
            log(f"Open http://localhost:{args.port}  (API + UI on one port)")
        else:
            ensure_frontend()
            log("Starting Vite dev server on :5173 (proxying /api -> :8000)")
            procs.append(subprocess.Popen([NPM, "run", "dev"], cwd=str(FRONTEND)))
            log(f"Open http://localhost:5173   |   demo tests: python demo_test.py")
        procs.append(subprocess.Popen(api_cmd, cwd=str(ROOT)))
        while True:
            for p in procs:
                if p.poll() is not None:
                    raise KeyboardInterrupt
            time.sleep(1)
    except KeyboardInterrupt:
        log("Shutting down…")
    finally:
        for p in procs:
            if p.poll() is None:
                p.terminate()
        for p in procs:
            try:
                p.wait(timeout=5)
            except Exception:
                p.kill()


if __name__ == "__main__":
    main()
