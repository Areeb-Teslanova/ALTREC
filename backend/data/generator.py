"""Synthetic UPI transaction generator with labelled fraud archetypes.

Patterns generated
------------------
  normal                P2P payments between established users
  velocity_burst        many small/medium transfers in minutes
  account_drain         (near) full-balance sweep after inflow
  mule_payment          payment into an injected mule ring (shared blacklist)
  ato                   account takeover: new device, off-hours, new payees
  dormant_activation    dormant account suddenly activates and transfers
  first_time_spike      large first-time payment to a brand-new payee
  authorised_fraud      user socially engineered into authorising (high beacon signals)
  mule_ring_inflow      structured inflows into mule collection accounts

Fully synthetic; no real user data. Deterministic for a given seed.
"""
from __future__ import annotations

import hashlib
import random
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from ..ml.features import FeatureEngine, FEATURE_NAMES

FIRST_NAMES = ["aarav", "vivaan", "aditya", "ananya", "diya", "ishaan", "kabir", "meera",
               "riya", "rohan", "saanvi", "tara", "ved", "zara", "arjun", "kiara", "neel",
               "mira", "dev", "nisha", "rahul", "priya", "suresh", "anjali", "vikram",
               "pooja", "amit", "sneha", "karan", "divya", "manish", "rekha", "sahil"]
LAST_NAMES = ["sharma", "verma", "singh", "gupta", "patel", "iyer", "nair", "reddy",
              "desai", "joshi", "chauhan", "rathore", "kapoor", "malhotra", "bose", "menon"]
BANKS = ["okhdfcbank", "okaxis", "oksbi", "okicici", "ybl", "paytm", "ibl", "airtel",
         "axl", "jupiteraxis", "fam"]

LEGIT_BENEFICIARIES = ["zomato", "swiggy", "irctc", "jiorecharge", "bharatpetroleum",
                       "apollopharmacy", "bigbasket", "lic", "bsnl", "dthrecharge",
                       "blinkit", "uber", "ola", "cafe", "bookstore", "gym", "tuition",
                       "society", "electricity", "waterboard", "mediplus", "stationery",
                       "cabs", "dairy", "greengrocer", "pharmacy"]
MERCHANTS = ["grocery", "petrol", "cafe", "recharge", "subscription"]

FRAUD_KINDS = ["velocity_burst", "account_drain", "mule_payment", "ato",
               "dormant_activation", "first_time_spike", "authorised_fraud",
               "mule_ring_inflow"]

FRAUD_PREVALENCE = {
    "velocity_burst": 0.30,
    "account_drain": 0.14,
    "mule_payment": 0.18,
    "ato": 0.12,
    "dormant_activation": 0.08,
    "first_time_spike": 0.06,
    "authorised_fraud": 0.06,
    "mule_ring_inflow": 0.06,
}


def hash_vpa(vpa: str, salt: str = "altrec-sphinx-2026") -> str:
    return hashlib.sha256(f"{salt}:{vpa.strip().lower()}".encode()).hexdigest()


@dataclass
class Tx:
    ts: float
    sender: str
    receiver: str
    amount: float
    device_id: str
    label: int
    kind: str
    beacon: float = 0.0

    def to_row(self) -> dict[str, Any]:
        return dict(ts=self.ts, sender=self.sender, receiver=self.receiver,
                    amount=self.amount, device_id=self.device_id,
                    label=self.label, kind=self.kind, beacon=self.beacon)


@dataclass
class World:
    accounts: dict[str, dict[str, Any]]
    devices: dict[str, dict[str, Any]]           # device_id -> {owners:set, first_ts, merchant}
    rings: list[dict[str, Any]]
    blacklist_vpas: set[str] = field(default_factory=set)


