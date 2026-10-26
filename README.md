# Info Spring

一个只属于你自己的知识库：你决定记什么，Agent 帮你记；换个会话接着干，它自己就能接上。

## 它解决什么

- 和 Agent 干活，结论散在几十个对话框里，回头找不到、接不上。
- Info Spring 把结论、决定、依据存成一份可追溯的账本：什么时候记的、依据是什么、后来有没有被推翻，都查得到。
- 换个会话，Agent 先读库就能接回上次的状态，不用你复述。
- 顺带能写笔记、随手查，都在同一个库里。

## 用起来

装一次，之后网页、命令行、Agent 读写的都是同一个库。

1. 把 [docs/安装提示词.md](docs/安装提示词.md) 里方框中的整段话贴给任意 Agent（Claude Code、Cursor、Codex 都行），它会自己编译、建库、登记 MCP。
2. 之后照常干活：让它“记下来”，或者它觉得重要会主动记。
3. 想看的时候运行 `spring web`，它打印一个只能在你这台机器上打开的网页地址。

```text
spring setup     # 新建一个库（默认 ~/info-spring）
spring web       # 打开网页：首页、笔记、资料、评审
spring backup    # 把整个库备份一份
```

## 数据在哪

库就是你机器上的一个目录，里面是只追加的事件账本。没有云端、没有向量库、断网也能用；备份就是复制这个目录，换台机器拷过去就能接着用。

## 想改它

TypeScript + Bun，网页一起打成单个可执行文件。`bun install`、`bun run build`、`bun test` 三个命令足够上手。

## 旧版

Python 版（v0.1.11）归档在 [info-spring-legacy](https://github.com/IsacBieber/info-spring-legacy)。
