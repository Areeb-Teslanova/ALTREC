import React, { useEffect, useMemo, useState } from 'react'
import { useAlt } from '../App.jsx'
import { api } from '../lib/api.js'
import { inrCompact } from '../lib/format.js'
import { BandChip } from '../components/ui.jsx'

export default function MuleInvestigator() {
  const { graph, inspectNode, refreshGraph, toast } = useAlt()
  const [selectedRing, setSelectedRing] = useState(null)
  const [busy, setBusy] = useState('')
  const [blacklist, setBlacklist] = useState(null)

  const rings = graph?.mule_rings || []
  const ring = rings.find((r) => r.cluster_id === selectedRing) || rings[0] || null

  useEffect(() => {
    api.blacklist().then(setBlacklist).catch(() => {})
  }, [])

  const memberStats = useMemo(() => {
    if (!ring || !graph) return []
    const byId = Object.fromEntries(graph.nodes.map((n) => [n.id, n]))
    return (ring.members || [])
      .map((m) => byId[m])
      .filter(Boolean)
      .sort((a, b) => b.risk - a.risk)
      .slice(0, 16)
  }, [ring, graph])

  const flagRing = async () => {
    if (!ring) return
    setBusy('flag')
    try {
      const r = await api.flagMuleRing(ring.members)
      toast(`✔ ${ring.label} flagged · risk seeded on ${ring.members.length} members`, 'danger')
      await refreshGraph()
    } catch (e) { toast(e.message, 'danger') } finally { setBusy('') }
  }

  const exportEvidence = async () => {
    if (!ring) return
    setBusy('export')
    try {
      const ev = await api.evidence(ring.members)
      const blob = new Blob([JSON.stringify(ev, null, 2)], { type: 'application/json' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob); a.download = `${ev.case_id}.json`; a.click()
      toast(`Evidence bundle ${ev.case_id} exported (hash ${ev.chain_of_evidence_hash.slice(0, 12)}…)`, 'info')
    } catch (e) { toast(e.message, 'danger') } finally { setBusy('') }
  }

  return (
    <div className="grid h-full grid-cols-12 gap-3 p-3">
      <div className="col-span-12 lg:col-span-4 flex flex-col gap-3 min-h-0">
        <div className="panel flex min-h-0 flex-col overflow-hidden">
          <div className="border-b border-ink-700/60 px-3.5 py-2.5">
            <span className="text-[12px] font-semibold text-slate-200">Detected Mule Rings</span>
            <span className="ml-2 text-[10px] text-slate-500">Louvain communities + suspicion scoring</span>
          </div>
          <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2.5">
            {rings.map((r) => (
              <button key={r.cluster_id} onClick={() => setSelectedRing(r.cluster_id)}
                className={`w-full rounded-lg border p-2.5 text-left transition-colors
                  ${ring?.cluster_id === r.cluster_id ? 'border-danger/50 bg-danger/10' : 'border-ink-700/60 bg-ink-850 hover:bg-ink-800'}`}>
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-bold text-danger-soft">{r.label}</span>
                  <BandChip score={Math.round(r.suspicion * 100)} />
                </div>
                <div className="mt-1 flex items-center gap-3 text-[10px] text-slate-500">
                  <span className="mono">{r.size} nodes</span>
                  <span>suspicion {(r.suspicion * 100).toFixed(0)}%</span>
                  <span>risk {(r.risk * 100).toFixed(0)}/100</span>
                </div>
              </button>
            ))}
            {!rings.length && <div className="p-4 text-center text-[11px] text-slate-600">No rings above the suspicion cut in the current graph.</div>}
          </div>
        </div>

        <div className="panel shrink-0 p-3">
          <div className="flex items-center justify-between">
            <span className="panel-title">Shared hashed mule registry</span>
            <span className="mono text-[10px] text-slate-500">{blacklist?.count ?? '—'} hashes</span>
          </div>
          <p className="mt-1 text-[10px] leading-snug text-slate-500">
            Cross-institution data sharing without exposing VPAs — only salted SHA-256 digests
            leave the institution. Salt id: <span className="mono text-slate-400">{blacklist?.salt_id}</span>
          </p>
          <div className="mt-1.5 max-h-[96px] overflow-y-auto rounded-lg border border-ink-700/60 bg-ink-950/60 p-1.5">
            {(blacklist?.entries || []).slice(0, 8).map((e) => (
              <div key={e.vpa_hash} className="truncate font-mono text-[9px] leading-relaxed text-slate-500">
                {e.vpa_hash.slice(0, 40)}…
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="panel col-span-12 lg:col-span-8 flex min-h-0 flex-col overflow-hidden">
        {ring ? (
          <>
            <div className="flex items-center justify-between border-b border-ink-700/60 px-4 py-3">
              <div>
                <div className="text-[14px] font-bold text-slate-100">{ring.label}</div>
                <div className="mt-0.5 text-[10.5px] text-slate-500">
                  {ring.size} accounts · suspicion {(ring.suspicion * 100).toFixed(0)}% ·
                  structured inflow → aggregation → cash-out pattern
                </div>
              </div>
              <div className="flex gap-1.5">
                <button className="btn-danger" onClick={flagRing} disabled={!!busy}>Flag Mule Ring</button>
                <button className="btn-ghost" onClick={exportEvidence} disabled={!!busy}>Export Evidence</button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <div className="panel-title mb-2">Highest-risk members</div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {memberStats.map((m) => (
                  <button key={m.id} onClick={() => inspectNode(m.id)}
                    className="flex items-center justify-between rounded-lg border border-ink-700/60 bg-ink-850 px-2.5 py-2 text-left hover:border-accent/40">
                    <div className="min-w-0">
                      <div className="truncate text-[11.5px] text-slate-300">{m.id}</div>
                      <div className="text-[9.5px] text-slate-500">{m.risk_source ? `risk: ${m.risk_source}` : 'model risk'} · inflow {inrCompact(m.recent_amount)}</div>
                    </div>
                    <span className="mono ml-2 shrink-0 text-[14px] font-bold"
                      style={{ color: m.risk >= 0.85 ? '#ef4444' : m.risk >= 0.6 ? '#f97316' : m.risk >= 0.35 ? '#f59e0b' : '#10b981' }}>
                      {Math.round(m.risk * 100)}
                    </span>
                  </button>
                ))}
              </div>
              <div className="mt-4 rounded-xl border border-danger/25 bg-danger/5 p-3">
                <div className="text-[11px] font-semibold text-danger-soft">Why is this a mule ring?</div>
                <ul className="mt-1.5 space-y-1 text-[10.5px] leading-relaxed text-slate-400">
                  <li>• Multiple accounts receive structured inflows from many distinct senders, then aggregate and push funds to shared cash-out nodes.</li>
                  <li>• Co-members are within 2 hops of confirmed/flagged nodes; suspicion blends flagged-share, internal money-flow density, fan-in and mean risk.</li>
                  <li>• Flagging a ring seeds risk on every member; downstream risk then decays along outgoing edges (72% per hop).</li>
                </ul>
              </div>
            </div>
          </>
        ) : (
          <div className="flex h-full items-center justify-center text-[12px] text-slate-600">No mule rings detected yet.</div>
        )}
      </div>
    </div>
  )
}
