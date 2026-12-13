"""ALTREC FastAPI application — all REST + SSE endpoints.

Endpoints
---------
GET  /api/health                 live status (measured latency)
POST /api/preflight              pre-PIN risk scoring + SHAP / reason codes
GET  /api/stream/recent          last N live-stream rows
GET  /api/stream                 SSE live feed (transaction / risk_propagation)
GET  /api/graph                  Cytoscape-ready graph (nodes, edges, mule rings)
GET  /api/node/{node}            node inspection payload
POST /api/report-fraud           confirm fraud, propagate downstream risk
POST /api/flag-mule-ring         flag a ring, seed risk on all members
POST /api/override-allow         analyst override (false-positive handling)
GET  /api/export-evidence        signed evidence bundle (SHA-256 chain)
GET  /api/metrics                precision / recall / FPR / p95 latency
GET  /api/metrics/per-archetype  recall per fraud archetype
GET  /api/blacklist/shared       shared *hashed* mule-VPA blacklist
GET  /api/blacklist/check?vpa=   membership check (hash comparison)
GET  /api/xai/global             global SHAP-style feature importance
GET  /api/xai/explain/{tx_id}    per-transaction explanation (incl. queued SHAP)
GET  /api/rules                  rule engine & policy configuration
GET  /api/logs                   API integration log (recent calls)
GET  /api/scenarios              demo scenario catalogue (real VPAs from world)
POST /api/simulate/{scenario}    fire a scenario through /preflight
"""
from __future__ import annotations

import asyncio
import json
import os
import time
from collections import deque
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .config import BLACKLIST_SALT, FRONTEND_DIST
from .api.store import get_service
from .data.generator import hash_vpa
from .ml.features import FEATURE_LABELS

app = FastAPI(title="ALTREC — UPI Fraud Interception & Graph Intelligence",
              version="1.2.0",
              description="Prototype on synthetic data. Team Gamma Zero · SphinX 2026.")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

_api_log: deque[dict] = deque(maxlen=120)


@app.on_event("startup")
def _warm_service() -> None:
    """Build feature engine + graph store once, before traffic arrives."""
    import threading
    threading.Thread(target=lambda: get_service(), daemon=True).start()


@app.middleware("http")
async def log_requests(request: Request, call_next):
    if request.url.path.startswith("/api/") and request.url.path != "/api/logs":
        t0 = time.perf_counter()
        response = await call_next(request)
        ms = (time.perf_counter() - t0) * 1000
        _api_log.append({
            "ts": time.strftime("%H:%M:%S"), "method": request.method,
            "path": str(request.url.path), "status": response.status_code,
            "duration_ms": round(ms, 2),
        })
        return response
    return await call_next(request)


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------
class BehaviourContext(BaseModel):
    risk_beacon: float = Field(0.0, ge=0.0, le=1.0,
                               description="client signal: remote access / screen share")
    app_version: str | None = None
    geo_hash: str | None = None
    device_trust: float | None = Field(None, ge=0.0, le=1.0)


class PreflightIn(BaseModel):
    sender: str = Field(..., min_length=3, examples=["mohan@ybl"])
    receiver_vpa: str = Field(..., min_length=3, examples=["ramesh@okicici"])
    amount: float = Field(..., gt=0, le=2_000_000)
    timestamp: str | None = None
    device_id: str | None = None
    behaviour: BehaviourContext = BehaviourContext()
    epoch_ts: float | None = Field(None, description="override clock (testing)")


class ReportFraudIn(BaseModel):
    node: str
    note: str = ""
    analyst: str = "analyst"


class FlagRingIn(BaseModel):
    nodes: list[str] = Field(..., min_length=1)
    analyst: str = "analyst"


class OverrideIn(BaseModel):
    node: str
    analyst: str = "analyst"


def svc():
    return get_service()


# ---------------------------------------------------------------------------
# Core
# ---------------------------------------------------------------------------
@app.get("/api/health")
def health() -> dict:
    return svc().health()


@app.post("/api/preflight")
def preflight(body: PreflightIn) -> dict:
    payload = body.model_dump()
    if body.timestamp and not body.epoch_ts:
        try:
            from datetime import datetime
            payload["epoch_ts"] = datetime.fromisoformat(body.timestamp).timestamp()
        except ValueError:
            raise HTTPException(422, "timestamp must be ISO-8601")
    return svc().preflight(payload, source="preflight-api")


@app.get("/api/stream/recent")
def stream_recent(limit: int = Query(40, ge=1, le=200)) -> list[dict]:
    return svc().stream_snapshot(limit)


