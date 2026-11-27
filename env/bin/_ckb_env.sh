# 被其他 env/bin 脚本 source：把 docker 调用固定到本项目专属的 Colima VM（profile=ckb），
# 只作用于当前脚本进程，不修改主机全局 docker context。
CKB_COLIMA_PROFILE="${CKB_COLIMA_PROFILE:-ckb}"
export DOCKER_CONTEXT="colima-${CKB_COLIMA_PROFILE}"
CKB_ENV_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CKB_REPO_DIR="$(cd "$CKB_ENV_DIR/.." && pwd)"

ckb_require_vm() {
  if ! docker info >/dev/null 2>&1; then
    echo "ckb VM 未运行：先执行 env/bin/vm-up" >&2
    exit 2
  fi
}

# 应用栈 compose：devbox（compose.yml）与应用服务（compose.app.yml）同属项目 ckb；
# 变量插值来自 env/ckb.env（由 env/bin/app-init 生成）。
ckb_app_compose() {
  docker compose -f "$CKB_ENV_DIR/compose.yml" -f "$CKB_ENV_DIR/compose.app.yml" \
    --env-file "$CKB_ENV_DIR/ckb.env" "$@"
}

# 应用服务列表（合并配置中除 devbox 外的服务）
ckb_app_services() {
  ckb_app_compose config --services | grep -vx devbox
}
