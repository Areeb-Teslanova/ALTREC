import React from 'react'
import { riskBand, riskColor, tierMeta } from '../lib/format.js'

export function TierChip({ tier, short = false, className = '' }) {
  const m = tierMeta(tier)
  const label = short
    ? { ALLOW: 'Allowed', STEP_UP: 'Step-Up', BLOCK: 'Blocked' }[tier] || tier
    : { ALLOW: 'ALLOWED', STEP_UP: 'CHALLENGE · STEP-UP PIN', BLOCK: 'INTERCEPTED & BLOCKED' }[tier] || tier
  return (
    <span className={`chip border ${m.cls} ${className}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />
      {label}
    </span>
  )
}

export function RiskRing({ score, size = 108, label }) {
  const R = 44
  const C = 2 * Math.PI * R
  const clamped = Math.max(0, Math.min(100, score ?? 0))
  const color = riskColor(clamped)
  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg viewBox="0 0 108 108" width={size} height={size} className="-rotate-90">
        <circle cx="54" cy="54" r={R} fill="none" stroke="#1c2947" strokeWidth="8" />
        <circle cx="54" cy="54" r={R} fill="none" stroke={color} strokeWidth="8"
          strokeLinecap="round" strokeDasharray={`${(clamped / 100) * C} ${C}`}
          style={{ transition: 'stroke-dasharray .6s ease, stroke .4s', filter: `drop-shadow(0 0 6px ${color}55)` }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <span className="mono text-[26px] font-bold" style={{ color }}>{score ?? '—'}</span>
        <span className="text-[8.5px] tracking-[0.16em] text-slate-500 mt-0.5">{label || '/100'}</span>
      </div>
    </div>
  )
}

export function BandChip({ score }) {
  const band = riskBand(score ?? 0)
  const cls = band === 'CRITICAL' ? 'tier-block' : band === 'HIGH' ? 'text-orange-300 bg-orange-500/10 border-orange-500/30'
    : band === 'MEDIUM' ? 'tier-stepup' : 'tier-allow'
  return <span className={`chip border ${cls}`}>{band}</span>
}

export function ShapBars({ shap = [], max = 6, compact = false }) {
  const rows = shap.slice(0, max)
  if (!rows.length) {
    return <div className="text-[11.5px] text-slate-500">No SHAP recorded for this case.</div>
  }
  const peak = Math.max(...rows.map((r) => Math.abs(r.contribution_pct || r.shap || 0)), 1)
  return (
    <div className={`space-y-${compact ? '1.5' : '2.5'}`}>
      {rows.map((r) => {
        const val = r.contribution_pct ?? 0
        const w = Math.min(100, (Math.abs(val) / peak) * 100)
        const positive = (r.direction || (val >= 0 ? 'up' : 'down')) === 'up'
        return (
          <div key={r.feature}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="truncate text-[11.5px] text-slate-300">{r.label || r.feature}</span>
              <span className={`mono shrink-0 text-[11px] font-semibold ${positive ? 'text-danger-soft' : 'text-ok-soft'}`}>
                {positive ? '+' : '−'}{Math.abs(val).toFixed(1)}%
              </span>
            </div>
            <div className={`mt-1 h-[6px] w-full rounded-full bg-ink-750 overflow-hidden ${compact ? 'opacity-90' : ''}`}>
              <div className="h-full rounded-full transition-all duration-500"
                style={{ width: `${w}%`, background: positive ? 'linear-gradient(90deg,#7f1d1d,#ef4444)' : 'linear-gradient(90deg,#065f46,#10b981)' }} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function Sparkline({ values = [], height = 34, color = '#38bdf8' }) {
  if (!values.length) return null
  const max = Math.max(...values, 0.0001)
  const min = Math.min(...values, 0)
  const w = 120
  const pts = values.map((v, i) => {
    const x = (i / Math.max(values.length - 1, 1)) * w
    const y = height - ((v - min) / Math.max(max - min, 0.0001)) * (height - 4) - 2
    return `${x.toFixed(1)},${y.toFixed(1)}`
  }).join(' ')
  return (
    <svg viewBox={`0 0 ${w} ${height}`} width="120" height={height} className="overflow-visible">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
      <polyline points={`0,${height} ${pts} ${w},${height}`} fill={`${color}18`} stroke="none" />
    </svg>
  )
}

export function StatCard({ label, value, sub, tone = 'default', icon }) {
  const tones = {
    default: 'text-slate-100', ok: 'text-ok-soft', warn: 'text-warn-soft',
    danger: 'text-danger-soft', accent: 'text-accent',
  }
  return (
    <div className="panel p-3.5">
      <div className="flex items-center justify-between">
        <div className="stat-label">{label}</div>
        {icon}
      </div>
      <div className={`mt-1.5 mono text-[22px] font-bold leading-none ${tones[tone]}`}>{value}</div>
      {sub && <div className="mt-1.5 text-[10.5px] leading-snug text-slate-500">{sub}</div>}
    </div>
  )
}

export function Empty({ children }) {
  return <div className="flex h-full items-center justify-center text-[12px] text-slate-600">{children}</div>
}

export function Spinner() {
  return (
    <div className="flex h-full items-center justify-center">
      <div className="h-5 w-5 animate-spin rounded-full border-2 border-ink-700 border-t-accent" />
    </div>
  )
}
