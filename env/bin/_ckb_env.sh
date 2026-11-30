# shellcheck shell=bash
# 被其他 env/bin 脚本 source。
# CKB_RUNTIME=colima（默认）：docker 调用固定到本项目专属的 Colima VM（profile=ckb），
#   只作用于当前脚本进程，不修改主机全局 docker context。面向 macOS 本机开发（U11）。
# CKB_RUNTIME=docker：不假设 Colima 存在，不设置 DOCKER_CONTEXT，直接使用调用者已经配置好的
#   docker（例如 Linux 宿主、GitHub Actions 的 Linux 运行器）；是否可用由调用者负责，脚本只检查（U19）。
CKB_RUNTIME="${CKB_RUNTIME:-colima}"
case "$CKB_RUNTIME" in
  colima | docker) ;;
  *)
    echo "CKB_RUNTIME 必须是 colima 或 docker（当前：${CKB_RUNTIME}）" >&2
    exit 2
    ;;
esac
# 容器内用户的 uid/gid：Colima 模式沿用历史默认 501（与 macOS 首个用户一致，行为不变）；
# docker 模式没有这个惯例，默认取调用者的真实 uid/gid——CI 运行器的用户通常不是 501，
# 固定用 501 会在 bind mount（devbox 的 ../:/workspace 等）上产生属主不匹配的文件。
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
# AnythingLLM 发布到主机的地址（端口策略只允许 13000-13009；两种运行时的 compose 端口映射相同）
CKB_APP_HOST_URL="http://127.0.0.1:13001"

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

# compose 的变量插值要求 env/ckb.env 中的变量齐全：已有的 ckb.env 缺少后来新增的项
# （例如 U10 的指标令牌）时，先运行 app-init 补齐（只追加缺少的项，已有的值不变）。
# 否则 app-reset 的第一步 app-down 就会在读取 compose 配置时失败。
ckb_ensure_env() {
  if [ -f "$CKB_ENV_DIR/app.env" ] && ckb_check_ckb_env "$CKB_ENV_DIR/ckb.env" 2>/dev/null; then
    return 0
  fi
  "$CKB_ENV_DIR/bin/app-init" >&2
}

# 应用栈 compose：devbox（compose.yml）与应用服务（compose.app.yml）同属项目 ckb；
# 变量插值来自 env/ckb.env（由 env/bin/app-init 生成）。
# CKB_OBSERVABILITY=1 时另外合并 compose.observability.yml（Jaeger 与追踪导出配置）。
ckb_app_compose() {
  ckb_ensure_env
  local files=(-f "$CKB_ENV_DIR/compose.yml" -f "$CKB_ENV_DIR/compose.app.yml")
  if [ "${CKB_OBSERVABILITY:-0}" = 1 ]; then
    files+=(-f "$CKB_ENV_DIR/compose.observability.yml")
  fi
  docker compose "${files[@]}" --env-file "$CKB_ENV_DIR/ckb.env" "$@"
}

# 应用服务列表（合并配置中除 devbox 外的服务）
ckb_app_services() {
  ckb_app_compose config --services | grep -vx devbox
}

# 把应用服务列表读入数组 CKB_APP_SERVICES。compose 配置有误时返回非 0，
# 而不是得到空列表（空列表会让 up/rm 作用于整个项目）。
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

# 对文件描述符 $1 加非阻塞排他锁。主机（macOS）默认没有 flock 命令，改用系统自带的 perl
# 调用同一个 flock(2)。锁属于打开的文件描述，perl 退出后只要本 shell 还开着该描述符，锁就一直有效。
ckb_try_flock() {
  if command -v flock >/dev/null 2>&1; then
    flock -n "$1"
  else
    perl -MFcntl=:flock -e 'open(my $fh, ">&=", $ARGV[0]) or exit 2; flock($fh, LOCK_EX | LOCK_NB) or exit 1;' "$1"
  fi
}

