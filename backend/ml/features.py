"""Feature engineering for ALTREC.

The SAME engine is used offline (training data generation) and online (live
/preflight scoring). State is fed transactions in timestamp order; features are
computed from history *before* the current transaction is recorded. This keeps
train/serve behaviour consistent and avoids label leakage.
"""
from __future__ import annotations

import math
from collections import defaultdict, deque
from typing import Any

import networkx as nx

# ---------------------------------------------------------------------------
# Feature schema (order matters for the model)
# ---------------------------------------------------------------------------
FEATURE_NAMES: list[str] = [
    "amount",
    "amount_vs_median",
    "amount_vs_p95",
    "velocity_3m",
    "velocity_1h",
    "velocity_24h",
    "distinct_payees_24h",
    "payee_novelty",
    "new_payees_30m",
    "device_tx_3m",
    "device_accounts_24h",
    "new_device_flag",
    "hours_since_last_tx",
    "dormant_activation",
    "acct_age_days",
    "receiver_indegree",
    "receiver_distinct_senders_24h",
    "receiver_velocity_3m",
    "sender_out_degree",
    "sender_clustering",
    "receiver_clustering",
    "two_hop_flagged",
    "flagged_neighbor_risk",
    "blacklist_hit",
    "receiver_dormant",
    "night_flag",
    "round_amount",
    "client_risk_beacon",
    "sender_txn_count",
]

# Human-readable labels used in the UI / SHAP panel / reason codes
FEATURE_LABELS: dict[str, str] = {
    "amount": "Transaction amount",
    "amount_vs_median": "Amount deviation vs user baseline",
    "amount_vs_p95": "Amount deviation vs user p95",
    "velocity_3m": "Transaction velocity spike (3 min)",
    "velocity_1h": "Transaction velocity (1 hour)",
    "velocity_24h": "Transaction velocity (24 hours)",
    "distinct_payees_24h": "Distinct payees in 24 hours",
    "payee_novelty": "First-time payee",
    "new_payees_30m": "New payees in last 30 minutes",
    "device_tx_3m": "Device transaction burst (3 min)",
    "device_accounts_24h": "Device shared by multiple accounts",
    "new_device_flag": "Unrecognised device fingerprint",
    "hours_since_last_tx": "Time since last transaction",
    "dormant_activation": "Dormant account activation",
    "acct_age_days": "Account age",
    "receiver_indegree": "Payee inbound volume (network)",
    "receiver_distinct_senders_24h": "Payee fan-in from distinct senders",
    "receiver_velocity_3m": "Payee transaction velocity (3 min)",
    "sender_out_degree": "Sender network degree",
    "sender_clustering": "Sender network clustering coefficient",
    "receiver_clustering": "Payee network clustering coefficient",
    "two_hop_flagged": "Neighbourhood proximity to flagged mule nodes",
    "flagged_neighbor_risk": "Propagated risk from flagged neighbours",
    "blacklist_hit": "Matches shared mule-VPA blacklist",
    "receiver_dormant": "Payee dormant-account receiving pattern",
    "night_flag": "Off-hours transaction",
    "round_amount": "Suspiciously round amount",
    "client_risk_beacon": "Client behaviour beacon (screen-share / remote access)",
    "sender_txn_count": "Sender transaction maturity",
}

W3M = 3 * 60
W1H = 60 * 60
W24H = 24 * 3600
W30M = 30 * 60


