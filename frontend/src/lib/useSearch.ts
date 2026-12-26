import { useEffect, useState } from "react"
import { getJson } from "./api"
import type { Results } from "./search"

type Request = { path: string; data?: Results; error?: string }

// 输入、范围、笔记版本改变时立即撤掉旧结果，避免回车误开上一条请求。
// 建索引期间只轮询轻量状态，完成后再更新一次结果，不重复计算相似度。
export function useSearch(path: string, withModel: boolean, delay = 135) {
  const [request, setRequest] = useState<Request>()
  useEffect(() => {
    setRequest(undefined)
    if (!path) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: number
    let retry = 750
    async function load(refresh = false) {
      try {
        const data = await getJson<Results>(path, signal)
        if (signal.aborted) return
        setRequest({ path, data })
        const index = data.index
        if (withModel && index && (index.state === "loading" || (index.state === "ready" && index.pending > 0))) {
          timer = window.setTimeout(checkIndex, retry)
        }
      } catch (e) {
        if (!signal.aborted && !refresh) setRequest({ path, error: e instanceof Error ? e.message : "搜索失败" })
      }
    }
    async function checkIndex() {
      if (signal.aborted) return
      try {
        const response = await fetch("/api/health", { signal })
        const { search } = await response.json() as { search: Results["index"] }
        if (!search || signal.aborted) return
        if (search.state !== "loading" && (search.state !== "ready" || !search.pending)) return void load(true)
        retry = Math.min(8000, retry * 2)
        timer = window.setTimeout(checkIndex, retry)
      } catch { /* 保留已有结果 */ }
    }
    timer = window.setTimeout(() => void load(), delay)
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [path, withModel, delay])
  return request?.path === path ? request : undefined
}

export function indexMessage(result: Results) {
  const { index, semantic } = result
  if (index?.state === "loading") return "语义模型准备中，先按关键词查找"
  if (index?.state === "failed") return "语义模型暂不可用，已按关键词查找"
  if (index?.state === "off") return "语义检索未开启，已按关键词查找"
  if (index?.pending) return "正在建立语义索引，剩余 " + index.pending + " 段"
  return semantic ? "" : "本次按关键词查找"
}
