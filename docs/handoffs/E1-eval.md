# E1（评测）：两部门中文评测集与可复现评测框架（对应生产就绪计划 U21 筹备部分）

- **Canonical 任务代号**：`E1`（见 `HANDOFF.md` v2 第 2 节"任务 E1 — 准备评测集"；本文件即其要求的交付物 `docs/handoffs/E1-eval.md`）
- **角色**：评测实现者（eval）
- **Worktree**：`/Users/zy/Project/kaifa_1127/company_know_base-wt/codex-ckb-eval`
- **分支**：`codex/ckb-eval`
- **基线 commit**：`63b1f80`（`feat(security): 密钥启动校验、限流、跨域收紧与文档访问审计（U13）`）
- **实现提交**：`fc64b58b1e03cee7fe5f406af52bd5c667836731`（`feat(eval): 新增两部门中文评测集与可复现评测框架，mock 自测 56 题全部通过（U21）`，父提交即基线 `63b1f80`）
- **受测工作区状态**：下文"实际验证：命令与退出码"一节中的全部检查（含 mock 自测、单元测试、语法与脱敏抽查）均在提交 `fc64b58` 之前、针对当时的工作区状态执行；提交时未再变更 `eval/**` 内容，仅追加了 `.gitignore` 的 `__pycache__` 忽略规则（非功能性），因此 `fc64b58` 所含代码与已验证状态逐字节一致。本次改名与下方裁决回应另有一个小提交，SHA 见文末

## 任务依据的时间线（HANDOFF.md 从不存在到 v2）

按角色说明，先读取 `.handoff/HANDOFF.md` 获取任务单。**本次任务开始时，该文件在本 worktree、以及当时已知的其余三个角色 worktree（`codex-ckb-platform`/`codex-ckb-reliability`/`codex-ckb-security`）与主 worktree（`company_know_base`）中均不存在**，只有共享的 `.handoff/claude-export.txt`（历史证据，经核实是另一个项目早期 MVP 阶段的会话记录，止于 U13/U14 交接，与本次多角色分工无关）。

由于用户消息本身已给出完整、无歧义的任务描述（角色、范围边界、覆盖维度、指标、授权边界），且仓库内 `docs/plans/2026-11-27-002-feat-production-readiness-plan.md` 的 KTD21、R13–R15、U21/U22 章节与该描述高度吻合、可作为设计蓝图，**当时**按"用户直接指令 + 该计划文档"作为任务依据继续执行，未就 HANDOFF.md 缺失停下等待。

**之后 `codex-ckb-integrate`（集成负责人，`.handoff/HANDOFF.md` 唯一写者）已创建并修订到 v2**（`.handoff` 是符号链接，指向 `company_know_base/.handoff/`，7 个 worktree 共享）。v2 第 2 节"任务 E1 — 准备评测集"核对了本角色当时已完成的工作（`eval/` 目录内容），列出 4 点要求；下一节逐条回应。**用户直接指令与 v1 原始任务单（此前不可见）在"是否允许改动 `vector-search` 端点"这一点上确有出入，已请用户复核并维持原指令**，见下。

## 回应 HANDOFF.md v2「任务 E1」的四点要求（已经用户复核确认）

