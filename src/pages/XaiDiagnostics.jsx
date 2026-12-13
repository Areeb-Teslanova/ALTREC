import React, { useEffect, useMemo, useState } from 'react'
import { useAlt } from '../App.jsx'
import { api } from '../lib/api.js'
import { ms, pct, riskColor } from '../lib/format.js'
import { ShapBars, StatCard, TierChip } from '../components/ui.jsx'

export default function XaiDiagnostics() {
  const { stream, metrics } = useAlt()
  const [globalImp, setGlobalImp] = useState([])
  const [perArch, setPerArch] = useState({})
  const [selectedTx, setSelectedTx] = useState(null)
  const [explain, setExplain] = useState(null)

  useEffect(() => {
    api.xaiGlobal().then(setGlobalImp).catch(() => {})
    api.perArchetype().then(setPerArch).catch(() => {})
  }, [])

  const risky = useMemo(() => (stream || []).filter((t) => t.tier !== 'ALLOW').slice(0, 24), [stream])

  useEffect(() => {
    const tx = selectedTx || risky[0]
    if (!tx) return
    setSelectedTx(tx)
    if (tx.shap?.length) setExplain(tx)
    else api.xaiExplain(tx.tx_id).then(setExplain).catch(() => setExplain(tx))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [risky.length])

  const m = metrics?.model?.test
  const peak = Math.max(...globalImp.map((g) => g.share_pct), 1)

  return (
    <div className="space-y-3 p-3">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        <StatCard label="Precision (test)" value={pct(m?.precision)} sub="held-out future slice" tone="ok" />
        <StatCard label="Recall (test)" value={pct(m?.recall)} sub="fraud caught ≥ step-up" tone="ok" />
        <StatCard label="False-positive rate" value={pct(m?.false_positive_rate)} sub="normal flagged as risky" tone="warn" />
        <StatCard label="p95 latency" value={ms(metrics?.latency?.p95_ms)} sub={`measured · ${metrics?.latency?.samples} samples`} tone="accent" />
        <StatCard label="AUC-PR" value={m ? m.auc_pr.toFixed(3) : '—'} sub={`AUC-ROC ${m ? m.auc_roc.toFixed(3) : '—'}`} />
        <StatCard label="Calibration ECE" value={m ? m.ece.toFixed(3) : '—'} sub="Platt-scaled probabilities" />
      </div>

      <div className="grid grid-cols-12 gap-3">
        <div className="panel col-span-12 lg:col-span-6">
          <div className="border-b border-ink-700/60 px-3.5 py-2.5">
            <span className="panel-title">Global feature importance (XGBoost gain)</span>
          </div>
          <div className="max-h-[380px] space-y-2 overflow-y-auto p-3.5">
            {globalImp.map((f) => (
              <div key={f.feature}>
                <div className="flex justify-between text-[11px]">
                  <span className="text-slate-300">{f.label}</span>
                  <span className="mono text-slate-400">{f.share_pct.toFixed(1)}%</span>
                </div>
                <div className="mt-0.5 h-[5px] overflow-hidden rounded-full bg-ink-750">
                  <div className="h-full rounded-full bg-gradient-to-r from-accent/60 to-accent"
                    style={{ width: `${(f.share_pct / peak) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="panel col-span-12 lg:col-span-6">
          <div className="border-b border-ink-700/60 px-3.5 py-2.5">
            <span className="panel-title">Per-archetype detection (recall @ step-up)</span>
          </div>
          <div className="max-h-[380px] overflow-y-auto p-3.5">
            <table className="w-full text-[11px]">
              <thead>
                <tr className="text-[9px] uppercase tracking-wider text-slate-500">
                  <th className="pb-1 text-left font-semibold">Archetype</th>
                  <th className="pb-1 text-right font-semibold">n</th>
                  <th className="pb-1 text-right font-semibold">flagged</th>
                  <th className="pb-1 text-right font-semibold">blocked</th>
                  <th className="pb-1 text-right font-semibold">recall</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-800">
                {Object.entries(perArch).sort((a, b) => b[1].n - a[1].n).map(([k, v]) => (
                  <tr key={k} className={k === 'normal' ? 'text-slate-500' : ''}>
                    <td className="py-1 capitalize">{k.replaceAll('_', ' ')}{k === 'normal' && ' (legit)'}</td>
                    <td className="mono py-1 text-right">{v.n}</td>
                    <td className="mono py-1 text-right">{v.caught}</td>
                    <td className="mono py-1 text-right">{v.blocked}</td>
                    <td className={`mono py-1 text-right font-semibold ${k === 'normal' ? 'text-warn-soft' : v.recall > 0.8 ? 'text-ok-soft' : 'text-warn-soft'}`}>
                      {pct(v.recall, 0)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-2 text-[9.5px] leading-snug text-slate-600">
              “normal” row is the false-positive rate among legitimate traffic.
              Numbers from the held-out slice at training time — synthetic generator, not production.
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-12 gap-3">
        <div className="panel col-span-12 lg:col-span-4">
          <div className="border-b border-ink-700/60 px-3.5 py-2.5">
            <span className="panel-title">Explain a flagged transaction</span>
          </div>
          <div className="max-h-[300px] divide-y divide-ink-800 overflow-y-auto">
            {risky.map((t) => (
              <button key={t.tx_id} onClick={() => {
                setSelectedTx(t)
                if (t.shap?.length) setExplain(t)
                else api.xaiExplain(t.tx_id).then(setExplain).catch(() => setExplain(t))
              }}
                className={`flex w-full items-center justify-between px-3.5 py-2 text-left text-[11px] hover:bg-ink-800/60 ${selectedTx?.tx_id === t.tx_id ? 'bg-ink-800/70' : ''}`}>
                <span className="mono text-slate-300">{t.tx_id}</span>
                <span className="mx-1 truncate text-slate-500">{t.receiver}</span>
                <span className="mono font-bold" style={{ color: riskColor(t.risk_score) }}>{t.risk_score}</span>
              </button>
            ))}
            {!risky.length && <div className="p-4 text-center text-[11px] text-slate-600">No flagged transactions in the window.</div>}
          </div>
        </div>

        <div className="panel col-span-12 lg:col-span-8">
          {explain ? (
            <div className="p-3.5">
              <div className="flex items-center justify-between">
                <div>
                  <span className="mono text-[12.5px] font-semibold text-slate-100">{explain.tx_id}</span>
                  <span className="ml-2 text-[10.5px] text-slate-500">SHAP source: {explain.shap_source || 'live'}</span>
                </div>
                <div className="flex items-center gap-2">
                  <TierChip tier={explain.tier} short />
                  <span className="mono text-[15px] font-bold" style={{ color: riskColor(explain.risk_score) }}>{explain.risk_score}/100</span>
                </div>
              </div>
              <div className="mt-3">
                <div className="panel-title mb-2">TreeSHAP feature contributions</div>
                <ShapBars shap={explain.shap || []} max={8} />
              </div>
              <div className="mt-3 flex flex-wrap gap-1">
                {(explain.reason_codes || []).map((rc) => (
                  <span key={rc.code} className="chip tier-stepup border" title={rc.reason}>{rc.code}</span>
                ))}
              </div>
              <p className="mt-2 text-[9.5px] leading-snug text-slate-600">
                Positive bars pushed the score up (toward block); negative bars pulled it down.
                Percentages are shares of this transaction's log-odds deviation from the model baseline.
              </p>
            </div>
          ) : <div className="flex h-[300px] items-center justify-center text-[12px] text-slate-600">Pick a transaction.</div>}
        </div>
      </div>
    </div>
  )
}
