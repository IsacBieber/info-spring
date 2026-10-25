/**
 * 派生状态的多重集合摘要（待解算法问题 P4；代码改进方案 3.3）。
 *
 * H = Σ h(行)，对两个独立种子各求一次、各自模 2⁶⁴ 相加，拼成 128 位，另记行数。
 * 与行的顺序无关；行重复也照样计入（不用异或）。每张表再按主键分 256 个桶，不一致时先比桶、再比桶里的行。
 * 行哈希用 Bun.hash（wyhash），比 SHA-256 快得多；两个种子合起来，碰撞概率与原来的 2¹²⁷−1 同一量级。
 */
import { VIEW_METAS, renderViews, type ViewMeta, type ViewRow, type Views } from "./views";
import type { LibraryState } from "./state";

const MASK = (1n << 64n) - 1n;
const SEEDS = [0x9e3779b97f4a7c15n, 0xc2b2ae3d27d4eb4fn] as const;
export const BUCKETS = 256;

export interface TableDigest {
  readonly count: number;
  /** 128 位摘要的十六进制。 */
  readonly digest: string;
  readonly buckets: readonly string[];
}

function rowText(meta: ViewMeta, row: ViewRow): string {
  const columns = meta.hashColumns ?? Object.keys(row).sort();
  return JSON.stringify(columns.map((column) => [column, row[column] ?? null]));
}

function hash(text: string, seed: bigint): bigint {
  return BigInt.asUintN(64, BigInt(Bun.hash.wyhash(text, seed)));
}

function keyBucket(meta: ViewMeta, row: ViewRow): number {
  return Number(BigInt(Bun.hash.wyhash(meta.key.map((column) => String(row[column] ?? "")).join("\u0000"), 1n)) % BigInt(BUCKETS));
}

function hex(a: bigint, b: bigint): string {
  return `${a.toString(16).padStart(16, "0")}${b.toString(16).padStart(16, "0")}`;
}

export function tableDigest(meta: ViewMeta, rows: readonly ViewRow[]): TableDigest {
  let a = 0n;
  let b = 0n;
  const bucketA = new Array<bigint>(BUCKETS).fill(0n);
  const bucketB = new Array<bigint>(BUCKETS).fill(0n);
  for (const row of rows) {
    const text = rowText(meta, row);
    const ha = hash(text, SEEDS[0]);
    const hb = hash(text, SEEDS[1]);
    a = (a + ha) & MASK;
    b = (b + hb) & MASK;
    const bucket = keyBucket(meta, row);
    bucketA[bucket] = ((bucketA[bucket] ?? 0n) + ha) & MASK;
    bucketB[bucket] = ((bucketB[bucket] ?? 0n) + hb) & MASK;
  }
  return { count: rows.length, digest: hex(a, b), buckets: bucketA.map((value, index) => hex(value, bucketB[index] ?? 0n)) };
}

export function digestViews(views: Views): Record<string, TableDigest> {
  return Object.fromEntries(VIEW_METAS.map((meta) => [meta.name, tableDigest(meta, views[meta.name] ?? [])]));
}

export function digestState(state: LibraryState): Record<string, TableDigest> {
  return digestViews(renderViews(state));
}

/** 两份摘要哪些表、哪些桶不同（定位用）。 */
export function diffDigests(left: Record<string, TableDigest>, right: Record<string, TableDigest>): Array<{ table: string; buckets: number[] }> {
  const result: Array<{ table: string; buckets: number[] }> = [];
  for (const meta of VIEW_METAS) {
    const a = left[meta.name];
    const b = right[meta.name];
    if (a?.digest === b?.digest && a?.count === b?.count) continue;
    const buckets: number[] = [];
    for (let index = 0; index < BUCKETS; index += 1) if (a?.buckets[index] !== b?.buckets[index]) buckets.push(index);
    result.push({ table: meta.name, buckets });
  }
  return result;
}
