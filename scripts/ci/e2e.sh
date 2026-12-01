#!/usr/bin/env bash
# CI 的端到端测试作业（U20）：在 Linux 运行器上用 CKB_RUNTIME=docker 依次运行
# 官方 CLI 构建（cli/build.sh，90-acceptance-matrix 等用例要跑 CLI，产物不在仓库里）、
# 主端到端套件（env/bin/e2e，含构建镜像、启动应用栈、播种）、重启恢复、租约冲突、恢复演练。
# 后三步需要应用栈已启动并播种，所以必须按这个顺序、在同一个 job 里顺序执行。失败时的日志
# 与现场由调用方（CI workflow）上传 .research/_work 下的产物，本脚本不做清理。
set -euo pipefail
export CKB_RUNTIME=docker
export CKB_STACK=test
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"

cli/build.sh
env/bin/e2e
tests/e2e/restart-recovery.sh
tests/e2e/lease-conflict.sh
tests/e2e/backup-restore.sh