# 环境脚本互斥：同一时刻只允许一个会改动应用栈的脚本（app-up、app-reset、seed、e2e 等）运行，
# 避免两次重置或一次重置与一次 e2e 交错执行。
# - 锁随持有进程结束而释放（内核 flock），进程被杀也不会留下陈旧的锁；
# - 子脚本继承父脚本的锁（文件描述符 9 与 CKB_ENV_LOCK_HELD），不重复加锁；
# - 锁被占用时默认立即失败并说明占用者；CKB_LOCK_WAIT=<秒> 表示最多排队等待这么久。
ckb_lock() {
  [ -n "${CKB_ENV_LOCK_HELD:-}" ] && return 0
  local lock_file="$CKB_ENV_DIR/.ckb-env.lock"
  local owner_file="$lock_file.owner"
  local wait_s="${CKB_LOCK_WAIT:-0}" deadline
  case "$wait_s" in
    '' | *[!0-9]*)
      echo "CKB_LOCK_WAIT 必须是非负整数（秒）" >&2
      exit 2
      ;;
  esac
  # 追加方式打开：不截断，也不影响正在持锁的进程。子进程继承这个描述符：
  # 只要还有子进程在操作环境，锁就不会释放。
  exec 9>>"$lock_file"
  deadline=$(($(date +%s) + wait_s))
  until ckb_try_flock 9; do
    if [ "$(date +%s)" -ge "$deadline" ]; then
      echo "另一个环境脚本正在运行：$(cat "$owner_file" 2>/dev/null || echo '占用者未知')" >&2
      echo "等它结束后再试，或设置 CKB_LOCK_WAIT=<秒> 排队等待" >&2
      exit 75
    fi
    sleep 1
  done
  printf '%s（pid %s，开始于 %s）\n' "$(basename "$0")" "$$" "$(date '+%F %T')" >"$owner_file"
  export CKB_ENV_LOCK_HELD=1
}

# 校验 AnythingLLM 配置文件：不得残留模板占位符；三个签名密钥各出现一次且不短于 32 个字符
# （app-init 生成 64 位十六进制）。只报告名称与长度，从不输出取值。
ckb_check_app_env() {
  local file="$1" name count value
  if [ ! -s "$file" ]; then
    echo "$file 不存在或为空" >&2
    return 1
  fi
  # 只看注释以外的部分：模板的说明注释里本身就写着这个占位符
  if grep -q '^[^#]*__GENERATE__' "$file"; then
    echo "$file 中仍有未替换的占位符 __GENERATE__：模板格式可能已改变，请对照 env/app.env.example 检查 env/bin/app-init" >&2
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

# 校验本项目工具变量文件：脚本、播种与测试依赖的变量都必须存在且非空。只报告变量名。
ckb_check_ckb_env() {
  local file="$1" name missing=""
  if [ ! -s "$file" ]; then
    echo "$file 不存在或为空" >&2
    return 1
  fi
  for name in CKB_MOCK_TEST_TOKEN CKB_ADMIN_USERNAME CKB_ADMIN_PASSWORD CKB_ALICE_PASSWORD \
    CKB_BOB_PASSWORD CKB_MCP_TOKEN_ALICE CKB_MCP_TOKEN_BOB CKB_METRICS_TOKEN; do
    grep -q "^${name}=." "$file" || missing="$missing $name"
  done
  if [ -n "$missing" ]; then
    echo "$file 缺少或未填写：${missing# }（执行 env/bin/app-init 补齐，已有的值不会改变）" >&2
    return 1
  fi
}

# 等待 AnythingLLM 就绪（每次探测最多 5 秒），超时返回非 0。用就绪检查而不是存活检查：
# 数据库、向量库与索引 worker 都正常才算就绪（KTD8）。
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

# 备份与恢复（KTD16）：打包、校验都在 devbox 镜像的一次性容器中进行，不新增镜像。
# shellcheck disable=SC2034 # 供 source 本文件的脚本使用
CKB_APP_CONTAINER=ckb-anythingllm
# shellcheck disable=SC2034 # 供 source 本文件的脚本使用
CKB_APP_VOLUME=ckb_app_storage
CKB_BACKUP_VOLUME=ckb_backups
CKB_DEVBOX_IMAGE=ckb/devbox:node24

# 一次性容器：不联网、no-new-privileges、以本项目的 uid 运行；其余参数原样传给 docker run
ckb_oneoff() {
  docker run --rm -i --network none --security-opt no-new-privileges:true \
    --user "${CKB_UID:-501}:${CKB_GID:-501}" "$@"
}

# 备份卷不存在则创建（带 compose 标签，compose 视其为项目自己的卷），并把卷根目录交给本项目的 uid、权限 700
ckb_ensure_backup_volume() {
  if ! docker volume inspect "$CKB_BACKUP_VOLUME" >/dev/null 2>&1; then
    docker volume create --label com.docker.compose.project=ckb \
      --label com.docker.compose.volume=backups "$CKB_BACKUP_VOLUME" >/dev/null
  fi
  docker run --rm --network none --security-opt no-new-privileges:true --user 0 \
    -v "$CKB_BACKUP_VOLUME:/backups" "$CKB_DEVBOX_IMAGE" \
    sh -c "chown ${CKB_UID:-501}:${CKB_GID:-501} /backups && chmod 700 /backups"
}
