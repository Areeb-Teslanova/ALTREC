"""Train ALTREC risk models on synthetic data.

Outputs (artifacts/):
  xgb_model.ubj        XGBoost classifier (native booster)
  iso_model.joblib     Isolation Forest (trained on legitimate traffic only)
  calibrator.json      Isotonic calibration knots (raw prob -> calibrated prob)
  engine_state.joblib  FeatureEngine snapshot at end of history (for warm live serving)
  world.json           Synthetic world metadata (rings, blacklist, account meta)
  metrics.json         Held-out metrics + chosen operating thresholds
  feature_schema.json  Feature order + labels

Usage:  python -m backend.ml.train
"""
from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from pathlib import Path

import joblib
import numpy as np
import xgboost as xgb
from sklearn.calibration import calibration_curve
from sklearn.ensemble import IsolationForest
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (auc, average_precision_score, confusion_matrix,
                             precision_recall_fscore_support, roc_auc_score)

from ..config import ARTIFACT_DIR, DEMO_EPOCH, RANDOM_SEED
from ..data.generator import SyntheticGenerator, hash_vpa
from .features import FEATURE_LABELS, FEATURE_NAMES


def epoch_ts() -> float:
    return datetime.fromisoformat(DEMO_EPOCH).timestamp()


def calibrate_iso(iso_raw_scores: np.ndarray) -> dict:
    """Map IsolationForest decision_function -> [0,1] anomaly via robust quantiles."""
    lo = float(np.percentile(iso_raw_scores, 1))
    hi = float(np.percentile(iso_raw_scores, 99))
    return {"lo": lo, "hi": hi}


def iso_to_unit(raw: np.ndarray, calib: dict) -> np.ndarray:
    """Higher = more anomalous. decision_function: lower = more anomalous."""
    lo, hi = calib["lo"], calib["hi"]
    norm = (hi - raw) / max(hi - lo, 1e-9)   # invert
    return np.clip(norm, 0.0, 1.0)


