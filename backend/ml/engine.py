"""Online risk engine: XGBoost + Isolation Forest + Platt calibration + SHAP.

Latency policy (from the build plan):
* EVERY request gets a score, tier, cheap rule-based reason codes and latency.
* SHAP is computed for the top features of STEP_UP / BLOCK cases inline
  (TreeExplainer.interventional on a single row costs ~1-3 ms).
* ALLOW cases get cheap rule codes only; SHAP is queued for background
  computation so the analyst UI still has explanations.
"""
from __future__ import annotations

import json
import time
from collections import OrderedDict
from typing import Any

import joblib
import numpy as np
import xgboost as xgb

from ..config import ARTIFACT_DIR, BLOCK_THRESHOLD, STEP_UP_THRESHOLD
from .features import FEATURE_LABELS, FEATURE_NAMES

TIER_ALLOW, TIER_STEP_UP, TIER_BLOCK = "ALLOW", "STEP_UP", "BLOCK"

# Cheap, auditable rule codes -> (reason text, features that trigger it)
RULE_TEMPLATES = {
    "VELOCITY_SPIKE": "Transaction velocity spike",
    "NEW_PAYEE_BURST": "Multiple first-time payees within 30 minutes",
    "FIRST_TIME_PAYEE": "First-time payee for this sender",
    "AMOUNT_ANOMALY": "Amount deviates sharply from sender baseline",
    "DEVICE_ANOMALY": "Device fingerprint anomaly / new device",
    "DORMANT_ACTIVATION": "Dormant account reactivated with unusual amount",
    "MULE_PROXIMITY": "Payee is in proximity to flagged mule cluster",
    "BLACKLIST_HIT": "Payee matches shared mule-VPA blacklist",
    "PAYEE_FANIN": "Payee receiving from many distinct senders",
    "BEHAVIOUR_BEACON": "Client beacon: remote-access / screen-share during payment",
    "NIGHT_TX": "Off-hours transaction",
    "ACCOUNT_AGE": "Recently created account",
}


def risk_band(score: float) -> str:
    if score >= 85:
        return "CRITICAL"
    if score >= 60:
        return "HIGH"
    if score >= 35:
        return "MEDIUM"
    return "LOW"


