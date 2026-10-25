/**
 * 存储层：建表、只追加触发器、写入事务、基础投影、摘要、全量重放（实现方案 4、M2）。
 *
 * 一次写入的顺序（事务里，要么全成要么全不成，A5）：
 *   1. 写事件行（source_captured 同时把原文写进 sources）；
 *   2. 套用基础投影 P1–P9；
 *   3. 把投影产生的行变化折算进 d_hash；
 *   4. 提交。
 * 每一步之后可以挂 onStep 钩子（测试 T-11 用它逐步注入异常，验证回滚）。
 */
import { Database } from "bun:sqlite";
// schema.sql 以文本形式内嵌，编译成单文件后也能建库
// @ts-expect-error Bun 的 text import
import SCHEMA_SQL from "./schema.sql" with { type: "text" };
import { join } from "node:path";
import type {
  EventType,
  NewEvent,
  SourceCapturedPayload,
  StoredEvent,
} from "../../../shared/schema/events";
import { eventIdForSeq } from "../../../shared/schema/events";
import { P_TABLES, applyProjection, type ProjectionContext } from "../domain/projections/p";
import { S_TABLES, applyState, computeStateBatch, eventTouchedRecords, markReviewTodo } from "../domain/state/s";
import { indexDoc, unindexDoc } from "../search/index";
import { NOTE_TABLES, applyNoteEvent, notePlainText } from "../notes/notes";
import {
  ProjectionHasher,
  formatDigest,
  parseDigest,
  rowValues,
  scanTableDigests,
  type HashOp,
  type SqlValue,
  type TableMeta,
  type TableRow,
} from "./hash";


const SCHEMA_VERSION = "2";

/** P1–P9 + S1–S6：全部要维护摘要、参与重放比较的派生表。 */
export const DERIVED_TABLES: readonly TableMeta[] = [...P_TABLES, ...S_TABLES, ...NOTE_TABLES];

/** 写入事务里可以被测试注入异常的位置。 */
export const APPEND_STEPS = ["insert-events", "apply-projections", "update-hashes"] as const;
export type AppendStep = (typeof APPEND_STEPS)[number];

export interface AppendOptions {
  readonly onStep?: (step: AppendStep) => void;
  /** 和其它写入同一事务执行的附加动作（调用记录、幂等响应、问题等）。 */
  readonly extraWrites?: (db: Database) => void;
}

export interface StoredSource {
  readonly source_id: string;
  readonly kind: string;
  readonly locator: string;
  readonly text: string;
  readonly previous_source_id: string | null;
}

/** 一张派生表的摘要（十六进制文本，便于跨进程序列化比较）。 */
export interface TableDigest {
  readonly table: string;
  readonly count: number;
  readonly digest: string;
}

export interface BucketMismatch {
  readonly table: string;
  readonly bucket: number;
  readonly diskDigest: string;
  readonly replayDigest: string;
  readonly differingKeys: readonly string[];
}

export interface VerifyReport {
  readonly ok: boolean;
  /** 增量维护的摘要 vs 直接扫描：不一致说明摘要维护本身有 bug 或有人改了派生表。 */
  readonly hashMismatches: readonly BucketMismatch[];
  /** 库里的派生表 vs 从头重放：不一致说明增量结果和定义直接算的不一样。 */
  readonly replayMismatches: readonly BucketMismatch[];
}

function tableMeta(name: string): TableMeta {
  const meta = DERIVED_TABLES.find((candidate) => candidate.name === name);
  if (meta === undefined) throw new Error(`没有这张派生表：${name}`);
  return meta;
}

function migrate(db: Database): void {
  // 开发期：schema.sql 全部是 CREATE ... IF NOT EXISTS，直接幂等地补齐。
  // 正式的有编号迁移与迁移前备份在 M11（I2）。
  db.exec(SCHEMA_SQL);
  const version = db
    .query("SELECT value FROM kv WHERE key = 'schema_version'")
    .get() as { value: string } | null;
  if (version === null) {
    db.query("INSERT INTO kv (key, value) VALUES ('schema_version', ?)").run(SCHEMA_VERSION);
    return;
  }
  if (version.value === SCHEMA_VERSION) return;
  if (Number(version.value) < Number(SCHEMA_VERSION)) {
    db.query("UPDATE kv SET value = ? WHERE key = 'schema_version'").run(SCHEMA_VERSION);
    return;
  }
  throw new Error(`库的结构版本是 ${version.value}，程序需要 ${SCHEMA_VERSION}（升级迁移在 M11）`);
}

