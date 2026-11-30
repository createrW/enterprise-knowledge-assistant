# R1（平台/SRE）：GitHub Actions CI（U20）与 Linux/CI 运行时支持（U19）

角色：平台/SRE 实现者。Worktree：`codex-ckb-platform`（分支 `codex/ckb-platform`）。
范围：`env/`、根级 `.github/workflows/`、observability 与相关运维测试/文档。

## 0. 任务来源与澄清记录

`.handoff/HANDOFF.md` 在共享 `.handoff/`（符号链接指向 `/Users/zy/Project/kaifa_1127/company_know_base/.handoff/`，7 个 worktree 共享同一份）中不存在，目录下只有 `claude-export.txt`（历史导出）。因此无法按原指令"读取分配给本角色的任务单"确认 "R1" 的具体指向。已向用户核实（question 工具），用户选择 **R1 = U20（GitHub Actions 持续集成）**。

U20 在计划文档 `docs/plans/2026-11-27-002-feat-production-readiness-plan.md` 中显式依赖 **U19（运行脚本支持 Linux 与 CI 模式）**——U20 的 e2e 作业必须在 Linux 运行器的原生 docker 上跑通，而现有脚本把 `DOCKER_CONTEXT` 硬编码为 Colima 专属 context，若不先做 U19，U20 的 CI 会在第一步就失败。因此本次把 U19 一并实现，作为 U20 的前置依赖，而非擅自扩大任务范围。

## 1. 环境核对（开始前）

| 项目 | 值 |
|---|---|
| pwd | `codex-ckb-platform` worktree |
| 分支 / HEAD | `codex/ckb-platform` / `63b1f802a01df91abc50a7fa22f20fa42e2f441a`（U13 提交） |
| 统一基线 SHA | `63b1f80`——已核对 7 个并行 worktree（platform/reliability/security/integrate/eval/feat-backend/feat-frontend）HEAD 一致 |
| 未提交修改（开始前） | 无（`git status --short` 仅 `?? .handoff`，共享符号链接，非代码） |
| 本地 origin/main 领先 | 9 个提交（无关的 README 重写系列，与本任务无关，未处理） |

## 2. 共享环境排查结果（Docker/Colima 隔离现状）

这是本角色被要求首先完成的排查。关键发现：

- **Colima VM 与 docker-compose 项目名全局硬编码为 `ckb`**：`env/bin/_ckb_env.sh` 的 `CKB_COLIMA_PROFILE` 默认值、`env/compose.yml` 的 `name: ckb`、全部 `container_name`（`ckb-devbox`、`ckb-anythingllm`、`ckb-mock-llm-a/b`、`ckb-mock-mcp`、`ckb-jaeger`）、网络名 `ckb-net`、命名卷（`ckb_app_storage` 等）、主机端口（`127.0.0.1:13001`、`13002`）在 7 个 worktree 的代码里完全相同——这些 worktree 都是从同一基线 checkout 出来的，尚未有任何一方改过这些名字。
- **互斥锁与共享资源不在同一隔离域**：`ckb_lock`（`env/.ckb-env.lock`）是每个 worktree 本地文件系统上的文件，天然按 worktree 隔离；但它保护的 Colima VM/compose 项目/容器/卷/端口是跨 worktree 全局共享的单一实例。两个 worktree 各自的锁都能拿到，但实际会操作同一组容器——`env/bin/app-reset`、默认模式的 `env/bin/e2e`（内部先调用 `app-reset`）会清空 `ckb_app_storage` 卷，`env/bin/down --purge`、`vm-down --delete` 同理，对任何正在用这套环境的其他角色都是破坏性的。
- **实测证据**：`colima list` 显示 profile `ckb`（4 CPU/5GiB/60GB）正在运行，其 `ckb-anythingllm`、`ckb-mock-llm-a/b`、`ckb-mock-mcp`、`ckb-devbox` 容器均已连续运行 35–37 小时（健康）——这是早于本次 7 角色拆分、多个 worktree 共同默认指向的同一套环境，并非我独占。`reliability` 角色已经自行把 Colima profile 改名为 `ckb-reliability`（独立 VM，3GiB/20GB）来规避冲突，但 `platform/security/integrate/eval/feat-backend/feat-frontend` 六个 worktree 仍共用默认的 `ckb` profile 与同名 compose 项目。
- **额外异常**：同一 Colima profile 下还有一个与本仓库 compose 定义无关的容器 `eka-audit-20261129`（unhealthy，运行 16 小时），不属于 `compose.yml`/`compose.app.yml` 定义的任何服务，疑似其他任务遗留，仅记录供知晓，未触碰。
- **主机资源约束**：主机总内存 16GB，当前已有 3 个 Colima VM 同时运行（`ckb` 5GiB + `ckb-reliability` 3GiB + 另一个无关的 `qiyegd` 6GiB = 14GiB），空闲页极低。**再给每个角色各开一个独立 Colima VM（`reliability` 的做法）在剩余 6 个角色上不可持续**——这是本次排查后新增的、此前未被记录的硬件约束。

