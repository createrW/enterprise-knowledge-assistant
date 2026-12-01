> Document ID: ABCRND-1015 (Simulated data, incorporated after reviewer sign-off)

---
title: Self-Hosted GitLab Branching Management and Daily Development Standard
category: Engineering
audience: All R&D Center Staff (164 employees)
owner: Platform Team
version: 1
status: draft
---

This document defines the branch lifecycle management, branch naming rules, trunk protection policies, Commit Message formatting conventions, and environment-mapped branch merging and interception mechanisms in `abc co,ltd`'s self-hosted GitLab 16.x (`git.abc-internal.com`). This document does not cover Code Review scoring criteria, nor does it cover canary rollout approval workflows for production releases. All 164 engineers in the R&D Center, Tech Leads, Quality Engineering Team testers, and Platform Team CI/CD maintainers must strictly enforce this standard.

---

### 1. R&D Environments and Branch Topology Architecture

Per the company architecture baseline, the R&D infrastructure consists of four isolated environments: Development (`Dev`), Testing (`Test`), Staging (`Staging`), and Production (`Prod`). Code promotion strictly prohibits skipping tiers and must advance sequentially.

```
[Feature Branch feature/*] ──(MR)──> [Develop Branch develop] ──(Auto-Trigger)──> [Dev Environment]
                                                │
                                                ▼ (MR)
[Test Branch test]         ──────────────(Auto-Trigger)──────────────────────────> [Test Environment]
        │
        ▼ (Cut release branch)
[Release Branch release/v*] ──(MR)──> [Staging Branch staging] ──(Auto-Trigger)──> [Staging Environment]
                                                │
                                                ▼ (MR + Dual Sign-Off)
[Trunk Branch main]        ──────────────(Auto-Tag)──────────────────────────────> [Prod Environment (ACK)]
```

#### Environment-to-Branch Mapping Baseline

| Runtime Environment | Corresponding Branch | Protection Level | Triggered Pipeline (GitLab CI) | Allowed Merge Roles | Data Access Boundary |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Development (`Dev`)** | `develop` | Protected | Auto-build, unit tests, deploy to Dev namespace | Developer, Maintainer | Mock data and local/Dev databases only |
| **Testing (`Test`)** | `test` | Protected | Static code analysis (SAST), automated smoke & integration tests | Developer, Maintainer | Masked synthetic data only; direct connection to Prod storage prohibited |
| **Staging (`Staging`)** | `staging` / `release/*` | Protected (Strict) | Full automated regression suite, dependency vulnerability scan | Owning Domain Tech Lead | Dedicated masked Staging DB with prod-aligned config |
| **Production (`Prod`)** | `main` | Protected (Highest) | Push artifacts to Harbor Prod image registry; cut immutable release tag | Maintainer only (Dual Sign-Off triggered) | Live production environment (Alibaba Cloud ACK) |

---

### 2. Branch Categories and Naming Conventions

Aside from long-lived protected trunk branches, all daily development branches are ephemeral and must be deleted upon task completion. Branch names must use strictly lowercase English letters, digits, hyphens `-`, and slashes `/`; **underscores, spaces, or non-ASCII/Chinese characters are strictly prohibited**.

#### 1. Branch Naming Matrix

| Branch Type | Naming Format | Source Branch | Target Branch | Typical Business Scenario & Example | Lifecycle |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Feature Development** | `feature/<jira-id>-<brief-desc>` | `develop` | `develop` | Routine Order domain feature work:<br>`feature/ORDER-1024-split-order` | Auto-cleaned by GitLab after merging into `develop` |
| **Routine Bug Fix** | `fix/<jira-id>-<brief-desc>` | `develop` or `test` | `develop` or `test` | Integration / QA phase bug fix:<br>`fix/INV-2048-stock-lock-leak` | Deleted immediately after defect verification passes |
| **Release Stabilization** | `release/v<x.y.z>` | `test` | `staging` and `main` | Pre-release staging stabilization before sprint freeze:<br>`release/v2.14.0` | Deleted after production release and tagging |
| **Production Hotfix** | `hotfix/<jira-id>-<brief-desc>` | `main` | `main` and `develop` | Emergency mitigation for production P0/P1 defects:<br>`hotfix/SETTLE-3091-calc-round-err` | Deleted after production verification and back-merge to `develop` |

#### 2. Compliant vs. Non-Compliant Examples
- **Compliant**: `feature/ORDER-882-batch-query`, `fix/SETTLE-102-invoice-null-pointer`, `hotfix/DATA-501-kafka-offset-reset`
- **Non-Compliant**:
  - `dev_zhangsan` (uses personal name, lacks ticket link and standard prefix);
  - `feature-test-order` (missing Jira ID; fails automated GitLab Push Rules validation);
  - `fix/BUG_Inventory_Oversell (non-ASCII/uppercase underscores)` (contains non-ASCII or uppercase underscores, breaking CI container build scripts).

---

### 3. Commit Message Formatting Convention

Git commit messages strictly follow the Conventional Commits specification and **must link a Jira story or defect ID** to enable automated bidirectional synchronization with project boards.

#### 1. Standard Commit Structure
```text
<type>(<scope>): [<Jira-ID>] <subject>

[optional body]

[optional footer(s)]
```

#### 2. Field Specifications
- **`type` (Required)**: Must be one of the following standard keywords:
  - `feat`: New feature (corresponds to Jira Story/Task);
  - `fix`: Bug fix (corresponds to Jira Bug);
  - `refactor`: Code refactoring (neither new feature nor bug fix);
  - `perf`: Performance improvement or query optimization;
  - `test`: Adding or updating unit/integration tests;
  - `chore`: Build process, dependency upgrades, or auxiliary tooling changes;
  - `docs`: Code comments or Markdown documentation changes only.
