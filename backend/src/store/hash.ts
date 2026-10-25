/**
 * 派生表的多重集合加法哈希（事件与派生值 4.4，待解算法问题 P4 的采用方案）：
 *
 *   H = Σ h(行) mod p，p = 2¹²⁷ − 1，另存行数；
 *   每张表再按主键分成 256 个桶，各有一个同样的摘要。
 *
 * 比较两份派生状态时先比整表摘要，再比 256 个桶，最后只逐行比不一致的那个桶。
 */
import type { Database } from "bun:sqlite";

/** 梅森素数 p = 2¹²⁷ − 1。 */
export const HASH_PRIME: bigint = (1n << 127n) - 1n;
export const BUCKET_COUNT = 256;

/** 一行值的 SQLite 表示。 */
export type SqlValue = string | number | null;

/** 一张派生表的元信息：列顺序（哈希和比较都用它）与主键列。 */
export interface TableMeta {
  readonly name: string;
  readonly columns: readonly string[];
  readonly pkColumns: readonly string[];
  /**
   * 参与摘要的列（默认全部）。依据树的“依据父节点”只是维护用的指针：增量维护和全量重放
   * 都对，但可能指向不同的父节点（4.2），所以不进摘要；“有没有依据”才是派生值本身。
   */
  readonly hashColumns?: readonly string[];
}

/** 表的一行（列名 → 值）。 */
export type TableRow = Readonly<Record<string, SqlValue>>;

/** 排队等待写入摘要的一条行变化（写入事务里最后统一折算）。 */
export interface HashOp {
  readonly meta: TableMeta;
  readonly oldRow: TableRow | null;
  readonly newRow: TableRow | null;
}

function sha256Hex(input: string): string {
  return new Bun.CryptoHasher("sha256").update(input, "utf8").digest("hex");
}

/** 按元信息的列顺序把一行取成值数组。 */
export function rowValues(meta: TableMeta, row: TableRow): SqlValue[] {
  return (meta.hashColumns ?? meta.columns).map((column) => row[column] ?? null);
}

/** 一行内容的哈希：sha256(列顺序固定的 JSON) mod p。 */
export function rowDigest(meta: TableMeta, row: TableRow): bigint {
  const hex = sha256Hex(JSON.stringify(rowValues(meta, row)));
  return BigInt(`0x${hex}`) % HASH_PRIME;
}

/** 主键串（分桶用）：主键列的值按顺序用 \u0000 连接。 */
export function primaryKey(meta: TableMeta, row: TableRow): string {
  return meta.pkColumns.map((column) => String(row[column] ?? "")).join("\u0000");
}

/** 主键串落在哪个桶：sha256(主键串) mod 256。 */
export function primaryKeyBucket(meta: TableMeta, row: TableRow): number {
  const hex = sha256Hex(primaryKey(meta, row));
  return Number(BigInt(`0x${hex}`) % BigInt(BUCKET_COUNT));
}

/** BigInt 的十六进制表示（存 d_hash 用）。 */
export function formatDigest(value: bigint): string {
  return value.toString(16);
}

/** 从 d_hash 的十六进制文本解析回 BigInt。 */
export function parseDigest(text: string): bigint {
  return BigInt(`0x${text}`);
}

/** 加法取模；自动处理负数（减法）。 */
function addMod(left: bigint, right: bigint): bigint {
  const sum = (left + right) % HASH_PRIME;
  return sum < 0n ? sum + HASH_PRIME : sum;
}

/**
 * 摘要的存储器：读写 d_hash，并在一次写入事务里按行变化增删。
 * bucket = -1 是整表；0..255 是分桶。
 */
export class ProjectionHasher {
  constructor(
    private readonly db: Database,
    private readonly metas: readonly TableMeta[],
  ) {}

  /** 一张表当前的（行数，摘要）。 */
  total(meta: TableMeta): { count: number; digest: bigint } {
    const row = this.db
      .query("SELECT row_count, digest FROM d_hash WHERE table_name = ? AND bucket = -1")
      .get(meta.name) as { row_count: number; digest: string } | null;
    return {
      count: row?.row_count ?? 0,
      digest: row === null ? 0n : parseDigest(row.digest),
    };
  }

  /** 一张表某个分桶的（行数，摘要）。 */
  bucket(meta: TableMeta, bucket: number): { count: number; digest: bigint } {
    const row = this.db
      .query("SELECT row_count, digest FROM d_hash WHERE table_name = ? AND bucket = ?")
      .get(meta.name, bucket) as { row_count: number; digest: string } | null;
    return {
      count: row?.row_count ?? 0,
      digest: row === null ? 0n : parseDigest(row.digest),
    };
  }

