-- Info Spring 账本（代码改进方案 3.2）：只存“发生过什么”。当前状态全在内存里，由事件算出。
-- 版本 3：去掉第 1、2 版的派生表（d_*、d_hash、search_index、tokens、checkpoints），改存快照。

CREATE TABLE IF NOT EXISTS kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  seq     INTEGER PRIMARY KEY,          -- 第几笔账
  id      TEXT NOT NULL UNIQUE,         -- 程序分配的事件编号
  type    TEXT NOT NULL,
  actor   TEXT NOT NULL,                -- user 或 agent:<模型名>
  call_id TEXT,
  via     TEXT,                         -- 评审接受时写入的事件：来源改动编号
  ts      TEXT NOT NULL,                -- 时间（只供显示，不参与任何判断）
  payload TEXT NOT NULL                 -- JSON
);
CREATE INDEX IF NOT EXISTS idx_events_type ON events(type);
-- 首页最近归档只查最近几次调用，不能随历史事件总数增长而全表扫描。
CREATE INDEX IF NOT EXISTS idx_events_call_id ON events(call_id) WHERE call_id IS NOT NULL;
-- 编号永不复用（含作废事件里的编号）：按历史编号查，避免每次创建都解析该类事件的全部 JSON。
CREATE INDEX IF NOT EXISTS idx_events_record_id ON events(json_extract(payload, '$.record_id')) WHERE type = 'record_created';
CREATE INDEX IF NOT EXISTS idx_events_relation_id ON events(json_extract(payload, '$.relation_id')) WHERE type = 'relation_added';
CREATE INDEX IF NOT EXISTS idx_events_proposal_id ON events(json_extract(payload, '$.proposal_id')) WHERE type = 'proposal_submitted';
-- 网页只取笔记编号和显示时间，不应在每次刷新时重新解析历次保存的整篇块内容。
-- 用 OR 保持相同的五种类型，避免每次非笔记写入都为 IN 构造临时集合。
CREATE INDEX IF NOT EXISTS idx_events_note_times ON events(json_extract(payload, '$.note_id'), ts)
WHERE type = 'note_created' OR type = 'note_saved' OR type = 'note_moved' OR type = 'note_trashed' OR type = 'note_restored';
CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events 只追加：不许 DELETE'); END;

CREATE TABLE IF NOT EXISTS voided (
  seq       INTEGER PRIMARY KEY,
  voided_by INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS voided_no_update BEFORE UPDATE ON voided
BEGIN SELECT RAISE(ABORT, 'voided 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS voided_no_delete BEFORE DELETE ON voided
BEGIN SELECT RAISE(ABORT, 'voided 只追加：不许 DELETE'); END;

CREATE TABLE IF NOT EXISTS sources (
  source_id          TEXT PRIMARY KEY,  -- 内容哈希
  kind               TEXT NOT NULL,
  locator            TEXT NOT NULL,
  text               TEXT NOT NULL,
  previous_source_id TEXT
);
CREATE TRIGGER IF NOT EXISTS sources_no_update BEFORE UPDATE ON sources
BEGIN SELECT RAISE(ABORT, 'sources 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS sources_no_delete BEFORE DELETE ON sources
BEGIN SELECT RAISE(ABORT, 'sources 只追加：不许 DELETE'); END;

CREATE TABLE IF NOT EXISTS calls (
  call_id     TEXT PRIMARY KEY,
  ts          TEXT NOT NULL,
  entry       TEXT NOT NULL,            -- mcp / cli / web
  op          TEXT NOT NULL,
  ok          INTEGER NOT NULL,
  code        TEXT,
  question_id TEXT,
  fingerprint TEXT,
  attempts    INTEGER NOT NULL DEFAULT 1
);
CREATE TRIGGER IF NOT EXISTS calls_no_update BEFORE UPDATE ON calls
BEGIN SELECT RAISE(ABORT, 'calls 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS calls_no_delete BEFORE DELETE ON calls
BEGIN SELECT RAISE(ABORT, 'calls 只追加：不许 DELETE'); END;

CREATE TABLE IF NOT EXISTS rwsets (
  seq    INTEGER PRIMARY KEY,
  reads  TEXT NOT NULL,                 -- JSON：读集的键
  writes TEXT NOT NULL                  -- JSON：写集的键
);
CREATE TRIGGER IF NOT EXISTS rwsets_no_update BEFORE UPDATE ON rwsets
BEGIN SELECT RAISE(ABORT, 'rwsets 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS rwsets_no_delete BEFORE DELETE ON rwsets
BEGIN SELECT RAISE(ABORT, 'rwsets 只追加：不许 DELETE'); END;

CREATE TABLE IF NOT EXISTS questions (
  question_id TEXT PRIMARY KEY,
  code        TEXT NOT NULL,
  ask         TEXT NOT NULL,
  fingerprint TEXT NOT NULL,           -- 第一次问出它的那批操作（只作记录；D7 按问题本身核对）
  at          TEXT NOT NULL,           -- 哪个 op 触发的
  created_seq INTEGER NOT NULL,
  answered    INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS responses (
  request_id  TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  result      TEXT NOT NULL,
  seq         INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS responses_no_update BEFORE UPDATE ON responses
BEGIN SELECT RAISE(ABORT, 'responses 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS responses_no_delete BEFORE DELETE ON responses
BEGIN SELECT RAISE(ABORT, 'responses 只追加：不许 DELETE'); END;

CREATE TABLE IF NOT EXISTS review_runs (
  run_id       TEXT PRIMARY KEY,
  scope        TEXT NOT NULL,
  base_seq     INTEGER NOT NULL,
  started_seq  INTEGER NOT NULL,
  finished_seq INTEGER
);

-- 快照：某个事件序号时的完整内存状态（压缩），启动和撤回后重算从这里接着套事件。
-- 它只是缓存：删掉随时可以从事件重算出来。
CREATE TABLE IF NOT EXISTS snapshots (
  seq    INTEGER PRIMARY KEY,
  digest TEXT NOT NULL,                 -- JSON：各视图的摘要（自检用）
  state  BLOB NOT NULL
);
