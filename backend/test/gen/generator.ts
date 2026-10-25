/**
 * 合法事件序列的随机生成（测试方案第 5 节；待解算法问题 P5 结论）。
 *
 * - 只生成当前允许的事件：在影子状态上按前提采样（移动不成环、取代写全子节点去向、关系两端有效……）。
 * - 覆盖变化矩阵：每条事件按它所在的行、六个方向上当时有没有记录，记一次覆盖；
 *   结构上不可能有记录的方向（新建记录没有子节点等）在事件出现时即算覆盖。
 * - 缩短反例：Delta Debugging，每次删掉一部分后先用 isLegal 检查合法性，不合法的删法直接丢弃。
 *
 * 不依赖 backend/src：影子状态按事件与派生值第 2 节自己维护。
 */
import type { NewEvent } from "../../../shared/schema/events";
import { makeRandom } from "../fixtures/scenario";

export const ROWS = [
  "source_captured", "record_created", "content_revised", "record_moved", "record_superseded",
  "relation_added", "relation_withdrawn", "decision_marked", "judgment_recorded", "root_state_updated", "review_accept",
] as const;
export const DIRECTIONS = ["自身", "父", "子", "被支持者", "矛盾方", "引用者"] as const;
export type Row = (typeof ROWS)[number];
export type Direction = (typeof DIRECTIONS)[number];

/** 结构上不可能有记录的方向（事件出现即算覆盖）。 */
const VACUOUS: Readonly<Partial<Record<Row, readonly Direction[]>>> = {
  source_captured: ["父", "子", "被支持者", "矛盾方"],
  record_created: ["子", "被支持者", "矛盾方", "引用者"],
  // 只有没有父节点的根才有现状（根被移到别处下就不再是根）
  root_state_updated: ["父"],
};

const SOURCE_TEXTS = [
  "苹果香蕉都好吃。今天天气不错。苹果也可以做成派。",
  "实验一共跑了 20 次。只有在预热之后才收敛。冷启动没有测。",
  "会议决定下周发布。发布前要再测一轮。",
];
const QUOTES: Readonly<Record<number, readonly string[]>> = {
  0: ["苹果香蕉都好吃", "今天天气不错", "苹果也可以做成派"],
  1: ["实验一共跑了 20 次", "只有在预热之后才收敛", "冷启动没有测"],
  2: ["会议决定下周发布", "发布前要再测一轮"],
};

interface ShadowRecord {
  parent: string | null;
  valid: boolean;
  root: boolean;
  keys: string[];
  nextKey: number;
  contentVersion: number;
  semantic: number;
  contentAuthor: string;
  marked: boolean;
  basis: string[];
  cites: string[];
}

interface ShadowRelation {
  type: "支持" | "矛盾" | "引用" | "相关";
  from: string;
  to: string;
}

export interface Shadow {
  records: Map<string, ShadowRecord>;
  relations: Map<string, ShadowRelation>;
  sources: Map<string, number>;
}

function emptyShadow(): Shadow {
  return { records: new Map(), relations: new Map(), sources: new Map() };
}

function descendants(shadow: Shadow, id: string): Set<string> {
  const found = new Set<string>();
  const stack = [id];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const [childId, record] of shadow.records) {
      if (record.parent === current && !found.has(childId)) {
        found.add(childId);
        stack.push(childId);
      }
    }
  }
  return found;
}

function childrenOf(shadow: Shadow, id: string): string[] {
  return [...shadow.records.entries()].filter(([, record]) => record.parent === id).map(([childId]) => childId).sort();
}

