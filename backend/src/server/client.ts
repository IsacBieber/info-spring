/**
 * 薄入口（代码改进方案 3.1）：MCP 和命令行不碰库，只把调用转给常驻服务。
 * 服务没在运行就把它拉起来（后台、和入口进程脱钩），等它就绪再转发。
 * 执行者由入口决定：从 SPRING_MODEL 读模型名，没配置就拒绝写入（服务那边判断）。
 * 执行者可以带窗口编号（`agent:<模型名>#<窗口>`）：安装时若 Agent 的 harness 把会话编号放在某个环境变量里传给 MCP 进程，
 * 就在 MCP 的 env 里设 SPRING_WINDOW_FROM=<那个变量名>（见安装提示词第 4 步）。
 * “自己写的不能自己复核”比的是窗口（同一段上下文），不是模型；没配置窗口就分不出来，不限制。
 */
import { spawn } from "node:child_process";
import { basename } from "node:path";
import type { Entry } from "../ops/context";
import type { DispatchResult } from "./dispatch";
import { readServiceLock, type ServiceInfo } from "./service";

const READY_TIMEOUT_MS = 10_000;

export function agentActor(env: NodeJS.ProcessEnv = process.env): string {
  const model = env["SPRING_MODEL"]?.trim() ?? "";
  if (model.length === 0) return "agent:";
  const from = env["SPRING_WINDOW_FROM"]?.trim() ?? "";
  const window = from.length > 0 ? (env[from]?.trim() ?? "") : "";
  return window.length > 0 ? `agent:${model}#${window}` : `agent:${model}`;
}

/** 启动常驻服务的命令：单文件可执行就是它自己，开发时是 bun + 入口脚本。 */
function serveCommand(): string[] {
  const compiled = !/^bun(\.exe)?$/iu.test(basename(process.execPath));
  return compiled ? [process.execPath, "serve"] : [process.execPath, Bun.main, "serve"];
}

async function healthy(info: ServiceInfo): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${info.port}/api/health`);
    return response.ok;
  } catch {
    return false;
  }
}

/** 确保服务在运行，返回它的地址和口令。 */
export async function ensureService(home: string): Promise<ServiceInfo> {
  const existing = readServiceLock(home);
  if (existing !== null && (await healthy(existing))) return existing;
  // detached：入口进程退出后服务还在（Windows 上不脱钩会被一起结束）
  const [command = process.execPath, ...args] = serveCommand();
  spawn(command, args, { env: { ...process.env, SPRING_HOME: home }, stdio: "ignore", detached: true, windowsHide: true }).unref();
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const info = readServiceLock(home);
    if (info !== null && (await healthy(info))) return info;
    await Bun.sleep(50);
  }
  throw new Error(`常驻服务 ${READY_TIMEOUT_MS / 1000} 秒内没有就绪（库目录 ${home}）`);
}

export interface RemoteCall {
  readonly op: string;
  readonly input: Record<string, unknown>;
  readonly session?: string | null;
}

/** 把一次调用转给服务。 */
export async function callService(home: string, entry: Entry, call: RemoteCall): Promise<DispatchResult> {
  const info = await ensureService(home);
  const response = await fetch(`http://127.0.0.1:${info.port}/rpc`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-spring-token": info.token },
    body: JSON.stringify({ op: call.op, input: call.input, actor: agentActor(), entry, session: call.session ?? null }),
  });
  return (await response.json()) as DispatchResult;
}

/** 仅给本机 CLI（如 `spring inbox`）读网页只读接口。 */
export async function callWebRead<T>(home: string, path: string): Promise<{ ok: boolean; result?: T; errors?: DispatchResult["errors"] }> {
  const info = await ensureService(home);
  const response = await fetch(`http://127.0.0.1:${info.port}${path}`);
  return (await response.json()) as { ok: boolean; result?: T; errors?: DispatchResult["errors"] };
}

/** 仅给本机交互式终端（如 `spring inbox`）提交 user 审批/撤回；普通 CLI 命令仍走 /rpc（不放行 userOps）。 */
export async function callWebOp(
  home: string,
  op: string,
  input: Record<string, unknown>,
): Promise<DispatchResult & { result?: unknown }> {
  const info = await ensureService(home);
  const response = await fetch(`http://127.0.0.1:${info.port}/api/op`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-spring-token": info.token },
    body: JSON.stringify({ op, input }),
  });
  return (await response.json()) as DispatchResult & { result?: unknown };
}
