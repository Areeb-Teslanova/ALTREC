import React, { useMemo, useState } from 'react'
import { useAlt } from '../App.jsx'
import { inr, ms, riskColor, shortVpa, timeHM } from '../lib/format.js'
import { TierChip } from './ui.jsx'

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'BLOCK', label: 'Blocked' },
  { id: 'STEP_UP', label: 'Step-Up' },
  { id: 'ALLOW', label: 'Allowed' },
]

export default function StreamTable({ rows, onSelect, compact = false, max = 9 }) {
  const [filter, setFilter] = useState('all')
  const list = useMemo(() => {
    const src = rows || []
    const f = filter === 'all' ? src : src.filter((r) => r.tier === filter)
    return f.slice(0, max)
  }, [rows, filter, max])

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-ink-700/60 px-3.5 py-2">
        <div className="flex items-center gap-2">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-ok-soft opacity-50" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-ok-soft" />
          </span>
          <span className="text-[12px] font-semibold text-slate-200">Live Pre-Flight Interception Stream</span>
          <span className="chip border border-ink-700 bg-ink-800 text-slate-400">{rows?.length ?? 0}</span>
        </div>
        <div className="flex items-center gap-1">
          {FILTERS.map((f) => (
            <button key={f.id} onClick={() => setFilter(f.id)}
              className={`rounded-md px-2 py-1 text-[10.5px] transition-colors
                ${filter === f.id ? 'bg-accent/15 text-accent' : 'text-slate-500 hover:text-slate-300'}`}>
              {f.label}
            </button>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <table className="w-full border-collapse text-left">
          <thead className="sticky top-0 z-10 bg-ink-900">
            <tr className="text-[9.5px] uppercase tracking-[0.1em] text-slate-500">
              <th className="px-3.5 py-1.5 font-semibold">Tx ID</th>
              <th className="px-2 py-1.5 font-semibold">Time</th>
              <th className="px-2 py-1.5 font-semibold">Sender → Receiver</th>
              <th className="px-2 py-1.5 text-right font-semibold">Amount</th>
              {!compact && <th className="px-2 py-1.5 text-right font-semibold">Risk</th>}
              <th className="px-2 py-1.5 font-semibold">Status</th>
              {!compact && <th className="px-2 py-1.5 text-right font-semibold">Latency</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-ink-800/80">
            {list.map((t) => {
              const col = riskColor(t.risk_score)
              return (
                <tr key={t.tx_id}
                  onClick={() => onSelect?.(t)}
                  className="group cursor-pointer text-[11.5px] transition-colors hover:bg-ink-800/60">
                  <td className="px-3.5 py-1.5">
                    <span className="mono text-slate-300 group-hover:text-accent">{t.tx_id}</span>
                    <span className="ml-1.5 rounded bg-ink-800 px-1 py-[0.5px] text-[8.5px] uppercase text-slate-500">{t.source}</span>
                  </td>
                  <td className="mono px-2 py-1.5 text-[10.5px] text-slate-500">{timeHM(t.timestamp_ist)}</td>
                  <td className="px-2 py-1.5">
                    <div className="flex items-center gap-1 truncate text-slate-400">
                      <span className="truncate" title={t.sender}>{shortVpa(t.sender, 20)}</span>
                      <span className="text-slate-600">→</span>
                      <span className="truncate text-slate-300" title={t.receiver}>{shortVpa(t.receiver, 20)}</span>
                    </div>
                  </td>
                  <td className="mono px-2 py-1.5 text-right text-slate-200">{inr(t.amount)}</td>
                  {!compact && (
                    <td className="px-2 py-1.5 text-right">
                      <span className="mono font-bold" style={{ color: col }}>{t.risk_score}%</span>
                    </td>
                  )}
                  <td className="px-2 py-1.5">
                    <TierChip tier={t.tier} />
                    {t.tier !== 'ALLOW' && (
                      <div className="mt-0.5 truncate text-[9.5px] text-slate-500" title={t.reason}>{t.reason}</div>
                    )}
                  </td>
                  {!compact && <td className="mono px-2 py-1.5 text-right text-[10.5px] text-slate-500">{ms(t.latency_ms)}</td>}
                </tr>
              )
            })}
            {!list.length && (
              <tr><td colSpan={7} className="px-4 py-6 text-center text-[11.5px] text-slate-600">No transactions match this filter yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