/** 一条事件在当时状态下六个方向上的记录（覆盖率用）。关系事件取事件之后的关系。 */
export function directionSets(shadow: Shadow, event: NewEvent): Record<Direction, string[]> {
  const payload = event.payload as unknown as Record<string, unknown>;
  const sets: Record<Direction, string[]> = { 自身: [], 父: [], 子: [], 被支持者: [], 矛盾方: [], 引用者: [] };
  if (event.type === "source_captured") {
    const previous = payload["previous_source_id"];
    sets.自身 = [String(payload["source_id"])];
    if (typeof previous === "string") sets.引用者 = [...shadow.records.entries()].filter(([, record]) => record.cites.includes(previous)).map(([id]) => id);
    return sets;
  }
  const x = String(payload["record_id"] ?? payload["old_id"] ?? payload["from"] ?? "");
  let center = x;
  if (event.type === "relation_withdrawn") center = shadow.relations.get(String(payload["relation_id"]))?.from ?? "";
  sets.自身 = center === "" ? [] : [center];
  const record = shadow.records.get(center);
  if (event.type === "record_moved") {
    sets.父 = [record?.parent ?? null, (payload["new_parent_id"] as string | null) ?? null].filter((id): id is string => id !== null);
  } else if (record?.parent !== null && record?.parent !== undefined) {
    sets.父 = [record.parent];
  } else if (event.type === "record_created" && typeof payload["parent_id"] === "string") {
    sets.父 = [payload["parent_id"]];
  }
  sets.子 = childrenOf(shadow, center);
  const relations = [...shadow.relations.values()];
  if (event.type === "relation_added") relations.push({ type: payload["type"] as ShadowRelation["type"], from: String(payload["from"]), to: String(payload["to"]) });
  sets.被支持者 = relations.filter((relation) => relation.type === "支持" && relation.from === center).map((relation) => relation.to);
  sets.矛盾方 = relations.filter((relation) => relation.type === "矛盾" && (relation.from === center || relation.to === center)).map((relation) => (relation.from === center ? relation.to : relation.from));
  sets.引用者 = [...shadow.records.entries()].filter(([, other]) => other.basis.includes(center)).map(([id]) => id);
  return sets;
}

export function rowOf(event: NewEvent): Row | null {
  if (event.via !== undefined && event.via !== null) return "review_accept";
  switch (event.type) {
    case "source_captured":
      return (event.payload as { previous_source_id: string | null }).previous_source_id === null ? null : "source_captured";
    case "decision_unmarked":
      return "decision_marked";
    case "record_created":
    case "content_revised":
    case "record_moved":
    case "record_superseded":
    case "relation_added":
    case "relation_withdrawn":
    case "decision_marked":
    case "judgment_recorded":
    case "root_state_updated":
      return event.type;
    default:
      return null;
  }
}

