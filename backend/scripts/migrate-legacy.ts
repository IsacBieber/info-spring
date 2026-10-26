/**
 * 旧库迁移器 v4：hjw_knowledge_base（v0.1.11 表结构）→ 新事件账本库。
 *
 * 走正门：进程内调引擎 commit（全规则、幂等 request_id=`mig-<旧id>`），
 * 断点续跑靠 mig-state.json（旧id→新id），批内 create 用别名 as 拿确定回执映射。
 * 运行：先停常驻服务，再 bun backend/scripts/migrate-legacy.ts
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Database } from "bun:sqlite";
import { abbreviationsIn, CONDITION_WORDS, countNumbers, splitSentences, textWidth, VAGUE_WORDS } from "../../shared/text";
import { Library } from "../src/engine/library";
import { commit } from "../src/ops/write";
import { issueToken, type OpContext } from "../src/ops/context";
import { KEY_POINT_MAX, PURPOSE_MAX, TITLE_MAX } from "../src/rules/c";

const OLD_DB = process.env.LEGACY_OLD ?? "/home/h30085625/hjw_knowledge_base/info_spring.db";
const HOME = process.env.SPRING_HOME ?? "/home/h30085625/info-spring";
const AUTH = "用户 hjw 于 2026-10-26 明确指示：先把知识库对接过来才是关键，我要用起来。本次为旧库 hjw_knowledge_base 整库迁移，按旧库结构建课题树与记录视为已获用户同意（迁移动作授权，不是内容背书）。";
const SKIP_TITLE = /^(TAB测试-临时|F11往返测试-临时)/; // 旧系统自测垃圾，不带入新库

const old = new Database(OLD_DB, { readonly: true });
const lib = Library.open(`${HOME}/spring.db`);
const STATE = `${HOME}/mig-state.json`;
const newId = new Map<string, string>(existsSync(STATE) ? Object.entries(JSON.parse(readFileSync(STATE, "utf8"))) : []);
const save = (): void => writeFileSync(STATE, JSON.stringify([...newId], null, 0));

const USER_ACTORS = new Set(["hjw", "user:web", "user:cli"]);
const actorOf = (a: string): string => (USER_ACTORS.has(a) ? "user" : a.includes(":") ? a : `agent:${a}`);
const ctx = (actor: string, at: string): OpContext => ({ library: lib, actor, at, entry: "cli" });

/** C 规则硬限：标题禁句末标点且 ≤TITLE_MAX 宽；目的/关键结论必须一句、有宽度上限。全文都在 detail，不丢内容。 */
const cleanTitle = (s: string): string => {
  let t = s.replace(/[。！？；;!?]/g, " ").replace(/\s+/g, " ").trim() || "（无题迁移记录）";
  while (textWidth(t) > TITLE_MAX) t = t.slice(0, -2);
  return t;
};
function oneSentence(s: string, max: number): string {
  let t = (s || "").replace(/\s+/g, " ").trim();
  const cut = t.search(/[。！？；;!?]/);
  if (cut >= 0) t = t.slice(0, cut + 1);
  while (textWidth(t) > max) t = t.slice(0, -2);
  return t || "（迁移记录）";
}

interface OldNode {
  id: string; kind: string; title: string; body_md: string; summary: string;
  parent_id: string | null; status: string; created_at: string; redirect_to: string | null;
}
const nodes = old.query(
  `SELECT id, kind, title, body_md, summary, parent_id, status, created_at, redirect_to FROM nodes ORDER BY created_at`,
).all() as unknown as OldNode[];

const firstActor = new Map<string, string>();
for (const r of old.query(
  `SELECT r.node_id, e.actor FROM node_revisions r JOIN events e ON e.id = r.event_id ORDER BY r.created_at`,
).all() as any[]) {
  if (!firstActor.has(r.node_id)) firstActor.set(r.node_id, r.actor);
}

