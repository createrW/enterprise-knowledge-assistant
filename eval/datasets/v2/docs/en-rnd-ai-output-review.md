> Document ID: ABCRND-1001 (Simulated data, incorporated after reviewer sign-off)

---
title: AI-Assisted Outputs (Code & Copy) Review and Accountability Policy
category: AI
audience: All R&D Center Staff, Product Department, Quality Engineering Team
owner: R&D Center (Quality Engineering Team)
version: 1
status: draft
---

This document defines the quality accountability, human review and testing gates, and document attribution disclosure rules for business code, technical proposals, product documentation, and data analysis reports generated with assistance from the internal LLM gateway `abc-gateway` (or public AI within compliant boundaries) by employees of `abc co,ltd`. This document does not cover `abc-gateway` API key provisioning and quota parameters (see *Internal Enterprise LLM Gateway (`abc-gateway`) Usage Guide*), nor does it cover disciplinary penalties for unauthorized exfiltration of source code to public LLMs. All 164 employees in the R&D Center, the Product Department (19 employees), and Quality Engineering Team testers must strictly enforce this policy.

---

### 1. Primary Accountability Principle

Large language models are auxiliary tools for improving engineering and office productivity; they do not possess engineering decision-making authority, nor do they bear any responsibility for business delivery outcomes.

- **[Mandatory] Submitter Bears Full Responsibility**: Once any source code, SQL script, configuration file, PRD, or customer analysis report generated or completed with AI assistance is submitted by an employee to a GitLab MR, the Feishu knowledge base, or a customer deliverable, **100% of the final accountability** for its logical correctness, performance, data accuracy, and information security rests with the submitting employee.
- **[Mandatory] Zero Excuses / No Blame-Shifting**: During code review rejections, QA test rejections, or production incident postmortems, excuses such as "this logic was auto-completed by AI" or "I didn't closely verify the SQL the LLM gave me" are strictly prohibited.

---

### 2. Mandatory Review and Testing Gates for AI-Assisted Code

All code incorporating AI-assisted output must pass the *Code Review and Merge Gate Standard* and the *Test Platform and Release Quality Gate Management Standard* without exception, and must additionally complete a dedicated "LLM Hallucination Check."

```
[Code snippet generated in IDE via abc-gateway (qwen2.5-coder)]
                              │
                              ▼
[Developer understands line-by-line & runs "Hallucination Self-Check"] ──> Write Unit Tests (Coverage ≥ 80%)
                              │
                              ▼
[Submit GitLab MR] ──> (Add Assisted-by tag if core logic is largely AI-generated)
                              │
                              ▼
[CI Static / Security Scan] ──> [At least 2 Human Peer Reviewers (incl. 1 Senior / Tech Lead)] ──> Approved for Merge
```

#### 1. LLM Code "Hallucination Check" Checklist
When self-testing and reviewing AI-generated code, developers and reviewers must specifically verify the following 4 high-frequency risk categories:

| Verification Risk Category | Typical AI Hallucination Defects | Developer & Reviewer Verification Points |
| :--- | :--- | :--- |
| **1. Fabricated Packages & APIs (Slopsquatting)** | AI invents non-existent third-party Maven/npm package names, deprecated legacy library versions, or fabricated class/method signatures. | Verify that all newly added `import` dependencies actually exist in the internal Nexus (`nexus.abc-internal.com`) approved whitelist; installing unknown external packages directly is strictly prohibited. |
| **2. Business Semantics & Domain Violations** | AI lacks knowledge of the company's three supply chain domain boundaries and multi-tenancy logic, frequently omitting `tenant_id` filters or misusing `FLOAT` for financial amounts. | Inspect SQL and business logic line by line to ensure multi-tenant isolation, `deleted_at IS NULL` soft-delete filtering, and `NUMERIC(18, 4)` precision for monetary values. |
| **3. Hidden Security Vulnerabilities** | AI frequently generates disguised SQL with string concatenation (SQL injection risk), unsafe deserialization, or Controller endpoints missing authorization checks. | Must pass the GitLab SAST security gate, and reviewers must manually confirm critical endpoints have complete horizontal privilege escalation (IDOR) defenses. |
| **4. Unbounded Concurrency & Edge Cases** | Distributed locks not released in `finally`, downstream RPCs invoked inside loops, infinite timeouts, or empty `catch` blocks swallowing exceptions. | Verify cross-microservice calls configure timeouts $\le 1000\text{ ms}$, Redis keys configure a TTL, and exceptions are logged in Loki JSON format. |

#### 2. Unit Testing and Attribution Requirements
- **[Mandatory] Full Unit Tests & Coverage**: Developers must thoroughly understand every branch path in AI-generated code and personally write or audit unit test cases, ensuring newly added code achieves **$\ge 80\%$** line coverage and 100% coverage of core exception boundary branches.
- **[Recommended]** When core algorithms or more than 50% of lines in a single MR are generated by an LLM, developers should proactively note `Assisted-by: abc-gateway (<model_id>)` in the Commit Message body or MR description to prompt reviewers to focus on boundary validation.

---

### 3. Prohibition on Accepting Unverified AI Outputs as Final Decisions

LLMs generate content via probabilistic prediction and carry the risk of fabricating non-existent data metrics, outdated configurations, or flawed architectural reasoning.

