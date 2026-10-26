/**
 * 参考实现（测试方案 4.1 / J4）的 S1–S6 部分：按定义直接从事件列表算状态类。
 *
 * 规矩同 oracle/p.ts：不引用 backend/src 的任何东西。变化矩阵的“查”格在这里
 * 按《信息分类与变化矩阵》3.3 自己列一遍（不 import src/engine/matrix）。
 */
import type { StoredEvent } from "../../../shared/schema/events";
import type { OracleRow, OracleTables, OracleSource } from "./oracle-p";

type Direction = "自身" | "父" | "子" | "被支持者" | "矛盾方" | "引用者";

interface OraRecord {
  parent: string | null;
  valid: boolean;
  contentVersion: number;
  contentAuthor: string;
  judgedVersion: number | null;
  verdict: string | null;
  judge: string | null;
  judgedSeq: number | null;
  checked: number;
  lastSeq: number;
  hasRootState: boolean;
  basis: string[];
  /** 当前每条关键结论引的原文（引用者方向按“当前引着这份原文”算）。 */
  keyCites: Map<string, string | null>;
  readonly citedSources: string[];
}

interface OraRelation {
  type: string;
  from: string;
  to: string;
}

/** 矩阵里标“查”的方向（信息分类与变化矩阵 3.3，逐格抄）。 */
function checkedDirections(event: StoredEvent): Direction[] {
  const payload = event.payload;
  switch (event.type) {
    case "source_captured":
      return typeof payload["previous_source_id"] === "string" ? ["引用者"] : [];
    case "content_revised":
      return ["被支持者", "矛盾方", "引用者"];
    case "record_superseded":
      return ["被支持者", "引用者"];
    case "judgment_recorded":
      return payload["verdict"] === "有误" ? ["被支持者"] : [];
    default:
      return [];
  }
}