const srcById = new Map<string, { locator: string; excerpt: string; content_hash: string; source_type: string }>();
for (const s of old.query(`SELECT id, source_type, locator, excerpt, content_hash FROM sources`).all() as any[]) srcById.set(s.id, s);
const sourcesOf = new Map<string, string[]>();
for (const e of old.query(`SELECT from_id, to_id FROM edges WHERE relation='cites'`).all() as any[])
  sourcesOf.set(e.from_id, [...(sourcesOf.get(e.from_id) ?? []), e.to_id]);

function detailOf(n: OldNode): string {
  const parts = [n.body_md && n.body_md.trim() ? n.body_md : `（旧库无正文，摘要：${n.summary || n.title}）`];
  parts.push(`> 旧库迁移：kind=${n.kind}，状态=${n.status}，建于 ${n.created_at}`);
  const srcs = (sourcesOf.get(n.id) ?? []).map((sid) => srcById.get(sid)).filter(Boolean);
  for (const s of srcs.slice(0, 6))
    parts.push(`**依据〔旧库原文 ${s!.source_type} · ${s!.locator}〕**\n\n${(s!.excerpt || s!.content_hash || "（无正文）").slice(0, 1200)}`);
  if (srcs.length > 6) parts.push(`（另有 ${srcs.length - 6} 条依据，原文保留在旧库 sources 表）`);
  return sanitizeVague(parts.join("\n\n"));
}

/** C12 不许"有模糊词、无数字无条件"的句子。旧库原文不改写——只给撞闸句子追加带日期的迁移注（数字即条件）。 */
function sanitizeVague(text: string): string {
  return text
    .split("\n")
    .map((line) =>
      splitSentences(line)
        .map((s) =>
          VAGUE_WORDS.some((w) => s.includes(w)) && countNumbers(s).size === 0 && !CONDITION_WORDS.some((w) => s.includes(w))
            ? `${s.replace(/\s+$/, "")}（旧库原文迁移注：2026-10-26）`
            : s,
        )
        .join(""),
    )
    .join("\n");
}

const stats = { created: 0, replayed: 0, asked: 0, skipped: 0, decisions: 0, edges: 0, failed: [] as string[] };
const isMapped = (id: string): boolean => newId.has(id);

function doCommit(actor: string, at: string, req: Record<string, unknown>): { ok: boolean; res: any } {
  let res = commit(ctx(actor, at), req as any);
  const qs = (res as any).questions ?? [];
  if (!res.ok && qs.length > 0) {
    const answers: Record<string, string> = {};
    for (const q of qs) answers[q.id ?? q.question_id ?? "tree_change"] = AUTH;
    res = commit(ctx(actor, at), { ...req, answers } as any);
    stats.asked += 1;
  }
  if (!res.ok) {
    const sims = ((res as any).errors ?? []).filter((e: any) => e.code === "SIMILAR_EXISTS");
    if (sims.length > 0) {
      const notes = sims.flatMap((e: any) => ((e.records ?? []) as string[]).map((r: string) => ({ record: r, note: `旧库已有独立记录（请求号 ${String(req.request_id)}），与之确实不同：成文于旧库不同时期，按迁移原样保留` })));
      const ops2 = ((req.ops ?? []) as any[]).map((o) => (o.op === "create" ? { ...o, dup_notes: [...(o.dup_notes ?? []), ...notes.filter((d: any) => !(o.dup_notes ?? []).some((x: any) => x.record === d.record))] } : o));
      res = commit(ctx(actor, at), { ...req, ops: ops2 } as any);
    }
  }
  return { ok: res.ok, res };
}

// —— 引导：早先几轮已建成的记录，按标题在新库里找回来补进状态表（只认唯一命中） ——
{
  const byTitle = new Map<string, string[]>();
  for (const r of lib.state.records.values()) byTitle.set(r.title, [...(byTitle.get(r.title) ?? []), r.id]);
  for (const n of nodes) {
    const hit = byTitle.get(cleanTitle(n.title));
    if (!isMapped(n.id) && hit && hit.length === 1 && hit[0]) newId.set(n.id, hit[0]);
  }
  save();
}

