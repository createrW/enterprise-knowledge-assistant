#!/usr/bin/env bash
# 密钥启动校验（U13，附录 A：tools-8、migrations-3）：用当前的应用镜像在独立容器中以生产模式启动服务进程，
#   1. SIG_KEY 仍是模板占位符 __GENERATE__；
#   2. SIG_SALT 没有设置；
#   3. JWT_SECRET 短于 32 个字符；
# 每一种都以退出码 78 退出，日志写明是哪一项与原因，但不出现任何密钥的值；进程在加密管理器自行生成新密钥
# （会让已存的工具凭证从此无法解密）与开始监听之前就退出。
# 容器只读、不联网、不挂载存储卷与配置文件（配置文件位置挂空文件），不影响正在运行的应用栈。
# 配置正确时能正常启动，由正在运行的应用栈本身证明（env/bin/app-init 生成 64 个字符的随机值）。
# 用法：tests/e2e/secrets-check.sh   （需要已构建应用镜像：env/bin/app-up；约半分钟）
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
export CKB_STACK="${CKB_STACK:-test}"
# shellcheck source=env/bin/_ckb_env.sh
source env/bin/_ckb_env.sh
ckb_require_vm

IMAGE="$CKB_APP_IMAGE"
if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  echo "缺少应用镜像 ${IMAGE}：先运行 env/bin/app-up" >&2
  exit 1
fi

failures=0
check() {
  local label="$1"
  shift
  if "$@"; then
    echo "  ✔ $label"
  else
    echo "  ✖ $label"
    failures=$((failures + 1))
  fi
}
contains() { grep -qF -- "$1" <<<"$2"; }
lacks() { ! grep -qF -- "$1" <<<"$2"; }

# 每次运行新生成，只用于这个探针容器
random_value() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
GOOD_JWT="$(random_value)"
GOOD_KEY="$(random_value)"
GOOD_SALT="$(random_value)"

# 用法：start_with <JWT_SECRET 或 -unset-> <SIG_KEY 或 -unset-> <SIG_SALT 或 -unset->
# 输出到全局变量 code 与 logs
start_with() {
  local args=() name value
  local names=(JWT_SECRET SIG_KEY SIG_SALT)
  local values=("$1" "$2" "$3")
  for i in 0 1 2; do
    name="${names[$i]}"
    value="${values[$i]}"
    [ "$value" = "-unset-" ] || args+=(-e "$name=$value")
  done
  set +e
  logs="$(docker run --rm --network none --read-only --tmpfs /tmp \
    --security-opt no-new-privileges:true --cap-drop ALL \
    -v /dev/null:/app/server/.env:ro \
    -e NODE_ENV=production -e STORAGE_DIR=/tmp/storage -e LOG_FORMAT=json \
    ${args[@]+"${args[@]}"} \
    --workdir /app/server --entrypoint node "$IMAGE" index.js 2>&1)"
  code=$?
  set -e
}

expect_refusal() {
  local label="$1" secret_name="$2" reason="$3"
  shift 3
  echo "$label"
  start_with "$@"
  check "以 78 退出（实际 ${code}）" [ "$code" = 78 ]
  check "日志写明拒绝启动" contains "refusing to start" "$logs"
  check "日志写明是 ${secret_name}：${reason}" contains "$secret_name $reason" "$logs"
  local value
  for value in "$@"; do
    [ "$value" = "-unset-" ] || check "日志中没有传入的密钥值（${#value} 个字符）" lacks "$value" "$logs"
  done
  check "加密管理器没有自行生成新密钥" lacks "Self-assigning key" "$logs"
  check "没有开始监听" lacks "listening on port" "$logs"
}

expect_refusal "1. SIG_KEY 仍是模板占位符" SIG_KEY "is still a placeholder" \
  "$GOOD_JWT" "__GENERATE__" "$GOOD_SALT"
expect_refusal "2. SIG_SALT 没有设置" SIG_SALT "is not set" \
  "$GOOD_JWT" "$GOOD_KEY" "-unset-"
expect_refusal "3. JWT_SECRET 短于 32 个字符" JWT_SECRET "is shorter than 32 characters" \
  "short-secret" "$GOOD_KEY" "$GOOD_SALT"

if [ "$failures" -gt 0 ]; then
  echo "密钥启动校验：${failures} 项未通过；最后一次的日志："
  printf '%s\n' "$logs" | tail -20
  exit 1
fi
echo "密钥启动校验：全部通过"
