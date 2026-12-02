# Threat Model

This document enumerates the protected assets, attacker capabilities, trust boundaries, concrete mitigations (`T1`–`T23`), and residual risks for the hardened AnythingLLM enterprise knowledge base deployment.

## Assets

| Asset | Sensitivity & Scope |
|---|---|
| Department Documents | Parsed text, embeddings, original files, and citation snippets partitioned per workspace |
| Chat History | User prompts, assistant responses, and persisted source metadata |
| API Keys | User-scoped developer API credentials (`sha256`-hashed at rest) carrying the owner's full workspace access |
| Tool Credentials | Encrypted per-user external MCP credentials (`user_mcp_credentials`, bound to `serverUrlHash`) |
| External System Data | Read outputs and write side effects (e.g., ticket comments) in downstream MCP services |
| Tool Call Audit Logs | Caller, workspace, channel, tool, masked arguments, outcome, and timestamps (`tool_call_logs`) |
| System Configuration | Model allowlists, MCP server definitions, workspace memberships, and secrets |

## Trust Boundaries

1. **Browser ↔ Server**: JWT bearer tokens (or ephemeral visitor demo sessions when `CKB_PUBLIC_DEMO=1`).
2. **CLI / API Clients ↔ Server**: User-bound `/api/v1` API keys.
3. **Browser ↔ Agent WebSocket**: Per-invocation UUID paired with caller JWT passed via `Sec-WebSocket-Protocol`.
4. **Server ↔ LLM / MCP Backends**: Isolated internal container network (`ckb-net`) or TLS-protected upstream endpoints.
5. **Server ↔ Storage**: SQLite (`anythingllm.db` in WAL mode), LanceDB vector tables, and local file storage.

## Threats & Mitigations (`T1`–`T23`)

