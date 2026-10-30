import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";


/**
 * 卸载：把 Info Spring 在系统里留下的东西找出来、清掉。
 *
 * 两条底线：
 * - 库（你的数据）永不自动删，只有显式 --purge-data 才动。
 * - 只改自己加过的东西：带 info-spring:start/end 标记的段落、DSH 配置里 mcp-info-spring 那一条。
 *   其它 Agent 的配置（claude/codex/opencode）只打印精确位置，不擅自改。
 */

export interface UninstallOptions {
  /** 库在哪（数据目录，永不自动删）。 */
  readonly home: string;
  /** 只看看要做什么，不动手。 */
  readonly dryRun: boolean;
  /** 允许改 Agent 的配置与指令文件。 */
  readonly yes: boolean;
  /** 连库一起删（必须同时 --yes）。 */
  readonly purgeData: boolean;
}

export interface UninstallStep {
  readonly action: string;
  readonly path: string;
  readonly done: boolean;
  readonly detail?: string;
}

const BEGIN = "<!-- info-spring:start";
const END = "<!-- info-spring:end -->";

/** 可能被装过全局指令的地方。 */
export function instructionFiles(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env["HOME"] ?? homedir();
  const xdg = env["XDG_CONFIG_HOME"] ?? join(home, ".config");
  return [
    join(home, ".dsh", "AGENTS.md"),
    join(home, ".claude", "CLAUDE.md"),
    join(home, ".codex", "AGENTS.md"),
    join(xdg, "opencode", "AGENTS.md"),
  ];
}

/** DSH 的 profile 配置（MCP 注册在这里）。 */
function dshProfiles(env: NodeJS.ProcessEnv = process.env): string[] {
  const home = env["HOME"] ?? homedir();
  const root = join(home, ".dsh", "profiles");
  if (!existsSync(root)) return [];
  return readdirSync(root)
    .map((name) => join(root, name, "cordis.patch.yml"))
    .filter((path) => existsSync(path));
}

/** 标记段落在文件里的起止行（1 开始）；没有就是 null。 */
export function markerRange(text: string): { readonly from: number; readonly to: number } | null {
  const lines = text.split("\n");
  const from = lines.findIndex((line) => line.includes(BEGIN));
  if (from < 0) return null;
  const to = lines.findIndex((line, index) => index > from && line.trim() === END);
  return { from: from + 1, to: (to < 0 ? lines.length - 1 : to) + 1 };
}

/** 去掉标记段（含标记行），其余原样。 */
export function stripMarkedBlock(text: string): string {
  const range = markerRange(text);
  if (range === null) return text;
  const lines = text.split("\n");
  const kept = [...lines.slice(0, range.from - 1), ...lines.slice(range.to)];
  return kept.join("\n").replace(/\n{3,}/g, "\n\n");
}

/** DSH 配置里 mcp-info-spring 那一条的行范围（1 开始）；没有就是 null。 */
export function mcpEntry(
  text: string,
): { readonly from: number; readonly to: number; readonly indent: string } | null {
  const lines = text.split("\n");
  const from = lines.findIndex((line) => /^\s*-\s*id:\s*mcp-info-spring\s*$/.test(line));
  if (from < 0) return null;
  const indent = (lines[from] ?? "").match(/^\s*/)?.[0] ?? "";
  let to = from + 1;
  while (to < lines.length) {
    const line = lines[to] ?? "";
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) {
      to += 1;
      continue;
    }
    const own = line.match(/^\s*/)?.[0] ?? "";
    if (own.length <= indent.length) break;
    to += 1;
  }
  // 尾巴上的空行留给原文件，别把相邻条目粘一起
  let last = to;
  while (last > from + 1 && (lines[last - 1] ?? "").trim() === "") last -= 1;
  return { from: from + 1, to: last, indent };
}

function removeLines(text: string, from: number, to: number): string {
  const lines = text.split("\n");
  return [...lines.slice(0, from - 1), ...lines.slice(to)].join("\n");
}

