"""Graph intelligence layer: transaction network, mule-ring detection, risk propagation.

Design
------
* ``GraphStore`` holds the live NetworkX DiGraph. Money-flow edges are
  sender->receiver, with per-edge transaction lists so the UI can show amounts.
* Mule-ring detection = community detection on the undirected projection,
  then a suspicion score that blends propagation risk, neighbour risk,
  structural density (clustering coefficient), shared-device signals and
  collector fan-in. Clusters above the suspicion cut are labelled
  "Mule Ring Cluster #NN-GAMMA".
* ``report_fraud`` seeds confirmed risk on a node; ``propagate_risk`` walks
  outgoing money-flow edges (fraud money flows downstream) with a decay factor
  and a depth cap, and returns the affected nodes with the risk deltas so the
  dashboard can animate the spread.
"""
from __future__ import annotations

import hashlib
import json
import math
import time
from collections import Counter
from typing import Any

import networkx as nx

DECAY = 0.72
MAX_DEPTH = 3
PROPAGATION_FLOOR = 0.05


def risk_band(score_0_100: float) -> str:
    if score_0_100 >= 85:
        return "CRITICAL"
    if score_0_100 >= 60:
        return "HIGH"
    if score_0_100 >= 35:
        return "MEDIUM"
    return "LOW"