class SyntheticGenerator:
    def __init__(self, seed: int = 2026, days: int = 21, epoch_ts: float = 0.0):
        self.rng = random.Random(seed)
        self.nprng = np.random.default_rng(seed)
        self.days = days
        self.start = epoch_ts
        self.end = epoch_ts + days * 86400
        self.world = self._build_world()
        self.events: list[Tx] = []
        self._tx_counter = 0

    # ------------------------------------------------------------------
    def _build_world(self) -> World:
        r = self.rng
        accounts: dict[str, dict[str, Any]] = {}
        devices: dict[str, dict[str, Any]] = {}
        rings: list[dict[str, Any]] = []

        def new_vpa(used: set[str]) -> str:
            while True:
                name = f"{r.choice(FIRST_NAMES)}{r.randint(1, 99)}"
                vpa = f"{name}@{r.choice(BANKS)}"
                if vpa not in used:
                    used.add(vpa)
                    return vpa

        used: set[str] = set()
        # 240 regular users
        for i in range(240):
            vpa = new_vpa(used)
            created = self.start - r.uniform(60, 900) * 86400
            accounts[vpa] = {
                "kind": "user",
                "created_ts": created,
                "balance": r.uniform(8000, 260000),
                "activity": r.uniform(0.2, 1.0),
                "dormant": r.random() < 0.10,
                "fraud_kind": None,
            }
            dev = f"dev_{vpa.split('@')[0]}_{r.randint(100, 999)}"
            devices[dev] = {"owners": {vpa}, "first_ts": created + r.uniform(0, 30) * 86400,
                            "merchant": False}
            accounts[vpa]["device"] = dev
        # merchants / billers (non-suspicious sinks)
        for m in LEGIT_BENEFICIARIES[:18]:
            vpa = f"{m}@{r.choice(['ybl', 'okaxis', 'paytm', 'ibl'])}"
            if vpa in used:
                continue
            used.add(vpa)
            accounts[vpa] = {"kind": "merchant", "created_ts": self.start - 1200 * 86400,
                             "balance": 0, "activity": 1.0, "dormant": False,
                             "fraud_kind": None, "device": f"dev_merchant_{m[:6]}"}
            devices[accounts[vpa]["device"]] = {"owners": {vpa}, "first_ts": self.start - 1200 * 86400,
                                                "merchant": True}

        # ---- 4 injected mule rings (~14 nodes each): 8 mules + 4 collection
        # accounts + 2 cash-out merchants, each receiving a structured ring ----
        ring_rng = np.random.default_rng(7)
        for ring_id in range(1, 5):
            vpas = [new_vpa(used) for _ in range(14)]
            collectors = vpas[:3]
            mules = vpas[3:11]
            cashout = vpas[11:14]
            first_ts = self.start + ring_rng.uniform(1, max(1.2, self.days - 6)) * 86400
            for v in vpas:
                accounts[v] = {
                    "kind": "mule",
                    "created_ts": first_ts - float(ring_rng.uniform(12, 90)) * 86400,
                    "balance": float(ring_rng.uniform(500, 60000)),
                    "activity": 0.35,
                    "dormant": bool(ring_rng.random() < 0.18),
                    "fraud_kind": "mule_ring",
                    "ring_id": ring_id,
                    "role": "collector" if v in collectors else ("cashout" if v in cashout else "mule"),
                    "device": None,
                }
                # many mules share a device fingerprint (farm) -> device anomaly
                if ring_rng.random() < 0.35:
                    accounts[v]["device"] = f"dev_farm_{ring_id}"
                else:
                    accounts[v]["device"] = f"dev_{v.split('@')[0]}_{ring_rng.integers(100, 999)}"
                d = accounts[v]["device"]
                devices.setdefault(d, {"owners": set(), "first_ts": first_ts,
                                       "merchant": False})["owners"].add(v)
            rings.append({
                "ring_id": ring_id,
                "label": f"Mule Ring Cluster #{ring_id:02d}-GAMMA",
                "collectors": collectors,
                "mules": mules,
                "cashout": cashout,
                "all": vpas,
                "first_ts": first_ts,
            })

        blacklist = set()
        for ring in rings:
            blacklist.update(ring["collectors"][:2])

        # pick fraud-prone users per archetype
        user_vpas = [v for v, a in accounts.items() if a["kind"] == "user"]

        def assign(kind: str, count: int) -> list[str]:
            chosen = self.rng.sample(user_vpas, min(count, len(user_vpas)))
            for c in chosen:
                accounts[c]["fraud_kind"] = kind
            return chosen

        victims = {
            "velocity_burst": assign("velocity_burst", 26),
            "account_drain": assign("account_drain", 14),
            "ato": assign("ato", 12),
            "dormant_activation": assign("dormant_activation", 8),
            "first_time_spike": assign("first_time_spike", 10),
            "authorised_fraud": assign("authorised_fraud", 8),
        }
        # mule senders: people who pay into mule rings (some unwitting, some colluding)
        mule_payers = self.rng.sample(user_vpas, 40)
        self._victims = victims
        self._mule_payers = mule_payers
        self._user_vpas = user_vpas
        return World(accounts=accounts, devices=devices, rings=rings, blacklist_vpas=blacklist)

    # ------------------------------------------------------------------
    def _device_for(self, vpa: str, force_new: bool = False) -> str:
        acc = self.world.accounts[vpa]
        if force_new:
            d = f"dev_new_{vpa.split('@')[0]}_{self.rng.randint(1000, 9999)}"
            self.world.devices.setdefault(d, {"owners": set(), "first_ts": None,
                                              "merchant": False})["owners"].add(vpa)
            return d
        return acc.get("device") or f"dev_{vpa.split('@')[0]}_000"

    def _emit(self, ts, sender, receiver, amount, kind, label, device=None, beacon=0.0):
        device = device or self._device_for(sender)
        self.events.append(Tx(ts=ts, sender=sender, receiver=receiver,
                              amount=round(amount, 2), device_id=device,
                              label=label, kind=kind, beacon=beacon))

    # ------------------------------------------------------------------
    def generate(self) -> list[Tx]:
        r = self.rng
        user_vpas = [v for v in self._user_vpas]
        merchants = [v for v, a in self.world.accounts.items() if a["kind"] == "merchant"]
        num_users = len(user_vpas)
        day = 86400.0

        # --- base organic activity -------------------------------------
        for d in range(self.days):
            day_start = self.start + d * day
            for vpa in user_vpas:
                acc = self.world.accounts[vpa]
                if acc["fraud_kind"] in FRAUD_KINDS:
                    continue
                if acc["dormant"] and r.random() < 0.97:
                    continue
                n = int(np.clip(self.nprng.poisson(2.9 * acc["activity"]), 0, 9))
                for _ in range(n):
                    hour = float(np.clip(self.nprng.normal(14, 4), 7.5, 22.5))
                    ts = day_start + hour * 3600 + r.uniform(0, 3500)
                    if r.random() < 0.30:
                        to = r.choice(merchants)
                        amt = float(np.clip(self.nprng.lognormal(6.9, 0.8), 60, 9000))
                    else:
                        friend = r.choice(user_vpas)
                        if friend == vpa:
                            continue
                        to = friend
                        amt = float(np.clip(self.nprng.lognormal(7.2, 1.0), 50, 18000))
                    self._emit(ts, vpa, to, amt, "normal", 0)

        # --- legit users paying mule rings occasionally (train signal) --
        for vpa in self._mule_payers:
            for _ in range(r.randint(1, 3)):
                ring = r.choice(self.world.rings)
                if r.random() < 0.6:
                    to = r.choice(ring["collectors"])
                else:
                    to = r.choice(ring["mules"])
                ts = self.start + r.uniform(0, self.days) * day
                amt = float(np.clip(self.nprng.lognormal(9.6, 0.8), 2400, 95000))
                self._emit(ts, vpa, to, amt, "mule_payment", 1)

        # --- ring internal cash-out structure (organic-looking but risky) --
        for ring in self.world.rings:
            for _ in range(r.randint(30, 52)):
                mule = r.choice(ring["mules"])
                coll = r.choice(ring["collectors"])
                ts = ring["first_ts"] + r.uniform(0, 2.2 * day)
                amt = float(np.clip(self.nprng.lognormal(9.2, 0.7), 1500, 90000))
                self._emit(ts, mule, coll, amt, "mule_payment", 1)
            for _ in range(r.randint(14, 24)):
                coll = r.choice(ring["collectors"])
                cash = r.choice(ring["cashout"])
                ts = ring["first_ts"] + r.uniform(0.2, 3.0) * day
                amt = float(np.clip(self.nprng.lognormal(9.8, 0.5), 4000, 150000))
                self._emit(ts, coll, cash, amt, "mule_payment", 1)

        # --- per-archetype fraud episodes ---------------------------------
        roles = ["collector", "mule", "cashout"]

        def ring_target() -> str:
            ring = r.choice(self.world.rings)
            return r.choice(ring["collectors"] if r.random() < 0.6 else ring["mules"])

        # velocity bursts: fire into a mule collector or a fresh payee
        for vpa in self._victims["velocity_burst"]:
            t0 = self.start + r.uniform(1, self.days - 1) * day + r.uniform(8, 20) * 3600
            amount = float(np.clip(self.nprng.lognormal(8.4, 0.6), 800, 25000))
            for i in range(r.randint(6, 10)):
                to = ring_target() if r.random() < 0.6 else r.choice(user_vpas)
                ts = t0 + i * r.uniform(25, 160)
                self._emit(ts, vpa, to, amount * r.uniform(0.7, 1.3), "velocity_burst", 1)

        # account drain: inflow then sweep everything out to a mule
        for vpa in self._victims["account_drain"]:
            t0 = self.start + r.uniform(1, self.days - 0.5) * day
            balance = self.world.accounts[vpa]["balance"]
            inflow = balance * r.uniform(0.4, 0.9)
            self._emit(t0, r.choice(user_vpas), vpa, inflow, "normal", 0)
            ts = t0 + r.uniform(120, 1500)
            self._emit(ts, vpa, ring_target(), balance * r.uniform(0.85, 0.99), "account_drain", 1)

        # account takeover: burst from a NEW device at odd hours, then hard block...
        # (the SIMULATED bank may block some, but the generator keeps them as fraud)
        for vpa in self._victims["ato"]:
            t0 = self.start + r.uniform(1, self.days - 0.5) * day
            t0 = t0 - (t0 % day) + r.uniform(1.0, 5.0) * 3600  # 01:00-05:00 IST
            new_dev = self._device_for(vpa, force_new=True)
            n = r.randint(2, 4)
            for i in range(n):
                to = ring_target() if r.random() < 0.7 else r.choice(user_vpas)
                ts = t0 + i * r.uniform(40, 400)
                amt = float(np.clip(self.nprng.lognormal(9.4, 0.7), 3000, 120000))
                self._emit(ts, vpa, to, amt, "ato", 1, device=new_dev, beacon=0.9)
            # a couple of normal-sized probes first
            for i in range(r.randint(1, 2)):
                ts = t0 - r.uniform(300, 1200)
                amt = float(np.clip(self.nprng.lognormal(6.5, 0.4), 40, 900))
                self._emit(ts, vpa, ring_target(), amt, "ato", 1, device=new_dev, beacon=0.8)

        # dormant activation: inactive account suddenly moves big money
        for vpa in self._victims["dormant_activation"]:
            acc = self.world.accounts[vpa]
            acc["dormant"] = True
            t0 = self.start + r.uniform(1.5, self.days - 0.5) * day
            for i in range(r.randint(3, 5)):
                to = ring_target() if r.random() < 0.7 else r.choice(user_vpas)
                ts = t0 + i * r.uniform(600, 2400)
                amt = float(np.clip(self.nprng.lognormal(9.3, 0.6), 2500, 110000))
                self._emit(ts, vpa, to, amt, "dormant_activation", 1)

        # first-time payee spike: huge payment to brand-new account
        for vpa in self._victims["first_time_spike"]:
            t0 = self.start + r.uniform(1, self.days - 0.5) * day
            new_payee = f"{r.choice(FIRST_NAMES)}{r.randint(100, 999)}@{r.choice(BANKS)}"
            if new_payee not in self.world.accounts:
                self.world.accounts[new_payee] = {
                    "kind": "user", "created_ts": t0 - r.uniform(1, 5) * 86400,
                    "balance": 0, "activity": 0.2, "dormant": False,
                    "fraud_kind": None, "device": f"dev_{new_payee.split('@')[0]}_777",
                }
            amt = float(np.clip(self.nprng.lognormal(10.4, 0.5), 12000, 300000))
            self._emit(t0, vpa, new_payee if r.random() < 0.5 else ring_target(),
                       amt, "first_time_spike", 1)

        # authorised fraud: victim authorises large transfers to a "support" account
        for vpa in self._victims["authorised_fraud"]:
            t0 = self.start + r.uniform(1, self.days - 0.5) * day
            attacker = ring_target()
            for i in range(r.randint(2, 3)):
                ts = t0 + i * r.uniform(900, 5400)
                amt = float(np.clip(self.nprng.lognormal(9.9, 0.6), 5000, 180000))
                self._emit(ts, vpa, attacker, amt, "authorised_fraud", 1,
                           beacon=0.85 if i == 0 else 0.55)

        # mule ring structured inflow: many strangers pay collectors in small batches
        for ring in self.world.rings:
            for _ in range(r.randint(20, 30)):
                payer = r.choice(user_vpas)
                to = r.choice(ring["collectors"])
                ts = ring["first_ts"] + r.uniform(0, 2.0 * day)
                amt = float(np.clip(self.nprng.lognormal(8.9, 0.5), 900, 42000))
                self._emit(ts, payer, to, amt, "mule_ring_inflow", 1)

        # --- single-device farm burst across mule accounts -----------------
        for ring in self.world.rings:
            farm = f"dev_farm_{ring['ring_id']}"
            mules_by_farm = [v for v in ring["all"] if self.world.accounts[v].get("device") == farm]
            if len(mules_by_farm) >= 2:
                t0 = ring["first_ts"] + r.uniform(0, 1.5 * day)
                for i in range(r.randint(4, 6)):
                    sender = r.choice(mules_by_farm)
                    ts = t0 + i * r.uniform(60, 400)
                    self._emit(ts, sender, r.choice(ring["cashout"]),
                               float(np.clip(self.nprng.lognormal(9.0, 0.4), 1200, 40000)),
                               "mule_ring_inflow", 1, device=farm)

        self.events.sort(key=lambda e: e.ts)
        return self.events

    # ------------------------------------------------------------------
    def build_dataset(self) -> tuple[np.ndarray, np.ndarray, list[dict[str, Any]], FeatureEngine]:
        """Replay events through the SAME feature engine used at serve time."""
        eng = FeatureEngine(account_meta={
            v: {"created_ts": a["created_ts"]} for v, a in self.world.accounts.items()
        })
        eng.set_blacklist(self.world.blacklist_vpas)
        X, y, meta = [], [], []
        for ev in self.events:
            feats = eng.compute(ev.ts, ev.sender, ev.receiver, ev.amount, ev.device_id, ev.beacon)
            X.append([feats[f] for f in FEATURE_NAMES])
            y.append(ev.label)
            meta.append(ev.to_row() | {"features": feats})
            eng.record(ev.ts, ev.sender, ev.receiver, ev.amount, ev.device_id)
        return np.asarray(X, dtype=np.float64), np.asarray(y, dtype=np.int64), meta, eng
