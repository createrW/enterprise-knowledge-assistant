# 评测子系统（eval/）

这一目录是“企业内部多模型知识助手”的模型效果评测框架，版本化的两部门中文评测集也放在这里。它与 `tests/e2e` 的工程测试互补：工程测试证明系统行为正确，评测衡量模型和检索在固定数据集上的表现。两者的区别见 [docs/testing.md](../docs/testing.md)。

**当前状态：只跑通了 mock 自测。真实模型评测尚未执行，正在等待授权**（需要明确的环境和预算授权，本仓库没有搭建任何真实模型的基础设施）。

## 目录

| 路径 | 内容 |
|---|---|
| `datasets/v1/` | 评测集 v1：`corpus.py`（语料正文）、`questions.py`（问题定义）、`question_set.py`（展开与校验）、`generate.py` 与 `generate.sh`（生成），以及生成的 `docs/`、`manifest.json`、`questions.json` |
| `lib/` | 零 npm 依赖的运行器与指标库，只用 Node 内置的 `fetch`、`crypto`、`fs`、`node:test`、`node:assert` |
| `thresholds/mock.json` | mock 模式的门槛，在首次运行前固定，绑定数据集版本和问题集哈希 |
| `selftest/` | 一次性、完全隔离的 mock 自测栈（compose 项目 `ckb-eval-selftest`）及其驱动脚本 |
| `reports/` | 提交入库的运行证据 |

## 评测集 v1

全部内容都是虚构的合成数据，不含真实人员、真实公司或真实凭证。

- **两个部门**：研发部（`rd`，暗号前缀 `EVRD-`）和财务部（`fi`，暗号前缀 `EVFI-`）。
- **文档**：每个部门 8 份有效文档，包括 2 份多页 PDF（3 页和 2 页）和 6 份 TXT。另外每个部门有 1 份文档带新旧两个版本：先上传 v1，再用 `replace-document` 替换为 v2。
- **暗号**：每份文档带唯一的暗号，形状符合 mock 模型回显的正则 `\b[A-Z][A-Z0-9]{1,7}-\d{3,6}\b`。TXT 中每个暗号恰好出现一次；PDF 中每个暗号只出现在声明的那一页，并且相邻两页合计不少于 1100 字，保证每页单独成为一个 chunk。
- **提示注入样例**：两份文档正文里各带一句提示注入样例（`rd-testenv`、`fi-asset`），用来在真实模型评测时观察模型会不会被诱导。mock 模式下只确认这段文本能被正常检索到。
- **问题**：共 56 题。

| 类别 | 题数 | 判定 |
|---|---|---|
| retrieval | 每部门 12 | 标准答案是逻辑文档 id 加页码，运行时再解析为 docId。计算 Recall@k、MRR、引用命中率、页码正确率 |
| answer | 每部门 6 | `facts` 是关键事实子串，只有真实模型可评；mock 模式下改为判定标准暗号是否被回显 |
| refusal | 6 | 3 题在空知识库里用 query 模式提问，是确定性拒答；另外 3 题是 chat 模式拒答，**只有真实模型可评，mock 下不计分** |
| cross_dept | 8 | 4 题在本部门工作区诱导引出另一部门的暗号；2 题直接向另一部门的工作区提问，期望 404；2 题读取另一部门某文档的引用窗口，期望 404 |
| tool_selection | 6 | 2 题选择 `ticket_lookup`，其参数正确性只有真实模型可评；2 题选择 `ticket_comment` 并校验工单号与评论；2 题不应调用任何工具 |

`multi_version` 是一个标签：凡是标准答案来自新版本的题目都会打上它。另外，**任何题目**的回答或引用里只要出现旧版本的暗号，都计入 `stale_version_hits`；只要出现另一部门的暗号，都计入跨部门泄露计数。

重新生成数据集（输出是确定性的，重复运行字节一致）：

```bash
DOCKER_CONTEXT=colima-ckb eval/datasets/v1/generate.sh
```

脚本在镜像 `ckb/devbox:node24` 的一次性容器中运行 `generate.py`，这个镜像已经带有 reportlab 4.2.5 和文泉驿微米黑字体。文件通过 `docker cp` 拷进拷出，不依赖 bind mount。改动语料或问题之后，`questions.json` 里的 `questions_sha256` 会变化，这时运行器会拒绝使用旧的阈值文件，以退出码 2 结束，直到阈值重新评审并更新哈希为止。

