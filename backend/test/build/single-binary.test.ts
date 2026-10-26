/** M12 打包（T-95）：编译单文件；setup/guide 在干净目录可用；trees 自动拉起常驻服务并经它返回。 */
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const REPO_ROOT = join(import.meta.dir, "../../..");
const IS_WINDOWS = process.platform === "win32";
// 有前端产物时走正式的打包脚本（网页内嵌）；没有时只打命令行（本地没构建前端也能跑测试）
const HAS_WEB = existsSync(join(REPO_ROOT, "frontend", "dist", "index.html"));

describe("M12 打包", () => {
  test("T-95 单文件：--compile 出二进制，setup/guide/trees 可用，网页内嵌", async () => {
    const dir = mkdtempSync(join(tmpdir(), "spring-build-"));
    const binary = join(dir, IS_WINDOWS ? "spring.exe" : "spring");
    try {
      const build = Bun.spawnSync(
        HAS_WEB
          ? [process.execPath, "scripts/build.ts", `--outfile=${binary}`]
          : [process.execPath, "build", "--compile", "backend/src/server/cli.ts", "--outfile", binary],
        { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" },
      );
      expect(build.exitCode).toBe(0);
      expect(existsSync(binary)).toBe(true);
      expect(statSync(binary).size).toBeGreaterThan(1_000_000);

      const home = join(dir, "library");
      const run = (args: string[]): { code: number; out: string } => {
        const result = Bun.spawnSync([binary, ...args], {
          cwd: dir,
          env: { ...process.env, SPRING_HOME: home },
          stdout: "pipe",
          stderr: "pipe",
        });
        return { code: result.exitCode, out: result.stdout.toString() };
      };

      // 子命令默认输出给人看的一行；--json 给原始结果
      expect(run(["setup"]).out).toContain("库已就绪");
      const setup = run(["setup", "--json"]);
      expect(setup.code).toBe(0);
      expect(JSON.parse(setup.out.trim().split("\n").pop() ?? "{}")).toMatchObject({ ok: true });

      const guide = run(["guide", "开始"]);
      expect(guide.code).toBe(0);
      expect(guide.out).toContain("开始场景");

      const trees = run(["trees", "{}"]);
      expect(trees.code).toBe(0);
      const parsed = JSON.parse(trees.out.trim().split("\n").pop() ?? "{}") as { ok: boolean };
      expect(parsed.ok).toBe(true);

      // 第二次调用复用同一个服务
      const lockFile = join(home, "service.lock");
      const { pid } = JSON.parse(readFileSync(lockFile, "utf8")) as { pid: number };
      expect(run(["trees", "{}"]).code).toBe(0);
      expect((JSON.parse(readFileSync(lockFile, "utf8")) as { pid: number }).pid).toBe(pid);
      if (HAS_WEB) {
        // 网页是内嵌在程序里的：首页带口令
        const { port, token } = JSON.parse(readFileSync(lockFile, "utf8")) as { port: number; token: string };
        const page = await (await fetch(`http://127.0.0.1:${port}/`)).text();
        expect(page).toContain(`<meta name="spring-token" content="${token}">`);
        expect(page).toContain("/assets/");
        // 动态导入的编辑器、图谱及其样式也必须内嵌；只检查首页不能发现漏包。
        const assets = join(REPO_ROOT, "frontend", "dist", "assets");
        await Promise.all(readdirSync(assets).filter((name) => /\.(js|css)$/u.test(name)).map(async (name) => {
          const response = await fetch(`http://127.0.0.1:${port}/assets/${name}`);
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toMatch(name.endsWith(".css") ? /text\/css/u : /(?:application|text)\/javascript/u);
          expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(readFileSync(join(assets, name))));
        }));
      }
      process.kill(pid);
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // Windows 上服务刚退出时库文件可能还被占着；临时目录留着无妨
      }
    }
  }, 180_000);
});
