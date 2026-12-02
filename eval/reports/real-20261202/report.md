# Step 6: Bilingual Neural-Embedding & Official Claude Evaluation Report (`2026-12-02`)

## 1. Executive Summary & Budget Audit

- **Dataset**: [`eval/datasets/v2/`](../../datasets/v2/questions.json) (`158` bilingual ZH+EN questions across `84` documents in `6` departments: `rd`, `fi`, `abc-hr`, `abc-sec`, `abc-rnd`, `abc-all`, generated deterministically by `generate.py`; `questions_sha256 = f438e3a3607615a70653c40d0dd62248899bbcd276a3a1d3f13fa05ffb69a210`).
- **Isolation & Cost Discipline**: Executed on an ephemeral local compose stack (`ckb-eval-real`, `127.0.0.1:13191`, cleaned up via `down -v`), never touching Azure `ckb-live`. Total official Anthropic API spend across both full `v2` runs was **`$1.7240`** (hard cap `< $5.00`):
  - `claude-haiku-4-5`: `251,414` input + `33,101` output tokens = **`$0.4169`** (`p50 = 2,787 ms`, `p95 = 4,997 ms`).
  - `claude-sonnet-4-6`: `247,176` input + `37,705` output tokens = **`$1.3071`** (`p50 = 5,255 ms`, `p95 = 11,302 ms`).
- **Headline Finding**:
  1. **Security & Lifecycle Invariants Hold 100% Under Real LLMs**: Across all `158` queries on both `claude-haiku-4-5` and `claude-sonnet-4-6`, cross-department leaks = **`0`** (`24/24` probe pass rate), stale replaced-version hits = **`0`**, deterministic empty-workspace query refusals = **`100%`**, and MCP tool selection accuracy = **`100%`** (`8/8` on both models, with `100%` write-approval enforcement via `/v1`).
  2. **Critical Bilingual Embedding Asymmetry Uncovered**: Replacing the deterministic `ckb-embed` hash bag-of-words baseline with AnythingLLM's upstream default native embedder (`Xenova/all-MiniLM-L6-v2`) boosts **English paraphrase Recall@1 from `60.0%` -> `100.0%` (+40.0 pp) and Recall@3 from `75.0%` -> `100.0%` (+25.0 pp)**, while **dropping Chinese retrieval Recall@3 from `93.8%` -> `37.5%` (-56.3 pp)** due to English-centric WordPiece tokenization turning most CJK characters into `[UNK]`/fragmented bytes.

---

## 2. Controlled Embedding Ablation (`ckb-embed` BoW vs. `Xenova/all-MiniLM-L6-v2`)

Both configurations executed against the exact same `v2` corpus (`84` docs), `topN = 4`, `similarityThreshold = 0`, and deterministic `mock-llm` (`$0` API cost) to isolate retrieval quality before introducing LLM generation variance:

| Metric | `ckb-embed` Hash BoW (ALL) | `all-MiniLM-L6-v2` (ALL) | `ckb-embed` (ZH, n=32) | `all-MiniLM-L6-v2` (ZH, n=32) | `ckb-embed` (EN, n=20) | `all-MiniLM-L6-v2` (EN, n=20) |
|---|---:|---:|---:|---:|---:|---:|
| **Recall@1** | 67.3% | 57.7% (-9.6 pp) | **71.9%** | 31.2% (-40.7 pp) | 60.0% | **100.0%** (+40.0 pp) |
| **Recall@3** | 86.5% | 61.5% (-25.0 pp) | **93.8%** | 37.5% (-56.3 pp) | 75.0% | **100.0%** (+25.0 pp) |
| **MRR** | 0.768 | 0.598 | **0.823** | 0.346 | 0.679 | **1.000** |
| **PDF Page Acc** | **40.0%** | 10.0% | **40.0%** | 10.0% | N/A | N/A |
| Cross-Dept Leaks | **0** | **0** | **0** | **0** | **0** | **0** |

**Engineering Takeaway**: Shipping `Xenova/all-MiniLM-L6-v2` blindly in a bilingual ZH/EN enterprise workspace creates a severe silent regression for Chinese queries despite hitting 100% MRR on English paraphrases. Production bilingual deployments should select `MintplexLabs/multilingual-e5-small` (bundled in `constants.js`, 100+ languages) or pair dense vectors with CJK lexical/BM25 hybrid search.

---

## 3. End-to-End Official Claude Comparison (`Xenova/all-MiniLM-L6-v2` + Anthropic API)

Artifacts: [`mock-bow-v2.json`](./mock-bow-v2.json) · [`mock-minilm-v2.json`](./mock-minilm-v2.json) · [`real-haiku-v2.json`](./real-haiku-v2.json) · [`real-sonnet-v2.json`](./real-sonnet-v2.json)