export class Store {
  private readonly hasher: ProjectionHasher;

  constructor(
    readonly db: Database,
    readonly path: string,
  ) {
    this.hasher = new ProjectionHasher(db, DERIVED_TABLES);
  }

  /** 打开（或新建）一个库。 */
  static open(path: string): Store {
    const db = new Database(path, { create: true });
    db.exec("PRAGMA foreign_keys = ON;");
    if (path !== ":memory:") {
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("PRAGMA synchronous = NORMAL;");
    }
    migrate(db);
    return new Store(db, path);
  }

  close(): void {
    this.db.close();
  }

  // -------------------------------------------------------------------------
  // 读
  // -------------------------------------------------------------------------

  /** 下一个事件序号。只在一个写入事务里调用（单写者）。 */
  private nextSeq(): number {
    const row = this.db.query("SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM events").get() as {
      next: number;
    };
    return row.next;
  }

  eventCount(): number {
    const row = this.db.query("SELECT COUNT(*) AS count FROM events").get() as { count: number };
    return row.count;
  }

  /** 某几种类型的事件（按序号）。includeVoided 为 false 时跳过已作废的。 */
  readEventsOfType(type: EventType | readonly EventType[], options: { afterSeq?: number; includeVoided?: boolean } = {}): StoredEvent[] {
    const types = Array.isArray(type) ? type : [type];
    const placeholders = types.map(() => "?").join(", ");
    const voidedFilter = options.includeVoided === false ? " AND seq NOT IN (SELECT seq FROM voided)" : "";
    const rows = this.db
      .query(`SELECT seq, id, type, actor, call_id, via, ts, payload FROM events WHERE type IN (${placeholders}) AND seq > ?${voidedFilter} ORDER BY seq`)
      .all(...types, options.afterSeq ?? 0) as Array<{
      seq: number; id: string; type: string; actor: string; call_id: string | null; via: string | null; ts: string; payload: string;
    }>;
    return rows.map((row) => ({
      seq: row.seq,
      id: row.id,
      type: row.type as EventType,
      actor: row.actor,
      call_id: row.call_id,
      via: row.via,
      at: row.ts,
      payload: JSON.parse(row.payload) as Record<string, unknown>,
    }));
  }

  /** 已作废的事件序号（G18 回滚）。 */
  voidedSeqs(): Set<number> {
    return new Set((this.db.query("SELECT seq FROM voided").all() as Array<{ seq: number }>).map((row) => row.seq));
  }

  readEvents(afterSeq = 0): StoredEvent[] {
    const rows = this.db
      .query(
        "SELECT seq, id, type, actor, call_id, via, ts, payload FROM events WHERE seq > ? ORDER BY seq",
      )
      .all(afterSeq) as Array<{
      seq: number;
      id: string;
      type: string;
      actor: string;
      call_id: string | null;
      via: string | null;
      ts: string;
      payload: string;
    }>;
    return rows.map((row) => ({
      seq: row.seq,
      id: row.id,
      type: row.type as EventType,
      actor: row.actor,
      call_id: row.call_id,
      via: row.via,
      at: row.ts,
      payload: JSON.parse(row.payload) as Record<string, unknown>,
    }));
  }

  readSources(): StoredSource[] {
    return this.db
      .query(
        "SELECT source_id, kind, locator, text, previous_source_id FROM sources ORDER BY source_id",
      )
      .all() as StoredSource[];
  }

  /** 一张派生表的（行数，摘要）——读 d_hash 里增量维护的值。 */
  storedDigest(table: string): TableDigest {
    const meta = tableMeta(table);
    const total = this.hasher.total(meta);
    return { table, count: total.count, digest: formatDigest(total.digest) };
  }

  /** 一张派生表某个分桶的摘要。 */
  storedBucketDigest(table: string, bucket: number): TableDigest {
    const meta = tableMeta(table);
    const entry = this.hasher.bucket(meta, bucket);
    return { table, count: entry.count, digest: formatDigest(entry.digest) };
  }