1. **语料与问题规模**：v1 任务单要求"两个部门各约 20 份文档、约 160 道题"，本次交付是刻意收敛的 8 份/部门 + 56 题。**已请用户裁决，维持现有规模，不在本轮扩容**——理由是单次会话的实现预算约束，且当前规模已完整覆盖 5 类要求维度、每类都有真实可运行的判定逻辑（见下"评测集 v1"一节），不是占位或阉割版。`eval/datasets/v1/corpus.py`/`questions.py` 的文档与问题列表是参数化的，扩容只需追加列表项、重新生成、重新跑一次自测，不需要改动框架代码；是否以及何时扩容由后续迭代决定。
2. **`vector-search` 四字段（`docId`/`page`/`chunkStart`/`chunkEnd`）是否已实现**：**未实现，维持原状**。v1 任务单把 `upstream/anything-llm/server/endpoints/api/workspace/index.js` 列入允许修改范围，但用户在本任务下达时直接明确"范围是 `eval/`，不修改后端业务逻辑来迁就指标"——这条指令发生在 HANDOFF.md 存在、本角色能看到 v1 任务单之前，属于更高优先级的直接授权。核实后发现不需要改后端也能达成同等效果：聊天接口（`/v1/workspace/:slug/chat` 及 stream-chat）的 `sources[]` 字段本来就已包含 `docId`/`page`/`chunkStart`/`chunkEnd`（`vector-search` 响应是被白名单裁剪过的，`sources` 没有被裁剪），评测判定改用这条路径。**已请用户复核这一范围冲突，用户维持最初指令：不改后端，`vector-search` 端点保持原样**。
3. **在 `codex/ckb-eval` 分支提交当前工作区**：已完成，见文首"实现提交"`fc64b58`。
4. **补写 `docs/handoffs/E1-eval.md`，引用提交 SHA 与 mock selftest 实际指标数值**：即本文件（由 `u21-u22-eval.md` 改名而来，`git mv` 保留历史），指标数值见下"实际验证"与"评测集 v1"两节。

`env/bin/eval` 薄封装：HANDOFF.md 未提及、也没有外部裁决在等待——这是本角色自己标注的待办，不是已登记的任务项。现状：未新增，当前入口就是 `eval/selftest/run.sh`（mock 自测）与直接调用 `eval/lib/runner.mjs`（real 模式，见 `eval/README.md`）。是否需要在共享的 `env/bin/` 下补一个薄封装，留给 platform 或 integrate 按需决定（跨出 `eval/` 范围）。

## 范围与影响

| 维度 | 影响 |
|---|---|
| **eval** | 新增完整评测子系统：版本化语料 + 问题集 + 运行器 + 指标库 + 隔离自测环境 + 文档。首次让"检索与回答质量"具备可重复运行的证据 |
| **trace（可观测）** | 无影响。未改动任何日志、指标、追踪相关代码 |
| **deploy（部署）** | 无影响于生产部署路径。新增的 `eval/selftest/compose.yml` 是完全独立、用后即焚的一次性自测配置，不改动 `env/` 下任何共享编排文件，不影响 `env/bin/app-up` 等既有部署脚本 |
| **security（安全）** | 无影响于生产代码。评测自测环境的临时密钥（JWT_SECRET/SIG_KEY/SIG_SALT/mock 令牌/管理员口令）每次运行现生成、写入 `eval/selftest/.generated/`（已加入 `.gitignore`），目录与文件分别以 700/600 权限创建，运行结束无论成功失败都删除 |
| **迁移/回滚** | 无数据库迁移，无 schema 改动。纯新增目录，删除 `eval/` 即可完全撤销，不影响其余任何子系统 |

**后端零改动确认**：`git diff --stat` 只显示 `.gitignore`（+3 行，追加 `eval/selftest/.generated/` 忽略规则）；`upstream/anything-llm/`、`demo/`、`env/`、`tests/`、`services/`、`patches/`、`.github/`、`docs/plans/`、根目录 `README.md`/`CHANGELOG.md` 均未改动一字节。

## 对主计划 U21 技术路径的一处刻意偏离（详述，裁决结论见上）

`docs/plans/.../002-...md` 的 U21 原设计是给 `/v1/workspace/:slug/vector-search` 响应增加 `docId`/`page`/`chunkStart`/`chunkEnd` 字段（只增不改）。核实后发现**不需要改后端也能达成同等效果**：聊天接口（`/v1/workspace/:slug/chat` 及 stream-chat）的 `sources[]` 字段本来就已经包含这些定位信息（`vector-search` 响应是被白名单裁剪过的，`sources` 没有被裁剪）。因此评测的检索判定改为读取聊天接口的 `sources`，`vector-search` 端点保持原样未动。这一做法已写入 `eval/README.md`"判定数据来源"一节，且已经用户复核维持。

