# Info Spring 重新设计

**这是在做什么：** Info Spring 的重构工作区。前端、后端、设计文档和原型都在这里。

**关键结论：**

- 你决定存什么，Agent 记录；新窗口沿有效记录读全文接上；复核在空闲时自动跑，你在评审页接受或拒绝。
- 只有一种节点：记录。Agent 只能追加事件，当前状态全部由程序从事件算出。
- 网页四个分区：首页、笔记、资料、评审，外加设置。

## 安装到 Agent

把 [docs/安装提示词.md](docs/安装提示词.md) 里方框中的整段话贴进任意 Agent 的对话框，它会拉代码、编译、建库、登记 MCP。每个要接入的 Agent 贴一次。

## 目录

| 位置 | 内容 |
|---|---|
| `docs/design/` | 设计文档，从需求文档读起 |
| `docs/sources/` | 7 个 GPT 研究包的原文、验证脚本和结果（理论来源） |
| `docs/2026-10-26-交接：前端完成与后端起点.md` | 新窗口从这里开始 |
| `prototype/index.html` | 单文件界面原型（第 3 版），只用于验证设计 |
| `frontend/` | 正式前端：React + TypeScript + Vite + shadcn/ui |
| `backend/` | 正式后端（按实现方案逐个里程碑实现，从 M0 起） |
| `shared/` | 前后端共用：结构定义、文字处理、版面常数 |

## 网页

装好以后运行 `spring web`，它会打印网页地址（只在本机能打开）。网页已经内嵌在 `spring` 程序里：首页、资料、笔记、评审都读写同一个库，Agent 写入后页面自动刷新。

开发前端（需要 Node.js 22 或更新版本）：先让服务跑起来（`spring web`），从 `~/info-spring/service.lock` 里看端口和口令，然后

```text
cd frontend
npm install
SPRING_PORT=<端口> VITE_SPRING_TOKEN=<口令> npm run dev
```

打开 http://localhost:5173 ，`/api` 会转给本机服务。打包（网页一起内嵌）：先 `npm run build`，再在仓库根目录 `bun run build`。

## 后端开发

需要 Bun 1.4.4（版本写死在 `.bun-version` 和 `package.json` 的 `engines` 里）。

```text
bun install
bun test
bun run typecheck
```

当前进度：**M0–M14 和后端重写已完成；前端接入后端与 T-99 人工实地测试仍待完成**。后端当前代码与验收记录见 [WORKLOG.md](WORKLOG.md)。下面是历史里程碑：

- M0：仓库骨架、`shared/layout.json`、全部错误码（T-60）
- M1：`shared/text.ts` 文字处理（计数与字宽、切句、规范化、引文查找、机械抽取、指纹；T-01–T-06）
- M2：存储层（建表与只追加触发器、写入事务、基础投影 P1–P9、全量重放、多重集合摘要；T-10–T-13、T-20 的 P 部分）
- M3：状态类 S1–S6、变化矩阵 66 格、依据树；增量 = 参考实现 = 批量重放（T-20–T-24）
- M4：提交流水线（zod 结构校验、B/C/D 组检查、问人与重交、读集、调用记录、幂等；T-30–T-35）
- M5：读操作（trees/path/read/search/prepare/note/queue）、二元组搜索索引、候选位置（初值权重；T-40、T-41）
- M6：复核流程（start/next/go/submit/status/finish）、分块、判断验收、改动的提交；T-50–T-53
- M7：评审队列（状态/分组/依赖）、决定（接受/拒绝/修改后接受/整组接受/二选一）、回滚与时间线；T-54–T-58
- M8：笔记与文件夹（8 种事件、块转纯文字、回收站与恢复、保存冲突、进搜索索引；T-45）
- M9：常驻服务（lock/单写者/内部 HTTP）、CLI/MCP/网页共用一个 dispatch、15 个 MCP 工具与场景说明；T-70–T-74
- M10：网页接口（shared/schema/api.ts 契约）、SSE 增量推送、只监听 127.0.0.1、网页不能改记录；T-80–T-82
- M11：自检检查点（T-12/T-13）、备份/导出、设置、候选权重拟合（T-42）、读写集精确回滚闭包（T-57）
- M12：`spring` 命令入口（setup/serve/web/mcp/guide/check/backup/export/<操作>）、单文件编译（T-95）、
  `bun run build`、GitHub Release 工作流

当前后端按[代码改进方案](docs/design/2026-10-26-代码改进方案.md)组织：`engine/` 管内存状态与唯一写入口，`persist/` 管 SQLite 账本与快照，`rules/` 管检查，`ops/` 管操作，`server/` 管常驻服务、CLI 与 MCP。批量重放逐条读取事件，结束后一次构建文字索引。

```text
bun run build
dist/spring setup
dist/spring trees "{}"
```

Windows 上可执行文件是 `dist/spring.exe`。首次调用自动拉起常驻服务；库目录可用 `SPRING_HOME` 指定，Agent 写入前需配置 `SPRING_MODEL`。

## 设计文档阅读顺序

1. [需求与理论对照](docs/design/2026-10-25-重新设计需求与理论对照.md)
2. [职责分配表](docs/design/2026-10-25-职责分配表.md)
3. [信息分类与变化矩阵](docs/design/2026-10-25-信息分类与变化矩阵.md)
4. [前端页面说明](docs/design/2026-10-25-前端页面说明.md)
5. [理论脉络与需求支撑](docs/design/2026-10-26-理论脉络与需求支撑.md)

旧版产品代码在 `D:\EGG\info-spring`（0.1.11），只作对照，不作设计起点。

## 后端实现从哪里开始

1. [实现方案](docs/design/2026-10-26-实现方案.md)：技术栈、代码结构、数据存储、提交流水线、里程碑（M0–M13）。第 1 节写明每一块该读哪份规格、冲突时谁优先。
2. [测试方案](docs/design/2026-10-26-测试方案.md)：测什么、怎么构造数据、拿什么当裁判、通过标准。
3. [交接：前端完成与后端起点](docs/2026-10-26-交接：前端完成与后端起点.md)：当前状态、关键决定、协作偏好。

规格之间对不上时，按实现方案第 1 节停下来问用户，不要自己挑一种实现。

## 远程仓库与协作

- 正式远程在 GitHub：<https://github.com/IsacBieber/info-spring-rewrite>（私有）。**后端重写与性能优化在 `m14-hardening` 分支**，拉取时指定该分支；不要两边同时改。
- 默认分支 `main`。每个里程碑一个分支、一个 PR（实现方案第 9 节）；PR 说明里列规则编号和测试编号，模板见 `.github/pull_request_template.md`。
- 服务器首次 clone 私有仓库需要读权限：配一把 SSH 部署密钥，或用带 `repo` 权限的访问令牌。