- **`scope` (Required)**: Specifies the module or domain, e.g., `(order)`, `(inventory)`, `(settlement)`, `(infra)`.
- **`[Jira-ID]` (Required)**: Must be uppercase and enclosed in square brackets, e.g., `[ORDER-1024]`.
- **`subject` (Required)**: Concise description of the core change, starting with a lowercase letter, no trailing period, limited to 50 English characters (or 30 Chinese characters).

#### 3. Compliant vs. Non-Compliant Examples
- **Compliant**:
  ```bash
  feat(order): [ORDER-1024] add split delivery logic for bulk purchase
  fix(inventory): [INV-2048] fix concurrent lock timeout on redis cluster
  perf(settlement): [SETTLE-3091] optimize postgresql index for monthly bill query
  ```
- **Non-Compliant**:
  - `update code` (no type, no Jira ID, no meaningful context);
  - `fix bug` (impossible to identify the business defect or modified module);
  - `feat: [ORDER-1024] finished coding` (missing scope and overly vague description).

---

### 4. Protected Branches and Server-Side Enforcement Mechanisms

GitLab 16.x enforces strict server-side branch protection policies and Push Rules hooks to block non-compliant pushes at the system level.

#### 1. Protected Branch Access Policy Matrix

| Branch Pattern | Direct Push Allowed | Allowed to Open MR | Allowed to Merge | Enforced Protection Settings |
| :--- | :--- | :--- | :--- | :--- |
| `main` | **No one (Strictly Prohibited)** | Maintainer | Maintainer only (after Dual Sign-Off) | • Require merge request approvals<br>• Reject force push<br>• Allowed to delete: No one |
| `staging` | **No one** | Developer, Maintainer | Owning Domain Tech Lead | • Reject force push<br>• Delete branch on merge |
| `test` | **No one** | Developer, Maintainer | Developer, Maintainer | • Reject force push |
| `develop` | **No one** | Developer, Maintainer | Owning Domain Tech Lead / Senior Engineer | • Require code owner review<br>• Reject force push |

#### 2. Server-Side Push Rules Hard Validations
GitLab enables global Pre-receive hooks; if any of the following conditions occur, the server immediately rejects the push:
1. **Direct Push to Protected Branches Blocked**: Any direct `git push` to `main`, `staging`, `test`, or `develop` is hard-rejected; all changes must go through a web UI Merge Request.
2. **Force Push Prohibited**: `git push --force` and `git push -f` to rewrite commit history are prohibited repository-wide.
3. **Commit Message Regex Validation**: The server validates every commit against the regex:
   ```regex
   ^(feat|fix|refactor|perf|test|chore|docs)\(([a-z0-9_-]+)\):\s+\[[A-Z]+-[0-9]+\]\s+.+
   ```
   Commits failing this regex are rejected directly by the server upon `git push`.
4. **Single-File Size Limit**: Any commit containing a file exceeding **50MB** is blocked immediately; build artifacts and static binaries must be uploaded to Nexus or Harbor and never committed to Git.

#### 3. Engineering Conduct Rules
- **[Mandatory]** Requesting temporary removal of `main` branch protection rules for any reason to bypass MRs is strictly prohibited.
- **[Mandatory]** When merging an MR, engineers must check "Delete source branch" and select "Squash commits" (squashing into one clean commit) to keep the trunk Git history linear and clean.
- **[Recommended]** Engineers should run `git config core.hooksPath .githooks` locally to enable the repository's standardized client-side hooks and catch formatting issues before pushing.

---

### 5. Common Errors and Support Channels

| Common Rejection Error | Root Cause | Quick Resolution |
| :--- | :--- | :--- |
| `GL-HOOK-ERR: Commit message does not match regex...` | One or more historical commits in the push lack a Jira ID or have a misspelled type. | Run `git commit --amend` locally (or `git rebase -i` for multiple commits) to fix the message format before pushing again. |
| `GitLab: You are not allowed to push code to protected branches on this project.` | Attempted a direct push to protected `develop`, `test`, or `main` branches. | Undo the direct push target, create a local `feature/` or `fix/` branch, push it to remote, and open an MR in the GitLab web UI. |
| `GL-HOOK-ERR: File exceeds size limit (50MB)...` | Accidentally committed local logs, compiled binaries, or LLM weight bundles. | Use `git filter-branch` or `git reset` locally to purge the file completely from commit history and add it to `.gitignore`. |

- **Repository Configuration Support**: Platform Team CI/CD Team (`[Platform] GitLab Infrastructure Support` Feishu group)
- **Urgent Hotfix Channel Inquiries**: Platform Team On-Call SRE (Feishu contact: `@oncall-sre`)

---

### 6. Out of Scope for This Document

For adjacent engineering lifecycle standards, refer to the dedicated procedures:
- Code Review (CR) scoring criteria, Jira status automation, and per-MR diff size limits: *Code Review and Merge Gate Standard*.
- Automated smoke test execution and quality gate failure blockers: *Test Platform and Release Quality Gate Management Standard*.
- Production release windows (10:00–16:00), dual-sign-off approvals, and Kubernetes rolling upgrades: *Production Release and Change Management Standard Operating Procedure (SOP)*.
- R&D environment data isolation and prohibition on production data backflow: *R&D Runtime Environment Management and Data Backflow Prevention Standard*.
