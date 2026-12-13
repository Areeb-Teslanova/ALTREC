// Formatting helpers — every value rendered in the UI originates from the API.

export const inr = (n) => {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—'
  const v = Number(n)
  return new Intl.NumberFormat('en-IN', {
    style: 'currency', currency: 'INR', maximumFractionDigits: v < 100 ? 2 : 0,
  }).format(v)
}

export const inrCompact = (n) => {
  if (n === null || n === undefined) return '—'
  const v = Number(n)
  if (v >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`
  if (v >= 1e5) return `₹${(v / 1e5).toFixed(2)} L`
  if (v >= 1e3) return `₹${(v / 1e3).toFixed(1)}K`
  return `₹${v.toFixed(0)}`
}

export const pct = (p, digits = 1) =>
  p === null || p === undefined ? '—' : `${(Number(p) * 100).toFixed(digits)}%`

export const ms = (v) => (v === null || v === undefined ? '—' : `${Number(v).toFixed(1)} ms`)

export const shortVpa = (vpa, n = 18) => {
  if (!vpa) return '—'
  return vpa.length > n ? `${vpa.slice(0, n - 1)}…` : vpa
}

export const tierMeta = (tier) => ({
  ALLOW: { label: 'ALLOW', cls: 'tier-allow', text: 'Allowed', dot: 'bg-ok-soft' },
  STEP_UP: { label: 'STEP-UP', cls: 'tier-stepup', text: 'Challenge · Step-Up PIN', dot: 'bg-warn-soft' },
  BLOCK: { label: 'BLOCK', cls: 'tier-block', text: 'Intercepted & Blocked', dot: 'bg-danger-soft' },
}[tier] || { label: tier, cls: 'tier-allow', text: tier, dot: 'bg-slate-400' })

export const riskColor = (score) => {
  if (score >= 85) return '#ef4444'
  if (score >= 60) return '#f97316'
  if (score >= 35) return '#f59e0b'
  return '#10b981'
}

export const riskBand = (score) =>
  score >= 85 ? 'CRITICAL' : score >= 60 ? 'HIGH' : score >= 35 ? 'MEDIUM' : 'LOW'

export const timeHM = (iso) => {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleTimeString('en-IN', {
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    })
  } catch { return '—' }
}

export const timeFull = (iso) => {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }) + ' IST'
  } catch { return '—' }
}
