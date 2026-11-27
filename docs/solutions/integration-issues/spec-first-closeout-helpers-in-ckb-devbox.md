---
title: 在 ckb devbox 中运行 spec-first 收尾命令（git 信任、输入形状与无提交时的降级）
date: 2026-11-27
last_refreshed: 2026-11-27
category: docs/solutions/integration-issues
module: spec-first 收尾命令（verification-run-summary、honest-closeout、spec-work-run-artifact）
problem_type: integration_issue
component: verification
related_components:
  - tooling
  - development_workflow
symptoms:
  - "verification-run-summary record 返回 not-written 与 target-repo-not-found（退出码仍是 0），git -C /workspace rev-parse --show-toplevel 失败"
  - "经 env/bin/dx 启动后立即运行的 git 或 working-tree-fingerprint.cjs 报 detected dubious ownership in repository at '/workspace'，而且时有时无"
  - "record 返回 security-rejected，提示 payload.schema_version is not allowed 与 log_path must not point at secret-denied paths"
  - "spec-work-run-artifact write 返回 security-rejected，提示某个字符串 contains an absolute path，而它只是一句以 / 开头的说明文字"
  - "仓库没有提交时，honest-closeout 的 validation 声明全部为 verification-worktree-unbound，spec-code-review 返回 review-base-unresolved"
root_cause: incomplete_setup
resolution_type: environment_setup
severity: medium
framework_version: spec-first 1.16.0（npx）、git 2.39.5、node v24.22.3（ckb devbox）
source_refs:
  - "spec-first@1.16.0 src/cli/helpers/target-repo.js:84（resolveTargetRepoRoot 调用 git 前删除所有 GIT_* 环境变量）"
  - "spec-first@1.16.0 src/cli/helpers/verification-run-summary.js:21（ALLOWED_INPUT_FIELDS）、240（同一 run-id 已有摘要时返回 run-summary-already-exists）、677（not-written 的退出码为 0）"
  - "spec-first@1.16.0 src/cli/contracts/security/secret-deny-patterns.json:23（token-secret-names 规则）"
  - "spec-first@1.16.0 src/cli/helpers/spec-work-run-artifact.js:12、1262、1269（路径字段复用 validateRepoRelativeField）、1513（以 / 开头的字符串值按绝对路径拒绝）"
  - "spec-first@1.16.0 src/cli/helpers/honest-closeout.js:168、170（无指纹判定 verification-worktree-unbound，指纹不一致判定 verification-worktree-changed）"
  - "spec-first@1.16.0 src/cli/helpers/plan-status.js:129（用 fs.realpathSync 定位仓库，不调用 git）"
  - ".claude/spec-first/workflows/spec-work/scripts/working-tree-fingerprint.cjs:78、87（以 git rev-parse HEAD 为基准，并把 HEAD 的提交号计入指纹）"
  - ".claude/spec-first/workflows/spec-code-review/references/scope.md:9（无提交且无 base 时返回 review-base-unresolved）"
  - "env/bin/vm-up:7（ckb VM 使用 vz，仓库以 virtiofs 挂载）"
  - "env/compose.yml:23（仓库挂载为 devbox 内的 /workspace）"
  - "env/bin/dx:28（用 docker compose exec -w 进入容器，工作目录总在 /workspace 之下）"
  - "env/devbox/Dockerfile:7、29、38（devbox 以 uid 501 的 dev 用户运行；第 29 行在系统级配置里声明信任 /workspace）"
  - "env/README.md:3（隔离约定：所有安装、构建、测试与运行只在专属环境中进行）"
  - "docs/validation/acceptance-report.md（各轮最终验证的结果；运行 mvp-fix-20261127120558 与 mvp-close-20261127132102 的结论均为 verified）"
