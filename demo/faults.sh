#!/usr/bin/env bash
# 演示用故障注入：让 mock 服务在接下来的若干次请求中失败或变慢（在 devbox 中调用受测试令牌保护的检查接口）。
# 用法：
#   demo/faults.sh embed <失败次数> [延迟毫秒]   端点 A 的嵌入失败（演示索引重试、失败与手动重试）
#   demo/faults.sh mcp <失败次数> [延迟毫秒]     mock 工单系统的工具调用失败（演示工具错误卡）
#   demo/faults.sh clear                          清除全部故障
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
# shellcheck source=env/bin/_ckb_env.sh
source env/bin/_ckb_env.sh
ckb_require_vm
# 故障是 mock 服务的全局状态：与 e2e、播种互斥，避免打乱正在运行的测试
ckb_lock
set -a
# shellcheck source=/dev/null
source "$CKB_CKB_ENV_FILE"
set +a
export CKB_DX_PASSENV="CKB_MOCK_TEST_TOKEN"
target="${1:-}"
fail="${2:-0}"
delay="${3:-0}"
case "$target" in
  embed) url="http://mock-llm-a:8080/__faults"; body="{\"target\":\"embeddings\",\"failNext\":$fail,\"delayMs\":$delay}"; method=POST ;;
  mcp) url="http://mock-mcp:8090/__faults"; body="{\"failNext\":$fail,\"delayMs\":$delay}"; method=POST ;;
  clear) url=""; method=DELETE ;;
  *) echo "用法：demo/faults.sh embed|mcp <失败次数> [延迟毫秒] | clear" >&2; exit 2 ;;
esac
case "$fail$delay" in *[!0-9]*) echo "失败次数与延迟必须是非负整数" >&2; exit 2 ;; esac
# shellcheck disable=SC2016 # 单引号内是交给 node 执行的脚本
exec env/bin/dx node -e '
const [method, url, body] = process.argv.slice(1);
const headers = { "x-mock-token": process.env.CKB_MOCK_TEST_TOKEN, "content-type": "application/json" };
const targets = url ? [url] : ["http://mock-llm-a:8080/__faults", "http://mock-llm-b:8080/__faults", "http://mock-mcp:8090/__faults"];
(async () => {
  for (const target of targets) {
    const res = await fetch(target, { method, headers, body: method === "POST" ? body : undefined });
    console.log(`${method} ${target} -> HTTP ${res.status}`);
    if (!res.ok) process.exitCode = 1;
  }
})();
' "$method" "$url" "${body:-}" < /dev/null
