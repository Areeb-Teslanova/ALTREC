import React, { useEffect, useRef, useState } from 'react'
import { useAlt } from '../App.jsx'
import { api } from '../lib/api.js'
import { inr, inrCompact, ms, riskColor } from '../lib/format.js'
import { RiskRing, ShapBars, TierChip } from '../components/ui.jsx'

const SCENARIO_META = {
  normal: { icon: '✓', desc: 'Established user → familiar merchant', tone: 'ok' },
  burst: { icon: '⚡', desc: '5 rapid transfers to first-time payees', tone: 'warn' },
  mule: { icon: '🕸', desc: 'Pay a collector from the mule ring network', tone: 'danger' },
  ato: { icon: '🔓', desc: 'New device + remote-access beacon + odd hour', tone: 'danger' },
  authorised: { icon: '🎭', desc: 'Victim screen-sharing with "bank support"', tone: 'warn' },
  dormant: { icon: '🌙', desc: 'Months-dormant account suddenly moves money', tone: 'warn' },
}

export default function Simulator() {
  const { toast, inspectNode } = useAlt()
  const [cat, setCat] = useState(null)
  const [scenario, setScenario] = useState('normal')
  const [sender, setSender] = useState('')
  const [receiver, setReceiver] = useState('')
  const [amount, setAmount] = useState('')
  const [device, setDevice] = useState('')
  const [beacon, setBeacon] = useState(0)
  const [phase, setPhase] = useState('idle') // idle | sending | done
  const [result, setResult] = useState(null)
  const [history, setHistory] = useState([])
  const [secondsIn, setSecondsIn] = useState(0)
  const timer = useRef(null)

  useEffect(() => {
    api.scenarios().then((c) => {
      setCat(c)
      applyScenario('normal', c)
    }).catch(() => {})
  }, [])

  const applyScenario = (key, c = cat) => {
    if (!c || !c[key]) return
    const s = c[key]
    setScenario(key)
    setSender(s.sender)
    setReceiver(s.receiver_vpa)
    setAmount(String(s.amount))
    setDevice(s.device_id)
    setBeacon(s.behaviour?.risk_beacon || 0)
    setResult(null)
    setPhase('idle')
  }

  const send = async () => {
    if (!sender || !receiver || !amount) return
    setPhase('sending')
    setResult(null)
    setSecondsIn(0)
    const started = performance.now()
    timer.current = setInterval(() => setSecondsIn(((performance.now() - started) / 1000)), 60)
    try {
      const r = await api.preflight({
        sender, receiver_vpa: receiver, amount: Number(amount), device_id: device,
        behaviour: { risk_beacon: Number(beacon) || 0 },
      })
      clearInterval(timer.current)
      setResult(r)
      setHistory((h) => [r, ...h].slice(0, 12))
      setPhase('done')
      toast(`Pre-flight: ${r.tier} · ${r.risk_score}/100 · decided in ${ms(r.latency_ms)}`,
        r.tier === 'BLOCK' ? 'danger' : r.tier === 'STEP_UP' ? 'warn' : 'info')
    } catch (e) {
      clearInterval(timer.current)
      setPhase('idle')
      toast(`Payment failed: ${e.message}`, 'danger')
    }
  }

  const fire = async (key) => {
    applyScenario(key)
    try {
      const r = await api.simulate(key)
      const last = r.results[r.results.length - 1]
      setResult(last)
      setHistory((h) => [last, ...h].slice(0, 12))
      setPhase('done')
      toast(`${r.label} → ${last.tier} (${last.risk_score}/100)`, last.tier === 'BLOCK' ? 'danger' : last.tier === 'STEP_UP' ? 'warn' : 'info')
    } catch (e) { toast(e.message, 'danger') }
  }

  const meta = SCENARIO_META[scenario] || SCENARIO_META.normal
  const scaledShap = (result?.shap || []).map((x) => ({
    ...x,
    contribution_pct: Math.abs(x.contribution_pct || 0),
    direction: x.direction || ((x.shap || 0) > 0 ? 'up' : 'down'),
  }))

  return (
    <div className="grid grid-cols-12 gap-3 p-3">
      {/* left: simulation panel */}
      <div className="panel col-span-12 lg:col-span-4">
        <div className="border-b border-ink-700/60 px-3.5 py-2.5">
          <span className="text-[12px] font-semibold text-slate-200">Simulation Panel</span>
          <span className="ml-2 text-[10px] text-slate-500">fires /api/preflight with real scoring</span>
        </div>
        <div className="space-y-1.5 p-3">
          {Object.keys(SCENARIO_META).map((key) => (
            <button key={key} onClick={() => fire(key)}
              className={`flex w-full items-center gap-2.5 rounded-lg border p-2 text-left transition-colors
                ${scenario === key ? 'border-accent/50 bg-accent/10' : 'border-ink-700/60 bg-ink-850 hover:bg-ink-800'}`}>
              <span className="text-[15px]">{SCENARIO_META[key].icon}</span>
              <div className="min-w-0 flex-1">
                <div className="text-[11.5px] font-medium text-slate-200">{cat?.[key]?.label || key}</div>
                <div className="truncate text-[9.5px] text-slate-500">{SCENARIO_META[key].desc}</div>
              </div>
              <span className="text-[9px] text-slate-600">▶</span>
            </button>
          ))}
        </div>
        <div className="border-t border-ink-700/60 p-3">
          <div className="panel-title mb-2">Manual payment payload</div>
          <div className="space-y-1.5">
            <label className="block">
              <span className="text-[10px] text-slate-500">Sender UPI ID</span>
              <input className="input mt-0.5" value={sender} onChange={(e) => setSender(e.target.value)} placeholder="user@bank" />
            </label>
            <label className="block">
              <span className="text-[10px] text-slate-500">Payee UPI ID</span>
              <input className="input mt-0.5" value={receiver} onChange={(e) => setReceiver(e.target.value)} placeholder="payee@bank" />
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="block">
                <span className="text-[10px] text-slate-500">Amount (₹)</span>
                <input className="input mt-0.5" type="number" min="1" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <label className="block">
                <span className="text-[10px] text-slate-500">Device fingerprint</span>
                <input className="input mt-0.5" value={device} onChange={(e) => setDevice(e.target.value)} />
              </label>
            </div>
            <label className="block">
              <span className="text-[10px] text-slate-500">Behaviour beacon (remote-access risk) — {Number(beacon).toFixed(2)}</span>
              <input type="range" min="0" max="1" step="0.05" value={beacon}
                onChange={(e) => setBeacon(Number(e.target.value))} className="w-full accent-sky-400" />
            </label>
            <button className="btn-primary w-full" onClick={send} disabled={phase === 'sending'}>
              {phase === 'sending' ? 'Sending to ALTREC…' : 'Pay now →'}
            </button>
          </div>
        </div>
      </div>

      {/* centre: phone */}
      <div className="col-span-12 flex justify-center lg:col-span-4">
        <PhoneScreen
          phase={phase} secondsIn={secondsIn} result={result} meta={meta} deviceShown={device}
          sender={sender} receiver={receiver} amount={amount} onRetry={send} onInspect={inspectNode}
        />
      </div>

      {/* right: verdict detail */}
      <div className="panel col-span-12 lg:col-span-4">
        <div className="border-b border-ink-700/60 px-3.5 py-2.5">
          <span className="text-[12px] font-semibold text-slate-200">Pre-flight Decision</span>
        </div>
        {result ? (
          <div className="space-y-3 p-3.5">
            <div className="flex items-center gap-3">
              <RiskRing score={result.risk_score} size={96} />
              <div>
                <TierChip tier={result.tier} />
                <div className="mt-1.5 text-[10.5px] leading-snug text-slate-500">
                  decided in <span className="mono text-slate-300">{ms(result.latency_ms)}</span><br />
                  calibrated p = {result.risk_probability?.toFixed(3)}
                </div>
                <div className="mt-1 text-[10px] text-slate-600">{result.tx_id}</div>
              </div>
            </div>
            <div className="rounded-lg border border-ink-700/60 bg-ink-850 p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-slate-500">Interception reason</div>
              <div className="mt-0.5 text-[11.5px] leading-snug text-slate-300">{result.reason}</div>
            </div>
            <div>
              <div className="panel-title mb-2">SHAP contributions</div>
              <ShapBars shap={scaledShap} max={6} compact />
            </div>
            <button className="btn-ghost w-full text-[11.5px]" onClick={() => onInspect(result.receiver)}>
              Inspect payee in graph →
            </button>
          </div>
        ) : (
          <div className="flex h-[300px] flex-col items-center justify-center gap-2 p-6 text-center">
            <span className="text-[24px]">📡</span>
            <p className="max-w-[240px] text-[11px] leading-relaxed text-slate-500">
              Fire a scenario or enter a payment — the pre-flight API scores it before the PIN
              screen completes, and the verdict appears here and in the analyst dashboard live.
            </p>
          </div>
        )}
        {history.length > 0 && (
          <div className="border-t border-ink-700/60 p-3">
            <div className="panel-title mb-1.5">Session history</div>
            <div className="max-h-[160px] space-y-1 overflow-y-auto">
              {history.map((h) => (
                <div key={h.tx_id} className="flex items-center justify-between rounded-lg border border-ink-700/50 bg-ink-850 px-2 py-1.5 text-[10.5px]">
                  <span className="mono text-slate-400">{h.tx_id}</span>
                  <span className="truncate px-1.5 text-slate-500">{h.receiver}</span>
                  <span className="mono" style={{ color: riskColor(h.risk_score) }}>{h.risk_score}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function PhoneScreen({ phase, secondsIn, result, meta, sender, receiver, amount, deviceShown, onRetry, onInspect }) {
  const tier = result?.tier
  return (
    <div className="relative w-[300px] shrink-0">
      <div className="rounded-[38px] border border-ink-700 bg-ink-900 p-2.5 shadow-2xl">
        <div className="relative overflow-hidden rounded-[30px] bg-gradient-to-b from-ink-850 to-ink-950 min-h-[560px]">
          {/* status bar */}
          <div className="flex items-center justify-between px-5 pt-3 text-[9.5px] text-slate-500">
            <span>9:41</span>
            <span className="flex items-center gap-1">UPI · ALTREC DEMO
              <span className="h-1.5 w-1.5 rounded-full bg-ok-soft" /></span>
          </div>

          {phase !== 'done' && (
            <div className="flex flex-col items-center px-5 pt-8">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-accent/15 border border-accent/40 text-[18px] text-accent">₹</div>
              <div className="mt-3 text-[10px] uppercase tracking-[0.16em] text-slate-500">Paying</div>
              <div className="mt-0.5 max-w-[220px] truncate text-[13px] font-semibold text-slate-100">{receiver || 'payee@upi'}</div>
              <div className="mono mt-3 text-[26px] font-bold text-slate-50">{amount ? inr(Number(amount)) : '₹—'}</div>
              <div className="mt-4 w-full space-y-1.5 rounded-xl border border-ink-700/70 bg-ink-900/70 p-2.5 text-[10px]">
                <div className="flex justify-between"><span className="text-slate-500">From</span><span className="max-w-[150px] truncate text-slate-300">{sender || '—'}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Device</span><span className="max-w-[150px] truncate font-mono text-[9px] text-slate-300">{deviceShown || 'fingerprint sent'}</span></div>
                <div className="flex justify-between"><span className="text-slate-500">Scenario</span><span className="text-slate-300">{meta?.desc}</span></div>
              </div>

              <div className="mt-6 flex flex-col items-center">
                {phase === 'sending' ? (
                  <>
                    <div className="relative h-12 w-12">
                      <div className="absolute inset-0 animate-spin rounded-full border-2 border-ink-700 border-t-accent" />
                    </div>
                    <div className="mt-3 text-[10.5px] text-slate-400">Pre-flight risk check…</div>
                    <div className="mono mt-1 text-[9.5px] text-slate-600">{secondsIn.toFixed(2)} s elapsed · scoring before PIN auth</div>
                  </>
                ) : (
                  <>
                    <div className="flex items-end gap-1">
                      {[1, 2, 3, 4].map((i) => (
                        <span key={i} className="h-2.5 w-2.5 rounded-full bg-slate-600" />
                      ))}
                    </div>
                    <div className="mt-2 text-[9.5px] text-slate-500">Tap “Pay now” in the simulation panel</div>
                  </>
                )}
              </div>
              <button className="mt-auto mb-6 mt-10 w-full rounded-xl bg-accent/15 border border-accent/40 py-2.5 text-[12px] font-semibold text-accent"
                onClick={onRetry} disabled={phase === 'sending'}>
                {phase === 'sending' ? '…' : 'Send payment'}
              </button>
            </div>
          )}

          {phase === 'done' && result && (
            <div className="flex h-full flex-col items-center px-5 pt-10">
              <div className={`flex h-16 w-16 items-center justify-center rounded-full border-2 text-[24px]
                ${tier === 'ALLOW' ? 'border-ok/50 bg-ok/10 text-ok-soft' : tier === 'STEP_UP' ? 'border-warn/50 bg-warn/10 text-warn-soft' : 'border-danger/50 bg-danger/10 text-danger-soft'}`}>
                {tier === 'ALLOW' ? '✓' : tier === 'STEP_UP' ? '⚠' : '⛔'}
              </div>
              <div className={`mt-3 text-[15px] font-bold ${tier === 'ALLOW' ? 'text-ok-soft' : tier === 'STEP_UP' ? 'text-warn-soft' : 'text-danger-soft'}`}>
                {tier === 'ALLOW' ? 'Payment approved' : tier === 'STEP_UP' ? 'Verification required' : 'Payment blocked'}
              </div>
              <div className="mt-1 text-center text-[10.5px] leading-snug text-slate-400">
                {tier === 'ALLOW' && 'Settles instantly — risk ' + result.risk_score + '/100.'}
                {tier === 'STEP_UP' && 'Step-up PIN + liveness requested. Risk ' + result.risk_score + '/100.'}
                {tier === 'BLOCK' && 'Intercepted before settlement. Funds stay with you. Risk ' + result.risk_score + '/100.'}
              </div>
              <div className="mono mt-3 text-[22px] font-bold text-slate-100">{inr(Number(amount))}</div>
              <div className="mt-0.5 max-w-[230px] truncate text-[10.5px] text-slate-500">to {result.receiver}</div>

              <div className="mt-4 w-full rounded-xl border border-ink-700/70 bg-ink-900/70 p-2.5">
                <div className="text-[9px] uppercase tracking-[0.14em] text-slate-500">Why</div>
                <div className="mt-1 space-y-1">
                  {(result.reason_codes || []).slice(0, 3).map((rc) => (
                    <div key={rc.code} className="flex items-start gap-1.5 text-[9.5px] leading-snug text-slate-400">
                      <span className={`mt-[3px] h-1 w-1 shrink-0 rounded-full ${tier === 'BLOCK' ? 'bg-danger-soft' : tier === 'STEP_UP' ? 'bg-warn-soft' : 'bg-ok-soft'}`} />
                      {rc.reason}
                    </div>
                  ))}
                </div>
                <div className="mt-1.5 border-t border-ink-700/60 pt-1.5 text-[9px] text-slate-600">
                  decided in {ms(result.latency_ms)} · {result.tx_id}
                </div>
              </div>

              <button className="mt-auto mb-6 w-full rounded-xl border border-ink-700 py-2.5 text-[11.5px] font-semibold text-slate-300"
                onClick={() => onInspect(result.receiver)}>
                This payee is under investigation →
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="absolute -bottom-2 left-1/2 h-1 w-24 -translate-x-1/2 rounded-full bg-ink-700" />
    </div>
  )
}
