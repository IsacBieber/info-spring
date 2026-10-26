/**
 * T-90 性能（测试方案第 11 节）。不进每次提交，单独跑：
 *
 *   bun scripts/perf.ts [记录数=10000] [关系数=50000] [总事件数=1000000]
 *
 * 先造一个库（记录、关系、再用修订把事件数补够），再逐项计时，与上限比较；超过上限退出码为 1。
 * 上限是估算值的约 5 倍，超过就算失败，要找原因，不准放宽。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NewEvent } from "../shared/schema/events";
import { prepare, read, trees } from "../backend/src/ops/read";
import { queue } from "../backend/src/ops/queue";
import { next, start, submit } from "../backend/src/ops/review";
import { Library as Store } from "../backend/src/engine/library";
import { Ledger } from "../backend/src/persist/ledger";
import { commit } from "../backend/src/ops/write";
import { makeRandom } from "../backend/test/support/scenario";
import { asAgent, asUser, ctxOf } from "../backend/test/support/helpers";

const RECORDS = Number(process.argv[2] ?? 10_000);
const RELATIONS = Number(process.argv[3] ?? 50_000);
const EVENTS = Number(process.argv[4] ?? 1_000_000);
const AT = "2026-10-26T20:00:00+08:00";

const LIMITS: Readonly<Record<string, number>> = {
  "服务启动（快照 + 增量恢复）": 2000,
  "read（1 条）": 5,
  trees: 5,
  "prepare（含候选位置）": 20,
  "commit（10 个操作）": 50,
  "review_next（一块）": 50,
  "评审队列（1000 条改动）": 50,
  从头全量重放: 10_000,
};

const random = makeRandom(90);
const CHARS = "苹果香蕉今天天气不错实验预热收敛冷启动会议决定发布测试结论记录原文引用依据矛盾支持相关取代修订移动".split("");
const text = (length: number): string => Array.from({ length }, () => CHARS[Math.floor(random() * CHARS.length)] ?? "字").join("");

function time<T>(label: string, body: () => T, results: Map<string, number>, repeat = 1): T {
  let value: T | undefined;
  const started = performance.now();
  for (let index = 0; index < repeat; index += 1) value = body();
  const elapsed = (performance.now() - started) / repeat;
  results.set(label, elapsed);
  console.log(`${label.padEnd(28)} ${elapsed.toFixed(1).padStart(10)} ms   上限 ${LIMITS[label] ?? "-"} ms`);
  return value as T;
}

function build(store: Store): NewEvent[] {
  const batch: NewEvent[] = [];
  const flush = (): void => {
    if (batch.length === 0) return;
    store.appendEvents(batch.splice(0, batch.length));
  };
  const push = (event: NewEvent): void => {
    batch.push(event);
    if (batch.length >= 2000) flush();
  };
  const sourceText = Array.from({ length: 40 }, (_, index) => `第${index}句${text(30)}。`).join("");
  push({ type: "source_captured", actor: "agent:writer", at: AT, payload: { source_id: "s1", kind: "会话", locator: "大原文", text: sourceText, previous_source_id: null } });
  const roots = Math.max(1, Math.floor(RECORDS / 500));
  for (let index = 0; index < RECORDS; index += 1) {
    const isRoot = index < roots;
    const parent = isRoot ? null : `r${Math.floor(random() * index)}`;
    push({
      type: "record_created",
      actor: "agent:writer",
      at: AT,
      payload: {
        record_id: `r${index}`,
        title: `记录${index}${text(8)}`,
        purpose: text(20),
        key_points: [{ kp_id: "k1", text: text(30) }, { kp_id: "k2", text: text(30) }],
        detail: `${text(100)}。${text(100)}。`,
        parent_id: parent,
        source_ids: [],
        ...(isRoot ? { root_state: { goal: text(10), progress: text(10), basis: [] } } : {}),
      },
    });
  }
  for (let index = 0; index < RELATIONS; index += 1) {
    const from = Math.floor(random() * RECORDS);
    let to = Math.floor(random() * RECORDS);
    if (to === from) to = (to + 1) % RECORDS;
    push({ type: "relation_added", actor: "agent:writer", at: AT, payload: { relation_id: `rel${index}`, type: (["支持", "引用", "相关", "支持"] as const)[index % 4] ?? "相关", from: `r${from}`, to: `r${to}`, reason: "理由" } });
  }
  flush();
  const remaining = EVENTS - store.eventCount();
  const tail: NewEvent[] = [];
  for (let index = 0; index < remaining; index += 1) {
    const event: NewEvent = { type: "content_revised", actor: "agent:writer", at: AT, payload: { record_id: `r${Math.floor(random() * RECORDS)}`, aspect: "detail", value: `${text(100)}。${text(100)}。` } };
    if (index >= remaining - 1000) tail.push(event);
    else push(event);
    if (index % 100_000 === 0 && index > 0) console.log(`  已写 ${store.eventCount() + batch.length} 条事件`);
  }
  flush();
  return tail;
}

function main(): void {
  const dir = mkdtempSync(join(tmpdir(), "spring-perf-"));
  const path = join(dir, "spring.db");
  const results = new Map<string, number>();
  try {
    console.log(`造库：${RECORDS} 条记录、${RELATIONS} 条关系、${EVENTS} 条事件……`);
    const buildStarted = performance.now();
    const builder = Store.open(path);
    const tail = build(builder);
    builder.close();
    // 快照之后保留 1000 条新事件，启动必须恢复它们（测试方案第 11 节）。
    const ledger = Ledger.open(path);
    try {
      ledger.transaction(() => ledger.appendEvents(tail));
    } finally {
      ledger.close();
    }
    console.log(`造库用了 ${((performance.now() - buildStarted) / 1000).toFixed(1)} s\n`);

    const store = time("服务启动（快照 + 增量恢复）", () => Store.open(path), results);
    time("read（1 条）", () => read(asAgent(store, "agent:test", AT), { ids: ["r1234"], include_sources: false }), results, 20);
    time("trees", () => trees(asAgent(store, "agent:test", AT)), results, 20);
    time("prepare（含候选位置）", () => prepare(asAgent(store, "agent:test", AT), { title: "记录苹果实验", purpose: "实验预热收敛", key_points: ["冷启动没有测"] }), results, 10);
    time(
      "commit（10 个操作）",
      () => {
        const ids = Array.from({ length: 10 }, (_, index) => `r${100 + index}`);
        const token = store.issueToken(ids.map((id) => ({ record_id: id, semantic_version: store.semanticVersion(id) ?? 0 })), AT);
        const result = commit(ctxOf(store, { entry: "cli", actor: "agent:writer", at: AT }), { token, ops: ids.map((id) => ({ op: "revise", target: id, aspect: "detail", value: `${text(60)}。${text(60)}。` })) });
        if (!result.ok) throw new Error(JSON.stringify(result.errors.slice(0, 2)));
      },
      results,
      5,
    );
    const run = start(asAgent(store, "agent:reviewer"), "全库");
    const runId = run.run?.run_id ?? "";
    time("review_next（一块）", () => next(asAgent(store), runId, 20_000), results, 5);
    // 评审队列：1000 处改动
    for (let index = 0; index < 10; index += 1) {
      const ids = Array.from({ length: 100 }, (_, offset) => `r${2000 + index * 100 + offset}`);
      const token = store.issueToken(["r0", ...ids].map((id) => ({ record_id: id, semantic_version: store.semanticVersion(id) ?? 0 })), AT);
      const result = submit(asAgent(store, "agent:reviewer"), { run_id: runId, tokens: [token], proposals: ids.map((id) => ({ op: { op: "move", target: id, parent: "r0" }, summary: `把 ${id} 挪到 r0 下`, reason: "归类", cites: [{ source: "s1", quote: "第1句" }] })) });
      if (!result.ok) throw new Error(JSON.stringify(result.errors.slice(0, 2)));
    }
    time("评审队列（1000 条改动）", () => queue(asUser(store)), results);
    const report = time("从头全量重放", () => store.verify(), results);
    if (!report.ok) throw new Error(`重放结果不一致：${JSON.stringify(report.mismatches)}`);
    store.close();
  } catch (caught) {
    console.error("出错：", caught);
    process.exitCode = 1;
  } finally {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Windows 上库文件可能还被占着；临时目录留着无妨
    }
  }
  if (process.exitCode) {
    console.error("\n性能验收未完成。");
    return;
  }
  const failed = [...results.entries()].filter(([label, value]) => value > (LIMITS[label] ?? Number.POSITIVE_INFINITY));
  if (failed.length > 0) {
    console.log(`\n超过上限：${failed.map(([label, value]) => `${label} ${value.toFixed(0)} ms > ${LIMITS[label]} ms`).join("；")}`);
    process.exit(1);
  }
  console.log("\n全部在上限以内。");
}

main();
