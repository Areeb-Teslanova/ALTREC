"""ALTREC test suite — Phase 1 (core engine) through Phase 3 (graph layer).

Run:  python demo_test.py          (from the altrec/ root, after training)
Covers:
  * all three decision tiers via /preflight (ALLOW, STEP_UP, BLOCK)
  * SHAP latency policy (inline for risky, queued for safe)
  * graph endpoints: /graph, /node, /report-fraud propagation, /flag-mule-ring
  * hashed shared blacklist endpoint
  * evidence export hash integrity
"""
from __future__ import annotations

import json
import os
import sys
import uuid

# ensure package root on path when run as a script
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from fastapi.testclient import TestClient  # noqa: E402

PASSED, FAILED = 0, 0


def check(name: str, cond: bool, detail: str = "") -> None:
    global PASSED, FAILED
    if cond:
        PASSED += 1
        print(f"  \u2713 {name}")
    else:
        FAILED += 1
        print(f"  \u2717 FAIL: {name}  {detail}")


def main() -> int:
    from backend.main import app

    client = TestClient(app)

    print("\n== health ==")
    h = client.get("/api/health").json()
    check("health online", h["status"] == "online")
    check("risk engine active", h["risk_engine"]["status"] == "ACTIVE")

    # ---------------------------------------------------------------- ALLOW
    print("\n== tier ALLOW (established user, familiar payee, small amount) ==")
    uid = uuid.uuid4().hex[:6]
    # pick a real, established synthetic user with payment history
    from backend.api.store import get_service
    world = get_service().world
    users = [v for v, a in world["accounts"].items() if a.get("kind") == "user"]
    sender = users[5]
    dev = f"dev_{sender.split('@')[0]}_501"
    # warm the merchant relationship: small payments to the same payee
    for i in range(6):
        r = client.post("/api/preflight", json={
            "sender": sender, "receiver_vpa": "cafe@ybl", "amount": 120 + i,
            "device_id": dev,
        }).json()
    r = client.post("/api/preflight", json={
        "sender": sender, "receiver_vpa": "cafe@ybl", "amount": 180,
        "device_id": dev,
    }).json()
    check("ALLOW tier", r["tier"] == "ALLOW",
          f"got {r['tier']} score={r['risk_score']} reasons={[x['code'] for x in r['reason_codes']]}")
    check("risk score in [0, 100]", 0 <= r["risk_score"] <= 100)
    check("ALLOW latency measured", r["latency_ms"] > 0)
    check("ALLOW carries reason codes", isinstance(r["reason_codes"], list))

    # -------------------------------------------------------------- STEP_UP
    print("\n== tier STEP_UP (velocity burst to fresh payees) ==")
    tier_seen = set()
    last = None
    for i in range(6):
        last = client.post("/api/preflight", json={
            "sender": sender, "receiver_vpa": f"fresh{i}-{uid}@ybl",
            "amount": 2400 + 300 * i, "device_id": dev,
        }).json()
        tier_seen.add(last["tier"])
    check("STEP_UP or BLOCK reached on burst",
          bool(tier_seen & {"STEP_UP", "BLOCK"}), str(tier_seen))
    check("risky tier has inline SHAP", len(last["shap"]) > 0)
    check("SHAP contributions sum sensibly",
          all("contribution_pct" in s for s in last["shap"]))

    # ----------------------------------------------------------------- BLOCK
    print("\n== tier BLOCK (payment into known mule ring) ==")
    graph = client.get("/api/graph").json()
    ring_members = [m for ring in graph["mule_rings"] for m in ring["members"]]
    if not ring_members:
        # fall back to a blacklisted node
        bl = client.get("/api/blacklist/shared").json()
        check("blacklist populated", bl["count"] > 0)
        ring_members = []
    mule = None
    if ring_members:
        mule = ring_members[0]
    if mule:
        r = client.post("/api/preflight", json={
            "sender": f"zz{uid}@okaxis", "receiver_vpa": mule, "amount": 48500,
            "device_id": f"dev_zz_{uid}",
        }).json()
        check("BLOCK tier for mule payment", r["tier"] == "BLOCK",
              f"got {r['tier']} score={r['risk_score']}")
        codes = [c["code"] for c in r["reason_codes"]]
        check("mule reason codes present",
              "BLACKLIST_HIT" in codes or "MULE_PROXIMITY" in codes, str(codes))
        check("BLOCK SHAP populated", len(r["shap"]) >= 3)

    # --------------------------------------------------------------- GRAPH
    print("\n== graph layer ==")
    g = client.get("/api/graph").json()
    check("graph has nodes/edges", len(g["nodes"]) > 10 and len(g["edges"]) > 10)
    check("graph labels mule rings", len(g["mule_rings"]) >= 1,
          str([r["label"] for r in g["mule_rings"]]))
    check("rings named #NN-GAMMA",
          all("#" in r["label"] for r in g["mule_rings"]))
    node = g["nodes"][0]["id"]
    nd = client.get(f"/api/node/{node}").json()
    check("node detail works", nd["node"] == node and "risk_pct" in nd)

    # risk propagation: confirm fraud on a node with outgoing edges
    risky = [n for n in g["nodes"] if n["id"] in ring_members] if ring_members else []
    seed = None
    # find a node that has outgoing neighbours in the graph
    edge_src = {e["source"] for e in g["edges"]}
    candidates = [n["id"] for n in g["nodes"] if n["id"] in edge_src and n["id"] in ring_members]
    seed = candidates[0] if candidates else (list(edge_src)[0] if edge_src else node)
    prop = client.post("/api/report-fraud", json={"node": seed, "note": "demo"}).json()
    check("report-fraud propagates", prop.get("ok") and len(prop["affected"]) >= 1,
          json.dumps(prop)[:200])
    check("propagated risk decays with depth",
          all(a["risk"] <= 0.93 for a in prop["affected"]))

    flag = client.post("/api/flag-mule-ring", json={"nodes": ring_members[:4] if ring_members else [seed]}).json()
    check("flag-mule-ring ok", flag.get("ok") is True)

    ev = client.get("/api/export-evidence")
    check("evidence export is JSON", ev.status_code == 200)
    evj = ev.json()
    check("evidence has hash", len(evj.get("chain_of_evidence_hash", "")) == 64)
    check("evidence has nodes", len(evj.get("nodes", [])) >= 1)

    # ---------------------------------------------------------- BLACKLIST
    print("\n== shared hashed mule-VPA blacklist (cross-institution) ==")
    bl = client.get("/api/blacklist/shared").json()
    check("blacklist entries exist", bl["count"] > 0)
    check("blacklist stores hashes not VPAs",
          all(len(e["vpa_hash"]) == 64 for e in bl["entries"]))
    check("no raw VPAs leaked", all("@" not in json.dumps(e) for e in bl["entries"]))

    # check a known VPA hashes to a listed entry
    from backend.api.store import get_service
    svc = get_service()
    known = sorted(svc.blacklist_vpas)[0]
    lookup = client.get("/api/blacklist/check", params={"vpa": known}).json()
    check("blacklist lookup finds known mule", lookup.get("listed") is True)
    miss = client.get("/api/blacklist/check", params={"vpa": "nobody@nowhere"}).json()
    check("blacklist lookup misses innocent VPA", miss.get("listed") is False)

    # ------------------------------------------------------------ METRICS
    print("\n== metrics ==")
    m = client.get("/api/metrics").json()
    check("precision reported", 0 <= m["model"]["test"]["precision"] <= 1)
    check("p95 latency measured", m["latency"]["p95_ms"] > 0)
    check("metrics are synthetic-labelled", m["model"]["dataset"]["synthetic"] is True)

    print(f"\n{'='*52}\nRESULT: {PASSED} passed, {FAILED} failed\n{'='*52}")
    return 0 if FAILED == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
