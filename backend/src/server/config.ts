import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

/**
 * 用户级配置文件（设置页写这里）。目前有库位置和时钟偏差。
 * 库位置优先级：SPRING_HOME 环境变量 > 这个文件 > ~/info-spring。
 * 时钟偏差：这台机器没法用 root 校时（NTP 被墙），网页用浏览器的准时间反过来给服务补偿，只影响之后写入的事件。
 */
export type Theme = "system" | "light" | "dark"

export interface AppConfig {
  readonly home?: string
  readonly clockOffsetMs?: number
  readonly theme?: Theme
}

export function configDir(): string {
  return join(process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"), "info-spring")
}

export function configPath(): string {
  return join(configDir(), "config.json")
}

export function readConfig(): AppConfig {
  try {
    const parsed = JSON.parse(readFileSync(configPath(), "utf8")) as unknown
    return typeof parsed === "object" && parsed !== null ? (parsed as AppConfig) : {}
  } catch {
    return {} // 没有文件，或文件坏了：都当没设过
  }
}

export function writeConfig(next: AppConfig): void {
  mkdirSync(configDir(), { recursive: true })
  writeFileSync(configPath(), `${JSON.stringify(next, null, 2)}\n`)
}

/** 读设置页保存过的库位置；没有或读不出来就是 null。 */
export function readSavedHome(): string | null {
  const home = typeof readConfig().home === "string" ? readConfig().home!.trim() : ""
  return home.length > 0 ? home : null
}

export function writeSavedHome(home: string): void {
  writeConfig({ ...readConfig(), home })
}

/** 网页主题：记在服务这边，换端口/换浏览器都还在（localStorage 只做离线兜底）。 */
export function readTheme(): Theme | null {
  const theme = readConfig().theme
  return theme === "system" || theme === "light" || theme === "dark" ? theme : null
}

export function writeTheme(theme: Theme): void {
  writeConfig({ ...readConfig(), theme })
}

/** 服务时钟相对真实时间的偏差（毫秒）：正数表示系统钟慢了，需要往前拨。 */
export function readClockOffset(): number {
  const value = readConfig().clockOffsetMs
  if (typeof value !== "number" || !Number.isFinite(value)) return 0
  return Math.abs(value) > 3_600_000 ? 0 : value // 超过一小时的偏差当垃圾，不用
}

export function writeClockOffset(ms: number): void {
  writeConfig({ ...readConfig(), clockOffsetMs: Math.round(ms) })
}