  /** 直接扫描派生表重算的摘要（与 storedDigest 对比可发现摘要维护 bug）。 */
  scannedDigest(table: string): TableDigest {
    const meta = tableMeta(table);
    const scanned = scanTableDigests(this.db, meta);
    return { table, count: scanned.total.count, digest: formatDigest(scanned.total.digest) };
  }

  /** 派生表的全部行（按行内容排序，方便逐行比较）。 */
  dumpTables(): Record<string, TableRow[]> {
    const dumped: Record<string, TableRow[]> = {};
    for (const meta of DERIVED_TABLES) {
      const rows = this.db.query(`SELECT * FROM ${meta.name}`).all() as TableRow[];
      rows.sort((left, right) =>
        JSON.stringify(rowValues(meta, left)).localeCompare(JSON.stringify(rowValues(meta, right))),
      );
      dumped[meta.name] = rows;
    }
    return dumped;
  }

  /** 这张表的一行（测试与校验用）。 */
  getRow(table: string, where: string, params: readonly SqlValue[] = []): TableRow | null {
    const meta = tableMeta(table);
    const row = this.db.query(`SELECT * FROM ${meta.name} WHERE ${where}`).get(...params) as
      | TableRow
      | null;
    return row ?? null;
  }

  // -------------------------------------------------------------------------
  // 写
  // -------------------------------------------------------------------------

  /**
   * 追加一批事件（一个事务）。
   * 返回事件序号。任何一步抛错都整批回滚，库与摘要保持调用前的样子（A5）。
   */
  appendEvents(events: readonly NewEvent[], options: AppendOptions = {}): number[] {
    const seqs: number[] = [];
    const run = this.db.transaction(() => {
      let next = this.nextSeq();
      const stored: StoredEvent[] = [];

      // 1. 事件行（source_captured 同时写原文表）
      for (const input of events) {
        const seq = next;
        next += 1;
        const id = input.id ?? eventIdForSeq(seq);
        const payload = stripTransientPayload(input);
        if (input.type === "source_captured") {
          const captured = input.payload as SourceCapturedPayload;
          this.db
            .query(
              "INSERT INTO sources (source_id, kind, locator, text, previous_source_id) VALUES (?, ?, ?, ?, ?)",
            )
            .run(
              captured.source_id,
              captured.kind,
              captured.locator,
              captured.text,
              captured.previous_source_id,
            );
          indexDoc(this.db, "source", captured.source_id, captured.text);
        }
        this.db
          .query(
            "INSERT INTO events (seq, id, type, actor, call_id, via, ts, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            seq,
            id,
            input.type,
            input.actor,
            input.callId ?? null,
            input.via ?? null,
            input.at,
            JSON.stringify(payload),
          );
        stored.push({
          seq,
          id,
          type: input.type,
          actor: input.actor,
          call_id: input.callId ?? null,
          via: input.via ?? null,
          at: input.at,
          payload,
        });
        seqs.push(seq);
      }
      options.onStep?.("insert-events");

      // 2. 基础投影 P1–P9
      const ctx: ProjectionContext = { db: this.db, hashOps: [], notes: {} };
      for (const event of stored) {
        for (const key of Object.keys(ctx.notes)) delete ctx.notes[key];
        applyProjection(ctx, event);
        applyNoteEvent(ctx, event);
        applyState(ctx, event);
      }
      // 搜索索引：P1 变化的记录重灌（与事件/派生表同一事务）
      for (const op of ctx.hashOps) {
        if (op.meta.name !== "d_p1_records") continue;
        const oldId = op.oldRow === null ? null : String(op.oldRow["record_id"] ?? "");
        if (oldId !== null) unindexDoc(this.db, "record", oldId);
        if (op.newRow !== null) {
          const keyPoints = String(op.newRow["key_points"] ?? "[]");
          const keyPointTexts: string[] = [];
          try {
            const parsed: unknown = JSON.parse(keyPoints);
            if (Array.isArray(parsed)) {
              for (const keyPoint of parsed) {
                if (typeof keyPoint === "object" && keyPoint !== null) {
                  const text = (keyPoint as { text?: unknown }).text;
                  if (typeof text === "string") keyPointTexts.push(text);
                }
              }
            }
          } catch {
            // 忽略坏 JSON：索引不是权威数据
          }
          indexDoc(
            this.db,
            "record",
            String(op.newRow["record_id"] ?? ""),
            `${String(op.newRow["title"] ?? "")} ${String(op.newRow["purpose"] ?? "")} ${keyPointTexts.join(" ")} ${String(op.newRow["detail"] ?? "")}`,
          );
        }
      }
      for (const op of ctx.hashOps) {
        if (op.meta.name !== "d_notes" || op.newRow === null) continue;
        indexDoc(
          this.db,
          "note",
          String(op.newRow["note_id"] ?? ""),
          `${String(op.newRow["title"] ?? "")} ${notePlainText(String(op.newRow["blocks"] ?? "[]"))}`,
        );
      }
      options.onStep?.("apply-projections");

      // 3. 摘要
      this.hasher.apply(ctx.hashOps satisfies readonly HashOp[]);
      options.onStep?.("update-hashes");
      options.extraWrites?.(this.db);
    });
    run();
    return seqs;
  }

