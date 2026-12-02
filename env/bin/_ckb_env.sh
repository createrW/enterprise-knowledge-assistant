# shellcheck shell=bash
# 被其他 env/bin 脚本 source。
# CKB_STACK=dev（默认）| test | live：加载 env/stacks/${CKB_STACK}.conf，按栈隔离 compose 项目名、网络、
# 端口、应用数据卷与密钥目录；跨栈共享依赖缓存卷（ckb_devhome、ckb_upstream_nm_*、ckb_mock_mcp_nm）。
# CKB_RUNTIME=colima（默认）：docker 调用固定到本项目专属的 Colima VM（profile=ckb）。
# CKB_RUNTIME=docker：直接使用调用者配置的 docker（Linux / GitHub Actions）。
CKB_RUNTIME="${CKB_RUNTIME:-colima}"
case "$CKB_RUNTIME" in
  colima | docker) ;;
  *)
    echo "CKB_RUNTIME 必须是 colima 或 docker（当前：${CKB_RUNTIME}）" >&2
    exit 2
    ;;
esac

case "$CKB_RUNTIME" in
  colima)
    CKB_UID="${CKB_UID:-501}"
    CKB_GID="${CKB_GID:-501}"
    ;;
  docker)
    CKB_UID="${CKB_UID:-$(id -u)}"
    CKB_GID="${CKB_GID:-$(id -g)}"
    ;;
esac
export CKB_UID CKB_GID
CKB_COLIMA_PROFILE="${CKB_COLIMA_PROFILE:-ckb}"
if [ "$CKB_RUNTIME" = colima ]; then
  export DOCKER_CONTEXT="colima-${CKB_COLIMA_PROFILE}"
fi
CKB_ENV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck disable=SC2034 # 供 source 本文件的脚本使用
CKB_REPO_DIR="$(cd "$CKB_ENV_DIR/.." && pwd)"

CKB_STACK="${CKB_STACK:-dev}"
case "$CKB_STACK" in
  dev | test | live) ;;
  *)
    echo "CKB_STACK 必须是 dev、test 或 live（当前：${CKB_STACK}）" >&2
    exit 2
    ;;
esac
# shellcheck source=/dev/null
source "$CKB_ENV_DIR/stacks/${CKB_STACK}.conf"
export CKB_STACK CKB_PREFIX CKB_APP_PORT CKB_JAEGER_PORT CKB_IMAGE_TAG \
  CKB_APP_ENV_MOUNT CKB_WITH_MOCKS CKB_ALLOW_DESTRUCTIVE CKB_MODEL_LABELS \
  CKB_MCP_LANG CKB_MOCK_STYLE CKB_AUTO_APPROVE_TOOLS CKB_PUBLIC_DEMO

# shellcheck disable=SC2034 # 供 source 本文件的脚本使用
CKB_APP_ENV_FILE="$CKB_STACK_DIR/app.env"
# shellcheck disable=SC2034
CKB_CKB_ENV_FILE="$CKB_STACK_DIR/ckb.env"
# shellcheck disable=SC2034
CKB_DEMO_KEYS_FILE="$CKB_STACK_DIR/demo-keys.env"
# AnythingLLM 发布到主机的地址（端口策略只允许 13000-13009）
CKB_APP_HOST_URL="http://127.0.0.1:${CKB_APP_PORT}"

# shellcheck disable=SC2034 # 供 source 本文件的脚本使用
CKB_APP_CONTAINER="${CKB_PREFIX}-anythingllm"
# shellcheck disable=SC2034
CKB_APP_VOLUME="${CKB_PREFIX}_app_storage"
CKB_BACKUP_VOLUME="${CKB_PREFIX}_backups"
# shellcheck disable=SC2034
CKB_DEVBOX_CONTAINER="${CKB_PREFIX}-devbox"
# shellcheck disable=SC2034
CKB_NET_NAME="${CKB_PREFIX}-net"
# shellcheck disable=SC2034
CKB_APP_IMAGE="ckb/anythingllm:${CKB_IMAGE_TAG}"
CKB_DEVBOX_IMAGE=ckb/devbox:node24

ckb_require_vm() {
  if [ "$CKB_RUNTIME" = colima ]; then
    if ! docker info >/dev/null 2>&1; then
      echo "ckb VM 未运行：先执行 env/bin/vm-up" >&2
      exit 2
    fi
  else
    if ! docker info >/dev/null 2>&1; then
      echo "CKB_RUNTIME=docker 模式下 docker 不可用：由调用者负责提供可用的 docker（例如 CI 运行器）" >&2
      exit 2
    fi
  fi
}

