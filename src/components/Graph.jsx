import React, { useEffect, useMemo, useRef, useState } from 'react'
import cytoscape from 'cytoscape'
import fcose from 'cytoscape-fcose'
import { riskColor } from '../lib/format.js'

cytoscape.use(fcose)

const TOOLS = [
  { id: 'pan', label: 'Pan' },
  { id: 'zoom', label: 'Zoom' },
  { id: 'force', label: 'Force Physics' },
  { id: 'cluster', label: 'Cluster View' },
  { id: 'risk', label: 'Risk Overlay' },
  { id: 'filter', label: 'Node Filter' },
]

export default function Graph({ data, selectedId, onSelect, pulseNode, onFlagRing }) {
  const containerRef = useRef(null)
  const cyRef = useRef(null)
  const [tool, setTool] = useState({ pan: true, zoom: true, force: true, cluster: true, risk: true, filter: false })
  const [minRisk, setMinRisk] = useState(0)
  const [filterOpen, setFilterOpen] = useState(false)
  const dataRef = useRef(null)
  const toolRef = useRef(tool)
  dataRef.current = data
  toolRef.current = tool

  const redrawHulls = () => {
    if (cyRef.current) renderHulls(cyRef.current, dataRef.current, toolRef.current.cluster)
  }

  const elements = useMemo(() => {
    if (!data) return []
    const nodes = data.nodes.map((n) => ({
      data: {
        id: n.id, label: n.label, risk: n.risk || 0, riskSource: n.risk_source || '',
        cluster: n.cluster, clusterLabel: n.cluster_label || '', mule: !!n.is_mule_ring,
        amount: n.recent_amount || 0,
      },
    }))
    const edges = data.edges
      .filter((e) => nodes.find((n) => n.data.id === e.source) && nodes.find((n) => n.data.id === e.target))
      .map((e) => ({
        data: { id: e.id, source: e.source, target: e.target, risk: e.risk || 0, amount: e.amount || 0 },
      }))
    return [...nodes, ...edges]
  }, [data])

  // build once
  useEffect(() => {
    if (!containerRef.current) return
    const cy = cytoscape({
      container: containerRef.current,
      elements,
      minZoom: 0.15,
      maxZoom: 2.6,
      wheelSensitivity: 0.18,
      boxSelectionEnabled: false,
      style: [
        {
          selector: 'node',
          style: {
            'background-color': (ele) => riskColor((ele.data('risk') || 0) * 100),
            width: (ele) => 8 + Math.min(ele.data('risk') || 0, 1) * 14,
            height: (ele) => 8 + Math.min(ele.data('risk') || 0, 1) * 14,
            'border-width': (ele) => ((ele.data('risk') || 0) >= 0.5 ? 1.6 : 0.6),
            'border-color': (ele) => ((ele.data('risk') || 0) >= 0.5 ? '#f87171' : 'rgba(56,189,248,.45)'),
            label: 'data(label)',
            'font-size': 5.5,
            'font-family': 'Inter, system-ui, sans-serif',
            color: '#7c8aa5',
            'text-valign': 'bottom',
            'text-margin-y': 3,
            'text-outline-width': 1.5,
            'text-outline-color': '#070b14',
            'text-max-width': 74,
            'text-wrap': 'ellipsis',
            'overlay-opacity': 0,
            'transition-property': 'background-color, border-color, width, height',
            'transition-duration': 400,
          },
        },
        {
          selector: 'node[mule]',
          style: {
            label: (ele) => ((ele.data('risk') || 0) >= 0.35 || ele.id().startsWith('mule') ? ele.data('label') : ''),
            color: '#cbd5e1',
            'font-size': 6,
          },
        },
        {
          selector: 'edge',
          style: {
            width: (ele) => 0.6 + Math.min(ele.data('risk') || 0, 1) * 1.6,
            'line-color': (ele) => ((ele.data('risk') || 0) >= 0.5 ? 'rgba(248,113,113,.60)' : 'rgba(100,116,139,.30)'),
            'target-arrow-color': (ele) => ((ele.data('risk') || 0) >= 0.5 ? 'rgba(248,113,113,.60)' : 'rgba(100,116,139,.30)'),
            'target-arrow-shape': 'triangle',
            'arrow-scale': 0.55,
            'curve-style': 'bezier',
            'line-opacity': 0.85,
            'overlay-opacity': 0,
          },
        },
        {
          selector: 'node.selected',
          style: {
            'border-width': 3,
            'border-color': '#e2e8f0',
            'z-index': 20,
          },
        },
        { selector: 'node.faded', style: { opacity: 0.18 } },
        { selector: 'node.riskdim', style: { 'background-color': '#334155', 'border-color': '#1e293b' } },
        { selector: 'edge.faded', style: { opacity: 0.05 } },
        {
          selector: '.hull',
          style: {
            'background-color': 'rgba(127,29,29,0.24)',
            'border-color': 'rgba(248,113,113,0.85)',
            'border-width': 1.8,
            'border-style': 'dashed',
            shape: 'round-rectangle',
            label: 'data(label)',
            color: '#fca5a5',
            'font-size': 9.5,
            'font-weight': 700,
            'text-valign': 'top',
            'text-margin-y': -6,
            'text-outline-width': 2,
            'text-outline-color': '#070b14',
            'events': 'no',
            'z-index': 1,
          },
        },
        { selector: '.hull', style: { width: 'data(w)', height: 'data(h)' } },
      ],
      layout: { name: 'fcose', animate: false },
    })
    cyRef.current = cy

    cy.on('tap', 'node', (e) => {
      const id = e.target.id()
      onSelect?.(id)
    })
    cy.on('tap', (e) => {
      if (e.target === cy) onSelect?.(null)
    })
    return () => { cy.destroy(); cyRef.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // update elements when data changes (keep viewport, re-layout force nodes)
  useEffect(() => {
    const cy = cyRef.current
    if (!cy || !elements.length) return
    cy.elements().remove()
    cy.add(elements)
    applyFilter(cy, minRisk)
    cy.layout({
      name: 'fcose',
      quality: 'default',
      animate: true,
      animationDuration: 650,
      randomize: true,
      nodeRepulsion: 9000,
      idealEdgeLength: 34,
      edgeElasticity: 0.32,
      gravity: 0.42,
      numIter: 1800,
      fit: true,
      padding: 45,
      packComponents: true,
    }).run()
    cy.one('layoutstop', () => renderHulls(cy, dataRef.current, toolRef.current.cluster))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elements])

  // selection highlight
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    cy.nodes().removeClass('selected')
    cy.nodes().removeClass('faded')
    cy.edges().removeClass('faded')
    if (selectedId && cy.getElementById(selectedId).length) {
      const node = cy.getElementById(selectedId)
      node.addClass('selected')
      const hood = node.closedNeighborhood()
      cy.elements().not(hood).addClass('faded')
      cy.animate({ center: { eles: node }, zoom: Math.max(cy.zoom(), 0.85) }, { duration: 380 })
    }
  }, [selectedId])

  // pulse on risk propagation
  useEffect(() => {
    const cy = cyRef.current
    if (!cy || !pulseNode?.node) return
    const n = cy.getElementById(pulseNode.node)
    if (n.length) {
      n.flashClass('selected', 1400)
      cy.animate({ center: { eles: n } }, { duration: 300 })
    }
  }, [pulseNode])

  // tool behaviours
  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    cy.userPanningEnabled(tool.pan)
  }, [tool.pan])

  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    cy.userZoomingEnabled(tool.zoom)
    if (tool.zoom) cy.zoomingEnabled(true)
  }, [tool.zoom])

  useEffect(() => {
    const cy = cyRef.current
    if (!cy || !elements.length) return
    cy.layout({
      name: 'fcose', animate: true, animationDuration: 600,
      randomize: tool.force ? true : false,
      nodeRepulsion: tool.force ? 6800 : 3200,
      idealEdgeLength: tool.force ? 52 : 80,
      numIter: 1200, fit: true, padding: 30,
    }).run()
    cy.one('layoutstop', () => renderHulls(cy, dataRef.current, toolRef.current.cluster))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool.force])

  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    const t = setTimeout(() => renderHulls(cy, data, tool.cluster), 60)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool.cluster, data])

  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    // toggle a class instead of imperatively setting many properties
    cy.nodes().toggleClass('riskdim', !tool.risk)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool.risk])

  useEffect(() => {
    const cy = cyRef.current
    if (!cy) return
    applyFilter(cy, minRisk)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [minRisk])

  const toggle = (id) => setTool((t) => ({ ...t, [id]: !t[id] }))

  const fit = () => cyRef.current?.fit(undefined, 56)

  const muleRings = data?.mule_rings || []

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="absolute inset-0" />

      {/* toolbar */}
      <div className="absolute left-3 top-3 z-10 flex flex-wrap items-center gap-1.5">
        <ToolBtn active={tool.pan} onClick={() => toggle('pan')} label="Pan" icon="M6 12h12M12 6v12" />
        <ToolBtn active={tool.zoom} onClick={() => toggle('zoom')} label="Zoom" icon="M11 5a6 6 0 100 12 6 6 0 000-12zM20 20l-4-4M8 11h6M11 8v6" />
        <ToolBtn active={tool.force} onClick={() => toggle('force')} label="Force Physics" icon="M12 3v4m0 10v4M3 12h4m10 0h4M6.3 6.3l2.8 2.8m5.8 5.8l2.8 2.8m0-11.4l-2.8 2.8m-5.8 5.8l-2.8 2.8" />
        <ToolBtn active={tool.cluster} onClick={() => toggle('cluster')} label="Cluster View" icon="M8 8a2.5 2.5 0 110-5 2.5 2.5 0 010 5zm9 4a2.5 2.5 0 110-5 2.5 2.5 0 010 5zm-9 9a2.5 2.5 0 110-5 2.5 2.5 0 010 5zm6.5-11.5l-3 4m0 3l3 3" />
        <ToolBtn active={tool.risk} onClick={() => toggle('risk')} label="Risk Overlay" icon="M12 3l9 16H3l9-16z" />
        <button
          onClick={() => setFilterOpen((v) => !v)}
          className={`btn text-[11px] h-7 px-2.5 ${tool.filter || minRisk > 0 ? 'bg-accent/20 border-accent/50 text-accent' : 'bg-ink-900/85 border-ink-700 text-slate-300 hover:bg-ink-800'}`}>
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 5h16l-6 7v6l-4 2v-8L4 5z" strokeLinejoin="round" /></svg>
          Node Filter
          {minRisk > 0 && <span className="ml-1 rounded bg-accent/25 px-1 text-[9.5px]">≥{Math.round(minRisk * 100)}</span>}
        </button>
        <button onClick={fit} className="btn h-7 px-2 text-[11px] bg-ink-900/85 border-ink-700 text-slate-400 hover:text-slate-100" title="Fit graph">
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>
        </button>
      </div>

      {filterOpen && (
        <div className="absolute left-3 top-14 z-20 w-56 rounded-xl border border-ink-700 bg-ink-900/95 p-3 shadow-xl">
          <div className="stat-label mb-2">Show nodes with risk ≥</div>
          <input type="range" min="0" max="0.9" step="0.05" value={minRisk}
            onChange={(e) => setMinRisk(Number(e.target.value))}
            className="w-full accent-sky-400" />
          <div className="mt-1 flex justify-between text-[10.5px] text-slate-500">
            <span>all</span><span className="mono text-slate-300">{Math.round(minRisk * 100)}/100</span>
          </div>
          <button className="btn-ghost mt-2 h-7 w-full text-[11px]" onClick={() => { setMinRisk(0); setTool((t) => ({ ...t, filter: false })) }}>Reset filter</button>
        </div>
      )}

      {/* legend */}
      <div className="absolute bottom-3 left-3 z-10 hidden rounded-lg border border-ink-700/70 bg-ink-900/85 px-3 py-2 text-[10px] text-slate-400 backdrop-blur sm:block">
        <div className="mb-1 flex items-center gap-2">
          {[15, 45, 70, 92].map((r) => (
            <span key={r} className="flex items-center gap-1">
              <span className="h-2 w-2 rounded-full" style={{ background: riskColor(r) }} />
              <span>{r}</span>
            </span>
          ))}
          <span className="ml-1 text-slate-500">risk</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1"><span className="h-2.5 w-2.5 rounded border border-dashed border-danger/70 bg-danger/10" /> mule ring</span>
          <span>size = risk · arrows = money flow</span>
        </div>
      </div>

      {muleRings.length > 0 && (
        <div className="absolute right-3 top-3 z-10 max-h-[42%] w-52 space-y-1.5 overflow-y-auto">
          {muleRings.slice(0, 5).map((ring) => (
            <div key={ring.cluster_id} className="rounded-lg border border-danger/40 bg-danger/10 px-2.5 py-2 backdrop-blur"
              title={`${ring.size} nodes · suspicion ${(ring.suspicion * 100).toFixed(0)}%`}>
              <div className="flex items-center justify-between">
                <span className="text-[10.5px] font-bold text-danger-soft">{ring.label}</span>
                <span className="mono text-[10px] text-slate-300">{ring.size} nodes</span>
              </div>
              <div className="mt-0.5 text-[9.5px] text-slate-400">suspicion {(ring.suspicion * 100).toFixed(0)}%</div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function ToolBtn({ active, onClick, label, icon }) {
  return (
    <button onClick={onClick}
      className={`flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] transition-colors
        ${active ? 'border-accent/50 bg-accent/15 text-accent' : 'border-ink-700 bg-ink-900/85 text-slate-400 hover:text-slate-200'}`}>
      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
        <path d={icon} />
      </svg>
      {label}
    </button>
  )
}

function applyFilter(cy, minRisk) {
  cy.nodes().forEach((n) => {
    const hide = (n.data('risk') || 0) < minRisk
    n.style('display', hide ? 'none' : 'element')
  })
  cy.edges().forEach((e) => {
    const hide = e.source().style('display') === 'none' || e.target().style('display') === 'none'
    e.style('display', hide ? 'none' : 'element')
  })
}

function renderHulls(cy, data, show) {
  cy.nodes('.hull').remove()
  if (!show || !data?.mule_rings?.length) return
  data.mule_rings.forEach((ring) => {
    const all = (ring.members || [])
      .map((m) => cy.getElementById(m))
      .filter((n) => n.length && n.style('display') !== 'none')
    // the ring's risky core defines the zone; quiet neighbours shouldn't
    // stretch the hull across the whole canvas
    const core = all.filter((n) => (n.data('risk') || 0) >= 0.35)
    const members = core.length >= 2 ? core : all
    if (members.length < 2) return
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    members.forEach((n) => {
      const p = n.position()
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y)
    })
    if (!Number.isFinite(minX)) return
    const pad = 30
    cy.add({
      group: 'nodes',
      data: {
        id: `hull-${ring.cluster_id}`,
        label: `${ring.label} · ${ring.size} nodes`,
        w: (maxX - minX) + pad * 2,
        h: (maxY - minY) + pad * 2,
      },
      position: { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
      classes: 'hull',
      selectable: false,
      grabbable: false,
      locked: true,
    })
  })
  // NOTE: don't touch z-index here — cytoscape's background layer lives at
  // z-index 0..1, and pushing hulls to 1 can hide them under the canvas.
  try {
    cy.nodes('.hull').style('overlay-opacity', 0)
  } catch (e) { /* cosmetic only */ }
}
