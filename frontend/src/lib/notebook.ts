import { useEffect, useState } from "react"
import { typography, type Typography } from "./typography"
import { reorder } from "./noteDocument"
import type { Note } from "@/data/types"

type Workspace = { tabs: string[]; pins: string[]; current?: string }
type Preferences = Workspace & { positions: [string, number][]; paper: Typography }
const key = "info-spring-notebook-v1"
const desktop = document.querySelector<HTMLMetaElement>('meta[name="spring-notebook"]')
function initial(): Preferences {
  const ids = (value: unknown) => Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === "string"))] : []
  try {
    const data = JSON.parse(desktop ? desktop.content : localStorage.getItem(key) ?? "{}") as Preferences
    let oldWidth: number | undefined
    if (!data.paper) {
      try { oldWidth = Number(localStorage.getItem("info-spring-paper-width")) } catch { /* 首次启动 */ }
    }
    return {
      paper: typography(data.paper, oldWidth),
      tabs: ids(data.tabs), pins: ids(data.pins), current: typeof data.current === "string" ? data.current : undefined,
      positions: Array.isArray(data.positions) ? data.positions.filter(p => Array.isArray(p) && typeof p[0] === "string" && Number.isFinite(p[1])) : [],
    }
  } catch { return { tabs: [], pins: [], positions: [], paper: typography() } }
}

const seed = initial()
let workspace: Workspace = { pins: seed.pins, tabs: seed.tabs, current: seed.current }
let paper = seed.paper
const positions = new Map(seed.positions)
function persist() {
  const data = { ...workspace, paper, positions: [...positions] }
  try {
    if (desktop) {
      // 桌面配置按库隔离，不随服务的临时端口变化。只保存 ID、阅读位置和排版参数。
      const host = window as Window & { chrome?: { webview?: { postMessage: (x: unknown) => void } } }
      const token = document.querySelector<HTMLMetaElement>('meta[name="spring-token"]')?.content
      host.chrome?.webview?.postMessage({ token, notebook: JSON.stringify(data) })
    } else localStorage.setItem(key, JSON.stringify(data))
  } catch { /* 存储不可用时仍保留本次会话 */ }
}

let scrollTimer: number | undefined
export const readPosition = (id: string) => positions.get(id) ?? 0
export function savePosition(id: string, top: number, immediate = false) {
  window.clearTimeout(scrollTimer)
  positions.delete(id)
  if (top > 0) positions.set(id, Math.round(top))
  if (positions.size > 300) positions.delete(positions.keys().next().value!)
  if (immediate) persist()
  else scrollTimer = window.setTimeout(persist, 250)
}

export type NoteView = "all" | "tasks" | "trash"
export type BlockLocation = { id: string; path: number[] }

export function useNotebook(notes: Note[], loaded: boolean) {
  const [state, setState] = useState(workspace)
  const [layout, setLayout] = useState(paper)
  const changeLayout = (patch: Partial<Typography>) => setLayout(p => typography({ ...p, ...patch }))
  const [view, setView] = useState<NoteView | null>(null)
  const [location, setLocation] = useState<BlockLocation>()
  const [composer, setComposer] = useState<"templates" | "import" | "copy" | null>(null)
  const [writing, setWriting] = useState(false)
  useEffect(() => {
    if (!loaded) return
    const valid = new Set(notes.map(n => n.id))
    setState(prev => {
      const pins = prev.pins.filter(id => valid.has(id))
      const tabs = prev.tabs.filter(id => valid.has(id))
      const current = prev.current && valid.has(prev.current) ? prev.current : tabs[tabs.length - 1]
      if (current === prev.current && tabs.length === prev.tabs.length && pins.length === prev.pins.length) return prev
      return { tabs, pins, current }
    })
  }, [notes, loaded])
  useEffect(() => {
    paper = layout
    workspace = state
    persist()
  }, [state, layout])

  const select = (current?: string) => {
    setView(null)
    setLocation(undefined)
    setState(s => ({
      ...s, current, tabs: current && !s.tabs.includes(current) ? [...s.tabs, current] : s.tabs,
    }))
  }
  const close = (id: string) => setState(s => {
    const tabs = s.tabs.filter(tab => tab !== id)
    const current = s.current === id ? tabs[Math.min(s.tabs.indexOf(id), tabs.length - 1)] : s.current
    return { ...s, tabs, current }
  })
  const togglePin = (id: string) => setState(s => ({
    ...s, pins: s.pins.includes(id) ? s.pins.filter(pin => pin !== id) : [id, ...s.pins],
  }))
  const move = (list: "tabs" | "pins", from: string, to: string) =>
    setState(s => ({ ...s, [list]: reorder(s[list], from, to) }))
  return { ...state, layout, changeLayout, view, setView, composer, setComposer, location, setLocation, writing, setWriting, select, close, togglePin, move }
}
