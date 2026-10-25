/**
 * D 组：连带规则（规则总表 D 组，变化矩阵的“并”和“问”）。
 * D1 是“并”：取代时同一次写明子节点去向，否则拒绝。D3–D6 是“问”：只针对 Agent 的写入，
 * 你自己的写入（评审里的修改后接受、矛盾项选择）不问你。D7（回答对不对得上）由运行器统一处理。
 */
import type { RecordState } from "../engine/state";
import type { CheckContext } from "./context";
import type { Finding, Rule } from "./registry";

function userEditedAny(record: RecordState): boolean {
  for (const author of record.authors.values()) if (author === "user") return true;
  return false;
}

/** 你确认过的记录（规则总表 2.3）：标了你的决定；或任何一处最后由你改过；或当前内容版本是你在评审中接受的。 */
function confirmedByUser(record: RecordState | undefined): boolean {
  return record !== undefined && (record.marked || userEditedAny(record) || record.contentVia !== null);
}

function agentOnly(check: (ctx: CheckContext) => Finding[]): (ctx: CheckContext) => Finding[] {
  return (ctx) => (ctx.options.actor === "user" ? [] : check(ctx));
}

/** D1（并 ①）：取代一条记录，要写明它每个子节点的去向，且与实际子节点集合一致。 */
const D1: Rule = {
  id: "D1",
  group: "D",
  check(ctx) {
    return ctx.ops.flatMap((op, index): Finding[] => {
      if (op.op !== "supersede") return [];
      const actual = ctx.existingChildren(op.oldId);
      const planned = op.children.map((child) => child.child_id).sort();
      if (actual.length === planned.length && actual.every((id, position) => id === planned[position])) return [];
      return [{ kind: "error", code: "SUPERSEDE_CHILDREN_UNRESOLVED", at: `ops[${index}]`, extras: { missing: actual.filter((id) => !planned.includes(id)) } }];
    });
  },
};

/** D3（问 ⓐ）：Agent 修订或取代一条你亲手改过的记录；或更新根的现状时覆盖你写的目标或进展。 */
const D3: Rule = {
  id: "D3",
  group: "D",
  check: agentOnly((ctx) =>
    ctx.ops.flatMap((op, index): Finding[] => {
      const at = `ops[${index}]`;
      if (op.op === "revise" || op.op === "supersede") {
        const record = ctx.record(op.op === "revise" ? op.recordId : op.oldId);
        if (record === undefined || !userEditedAny(record)) return [];
        const ask = op.op === "revise" ? `要用 Agent 的写法覆盖你亲手改过的《${record.title}》吗？（${at}）` : `要用新记录取代你亲手改过的《${record.title}》吗？（${at}）`;
        return [{ kind: "question", code: "ASK_USER_EDITED", ask, opIndex: index }];
      }
      if (op.op === "update_root_state") {
        const record = ctx.record(op.recordId);
        if (record === undefined || (record.authors.get("goal") !== "user" && record.authors.get("progress") !== "user")) return [];
        return [{ kind: "question", code: "ASK_USER_EDITED", ask: `要覆盖你给《${record.title}》写的目标或进展吗？（${at}）`, opIndex: index }];
      }
      return [];
    }),
  ),
};

/** D4（问 ⓑ）：Agent 修订、取代你的决定，或取消决定标记。 */
const D4: Rule = {
  id: "D4",
  group: "D",
  check: agentOnly((ctx) =>
    ctx.ops.flatMap((op, index): Finding[] => {
      const at = `ops[${index}]`;
      const targetId = op.op === "revise" ? op.recordId : op.op === "supersede" ? op.oldId : op.op === "mark_decision" && !op.marked ? op.recordId : null;
      if (targetId === null) return [];
      const record = ctx.record(targetId);
      if (record?.marked !== true) return [];
      const verb = op.op === "revise" ? "修订" : op.op === "supersede" ? "取代" : "取消";
      return [{ kind: "question", code: "ASK_USER_DECISION", ask: `要${verb}你的决定《${record.title}》吗？（${at}）`, opIndex: index }];
    }),
  ),
};

/** D5（问 ⓒ）：要加的矛盾关系，两端都是你确认过的记录。 */
const D5: Rule = {
  id: "D5",
  group: "D",
  check: agentOnly((ctx) =>
    ctx.ops.flatMap((op, index): Finding[] => {
      if (op.op !== "relate" || op.type !== "矛盾") return [];
      const from = ctx.record(op.from);
      const to = ctx.record(op.to);
      if (!confirmedByUser(from) || !confirmedByUser(to)) return [];
      return [{ kind: "question", code: "ASK_CONFIRMED_CONFLICT", ask: `要把两条你确认过的记录《${from?.title ?? ""}》和《${to?.title ?? ""}》标成矛盾吗？（ops[${index}]）`, opIndex: index }];
    }),
  ),
};

/** D6（问 ⓓ）：树的增减——新开树或游离、把根移到别处下面、把记录移成没有父节点。 */
const D6: Rule = {
  id: "D6",
  group: "D",
  check: agentOnly((ctx) =>
    ctx.ops.flatMap((op, index): Finding[] => {
      const at = `ops[${index}]`;
      if (op.op === "create" && op.parentId === null) {
        return [{ kind: "question", code: "ASK_TREE_CHANGE", ask: op.rootState === null ? `要让《${op.title}》游离（不挂在任何树下）吗？（${at}）` : `要新开一棵树《${op.title}》吗？（${at}）`, opIndex: index }];
      }
      if (op.op !== "move") return [];
      const record = ctx.record(op.recordId);
      if (op.newParentId === null) return [{ kind: "question", code: "ASK_TREE_CHANGE", ask: `要把《${record?.title ?? op.recordId}》移成没有父节点吗？（${at}）`, opIndex: index }];
      const isRoot = record !== undefined && record.parent === null && (record.goal !== null || record.progress !== null);
      return isRoot ? [{ kind: "question", code: "ASK_TREE_CHANGE", ask: `要把一棵树的根《${record.title}》移到别的记录下面吗？（${at}）`, opIndex: index }] : [];
    }),
  ),
};

export const D_RULES: readonly Rule[] = [D1, D3, D4, D5, D6];
