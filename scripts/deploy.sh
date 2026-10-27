#!/usr/bin/env bash
# 从 main 构建、安装、重启并冒烟验证。出任何问题都会停下，不会留下半成品。
# 用法：bash scripts/deploy.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
BIN_HOME="${SPRING_BIN_HOME:-$HOME/info-spring-app/bin}"
LIB_HOME="${SPRING_HOME:-$HOME/info-spring}"
SPRING_CLI="$BIN_HOME/spring"
export SPRING_MODEL="${SPRING_MODEL:-qwen3.8-flash-next}"

say() { printf '\n== %s\n' "$1"; }

say "检查分支与工作区"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
if [ "$BRANCH" != "main" ]; then
  echo "✗ 只能从 main 部署，当前是 $BRANCH。切到 main 再试。" >&2
  exit 1
fi
if [ -n "$(git status --porcelain)" ]; then
  echo "✗ 工作区有未提交的改动，先提交再部署。" >&2
  git status --short | head -10 >&2
  exit 1
fi
echo "  main @ $(git rev-parse --short HEAD)"

say "安装依赖"
# 按意思检索的编码子进程（CPU 推理）不打进单文件，程序运行时用这个仓库的代码和 node_modules 启动它
bun install --frozen-lockfile

say "构建前端"
(cd frontend && npm run build)

say "打包单文件"
bun run build

say "安装二进制"
cp dist/spring /tmp/spring.deploy.$$
chmod +x /tmp/spring.deploy.$$
LOCK="$LIB_HOME/service.lock"
if [ -f "$LOCK" ]; then
  PID="$(python3 -c "import json;print(json.load(open('$LOCK'))['pid'])" 2>/dev/null || true)"
  if [ -n "${PID:-}" ]; then
    echo "  停旧服务 pid=$PID"
    kill "$PID" 2>/dev/null || true
    for _ in 1 2 3 4 5; do sleep 1; kill -0 "$PID" 2>/dev/null || break; done
  fi
fi
mv -f /tmp/spring.deploy.$$ "$SPRING_CLI"
echo "  $SPRING_CLI ← dist/spring"

say "启动服务"
SPRING_HOME="$LIB_HOME" "$SPRING_CLI" web
sleep 2
URL="$(SPRING_HOME="$LIB_HOME" "$SPRING_CLI" web 2>/dev/null | grep -o 'http://[0-9.]*:[0-9]*' | head -1 || true)"
if [ -z "$URL" ]; then
  echo "✗ 服务没起来，没拿到地址" >&2
  exit 1
fi

say "冒烟检查 $URL"
fail=0
for path in "/" "/api/settings" "/api/library" "/api/fs/dirs?path=~" "/api/trees"; do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$URL$path" || echo 000)"
  printf '  %-26s %s\n' "$path" "$code"
  [ "$code" = "200" ] || fail=1
done
if [ "$fail" != "0" ]; then
  echo "✗ 有接口不通：不要对外说部署完成，先查上面哪一行不是 200" >&2
  exit 1
fi

say "完成"
echo "网页：$URL"
echo "记得把 main 推上去：git push origin main"
