import { expect, test } from "bun:test";
import type { NewEvent } from "../../../shared/schema/events";
import { createNote, saveNote, trashNote } from "../../src/ops/notes";
import { search } from "../../src/ops/read";
import { searchIndexOf, type VectorSource } from "../../src/search/engine";
import { searchIntent } from "../../src/search/intent";
import { searchQuery } from "../../src/search/query";
import { asUser, openTempStore } from "../support/helpers";

// 故意让编码器认为两篇内容完全相同，避免依赖模型输出、编号和标题排序。
const tied: VectorSource = {
  floor: 0.5, query: new Float32Array([1]), vectorOf: () => new Float32Array([1]),
};
const modes = ["keyword", "hybrid", "semantic"] as const;
const blocks = (text: string) => [{ type: "paragraph", content: [{ type: "text", text }] }];

function setup() {
  const temp = openTempStore();
  const { store } = temp;
  const user = asUser(store);
  const index = searchIndexOf(store);
  const add = (title: string, body: string) => {
    const note = createNote(user, { folderId: "", title });
    if (!note.ok) throw Error(note.error.reason);
    const result = saveNote(user, { noteId: note.id, baseRev: 0, blocks: blocks(body) });
    if (!result.ok) throw Error(result.error.reason);
    return note.id;
  };
  const find = (q: string, mode: typeof modes[number], limit = 20) =>
    index.search(store.state, q, { mode, limit, vectors: tied }).hits;
  return { ...temp, user, add, find };
}

test("分句中的对象和条件决定肯否，冲突项保留为弱线索，截取条数前重排", () => {
  const { cleanup, add, find } = setup();
  try {
    const east = add("石林夜市东街", "白天允许摆摊，夜间禁止摆摊。夜间允许散步。");
    const west = add("石林夜市西街", "白天禁止摆摊，夜间允许摆摊。夜间禁止散步。");
    for (const mode of modes) {
      for (const [q, good, other] of [
        ["石林夜市夜间可以摆摊", west, east], ["石林夜市夜间不能摆摊", east, west],
        ["石林夜市白天允许摆摊", east, west], ["石林夜市夜间禁止散步", west, east],
      ] as const) {
        const hits = find(q, mode);
        expect(hits[0]?.id).toBe(good);
        expect(hits[0]?.mode).not.toBe("weak");
        expect(hits[1]).toMatchObject({ id: other, mode: "weak" });
        expect(find(q, mode, 1)).toEqual(hits.slice(0, 1));
      }
    }
  } finally { cleanup(); }
});

test("中性问句、双重否定、完整标题和引号不强行推断立场", () => {
  const { cleanup, add, find } = setup();
  try {
    for (const q of ["能不能携带乐器", "可不可以自带午饭", "是否需要带证件", "支不支持邮寄",
      "允许不允许拍照", "有没有提供餐具", "需要盖章吗", "不得不提供材料", "不是不支持走读",
      "并非必须出席", "不是必须签到", "使用说明", "历史博物馆", "旧物修复", "“不需要证件”"]) {
      expect(searchIntent(searchQuery(q))).toBeUndefined();
    }
    const yes = add("驼铃集市甲场", "允许携带乐器。");
    const no = add("驼铃集市乙场", "不允许携带乐器。");
    for (const mode of modes) {
      expect(find("驼铃集市是否允许携带乐器", mode).filter(hit => hit.mode !== "weak")).toHaveLength(2);
      expect(find("“允许携带乐器”", mode).map(hit => hit.id).sort()).toEqual([yes, no]);
      expect(find(no, mode)[0]).toMatchObject({ id: no, match: "id" });
    }
  } finally { cleanup(); }
});

test("只有相反说法或已作废版本时不报强命中，免除要求也不等于禁止", () => {
  const { cleanup, add, find, user } = setup();
  try {
    const id = add("石版画课程", "不再需要自带围裙。");
    for (const mode of modes) {
      expect(find("石版画课程必须自带围裙", mode)[0]).toMatchObject({ id, mode: "weak" });
      expect(find("石版画课程无需自带围裙", mode)[0]?.mode).not.toBe("weak");
      expect(find("石版画课程允许自带围裙", mode)[0]?.mode).not.toBe("weak");
    }
    expect(search(user, { query: "石版画课程需要自带围裙" })).toMatchObject({ weak: true });
    expect(saveNote(user, { noteId: id, baseRev: 1, title: "石版画课程（已作废）", blocks: blocks("自带围裙。") }).ok).toBe(true);
    for (const mode of modes) {
      expect(find("目前的石版画课程", mode)[0]).toMatchObject({ id, mode: "weak" });
      expect(find("石版画课程（已作废）", mode)[0]).toMatchObject({ id, match: "title" });
    }
  } finally { cleanup(); }
});

test("近似标题里限定字母或数字与查询冲突时只给线索，改名和回收即时生效", () => {
  const { cleanup, add, find, user } = setup();
  try {
    const a = add("静湖民宿 A 区房型", "庭院。");
    const b = add("静湖民宿 B 区房型", "阳台。");
    for (const mode of modes) {
      expect(find("Ｂ区静湖民宿房型", mode)[0]).toMatchObject({ id: b });
      expect(find("静湖民宿 C区房型", mode).filter(hit => hit.mode !== "weak")).toHaveLength(0);
    }
    expect(saveNote(user, { noteId: a, baseRev: 1, title: "静湖民宿 C 区房型", blocks: blocks("壁炉。") }).ok).toBe(true);
    for (const mode of modes) {
      expect(find("静湖民宿 A 区房型", mode).every(hit => hit.mode === "weak")).toBe(true);
      expect(find("静湖民宿 C 区房型", mode)[0]).toMatchObject({ id: a, match: "title" });
      expect(find("“庭院”", mode)).toEqual([]);
    }
    expect(trashNote(user, a, true).ok).toBe(true);
    for (const mode of modes) expect(find("静湖民宿 C 区房型", mode).some(h => h.id === a)).toBe(false);
    expect(trashNote(user, b, true).ok).toBe(true);
    add("龙舟联赛 2024 赛程", "甲组。");
    add("龙舟联赛 2026 赛程", "乙组。");
    for (const mode of modes) expect(find("龙舟联赛 2025 赛程", mode).map(h => h.mode)).toEqual(["weak", "weak"]);
  } finally { cleanup(); }
});

