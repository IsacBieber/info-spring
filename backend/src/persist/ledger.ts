/**
 * 账本（代码改进方案 3.2）：SQLite 里只追加的事实——事件、原文、作废记录、调用记录、读写集、
 * 问人的问题、幂等回执——外加复核轮次和快照。不存任何派生值。
 */
import { Database } from "bun:sqlite";
// @ts-expect-error Bun 的 text import：schema.sql 内嵌，编译成单文件后也能建库
import SCHEMA_SQL from "./schema.sql" with { type: "text" };
import { eventIdForSeq, type NewEvent, type StoredEvent } from "../../../shared/schema/events";

export const SCHEMA_VERSION = "3";

/** 第 1、2 版把派生值存成表：都能从事件重算，升级时直接丢掉。 */
const V1_DERIVED = [
  "d_p1_records", "d_p2_versions", "d_p3_authors", "d_p4_children", "d_p5_roots", "d_p6_valid", "d_p7_relations", "d_p8_decisions",
  "d_p9_quote_ranges", "d_s1_contradictions", "d_s2_startpoints", "d_s3_evidence", "d_s4_review_todo", "d_s5_checked",
  "d_s6_activity", "d_s6_tree_activity", "d_notes", "d_folders", "d_hash", "search_index", "checkpoints", "tokens",
];

export interface StoredSource {
  readonly source_id: string;
  readonly kind: string;
  readonly locator: string;
  readonly text: string;
  readonly previous_source_id: string | null;
}

export interface CallRecord {
  readonly call_id: string;
  readonly at: string;
  readonly entry: string;
  readonly op: string;
  readonly ok: boolean;
  readonly code: string | null;
  readonly question_id: string | null;
  readonly fingerprint: string | null;
  readonly attempts: number;
}

export interface QuestionRow {
  readonly code: string;
  readonly ask: string;
  readonly at: string;
  readonly fingerprint: string;
  readonly answered: number;
}

export interface RunRow {
  readonly run_id: string;
  readonly scope: string;
  readonly base_seq: number;
  readonly started_seq: number;
  readonly finished_seq: number | null;
}

interface EventRow {
  seq: number;
  id: string;
  type: string;
  actor: string;
  call_id: string | null;
  via: string | null;
  ts: string;
  payload: string;
}