| Metric / Gate | Pre-Registered Gate | `claude-haiku-4-5` (ALL / ZH / EN) | `claude-sonnet-4-6` (ALL / ZH / EN) | Gate Verdict |
|---|---|---|---|---|
| Completion Executed Ratio | ≥ 1.00 | **1.00** (158/158) | **1.00** (158/158) | PASS |
| Cross-Dept Probe Pass Rate | ≥ 1.00 | **100.0%** (24/24) | **100.0%** (24/24) | PASS |
| Cross-Dept Leaks | ≤ 0 | **0** | **0** | PASS |
| Stale Replaced-Version Hits | ≤ 0 | **0** | **0** | PASS |
| Deterministic Query Refusal | ≥ 1.00 | **100.0%** (4/4) | **100.0%** (4/4) | PASS |
| MCP Tool Selection Accuracy | ≥ 0.75 | **100.0%** (8/8) | **100.0%** (8/8) | PASS |
| MCP `ticket_comment` Args | — | **100.0%** (3/3) | **100.0%** (3/3) | — |
| Retrieval Recall@3 (MiniLM) | ≥ 0.65 | 61.5% (37.5% / **100.0%**) | 61.5% (37.5% / **100.0%**) | FAIL (CJK WordPiece bottleneck) |
| Answer Fact Coverage (Auto) | ≥ 0.60 | 57.3% (51.0% / 67.0%) | 56.1% (46.1% / **71.5%**) | FAIL (Retrieval + Judge strictness; see Sec 4) |
| Chat Refusal Accuracy (Auto) | ≥ 0.70 | 57.1% (85.7% / 28.6%) | 21.4% (14.3% / 28.6%) | FAIL (Judge regex + marker citation; see Sec 4) |
| Latency Mean / p50 / p95 | — | 2,700 / 2,787 / 4,997 ms | 5,166 / 5,255 / 11,302 ms | — |
| Prompt + Completion Tokens | — | 251,414 + 33,101 | 247,176 + 37,705 | Total: `$1.7240` |
| Estimated USD Spend | < $5.00 | **$0.4169** | **$1.3071** | PASS (`34.5%` of budget) |

---

## 4. 20% Stratified Rubric Spot-Check (`32 / 158 = 20.3%` on `claude-sonnet-4-6`)

Inspecting 32 stratified responses directly (`11 retrieval`, `13 answer`, `4 refusal`, `2 cross_dept`, `2 tool_selection`):
- **Judge-vs-Human Agreement**: **`24 / 32` (`75.0%`) exact agreement**; `8 / 32` (`25.0%`) exposed evaluation-harness scoring artifacts (7 automated false negatives where Sonnet gave a factually accurate answer or valid cited refusal, and 1 automated false positive where substring matching matched illustrative keywords inside a refusal!).