/** 按事件更新影子状态；不合法就返回错误说明（isLegal 和生成器共用这一份前提）。 */
export function applyShadow(shadow: Shadow, event: NewEvent): string | null {
  const payload = event.payload as unknown as Record<string, unknown>;
  const valid = (id: unknown): ShadowRecord | null => {
    const record = typeof id === "string" ? shadow.records.get(id) : undefined;
    return record !== undefined && record.valid ? record : null;
  };
  const bumpContent = (record: ShadowRecord): void => {
    record.contentVersion += 1;
    record.semantic += 1;
    record.contentAuthor = event.actor;
  };
  switch (event.type) {
    case "source_captured": {
      const id = String(payload["source_id"]);
      if (shadow.sources.has(id)) return "原文编号重复";
      const previous = payload["previous_source_id"];
      if (typeof previous === "string" && !shadow.sources.has(previous)) return "旧版原文不存在";
      const text = String(payload["text"] ?? "");
      shadow.sources.set(id, Math.max(0, SOURCE_TEXTS.indexOf(text)));
      return null;
    }
    case "record_created": {
      const id = String(payload["record_id"]);
      if (shadow.records.has(id)) return "记录编号重复";
      const parent = payload["parent_id"];
      if (parent !== null && valid(parent) === null) return "父节点无效";
      const keyPoints = payload["key_points"] as Array<{ kp_id: string; cite?: { source_id: string } }>;
      for (const keyPoint of keyPoints) if (keyPoint.cite !== undefined && !shadow.sources.has(keyPoint.cite.source_id)) return "引文原文不存在";
      const rootState = payload["root_state"] as { basis: Array<{ record_id: string }> } | undefined;
      shadow.records.set(id, {
        parent: (parent as string | null) ?? null,
        valid: true,
        root: parent === null && rootState !== undefined,
        keys: keyPoints.map((keyPoint) => keyPoint.kp_id),
        nextKey: keyPoints.length + 1,
        contentVersion: 1,
        semantic: 1,
        contentAuthor: event.actor,
        marked: false,
        basis: rootState?.basis.map((item) => item.record_id) ?? [],
        cites: keyPoints.flatMap((keyPoint) => (keyPoint.cite === undefined ? [] : [keyPoint.cite.source_id])),
      });
      return null;
    }
    case "content_revised": {
      const record = valid(payload["record_id"]);
      if (record === null) return "修订无效记录";
      const aspect = String(payload["aspect"]);
      if (aspect.startsWith("key:") && !record.keys.includes(aspect.slice(4))) return "结论不存在";
      if (aspect.startsWith("key_remove:")) {
        const kp = aspect.slice("key_remove:".length);
        if (!record.keys.includes(kp) || record.keys.length <= 1) return "不能删这条结论";
        record.keys = record.keys.filter((key) => key !== kp);
      }
      if (aspect === "key_add") {
        const value = payload["value"] as { kp_id?: string };
        const kp = value.kp_id ?? `k${record.nextKey}`;
        if (record.keys.includes(kp)) return "结论编号重复";
        record.keys.push(kp);
        record.nextKey = Math.max(record.nextKey, Number(kp.slice(1)) || 0) + 1;
      }
      bumpContent(record);
      return null;
    }
    case "record_moved": {
      const id = String(payload["record_id"]);
      const record = valid(id);
      if (record === null) return "移动无效记录";
      const parent = payload["new_parent_id"];
      if (parent !== null) {
        if (valid(parent) === null) return "新父节点无效";
        if (parent === id || descendants(shadow, id).has(String(parent))) return "成环";
      }
      record.parent = (parent as string | null) ?? null;
      if (parent !== null) record.root = false;
      return null;
    }
    case "record_superseded": {
      const oldRecord = valid(payload["old_id"]);
      const newRecord = valid(payload["new_id"]);
      if (oldRecord === null || newRecord === null || payload["old_id"] === payload["new_id"]) return "取代两端无效";
      const children = (payload["children"] as Array<{ child_id: string }>).map((child) => child.child_id).sort();
      const actual = childrenOf(shadow, String(payload["old_id"]));
      if (JSON.stringify(children) !== JSON.stringify(actual)) return "子节点去向不全";
      oldRecord.valid = false;
      oldRecord.semantic += 1;
      newRecord.semantic += 1;
      return null;
    }
    case "relation_added": {
      const id = String(payload["relation_id"]);
      if (shadow.relations.has(id)) return "关系编号重复";
      const from = valid(payload["from"]);
      const to = valid(payload["to"]);
      if (from === null || to === null || payload["from"] === payload["to"]) return "关系两端无效";
      shadow.relations.set(id, { type: payload["type"] as ShadowRelation["type"], from: String(payload["from"]), to: String(payload["to"]) });
      from.semantic += 1;
      to.semantic += 1;
      return null;
    }
    case "relation_withdrawn": {
      const relation = shadow.relations.get(String(payload["relation_id"]));
      if (relation === undefined) return "关系不存在";
      shadow.relations.delete(String(payload["relation_id"]));
      for (const end of [relation.from, relation.to]) {
        const record = shadow.records.get(end);
        if (record !== undefined) record.semantic += 1;
      }
      return null;
    }
    case "decision_marked":
    case "decision_unmarked": {
      const record = valid(payload["record_id"]);
      if (record === null) return "标记无效记录";
      const marked = event.type === "decision_marked";
      if (record.marked === marked) return "没有实际变化";
      record.marked = marked;
      record.semantic += 1;
      return null;
    }
    case "root_state_updated": {
      const record = valid(payload["record_id"]);
      if (record === null || !record.root) return "不是有效的根";
      const basis = payload["basis"] as Array<{ record_id: string }>;
      for (const item of basis) if (valid(item.record_id) === null) return "依据无效";
      record.basis = basis.map((item) => item.record_id);
      bumpContent(record);
      return null;
    }
    case "judgment_recorded": {
      const record = valid(payload["record_id"]);
      if (record === null) return "判断无效记录";
      if (payload["content_version"] !== record.contentVersion) return "判断的不是当前版本";
      if (event.actor === record.contentAuthor) return "同一模型判断自己";
      return null;
    }
    default:
      return null;
  }
}