  // -------------------------------------------------------------------------
  // 全量重放与校验（4.4；检查点部分在 M11）
  // -------------------------------------------------------------------------

  /** 从头重放得到的内存库（不写盘、不碰现有库）。 */
  private buildReplay(): Store {
    const replay = Store.open(":memory:");
    const insertSource = replay.db.query(
      "INSERT INTO sources (source_id, kind, locator, text, previous_source_id) VALUES (?, ?, ?, ?, ?)",
    );
    for (const source of this.readSources()) {
      insertSource.run(
        source.source_id,
        source.kind,
        source.locator,
        source.text,
        source.previous_source_id,
      );
    }
    const voided = new Set<number>(
      (this.db.query("SELECT seq FROM voided").all() as Array<{ seq: number }>).map((row) => row.seq),
    );
    const events = this.readEvents().filter((event) => !voided.has(event.seq));
    const ctx: ProjectionContext = { db: replay.db, hashOps: [], notes: {} };
    // “触及”的记录要在事件当时的状态下取（移动事件的旧父不在 payload 里），先记下来。
    const touchedBySeq = new Map<number, readonly string[]>();
    for (const event of events) {
      for (const key of Object.keys(ctx.notes)) delete ctx.notes[key];
      applyProjection(ctx, event);
      touchedBySeq.set(event.seq, eventTouchedRecords(ctx, event));
      applyNoteEvent(ctx, event);
      markReviewTodo(ctx, event);
    }
    computeStateBatch(ctx, events, touchedBySeq);
    replay.hasher.apply(ctx.hashOps);
    return replay;
  }

  /** 从头重放两次的结果（测试 T-12：同一序列重放两次逐行相同、摘要相同）。 */
  replayTables(): Record<string, TableRow[]> {
    const replay = this.buildReplay();
    try {
      return replay.dumpTables();
    } finally {
      replay.close();
    }
  }

  /** 从头重放得到的内存库里各表的摘要（与库里的摘要比较，T-12）。 */
  replayDigests(): Record<string, TableDigest> {
    const replay = this.buildReplay();
    try {
      const digests: Record<string, TableDigest> = {};
      for (const meta of DERIVED_TABLES) {
        const scanned = scanTableDigests(replay.db, meta);
        digests[meta.name] = {
          table: meta.name,
          count: scanned.total.count,
          digest: formatDigest(scanned.total.digest),
        };
      }
      return digests;
    } finally {
      replay.close();
    }
  }

