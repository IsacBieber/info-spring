/**
 * 检索评测：拿一组“问题 → 应该找到哪几条”去问正在运行的服务，看排第几。
 *
 *   bun scripts/search-eval.ts <题目.json> [--home=<库目录>]
 *
 * 题目文件：
 *   [
 *     { "q": "数据什么时候被清掉", "expect": ["r2"], "kind": "换说法" },
 *     { "q": "今天中午吃什么", "expect": [], "kind": "库里没有" }
 *   ]
 * expect 写记录（或原文、笔记）编号，命中其中任意一个就算找到；空数组表示库里本来就没有。
 * kind 随便写，用来分类统计（建议：原词、换说法、模糊描述、编号代码、长文末尾、库里没有）。
 *
 * 只读：通过 HTTP 调服务的 /api/search，不碰库文件。服务要先开着（spring web）。
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

interface Question {
  readonly q: string;
  readonly expect: readonly string[];
  readonly kind?: string;
}

interface Hit {
  readonly id: string;
  readonly mode: string;
  readonly where: string;
  readonly title: string;
}

interface Result {
  readonly hits: Hit[];
  readonly clarify?: { options: Array<{ id: string }> };
  readonly semantic: boolean;
  readonly weak: boolean;
}

const args = process.argv.slice(2);
const file = args.find((arg) => !arg.startsWith("--"));
if (file === undefined) {
  console.error("用法：bun scripts/search-eval.ts <题目.json> [--home=<库目录>]");
  process.exit(1);
}
const home = args.find((arg) => arg.startsWith("--home="))?.slice(7) ?? process.env["SPRING_HOME"] ?? join(homedir(), "info-spring");
const lock = JSON.parse(readFileSync(join(home, "service.lock"), "utf8")) as { port: number };
const base = `http://127.0.0.1:${lock.port}`;
const questions = JSON.parse(readFileSync(file, "utf8")) as Question[];

const health = (await (await fetch(`${base}/api/health`)).json()) as { search?: { state: string; encoded: number; pending: number } };
console.log(`服务 ${base}  按意思检索：${health.search?.state ?? "未知"}（已编码 ${health.search?.encoded ?? 0}，待编码 ${health.search?.pending ?? 0}）\n`);
if (health.search?.state === "ready" && (health.search.pending ?? 0) > 0) console.log("提醒：还有单位没编码完，按意思检索的结果会偏少；等 pending 为 0 再跑更准。\n");

type Row = { q: string; kind: string; rank: number | null; mode: string; clarified: boolean; ms: number; noAnswer: boolean; ok: boolean; top: string };
const rows: Row[] = [];
for (const question of questions) {
  const started = performance.now();
  const response = (await (await fetch(`${base}/api/search?q=${encodeURIComponent(question.q)}`)).json()) as { ok: boolean; result: Result };
  const ms = performance.now() - started;
  const result = response.result;
  const noAnswer = question.expect.length === 0;
  const index = result.hits.findIndex((hit) => question.expect.includes(hit.id));
  const rank = index >= 0 ? index + 1 : null;
  const clarified = result.clarify?.options.some((option) => question.expect.includes(option.id)) ?? false;
  // 库里没有的题：没结果、或全是弱匹配，就算答对
  const ok = noAnswer ? result.hits.length === 0 || result.weak : rank !== null && rank <= 5;
  const top = result.hits.slice(0, 3).map((hit) => `${hit.id}(${hit.where}${hit.mode === "bigram" ? "" : `·${hit.mode}`})`).join(" ");
  rows.push({ q: question.q, kind: question.kind ?? "未分类", rank, mode: index >= 0 ? (result.hits[index]?.mode ?? "") : "", clarified, ms, noAnswer, ok, top });
}

const pct = (part: number, whole: number): string => (whole === 0 ? "-" : `${Math.round((part / whole) * 100)}%`);
console.log("| 题 | 类别 | 名次 | 怎么找到的 | 反问里有 | 耗时 | 前三 |");
console.log("|---|---|---|---|---|---|---|");
for (const row of rows) {
  const rank = row.noAnswer ? (row.ok ? "✓ 没乱给" : "✗ 乱给了") : row.rank === null ? "✗ 没找到" : `${row.rank}`;
  console.log(`| ${row.q} | ${row.kind} | ${rank} | ${row.mode} | ${row.clarified ? "是" : ""} | ${Math.round(row.ms)}ms | ${row.top} |`);
}

console.log("\n按类别：");
const kinds = [...new Set(rows.map((row) => row.kind))];
for (const kind of [...kinds, "全部"]) {
  const group = kind === "全部" ? rows : rows.filter((row) => row.kind === kind);
  const answerable = group.filter((row) => !row.noAnswer);
  const first = answerable.filter((row) => row.rank === 1).length;
  const top5 = answerable.filter((row) => row.rank !== null && row.rank <= 5).length;
  const helped = answerable.filter((row) => row.rank !== 1 && row.clarified).length;
  const empty = group.filter((row) => row.noAnswer);
  const parts = [`${group.length} 题`];
  if (answerable.length > 0) parts.push(`第一名 ${pct(first, answerable.length)}`, `前五 ${pct(top5, answerable.length)}`, `不在第一但反问里有 ${helped}`);
  if (empty.length > 0) parts.push(`库里没有的题没乱给 ${pct(empty.filter((row) => row.ok).length, empty.length)}`);
  console.log(`  ${kind}：${parts.join("，")}`);
}
const times = rows.map((row) => row.ms).sort((left, right) => left - right);
console.log(`\n耗时：中位 ${Math.round(times[Math.floor(times.length / 2)] ?? 0)}ms，最慢 ${Math.round(times.at(-1) ?? 0)}ms（含网络往返）`);
