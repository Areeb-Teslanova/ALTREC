import React, { useEffect, useMemo, useState } from 'react'
import { useAlt } from '../App.jsx'
import { api } from '../lib/api.js'
import { inr, inrCompact, ms, pct, riskColor, shortVpa } from '../lib/format.js'
import { Sparkline, StatCard, TierChip } from '../components/ui.jsx'
import StreamTable from '../components/StreamTable.jsx'

export default function Overview() {
  const { metrics, stream, setPage, inspectNode, toast } = useAlt()
  const [scenarioBusy, setScenarioBusy] = useState('')
  const [lastSim, setLastSim] = useState(null)

  const sparks = useMemo(() => {
    const recent = [...(stream || [])].slice(0, 28).reverse()
    return {
      risk: recent.map((t) => t.risk_score),
    }
  }, [stream])

  const runScenario = async (name) => {
    setScenarioBusy(name)
    try {
      const r = await api.simulate(name)
      setLastSim(r)
      const last = r.results[r.results.length - 1]
      toast(`${r.label}: ${last.tier} · risk ${last.risk_score}/100 · ${ms(last.latency_ms)}`, last.tier === 'BLOCK' ? 'danger' : last.tier === 'STEP_UP' ? 'warn' : 'info')
    } catch (e) { toast(`Simulation failed: ${e.message}`, 'danger') }
    finally { setScenarioBusy('') }
  }

  const m = metrics?.model?.test
  const tiers = metrics?.stream?.tiers || {}
  const tierTotal = Object.values(tiers).reduce((a, b) => a + b, 0) || 1

  return (
    <div className="grid grid-cols-12 gap-3 p-3">
      {/* KPI row */}
      <div className="col-span-12 grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-6">
        <StatCard label="Transactions scored" value={metrics?.stream?.count ?? '—'}
          sub={`live window · ${metrics?.engine?.uptime_s ? Math.round(metrics.engine.uptime_s) + 's uptime' : '…'}`} tone="accent" />
        <StatCard label="Intercepted & blocked" value={tiers.BLOCK ?? '—'}
          sub={`${inrCompact(metrics?.stream?.blocked_amount || 0)} held before settlement`} tone="danger" />
        <StatCard label="Step-up challenges" value={tiers.STEP_UP ?? '—'}
          sub="friction targeted at risky flows only" tone="warn" />
        <StatCard label="p95 pre-flight latency" value={ms(metrics?.latency?.p95_ms)}
          sub={`p50 ${ms(metrics?.latency?.p50_ms)} · ${metrics?.latency?.samples ?? 0} measured`} tone="ok" />
        <StatCard label="Test precision / recall" value={m ? `${pct(m.precision, 0)} / ${pct(m.recall, 0)}` : '—'}
          sub="held-out future slice · synthetic" />
        <StatCard label="False-positive rate" value={pct(m?.false_positive_rate)}
          sub={`AUC-PR ${m ? m.auc_pr.toFixed(3) : '—'} · ECE ${m ? m.ece.toFixed(3) : '—'}`} tone="ok" />
      </div>

      {/* tier mix + scenario runner */}
      <div className="panel col-span-12 lg:col-span-4">
        <div className="flex items-center justify-between border-b border-ink-700/60 px-3.5 py-2.5">
          <span className="panel-title">Decision mix — live window</span>
          <Sparkline values={sparks.risk} color="#38bdf8" />
        </div>
        <div className="space-y-2.5 p-3.5">
          {[
            { key: 'ALLOW', label: 'Allowed', cls: 'bg-ok', text: 'text-ok-soft' },
            { key: 'STEP_UP', label: 'Challenge · Step-Up', cls: 'bg-warn', text: 'text-warn-soft' },
            { key: 'BLOCK', label: 'Intercepted & Blocked', cls: 'bg-danger', text: 'text-danger-soft' },
          ].map((row) => {
            const v = tiers[row.key] || 0
            return (
              <div key={row.key}>
                <div className="flex items-baseline justify-between text-[11px]">
                  <span className="text-slate-400">{row.label}</span>
                  <span className={`mono font-semibold ${row.text}`}>{v} <span className="text-slate-500">({((v / tierTotal) * 100).toFixed(0)}%)</span></span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-ink-750">
                  <div className={`h-full rounded-full ${row.cls} transition-all duration-500`} style={{ width: `${(v / tierTotal) * 100}%` }} />
                </div>
              </div>
            )
          })}
          <div className="grid grid-cols-2 gap-1.5 pt-1.5 text-[10.5px]">
            <div className="rounded-lg bg-ink-850 border border-ink-700/60 p-2">
              <div className="text-slate-500">Fraud amount blocked</div>
              <div className="mono mt-0.5 text-[13px] font-semibold text-danger-soft">{inr(metrics?.stream?.blocked_amount || 0)}</div>
            </div>
            <div className="rounded-lg bg-ink-850 border border-ink-700/60 p-2">
              <div className="text-slate-500">Total processed</div>
              <div className="mono mt-0.5 text-[13px] font-semibold text-slate-200">{inr(metrics?.stream?.total_amount || 0)}</div>
            </div>
          </div>
        </div>
      </div>

      <div className="panel col-span-12 lg:col-span-4">
        <div className="border-b border-ink-700/60 px-3.5 py-2.5">
          <span className="panel-title">Fire a demo scenario → real scoring</span>
        </div>
        <div className="grid grid-cols-2 gap-1.5 p-3">
          {[
            ['normal', 'Normal payment', 'ok'],
            ['burst', 'Velocity burst', 'warn'],
            ['mule', 'Mule-ring payment', 'danger'],
            ['ato', 'Account takeover', 'danger'],
            ['authorised', 'Authorised fraud', 'warn'],
            ['dormant', 'Dormant activation', 'warn'],
          ].map(([key, label, tone]) => (
            <button key={key} onClick={() => runScenario(key)} disabled={!!scenarioBusy}
              className={`btn h-9 text-[11.5px] ${tone === 'danger' ? 'btn-danger' : tone === 'warn' ? 'btn-warn' : 'btn-primary'}`}>
              {scenarioBusy === key ? 'Scoring…' : label}
            </button>
          ))}
        </div>
        {lastSim && (
          <div className="mx-3 mb-3 rounded-lg border border-ink-700/60 bg-ink-850 p-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-300">{lastSim.label}</span>
              <TierChip tier={lastSim.results[lastSim.results.length - 1].tier} short />
            </div>
            <p className="mt-1 text-[10.5px] leading-snug text-slate-500">{lastSim.narration}</p>
            <div className="mt-1.5 flex items-center justify-between text-[10.5px]">
              <span className="text-slate-500">risk {lastSim.results[lastSim.results.length - 1].risk_score}/100 · {lastSim.results[lastSim.results.length - 1].tx_id}</span>
              <button className="text-accent hover:underline" onClick={() => inspectNode(lastSim.results[lastSim.results.length - 1].receiver)}>inspect →</button>
            </div>
          </div>
        )}
      </div>

      {/* network snapshot */}
      <div className="panel col-span-12 lg:col-span-4">
        <div className="flex items-center justify-between border-b border-ink-700/60 px-3.5 py-2.5">
          <span className="panel-title">Graph intelligence</span>
          <button className="text-[10.5px] text-accent hover:underline" onClick={() => setPage('topology')}>open topology →</button>
        </div>
        <div className="grid grid-cols-2 gap-1.5 p-3 text-[11px]">
          {[
            ['Nodes tracked', metrics?.graph?.nodes ?? '—'],
            ['Directed edges', metrics?.graph?.edges ?? '—'],
            ['Flagged nodes', metrics?.graph?.flagged_nodes ?? '—'],
            ['Mule rings found', metrics?.graph?.mule_rings ?? '—'],
            ['Shared blacklist', `${metrics?.blacklist?.count ?? '—'} hashes`],
            ['Boot time', ms(metrics?.engine?.boot_ms)],
          ].map(([k, v]) => (
            <div key={k} className="rounded-lg border border-ink-700/60 bg-ink-850 p-2">
              <div className="text-[9.5px] uppercase tracking-wider text-slate-500">{k}</div>
              <div className="mono mt-0.5 text-[14px] font-semibold text-slate-200">{v}</div>
            </div>
          ))}
        </div>
        <div className="mx-3 mb-3 rounded-lg border border-warn/25 bg-warn/5 p-2 text-[10px] leading-snug text-amber-200/80">
          Prototype trained on <b>synthetic UPI patterns</b>. Metrics are honest held-out
          numbers for this generator, not production accuracy.
        </div>
      </div>

      {/* live stream */}
      <div className="panel col-span-12 h-[330px]">
        <StreamTable rows={stream} onSelect={(t) => inspectNode(t.receiver)} max={8} />
      </div>
    </div>
  )
}