test("同一原文多次换版，按版本关系区分方向，旧原文仍能按编号和原句找到", () => {
  const { store, cleanup, find } = setup();
  const source = (source_id: string, text: string, previous_source_id: string | null): NewEvent => ({
    type: "source_captured", actor: "agent:sample", at: "2026-01-01T00:00:00Z",
    payload: { source_id, text, locator: "靛蓝工坊开课安排", previous_source_id, kind: "文件" },
  });
  try {
    store.write([source("s11", "清晨授课。", null)]);
    expect(find("靛蓝工坊现在如何开课", "keyword")[0]?.mode).toBe("bigram");
    store.write([source("s18", "午间授课。", "s11")]);
    expect(find("靛蓝工坊目前的开课安排", "keyword")[0]?.id).toBe("s18");
    store.write([source("s15", "傍晚授课。", "s18")]);
    const verify = () => {
      for (const mode of modes) {
        const exact = find("靛蓝工坊开课安排", mode);
        expect(exact[0]).toMatchObject({ id: "s15", match: "title" });
        expect(exact[0]?.evidence[1]?.text).toBe("傍晚授课。");
        const latest = find("靛蓝工坊最新开课安排", mode);
        expect(latest.filter(h => h.mode !== "weak").map(h => h.id)).toEqual(["s15"]);
        expect(find("靛蓝工坊以前的开课安排", mode).filter(h => h.mode !== "weak").map(h => h.id).sort()).toEqual(["s11", "s18"]);
        expect(find("s11", mode)[0]).toMatchObject({ id: "s11", match: "id" });
        expect(find("“午间授课”", mode)[0]).toMatchObject({ id: "s18", match: "phrase" });
      }
    };
    verify();
    store.snapshot();
    store.reload();
    verify();
  } finally { cleanup(); }
});

test("同一段写出新旧规定，新句省略主语、旧句放在后面都能区分", () => {
  const { add, cleanup, find } = setup();
  try {
    const north = add("雪场寄存柜北区", "雪场寄存柜以前支持通宵寄存，现在禁止通宵寄存。");
    const south = add("雪场寄存柜南区", "现在允许通宵寄存，雪场寄存柜以前禁止通宵寄存。");
    for (const mode of modes) {
      for (const [q, id] of [
        ["雪场寄存柜现在不能通宵寄存", north], ["雪场寄存柜当前允许通宵寄存", south],
        ["雪场寄存柜原来可以通宵寄存", north], ["雪场寄存柜旧规禁止通宵寄存", south],
        ["雪场寄存柜禁止通宵寄存", north], ["雪场寄存柜可以通宵寄存", south],
      ] as const) {
        const hits = find(q, mode);
        expect(hits.filter(h => h.mode !== "weak").map(h => h.id)).toEqual([id]);
      }
    }
  } finally { cleanup(); }
});

test("有多个段落时让摘录对准作出判断的句子，时间限制不作旧版本解读", () => {
  const { add, cleanup, find } = setup();
  try {
    const id = add("南湖桨板俱乐部", "南湖桨板俱乐部".repeat(20) + "。请在周三以前报名。学员不允许独自下水。");
    for (const mode of modes) {
      const hit = find("南湖桨板俱乐部禁止独自下水", mode)[0];
      expect(hit?.evidence[0]?.text).toContain("不允许独自下水");
      expect(find("南湖桨板俱乐部目前的报名方式", mode)[0]).toMatchObject({ id });
      expect(find("南湖桨板俱乐部目前的报名方式", mode)[0]?.mode).not.toBe("weak");
    }
  } finally { cleanup(); }
});

test("标题年份与正文原句冲突时保留命中，无关分句的过去时不能给全文判旧", () => {
  const { add, cleanup, find } = setup();
  try {
    const report = add("地质年鉴 2026 年度卷", "附录收录地质年鉴 2025 年度卷全文。");
    const price = add("海藻工坊报名费用", "到场缴纳。以前有接驳车，请自行前往。");
    const invalid = add("古筝社报名办法", "本办法目前已作废。");
    for (const mode of modes) {
      const match = (query: string, id: string) => find(query, mode).find(hit => hit.id === id)?.mode;
      const expected = mode === "semantic" ? "semantic" : "bigram";
      expect(match("地质年鉴2025年度卷", report)).toBe(expected);
      expect(match("海藻工坊目前的报名费用", price)).toBe(expected);
      expect(match("古筝社现行报名办法", invalid)).toBe("weak");
    }
  } finally { cleanup(); }
});

test("长句末尾的否定词和动作随证据一起返回", () => {
  const { add, cleanup, find } = setup();
  try {
    add("水墨展随记", "沿展厅墙面依次参观".repeat(21) + "参观时不允许使用自拍杆。");
    for (const mode of modes) {
      const evidence = find("水墨展禁止使用自拍杆", mode)[0]?.evidence[0];
      expect(evidence?.text).toContain("不允许使用自拍杆");
    }
  } finally { cleanup(); }
});
