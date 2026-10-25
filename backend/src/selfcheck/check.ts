/**
 * 自检检查点、备份、导出、设置与候选权重拟合（M11；实现方案 4.4/6/12，T-12/T-13 检查点、T-42）。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Store } from "../store/store";
import type { CandidateWeights } from "../read/candidates";
import { getCandidateWeights, prepare } from "../read/ops";
import type { TableDigest } from "../store/store";

export interface CheckpointInfo {
  readonly seq: number;
  readonly digests: Record<string, TableDigest>;
}

/** 保存一个已校验检查点：当时的派生表副本 + 摘要（4.4）。 */
export function checkpoint(store: Store): CheckpointInfo {
  const seq = store.eventCount();
  const tables = store.dumpTables();
  const digests: Record<string, TableDigest> = {};
  for (const table of Object.keys(tables)) digests[table] = store.scannedDigest(table);
  store.db
    .query("INSERT OR REPLACE INTO checkpoints (seq, created_at, snapshot, digests) VALUES (?, ?, ?, ?)")
    .run(seq, new Date().toISOString(), JSON.stringify(tables), JSON.stringify(digests));
  store.db.query("INSERT INTO kv (key, value) VALUES ('last_verified_checkpoint', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(seq));
  return { seq, digests };
}

export interface VerifyResult {
  readonly ok: boolean;
  readonly problems: string[];
}

/**
 * 自检（T-12/T-13 检查点部分）：
 * 1. 最近检查点的摘要 = 重放到它那个序号得到的摘要；
 * 2. 当前库 = 从头全量重放（含摘要维护）。
 */
export function verify(store: Store): VerifyResult {
  const problems: string[] = [];
  const latest = store.db
    .query("SELECT seq, digests FROM checkpoints ORDER BY seq DESC LIMIT 1")
    .get() as { seq: number; digests: string } | null;
  if (latest !== null) {
    const expected = JSON.parse(latest.digests) as Record<string, TableDigest>;
    const replayed = store.replayDigestsUpTo(latest.seq);
    for (const [table, digest] of Object.entries(expected)) {
      const actual = replayed[table];
      if (actual === undefined || actual.digest !== digest.digest || actual.count !== digest.count) {
        problems.push(`检查点(${latest.seq}) 的 ${table} 与重放不一致`);
      }
    }
  }
  const report = store.verifyFullReplay();
  if (!report.ok) {
    for (const mismatch of report.replayMismatches.slice(0, 5)) {
      problems.push(`库与从头重放不一致：${mismatch.table} 分桶 ${mismatch.bucket}`);
    }
    for (const mismatch of report.hashMismatches.slice(0, 5)) {
      problems.push(`摘要维护不一致：${mismatch.table} 分桶 ${mismatch.bucket}`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/** 备份（I2）：一个一致的库副本。 */
export function backup(store: Store, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  store.backupTo(destination);
}

/** 完整导出（I1）：事件、原文、笔记、调用记录等，JSON 一个文件。 */
export function exportAll(store: Store, destination: string): void {
  mkdirSync(dirname(destination), { recursive: true });
  const notes = store.db.query("SELECT * FROM d_notes").all();
  const folders = store.db.query("SELECT * FROM d_folders").all();
  const calls = store.db.query("SELECT * FROM calls").all();
  const runs = store.db.query("SELECT * FROM review_runs").all();
  const payload = {
    schema_version: store.db.query("SELECT value FROM kv WHERE key = 'schema_version'").get(),
    exported_at: new Date().toISOString(),
    events: store.readEvents(),
    sources: store.readSources(),
    notes,
    folders,
    calls,
    review_runs: runs,
  };
  writeFileSync(destination, JSON.stringify(payload, null, 2), "utf8");
}

export function getSetting(store: Store, key: string): string | null {
  const row = store.db.query("SELECT value FROM kv WHERE key = ?").get(`settings.${key}`) as
    | { value: string }
    | null;
  return row === null ? null : row.value;
}

export function setSetting(store: Store, key: string, value: string): void {
  store.db
    .query("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(`settings.${key}`, value);
}

export interface FitResult {
  readonly weights: CandidateWeights;
  readonly before: number;
  readonly after: number;
}

interface TruthRow {
  record_id: string;
  title: string;
  purpose: string;
  keyPoints: string[];
  parent: string;
}

/**
 * T-42：用库里已有记录的父节点当标注，做留一法（把这条记录和它的子树当作还不存在），
 * 在一组权重里挑前 5 命中率最高的，存进设置。数据太少（少于 20 条有父节点的记录）时保留初值。
 */
export function fitCandidateWeights(store: Store): FitResult {
  const rows = store.db.query("SELECT record_id, title, purpose, key_points, parent_id FROM d_p1_records r JOIN d_p6_valid v USING (record_id) WHERE v.valid = 1").all() as Array<{
    record_id: string;
    title: string;
    purpose: string;
    key_points: string;
    parent_id: string | null;
  }>;
  const childrenOf = new Map<string, string[]>();
  for (const row of rows) if (typeof row.parent_id === "string") childrenOf.set(row.parent_id, [...(childrenOf.get(row.parent_id) ?? []), row.record_id]);
  const subtree = (id: string): Set<string> => {
    const found = new Set<string>([id]);
    const stack = [id];
    while (stack.length > 0) for (const child of childrenOf.get(stack.pop() ?? "") ?? []) if (!found.has(child)) {
      found.add(child);
      stack.push(child);
    }
    return found;
  };
  const truth: TruthRow[] = rows.flatMap((row) => {
    if (typeof row.parent_id !== "string") return [];
    const keyPoints: string[] = [];
    try {
      const parsed: unknown = JSON.parse(row.key_points);
      if (Array.isArray(parsed)) {
        for (const keyPoint of parsed) {
          if (typeof keyPoint === "object" && keyPoint !== null && typeof (keyPoint as { text?: unknown }).text === "string") {
            keyPoints.push(String((keyPoint as { text: string }).text));
          }
        }
      }
    } catch {
      // ignore
    }
    return [{ record_id: row.record_id, title: row.title, purpose: row.purpose, keyPoints, parent: row.parent_id }];
  });
  const at = new Date().toISOString();
  const rate = (weights: CandidateWeights): number => {
    if (truth.length === 0) return 0;
    let hits = 0;
    for (const item of truth) {
      const result = prepare(store, { title: item.title, purpose: item.purpose, key_points: item.keyPoints }, at, weights, subtree(item.record_id));
      if (result.candidates.some((candidate) => candidate.record_id === item.parent)) hits += 1;
    }
    return hits / truth.length;
  };
  const before = rate(getCandidateWeights(store));
  let best = getCandidateWeights(store);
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
  setSetting(store, "candidate_weights", JSON.stringify(best));
  return { weights: best, before, after: bestRate };
}
