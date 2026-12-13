import React, { useEffect, useRef, useState } from 'react'
import { useAlt } from '../App.jsx'
import { api } from '../lib/api.js'
import { ms } from '../lib/format.js'

function Logo() {
  return (
    <div className="flex items-center gap-2.5 select-none">
      <div className="relative h-9 w-9 rounded-lg bg-gradient-to-br from-accent/25 to-accent/5 border border-accent/30 flex items-center justify-center shadow-glow">
        <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="#38bdf8" strokeWidth="1.8">
          <path d="M12 3l7.5 4.2v5.2c0 4.6-3.1 7.8-7.5 8.8-4.4-1-7.5-4.2-7.5-8.8V7.2L12 3z" strokeLinejoin="round" />
          <path d="M8.6 12.2l2.4 2.4 4.6-5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-ok-soft animate-pulse" />
      </div>
      <div className="leading-tight">
        <div className="text-[15px] font-bold tracking-[0.18em] text-slate-100">ALTREC</div>
        <div className="text-[9.5px] font-medium tracking-wide text-slate-500">TEAM GAMMA ZERO · SphinX 2026</div>
      </div>
    </div>
  )
}

function StatusPill({ dot, label, value, tone = 'ok' }) {
  const tones = {
    ok: { text: 'text-ok-soft', ring: 'border-ok/25 bg-ok/5' },
    warn: { text: 'text-warn-soft', ring: 'border-warn/25 bg-warn/5' },
    danger: { text: 'text-danger-soft', ring: 'border-danger/25 bg-danger/5' },
  }[tone]
  return (
    <div className={`hidden md:flex items-center gap-2 rounded-lg border px-2.5 py-1.5 ${tones.ring}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${dot} animate-pulse`} />
      <div className="leading-none">
        <div className="text-[10px] font-semibold text-slate-300">{label}</div>
        <div className={`mt-0.5 text-[10.5px] mono ${tones.text}`}>{value}</div>
      </div>
    </div>
  )
}

export default function Header({ alertCount }) {
  const { health, liveStatus, inspectNode, toast } = useAlt()
  const [q, setQ] = useState('')
  const [results, setResults] = useState(null)
  const [open, setOpen] = useState(false)
  const boxRef = useRef(null)
  const timer = useRef(null)

  useEffect(() => {
    const onClick = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
  }, [])

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current)
    if (!q.trim()) { setResults(null); return }
    timer.current = setTimeout(async () => {
      try { setResults(await api.search(q)); setOpen(true) } catch { /* noop */ }
    }, 220)
  }, [q])

  const openNode = (id) => {
    setOpen(false)
    inspectNode(id)
    toast(`Inspecting ${id}`)
  }

  const p50 = health?.preflight_api?.p50_ms

  return (
    <header className="relative z-40 flex h-[60px] shrink-0 items-center gap-4 border-b border-ink-700/70 bg-ink-900/85 px-4 backdrop-blur-md">
      <Logo />
      <div className="hidden lg:block h-6 w-px bg-ink-700" />
      <div className="hidden lg:block text-[11px] leading-tight text-slate-500">
        UPI FRAUD INTERCEPTION
        <div className="text-slate-600">&amp; GRAPH INTELLIGENCE</div>
      </div>

      {/* search */}
      <div className="relative mx-auto w-full max-w-md" ref={boxRef}>
        <svg viewBox="0 0 24 24" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" fill="none" stroke="currentColor" strokeWidth="2">
          <circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" strokeLinecap="round" />
        </svg>
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={() => results && setOpen(true)}
          placeholder="Search UPI ID / VPA / transaction / device fingerprint…"
          className="input pl-9 pr-14 h-9 bg-ink-950/80"
        />
        <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-ink-700 px-1.5 py-0.5 text-[9.5px] text-slate-500">⌘K</span>
        {open && results && (
          <div className="absolute mt-2 w-full overflow-hidden rounded-xl border border-ink-700 bg-ink-900/98 shadow-2xl">
            {results.blacklist_match && (
              <div className="border-b border-ink-800 bg-danger/10 px-3 py-2 text-[11.5px] text-danger-soft">
                ⚠ This VPA matches the shared hashed mule blacklist
              </div>
            )}
            {results.nodes.length > 0 && (
              <div className="px-3 pt-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Entities</div>
            )}
            {results.nodes.slice(0, 6).map((n) => (
              <button key={n} onClick={() => openNode(n)}
                className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-[12px] text-slate-300 hover:bg-ink-800">
                <span className="h-1.5 w-1.5 rounded-full bg-accent/70" />{n}
              </button>
            ))}
            {results.transactions.length > 0 && (
              <div className="px-3 pt-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Transactions</div>
            )}
            {results.transactions.slice(0, 5).map((t) => (
              <div key={t.tx_id} className="flex items-center justify-between px-3 py-1.5 text-[11.5px] text-slate-400">
                <span className="mono">{t.tx_id}</span>
                <span className="truncate px-1">{t.sender} → {t.receiver}</span>
              </div>
            ))}
            {!results.nodes.length && !results.transactions.length && (
              <div className="px-3 py-3 text-[12px] text-slate-500">No matches in the live window.</div>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2">
        <StatusPill dot={liveStatus === 'connected' ? 'bg-ok-soft' : 'bg-warn-soft'}
          label="LIVE STREAM" value={liveStatus === 'connected' ? 'SSE connected' : liveStatus}
          tone={liveStatus === 'connected' ? 'ok' : 'warn'} />
        <StatusPill dot="bg-ok-soft" label="PRE-FLIGHT API"
          value={health ? `ACTIVE · p50 ${ms(p50)}` : '…'} />
        <StatusPill dot="bg-accent" label="RISK ENGINE" value="XGBoost + SHAP" tone="ok" />
        {alertCount > 0 && (
          <span className="chip tier-block hidden sm:inline-flex">⚠ {alertCount} alerts</span>
        )}
        <div className="ml-1 flex items-center gap-2 border-l border-ink-700 pl-3">
          <div className="flex h-7 w-7 items-center justify-center rounded-full bg-ink-750 border border-ink-700 text-[11px] font-bold text-accent">AN</div>
          <div className="hidden xl:block leading-none">
            <div className="text-[11px] font-semibold text-slate-300">Analyst</div>
            <div className="text-[9.5px] text-slate-500">Fraud Ops</div>
          </div>
        </div>
      </div>
    </header>
  )
}
