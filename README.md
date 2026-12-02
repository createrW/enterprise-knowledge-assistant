<h1 align="center">Enterprise Multi-Model Knowledge Assistant</h1>

<p align="center">
  Internal knowledge Q&amp;A where departments cannot see each other's content:<br/>
  <b>Access control applies before retrieval</b> · <b>Citations point back to the source text</b> · <b>Tools run as the employee</b>
</p>

English · [简体中文](README_CN.md)

<div align="center">

[Installation](#installation) · [Demo walkthrough][demo] · [Architecture][architecture] · [Threat model][threat-model] · [Acceptance report][acceptance]

[![CI][badge-ci]][ci-workflow]&nbsp;[![Version v0.3.0][badge-version-en]](CHANGELOG.md)&nbsp;[![Base AnythingLLM @ b0144700][badge-base-en]][upstream-commit]&nbsp;[![Runtime Node.js 24][badge-node-en]][devbox-dockerfile]&nbsp;[![Database SQLite · Prisma][badge-db-en]][prisma-schema]&nbsp;[![Vector store LanceDB][badge-vector-en]][arch-topology]&nbsp;[![Tool protocol MCP][badge-mcp-en]][arch-mcp]

</div>

### Live Role-Based Walkthroughs (MP4 · Play / Pause & GitHub Inline Preview)

> Open [`docs/validation/ui/en/demo-player.html`](docs/validation/ui/en/demo-player.html) locally for the interactive tabbed MP4 player with Play/Pause, timeline scrubbing, and speed controls (`0.75×` / `1.0×` / `1.25×`). On GitHub.com, the inline walkthrough animations render directly below (click any animation to open its `.mp4` video file).

**1. R&D Engineer (`alice`) — Four-Model Dropdown (`deepseek-v4.1.flash` + Claude 4.5/4.6) & `skills/xxxx` Chips**

<video src="docs/validation/ui/en/demo-user-rd.mp4" poster="docs/validation/ui/en/en-sources-pages.png" controls playsinline preload="metadata" width="100%">
  <a href="docs/validation/ui/en/demo-user-rd.mp4"><img src="docs/validation/ui/en/demo-user-rd.gif" alt="Role 1 Walkthrough — R&D Engineer (alice)" width="100%" /></a>
</video>

<details>
<summary><b>2. Finance Analyst (<code>bob</code>) — Self-Hosted <code>deepseek-v4.1.flash</code>, <code>claude-haiku-4-5</code> &amp; Pre-Retrieval Isolation</b></summary>
<br/>
<video src="docs/validation/ui/en/demo-role-finance.mp4" poster="docs/validation/ui/en/en-cross-dept.png" controls playsinline preload="metadata" width="100%">
  <a href="docs/validation/ui/en/demo-role-finance.mp4"><img src="docs/validation/ui/en/demo-role-finance.gif" alt="Role 2 Walkthrough — Finance Analyst (bob) & Cross-Department Isolation" width="100%" /></a>
</video>
</details>

<details>
<summary><b>3. Platform Administrator (<code>admin</code>) — TTFT p50 / p95 / p99 Observability &amp; Allowlist Ops</b></summary>
<br/>
<video src="docs/validation/ui/en/demo-admin-ops.mp4" poster="docs/validation/ui/en/en-model-stats.png" controls playsinline preload="metadata" width="100%">
  <a href="docs/validation/ui/en/demo-admin-ops.mp4"><img src="docs/validation/ui/en/demo-admin-ops.gif" alt="Role 3 Walkthrough — Platform Administrator (admin) Observability & Governance" width="100%" /></a>
</video>
</details>

This is an internal knowledge Q&A system built on a pinned version of the open-source project [AnythingLLM][upstream]. Each department has its own knowledge base and its own set of selectable models. Employees ask questions through the web UI, the official CLI, or the API. Answers come with citations that point back to the source text, and the model can call internal tools with the employee's own permissions.

It targets three questions a company has to answer before handing internal documents to an LLM: who can see what, what an answer is based on, and on whose behalf the model acted. Each one has its own implementation and automated tests.

> [!NOTE]
> Automated tests and load benchmarks run against a deterministic mock model (with configurable TTFT and chunk pacing) so every check is reproducible offline; the isolated `live` stack connects to the official Claude Anthropic API and self-hosted OpenAI-compatible endpoints. Verification focuses on access control, state consistency, protocol behavior, and streaming latency rather than subjective answer grading; architectural boundaries are listed under [Known limitations](#known-limitations).

| At a glance | Details |
|---|---|
| Change size | 291 files changed relative to upstream, 43,335 lines added, 1,741 removed, 9 database migrations |
| Tests | 3,406 jest tests pass (5 skipped, matching upstream baseline); 152 `node:test` E2E tests pass (148 core + 4 corpus isolation); 7 Playwright browser E2E tests pass |
| Concurrency & latency | Open-loop SSE `load`/`stress` max sustainable throughput 5 RPS (knee at 10 RPS), 0 cross-dept leaks; k6 10 RPS mixed API p95 = `446.50 ms` (0% err) |
| Verification | 27-row access-control regression matrix, 19 threats each mapped to tests, recorded in the [acceptance report][acceptance] |
| Models | Supports official Claude API (`claude-sonnet-4-6` / `claude-opus-4-6`) and self-hosted OpenAI-compatible endpoints, plus `/settings/model-stats` TTFT dashboard |
| Runtime | Isolated `dev` (`13001`), `test` (`13003`), and `live` (`13005`) stacks in containers: dedicated Colima VM locally, native docker on CI and Linux |

## Contents

- **About the project**: [The problem](#the-problem) · [Capabilities and evidence](#capabilities-and-evidence) · [System overview](#system-overview) · [UI](#ui)
- **Getting started**: [Installation](#installation) ([Requirements](#requirements) · [Steps](#steps) · [Configuration](#configuration)) · [Usage](#usage) ([Web](#web) · [CLI](#cli) · [Developer API](#developer-api))
- **Design and verification**: [Key design](#key-design) · [Verification](#verification) · [Known limitations](#known-limitations)
- **Project information**: [Relationship to upstream](#relationship-to-upstream) · [Repository layout](#repository-layout) · [Documentation](#documentation) · [Engineering process](#engineering-process) · [Contributing](#contributing) · [License](#license)

## The problem

Getting a retrieval-augmented generation (RAG) demo running over internal documents is not hard. The hard part is the set of things that must hold before it can go live inside a company:

- An R&D employee must not be able to get answers from Finance documents, and this restriction must be the same across the web UI, the API, and the CLI.
- Documents get updated and deleted, and old content must stop appearing in answers and citations.
- An answer must trace back to a specific location in the source text, not just a file name.
- When the model calls internal systems for an employee, it must use that employee's own permissions; write operations need the employee's approval and must be auditable afterwards.

The project first selected a base among candidate open-source projects ([ADR-0001](docs/architecture/adr-0001-base-selection.md)), then [reproduced the problems](docs/validation/reproduction.md) on unmodified upstream, then filled in what was missing, pinning each item down with automated tests.

Reproduction confirmed a real gap: upstream developer API keys are not bound to a user, so any key can read across departments (upstream issue [#6661](https://github.com/Mintplex-Labs/anything-llm/issues/6661)). The fix was packaged as a patch that can be submitted upstream on its own; see [Relationship to upstream](#relationship-to-upstream).

## Capabilities and evidence

In the evidence column, the number after "E2E" is the prefix of a test file under `tests/e2e` and links to that file. The number after "matrix" is a row of the [access-control regression matrix][matrix]; each row corresponds to a test in [`90`][e2e-90] whose name starts with "矩阵 NN" (matrix NN).

| Capability and approach | Evidence |
|---|---|
| **Department isolation**<br/>A department is a workspace and also a vector store namespace. Membership is checked before the vector query; non-members get 404, and other departments' content never enters the model context | E2E [`00`][e2e-00], [`20`][e2e-20], [matrix][matrix] 01-03. The mock model records the prompt it receives, and tests assert directly that it contains no content from other departments |
| **Same permissions across web, API, and CLI**<br/>API keys are bound to a user and stored only as hashes; every `/v1` route declares an access level and the default is deny; the official CLI is unmodified | Route inventory test [`routeAccessInventory`][route-inventory]; E2E [`12`][e2e-12], [`20`][e2e-20], [`21`][e2e-21] |
| **Reliable indexing**<br/>A persistent job table plus an in-process worker. Failures retry automatically with backoff and can also be retried manually; work resumes after a service restart | E2E [`30`][e2e-30]; restart recovery script [`restart-recovery.sh`][restart-recovery] |
| **Consistent updates and deletes**<br/>Records change first, vectors are cleaned afterwards; reads only accept active documents; historical citations become "deleted" | E2E [`31`][e2e-31], [matrix][matrix] 16-18 |
| **Citations you can locate**<br/>Originals are kept, with page numbers and character offsets recorded; the viewer highlights the cited passage; originals download subject to permissions | E2E [`32`][e2e-32], [`40`][e2e-40] |
| **Model allowlist & latency stats**<br/>Supports official Claude Anthropic API and self-hosted OpenAI-compatible endpoints; admins configure per-department allowlists, provider badges, and `/settings/model-stats` TTFT quantiles | E2E [`50`][e2e-50], [`51`][e2e-51]; Jest [`modelStats`](upstream/anything-llm/server/__tests__/utils/observability/modelStats.test.js) |
| **Tools run as the employee**<br/>MCP tools are authorized per department, and calls carry the employee's own credential; write operations require the employee's approval in the web UI and are always rejected from the API and CLI; every call leaves a redacted audit record | E2E [`60`][e2e-60], [`61`][e2e-61], [matrix][matrix] 21-24 |
| **3-stack isolation & live mode**<br/>Separate containers, volumes, secrets, and ports for `dev` (`13001`), `test` (`13003`), and `live` (`13005`); destructive test scripts reject `live` | [Environment isolation guide](docs/operations/environments.md); `env/bin/verify-isolation` |
| **Real-browser E2E & load testing**<br/>Playwright suite verifies login isolation, citations, model picker, MCP approvals, indexing, and `/settings/model-stats`; open-loop SSE + k6 measures p50/p95/p99 and 0 leaks | [`tests/browser/`](tests/browser/); [`perf/`](perf/) & [load report](perf/reports/20261201T185315Z-load/report.md) |

## System overview

```mermaid
flowchart TB
  subgraph clients["Entry points"]
    web["Web UI<br/>Login session (JWT)"]
    cli["Official CLI and developer API<br/>User-bound API key"]
  end

  subgraph app["AnythingLLM (pinned version + this project's changes)"]
    authn["Identity resolution<br/>Both entry points resolve to the same user"]
    authz["Access control<br/>Membership check · /v1 access levels"]
    chat["Retrieval and chat<br/>Check first, then query the vector store"]
    idx["Indexing job worker<br/>Persistent · retries · restart recovery"]
    tools["Tool calls<br/>Department authorization · own credential · write approval"]
  end

  subgraph data["Data"]
    sql[("SQLite<br/>Users · workspaces · jobs · credentials · audit")]
    vec[("LanceDB<br/>One namespace per department")]
    files[("Originals and parsed output")]
  end

  subgraph ext["External endpoints (mocks in dev/test · real APIs in live)"]
    ma["Self-hosted OpenAI endpoint"]
    mb["LiteLLM gateway"]
    mc["Claude official API"]
    mcp["Ticketing system (MCP)"]
  end

  web --> authn
  cli --> authn
  authn --> authz
  authz --> chat
  authz -->|"Enqueue"| idx
  authz --> sql
  chat --> vec
  chat -->|"Allowlisted model"| ma
  chat --> mb
  chat --> mc
  chat --> tools
  tools -->|"Caller's own credential"| mcp
  tools -->|"Audit record"| sql
  idx --> vec
  idx --> files
```

The core idea fits in one sentence: **a department is a workspace**. Retrieval, model context, citations, originals, model selection, and tool authorization all depend on whether the current user is a member of that workspace. Web sessions and user-bound API keys resolve to the same user, so permissions are the same at every entry point. The full description is in the [architecture document](docs/architecture/architecture.md).

## UI

| Single-button 4-model dropdown | Interactive `skills/xxxx` chips & structured Q&A |
|:---:|:---:|
| ![Single-button model dropdown listing deepseek-v4.1.flash, claude-sonnet-4-6, claude-opus-4-6, and claude-haiku-4-5][shot-picker] | ![Structured Markdown answer with inline skills/oncall-runbook chip and loaded status][shot-sources] |
| Compact top-left selector listing `deepseek-v4.1.flash` (`Self-Hosted`), `claude-sonnet-4-6`, `claude-opus-4-6`, and `claude-haiku-4-5` | Typing `skills/xxxx` converts into an inline skill chip and streams structured Markdown with bottom-left `skills: xxxx loaded` confirmation |

| Pre-retrieval cross-department isolation | Model observability (TTFT p50 / p95 / p99) |
|:---:|:---:|
| ![A Finance employee asks about R&D content and sees zero R&D records][shot-cross-dept] | ![Admin Model Observability dashboard with TTFT quantile chart and provider breakdown][shot-stats] |
| `bob` in Finance asks an R&D question; `0` R&D records are retrieved and only authorized Finance scope is surfaced | Real-time streaming TTFT & E2E quantiles (`p50 / p95 / p99`), error rates, and token volume across all providers |

| Zero-downtime re-indexing | Redacted call audit history |
|:---:|:---:|
| ![Document manager showing indexing progress and retry count][shot-indexing] | ![Tool call log][shot-logs] |
| Replacing a document shows live retry state while the active version continues serving queries uninterrupted | Every tool invocation is logged per employee with redacted payloads and execution timing |

The answers in the screenshots come from the mock model. It echoes back the question it received and the "markers" in its context. Every demo document has a unique marker, so tests can assert directly which documents entered the model context instead of relying on the model happening not to mention something. All 64 screenshots and how they were captured are in [UI runtime verification](docs/validation/ui/README.md); the demo walkthrough is in [docs/demo.md](docs/demo.md).

## Installation

### Requirements

| Requirement | Version | Notes |
|---|---|---|
| Operating system | macOS or Linux | macOS verified on Apple Silicon; on Linux use `CKB_RUNTIME=docker` for native docker |
| [Colima][colima] | 0.10 or later | Provides the dedicated VM; verified with 0.10.3 |
| Docker CLI | With the compose plugin | Verified with Engine 29.5 and Compose 5.6 |
| Resources | 4 vCPU, 5 GiB memory | The VM defaults; reserve 20 GB of disk for the first build |

The host does not need Node or any project dependency; they all live in containers inside the VM. The scripts use the Docker context `colima-ckb` only within their own process and do not touch other Colima profiles or Docker contexts already on the host.

### Steps

```bash
git clone https://github.com/createrW/enterprise-knowledge-assistant.git
cd enterprise-knowledge-assistant

env/bin/vm-up      # create and start the dedicated VM (profile ckb), about 1-2 minutes the first time
env/bin/app-up     # generate local secrets, build and start the app stack, about 5 minutes the first time
env/bin/seed       # seed demo data: two departments, three accounts, demo documents
cli/build.sh       # build the official CLI
```

Check that the app is ready:

```bash
curl -s http://127.0.0.1:13001/api/ping
```

Once it returns `{"online":true}`, open <http://127.0.0.1:13001> and log in. More detail and common problems are in the [startup guide][startup].

### Configuration

Configuration lives in three local files. Scripts generate them, git ignores them, and they must not be committed:

| File | Contents and how it is generated |
|---|---|
| `env/app.env` | App secrets `JWT_SECRET`, `SIG_KEY`, `SIG_SALT`, plus model endpoint settings. Generated from the template `env/app.env.example` the first time `env/bin/app-up` runs |
| `env/ckb.env` | Demo account passwords, test tokens for the mock services, and demo tool credentials. Generated together with `env/app.env` |
| `env/demo-keys.env` | Demo API keys for alice and bob. Written by `env/bin/seed` and reissued after an environment reset |

Both model endpoints are connected through environment variables only: endpoint A uses `GENERIC_OPEN_AI_*` and endpoint B uses `LITE_LLM_*`, and both point at the repository's mock model by default. How to connect real models, and the limits of that path, are under [Two model endpoints](#two-model-endpoints).

## Usage

### Web

Open <http://127.0.0.1:13001> and log in. The UI language can be switched to Chinese under "Account settings › Language preference".

| Account | Role | Password |
|---|---|---|
| `admin` | Administrator, can access every department | `CKB_ADMIN_PASSWORD` in `env/ckb.env` |
| `alice` | R&D employee | `CKB_ALICE_PASSWORD` in `env/ckb.env` |
| `bob` | Finance employee | `CKB_BOB_PASSWORD` in `env/ckb.env` |

The [demo walkthrough][demo] goes through the main scenarios by role: the admin uploads a new version and watches indexing progress; alice picks a model, asks a question, locates the source text, and downloads the original, then approves a write operation and checks the call log; finally bob attempts unauthorized access. What each step looks like is shown under [UI](#ui) above.

### CLI

The CLI is the unmodified official CLI, and identity is determined entirely by the API key. Demo keys are in `env/demo-keys.env`; employees can also create their own keys in the web UI's account settings.

```bash
set -a; source env/demo-keys.env; set +a
ANYTHING_LLM_API_KEY="$CKB_DEMO_KEY_ALICE" \
  cli/any prompt -w rd "What is the weekly handoff passphrase?" < /dev/null
```

```text
[mock:alpha/ckb-alpha] Question received: What is the weekly handoff passphrase?. Context markers: RD-7731, RD-7733, RDV1-1001
```

The mock model echoes back the question and the markers in its context (`Context markers: ...`). All three markers come from R&D documents, proving that only R&D content entered the model context. Switch to the Finance workspace where `alice` is not a member: the server returns 404, and the CLI prints `Stream request failed with status 404` and exits with code 1:

```bash
ANYTHING_LLM_API_KEY="$CKB_DEMO_KEY_ALICE" \
  cli/any prompt -w finance "What is the travel authorization code?" < /dev/null
```

<details>
<summary>CLI options and environment variables</summary>

- `-w <slug>`: select the workspace, that is, the department. Employees should always set it
- `-t`, `--nt`: select an existing chat thread, or create a new one
- `-S`: turn off streaming output
- `-a`: attach an image
- `ANYTHING_LLM_API_KEY`: the caller's own API key
- `ANYTHING_LLM_DEFAULT_WORKSPACE_SLUG`: the workspace used when `-w` is omitted

</details>

When calling from a script without piped input, add `< /dev/null`; otherwise the CLI waits on standard input indefinitely. Full details are in [cli/README.md](cli/README.md).

### Developer API

The same key can call `/api/v1` directly, with the same permissions as the web UI and CLI:

```bash
set -a; source env/demo-keys.env; set +a
for ws in rd finance; do
  curl -s -o /dev/null -w "$ws %{http_code}\n" \
    -H "Authorization: Bearer $CKB_DEMO_KEY_ALICE" \
    "http://127.0.0.1:13001/api/v1/workspace/$ws"
done
```

```text
rd 200
finance 404
```

alice is a member of R&D but not of Finance, so the second request gets 404; the reason is explained under [Access control applies before retrieval](#access-control-applies-before-retrieval). The full API is in the Swagger docs of the running instance at <http://127.0.0.1:13001/api/docs>.

Tool call logs can also be read through `GET /api/v1/tool-call-logs`: an employee's key reads only that employee's records, while an admin key reads all of them and can filter by user and status.

<details>
<summary>Common commands: start, stop, reset, test</summary>

| Command | What it does |
|---|---|
| `env/bin/app-up [--no-build]` | Build and start the app stack; `--no-build` skips the build and starts directly |
| `env/bin/app-down` | Stop the app containers and keep the data |
| `env/bin/app-reset` | Wipe app data (database, vector store, uploads), restart, and reseed |
| `env/bin/seed` | Seed demo data; safe to rerun, it only fills in what is missing |
| `env/bin/e2e [--no-reset] [test file]` | Run end-to-end tests; by default it resets and seeds first, `--no-reset` runs against the current environment |
| `env/bin/dx <command>` | Run a command in the dev container, for example `env/bin/dx node -v` |
| `env/bin/verify-isolation` | Check the isolation boundary and port policy |
| `env/bin/down [--purge]` | Stop the whole compose project; `--purge` also deletes the data volumes |
| `env/bin/vm-down [--delete]` | Stop the VM; `--delete` removes it entirely |

</details>

## Key design

### Access control applies before retrieval

```mermaid
sequenceDiagram
  autonumber
  participant U as Employee (web or CLI)
  participant S as Server
  participant V as Vector store
  participant L as Model endpoint
  U->>S: Ask a question in a department's workspace
  S->>S: Resolve identity (JWT or user-bound key)
  alt Not a member of the department
    S-->>U: 404, indistinguishable from "workspace does not exist"
    Note over S,L: Neither the vector store nor the model is accessed
  else Member
    S->>V: Search only within the department's namespace
    V-->>S: Candidate chunks
    S->>S: Keep only chunks from active documents
    S->>L: Question and chunks (model must be allowlisted)
    L-->>S: Streamed answer
    S-->>U: Answer and citations (document, page, offset)
  end
```

- Filtering happens before the vector query, not by retrieving first and then filtering results by permission, so other departments' chunks are never in the candidate set.
- Every `/v1` route declares an access level: authenticated, member, self, or admin. If a new route has no declaration, the route inventory test fails.
- Non-members and "does not exist" get the same 404, so the API does not reveal whether a department or document exists.

### Indexing is a persistent job

```mermaid
stateDiagram-v2
  direction LR
  [*] --> queued: Enqueue
  queued --> processing: Claim
  processing --> succeeded: Success
  processing --> queued: Retry or restart recovery
  processing --> failed: Not retryable or retries exhausted
  failed --> queued: Manual retry
  queued --> cancelled: Document removed
  processing --> cancelled: Document removed
  succeeded --> [*]
```

- Embedding, replacement, and cleanup all go through the job table. The API returns the job immediately and the UI shows progress live; the state survives a page refresh or a service restart.
- Before each attempt starts, chunks that a previous attempt may have written are cleared first, so retries and restarts leave no duplicate or orphaned data.
- When a document is replaced, the old version stays in effect until the new version finishes indexing; if the new version fails, the old one is unaffected.

### Consistent updates and deletes

Whether a document is "live" is decided only by its database record. Deletes and replacements both change the record first and clean vectors afterwards, and every read path filters by active documents. As soon as a request completes, retrieval, model context, and citations reflect the new state; physical cleanup of vectors and caches is done by background jobs and is eventually consistent. Citations in past conversations that point to a deleted document show as "deleted" and no longer carry the text. The full ordering and boundaries are in the [consistency policy](docs/architecture/consistency-policy.md).

### Tools run as the employee

```mermaid
flowchart TD
  call(["Model decides to call a tool"]) --> auth{{"Department has authorized this server? Caller still a member?"}}
  auth -->|"No"| denied["Reject"]
  auth -->|"Yes"| cred{{"Caller has configured their own credential?"}}
  cred -->|"No"| missing["Send no request"]
  cred -->|"Yes"| ro{{"Read-only tool?"}}
  ro -->|"Yes"| exec["Call with the caller's own credential"]
  ro -->|"No, from CLI or developer API"| need["Reject: write operations can only be approved in the web UI"]
  ro -->|"No, from the web UI"| confirm{{"Caller approves on the approval card?"}}
  confirm -->|"Rejected, or no action within 120 seconds"| rejected["Do not execute"]
  confirm -->|"Approved"| exec
  denied --> audit[("Audit record: parameters and result preview redacted")]
  missing --> audit
  need --> audit
  rejected --> audit
  exec --> audit
```

- Credentials are stored encrypted per user and are write-only, never echoed back; admins can see only whether one is configured, not its contents.
- Whether a tool is read-only is decided by server configuration, not by what the MCP server declares about itself.
- Authorization and membership are rechecked on every call: if authorization is revoked mid-session, the next call is rejected.
- Every outcome goes into the audit record, including rejected and timed-out calls. Employees see only their own records; admins see all of them.

### Two model endpoints

Model providers are wired entirely through per-stack environment configuration (`dev`, `test`, and `live`): the `live` stack connects to the official Claude API (`anthropic`: `claude-sonnet-4-6` / `claude-opus-4-6`) and self-hosted OpenAI-compatible endpoints (`generic-openai`), while `dev` and `test` bind to deterministic mock endpoints. Admins configure the selectable model allowlist per department; an employee's selection applies only to that conversation, every request is validated server-side (403 if outside the allowlist), and per-model TTFT and end-to-end percentiles are exposed at `/settings/model-stats`. Setup details are in [Environment isolation & live setup](docs/operations/environments.md).

## Verification

The results below come from local runs. GitHub Actions now runs lint, unit tests, patch checks, and end-to-end tests on every push and pull request (see the badge above, and the [CI section of the testing approach](docs/testing.md#ci) for details). The commands after the table reproduce the automated parts.

| Layer | Tool | Scale | What it shows |
|---|---|---|---|
| Unit and integration | jest | 3,406 pass (167 suites pass, 1 skipped); 5 skipped, matching upstream baseline | Logic for middleware, the model layer, chunking and offsets, consistency, access decisions, model stats & timeouts, and tool authorization/auditing |
| End-to-end | `node:test`, zero dependencies | 152 pass (148 core incl. Anthropic provider + 4 `abc-v1` corpus isolation), plus restart recovery, lease conflict, and backup/restore scripts | Real HTTP, SSE, WebSocket, and official CLI behavior plus multi-dept corpus isolation |
| Access-control regression matrix | End-to-end test `90` | 27 rows, plus 5 acceptance scenarios | The expected result for every entry point and every unauthorized attempt |
| Browser E2E & UI verification | Playwright Chromium + screenshots | 7 Playwright tests pass; 70 screenshots total (including 6 `v3-*.png` captures) | Login isolation, streaming citations, model picker, approval cards, indexing, and `/settings/model-stats` |
| Concurrency & SSE load tests | `perf/sse-bench.mjs` + `grafana/k6` | `load` (1–20 RPS + k6 10 RPS) and `stress` (knee at 10 RPS + k6 20 RPS) | Open-loop SSE TTFT/E2E percentiles, 0 leaks, 429 burst limiting, and SQLite busy retries |
| Patch verification | `scripts/verify-patches.sh` | Two patches | The exported patches apply to a clean upstream copy and the tests pass |

### Performance and load testing

Benchmarks ran on the isolated `test` stack (4 vCPU / 5,142,581,248 B VM) with controlled mock LLM streaming latency (TTFT 300±50 ms, 20 chunks × 20 ms). See [load report](perf/reports/20261201T185315Z-load/report.md) and [stress report](perf/reports/20261201T184939Z-stress/report.md):

| Benchmark | Load | Succeeded / Errors | Corrected TTFT (p50 / p95 / p99) | E2E / Additional observations |
|---|---|---|---|---|
| Zero-latency baseline (SSE) | 5 RPS (50 reqs) | 50 / 50 (0%) | `105.48 / 206.72 / 252.34 ms` | E2E p99 = `266.3 ms`, **0** cross-dept leaks |
| Load ladder (SSE) | 1 RPS (60 reqs) | 60 / 60 (0%) | `426.34 / 506.57 / 554.13 ms` | — |
| Load ladder (SSE) | 2 RPS (120 reqs) | 120 / 120 (0%) | `434.14 / 511.27 / 720.69 ms` | — |
| Load ladder (SSE, sustainable peak) | 5 RPS (300 reqs) | 300 / 300 (0%) | `434.34 / 731.01 / 833.94 ms` | E2E p95 = `1108.9 ms`, p99 = `1232.35 ms` |
| Load ladder (SSE) | 10 RPS (600 reqs) | 600 / 600 (0%) | `479.52 / 4867.18 / 6257.08 ms` | Exceeds p99 ≤ 5000 ms SLA; 20 RPS dropped 558/1200 (46.50% err) |
| Stress probe (SSE) | 10 RPS knee (300 reqs) | 271 / 300 + 29 dropped (9.67% err) | `2712.51 / 8888.35 / 9386.06 ms` | Max sustainable throughput **5 RPS**, **0** leaks |
| k6 mixed API (10 RPS, 30s) | 300 reqs (get/search/chat) | 300 / 300 (0% err, 0 dropped) | — | `p50=13.09 ms`, `p95=446.50 ms` (`chat_query p95=525.20 ms`); `ckb_db_busy_retries_total` delta 0 |
| Rate-limit 429 burst | 35 sequential requests from one source | 5 / 35 returned HTTP 429 | — | First 429 carried `Retry-After: 300` |

```bash
# Two-phase API/CLI/SSE E2E on test stack
CKB_STACK=test env/bin/e2e
# Playwright real-browser E2E on test stack
CKB_STACK=test env/bin/browser-e2e
# Open-loop SSE + k6 smoke benchmark
CKB_STACK=test env/bin/perf --profile smoke
# Unit and integration tests
CKB_STACK=test env/bin/dx bash -lc 'cd upstream/anything-llm && npx jest --maxWorkers=2'
# Patch verification
CKB_STACK=test scripts/verify-patches.sh
# Shell script checks
scripts/lint-shell.sh
```

- The [threat model](docs/architecture/threat-model.md) lists 19 threats, each with its mitigation and corresponding tests, and lists the unaddressed residual risks separately.
- What is verified here is engineering behavior: the system gave the model the right content, blocked what should not go out, and recorded what happened accurately. Answer quality is out of scope; suggestions for evaluation methods are in the [testing approach](docs/testing.md).
- The 16 checks of the most recent full verification, the runtime environment, and the results are in the [acceptance report](docs/validation/acceptance-report.md).

## Known limitations

The following architectural boundaries and scope trade-offs apply to the current design:

- **Open-ended answer quality is not graded in CI.** Automated suites and load tests use deterministic mock models to assert access control, consistency, protocol behavior, and tail latency; live model evaluation methodology is outlined in [docs/testing.md](docs/testing.md).
- **Permissions are per department.** There are no document-level permissions within a department. Admins can access every department, and the upstream manager role is not bound by department isolation either, so it should not be assigned to employees.
- **API keys do not expire or rotate.** A leaked key can only be revoked by its owner or an admin.
- **Single-node write lease.** SQLite and the in-process indexing worker enforce a single-instance lease rather than multi-node horizontal scaling.
- **TLS termination is external.** Container stacks bind strictly to `127.0.0.1` ports by default and expect a reverse proxy or tunnel when exposed externally. Rate limiting and CORS tightening are built in; see `upstream/anything-llm/server/utils/security/rateLimits.js` and `tests/e2e/16-rate-limit-cors-audit.test.mjs`.
- **Deep admin sub-pages target desktop viewports**, though the primary chat interface and workspace model picker support responsive layouts.
- **The run scripts target macOS (Colima) and Linux (`CKB_RUNTIME=docker`)**; Windows is not verified.

The full list of residual risks is in the [threat model](docs/architecture/threat-model.md#残余风险与范围之外); follow-up work is in the [contribution record](docs/contributions.md#后续工作).

## Relationship to upstream

- The upstream source was imported unchanged into `upstream/anything-llm/` and then modified in place. The baseline commit is kept as the tag `upstream-baseline-b0144700`, where the contents of `upstream/anything-llm/` match upstream's files at that commit one for one.
- `patches/0001-user-scoped-api-keys.patch` is a standalone patch for "bind API keys to users". It applies directly to the pinned upstream commit and passes all tests, and the [PR description](docs/contributions/upstream-pr-user-scoped-api-keys.md) is already written. It has not been submitted upstream yet.
- `patches/all.patch` is the full set of changes relative to upstream. It matches the diff from the baseline tag to the current version byte for byte and can reproduce this repository's upstream tree at any time.
- Which capabilities reuse upstream directly, what each implementation unit changed, and how behavior differs from upstream are in the [contribution record](docs/contributions.md).

## Repository layout

| Path | Contents |
|---|---|
| `upstream/anything-llm/` | Upstream source and this project's changes to it; the import record is in `upstream/UPSTREAM.md` |
| `patches/` | Patch 0001, which can be submitted upstream, and the full patch relative to upstream |
| `env/` | Isolated environment: VM, dev container, app orchestration, and command scripts |
| `services/mock-llm/`, `services/mock-mcp/` | Mock model endpoint and mock ticketing system |
| `tests/e2e/` | End-to-end tests and the access-control regression matrix |
| `demo/` | Bilingual (`zh` / `en`) demo documents, 33-policy enterprise corpus (`abc-v1` / `abc-v1-en`), seeding scripts, and fault injection |
| `deploy/cloud-demo/` | Cloud live-demo bootstrap, Cloudflare Tunnel template, golden volume snapshot, and daily `04:00 UTC` auto-reset `systemd` timer |
| `cli/` | Build script and wrapper for the official CLI |
| `scripts/` | Patch export and verification |
| `docs/` | Plans, architecture, verification records, contribution record, and lessons learned |

## Documentation

| Document | Contents |
|---|---|
| [Startup guide](docs/startup.md) | Prerequisites, startup and everyday commands, test commands, upgrading existing data, common problems |
| [Demo walkthrough](docs/demo.md) | Demo steps by role, with a screenshot for each step |
| [Architecture](docs/architecture/architecture.md) | Runtime topology, identity and access, enforcement points, document lifecycle, tool call flow |
| [Consistency policy](docs/architecture/consistency-policy.md) | What updates and deletes guarantee on each read path |
| [Threat model](docs/architecture/threat-model.md) | Assets, trust boundaries, mitigations and tests for 19 threats, residual risks |
| [ADR-0001 base selection](docs/architecture/adr-0001-base-selection.md) | Trade-offs between AnythingLLM, LibreChat, and Onyx, and the conditions that would reverse the choice |
| [Testing approach](docs/testing.md) | Test layers; the difference between engineering tests and model quality evaluation |
| [Acceptance report](docs/validation/acceptance-report.md) | Test mapping and run results for the acceptance scenarios and the access-control regression matrix |
| [Contribution record](docs/contributions.md) | Reuse list, changes per unit, scope of the upstream patch, follow-up work |
| [Environment isolation & live setup](docs/operations/environments.md) | `dev`/`test`/`live` 3-stack isolation, guardrails, Claude & self-hosted endpoints |
| [Cloud live-demo deployment](docs/operations/cloud-demo-azure-cloudflare.md) | Azure VM + Cloudflare Tunnel + daily golden-snapshot reset + hard-capped API key |
| [Implementation plan](docs/plans/2026-11-27-001-feat-enterprise-knowledge-assistant-mvp-plan.md) | Requirements, key technical decisions, and 17 implementation units |
| [Lessons learned](docs/solutions/) | Records of solved problems, organized by category |

## Engineering process

This repository was developed with a spec-first AI collaboration workflow using [spec-first](https://github.com/leo-kuang-ai/spec-first) and Claude Code; `CLAUDE.md` and `.claude/` are their project configuration. The author set the requirements and key trade-offs. An AI coding assistant did the implementation and tests within the constraints of the plan, and the results were checked by automated review and reproducible verification. The output of every step stays in the repository:

1. **Selection**: an evidence-based decision among three candidate bases, stating the adoption conditions and the conditions that would reverse it (ADR-0001).
2. **Reproduction**: run the main flow on unmodified upstream first, and write the gaps to be filled as failing tests.
3. **Planning**: requirements, key technical decisions, and 17 implementation units, each with its verification method.
4. **Implementation**: proceed unit by unit, each with its own tests; access-control changes also go into the access-control regression matrix.
5. **Review**: three rounds of multi-role automated code review. All 13 confirmed findings from the first round were addressed; the second round found nothing above the reporting threshold, and one below-threshold suggestion was also fixed; the third round covered the v0.1.1 changes and found nothing.
6. **Verification**: 16 checks run in one pass, with results tied to the code state at that moment; only documentation changes are allowed afterwards.
7. **Capture**: problems solved along the way are written up as lessons learned for later reuse.

## Contributing

The project is currently maintained by the author alone, and Issues and pull requests are welcome. The parts added in this repository do not yet declare a license (see [License](#license)), so please confirm licensing terms with the author in an Issue before opening a pull request.

- **Reporting problems**: open a new entry in [Issues][issues] with reproduction steps, expected results, and actual results, and attach relevant logs. Ideally reproduce from a clean environment after `env/bin/app-reset`. Do not paste any values from `env/*.env`.
- **Feature suggestions**: also go in Issues; describe the use case. Suggestions that touch the permission model or would widen the changes to upstream should be discussed before any work starts.
- **Submitting changes**: branch from `main` and open a pull request when done. Before submitting, make sure that:
  - installation, builds, and tests all run inside the isolated environment (`env/bin/dx`), with nothing installed globally on the host;
  - end-to-end tests, jest, and lint all pass; the commands are in the "测试" (Testing) section of the [startup guide][startup];
  - any new `/v1` route has its access level registered in the route inventory test [`routeAccessInventory.test.js`][route-inventory], and access-control changes have been added to the access-control regression matrix;
  - after changing `upstream/anything-llm/`, you run `scripts/export-patches.sh all` to update the full patch;
  - commit messages are in Simplified Chinese, in the form `类型(范围): 说明` (type(scope): description), for example `feat(api): /v1 增加索引任务重试与模型发现接口`.

## License

- Upstream AnythingLLM is released under the MIT license; its license file is kept unchanged at [`upstream/anything-llm/LICENSE`](upstream/anything-llm/LICENSE).
- The code and documentation added in this repository do not yet declare a separate license. Until they do, please get the author's consent before using, modifying, or redistributing them.

<!-- CI badge: reads the real status of the latest GitHub Actions run -->
[badge-ci]: https://github.com/createrW/enterprise-knowledge-assistant/actions/workflows/ci.yml/badge.svg
[ci-workflow]: https://github.com/createrW/enterprise-knowledge-assistant/actions/workflows/ci.yml

<!-- Other badges: static badges with fixed text, no dynamic data -->
[badge-version-en]: https://img.shields.io/badge/Version-v0.3.0-2563eb
[badge-base-en]: https://img.shields.io/badge/Base-AnythingLLM%20%40%20b0144700-6d28d9
[badge-node-en]: https://img.shields.io/badge/Runtime-Node.js%2024-339933?logo=nodedotjs&logoColor=white
[badge-db-en]: https://img.shields.io/badge/Database-SQLite%20%C2%B7%20Prisma-003B57?logo=sqlite&logoColor=white
[badge-vector-en]: https://img.shields.io/badge/Vector%20store-LanceDB-0f766e
[badge-mcp-en]: https://img.shields.io/badge/Tool%20protocol-MCP-475569?logo=modelcontextprotocol&logoColor=white

<!-- Links -->
[issues]: https://github.com/createrW/enterprise-knowledge-assistant/issues
[upstream]: https://github.com/Mintplex-Labs/anything-llm
[upstream-commit]: https://github.com/Mintplex-Labs/anything-llm/commit/b01447009150507ae0cfd1304e3492fcaf2a92d8
[colima]: https://github.com/abiosoft/colima
[devbox-dockerfile]: env/devbox/Dockerfile
[prisma-schema]: upstream/anything-llm/server/prisma/schema.prisma
[arch-topology]: docs/architecture/architecture.md#运行拓扑
[arch-mcp]: docs/architecture/architecture.md#mcp-工具调用
[startup]: docs/startup.md
[demo]: docs/demo.md
[architecture]: docs/architecture/architecture.md
[threat-model]: docs/architecture/threat-model.md
[acceptance]: docs/validation/acceptance-report.md

<!-- Evidence: end-to-end test files, route inventory test, and access-control regression matrix -->
[e2e-00]: tests/e2e/00-smoke.test.mjs
[e2e-12]: tests/e2e/12-api-key-binding.test.mjs
[e2e-20]: tests/e2e/20-v1-access.test.mjs
[e2e-21]: tests/e2e/21-cli-parity.test.mjs
[e2e-30]: tests/e2e/30-indexing.test.mjs
[e2e-31]: tests/e2e/31-update-delete.test.mjs
[e2e-32]: tests/e2e/32-source-locations.test.mjs
[e2e-40]: tests/e2e/40-citations.test.mjs
[e2e-50]: tests/e2e/50-models.test.mjs
[e2e-51]: tests/e2e/51-anthropic-provider.test.mjs
[e2e-60]: tests/e2e/60-mcp-credentials.test.mjs
[e2e-61]: tests/e2e/61-mcp-approval-audit.test.mjs
[e2e-90]: tests/e2e/90-acceptance-matrix.test.mjs
[restart-recovery]: tests/e2e/restart-recovery.sh
[route-inventory]: upstream/anything-llm/server/__tests__/endpoints/api/routeAccessInventory.test.js
[matrix]: docs/validation/acceptance-report.md#附录-a-权限回归矩阵

<!-- UI screenshots -->
[shot-picker]: docs/validation/ui/en/en-model-picker.png "Multi-provider model allowlist"
[shot-stats]: docs/validation/ui/en/en-model-stats.png "Model observability and TTFT quantiles"
[shot-sources]: docs/validation/ui/en/en-sources-pages.png "Citations with page numbers"
[shot-viewer]: docs/validation/ui/en/en-viewer-page2.png "Locating the source text"
[shot-indexing]: docs/validation/ui/en/en-replace-retrying.png "Zero-downtime re-indexing progress"
[shot-approval]: docs/validation/ui/en/en-tool-confirm.png "Human-in-the-loop write approval"
[shot-logs]: docs/validation/ui/en/en-call-logs.png "Redacted per-employee call log"
[shot-cross-dept]: docs/validation/ui/en/en-cross-dept.png "Pre-retrieval cross-department isolation"