### 最小隔离方案（本次采纳的做法 + 留给跨角色协调的建议）

**本次采纳（已实施，零代码风险）**：不触碰共享的 `ckb` Colima VM/compose 项目；所有需要"运行"而非"只读检查"的验证都通过 U19 新增的 `CKB_RUNTIME=docker` 直通模式在**原生 docker**（而非任何 Colima VM）上做静态/只读验证（见第 4 节），不新开 Colima VM（主机内存已经吃紧，开新 VM 风险高于收益），不执行任何 `app-reset`/`e2e`（默认重置）/`down --purge`/`vm-down --delete` 等破坏性操作。读操作（`docker info`、`docker ps`）确认过是无状态只读调用，已安全使用。

**建议但本次未实施（跨 6 个角色共享，超出 R1=U20 的单角色授权范围，需要协调后再改）**：把 `env/compose.yml` 的 `name: ckb`、各 `container_name`、`networks.ckb-net.name` 改为 `${CKB_INSTANCE:-ckb}` 前缀的变量，主机端口也类似参数化，让 6 个尚未独立 VM 的角色可以在**同一个** Colima VM/docker 引擎内用不同的 compose 项目名并存，而不必每人一个 VM（避免重蹈内存吃紧）。这项改动会影响 `backup`/`restore`/`verify-isolation`/README/威胁模型里对固定容器名、卷名的引用，属于影响全部角色的共享约定变更，不属于"env/、.github/workflows/、observability"这一单一角色的无争议范围，留给用户或 `integrate` 角色裁决后再执行。

## 3. 实现内容

### U19：运行脚本支持 Linux 与 CI 模式

- `env/bin/_ckb_env.sh`：新增 `CKB_RUNTIME`（`colima` 默认 / `docker`），非法值以退出码 2 明确报错；`docker` 模式下不再强制 `DOCKER_CONTEXT=colima-*`，由调用者负责提供可用的 docker；`ckb_require_vm` 按模式给出不同的失败提示。容器内 uid/gid：`colima` 模式沿用历史默认 `501`（行为不变），`docker` 模式默认取调用者真实 `id -u`/`id -g`（避免 CI 运行器上出现属主不匹配的文件），两种模式都可被调用者显式的 `CKB_UID`/`CKB_GID` 覆盖。
- `env/bin/vm-up`、`vm-down`、`verify-isolation`：`CKB_RUNTIME=docker` 下直接拒绝运行（这三者只对 Colima VM 有意义），退出码 2 并说明原因。
- `env/bin/app-up`、`app-reset`、`e2e`、`dx`：**未改动**。这四个脚本只通过 `ckb_require_vm`/通用 `docker compose` 调用间接依赖运行时模式，`_ckb_env.sh` 的改动已经让它们在两种模式下都能工作，不需要重复加判断——比计划文件列表里列出的范围更小，是刻意的最小化，不是遗漏。
- `env/compose.app.yml`、`env/compose.yml` 的 "uid/gid 取变量"：**已在 U11（`6621e8b`）实现**（`git log -S CKB_UID` 确认），本次核对后未发现需要为 Linux/CI 额外修改的地方，同样未改动。
- `docs/startup.md`：新增"Linux 与 CI"一节。

### U20：GitHub Actions 持续集成

