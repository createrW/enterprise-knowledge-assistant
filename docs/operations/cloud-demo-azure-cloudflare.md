# 公网演示部署指南：Azure 学生机 + Cloudflare Tunnel + 每日自动重置沙箱 + \$5 封顶 API Key

本文面向个人工程作品集（Portfolio / Live Demo）场景，提供一套**零固定现金成本、公网零入站端口暴露、每日自动清理访客脏数据、月度账单硬封顶 \$5** 的公网在线演示部署步骤。配套自动化脚本位于 [`deploy/cloud-demo/`](../../deploy/cloud-demo/)。

---

## 架构概览与安全边界

```mermaid
flowchart LR
  Visitor["公网访客浏览器<br/>https://kb.yourdomain.me"] --> CF["Cloudflare Edge<br/>免费 TLS · WAF 按 IP 限流"]
  CF == "Outbound Tunnel (QUIC/HTTP2)<br/>Azure 无需开放 80/443" ==> CFD["cloudflared 守护进程"]
  CFD --> App["127.0.0.1:13005<br/>ckb-live-anythingllm"]
  App --> Embed["内网 mock-llm-a<br/>确定性向量嵌入 (\$0 成本)"]
  App --> Claude["Anthropic / OpenAI 兼容网关<br/>Workspace 硬限额 ≤ \$5/月"]
  Timer["systemd 每日 04:00 UTC<br/>snapshot-and-reset.sh"] -. "5 秒恢复黄金数据卷<br/>零重跑 Embedding 成本" .-> App
```

核心工程取舍与收益：

1. **零公网入站端口暴露**：Azure 网络安全组（NSG）与宿主机 `ufw` **不开放 `80`、`443` 或 `13005`**；`ckb-live-anythingllm` 严格绑定在 `127.0.0.1:13005`，所有公网 HTTPS 流量通过 `cloudflared` 出站加密隧道进入，彻底规避针对云主机 IP 的端口扫描与绕过 WAF 直连攻击。
2. **双层防刷账单锁死（上限 ≤ \$5/月）**：
   - **边缘层**：Cloudflare Free WAF 针对 `/api/workspace/*/stream-chat`、`/api/workspace/*/chat` 与 `/api/v1/*` 按源 IP 限流；应用层 `TRUST_PROXY=1` 透传真实访客 IP 叠加用户级并发与窗口限流。
   - **账单层**：模型 API 使用独立 Workspace API Key，在提供商控制台设置 **Monthly Spend Limit = \$5.00** 硬上限；本地向量嵌入默认复用内网 `mock-llm-a`（确定性向量），上传或播种文档 **\$0 Embedding 费用**。
3. **黄金快照秒级重置**：首次播种中英文双语知识库后打包 `ckb-live_app_storage` 黄金快照；`systemd` 定时器每日 `04:00 UTC` 在 5 秒内回滚数据卷，清空访客测试对话与临时数据，且无需重复调用模型 API。

---

## 第一步：配置 \$5 硬封顶模型 API Key（约 3 分钟）

公网链接一旦放进简历或 GitHub README 首屏，切忌挂载无消费上限的主账号 API Key。

