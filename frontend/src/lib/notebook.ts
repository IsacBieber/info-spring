import { useEffect, useState } from "react"
import { reorder } from "./noteDocument"
import type { Note } from "@/data/types"

type Workspace = { tabs: string[]; pins: string[]; current?: string }
type Preferences = Workspace & { positions: [string, number][] }
const key = "info-spring-notebook-v1"
const desktop = document.querySelector<HTMLMetaElement>('meta[name="spring-notebook"]')
function initial(): Preferences {
  const ids = (value: unknown) => Array.isArray(value) ? [...new Set(value.filter((v): v is string => typeof v === "string"))] : []
  try {
    const data = JSON.parse(desktop ? desktop.content : localStorage.getItem(key) ?? "{}") as Preferences
    return {
      tabs: ids(data.tabs), pins: ids(data.pins), current: typeof data.current === "string" ? data.current : undefined,
      positions: Array.isArray(data.positions) ? data.positions.filter(p => Array.isArray(p) && typeof p[0] === "string" && Number.isFinite(p[1])) : [],
    }
  } catch { return { tabs: [], pins: [], positions: [] } }
}

const seed = initial()
let workspace: Workspace = { pins: seed.pins, tabs: seed.tabs, current: seed.current }
const positions = new Map(seed.positions)
function persist() {
  const data = { ...workspace, positions: [...positions] }
  try {
    if (desktop) {
      // 桌面配置按库隔离，不随服务的临时端口变化。只保存 ID 和阅读位置。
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

export function useNotebook(notes: Note[], loaded: boolean) {
  const [state, setState] = useState(workspace)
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
    workspace = state
    persist()
  }, [state])

  const select = (current?: string) => setState(s => ({
    ...s, current, tabs: current && !s.tabs.includes(current) ? [...s.tabs, current] : s.tabs,
  }))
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
  return { ...state, writing, setWriting, select, close, togglePin, move }
}
