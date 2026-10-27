/**
 * 一次调用的上下文：哪个库、谁在做、什么时候、从哪个入口来。
 * 时间由入口给（请求进来时取一次），业务代码里不取当前时间，同样的输入一定得到同样的结果。
 */
import type { Library } from "../engine/library";

export type Entry = "mcp" | "cli" | "web" | "test";

export interface OpContext {
  readonly library: Library;
  /** `user`，或 `agent:<模型名>#<窗口>`（测试里常省掉窗口）。由入口决定，不从请求里读。 */
  readonly actor: string;
  readonly at: string;
  readonly entry: Entry;
  /** B12：这个会话里有进行中的复核（MCP 连接记着）。 */
  readonly reviewSession?: string | null;
}

/** 给人看的执行者名字：你、模型名（不带窗口编号）。 */
export function actorName(actor: string): string {
  if (actor === "user") return "你";
  if (!actor.startsWith("agent:")) return actor;
  const name = actor.slice("agent:".length);
  const hash = name.indexOf("#");
  return hash < 0 ? name : name.slice(0, hash);
}

/** 读取令牌：记下“这次给你看了哪些记录、各是哪个语义版本”（B4、B5）。 */
export function issueToken(ctx: OpContext, recordIds: Iterable<string>): string {
  const reads = new Map<string, number>();
  for (const id of recordIds) {
    const version = ctx.library.state.records.get(id)?.semantic;
    if (version !== undefined) reads.set(id, version);
  }
  return ctx.library.issueToken([...reads].map(([record_id, semantic_version]) => ({ record_id, semantic_version })));
}
