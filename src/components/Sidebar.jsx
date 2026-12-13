import React from 'react'
import { useAlt } from '../App.jsx'

const items = [
  { id: 'overview', label: 'Overview Dashboard', icon: 'M4 5h7v7H4zM13 5h7v4h-7zM13 11h7v8h-7zM4 14h7v5H4z' },
  { id: 'topology', label: 'Network Topology Graph', icon: 'M12 4a2 2 0 100 4 2 2 0 000-4zm-6 8a2 2 0 100 4 2 2 0 000-4zm12 0a2 2 0 100 4 2 2 0 000-4zM12 8v4m-4 3l3-2m5 2l-3-2' },
  { id: 'queue', label: 'Pre-Flight Intercept Queue', badge: true, icon: 'M4 6h16M4 12h16M4 18h10' },
  { id: 'mules', label: 'Mule Ring Investigator', icon: 'M12 3l8 4-8 4-8-4 8-4zm8 9l-8 4-8-4m16 5l-8 4-8-4' },
  { id: 'xai', label: 'XAI Risk Diagnostics', icon: 'M4 19V5m0 14h16M7 15l4-5 3 3 5-7' },
  { id: 'rules', label: 'Rule Engine & Policies', icon: 'M9 4h11M9 12h11M9 20h11M5 4h.01M5 12h.01M5 20h.01' },
  { id: 'logs', label: 'API Integration & Logs', icon: 'M8 9l-4 3 4 3m8-6l4 3-4 3M13 5l-2 14' },
  { id: 'simulator', label: 'Consumer Simulator', icon: 'M8 3h8a2 2 0 012 2v14a2 2 0 01-2 2H8a2 2 0 01-2-2V5a2 2 0 012-2zm2 16h4' },
]

export default function Sidebar({ page, setPage, alertCount }) {
  const { health } = useAlt()
  return (
    <aside className="flex w-[236px] shrink-0 flex-col border-r border-ink-700/70 bg-ink-900/60">
      <nav className="flex-1 space-y-0.5 overflow-y-auto p-2.5">
        <div className="px-3 pb-1.5 pt-2 text-[9.5px] font-semibold uppercase tracking-[0.16em] text-slate-600">
          Operations
        </div>
        {items.map((it) => (
          <div key={it.id}
            onClick={() => setPage(it.id)}
            className={`${page === it.id ? 'nav-item-active' : 'nav-item'}`}>
            <svg viewBox="0 0 24 24" className="h-[15px] w-[15px] shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
              <path d={it.icon} />
            </svg>
            <span className="flex-1 truncate">{it.label}</span>
            {it.badge && alertCount > 0 && (
              <span className="rounded-full bg-danger/20 border border-danger/40 px-1.5 py-[1px] text-[10px] font-bold text-danger-soft">
                {alertCount}
              </span>
            )}
          </div>
        ))}
      </nav>

      <div className="border-t border-ink-700/70 p-3 space-y-2">
        <div className="rounded-lg border border-ink-700/70 bg-ink-850 p-2.5">
          <div className="stat-label mb-1">Graph Intelligence</div>
          <div className="grid grid-cols-2 gap-1 text-[11px] text-slate-400">
            <span>Nodes</span><span className="mono text-right text-slate-200">{health?.graph?.nodes ?? '—'}</span>
            <span>Edges</span><span className="mono text-right text-slate-200">{health?.graph?.edges ?? '—'}</span>
            <span>Mule rings</span><span className="mono text-right text-danger-soft">{health?.graph?.mule_rings ?? '—'}</span>
          </div>
        </div>
        <div className="rounded-lg border border-ink-700/70 bg-ink-850 p-2.5">
          <div className="stat-label mb-1">Model</div>
          <div className="text-[11px] text-slate-400 leading-relaxed">
            XGBoost classifier<br />
            + Isolation Forest<br />
            <span className="text-slate-500">Platt-calibrated tiers</span>
          </div>
        </div>
        <div className="flex items-center gap-1.5 px-1 text-[9.5px] leading-snug text-slate-600">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warn/70" />
          Prototype · synthetic data only. Not production accuracy.
        </div>
      </div>
    </aside>
  )
}
