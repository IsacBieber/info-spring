/**
 * 测试用的固定场景与随机生成器（M2 的 P1–P9 用）。
 *
 * M3 会有正式的随机事件生成器（测试方案第 5 节、P5 结论）；这里只是让 T-10–T-20
 * 在 M2 就能跑起来的最小工具，不追求覆盖变化矩阵。
 */
import type { NewEvent, StoredEvent } from "../../../shared/schema/events";
import type { StoredSource } from "../../src/persist/ledger";

export const SOURCE_TEXT = "苹果香蕉都好吃。今天天气不错。苹果也可以做成派。";

/** 场景的第一批：一份原文 + 一棵树（根 + 两个子记录 + 各种事件）。 */
export function baseScenario(actor = "agent:test"): NewEvent[] {
  return [
    {
      type: "source_captured",
      actor,
      at: "2026-10-26T02:00:00+08:00",
      payload: {
        source_id: "s1",
        kind: "会话",
        locator: "测试会话",
        text: SOURCE_TEXT,
        previous_source_id: null,
      },
    },
    {
      type: "record_created",
      actor,
      at: "2026-10-26T02:00:01+08:00",
      payload: {
        record_id: "r1",
        title: "根记录",
        purpose: "测试根的目的",
        key_points: [
          { kp_id: "k1", text: "苹果可以吃", cite: { source_id: "s1", quote: "苹果香蕉都好吃" } },
        ],
        detail: "根的详细内容。",
        parent_id: null,
        source_ids: ["s1"],
        root_state: { goal: "目标一", progress: "进展一", basis: [] },
      },
    },
    {
      type: "record_created",
      actor,
      at: "2026-10-26T02:00:02+08:00",
      payload: {
        record_id: "r2",
        title: "子记录甲",
        purpose: "测试子记录甲",
        key_points: [{ kp_id: "k1", text: "子结论甲" }],
        detail: "子记录甲的详细内容。",
        parent_id: "r1",
        source_ids: [],
      },
    },
    {
      type: "record_created",
      actor,
      at: "2026-10-26T02:00:03+08:00",
      payload: {
        record_id: "r3",
        title: "子记录乙",
        purpose: "测试子记录乙",
        key_points: [{ kp_id: "k1", text: "子结论乙" }],
        detail: "子记录乙的详细内容。",
        parent_id: "r1",
        source_ids: [],
      },
    },
  ];
}

/** 场景的第二批：修订、加关系、更新根现状、标记决定、移动、取代。 */
export function advancedScenario(actor = "agent:test"): NewEvent[] {
  return [
    {
      type: "content_revised",
      actor,
      at: "2026-10-26T02:01:00+08:00",
      payload: { record_id: "r2", aspect: "title", value: "子记录甲（改）" },
    },
    {
      type: "content_revised",
      actor,
      at: "2026-10-26T02:01:01+08:00",
      payload: { record_id: "r2", aspect: "key_add", value: { kp_id: "k2", text: "新加结论" } },
    },
    {
      type: "relation_added",
      actor,
      at: "2026-10-26T02:01:02+08:00",
      payload: { relation_id: "rel1", type: "支持", from: "r2", to: "r1", reason: "理由甲" },
    },
    {
      type: "relation_added",
      actor,
      at: "2026-10-26T02:01:03+08:00",
      payload: { relation_id: "rel2", type: "矛盾", from: "r3", to: "r2", reason: "理由乙" },
    },
    {
      type: "root_state_updated",
      actor,
      at: "2026-10-26T02:01:04+08:00",
      payload: { record_id: "r1", goal: "目标二", progress: "进展二", basis: [{ record_id: "r2", semantic_version: 3 }] },
    },
    {
      type: "decision_marked",
      actor: "user",
      at: "2026-10-26T02:01:05+08:00",
      payload: { record_id: "r2" },
    },
    {
      type: "record_moved",
      actor,
      at: "2026-10-26T02:01:06+08:00",
      payload: { record_id: "r3", new_parent_id: "r2" },
    },
    {
      type: "relation_withdrawn",
      actor,
      at: "2026-10-26T02:01:07+08:00",
      payload: { relation_id: "rel2", reason: "撤回理由" },
    },
    {
      type: "decision_unmarked",
      actor: "user",
      at: "2026-10-26T02:01:08+08:00",
      payload: { record_id: "r2" },
    },
    {
      type: "record_superseded",
      actor,
      at: "2026-10-26T02:01:09+08:00",
      payload: { old_id: "r3", new_id: "r2", children: [] },
    },
  ];
}

