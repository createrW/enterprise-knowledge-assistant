#!/usr/bin/env bash
# 安装并启用每日 04:00 UTC 自动重置公网演示沙箱的 systemd 定时任务。
# 用法：sudo bash deploy/cloud-demo/install-reset-timer.sh [运行用户名]
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 sudo 运行本脚本：sudo bash deploy/cloud-demo/install-reset-timer.sh" >&2
  exit 1
fi

RUN_USER="${1:-${SUDO_USER:-ubuntu}}"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
RESET_SCRIPT="${REPO_DIR}/deploy/cloud-demo/snapshot-and-reset.sh"

if [ ! -x "$RESET_SCRIPT" ]; then
  chmod +x "$RESET_SCRIPT"
fi

cat >/etc/systemd/system/ckb-sandbox-reset.service <<EOF
[Unit]
Description=Reset Enterprise Knowledge Assistant Live Demo Sandbox to Golden Snapshot
After=docker.service
Requires=docker.service

[Service]
Type=oneshot
User=${RUN_USER}
WorkingDirectory=${REPO_DIR}
Environment=CKB_RUNTIME=docker
Environment=CKB_STACK=live
Environment=CKB_TRUST_PROXY=1
Environment=CKB_PUBLIC_DEMO=1
ExecStart=${RESET_SCRIPT} reset
StandardOutput=journal
StandardError=journal
EOF

cat >/etc/systemd/system/ckb-sandbox-reset.timer <<'EOF'
[Unit]
Description=Daily 04:00 UTC Reset Timer for Enterprise Knowledge Assistant Sandbox

[Timer]
OnCalendar=*-*-* 04:00:00 UTC
RandomizedDelaySec=120
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now ckb-sandbox-reset.timer
systemctl list-timers --no-pager ckb-sandbox-reset.timer
