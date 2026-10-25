import { useState } from "react"

// 记在本机浏览器里的状态。浏览器禁止存储时（隐私模式等）只在本次生效，不报错。
export function usePersistentState<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      return raw === null ? initial : (JSON.parse(raw) as T)
    } catch {
      return initial
    }
  })
  const set = (next: T | ((prev: T) => T)) => {
    setValue((prev) => {
      const v = typeof next === "function" ? (next as (p: T) => T)(prev) : next
      try {
        localStorage.setItem(key, JSON.stringify(v))
      } catch {
        /* 无法存储时只在本次生效 */
      }
      return v
    })
  }
  return [value, set] as const
}
