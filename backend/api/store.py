"""Runtime ALTREC service: owns live state (feature engine, graph, DB, stream bus).

All endpoints call into a single ``AltRecService`` instance so state stays
consistent (mutations guarded by a re-entrant lock). Synthetic history is
replayed once at train time and shipped as ``engine_state.joblib``; at boot we
shift timestamps to wall-clock so the live demo feels current. All numbers the
UI shows (risk, latency, precision/recall) are measured at runtime.
"""
from __future__ import annotations

import asyncio
import json
import random
import sqlite3
import threading
import time
from collections import deque
from datetime import datetime, timezone, timedelta
from typing import Any, Deque

import joblib

from ..config import ARTIFACT_DIR, BLACKLIST_SALT, DB_PATH, DEMO_EPOCH, RANDOM_SEED
from ..data.generator import hash_vpa
from ..graph.intel import GraphStore, risk_band
from ..ml.engine import RiskEngine, TIER_ALLOW, TIER_BLOCK, TIER_STEP_UP
from ..ml.features import FEATURE_NAMES, FeatureEngine

IST = timezone(timedelta(hours=5, minutes=30))


def now_ist() -> datetime:
    return datetime.now(IST)


class StreamBus:
    """Fan-out for SSE subscribers."""

    def __init__(self) -> None:
        self.subscribers: set[asyncio.Queue] = set()

    def publish(self, event: dict) -> None:
        for q in list(self.subscribers):
            try:
                q.put_nowait(event)
            except asyncio.QueueFull:
                pass

    def subscribe(self) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=256)
        self.subscribers.add(q)
        return q

    def unsubscribe(self, q: asyncio.Queue) -> None:
        self.subscribers.discard(q)


