// 和本机 Info Spring 服务通信。页面由服务自己发出，同源；写操作要带服务放在页面里的口令。
// 开发时（vite）用 VITE_SPRING_TOKEN 给口令，/api 由 vite 转给服务（见 vite.config.ts）。

import { protectChanges } from "./leaveGuard"

export type ApiError = { code: string; at: string; reason: string; next: string | null; [key: string]: unknown }

export type ApiResult<T> = { ok: true; result: T } | { ok: false; result?: unknown; errors: ApiError[] }

const token =
  document.querySelector<HTMLMetaElement>('meta[name="spring-token"]')?.content ?? (import.meta.env.VITE_SPRING_TOKEN as string | undefined) ?? ""

/** 读接口：失败（服务没开、返回出错）抛错。 */
export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { headers: { accept: "application/json" }, signal })
  const body = (await response.json()) as ApiResult<T>
  if (!body.ok) throw new Error(body.errors.map((e) => e.reason).join("；") || `读取 ${path} 失败`)
  return body.result
}

/** 写操作（评审决定、撤回、笔记）。规则不过时 ok 为 false，errors 里带中文原因，由调用方显示。 */
export async function op<T = unknown>(name: string, input: Record<string, unknown> = {}): Promise<ApiResult<T>> {
  // 包括在总览直接勾选的待办。一直等不到回执时，不能永久占住保存队列。
  const controller = name === "note_save" || name === "note_create" ? new AbortController() : undefined
  const done = controller && protectChanges("note")
  const timeout = controller && setTimeout(() => controller.abort(), 30_000)
  try {
    const response = await fetch("/api/op", {
      method: "POST",
      signal: controller?.signal,
      headers: { "content-type": "application/json", "x-spring-token": token },
      body: JSON.stringify({ op: name, input }),
    })
    return (await response.json()) as ApiResult<T>
  } catch {
    if (controller?.signal.aborted) {
      return { ok: false, errors: [{ code: "NETWORK", at: name, reason: "等待笔记写入回执超时，请重试", next: null }] }
    }
    return { ok: false, errors: [{ code: "NETWORK", at: name, reason: "连不上 Info Spring 服务", next: "确认服务在运行（spring web），再试" }] }
  } finally {
    if (timeout !== undefined) clearTimeout(timeout)
    done?.()
  }
}

/** 第一条错误的中文原因。 */
export const reasonOf = (result: ApiResult<unknown>): string => (result.ok ? "" : result.errors[0]?.reason ?? "操作失败")

/** 写接口（不带库操作语义的，比如保存设置）：失败不抛错，结果里带中文原因。 */
export async function postJson<T = unknown>(path: string, body: unknown): Promise<ApiResult<T>> {
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-spring-token": token },
      body: JSON.stringify(body),
    })
    return (await response.json()) as ApiResult<T>
  } catch {
    return { ok: false, errors: [{ code: "NETWORK", at: path, reason: "连不上 Info Spring 服务", next: "确认服务在运行（spring web），再试" }] }
  }
}
