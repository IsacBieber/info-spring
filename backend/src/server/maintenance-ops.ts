/** 维护操作：只给命令行和网页（你在终端或设置页里做），不进 MCP 工具。 */
import type { OpHandler } from "./dispatch";
import { backup, exportAll, fitCandidateWeights, verify } from "../ops/maintenance";

export const maintenanceOps: Readonly<Record<string, OpHandler>> = {
  check: (ctx) => verify(ctx.library),
  backup: (ctx, input) => {
    const destination = String(input["path"] ?? "");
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