#### 1. Prohibited Red Lines
- **[Mandatory] No Unverified Decisions**: Using unverified LLM responses directly as production architecture selection conclusions, PostgreSQL large-table DDL migration plans, Alibaba Cloud ACK scaling parameters, or customer commercial quotes and compliance determinations is strictly prohibited.
- **Mandatory Empirical Verification Steps**:
  - Complex PostgreSQL 15 query optimization SQL drafted with AI assistance must first be benchmarked with `EXPLAIN (ANALYZE, BUFFERS)` on the staging aligned database to confirm there are no full table scans or table locks;
  - Cross-domain technical proposals drafted with AI assistance must be submitted per procedure to the Domain Tech Lead or the Wednesday Architecture Review Board (ARB) for human challenge and recorded as an ADR;
  - Supply chain data insights analyzed with AI assistance must be traced back and verified against true raw metrics in the Data Team's data warehouse.

#### 2. Compliant vs. Non-Compliant Examples

| Scenario Category | Compliant Example (Verified) | Non-Compliant Example (Blind Trust) |
| :--- | :--- | :--- |
| **Database Performance Tuning** | An engineer used `abc-gateway` to generate 2 composite index rewrite suggestions, then ran execution plan benchmarks against 1M+ test rows in staging to compare latency before submitting to the DBA for review. | An engineer copied a seemingly plausible SQL change script directly from an LLM response into a production release ticket, causing a large table lock during execution. |
| **Product Analysis Report** | A PM used Qwen to summarize 20 anonymized customer interview transcripts, extracted 5 common pain points, and cross-checked each against the original interview notes to verify exact customer quotes and supplement real data metrics. | A PM asked an LLM to generate a "Manufacturing Supply Chain Trends & Industry Benchmark Report" and pasted hallucinated market share figures directly into a client presentation deck. |

---

### 4. AI Attribution and Disclosure Rules for Documents and Reports

When authoring Product Requirements Documents (PRDs), industry analysis reports, technical whitepapers, and internal knowledge base articles, employees must maintain professionalism and provenance transparency.

#### 1. Tiered Attribution Disclosure Standard

| Level of AI Involvement | Example Scenarios | Attribution & Disclosure Requirement |
| :--- | :--- | :--- |
| **Light Assistance** | Used solely for typo proofreading, Chinese–English translation polishing, paragraph reordering, or formatting Markdown tables. | No special disclosure required; publish under standard personal authorship. |
| **Substantive Generation** | Using an LLM to expand industry background sections, synthesize complex competitor comparison tables, or draft large blocks of core business rules or analytical conclusions. | **A standardized AI assistance notice must be inserted at the beginning of the document or the end of the corresponding section**:<br>`> [AI Assistance Notice] Portions of the initial draft of this document/section were generated with assistance from the internal gateway abc-gateway (<model_name>). Core data and final conclusions have been verified item by item by <Author Name>, who bears full responsibility.` |

#### 2. Content Hygiene Requirements
- **[Mandatory]** Leaving uncleaned "typical LLM filler or boilerplate" (e.g., "As an AI language model...", "Sure, here is a summary for you...", "In conclusion, with the rapid development of digital transformation...") in official internal documents, Jira tickets, or customer materials is strictly prohibited. All AI-assisted text must be professionally rewritten and restructured by a human before publication.

---

### 5. Intellectual Property and Legal Boundary Statement

With respect to AI-assisted software code, algorithm designs, and document content used in external commercial licensing, custom customer deliveries, and open-source license compatibility, **intellectual property ownership, copyrightability determinations, and potential third-party copyright infringement liability** fall outside the scope of R&D technical standards. Specific policies are governed by the latest issuances from the Security & Compliance Department, Human Resources, and external legal counsel. [Pending HR / Legal Confirmation]

---

### 6. Feedback Optimization and Support Channels

- **High-Frequency Model Hallucinations & Code Completion Quality Feedback**: If `qwen2.5-coder-32b` deployed behind `abc-gateway` consistently outputs misleading code under specific company frameworks, please capture screenshots and report them to the Chengdu Data Team Model Service Team for fine-tuning evaluation (Feishu contact: `@data-model-serving-oncall`).
- **AI Code Review & Quality Gate Dispute Inquiries**: Contact the Quality Engineering Team testing and gatekeeper point of contact (Feishu: `@qe-test-platform-oncall`).

---

### 7. Out of Scope for This Document

For adjacent LLM technical usage, compliance red lines, and review procedures, see:
- `abc-gateway` endpoints, API Key provisioning/rotation, and token quota management: *Internal Enterprise LLM Gateway (`abc-gateway`) Usage Guide*.
- Mandatory ban on pasting source code into public AI tools and DLP monitoring enforcement: *Compliance Red Lines for R&D Code and Public AI Tools*.
- Code Merge Request size limits, CI static gates, and dual-approver standards: *Code Review and Merge Gate Standard*.
- Architecture Review Board (ARB) intake criteria and Architecture Decision Record (ADR) authoring and archiving: *Architecture Review Board (ARB) Operations and Architecture Decision Record (ADR) Standard*.
- Procurement evaluation and privacy agreement sign-off for external commercial AI tools: *Third-Party AI Tool and External Model Procurement Evaluation Criteria*.
