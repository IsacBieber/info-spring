import { accessSync, constants, mkdirSync, readdirSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve } from "node:path"

/**
 * 设置页的文件夹浏览：只在服务这一侧读盘（浏览器拿不到本机路径），
 * 所以由这里列目录、建目录、校验用户挑的位置。
 */
export interface DirEntry {
  readonly name: string
  readonly path: string
}

export interface Listing {
  readonly path: string
  readonly parent: string | null
  readonly home: string
  readonly dirs: DirEntry[]
}

export interface BrowseFailure {
  readonly ok: false
  readonly errors: { code: string; at: string; reason: string; next: string | null }[]
}

/** `~`、`~/x`、相对路径都换算成绝对路径；空串当用户主目录。 */
export function expandPath(raw: string | null | undefined): string {
  const text = (raw ?? "").trim()
  if (text === "" || text === "~") return homedir()
  if (text === "~/" || text === "~\\") return homedir()
  if (text.startsWith("~/") || text.startsWith("~\\")) return join(homedir(), text.slice(2))
  return isAbsolute(text) ? resolve(text) : resolve(homedir(), text)
}

const fail = (code: string, reason: string): BrowseFailure => ({
  ok: false,
  errors: [{ code, at: "path", reason, next: "换一个文件夹试试" }],
})

const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false // 坏链接、没权限：当成不存在
  }
}

/** 列一个目录下的子文件夹（只列文件夹；隐藏目录排在后面）。 */
export function listDirs(raw: string | null | undefined): { ok: true; result: Listing } | BrowseFailure {
  const target = expandPath(raw)
  let entries: DirEntry[]
  try {
    entries = readdirSync(target, { withFileTypes: true })
      .filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && isDir(join(target, entry.name)))
      .map((entry) => ({ name: entry.name, path: join(target, entry.name) }))
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT") return fail("NOT_FOUND", `找不到这个文件夹：${target}`)
    if (code === "EACCES" || code === "EPERM") return fail("FORBIDDEN", `没有权限读取：${target}`)
    return fail("NOT_FOUND", `读不了这个文件夹：${target}`)
  }
  entries.sort((a, b) => {
    const aHidden = a.name.startsWith(".")
    const bHidden = b.name.startsWith(".")
    if (aHidden !== bHidden) return aHidden ? 1 : -1
    return a.name.localeCompare(b.name, "zh-Hans-CN")
  })
  const parent = dirname(target)
  return { ok: true, result: { path: target, parent: parent === target ? null : parent, home: homedir(), dirs: entries } }
}

/** 新建文件夹（父目录不存在就连着建）。 */
export function makeDir(raw: string | null | undefined): { ok: true; result: { path: string } } | BrowseFailure {
  const target = expandPath(raw)
  try {
    mkdirSync(target, { recursive: true })
    return { ok: true, result: { path: target } }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === "EACCES" || code === "EPERM") return fail("FORBIDDEN", `没有权限在这里新建文件夹：${target}`)
    return fail("NOT_FOUND", `新建文件夹失败：${target}`)
  }
}

/** 校验用户挑的库位置：必须已存在、是文件夹、能写。 */
export function checkHome(raw: string | null | undefined): { ok: true; result: { path: string } } | BrowseFailure {
  const target = expandPath(raw)
  if (!isDir(target)) return fail("NOT_FOUND", `这个位置还不是文件夹：${target}`)
  try {
    accessSync(target, constants.W_OK)
  } catch {
    return fail("FORBIDDEN", `这个文件夹不可写：${target}`)
  }
  return { ok: true, result: { path: target } }
}