invalidation_condition: "以下任一变化出现时重新检查本文：spec-first 版本不再是 1.16.0；env/devbox/Dockerfile 不再写入系统级的 safe.directory；ckb VM 的挂载方式（env/bin/vm-up 中的 vz 与 virtiofs）、devbox 的运行用户、仓库在容器内的挂载路径或 env/bin/dx 进入容器的方式改变。检查方法见正文“删除临时方案之前的检查”：在安静的环境里把 git 作为 env/bin/dx 的第一条命令连续运行几次，都不报 dubious ownership 才算通过；只成功一次不算。"
tags: [spec-first, devbox, git-safe-directory, virtiofs, colima, closeout, honest-closeout, no-head-repo]
---

# 在 ckb devbox 中运行 spec-first 收尾命令（git 信任、输入形状与无提交时的降级）

## 问题

本项目约定所有安装、构建、测试与运行都只在专属的隔离环境中进行（`env/README.md`），因此 spec-first 不装在主机上，而是经 `env/bin/dx` 在 ckb devbox 内用 `npx -y spec-first@1.16.0` 运行。在这个环境里做 spec-work 收尾时，`verification-run-summary record`、`honest-closeout validate`、`spec-work-run-artifact write` 与指纹脚本会接连失败。原因有四类：git 不信任挂载目录，输入的形状不对，文件名或字符串触发安全规则，以及仓库还没有提交。本文给出可以直接复用的调用方式。前三类都有确定的解决办法。第四类没有：仓库没有提交时，验证结论一定是 `degraded`，只能如实降级。

其中第一类在本仓库已经从环境上解决：devbox 镜像内置了对挂载目录的信任（见“解决方法”第 1 步）。本文仍然保留它的原因和临时办法，供旧容器和其他同类环境参考。

## 症状

- `verification-run-summary record` 返回 `"status": "not-written"`、`"reason_code": "target-repo-not-found"`，错误为 `target repo must be a Git repository root: Command failed: git -c core.fsmonitor=false -C /workspace rev-parse --show-toplevel`。这时命令的退出码仍然是 0。
- `node .claude/spec-first/workflows/spec-work/scripts/working-tree-fingerprint.cjs` 报 `fatal: detected dubious ownership in repository at '/workspace'`，并提示 `git config --global --add safe.directory /workspace`。
- 上面两个错误时有时无。devbox 里没有别的进程在读写仓库时，每次都出现；构建或测试正在运行时，有时不出现。
- git 信任问题解决后，`record` 返回 `"reason_code": "security-rejected"`，错误为 `payload.schema_version is not allowed`、`payload.generated_at is not allowed`、`checks[13].log_path must not point at secret-denied paths`（那一项的日志叫 `container-log-secrets.log`）。
- `spec-work-run-artifact write` 返回 `security-rejected`，错误为 `payload.llm_asserted.deferred_follow_up[0] contains an absolute path`，而那一项只是一句以 `/v1` 开头的说明文字。
- 仓库没有提交时，指纹脚本在 git 信任问题解决后报 `fatal: ambiguous argument 'HEAD': unknown revision or path not in the working tree.`；`honest-closeout validate`（`validation_scope: current-worktree`）把每一条 validation 声明都判为 `verification-worktree-unbound`，`overall: degraded`；`spec-code-review mode:agent` 返回 `status: failed`、`reason: review-base-unresolved`。

## 无效的尝试

- **用环境变量放行 safe.directory**：`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=/workspace`。直接运行 `git rev-parse --show-toplevel` 有效，经辅助命令仍然报 `target-repo-not-found`。原因是 `resolveTargetRepoRoot` 在调用 git 之前删除了所有以 `GIT_` 开头的环境变量（`target-repo.js:84`）。
- **照着输出 schema 写输入**：输入里带了 `schema_version` 和 `generated_at`。这两个字段由命令自己生成；输入只接受 `profile`、`checks`、`checked_worktree_fingerprint`（`verification-run-summary.js:21`）。
- **日志或证据文件名里出现敏感词**：拒绝规则 `token-secret-names` 不区分大小写地匹配 `**/*secret*`、`**/*token*`、`**/*credentials*`、`**/*password*`、`**/*apikey*`、`**/*api_key*`。`spec-work-run-artifact` 的路径字段（`plan_path`、`artifact_refs` 等）复用同一套校验（`spec-work-run-artifact.js:12`、`:1262`、`:1269`）。实测会被拒绝的有运行目录里名为 `container-log-secrets.log` 的日志和 `upstream/anything-llm/server/models/apiKeys.js`；名为 `container-log-scan.log` 的日志、`upstream/anything-llm/server/models/userMcpCredential.js`（单数 credential）、`env/ckb.env` 不会被拒绝。
- **看到一次成功就认为不再需要临时 git 配置**：2026-11-27 有一次只读检查在不带配置时返回了 `{"ok":true}`，当时最终验证正在 devbox 里运行前端构建。约半小时后，在同一个虚拟机、同一个容器里，不带配置的 `record` 又返回了 `target-repo-not-found`。git 是否信任 `/workspace` 会随时变化（见“原理”），一次成功说明不了问题。

