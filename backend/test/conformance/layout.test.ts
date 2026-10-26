/**
 * J6 版面常数：前后端读同一份 shared/layout.json，长度上限由它算出来
 * （规则总表 3.1、3.3）。
 *
 * 这里把文档里的现值与 layout.json 算出的值对照：改了字号或栏宽，
 * 3.1 的上限必须跟着变，文档和代码不能各说各的。
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT, firstInt, readDesignDoc, rowStartingWith, tableRows } from "../support/design-docs";

const RULES_DOC = "2026-10-26-程序规则总表.md";

interface Layout {
  readonly readerWidthPx: number;
  readonly titleFontSizePx: number;
  readonly bodyFontSizePx: number;
  readonly keyPointsPerRecordMax: number;
  readonly tooWideChildThreshold: number;
  readonly receiptRelatedRecords: number;
}

const layout = JSON.parse(
  readFileSync(join(REPO_ROOT, "shared", "layout.json"), "utf8"),
) as Layout;

const rulesDoc = readDesignDoc(RULES_DOC);

describe("J6 版面常数与规则总表 3.1 一致", () => {
  test("三个版面尺寸 = layout.json", () => {
    const rows = tableRows(rulesDoc, "### 3.1 版面推出的长度", "### 3.2 随内容变化的数量");
    const width = firstInt(rowStartingWith(rows, "阅读区宽度")[1] ?? "");
    const titleFont = firstInt(rowStartingWith(rows, "记录大标题字号")[1] ?? "");
    const bodyFont = firstInt(rowStartingWith(rows, "正文字号")[1] ?? "");
    expect(layout.readerWidthPx).toBe(width);
    expect(layout.titleFontSizePx).toBe(titleFont);
    expect(layout.bodyFontSizePx).toBe(bodyFont);
  });

  test("三个长度上限 = 按 layout.json 算出来的值（⌊W ÷ 字号⌋ 与两行）", () => {
    const rows = tableRows(rulesDoc, "### 3.1 版面推出的长度", "### 3.2 随内容变化的数量");
    const titleLimit = firstInt(rowStartingWith(rows, "标题")[2] ?? "");
    const purposeLimit = firstInt(rowStartingWith(rows, "这是在做什么")[2] ?? "");
    const keyPointLimit = firstInt(rowStartingWith(rows, "每条关键结论")[2] ?? "");

    const title = Math.floor(layout.readerWidthPx / layout.titleFontSizePx);
    const purpose = Math.floor(layout.readerWidthPx / layout.bodyFontSizePx);
    const keyPoints = 2 * purpose;

    expect(title).toBe(titleLimit);
    expect(purpose).toBe(purposeLimit);
    expect(keyPoints).toBe(keyPointLimit);
  });

  test("三个偏好常数 = layout.json", () => {
    const rows = tableRows(rulesDoc, "### 3.3 剩下的 3 个常数", "## A. 存储不变量（任何时候都成立）");
    const keyPointsMax = firstInt(rowStartingWith(rows, "关键结论最多几条")[1] ?? "");
    const tooWide = firstInt(rowStartingWith(rows, "过宽阈值")[1] ?? "");
    const related = firstInt(rowStartingWith(rows, "回执附几条相关结论")[1] ?? "");
    expect(layout.keyPointsPerRecordMax).toBe(keyPointsMax);
    expect(layout.tooWideChildThreshold).toBe(tooWide);
    expect(layout.receiptRelatedRecords).toBe(related);
  });
});
