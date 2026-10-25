/**
 * 维护：自检、备份、导出、设置、候选位置权重拟合（实现方案第 6 节；规则总表 I1、I2；T-42）。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Library } from "../engine/library";
import { prepareFor } from "./read";
import { candidateWeights, type CandidateWeights } from "./search";

export interface VerifyResult {
  readonly ok: boolean;
  readonly problems: string[];
}

/** 自检（事件与派生值 4.4）：内存 = 从头重放；内存 = 最近快照 + 之后的事件。 */
export function verify(library: Library): VerifyResult {
  const problems: string[] = [];
  for (const [label, report] of [["从头重放", library.verify()], ["快照恢复", library.verifySnapshot()]] as const) {
    for (const mismatch of report.mismatches.slice(0, 5)) problems.push(`内存与${label}不一致：${mismatch.table}（分桶 ${mismatch.buckets.slice(0, 5).join("、")}）`);
  }
  return { ok: problems.length === 0, problems };
}

/** 备份（I2）：一个一致的库副本。 */
export function backup(library: Library, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  library.ledger.backupTo(destination);
}

/** 完整导出（I1）：事件、原文、调用记录、复核轮次，一个 JSON 文件。 */
export function exportAll(library: Library, destination: string, at: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  const db = library.db;
  writeFileSync(
    destination,
    JSON.stringify(
      {
        schema_version: db.query("SELECT value FROM kv WHERE key = 'schema_version'").get(),
        exported_at: at,
        events: library.readEvents(),
        voided: [...library.voidedSeqs()],
        sources: library.readSources(),
        calls: db.query("SELECT * FROM calls").all(),
        review_runs: db.query("SELECT * FROM review_runs").all(),
      },
      null,
      2,
    ),
    "utf8",
  );
}

export interface FitResult {
  readonly weights: CandidateWeights;
  readonly before: number;
  readonly after: number;
}

/**
 * T-42：用库里已有记录的父节点当标注做留一法（把这条记录和它的子树当作还不存在），
 * 在一组权重里挑前 5 命中率最高的，存进设置。少于 20 条有父节点的记录时保留初值。
 */
export function fitCandidateWeights(library: Library): FitResult {
  const state = library.state;
  const subtree = (id: string): Set<string> => {
    const found = new Set([id]);
    const stack = [id];
    while (stack.length > 0) for (const child of state.children.get(stack.pop() ?? "")) if (!found.has(child)) (found.add(child), stack.push(child));
    return found;
  };
  const truth = [...state.records.values()].filter((record) => record.valid && record.parent !== null);
  const rate = (weights: CandidateWeights): number => {
    if (truth.length === 0) return 0;
    let hits = 0;
    for (const record of truth) {
      const result = prepareFor(state, { title: record.title, purpose: record.purpose, key_points: record.keyPoints.map((keyPoint) => keyPoint.text) }, weights, subtree(record.id));
      if (result.candidates.some((candidate) => candidate.record_id === record.parent)) hits += 1;
    }
    return hits / truth.length;
  };
  const initial = candidateWeights(library.ledger);
  const before = rate(initial);
  let best = initial;
  let bestRate = before;
  if (truth.length >= 20) {
    for (const self of [0.5, 1, 2]) {
      for (const child of [0, 0.5, 0.8, 1.5]) {
        for (const descendants of [0, 0.25, 0.5, 1]) {
          const candidate = { self, child, descendants };
          const candidateRate = rate(candidate);
          if (candidateRate > bestRate) {
            best = candidate;
            bestRate = candidateRate;
          }
        }
      }
    }
  }
  library.ledger.setSetting("candidate_weights", JSON.stringify(best));
  return { weights: best, before, after: bestRate };
}
