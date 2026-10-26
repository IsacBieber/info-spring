/**
 * 读设计文档、解析其中表格的小工具（只给 backend/test 用）。
 *
 * 为什么测试要直接读 docs/design：规则总表 J5/J7、T-60 要求代码里的文字与
 * 文档逐字一致，直接解析 Markdown 是唯一不靠手抄的核对方式。
 */
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

/** 仓库根目录（本文件在 backend/test/conformance/ 下）。 */
export const REPO_ROOT: string = resolve(import.meta.dir, "../../..");

/** 读 docs/design 下的一份设计文档。 */
export function readDesignDoc(filename: string): string {
  return readFileSync(join(REPO_ROOT, "docs", "design", filename), "utf8");
}

/**
 * 取某小节（含标题行之后）里的表格行。
 * - startHeading 必须存在；
 * - stopHeading 存在时截到它之前，传 null 则读到文末。
 * 返回每一行的单元格数组（已去首尾空白、去掉表头分隔行）。
 */
export function tableRows(
  markdown: string,
  startHeading: string,
  stopHeading: string | null,
): string[][] {
  const start = markdown.indexOf(startHeading);
  if (start < 0) {
    throw new Error(`文档里找不到小节：${startHeading}`);
  }
  let body = markdown.slice(start + startHeading.length);
  if (stopHeading !== null) {
    const stop = body.indexOf(stopHeading);
    if (stop < 0) {
      throw new Error(`文档里找不到小节：${stopHeading}`);
    }
    body = body.slice(0, stop);
  }

  const rows: string[][] = [];
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = splitRow(trimmed);
    if (cells.length === 0) continue;
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue; // 表头分隔行
    rows.push(cells);
  }
  return rows;
}

function splitRow(line: string): string[] {
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|")) body = body.slice(0, -1);
  return body.split("|").map((cell) => cell.trim());
}

/** 取一个单元格里所有反引号包起来的名字（错误码、字段名等）。 */
export function backtickedNames(cell: string): string[] {
  const names: string[] = [];
  for (const match of cell.matchAll(/`([A-Za-z][A-Za-z0-9_$]*)`/g)) {
    const name = match[1];
    if (name !== undefined) names.push(name);
  }
  return names;
}

/** 取单元格里第一个整数。 */
export function firstInt(cell: string): number {
  const match = /(\d+)/.exec(cell);
  const digits = match?.[1];
  if (digits === undefined) {
    throw new Error(`单元格里没有数字：${cell}`);
  }
  return Number(digits);
}

/** 按第一列开头的文字找一行；找不到就报错（测试直接失败，不悄悄跳过）。 */
export function rowStartingWith(rows: string[][], prefix: string): string[] {
  const row = rows.find((cells) => (cells[0] ?? "").startsWith(prefix));
  if (row === undefined) {
    throw new Error(`表格里找不到以“${prefix}”开头的行`);
  }
  return row;
}