  /** 把一批行变化折算进 d_hash（写入事务里在投影之后调用）。 */
  apply(ops: readonly HashOp[]): void {
    const read = this.db.query(
      "SELECT row_count, digest FROM d_hash WHERE table_name = ? AND bucket = ?",
    );
    const write = this.db.query(
      "INSERT INTO d_hash (table_name, bucket, row_count, digest) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(table_name, bucket) DO UPDATE SET row_count = excluded.row_count, digest = excluded.digest",
    );

    for (const op of ops) {
      if (op.oldRow === null && op.newRow === null) continue;
      const oldDigest = op.oldRow === null ? 0n : rowDigest(op.meta, op.oldRow);
      const newDigest = op.newRow === null ? 0n : rowDigest(op.meta, op.newRow);

      // 整表：行数与摘要各加减一次。
      const totalRow = read.get(op.meta.name, -1) as
        | { row_count: number; digest: string }
        | null;
      const totalCount = (totalRow?.row_count ?? 0) +
        (op.newRow === null ? 0 : 1) -
        (op.oldRow === null ? 0 : 1);
      const totalDigest = addMod(
        totalRow === null ? 0n : parseDigest(totalRow.digest),
        addMod(newDigest, -oldDigest),
      );
      write.run(op.meta.name, -1, totalCount, formatDigest(totalDigest));

      // 分桶：行内容没变时桶不变；否则旧行从旧桶减、新行加到新桶。
      const oldBucket = op.oldRow === null ? null : primaryKeyBucket(op.meta, op.oldRow);
      const newBucket = op.newRow === null ? null : primaryKeyBucket(op.meta, op.newRow);
      const buckets = new Set<number>();
      if (oldBucket !== null) buckets.add(oldBucket);
      if (newBucket !== null) buckets.add(newBucket);
      for (const bucket of buckets) {
        const bucketRow = read.get(op.meta.name, bucket) as
          | { row_count: number; digest: string }
          | null;
        let count = bucketRow?.row_count ?? 0;
        let digest = bucketRow === null ? 0n : parseDigest(bucketRow.digest);
        if (oldBucket === bucket && op.oldRow !== null) {
          digest = addMod(digest, -oldDigest);
          count -= 1;
        }
        if (newBucket === bucket && op.newRow !== null) {
          digest = addMod(digest, newDigest);
          count += 1;
        }
        write.run(op.meta.name, bucket, count, formatDigest(digest));
      }
    }
  }

  /** 直接把某张表的一整份状态写成摘要（全量重算或校验后用；测试也用它造坏数据）。 */
  setTotal(meta: TableMeta, count: number, digest: bigint): void {
    this.db
      .query(
        "INSERT INTO d_hash (table_name, bucket, row_count, digest) VALUES (?, -1, ?, ?) " +
          "ON CONFLICT(table_name, bucket) DO UPDATE SET row_count = excluded.row_count, digest = excluded.digest",
      )
      .run(meta.name, count, formatDigest(digest));
  }

  /** 直接写某个分桶的摘要。 */
  setBucket(meta: TableMeta, bucket: number, count: number, digest: bigint): void {
    this.db
      .query(
        "INSERT INTO d_hash (table_name, bucket, row_count, digest) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(table_name, bucket) DO UPDATE SET row_count = excluded.row_count, digest = excluded.digest",
      )
      .run(meta.name, bucket, count, formatDigest(digest));
  }
}

/**
 * 直接从表里的行扫描重算摘要（4.4：“校验时也偶尔直接扫描现有派生表重算摘要”）。
 * 返回整表与每个非空分桶的（行数，摘要）。
 */
export function scanTableDigests(
  db: Database,
  meta: TableMeta,
): { total: { count: number; digest: bigint }; buckets: Map<number, { count: number; digest: bigint }> } {
  const rows = db.query(`SELECT * FROM ${meta.name}`).all() as TableRow[];
  const buckets = new Map<number, { count: number; digest: bigint }>();
  let totalDigest = 0n;
  for (const row of rows) {
    const digest = rowDigest(meta, row);
    totalDigest = addMod(totalDigest, digest);
    const bucket = primaryKeyBucket(meta, row);
    const current = buckets.get(bucket) ?? { count: 0, digest: 0n };
    buckets.set(bucket, { count: current.count + 1, digest: addMod(current.digest, digest) });
  }
  return { total: { count: rows.length, digest: totalDigest }, buckets };
}
