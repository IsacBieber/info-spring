/**
 * T-60 错误码与文档一致（测试方案 6.2，M0 起每次都跑）。
 *
 * 1. shared/schema/errors.ts 的错误码集合（不含 INTERNAL）= 规则总表「附：错误码一览」的集合；
 * 2. 每个码的「下一步」文字 = Agent 接入第 5 节表里的文字（逐字比对，直接解析 Markdown）；
 * 3. 只在网页上出现的码没有下一步，页面显示文字逐字一致。
 *
 * 原因文字也顺带逐字比对（H7 要求网页和 Agent 用同一句）。
 */
import { describe, expect, test } from "bun:test";
import { ERRORS, INTERNAL, isErrorCode } from "../../../shared/schema/errors";
import type { ErrorKind, ErrorSpec } from "../../../shared/schema/errors";
import { backtickedNames, readDesignDoc, tableRows } from "../support/design-docs";

const RULES_DOC = "2026-10-26-程序规则总表.md";
const AGENT_DOC = "2026-10-26-Agent接入.md";

const rulesDoc = readDesignDoc(RULES_DOC);
const agentDoc = readDesignDoc(AGENT_DOC);

// --- 规则总表「附：错误码一览」---
const appendixRows = tableRows(rulesDoc, "## 附：错误码一览", null);
const appendixCodes: string[] = appendixRows.flatMap((cells) => backtickedNames(cells[0] ?? ""));

// --- Agent 接入 5.1：Agent 会收到的（码 / 原因 / 下一步）---
const nextByCode = new Map<string, string>();
const reasonByCode = new Map<string, string>();
for (const cells of tableRows(agentDoc, "### 5.1 Agent 会收到的", "### 5.2 只在网页上出现的")) {
  const codes = backtickedNames(cells[0] ?? "");
  if (codes.length === 0) continue; // 表头
  const reason = cells[1] ?? "";
  const next = cells[2] ?? "";
  for (const code of codes) {
    nextByCode.set(code, next);
    reasonByCode.set(code, reason);
  }
}

// --- Agent 接入 5.2：只在网页上出现的（码 / 页面显示）---
const pageTextByCode = new Map<string, string>();
for (const cells of tableRows(agentDoc, "### 5.2 只在网页上出现的", "---\n\n## 6.")) {
  const codes = backtickedNames(cells[0] ?? "");
  if (codes.length === 0) continue; // 表头
  const pageText = cells[1] ?? "";
  for (const code of codes) {
    pageTextByCode.set(code, pageText);
  }
}

function specOf(code: string): ErrorSpec | undefined {
  return isErrorCode(code) ? ERRORS[code] : undefined;
}

describe("T-60 错误码与文档一致", () => {
  test("错误码集合 = 规则总表附录（不含 INTERNAL）", () => {
    const docCodes = [...new Set(appendixCodes)].sort();
    const codeCodes = Object.keys(ERRORS).sort();
    expect(codeCodes).toEqual(docCodes);
    expect(appendixCodes).not.toContain("INTERNAL");
    expect(appendixCodes.length).toBe(docCodes.length); // 附录里没有重复
    expect(isErrorCode("INTERNAL")).toBe(false);
  });

  test("附录里的每个码在 Agent 接入第 5 节里恰好出现一次", () => {
    for (const code of appendixCodes) {
      const inAgentSection = nextByCode.has(code);
      const inPageSection = pageTextByCode.has(code);
      expect({ code, sections: [inAgentSection, inPageSection] }).toEqual({
        code,
        sections: [inAgentSection, !inAgentSection],
      });
    }
  });

  test("Agent 会收到的码：原因与下一步逐字一致，并且不标 pageOnly", () => {
    for (const [code, expectedNext] of nextByCode) {
      const spec = specOf(code);
      expect(spec).toBeDefined();
      if (spec === undefined) continue;
      expect({ code, next: spec.next }).toEqual({ code, next: expectedNext });
      expect(expectedNext.length).toBeGreaterThan(0);
      expect({ code, reason: spec.reason }).toEqual({ code, reason: reasonByCode.get(code) ?? "" });
      expect(spec.pageOnly).toBeUndefined();
    }
  });

  test("只在网页上出现的码：没有下一步，页面显示文字逐字一致", () => {
    for (const [code, display] of pageTextByCode) {
      const spec = specOf(code);
      expect(spec).toBeDefined();
      if (spec === undefined) continue;
      expect({ code, next: spec.next }).toEqual({ code, next: null });
      expect({ code, pageOnly: spec.pageOnly }).toEqual({ code, pageOnly: true });
      expect({ code, reason: spec.reason }).toEqual({ code, reason: display });
      expect(display.length).toBeGreaterThan(0);
    }
  });

  test("处理方式：ASK_* 是问人，NO_EFFECT 是自动，其余是拒绝", () => {
    for (const code of Object.keys(ERRORS)) {
      const spec = specOf(code);
      expect(spec).toBeDefined();
      if (spec === undefined) continue;
      const expectedKind: ErrorKind = code.startsWith("ASK_")
        ? "问人"
        : code === "NO_EFFECT"
          ? "自动"
          : "拒绝";
      expect({ code, kind: spec.kind }).toEqual({ code, kind: expectedKind });
    }
  });

  test("INTERNAL 不在规则总表的错误码表里，下一步文字固定（实现方案 9.6）", () => {
    expect(INTERNAL.next).toBe(
      "这是程序的问题，不是你的写法问题：把这条返回原样告诉用户，停止重试",
    );
    expect(INTERNAL.kind).toBe("拒绝");
    expect(INTERNAL.pageOnly).toBeUndefined();
    expect(isErrorCode("FORMAT_INVALID")).toBe(true);
  });

  test("每个码都有原因文字，没有空字段", () => {
    for (const code of Object.keys(ERRORS)) {
      const spec = specOf(code);
      expect(spec).toBeDefined();
      if (spec === undefined) continue;
      expect({ code, nonEmpty: spec.reason.length > 0 }).toEqual({ code, nonEmpty: true });
    }
  });
});
