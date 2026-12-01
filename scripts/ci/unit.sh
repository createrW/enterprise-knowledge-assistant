#!/usr/bin/env bash
# CI 的单元测试作业（U20）：在 devbox 中安装上游依赖，运行上游与本项目新增的 jest。
# 本地等价命令见 docs/testing.md；用法见 .github/workflows/ci.yml。
set -euo pipefail
export CKB_RUNTIME=docker
export CKB_STACK=test
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"

env/bin/dx bash -lc '
set -euo pipefail
cd upstream/anything-llm
yarn install --frozen-lockfile
(cd server && yarn install --frozen-lockfile)
(cd collector && PUPPETEER_SKIP_DOWNLOAD=true SHARP_IGNORE_GLOBAL_LIBVIPS=true yarn install --frozen-lockfile)
(cd frontend && yarn install --frozen-lockfile)
' </dev/null

env/bin/dx bash -lc 'cd services/mock-mcp && npm ci' </dev/null

env/bin/dx bash -lc 'cd upstream/anything-llm && npx jest --maxWorkers=2' </dev/null