/** 序列是否合法（缩短反例时用）。 */
export function isLegal(events: readonly NewEvent[]): boolean {
  const shadow = emptyShadow();
  for (const event of events) if (applyShadow(shadow, event) !== null) return false;
  return true;
}

export type Coverage = Map<string, number>;

export function cellKey(row: Row, direction: Direction): string {
  return `${row}/${direction}`;
}

export function emptyCoverage(): Coverage {
  const coverage: Coverage = new Map();
  for (const row of ROWS) for (const direction of DIRECTIONS) coverage.set(cellKey(row, direction), 0);
  return coverage;
}

export function recordCoverage(coverage: Coverage, shadow: Shadow, event: NewEvent): void {
  const row = rowOf(event);
  if (row === null) return;
  const ownRow = (event.via !== undefined && event.via !== null ? rowOf({ ...event, via: null } as NewEvent) : row) ?? row;
  const sets = directionSets(shadow, event);
  for (const direction of DIRECTIONS) {
    const vacuous = (VACUOUS[ownRow] ?? []).includes(direction);
    if (sets[direction].length > 0 || vacuous) coverage.set(cellKey(row, direction), (coverage.get(cellKey(row, direction)) ?? 0) + 1);
  }
}

export interface Generated {
  readonly events: NewEvent[];
  readonly coverage: Coverage;
}

const ACTORS = ["agent:writer", "agent:other", "user"] as const;

