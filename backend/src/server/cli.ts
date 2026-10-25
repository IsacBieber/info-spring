#!/usr/bin/env bun
/**
 * spring 命令（实现方案第 6 节）。
 *
 *   spring serve                 常驻服务（一般不用手动起：第一个入口会把它拉起来）
 *   spring mcp                   stdio MCP（在 Agent 的 MCP 配置里登记这一条，并设 SPRING_MODEL）
 *   spring web                   确保服务在运行，打印网页链接
 *   spring guide <场景>          打印场景说明
 *   spring setup                 建库
 *   spring check | snapshot      自检 / 立刻存一个快照
 *   spring backup [路径] | export [路径]
 *   spring <操作> '<JSON>'       与 MCP 工具一一对应，输出 JSON
 *
 * 打包：bun build --compile backend/src/server/cli.ts --outfile dist/spring
 */
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { Library } from "../engine/library";
import { callService, ensureService } from "./client";
import { McpConnection, startMcpServer } from "./mcp";
import { startService } from "./service";
import { SCENE_TEXT, type Scene } from "./tools";

export function libraryHome(env: NodeJS.ProcessEnv = process.env): string {
  return env["SPRING_HOME"] ?? join(homedir(), "info-spring");
}

function emit(value: unknown): void {
  console.log(JSON.stringify(value));
}

function webRoot(): string | undefined {
  const candidates = [process.env["SPRING_WEB_ROOT"], join(import.meta.dir, "../../../frontend/dist")];
  return candidates.find((path): path is string => path !== undefined && existsSync(join(path, "index.html")));
}

export async function main(argv: readonly string[]): Promise<number> {
  const command = argv[0] ?? "";
  const home = libraryHome();
  mkdirSync(home, { recursive: true });
  switch (command) {
    case "serve": {
      const library = Library.open(join(home, "spring.db"));
      const root = webRoot();
      const service = startService(library, home, root === undefined ? {} : { webRoot: root });
      const stop = (): void => {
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
      emit({ ok: true, url: `http://127.0.0.1:${info.port}`, token: info.token });
      return 0;
    }
    case "guide": {
      const scene = (argv[1] ?? "开始") as Scene;
      emit({ ok: true, scene, text: SCENE_TEXT[scene] ?? "" });
      return 0;
    }
    case "setup": {
      const library = Library.open(join(home, "spring.db"));
      emit({ ok: true, home, events: library.eventCount() });
      library.close();
      return 0;
    }
    case "backup":
    case "export": {
      const path = argv[1] ?? join(home, command === "backup" ? "backup.db" : "export.json");
      const result = await callService(home, "cli", { op: command, input: { path } });
      emit(result);
      return result.ok ? 0 : 1;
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

if (import.meta.main) {
  const code = await main(process.argv.slice(2));
  // mcp 会一直读 stdin，不在这里退；其余命令输出完就退（不等 HTTP 长连接自己断开）
  if (process.argv[2] !== "mcp") process.exit(code);
}
