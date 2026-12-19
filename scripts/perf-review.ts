/** 复核与网页读路径的补充基准。bun scripts/perf-review.ts [记录数] [轮次] [移动建议数] */
import { asAgent, asUser, openTempStore } from "../backend/test/support/helpers";
import { next, pause, start, submit } from "../backend/src/ops/review";
import { acceptGroup, queue, timeline } from "../backend/src/ops/queue";
import { snapshot } from "../backend/src/ops/web";
import { SearchIndex } from "../backend/src/search/engine";
import type { NewEvent } from "../shared/schema/events";

const count = Number(process.argv[2] ?? 10_000);
const rounds = Number(process.argv[3] ?? 12);
const changes = Number(process.argv[4] ?? 1000);
if (![count, rounds, changes].every(n => Number.isSafeInteger(n) && n > 0) || changes > count - 2) {
  throw new Error("参数须为正整数，建议数不能超过记录数减二");
}

function measure<T>(label: string, run: () => T, repeat = 1, prepare?: (i: number) => void): T {
  const times = [];
  let result: T;
  for (let i = 0; i < repeat; i++) {
    prepare?.(i);
    const begin = performance.now();
    result = run();
    times.push(performance.now() - begin);
  }
  times.sort((a, b) => a - b);
  console.log(label, times[Math.floor(repeat / 2)]!.toFixed(2), "ms", repeat === 1 ? "" : "（" + repeat + " 次中位数）");
  return result!;
}

const { store, cleanup } = openTempStore();
try {
  console.log({ count, rounds, changes });
  const agent = asAgent(store, "agent:reviewer");
  const web = asUser(store);
  const actor = "agent:writer", at = agent.at;
  store.appendEvents([{ type: "source_captured", actor, at,
    payload: { source_id: "s1", kind: "会话", locator: "基准", text: "按课题归类。", previous_source_id: null } }]);
  const records = Array.from({ length: count }, (_, i): NewEvent => ({
    type: "record_created", actor, at, payload: {
      record_id: "r" + i, title: "研究记录" + i, purpose: "分析检索质量", key_points: [{ kp_id: "k1", text: "对照实验" }],
      detail: "预热后的检索结果。".repeat(12), source_ids: [], parent_id: i < 2 ? null : "r" + Math.floor((i - 2) / 5),
      ...(i < 2 ? { root_state: { goal: "质量", progress: "进行中", basis: [] } } : {}),
    },
  }));
  store.appendEvents(records);
  let runId = "";
  for (let i = 0; i < rounds; i++) {
    runId = start(agent).run!.run_id;
    if (i < rounds - 1) pause(agent, runId);
  }
  const ids = Array.from({ length: changes }, (_, i) => "r" + (count - i - 1));
  measure("提交建议", () => {
    for (let i = 0; i < changes; i += 100) {
      const batch = ids.slice(i, i + 100);
      const token = store.issueToken(["r1", ...batch].map(id => ({ record_id: id, semantic_version: store.semanticVersion(id)! })), at);
      const result = submit(agent, { run_id: runId, tokens: [token], proposals: batch.map(id => ({
        op: { op: "move", target: id, parent: "r1" }, summary: "移动 " + id, reason: "归类", cites: [{ source: "s1", quote: "按课题归类" }],
      })) });
      if (!result.ok) throw Error(JSON.stringify(result.errors.slice(0, 2)));
    }
  });
  const block = measure("取下一块", () => next(agent, runId), 9);
  if (!("block" in block) || !block.block.length) throw Error("未取到复核内容");
  const rows = measure("时间线", () => timeline(web), 5);
  if (rows.length !== rounds || rows[0]?.pending !== changes) throw Error("时间线数量有误");
  measure("网页快照（含 JSON）", () => JSON.stringify(snapshot(web)), 5);
  const preview = queue(web).map(view => view.proposal_id);
  const result = measure("整组接受", () => acceptGroup(web, "位置变动", preview));
  if (!result.ok || result.events?.length !== 2 * changes || ids.some(id => store.state.records.get(id)?.parent !== "r1")) {
    throw Error(JSON.stringify(result.errors.slice(0, 2)));
  }
  // 只量保存后的索引同步，首次建索引和写入时间均不计入。
  const index = new SearchIndex();
  store.write([{ type: "note_created", actor: "user", at, payload: { note_id: "n1", folder_id: "", title: "开发日志" } }]);
  index.sync(store.state);
  measure("保存笔记后的索引同步", () => index.sync(store.state), 31, i => {
    store.write([{ type: "note_saved", actor: "user", at, payload: {
      note_id: "n1", base_rev: i, blocks: [{ type: "paragraph", content: [{ type: "text", text: "刷新日志" + i }] }],
    } }]);
  });
  const hit = index.search(store.state, "刷新日志30").hits[0];
  if (hit?.id !== "n1" || !hit.evidence.some(item => item.text === "刷新日志30")) throw Error("笔记索引未同步");
  if (!store.verify().ok) throw Error("重放不一致");
} finally {
  cleanup();
}
