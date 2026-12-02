<h1 align="center">Enterprise Multi-Model Knowledge Assistant</h1>

<p align="center">
  Multi-tenant internal knowledge Q&amp;A and MCP agent gateway:<br/>
  <b>Pre-retrieval RBAC isolation</b> · <b>Character-offset citations</b> · <b>Per-employee MCP credentials</b>
</p>

<p align="center">
  English · <a href="README_CN.md">简体中文</a>
</p>

<div align="center">

[**Live Sandbox ↗**](https://kb.kskb1.me) · [Architecture](docs/architecture/architecture.en.md) · [Threat Model](docs/architecture/threat-model.en.md) · [Consistency](docs/architecture/consistency-policy.en.md) · [Demo Walkthrough](docs/demo.md) · [Throughput Report](perf/reports/20261202-throughput-optimization/report.md) · [Real Eval Report](eval/reports/real-20261202/report.md)

</div>

---

## What It Solves

Built on a pinned [AnythingLLM](https://github.com/Mintplex-Labs/anything-llm) base (`b0144700`), this platform addresses the core security, data-lifecycle, and tail-latency gaps required before internal enterprise documents can safely be queried by LLMs:

- **Pre-Retrieval Multi-Tenant Isolation**: A department maps 1:1 to a Workspace and LanceDB namespace. Web JWTs and SHA-256 user-bound `/v1` API keys resolve to the exact same user identity (fixing upstream cross-tenant key leakage, [#6661](https://github.com/Mintplex-Labs/anything-llm/issues/6661)). Non-members receive `404` before any vector query or prompt assembly.
- **Zero-Downtime Crash-Safe Indexing**: Persistent `document_index_jobs` with SQLite WAL, `instance_leases` heartbeats, exponential backoff, atomic active-document swap, and tombstone citation filtering so replaced or deleted documents never resurface.
- **Per-Employee MCP Tool Execution**: AES-encrypted, origin-URL-bound employee credentials injected via `AsyncLocalStorage`, with mandatory human-in-the-loop WebSocket approval for mutating calls in the Web UI, hard denial (`approval_required`) on CLI/`/v1`, and redacted audit logs.
- **Streaming Resilience & Model Allowlists**: Per-workspace model allowlists (`Mock (deterministic)` labeled `mock-llm` in `dev`/`test`; Anthropic Claude & self-hosted OpenAI-compatible models in `live`), 15s SSE comment keepalives, and an independent 20s Time-To-First-Token (TTFT) guard with one-click model switching.

---

## Verified Benchmarks & Evaluation (`2026-12-02`)

| Dimension | Benchmark / Condition | Verified Result | Report |
|---|---|---|---|
| **10 RPS Tail Latency (30s)** | Open-loop SSE (`00-baseline` vs. `03-fix5abc`: LanceDB table/schema cache, `TokenManager` Map + `Promise.all`, SQLite WAL) | TTFT p50 **`5,018.49 -> 67.46 ms`** (**-98.7%**), p95 **`11,381.25 -> 262.36 ms`** (**-97.7%**), drops **`19.67% -> 0%`**, RSS `651 -> 446 MiB` | [Throughput Report](perf/reports/20261202-throughput-optimization/report.md) |
| **Sustained Load & Knee** | 300s 10 RPS soak (3,000 reqs) + 20/35 RPS ladder + k6 smoke | **`9.88` actual RPS** (`2,963/3,000` ok, `0` leaks), peak single-process plateau **`14.31 RPS`**, k6 mixed `p95 = 15.14 ms` | [Throughput Summary](perf/reports/20261202-throughput-optimization/summary.json) |
| **Bilingual Neural vs. BoW** | 158 ZH+EN questions across 84 docs & 6 depts (`ckb-embed` BoW vs. `Xenova/all-MiniLM-L6-v2`) | EN Recall@1/3 **`60%/75% -> 100%/100%`** (`MRR 1.000`); exposed CJK WordPiece drop (`93.8% -> 37.5%` ZH Recall@3) | [Real Eval Report](eval/reports/real-20261202/report.md) |
| **Real Claude Eval (`$1.72`)** | Official `claude-haiku-4-5` (`$0.42`) & `claude-sonnet-4-6` (`$1.31`) across `v2` | **`0`** cross-dept leaks (`24/24`), **`0`** stale-version hits, **`100%`** query refusal, **`100%`** MCP tool selection (`8/8`) | [Real Eval Report](eval/reports/real-20261202/report.md) |
| **Public Sandbox** | `https://kb.kskb1.me` (`CKB_PUBLIC_DEMO=1`, Azure VM + Cloudflare Zero-Trust Tunnel) | Ephemeral visitor-isolated accounts (`demo_<persona>_<hash>`, 2h TTL), 375px mobile support, daily `04:00 UTC` snapshot reset | [Cloud Demo Ops](docs/operations/cloud-demo-azure-cloudflare.md) |

---

## System Architecture

```mermaid
flowchart LR
  Clients["Web UI (JWT) / Official CLI / REST v1 (SHA-256 User Key)"] --> Auth["Identity Parity & Default-Deny AuthZ"]
  Auth -->|Non-member| Deny["404 Before Retrieval"]
  Auth -->|Member| Retrieval["Pre-Retrieval Filter (LanceDB Namespace + Active Doc Set)"]
  Retrieval --> Models["Workspace Allowlist (Anthropic / OpenAI-Compatible) + 15s Keepalive + 20s TTFT"]
  Models --> MCP["MCP Gateway (AES URL-Bound User Creds + Web Write Approval)"]
  Index["Async Index Worker (SQLite WAL + instance_leases)"] --> Retrieval
  Obs["Prometheus /metrics + Event-Loop Lag + OpenTelemetry"] -.-> Models
```

See detailed English architecture notes in [`architecture.en.md`](docs/architecture/architecture.en.md), [`consistency-policy.en.md`](docs/architecture/consistency-policy.en.md), and [`threat-model.en.md`](docs/architecture/threat-model.en.md).

---

## Quick Start

All dependencies run in isolated containers via [Colima](https://github.com/abiosoft/colima) locally (`CKB_RUNTIME=docker` on Linux/CI) across separated `dev` (`13001`), `test` (`13003`), and `live` (`13005`) stacks:

```bash
git clone https://github.com/createrW/enterprise-knowledge-assistant.git
cd enterprise-knowledge-assistant

env/bin/vm-up      # Start dedicated Colima VM (first time ~1-2 min)
env/bin/app-up     # Build and start dev stack on 127.0.0.1:13001
env/bin/seed       # Seed rd & finance workspaces, alice/bob, and demo docs
```

Verify readiness and run checks:

```bash
curl -fsS http://127.0.0.1:13001/api/ping
CKB_STACK=test env/bin/e2e          # Clean container rebuild + full node:test E2E suite
CKB_STACK=test env/bin/browser-e2e  # Playwright browser E2E suite
CKB_STACK=test env/bin/perf --profile smoke --no-reset
node scripts/probe-models.mjs       # Probe configured model endpoints (set PROBE_URL / PROBE_TOKEN)
```

---

## Incremental TypeScript & Extensibility

`upstream/anything-llm` configures strict opt-in TypeScript contracts ([`server/tsconfig.json`](upstream/anything-llm/server/tsconfig.json), [`frontend/tsconfig.json`](upstream/anything-llm/frontend/tsconfig.json)) with `yarn typecheck` enforced in [CI](.github/workflows/ci.yml). Domain contracts for workspace-scoped skills live in [`server/types/skill.ts`](upstream/anything-llm/server/types/skill.ts) and [`frontend/src/types/skill.ts`](upstream/anything-llm/frontend/src/types/skill.ts); see [`docs/plans/2026-12-02-typescript-skills-handson-guide.md`](docs/plans/2026-12-02-typescript-skills-handson-guide.md) for the hands-on extension walkthrough.

---

## Repository Structure

| Path | Purpose |
|---|---|
| `upstream/anything-llm/` | Pinned upstream core + RBAC, indexing worker, MCP gateway, SSE guards, LanceDB cache, TypeScript contracts |
| `services/mock-llm/`, `services/mock-mcp/` | Deterministic local LLM & MCP servers with configurable latency and fault injection (`/__faults`) |
| `patches/` | Reproducible patch sets (`all.patch`, `0001-user-scoped-api-keys.patch`), checked in CI |
| `tests/e2e/`, `tests/browser/` | API/CLI/security E2E tests (`node:test`) and Playwright browser specs (desktop + `375x812` mobile) |
| `perf/`, `eval/` | Open-loop SSE load harness + bilingual ZH/EN RAG & Claude evaluation suite (`v1`, `v2`, `selftest`) |
| `env/`, `scripts/` | Multi-stack Compose definitions, Colima/Linux wrappers, model availability probe, patch/CI helpers |

## License

Upstream AnythingLLM remains licensed under MIT ([`upstream/anything-llm/LICENSE`](upstream/anything-llm/LICENSE)). Repository additions reserve all rights unless a separate license file is added.
