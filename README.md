# Info Spring 重新设计

**这是在做什么：** Info Spring 的重构工作区。前端、后端、设计文档和原型都在这里。

**关键结论：**

- 你决定存什么，Agent 记录；新窗口沿有效记录读全文接上；复核在空闲时自动跑，你在评审页接受或拒绝。
- 只有一种节点：记录。Agent 只能追加事件，当前状态全部由程序从事件算出。
- 网页四个分区：首页、笔记、资料、评审，外加设置。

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

## 运行前端

需要 Node.js 22 或更新版本。

```text
cd frontend
npm install
npm run dev
```

打开 http://localhost:5173 。目前使用 `src/data/sample.ts` 里的示例数据，尚未连接后端。

## 后端开发

需要 Bun 1.4.4（版本写死在 `.bun-version` 和 `package.json` 的 `engines` 里）。

```text
bun install
bun test
bun run typecheck
```

当前进度：**M0、M1 已完成**。

- M0：仓库骨架、`shared/layout.json`、全部错误码（T-60）
- M1：`shared/text.ts` 文字处理（计数与字宽、切句、规范化、引文查找、机械抽取、指纹；T-01–T-06）

之后按实现方案第 8 节（M0–M13）逐个里程碑做，每个里程碑在单独分支上提交。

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

- 正式副本在 GitHub：<https://github.com/IsacBieber/info-spring-rewrite>（私有）。**以远程为准**；Windows 本地这份只用于查看和预览，要用先 `git pull`，不要两边同时改。
- 默认分支 `main`。每个里程碑一个分支、一个 PR（实现方案第 9 节）；PR 说明里列规则编号和测试编号，模板见 `.github/pull_request_template.md`。
- 服务器首次 clone 私有仓库需要读权限：配一把 SSH 部署密钥，或用带 `repo` 权限的访问令牌。

