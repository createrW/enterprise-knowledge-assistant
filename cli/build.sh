#!/usr/bin/env bash
# 在 ckb devbox 中构建官方 anything-llm-cli（固定 commit，不修改源码），产出 node 目标的 cli/dist/index.js。
# 完整性（KTD15）：
#   - bun 用 npm ci 按 cli/tools/package-lock.json 安装，bun 包与各平台二进制包都按锁文件中的
#     sha512 校验，装在构建目录里（不再全局安装、不再只凭版本号）；
#   - CLI 依赖由 bun install --frozen-lockfile 按上游锁文件安装；
#   - 构建产物的 sha256 与 cli/index.js.sha256 核对：同一 commit、同一 bun、同一锁文件应得到同一产物，
#     不一致即失败（上游或工具链有变化时，确认后用 CKB_CLI_ACCEPT_NEW_CHECKSUM=1 重新记录）。
#     cli/any 运行前同样核对，产物被替换时拒绝运行。
# 依赖安装与构建都在容器内的 /home/dev/build 下进行，主机工作树只接收最终产物。
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLI_SHA=00fcd8592c47e6ee56c71c8afdfb92aad56f7a11   # v0.0.13，见 docs/architecture/adr-0001-base-selection.md
BUN_VERSION=1.3.10                                 # 该 commit 前一天发布的 bun 版本；与 cli/tools/package.json 一致
cd "$REPO_DIR"
export CKB_DX_PASSENV="CKB_CLI_ACCEPT_NEW_CHECKSUM"
exec "$REPO_DIR/env/bin/dx" bash -s "$CLI_SHA" "$BUN_VERSION" <<'INNER'
set -euo pipefail
SHA="$1"; BUN_VERSION="$2"

TOOLS=/home/dev/build/cli-tools
rm -rf "$TOOLS" && mkdir -p "$TOOLS"
cp /workspace/cli/tools/package.json /workspace/cli/tools/package-lock.json "$TOOLS/"
npm ci --prefix "$TOOLS" --no-audit --no-fund
export PATH="$TOOLS/node_modules/.bin:$PATH"
if [ "$(bun --version)" != "$BUN_VERSION" ]; then
  echo "bun 版本 $(bun --version) 与期望的 $BUN_VERSION 不一致（检查 cli/tools/package.json）" >&2
  exit 1
fi
echo "bun $(bun --version)（$(command -v bun)）"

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

actual="$(sha256sum dist/index.js | cut -d' ' -f1)"
expected_file=/workspace/cli/index.js.sha256
expected="$(cut -d' ' -f1 "$expected_file" 2>/dev/null || true)"
if [ "$actual" != "$expected" ]; then
  if [ "${CKB_CLI_ACCEPT_NEW_CHECKSUM:-0}" != 1 ]; then
    echo "构建产物的 sha256 与 cli/index.js.sha256 不一致：" >&2
    echo "  期望 ${expected:-（无记录）}" >&2
    echo "  实际 $actual" >&2
    echo "cli/dist 保持不变。确认上游 commit、bun 与锁文件的变化是预期的之后，用 CKB_CLI_ACCEPT_NEW_CHECKSUM=1 cli/build.sh 重新记录。" >&2
    exit 1
  fi
  printf '%s  dist/index.js\n' "$actual" >"$expected_file"
  echo "已重新记录 cli/index.js.sha256：$actual"
fi
mkdir -p /workspace/cli/dist
cp dist/index.js /workspace/cli/dist/index.js
printf '%s\n' "$SHA" > /workspace/cli/dist/SOURCE_COMMIT
echo "已构建 cli/dist/index.js（anything-llm-cli @ ${SHA:0:8}，$(node /workspace/cli/dist/index.js --version)，sha256 ${actual}）"
INNER
