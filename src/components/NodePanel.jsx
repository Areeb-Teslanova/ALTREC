import React, { useEffect, useMemo, useState } from 'react'
import { api } from '../lib/api.js'
import { useAlt } from '../App.jsx'
import { inr, ms, shortVpa, timeFull } from '../lib/format.js'
import { BandChip, Empty, RiskRing, ShapBars, Spinner, TierChip } from './ui.jsx'

export default function NodePanel({ nodeId }) {
  const { toast, refreshGraph, stream, graph } = useAlt()
  const [detail, setDetail] = useState(null)
  const [busy, setBusy] = useState('')
  const [explain, setExplain] = useState(null)

  useEffect(() => {
    let live = true
    setDetail(null)
    setExplain(null)
    if (!nodeId) return () => { live = false }
    api.node(nodeId).then((d) => { if (live) setDetail(d) }).catch(() => { if (live) setDetail({ error: true }) })
    return () => { live = false }
  }, [nodeId])

  // recent transaction for this node (from the live stream) -> SHAP source
  const lastTx = useMemo(() => {
    if (!nodeId) return null
    return stream.find((t) => t.receiver === nodeId) || stream.find((t) => t.sender === nodeId) || null
  }, [stream, nodeId])

  useEffect(() => {
    if (lastTx && lastTx.shap?.length) {
      setExplain({ shap: lastTx.shap, risk_score: lastTx.risk_score, tier: lastTx.tier })
    } else if (lastTx) {
      api.xaiExplain(lastTx.tx_id).then(setExplain).catch(() => {})
    } else setExplain(null)
  }, [lastTx?.tx_id])

  const ringForNode = useMemo(() => {
    if (!graph || !nodeId) return null
    return (graph.mule_rings || []).find((r) => r.members?.includes(nodeId)) || null
  }, [graph, nodeId])

  if (!nodeId) {
    return (
      <div className="flex h-full flex-col">
        <PanelHead title="Node Inspection" />
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <svg viewBox="0 0 24 24" className="h-10 w-10 text-ink-700" fill="none" stroke="currentColor" strokeWidth="1.2">
            <circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" />
          </svg>
          <p className="text-[12px] leading-relaxed text-slate-500">
            Select any node on the graph — account, UPI ID or device — to inspect its risk,
            SHAP contributions and money-flow neighbourhood.
          </p>
          <div className="rounded-lg border border-ink-700/60 bg-ink-850 p-2.5 text-left text-[10.5px] leading-relaxed text-slate-500">
            <b className="text-slate-400">Tip:</b> red glowing zones are detected mule rings.
            Look for nodes inside them, or use the search bar with a VPA.
          </div>
        </div>
      </div>
    )
  }

  if (!detail) {
    return (<div className="flex h-full flex-col"><PanelHead title="Node Inspection" /><Spinner /></div>)
  }
  if (detail.error) {
    return (<div className="flex h-full flex-col"><PanelHead title="Node Inspection" /><Empty>Node not found in graph.</Empty></div>)
  }

  const riskPct = detail.risk_pct
  const doAction = async (kind) => {
    setBusy(kind)
    try {
      if (kind === 'confirm') {
        await api.reportFraud(nodeId)   // SSE 'risk_propagation' event drives the toast + refresh
        await refreshGraph()
        setDetail(await api.node(nodeId))
      } else if (kind === 'ring') {
        const nodes = ringForNode?.members || [nodeId]
        const r = await api.flagMuleRing(nodes)
        toast(`✔ Ring flagged: ${r.label || 'cluster'} (${nodes.length} nodes)`, 'danger')
        await refreshGraph()
        setDetail(await api.node(nodeId))
      } else if (kind === 'override') {
        await api.overrideAllow(nodeId)
        toast(`Override applied — ${nodeId} risk lowered for this case`, 'info')
        await refreshGraph()
        setDetail(await api.node(nodeId))
      } else if (kind === 'export') {
        const ev = await api.evidence(ringForNode?.members || [nodeId])
        const blob = new Blob([JSON.stringify(ev, null, 2)], { type: 'application/json' })
        const a = document.createElement('a')
        a.href = URL.createObjectURL(blob)
        a.download = `${ev.case_id}.json`
        a.click()
        toast(`Evidence bundle exported · SHA-256 ${ev.chain_of_evidence_hash.slice(0, 16)}…`, 'info')
      }
    } catch (e) {
      toast(`Action failed: ${e.message}`, 'danger')
    } finally { setBusy('') }
  }

  const shapRows = explain?.shap || []

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <PanelHead title="Node Inspection" chip={detail.is_mule_ring ? 'MULE RING MEMBER' : detail.cluster_label} />
      <div className="flex-1 space-y-3.5 overflow-y-auto p-3.5">

        {/* identity */}
        <div>
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[13.5px] font-semibold text-slate-100">{detail.node}</span>
            <BandChip score={riskPct} />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-500">
            <span>{detail.cluster_label || 'Unclustered'}</span>
            <span>·</span>
            <span>degree {detail.degree} (in {detail.in_degree} / out {detail.out_degree})</span>
            <span>·</span>
            <span>clustering {detail.clustering_coefficient}</span>
          </div>
          {detail.risk_source && (
            <div className="mt-1 text-[10px] text-slate-500">
              Risk source: <span className="text-slate-300">{detail.risk_source}</span>
            </div>
          )}
        </div>

        {/* risk ring + verdict */}
        <div className="flex items-center gap-3 rounded-xl border border-ink-700/60 bg-ink-850/70 p-2.5">
          <RiskRing score={riskPct} size={92} />
          <div className="min-w-0">
            <div className="stat-label">Pre-flight status</div>
            {lastTx ? (
              <>
                <div className="mt-0.5"><TierChip tier={lastTx.tier} short /></div>
                <div className="mt-1 text-[10.5px] leading-tight text-slate-500">
                  {lastTx.tx_id} · {ms(lastTx.latency_ms)} scoring latency
                </div>
                <div className="mt-0.5 text-[10px] leading-snug text-slate-500">“{lastTx.reason}”</div>
              </>
            ) : (
              <div className="mt-1 text-[11px] text-slate-500">
                No live transaction yet. Risk reflects graph intelligence +
                propagated signals.
              </div>
            )}
          </div>
        </div>

        {/* SHAP */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <div className="panel-title">Explainable AI — SHAP contributions</div>
            {explain?.tier && <TierChip tier={explain.tier} short />}
          </div>
          {shapRows.length ? <ShapBars shap={shapRows} max={6} /> : (
            <div className="rounded-lg border border-ink-700/60 bg-ink-850 p-2 text-[11px] text-slate-500">
              No explained transaction in the live window for this node yet.
            </div>
          )}
          {explain?.shap?.length > 0 && (
            <div className="mt-1.5 text-[9.5px] leading-snug text-slate-600">
              TreeSHAP (log-odds) · % of this transaction's deviation from baseline.
            </div>
          )}
        </div>

        {/* stats grid */}
        <div className="grid grid-cols-3 gap-1.5">
          <MiniStat label="2-hop to flagged" value={detail.two_hop_flagged <= 2 ? `${detail.two_hop_flagged}` : '—'} sub="hops" tone={detail.two_hop_flagged <= 2 ? 'danger' : 'default'} />
          <MiniStat label="Inflow (top)" value={inr(detail.incoming[0]?.amount || 0)} sub={shortVpa(detail.incoming[0]?.counterparty || '—', 14)} />
          <MiniStat label="Outflow (top)" value={inr(detail.outgoing[0]?.amount || 0)} sub={shortVpa(detail.outgoing[0]?.counterparty || '—', 14)} />
        </div>

        {/* latest tx */}
        {lastTx && (
          <div>
            <div className="panel-title mb-1.5">Latest transaction details</div>
            <div className="space-y-1 rounded-lg border border-ink-700/60 bg-ink-850 p-2.5 text-[11px]">
              <KV k="Sender" v={lastTx.sender} />
              <KV k="Amount" v={inr(lastTx.amount)} />
              <KV k="Recipient" v={lastTx.receiver} />
              <KV k="Timestamp" v={timeFull(lastTx.timestamp_ist)} />
              <KV k="Device fingerprint" v={lastTx.device_id} />
              <KV k="Velocity (3 min)" v={`${lastTx.features?.velocity_3m ?? '—'} tx`} />
              <KV k="Thresholds (step-up / block)" v={`${(lastTx.thresholds?.step_up ?? 0).toFixed(2)} / ${(lastTx.thresholds?.block ?? 0).toFixed(2)}`} />
            </div>
          </div>
        )}

        {/* recent money flows */}
        {detail.incoming.length > 0 && (
          <div>
            <div className="panel-title mb-1.5">Top money inflows</div>
            <div className="space-y-1">
              {detail.incoming.slice(0, 4).map((e) => (
                <FlowRow key={`in-${e.counterparty}`} dir="in" cp={e.counterparty} amount={e.amount}
                  risk={e.risk} onClick={() => {}} />
              ))}
            </div>
          </div>
        )}
        {detail.outgoing.length > 0 && (
          <div>
            <div className="panel-title mb-1.5">Top money outflows</div>
            <div className="space-y-1">
              {detail.outgoing.slice(0, 4).map((e) => (
                <FlowRow key={`out-${e.counterparty}`} dir="out" cp={e.counterparty} amount={e.amount}
                  risk={e.risk} onClick={() => {}} />
              ))}
            </div>
          </div>
        )}
      </div>

      {/* actions */}
      <div className="space-y-1.5 border-t border-ink-700/70 bg-ink-900/90 p-3">
        <button className="btn-primary w-full" onClick={() => doAction('confirm')} disabled={!!busy}>
          {busy === 'confirm' ? 'Propagating…' : 'Confirm Fraud & Propagate Risk'}
        </button>
        <div className="grid grid-cols-2 gap-1.5">
          <button className="btn-danger" onClick={() => doAction('ring')} disabled={!!busy}>
            Flag Mule Ring
          </button>
          <button className="btn-ghost" onClick={() => doAction('override')} disabled={!!busy}>
            Override & Allow
          </button>
        </div>
        <button className="btn-ghost w-full" onClick={() => doAction('export')} disabled={!!busy}>
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Export Graph Evidence
        </button>
      </div>
    </div>
  )
}