@app.get("/api/stream")
async def stream_sse(request: Request) -> StreamingResponse:
    s = svc()
    queue = s.bus.subscribe()

    async def gen():
        try:
            yield "event: hello\ndata: " + json.dumps(
                {"type": "hello", "graph": s.health()["graph"]}) + "\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=20)
                    yield f"event: {event['type']}\ndata: {json.dumps(event['data'])}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            s.bus.unsubscribe(queue)

    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache",
                                      "X-Accel-Buffering": "no"})


# ---------------------------------------------------------------------------
# Graph
# ---------------------------------------------------------------------------
@app.get("/api/graph")
def graph(include_devices: bool = True) -> dict:
    s = svc()
    return s.graph.snapshot(include_devices=include_devices)


@app.get("/api/node/{node:path}")
def node_detail(node: str) -> dict:
    d = svc().graph.node_detail(node.strip().lower())
    if d is None:
        raise HTTPException(404, f"node {node} not in graph")
    return d


@app.post("/api/report-fraud")
def report_fraud(body: ReportFraudIn) -> dict:
    return svc().report_fraud(body.node, note=body.note, analyst=body.analyst)


@app.post("/api/flag-mule-ring")
def flag_mule_ring(body: FlagRingIn) -> dict:
    return svc().flag_mule_ring(body.nodes, analyst=body.analyst)


@app.post("/api/override-allow")
def override_allow(body: OverrideIn) -> dict:
    return svc().override_allow(body.node, analyst=body.analyst)


@app.get("/api/export-evidence")
def export_evidence(nodes: str | None = None) -> dict:
    target = [n for n in nodes.split(",") if n] if nodes else None
    return svc().graph.export_evidence(target)


# ---------------------------------------------------------------------------
# Metrics / XAI / blacklist
# ---------------------------------------------------------------------------
@app.get("/api/metrics")
def metrics() -> dict:
    return svc().dashboard_metrics()


@app.get("/api/metrics/per-archetype")
def per_archetype() -> dict:
    return svc().engine.metrics["per_archetype"]


@app.get("/api/xai/global")
def xai_global() -> list[dict]:
    return svc().engine.global_importance()[:18]


@app.get("/api/xai/explain/{tx_id}")
def xai_explain(tx_id: str) -> dict:
    s = svc()
    for t in s.stream:
        if t["tx_id"] == tx_id:
            return {"tx_id": tx_id, "risk_score": t["risk_score"], "tier": t["tier"],
                    "reason_codes": t.get("reason_codes", []),
                    "shap": t.get("shap", []), "shap_source": t.get("shap_source"),
                    "thresholds": {"step_up": s.engine.step_thr,
                                   "block": s.engine.block_thr}}
    raise HTTPException(404, f"transaction {tx_id} not in live window")


@app.get("/api/blacklist/shared")
def blacklist_shared(limit: int = 300) -> dict:
    return svc().blacklist_entries(limit)


@app.get("/api/blacklist/check")
def blacklist_check(vpa: str = Query(...)) -> dict:
    s = svc()
    h = hash_vpa(vpa.strip().lower(), BLACKLIST_SALT)
    return {"vpa_hash": h, "listed": h in s.blacklist_meta,
            "meta": s.blacklist_meta.get(h)}


# ---------------------------------------------------------------------------
# Rules / logs / search
# ---------------------------------------------------------------------------
@app.get("/api/rules")
def rules() -> dict:
    s = svc()
    return {
        "operating_points": {"step_up": s.engine.step_thr, "block": s.engine.block_thr,
                             "scale": "calibrated fraud probability"},
        "hard_rules": [
            {"code": "BLACKLIST_HIT", "description": "Receiver VPA hash on shared mule list",
             "action": "force BLOCK", "active": True},
            {"code": "BEHAVIOUR_BEACON", "description":
             "Remote-access beacon during payment (authorised-fraud mitigation)",
             "action": "force STEP_UP minimum", "active": True},
            {"code": "MULE_PROXIMITY", "description":
             "Receiver within 2 hops of a confirmed/flagged node", "action": "risk boost",
             "active": True},
            {"code": "VELOCITY_SPIKE", "description": "≥3 transfers in 3 minutes",
             "action": "risk boost", "active": True},
        ],
        "tiers": [
            {"tier": "ALLOW", "range": f"p < {s.engine.step_thr:.2f}", "action": "pass"},
            {"tier": "STEP_UP", "range": f"{s.engine.step_thr:.2f} ≤ p < {s.engine.block_thr:.2f}",
             "action": "challenge / PIN + liveness"},
            {"tier": "BLOCK", "range": f"p ≥ {s.engine.block_thr:.2f}",
             "action": "intercept & hold"},
        ],
        "policy_note": "Thresholds chosen on a held-out calibration slice with "
                       "FPR≤3% (step-up) and precision≥88% (block) targets.",
    }


