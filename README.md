# ALTREC — UPI Fraud Interception & Graph Intelligence

**Team Gamma Zero · SphinX 2026 (MNIT Jaipur) · Prototype on synthetic data**

ALTREC scores a UPI payment **before PIN authentication completes**, explains *why* it was
flagged (SHAP), and lets analysts trace money through mule-account networks on an interactive
graph. Everything is synthetic — no real user data. Numbers in the UI are honest held-out
measurements for this generator, **not production accuracy**.

![Overview](docs/screenshots/overview.png)

---

## Quick start — one command

```bash
# from the repo root (Python 3.11+, Node 18+)
python run.py            # dev mode: UI on :5173, API on :8000
# or
./run.sh                 # macOS / Linux
run.bat                  # Windows
```

`run.py` installs missing backend deps, trains models if `artifacts/` is empty (~20 s),
installs `node_modules` if needed, and starts both servers. Then open
**http://localhost:5173** (the Vite dev server proxies `/api` to the API).

Single-port mode (production build served by FastAPI):

```bash
python run.py --prod     # open http://localhost:8000
```

Retrain from scratch: `python run.py --train`.

Run the acceptance tests (all tiers + graph + blacklist endpoints):

```bash
python demo_test.py      # 30 checks, needs artifacts/ (auto-built by run.py --train)
```

API docs: `http://localhost:8000/docs`

---

## What it does

| Capability | Implementation |
|---|---|
| **Pre-PIN risk scoring** | `POST /api/preflight` → calibrated fraud probability, tier `ALLOW / STEP_UP / BLOCK`, latency in ms |
| **Models** | XGBoost classifier (seen patterns) + Isolation Forest (unseen anomalies), Platt-calibrated, thresholds tuned on a held-out slice |
| **Explainability** | TreeSHAP on risky cases (inline), cheap rule reason codes on safe ones, background SHAP queued for the analyst UI |
| **Mule-ring graph** | NetworkX graph of accounts + devices, Louvain communities with structural suspicion scoring, labelled “Mule Ring Cluster #NN-GAMMA” |
| **Risk propagation** | `POST /api/report-fraud` walks outgoing money-flow edges with 72 % per-hop decay (max 3 hops) → downstream mules light up |
| **Analyst actions** | Confirm fraud, flag ring, override & allow (false-positive valve), export SHA-256-hashed evidence |
| **Cross-institution sharing** | `GET /api/blacklist/shared` — only salted `sha256(salt:vpa)` digests leave the institution; membership checks via `/api/blacklist/check?vpa=` |
| **Consumer simulator** | Mobile UPI flow that fires real `/api/preflight` calls; verdicts appear live in the analyst dashboard (SSE) |

### Fraud archetypes in the synthetic generator

Normal P2P · velocity bursts · account drain · dormant-account activation ·
first-time-payee spikes · account takeover · authorised fraud (remote-access beacon) ·
mule rings (4 injected clusters of 14 nodes) · shared-device farm anomalies.

---

## Measured results (held-out future slice, synthetic data)

| Metric | Value |
|---|---|
| Precision (≥ step-up) | **0.857** |
| Recall (≥ step-up) | **0.918** |
| False-positive rate | **0.011** |
| Block-tier precision / recall | **0.939 / 0.906** |
| AUC-ROC / AUC-PR | **0.980 / 0.950** |
| Calibration ECE | 0.074 |
| p95 pre-flight latency (live, incl. SHAP) | **~10–15 ms** (shown live in the header) |
| Train time | ~63 s (6,531 tx, synthetic) |
| Precision (≥ step-up) | **0.919** |
| Recall (≥ step-up) | **0.929** |
| False-positive rate | **0.006** |
| Block-tier precision / recall | **0.974 / 0.894** |
| AUC-ROC / AUC-PR | **0.981 / 0.957** |
| Calibration ECE | 0.071 |
| p95 pre-flight latency (live, incl. SHAP) | **~10–15 ms** (shown live in the header) |
| Train time | ~15 s (6,500 tx, 21 days, 21 seed) |

Regenerated on every `python run.py --train`; the dashboard reads
`GET /api/metrics` — nothing is hardcoded in the UI.

---

## 3-minute demo script

1. **Normal payment → allowed.**
   Overview → press **Normal payment**. The pre-flight returns `ALLOW` with risk in the single
   digits and p50 latency visible in the header. The row lands in the live stream as *Allowed*.