- `.github/workflows/ci.yml`：四个作业——`lint`（eslint、翻译校验、`scripts/lint-shell.sh`）、`unit`（`scripts/ci/unit.sh`）、`patches`（`scripts/ci/patches.sh`，复用 `scripts/verify-patches.sh`）、`e2e`（`scripts/ci/e2e.sh`：主 e2e 套件 + 重启恢复 + 租约冲突 + 恢复演练，失败时上传 `.research/_work` 下的日志与现场，保留 7 天）。`e2e` 作业由 `changes` 作业判断本次改动是否只涉及文档，只改文档时跳过（判断不出时按需要运行处理，不漏判）。`permissions: contents: read`；同一分支新推送取消旧运行（`concurrency`）；第三方 action（`actions/checkout`、`actions/upload-artifact`）按当前最新稳定版对应的提交哈希固定（分别解析自 `v7.0.1`→`3d3c42e5aac5ba805825da76410c181273ba90b1`、`v7.0.2`→`cf430e030ddbb5b0abf93d22962f4752f3646cd9`，经 GitHub API 实时核对，非凭记忆猜测）；全部作业用 `CKB_RUNTIME=docker`，不依赖 Colima，`on: push` 不限分支（含功能分支）+ `on: pull_request`。
- `.github/dependabot.yml`：只跟踪 `github-actions` 生态的版本更新。
- `scripts/ci/unit.sh`、`scripts/ci/patches.sh`、`scripts/ci/e2e.sh`：新建，内容见第 2 节描述；均以 `CKB_RUNTIME=docker` 调用现有的 `env/bin/*` 与 `scripts/verify-patches.sh`，不重新实现逻辑。
- `README.md`：新增动态 CI 徽章（真实读取 GitHub Actions 状态，区别于其余"文字固定"的静态徽章，已在注释中标注区分）；更新"验证"一节中"仓库目前没有配置 CI"这句话——这句话在我新增 CI 后会变成错误陈述，必须同步改，不是顺手为之。
- `docs/testing.md`：新增"CI"一节，说明四个作业、doc-only 跳过规则、失败产物上传、action 固定方式。

**本次不包含**（明确排除，避免误解为遗漏）：评测 mock 作业（计划里标注"U21 加入"，U21 本身未实现，CI 里也就没有这一步）；镜像推送/发布相关 job（未被要求，也没有配置任何 registry 凭据）；跨 worktree 的 yarn/devbox 构建缓存（GH Actions 层面可行，但需要改变 yarn 缓存落盘位置才能跨 job 复用，判断为超出"minimal"范围的后续优化，已在下文"未验证/待办"列出）。

## 4. 验证（实际命令与退出码）

以下命令均在本 worktree、当前未提交的工作树状态上实际执行（基线提交 `63b1f80`，改动未提交）：

| 检查 | 命令 | 结果 |
|---|---|---|
| bash 语法 | `bash -n` 对 7 个改动/新增脚本 | 全部 `OK`（exit 0） |
| shellcheck（全仓库，含未改动文件） | `shellcheck --shell=bash --severity=style --external-sources env/bin/* env/app/*.sh scripts/*.sh scripts/ci/*.sh tests/e2e/*.sh demo/*.sh cli/any cli/build.sh` | exit 0，零告警 |
| actionlint | `actionlint .github/workflows/ci.yml` | exit 0，零告警 |
| dependabot.yml 语法 | `ruby -ryaml -e "YAML.load_file(...)"` | 解析成功，结构与 GitHub 文档 schema 一致 |
| `CKB_RUNTIME` 非法值 | 实际 `source env/bin/_ckb_env.sh`（`CKB_RUNTIME=bogus`） | exit 2，提示"CKB_RUNTIME 必须是 colima 或 docker（当前：bogus）"——**首次运行时此处因中文全角括号紧跟 `$VAR` 触发 bash 在 `LANG=C.UTF-8` 下的变量名解析异常（`unbound variable`，exit 1），已定位、改用 `${VAR}` 显式边界修复并复测通过**，见下 |
| colima 模式（默认） | 实际 `source`，读 `CKB_RUNTIME/CKB_UID/CKB_GID/DOCKER_CONTEXT` | `colima / 501 / 501 / colima-ckb`——与改动前行为逐项一致 |
| docker 模式 | 同上，`CKB_RUNTIME=docker` | `docker / <调用者真实 uid> / <真实 gid> / <unset>` |
| docker 模式下 `CKB_UID`/`CKB_GID` 显式覆盖仍生效 | `CKB_RUNTIME=docker CKB_UID=1001 CKB_GID=1001` | `1001 / 1001`，覆盖按预期生效 |
| `ckb_require_vm`：docker 模式、当前默认 context 无守护进程 | 实际调用 | exit 2，"CKB_RUNTIME=docker 模式下 docker 不可用：由调用者负责提供可用的 docker（例如 CI 运行器）" |
| `ckb_require_vm`：colima 模式、针对真实在跑的共享 `ckb` VM | 实际调用（只读 `docker info`，不改动任何容器/卷/网络） | exit 0，VM 可达，确认未改变改动前"VM 已在跑则直接可用"的行为 |
| `vm-up`/`vm-down`/`verify-isolation` 在 `CKB_RUNTIME=docker` 下拒绝运行 | 实际调用三者 | 均 exit 2，各自给出清晰原因，**未**触发任何真实 Colima 操作 |
| CI "只改文档跳过 e2e" 的判断逻辑 | 独立抽取该段 bash 逻辑，分别喂入"空 base（新分支）""未知 SHA""真实非文档 diff（`HEAD~1`）""无 diff（`HEAD` vs `HEAD`）""纯文档文件名集合"五种输入 | 前四种分别得到 `e2e=true/true/true/false`（符合"无法判断就跑"的保守默认）；纯文档文件名集合（`docs/testing.md`、`README.md`、`CHANGELOG.md`）得到 `e2e=false`，符合预期 |
| `git status`/`git diff --stat`/`.gitignore` 核对 | 实际执行 | 改动的 7 个已跟踪文件 + 新增 `.github/`、`scripts/ci/` 均未被 `.gitignore` 排除 |