# 主机侧校验目标容器标签与当前 CKB_STACK 一致，防止串栈操作。
ckb_verify_container_stack() {
  local actual
  if docker inspect "$CKB_APP_CONTAINER" >/dev/null 2>&1; then
    actual="$(docker inspect --format '{{index .Config.Labels "ckb.stack"}}' "$CKB_APP_CONTAINER" 2>/dev/null || true)"
    if [ -n "$actual" ] && [ "$actual" != "$CKB_STACK" ]; then
      echo "容器 ${CKB_APP_CONTAINER} 的标签 ckb.stack=${actual} 与当前栈 ${CKB_STACK} 不一致，拒绝执行" >&2
      exit 2
    fi
  fi
}

# 破坏性测试护栏：e2e、perf、browser-e2e 等只允许在 test 栈运行（或显式 --stack=dev），绝不允许对 live 执行。
ckb_require_destructive_stack() {
  if [ "$CKB_STACK" = live ]; then
    echo "拒绝执行：禁止在 live 栈运行测试或破坏性命令" >&2
    exit 2
  fi
  if [ "${CKB_ALLOW_DESTRUCTIVE:-0}" != 1 ] && [ "${CKB_FORCE_DEV_DESTRUCTIVE:-0}" != 1 ]; then
    echo "拒绝执行：${CKB_STACK} 栈不允许运行测试（默认使用 CKB_STACK=test；若确需在 dev 栈运行请显式传 --stack=dev）" >&2
    exit 2
  fi
  ckb_verify_container_stack
}

# 创建跨栈共享的 external 缓存卷（首次运行或全新 CI runner 时自动建好）。
ckb_ensure_shared_volumes() {
  local vol
  for vol in ckb_devhome ckb_upstream_nm_root ckb_upstream_nm_server ckb_upstream_nm_collector ckb_upstream_nm_frontend ckb_mock_mcp_nm; do
    if ! docker volume inspect "$vol" >/dev/null 2>&1; then
      docker volume create --label com.docker.compose.project=ckb \
        --label "com.docker.compose.volume=${vol#ckb_}" "$vol" >/dev/null
    fi
  done
}

# compose 的变量插值要求对应栈的 ckb.env 中的变量齐全：缺项时先运行 app-init 补齐。
ckb_ensure_env() {
  if [ -f "$CKB_APP_ENV_FILE" ] && ckb_check_ckb_env "$CKB_CKB_ENV_FILE" 2>/dev/null; then
    return 0
  fi
  "$CKB_ENV_DIR/bin/app-init" >&2
}

# devbox compose（可能尚未运行 app-init，如 CI 的 unit / patches 作业）
ckb_dx_compose() {
  local args=(-p "$CKB_PREFIX" -f "$CKB_ENV_DIR/compose.yml")
  if [ -f "$CKB_CKB_ENV_FILE" ]; then
    args+=(--env-file "$CKB_CKB_ENV_FILE")
  fi
  docker compose "${args[@]}" "$@"
}

# 应用栈 compose：devbox（compose.yml）与应用服务（compose.app.yml）同属项目 ${CKB_PREFIX}；
# 变量插值来自对应栈的 ckb.env（由 env/bin/app-init 生成）。
ckb_app_compose() {
  ckb_ensure_env
  ckb_ensure_shared_volumes
  local files=(-f "$CKB_ENV_DIR/compose.yml" -f "$CKB_ENV_DIR/compose.app.yml")
  if [ "${CKB_WITH_MOCKS:-1}" = 1 ]; then
    files+=(-f "$CKB_ENV_DIR/compose.mocks.yml")
  fi
  if [ "${CKB_OBSERVABILITY:-0}" = 1 ]; then
    files+=(-f "$CKB_ENV_DIR/compose.observability.yml")
  fi
  if [ "${CKB_PERF_OBSERVABILITY:-0}" = 1 ]; then
    files+=(-f "$CKB_ENV_DIR/compose.perf.yml")
  fi
  docker compose -p "$CKB_PREFIX" "${files[@]}" --env-file "$CKB_CKB_ENV_FILE" "$@"
}

# 应用服务列表（合并配置中除 devbox 外的服务）
ckb_app_services() {
  ckb_app_compose config --services | grep -vx devbox
}

# 把应用服务列表读入数组 CKB_APP_SERVICES。compose 配置有误时返回非 0。
ckb_load_app_services() {
  local list service
  list="$(ckb_app_services)" || return 1
  CKB_APP_SERVICES=()
  while IFS= read -r service; do
    if [ -n "$service" ]; then CKB_APP_SERVICES+=("$service"); fi
  done <<EOF
$list
EOF
  [ "${#CKB_APP_SERVICES[@]}" -gt 0 ]
}

# 对文件描述符 $1 加非阻塞排他锁。
ckb_try_flock() {
  if command -v flock >/dev/null 2>&1; then
    flock -n "$1"
  else
    perl -MFcntl=:flock -e 'open(my $fh, ">&=", $ARGV[0]) or exit 2; flock($fh, LOCK_EX | LOCK_NB) or exit 1;' "$1"
  fi
}