@app.get("/api/logs")
def logs() -> list[dict]:
    return list(reversed(_api_log))


@app.get("/api/search")
def search(q: str = Query("")) -> dict:
    return svc().search(q)


# ---------------------------------------------------------------------------
# Scenario simulator (Phase 4 backend): real VPAs from the synthetic world
# ---------------------------------------------------------------------------
@app.get("/api/scenarios")
def scenarios() -> dict:
    s = svc()
    world = s.world
    ring = world["rings"][0]
    collector = ring["collectors"][0]
    mules = ring["mules"][:2]
    users = [v for v, a in world["accounts"].items() if a.get("kind") == "user"]

    def native_device(vpa: str) -> str:
        """The device the synthetic world registered for this user."""
        return world["devices_by_owner"].get(vpa) or f"dev_{vpa.split('@')[0]}_501"

    buyer = users[3]
    return {
        "normal": {
            "label": "Normal P2P payment",
            "sender": buyer, "receiver_vpa": "cafe@ybl", "amount": 240,
            "device_id": native_device(buyer),
            "behaviour": {},
            "expect": "ALLOW",
            "narration": "Established user, familiar payee, amount inside baseline.",
        },
        "burst": {
            "label": "Velocity burst to new payees",
            "sender": users[7], "receiver_vpa": "fresh-payee-001@ybl", "amount": 9900,
            "device_id": native_device(users[7]),
            "behaviour": {},
            "repeat": 5,
            "expect": "STEP_UP",
            "narration": "Five transfers in under three minutes to first-time payees.",
        },
        "mule": {
            "label": "Payment into mule ring",
            "sender": users[11], "receiver_vpa": collector, "amount": 48500,
            "device_id": native_device(users[11]),
            "behaviour": {},
            "expect": "BLOCK",
            "narration": "Receiver matches the shared mule-VPA blacklist & flagged cluster.",
        },
        "ato": {
            "label": "Account takeover",
            "sender": users[15], "receiver_vpa": mules[0], "amount": 65000,
            "device_id": f"dev_intruder_{abs(hash(users[15])) % 9999}",
            "behaviour": {"risk_beacon": 0.9},
            "expect": "BLOCK",
            "narration": "New device fingerprint, 03:00 burst, remote-access beacon.",
        },
        "authorised": {
            "label": "Authorised fraud (social engineering)",
            "sender": users[19], "receiver_vpa": ring["collectors"][1], "amount": 25000,
            "device_id": native_device(users[19]),
            "behaviour": {"risk_beacon": 0.85},
            "expect": "STEP_UP",
            "narration": "Victim authorises a transfer while screen-sharing with 'support'.",
        },
        "dormant": {
            "label": "Dormant account activation",
            "sender": users[23], "receiver_vpa": mules[1], "amount": 32000,
            "device_id": native_device(users[23]),
            "behaviour": {},
            "expect": "STEP_UP",
            "narration": "Account idle for months suddenly moves 32,000 to a new payee.",
        },
    }


@app.post("/api/simulate/{scenario}")
def simulate(scenario: str) -> dict:
    s = svc()
    cat = scenarios()
    if scenario not in cat:
        raise HTTPException(404, f"unknown scenario {scenario}")
    spec = cat[scenario]
    results = []
    repeat = int(spec.get("repeat", 1))
    for i in range(repeat):
        payload = {
            "sender": spec["sender"],
            "receiver_vpa": spec["receiver_vpa"] if repeat == 1 else
                            spec["receiver_vpa"].replace("001", f"{i+1:03d}"),
            "amount": spec["amount"] * (1 + i * 0.05),
            "device_id": spec["device_id"],
            "behaviour": spec.get("behaviour", {}),
        }
        results.append(s.preflight(payload, source=f"simulator:{scenario}"))
    return {"scenario": scenario, "label": spec["label"], "narration": spec["narration"],
            "results": results}


# ---------------------------------------------------------------------------
# Static frontend (production build)
# ---------------------------------------------------------------------------
if FRONTEND_DIST.exists():
    app.mount("/", StaticFiles(directory=str(FRONTEND_DIST), html=True), name="ui")
else:
    @app.get("/")
    def root() -> dict:
        return {"message": "ALTREC API up. Frontend not built — run the dev server "
                           "('npm run dev' in frontend/) or 'npm run build'.",
                "docs": "/docs"}
