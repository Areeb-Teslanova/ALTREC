#!/usr/bin/env bash
# ALTREC one-command launcher (macOS / Linux)
# Usage:  ./run.sh          -> dev mode (UI :5173 + API :8000)
#         ./run.sh --prod   -> single port :8000
set -e
cd "$(dirname "$0")"
exec python3 run.py "$@"