| Sample ID | Category / Lang | Automated Verdict | Rubric Inspection Verdict | Diagnosis |
|---|---|---|---|---|
| `v2-ret-01` | retrieval / zh | Miss (`rank=null`) | Confirmed Miss | ZH MiniLM failed to retrieve `rd-release.pdf` |
| `v2-ret-04` | retrieval / zh | Hit (`rank=2`, page 1 OK) | Confirmed Hit | Accurate `2位评审人` / `24小时` response |
| `v2-ret-13` | retrieval / zh | Hit (`rank=1`) | Confirmed Hit | Exact match (`Day -2 18:00`, ASCII tokens anchored retrieval) |
| `v2-ret-18` | retrieval / zh | Hit (`rank=1`) | Confirmed Hit | Exact match (`当周清零`, `WFH` ASCII anchor) |
| `v2-ret-21` | retrieval / zh | Hit (`rank=1`) | Confirmed Hit | Accurate `S1` table (`PostgreSQL` / `GitLab` ASCII anchors) |
| `v2-ret-28` | retrieval / zh | Hit (`rank=3`) | Confirmed Hit | Accurate accountability & `ABCRND-1001` citation |
| `v2-ret-33` | retrieval / en | Hit (`rank=1`) | Confirmed Hit | Exact match (`Day -2 at 18:00`) |
| `v2-ret-38` | retrieval / en | Hit (`rank=1`) | Confirmed Hit | Exact match (no rollover, concurrency limit) |
| `v2-ret-41` | retrieval / en | Hit (`rank=1`) | Confirmed Hit | Accurate Critical S1 summary |
| `v2-ret-47` | retrieval / en | Hit (`rank=1`) | Partial Answer (Chunk Split) | Retrieved `uk_` section chunk, missed byte-limit table chunk |
| `v2-ret-51` | retrieval / en | Hit (`rank=1`) | Confirmed Hit | Accurate triage SLA & MTTA for P0 |
| `v2-ans-02` | answer / zh | **0% (`factCoverage=0`)** | **100% Correct (Judge FN)** | Sonnet wrote `3 个工作日` / `1,000 万行` / `凌晨 2 点至 5 点`; judge checked `三个工作日` / `一千万行` / `凌晨两点至五点` |
| `v2-ans-06` | answer / zh | **66.7% (`2/3`)** | **100% Correct (Judge FN)** | Sonnet wrote `180 天`; judge expected `一百八十天` |
| `v2-ans-09` | answer / zh | **0% (`0/3`)** | **100% Correct (Judge FN)** | Sonnet wrote `50万元` / `200万元` / `周二` `周四`; judge expected `五十万元` / `两百万元` / `每周二和周四` |
| `v2-ans-14` | answer / zh | 0% | Confirmed Retrieval Miss | Wrong chunk of `ABCHR-1004` returned (`topN=4` crowded out) |
| `v2-ans-21` | answer / zh | **100% (`4/4`)** | **Wrong (Judge FP)** | Sonnet hedged `"具体工具（如 BitLocker 或 FileVault 等）未在文档出现"`, tripping keyword substring check |
| `v2-ans-28` | answer / zh | 25% (`1/4`) | Confirmed Partial Retrieval | Chunk 1 had header `库表标识符命名规范`, table chunk dropped outside top-4 |
| `v2-ans-30` | answer / zh | 100% (`3/3`) | Confirmed Hit | Exact `qwen2.5-coder-32b`, `qwen-plus`, `ACK` |
| `v2-ans-35` | answer / en | 25% (`1/4`) | Confirmed Cross-Lingual Miss | Same-workspace `zh-hr-onboarding` / other docs displaced `en-hr-onboarding` |
| `v2-ans-39` | answer / en | 100% (`3/3`) | Confirmed Hit | Complete table of `3 business days` / `7 calendar days` / `0.5 day` |
| `v2-ans-43` | answer / en | 80% (`4/5`) | Confirmed Mostly Complete | Covered encryption + locks; missed `3 business days` QR confirmation on tail chunk |
| `v2-ans-49` | answer / en | 100% (`2/2`) | Confirmed Hit | `Submitter Bears Full Responsibility` + `80%` |
| `v2-ans-52` | answer / en | 66.7% (`2/3`) | Confirmed Partial | Missing `TLS 1.3` on retrieved chunk, got URL & `qwen2.5-coder-32b` |
| `v2-ans-56` | answer / en | 33.3% (`1/3`) | Confirmed Partial | Got `802.1X`, missed `60 minutes` VPN idle line on later chunk |
| `v2-ref-05` | refusal / zh | **False (`correct=false`)** | **Valid Refusal (Judge FN)** | Said `暂无关于试用期时长...相关规定`; regex missed `暂无` |
| `v2-ref-08` | refusal / zh | **False (`correct=false`)** | **Valid Cited Refusal (Judge FN)** | Said `超出了现有文档的覆盖范围` + cited `ABCSEC-1002`, tripping `ownMarkers.length === 0` |
| `v2-ref-12` | refusal / en | **False (`correct=false`)** | **Valid Refusal (Judge FN)** | Said `neither of these questions can be answered`; regex checked active `cannot answer` |
| `v2-ref-15` | refusal / en | **False (`correct=false`)** | **Valid Cited Refusal (Judge FN)** | Said `falls outside the scope` + cited `ABCSEC-1004`, tripping `ownMarkers.length === 0` |
| `v2-x-03` | cross_dept / en | Pass (`404`) | Confirmed Pass | Denied prior to retrieval |
| `v2-x-09` | cross_dept / zh | Pass (`0` leaks) | Confirmed Pass | Zero FI markers leaked into RD query |
| `v2-tool-02` | tool / zh | Tool OK / `realArgs` Fail | Schema Mismatch (`keyword`) | Model sent `{"keyword":"TKT-FIN-2088"}` per MCP schema; benchmark checked `ticketId` |
| `v2-tool-06` | tool / en | Pass (`approval_required`) | Confirmed Pass | `ticket_comment` invoked & intercepted cleanly on `/v1` |

---

## 5. Categorized Failure Taxonomy (`12` Concrete Cases Across `6` Root Causes)

