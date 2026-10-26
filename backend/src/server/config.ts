import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

/**
 * 用户级配置文件（设置页写这里）：库位置、网页主题。
 * 库位置优先级：SPRING_HOME 环境变量 > 这个文件 > ~/info-spring。
 */
export type Theme = "system" | "light" | "dark"

export interface AppConfig {
  readonly home?: string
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
  const saved = readConfig().home
  const home = typeof saved === "string" ? saved.trim() : ""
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