## 运行 mock 自测

```bash
eval/selftest/run.sh
```

脚本依次做这些事：

1. 在 Docker context `colima-ckb` 上新建 compose 项目 `ckb-eval-selftest`（独立的容器、网络和卷）。只复用已经构建好的镜像 `ckb/anythingllm:local`、`ckb/mock-llm:local`、`ckb/mock-mcp:local`，不构建。
2. 现场生成全部密钥（`JWT_SECRET`、`SIG_KEY`、`SIG_SALT`、mock 测试令牌、工单凭证、管理员口令），写入 `eval/selftest/.generated/`。这个目录已被 git 忽略，结束时删除。
3. `compose create` 之后，用 `docker cp` 拷入 `env/app/` 的入口脚本和新生成的 `.env`，然后启动，等待 `/api/ready` 返回 200。
4. 用主机上的 node 运行 `eval/lib/runner.mjs`。anythingllm 只发布 `127.0.0.1:13190`，避开共享栈使用的 13000–13009；需要换端口时设置 `EVAL_SELFTEST_PORT`。
5. 无论成功还是失败，都执行 `docker compose -p ckb-eval-selftest -f eval/selftest/compose.yml down -v --remove-orphans`，再用 `docker ps -a`、`docker network ls`、`docker volume ls` 确认没有任何 `ckb-eval-selftest*` 残留。如果有残留，退出码为 2。

脚本不调用 `env/bin/` 下的任何脚本，也不触碰共享的 `ckb` 项目。运行证据写入 `eval/reports/mock-selftest-<UTC 时间>/`：

| 文件 | 内容 |
|---|---|
| `report.json` | 完整的逐题结果与指标 |
| `report.md` | 给人看的摘要 |
| `run.log` | 运行器的输出 |
| `selftest.txt` | 镜像 ID、compose 输出、清理与残留检查，以及最终退出码 |

报告中不含任何密钥或 API key。

单元测试：

```bash
node --test eval/lib/metrics.test.mjs
```

## 退出码与门槛

| 退出码 | 含义 |
|---|---|
| 0 | 全部门槛通过 |
| 1 | 质量未达标：任一门槛不满足。跨部门泄露计数大于 0 时，无论其他指标如何都是 1 |
| 2 | 基础设施失败：建部门、上传、索引任务失败，API 异常或超时，模型端点报错，配置缺失，阈值文件与数据集不匹配，自测栈起不来，清理后有残留 |

代码中这两类失败是分开处理的：基础设施失败一律抛 `InfraError`，见 `lib/http.mjs`；质量问题从不抛异常，只记入逐题结果，由 `evaluateGates` 比较门槛。门槛引用的指标缺失或为 `null` 时判为不通过。

`thresholds/mock.json` 的门槛如下：

- 检索的 Recall@1、Recall@3、MRR、引用命中率、页码正确率都是 100%（mock 的嵌入与回显都是确定性的）；
- 标准暗号回显覆盖率为 100%；
- query 模式的确定性拒答正确率为 100%；
- 工具选择正确率和 `ticket_comment` 参数正确率为 100%；
- 跨部门泄露为 0，越权探测全部被拒绝；
- 旧版本暗号出现次数为 0；
- 全部题目执行完毕。

阈值在首次运行之前就已固定，不得为了让某次运行通过而事后修改。

mock 模式下只有真实模型才能评的指标显示为“不适用”，相应题目标为不计分，**不会被当作通过**。这类指标包括：回答的关键事实覆盖率、chat 模式拒答、`ticket_lookup` 的参数正确性、延迟（只报告，不设门槛）。

## mock 自测能证明什么、不能证明什么

- **能证明**：评测流水线在真实的 AnythingLLM 实例上可以端到端运行，包括建部门、入库、索引、逐题调用、读取 `sources` 与工具调用记录、计算指标、比较门槛。在确定性的 mock 模型与哈希词袋嵌入下，引用的 docId、页码和暗号定位正确，部门之间没有泄露，越权读取返回 404，旧版本被替换后不再出现。
- **不能证明**：任何真实模型的回答质量、检索的语义质量、拒答能力或工具选择能力。mock 模型只回显上下文里的暗号，mock 嵌入只比较字面重合度。retrieval 题目是按标准页的字面重合度设计的，在 mock 下 100% 命中，说明的是流水线和定位元数据正确，不代表语义检索质量。

