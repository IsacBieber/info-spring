import { useEffect, useMemo, useState } from "react"
import {
  Background, Controls, Handle, MarkerType, Panel, Position, ReactFlow, ReactFlowProvider, useNodesState, useReactFlow,
  type Edge, type Node, type NodeProps,
} from "@xyflow/react"
import "@xyflow/react/dist/style.css"
import ELK from "elkjs/lib/elk.bundled.js"
import { Focus } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Section } from "@/components/Section"
import { TrustDot } from "@/components/TrustDot"
import type { RecordItem } from "@/data/types"
import { useSettings } from "@/state/settings"
import { useData } from "@/state/data"
import { useUi } from "@/state/ui"
import { cn } from "@/lib/utils"
import { ExpandButton } from "@/components/PaneButtons"

const elk = new ELK()
const NODE_W = 220
const NODE_H = 44

type EdgeKind = "tree" | "supports" | "contradicts"
type RecNode = Node<{ record: RecordItem; selected: boolean; dim: boolean }, "record">

function RecordNode({ data }: NodeProps<RecNode>) {
  const r = data.record
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-lg border bg-card px-3 text-list shadow-xs transition-opacity",
        data.selected && "border-primary ring-2 ring-primary/30",
        data.dim && "opacity-40",
      )}
      style={{ width: NODE_W, height: NODE_H }}
      title={r.title}
    >
      <Handle type="target" id="top" position={Position.Top} className="!opacity-0" />
      <Handle type="target" id="left-in" position={Position.Left} className="!opacity-0" />
      <Handle type="target" id="right-in" position={Position.Right} className="!opacity-0" />
      {!r.root && <TrustDot trust={r.trust} />}
      <span className={cn("truncate", r.root && "font-semibold")}>{r.title}</span>
      <Handle type="source" id="bottom" position={Position.Bottom} className="!opacity-0" />
      <Handle type="source" id="left-out" position={Position.Left} className="!opacity-0" />
      <Handle type="source" id="right-out" position={Position.Right} className="!opacity-0" />
    </div>
  )
}

const nodeTypes = { record: RecordNode }

export function GraphView() {
  return (
    <ReactFlowProvider>
      <GraphInner />
    </ReactFlowProvider>
  )
}