## 解决方法

1. **让容器里的 git 信任 `/workspace`。** devbox 镜像已经在系统级配置里写入 `safe.directory`（`env/devbox/Dockerfile:29`）。用这个镜像建的容器不需要再做任何事，下面各步的命令直接运行即可。系统级配置在 `/etc/gitconfig` 里，不受辅助命令清除 `GIT_*` 环境变量的影响。

   镜像早于这项改动的旧容器，先按 `env/README.md` 的说明重建。暂时不能重建，或者在别的没有这项配置的同类容器里，用一份临时的全局 git 配置代替：配置放在容器的 `/tmp` 里，用 `XDG_CONFIG_HOME` 指向它。这个变量不以 `GIT_` 开头，不会被辅助命令清除：

   ```bash
   env/bin/dx bash -lc 'mkdir -p /tmp/ckb-gitcfg/git \
     && printf "[safe]\n\tdirectory = /workspace\n" > /tmp/ckb-gitcfg/git/config \
     && cd /workspace \
     && XDG_CONFIG_HOME=/tmp/ckb-gitcfg npx -y spec-first@1.16.0 internal verification-run-summary record \
          --workflow spec-work --input <运行目录>/verification-run-summary-input.json \
          --run-id <run-id> --target-repo /workspace --json' < /dev/null
   ```

   用临时配置时，`honest-closeout validate`、`spec-work-run-artifact write` 和指纹脚本同样要加 `XDG_CONFIG_HOME=/tmp/ckb-gitcfg` 前缀；前两个命令与 `record` 经由同一个 `resolveTargetRepoRoot` 定位仓库。仓库有了提交之后，这个问题依然存在，前缀不能省。容器重新创建后 `/tmp` 会清空，需要重新创建这份配置。`plan-status inspect` 与 `plan-status complete` 不调用 git（`plan-status.js:129`），任何情况下都不需要它。

2. **`record` 的输入只写 `profile` 和 `checks`。** 有可信的 spec-first 指纹时再加 `checked_worktree_fingerprint`。`schema_version` 与 `generated_at` 留给命令生成。

3. **检查 id、日志文件名和证据路径避开拒绝规则里的词。** 例如容器日志扫描命名为 `container-log-scan`，不叫 `container-log-secrets`。证据里需要提到 `apiKeys.js` 这类文件时，写在说明文字里，不要放进路径字段。另外，`spec-work-run-artifact write` 把输入里任何以 `/` 开头的字符串都当作绝对路径拒绝（`spec-work-run-artifact.js:1513`），普通的说明文字也不例外。这样的句子要改写成不以 `/` 开头，例如“开发者 API（/v1）……”。这个命令也不接受 `--json` 参数。

4. **判断命令是否成功，读输出，不看退出码。** `record` 没有写入（`not-written`）时退出码也是 0（`verification-run-summary.js:677`）；`honest-closeout validate` 的退出码 0 只表示校验做完了。要读输出里的 `status`、`overall`，以及每条声明的 `verdict`。