| ID | Threat | Mitigation | Primary Verification |
|---|---|---|---|
| `T1` | Cross-department document leakage via RAG chat | Department = workspace = LanceDB namespace; membership verified pre-retrieval across Web, `/v1`, and OpenAI-compatible paths | `00-smoke`, `70-corpus-isolation`, `90-acceptance-matrix` |
| `T2` | Privilege escalation via `/v1` API or CLI | Default-deny route access classification (`authenticated`, `member`, `self`, `admin`); non-members receive `404` | `routeAccessInventory`, `20-v1-access`, `21-cli-parity` |
| `T3` | `userId` spoofing in `/v1` or thread requests | Non-admin `userId` overrides ignored; threads enforce owner checks | `20-v1-access` |
| `T4` | Direct document content/original probing by guessed `docId` | `canAccessDocument` requires active workspace membership; non-existent and unauthorized both return `404` | `40-citations` |
| `T5` | Path traversal when fetching original uploaded files | `docId` and storage paths validated and confined inside canonical storage root | `originals.test.js`, `90-acceptance-matrix` |
| `T6` | Stored XSS via uploaded HTML/script downloads | Originals served as attachments with `X-Content-Type-Options: nosniff`, `CSP: sandbox`, and `Cache-Control: no-store` | `40-citations` |
| `T7` | Stale retrieval or citation leakage after delete/replace | Read-side active-document filter, citation tombstones, `404` on originals, and background vector/citation `purge` | `31-update-delete`, `sources.test.js` |
| `T8` | API key compromise or unbounded key reuse | Only `sha256` hash stored; plaintext shown once; suspended users `401`, revoked keys `403`, legacy unbound keys disabled | `12-api-key-binding`, `13-self-service-keys` |
| `T9` | Agent WebSocket hijacking via leaked invocation UUID | Upgrade requires caller's JWT via subprotocol (never URL); closes `4401` before attaching listeners | `socketAuth`, `61-mcp-approval-audit` |
| `T10` | Unattended MCP write execution over `/v1` or CLI | Non-read-only tools strictly refused (`approval_required`) on non-Web channels even if auto-approve env flags are set | `approvalAudit.test.js`, `61-mcp-approval-audit` |
| `T11` | Indirect prompt injection triggering silent MCP writes | `CKB_AUTO_APPROVE_TOOLS=0` default; explicit per-call Web confirmation card with masked secrets and server-side `readOnlyTools` policy | `approvalAudit.test.js`, `61-mcp-approval-audit` |
| `T12` | Cross-user MCP credential mix-up under concurrency | `AsyncLocalStorage`-scoped `identityFetch` injects caller headers per request onto shared MCP clients | `credentials`, `90-acceptance-matrix` |
| `T13` | Plaintext MCP credential leakage in responses or logs | Encrypted via `EncryptionManager` (`SIG_KEY`/`SIG_SALT`), write-only APIs, masked/redacted logs and audit records | `60-mcp-credentials` |
| `T14` | Continuing tool calls after mid-session revocation | Every MCP invocation re-verifies department allowlist, workspace membership, and active user status | `60-mcp-credentials` |
| `T15` | Bypassing department model allowlist | Server validates per-request `{provider, model}` against workspace allowlist (`403` otherwise); never persists override to workspace | `50-models`, `51-anthropic-provider` |
| `T16` | Cross-department leakage via global memory | Global memory disabled (`403` if non-admin attempts to enable) | `90-acceptance-matrix` |
| `T17` | Tool call audit log cross-user snooping | Members query only their own records across Web & `/v1`; arguments/results truncated and secret-redacted | `toolCallLogs`, `61-mcp-approval-audit` |
| `T18` | Indexing hang or runaway tool/LLM call exhausting workers | Bounded worker attempt timeout (10m), per-MCP timeout, 20s LLM TTFT guard + 120s total LLM request deadline | `30-indexing`, `52-sse-keepalive-ttft` |
| `T19` | Host/port exposure or mock test-endpoint abuse | Dedicated VM/network; loopback bindings; `MOCK_TEST_TOKEN` required for fault/log endpoints on internal network only | `env/bin/verify-isolation` |
| `T20` | Credential stuffing, API key brute-force, or demo churn | Outcome-based rate limiters (`login_ip`, `login_user`, `recovery`, `invite`, `v1_unknown_key`, `public_demo`) with `TRUST_PROXY` validation | `rateLimits.test.js`, `16-rate-limit-cors-audit` |
| `T21` | Cross-origin data exfiltration from `/api` | Strict `CORS_ALLOWED_ORIGINS` allowlist with no wildcard origin reflection on `/api` | `16-rate-limit-cors-audit` |
| `T22` | Weak/missing `JWT_SECRET`, `SIG_KEY`, or `SIG_SALT` | Fails fast with exit code `78` before module init in production if missing, placeholder, or `< 32` chars | `secretsCheck.test.js`, `secrets-check.sh` |
| `T23` | Unaudited document views or original downloads | Both Web and `/v1` document access and original downloads emit audit events + structured logs with `request_id` | `accessAudit.test.js`, `16-rate-limit-cors-audit` |

## Residual Risks & Out-of-Scope Boundaries

- **Admin trust model**: Administrators have cross-workspace access and key-management privileges by design. Do not assign the `manager` role to regular employees (`Workspace.getWithUser` treats `manager` similarly to `admin`).
- **Same-workspace granularity**: Access isolation operates at the workspace boundary; sub-workspace per-document ACLs require separate workspaces.
- **Public demo ephemeral users**: When `CKB_PUBLIC_DEMO=1`, unauthenticated visitors receive per-`visitorId` `default`-role accounts (`demo_<persona>_<hash>`, 2h TTL / capped max users) with rate-limited provisioning. Never enable `CKB_PUBLIC_DEMO=1` in confidential production deployments.
- **External LLM egress**: When connecting external model APIs (`anthropic`, `generic-openai`), retrieved context chunks leave the container boundary to the configured provider.
- **Telegram bot**: Intentionally unsupported and kept disabled under the multi-user security policy.