**未验证项（提交前，明确标注，未假装覆盖）：**

1. ~~Colima 模式下 `env/bin/e2e` 的完整回归~~——**已通过真实 GitHub Actions 运行在 `CKB_RUNTIME=docker` 模式下验证**（同一套脚本、同一条 `ckb_require_vm`/`ckb_lock` 路径），见第 4a 节；Colima 模式本身仍未在共享的本地 VM 上回归，原因不变（见第 2 节），风险由 4a 节的真实运行结果大幅对冲。
2. ~~GitHub Actions 的真实运行~~——**已完成**，见第 4a 节。
3. **CI 内 `yarn`/devbox 构建缓存的跨 job 复用**：未实现。当前 `lint`/`unit`/`patches` 三个作业会各自独立 `yarn install`，正确但较慢；要跨 job 复用需要把 yarn 缓存目录从 devbox 的命名卷迁到可被 `actions/cache` 寻址的路径，判断为超出本次"minimal"范围的后续优化，未做。
4. ~~`scripts/ci/unit.sh` 等三个 CI 脚本在真实 Linux 容器内端到端跑通~~——**已通过真实运行验证**，见第 4a 节（`unit` 作业本身因预存在的业务代码问题失败，但脚本自身的安装/调用链路正确，详见下）。

## 4a. 真实 GitHub Actions 运行结果（P-1，已从"未验证"转为"已验证"）

用户于交付后明确授权"提交并推进"，已提交并推送到 **`codex/ckb-platform`**（未另开临时分支——用户的原话是"提交并推进"，当时的已知选项里没有临时分支这一项；若需要把迭代修复的中间提交与正式历史分开，可在后续用 `git rebase -i`/squash 处理，本报告如实记录实际路径）。`on: push` 不限分支，推送即触发，共迭代三次，全部为真实 Linux（`ubuntu-26.04`，amd64）运行器上的结果，无任何放宽断言、跳用例或改测试闸门：

