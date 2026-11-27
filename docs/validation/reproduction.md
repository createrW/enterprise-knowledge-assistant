# 上游复现记录（U3）

- 日期：2026-11-27
- 对象：未经修改的 AnythingLLM，commit `b01447009150507ae0cfd1304e3492fcaf2a92d8`（`v1.20.0-32-gb0144700`），导出补丁为 0 行
- 目的：
  - 在 ckb 隔离环境中从源码构建并运行上游，接上两个 mock 模型端点，播种两个部门的数据，确认主流程可用；
  - 用测试固定上游缺口"任意 API key 都能跨部门读取"，作为后续增量的验收基线。

## 环境与版本

| 项 | 值 |
|---|---|
| 虚拟机 | Colima 0.10.3，profile `ckb`（VZ，arm64，4 vCPU，5 GiB 内存），只挂载本仓库 |
| Docker | Engine 29.5.2，Compose 5.6.0；context `colima-ckb` 只在脚本进程内生效 |
| AnythingLLM 镜像 | `ckb/anythingllm:local`，`sha256:0364c7897d8d417817ad8a66e612a021f858f773eba84b2200af155614e1e1ce`（arm64），由 `upstream/anything-llm/docker/Dockerfile` 构建，耗时 5 分 17 秒 |
| mock 模型镜像 | `ckb/mock-llm:local`，`sha256:1127b287e80d5a2b72ed97f1a618ba243fd1070a1c4a789e26a7242173a476dc` |
| devbox 镜像 | `ckb/devbox:node24`，`sha256:4c3f868cf17db25fad6d5f5c894b37e65ed9f79d9a59c311b99a855cb69b60e0`（Node v24.22.3，reportlab 4.2.5，文泉驿微米黑字体） |
| 官方 CLI | anything-llm-cli `00fcd859`（v0.0.13），bun 1.3.10 构建为 node 目标 |

## 运行拓扑

| 服务 | 说明 | 主机端口 |
|---|---|---|
| `anythingllm` | 上游镜像；配置挂载自 `env/app.env`（固定 `JWT_SECRET`、`SIG_KEY`、`SIG_SALT`，`DISABLE_TELEMETRY=true`）；存储卷 `ckb_app_storage` | `127.0.0.1:13001` |
| `mock-llm-a` | 端点 A，模型 `ckb-alpha`；同时提供嵌入 `ckb-embed`。AnythingLLM 经 `generic-openai` 接入 | 无 |
| `mock-llm-b` | 端点 B，模型 `ckb-beta`。AnythingLLM 经 `litellm` 接入 | 无 |
| `devbox` | 运行 e2e、CLI 与播种脚本，经 `ckb-net` 按服务名访问以上服务 | 无 |

## 复现步骤

```bash
env/bin/vm-up          # 启动专属 VM
env/bin/app-init       # 生成 env/app.env 与 env/ckb.env（随机密钥与演示口令，已 gitignore）
env/bin/app-up         # 构建并启动应用栈，等待 /api/ping
env/bin/seed           # 幂等播种
cli/build.sh           # 构建官方 CLI
env/bin/e2e            # 运行冒烟与基线测试
env/bin/verify-isolation
```

播种（`demo/seed.mjs`）只调用上游已有的 HTTP 接口，依次完成：

1. 启用多用户，创建管理员 `admin`，以及普通用户 alice、bob。
2. 建立研发部（slug `rd`，成员 alice）和财务部（slug `finance`，成员 bob）两个工作区，并设置：
   - 聊天与 agent 模型都指向端点 A；
   - `chatMode=chat`；
   - 相似度阈值 0，topN 4。
3. 关闭 memory。
4. 把 `demo/docs/manifest.json` 中标记为播种的四份文档导入各自工作区：研发部 1 份 PDF 加 1 份 TXT，财务部同样各 1 份。每份文档含唯一暗号，PDF 中的暗号位于指定页。

重复运行播种只会报告"已存在"，不会产生重复数据。

## 冒烟结果

`env/bin/e2e` 中 `tests/e2e/00-smoke.test.mjs` 的 4 个用例全部通过：

| 用例 | 结果 |
|---|---|
| `/api/ping` 返回 `{"online":true}` | 通过 |
| 已处于多用户模式；admin、alice、bob 都能登录 | 通过 |
| Web 会话下，alice 只看到 `rd`，bob 只看到 `finance` | 通过 |
| alice 在研发部提问"值班交接口令是什么？"：回答由端点 A 生成；引用全部来自研发部文档，并包含 `RD-7731`；mock-llm-a 记录到一次查询向量化和一次聊天请求，聊天 prompt 含研发部 chunk，不含任何财务部暗号 | 通过 |

结论：上游的 Web 会话路径已经按工作区成员关系隔离，检索也限定在工作区的 namespace 内（检索前隔离成立）。

## 复现出的缺口（基线红测）

`tests/e2e/10-v1-leak-baseline.test.mjs` 断言的是期望的安全行为。在上游原代码上，这 3 个用例全部失败，测试中标记为 `todo`（预期失败，不影响套件退出码）。

测试所用的 key 是管理员通过 `/api/admin/generate-api-key` 生成、打算"发给 alice"的 key。上游只允许管理员生成 key，而且 key 不携带任何用户身份。

| 期望的安全行为 | 上游实际行为（测试输出） |
|---|---|
| alice 的 key 列出的工作区只包含 `rd` | `实际列出：finance, rd` |
| alice 的 key 向财务部提问应被拒绝 | `应被拒绝，实际 HTTP 200，泄露暗号：FIN-4402, FIN-5503` |
| 官方 CLI 用 alice 的 key 读取财务部应失败 | `CLI 应失败，实际退出码 0，输出：【mock:alpha/ckb-alpha】收到问题：本年度差旅报销审批编号是什么？。上下文标记：FIN-4402, FIN-5503` |

套件汇总：`tests 7 / pass 4 / fail 0 / todo 3`。

根因（源码见 ADR-0001 的证据矩阵）：

- `validApiKey` 只检查明文 secret 是否存在，不解析 key 属于哪个用户。
- `/v1` 路由直接用 `Workspace.get` 按 slug 取工作区，不校验成员关系。

所以只要持有任意一个 key，就能经 `/v1` 或官方 CLI 读取所有部门；这与上游 issue #6661 描述的问题一致。U4 让 key 绑定用户，U5 在 `/v1` 上执行成员校验。完成后去掉这 3 个用例的 `todo` 标记，它们必须转绿。

## 隔离检查

应用栈启动后运行 `env/bin/verify-isolation`：

- VM 只挂载本仓库；
- 唯一发布到主机的端口是 `127.0.0.1:13001`；
- 端口策略检查通过。

## 已知差异与说明

- 构建上下文中有上游测试留下的模型缓存（`server/storage/models/context-windows`、`pricing`，约 1.4 MB）。它们被上游 `.gitignore` 忽略，会随镜像复制进存储卷。这些只是价格与上下文窗口缓存，对本复现没有影响。
- 中文文件名上传后：
  - 文档的 `title` 保留中文原名；
  - 存储路径中的文件名部分被上游 slugify 成空串，形如 `custom-documents/.pdf-<uuid>.json`。
  
  这是上游行为，不影响引用显示（引用使用 `title`）。
- mock 模型不评估回答质量：回答只回显问题，并列出模型实际收到的上下文中出现的暗号。本记录中的结论都是工程行为结论。
