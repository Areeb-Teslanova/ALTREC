import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { api, subscribeStream } from './lib/api.js'
import Header from './components/Header.jsx'
import Sidebar from './components/Sidebar.jsx'
import Overview from './pages/Overview.jsx'
import Topology from './pages/Topology.jsx'
import InterceptQueue from './pages/InterceptQueue.jsx'
import MuleInvestigator from './pages/MuleInvestigator.jsx'
import XaiDiagnostics from './pages/XaiDiagnostics.jsx'
import RulePolicies from './pages/RulePolicies.jsx'
import ApiLogs from './pages/ApiLogs.jsx'
import Simulator from './pages/Simulator.jsx'

class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null } }
  static getDerivedStateFromError(error) { return { error } }
  componentDidCatch(error, info) { console.error('ALTREC view error:', error, info) }
  render() {
    if (this.state.error) {
      return (
        <div className="m-3 rounded-xl border border-danger/30 bg-danger/5 p-5 text-[12px] text-slate-300">
          <div className="font-semibold text-danger-soft">This view hit an error.</div>
          <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-[10.5px] text-slate-500">{String(this.state.error?.stack || this.state.error)}</pre>
          <button className="btn-ghost mt-3" onClick={() => this.setState({ error: null })}>Retry view</button>
        </div>
      )
    }
    return this.props.children
  }
}

const AltrecCtx = createContext(null)
export const useAlt = () => useContext(AltrecCtx)

const PAGES = {
  overview: Overview,
  topology: Topology,
  queue: InterceptQueue,
  mules: MuleInvestigator,
  xai: XaiDiagnostics,
  rules: RulePolicies,
  logs: ApiLogs,
  simulator: Simulator,
}

export default function App() {
  const [page, setPage] = useState('overview')
  const [health, setHealth] = useState(null)
  const [metrics, setMetrics] = useState(null)
  const [stream, setStream] = useState([])
  const [graph, setGraph] = useState(null)
  const [graphVersion, setGraphVersion] = useState(0)
  const [liveStatus, setLiveStatus] = useState('connecting')
  const [selectedNode, setSelectedNode] = useState(null)
  const [toasts, setToasts] = useState([])
  const [pulseNode, setPulseNode] = useState(null)
  const streamRef = useRef([])

  const toast = useCallback((msg, kind = 'info') => {
    const id = Math.random().toString(36).slice(2)
    setToasts((t) => [...t.slice(-3), { id, msg, kind }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5200)
  }, [])

  const refreshGraph = useCallback(async () => {
    try {
      const g = await api.graph()
      setGraph(g)
      setGraphVersion((v) => v + 1)
    } catch (e) { console.warn('graph refresh failed', e) }
  }, [])

  const refreshMetrics = useCallback(async () => {
    try { setMetrics(await api.metrics()) } catch (e) { console.warn(e) }
  }, [])

  // boot
  useEffect(() => {
    let live = true
    const boot = async () => {
      const [h, s] = await Promise.all([api.health().catch(() => null), api.streamRecent(50).catch(() => [])])
      if (!live) return
      setHealth(h)
      streamRef.current = s
      setStream(s)
      await Promise.all([refreshGraph(), refreshMetrics()])
    }
    boot()
    const t1 = setInterval(() => api.health().then(setHealth).catch(() => {}), 5000)
    const t2 = setInterval(refreshMetrics, 8000)
    return () => { live = false; clearInterval(t1); clearInterval(t2) }
  }, [refreshGraph, refreshMetrics])

  // SSE live stream
  useEffect(() => {
    const unsub = subscribeStream((type, data) => {
      if (type === 'transaction') {
        streamRef.current = [data, ...streamRef.current].slice(0, 220)
        setStream([...streamRef.current])
        if (data.tier === 'BLOCK') {
          toast(`⛔ ${data.tx_id}: ${data.receiver} blocked — ${data.reason}`, 'danger')
        }
      } else if (type === 'risk_propagation') {
        setGraphVersion((v) => v + 1)
        setPulseNode({ node: data.node, ts: Date.now() })
        toast(`⚠ Fraud confirmed on ${data.node} — risk propagated to ${data.affected.length} downstream node${data.affected.length === 1 ? '' : 's'}`, 'warn')
        refreshGraph()
        api.health().then(setHealth).catch(() => {})
      } else if (type === 'mule_ring_flagged') {
        refreshGraph()
        toast(`Mule ring flag applied to ${data.nodes.length} nodes`, 'danger')
      } else if (type === 'risk_override') {
        refreshGraph()
      }
    }, setLiveStatus)
    return unsub
  }, [refreshGraph, toast])

  // refresh graph periodically (clusters shift as live tx land)
  useEffect(() => {
    const t = setInterval(refreshGraph, 15000)
    return () => clearInterval(t)
  }, [refreshGraph])

  const inspectNode = useCallback((id) => {
    setSelectedNode(id)
  }, [])

  const ctx = useMemo(() => ({
    health, metrics, stream, graph, graphVersion, liveStatus, selectedNode, pulseNode,
    setPage, inspectNode, refreshGraph, refreshMetrics, toast, setSelectedNode,
  }), [health, metrics, stream, graph, graphVersion, liveStatus, selectedNode, pulseNode,
      refreshGraph, refreshMetrics, toast, inspectNode])

  const Page = PAGES[page] || Overview
  const alertCount = stream.filter((t) => t.tier !== 'ALLOW').length

  return (
    <AltrecCtx.Provider value={ctx}>
      <div className="flex h-screen flex-col overflow-hidden">
        <Header alertCount={alertCount} />
        <div className="flex flex-1 min-h-0">
          <Sidebar page={page} setPage={setPage} alertCount={alertCount} />
          <main className="flex-1 min-w-0 overflow-y-auto">
            <ErrorBoundary key={page}><Page /></ErrorBoundary>
          </main>
        </div>
        <Toasts toasts={toasts} />
      </div>
    </AltrecCtx.Provider>
  )
}

function Toasts({ toasts }) {
  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm">
      {toasts.map((t) => (
        <div key={t.id}
          className={`animate-fade-in rounded-lg border px-3.5 py-2.5 text-[12.5px] shadow-lg backdrop-blur-md
            ${t.kind === 'danger' ? 'bg-danger/15 border-danger/40 text-red-100'
              : t.kind === 'warn' ? 'bg-warn/15 border-warn/40 text-amber-100'
              : 'bg-ink-800/90 border-ink-700 text-slate-200'}`}>
          {t.msg}
        </div>
      ))}
    </div>
  )
}