class GraphStore:
    def __init__(self) -> None:
        self.g = nx.DiGraph()
        self.risk: dict[str, float] = {}          # node -> confirmed/propagated risk 0..1
        self.risk_source: dict[str, str] = {}     # confirmed | propagated | model
        self.edge_txs: dict[tuple[str, str], list[dict]] = {}
        self.node_labels: dict[str, str] = {}
        self.clusters: dict[int, dict[str, Any]] = {}
        self._cluster_counter = 0
        self.flags: list[dict] = []               # analyst actions / audit log

    # ------------------------------------------------------------------
    # Construction
    # ------------------------------------------------------------------
    def add_transaction(self, sender: str, receiver: str, amount: float, ts: float,
                        tx_id: str | None = None, device_id: str | None = None,
                        risk: float | None = None, tier: str | None = None,
                        kind: str = "live") -> str:
        tx_id = tx_id or f"TX_{int(ts) % 100000:05d}_{len(self.edge_txs) % 997:03d}"
        self.ensure_node(sender, kind="account")
        self.ensure_node(receiver, kind="account")
        if sender not in self.g:
            self.g.add_node(sender)
        if receiver not in self.g:
            self.g.add_node(receiver)
        if self.g.has_edge(sender, receiver):
            d = self.g[sender][receiver]
            d["count"] += 1
            d["amount"] += amount
            d["last_ts"] = max(d["last_ts"], ts)
        else:
            self.g.add_edge(sender, receiver, count=1, amount=amount,
                            first_ts=ts, last_ts=ts)
        self.edge_txs.setdefault((sender, receiver), []).append({
            "tx_id": tx_id, "amount": amount, "ts": ts,
            "device_id": device_id, "risk": risk, "tier": tier, "kind": kind,
        })
        if len(self.edge_txs[(sender, receiver)]) > 200:
            self.edge_txs[(sender, receiver)] = self.edge_txs[(sender, receiver)][-200:]
        return tx_id

    def ensure_node(self, node: str, kind: str = "account") -> None:
        if node not in self.g:
            self.g.add_node(node, kind=kind)
        self.node_labels.setdefault(node, node)

    def attach_device(self, account: str, device_id: str) -> None:
        """Model devices as nodes with dashed 'used_device' edges."""
        dnode = f"dev:{device_id}"
        self.ensure_node(dnode, kind="device")
        self.node_labels[device_id] = device_id
        if not self.g.has_edge(account, dnode):
            self.g.add_edge(account, dnode, count=1, amount=0.0, first_ts=time.time(),
                            last_ts=time.time(), kind="uses_device", dashed=True)

    # ------------------------------------------------------------------
    # Risk
    # ------------------------------------------------------------------
    def set_risk(self, node: str, value: float, source: str) -> None:
        prev = self.risk.get(node, 0.0)
        self.risk[node] = max(prev, min(max(value, 0.0), 1.0))
        if self.risk[node] > prev:
            self.risk_source[node] = source

    def propagate_risk(self, seed: str, seed_risk: float = 0.92,
                       decay: float = DECAY, max_depth: int = MAX_DEPTH) -> dict:
        """Walk outgoing money-flow edges; downstream nodes inherit decayed risk."""
        self.set_risk(seed, seed_risk, "confirmed")
        order: list[dict] = []
        visited = {seed}
        frontier = [(seed, seed_risk, 0)]
        while frontier:
            node, risk, depth = frontier.pop(0)
            if depth >= max_depth:
                continue
            for nbr in list(self.g.successors(node)):
                if self.g[node][nbr].get("kind") == "uses_device":
                    continue
                if nbr in visited or nbr == seed:
                    continue
                child_risk = risk * decay
                if child_risk < PROPAGATION_FLOOR:
                    continue
                before = self.risk.get(nbr, 0.0)
                self.set_risk(nbr, child_risk, "propagated")
                delta = round(self.risk[nbr] - before, 4)
                order.append({"node": nbr, "risk": round(self.risk[nbr], 4),
                              "delta": delta, "depth": depth + 1})
                visited.add(nbr)
                frontier.append((nbr, child_risk, depth + 1))
        return {"seed": seed, "seed_risk": seed_risk,
                "affected": order, "count": len(order)}

    def decay_risk(self, half_life_hours: float = 72.0, now: float | None = None) -> int:
        """Gradually forget old propagated risk (confirmed risk persists)."""
        now = now or time.time()
        changed = 0
        for n, r in list(self.risk.items()):
            if self.risk_source.get(n) != "propagated":
                continue
            # fresh risk stays; old risk decays (prototype simplification)
            if r < 0.12:
                del self.risk[n]
                changed += 1
        return changed

    # ------------------------------------------------------------------
    # Cluster / mule-ring detection
    # ------------------------------------------------------------------
    def detect_clusters(self) -> dict[int, dict]:
        """Community detection + structural suspicion -> labelled mule rings.

        Money flows *through* a mule ring, so its nodes share neighbours
        (users who paid in, cash-out recipients) rather than forming a tight
        clique themselves. We therefore score communities on: flagged-node
        share, internal money-flow density, max fan-in and mean risk.
        """
        ug = self.g.to_undirected(as_view=True)
        money_nodes = [n for n in ug.nodes if not n.startswith("dev:")]
        sub = ug.subgraph(money_nodes).copy()
        if sub.number_of_nodes() == 0:
            return {}
        try:
            communities = list(nx.community.louvain_communities(sub, seed=7, resolution=2.4))
        except Exception:
            communities = list(nx.connected_components(sub))
        clusters: dict[int, dict] = {}
        for cid, comm in enumerate(communities):
            if len(comm) < 4:
                continue
            members = list(comm)
            scores = [self.risk.get(m, 0.0) for m in members]
            flagged = sum(1 for s in scores if s >= 0.5)
            member_set = set(members)
            internal = [(u, v) for u, v, d in self.g.edges(data=True)
                        if d.get("kind", "history") != "uses_device"
                        and u in member_set and v in member_set]
            n = len(members)
            density = min(len(internal) / (n * (n - 1) / 2), 1.0)
            fan_in = max((self.g.in_degree(m) for m in members), default=0)
            mean_risk = sum(scores) / len(scores)
            suspicion = (0.50 * min(flagged / 2.0, 1.0)
                         + 0.22 * min(density * 8, 1.0)
                         + 0.13 * min(max(fan_in - 20, 0) / 30.0, 1.0)
                         + 0.15 * min(mean_risk * 2.5, 1.0))
            clusters[cid] = {
                "cluster_id": cid,
                "members": members,
                "size": n,
                "suspicion": round(float(suspicion), 3),
                "flagged_count": flagged,
                "density": round(float(density), 3),
                "is_mule_ring": bool(flagged >= 2 and suspicion >= 0.34),
                "risk": round(float(min(suspicion, 1.0)), 3),
                "labeled": False,
            }
        # label rings in descending suspicion -> #01 is the most suspect
        rings = sorted([c for c in clusters.values() if c["is_mule_ring"]],
                       key=lambda c: -c["suspicion"])
        for idx, c in enumerate(rings):
            c["label"] = f"Mule Ring Cluster #{idx + 1:02d}-GAMMA"
            c["labeled"] = True
        for c in clusters.values():
            if not c["labeled"]:
                c["label"] = f"Community #{c['cluster_id'] + 1:02d}"
        self.clusters = clusters
        return clusters

    def cluster_map(self) -> dict[str, dict]:
        out = {}
        for c in self.clusters.values():
            for m in c["members"]:
                out[m] = {"cluster_id": c["cluster_id"], "label": c["label"],
                          "is_mule_ring": c["is_mule_ring"]}
        return out

    def flag_mule_ring(self, nodes: list[str], analyst: str = "analyst") -> dict:
        for n in nodes:
            self.set_risk(n, 0.9, "confirmed")
        ug = self.g.to_undirected(as_view=True)
        propagated: list[dict] = []
        visited = set(nodes)
        for seed in nodes:
            for nbr in self.g.successors(seed):
                if nbr in visited or nbr.startswith("dev:"):
                    continue
                visited.add(nbr)
                before = self.risk.get(nbr, 0.0)
                self.set_risk(nbr, 0.9 * DECAY, "propagated")
                propagated.append({"node": nbr, "risk": round(self.risk[nbr], 4),
                                   "delta": round(self.risk[nbr] - before, 4),
                                   "depth": 1})
        ring_label = None
        cmap = self.cluster_map()
        if nodes and nodes[0] in cmap:
            ring_label = cmap[nodes[0]]["label"]
        self.clusters = self.detect_clusters()
        event = {"action": "flag_mule_ring", "nodes": nodes, "analyst": analyst,
                 "ts": time.time(), "label": ring_label, "propagated": len(propagated)}
        self.flags.append(event)
        return {**event, "propagated_nodes": propagated,
                "clusters": len([c for c in self.clusters.values() if c["is_mule_ring"]])}

    # ------------------------------------------------------------------
    # Serialisation for the UI
    # ------------------------------------------------------------------
    def snapshot(self, include_devices: bool = True, max_edges: int = 650) -> dict:
        if not self.clusters:
            self.detect_clusters()
        cmap = self.cluster_map()
        # Keep the canvas readable but connected: always keep the highest-risk
        # edges, then a deterministic spread of the remaining edges so the
        # everyday payment mesh is visible behind the red clusters.
        risky_edges, other_edges = [], []
        for u, v, d in self.g.edges(data=True):
            if d.get("kind") == "uses_device":
                continue  # devices summarised in node attrs; keep canvas readable
            last = self.edge_txs.get((u, v), [])
            tx_risk = max([t.get("risk") or 0 for t in last] or [0])
            # an edge is "risky" when it touches a risky node (cluster structure),
            # not only when the last transaction itself scored high
            edge_risk = max(tx_risk, self.risk.get(u, 0.0) * 0.8, self.risk.get(v, 0.0) * 0.8)
            (risky_edges if edge_risk >= 0.35 else other_edges).append((u, v, d, edge_risk))
        risky_edges.sort(key=lambda e: (-e[3], -e[2].get("last_ts", 0)))
        other_edges.sort(key=lambda e: -e[2].get("last_ts", 0))
        budget = max(max_edges - len(risky_edges), max_edges // 3)
        # even stride keeps a spatially representative sample of history
        stride = max(len(other_edges) // max(budget, 1), 1)
        sampled = other_edges[::stride][:budget]
        edges = risky_edges[:max_edges] + sampled
        nodes = set()
        for u, v, _, _ in edges:
            nodes.add(u)
            nodes.add(v)
        for n, r in self.risk.items():
            if r >= 0.35:
                nodes.add(n)
        out_nodes = []
        for n in nodes:
            c = cmap.get(n, {})
            risk = self.risk.get(n, 0.0)
            last = []
            for e in edges:
                if e[0] == n or e[1] == n:
                    last.extend(self.edge_txs.get((e[0], e[1]), [])[-3:])
            total_amt = sum(t["amount"] for t in last)
            out_nodes.append({
                "id": n,
                "label": self.node_labels.get(n, n),
                "risk": round(risk, 3),
                "risk_source": self.risk_source.get(n),
                "cluster": c.get("cluster_id"),
                "cluster_label": c.get("label"),
                "is_mule_ring": c.get("is_mule_ring", False),
                "recent_amount": round(total_amt, 2),
                "tx_count": self.g.degree(n) if n in self.g else 0,
            })
        out_edges = [{
            "id": f"{u}->{v}",
            "source": u,
            "target": v,
            "count": d.get("count", 1),
            "amount": round(d.get("amount", 0.0), 2),
            "risk": round(r, 3),
            "last_ts": d.get("last_ts"),
        } for u, v, d, r in edges]
        ring_clusters = [{
            "cluster_id": c["cluster_id"], "label": c["label"], "size": c["size"],
            "suspicion": c["suspicion"], "members": c["members"],
            "risk": c["risk"],
        } for c in self.clusters.values() if c["is_mule_ring"]]
        all_clusters = [{
            "cluster_id": c["cluster_id"], "label": c["label"], "size": c["size"],
            "suspicion": c["suspicion"], "flagged_count": c["flagged_count"],
            "is_mule_ring": c["is_mule_ring"],
        } for c in self.clusters.values()]
        return {"nodes": out_nodes, "edges": out_edges,
                "mule_rings": ring_clusters, "clusters": all_clusters,
                "stats": {
                    "nodes": self.g.number_of_nodes(),
                    "edges": self.g.number_of_edges(),
                    "flagged_nodes": len([r for r in self.risk.values() if r >= 0.5]),
                    "mule_rings": len(ring_clusters),
                }}

    def node_detail(self, node: str) -> dict | None:
        if node not in self.g:
            return None
        cmap = self.cluster_map()
        c = cmap.get(node, {})
        ug = self.g.to_undirected(as_view=True)
        try:
            clu = nx.clustering(ug, node)
        except Exception:
            clu = 0.0
        incoming, outgoing = [], []
        for u, v, d in self.g.in_edges(node, data=True):
            last = self.edge_txs.get((u, v), [])
            incoming.append({"counterparty": u, "count": d.get("count", 0),
                             "amount": round(d.get("amount", 0.0), 2),
                             "risk": max([t.get("risk") or 0 for t in last] or [0]),
                             "last_ts": d.get("last_ts")})
        for u, v, d in self.g.out_edges(node, data=True):
            last = self.edge_txs.get((u, v), [])
            outgoing.append({"counterparty": v, "count": d.get("count", 0),
                             "amount": round(d.get("amount", 0.0), 2),
                             "risk": max([t.get("risk") or 0 for t in last] or [0]),
                             "last_ts": d.get("last_ts")})
        incoming.sort(key=lambda x: -x["amount"])
        outgoing.sort(key=lambda x: -x["amount"])
        recent = []
        for (u, v), txs in self.edge_txs.items():
            if u == node or v == node:
                for t in txs[-4:]:
                    recent.append({**t, "from": u, "to": v})
        recent.sort(key=lambda t: -t["ts"])
        risk = self.risk.get(node, 0.0)
        return {
            "node": node,
            "risk": round(risk, 3),
            "risk_pct": round(risk * 100),
            "band": risk_band(risk * 100),
            "risk_source": self.risk_source.get(node),
            "cluster": c.get("cluster_id"),
            "cluster_label": c.get("label"),
            "is_mule_ring": c.get("is_mule_ring", False),
            "clustering_coefficient": round(float(clu), 3),
            "degree": self.g.degree(node),
            "in_degree": self.g.in_degree(node),
            "out_degree": self.g.out_degree(node),
            "two_hop_flagged": _hops_to_flagged(self.g, self.risk, node),
            "incoming": incoming[:8],
            "outgoing": outgoing[:8],
            "recent_transactions": recent[:10],
        }

    def export_evidence(self, nodes: list[str] | None = None) -> dict:
        if not self.clusters:
            self.detect_clusters()
        cmap = self.cluster_map()
        target = nodes or [n for n, r in self.risk.items() if r >= 0.5]
        sub = self.g.subgraph(set(target) | {n for t in target for n in list(self.g.successors(t))[:20]})
        payload = {
            "case_id": f"ALTREC-CASE-{int(time.time())}",
            "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "issuer": "ALTREC Prototype (Team Gamma Zero, SphinX 2026)",
            "nodes": [{"id": n, "risk": round(self.risk.get(n, 0.0), 3),
                       "band": risk_band(self.risk.get(n, 0.0) * 100),
                       "cluster": cmap.get(n, {}).get("label")} for n in sub.nodes],
            "edges": [{"source": u, "target": v, "count": d.get("count", 0),
                       "amount": round(d.get("amount", 0.0), 2)}
                      for u, v, d in sub.edges(data=True)],
            "mule_rings": [{"label": c["label"], "size": c["size"],
                            "members": c["members"]} for c in self.clusters.values()
                           if c["is_mule_ring"]],
            "analyst_actions": self.flags[-20:],
            "chain_of_evidence_hash": "",
        }
        blob = json.dumps(payload, sort_keys=True, default=str).encode()
        payload["chain_of_evidence_hash"] = hashlib.sha256(blob).hexdigest()
        return payload

    def hashed_mule_blacklist(self, salt: str) -> dict:
        """Cross-institution answer: share only salted SHA-256 hashes of mule VPAs."""
        if not self.clusters:
            self.detect_clusters()
        mule_nodes = set()
        for c in self.clusters.values():
            if c["is_mule_ring"]:
                mule_nodes |= set(c["members"])
        mule_nodes |= {n for n, r in self.risk.items() if r >= 0.5}
        entries = []
        for n in sorted(mule_nodes):
            if n.startswith("dev:"):
                continue
            entries.append({
                "vpa_hash": hashlib.sha256(f"{salt}:{n.strip().lower()}".encode()).hexdigest(),
                "risk_band": risk_band(self.risk.get(n, 0.75) * 100),
                "reported_at": time.strftime("%Y-%m-%d", time.gmtime()),
                "source": "ALTREC-GraphIntelligence",
            })
        return {"salt_id": salt, "algorithm": "sha256(salt:vpa)",
                "count": len(entries), "entries": entries}


def _hops_to_flagged(g: nx.DiGraph, risk: dict[str, float], node: str, max_depth: int = 2) -> int:
    flagged = {n for n, r in risk.items() if r >= 0.5}
    if node in flagged:
        return 0
    ug = g.to_undirected(as_view=True)
    if node not in ug:
        return max_depth + 1
    seen = {node}
    frontier = {node}
    for depth in range(1, max_depth + 1):
        nxt = set()
        for n in frontier:
            for nb in ug.neighbors(n):
                if nb not in seen:
                    nxt.add(nb)
        if nxt & flagged:
            return depth
        seen |= nxt
        frontier = nxt
    return max_depth + 1