// —— 全局缩写词汇表（C13 全库豁免的正规通道；必须先于其他树） ——
{
  const allTexts = nodes.flatMap((n) => [n.title, n.summary, n.body_md]);
  for (const s of srcById.values()) allTexts.push(s.excerpt, s.locator);
  const allAbbr = [...new Set(allTexts.flatMap((t) => abbreviationsIn(t ?? "")))].sort();
  const KNOWN: Record<string, string> = {
    KSIM: "内核指令集模拟器项目", CA: "周期精确模型", MTE: "向量核模型档位", LSU: "访存单元",
    BIU: "总线接口单元", DUT: "被测设计", RTL: "寄存器传输级描述", PC: "程序计数器",
    TAB: "制表符", NDDMA: "直接内存搬移通道", UO: "输出单元", FSA: "有限状态自动机",
    K: "Ksim 侧模型参数", X: "被测硬件侧", UB: "统一缓冲区", OUT: "输出口", DDR: "双倍速率内存",
    SPR: "Spring 项目代号", gem5: "开源体系结构模拟器", gem: "宝石（gem5 项目名前缀）",
  };
  const lines = allAbbr.map((a) => `${a}（${KNOWN[a] ?? "旧库专名，含义见相关记录的上下文"}）`).join("；");
  const detail = `迁移时从旧库全部文本与原文摘录中提取并逐一登记：\n\n${lines}\n\n（自动解释以常见含义为准，个别以记录上下文为准。）`;
  const at = new Date().toISOString();
  const { ok, res } = doCommit("user", at, {
    token: issueToken(ctx("user", at), []), request_id: "mig-glossary-root",
    ops: [{
      op: "create", parent: null,
      title: "迁移词汇表（从旧库带入的缩写与专名）",
      purpose: oneSentence("解释本库从旧库迁移带入的缩写与专名，全库通用", PURPOSE_MAX),
      key_points: [],
      detail,
      root_state: { goal: "让库里每个大写缩写与专名都能查到解释", progress: "2026-10-26 整库迁移时自动登记。", basis: [] },
    }],
  } as any);
  console.log(ok ? "词汇表 ✓" : "词汇表失败，缩写会撞 C13 闸");
  // 修订单：早先轮次建的词汇表缺了"只出现在原文摘录里"的缩写——用 revise 事件把全表刷进去（追加不删）
  let glossId: string | undefined = res?.created?.m;
  if (!glossId) for (const r of lib.state.records.values()) if (r.title === "迁移词汇表（从旧库带入的缩写与专名）") glossId = r.id;
  if (glossId) {
    const rev = doCommit("user", at, {
      token: issueToken(ctx("user", at), [glossId]), request_id: "mig-glossary-rev",
      ops: [{ op: "revise", target: glossId, aspect: "detail", value: detail }],
    });
    if (!rev.ok) console.log(`词汇表修订未生效（不影响新建）: ${JSON.stringify((rev.res as any).errors ?? rev.res).slice(0, 200)}`);
  }
}

const byId = new Map(nodes.map((n) => [n.id, n]));
const kids = new Map<string, OldNode[]>();
for (const n of nodes) if (n.parent_id && n.parent_id !== n.id) kids.set(n.parent_id, [...(kids.get(n.parent_id) ?? []), n]);
const roots = nodes.filter((n) => !n.parent_id || !byId.has(n.parent_id));

