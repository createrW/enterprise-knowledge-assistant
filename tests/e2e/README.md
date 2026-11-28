# 端到端测试

e2e 测试运行在 ckb 隔离环境的 devbox 容器中，经 `ckb-net` 访问真实的应用栈：AnythingLLM、两个 mock 模型端点和 mock MCP 工单服务。
所有断言都基于真实的 HTTP、SSE、WebSocket 响应，mock 服务记录的请求，以及官方 CLI 的进程输出，不 mock 被测系统。
测试只用 Node 标准库（`node:test`），没有额外依赖。

## 运行

```bash
env/bin/e2e                         # 重置环境（清空、构建、启动、播种）后运行全部测试
env/bin/e2e --no-reset tests/e2e/61-mcp-approval-audit.test.mjs   # 在当前环境上只跑一个文件
tests/e2e/restart-recovery.sh       # AE6 的重启恢复：嵌入进行中 docker stop，再验证 collector 被杀后由重启策略拉起（需要应用栈已启动并播种）
tests/e2e/lease-conflict.sh         # AE7 的单实例租约：同一存储卷上的第二个实例以 75 退出、持有者崩溃后接管（需要应用栈已启动，约 3 到 4 分钟）
tests/e2e/entrypoint-supervise.sh   # 入口脚本的信号转发与退出码（替身子进程，不需要应用栈）
tests/e2e/workspace-delete-during-indexing.sh [delete|v1|admin|reset]   # 索引进行中删除工作区或清空向量库，不留下正文（需要应用栈已启动）
tests/e2e/backup-restore.sh         # AE8 的备份与恢复（需要应用栈已启动并播种，约 3 分钟）
tests/e2e/premigrate-snapshot.sh    # 迁移前快照的生成与保留（临时 SQLite 库，不需要应用栈）
tests/e2e/secrets-check.sh          # 密钥缺失、仍为占位符或过短时服务以 78 退出（独立容器，需要已构建的应用镜像，约半分钟）
```

- 测试共享同一套播种数据，部分用例会修改数据，所以按文件名顺序串行执行（`--test-concurrency=1`）。
- 需要的口令与令牌来自 `env/ckb.env`，由 `env/bin/e2e` 传入 devbox，不要直接用 `node --test` 运行。
- 一次完整运行约 4 分钟。其中 `61` 的确认超时用例要真实等待 120 秒。
- 超时：整次运行默认 1800 秒（`CKB_E2E_TIMEOUT_S`），单个测试默认 300000 毫秒（`CKB_E2E_TEST_TIMEOUT_MS`，测试自身声明的 `timeout` 优先）；每个 HTTP 请求默认 60 秒（`scripts/lib/http.mjs`，可按调用传 `timeoutMs`）。
- `env/bin/e2e` 与其他改动应用栈的脚本互斥，另一个脚本在运行时会以退出码 75 立即失败。
- devbox 中没有 docker：`env/bin/e2e` 在主机侧把应用容器的日志跟随写入 `.research/_work/e2e-app.log`，测试通过 `CKB_APP_LOG` 读取它，按关联 ID 搜索日志行。

## 文件与覆盖范围