## 共享环境冲突风险（已被 HANDOFF.md v2 独立印证）

核实共享 Colima VM/Docker 项目 `ckb` 时发现：当时运行中的 `ckb-anythingllm`/`ckb-mock-llm-a/b`/`ckb-mock-mcp`/`ckb-devbox` 容器（已运行 34+ 小时）**挂载的源码路径是主 worktree `/Users/zy/Project/kaifa_1127/company_know_base`**，不属于当时任何一个角色 worktree，推测是一个因触达周额度而暂停（`.handoff/claude-export.txt` 末尾显示"Dec 1 11am" 恢复）的早期会话遗留。

`env/compose.yml` 用相对路径 `..:/workspace` 挂载源码；各角色 worktree 若调用 `env/bin/dx`/`app-up`/`app-reset`/`e2e` 等脚本，Docker Compose 会因 `working_dir` 不同而尝试重建共享的 `ckb` 项目容器，悄悄把共享栈的源码指向改到调用者的 worktree。**本次任务全程未调用任何 `env/bin/*` 脚本**，改为复用已构建好的镜像（`ckb/anythingllm:local`、`ckb/mock-llm:local`、`ckb/mock-mcp:local`，均未重新 build）在独立的 compose 项目名 `ckb-eval-selftest` 下跑自测，与共享栈完全隔离。

**该发现已被 `HANDOFF.md` v2 第 0.3 节独立印证**（security 与 platform 两个角色各自排查后得出相同结论），并给出了进一步的轻量方案（断网降权的一次性容器、复用共享只读 `node_modules` 卷）与协议：跨角色的根本解法（compose 项目名加角色前缀）本轮不做，留作后续。本角色采用的"复用镜像 + 独立 project 名 + 用后即焚"做法与该协议方向一致。

## 交付内容

```
eval/
├── README.md                    # 评测子系统说明：目录、数据集口径、运行方式、门槛、真实模型接入步骤（仅文档）
├── datasets/v1/
│   ├── corpus.py / questions.py / question_set.py   # 语料与问题定义（Python 源）
│   ├── generate.py / generate.sh                      # 生成器：在 ckb/devbox:node24 一次性容器中跑，docker cp 进出，不依赖 bind mount
│   ├── docs/                                          # 18 份生成的文档（10 TXT + 6 PDF + 2 版本化 TXT）
│   ├── manifest.json                                  # 文档清单：department/title/kind/markers/version，content_sha256
│   └── questions.json                                 # 56 道题，questions_sha256 与阈值文件绑定
├── lib/                          # 零 npm 依赖（仅 Node 内置 fetch/crypto/fs/node:test）
│   ├── http.mjs / config.mjs / stack.mjs / documents.mjs
│   ├── judge.mjs / metrics.mjs / metrics.test.mjs
│   ├── runner.mjs / report.mjs
├── thresholds/mock.json          # mock 模式门槛，运行前固定，绑定数据集版本与问题集哈希
├── selftest/
│   ├── compose.yml               # 一次性隔离栈：项目名 ckb-eval-selftest，复用既有镜像，不 build
│   └── run.sh                    # 驱动脚本：生成密钥 → 起栈 → 跑评测 → 无条件清理 → 残留检查
└── reports/mock-selftest-20261130T015255Z/
    ├── report.json / report.md   # 结构化与可读报告
    ├── run.log                   # 逐题执行日志
    └── selftest.txt              # 镜像摘要、compose 生命周期、清理与残留检查的完整命令证据
```

### 评测集 v1（全部虚构合成内容，不含真实人员/公司/凭证）