/** 服务进程还活着吗：活着就停掉，并删 lock。 */
function stopService(home: string, dryRun: boolean): UninstallStep {
  const lock = join(home, "service.lock");
  if (!existsSync(lock)) return { action: "常驻服务", path: lock, done: false, detail: "没有在跑" };
  let pid: number | undefined;
  try {
    const parsed = JSON.parse(readFileSync(lock, "utf8")) as { pid?: unknown };
    if (typeof parsed.pid === "number") pid = parsed.pid;
  } catch {
    // lock 坏了：当没有
  }
  if (dryRun) return { action: "常驻服务", path: lock, done: false, detail: pid === undefined ? "会删 lock" : `会停进程 ${pid} 并删 lock` };
  if (pid !== undefined) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // 已经不在：照删 lock
    }
  }
  rmSync(lock, { force: true });
  return { action: "常驻服务", path: lock, done: true, detail: pid === undefined ? "已删 lock" : `已停进程 ${pid}，删了 lock` };
}

export function uninstallSteps(options: UninstallOptions, env: NodeJS.ProcessEnv = process.env): UninstallStep[] {
  const steps: UninstallStep[] = [stopService(options.home, options.dryRun)];

  const configHome = env["XDG_CONFIG_HOME"] ?? join(env["HOME"] ?? homedir(), ".config");
  const config = join(configHome, "info-spring", "config.json");
  if (existsSync(config)) {
    if (!options.dryRun) rmSync(config, { force: true });
    steps.push({ action: options.dryRun ? "会删程序配置" : "已删程序配置", path: config, done: !options.dryRun });
  }

  for (const file of instructionFiles(env)) {
    if (!existsSync(file)) continue;
    const text = readFileSync(file, "utf8");
    const range = markerRange(text);
    if (range === null) continue;
    if (!options.yes) {
      steps.push({ action: "全局指令段（需要 --yes 才动手）", path: file, done: false, detail: `第 ${range.from}–${range.to} 行，可整段删` });
      continue;
    }
    if (!options.dryRun) writeFileSync(file, stripMarkedBlock(text));
    steps.push({ action: options.dryRun ? "会删全局指令段" : "已删全局指令段", path: file, done: !options.dryRun, detail: `第 ${range.from}–${range.to} 行` });
  }

  for (const file of dshProfiles(env)) {
    const text = readFileSync(file, "utf8");
    const entry = mcpEntry(text);
    if (entry === null) continue;
    if (!options.yes) {
      steps.push({ action: "MCP 注册（需要 --yes 才动手）", path: file, done: false, detail: `第 ${entry.from}–${entry.to} 行` });
      continue;
    }
    if (!options.dryRun) writeFileSync(file, removeLines(text, entry.from, entry.to));
    steps.push({ action: options.dryRun ? "会删 MCP 注册" : "已删 MCP 注册", path: file, done: !options.dryRun, detail: `第 ${entry.from}–${entry.to} 行` });
  }

  if (existsSync(options.home)) {
    if (options.purgeData && options.yes && !options.dryRun) {
      rmSync(options.home, { recursive: true, force: true });
      steps.push({ action: "已删知识库（数据）", path: options.home, done: true, detail: "用了 --purge-data，数据没了" });
    } else {
      steps.push({
        action: "知识库（数据）保留不动",
        path: options.home,
        done: false,
        detail: options.purgeData ? "需要同时 --yes 才删" : "要删得显式加 --purge-data --yes",
      });
    }
  }

  steps.push({
    action: "程序目录要自己删",
    path: join(env["HOME"] ?? homedir(), "info-spring-app"),
    done: false,
    detail: "程序正在跑，删不了自己：退出后 rm -rf 这个目录即可（源码仓库另算）",
  });
  return steps;
}

export function formatSteps(steps: readonly UninstallStep[]): string {
  return steps
    .map((step) => {
      const mark = step.done ? "[已做]" : "[待做]";
      const detail = step.detail === undefined ? "" : `　${step.detail}`;
      return `${mark} ${step.action}：${step.path}${detail}`;
    })
    .join("\n");
}
