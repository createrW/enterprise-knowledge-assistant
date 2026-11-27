#!/usr/bin/env bash
# 重启恢复（U7）：在嵌入进行中重启 anythingllm 容器；任务在重启后完成，并且没有重复或孤儿 chunk
# （每次尝试前按 targetDocId 清理，被打断的尝试不计入次数）。
# 用法：tests/e2e/restart-recovery.sh   （需要应用栈已启动：env/bin/app-up）
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
source env/bin/_ckb_env.sh
ckb_require_vm
set -a; source env/ckb.env; set +a
export CKB_BASE_URL="${CKB_BASE_URL:-http://anythingllm:3001}"
export CKB_MOCK_A_URL="${CKB_MOCK_A_URL:-http://mock-llm-a:8080}"
export CKB_MOCK_B_URL="${CKB_MOCK_B_URL:-http://mock-llm-b:8080}"
export CKB_DX_PASSENV="CKB_BASE_URL CKB_MOCK_A_URL CKB_MOCK_B_URL CKB_MOCK_TEST_TOKEN CKB_ADMIN_USERNAME CKB_ADMIN_PASSWORD CKB_ALICE_PASSWORD CKB_BOB_PASSWORD"

mkdir -p .research/_work
STATE=".research/_work/restart-recovery-state.json"

env/bin/dx node tests/e2e/lib/restart-phase.mjs prepare "/workspace/$STATE" < /dev/null

echo "重启 anythingllm 容器..."
ckb_app_compose restart anythingllm >/dev/null
for _ in $(seq 1 90); do
  curl -fsS http://127.0.0.1:13001/api/ping >/dev/null 2>&1 && break
  sleep 2
done

env/bin/dx node tests/e2e/lib/restart-phase.mjs verify "/workspace/$STATE" < /dev/null