/** 确定性伪随机（mulberry32），测试里用固定种子复现。 */
export function makeRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GeneratedSequence {
  readonly events: NewEvent[];
  readonly sources: StoredSource[];
}

/**
 * 只为 P1–P9 生成“结构上合法”的事件序列：编号唯一、父节点存在、移动不成环。
 * 不检查规则（M4 才有写入检查），也不追求变化矩阵覆盖（M3 的生成器会做）。
 */
export function generatePEvents(seed: number, count: number): GeneratedSequence {
  const random = makeRandom(seed);
  const pick = <T>(items: readonly T[]): T => {
    const item = items[Math.floor(random() * items.length)];
    if (item === undefined) throw new Error("空列表里取元素");
    return item;
  };

  const sources: StoredSource[] = [
    { source_id: "s1", kind: "会话", locator: "生成器原文", text: SOURCE_TEXT, previous_source_id: null },
  ];
  const events: NewEvent[] = [];
  const records = new Map<string, { parent: string | null; keys: string[]; root: boolean; valid: boolean; contentVersion: number; versions: { semantic: number; position: number; content: number } }>();
  const relations = new Map<string, { type: string; from: string; to: string }>();
  let nextRecord = 1;
  let nextRelation = 1;
  let seq = 1;
  const at = (n: number): string => `2026-10-26T03:00:${String(n % 60).padStart(2, "0")}+08:00`;

  const descendants = (recordId: string): Set<string> => {
    const found = new Set<string>();
    const stack = [recordId];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) continue;
      for (const [id, info] of records) {
        if (info.parent === current && !found.has(id)) {
          found.add(id);
          stack.push(id);
        }
      }
    }
    return found;
  };
  const roots = (): string[] => [...records.entries()].filter(([, info]) => info.valid && info.parent === null && info.root).map(([id]) => id);

  events.push({
    type: "source_captured",
    actor: "agent:gen",
    at: at(0),
    payload: { source_id: "s1", kind: "会话", locator: "生成器原文", text: SOURCE_TEXT, previous_source_id: null },
  });

  while (events.length < count) {
    const recordIds = [...records.entries()].filter(([, info]) => info.valid).map(([id]) => id);
    const roll = random();
    if (recordIds.length === 0 || roll < 0.2) {
      const id = `g${nextRecord}`;
      nextRecord += 1;
      const isRoot = random() < 0.25;
      const parent = isRoot || recordIds.length === 0 ? null : pick(recordIds);
      const keys = [`k1`];
      events.push({
        type: "record_created",
        actor: "agent:gen",
        at: at(seq++),
        payload: {
          record_id: id,
          title: `记录${id}`,
          purpose: `目的${id}`,
          key_points: keys.map((kp, index) => ({
            kp_id: kp,
            text: `结论${index}`,
            ...(random() < 0.5 ? { cite: { source_id: "s1", quote: "苹果香蕉都好吃" } } : {}),
          })),
          detail: `详细${id}`,
          parent_id: parent,
          source_ids: [],
          ...(isRoot
            ? { root_state: { goal: `目标${id}`, progress: `进展${id}`, basis: [] } }
            : {}),
        },
      });
      records.set(id, { parent, keys, root: isRoot, valid: true, contentVersion: 1, versions: { semantic: 1, position: 1, content: 1 } });
      continue;
    }
    if (roll < 0.4) {
      // 修订
      const id = pick(recordIds);
      const info = records.get(id);
      if (info === undefined) continue;
      const aspectRoll = random();
      if (aspectRoll < 0.4) {
        const aspect = pick(["title", "purpose", "detail"] as const);
        events.push({
          type: "content_revised",
          actor: "agent:gen",
          at: at(seq++),
          payload: { record_id: id, aspect, value: `${aspect}-${random().toFixed(4)}` },
        });
      } else if (aspectRoll < 0.75 && info.keys.length > 0) {
        const kp = pick(info.keys);
        events.push({
          type: "content_revised",
          actor: "agent:gen",
          at: at(seq++),
          payload: { record_id: id, aspect: `key:${kp}`, value: `新结论-${random().toFixed(4)}` },
        });
      } else {
        const kp = `k${info.keys.length + 1}`;
        events.push({
          type: "content_revised",
          actor: "agent:gen",
          at: at(seq++),
          payload: { record_id: id, aspect: "key_add", value: { kp_id: kp, text: `加的结论${random().toFixed(4)}` } },
        });
        info.keys.push(kp);
      }
      if (info !== undefined) info.contentVersion += 1;
      continue;
    }
    if (roll < 0.52) {
      // 移动
      const id = pick(recordIds);
      const forbidden = descendants(id);
      forbidden.add(id);
      const candidates = recordIds.filter((candidate) => !forbidden.has(candidate));
      const newParent = candidates.length === 0 || random() < 0.15 ? null : pick(candidates);
      events.push({
        type: "record_moved",
        actor: "agent:gen",
        at: at(seq++),
        payload: { record_id: id, new_parent_id: newParent },
      });
      const info = records.get(id);
      if (info !== undefined) info.parent = newParent;
      continue;
    }
    if (roll < 0.64) {
      // 关系
      if (relations.size > 0 && random() < 0.4) {
        const relationId = pick([...relations.keys()]);
        events.push({
          type: "relation_withdrawn",
          actor: "agent:gen",
          at: at(seq++),
          payload: { relation_id: relationId, reason: "撤回" },
        });
        relations.delete(relationId);
      } else {
        const type = pick(["支持", "矛盾", "引用", "相关"] as const);
        const from = pick(recordIds);
        const to = pick(recordIds);
        if (from === to) continue;
        const relationId = `grel${nextRelation}`;
        nextRelation += 1;
        events.push({
          type: "relation_added",
          actor: "agent:gen",
          at: at(seq++),
          payload: { relation_id: relationId, type, from, to, reason: `理由${relationId}` },
        });
        relations.set(relationId, { type, from, to });
      }
      continue;
    }
    if (roll < 0.76) {
      // 决定标记
      const id = pick(recordIds);
      events.push({
        type: random() < 0.5 ? "decision_marked" : "decision_unmarked",
        actor: "user",
        at: at(seq++),
        payload: { record_id: id },
      });
      continue;
    }
    if (roll < 0.84) {
      // 复核判断：同一内容版本上，由另一个模型判（制造起点）
      const id = pick(recordIds);
      const info = records.get(id);
      if (info === undefined) continue;
      const verdict = pick(["一致", "有误", "不确定"] as const);
      events.push({
        type: "judgment_recorded",
        actor: "agent:reviewer",
        at: at(seq++),
        payload: {
          record_id: id,
          content_version: info.contentVersion,
          run_id: "run1",
          verdict,
          key_points: [],
          uncited: [],
          note: "",
        },
      });
      continue;
    }
    if (roll < 0.92) {
      // 更新根的现状
      const rootIds = roots();
      if (rootIds.length === 0) continue;
      const id = pick(rootIds);
      const info = records.get(id);
      if (info !== undefined) info.contentVersion += 1;
      events.push({
        type: "root_state_updated",
        actor: "agent:gen",
        at: at(seq++),
        payload: {
          record_id: id,
          goal: `目标-${random().toFixed(4)}`,
          progress: `进展-${random().toFixed(4)}`,
          basis: [],
        },
      });
      continue;
    }
    // 取代（子节点留原处；位置变化由单独的 move 事件表达，这里只做记录级取代）
    const candidates = recordIds.filter((id) => {
      const info = records.get(id);
      return info !== undefined && info.parent !== null;
    });
    if (candidates.length < 2) continue;
    const oldId = pick(candidates);
    const newId = pick(recordIds.filter((id) => id !== oldId));
    const oldInfo = records.get(oldId);
    if (oldInfo !== undefined) oldInfo.valid = false;
    events.push({
      type: "record_superseded",
      actor: "agent:gen",
      at: at(seq++),
      payload: { old_id: oldId, new_id: newId, children: [] },
    });
  }
  return { events, sources };
}

/** 生成器产出的 StoredEvent（oracle 用：序号与编号按写入顺序补上）。 */
export function asStoredEvents(events: readonly NewEvent[]): StoredEvent[] {
  return events.map((event, index) => {
    const seq = index + 1;
    const payload = { ...(event.payload as unknown as Record<string, unknown>) };
    if (event.type === "source_captured") delete payload["text"];
    return {
      seq,
      id: `ev_${seq}`,
      type: event.type,
      actor: event.actor,
      call_id: event.callId ?? null,
      via: event.via ?? null,
      at: event.at,
      payload,
    };
  });
}