/** 生成 count 条合法事件。 */
export function generate(seed: number, count: number): Generated {
  const random = makeRandom(seed);
  const pick = <T>(items: readonly T[]): T => {
    const item = items[Math.floor(random() * items.length)];
    if (item === undefined) throw new Error("空列表里取元素");
    return item;
  };
  const shadow = emptyShadow();
  const coverage = emptyCoverage();
  const events: NewEvent[] = [];
  let nextRecord = 1;
  let nextRelation = 1;
  let nextSource = 1;
  let nextProposal = 1;
  const at = (): string => `2026-10-26T03:${String(Math.floor(events.length / 60) % 60).padStart(2, "0")}:${String(events.length % 60).padStart(2, "0")}+08:00`;

  const push = (event: NewEvent): boolean => {
    const probe: Shadow = { records: new Map([...shadow.records].map(([id, record]) => [id, { ...record, keys: [...record.keys], basis: [...record.basis], cites: [...record.cites] }])), relations: new Map(shadow.relations), sources: new Map(shadow.sources) };
    if (applyShadow(probe, event) !== null) return false;
    recordCoverage(coverage, shadow, event);
    applyShadow(shadow, event);
    events.push(event);
    return true;
  };
  const validIds = (): string[] => [...shadow.records.entries()].filter(([, record]) => record.valid).map(([id]) => id).sort();
  const actor = (): string => pick(ACTORS);
  /** 一部分内容事件来自“评审接受的改动”，覆盖矩阵最后一行（via 是改动编号）。 */
  const via = (): { via?: string } => (random() < 0.12 ? { via: `p${nextProposal++}` } : {});

  const addSource = (previous: string | null): boolean => {
    const index = Math.floor(random() * SOURCE_TEXTS.length);
    const id = `s${nextSource++}`;
    return push({ type: "source_captured", actor: "agent:writer", at: at(), payload: { source_id: id, kind: "会话", locator: `原文${id}`, text: SOURCE_TEXTS[index] ?? "", previous_source_id: previous } });
  };
  addSource(null);

  let guard = 0;
  while (events.length < count && guard < count * 50) {
    guard += 1;
    const ids = validIds();
    const roll = random();
    if (ids.length < 3 || roll < 0.16) {
      const id = `g${nextRecord++}`;
      const isRoot = ids.length === 0 || random() < 0.2;
      const parent = isRoot ? null : pick(ids);
      const sources = [...shadow.sources.entries()];
      const keyCount = 1 + Math.floor(random() * 3);
      const keyPoints = Array.from({ length: keyCount }, (_, index) => {
        const cited = sources.length > 0 && random() < 0.6;
        if (!cited) return { kp_id: `k${index + 1}`, text: `结论${id}-${index}` };
        const [sourceId, textIndex] = pick(sources);
        return { kp_id: `k${index + 1}`, text: `结论${id}-${index}`, cite: { source_id: sourceId, quote: pick(QUOTES[textIndex] ?? ["苹果香蕉都好吃"]) } };
      });
      const basis = isRoot && ids.length > 0 && random() < 0.6 ? [pick(ids)].map((recordId) => ({ record_id: recordId, semantic_version: shadow.records.get(recordId)?.semantic ?? 1 })) : [];
      push({
        type: "record_created",
        actor: actor(),
        at: at(),
        ...via(),
        payload: {
          record_id: id,
          title: `记录${id}`,
          purpose: `目的${id}`,
          key_points: keyPoints,
          detail: `详细${id}。`,
          parent_id: parent,
          source_ids: [...new Set(keyPoints.flatMap((keyPoint) => ("cite" in keyPoint && keyPoint.cite !== undefined ? [keyPoint.cite.source_id] : [])))],
          ...(isRoot ? { root_state: { goal: `目标${id}`, progress: `进展${id}`, basis } } : {}),
        },
      });
      continue;
    }
    const id = pick(ids);
    const record = shadow.records.get(id);
    if (record === undefined) continue;
    if (roll < 0.34) {
      const aspectRoll = random();
      let aspect: string;
      let value: unknown;
      if (aspectRoll < 0.35) {
        aspect = pick(["title", "purpose", "detail"]);
        value = `${aspect}-${Math.floor(random() * 1e6)}`;
      } else if (aspectRoll < 0.65) {
        aspect = `key:${pick(record.keys)}`;
        const sources = [...shadow.sources.entries()];
        if (sources.length > 0 && random() < 0.4) {
          const [sourceId, textIndex] = pick(sources);
          value = { text: `新结论${Math.floor(random() * 1e6)}`, cite: { source_id: sourceId, quote: pick(QUOTES[textIndex] ?? ["苹果香蕉都好吃"]) } };
        } else {
          value = `新结论${Math.floor(random() * 1e6)}`;
        }
      } else if (aspectRoll < 0.85 || record.keys.length <= 1) {
        aspect = "key_add";
        value = { kp_id: `k${record.nextKey}`, text: `加的结论${Math.floor(random() * 1e6)}` };
      } else {
        aspect = `key_remove:${pick(record.keys)}`;
        value = null;
      }
      push({ type: "content_revised", actor: actor(), at: at(), ...via(), payload: { record_id: id, aspect, value: value as never } });
      continue;
    }
    if (roll < 0.46) {
      const forbidden = descendants(shadow, id);
      forbidden.add(id);
      const candidates = ids.filter((candidate) => !forbidden.has(candidate));
      const parent = candidates.length === 0 || random() < 0.1 ? null : pick(candidates);
      if (parent === record.parent) continue;
      push({ type: "record_moved", actor: actor(), at: at(), ...via(), payload: { record_id: id, new_parent_id: parent } });
      continue;
    }
    if (roll < 0.62) {
      if (shadow.relations.size > 0 && random() < 0.35) {
        const relationId = pick([...shadow.relations.keys()].sort());
        push({ type: "relation_withdrawn", actor: actor(), at: at(), ...via(), payload: { relation_id: relationId, reason: "撤回" } });
      } else {
        const to = pick(ids);
        if (to === id) continue;
        push({ type: "relation_added", actor: actor(), at: at(), ...via(), payload: { relation_id: `grel${nextRelation++}`, type: pick(["支持", "支持", "矛盾", "引用", "相关"] as const), from: id, to, reason: "理由" } });
      }
      continue;
    }
    if (roll < 0.7) {
      push({ type: record.marked ? "decision_unmarked" : "decision_marked", actor: "user", at: at(), ...via(), payload: { record_id: id } });
      continue;
    }
    if (roll < 0.82) {
      const judge = pick(["agent:reviewer", "agent:other", "agent:writer"].filter((name) => name !== record.contentAuthor));
      push({
        type: "judgment_recorded",
        actor: judge,
        at: at(),
        payload: { record_id: id, content_version: record.contentVersion, run_id: "run1", verdict: pick(["一致", "一致", "有误", "不确定"] as const), key_points: [], uncited: [], note: "" },
      });
      continue;
    }
    if (roll < 0.88) {
      const roots = ids.filter((candidate) => shadow.records.get(candidate)?.root === true);
      if (roots.length === 0) continue;
      const root = pick(roots);
      const basisIds = ids.filter((candidate) => candidate !== root && random() < 0.3).slice(0, 3);
      push({
        type: "root_state_updated",
        actor: actor(),
        at: at(),
        ...via(),
        payload: { record_id: root, goal: `目标${Math.floor(random() * 1e6)}`, progress: `进展${Math.floor(random() * 1e6)}`, basis: basisIds.map((recordId) => ({ record_id: recordId, semantic_version: shadow.records.get(recordId)?.semantic ?? 1 })) },
      });
      continue;
    }
    if (roll < 0.93) {
      // 收录新版原文：有记录引着旧版时更有意思
      const cited = [...new Set([...shadow.records.values()].flatMap((other) => other.cites))].filter((sourceId) => shadow.sources.has(sourceId));
      const previous = cited.length > 0 && random() < 0.8 ? pick(cited.sort()) : pick([...shadow.sources.keys()].sort());
      addSource(previous);
      continue;
    }
    // 取代：子节点分去新记录或留在原处；移到新记录下的要合法（新记录不能是这个子节点的后代）
    const newId = pick(ids.filter((candidate) => candidate !== id));
    if (newId === undefined) continue;
    const children = childrenOf(shadow, id);
    const moves = children.map((childId) => {
      const intoNew = random() < 0.6 && childId !== newId && !descendants(shadow, childId).has(newId);
      return { child_id: childId, to: intoNew ? ("new" as const) : ("stay" as const) };
    });
    const supersedeActor = actor();
    const viaProposal = via();
    if (!push({ type: "record_superseded", actor: supersedeActor, at: at(), ...viaProposal, payload: { old_id: id, new_id: newId, children: moves } })) continue;
    for (const move of moves) {
      if (move.to !== "new") continue;
      push({ type: "record_moved", actor: supersedeActor, at: at(), ...viaProposal, payload: { record_id: move.child_id, new_parent_id: newId } });
    }
  }
  return { events, coverage };
}

/** 66 格里覆盖次数为 0 的格子。 */
export function uncovered(coverage: Coverage): string[] {
  return [...coverage.entries()].filter(([, count]) => count === 0).map(([key]) => key).sort();
}

/**
 * Delta Debugging（ddmin）：在“仍然合法且仍然失败”的前提下把序列缩到 1-最小。
 * fails 只会在合法序列上被调用。
 */
export function shrink(events: readonly NewEvent[], fails: (events: readonly NewEvent[]) => boolean): NewEvent[] {
  let current = [...events];
  let granularity = 2;
  const test = (candidate: readonly NewEvent[]): boolean => isLegal(candidate) && fails(candidate);
  while (current.length >= 2) {
    const size = Math.ceil(current.length / granularity);
    let reduced = false;
    for (let start = 0; start < current.length; start += size) {
      const complement = [...current.slice(0, start), ...current.slice(start + size)];
      if (complement.length > 0 && test(complement)) {
        current = complement;
        granularity = Math.max(granularity - 1, 2);
        reduced = true;
        break;
      }
    }
    if (!reduced) {
      if (granularity >= current.length) break;
      granularity = Math.min(granularity * 2, current.length);
    }
  }
  return current;
}
