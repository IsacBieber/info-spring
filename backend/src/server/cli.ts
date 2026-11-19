#!/usr/bin/env bun
/**
 * spring 命令（实现方案第 6 节）。
 *
 *   spring serve                 常驻服务（一般不用手动起：第一个入口会把它拉起来）
 *   spring mcp                   stdio MCP（在 Agent 的 MCP 配置里登记这一条，并设 SPRING_MODEL）
 *   spring web                   确保服务在运行，打印网页链接
 *   spring inbox [--list] [--auto] [--json]  终端交互审批高风险改动 / 撤回低风险自动生效
 *   spring guide <场景>          打印场景说明
 *   spring setup                 建库
 *   spring check | snapshot      自检 / 立刻存一个快照
 *   spring uninstall [--dry-run] [--yes] [--edit-agent] [--purge-data=<库路径>]   卸干净（库永不自动删）
 *   spring backup [路径] | export [路径]
 *   spring <操作> '<JSON>'       与 MCP 工具一一对应，输出 JSON（子命令加 --json 也输出原始 JSON）
 *
 * 打包：bun scripts/build.ts（先在 frontend 里 npm run build，网页会一起内嵌进去）
 */
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Library } from "../engine/library";
import { callService, ensureService } from "./client";
import { readSavedHome } from "./config";
import { createServiceInboxApi, createTerminalIO, runInbox } from "./inbox";
import { McpConnection, startMcpServer } from "./mcp";
import { disableSemantic, enableSemantic } from "../search/semantic";
import { startService } from "./service";
import { SCENE_TEXT, type Scene } from "./tools";
import { formatSteps, uninstallSteps } from "./uninstall";
import { defaultWebRoot } from "./web-files";

/** 库在哪：SPRING_HOME > 设置页保存的位置 > ~/info-spring。 */
export function libraryHome(env: NodeJS.ProcessEnv = process.env): string {
  return env["SPRING_HOME"] ?? readSavedHome() ?? join(homedir(), "info-spring");
}

function emit(value: unknown): void {
  console.log(JSON.stringify(value));
}

/** 子命令的人话输出：给人看的默认一行；`--json` 或出错时仍打印原始 JSON。 */
function say(ok: boolean, human: string, value: unknown, json: boolean): number {
  if (!ok || json) emit(value);
  else console.log(human);
  return ok ? 0 : 1;
}

export async function main(rawArgv: readonly string[]): Promise<number> {
  // --json 是输出方式，不是参数：拿掉再解析，否则 `spring commit '{...}' --json` 会被当成坏 JSON
  const json = rawArgv.includes("--json");
  const argv = rawArgv.filter((arg) => arg !== "--json");
  const command = argv[0] ?? "";
  const home = libraryHome();
  // 卸载不能顺手把库目录建出来（否则“删干净”当场又长出空目录）
  if (command !== "uninstall") mkdirSync(home, { recursive: true });
  switch (command) {
    case "serve": {
      const library = Library.open(join(home, "spring.db"));
      const root = defaultWebRoot();
      const service = startService(library, home, root === undefined ? {} : { webRoot: root });
      enableSemantic(library, home); // 后台加载，不等；没加载好之前只有字面检索
      const stop = (): void => {
        disableSemantic(library);
        service.stop();
        library.close();
        process.exit(0);
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      emit({ ok: true, ...service.info });
      return await new Promise<number>(() => undefined); // 一直运行
    }
    case "mcp": {
      await startMcpServer(new McpConnection((call) => callService(home, "mcp", call)));
      return 0;
    }
    case "web": {
      const info = await ensureService(home);
      const url = `http://127.0.0.1:${info.port}/`;
      return say(true, `网页已就绪：${url}`, { ok: true, url }, json);
    }
    case "inbox": {
      const terminal = createTerminalIO();
      try {
        return await runInbox(createServiceInboxApi(home), terminal.io, {
          listOnly: argv.includes("--list"),
          autoMode: argv.includes("--auto"),
          json,
        });
      } finally {
        terminal.close();
      }
    }
    case "guide": {
      const scene = (argv[1] ?? "开始") as Scene;
      const text = SCENE_TEXT[scene] ?? "";
      return say(true, text, { ok: true, scene, text }, json);
    }
    case "setup": {
      const library = Library.open(join(home, "spring.db"));
      const events = library.eventCount();
      library.close();
      return say(true, `库已就绪：${home}（已有 ${events} 条事件）`, { ok: true, home, events }, json);
    }
    case "uninstall": {
      // 卸干净：停服务、删程序配置、删标记段与 MCP 注册；库永不自动删
      const steps = uninstallSteps({
        home,
        dryRun: argv.includes("--dry-run"),
        yes: argv.includes("--yes"),
        editAgent: argv.includes("--edit-agent"),
        purgeDataPath: argv.find((arg) => arg.startsWith("--purge-data="))?.slice("--purge-data=".length),
      });
      const removed = steps.filter((step) => step.done).length;
      return say(true, formatSteps(steps), { ok: true, removed, steps }, json);
    }
    case "backup":
    case "export": {
      // 备份不给位置时由服务定：库旁边 backups/，文件名带时间（备份不能覆盖已有的文件）
      const path = argv[1] ?? (command === "export" ? join(home, "export.json") : undefined);
      const result = await callService(home, "cli", { op: command, input: path === undefined ? {} : { path } });
      const written = (result.result as { path?: string } | undefined)?.path ?? path ?? "";
      return say(result.ok, `${command === "backup" ? "已备份到" : "已导出到"}：${written}`, result, json);
    }
    case "": {
      emit({ ok: false, errors: [{ code: "FORMAT_INVALID", at: "argv", reason: "缺少操作名", next: "spring guide 开始" }] });
      return 1;
    }
    default: {
      let input: Record<string, unknown> = {};
      try {
        input = JSON.parse(argv.slice(1).join(" ") || "{}") as Record<string, unknown>;
      } catch {
        emit({ ok: false, errors: [{ code: "FORMAT_INVALID", at: "argv", reason: "参数不是 JSON", next: null }] });
        return 1;
      }
      const result = await callService(home, "cli", { op: command, input });
      emit(result);
      return result.ok ? 0 : 1;
    }
  }
}

/** 作为程序运行（直接跑这个文件，或打包入口调用）。 */
export async function run(argv: readonly string[]): Promise<void> {
  const code = await main(argv);
  // mcp 会一直读 stdin，不在这里退；其余命令输出完就退（不等 HTTP 长连接自己断开）
  if (argv[0] !== "mcp") process.exit(code);
}

if (import.meta.main) await run(process.argv.slice(2));