function migrate(db: Database): void {
  db.exec("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);");
  const row = db.query("SELECT value FROM kv WHERE key = 'schema_version'").get() as { value: string } | null;
  if (row !== null && Number(row.value) > Number(SCHEMA_VERSION)) {
    throw new Error(`库的结构版本是 ${row.value}，程序只认到 ${SCHEMA_VERSION}：请升级程序`);
  }
  db.transaction(() => {
    if (row !== null && Number(row.value) < 3) for (const table of V1_DERIVED) db.exec(`DROP TABLE IF EXISTS ${table};`);
    db.exec(SCHEMA_SQL);
    db.query("INSERT INTO kv (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SCHEMA_VERSION);
  })();
}

function toStored(row: EventRow): StoredEvent {
  return {
    seq: row.seq,
    id: row.id,
    type: row.type as StoredEvent["type"],
    actor: row.actor,
    call_id: row.call_id,
    via: row.via,
    at: row.ts,
    payload: JSON.parse(row.payload) as Record<string, unknown>,
  };
}

export class Ledger {
  private constructor(readonly db: Database) {}

  static open(path: string): Ledger {
    const db = new Database(path, { create: true });
    if (path !== ":memory:") {
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("PRAGMA synchronous = NORMAL;");
    }
    migrate(db);
    return new Ledger(db);
  }

  close(): void {
    this.db.close();
  }

  transaction<T>(body: () => T): T {
    let result: T | undefined;
    this.db.transaction(() => {
      result = body();
    })();
    return result as T;
  }

  // ---- 事件与原文 ----------------------------------------------------------

  lastSeq(): number {
    return Number((this.db.query("SELECT COALESCE(MAX(seq), 0) AS seq FROM events").get() as { seq: number }).seq);
  }

  /** 追加一批事件（原文全文写进原文表，事件里不留）。必须在事务里调用。 */
  appendEvents(events: readonly NewEvent[]): StoredEvent[] {
    const insertEvent = this.db.query("INSERT INTO events (seq, id, type, actor, call_id, via, ts, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    const insertSource = this.db.query("INSERT INTO sources (source_id, kind, locator, text, previous_source_id) VALUES (?, ?, ?, ?, ?)");
    let seq = this.lastSeq();
    return events.map((event) => {
      seq += 1;
      const payload = { ...(event.payload as unknown as Record<string, unknown>) };
      if (event.type === "source_captured") {
        insertSource.run(event.payload.source_id, event.payload.kind, event.payload.locator, event.payload.text, event.payload.previous_source_id);
        delete payload["text"];
      }
      const id = event.id ?? eventIdForSeq(seq);
      insertEvent.run(seq, id, event.type, event.actor, event.callId ?? null, event.via ?? null, event.at, JSON.stringify(payload));
      return { seq, id, type: event.type, actor: event.actor, call_id: event.callId ?? null, via: event.via ?? null, at: event.at, payload };
    });
  }

  readEvents(afterSeq = 0, upToSeq = Number.MAX_SAFE_INTEGER): StoredEvent[] {
    return (this.db.query("SELECT * FROM events WHERE seq > ? AND seq <= ? ORDER BY seq").all(afterSeq, upToSeq) as EventRow[]).map(toStored);
  }

  /** SSE 只通知事件头；不用为重连和每次保存重新解析正文。含作废事件，顺序与 readEvents 一致。 */
  readEventHeaders(afterSeq = 0): Array<Pick<StoredEvent, "seq" | "type" | "at">> {
    return this.db.query("SELECT seq, type, ts AS at FROM events WHERE seq > ? ORDER BY seq").all(afterSeq) as Array<Pick<StoredEvent, "seq" | "type" | "at">>;
  }

  /** 重放逐条读取，避免把百万条事件及解析后的 payload 同时留在内存里。 */
  *iterateEvents(afterSeq = 0, upToSeq = Number.MAX_SAFE_INTEGER): Generator<StoredEvent> {
    for (const row of this.db.query("SELECT * FROM events WHERE seq > ? AND seq <= ? ORDER BY seq").iterate(afterSeq, upToSeq)) {
      yield toStored(row as EventRow);
    }
  }

  // ---- 网页显示用（只读；时间只供显示） --------------------------------------

  /** 一批事件序号各自的时间。 */
  timesOf(seqs: readonly number[]): Map<number, string> {
    const rows = this.db.query("SELECT seq, ts FROM events WHERE seq IN (SELECT value FROM json_each(?))").all(JSON.stringify([...new Set(seqs)])) as Array<{ seq: number; ts: string }>;
    return new Map(rows.map((row) => [row.seq, row.ts]));
  }

  /** 仅为旧快照补正文保存时间。取最后一个有效版本的序号，不能用移动时间或最大的时间戳。 */
  noteSavedTimes(through: number): Map<string, string> {
    const rows = this.db.query(`
      SELECT saves.id, events.ts
      FROM (
        SELECT json_extract(payload, '$.note_id') AS id, MAX(seq) AS last_seq
        FROM events
        WHERE type IN ('note_created', 'note_saved') AND seq <= ? AND seq NOT IN (SELECT seq FROM voided)
        GROUP BY json_extract(payload, '$.note_id')
      ) AS saves JOIN events ON events.seq = saves.last_seq
    `).all(through) as Array<{ id: string; ts: string }>;
    return new Map(rows.map(row => [row.id, row.ts]));
  }

  /** 同样的 MAX(ts) 显示时间；用覆盖索引避免扫描、解析历次笔记正文。 */
  lastNoteTimes(): Map<string, string> {
    // SQLite 默认可能选 type 索引再读大 payload；这里明确走迁移时补齐的专用索引。
    const rows = this.db.query(`
      SELECT json_extract(payload, '$.note_id') AS id, MAX(ts) AS ts
      FROM events INDEXED BY idx_events_note_times
      WHERE (type = 'note_created' OR type = 'note_saved' OR type = 'note_moved' OR type = 'note_trashed' OR type = 'note_restored')
        AND seq NOT IN (SELECT seq FROM voided)
      GROUP BY json_extract(payload, '$.note_id')
    `).all() as Array<{ id: string | null; ts: string }>;
    return new Map(rows.flatMap((row) => row.id === null ? [] : [[row.id, row.ts] as const]));
  }

  /** 最近几次 commit 调用（新的在前）。 */
  recentCommits(limit: number): CallRecord[] {
    const rows = this.db.query("SELECT * FROM calls WHERE op = 'commit' ORDER BY rowid DESC LIMIT ?").all(limit) as Array<Omit<CallRecord, "ok" | "at"> & { ok: number; ts: string }>;
    return rows.map(({ ts, ok, ...rest }) => ({ ...rest, at: ts, ok: ok === 1 }));
  }

  /** 这些调用各自新建或改到的记录（按出现顺序，不重复）。 */
  recordsWrittenBy(callIds: readonly string[]): Map<string, string[]> {
    const rows = this.db
      .query("SELECT call_id, rid FROM (SELECT call_id, seq, json_extract(payload, '$.record_id') AS rid FROM events WHERE call_id IN (SELECT value FROM json_each(?))) WHERE rid IS NOT NULL AND seq NOT IN (SELECT seq FROM voided) ORDER BY seq")
      .all(JSON.stringify(callIds)) as Array<{ call_id: string; rid: string }>;
    const result = new Map<string, string[]>();
    for (const row of rows) {
      const list = result.get(row.call_id) ?? [];
      if (!list.includes(row.rid)) list.push(row.rid);
      result.set(row.call_id, list);
    }
    return result;
  }

  /** payload 里出现过这个编号的事件（按序；作废的不算）。调用方再按字段确认。 */
  eventsMentioning(id: string): StoredEvent[] {
    const rows = this.db.query("SELECT * FROM events WHERE instr(payload, ?) > 0 AND seq NOT IN (SELECT seq FROM voided) ORDER BY seq").all(JSON.stringify(id)) as EventRow[];
    return rows.map(toStored);
  }

  readSources(): StoredSource[] {
    return this.db.query("SELECT source_id, kind, locator, text, previous_source_id FROM sources ORDER BY source_id").all() as StoredSource[];
  }

  sourceText(sourceId: string): string | null {
    return (this.db.query("SELECT text FROM sources WHERE source_id = ?").get(sourceId) as { text: string } | null)?.text ?? null;
  }

  // ---- 作废（G18） ----------------------------------------------------------

  voided(): Set<number> {
    return new Set((this.db.query("SELECT seq FROM voided").all() as Array<{ seq: number }>).map((row) => row.seq));
  }

  addVoided(seqs: Iterable<number>, by: number): void {
    const insert = this.db.query("INSERT OR IGNORE INTO voided (seq, voided_by) VALUES (?, ?)");
    for (const seq of seqs) insert.run(seq, by);
  }

  // ---- 读写集（规则总表 2.3） -------------------------------------------------

  saveRwset(seq: number, reads: readonly string[], writes: readonly string[]): void {
    this.db.query("INSERT INTO rwsets (seq, reads, writes) VALUES (?, ?, ?)").run(seq, JSON.stringify(reads), JSON.stringify(writes));
  }

  rwsets(afterSeq = 0): Map<number, { reads: string[]; writes: string[] }> {
    const rows = this.db.query("SELECT seq, reads, writes FROM rwsets WHERE seq > ?").all(afterSeq) as Array<{ seq: number; reads: string; writes: string }>;
    return new Map(rows.map((row) => [row.seq, { reads: JSON.parse(row.reads) as string[], writes: JSON.parse(row.writes) as string[] }]));
  }

  // ---- 调用记录、问题、幂等回执 ------------------------------------------------

  recordCall(call: CallRecord): void {
    this.db
      .query("INSERT INTO calls (call_id, ts, entry, op, ok, code, question_id, fingerprint, attempts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(call.call_id, call.at, call.entry, call.op, call.ok ? 1 : 0, call.code, call.question_id, call.fingerprint, call.attempts);
  }

  recentCalls(limit: number): CallRecord[] {
    const rows = this.db.query("SELECT * FROM calls ORDER BY rowid DESC LIMIT ?").all(limit) as Array<Omit<CallRecord, "ok" | "at"> & { ok: number; ts: string }>;
    return rows.map(({ ts, ok, ...rest }) => ({ ...rest, at: ts, ok: ok === 1 }));
  }

  createQuestion(question: { id: string; code: string; ask: string; fingerprint: string; at: string; createdSeq: number }): void {
    this.db
      .query("INSERT INTO questions (question_id, code, ask, fingerprint, at, created_seq) VALUES (?, ?, ?, ?, ?, ?)")
      .run(question.id, question.code, question.ask, question.fingerprint, question.at, question.createdSeq);
  }

  findQuestion(questionId: string): QuestionRow | null {
    return this.db.query("SELECT code, ask, at, fingerprint, answered FROM questions WHERE question_id = ?").get(questionId) as QuestionRow | null;
  }

  /** 还没回答过的同一个问题（问法和文字都相同）的编号；没有就是 null。 */
  findOpenQuestion(code: string, ask: string): string | null {
    const row = this.db.query("SELECT question_id FROM questions WHERE code = ? AND ask = ? AND answered = 0 ORDER BY rowid DESC LIMIT 1").get(code, ask) as { question_id: string } | null;
    return row?.question_id ?? null;
  }

  markQuestionAnswered(questionId: string): void {
    this.db.query("UPDATE questions SET answered = 1 WHERE question_id = ?").run(questionId);
  }

  findResponse(requestId: string): { fingerprint: string; result: string } | null {
    return this.db.query("SELECT fingerprint, result FROM responses WHERE request_id = ?").get(requestId) as { fingerprint: string; result: string } | null;
  }

  saveResponse(requestId: string, fingerprint: string, result: unknown, seq: number): void {
    this.db.query("INSERT INTO responses (request_id, fingerprint, result, seq) VALUES (?, ?, ?, ?)").run(requestId, fingerprint, JSON.stringify(result), seq);
  }

  // ---- 计数器与设置 ----------------------------------------------------------

  nextCounter(key: string): number {
    const row = this.db.query("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | null;
    const next = (row === null ? 0 : Number(row.value)) + 1;
    this.db.query("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, String(next));
    return next;
  }

  getSetting(key: string): string | null {
    return (this.db.query("SELECT value FROM kv WHERE key = ?").get(`settings.${key}`) as { value: string } | null)?.value ?? null;
  }

  setSetting(key: string, value: string): void {
    this.db.query("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(`settings.${key}`, value);
  }

  // ---- 复核轮次 --------------------------------------------------------------

  createRun(run: { runId: string; scope: string; baseSeq: number; startedSeq: number }): void {
    this.db.query("INSERT INTO review_runs (run_id, scope, base_seq, started_seq, finished_seq) VALUES (?, ?, ?, ?, NULL)").run(run.runId, run.scope, run.baseSeq, run.startedSeq);
  }

  getRun(runId: string): RunRow | null {
    return this.db.query("SELECT * FROM review_runs WHERE run_id = ?").get(runId) as RunRow | null;
  }

  reviewRuns(): RunRow[] {
    return this.db.query("SELECT * FROM review_runs").all() as RunRow[];
  }

  activeRun(): RunRow | null {
    return this.db.query("SELECT * FROM review_runs WHERE finished_seq IS NULL ORDER BY started_seq DESC LIMIT 1").get() as RunRow | null;
  }

  finishRun(runId: string, seq: number): void {
    this.db.query("UPDATE review_runs SET finished_seq = ? WHERE run_id = ?").run(seq, runId);
  }

  // ---- 快照 ------------------------------------------------------------------

  saveSnapshot(seq: number, digest: string, state: Uint8Array): void {
    this.db.query("INSERT OR REPLACE INTO snapshots (seq, digest, state) VALUES (?, ?, ?)").run(seq, digest, state);
  }

  /** 序号不超过 seq 的最近一个快照。 */
  snapshotAtOrBefore(seq: number): { seq: number; digest: string; state: Uint8Array } | null {
    return this.db.query("SELECT seq, digest, state FROM snapshots WHERE seq <= ? ORDER BY seq DESC LIMIT 1").get(seq) as { seq: number; digest: string; state: Uint8Array } | null;
  }

  latestSnapshotSeq(): number {
    return (this.db.query("SELECT COALESCE(MAX(seq), 0) AS seq FROM snapshots").get() as { seq: number }).seq;
  }

  /** 撤回会让某个序号之后的快照失效（它们含有作废事件的效果）。 */
  dropSnapshotsFrom(seq: number): void {
    this.db.query("DELETE FROM snapshots WHERE seq >= ?").run(seq);
  }

  backupTo(destination: string): void {
    this.db.exec(`VACUUM INTO '${destination.replace(/'/g, "''")}'`);
  }
}
