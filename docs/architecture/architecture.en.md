# System Architecture

This repository builds a hardened, multi-tenant enterprise knowledge base on top of **AnythingLLM (Node/Express + React/Vite + SQLite/Prisma + LanceDB)**. Each department maps strictly to one workspace, one LanceDB vector namespace, and one access boundary enforced before vector retrieval and tool execution.

## Core Design Principles

1. **Department = Workspace = Vector Namespace = Isolation Boundary**: Access control checks workspace membership in SQLite *before* calling LanceDB or backfilling conversation history. Regular employees use the `default` role (`manager` is never assigned).
2. **Default-Deny Developer API & CLI Governance**: `/api/v1/*` routes are classified into explicit access tiers (`authenticated`, `member`, `self`, `admin`, `exempt`). API keys are bound to a single user and stored as `sha256` hashes with one-time plaintext reveal.
3. **Read-Your-Delete / Atomic Version Replace**: Active workspace documents are defined strictly by SQLite `workspace_documents`. Deletion and document replacement commit transactionally in SQLite and take effect immediately on all retrieval and citation read paths, while `DocumentIndexWorker` performs background LanceDB and citation-body `purge` with bounded retries.
4. **Hardened Streaming & Failure Containment**: Streaming SSE endpoints emit `: keepalive` comment heartbeats every `15s` (preventing proxy idle drops) and enforce a `20s` time-to-first-token (`LLM_TTFT_TIMEOUT_MS`) abort guard returning structured `errorKind: "ttft_timeout"` events with a UI model-switch action.
5. **Audited Per-User MCP Tool Governance**: `CKB_AUTO_APPROVE_TOOLS=0` by default. Non-read-only tools require explicit per-call Web confirmation (permanently refused over `/v1`/CLI), inject per-user credentials via `AsyncLocalStorage` (`serverUrlHash`-bound), and persist masked `tool_call_logs`.

## Component Topology

```mermaid
flowchart LR
  Web["Web UI / CLI / /v1 API"] -->|"JWT or sha256 API Key"| Express["Express API + Rate Limits + CORS"]
  Express -->|"Auth & Allowlist Check"| Router["Model Choice / Router"]
  Express -->|"Pre-Context + ACL"| SQLite["SQLite (WAL) + Prisma"]
  Express -->|"Active-Doc Pre-Filtered Search"| Lance["LanceDB (Cached Table + DocId Filter)"]
  Express -->|"SSE Stream + 15s Heartbeat + 20s TTFT Guard"| LLM["Claude / OpenAI-Compatible / Mock"]
  Express -->|"Per-User ALS Credential + Confirmation"| MCP["Streamable HTTP MCP Servers"]
  Express -->|"Enqueue embed / replace / purge"| Worker["DocumentIndexWorker (Single Writer + Namespace Lock)"]
  Worker --> SQLite
  Worker --> Lance
  Express -->|":9464 Bearer /metrics"| Metrics["Prometheus Stage Histograms + Event-Loop Lag"]
```

## Module Map

| Area | Key Modules |
|---|---|
| **Auth, Secrets & Rate Limits** | `server/utils/security/secretsCheck.js`, `rateLimits.js`, `cors.js`, `routeAccessInventory.js`, `middleware/validApiKey.js`, `middleware/apiAccess.js` |
| **Pre-Retrieval Isolation & Citations** | `server/utils/chats/stream.js`, `apiChatHandler.js`, `helpers/chat/sources.js`, `vectorDbProviders/lance/index.js`, `models/workspaceChats.js` |
| **Streaming Guards & Probes** | `server/utils/helpers/chat/streamGuards.js`, `endpoints/chat.js`, `ChatHistory/ChatErrorAlert.jsx`, `scripts/probe-models.mjs` |
| **Durable Indexing & Locks** | `server/utils/DocumentIndexWorker/index.js`, `namespaceLock.js`, `errorClassification.js`, `models/documentIndexJob.js` |
| **MCP Credentials & Audit** | `server/utils/MCP/index.js`, `toolCall.js`, `access.js`, `models/userMcpCredential.js`, `models/toolCallLog.js` |
| **Model Allowlist & TTFT Metrics** | `server/utils/helpers/modelSelection.js`, `observability/metrics.js`, `observability/modelStats.js`, `endpoints/api/workspace/models.js` |
| **Public Demo Isolation** | `server/utils/publicDemo/index.js`, `frontend/src/utils/publicDemoSession.js`, `LanguageSwitcher/index.jsx`, `PublicDemoGuide/index.jsx` |

## Related Documentation

- [Consistency Policy (English)](consistency-policy.en.md) · [中文版](consistency-policy.md)
- [Threat Model (English)](threat-model.en.md) · [中文版](threat-model.md)
- [ADR-0001 Base Selection](adr-0001-base-selection.md)
- [Testing & Verification](../testing.md)
