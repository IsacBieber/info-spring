/** 维护操作：只给命令行和网页（你在终端或设置页里做），不进 MCP 工具。 */
import { dirname, join } from "node:path";
import type { OpContext } from "../ops/context";
import type { OpHandler } from "./dispatch";
import { backup, exportAll, fitCandidateWeights, verify } from "../ops/maintenance";

/** 没给位置时（设置页的“立即备份”）：库旁边的 backups/，文件名带时间，不会覆盖上一份。 */
function defaultBackupPath(ctx: OpContext): string {
  return join(dirname(ctx.library.db.filename), "backups", `spring-${ctx.at.replace(/[:.]/g, "-")}.db`);
}

export const maintenanceOps: Readonly<Record<string, OpHandler>> = {
  check: (ctx) => verify(ctx.library),
  backup: (ctx, input) => {
    const destination = typeof input["path"] === "string" && input["path"] !== "" ? input["path"] : defaultBackupPath(ctx);
    backup(ctx.library, destination);
    return { ok: true, path: destination };
  },
  export: (ctx, input) => {
    const destination = String(input["path"] ?? "");
    exportAll(ctx.library, destination, ctx.at);
    return { ok: true, path: destination };
  },
  fit_weights: (ctx) => fitCandidateWeights(ctx.library),
  snapshot: (ctx) => {
    ctx.library.snapshot();
    return { ok: true, seq: ctx.library.state.seq };
  },
};
