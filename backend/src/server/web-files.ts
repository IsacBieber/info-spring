/**
 * 网页的静态文件从哪来：
 * - 打包成单个可执行文件时，scripts/build.ts 生成的入口把 frontend/dist 里的每个文件内嵌进去，并在这里登记；
 * - 开发时（没登记）从 frontend/dist 目录直接读。
 */
import { existsSync } from "node:fs";
import { join, normalize } from "node:path";

let embedded: ReadonlyMap<string, string> | null = null;

/** 打包入口调用：网页里的路径（如 `assets/index-x.js`）→ 内嵌文件的位置。 */
export function registerEmbeddedWeb(files: Readonly<Record<string, string>>): void {
  embedded = new Map(Object.entries(files));
}

/** 开发时的网页目录：环境变量 SPRING_WEB_ROOT，否则仓库里的 frontend/dist。 */
export function defaultWebRoot(): string | undefined {
  const candidates = [process.env["SPRING_WEB_ROOT"], join(import.meta.dir, "../../../frontend/dist")];
  return candidates.find((path): path is string => path !== undefined && existsSync(join(path, "index.html")));
}

/** 按网页路径取文件；没有这个文件返回 null。路径里的 `..` 一律不认。 */
export async function webFile(path: string, root: string | undefined): Promise<Blob | null> {
  const relative = path.replace(/^\/+/u, "") || "index.html";
  if (relative.split("/").includes("..")) return null;
  if (embedded !== null) {
    const location = embedded.get(relative);
    return location === undefined ? null : Bun.file(location);
  }
  if (root === undefined) return null;
  const file = Bun.file(normalize(join(root, relative)));
  return (await file.exists()) ? file : null;
}

/** 有没有网页可给（内嵌的或开发目录）。 */
export function hasWeb(root: string | undefined): boolean {
  return embedded !== null || root !== undefined;
}