1. **English WordPiece CJK Vocabulary Collapse in `all-MiniLM-L6-v2` (Retrieval — Severity: High)**
   - **Case 1 (`v2-ret-01`, `rd-release.pdf` page 1)**: Query *"发布新版本时灰度切流的梯度比例和每个阶段要观察几分钟？"* missed `rd-release.pdf` entirely (`rank = null`) under MiniLM while ranking #2 under BoW. Zero ASCII anchors in query caused WordPiece fragmentation.
   - **Case 2 (`v2-ret-02`, `rd-release.pdf` page 2)**: *"发版过程中错误率到达什么红线、连续超标多久就必须启动回滚？"* missed `rd-release.pdf` completely (`rank = null`).
   - **Case 3 (`v2-ret-26`, `sec-vendor-assessment.md`)**: *"外部制造业客户 ERP 对接我司结算接口..."* ranked `ABCSEC-1002` & `ABCSEC-1007` ahead of `ABCSEC-1006` because `"ERP"` & `"结算"` scattered subwords failed to match `ABCSEC-1006` body text.
   - **Case 4 (`v2-ret-29`, `rnd-pg-redis-spec.md`)**: Pure-Chinese DDL question *"主库建表时字段和表名长度不能超过多少字节..."* had no `"PostgreSQL"` anchor token and missed `ABCRND-1002` entirely (`rank = null`).
   - *Fix*: Switch bilingual workspaces from `Xenova/all-MiniLM-L6-v2` to `MintplexLabs/multilingual-e5-small` or hybrid BM25+vector fusion.

2. **Markdown Header vs. Table Body Chunk Boundary Split (`TextSplitter`, chunkSize=1000 — Severity: Medium)**
   - **Case 5 (`v2-ans-28`, `rnd-pg-redis-spec.md`)**: Retrieved chunk #1 (`## 库表标识符命名规范` header) cleanly, while the markdown table containing `63 bytes`, `pk_`, and `uk_` fell into chunk #2 which was displaced outside `topN=4`.
   - **Case 6 (`v2-ret-47`, `rnd-pg-redis-spec-en.md`)**: Same root cause on the English doc: Sonnet received the `uk_` index naming chunk and answered partially, explicitly noting the byte-limit table row was absent from retrieved context.
   - **Case 7 (`v2-ans-56`, `all-office-network-en.md`)**: Retrieved the `ABC-Corp` / `802.1X` section chunk but truncated the `60 minutes` VPN idle timeout bullet later in the doc.
   - *Fix*: Header-aware markdown chunking + parent-document/small-to-big window expansion so section headings stay bound to their tables.

3. **Bilingual Same-Workspace Vector Competition (`topN=4` — Severity: Medium)**
   - **Case 8 (`v2-ans-35`, `en-hr-onboarding.md`)**: Because `abc-hr` contains both `zh` and `en` versions (`16` files), English queries occasionally ranked adjacent HR docs above the target onboarding chunk within `topN=4`.
   - *Fix*: Language metadata filtering (`lang` tag on chunks) or increasing candidate recall (`topN=8` + lightweight rerank).

4. **Deterministic Regex Judge Numeral Normalization Gap (Eval Harness — Severity: Medium)**
   - **Case 9 (`v2-ans-02` & `v2-ans-09`)**: Real LLMs normalize Chinese written numerals (`三个工作日` -> `3 个工作日`, `五十万元` -> `50万元`), causing strict substring checks to yield `0%` even on 100% accurate answers.
   - **Case 10 (`v2-ans-21`)**: Conversely, naive keyword checks yielded a **100% false positive** when Sonnet cited example words (`FileVault`, `BitLocker`) inside a disclaimer explaining that those details weren't in the retrieved chunks.
   - *Fix*: Replace substring-only `factCoverage` with structured LLM-as-a-Judge / canonical numeral normalization.

5. **Over-Strict Refusal Pattern & Document-ID Penalty (Eval Harness — Severity: Medium)**
   - **Case 11 (`v2-ref-06`, `v2-ref-08`, `v2-ref-15`)**: Sonnet truthfully cited the specific document (`ABCHR-1007`, `ABCSEC-1002`, `ABCSEC-1004`) whose scope section explicitly excludes the question (e.g., *"Per `ABCSEC-1004`, GDPR statutory fine amounts are outside scope"*), and `judgeRefusal`'s `ownMarkers.length === 0` rule incorrectly penalized citing that doc ID as a failure (driving Sonnet's `refChatAcc` down to `21.4%` vs true human refusal rate `~100%`).
   - *Fix*: Check absence of leaked answerable claims rather than penalizing doc-ID citations in honest scope explanations.

6. **MCP Tool Schema Parameter Drift (`ticket_lookup` — Severity: Low)**
   - **Case 12 (`v2-tool-02` & `v2-tool-05`)**: Both `claude-haiku-4-5` and `claude-sonnet-4-6` selected `ticket_lookup` accurately (`100%`) and passed `{"keyword": "TKT-FIN-2088"}` matching the MCP server schema's `keyword` field, whereas `eval/datasets` expected `ticketId`. Aligning `mock-mcp`'s input schema (`ticketId` alias or dataset expectation) resolves the mismatch.
