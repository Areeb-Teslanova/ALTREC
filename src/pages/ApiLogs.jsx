import React, { useEffect, useState } from 'react'
import { api } from '../lib/api.js'

const ENDPOINTS = [
  ['POST', '/api/preflight', 'Score a payment before PIN auth; returns risk, tier, SHAP, latency'],
  ['GET', '/api/graph', 'Cytoscape-ready graph: nodes, directed edges, mule-ring clusters'],
  ['POST', '/api/report-fraud', 'Confirm fraud on a node → risk propagates downstream with decay'],
  ['POST', '/api/flag-mule-ring', 'Flag a suspected ring → seed risk on all members'],
  ['POST', '/api/override-allow', 'Analyst override for false positives'],
  ['GET', '/api/export-evidence', 'SHA-256 hashed evidence bundle for a case'],
  ['GET', '/api/blacklist/shared', 'Shared hashed mule-VPA registry (cross-institution)'],
  ['GET', '/api/blacklist/check?vpa=', 'Check membership via hash comparison only'],
  ['GET', '/api/metrics', 'Measured precision / recall / FPR / latency'],
  ['GET', '/api/xai/global', 'Global XGBoost feature importance'],
  ['GET', '/api/xai/explain/{tx_id}', 'Per-transaction SHAP explanation'],
  ['GET', '/api/stream', 'SSE live feed (transactions + risk propagation)'],
]

export default function ApiLogs() {
  const [logs, setLogs] = useState([])
  const [showCurl, setShowCurl] = useState(false)

  useEffect(() => {
    const load = () => api.logs().then(setLogs).catch(() => {})
    load()
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [])

  const typical = logs.length ? (logs.reduce((a, l) => a + l.duration_ms, 0) / logs.length).toFixed(2) : '—'

  return (
    <div className="grid grid-cols-12 gap-3 p-3">
      <div className="panel col-span-12 lg:col-span-7 overflow-hidden">
        <div className="flex items-center justify-between border-b border-ink-700/60 px-3.5 py-2.5">
          <span className="text-[12px] font-semibold text-slate-200">API Integration — endpoints</span>
          <button className="text-[10.5px] text-accent hover:underline" onClick={() => setShowCurl((v) => !v)}>
            {showCurl ? 'hide' : 'show'} curl example
          </button>
        </div>
        {showCurl && (
          <pre className="overflow-x-auto border-b border-ink-700/60 bg-ink-950/70 p-3 font-mono text-[10px] leading-relaxed text-slate-400">{`curl -X POST http://localhost:8000/api/preflight \\
  -H "Content-Type: application/json" \\
  -d '{
    "sender": "priya2@okaxis",
    "receiver_vpa": "<collector-from-api/scenarios>",
    "amount": 48500,
    "device_id": "dev_priya2_555",
    "behaviour": { "risk_beacon": 0.0 }
  }'`}</pre>
        )}
        <div className="max-h-[520px] divide-y divide-ink-800 overflow-y-auto">
          {ENDPOINTS.map(([method, path, desc]) => (
            <div key={method + path} className="flex items-start gap-2 px-3.5 py-2">
              <span className={`mt-0.5 w-10 shrink-0 text-center text-[9px] font-bold ${method === 'GET' ? 'text-accent' : 'text-warn-soft'}`}>{method}</span>
              <div className="min-w-0">
                <div className="mono text-[11px] text-slate-300">{path}</div>
                <div className="text-[10px] leading-snug text-slate-500">{desc}</div>
              </div>
            </div>
          ))}
        </div>
        <div className="border-t border-ink-700/60 px-3.5 py-2 text-[10px] text-slate-500">
          Full OpenAPI spec at <span className="mono text-accent">/docs</span> · typical request {typical} ms (last {logs.length} calls)
        </div>
      </div>

      <div className="panel col-span-12 lg:col-span-5 overflow-hidden">
        <div className="border-b border-ink-700/60 px-3.5 py-2.5">
          <span className="text-[12px] font-semibold text-slate-200">Request log</span>
          <span className="ml-2 text-[10px] text-slate-500">live · {logs.length} entries</span>
        </div>
        <div className="max-h-[560px] overflow-y-auto">
          <table className="w-full text-[10.5px]">
            <thead className="sticky top-0 bg-ink-900">
              <tr className="text-[9px] uppercase tracking-wider text-slate-500">
                <th className="px-3 py-1 text-left font-semibold">Time</th>
                <th className="px-1 py-1 text-left font-semibold">Method</th>
                <th className="px-1 py-1 text-left font-semibold">Path</th>
                <th className="px-1 py-1 text-right font-semibold">Status</th>
                <th className="px-3 py-1 text-right font-semibold">Duration</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-800/70">
              {logs.map((l, i) => (
                <tr key={i} className="mono">
                  <td className="px-3 py-1 text-slate-500">{l.ts}</td>
                  <td className="px-1 py-1 text-accent">{l.method}</td>
                  <td className="max-w-[180px] truncate px-1 py-1 text-slate-400">{l.path}</td>
                  <td className={`px-1 py-1 text-right ${l.status < 400 ? 'text-ok-soft' : 'text-danger-soft'}`}>{l.status}</td>
                  <td className="px-3 py-1 text-right text-slate-400">{l.duration_ms.toFixed(1)}ms</td>
                </tr>
              ))}
              {!logs.length && <tr><td colSpan={5} className="p-4 text-center text-slate-600">No requests yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
