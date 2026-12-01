#!/usr/bin/env bash
# 在全新的 Ubuntu 22.04 / 24.04（例如 USC Azure for Students 虚拟机）上初始化运行环境：
#   1. 安装官方 Docker Engine 与 Compose 插件
#   2. 安装官方 cloudflared（Cloudflare Tunnel 客户端）
#   3. 配置 UFW 防火墙：仅放行 SSH（22/tcp），不暴露 80/443/13005 公网入站端口
#   4. 创建每日沙箱快照目录 /var/lib/ckb-sandbox
# 用法：sudo bash deploy/cloud-demo/bootstrap-azure-ubuntu.sh
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "请使用 sudo 运行本脚本：sudo bash deploy/cloud-demo/bootstrap-azure-ubuntu.sh" >&2
  exit 1
fi

TARGET_USER="${SUDO_USER:-ubuntu}"
ARCH="$(dpkg --print-architecture)"

echo "[1/4] 安装基础依赖与官方 Docker Engine（架构：${ARCH}）..."
apt-get update -y
apt-get install -y ca-certificates curl gnupg lsb-release ufw git jq

install -m 0755 -d /etc/apt/keyrings
if [ ! -f /etc/apt/keyrings/docker.gpg ]; then
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg \
    | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
  chmod a+r /etc/apt/keyrings/docker.gpg
fi

UBUNTU_CODENAME="$(. /etc/os-release && echo "${VERSION_CODENAME}")"
cat >/etc/apt/sources.list.d/docker.list <<EOF
deb [arch=${ARCH} signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME} stable
EOF

apt-get update -y
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker

if id "$TARGET_USER" >/dev/null 2>&1; then
  usermod -aG docker "$TARGET_USER"
fi

echo "[2/4] 安装官方 cloudflared..."
if [ ! -f /usr/share/keyrings/cloudflare-main.gpg ]; then
  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg \
    -o /usr/share/keyrings/cloudflare-main.gpg
fi
cat >/etc/apt/sources.list.d/cloudflared.list <<EOF
deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main
EOF
apt-get update -y
apt-get install -y cloudflared

echo "[3/4] 配置 UFW 防火墙（仅开放 OpenSSH，Web 流量全部走 Cloudflare Tunnel 出站隧道）..."
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw --force enable

echo "[4/4] 初始化沙箱黄金快照目录 /var/lib/ckb-sandbox..."
install -d -m 0750 -o "$TARGET_USER" -g "$TARGET_USER" /var/lib/ckb-sandbox

echo "初始化完成。请重新登录 SSH 会话以使 ${TARGET_USER} 的 docker 组权限生效。"
