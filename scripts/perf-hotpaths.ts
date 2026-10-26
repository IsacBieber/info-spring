/** 引文、评审与网页查询的补充基准；只用内存库，bun scripts/perf-hotpaths.ts。 */
import type { NewEvent } from "../shared/schema/events";
import { findQuote } from "../shared/text";
import { Library } from "../backend/src/engine/library";
import { Ledger } from "../backend/src/persist/ledger";
import { queue } from "../backend/src/ops/queue";
import { snapshot } from "../backend/src/ops/web";
import { asUser } from "../backend/test/support/helpers";

const AT = "2026-10-27T00:00:00Z";
function measure(label: string, body: () => unknown, repeat: number): void {
  body();
  const samples: number[] = [];
  for (let i = 0; i < 5; i += 1) {
    const started = performance.now();
    for (let j = 0; j < repeat; j += 1) body();
    samples.push((performance.now() - started) / repeat);
  }
  samples.sort((a, b) => a - b);
  console.log(`${label}: ${samples[2]?.toFixed(3)} ms（5 轮中位数）`);
}

const source = `${"普通段落含有空白\n\t和表情😀。".repeat(5000)}唯一引文\n\t在末尾。`;
measure("8 万字原文：唯一引文匹配", () => findQuote(source, "唯一引文 在末尾"), 10);
measure("8 万字原文：重复引文计数", () => findQuote(source, "普通段落"), 10);

const library = Library.open(":memory:", { snapshotEvery: Number.MAX_SAFE_INTEGER });
try {
  library.appendEvents([
    { type: "source_captured", actor: "agent:bench", at: AT, payload: { source_id: "s", kind: "手动", locator: "基准生成", text: source, previous_source_id: null } },
    ...Array.from({ length: 200 }, (_, i): NewEvent => ({
      type: "record_created", actor: "agent:bench", at: AT,
      payload: { record_id: `r${i}`, parent_id: null, title: `记录${i}`, purpose: "基准", key_points: [{ kp_id: "k", text: "结论", cite: { source_id: "s", quote: "唯一引文 在末尾" } }], detail: "详细内容。", source_ids: ["s"] },
    })),
  ]);
  let revision = 0;
  measure("含引文记录：修改详细内容", () => library.appendEvents([
    { type: "content_revised", actor: "agent:bench", at: AT, payload: { record_id: "r0", aspect: "detail", value: `内容${revision++}。` } },
  ]), 10);
  library.appendEvents(Array.from({ length: 1000 }, (_, i): NewEvent => ({
    type: "proposal_submitted", actor: "agent:bench", at: AT,
    payload: { proposal_id: `p${i}`, run_id: "bench", target: `r${i % 200}`, event: { type: "record_moved", payload: { record_id: `r${i % 200}`, new_parent_id: "r199" } }, base_versions: {}, summary: "挪动记录", reason: "基准", cites: [] },
  })));
  measure("1000 条提案：队列", () => queue(asUser(library)), 5);
  measure("1000 条提案：网页快照", () => snapshot(asUser(library)), 5);
  if (!library.verify().ok) throw new Error("基准库重放不一致");
} finally {
  library.close();
}

const ledger = Ledger.open(":memory:");
try {
  for (let batch = 0; batch < 10; batch += 1) ledger.transaction(() => ledger.appendEvents(
    Array.from({ length: 10_000 }, (_, i): NewEvent => ({
      type: "content_revised", actor: "agent:bench", at: AT, callId: `call${batch * 10_000 + i}`,
      payload: { record_id: `r${i % 200}`, aspect: "detail", value: "内容" },
    })),
  ));
  measure("10 万历史事件：最近 10 次归档查询", () => ledger.recordsWrittenBy(Array.from({ length: 10 }, (_, i) => `call${99_990 + i}`)), 10);
} finally {
  ledger.close();
}