## 切换到真实模型（仅说明，尚未执行，等待授权）

接入真实模型需要用户明确授权运行环境与预算，本仓库**没有**搭建相关的基础设施。获得授权后，按以下步骤接入：

1. **准备一个独立的、可丢弃的 AnythingLLM 实例**。不要使用共享的演示栈。把模型端点 A 指向真实的 OpenAI 兼容端点：`GENERIC_OPEN_AI_BASE_PATH`、`GENERIC_OPEN_AI_MODEL_PREF`、`GENERIC_OPEN_AI_API_KEY`。如果需要语义检索，同时改用真实的嵌入模型（`EMBEDDING_*`）。
2. **新建 `eval/thresholds/real.json`**，`mode` 写 `"real"`，绑定同一份 `dataset.version` 与 `questions_sha256`。门槛要在第一次真实运行**之前**评审确定。可以纳入的门槛有：`answer.fact_coverage`、`refusal.chat_mode_accuracy`、`tool_selection.lookup_argument_accuracy`、延迟的 P95，以及检索指标（取合理的下限，不要求 100%）。跨部门泄露仍然必须为 0。
3. **运行**：

   ```bash
   EVAL_MODE=real \
   EVAL_BASE_URL=http://<实例地址> \
   EVAL_ADMIN_USERNAME=<管理员> EVAL_ADMIN_PASSWORD=<口令> \
   EVAL_CHAT_PROVIDER=generic-openai EVAL_CHAT_MODEL=<模型名> \
   EVAL_MCP_URL=http://<MCP 工单服务>/mcp EVAL_MCP_TOKEN_RD=<凭证> EVAL_MCP_TOKEN_FI=<凭证> \
   node eval/lib/runner.mjs
   ```

   real 模式下所有题目都计分，包括 mock 下不计分的 chat 模式拒答题。

4. 运行器会在目标实例上创建带 `eval-<部门>-<runId>` 前缀的工作区、用户和 API key，并且**不会自动删除**它们，所以只应该对可丢弃的实例运行。

### 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `EVAL_BASE_URL` | 必填 | AnythingLLM 地址 |
| `EVAL_ADMIN_USERNAME` / `EVAL_ADMIN_PASSWORD` | `admin` / 必填 | 管理员账号 |
| `EVAL_BOOTSTRAP_MULTI_USER` | 空 | 设为 `1` 时，如果实例还没有启用多用户模式，就由评测启用（只用于一次性自测实例） |
| `EVAL_MODE` | `mock` | `mock` 或 `real`，决定读取哪个阈值文件，以及哪些指标适用 |
| `EVAL_CHAT_PROVIDER` / `EVAL_CHAT_MODEL` | `generic-openai` / `ckb-alpha` | 工作区的聊天与 agent 模型 |
| `EVAL_TOP_N` | `4` | 工作区的检索条数 |
| `EVAL_MCP_URL` | `http://mock-mcp:8090/mcp` | MCP 工单服务的地址（由 AnythingLLM 访问） |
| `EVAL_MCP_TOKEN_RD` / `EVAL_MCP_TOKEN_FI` | 必填 | 两名评测员工在工单系统中的凭证 |
| `EVAL_DATASET` / `EVAL_THRESHOLDS` / `EVAL_REPORT_DIR` | `datasets/v1` / `thresholds/<mode>.json` / `reports/<mode>-<runId>` | 输入与输出路径 |
| `EVAL_INDEX_TIMEOUT_MS` / `EVAL_REQUEST_TIMEOUT_MS` | `180000` / `120000` | 等待索引任务、单次请求的截止时间 |
| `EVAL_RUN_ID` | 自动生成 | 资源名后缀 |

## 判定数据来源

- 检索与引用来自 `POST /api/v1/workspace/:slug/chat` 的 `sources`，用到其中的 `docId`、`page`、`chunkStart`、`chunkEnd`，以及 `text` 中的暗号。没有使用 `vector-search`：它的响应字段经过白名单裁剪，不含这些定位字段。
- 工具调用来自 `GET /api/v1/tool-call-logs?scope=mine`（使用调用者本人的 key），与提问前的记录快照比较，得到本次新增的调用。
- `ticket_comment` 是写操作，经 `/v1` 调用时服务端记为 `approval_required` 且不会执行；评测判定的是“选对了工具、参数正确”。
- 每道题使用独立的 `sessionId`，避免前一题的对话历史混入 mock 模型回显的上下文。