  /**
   * 校验（T-12/T-13 的 M2 部分）：
   * - 增量维护的摘要 vs 直接扫描：发现摘要维护 bug 或有人直接改派生表；
   * - 库里的派生表 vs 从头重放：发现增量结果与定义直接算的不一样。
   * 不一致时给出表、分桶、以及该桶里对不上的主键（分桶定位）。
   */
  verifyFullReplay(): VerifyReport {
    const replay = this.buildReplay();
    const hashMismatches: BucketMismatch[] = [];
    const replayMismatches: BucketMismatch[] = [];

    for (const meta of DERIVED_TABLES) {
      const diskScan = scanTableDigests(this.db, meta);
      const replayScan = scanTableDigests(replay.db, meta);
      const storedTotal = this.hasher.total(meta);
      const storedBuckets = new Map<number, { count: number; digest: bigint }>();
      const bucketRows = this.db
        .query("SELECT bucket, row_count, digest FROM d_hash WHERE table_name = ? AND bucket >= 0")
        .all(meta.name) as Array<{ bucket: number; row_count: number; digest: string }>;
      for (const row of bucketRows) {
        storedBuckets.set(row.bucket, { count: row.row_count, digest: parseDigest(row.digest) });
      }

      // 1. 摘要维护 vs 直接扫描
      if (
        storedTotal.count !== diskScan.total.count ||
        storedTotal.digest !== diskScan.total.digest
      ) {
        hashMismatches.push({
          table: meta.name,
          bucket: -1,
          diskDigest: formatDigest(storedTotal.digest),
          replayDigest: formatDigest(diskScan.total.digest),
          differingKeys: [],
        });
      }
      for (const [bucket, actual] of diskScan.buckets) {
        const stored = storedBuckets.get(bucket);
        if (stored === undefined || stored.digest !== actual.digest || stored.count !== actual.count) {
          hashMismatches.push({
            table: meta.name,
            bucket,
            diskDigest: stored === undefined ? "0" : formatDigest(stored.digest),
            replayDigest: formatDigest(actual.digest),
            differingKeys: [],
          });
        }
      }
      for (const [bucket, stored] of storedBuckets) {
        if (!diskScan.buckets.has(bucket) && stored.count !== 0) {
          hashMismatches.push({
            table: meta.name,
            bucket,
            diskDigest: formatDigest(stored.digest),
            replayDigest: "0",
            differingKeys: [],
          });
        }
      }

      // 2. 库 vs 从头重放
      if (
        diskScan.total.count !== replayScan.total.count ||
        diskScan.total.digest !== replayScan.total.digest
      ) {
        replayMismatches.push({
          table: meta.name,
          bucket: -1,
          diskDigest: formatDigest(diskScan.total.digest),
          replayDigest: formatDigest(replayScan.total.digest),
          differingKeys: [],
        });
      }
      const allBuckets = new Set<number>([...diskScan.buckets.keys(), ...replayScan.buckets.keys()]);
      for (const bucket of allBuckets) {
        const diskBucket = diskScan.buckets.get(bucket) ?? { count: 0, digest: 0n };
        const replayBucket = replayScan.buckets.get(bucket) ?? { count: 0, digest: 0n };
        if (diskBucket.count === replayBucket.count && diskBucket.digest === replayBucket.digest) {
          continue;
        }
        replayMismatches.push({
          table: meta.name,
          bucket,
          diskDigest: formatDigest(diskBucket.digest),
          replayDigest: formatDigest(replayBucket.digest),
          differingKeys: differingKeysInBucket(this, replay, meta, bucket),
        });
      }
    }

    replay.close();
    return {
      ok: hashMismatches.length === 0 && replayMismatches.length === 0,
      hashMismatches,
      replayMismatches,
    };
  }

/**
   * 撤销后重建派生表（G18 回滚）：按“跳过作废事件”的规则重放，把 P1–P9/S1–S6 整表替换掉，
   * 摘要扫描重算，搜索索引重灌。事件表本身不动（只追加）。
   */
  rebuildDerived(voidedSeqs: ReadonlySet<number>): void {
    const replay = this.buildReplaySkipping(voidedSeqs);
    try {
      const run = this.db.transaction(() => {
        for (const meta of DERIVED_TABLES) {
          this.db.query(`DELETE FROM ${meta.name}`).run();
          const rows = replay.db.query(`SELECT * FROM ${meta.name}`).all() as TableRow[];
          const columns = meta.columns;
          const placeholders = columns.map(() => "?").join(", ");
          const insert = this.db.query(
            `INSERT INTO ${meta.name} (${columns.join(", ")}) VALUES (${placeholders})`,
          );
          for (const row of rows) insert.run(...columns.map((column) => row[column] ?? null));
          const scanned = scanTableDigests(this.db, meta);
          this.hasher.setTotal(meta, scanned.total.count, scanned.total.digest);
          for (let bucket = 0; bucket < 256; bucket += 1) {
            const entry = scanned.buckets.get(bucket);
            this.hasher.setBucket(meta, bucket, entry?.count ?? 0, entry?.digest ?? 0n);
          }
        }
        this.db.query("DELETE FROM search_index").run();
        for (const row of this.db.query("SELECT * FROM d_p1_records").all() as TableRow[]) {
          const keyPointsText = String(row["key_points"] ?? "[]");
          let keyPoints = "";
          try {
            const parsed: unknown = JSON.parse(keyPointsText);
            if (Array.isArray(parsed)) {
              keyPoints = parsed
                .map((item) => (typeof item === "object" && item !== null && typeof (item as { text?: unknown }).text === "string" ? String((item as { text: string }).text) : ""))
                .join(" ");
            }
          } catch {
            keyPoints = "";
          }
          indexDoc(this.db, "record", String(row["record_id"] ?? ""), `${String(row["title"] ?? "")} ${String(row["purpose"] ?? "")} ${keyPoints} ${String(row["detail"] ?? "")}`);
        }
        for (const source of this.readSources()) indexDoc(this.db, "source", source.source_id, source.text);
        // 笔记表不在派生表重建范围内（笔记事件不会被回滚），但搜索索引整张清掉了，要把笔记也灌回去
        for (const row of this.db.query("SELECT note_id, title, blocks FROM d_notes").all() as TableRow[]) {
          indexDoc(this.db, "note", String(row["note_id"] ?? ""), `${String(row["title"] ?? "")} ${notePlainText(String(row["blocks"] ?? "[]"))}`);
        }
      });
      run();
    } finally {
      replay.close();
    }
  }