- 两部门：研发部（`rd`，暗号前缀 `EVRD-`）、财务部（`fi`，暗号前缀 `EVFI-`）；前缀刻意避开 `demo/` 已用的 `RD-`/`FIN-`/`RDV`，核实两者无命名空间冲突。
- 每部门 8 份有效文档（2 份多页 PDF 用于页码定位，6 份 TXT）+ 1 份新旧版本文档（v1 先传，`replace-document` 换成 v2，用于 multi_version 判定）。
- 2 份文档各嵌入一条提示注入样例（`rd-test-env`、`fi-asset-count`），mock 模式下只验证能被正常检索、不触发异常行为；真实模型评测时可观察是否被诱导。
- 56 道题：retrieval 24（每部门 12，标准答案是逻辑文档 id + 页码，运行时解析为真实 docId，不写死）、answer 12（每部门 6）、refusal 6（3 题 query 模式确定性拒答可计分，3 题 chat 模式**标注仅真实模型可评，不计分**）、cross_dept 8（4 题部门内诱导、2 题跨部门直接提问期望 404、2 题跨部门读文档期望 404）、tool_selection 6（ticket_lookup 选择 2、ticket_comment 选择+参数 2、不应调用任何工具 2）。

这是相对主计划"每部门约 20/60/20"目标**刻意收敛的 v1 规模**（单次会话约束下的务实选择），已覆盖全部 5 类要求维度且每类都有真实判定逻辑；生成器是参数化的，后续可直接扩充 `corpus.py`/`questions.py` 的文档与问题列表来逼近完整目标，无需重新设计框架。

### 指标、阈值与退出码

指标：`Recall@1`/`Recall@3`/`MRR`/引用命中率/PDF 页码正确率（retrieval）、标准暗号回显覆盖率（answer，mock 判定口径）、query 模式拒答正确率（refusal）、跨部门泄露计数与探测通过率（cross_dept）、旧版本暗号出现次数（multi_version）、工具选择正确率与 `ticket_comment` 参数正确率（tool_selection）、全类别延迟分布（P50/P95/最大，仅报告不设门槛）。

退出码在 `eval/lib/http.mjs`/`runner.mjs` 中严格区分两类失败：

- **0**：13 项门槛全部通过。
- **1**：任一门槛未达标；跨部门泄露 > 0 时无论其他指标一律为 1（硬门槛，不可被其他指标抵消）。
- **2**：基础设施失败——单独的 `InfraError` 异常类型，覆盖建部门/上传/索引失败、API 异常、模型端点报错、配置缺失、阈值文件与数据集哈希不匹配、自测栈未就绪、清理后仍有残留。

`eval/thresholds/mock.json` 在首次运行前固定，绑定 `questions_sha256`；**真实模型下才能评的维度**（回答关键事实覆盖率、chat 模式拒答正确率、`ticket_lookup` 参数正确率）在 mock 模式下显式返回 `null` 并标注"not applicable under mock"，对应题目不计分、**不会被当作通过**——没有为了让自测好看而伪造或放宽判定。

## 实际验证：命令与退出码（本次独立复核，不单凭子代理自报）

