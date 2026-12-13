import React, { useEffect, useState } from 'react'
import { api } from '../lib/api.js'
import { useAlt } from '../App.jsx'
import { pct } from '../lib/format.js'

export default function RulePolicies() {
  const [rules, setRules] = useState(null)
  const { metrics } = useAlt()

  useEffect(() => { api.rules().then(setRules).catch(() => {}) }, [])

  const op = rules?.operating_points
  const m = metrics?.model?.test

  return (
    <div className="grid grid-cols-12 gap-3 p-3">
      <div className="panel col-span-12 lg:col-span-7">
        <div className="border-b border-ink-700/60 px-3.5 py-2.5">
          <span className="text-[12px] font-semibold text-slate-200">Decision Tiers</span>
          <span className="ml-2 text-[10px] text-slate-500">thresholds tuned on a held-out calibration slice</span>
        </div>
        <div className="space-y-2.5 p-3.5">
          {(rules?.tiers || []).map((t) => (
            <div key={t.tier} className={`rounded-xl border p-3 ${
              t.tier === 'ALLOW' ? 'border-ok/25 bg-ok/5' :
              t.tier === 'STEP_UP' ? 'border-warn/25 bg-warn/5' : 'border-danger/25 bg-danger/5'}`}>
              <div className="flex items-center justify-between">
                <span className={`text-[12.5px] font-bold ${t.tier === 'ALLOW' ? 'text-ok-soft' : t.tier === 'STEP_UP' ? 'text-warn-soft' : 'text-danger-soft'}`}>{t.tier}</span>
                <span className="mono text-[11px] text-slate-400">{t.range}</span>
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">Action: {t.action}</div>
            </div>
          ))}
          <p className="text-[10px] leading-snug text-slate-500">{rules?.policy_note}</p>
        </div>
      </div>

      <div className="panel col-span-12 lg:col-span-5">
        <div className="border-b border-ink-700/60 px-3.5 py-2.5">
          <span className="text-[12px] font-semibold text-slate-200">Hard Rules (interpretable guardrails)</span>
        </div>
        <div className="divide-y divide-ink-800">
          {(rules?.hard_rules || []).map((r) => (
            <div key={r.code} className="px-3.5 py-2.5">
              <div className="flex items-center justify-between">
                <span className="mono text-[11.5px] font-semibold text-accent">{r.code}</span>
                <span className={`chip border ${r.active ? 'tier-allow' : 'text-slate-500 border-ink-700'}`}>{r.active ? 'ACTIVE' : 'OFF'}</span>
              </div>
              <div className="mt-0.5 text-[10.5px] text-slate-400">{r.description}</div>
              <div className="mt-1 text-[10px] text-slate-500">→ {r.action}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="panel col-span-12 lg:col-span-6">
        <div className="border-b border-ink-700/60 px-3.5 py-2.5">
          <span className="panel-title">False-positive economics</span>
        </div>
        <div className="grid grid-cols-2 gap-2 p-3.5">
          <Metric label="FPR at step-up threshold" value={pct(m?.false_positive_rate)} tone="ok" />
          <Metric label="Block-tier precision" value={pct(m?.block_precision)} tone="ok" />
          <Metric label="Fraud recall (step-up+)" value={pct(m?.recall)} tone="ok" />
          <Metric label="Operating threshold (step-up)" value={op ? op.step_up.toFixed(2) : '—'} />
        </div>
        <p className="px-3.5 pb-3 text-[10px] leading-snug text-slate-500">
          False positives are measured against a synthetic legitimate population. Friction is
          concentrated: only flows above the step-up threshold trigger a challenge, and analysts
          can override any block (“Override & Allow”) — that feedback loop is the false-positive valve.
        </p>
      </div>

      <div className="panel col-span-12 lg:col-span-6">
        <div className="border-b border-ink-700/60 px-3.5 py-2.5">
          <span className="panel-title">Cross-institution blacklist policy</span>
        </div>
        <div className="space-y-2 p-3.5 text-[11px] leading-relaxed text-slate-400">
          <p>
            Each institution hashes mule VPAs with a shared salt (<span className="mono text-slate-300">sha256(salt:vpa)</span>)
            and publishes only digests to the registry. Lookups happen before scoring.
          </p>
          <div className="rounded-lg border border-ink-700/60 bg-ink-850 p-2.5 text-[10.5px]">
            <div className="flex justify-between"><span className="text-slate-500">Algorithm</span><span className="mono text-slate-300">SHA-256 (salted)</span></div>
            <div className="flex justify-between"><span className="text-slate-500">Shared fields</span><span className="text-slate-300">hash · risk band · report date</span></div>
            <div className="flex justify-between"><span className="text-slate-500">Never shared</span><span className="text-slate-300">raw VPA, PII, amounts</span></div>
            <div className="flex justify-between"><span className="text-slate-500">Endpoint</span><span className="mono text-slate-300">GET /api/blacklist/shared</span></div>
          </div>
          <p className="text-[10px] text-slate-500">
            This answers “limited inter-institution data sharing” without needing full data
            federation — institutions gain coverage against known mule VPAs while privacy is preserved.
          </p>
        </div>
      </div>
    </div>
  )
}

function Metric({ label, value, tone = 'default' }) {
  return (
    <div className="rounded-lg border border-ink-700/60 bg-ink-850 p-2.5">
      <div className="text-[9.5px] uppercase tracking-wider text-slate-500">{label}</div>
      <div className={`mono mt-0.5 text-[17px] font-bold ${tone === 'ok' ? 'text-ok-soft' : 'text-slate-200'}`}>{value}</div>
    </div>
  )
}
