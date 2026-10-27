/**
 * S3 依据的局部更新（事件与派生值 4.2；代码改进方案 3.4）。
 *
 * 受影响区 R = 状态变了的记录 + 它们在依据树里的全部后代（这些记录的依据都经过变化点）。
 * 先把 R 当作“未知”，从入口重建：R 里的起点；R 里有一条来自 R 外、有依据且可用的来源的支持边的记录。
 * 再沿“来源可用”的支持边往外搜：搜到 R 里的未知记录，或 R 外原本没有依据的记录，就给依据并继续。
 * “有没有依据”与从全部起点做一次全局搜索的结果相同；依据父节点只是维护用的指针。
 */
import { isStart, isUsable, type LibraryState } from "./state";

function setEvidence(state: LibraryState, recordId: string, has: boolean, parent: string | null): void {
  const record = state.records.get(recordId);
  if (record === undefined) return;
  if (record.evidenceParent !== null) state.evidenceChildren.delete(record.evidenceParent, recordId);
  record.evidence = has;
  record.evidenceParent = has ? parent : null;
  if (has && parent !== null) state.evidenceChildren.add(parent, recordId);
}

export function updateEvidence(state: LibraryState, changed: Iterable<string>): void {
  const stack = [...changed];
  if (stack.length === 1) {
    const record = state.records.get(stack[0] ?? "");
    // 单个未获依据的叶子，既不是起点，也没有可用的依据入口：旧算法只会再次写入 false/null。
    // 只省略这个确实不改状态的分支；已有依据的记录仍重建，保留原来的父指针选择和更新顺序。
    if (record?.evidence === false && record.evidenceParent === null && !isStart(record) && state.evidenceChildren.get(record.id).size === 0) {
      let hasEntry = false;
      for (const relationId of state.supportIn.get(record.id)) {
        const from = state.relations.get(relationId)?.from;
        const source = from === undefined ? undefined : state.records.get(from);
        if (source?.evidence === true && isUsable(source)) { hasEntry = true; break; }
      }
      if (!hasEntry) return;
    }
  }
  const affected = new Set<string>();
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || affected.has(id) || !state.records.has(id)) continue;
    affected.add(id);
    for (const child of state.evidenceChildren.get(id)) stack.push(child);
  }
  if (affected.size === 0) return;

  const found = new Map<string, string | null>();
  const queue: string[] = [];
  for (const id of [...affected].sort()) {
    const record = state.records.get(id);
    if (record === undefined) continue;
    if (isStart(record)) {
      found.set(id, null);
      queue.push(id);
      continue;
    }
    for (const relationId of [...state.supportIn.get(id)].sort()) {
      const from = state.relations.get(relationId)?.from;
      if (from === undefined || affected.has(from)) continue;
      const source = state.records.get(from);
      if (source?.evidence === true && isUsable(source)) {
        found.set(id, from);
        queue.push(id);
        break;
      }
    }
  }
  for (let cursor = 0; cursor < queue.length; cursor += 1) {
    const sourceId = queue[cursor];
    if (sourceId === undefined || !isUsable(state.records.get(sourceId))) continue;
    for (const relationId of [...state.supportOut.get(sourceId)].sort()) {
      const target = state.relations.get(relationId)?.to;
      if (target === undefined || found.has(target)) continue;
      if (!affected.has(target) && state.records.get(target)?.evidence === true) continue;
      found.set(target, sourceId);
      queue.push(target);
    }
  }
  for (const id of new Set([...affected, ...found.keys()])) {
    setEvidence(state, id, found.has(id), found.get(id) ?? null);
  }
}