5. **仓库有提交时，把验证结果绑定到工作树指纹。**
   - 在这一组检查开始之前和结束之后各运行一次指纹脚本。两次的 `fingerprint` 相同，并且 `dirty` 为 `false`，就把它写入 `record` 输入的 `checked_worktree_fingerprint`。
   - 接着立刻运行 `honest-closeout validate`。它会重新计算指纹，与摘要里的值比较（`honest-closeout.js:170`）；指纹一致，并且每条声明都有证据支持时，`overall` 为 `verified`。指纹包含 HEAD 的提交号（`working-tree-fingerprint.cjs:87`），所以校验之前不要提交或修改任何文件，记录验证结果的文档也不行。否则 validation 声明会被判为 `verification-worktree-changed`，`overall` 变成 `degraded`；2026-11-27 在校验之后又做了两个只改文档的提交，再校验一次，结果正是这样。这类文档放到校验之后再提交，并写明验证对应的是哪个提交。
   - 同一个 run-id 只能写一次摘要，再写会返回 `run-summary-already-exists`（`verification-run-summary.js:240`）。重新验证要换一个新的 run-id。
   - 有了提交，就可以用 `base:<提交>` 运行 `spec-code-review`。

   2026-11-27 的两轮收尾（运行 `mvp-fix-20261127120558` 与 `mvp-close-20261127132102`）都按这个顺序做，结论都是 `verified`。

6. **仓库没有提交时，如实降级，不要补造证据。**
   - `checked_worktree_fingerprint` 的含义是 spec-first 指纹脚本的结果，不要用其他摘要冒充。
   - 用自定义内容摘要证明检查期间文件树没有变化。把它作为单独的检查，在检查组开始和结束时各跑一次，两次相同即可。做法是：列出 `git ls-files --others --cached --exclude-standard` 的全部文件，逐个 `shasum -a 256` 得到清单，再对清单整体求 sha256。保留清单还可以对比出之后改了哪些文件。
   - 接受 honest-closeout 的 `degraded`（`verification-worktree-unbound`），在交接中写明原因。
   - `spec-code-review` 需要一个本地提交作为 `base:`，而建立提交需要用户授权。授权之前，按 spec-work shipping-workflow 的回退，使用宿主原生的只读审查，并注明它不算独立审查覆盖。

## 原理

- devbox 以 uid 501（`dev`）运行，仓库经 virtiofs 挂载为 `/workspace`（`env/bin/vm-up:7`、`env/compose.yml:23`）。在这个挂载上，文件的属主不是固定的：哪个用户的进程去查询，看到的属主就是哪个用户。2026-11-27 实测，root 进程看到的 `/workspace`、`.git` 和普通文件的属主都是 `0:0`，dev 进程看到的都是 `501:501`。查到的属性会被缓存大约 1 秒，这期间别的进程看到的也是缓存里的值。
- `env/bin/dx` 用 `docker compose exec -w <工作目录>` 进入容器，工作目录总在 `/workspace` 之下（`env/bin/dx:28`）。实测结果是：工作目录设为 `/workspace` 时，命令启动的那一刻 `/workspace` 在 dev 看来属于 root，三次测量都在启动后约 1.1 秒变回 501；工作目录设为 `/workspace/env` 时，`/workspace` 与 `/workspace/env` 属于 root，`.git` 仍是 501；工作目录设为 `/` 时，从一开始就是 501。由此推断，容器运行时在切换到 dev 用户之前，先以 root 身份访问了通往工作目录的各级目录，查到的属主留在缓存里。
- git 2.39 在启动时检查仓库顶层目录的属主，与当前用户不一致就报 dubious ownership。收尾命令从启动到调用 git 不到 1 秒（实测 `npx … record` 在 445 毫秒时就返回了 `target-repo-not-found`），正好落在上面那段时间里。别的 dev 进程刚访问过 `/workspace` 时，缓存里是 501，检查就能通过，所以这个错误在繁忙的环境里时有时无，在安静的环境里每次都出现。
- `safe.directory` 只在系统、全局或命令行配置中生效，写在仓库级配置里无效；而命令行由辅助命令控制，调用方加不进去。所以可行的位置只有两个：镜像里的系统级配置（现在的做法），或者由 `XDG_CONFIG_HOME` 指向的全局配置（临时办法）。
- `resolveTargetRepoRoot` 出于安全考虑，先删除 `GIT_*` 变量再调用 git，所以 `GIT_CONFIG_*` 传不进去。而 git 会把 `$XDG_CONFIG_HOME/git/config` 当作全局配置读取，`XDG_CONFIG_HOME` 又不在删除范围内。
- 指纹脚本以 `git rev-parse HEAD` 为基准（`working-tree-fingerprint.cjs:78`），没有提交就算不出来。honest-closeout 在摘要缺少指纹时判定 `verification-worktree-unbound`（`honest-closeout.js:168`），意思正是“结果没有绑定到可复现的源码状态”。这是如实的结论，不是需要绕过的故障。