function PanelHead({ title, chip }) {
  return (
    <div className="flex shrink-0 items-center justify-between border-b border-ink-700/70 px-3.5 py-2.5">
      <div className="flex items-center gap-2">
        <svg viewBox="0 0 24 24" className="h-4 w-4 text-accent" fill="none" stroke="currentColor" strokeWidth="1.8">
          <circle cx="12" cy="12" r="8" /><path d="M12 8v4l2.5 2.5" strokeLinecap="round" />
        </svg>
        <span className="text-[12px] font-semibold text-slate-200">{title}</span>
      </div>
      {chip && <span className="chip bg-ink-800 text-slate-400 border border-ink-700 text-[9.5px]">{chip}</span>}
    </div>
  )
}

function MiniStat({ label, value, sub, tone = 'default' }) {
  return (
    <div className="rounded-lg border border-ink-700/60 bg-ink-850 p-2">
      <div className="text-[9px] font-semibold uppercase tracking-wider text-slate-500">{label}</div>
      <div className={`mono mt-0.5 text-[12px] font-semibold ${tone === 'danger' ? 'text-danger-soft' : 'text-slate-200'}`}>{value}</div>
      <div className="truncate text-[9.5px] text-slate-500">{sub}</div>
    </div>
  )
}

function KV({ k, v }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="shrink-0 text-slate-500">{k}</span>
      <span className="truncate text-right font-medium text-slate-300" title={v}>{v}</span>
    </div>
  )
}

function FlowRow({ dir, cp, amount, risk, onClick }) {
  const isRisky = risk >= 0.5
  return (
    <div onClick={onClick}
      className={`flex items-center justify-between rounded-lg border px-2 py-1.5 text-[10.5px] cursor-default
        ${isRisky ? 'border-danger/30 bg-danger/5' : 'border-ink-700/60 bg-ink-850'}`}>
      <span className="flex items-center gap-1.5 truncate text-slate-400">
        <span className={`text-[10px] ${dir === 'in' ? 'text-ok-soft' : 'text-warn-soft'}`}>{dir === 'in' ? '↘' : '↗'}</span>
        <span className="truncate">{cp}</span>
      </span>
      <span className={`mono shrink-0 ${isRisky ? 'text-danger-soft' : 'text-slate-300'}`}>{inr(amount)}</span>
    </div>
  )
}