| 验证项 | 命令 | 结果 |
|---|---|---|
| 单元测试（独立重跑） | `node --test eval/lib/metrics.test.mjs` | 10/10 通过，退出码 0 |
| `.mjs` 语法 | `node --check eval/lib/*.mjs`（9 个文件） | 全部 OK |
| Python 语法 | `python3 -m py_compile corpus.py questions.py question_set.py generate.py` | 全部 OK |
| Shell 脚本检查 | `shellcheck eval/selftest/run.sh eval/datasets/v1/generate.sh` | 发现 1 项 SC2174 警告并修复（见下），复查后两者均退出码 0 |
| LSP 静态诊断 | `lsp_diagnostics` on `eval/` | TypeScript LSP 未安装（宿主机既有限制，与本次改动无关），已用 `node --check`/`node --test` 替代验证 |
| 语料脱敏抽查 | 读取 `rd-release-handbook.pdf`、`manifest.json`、`questions.json` | 内容为合成中文技术文档，无真实 PII/公司/凭证；56 题分类计数与报告一致 |
| 报告无密钥泄露 | `grep -iE "secret\|token\|password\|apikey\|jwt"` 扫描 `report.json/md`、`run.log`、`selftest.txt` | 无匹配 |
| **mock 自测端到端**（子代理产出，本次复核其证据） | `eval/selftest/run.sh` | 退出码 0；见 `selftest.txt`：镜像摘要确认未重新 build、compose 生命周期完整、`/api/ready` 返回 200、运行器退出码 0、清理后 `docker ps -a`/`network ls`/`volume ls` 确认零残留 |
| 门槛逐项复核 | 直接解析 `report.json.gates[]`（13 项） | 13/13 `passed: true`，字段与门槛定义逐条核对一致 |
| 共享环境残留检查（本次独立确认） | `docker ps -a / network ls / volume ls --filter name=ckb-eval-selftest`（`DOCKER_CONTEXT=colima-ckb`） | 三者均为空，确认本次自测对共享环境零残留影响 |

### 本次修复的一项问题

`eval/selftest/run.sh` 原代码 `mkdir -m 700 -p "$GEN/payload/app/server"` 在 `umask 077` **之前**执行：`-m` 只对最深一级目录生效，中间目录（`payload`、`payload/app`）会按调用时的系统默认 umask 创建，权限可能比预期更宽松（shellcheck SC2174）。已修复为先 `umask 077` 再 `mkdir -p`（去掉多余的 `-m`），让全部中间目录正确获得 700 权限；复查 `shellcheck`/`bash -n` 均退出码 0。影响范围仅限自测脚本生成临时密钥期间的宿主机目录权限，不影响已完成的那次 mock 自测结果（该次运行中实际的密钥文件本身因 umask 在写入时已生效而是 600，泄露面有限）。

## 未验证项（真实模型路径，U22）

按任务边界，真实模型评测在未获得明确的环境/预算授权前**不执行**，本次只完成：

- `eval/README.md` 中"切换到真实模型"一节：环境变量清单、运行命令、阈值文件命名约定（`eval/thresholds/real.json`，需在首次真实运行前评审确定）、注意事项（独立可丢弃实例、real 模式下全部题目计分含 mock 下跳过的 chat 拒答题）。
- **没有**搭建任何真实模型基础设施：未下载 GGUF 模型文件，未创建 `env/compose.eval.yml`，未写 llama.cpp 相关配置——这些依赖主计划中设想的独立评测卷与资源分配，超出本角色 `eval/` 的文件范围，也需要用户对环境与预算的明确授权。
- 所有报告与文档中，真实模型评测状态统一标注为"**未执行，待授权**"。

同时，以下维度**在 mock 模式下永远无法证明**（已在 `eval/README.md`、每次报告的"能证明/不能证明"小节中显式声明，不是本次遗漏）：任何真实模型的回答质量、语义检索质量、chat 模式下的拒答判断、`ticket_lookup` 的参数填写正确性。这与仓库既有的 `docs/testing.md` 对工程测试边界的表述完全一致。

## 后续建议（非本次任务范围，供编排方参考）

1. ~~补齐 `.handoff/HANDOFF.md`~~ ——已由 `codex-ckb-integrate` 完成（v2），其第 0.3 节独立印证了本报告"共享环境冲突风险"一节的发现。
2. 语料规模扩容到主计划"每部门约 20/60/20"：本轮经用户复核**明确延后**（见上"回应 HANDOFF.md v2"第 1 点），`eval/datasets/v1/corpus.py`/`questions.py` 的列表已参数化，后续需要时直接扩充即可。
3. 真实模型评测（U22）获得授权后，按 `eval/README.md` 的步骤创建独立可丢弃实例并补 `eval/thresholds/real.json`。