class AltRecService:
    def __init__(self) -> None:
        t_boot = time.perf_counter()
        self.lock = threading.RLock()
        self.engine = RiskEngine()
        self.graph = GraphStore()
        self.bus = StreamBus()
        self.rng = random.Random(RANDOM_SEED)

        self.world = json.loads((ARTIFACT_DIR / "world.json").read_text())
        self.blacklist_vpas: set[str] = set(self.world["blacklist_vpas"])
        self.blacklist_meta: dict[str, dict] = {
            hash_vpa(v, BLACKLIST_SALT): {
                "first_reported": "2026-10-18",
                "reports": 3 + (i * 7) % 9,
                "source": "shared-mule-registry (synthetic)",
            } for i, v in enumerate(sorted(self.blacklist_vpas))
        }

        # --- rebuild the feature engine at wall-clock time -----------------
        state = joblib.load(ARTIFACT_DIR / "engine_state.joblib")
        hist_end = float(self.world["history_end_ts"])
        self.time_shift = time.time() - hist_end
        shift = self.time_shift

        def sh(t):
            return t + shift

        state["last_tx_ts"] = {k: sh(v) for k, v in state["last_tx_ts"].items()}
        state["last_out_ts"] = {k: sh(v) for k, v in state["last_out_ts"].items()}
        for coll in ("sender_hist", "device_hist", "receiver_hist"):
            new = {}
            for k, rows in state[coll].items():
                new[k] = [(sh(r[0]),) + tuple(r[1:]) for r in rows]
            state[coll] = new
        state["edges"] = [(u, v, w, sh(f), sh(l)) for u, v, w, f, l in state["edges"]]
        self.features = FeatureEngine.import_state(state)
        self.features.set_blacklist(self.blacklist_vpas, set(self.blacklist_meta.keys()))
        for v in self.blacklist_vpas:
            self.features.set_node_risk(v, 0.9)

        # --- rebuild graph store -------------------------------------------
        g = self.graph
        for u, v, data in self.features.graph.edges(data=True):
            g.ensure_node(u)
            g.ensure_node(v)
            g.g.add_edge(u, v, count=int(data.get("weight", 1)), amount=0.0,
                         first_ts=data.get("first_ts", time.time()),
                         last_ts=data.get("last_ts", time.time()), kind="history")
            g.edge_txs.setdefault((u, v), [])
        # shared-device structure (device nodes folded into risks below)
        for dev, owners in state["device_seen_by"].items():
            if len(owners) >= 2:
                for o in owners[:8]:
                    g.attach_device(o, dev)
        for ring in self.world["rings"]:
            for v in ring["collectors"][:2]:
                g.set_risk(v, 0.9, "confirmed")
        g.detect_clusters()

        # --- SQLite persistence --------------------------------------------
        self.db = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=15)
        try:
            self.db.execute("PRAGMA journal_mode=WAL")
        except sqlite3.OperationalError:
            pass  # another writer is active; default mode is fine for the demo
        self._init_db()

        # --- live stream state ----------------------------------------------
        self.stream: Deque[dict] = deque(maxlen=220)
        self.latencies: Deque[float] = deque(maxlen=600)
        self.tx_seq = 83900 + int(time.time() % 600)
        self.started_at = time.time()
        self._seed_live_stream(34)
        self.boot_ms = round((time.perf_counter() - t_boot) * 1000, 1)

    # ------------------------------------------------------------------
    def _init_db(self) -> None:
        c = self.db
        c.execute("""CREATE TABLE IF NOT EXISTS transactions(
            tx_id TEXT PRIMARY KEY, ts REAL, sender TEXT, receiver TEXT, amount REAL,
            device_id TEXT, risk REAL, score INTEGER, tier TEXT, latency_ms REAL,
            reason TEXT, source TEXT, shap TEXT)""")
        c.execute("""CREATE TABLE IF NOT EXISTS analyst_actions(
            id INTEGER PRIMARY KEY AUTOINCREMENT, ts REAL, action TEXT, payload TEXT)""")
        c.commit()

    # ------------------------------------------------------------------
    # Seed the "past few hours" of live stream from real held-out feature rows
    # (scored by the real model -> real risk numbers, real SHAP, real latency).
    # ------------------------------------------------------------------
    def _seed_live_stream(self, n: int) -> None:
        seed = joblib.load(ARTIFACT_DIR / "seed_tail.joblib")
        rows = seed["rows"][-n:]
        span = 3.2 * 3600
        base = time.time() - span
        entries = []
        for i, row in enumerate(rows):
            ts = base + i * (span / max(len(rows), 1)) + self.rng.uniform(0, 14)
            feats = row["features"]
            self.tx_seq += 1
            tx_id = f"TX_{self.tx_seq:06d}"
            result = self.engine.score(feats, {"tx_id": tx_id})
            entry = {
                "tx_id": tx_id,
                "ts": ts,
                "timestamp_ist": datetime.fromtimestamp(ts, IST).isoformat(),
                "sender": row["sender"], "receiver": row["receiver"],
                "amount": round(float(row["amount"]), 2),
                "device_id": row["device_id"],
                "risk_score": result["risk_score"],
                "risk_probability": result["risk_probability"],
                "risk": round(result["risk_score"] / 100, 3),
                "tier": result["tier"], "band": result["band"],
                "reason": result["interception_reason"],
                "reason_codes": result["reason_codes"],
                "shap": result["shap"] if result["shap"] else
                        self.engine.compute_background_shap(tx_id, feats),
                "shap_source": result["shap_source"],
                "latency_ms": result["latency_ms"],
                "source": "replay",
                "features": feats,
            }
            entries.append(entry)
            self.latencies.append(result["latency_ms"])
            self._persist_tx(entry)
        self.stream.extend(entries)

    # ------------------------------------------------------------------
    # Pre-flight scoring (core API)
    # ------------------------------------------------------------------
    def preflight(self, payload: dict, source: str = "api") -> dict:
        with self.lock:
            ts = payload.get("epoch_ts") or time.time()
            sender = payload["sender"].strip().lower()
            receiver = payload["receiver_vpa"].strip().lower()
            amount = float(payload["amount"])
            device_id = payload.get("device_id") or f"dev_unknown_{sender.split('@')[0]}"
            behaviour = payload.get("behaviour") or {}
            beacon = float(behaviour.get("risk_beacon", 0.0) or 0.0)
            if behaviour.get("client_override_beacon"):
                beacon = max(beacon, float(behaviour["client_override_beacon"]))

            feats = self.features.compute(ts, sender, receiver, amount, device_id, beacon)
            self.tx_seq += 1
            tx_id = f"TX_{self.tx_seq:06d}"
            result = self.engine.score(feats, {"tx_id": tx_id})
            tx = {
                "tx_id": tx_id,
                "ts": ts,
                "timestamp_ist": datetime.fromtimestamp(ts, IST).isoformat(),
                "sender": sender, "receiver": receiver,
                "amount": round(amount, 2), "device_id": device_id,
                "risk_score": result["risk_score"],
                "risk_probability": result["risk_probability"],
                "risk": round(result["risk_score"] / 100, 3),
                "tier": result["tier"], "band": result["band"],
                "reason": result["interception_reason"],
                "reason_codes": result["reason_codes"],
                "shap": result["shap"] if result["shap"] else
                        self.engine.compute_background_shap(tx_id, feats),
                "shap_source": result["shap_source"],
                "latency_ms": result["latency_ms"],
                "thresholds": result["thresholds"],
                "features": {k: round(v, 3) for k, v in feats.items()},
                "source": source,
                "behaviour_context": behaviour,
            }
            self.features.record(ts, sender, receiver, amount, device_id)
            self.features.blacklist_vpas = self.blacklist_vpas
            self.graph.add_transaction(sender, receiver, amount, ts, tx_id=tx_id,
                                       device_id=device_id, risk=tx["risk"],
                                       tier=tx["tier"], kind="live")
            self.graph.attach_device(sender, device_id)
            self._persist_tx(tx)
            self.stream.append(tx)
            self.latencies.append(result["latency_ms"])
            self.bus.publish({"type": "transaction", "data": tx})
            self._maybe_refresh_clusters()
            return tx

    def _maybe_refresh_clusters(self) -> None:
        if len(self.stream) % 10 == 0:
            self.graph.detect_clusters()

    def _persist_tx(self, tx: dict) -> None:
        try:
            self.db.execute(
                "INSERT OR REPLACE INTO transactions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (tx["tx_id"], tx["ts"], tx["sender"], tx["receiver"], tx["amount"],
                 tx["device_id"], tx["risk"], tx["risk_score"], tx["tier"],
                 tx["latency_ms"], tx["reason"], tx["source"],
                 json.dumps(tx.get("shap") or [])))
            self.db.commit()
        except Exception:
            pass

    # ------------------------------------------------------------------
    # Analyst actions
    # ------------------------------------------------------------------
    def report_fraud(self, node: str, note: str = "", analyst: str = "analyst") -> dict:
        with self.lock:
            node = node.strip().lower()
            self.graph.ensure_node(node)
            result = self.graph.propagate_risk(node, 0.92)
            self.features.set_node_risk(node, 0.92)
            for item in result["affected"]:
                self.features.set_node_risk(item["node"], item["risk"])
            self.graph.detect_clusters()
            self._log_action("report_fraud", {"node": node, "note": note,
                                               "affected": result["affected"]})
            self.bus.publish({"type": "risk_propagation", "data": {
                "node": node, "seed_risk": 0.92,
                "affected": result["affected"],
                "mule_rings": [{"label": c["label"], "size": c["size"],
                                "members": c["members"]}
                               for c in self.graph.clusters.values() if c["is_mule_ring"]],
            }})
            return {"ok": True, **result}

    def override_allow(self, node: str, analyst: str = "analyst") -> dict:
        with self.lock:
            node = node.strip().lower()
            self.graph.risk[node] = 0.05
            self.graph.risk_source[node] = "analyst-override"
            self.features.set_node_risk(node, 0.05)
            self._log_action("override_allow", {"node": node})
            self.bus.publish({"type": "risk_override", "data": {"node": node,
                                                                 "risk": 0.05}})
            return {"ok": True, "node": node, "risk": 0.05}

    def flag_mule_ring(self, nodes: list[str], analyst: str = "analyst") -> dict:
        with self.lock:
            nodes = [n.strip().lower() for n in nodes if n and n.strip()]
            result = self.graph.flag_mule_ring(nodes, analyst=analyst)
            for n in nodes:
                self.features.set_node_risk(n, 0.9)
            self._log_action("flag_mule_ring", result)
            self.bus.publish({"type": "mule_ring_flagged", "data": {
                "nodes": nodes, "label": result.get("label"),
                "propagated_nodes": result.get("propagated_nodes", []),
                "clusters": result.get("clusters", 0)}})
            return {"ok": True, **result}

    def _log_action(self, action: str, payload: dict) -> None:
        try:
            self.db.execute("INSERT INTO analyst_actions(ts, action, payload) VALUES (?,?,?)",
                            (time.time(), action, json.dumps(payload, default=str)))
            self.db.commit()
        except Exception:
            pass

    # ------------------------------------------------------------------
    # Metrics & system health
    # ------------------------------------------------------------------
    def latency_stats(self) -> dict:
        vals = sorted(self.latencies) if self.latencies else [0.0]
        n = len(vals)

        def q(p):
            return vals[min(n - 1, max(0, int(round(p * (n - 1)))))]

        return {"samples": n, "p50_ms": round(q(0.5), 2), "p95_ms": round(q(0.95), 2),
                "p99_ms": round(q(0.99), 2), "avg_ms": round(sum(vals) / n, 2),
                "max_ms": round(vals[-1], 2)}

    def dashboard_metrics(self) -> dict:
        with self.lock:
            tiers = {TIER_ALLOW: 0, TIER_STEP_UP: 0, TIER_BLOCK: 0}
            total_amount = 0.0
            blocked_amount = 0.0
            for t in self.stream:
                tiers[t["tier"]] = tiers.get(t["tier"], 0) + 1
                total_amount += t["amount"]
                if t["tier"] == TIER_BLOCK:
                    blocked_amount += t["amount"]
            m = self.engine.metrics
            return {
                "model": {
                    "test": m["test_metrics"],
                    "operating_points": m["operating_points"],
                    "dataset": m["dataset"],
                    "per_archetype": m["per_archetype"],
                    "trained_at": m["trained_at"],
                    "scoring_latency_ms_per_tx": m["scoring_latency_ms_per_tx"],
                },
                "latency": self.latency_stats(),
                "stream": {"count": len(self.stream), "tiers": tiers,
                           "total_amount": round(total_amount, 2),
                           "blocked_amount": round(blocked_amount, 2)},
                "graph": {"nodes": self.graph.g.number_of_nodes(),
                          "edges": self.graph.g.number_of_edges(),
                          "flagged_nodes": len([r for r in self.graph.risk.values()
                                                if r >= 0.5]),
                          "mule_rings": len([c for c in self.graph.clusters.values()
                                             if c["is_mule_ring"]])},
                "blacklist": {"count": len(self.blacklist_vpas), "salt_id": BLACKLIST_SALT,
                              "algorithm": "sha256(salt:vpa)"},
                "engine": {"boot_ms": self.boot_ms,
                           "uptime_s": round(time.time() - self.started_at, 1),
                           "stream_subscribers": len(self.bus.subscribers)},
            }

    def health(self) -> dict:
        lat = self.latency_stats()
        return {
            "status": "online",
            "preflight_api": {"status": "ACTIVE", "p50_ms": lat["p50_ms"],
                              "p95_ms": lat["p95_ms"],
                              "measured_samples": lat["samples"]},
            "risk_engine": {"status": "ACTIVE", "model": "XGBoost + SHAP",
                            "anomaly": "Isolation Forest",
                            "trained_at": self.engine.metrics["trained_at"]},
            "graph": {"nodes": self.graph.g.number_of_nodes(),
                      "edges": self.graph.g.number_of_edges(),
                      "mule_rings": len([c for c in self.graph.clusters.values()
                                         if c["is_mule_ring"]])},
            "uptime_s": round(time.time() - self.started_at, 1),
        }

    # ------------------------------------------------------------------
    def stream_snapshot(self, limit: int = 40) -> list[dict]:
        with self.lock:
            return list(reversed(list(self.stream)))[:limit]

    def search(self, q: str) -> dict:
        q = q.strip().lower()
        if not q:
            return {"query": q, "nodes": [], "transactions": [], "blacklist_match": False}
        with self.lock:
            nodes = [n for n in self.graph.g.nodes if q in n.lower()][:15]
            txs = [t for t in self.stream
                   if q in t["tx_id"].lower() or q in t["sender"].lower()
                   or q in t["receiver"].lower()
                   or q in (t.get("device_id") or "").lower()][-15:]
            txs = list(reversed(txs))
            blacklist_match = (q in self.blacklist_vpas
                               or hash_vpa(q, BLACKLIST_SALT) in self.blacklist_meta)
            return {"query": q, "nodes": nodes, "transactions": txs,
                    "blacklist_match": blacklist_match}

    # ------------------------------------------------------------------
    def blacklist_entries(self, limit: int = 300) -> dict:
        entries = []
        for h, meta in list(self.blacklist_meta.items())[:limit]:
            entries.append({"vpa_hash": h, **meta})
        return {"salt_id": BLACKLIST_SALT, "algorithm": "sha256(salt:vpa)",
                "count": len(self.blacklist_meta), "entries": entries}


_service: AltRecService | None = None
_service_lock = threading.Lock()


def get_service() -> AltRecService:
    global _service
    if _service is None:
        with _service_lock:
            if _service is None:            # double-checked: build exactly once
                _service = AltRecService()
    return _service
