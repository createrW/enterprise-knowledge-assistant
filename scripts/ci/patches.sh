#!/usr/bin/env bash
# CI 的补丁检查作业（U20）：冻结补丁的哈希、all.patch 与源码树一致、在纯净上游副本上应用并跑 jest。
# 实际检查逻辑见 scripts/verify-patches.sh；本脚本只负责在 CI 下以 CKB_RUNTIME=docker 调用它，
# 并复用 upstream/anything-llm 下已安装的依赖（见 scripts/ci/unit.sh 或本作业自己的安装步骤）。
set -euo pipefail
export CKB_RUNTIME=docker
export CKB_STACK=test
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
exec scripts/verify-patches.sh
