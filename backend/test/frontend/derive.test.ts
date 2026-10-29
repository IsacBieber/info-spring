import { expect, test } from "bun:test";
import { derive } from "../../../frontend/src/lib/derive";
import { libraryRows } from "../../../frontend/src/lib/libraryTree";
import type { RecordItem, Relation } from "../../../frontend/src/data/types";

function record(id: string, parent: string | null, supersededBy?: string): RecordItem {
  return { id, parent, root: parent === null, title: id, purpose: "", detail: "", keyPoints: [], trust: "none", updated: "", ...(supersededBy ? { supersededBy } : {}) };
}

test("阅读路径和目录隐藏旧记录时仍保留有效后代，显示旧记录时保持原树层级", () => {
  const d = derive([record("root", null), record("old", "root", "new"), record("kept", "old"), record("new", "root"), record("old-leaf", "new", "kept")], []);
  expect(d.readingPath("root")).toEqual(["root", "kept", "new"]);
  expect(libraryRows(d, ["root"], {}, false)).toEqual([
    { id: "root", depth: 0, isOpen: true, hasChildren: true },
    { id: "kept", depth: 1, isOpen: true, hasChildren: false },
    { id: "new", depth: 1, isOpen: true, hasChildren: false },
  ]);
  expect(libraryRows(d, ["root"], { old: true, new: true }, true).map(({ id, depth }) => [id, depth])).toEqual([
    ["root", 0], ["old", 1], ["kept", 2], ["new", 1], ["old-leaf", 2],
  ]);
  expect(libraryRows(d, ["root"], { root: false }, false).map((row) => row.id)).toEqual(["root"]);
  expect(libraryRows(d, ["old"], {}, false).map((row) => row.id)).toEqual(["kept"]);
  expect(d.isCurrent("missing")).toBe(false);
  expect(d.readingPath("missing")).toEqual([]);
});

test("两万层树的阅读路径、祖先和展开目录不依赖递归，后继顺序不变", () => {
  const records = Array.from({ length: 20000 }, (_, i) => record(`r${i}`, i ? `r${i - 1}` : null));
  const d = derive(records, []);
  const expected = records.map((item) => item.id);
  expect(d.readingPath("r0")).toEqual(expected);
  expect(d.ancestors("r19999").map((item) => item.id)).toEqual(expected);
  expect(d.rootOf("r19999")).toBe("r0");
  expect(libraryRows(d, ["r0"], Object.fromEntries(expected.map((id) => [id, true])), false).map((row) => row.id)).toEqual(expected);
  expect(libraryRows(d, ["r0"], {}, false).map((row) => row.id)).toEqual(["r0", "r1", "r2"]);
});

/** 从关系类型和方向直接计算，作为邻接索引的独立对照；保留顺序和重复项。 */
function reference(relations: Relation[], id: string) {
  return {
    supportedBy: relations.filter((x) => x.type === "supports" && x.to === id).map((x) => x.from),
    supports: relations.filter((x) => x.type === "supports" && x.from === id).map((x) => x.to),
    contradicts: relations.filter((x) => x.type === "contradicts" && (x.from === id || x.to === id)).map((x) => x.from === id ? x.to : x.from),
    replaces: relations.filter((x) => x.type === "supersedes" && x.from === id).map((x) => x.to),
    replacedBy: relations.filter((x) => x.type === "supersedes" && x.to === id).map((x) => x.from),
    cites: relations.filter((x) => x.type === "cites" && x.from === id).map((x) => x.to),
    citedBy: relations.filter((x) => x.type === "cites" && x.to === id).map((x) => x.from),
    related: relations.filter((x) => x.type === "related" && (x.from === id || x.to === id)).map((x) => x.from === id ? x.to : x.from),
  };
}

test("关系邻接索引保持全部类型、方向、输入顺序和重数；不存在的端点也不被吞掉", () => {
  const kinds = ["supports", "contradicts", "supersedes", "cites", "related"] as const;
  const relations: Relation[] = Array.from({ length: 3000 }, (_, i) => ({ id: `rel${i}`, type: kinds[i % kinds.length]!, from: `r${i * 17 % 61}`, to: `r${i * 31 % 61}` }));
  const d = derive(Array.from({ length: 50 }, (_, i) => record(`r${i}`, null)), relations);
  for (let i = 0; i < 62; i++) expect(d.relationsOf(`r${i}`)).toEqual(reference(relations, `r${i}`));
});
