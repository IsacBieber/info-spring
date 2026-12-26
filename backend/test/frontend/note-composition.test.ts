import { expect, test } from "bun:test";
import { createRequire } from "node:module";
import { cancelledSelection, compositionChanged, compositionResult, isCompositionKey, recoverComposition } from "../../../frontend/src/lib/noteInput";

test("候选键以组合区间、原生标记或 229 为准，普通确认、取消、缩进与保存快捷键照常", () => {
  for (const keyCode of [13, 27, 9, 83]) {
    const key = { keyCode, isComposing: false };
    expect(isCompositionKey(key)).toBe(false);
    expect(isCompositionKey(key, true)).toBe(true);
    expect(isCompositionKey({ ...key, isComposing: true })).toBe(true);
  }
  expect(isCompositionKey({ keyCode: 229, isComposing: false })).toBe(true);
});

test("组合结束早于最后一次输入时，保存和切换需要等候最终输入，取消也要等候预编辑撤回", () => {
  expect(compositionResult(undefined, "shan")).toBeUndefined();
  expect(compositionResult("山", "shan")).toBeUndefined();
  expect(compositionResult("山", "山")).toBe("committed");
  expect(compositionResult("群山", "山", false)).toBeUndefined();
  expect(compositionResult("群山", "山", true)).toBe("committed");
  expect(compositionResult("群山", null, false)).toBeUndefined();
  expect(compositionResult("shan", "shan")).toBe("committed");
  expect(compositionResult("", "shan")).toBeUndefined();
  expect(compositionResult("", null)).toBe("cancelled");
  expect(compositionResult("", "")).toBe("cancelled");
});

test("缺少最终输入后，追加同字或取消下一轮都不能把残留的拼音放进保存队列", () => {
  // 原文中另有同名拼音，仅核对本次选区和两侧原文。
  const at = (actual: string) => (text = "原") => actual === "shan前" + text + "后";
  expect(recoverComposition("山", "山", "shan", "山", at("shan前shan山后"))).toBeUndefined();
  expect(recoverComposition("山", null, "shan", null, at("shan前shan后"))).toBeUndefined();
  expect(recoverComposition("", null, "shan", null, at("shan前sha后"))).toBeUndefined();
  expect(recoverComposition("山", "n", "shan", "n", at("shan前n后"))).toBeUndefined();
  expect(recoverComposition("山", "山", "shan", "山", at("shan前山后"))).toBe("committed");
  expect(recoverComposition("山", null, "shan", null, at("shan前原后"))).toBe("cancelled");
  expect(recoverComposition("", null, "shan", null, at("shan前后"))).toBe("cancelled");
  expect(recoverComposition("山", "新", "shan", "新", at("shan前新后"))).toBe("committed");
});

// 用前端已有的 ProseMirror 实现比较真实文档节点，避免用纯文字近似块结构。
type Doc = Parameters<typeof compositionChanged>[0];
const frontend = createRequire(new URL("../../../frontend/package.json", import.meta.url));
const { Schema } = frontend("@tiptap/pm/model");
const { EditorState, TextSelection } = frontend("@tiptap/pm/state");
const schema = new Schema({
  nodes: {
    doc: { content: "blockGroup" },
    blockGroup: { content: "blockContainer+" },
    blockContainer: { content: "paragraph | checkListItem" },
    paragraph: { content: "text*" },
    checkListItem: { content: "text*", attrs: { checked: { default: false } } },
    text: {},
  },
});
const block = (text: string, checked?: boolean): Doc => schema.node("blockContainer", null, [
  schema.node(checked === undefined ? "paragraph" : "checkListItem", { checked }, text ? [schema.text(text)] : []),
]);
const doc = (...blocks: Doc[]): Doc => schema.node("doc", null, [schema.node("blockGroup", null, blocks)]);

test("取消首次选字时忽略自动补的末尾空段，保留主动换行和有实际内容的改动", () => {
  const before = doc(block("原稿"), block("待办", false));
  const padded = doc(block("原稿"), block("待办", false), block(""));
  expect(compositionChanged(before, before, true)).toBe(false);
  expect(compositionChanged(before, padded, true)).toBe(false);
  expect(compositionChanged(before, padded, false)).toBe(true);
  expect(compositionChanged(before, doc(block("原稿"), block("待办", false), block("字")), true)).toBe(true);
  expect(compositionChanged(before, doc(block("原稿"), block("待办", false), block("", false)), true)).toBe(true);
});

test("候选取消不能吞掉已确认的末字、待办勾选或块类型变化", () => {
  const before = doc(block("山"), block("清单", false));
  expect(compositionChanged(before, doc(block("山水"), block("清单", false), block("")), true)).toBe(true);
  expect(compositionChanged(before, doc(block("山"), block("清单", true), block("")), true)).toBe(true);
  expect(compositionChanged(before, doc(block("山"), block("清单"), block("")), true)).toBe(true);
  expect(compositionChanged(before, doc(block("山"), block("清单", false)), false)).toBe(false);
});

test("选中末字再取消时只恢复该字，其他修改、不同选区和主动替换都保留", () => {
  const original = doc(block("山海"), block("清单", false));
  const before = EditorState.create({ doc: original, selection: TextSelection.create(original, 4, 5) });
  const after = (text: string, checked = false) => EditorState.create({ doc: doc(block(text), block("清单", checked)) });
  expect(cancelledSelection(before, after("山"), "海")?.doc.eq(original)).toBe(true);
  const lagging = EditorState.create({ doc: original, selection: TextSelection.create(original, 5) });
  expect(cancelledSelection(lagging, after("山"), "海", { from: 4, to: 5 })?.doc.eq(original)).toBe(true);
  expect(cancelledSelection(lagging, after("山"), "海", { from: 3, to: 4 })).toBeUndefined();
  expect(cancelledSelection(before, after("山"), "山")).toBeUndefined();
  expect(cancelledSelection(before, after("山河"), "海")).toBeUndefined();
  expect(cancelledSelection(before, after("山", true), "海")).toBeUndefined();
  expect(cancelledSelection(before, after("山海"), "海")).toBeUndefined();
});