def main() -> None:
    t_start = time.time()
    ARTIFACT_DIR.mkdir(parents=True, exist_ok=True)
    print("[1/6] Generating synthetic world + labelled transactions ...")
    gen = SyntheticGenerator(seed=RANDOM_SEED, days=21, epoch_ts=epoch_ts())
    txs = gen.generate()
    X, y, meta, _ = gen.build_dataset()
    n = len(y)
    print(f"      {n:,} transactions  |  fraud {int(y.sum()):,} ({y.mean()*100:.1f}%)")
    kinds = {}
    for m in meta:
        kinds[m["kind"]] = kinds.get(m["kind"], 0) + 1
    for k, v in sorted(kinds.items(), key=lambda kv: -kv[1]):
        print(f"        {k:<20s} {v:>6,}")

    # ---- time-ordered split: train 70% | calibration 10% | test 20% ----
    i_tr, i_cal = int(n * 0.70), int(n * 0.80)
    X_tr, y_tr = X[:i_tr], y[:i_tr]
    X_cal, y_cal = X[i_tr:i_cal], y[i_tr:i_cal]
    X_te, y_te = X[i_cal:], y[i_cal:]
    meta_te = meta[i_cal:]
    print(f"      split -> train {len(y_tr):,} | calib {len(y_cal):,} | test {len(y_te):,}")

    # ---- XGBoost --------------------------------------------------------
    print("[2/6] Training XGBoost classifier ...")
    pos_weight = (len(y_tr) - y_tr.sum()) / max(y_tr.sum(), 1)
    # cap the weighting so probabilities stay interpretable pre-calibration
    spw = float(min(pos_weight, 3.0))
    model = xgb.XGBClassifier(
        n_estimators=420,
        max_depth=4,
        learning_rate=0.06,
        subsample=0.85,
        colsample_bytree=0.85,
        min_child_weight=2,
        gamma=0.1,
        reg_lambda=1.2,
        scale_pos_weight=spw,
        objective="binary:logistic",
        eval_metric="aucpr",
        tree_method="hist",
        random_state=RANDOM_SEED,
        n_jobs=4,
    )
    model.fit(X_tr, y_tr, eval_set=[(X_cal, y_cal)], verbose=False)

    # ---- Isolation Forest (legit-only => flags unseen patterns) ----------
    print("[3/6] Training Isolation Forest on legitimate traffic ...")
    legit = X_tr[y_tr == 0]
    iso = IsolationForest(
        n_estimators=200, contamination=0.03, max_samples=min(4096, len(legit)),
        random_state=RANDOM_SEED, n_jobs=4,
    )
    iso.fit(legit)
    iso_calib = calibrate_iso(iso.decision_function(legit))

    # ---- Platt (sigmoid) calibration on held-out calibration window ------
    # Small calibration slices make isotonic calibration step-saturate; Platt
    # scaling is smooth and monotone, which keeps tier thresholds meaningful.
    print("[4/6] Calibrating probabilities (Platt / sigmoid) ...")

    def logit(p_in: np.ndarray) -> np.ndarray:
        pp = np.clip(p_in, 1e-6, 1 - 1e-6)
        return np.log(pp / (1 - pp)).reshape(-1, 1)

    raw_cal = model.predict_proba(X_cal)[:, 1]
    platt = LogisticRegression(C=1.0, max_iter=1000)
    platt.fit(logit(raw_cal), y_cal)

    def calibrated(raw: np.ndarray) -> np.ndarray:
        return platt.predict_proba(logit(raw))[:, 1]

    _ = IsotonicRegression  # (kept import for future experiment hooks)

    def final_score(raw: np.ndarray, iso_unit: np.ndarray) -> np.ndarray:
        # union-style blend: XGB (seen patterns) + IF (unseen anomalies)
        return np.clip(0.85 * raw + 0.15 * iso_unit, 0.0, 1.0)

    # ---- choose operating thresholds on calibration slice ----------------
    p_cal = final_score(calibrated(raw_cal), iso_to_unit(iso.decision_function(X_cal), iso_calib))

    def pick_threshold(target_fpr: float, min_precision: float, floor: float) -> float:
        """Smallest threshold meeting FPR and precision targets on the calib slice."""
        cands = np.unique(np.concatenate([np.quantile(p_cal, np.linspace(0.5, 0.995, 120)),
                                          [0.25, 0.30, 0.35, 0.40, 0.45, 0.50,
                                           0.55, 0.60, 0.65, 0.70]]))
        best = None
        for t in cands:
            if t < floor:
                continue
            flag = p_cal >= t
            fp = int(((y_cal == 0) & flag).sum())
            fpr = fp / max(int((y_cal == 0).sum()), 1)
            prec = float(y_cal[flag].mean()) if flag.sum() else 0.0
            if fpr <= target_fpr and prec >= min_precision:
                return float(t)  # candidates ascending -> first hit is the most inclusive
        return best if best is not None else floor

    step_thr = pick_threshold(target_fpr=0.030, min_precision=0.55, floor=0.22)
    block_thr = max(pick_threshold(target_fpr=0.004, min_precision=0.88, floor=0.45),
                    step_thr + 0.15)
    block_thr = float(min(block_thr, 0.95))

    # ---- evaluation ------------------------------------------------------
    print("[5/6] Evaluating on held-out future slice ...")
    t0 = time.perf_counter()
    raw_te = model.predict_proba(X_te)[:, 1]
    p_te = final_score(calibrated(raw_te), iso_to_unit(iso.decision_function(X_te), iso_calib))
    eval_ms = (time.perf_counter() - t0) * 1000 / len(X_te)

    flagged = p_te >= step_thr
    blocked = p_te >= block_thr
    pr, rc, f1, _ = precision_recall_fscore_support(y_te, flagged.astype(int), average="binary",
                                                    zero_division=0)
    tn, fp, fn, tp_ = confusion_matrix(y_te, flagged.astype(int), labels=[0, 1]).ravel()
    fpr = fp / max(fp + tn, 1)
    pr_b, rc_b, f1_b, _ = precision_recall_fscore_support(y_te, blocked.astype(int), average="binary",
                                                          zero_division=0)
    auc_roc = roc_auc_score(y_te, p_te)
    auc_pr = average_precision_score(y_te, p_te)

    # per-archetype recall at the STEP_UP threshold
    by_kind: dict[str, dict] = {}
    for m, sc, yy in zip(meta_te, p_te, y_te):
        k = m["kind"]
        d = by_kind.setdefault(k, {"n": 0, "caught": 0, "blocked": 0})
        d["n"] += 1
        d["caught"] += int(sc >= step_thr)
        d["blocked"] += int(sc >= block_thr)
    for k, d in by_kind.items():
        d["recall"] = d["caught"] / max(d["n"], 1)
        d["block_rate"] = d["blocked"] / max(d["n"], 1)

    # probability calibration quality
    n_bins = 10
    frac_pos, mean_pred = calibration_curve(y_te, p_te, n_bins=n_bins, strategy="quantile")
    ece = float(np.mean(np.abs(frac_pos - mean_pred)))

    # measured per-tx scoring latency at serving thresholds (no SHAP)
    metrics = {
        "dataset": {
            "transactions": int(n),
            "fraud_rate": float(y.mean()),
            "split": {"train": int(len(y_tr)), "calibration": int(len(y_cal)),
                      "test": int(len(y_te))},
            "synthetic": True,
            "note": "Trained & evaluated on synthetic UPI patterns — prototype numbers, "
                    "not production accuracy.",
        },
        "operating_points": {
            "step_up_threshold": step_thr,
            "block_threshold": block_thr,
            "step_up_target_fpr": 0.030, "step_up_min_precision": 0.55, "block_target_fpr": 0.004, "block_min_precision": 0.88,
        },
        "test_metrics": {
            "precision": float(pr), "recall": float(rc), "f1": float(f1),
            "false_positive_rate": float(fpr),
            "auc_roc": float(auc_roc), "auc_pr": float(auc_pr),
            "block_precision": float(pr_b), "block_recall": float(rc_b),
            "ece": ece,
            "confusion": {"tp": int(tp_), "fp": int(fp), "fn": int(fn), "tn": int(tn)},
        },
        "per_archetype": by_kind,
        "scoring_latency_ms_per_tx": float(eval_ms),
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "seed": RANDOM_SEED,
    }

    # ---- persist artifacts ----------------------------------------------
    print("[6/6] Saving artifacts ...")
    model.get_booster().save_model(str(ARTIFACT_DIR / "xgb_model.ubj"))
    joblib.dump(iso, ARTIFACT_DIR / "iso_model.joblib")
    joblib.dump({"iso_calib": iso_calib,
                 "platt": {"coef": float(platt.coef_[0][0]), "intercept": float(platt.intercept_[0])},
                 "kind": "platt+iso-unit"},
                ARTIFACT_DIR / "calibrator.joblib")
    (ARTIFACT_DIR / "metrics.json").write_text(json.dumps(metrics, indent=2))
    (ARTIFACT_DIR / "feature_schema.json").write_text(json.dumps(
        [{"name": f, "label": FEATURE_LABELS[f]} for f in FEATURE_NAMES], indent=2))

    # world metadata for graph layer / blacklist / demo scenarios
    world = {
        "epoch_ts": epoch_ts(),
        "history_end_ts": max(t.ts for t in txs),
        "accounts": {v: {k: a[k] for k in ("kind", "created_ts", "role", "ring_id")
                         if k in a} for v, a in gen.world.accounts.items()},
        "rings": gen.world.rings,
        "blacklist_vpas": sorted(gen.world.blacklist_vpas),
        "blacklist_hashes": sorted(hash_vpa(v) for v in gen.world.blacklist_vpas),
        "devices": {d: {"first_ts": dv["first_ts"], "merchant": dv["merchant"]}
                    for d, dv in gen.world.devices.items()},
        "devices_by_owner": {owner: d for d, dv in gen.world.devices.items()
                             for owner in dv["owners"] if not dv["merchant"]},
    }
    (ARTIFACT_DIR / "world.json").write_text(json.dumps(world, indent=2))

    # engine snapshot at end of history (shifted to wall-clock at API boot)
    print("[*] Replaying full history into serving engine state ...")
    from .features import FeatureEngine
    eng = FeatureEngine(account_meta={
        v: {"created_ts": a["created_ts"]} for v, a in gen.world.accounts.items()})
    eng.set_blacklist(gen.world.blacklist_vpas)
    # rebuild node risk: confirmed blacklist collectors seeded at 0.9 (prior intelligence)
    for v in gen.world.blacklist_vpas:
        eng.set_node_risk(v, 0.9)
    for ev in txs:
        eng.record(ev.ts, ev.sender, ev.receiver, ev.amount, ev.device_id)
    joblib.dump(eng.export_state(), ARTIFACT_DIR / "engine_state.joblib")

    # Stratified sample of held-out rows -> seeds the live "past few hours"
    # stream at boot (computed by the real model => real risk/SHAP values).
    import random as _rnd
    _rng = _rnd.Random(RANDOM_SEED + 3)
    legit_rows = [m for m, yv in zip(meta_te, y_te) if yv == 0]
    fraud_rows = [m for m, yv in zip(meta_te, y_te) if yv == 1]
    # mostly-quiet recent traffic with a handful of notable flags, so the
    # live window reads like a real bank feed (not a 50/50 lab split)
    seed_rows = _rng.sample(legit_rows, min(34, len(legit_rows))) + \
                _rng.sample(fraud_rows, min(7, len(fraud_rows)))
    _rng.shuffle(seed_rows)
    joblib.dump({"rows": seed_rows}, ARTIFACT_DIR / "seed_tail.joblib")

    print("\n=== HELD-OUT METRICS (synthetic) ===")
    print(f"  precision {pr:.3f} | recall {rc:.3f} | FPR {fpr:.3f} | "
          f"AUC-ROC {auc_roc:.3f} | AUC-PR {auc_pr:.3f} | ECE {ece:.3f}")
    print(f"  BLOCK tier: precision {pr_b:.3f} | recall {rc_b:.3f}")
    print(f"  thresholds: step-up {step_thr:.3f} | block {block_thr:.3f}")
    print(f"  scoring latency: {eval_ms:.2f} ms/tx  |  total train time {time.time()-t_start:.1f}s")
    print("Artifacts ->", ARTIFACT_DIR)


if __name__ == "__main__":
    main()