def _median(vals: list[float]) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    n = len(s)
    return s[n // 2] if n % 2 else 0.5 * (s[n // 2 - 1] + s[n // 2])


def _p95(vals: list[float]) -> float:
    if not vals:
        return 0.0
    s = sorted(vals)
    idx = min(len(s) - 1, int(math.ceil(0.95 * len(s))) - 1)
    return s[max(idx, 0)]


class FeatureEngine:
    """Rolling per-user / per-device state + transaction graph."""

    def __init__(self, account_meta: dict[str, dict[str, Any]] | None = None):
        self.account_meta = account_meta or {}
        self.sender_hist: dict[str, deque] = defaultdict(deque)   # (ts, amount, receiver)
        self.device_hist: dict[str, deque] = defaultdict(deque)   # (ts, sender)
        self.receiver_hist: dict[str, deque] = defaultdict(deque) # (ts, sender, amount)
        self.payee_first_seen: dict[str, dict[str, float]] = defaultdict(dict)
        self.last_tx_ts: dict[str, float] = {}
        self.last_out_ts: dict[str, float] = {}
        self.amounts: dict[str, list[float]] = defaultdict(list)
        self.device_seen_by: dict[str, set] = defaultdict(set)
        self.blacklist_hashes: set[str] = set()
        self.blacklist_vpas: set[str] = set()
        self.graph = nx.DiGraph()  # sender -> receiver, weight = count
        self._risk: dict[str, float] = {}  # confirmed / propagated risk per node
        self.global_amount_median = 1500.0

    # -- graph helpers ------------------------------------------------------
    def _ensure_node(self, node: str) -> None:
        if node not in self.graph:
            self.graph.add_node(node)

    def _hops_to_flagged(self, node: str, max_depth: int = 2) -> int:
        """0 = flagged itself, 1/2 = hops away, 3 = beyond (i.e. no proximity)."""
        flagged = {n for n, r in self._risk.items() if r >= 0.5}
        if node in flagged:
            return 0
        ug = self.graph.to_undirected(as_view=True)
        if node not in ug:
            return 3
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
        return 3

    def _neighbor_risk(self, node: str, decay: float = 0.55) -> float:
        ug = self.graph.to_undirected(as_view=True)
        if node not in ug:
            return 0.0
        total = 0.0
        seen = {node}
        frontier = {node}
        for depth in range(1, 4):
            nxt = set()
            for n in frontier:
                for nb in ug.neighbors(n):
                    if nb not in seen:
                        nxt.add(nb)
            for nb in nxt:
                total += self._risk.get(nb, 0.0) * (decay ** depth)
            seen |= nxt
            frontier = nxt
        return total

    def _undirected_clustering(self, node: str) -> float:
        if node not in self.graph:
            return 0.0
        try:
            return float(nx.clustering(self.graph.to_undirected(as_view=True), node))
        except Exception:
            return 0.0

    # -- blacklist ----------------------------------------------------------
    def set_blacklist(self, vpas: set[str], hashes: set[str] | None = None) -> None:
        self.blacklist_vpas = vpas
        self.blacklist_hashes = hashes or set()

    # -- feature computation ------------------------------------------------
    def compute(self, ts: float, sender: str, receiver: str, amount: float, device_id: str,
                beacon: float = 0.0) -> dict[str, float]:
        sh = self.sender_hist[sender]
        while sh and sh[0][0] < ts - W24H:
            sh.popleft()
        dh = self.device_hist[device_id]
        while dh and dh[0][0] < ts - W24H:
            dh.popleft()
        rh = self.receiver_hist[receiver]
        while rh and rh[0][0] < ts - W24H:
            rh.popleft()

        vel3 = sum(1 for t, _, _ in sh if t >= ts - W3M)
        vel1h = sum(1 for t, _, _ in sh if t >= ts - W1H)
        vel24 = len(sh)

        payees_24h = len({r for t, _, r in sh if t >= ts - W24H})
        first_seen_map = self.payee_first_seen.get(sender, {})
        payee_novelty = 0.0 if receiver in first_seen_map else 1.0
        new_payees_30m = sum(1 for r, ft in first_seen_map.items() if ts - W30M <= ft <= ts)

        dev_tx_3m = sum(1 for t, _ in dh if t >= ts - W3M)
        dev_accounts = len({s for t, s in dh if t >= ts - W24H})
        new_device = 0.0 if sender in self.device_seen_by.get(device_id, set()) else 1.0

        last_ts = self.last_tx_ts.get(sender)
        gap_hours = (ts - last_ts) / 3600.0 if last_ts else 72.0

        amts = self.amounts.get(sender, [])
        med = _median(amts) if len(amts) >= 3 else self.global_amount_median
        p95 = _p95(amts) if len(amts) >= 5 else max(med * 2.5, 1.0)
        amt_vs_med = min(amount / max(med, 1.0), 30.0)
        amt_vs_p95 = min(amount / max(p95, 1.0), 30.0)

        dormant_activation = 1.0 if (gap_hours > 168 and (amt_vs_med > 2.0 or vel3 >= 3)) else 0.0

        meta = self.account_meta.get(sender, {})
        created = meta.get("created_ts")
        acct_age_days = (ts - created) / 86400.0 if created else 30.0

        receiver_indegree = float(self.graph.in_degree(receiver)) if receiver in self.graph else 0.0
        recv_senders_24h = len({s for _, s, _ in rh})
        recv_vel3 = sum(1 for t, _, _ in rh if t >= ts - W3M)
        sender_outdeg = float(self.graph.out_degree(sender)) if sender in self.graph else 0.0

        sender_clu = self._undirected_clustering(sender)
        receiver_clu = self._undirected_clustering(receiver)

        hops = self._hops_to_flagged(receiver)
        two_hop_flagged = 1.0 if hops <= 2 else 0.0
        neigh_risk = self._neighbor_risk(receiver) + 0.5 * self._neighbor_risk(sender)

        blacklist_hit = 1.0 if receiver in self.blacklist_vpas else 0.0

        last_out = self.last_out_ts.get(receiver)
        receiver_dormant = 1.0 if (last_out is None and receiver_indegree > 0) or (
            last_out is not None and (ts - last_out) > 14 * 86400) else 0.0

        hour = (ts % 86400) / 3600.0  # IST-naive epoch
        night = 1.0 if hour < 7 or hour > 22 else 0.0
        rnd = 1.0 if amount >= 5000 and amount % 5000 == 0 else 0.0

        return {
            "amount": float(amount),
            "amount_vs_median": amt_vs_med,
            "amount_vs_p95": amt_vs_p95,
            "velocity_3m": float(vel3),
            "velocity_1h": float(vel1h),
            "velocity_24h": float(vel24),
            "distinct_payees_24h": float(payees_24h),
            "payee_novelty": payee_novelty,
            "new_payees_30m": float(new_payees_30m),
            "device_tx_3m": float(dev_tx_3m),
            "device_accounts_24h": float(dev_accounts),
            "new_device_flag": new_device,
            "hours_since_last_tx": min(gap_hours, 720.0),
            "dormant_activation": dormant_activation,
            "acct_age_days": acct_age_days,
            "receiver_indegree": receiver_indegree,
            "receiver_distinct_senders_24h": float(recv_senders_24h),
            "receiver_velocity_3m": float(recv_vel3),
            "sender_out_degree": sender_outdeg,
            "sender_clustering": sender_clu,
            "receiver_clustering": receiver_clu,
            "two_hop_flagged": two_hop_flagged,
            "flagged_neighbor_risk": min(neigh_risk, 5.0),
            "blacklist_hit": blacklist_hit,
            "receiver_dormant": receiver_dormant,
            "night_flag": night,
            "round_amount": rnd,
            "client_risk_beacon": float(beacon),
            "sender_txn_count": float(len(amts)),
        }

    # -- state updates ------------------------------------------------------
    def record(self, ts: float, sender: str, receiver: str, amount: float, device_id: str) -> None:
        self.sender_hist[sender].append((ts, amount, receiver))
        self.device_hist[device_id].append((ts, sender))
        self.receiver_hist[receiver].append((ts, sender, amount))
        self.payee_first_seen[sender].setdefault(receiver, ts)
        self.last_tx_ts[sender] = ts
        self.last_out_ts[sender] = ts
        self.amounts[sender].append(amount)
        if len(self.amounts[sender]) > 400:
            self.amounts[sender] = self.amounts[sender][-400:]
        self.device_seen_by[device_id].add(sender)
        self._ensure_node(sender)
        self._ensure_node(receiver)
        if self.graph.has_edge(sender, receiver):
            self.graph[sender][receiver]["weight"] += 1
            self.graph[sender][receiver]["last_ts"] = ts
        else:
            self.graph.add_edge(sender, receiver, weight=1, first_ts=ts, last_ts=ts)
        # update global amount median sample
        if int(ts) % 97 == 0:
            self.global_amount_median = 1500.0

    def set_node_risk(self, node: str, risk: float) -> None:
        self._risk[node] = max(self._risk.get(node, 0.0), risk)

    def node_risk(self) -> dict[str, float]:
        return dict(self._risk)

    # -- serialization for live serving ------------------------------------
    def export_state(self) -> dict[str, Any]:
        return {
            "sender_hist": {k: list(v) for k, v in self.sender_hist.items()},
            "device_hist": {k: list(v) for k, v in self.device_hist.items()},
            "receiver_hist": {k: list(v) for k, v in self.receiver_hist.items()},
            "payee_first_seen": {k: dict(v) for k, v in self.payee_first_seen.items()},
            "last_tx_ts": self.last_tx_ts,
            "last_out_ts": self.last_out_ts,
            "amounts": {k: v[-120:] for k, v in self.amounts.items()},
            "device_seen_by": {k: sorted(v) for k, v in self.device_seen_by.items()},
            "edges": [(u, v, d.get("weight", 1), d.get("first_ts", 0), d.get("last_ts", 0))
                      for u, v, d in self.graph.edges(data=True)],
            "risk": self._risk,
            "account_meta": self.account_meta,
            "blacklist_vpas": sorted(self.blacklist_vpas),
        }

    @classmethod
    def import_state(cls, state: dict[str, Any]) -> "FeatureEngine":
        eng = cls(account_meta=state.get("account_meta", {}))
        for k, v in state["sender_hist"].items():
            eng.sender_hist[k] = deque(list(map(tuple, v)))
        for k, v in state["device_hist"].items():
            eng.device_hist[k] = deque(list(map(tuple, v)))
        for k, v in state["receiver_hist"].items():
            eng.receiver_hist[k] = deque(list(map(tuple, v)))
        for k, v in state["payee_first_seen"].items():
            eng.payee_first_seen[k] = dict(v)
        eng.last_tx_ts = dict(state["last_tx_ts"])
        eng.last_out_ts = dict(state["last_out_ts"])
        for k, v in state["amounts"].items():
            eng.amounts[k] = list(v)
        for k, v in state["device_seen_by"].items():
            eng.device_seen_by[k] = set(v)
        for u, v, w, f, l in state["edges"]:
            eng.graph.add_edge(u, v, weight=w, first_ts=f, last_ts=l)
        eng._risk = dict(state.get("risk", {}))
        return eng
