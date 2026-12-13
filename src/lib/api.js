// Thin API client — all data comes from the FastAPI backend.

const BASE = import.meta.env.VITE_API_BASE || ''

async function j(path, opts = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    ...opts,
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`${res.status} ${res.statusText} ${body.slice(0, 200)}`)
  }
  return res.json()
}

export const api = {
  health: () => j('/api/health'),
  preflight: (payload) => j('/api/preflight', { method: 'POST', body: JSON.stringify(payload) }),
  graph: () => j('/api/graph'),
  node: (id) => j(`/api/node/${encodeURIComponent(id)}`),
  reportFraud: (node, note = '') =>
    j('/api/report-fraud', { method: 'POST', body: JSON.stringify({ node, note }) }),
  flagMuleRing: (nodes) =>
    j('/api/flag-mule-ring', { method: 'POST', body: JSON.stringify({ nodes }) }),
  overrideAllow: (node) =>
    j('/api/override-allow', { method: 'POST', body: JSON.stringify({ node }) }),
  evidence: (nodes) =>
    j(`/api/export-evidence${nodes && nodes.length ? `?nodes=${encodeURIComponent(nodes.join(','))}` : ''}`),
  metrics: () => j('/api/metrics'),
  perArchetype: () => j('/api/metrics/per-archetype'),
  xaiGlobal: () => j('/api/xai/global'),
  xaiExplain: (txId) => j(`/api/xai/explain/${encodeURIComponent(txId)}`),
  blacklist: () => j('/api/blacklist/shared'),
  blacklistCheck: (vpa) => j(`/api/blacklist/check?vpa=${encodeURIComponent(vpa)}`),
  rules: () => j('/api/rules'),
  logs: () => j('/api/logs'),
  search: (q) => j(`/api/search?q=${encodeURIComponent(q)}`),
  scenarios: () => j('/api/scenarios'),
  simulate: (name) => j(`/api/simulate/${name}`, { method: 'POST' }),
  streamRecent: (limit = 40) => j(`/api/stream/recent?limit=${limit}`),
}

export function subscribeStream(onEvent, onStatus) {
  const es = new EventSource(`${BASE}/api/stream`)
  es.addEventListener('hello', () => onStatus?.('connected'))
  es.addEventListener('transaction', (e) => onEvent?.('transaction', JSON.parse(e.data)))
  es.addEventListener('risk_propagation', (e) => onEvent?.('risk_propagation', JSON.parse(e.data)))
  es.addEventListener('mule_ring_flagged', (e) => onEvent?.('mule_ring_flagged', JSON.parse(e.data)))
  es.addEventListener('risk_override', (e) => onEvent?.('risk_override', JSON.parse(e.data)))
  es.onerror = () => onStatus?.('reconnecting')
  return () => es.close()
}