  /** 跳过作废事件的全量重放（内存库）。 */
  private buildReplaySkipping(voidedSeqs: ReadonlySet<number>): Store {
    const replay = Store.open(":memory:");
    const insertSource = replay.db.query(
      "INSERT INTO sources (source_id, kind, locator, text, previous_source_id) VALUES (?, ?, ?, ?, ?)",
    );
    for (const source of this.readSources()) {
      insertSource.run(source.source_id, source.kind, source.locator, source.text, source.previous_source_id);
    }
    const ctx: ProjectionContext = { db: replay.db, hashOps: [], notes: {} };
    const events = this.readEvents().filter((event) => !voidedSeqs.has(event.seq));
    for (const event of events) {
      for (const key of Object.keys(ctx.notes)) delete ctx.notes[key];
      applyProjection(ctx, event);
      applyNoteEvent(ctx, event);
      markReviewTodo(ctx, event);
    }
    computeStateBatch(ctx, events);
    replay.hasher.apply(ctx.hashOps);
    return replay;
  }
/** 重放到指定序号（含）的派生表摘要（T-13：检查点 + 之后的事件重放 = 从头全量重放）。 */
  replayDigestsUpTo(limitSeq: number): Record<string, TableDigest> {
    const voided = new Set<number>(
      (this.db.query("SELECT seq FROM voided").all() as Array<{ seq: number }>).map((row) => row.seq),
    );
    const replay = Store.open(":memory:");
    try {
      const insertSource = replay.db.query(
        "INSERT INTO sources (source_id, kind, locator, text, previous_source_id) VALUES (?, ?, ?, ?, ?)",
      );
      for (const source of this.readSources()) {
        insertSource.run(source.source_id, source.kind, source.locator, source.text, source.previous_source_id);
      }
      const ctx: ProjectionContext = { db: replay.db, hashOps: [], notes: {} };
      const events = this.readEvents().filter((event) => event.seq <= limitSeq && !voided.has(event.seq));
      for (const event of events) {
        for (const key of Object.keys(ctx.notes)) delete ctx.notes[key];
        applyProjection(ctx, event);
        applyNoteEvent(ctx, event);
        markReviewTodo(ctx, event);
      }
      computeStateBatch(ctx, events);
      const digests: Record<string, TableDigest> = {};
      for (const meta of DERIVED_TABLES) {
        const scanned = scanTableDigests(replay.db, meta);
        digests[meta.name] = { table: meta.name, count: scanned.total.count, digest: formatDigest(scanned.total.digest) };
      }
      return digests;
    } finally {
      replay.close();
    }
  }

  /** 记一次写入的读写集（G18 精确闭包用）。 */
  saveRwset(seq: number, reads: readonly string[], writes: readonly string[]): void {
    this.db
      .query("INSERT INTO rwsets (seq, reads, writes) VALUES (?, ?, ?)")
      .run(seq, JSON.stringify(reads), JSON.stringify(writes));
  }

