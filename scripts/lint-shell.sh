#!/usr/bin/env bash
# 用 shellcheck 检查本仓库的 shell 脚本（在 ckb 隔离容器内执行）：
#   env/bin/ 下全部脚本、scripts/*.sh、tests/e2e/*.sh、demo/*.sh
# 用法：scripts/lint-shell.sh [文件...]   不给文件时检查上述全部脚本。发现问题时退出码非 0。
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_DIR"
FILES=("$@")
if [ "${#FILES[@]}" -eq 0 ]; then
  FILES=(env/bin/* scripts/*.sh tests/e2e/*.sh demo/*.sh)
fi
echo "shellcheck：${#FILES[@]} 个脚本"
exec env/bin/dx shellcheck --shell=bash --severity=style --external-sources "${FILES[@]}" </dev/null
