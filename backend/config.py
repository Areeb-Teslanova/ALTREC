"""Central configuration for ALTREC (all values overridable via environment)."""
from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
ARTIFACT_DIR = Path(os.environ.get("ALTREC_ARTIFACT_DIR", BASE_DIR / "artifacts"))
FRONTEND_DIST = BASE_DIR / "frontend" / "dist"

DB_PATH = Path(os.environ.get("ALTREC_DB_PATH", ARTIFACT_DIR / "altrec.db"))

RANDOM_SEED = int(os.environ.get("ALTREC_SEED", "2026"))

# Absolute (naive IST) epoch -- all synthetic data & the live demo share this clock.
DEMO_EPOCH = "2026-10-30T09:00:00"

# Risk tiers (probability of fraud, calibrated)
STEP_UP_THRESHOLD = float(os.environ.get("ALTREC_STEP_UP_THRESHOLD", "0.35"))
BLOCK_THRESHOLD = float(os.environ.get("ALTREC_BLOCK_THRESHOLD", "0.62"))

# Shared blacklist (cross-institution hashed mule VPA list)
BLACKLIST_SALT = os.environ.get("ALTREC_BLACKLIST_SALT", "altrec-sphinx-2026")

API_HOST = os.environ.get("ALTREC_HOST", "0.0.0.0")
API_PORT = int(os.environ.get("ALTREC_PORT", "8000"))