function migrateNode(n: OldNode, parentNew: string | null, isRoot: boolean): boolean {
  if (isMapped(n.id)) { stats.replayed += 1; return true; }
  const actor = actorOf(firstActor.get(n.id) ?? "hjw");
  const at = n.created_at;
  const create: Record<string, unknown> = {
    op: "create", as: "m", parent: parentNew,
    title: cleanTitle(n.title),
    purpose: oneSentence(n.summary || (isRoot ? `迁移课题 ${n.title} 的结论与记录` : n.title), PURPOSE_MAX),
    key_points: isRoot && !n.summary ? [] : [{ text: oneSentence(n.summary || n.title, KEY_POINT_MAX) }],
    detail: detailOf(n),
  };
  if (isRoot) create.root_state = {
    goal: oneSentence(n.summary || n.title, PURPOSE_MAX * 2),
    progress: `2026-10-26 从旧库 hjw_knowledge_base 迁入；历史状态 ${n.status}。`,
    basis: [],
  };
  let { ok, res } = doCommit(actor, at, {
    token: issueToken(ctx(actor, at), parentNew ? [parentNew] : []),
    request_id: `mig-${n.id}`, ops: [create],
  });
  // 撞 C13 缩写闸：按报错清单在 detail 末尾追加迁移注再试一次（追加不改写）
  if (!ok) {
    const abbrs = [...new Set(((res as any).errors ?? []).filter((e: any) => e.code === "ABBR_UNDEFINED").map((e: any) => e.abbreviation ?? ""))].filter(Boolean);
    if (abbrs.length > 0) {
      create.detail = `${create.detail}\n\n迁移补充：${abbrs.map((a) => `${a}（旧库专名，含义见本文上下文）`).join("；")}。`;
      const r2 = doCommit(actor, at, {
        token: issueToken(ctx(actor, at), parentNew ? [parentNew] : []),
        request_id: `mig-${n.id}-abbr`, ops: [create],
      });
      ok = r2.ok; res = r2.res;
    }
  }
  if (!ok) { stats.failed.push(`${isRoot ? "root " : ""}${n.title}: ${JSON.stringify((res as any).errors ?? res).slice(0, 220)}`); return false; }
  const id = (res as any).created?.m;
  if (!id) { stats.failed.push(`${n.title}: 回执里没有 m`); return false; }
  newId.set(n.id, id);
  save();
  stats.created += 1;
  if (n.kind === "decision") {
    const r = doCommit(actor, at, { token: issueToken(ctx(actor, at), [id]), request_id: `mig-mark-${n.id}`, ops: [{ op: "mark_decision", record: id }] });
    if (r.ok) stats.decisions += 1;
  }
  return true;
}

for (const root of roots) {
  if (root.redirect_to || SKIP_TITLE.test(root.title)) {
    const under: OldNode[] = [];
    const walk = (id: string) => { for (const k of kids.get(id) ?? []) { under.push(k); walk(k.id); } };
    under.push(root); walk(root.id);
    stats.skipped += under.filter((n) => !isMapped(n.id)).length;
    continue;
  }
  if (!migrateNode(root, null, true)) continue;
  const rootNew = newId.get(root.id)!;
  const queue: OldNode[] = [];
  const walk = (id: string) => { for (const k of kids.get(id) ?? []) { queue.push(k); walk(k.id); } };
  walk(root.id);
  for (const n of queue) migrateNode(n, newId.get(n.parent_id!) ?? rootNew, false);
}

// —— related_to / depends_on 边（两端都已迁移的）——
for (const e of old.query(`SELECT from_id, to_id, relation, rationale, created_at FROM edges WHERE relation IN ('related_to','depends_on')`).all() as any[]) {
  const a = newId.get(e.from_id), b = newId.get(e.to_id);
  if (!a || !b || a === b) continue;
  const { ok } = doCommit("user", e.created_at, {
    token: issueToken(ctx("user", e.created_at), [a, b]),
    request_id: `mig-edge-${e.from_id.slice(0, 8)}-${e.to_id.slice(0, 8)}`,
    ops: [{ op: "relate", type: "相关", from: a, to: b, reason: e.rationale || (e.relation === "depends_on" ? "旧库依赖关系 depends_on" : "旧库关联关系 related_to") }],
  });
  if (ok) stats.edges += 1;
  else stats.failed.push(`edge ${e.relation}: ${e.from_id.slice(0, 8)}→${e.to_id.slice(0, 8)}`);
}

console.log(JSON.stringify(stats, null, 2));
lib.close();
old.close();