2. **Velocity burst to new payees → step-up.**
   Press **Velocity burst**. Five transfers inside three minutes to first-time payees raise
   velocity / new-payee features; the tier is `STEP_UP` (or `BLOCK` once the burst is extreme),
   and the SHAP panel shows *Transaction velocity spike* and *New payees in last 30 minutes*.
3. **Payment into a mule ring → blocked with SHAP reasons.**
   Press **Mule-ring payment**. Receiver matches the shared hashed blacklist and sits inside
   `Mule Ring Cluster #NN-GAMMA`; tier `BLOCK`, reasons *Blacklist hit*, *Mule proximity*,
   *Device anomaly*. Open **Network Topology Graph** → red zones are the rings.
4. **Analyst confirms fraud → risk propagates.**
   Click any red-cluster node → right panel → **Confirm Fraud & Propagate Risk**.
   A toast reports the downstream nodes hit; their risk rings re-colour and the ring suspicion
   rises. Check **Mule Ring Investigator** to see the cluster re-scored.
5. **Show metrics.** **XAI Risk Diagnostics** / **Rule Engine & Policies**: precision, recall,
   FPR, per-archetype recall, p95 latency — all measured this run. Then
   **API Integration & Logs** → `/api/blacklist/shared` to answer *inter-institution sharing*.

Extension: open **Consumer Simulator** side-by-side with the dashboard; fire *Account takeover*
on the phone — the block appears in the analyst live stream within a second (SSE).

---

## Architecture

```
altrec/
├── run.py / run.sh / run.bat      one-command launcher
├── demo_test.py                   30-check acceptance suite
├── requirements.txt
├── backend/
│   ├── main.py                    FastAPI app, all endpoints, SSE, static UI mount
│   ├── config.py                  paths + thresholds (env-overridable)
│   ├── data/generator.py          labelled synthetic world (users, devices, 4 mule rings, 9 archetypes)
│   ├── ml/features.py             rolling velocity / deviation / graph features (train == serve)
│   ├── ml/train.py                XGBoost + IsolationForest + Platt calibration + metrics
│   ├── ml/engine.py               online scoring, tiering, rule codes, TreeSHAP
│   ├── graph/intel.py             NetworkX store, Louvain ring detection, risk propagation, evidence
│   ├── api/store.py               live service: engine state, graph, SQLite, SSE bus
│   └── api/…                      (store.py is the only runtime module)
├── frontend/                      React + Vite + Tailwind + Cytoscape.js
│   ├── src/pages/                 Overview, Topology, Intercept Queue, Mule Investigator,
│   │                              XAI Diagnostics, Rules, API Logs, Consumer Simulator
│   ├── src/components/            Graph (fcose), NodePanel (risk ring + SHAP), StreamTable, …
│   └── dist/                      production build served by FastAPI in --prod mode
├── artifacts/                     trained models, metrics.json, world.json, engine snapshot
└── docs/screenshots/              real screenshots of the running app
```

**Everything in the UI comes from the API.** Risk scores, SHAP percentages, ring sizes,
latencies, precision/recall, blacklist size — all fetched live. The mockup was used only as a
design north star (its mixed ₹/$ values and unverified 3.2 ms are intentionally not reproduced).

### Latency policy

- Every request: features → XGBoost + IF → Platt → tier → rule codes. Typically **< 1 ms** compute;
  the measured end-to-end latency (~10–15 ms incl. graph writes) is shown in the header.
- STEP_UP / BLOCK: TreeSHAP computed inline (~1–3 ms) and returned with the decision.
- ALLOW: cheap rule codes inline; SHAP is computed shortly after so the analyst UI still has
  explanations without paying the cost on the fast path.

### Industry problems → answers

| Problem | Answer in ALTREC |
|---|---|
| Transaction latency | synchronous scoring before PIN completes; measured p50/p95 shown in header |
| Changing fraud patterns | Isolation Forest catches unseen shapes; retrain script provided |
| Account takeover / authorised fraud | new-device + behaviour beacon (screen-share/remote-access) features |
| Money mules | Louvain ring detection + propagation along money flow |
| False positives | calibrated tiers, analyst **Override & Allow**, FPR reported live |
| Limited data sharing | salted-hash mule-VPA registry endpoint — privacy-preserving coverage |

---

## Honest gaps

- Model is trained on **synthetic** patterns; numbers are internally consistent, not production
  accuracy. Judge it as a working mechanism, not a validated model.
- The live graph is a sampled view (risk-ranked edges + a stride sample) so it stays readable;
  the full graph is retained server-side for detection and export.
- Singleton in-memory service + SQLite WAL; a production deployment would move state to
  Redis/Postgres and SHAP to an async worker (both are plug-in points, not rewritten).
