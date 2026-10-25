-- Info Spring 库结构（实现方案 4.2）。
-- 只追加的表都有触发器；派生表（d_*）在写入事务里由程序增量维护。
-- schema_version 存在 kv 里（M2 只有 1；以后的迁移在 store.ts 里按编号做）。

PRAGMA user_version = 1;

-- 结构版本与其它程序内部的键值
CREATE TABLE IF NOT EXISTS kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 账本：事件只追加（A1）
CREATE TABLE IF NOT EXISTS events (
  seq     INTEGER PRIMARY KEY,          -- 程序分配，等于“第几笔账”
  id      TEXT NOT NULL UNIQUE,         -- 程序分配的事件编号
  type    TEXT NOT NULL,
  actor   TEXT NOT NULL,                -- user 或 agent:<模型名>
  call_id TEXT,
  via     TEXT,                         -- 评审接受后写入时记来源改动编号
  ts      TEXT NOT NULL,                -- 时间（只供显示，不参与任何判断）
  payload TEXT NOT NULL                 -- JSON
);
CREATE INDEX IF NOT EXISTS idx_events_type ON events(type);

CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events
BEGIN SELECT RAISE(ABORT, 'events 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events
BEGIN SELECT RAISE(ABORT, 'events 只追加：不许 DELETE'); END;

-- 被回滚作废的事件（A1、矩阵“撤回就是回滚”）
CREATE TABLE IF NOT EXISTS voided (
  seq       INTEGER PRIMARY KEY,
  voided_by INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS voided_no_update BEFORE UPDATE ON voided
BEGIN SELECT RAISE(ABORT, 'voided 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS voided_no_delete BEFORE DELETE ON voided
BEGIN SELECT RAISE(ABORT, 'voided 只追加：不许 DELETE'); END;

-- 原文（A2：按内容哈希存，只追加）
CREATE TABLE IF NOT EXISTS sources (
  source_id          TEXT PRIMARY KEY,  -- 内容哈希
  kind               TEXT NOT NULL,     -- 会话 / 文件 / 网址 / 手动
  locator            TEXT NOT NULL,
  text               TEXT NOT NULL,
  previous_source_id TEXT               -- 若是某份原文的新版
);
CREATE TRIGGER IF NOT EXISTS sources_no_update BEFORE UPDATE ON sources
BEGIN SELECT RAISE(ABORT, 'sources 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS sources_no_delete BEFORE DELETE ON sources
BEGIN SELECT RAISE(ABORT, 'sources 只追加：不许 DELETE'); END;

-- 调用记录（H1：每次写入调用都留一笔；被拒的调用也留）
CREATE TABLE IF NOT EXISTS calls (
  call_id     TEXT PRIMARY KEY,
  ts          TEXT NOT NULL,
  entry       TEXT NOT NULL,            -- mcp / cli / web
  op          TEXT NOT NULL,            -- commit / review_submit / ...
  ok          INTEGER NOT NULL,
  code        TEXT,                     -- 错误码
  question_id TEXT,
  fingerprint TEXT,                     -- 问人时的操作指纹（D7）
  attempts    INTEGER NOT NULL DEFAULT 1
);
CREATE TRIGGER IF NOT EXISTS calls_no_update BEFORE UPDATE ON calls
BEGIN SELECT RAISE(ABORT, 'calls 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS calls_no_delete BEFORE DELETE ON calls
BEGIN SELECT RAISE(ABORT, 'calls 只追加：不许 DELETE'); END;

-- 读取令牌（B4/B5 的输入；不是库里发生的事）
CREATE TABLE IF NOT EXISTS tokens (
  token TEXT PRIMARY KEY,
  ts    TEXT NOT NULL,
  reads TEXT NOT NULL                   -- JSON：[{record_id, semantic_version}]
);
CREATE TRIGGER IF NOT EXISTS tokens_no_update BEFORE UPDATE ON tokens
BEGIN SELECT RAISE(ABORT, 'tokens 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS tokens_no_delete BEFORE DELETE ON tokens
BEGIN SELECT RAISE(ABORT, 'tokens 只追加：不许 DELETE'); END;

-- 每次成功写入的读集与写集（G18 回滚用）
CREATE TABLE IF NOT EXISTS rwsets (
  seq    INTEGER PRIMARY KEY,
  reads  TEXT NOT NULL,                 -- JSON
  writes TEXT NOT NULL                  -- JSON
);
CREATE TRIGGER IF NOT EXISTS rwsets_no_update BEFORE UPDATE ON rwsets
BEGIN SELECT RAISE(ABORT, 'rwsets 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS rwsets_no_delete BEFORE DELETE ON rwsets
BEGIN SELECT RAISE(ABORT, 'rwsets 只追加：不许 DELETE'); END;

-- 问人的问题（D3–D7；记录问题编号、操作指纹、原话是否已带回来）
CREATE TABLE IF NOT EXISTS questions (
  question_id TEXT PRIMARY KEY,
  code        TEXT NOT NULL,
  ask         TEXT NOT NULL,
  fingerprint TEXT NOT NULL,           -- 问人时那批操作的操作指纹（D7 用）
  at          TEXT NOT NULL,           -- 是哪个 op 触发的（决定把回答放回哪个事件）
  created_seq INTEGER NOT NULL,
  answered    INTEGER NOT NULL DEFAULT 0
);

-- 幂等（B2/B3）：同一请求编号 + 指纹的响应
CREATE TABLE IF NOT EXISTS responses (
  request_id  TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  result      TEXT NOT NULL,           -- JSON：CommitResult
  seq         INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS responses_no_update BEFORE UPDATE ON responses
BEGIN SELECT RAISE(ABORT, 'responses 只追加：不许 UPDATE'); END;
CREATE TRIGGER IF NOT EXISTS responses_no_delete BEFORE DELETE ON responses
BEGIN SELECT RAISE(ABORT, 'responses 只追加：不许 DELETE'); END;

-- ---------------------------------------------------------------------------
-- 基础投影 P1–P9（存；写入事务里增量维护：事件与派生值 3.2）
-- ---------------------------------------------------------------------------

-- P1 记录的当前内容
CREATE TABLE IF NOT EXISTS d_p1_records (
  record_id TEXT PRIMARY KEY,
  title     TEXT NOT NULL,
  purpose   TEXT NOT NULL,
  key_points TEXT NOT NULL,             -- JSON [{kp_id, text, cite?}]
  detail    TEXT NOT NULL,
  goal      TEXT,                       -- 根的现状（非根为 NULL）
  progress  TEXT,
  basis     TEXT,                       -- JSON [{record_id, semantic_version}]
  parent_id TEXT,                       -- NULL = 没有父节点
  is_root   INTEGER NOT NULL            -- 1 = 根（新建时无父节点且带根现状）
);

-- P2 三种版本号（语义、位置、内容；事件与派生值 2.3 定义）
CREATE TABLE IF NOT EXISTS d_p2_versions (
  record_id        TEXT PRIMARY KEY,
  semantic_version INTEGER NOT NULL,
  position_version INTEGER NOT NULL,
  content_version  INTEGER NOT NULL
);

-- P3 每一处最后的作者
CREATE TABLE IF NOT EXISTS d_p3_authors (
  record_id TEXT NOT NULL,
  aspect    TEXT NOT NULL,              -- title / purpose / detail / key:<kp_id> / goal / progress
  author    TEXT NOT NULL,
  PRIMARY KEY (record_id, aspect)
);

-- P4 子节点列表（按“加入父节点的 seq”排序）
CREATE TABLE IF NOT EXISTS d_p4_children (
  child_id  TEXT PRIMARY KEY,
  parent_id TEXT,                       -- NULL = 没有父节点（不应当作子节点出现）
  added_seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_p4_parent ON d_p4_children(parent_id, added_seq);
CREATE INDEX IF NOT EXISTS idx_p1_parent ON d_p1_records(parent_id);
CREATE INDEX IF NOT EXISTS idx_p3_author ON d_p3_authors(record_id, author);

-- P5 所在的树 root_id（NULL = 走不到任何根：游离）
CREATE TABLE IF NOT EXISTS d_p5_roots (
  record_id TEXT PRIMARY KEY,
  root_id   TEXT
);

-- P6 是否有效、被谁取代
CREATE TABLE IF NOT EXISTS d_p6_valid (
  record_id     TEXT PRIMARY KEY,
  valid         INTEGER NOT NULL,
  superseded_by TEXT
);

-- P7 当前关系
CREATE TABLE IF NOT EXISTS d_p7_relations (
  relation_id TEXT PRIMARY KEY,
  type        TEXT NOT NULL,            -- 支持 / 矛盾 / 引用 / 相关
  from_id     TEXT NOT NULL,            -- 矛盾、相关无方向，这里按编号排序后存
  to_id       TEXT NOT NULL,
  reason      TEXT NOT NULL,
  cite        TEXT,                     -- JSON {source_id, quote}
  added_seq   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_p7_from ON d_p7_relations(from_id);
CREATE INDEX IF NOT EXISTS idx_p7_to ON d_p7_relations(to_id);

-- P8 是否标为决定
CREATE TABLE IF NOT EXISTS d_p8_decisions (
  record_id TEXT PRIMARY KEY,
  marked    INTEGER NOT NULL
);

-- P9 引文区间（每份原文一棵区间树；这里存成行，按 source_id 建索引）
CREATE TABLE IF NOT EXISTS d_p9_quote_ranges (
  id        TEXT PRIMARY KEY,           -- <record_id>:<kp_id>
  source_id TEXT NOT NULL,
  start     INTEGER NOT NULL,           -- 原文里的位置（码元下标）
  end       INTEGER NOT NULL,
  record_id TEXT NOT NULL,
  kp_id     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_p9_source ON d_p9_quote_ranges(source_id, start);

-- 搜索索引（R11：字符二元组倒排；写入事务里增量维护，M5）
CREATE TABLE IF NOT EXISTS search_index (
  gram     TEXT NOT NULL,
  doc_kind TEXT NOT NULL,          -- record / source / note
  doc_id   TEXT NOT NULL,
  PRIMARY KEY (gram, doc_kind, doc_id)
);
CREATE INDEX IF NOT EXISTS idx_search_doc ON search_index(doc_kind, doc_id);

-- 检查点（4.4：最近一个已校验的派生表副本 + 摘要）
CREATE TABLE IF NOT EXISTS checkpoints (
  seq        INTEGER PRIMARY KEY,      -- 检查点对应的最后一个事件序号
  created_at TEXT NOT NULL,
  snapshot   TEXT NOT NULL,            -- JSON：各派生表行 + 摘要
  digests    TEXT NOT NULL             -- JSON：表名 → 摘要
);

-- 笔记与文件夹（M8；笔记不是记录）
CREATE TABLE IF NOT EXISTS d_notes (
  note_id   TEXT PRIMARY KEY,
  folder_id TEXT NOT NULL,
  title     TEXT NOT NULL,
  blocks    TEXT NOT NULL,
  rev       INTEGER NOT NULL,
  trashed   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS d_folders (
  folder_id TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  parent_id TEXT
);
-- 复核运行（F1–F4、F12）：同一时间只有一次未结束的复核；结束只改这一行，不是事件
CREATE TABLE IF NOT EXISTS review_runs (
  run_id       TEXT PRIMARY KEY,
  scope        TEXT NOT NULL,          -- JSON：根 id 数组或 "全库"
  base_seq     INTEGER NOT NULL,
  started_seq  INTEGER NOT NULL,
  finished_seq INTEGER                -- NULL = 还没结束
);

-- ---------------------------------------------------------------------------
-- 状态类 S1–S6（存；事件与派生值 3.3）
-- ---------------------------------------------------------------------------

-- S1 未解决矛盾数（矛盾关系两端各加一；撤回减一；一端被取代后不再算未解决）
CREATE TABLE IF NOT EXISTS d_s1_contradictions (
  record_id       TEXT PRIMARY KEY,
  unresolved_count INTEGER NOT NULL
);

-- S2 是否起点（当前内容版本最近一次判断为“一致”，且判断者不是这一版的作者）
CREATE TABLE IF NOT EXISTS d_s2_startpoints (
  record_id      TEXT PRIMARY KEY,
  is_start       INTEGER NOT NULL,
  content_version INTEGER NOT NULL,     -- 当前内容版本
  content_author TEXT NOT NULL,         -- 产生当前内容版本的执行者
  judged_version INTEGER,               -- 最近一次判断针对的内容版本（没有判断为 NULL）
  judged_verdict TEXT,                  -- 一致 / 有误 / 不确定
  judged_by      TEXT                   -- 判断者（actor）
);

-- S3 是否有依据 + 依据父节点（依据树；is_start 的记录 evidence_parent 为 NULL）
CREATE TABLE IF NOT EXISTS d_s3_evidence (
  record_id      TEXT PRIMARY KEY,
  has_evidence   INTEGER NOT NULL,
  evidence_parent TEXT
);
CREATE INDEX IF NOT EXISTS idx_s3_parent ON d_s3_evidence(evidence_parent);

-- S4 待复核：最近一次被标“查”的 seq、最近一次复核判断的 seq；前者大于后者即待复核
CREATE TABLE IF NOT EXISTS d_s4_review_todo (
  record_id        TEXT PRIMARY KEY,
  last_checked_seq INTEGER NOT NULL,
  last_judged_seq  INTEGER NOT NULL
);

-- S5 当前版本是否已查
CREATE TABLE IF NOT EXISTS d_s5_checked (
  record_id TEXT PRIMARY KEY,
  checked   INTEGER NOT NULL
);

-- S6 最近活动时间：每条记录一个 seq，每棵树一个 seq
CREATE TABLE IF NOT EXISTS d_s6_activity (
  record_id TEXT PRIMARY KEY,
  last_seq  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS d_s6_tree_activity (
  root_id  TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL
);

-- ---------------------------------------------------------------------------
-- 派生表的摘要（4.4：多重集合加法哈希 + 每张表 256 个分桶）
-- bucket = -1 是整张表的行数与摘要；0..255 是分桶。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS d_hash (
  table_name TEXT NOT NULL,
  bucket     INTEGER NOT NULL,          -- -1 或 0..255
  row_count  INTEGER NOT NULL,
  digest     TEXT NOT NULL,             -- BigInt 的十六进制
  PRIMARY KEY (table_name, bucket)
);