## 删除临时方案之前的检查

2026-11-27 在镜像里写入系统级配置并重建 devbox 之后，按下面的第一条做了检查，随后去掉了收尾脚本里的前缀。以后运行环境有变化时（见 frontmatter 的 `invalidation_condition`），用同样的步骤重新确认：

- 检查要在安静的环境里做，也就是 devbox 里没有别的进程在读写仓库，并且把 git 作为 `env/bin/dx` 的第一条命令：

  ```bash
  env/bin/dx git -C /workspace rev-parse --show-toplevel < /dev/null
  ```

  每次间隔几秒，连续运行几次。只要有一次报 `detected dubious ownership`，就说明容器里的 git 还不信任 `/workspace`。镜像改动之前，连续三次都报错。改动并重建之后，连续三次都输出 `/workspace`，而这三次命令启动时 `/workspace` 的属主仍然显示为 root。
- 想确认 spec-first 自己的判定，可以不建立任何运行记录，只读地调用一次仓库根目录判定：

  ```bash
  env/bin/dx bash -lc 'd=$(dirname "$(find /home/dev/.npm/_npx -path "*/node_modules/spec-first/package.json" | head -1)") \
    && cd "$d" && node -p "require(\"./package.json\").version" \
    && node -e "console.log(JSON.stringify(require(\"./src/cli/helpers/target-repo\").resolveTargetRepoRoot(\"/workspace\")))"' < /dev/null
  ```

  命令先打印 npx 缓存中的 spec-first 版本（缓存里有多个版本时，确认打印的是要检查的那个），再打印判定结果。镜像改动之前，安静的环境里连续三次都是 `ok:false`，加上 `XDG_CONFIG_HOME` 后是 `ok:true`；改动并重建之后，不带任何前缀连续三次都是 `ok:true`。这个片段在调用 git 之前要先执行 `find`，再启动两次 node，离命令启动的时间更长，结果比上一条更容易受时间影响，所以以上一条为准。
- 阅读新版本 spec-first 包中的 `src/cli/helpers/target-repo.js`（不在本仓库，位于 devbox 的 npx 缓存里），确认它是否仍然删除 `GIT_*`，以及是否自带 safe.directory 处理。

## 预防

- 新建这类把主机目录挂进来的开发容器时，直接在镜像的系统级配置里声明对挂载目录的信任，不要等 git 报错之后再让每个调用方各自带配置。
- 在没有这项配置的容器里，调用收尾命令和指纹脚本一律带上第 1 步的临时配置。不要因为某一次不带也成功就省掉。
- 构造输入前先看 `--help` 输出的字段（例如 `honest-closeout validate --help`），或源码里的 `ALLOWED_*` 集合；输入和输出不是同一种形状。
- 给日志、检查 id 和证据文件命名时，避开拒绝规则中的词；写进运行记录的句子不要以 `/` 开头。
- 判断命令是否成功，读输出里的 `status` 与 `overall`，不看退出码。
- 进入收尾之前先确认仓库有没有提交。没有提交时，尽早在交接中说明审查和指纹会降级，并请用户授权建立本地提交。有提交时，按“先跑检查、再校验结论、最后提交记录结果的文档”的顺序做。

## 相关

- `docs/validation/acceptance-report.md`：各轮最终验证的结果。
- `env/README.md`：隔离环境与 `env/bin/dx` 的用法。