# 环境脚本互斥（按栈独立加锁）。
ckb_lock() {
  [ -n "${CKB_ENV_LOCK_HELD:-}" ] && return 0
  mkdir -p "$CKB_STACK_DIR"
  local lock_file="$CKB_STACK_DIR/.ckb-env.lock"
  local owner_file="$lock_file.owner"
  local wait_s="${CKB_LOCK_WAIT:-0}" deadline
  case "$wait_s" in
    '' | *[!0-9]*)
      echo "CKB_LOCK_WAIT 必须是非负整数（秒）" >&2
      exit 2
      ;;
  esac
  exec 9>>"$lock_file"
  deadline=$(($(date +%s) + wait_s))
  until ckb_try_flock 9; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      echo "另一个环境脚本正在运行（${CKB_STACK} 栈）：$(cat "$owner_file" 2>/dev/null || echo '占用者未知')" >&2
      echo "等它结束后再试，或设置 CKB_LOCK_WAIT=<秒> 排队等待" >&2
      exit 75
    fi
    sleep 1
  done
  printf '%s（栈 %s，pid %s，开始于 %s）\n' "$(basename "$0")" "$CKB_STACK" "$$" "$(date '+%F %T')" >"$owner_file"
  export CKB_ENV_LOCK_HELD=1
}

# 校验 AnythingLLM 配置文件：不得残留模板占位符；三个签名密钥各出现一次且不短于 32 个字符。
ckb_check_app_env() {
  local file="$1" name count value
  if [ ! -s "$file" ]; then
    echo "$file 不存在或为空" >&2
    return 1
  fi
  if grep -q '^[^#]*__GENERATE__' "$file"; then
    echo "$file 中仍有未替换的占位符 __GENERATE__：请检查 env/bin/app-init" >&2
    return 1
  fi
  for name in JWT_SECRET SIG_KEY SIG_SALT; do
    count="$(grep -c "^${name}=" "$file" || true)"
    if [ "$count" != 1 ]; then
      echo "$file 中 ${name} 应恰好出现一次，实际 ${count} 次" >&2
      return 1
    fi
    value="$(sed -n "s/^${name}=//p" "$file")"
    value="${value#\"}"
    value="${value%\"}"
    if [ "${#value}" -lt 32 ]; then
      echo "$file 中 ${name} 过短（${#value} 个字符，至少 32）" >&2
      return 1
    fi
  done
}

# 校验本项目工具变量文件：脚本、播种与测试依赖的变量都必须存在且非空。
ckb_check_ckb_env() {
  local file="$1" name missing=""
  if [ ! -s "$file" ]; then
    echo "$file 不存在或为空" >&2
    return 1
  fi
  for name in CKB_MOCK_TEST_TOKEN CKB_ADMIN_USERNAME CKB_ADMIN_PASSWORD CKB_ALICE_PASSWORD \
    CKB_BOB_PASSWORD CKB_CAROL_PASSWORD CKB_DAVE_PASSWORD CKB_MCP_TOKEN_ALICE CKB_MCP_TOKEN_BOB CKB_METRICS_TOKEN; do
    grep -q "^${name}=." "$file" || missing="$missing $name"
  done
  if [ -n "$missing" ]; then
    echo "$file 缺少或未填写：${missing# }（执行 CKB_STACK=${CKB_STACK} env/bin/app-init 补齐，已有的值不会改变）" >&2
    return 1
  fi
}

# 等待 AnythingLLM 就绪（每次探测最多 5 秒），超时返回非 0。
ckb_wait_app_ready() {
  local timeout_s="${1:-180}" deadline
  deadline=$(($(date +%s) + timeout_s))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    if curl -fsS --max-time 5 "$CKB_APP_HOST_URL/api/ready" >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  return 1
}

# 一次性容器：不联网、no-new-privileges、以本项目的 uid 运行；其余参数原样传给 docker run
ckb_oneoff() {
  docker run --rm -i --network none --security-opt no-new-privileges:true \
    --user "${CKB_UID:-501}:${CKB_GID:-501}" "$@"
}

# 备份卷不存在则创建（带 compose 标签），并把卷根目录交给本项目的 uid、权限 700
ckb_ensure_backup_volume() {
  if ! docker volume inspect "$CKB_BACKUP_VOLUME" >/dev/null 2>&1; then
    docker volume create --label "com.docker.compose.project=${CKB_PREFIX}" \
      --label com.docker.compose.volume=backups "$CKB_BACKUP_VOLUME" >/dev/null
  fi
  docker run --rm --network none --security-opt no-new-privileges:true --user 0 \
    -v "$CKB_BACKUP_VOLUME:/backups" "$CKB_DEVBOX_IMAGE" \
    sh -c "chown ${CKB_UID:-501}:${CKB_GID:-501} /backups && chmod 700 /backups"
}