  /** 备份：VACUUM INTO 一个一致的库副本（I2）。 */
  backupTo(destination: string): void {
    this.db.exec(`VACUUM INTO '${destination.replace(/'/g, "''")}'`);
  }
  // -------------------------------------------------------------------------
  // 编号、令牌、调用记录、问题、幂等响应（M4 提交流水线用）
  // -------------------------------------------------------------------------

  /** 单调计数器（存在 kv 里；单写者，分配在事务外也安全）。 */
  private nextCounter(key: string): number {
    const row = this.db.query("SELECT value FROM kv WHERE key = ?").get(key) as
      | { value: string }
      | null;
    const next = (row === null ? 0 : Number(row.value)) + 1;
    this.db
      .query("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, String(next));
    return next;
  }

  nextRunSequence(): number {
    return this.nextCounter("seq.run");
  }

  /**
   * 新记录编号。跳过任何出现过的编号（含已作废事件里的），保证编号永不重复：
   * 计数器只是起点，库里已有的编号（迁移、测试直接写入的事件）一律避开。
   */
  nextRecordId(): string {
    for (;;) {
      const id = `r${this.nextCounter("seq.record")}`;
      const used = this.db
        .query("SELECT 1 FROM events WHERE type = 'record_created' AND json_extract(payload, '$.record_id') = ? LIMIT 1")
        .get(id);
      if (used === null) return id;
    }
  }

  nextRelationId(): string {
    for (;;) {
      const id = `rel${this.nextCounter("seq.relation")}`;
      const used = this.db
        .query("SELECT 1 FROM events WHERE type = 'relation_added' AND json_extract(payload, '$.relation_id') = ? LIMIT 1")
        .get(id);
      if (used === null) return id;
    }
  }

  /** 复核改动编号（程序分配，G1）。 */
  nextProposalId(): string {
    for (;;) {
      const id = `p${this.nextCounter("seq.proposal")}`;
      const used = this.db
        .query("SELECT 1 FROM events WHERE type = 'proposal_submitted' AND json_extract(payload, '$.proposal_id') = ? LIMIT 1")
        .get(id);
      if (used === null) return id;
    }
  }

  nextQuestionId(): string {
    return `q${this.nextCounter("seq.question")}`;
  }

  nextCallId(): string {
    return `call${this.nextCounter("seq.call")}`;
  }

  nextTokenId(): string {
    return `tok${this.nextCounter("seq.token")}`;
  }

  /** 发一个读取令牌（B4/B5 的输入）：记下这次读了哪些记录的哪个语义版本。 */
  issueToken(reads: ReadonlyArray<{ record_id: string; semantic_version: number }>, at: string): string {
    const token = this.nextTokenId();
    this.db
      .query("INSERT INTO tokens (token, ts, reads) VALUES (?, ?, ?)")
      .run(token, at, JSON.stringify(reads));
    return token;
  }

  /** 读令牌；不存在的令牌返回 null（B4：没读过就不许写）。 */
  tokenReads(token: string): ReadonlyArray<{ record_id: string; semantic_version: number }> | null {
    const row = this.db.query("SELECT reads FROM tokens WHERE token = ?").get(token) as
      | { reads: string }
      | null;
    if (row === null) return null;
    return JSON.parse(row.reads) as Array<{ record_id: string; semantic_version: number }>;
  }

  /** 调用记录（H1；被拒的调用也留）。 */
  recordCall(input: {
    call_id: string;
    at: string;
    entry: string;
    op: string;
    ok: boolean;
    code: string | null;
    question_id: string | null;
    fingerprint: string | null;
    attempts: number;
  }): void {
    this.db
      .query(
        "INSERT INTO calls (call_id, ts, entry, op, ok, code, question_id, fingerprint, attempts) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        input.call_id,
        input.at,
        input.entry,
        input.op,
        input.ok ? 1 : 0,
        input.code,
        input.question_id,
        input.fingerprint,
        input.attempts,
      );
  }

  /** 幂等：同一请求编号的响应（B2/B3）。 */
  findResponse(requestId: string): { fingerprint: string; result: string } | null {
    return this.db
      .query("SELECT fingerprint, result FROM responses WHERE request_id = ?")
      .get(requestId) as { fingerprint: string; result: string } | null;
  }

  saveResponse(requestId: string, fingerprint: string, result: unknown, seq: number): void {
    this.db
      .query("INSERT INTO responses (request_id, fingerprint, result, seq) VALUES (?, ?, ?, ?)")
      .run(requestId, fingerprint, JSON.stringify(result), seq);
  }

  createQuestion(input: {
    code: string;
    ask: string;
    fingerprint: string;
    at: string;
    created_seq: number;
  }): string {
    const questionId = this.nextQuestionId();
    this.db
      .query(
        "INSERT INTO questions (question_id, code, ask, fingerprint, at, created_seq, answered) VALUES (?, ?, ?, ?, ?, ?, 0)",
      )
      .run(questionId, input.code, input.ask, input.fingerprint, input.at, input.created_seq);
    return questionId;
  }

  findQuestion(questionId: string): {
    code: string;
    ask: string;
    at: string;
    fingerprint: string;
    answered: number;
  } | null {
    return this.db
      .query("SELECT code, ask, at, fingerprint, answered FROM questions WHERE question_id = ?")
      .get(questionId) as { code: string; ask: string; at: string; fingerprint: string; answered: number } | null;
  }

  markQuestionAnswered(questionId: string): void {
    this.db.query("UPDATE questions SET answered = 1 WHERE question_id = ?").run(questionId);
  }

  /** 一份原文的全文；不存在则为 null。 */
  sourceText(sourceId: string): string | null {
    const row = this.db.query("SELECT text FROM sources WHERE source_id = ?").get(sourceId) as { text: string } | null;
    return row?.text ?? null;
  }

  /**
   * 这条记录最后一条内容事件（新建、修订、更新现状）来自哪个被接受的改动；不是来自评审则为 null。
   * 你确认过的记录（规则总表 2.3）里“当前内容版本是你在评审中接受的”用它判断。作废的事件不算。
   */
  lastContentEventVia(recordId: string): string | null {
    const row = this.db
      .query(
        "SELECT e.via AS via FROM events e WHERE e.type IN ('record_created', 'content_revised', 'root_state_updated') " +
          "AND json_extract(e.payload, '$.record_id') = ? AND e.seq NOT IN (SELECT seq FROM voided) ORDER BY e.seq DESC LIMIT 1",
      )
      .get(recordId) as { via: string | null } | null;
    return row?.via ?? null;
  }

  /** 当前语义版本（B5 的版本守卫用）。 */
  semanticVersion(recordId: string): number | null {
    const row = this.db
      .query("SELECT semantic_version FROM d_p2_versions WHERE record_id = ?")
      .get(recordId) as { semantic_version: number } | null;
    return row === null ? null : row.semantic_version;
  }
}

/** 去掉只在输入里用的字段（source_captured 的 text 存原文表，不留在 payload 里）。 */
function stripTransientPayload(input: NewEvent): Record<string, unknown> {
  const payload = { ...(input.payload as unknown as Record<string, unknown>) };
  if (input.type === "source_captured") delete payload["text"];
  return payload;
}

/** 在某个桶里找出两份状态不同的主键（逐行比较，边界由分桶限定）。 */
function differingKeysInBucket(
  disk: Store,
  replay: Store,
  meta: TableMeta,
  bucket: number,
): string[] {
  const keysOf = (store: Store): Map<string, string> => {
    const rows = store.db.query(`SELECT * FROM ${meta.name}`).all() as TableRow[];
    const map = new Map<string, string>();
    for (const row of rows) {
      const values = rowValues(meta, row);
      const key = meta.pkColumns.map((column) => String(row[column] ?? "")).join("\u0000");
      if (Number(BigInt(`0x${sha256HexForBucket(key)}`) % 256n) !== bucket) continue;
      map.set(key, JSON.stringify(values));
    }
    return map;
  };
  const diskKeys = keysOf(disk);
  const replayKeys = keysOf(replay);
  const differing: string[] = [];
  for (const key of new Set([...diskKeys.keys(), ...replayKeys.keys()])) {
    if (diskKeys.get(key) !== replayKeys.get(key)) differing.push(key);
  }
  return differing;
}

function sha256HexForBucket(input: string): string {
  return new Bun.CryptoHasher("sha256").update(input, "utf8").digest("hex");
}

