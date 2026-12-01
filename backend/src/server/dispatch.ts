/**
 * 操作表：所有入口（MCP、命令行、网页）都经过这里，同一个实现。
 *
 * 谁能做什么由入口决定，不看请求体里自报的身份：
 * - 网页是你本人（user）：读、评审决定、撤回、笔记、设置；不能改记录（操作与接口 4.3）。
 * - MCP、命令行是 Agent（agent:<模型名>）：读、写入、复核；评审决定、笔记、设置只能由你在网页上做。
 */
import { z, ZodError } from "zod";
import type { Library } from "../engine/library";
import type { Entry, OpContext } from "../ops/context";
import { maintenanceOps } from "./maintenance-ops";
import { agentOps, readOps, userOps } from "./ops-table";
import { TOOL_INPUTS } from "./schemas";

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



/** commit 里每种操作要什么字段（Agent 最常在这里试错；写错时直接给形状，别再让它猜）。 */
const OP_SHAPES = [
  'create：{op:"create", parent(可为 null), title, purpose, key_points:[{text, cite?:{source, quote}}], detail, root_state?:{goal, progress, basis}}',
  'revise：{op:"revise", target, aspect:"title"|"purpose"|"detail"|"key:<kp_id>"|"key_add"|"key_remove:<kp_id>", value(前3项为字符串；key:<kp_id>为字符串或{text?,cite?}；key_add为{text,kp_id?,cite?}；key_remove为null)}',
  'move：{op:"move", target, parent}',
  'supersede：{op:"supersede", old, new, children:[{child, to:"new"|"stay"}]}',
  'relate：{op:"relate", type:"支持"|"矛盾"|"引用"|"相关", from, to, reason, cite?}',
  'unrelate：{op:"unrelate", relation, reason}',
  'mark_decision / unmark_decision：{op, record}',
  'update_root_state：{op, record, goal, progress, basis:[…]}',
].join("；");

/** 参数错在 ops/sources 或 review 里面时，把嵌套形状也带上。 */
function nestedHint(op: string, path: string): string {
  if (op === "review") return 'review 按 action 传：start({goals?,scope?})、next({run_id?,budget?})、submit({run_id?,tokens,judgments?,proposals?,goal?,seen?,next?})、status({run_id?})、finish({run_id?})、pause({run_id?})。';
  if (op !== "commit") return "";
  if (path.startsWith("ops")) return `ops 每一项按这几种形状写：${OP_SHAPES}。`;
  if (path.startsWith("sources")) return 'sources 每项：{as, kind:"会话"|"文件"|"网址"|"手动", locator, text, previous?}。';
  return "";
}

/** 路由用的小工具：这个工具认哪些参数（直接由 MCP 的工具 schema 生成，和 Agent 看到的一致）。 */
function allowedFields(op: string): string[] {
  const schema = TOOL_INPUTS[op];
  if (schema === undefined) return [];
  const json = z.toJSONSchema(schema, { io: "input" }) as { properties?: Record<string, unknown> };
  return Object.keys(json.properties ?? {});
}

/** 参数写错时，告诉它先看哪个场景的说明。 */
function sceneHint(op: string): string {
  if (op === "queue" || op === "review" || op.startsWith("review_")) return "复核";
  if (op === "trees" || op === "outline" || op === "path" || op === "search" || op === "read") return "接续";
  return "工作";
}

/** 参数不对时的统一回执：点名多写的字段，直接列出这个工具认哪些，并指到对应场景说明。 */
function toolArgsError(op: string, error: ZodError): DispatchResult {
  const issue = error.issues[0];
  const allowed = allowedFields(op);
  const hint = allowed.length === 0 ? "" : `${op} 只认这些参数：${allowed.join("、")}。`;
  const unknown = issue !== undefined && "keys" in issue && Array.isArray(issue.keys) ? `参数里多了：${issue.keys.join("、")}（记录字段不是工具参数）。` : "";
  const nested = nestedHint(op, issue?.path.join(".") ?? "");
  return {
    ok: false,
    errors: [{ code: "FORMAT_INVALID", at: issue?.path.join(".") || "input", reason: `结构不对：${issue?.message ?? ""}`, next: `${unknown}${hint}${nested}照这个写，再交一次；完整用法见 guide 的「${sceneHint(op)}」场景。` }],
  };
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
  if (call.entry === "mcp") {
    const schema = TOOL_INPUTS[call.op];
    if (schema !== undefined) {
      const parsed = schema.safeParse(call.input);
      if (!parsed.success) return toolArgsError(call.op, parsed.error);
    }
  }
  try {
    const result = handler(ctx, call.input);
    // 操作自己报的失败（规则不过、要问人……）提到外层：ok 就是“这次操作成了”；结果原样带着（里面有问题、可选项）
    const failed = result as { ok?: unknown; errors?: DispatchResult["errors"]; error?: { code: string; reason: string } } | null;
    if (failed?.ok === false) {
      // 笔记/文件夹操作返回单个 error，也要交给网页统一的 errors，不能丢掉版本冲突等原因。
      const errors = failed.errors ?? (failed.error === undefined ? [] : [{ ...failed.error, at: call.op, next: null }]);
      return { ok: false, errors, result };
    }
    return { ok: true, result };
  } catch (caught) {
    if (caught instanceof ZodError) return toolArgsError(call.op, caught);
    return {
      ok: false,
      errors: [{ code: "INTERNAL", at: "op", reason: caught instanceof Error ? caught.message : "内部错误", next: "这是程序的问题，不是你的写法问题：把这条返回原样告诉用户，停止重试" }],
    };
  }
}