### 选项 A：Claude 官方 API（Anthropic Console）
1. 登录 [Anthropic Console](https://console.anthropic.com/)，点击左上角组织菜单 -> **Workspaces** -> 新建独立工作区 `ckb-public-demo`。
2. 进入该工作区的 **Limits / Spend Limits**，将 **Monthly spend limit** 设为 **`$5.00`**（达到 \$5 后服务端直接返回 `429/400` 停止计费，绝不超支），并在 **Email notifications** 勾选 `50%`（\$2.50）与 `80%`（\$4.00）告警。
3. 在 `ckb-public-demo` 工作区下生成专用 Key（`sk-ant-...`），妥善保存备用。

### 选项 B：自部署端点或预付费网关（OpenRouter / LiteLLM）
- 若你已有校内实验室或自建 vLLM / Ollama OpenAI 兼容网关，直接签发一枚限流 Token 即可（边际成本 \$0）。
- 若使用 OpenRouter 等聚合网关，创建一枚独立 Key 并在 Key 设置中勾选 **Credit Limit = `5`**（硬封顶 \$5，关闭 Auto Top-up）。

---

## 第二步：使用 USC `.edu` 邮箱开通 Azure 学生虚拟机（约 8 分钟）

1. 访问 [Azure for Students](https://azure.microsoft.com/en-us/free/students/)，使用 USC `@usc.edu` 邮箱验证学生身份，无需绑定信用卡即可领取 **\$100 额度（有效期 12 个月）**。
2. 在 Azure Portal 创建 **Virtual Machine**：
   - **Region**：`West US 2` 或 `West US 3`（距洛杉矶延迟最低且 B 系列库存充足）。
   - **Image**：`Ubuntu Server 24.04 LTS - x64 Gen2`（或高性价比 ARM64 机型搭配 `Ubuntu 24.04 LTS - Arm64`）。
   - **Size**：推荐 `Standard_B2s`（2 vCPU / 4 GiB RAM，约 \$7–\$9/月，\$100 额度足够运行约 10–12 个月）或 `Standard_B2pts_v2`（ARM64，2 vCPU / 1 GiB+，请额外挂 2 GiB swap；若构建前端镜像建议选 **4 GiB RAM 的 `Standard_B2s` / `Standard_B2ps_v2`**）。
   - **Disk**：`30 GiB Standard SSD (E4)`。
   - **Authentication**：SSH Public Key（上传本机 `~/.ssh/id_ed25519.pub`）。
   - **Inbound Port Rules**：仅勾选 `SSH (22)`（推荐在 Networking 里将源 IP 限制为你常用网段，**切勿勾选 HTTP 80 / HTTPS 443**）。
3. 虚拟机创建完成后，SSH 登录：
   ```bash
   ssh azureuser@<YOUR_VM_PUBLIC_IP>
   ```

---

## 第三步：领取免费域名并配置 Cloudflare Tunnel + WAF 限流（约 10 分钟）

1. **领取免费域名（已有域名可跳过）**：
   - 用 USC `.edu` 邮箱激活 [GitHub Student Developer Pack](https://education.github.com/pack)，在包内 Namecheap 权益页免费注册 1 年 `.me` 域名（例如 `yourname.me`）。
2. **托管 DNS 到 Cloudflare Free**：
   - 注册/登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) -> **Add a domain** -> 输入你的域名 -> 选择 **Free (\$0)** 计划 -> 将 Namecheap 后台的 Custom DNS 改为 Cloudflare 分配的 2 个 Nameserver。
3. **创建 Cloudflare Zero Trust Tunnel**：
   - 在 Cloudflare 左侧进入 **Zero Trust** -> **Networks** -> **Tunnels** -> **Create a tunnel** -> 选择 **Cloudflared**，命名为 `ckb-azure-demo`。
   - 复制页面给出的 Token（或保存凭证 JSON），切到 **Public Hostname** 标签页添加路由：
     - **Subdomain**：`kb`（最终访问地址为 `https://kb.yourname.me`）
     - **Domain**：`yourname.me`
     - **Service Type**：`HTTP`
     - **URL**：`127.0.0.1:13005`
4. **添加 Cloudflare Free WAF 防刷限流规则（强烈推荐）**：
   - 回到 Cloudflare 域名控制台 -> **Security** -> **WAF** -> **Rate limiting rules** -> **Create rule**：
     - **Rule name**：`ckb-chat-rate-limit`
     - **If incoming requests match**（点击 *Edit expression* 粘贴）：
       ```text
       (http.host eq "kb.yourname.me") and (
         http.request.uri.path contains "/stream-chat" or
         http.request.uri.path contains "/chat" or
         http.request.uri.path contains "/api/v1/"
       )
       ```
     - **When rate exceeds**：`12` requests per `10 seconds`（Free 计划支持 10s 周期，或按账号等级设为 `20 requests / 1 minute`），Counting characteristic 选 `IP`。
     - **Then take action**：`Block`（持续 10 秒 / 1 分钟）。

---

## 第四步：一键初始化云主机、播种双语知识库并生成黄金快照（约 10 分钟）

回到 Azure 虚拟机的 SSH 终端执行以下命令：

### 4.1 克隆仓库并执行系统初始化脚本
```bash
git clone https://github.com/createrW/enterprise-knowledge-assistant.git ~/company_know_base
cd ~/company_know_base

sudo bash deploy/cloud-demo/bootstrap-azure-ubuntu.sh
# 重新登录一次 SSH 使当前用户加入 docker 组生效：
exit
```

重新 SSH 登录后，启动 Cloudflare Tunnel 系统服务（使用第三步在控制台拿到的 Tunnel Token）：
```bash
sudo cloudflared service install <YOUR_CLOUDFLARE_TUNNEL_TOKEN>
sudo systemctl status cloudflared --no-pager
```
> 若你倾向使用本地配置文件管理路由，也可参照 [`cloudflared-config.yml.example`](../../deploy/cloud-demo/cloudflared-config.yml.example) 写入 `/etc/cloudflared/config.yml` 后执行 `sudo cloudflared service install`。

### 4.2 写入 \$5 封顶密钥并启动 `live` 栈
```bash
cd ~/company_know_base
cp env/stacks/live/secrets.env.example env/stacks/live/secrets.env
chmod 600 env/stacks/live/secrets.env
nano env/stacks/live/secrets.env
```
在 `env/stacks/live/secrets.env` 中填入第一步创建的封顶 Key（只用 Claude 时 `SELF_HOSTED_*` 留空即可；两者都填时可在工作区模型选择器里双轨切换）：
```dotenv
ANTHROPIC_API_KEY="sk-ant-api03-..."
SELF_HOSTED_BASE_URL=""
SELF_HOSTED_API_KEY=""
SELF_HOSTED_MODEL=""
```

初始化并启动 `live` 栈（Linux 云主机需指定 `CKB_RUNTIME=docker`）：
```bash
export CKB_RUNTIME=docker
export CKB_STACK=live
export CKB_TRUST_PROXY=1
export CKB_MODEL_LABELS='{"generic-openai":"Self-Hosted · OpenAI","anthropic":"Claude Official API"}'

env/bin/app-init
```

> **安全提醒（公开展示演示账号前必读）**：
> `env/stacks/live/ckb.env` 中自动生成的 `CKB_ADMIN_PASSWORD` **绝不能公开**！你可以保留随机强口令给 `admin`，仅把只读/普通部门员工账号 `CKB_ALICE_PASSWORD` 与 `CKB_BOB_PASSWORD` 改为简历/README 访客体验口令（例如 `Demo-Alice-2026!` / `Demo-Bob-2026!`），普通成员无权修改系统模型密钥或删除工作区。

构建并启动容器，随后一次性灌入中文原版与英文翻译版双语知识库：
```bash
env/bin/app-up

# 1. 灌入英文版默认工作区（R&D / Finance）与 33 篇英文企业制度库，同时保留中文原版文档副本
env/bin/seed --lang=en --include-en
env/bin/seed --corpus=abc-v1-en --lang=en
env/bin/seed --corpus=abc-v1 --lang=en
```

（可选）通过管理员接口将 `claude-sonnet-4-6` 加入 `rd` 与 `abc-rnd` 工作区白名单（默认不开放单价更高的 `opus`，让 \$5 额度可支撑约 1,500–2,500 次高质量 RAG 问答）：
```bash
set -a && source env/stacks/live/ckb.env && set +a
ADMIN_TOKEN="$(curl -sf -X POST http://127.0.0.1:13005/api/request-token \
  -H 'content-type: application/json' \
  -d "{\"username\":\"${CKB_ADMIN_USERNAME}\",\"password\":\"${CKB_ADMIN_PASSWORD}\"}" | jq -r .token)"

for slug in rd abc-rnd finance abc-all; do
  curl -sf -X POST "http://127.0.0.1:13005/api/workspace/${slug}/update" \
    -H "authorization: Bearer ${ADMIN_TOKEN}" \
    -H 'content-type: application/json' \
    -d '{"allowedModels":[{"provider":"anthropic","model":"claude-sonnet-4-6"}]}' >/dev/null
done
```

### 4.3 生成黄金快照并开启每日 `04:00 UTC` 自动重置
```bash
# 1. 打包当前干净的双语知识库状态为黄金快照（保存在 /var/lib/ckb-sandbox/ckb-live-golden.tar.gz）
bash deploy/cloud-demo/snapshot-and-reset.sh snapshot

# 2. 先手动演练一次 5 秒快照回滚，确认健康检查通过
bash deploy/cloud-demo/snapshot-and-reset.sh reset

# 3. 安装并启用每日 04:00 UTC（美西时间 20:00 PST / 21:00 PDT）自动重置定时器
sudo bash deploy/cloud-demo/install-reset-timer.sh "$USER"
```

---

## 第五步：上线后验收清单与日常运维

在本地电脑终端执行以下验证：

```bash
# 1. 验证公网 HTTPS 与数据库/向量库/索引 Worker 就绪探针
curl -i https://kb.yourname.me/api/ready

# 2. 确认云主机公网 IP 的 13005 端口不可直连（应连接超时或拒绝）
curl --connect-timeout 3 "http://<YOUR_VM_PUBLIC_IP>:13005/api/ready" || echo "公网直连已阻断（符合预期）"
```

日常常用运维命令（在 Azure VM 上执行）：
```bash
# 查看应用实时 JSON 结构化日志
docker logs -f --tail 100 ckb-live-anythingllm

# 查看每日自动重置定时器的下次触发时间与上次执行记录
systemctl list-timers ckb-sandbox-reset.timer
journalctl -u ckb-sandbox-reset.service -n 50 --no-pager

# 若更新了知识库文档，重新生成黄金快照即可永久固化到后续每日重置中
CKB_RUNTIME=docker CKB_STACK=live bash deploy/cloud-demo/snapshot-and-reset.sh snapshot
```
