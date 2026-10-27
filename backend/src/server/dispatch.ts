/**
 * 操作表：所有入口（MCP、命令行、网页）都经过这里，同一个实现。
 *
 * 谁能做什么由入口决定，不看请求体里自报的身份：
 * - 网页是你本人（user）：读、评审决定、撤回、笔记、设置；不能改记录（操作与接口 4.3）。
 * - MCP、命令行是 Agent（agent:<模型名>）：读、写入、复核；评审决定、笔记、设置只能由你在网页上做。
 */
import { ZodError } from "zod";
import type { Library } from "../engine/library";
import type { Entry, OpContext } from "../ops/context";
import { maintenanceOps } from "./maintenance-ops";
import { agentOps, readOps, userOps } from "./ops-table";

export interface Call {
  readonly op: string;
  readonly input: Record<string, unknown>;
  readonly actor: string;
  readonly entry: Entry;
  readonly at: string;
  /** B12：MCP 连接里有进行中的复核。 */
  readonly reviewSession?: string | null;
}

export interface DispatchResult {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly errors?: ReadonlyArray<{ code: string; at: string; reason: string; next: string | null }>;
}

export type OpHandler = (ctx: OpContext, input: Record<string, unknown>) => unknown;

function refuse(reason: string, next: string | null): DispatchResult {
  return { ok: false, errors: [{ code: "FORMAT_INVALID", at: "op", reason, next }] };
}

export function dispatch(library: Library, call: Call): DispatchResult {
  // 复核会话可能已经在网页上被手动结束：只有这一轮还没结束，才算“复核中”（B12）
  const sessionRun = call.reviewSession ? library.ledger.getRun(call.reviewSession) : null;
  const reviewSession = call.reviewSession && sessionRun !== null && sessionRun.finished_seq === null ? call.reviewSession : null;
  const ctx: OpContext = { library, actor: call.actor, at: call.at, entry: call.entry, reviewSession };
  // 模型名不能空（`agent:` 或 `agent:#窗口` 都算没配置）
  const agent = /^agent:[^#]/u.test(call.actor);
  const user = call.actor === "user";
  let handler: OpHandler | undefined = readOps[call.op];
  if (handler === undefined && agentOps[call.op] !== undefined) {
    if (!agent) return user ? refuse("网页不能改记录（操作与接口 4.3）", null) : refuse("没有配置模型名（环境变量 SPRING_MODEL）", "在 Agent 的 MCP 配置里设 SPRING_MODEL，再重试");
    handler = agentOps[call.op];
  }
  if (handler === undefined && userOps[call.op] !== undefined) {
    if (!user || call.entry !== "web") return refuse("评审决定、笔记和设置只能由用户在网页上做", "把改动留在评审队列里，告诉用户去网页处理");
    handler = userOps[call.op];
  }
  if (handler === undefined && maintenanceOps[call.op] !== undefined && call.entry !== "mcp") handler = maintenanceOps[call.op];
  if (handler === undefined) return refuse(`没有这个操作：${call.op}`, "看工具列表，或调 guide");
  try {
    const result = handler(ctx, call.input);
    // 操作自己报的失败（规则不过、要问人……）提到外层：ok 就是“这次操作成了”；结果原样带着（里面有问题、可选项）
    const failed = result as { ok?: unknown; errors?: DispatchResult["errors"] } | null;
    if (failed?.ok === false) return { ok: false, errors: failed.errors ?? [], result };
    return { ok: true, result };
  } catch (caught) {
    if (caught instanceof ZodError) {
      const issue = caught.issues[0];
      return { ok: false, errors: [{ code: "FORMAT_INVALID", at: issue?.path.join(".") || "input", reason: `结构不对：${issue?.message ?? ""}`, next: "按工具的参数格式补齐，再交" }] };
    }
    return {
      ok: false,
      errors: [{ code: "INTERNAL", at: "op", reason: caught instanceof Error ? caught.message : "内部错误", next: "这是程序的问题，不是你的写法问题：把这条返回原样告诉用户，停止重试" }],
    };
  }
}