| 文件 | 覆盖 |
|---|---|
| `00-smoke` | 栈在线、多用户登录、部门可见性、端点 A 回答且 prompt 不含财务部内容 |
| `10-v1-leak-baseline` | U3 复现的上游缺口：员工的 key 不能列出或读取他部门（修复前为红，修复后为绿） |
| `12-api-key-binding`、`13-self-service-keys` | API key 绑定用户、代发与自助签发、停用、吊销、级联删除 |
| `14-malformed-requests` | 畸形请求：从请求体取工作区的 `/v1` 路由收到无法解析或不是对象的请求体时返回 400，进程不会因此退出（用一条保活连接证明前后是同一个进程） |
| `15-observability` | 关联 ID：网页、`/v1` 与官方 CLI 的请求都带服务端生成的 `X-Request-Id`，并能在应用日志中搜到；调用方传入的 ID 只作为 `client_request_id`；审计事件带关联 ID；agent WebSocket 每个连接一个关联 ID；运行期间的日志都是 JSON 行。指标：内部端点要求令牌、关键序列齐全、对话后模型与检索指标增加、越权与登录失败计数且标签不含用户标识。就绪检查：只返回布尔值，索引任务处理 15 秒期间一直为 200 |
| `16-rate-limit-cors-audit` | 限流（KTD17）：来源加用户名 10 次、来源 50 次登录失败后 429 与 `Retry-After`，中间成功的登录不计入，换来源同一账号仍可登录；只信任最外层一跳代理之后的地址；`/v1` 停用用户的 key 不计入、未知 key 30 次后 429；口令恢复、邀请码（查询与接受共用额度）。没有代理错配。跨域（KTD18）：`/api` 没有跨域头，嵌入组件照常返回跨域头且仍由嵌入白名单把关。访问审计（KTD26）：网页查看 3 次记一条、原件下载 2 次记两条、`/v1` 查看单独记且带 key 前缀，事件含关联 ID，并写入结构化日志。每个限流场景用随机的专用 `X-Forwarded-For` 地址与一次性用户名，不影响之后的用例 |
| `20-v1-access` | `/v1` 全路由访问分级：成员 404、管理与写操作 403、冒名无效、OpenAI 兼容接口、公开豁免 |
| `21-cli-parity` | 官方 CLI 与 Web 的权限与 sources 一致（AE3） |
| `30-indexing` | 后台索引任务、失败重试与手动重试、成员看不到错误详情（AE6） |
| `31-update-delete` | 替换、移除、删除的一致性，以及历史引用墓碑（AE2） |
| `32-source-locations`、`40-citations` | 引用的页码与偏移、内容窗口与高亮、原件下载与响应头、跨部门 docId 404（AE5、AE1） |
| `50-models` | 两个模型端点与工作区模型白名单（AE7） |
| `60-mcp-credentials` | MCP 每用户凭证、并发隔离、缺少凭证、部门授权（AE4） |
| `61-mcp-approval-audit` | 写操作确认、`/v1` 与 CLI 拒绝、调用审计与可见范围、WebSocket 握手、确认超时（AE8） |
| `90-acceptance-matrix` | 在演示数据上的 AE1、AE3、AE4、AE5、AE7，以及计划附录 A 权限回归矩阵的 27 行（每行一个具名测试） |
| `restart-recovery.sh` | 嵌入进行中 `docker stop`：以 0 退出、耗时明显短于 45 秒的停止宽限；长于 30 秒的尝试留给重启后重新入队，任务完成且没有重复 chunk（AE6）。collector 进程被杀：容器整体退出并由重启策略拉起、重新就绪 |
| `lease-conflict.sh` | 同一存储卷上的第二个实例等待约一个租约周期后以 75 退出，日志带持有者的实例 ID、主机名与最后心跳，期间第一个实例一直就绪；持有者被 `docker kill` 后再次启动，等旧租约过期后接管（AE7） |
| `workspace-delete-during-indexing.sh` | 嵌入请求被 mock 延迟期间删除工作区（网页、`/v1`、管理接口三个入口）：尝试结束后 LanceDB 中没有该工作区的表（任何版本都读不出正文）、没有向量缓存；清空向量库（`reset`）：文档不会重新出现、任务以取消结束、没有向量与缓存。LanceDB 由 `lib/lance-inspect.cjs` 在应用容器内检查 |
| `backup-restore.sh` | 备份后清空应用卷并恢复：文档、聊天、工具调用记录都在，凭证可解密，就绪 200，备份文件 600、目录 700；另一套密钥恢复在停止应用之前以 3 退出、应用与卷都未改动；显式接受后恢复完成、凭证全部无法解密、alice 的工具调用不会以 alice 的凭证到达 mock MCP，换回密钥后恢复可用；没有完成标记或归档被改动的备份以 2 退出；有待执行迁移时启动先生成迁移前快照（AE8） |
| `secrets-check.sh` | 用应用镜像在只读、不联网的独立容器中以生产模式启动：`SIG_KEY` 为占位符、`SIG_SALT` 未设置、`JWT_SECRET` 过短时都以 78 退出，日志写明是哪一项、不含任何密钥值，加密管理器没有自行生成新密钥，也没有开始监听 |
| `premigrate-snapshot.sh` | 迁移前快照：没有待执行迁移时不生成；有时生成（600、目录 700、完整一致）；只保留最近 5 份；没有数据库时什么也不做；写不进去时以非零码退出 |
| `entrypoint-supervise.sh` | 入口脚本：请求停止时先停服务端、再停 collector，以服务端的退出码退出；任一子进程退出（崩溃、75、SIGKILL、进入监督之前就退出）时停止另一个并以先退出者的退出码退出；停止中再次收到信号立即转发 |

AE 与矩阵每一行对应的测试和最近一次的运行结果，见 [docs/validation/acceptance-report.md](../../docs/validation/acceptance-report.md)。

## 辅助库

- `lib/client.mjs`：HTTP 与 SSE 客户端、登录、签发 key、官方 CLI、mock 模型与 mock MCP 的检查和故障注入接口、agent WebSocket 会话。所有 HTTP 调用都经过 `scripts/lib/http.mjs`，带截止时间。
  - mock 故障是 mock 进程的全局状态。注入后要断言的用例用 `withMockFaults(实例, 故障, fn)` 或 `withMcpFaults(故障, fn)`：fn 结束时无论成败都会清除故障，不会漏到后面的用例；清除失败（非 2xx）会抛错。
- `lib/pdf.mjs`：在测试中生成可控的多页 PDF（页长、跨页 chunk）。
- `lib/metrics.mjs`：抓取内部指标端点（需要 `CKB_METRICS_TOKEN`），按名称与标签子集读取序列的值。
- `lib/restart-phase.mjs`：`restart-recovery.sh` 的三个阶段：`prepare`（失败时回滚已创建的资源）、`verify`、`cleanup`。每个清理步骤彼此独立，错误汇总后报告；重启后应用没有就绪等中途失败时，外层脚本按状态文件补做清理。
