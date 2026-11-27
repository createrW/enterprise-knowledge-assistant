#!/usr/bin/env bash
# 在 ckb devbox 中构建官方 anything-llm-cli（固定 commit，不修改源码），产出 node 目标的 cli/dist/index.js。
# bun 固定版本，装在容器内的 npm 全局前缀（/home/dev/.npm-global，位于 devhome 卷）；
# 依赖安装与构建都在容器内的 /home/dev/build 下进行，主机工作树只接收最终产物。
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLI_SHA=00fcd8592c47e6ee56c71c8afdfb92aad56f7a11   # v0.0.13，见 docs/architecture/adr-0001-base-selection.md
BUN_VERSION=1.3.10                                 # 该 commit 前一天发布的 bun 版本
cd "$REPO_DIR"
exec "$REPO_DIR/env/bin/dx" bash -s "$CLI_SHA" "$BUN_VERSION" <<'INNER'
set -euo pipefail
SHA="$1"; BUN_VERSION="$2"
if [ "$(bun --version 2>/dev/null || true)" != "$BUN_VERSION" ]; then
  npm install -g --no-fund --no-audit "bun@$BUN_VERSION"
fi
echo "bun $(bun --version)"

BUILD=/home/dev/build/anything-llm-cli
rm -rf "$BUILD" && mkdir -p "$BUILD"
LOCAL=/workspace/.research/anything-llm-cli
if git -C "$LOCAL" cat-file -e "$SHA^{commit}" 2>/dev/null; then
  git -C "$LOCAL" archive "$SHA" | tar -x -C "$BUILD"
else
  tmp="$(mktemp -d)"
  git -C "$tmp" init -q
  git -C "$tmp" -c http.version=HTTP/1.1 fetch -q --depth 1 https://github.com/Mintplex-Labs/anything-llm-cli.git "$SHA"
  git -C "$tmp" archive FETCH_HEAD | tar -x -C "$BUILD"
  rm -rf "$tmp"
fi

cd "$BUILD"
bun install --frozen-lockfile
bun run build:npm
mkdir -p /workspace/cli/dist
cp dist/index.js /workspace/cli/dist/index.js
printf '%s\n' "$SHA" > /workspace/cli/dist/SOURCE_COMMIT
echo "已构建 cli/dist/index.js（anything-llm-cli @ ${SHA:0:8}，$(node /workspace/cli/dist/index.js --version)）"
INNER