| 迭代 | commit | run | lint | changes | unit | patches | e2e |
|---|---|---|---|---|---|---|---|
| 1 | `e0a81c3` | [46337622174](https://github.com/createrW/enterprise-knowledge-assistant/actions/runs/46337622174) | success | success | failure（预存在，见下） | failure（预存在，见下） | **failure**（e2e 自身缺 CLI 构建步骤） |
| 2 | `ef29fe2` | [46338793407](https://github.com/createrW/enterprise-knowledge-assistant/actions/runs/46338793407) | success | success | failure | failure | **failure**（`env/bin/dx` 的真实 bug，见下） |
| 3 | `8db8961` | [46340328145](https://github.com/createrW/enterprise-knowledge-assistant/actions/runs/46340328145) | success | success | failure | failure | **success** |

**迭代 3（最终）的 e2e 作业实测证据**（job 141590251356）：真实构建 `ckb/devbox:node24`、`ckb/anythingllm:local`（基于 `ubuntu:noble-20251013`，上游 Dockerfile 的 amd64 分支）与三个 mock 服务镜像；`cli/build.sh` 构建出 `anything-llm-cli @ 00fcd859（v0.0.13）`；`AnythingLLM 已就绪：http://127.0.0.1:13001`；主 e2e 套件 `tests 145 / pass 145 / fail 0 / duration_ms 292012`；`collector 被杀后容器已由重启策略拉起并重新就绪`（重启恢复）；`租约冲突测试：全部通过`；`备份与恢复测试：全部通过`。四步全绿，无一处降低断言或跳过用例。

**定位并修复的 2 个真实 bug（均在我的 `env/` 范围内，属于我的改动面，已修复、已用迭代 2→3 的真实运行复证）：**

- **`scripts/ci/e2e.sh` 遗漏 `cli/build.sh` 步骤**：`cli/dist/index.js` 是 gitignored 的构建产物，本地"首次启动"文档明确要求单独构建这一步，我第一版遗漏了它，导致 12 个要跑官方 CLI 的用例以 `ENOENT` 失败（133 个不碰 CLI 的用例已通过，证明不是业务逻辑问题）。修复：在调用 `env/bin/e2e` 之前加一行 `cli/build.sh`（提交 `ef29fe2`）。
- **`env/bin/dx` 首次构建 devbox 时会吞掉调用者的 stdin（真正预存在的 bug，不是我引入的，由我的 CI 首次触发"devbox 冷启动"路径而暴露）**：`dx` 在 devbox 不存在时会先跑一条 `docker compose exec`（修 node_modules 卷属主）再执行真正该转发调用者 stdin 的最终 `exec`；前一条命令没有重定向自己的 stdin，会把 `cli/build.sh` 经 heredoc 接给 `dx` 的构建脚本整段读走，自己什么也不用，于是 `dx` 以退出码 0 返回、`cli/build.sh` 的构建逻辑一行没跑、也没有任何报错。本地长期运行的 devbox 从不触发这条"首次构建"分支，从未复现过；CI 的每个 job 都是全新环境，首次调用 `dx` 必然触发。用纯 bash 离线复现了同一 I/O 模式并验证 `</dev/null` 可修复（无需真的起容器），修复后提交 `8db8961`，迭代 3 的真实运行证实 CLI 构建与 145 项 e2e 全部转绿。

**发现但不属于平台/SRE 范围、未修改、如实报告的 2 个预存在问题（均发生在非 `env/`/`.github/`/observability 范围的文件里）：**

- **`patches/all.patch` 与当前源码树不一致**（`patches` 作业失败，124 个文件、+7203/-243 行差异）：`all.patch` 最后一次重新导出是 `f26fbd4`（阶段 A 收尾），其后 U9–U13 往 `upstream/anything-llm/` 加了大量 observability/security 代码（`server/utils/observability/*.js`、`server/utils/security/*.js` 等），却没有人在那之后再跑 `scripts/export-patches.sh all`。这是真实的、CI 之前从未被自动检查覆盖到的既有漂移，`patches/` 目录不在我的授权范围内，修复方式是由拥有 `upstream/anything-llm/` 改动权限的一方执行一次 `scripts/export-patches.sh all` 并提交结果，不是我能单方面处理的。
- **`unit` 作业（jest）2 个预存在的失败**（`Test Suites: 2 failed, 161 passed, 163 of 164`；`Tests: 2 failed, 3306 passed`）：
  - `server/__tests__/endpoints/api/mcpServers.test.js` 的 `DELETE /v1/mcp-servers/:name` 两个用例期望 200 实际收到 400——业务逻辑断言失败，可能是真实回归也可能是测试本身与当前实现不同步，需要熟悉这条路由的人判断，不在我范围内。
  - `server/__tests__/utils/chats/effectiveModel.test.js` 整个套件加载失败（`TypeError: paths[0] must be of type string`，源于 `process.env.STORAGE_DIR` 未定义时 `server/utils/files/index.js` 在模块加载期就对它 `path.resolve`）。同目录下其它测试文件（`userApiKeys.test.js`、`workspaceModels.test.js`、`routeAccessInventory.test.js` 等）都在文件顶部自己 `mkdtempSync` 并显式 `process.env.STORAGE_DIR = ...`，这个文件（U5 引入，`9ac8879`）没有照做，纯靠同一 jest worker 里前面某个文件恰好先设置了这个全局变量才侥幸通过；Linux 运行器上 jest 对测试文件的分配/执行顺序与本地不同，掩护失效，露出了这个一直存在的测试隔离缺口。修复是在该测试文件里补上同样的自包含 `STORAGE_DIR` 设置，是具体测试文件的问题，不在我的 `env/`/`.github/`/observability 范围内。

## 4b. U24：跟进上游的流程、脚本与定期漂移检查

用户确认 U24 仍属本轮交付。实现：`scripts/upstream-sync.sh`（本地/CI 两用，和 `export-patches.sh`/`verify-patches.sh` 一样不固定 `CKB_RUNTIME`）、`.github/workflows/upstream-drift.yml`（每周一自动检查上游默认分支最新 commit + 支持 `workflow_dispatch` 手动指定任意 commit，结果写入作业摘要）、`docs/operations/upstream-sync.md`（跟进时机、临时工作区试应用、冲突处理顺序——优先保留本项目安全语义、全量验证清单、更新固定提交与基线标签的步骤）、`upstream/UPSTREAM.md` 加一行指向该文档。

**核心机制**：在一次性临时 git 仓库里先提交冻结基线的树（让补丁 `index` 行引用的旧版本 blob在本地对象库里可查），再提交待检查的上游 commit 的树，对后者执行 `git apply --index --3way` 应用指定补丁；真正无法调和的冲突由 `git diff --diff-filter=U` 识别。干净应用后复用已安装依赖跑一遍 jest，但**jest 结果只打印不参与判定**——这是根据实测结果主动改的设计：`images.test.js` 里一个需要真连 `example.com` 的用例实测中时而通过时而失败，与"补丁还能不能用"无关，不该让每周的漂移检查因这类既有网络 flaky 用例被判红。

**验证**（分两层，均为真实执行，非纯静态检查）：

1. **纯 host git，不经 devbox，不留任何痕迹**：用真实的 `Mintplex-Labs/anything-llm` 仓库做了 3 组测试——对冻结基线本身分别用 `patches/0001` 与 `patches/all.patch` 干净应用（均 exit 0，74 个文件分别正确应用）；人为在 `server/utils/middleware/validApiKey.js` 的补丁上下文行（`const { SystemSettings } = ...`）写入冲突内容后，三方合并**只把这一个文件**标记为冲突（`U server/utils/middleware/validApiKey.js`，exit 1），其余全部文件仍然干净应用——证明冲突检测不会误伤无关文件。
2. **真实 `env/bin/dx`（针对本机共享的 `ckb-devbox`，只读操作，未调用 `ckb_lock`、未碰应用栈/卷）**：实际跑 `scripts/upstream-sync.sh` 两次，均确认脚本本身（含 devbox 包装层、网络取流、`--index --3way`、jest 复用 node_modules 符号链接）全链路可用；第二次运行中 `images.test.js` 确实如预期般间歇性失败（这一次反而通过了），印证了上面"jest 不参与判定"这个设计决策是对真实现象的正确响应，不是臆测。
3. **真实 GitHub Actions**（commit `ada3091`→run [46342971852](https://github.com/createrW/enterprise-knowledge-assistant/actions/runs/46342971852)；修复后 commit `75079aa`→run [46343621785](https://github.com/createrW/enterprise-knowledge-assistant/actions/runs/46343621785)）：`lint`/`changes`/`e2e` 均 success，`unit`/`patches` 仍是第 4a 节已归因的预存在问题，与 U24 无关、未regress。

**未验证项（明确标注）**：`upstream-drift.yml` 本身的 `workflow_dispatch` 手动触发——GitHub 要求 `workflow_dispatch` 工作流必须先存在于仓库默认分支（`main`）才能被 `gh workflow run`/API 调度，本分支 `codex/ckb-platform` 尚未合并，`gh workflow run upstream-drift.yml --ref codex/ckb-platform` 返回 404。`schedule` 触发同理要等合并到 `main` 后才会按周生效。这不是我能绕过的平台限制；上面两层验证（host git 真实网络数据 + 真实 devbox 执行）已经覆盖了这个 workflow 调用的 `scripts/upstream-sync.sh` 本身的全部逻辑，唯一没有被真实验证的是"GitHub Actions 的 `workflow_dispatch`/`schedule` 触发机制本身"这一层，待合并到 `main` 后可由任何人手动触发一次确认。

## 5. eval / trace / deploy / security 影响

- **eval**：无改动，无影响。CI 不包含评测作业（U21 未实现，不在本次范围）。
- **trace（可观测）**：未改动 `env/compose.observability.yml`、指标/追踪相关代码；已读取确认现有 trace/metrics/ready 端点定义保持不变，本次是"补真实缺口"（CI/Linux 支持）而非改动可观测性本身。
- **deploy**：`vm-up`/`vm-down`/`verify-isolation` 新增了"`CKB_RUNTIME=docker` 下拒绝运行"的行为变化，但默认值仍是 `colima`，不设置该变量的现有使用方式零影响。CI 不包含任何镜像推送/发布步骤。
- **security**：新增的第三方 action 按提交哈希固定（非浮动的 `@v7` 标签，U20 与 U24 复用同一枚 `actions/checkout` 哈希），workflow 权限收紧为 `contents: read`（未授予 write/PR 评论等额外权限）；`dependabot.yml` 只覆盖 `github-actions` 生态，用于后续提醒固定哈希对应的版本是否需要升级；CI 运行所用的全部密钥（JWT_SECRET/SIG_KEY/SIG_SALT/mock 令牌等）都由 `env/bin/app-init` 在运行器上随机生成，不在仓库或 workflow 里硬编码任何真实凭据。`upstream-drift.yml` 只读取公网上 `Mintplex-Labs/anything-llm` 的公开代码，不需要任何额外密钥或写权限。

## 6. 迁移与回滚

- 无数据库 schema、无数据迁移。
- 提交历史（`codex/ckb-platform`，已推送）：
  - `1d83501` feat(deploy): 运行脚本支持 Linux 与 CI 模式（U19）
  - `48c6146` feat(ci): GitHub Actions 持续集成（U20）
  - `e0a81c3` docs(handoffs): R1（平台/SRE）交付报告（本文件的首版）
  - `ef29fe2` fix(ci): e2e 作业先构建官方 CLI，再跑端到端测试
  - `8db8961` fix(deploy): dx 首次构建 devbox 时不再窃取调用者的 stdin
  - `5a1b814` docs(handoffs): 补充真实 CI 运行结果（P-1 已验证）
  - `ada3091` feat(ci): 跟进上游的流程、脚本与定期漂移检查（U24）
  - `75079aa` fix(ci): upstream-sync.sh 不再固定运行时模式，jest 失败不再使漂移检查变红
- 回滚：`git revert` 以上提交（逆序）或直接 `git reset --hard 63b1f80 && git push --force-with-lease`（需额外授权，force-push 有风险，仅在确认没有人基于这几个提交继续工作时使用）。由于 `CKB_RUNTIME` 默认值未变，回滚前对使用默认 Colima 模式的现有流程也没有运行时副作用。

## 7. 待用户/其他角色决定的事项

1. 第 2 节"建议但未实施"的跨角色 compose 命名空间参数化——是否要做、由谁牵头（本角色建议 `integrate` 角色或用户裁决，因为会同时影响 reliability/security/eval/backend/frontend 对固定容器名、卷名的既有假设）。
2. ~~U24 是否仍属本轮（R1）交付~~——**用户已确认，U24 已实现并推送**，见第 4b 节；唯一遗留的是 `upstream-drift.yml` 自身的 `workflow_dispatch`/`schedule` 触发要等合并到 `main` 后才能验证（平台限制，见第 4b 节"未验证项"）。
3. 第 4a 节两类预存在问题（`patches/all.patch` 过期、`mcpServers.test.js`/`effectiveModel.test.js` 两个 jest 失败）需要对应的 owner（patches/upstream-sync 维护者、backend）跟进；本报告只负责发现、定位、如实归因，不代为修改他们的文件。
4. README.md/`docs/*.md` 的改动按反馈留给 `integrate` 角色在归并期统一处理，避免与其他角色对同一文档的并行改动冲突；本次这些改动（含 U24 新增的 `docs/operations/upstream-sync.md`、`upstream/UPSTREAM.md` 的一行指针）范围严格对应各自单元自身要求，不是无关的顺手编辑。
5. **整个 `codex/ckb-platform` 分支（U19/U20/U24 共 8 个提交）已就绪，可作为 integrate 合并队列的先导**：`CKB_RUNTIME=docker` 是 eval/其他角色 CI 化的前置；`e2e` 链路已经过 3 次真实 amd64 CI 运行验证（其中最近两次均 100% 通过）；`upstream-sync.sh` 已通过真实上游数据 + 真实 devbox 执行双重验证。