function GraphInner() {
  const { d, relations } = useData()
  const { currentRecord: current, openRecord: setCurrent, focus, setFocus, setLibraryView } = useUi()
  const { resolvedTheme: resolved } = useSettings()
  const onRead = (id: string) => {
    setLibraryView("tree")
    setCurrent(id)
  }
  const { fitView } = useReactFlow()
  const [kinds, setKinds] = useState<EdgeKind[]>(["tree", "supports", "contradicts"])
  const [positions, setPositions] = useState<Record<string, { x: number; y: number }>>({})

  // 默认只画当前记录所在的那一支，像局部关系图；“以它为中心展开”后画选中的那一支
  const defaultBase = () => {
    const r = d.byId[current]
    if (!r) return d.roots[0]
    const hasKids = (d.children[current] ?? []).some((k) => d.isCurrent(k))
    if (r.root || !r.parent || hasKids) return current
    return r.parent
  }
  const base = focus ?? defaultBase()
  const ids = useMemo(() => d.readingPath(base), [d, base])
  const inView = useMemo(() => new Set(ids), [ids])

  const allEdges = useMemo(() => {
    const out: { id: string; source: string; target: string; kind: EdgeKind }[] = []
    for (const id of ids) {
      const p = d.byId[id].parent
      if (p && inView.has(p)) out.push({ id: `t-${p}-${id}`, source: p, target: id, kind: "tree" })
    }
    for (const x of relations) {
      if ((x.type === "supports" || x.type === "contradicts") && inView.has(x.from) && inView.has(x.to)) out.push({ id: `r-${x.id}`, source: x.from, target: x.to, kind: x.type })
    }
    return out
  }, [ids, inView, d, relations])

  // 自动布局只依据归属关系，关联线叠加在上面，避免布局随筛选跳动
  useEffect(() => {
    let stale = false
    let frame: number | undefined
    const graph = {
      id: "root",
      layoutOptions: {
        "elk.algorithm": "layered",
        "elk.direction": "DOWN",
        "elk.spacing.nodeNode": "56",
        "elk.layered.spacing.nodeNodeBetweenLayers": "80",
        "elk.layered.nodePlacement.strategy": "BRANDES_KOEPF",
      },
      children: ids.map((id) => ({ id, width: NODE_W, height: NODE_H })),
      edges: allEdges.filter((e) => e.kind === "tree").map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
    }
    elk.layout(graph).then((res) => {
      if (stale) return
      setPositions(Object.fromEntries((res.children ?? []).map((c) => [c.id, { x: c.x ?? 0, y: c.y ?? 0 }])))
      frame = requestAnimationFrame(() => fitView({ padding: 0.15, duration: 450, minZoom: 0.6, maxZoom: 1.1 }))
    }).catch(() => {
      if (!stale) toast.error("关系图布局失败，请切换视图后重试。")
    })
    return () => {
      stale = true
      if (frame !== undefined) cancelAnimationFrame(frame)
    }
  }, [ids, allEdges, fitView])

  const linked = useMemo(() => {
    const s = new Set([current])
    for (const e of allEdges) {
      if (e.source === current) s.add(e.target)
      if (e.target === current) s.add(e.source)
    }
    return s
  }, [allEdges, current])

  const hasSelection = inView.has(current)
  const computed: RecNode[] = useMemo(
    () =>
      ids
        .filter((id) => positions[id])
        .map((id) => ({
          id, type: "record" as const, position: positions[id], draggable: false,
          data: { record: d.byId[id], selected: id === current, dim: hasSelection && !linked.has(id) },
        })),
    [ids, positions, d, current, hasSelection, linked],
  )
  // 交给 React Flow 管理节点状态，保留它测量出的尺寸，线才能连到节点上
  const [nodes, setNodes, onNodesChange] = useNodesState<RecNode>([])
  useEffect(() => {
    setNodes((prev) => {
      const measured = new Map(prev.map((n) => [n.id, n.measured]))
      return computed.map((n) => ({ ...n, measured: measured.get(n.id) }))
    })
  }, [computed, setNodes])

  const stroke = { tree: "var(--muted-foreground)", supports: "var(--success)", contradicts: "var(--destructive)" }
  const edges: Edge[] = allEdges
    .filter((e) => kinds.includes(e.kind))
    .map((e) => {
      const touches = !hasSelection || e.source === current || e.target === current
      const a = positions[e.source], b = positions[e.target]
      const rightward = !a || !b || b.x >= a.x
      const handles = e.kind === "tree"
        ? { sourceHandle: "bottom", targetHandle: "top" }
        : rightward ? { sourceHandle: "right-out", targetHandle: "left-in" } : { sourceHandle: "left-out", targetHandle: "right-in" }
      return {
        id: e.id, source: e.source, target: e.target, ...handles,
        type: e.kind === "tree" ? "smoothstep" : "default",
        pathOptions: e.kind === "tree" ? { offset: 24, borderRadius: 8 } : undefined,
        animated: false,
        style: {
          stroke: stroke[e.kind], strokeWidth: e.kind === "tree" ? 1.5 : 2,
          strokeDasharray: e.kind === "contradicts" ? "6 4" : undefined,
          opacity: touches ? 1 : 0.2,
        },
        markerEnd: e.kind === "tree" ? undefined : { type: MarkerType.ArrowClosed, color: stroke[e.kind] },
      }
    })

  const sel = d.byId[current]
  const canFocus = sel && (d.children[current] ?? []).some((k) => d.isCurrent(k)) && current !== base

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4 md:px-6">
        <ExpandButton />
        <div className="min-w-0 flex-1 truncate text-meta text-muted-foreground">
          {d.ancestors(base).map((a, i, all) => (
            <span key={a.id}>
              {i > 0 && " / "}
              {i < all.length - 1 ? (
                <button className="text-primary hover:underline" onClick={() => setFocus(a.id)}>{a.title}</button>
              ) : (
                <span className="text-foreground">{a.title}</span>
              )}
            </span>
          ))}
        </div>
      </div>

      <div className="min-h-[360px] flex-1">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={(_, n) => setCurrent(n.id)}
          onNodeDoubleClick={(_, n) => (d.children[n.id] ?? []).length && setFocus(n.id)}
          colorMode={resolved}
          nodesConnectable={false}
          proOptions={{ hideAttribution: true }}
          minZoom={0.3}
          fitView
        >
          <Background gap={24} size={1} />
          <Controls showInteractive={false} />
          <Panel position="top-right">
            <Legend kinds={kinds} toggle={(k) => setKinds((ks) => (ks.includes(k) ? ks.filter((x) => x !== k) : [...ks, k]))} />
          </Panel>
        </ReactFlow>
      </div>

      {sel && hasSelection && (
        <div className="border-t p-4 md:px-6">
          <Section
            title={sel.title}
            aside={
              <div className="flex gap-2">
                {canFocus && (
                  <Button variant="outline" size="sm" onClick={() => setFocus(current)}>
                    <Focus className="size-4" />以它为中心展开
                  </Button>
                )}
                <Button size="sm" onClick={() => onRead(current)}>读全文</Button>
              </div>
            }
            bodyClassName="px-4 py-3"
          >
            <p>{sel.purpose}</p>
          </Section>
        </div>
      )}
    </div>
  )
}

// 图例：说明每种线的含义，点一下可以隐藏或显示这种线
const LEGEND: { kind: EdgeKind; label: string; color: string; dashed?: boolean }[] = [
  { kind: "tree", label: "归属", color: "var(--muted-foreground)" },
  { kind: "supports", label: "支持", color: "var(--success)" },
  { kind: "contradicts", label: "矛盾", color: "var(--destructive)", dashed: true },
]

function Legend({ kinds, toggle }: { kinds: EdgeKind[]; toggle: (k: EdgeKind) => void }) {
  return (
    <div className="flex flex-col gap-0.5 rounded-lg border bg-card/95 p-1.5 shadow-sm backdrop-blur">
      {LEGEND.map((l) => {
        const on = kinds.includes(l.kind)
        return (
          <button
            key={l.kind}
            onClick={() => toggle(l.kind)}
            aria-pressed={on}
            title={on ? `隐藏${l.label}线` : `显示${l.label}线`}
            className={cn("flex items-center gap-2 rounded-md px-2 py-1 text-meta hover:bg-muted", !on && "opacity-40")}
          >
            <svg width="24" height="8" aria-hidden="true">
              <line x1="0" y1="4" x2="24" y2="4" stroke={l.color} strokeWidth="2" strokeDasharray={l.dashed ? "5 3" : undefined} />
            </svg>
            {l.label}
          </button>
        )
      })}
      <p className="px-2 pt-1 text-meta text-muted-foreground">双击节点，以它为中心</p>
    </div>
  )
}
