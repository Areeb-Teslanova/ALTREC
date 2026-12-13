import React from 'react'
import { useAlt } from '../App.jsx'
import Graph from '../components/Graph.jsx'
import NodePanel from '../components/NodePanel.jsx'
import StreamTable from '../components/StreamTable.jsx'
import { Empty, Spinner } from '../components/ui.jsx'

export default function Topology() {
  const { graph, stream, selectedNode, inspectNode, pulseNode } = useAlt()

  return (
    <div className="flex h-full flex-col">
      <div className="grid flex-1 min-h-0 grid-cols-12 gap-3 p-3 pb-0">
        {/* graph */}
        <div className="panel col-span-12 flex min-h-[420px] flex-col overflow-hidden xl:col-span-8">
          <div className="flex shrink-0 items-center justify-between border-b border-ink-700/60 px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <svg viewBox="0 0 24 24" className="h-4 w-4 text-accent" fill="none" stroke="currentColor" strokeWidth="1.7">
                <circle cx="6" cy="6" r="2.4" /><circle cx="18" cy="6" r="2.4" /><circle cx="12" cy="18" r="2.4" />
                <path d="M8 7.5l2.8 8M16 7.5l-2.8 8M8.4 6h7.2" />
              </svg>
              <span className="text-[12px] font-semibold text-slate-200">Interactive Network Topology</span>
              <span className="hidden text-[10px] text-slate-500 sm:inline">Cytoscape.js · force-directed · mule rings highlighted</span>
            </div>
            <div className="flex items-center gap-2 text-[10px] text-slate-500">
              {graph && <>
                <span className="mono">{graph.stats.nodes} nodes</span>
                <span>·</span>
                <span className="mono">{graph.stats.edges} edges</span>
                <span>·</span>
                <span className="mono text-danger-soft">{graph.mule_rings.length} mule rings</span>
              </>}
            </div>
          </div>
          <div className="relative min-h-0 flex-1 bg-ink-950/60">
            {graph ? (
              <Graph data={graph} selectedId={selectedNode} onSelect={inspectNode} pulseNode={pulseNode} />
            ) : <Spinner />}
          </div>
        </div>

        {/* inspector */}
        <div className="panel col-span-12 min-h-[420px] overflow-hidden xl:col-span-4">
          <NodePanel nodeId={selectedNode} />
        </div>
      </div>

      <div className="panel m-3 h-[252px]">
        <StreamTable rows={stream} onSelect={(t) => inspectNode(t.receiver)} max={6} />
      </div>
    </div>
  )
}