export function computeStateOracle(
  events: readonly StoredEvent[],
  sources: readonly OracleSource[],
): OracleTables {
  const records = new Map<string, OraRecord>();
  const relations = new Map<string, OraRelation>();
  const lastChecked = new Map<string, number>();
  let lastWithdrawnType: string | null = null;
  let lastWithdrawnEndpoints: { from: string; to: string } | null = null;

  const ensureRecord = (id: string, actor: string, seq: number): OraRecord => {
    let record = records.get(id);
    if (record === undefined) {
      record = {
        parent: null,
        valid: true,
        contentVersion: 1,
        contentAuthor: actor,
        judgedVersion: null,
        verdict: null,
        judge: null,
        judgedSeq: null,
        checked: 0,
        lastSeq: seq,
        hasRootState: false,
        basis: [],
        keyCites: new Map(),
        get citedSources(): string[] {
          return [...new Set([...this.keyCites.values()].filter((source): source is string => source !== null))];
        },
      };
      records.set(id, record);
    }
    return record;
  };
  const touch = (id: string, seq: number): void => {
    const record = records.get(id);
    if (record !== undefined && record.lastSeq < seq) record.lastSeq = seq;
  };
  const supportTargets = (id: string): string[] =>
    [...relations.values()].filter((relation) => relation.type === "支持" && relation.from === id).map((relation) => relation.to);
  const contradictionPartners = (id: string): string[] =>
    [...relations.values()]
      .filter((relation) => relation.type === "矛盾" && (relation.from === id || relation.to === id))
      .map((relation) => (relation.from === id ? relation.to : relation.from));
  const children = (id: string): string[] =>
    [...records.entries()].filter(([, record]) => record.parent === id).map(([childId]) => childId);

  for (const event of events) {
    const payload = event.payload;
    const seq = event.seq;
    const recordId = typeof payload["record_id"] === "string" ? payload["record_id"] : null;
    switch (event.type) {
      case "record_created": {
        if (recordId === null) break;
        const record = ensureRecord(recordId, event.actor, seq);
        record.parent = typeof payload["parent_id"] === "string" ? payload["parent_id"] : null;
        record.basis = [];
        const keyPoints = payload["key_points"];
        if (Array.isArray(keyPoints)) {
          for (const keyPoint of keyPoints) {
            if (typeof keyPoint !== "object" || keyPoint === null) continue;
            const cite = (keyPoint as { kp_id?: unknown; cite?: { source_id?: unknown } }).cite;
            const kpId = String((keyPoint as { kp_id?: unknown }).kp_id ?? "");
            record.keyCites.set(kpId, cite !== undefined && cite !== null && typeof cite.source_id === "string" ? cite.source_id : null);
          }
        }
        const rootState = payload["root_state"];
        record.hasRootState = typeof rootState === "object" && rootState !== null;
        if (typeof rootState === "object" && rootState !== null) {
          const basis = (rootState as { basis?: unknown }).basis;
          if (Array.isArray(basis)) {
            record.basis = basis
              .map((item) => (typeof item === "object" && item !== null ? (item as { record_id?: unknown }).record_id : null))
              .filter((id): id is string => typeof id === "string");
          }
        }
        touch(recordId, seq);
        if (record.parent !== null) touch(record.parent, seq);
        break;
      }
      case "content_revised":
      case "root_state_updated": {
        if (recordId === null) break;
        const record = ensureRecord(recordId, event.actor, seq);
        record.contentVersion += 1;
        record.contentAuthor = event.actor;
        if (event.type === "content_revised") {
          // 按定义维护“当前每条结论引的原文”：改结论可以换引文，加、删结论也会改变引了哪些原文
          const aspect = String(payload["aspect"] ?? "");
          const value = payload["value"];
          const citeOf = (raw: unknown): string | null | undefined => {
            if (raw === null || typeof raw !== "object") return undefined;
            const cite = (raw as { cite?: { source_id?: unknown } }).cite;
            return cite !== undefined && cite !== null && typeof cite.source_id === "string" ? cite.source_id : undefined;
          };
          if (aspect.startsWith("key:")) {
            const next = citeOf(value);
            if (next !== undefined) record.keyCites.set(aspect.slice(4), next);
          } else if (aspect === "key_add") {
            const kpId = (value as { kp_id?: unknown } | null)?.kp_id;
            record.keyCites.set(typeof kpId === "string" ? kpId : `k${record.keyCites.size + 1}`, citeOf(value) ?? null);
          } else if (aspect.startsWith("key_remove:")) {
            record.keyCites.delete(aspect.slice("key_remove:".length));
          }
        }
        record.checked = event.via === null ? 0 : 1;
        record.lastSeq = seq;
        if (event.type === "root_state_updated") {
          record.hasRootState = true;
        }
        if (event.type === "root_state_updated" && Array.isArray(payload["basis"])) {
          record.basis = (payload["basis"] as Array<{ record_id?: unknown }>)
            .map((item) => item.record_id)
            .filter((id): id is string => typeof id === "string");
        }
        break;
      }
      case "judgment_recorded": {
        if (recordId === null) break;
        const record = ensureRecord(recordId, event.actor, seq);
        const judged = typeof payload["content_version"] === "number" ? payload["content_version"] : -1;
        if (judged === record.contentVersion) {
          record.judgedVersion = judged;
          record.verdict = typeof payload["verdict"] === "string" ? payload["verdict"] : "不确定";
          record.judge = event.actor;
          record.judgedSeq = seq;
          record.checked = 1;
        }
        record.lastSeq = seq;
        break;
      }
      case "record_moved": {
        if (recordId === null) break;
        const record = ensureRecord(recordId, event.actor, seq);
        const oldParent = record.parent;
        record.parent = typeof payload["new_parent_id"] === "string" ? payload["new_parent_id"] : null;
        record.lastSeq = seq;
        if (oldParent !== null) touch(oldParent, seq);
        if (record.parent !== null) touch(record.parent, seq);
        break;
      }
      case "record_superseded": {
        const oldId = typeof payload["old_id"] === "string" ? payload["old_id"] : null;
        const newId = typeof payload["new_id"] === "string" ? payload["new_id"] : null;
        if (oldId !== null) {
          const old = records.get(oldId);
          if (old !== undefined) {
            old.valid = false;
            old.lastSeq = seq;
          }
        }
        if (newId !== null) {
          ensureRecord(newId, event.actor, seq);
          touch(newId, seq);
        }
        // E8“与它相关的最近一次事件”：取代事件写明了每个子节点的去向，子节点也算被它触及
        const children = payload["children"];
        if (Array.isArray(children)) {
          for (const child of children) {
            const childId = (child as { child_id?: unknown } | null)?.child_id;
            if (typeof childId === "string") touch(childId, seq);
          }
        }
        break;
      }
      case "relation_added": {
        const relationId = typeof payload["relation_id"] === "string" ? payload["relation_id"] : null;
        const from = typeof payload["from"] === "string" ? payload["from"] : null;
        const to = typeof payload["to"] === "string" ? payload["to"] : null;
        const type = typeof payload["type"] === "string" ? payload["type"] : "";
        if (relationId !== null && from !== null && to !== null) {
          relations.set(relationId, { type, from, to });
          touch(from, seq);
          touch(to, seq);
        }
        break;
      }
      case "relation_withdrawn": {
        const relationId = typeof payload["relation_id"] === "string" ? payload["relation_id"] : null;
        if (relationId === null) break;
        const relation = relations.get(relationId);
        if (relation !== undefined) {
          lastWithdrawnType = relation.type;
          lastWithdrawnEndpoints = { from: relation.from, to: relation.to };
          touch(relation.from, seq);
          touch(relation.to, seq);
          relations.delete(relationId);
        }
        break;
      }
      case "decision_marked":
      case "decision_unmarked": {
        if (recordId !== null) {
          ensureRecord(recordId, event.actor, seq).contentVersion += 0;
          touch(recordId, seq);
        }
        break;
      }
      default:
        break;
    }

    // 矩阵“查”格
    const directions: Direction[] =
      event.type === "relation_withdrawn"
        ? lastWithdrawnType === "支持"
          ? ["被支持者"]
          : []
        : checkedDirections(event);
    if (directions.length > 0) {
      const selfRecords: string[] =
        event.type === "record_superseded"
          ? [payload["old_id"], payload["new_id"]].filter((id): id is string => typeof id === "string")
          : event.type === "relation_withdrawn"
            ? lastWithdrawnEndpoints === null
              ? []
              : [lastWithdrawnEndpoints.from, lastWithdrawnEndpoints.to]
            : event.type === "source_captured"
              ? []
              : event.type === "relation_added"
                ? [payload["from"], payload["to"]].filter((id): id is string => typeof id === "string")
                : recordId !== null
                  ? [recordId]
                  : [];
      for (const direction of directions) {
        let targets: string[] = [];
        if (direction === "被支持者") {
          if (event.type === "relation_added" && payload["type"] === "支持" && typeof payload["to"] === "string") {
            targets = [payload["to"]];
          } else if (event.type === "relation_withdrawn" && lastWithdrawnEndpoints !== null) {
            targets = [lastWithdrawnEndpoints.to];
          } else {
            targets = selfRecords.flatMap((id) => supportTargets(id));
          }
        } else if (direction === "矛盾方") {
          targets = selfRecords.flatMap((id) => contradictionPartners(id));
        } else if (direction === "引用者") {
          if (event.type === "source_captured" && typeof payload["source_id"] === "string") {
            const previous = payload["previous_source_id"];
            const sourceId = typeof previous === "string" && previous.length > 0 ? previous : payload["source_id"];
            targets = [...records.entries()]
              .filter(([, record]) => record.citedSources.includes(sourceId))
              .map(([id]) => id);
          } else {
            targets = selfRecords.flatMap((id) =>
              [...records.entries()]
                .filter(([, record]) => record.basis.includes(id))
                .map(([rootId]) => rootId),
            );
          }
        }
        // 待复核只标有效记录：被取代的记录只读、不再复核（F1），标了也没有意义
        for (const target of targets) if (records.get(target)?.valid === true) lastChecked.set(target, seq);
      }
    }  }

  // S1/S3：按最终状态算
  const s1 = new Map<string, number>();
  for (const [id, record] of records) {
    if (!record.valid) {
      s1.set(id, 0);
      continue;
    }
    const unresolved = [...relations.values()].filter((relation) => {
      if (relation.type !== "矛盾") return false;
      if (relation.from !== id && relation.to !== id) return false;
      const otherId = relation.from === id ? relation.to : relation.from;
      const other = records.get(otherId);
      return other !== undefined && other.valid;
    }).length;
    s1.set(id, unresolved);
  }
  const starts = new Set(
    [...records.entries()]
      .filter(([, record]) => record.judgedVersion === record.contentVersion && record.verdict === "一致" && record.judge !== record.contentAuthor)
      .map(([id]) => id),
  );
  const evidence = new Map<string, boolean>();
  const queue: string[] = [];
  for (const start of starts) {
    evidence.set(start, true);
    queue.push(start);
  }
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const source = queue[cursor];
    if (source === undefined) continue;
    const sourceRecord = records.get(source);
    if (sourceRecord === undefined || !sourceRecord.valid || (s1.get(source) ?? 0) > 0) continue;
    for (const target of supportTargets(source)) {
      if (evidence.has(target)) continue;
      evidence.set(target, true);
      queue.push(target);
    }
  }

  // 组装表
  const s1Rows: OracleRow[] = [];
  const s2Rows: OracleRow[] = [];
  const s3Rows: OracleRow[] = [];
  const s4Rows: OracleRow[] = [];
  const s5Rows: OracleRow[] = [];
  const s6Rows: OracleRow[] = [];
  const rootOf = (id: string, seen = new Set<string>()): string | null => {
    const record = records.get(id);
    if (record === undefined) return null;
    if (seen.has(id)) return null;
    seen.add(id);
    if (record.parent === null) {
      return record.hasRootState ? id : null;
    }
    return rootOf(record.parent, seen);
  };
  const treeLast = new Map<string, number>();
  for (const [id, record] of records) {
    s1Rows.push({ record_id: id, unresolved_count: s1.get(id) ?? 0 });
    const isStart =
      record.judgedVersion !== null &&
      record.judgedVersion === record.contentVersion &&
      record.verdict === "一致" &&
      record.judge !== record.contentAuthor
        ? 1
        : 0;
    s2Rows.push({
      record_id: id,
      is_start: isStart,
      content_version: record.contentVersion,
      content_author: record.contentAuthor,
      judged_version: record.judgedVersion,
      judged_verdict: record.verdict,
      judged_by: record.judge,
    });
    s3Rows.push({ record_id: id, has_evidence: evidence.get(id) === true ? 1 : 0, evidence_parent: null });
    s4Rows.push({
      record_id: id,
      last_checked_seq: lastChecked.get(id) ?? 0,
      last_judged_seq: record.judgedSeq ?? 0,
    });
    s5Rows.push({ record_id: id, checked: record.checked });
    s6Rows.push({ record_id: id, last_seq: record.lastSeq });
    const rootId = record.parent === null ? (record.hasRootState ? id : null) : rootOf(record.parent);
    if (rootId !== null) treeLast.set(rootId, Math.max(treeLast.get(rootId) ?? 0, record.lastSeq));
  }
  const s6TreeRows: OracleRow[] = [...treeLast.entries()]
    .filter(([, last]) => last > 0)
    .map(([rootId, last]) => ({ root_id: rootId, last_seq: last }));

  const sortRows = (rows: OracleRow[], key: string): OracleRow[] =>
    rows.sort((left, right) => String(left[key] ?? "").localeCompare(String(right[key] ?? "")));

  return {
    d_s1_contradictions: sortRows(s1Rows, "record_id"),
    d_s2_startpoints: sortRows(s2Rows, "record_id"),
    d_s3_evidence: sortRows(s3Rows, "record_id"),
    d_s4_review_todo: sortRows(s4Rows, "record_id"),
    d_s5_checked: sortRows(s5Rows, "record_id"),
    d_s6_activity: sortRows(s6Rows, "record_id"),
    d_s6_tree_activity: sortRows(s6TreeRows, "root_id"),
  };
}