class RiskEngine:
    def __init__(self, artifact_dir=None):
        ad = artifact_dir or ARTIFACT_DIR
        self.booster = xgb.Booster()
        self.booster.load_model(str(ad / "xgb_model.ubj"))
        self.iso = joblib.load(ad / "iso_model.joblib")
        cal = joblib.load(ad / "calibrator.joblib")
        self.iso_calib = cal["iso_calib"]
        self.platt_coef = cal["platt"]["coef"]
        self.platt_intercept = cal["platt"]["intercept"]
        metrics = json.loads((ad / "metrics.json").read_text())
        self.metrics = metrics
        self.step_thr = float(metrics["operating_points"]["step_up_threshold"])
        self.block_thr = float(metrics["operating_points"]["block_threshold"])
        self.explainer = None
        self._shap_cache: OrderedDict[str, list] = OrderedDict()
        self.explain_backlog: list[str] = []

    # ------------------------------------------------------------------
    def _shap_explainer(self):
        if self.explainer is None:
            import shap
            self.explainer = shap.TreeExplainer(self.booster)
        return self.explainer

    def _raw(self, feats: dict[str, float]) -> float:
        row = np.array([[feats[f] for f in FEATURE_NAMES]], dtype=np.float64)
        dm = xgb.DMatrix(row, feature_names=FEATURE_NAMES)
        return float(self.booster.predict(dm)[0])

    def _iso_unit(self, feats: dict[str, float]) -> float:
        row = np.array([[feats[f] for f in FEATURE_NAMES]], dtype=np.float64)
        raw = float(self.iso.decision_function(row)[0])
        lo, hi = self.iso_calib["lo"], self.iso_calib["hi"]
        return float(np.clip((hi - raw) / max(hi - lo, 1e-9), 0.0, 1.0))

    def _calibrate(self, raw: float) -> float:
        p = min(max(raw, 1e-6), 1 - 1e-6)
        z = self.platt_coef * np.log(p / (1 - p)) + self.platt_intercept
        return float(1.0 / (1.0 + np.exp(-z)))

    # ------------------------------------------------------------------
    def cheap_rules(self, feats: dict[str, float], meta: dict[str, Any]) -> list[dict]:
        """Rule-based reason codes -- microseconds, used for every tier."""
        out: list[dict] = []

        def add(code: str, detail: str, weight: float):
            out.append({"code": code, "reason": RULE_TEMPLATES.get(code, code) + (
                f" — {detail}" if detail else ""), "weight": round(weight, 3)})

        if feats["velocity_3m"] >= 3:
            add("VELOCITY_SPIKE", f"{int(feats['velocity_3m'])} transfers in 3 min", 0.9)
        if feats["new_payees_30m"] >= 2:
            add("NEW_PAYEE_BURST", f"{int(feats['new_payees_30m'])} new payees in 30 min", 0.7)
        if feats["payee_novelty"] >= 1 and feats["amount_vs_median"] >= 2.5:
            add("FIRST_TIME_PAYEE", "first payment, above sender baseline", 0.6)
        if feats["amount_vs_median"] >= 4:
            add("AMOUNT_ANOMALY", f"{feats['amount_vs_median']:.1f}x sender median", 0.65)
        if feats["new_device_flag"] >= 1 or feats["device_accounts_24h"] >= 3:
            add("DEVICE_ANOMALY", "unrecognised device / device shared across accounts", 0.8)
        if feats["dormant_activation"] >= 1:
            add("DORMANT_ACTIVATION", "no activity for over a week", 0.8)
        if feats["two_hop_flagged"] >= 1 and feats["two_hop_flagged"] < 3:
            add("MULE_PROXIMITY",
                f"payee is {int(feats['two_hop_flagged'])} hop(s) from a flagged node", 0.85)
        if feats["blacklist_hit"] >= 1:
            add("BLACKLIST_HIT", "receiver on shared hashed mule list", 1.0)
        if feats["receiver_distinct_senders_24h"] >= 6:
            add("PAYEE_FANIN",
                f"{int(feats['receiver_distinct_senders_24h'])} distinct senders in 24 h", 0.6)
        if feats["client_risk_beacon"] >= 0.5:
            add("BEHAVIOUR_BEACON", "remote-access beacon active", 0.9)
        if feats["night_flag"] >= 1 and feats["velocity_3m"] >= 2:
            add("NIGHT_TX", "off-hours burst", 0.4)
        if feats["acct_age_days"] <= 7:
            add("ACCOUNT_AGE", f"{feats['acct_age_days']:.0f}-day-old account", 0.5)
        out.sort(key=lambda r: -r["weight"])
        return out[:6]

    # ------------------------------------------------------------------
    def score(self, feats: dict[str, float], meta: dict[str, Any],
              want_shap: bool | None = None) -> dict[str, Any]:
        t0 = time.perf_counter()
        raw = self._raw(feats)
        iso_unit = self._iso_unit(feats)
        p_cal = self._calibrate(raw)
        p = float(np.clip(0.85 * p_cal + 0.15 * iso_unit, 0.0, 1.0))
        tier = TIER_BLOCK if p >= self.block_thr else (
            TIER_STEP_UP if p >= self.step_thr else TIER_ALLOW)
        score = int(round(p * 100))
        rules = self.cheap_rules(feats, meta)

        if want_shap is None:
            want_shap = tier != TIER_ALLOW
        shap_contrib: list[dict] = []
        if want_shap:
            shap_contrib = self._shap(feats)
            latency = (time.perf_counter() - t0) * 1000
        else:
            latency = (time.perf_counter() - t0) * 1000
            # background: still make SHAP available to the analyst UI soon after
            self._enqueue_background_shap(meta.get("tx_id"), feats)

        reason_text = rules[0]["reason"] if rules else "Within normal behavioural envelope"
        return {
            "risk_score": score,
            "risk_probability": round(p, 4),
            "tier": tier,
            "band": risk_band(score),
            "thresholds": {"step_up": self.step_thr, "block": self.block_thr},
            "reason_codes": rules,
            "shap": shap_contrib,
            "shap_source": "inline" if shap_contrib else "queued-background",
            "interception_reason": reason_text,
            "latency_ms": round(latency, 2),
            "model": {"supervised": "XGBoost", "anomaly": "IsolationForest",
                      "calibration": "Platt"},
        }

    def _shap(self, feats: dict[str, float]) -> list[dict]:
        row = np.array([[feats[f] for f in FEATURE_NAMES]], dtype=np.float64)
        exp = self._shap_explainer()
        sv = exp.shap_values(row)
        sv = np.asarray(sv).reshape(-1)
        base = float(np.asarray(exp.expected_value).reshape(-1)[0])
        raw = base + float(sv.sum())
        # Convert to % contribution of this transaction's raw log-odds vs baseline
        contribs = []
        denom = max(abs(raw - base), 1e-6)
        for i, f in enumerate(FEATURE_NAMES):
            v = float(sv[i])
            if abs(v) < 1e-5:
                continue
            pct = 100.0 * v / denom if denom else 0.0
            contribs.append({
                "feature": f,
                "label": FEATURE_LABELS[f],
                "value": round(float(row[0][i]), 3),
                "shap": round(v, 4),
                "contribution_pct": round(pct, 1),
                "direction": "up" if v > 0 else "down",
            })
        contribs.sort(key=lambda c: -abs(c["shap"]))
        top = contribs[:8]
        # express as share of the top-8 evidence mass: readable and always ≤100%
        mass = sum(abs(c["shap"]) for c in top) or 1.0
        for c in top:
            c["contribution_pct"] = round(100.0 * abs(c["shap"]) / mass, 1)
        return top

    def _enqueue_background_shap(self, tx_id: str | None, feats: dict[str, float]) -> None:
        if not tx_id:
            return
        self.explain_backlog.append(tx_id)
        if len(self.explain_backlog) > 60:
            self.explain_backlog = self.explain_backlog[-60:]

    def compute_background_shap(self, tx_id: str, feats: dict[str, float]) -> list[dict]:
        if tx_id in self._shap_cache:
            return self._shap_cache[tx_id]
        out = self._shap(feats)
        self._shap_cache[tx_id] = out
        if len(self._shap_cache) > 400:
            self._shap_cache.popitem(last=False)
        return out

    def global_importance(self) -> list[dict]:
        """Gain-based global importance for the XAI diagnostics page."""
        score = self.booster.get_score(importance_type="gain")

        def resolve(key: str) -> str:
            # boosters saved without column names report f0..fN
            if key.startswith("f") and key[1:].isdigit():
                idx = int(key[1:])
                if 0 <= idx < len(FEATURE_NAMES):
                    return FEATURE_NAMES[idx]
            return key

        rows = [{"feature": resolve(f), "label": FEATURE_LABELS.get(resolve(f), resolve(f)),
                 "gain": round(g, 1)} for f, g in score.items()]
        rows.sort(key=lambda r: -r["gain"])
        total = sum(r["gain"] for r in rows) or 1
        for r in rows:
            r["share_pct"] = round(100 * r["gain"] / total, 1)
        return rows
