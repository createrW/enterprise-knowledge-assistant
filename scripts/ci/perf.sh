#!/usr/bin/env bash
# CI 的性能烟雾门禁作业（由 .github/workflows/perf.yml 调用，不在每次 push 跑）。
set -euo pipefail
export CKB_RUNTIME=docker
export CKB_STACK=test
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
exec env/bin/perf --profile smoke
