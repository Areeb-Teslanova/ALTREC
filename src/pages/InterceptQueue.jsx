import React, { useMemo, useState } from 'react'
import { useAlt } from '../App.jsx'
import { api } from '../lib/api.js'
import { inr, ms, riskColor, timeFull } from '../lib/format.js'
import { BandChip, RiskRing, ShapBars, TierChip } from '../components/ui.jsx'

export default function InterceptQueue() {
  const { stream, inspectNode, refreshGraph, toast } = useAlt()
  const [tierFilter, setTierFilter] = useState('risky')
  const [selected, setSelected] = useState(null)
  const [busy, setBusy] = useState('')

  const rows = useMemo(() => {
    const src = stream || []
    if (tierFilter === 'risky') return src.filter((t) => t.tier !== 'ALLOW')
    if (tierFilter === 'all') return src
    return src.filter((t) => t.tier === tierFilter)
  }, [stream, tierFilter])

  const current = selected || rows[0] || null
  const riskyCount = (stream || []).filter((t) => t.tier !== 'ALLOW').length
  const blockedCount = (stream || []).filter((t) => t.tier === 'BLOCK').length

  const act = async (kind) => {
    if (!current) return
    setBusy(kind)
    try {
      if (kind === 'confirm') {
        await api.reportFraud(current.receiver)  // SSE event announces propagation
        await refreshGraph()
      } else if (kind === 'override') {
        await api.overrideAllow(current.receiver)
        toast(`Tx ${current.tx_id} overridden — receiver marked legitimate`, 'info')
        await refreshGraph()
      } else if (kind === 'flag') {
        const r = await api.flagMuleRing([current.receiver])
        toast(`Flagged ring seed at ${current.receiver}`, 'danger')
        await refreshGraph()
      }
    } catch (e) { toast(e.message, 'danger') } finally { setBusy('') }
  }

  return (
    <div className="grid h-full grid-cols-12 gap-3 p-3">
      <div className="panel col-span-12 flex min-h-0 flex-col overflow-hidden lg:col-span-5">
        <div className="shrink-0 border-b border-ink-700/60 px-3.5 py-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-slate-200">Pre-Flight Intercept Queue</span>
            <span className="chip tier-block border">{riskyCount} alerts</span>
          </div>
          <div className="mt-2 flex gap-1">
            {[
              ['risky', `Risky (${riskyCount})`],
              ['BLOCK', `Blocked (${blockedCount})`],
              ['STEP_UP', 'Step-Up'],
              ['all', 'All'],
            ].map(([key, label]) => (
              <button key={key} onClick={() => setTierFilter(key)}
                className={`rounded-md px-2 py-1 text-[10.5px] ${tierFilter === key ? 'bg-accent/15 text-accent' : 'text-slate-500 hover:text-slate-300'}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="min-h-0 flex-1 divide-y divide-ink-800 overflow-y-auto">
          {rows.map((t) => (
            <button key={t.tx_id} onClick={() => setSelected(t)}
              className={`flex w-full items-center gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-ink-800/50 ${current?.tx_id === t.tx_id ? 'bg-ink-800/70 border-l-2 border-l-accent' : 'border-l-2 border-l-transparent'}`}>
              <span className="mono text-[15px] font-bold" style={{ color: riskColor(t.risk_score) }}>{t.risk_score}</span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11.5px] text-slate-300">{t.sender} <span className="text-slate-600">→</span> {t.receiver}</div>
                <div className="text-[10px] text-slate-500">{t.tx_id} · {inr(t.amount)} · {ms(t.latency_ms)}</div>
              </div>
              <TierChip tier={t.tier} short />
            </button>
          ))}
          {!rows.length && <div className="p-6 text-center text-[11.5px] text-slate-600">Queue clear for this filter.</div>}
        </div>
      </div>

      <div className="panel col-span-12 min-h-0 overflow-hidden lg:col-span-7">
        {current ? (
          <div className="flex h-full flex-col overflow-y-auto">
            <div className="border-b border-ink-700/60 px-4 py-3">
              <div className="flex items-center justify-between">
                <div>
                  <div className="mono text-[13px] font-semibold text-slate-100">{current.tx_id}</div>
                  <div className="mt-0.5 text-[10.5px] text-slate-500">{timeFull(current.timestamp_ist)} · device {current.device_id}</div>
                </div>
                <TierChip tier={current.tier} />
              </div>
            </div>
            <div className="grid grid-cols-12 gap-3 p-4">
              <div className="col-span-12 flex items-center gap-3 sm:col-span-5">
                <RiskRing score={current.risk_score} size={104} />
                <div>
                  <BandChip score={current.risk_score} />
                  <div className="mt-1 text-[10.5px] leading-snug text-slate-500">
                    calibrated p = {current.risk_probability?.toFixed(3)}
                    <br />step-up ≥ {current.thresholds?.step_up?.toFixed(2)} · block ≥ {current.thresholds?.block?.toFixed(2)}
                  </div>
                  <div className="mt-1 text-[10px] text-slate-500">in {ms(current.latency_ms)}</div>
                </div>
              </div>
              <div className="col-span-12 sm:col-span-7">
                <div className="panel-title mb-1.5">Rule reason codes</div>
                <div className="flex flex-wrap gap-1">
                  {(current.reason_codes || []).map((rc) => (
                    <span key={rc.code} className="chip border tier-stepup" title={rc.reason}>{rc.code}</span>
                  ))}
                  {!current.reason_codes?.length && <span className="text-[11px] text-slate-500">No rule triggers — inside behavioural envelope.</span>}
                </div>
                <div className="mt-3 grid grid-cols-3 gap-1.5 text-[10.5px]">
                  <Cell k="Sender" v={current.sender} />
                  <Cell k="Receiver" v={current.receiver} />
                  <Cell k="Amount" v={inr(current.amount)} />
                </div>
              </div>
              <div className="col-span-12">
                <div className="panel-title mb-2">SHAP evidence — why this was {current.tier === 'BLOCK' ? 'blocked' : current.tier === 'STEP_UP' ? 'challenged' : 'allowed'}</div>
                <ShapBars shap={current.shap || []} max={7} />
                <div className="mt-1.5 text-[9.5px] text-slate-600">source: {current.shap_source}</div>
              </div>
            </div>
            <div className="mt-auto grid grid-cols-2 gap-1.5 border-t border-ink-700/60 p-3 sm:grid-cols-4">
              <button className="btn-primary" onClick={() => act('confirm')} disabled={!!busy}>Confirm Fraud</button>
              <button className="btn-danger" onClick={() => act('flag')} disabled={!!busy}>Flag Ring</button>
              <button className="btn-ghost" onClick={() => act('override')} disabled={!!busy}>Override & Allow</button>
              <button className="btn-ghost" onClick={() => inspectNode(current.receiver)}>Inspect receiver</button>
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center text-[12px] text-slate-600">Select an interception above.</div>
        )}
      </div>
    </div>
  )
}

function Cell({ k, v }) {
  return (
    <div className="rounded-lg border border-ink-700/60 bg-ink-850 px-2 py-1.5">
      <div className="text-[9px] uppercase tracking-wider text-slate-500">{k}</div>
      <div className="truncate text-[11px] text-slate-300" title={v}>{v}</div>
    </div>
  )
}
