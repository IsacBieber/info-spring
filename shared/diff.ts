/**
 * 逐字差异（Myers 算法，按 Unicode 字符）。实现方案第 2 节：自己实现，不加依赖；
 * 程序的保真比对（G3b）和页面的“展开对照”用同一份结果。
 */

export type DiffPart =
  | { readonly kind: "same"; readonly text: string }
  | { readonly kind: "add"; readonly text: string }
  | { readonly kind: "del"; readonly text: string };

/** 把 before 改成 after 的最短编辑序列（O((N+M)·D)）。相邻同类片段合并。 */
export function diffChars(before: string, after: string): DiffPart[] {
  const a = Array.from(before);
  const b = Array.from(after);
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const offset = max;
  const v = new Array<number>(2 * max + 2).fill(0);
  const trace: number[][] = [];
  let found = false;
  for (let d = 0; d <= max && !found; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x: number;
      if (k === -d || (k !== d && (v[offset + k - 1] ?? 0) < (v[offset + k + 1] ?? 0))) {
        x = v[offset + k + 1] ?? 0;
      } else {
        x = (v[offset + k - 1] ?? 0) + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = true;
        break;
      }
    }
  }
  // 回溯
  const parts: DiffPart[] = [];
  let x = n;
  let y = m;
  for (let d = trace.length - 1; d >= 0; d -= 1) {
    const snapshot = trace[d] ?? [];
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && (snapshot[offset + k - 1] ?? 0) < (snapshot[offset + k + 1] ?? 0))) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = snapshot[offset + prevK] ?? 0;
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      parts.push({ kind: "same", text: a[x - 1] ?? "" });
      x -= 1;
      y -= 1;
    }
    if (d > 0) {
      if (x === prevX) parts.push({ kind: "add", text: b[y - 1] ?? "" });
      else parts.push({ kind: "del", text: a[x - 1] ?? "" });
    }
    x = prevX;
    y = prevY;
  }
  parts.reverse();
  return merge(parts);
}

function merge(parts: readonly DiffPart[]): DiffPart[] {
  const merged: DiffPart[] = [];
  for (const part of parts) {
    if (part.text.length === 0) continue;
    const last = merged[merged.length - 1];
    if (last !== undefined && last.kind === part.kind) {
      merged[merged.length - 1] = { kind: part.kind, text: last.text + part.text } as DiffPart;
    } else {
      merged.push(part);
    }
  }
  return merged;
}

/** 由差异还原出旧文字和新文字（测试用：diff 必须能还原两边）。 */
export function applyDiff(parts: readonly DiffPart[]): { before: string; after: string } {
  let before = "";
  let after = "";
  for (const part of parts) {
    if (part.kind !== "add") before += part.text;
    if (part.kind !== "del") after += part.text;
  }
  return { before, after };
}
