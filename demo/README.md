# 演示数据

> 公网在线演示环境已播种中英双语全量语料并开放免密多角色体验：**<https://kb.kskb1.me>**（部署与每日自动快照回滚配置见 [`docs/operations/cloud-demo-azure-cloudflare.md`](../docs/operations/cloud-demo-azure-cloudflare.md)）。

`env/bin/seed` 通过 AnythingLLM 的 HTTP API 播种一套完整的演示场景，可以重复执行：已有的部分保持不变，缺的部分补齐。

播种的两条护栏：

- 只对本项目的演示栈执行（`CKB_BASE_URL` 的主机名为 `anythingllm` 或 `ckb-anythingllm`）。确实要播种其他实例时，必须加 `--allow-target=<主机名>`，主机名与目标一致才放行。
- 播种创建的账号在个人简介开头带 `[ckb-demo-seed]` 标记。重复播种只同步带标记账号的口令、角色与停用状态；遇到不带标记的同名账号时报错退出，不改动它。

`env/bin/app-up` 在实例就绪后立即调用 `env/bin/seed --multi-user-only` 启用多用户模式，缩短新实例处于单用户无口令状态的时间。
`env/bin/app-reset` 会先清空应用存储，再启动并播种，得到一个全新的演示环境。
`env/bin/e2e` 默认也先执行这一步。

演示路线（按角色逐步操作）见 [docs/demo.md](../docs/demo.md)；本文只说明播种了什么，以及这些数据如何与测试对应。

## 播种内容

| 项目 | 内容 |
|---|---|
| 运行模式 | 多用户模式；关闭记忆（`memory_enabled = false`） |
| 用户 | 管理员 `admin`；研发部员工 `alice`；财务部员工 `bob`。口令在 `env/ckb.env` 中，由 `env/bin/app-init` 随机生成 |
| 工作区（部门） | `rd`（研发部，成员 alice）；`finance`（财务部，成员 bob）。slug 固定，显示名为中文 |
| 聊天与 agent 模型 | 默认模型 A：`generic-openai / ckb-alpha`，即 mock-llm-a |
| 模型白名单 | 研发部可选 A 与 B（`litellm / ckb-beta`，即 mock-llm-b）；财务部只允许 A |
| MCP 服务 | `tickets`（mock 工单系统，streamable HTTP）。每用户凭证经 `Authorization: Bearer` 传入；`ticket_lookup` 为只读，`ticket_comment` 每次都要在 Web 中确认 |
| 部门工具授权 | 研发部、财务部都授权 `tickets` |
| 工具凭证 | alice、bob 各自配置本人的 mock 工单系统凭证（`env/ckb.env` 中的 `CKB_MCP_TOKEN_ALICE` 与 `CKB_MCP_TOKEN_BOB`）。管理员不配置，用来演示"缺少凭证" |
| 演示 API key | alice、bob 各一把绑定本人的 key，用于官方 CLI 演示，写入 `env/demo-keys.env`（已被 git 忽略，权限 600）。重复播种时，仍然有效的 key 保持不变；环境重置后自动重新签发 |
| 文档 | 见下表。播种时逐个等待后台索引任务成功，再报告完成 |

## 文档与暗号

`demo/docs/` 下的文档由 `demo/make-docs.py` 生成，输出是确定性的：

```bash
env/bin/dx /opt/ckb-py/bin/python demo/make-docs.py
```

每份文档都含有唯一的"暗号"。测试通过暗号判断哪些内容进入了检索结果、模型上下文和引用。`demo/docs/manifest.json` 记录每个暗号所属的部门，以及它在 PDF 中的页码。

| 文档 | 部门 | 是否播种 | 暗号（页码） | 用途 |
|---|---|---|---|---|
| `研发部值班手册.pdf`（3 页） | 研发部 | 是 | RD-7731（第 2 页）、RD-7733（第 3 页） | 引用页码、查看器高亮、原件下载 |
| `接口规范.txt`（第一版） | 研发部 | 是 | RDV1-1001 | 更新与删除 |
| `接口规范.txt`（第二版，`rd-api-spec-v2.txt`） | 研发部 | 否 | RDV2-2002 | 演示"上传新版本"替换第一版 |
| `财务报销制度.pdf`（2 页） | 财务部 | 是 | FIN-4402（第 2 页） | 跨部门不泄露 |
| `预算编制说明.txt` | 财务部 | 是 | FIN-5503 | 跨部门不泄露 |

上游默认按 1000 字切分 chunk。生成脚本会校验 PDF 中相邻两页合计不少于 1100 字。这样每一页都单独成为一个 chunk，不会出现跨页 chunk，引用的页码就是暗号所在页；代价是查看器高亮的是整页。跨页 chunk 与页内高亮的行为，由 e2e 中代码生成的 PDF 覆盖（`tests/e2e/32-source-locations.test.mjs`、`tests/e2e/40-citations.test.mjs`）。

## 与测试的关系

- `tests/e2e/00`–`21` 与 `90-acceptance-matrix` 直接使用播种的部门、用户与文档；其余 e2e 文件自建临时工作区，结束时清理。
- `tests/e2e/90-acceptance-matrix.test.mjs` 的 AE 部分也会检验播种配置本身：AE4 使用播种的 MCP 服务与个人凭证，AE5 使用演示 PDF 的第 2 页，AE7 使用财务部的模型白名单。
- 测试只读取 `env/ckb.env`；`env/demo-keys.env` 仅供人工演示使用，测试会自行签发并删除 key。
