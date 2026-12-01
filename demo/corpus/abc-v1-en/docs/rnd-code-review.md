> Document ID: ABCRND-1003 (Simulated data, incorporated after reviewer sign-off)

---
title: Code Review and Merge Gate Standard
category: Engineering
audience: Domain R&D Engineers, Tech Leads, Quality Engineering Team
owner: Quality Engineering Team
version: 1
status: draft
---

This document defines the Merge Request (MR) creation standards, automated pipeline gates, human peer-review approval rules, and sensitive configuration and high-risk dependency verification checklists that all domains in `abc co,ltd`'s R&D Center must follow before merging code into protected branches. This document does not cover GitLab branch naming or commit message regex validation, nor does it cover production release dual-sign-off windows and deployment SOPs. All business domain R&D engineers, Tech Leads, Quality Engineering Team members, and Platform Team CI/CD maintainers must strictly enforce this standard.

---

### 1. Merge Request (MR) Creation Standards and Size Control

All code merges into protected branches such as `develop`, `test`, `staging`, and `main` must be initiated via a Merge Request in the GitLab 16.x web UI; any direct push is strictly prohibited.

#### 1. Prerequisites for Creating an MR
1. **Link a Jira Ticket**: The MR title must begin with uppercase `[JIRA-ID]`, matching the Jira ticket ID in both the branch name and Commit Messages strictly.
2. **Complete the Standardized Description**: The MR Description must include:
   - **Change Background**: A one-sentence explanation of the business goal or defect root cause;
   - **Technical Approach**: A concise summary of core changes (modified classes, APIs, or SQL);
   - **Self-Test Verification Results**: Execution results or screenshots of tests passed in local/dev environments;
   - **Potential Blast Radius**: Cross-domain impact assessment (whether Order/Inventory/Settlement workflows are affected).

#### 2. Hard Limits on Single-MR Code Size
To safeguard review quality and prevent "rubber-stamp approvals due to oversized diffs," strict line-count limits apply (Effective Diff Lines = added lines + deleted lines, excluding auto-generated files such as Swagger, Proto, or lockfiles):

| Change Size | Effective Diff Lines | Review & Workflow Requirement |
| :--- | :--- | :--- |
| **Recommended Standard (Green)** | $\le 200$ lines | Standard routine review; optimal review experience. |
| **Warning Threshold (Yellow)** | $201 \sim 400$ lines | Must include a detailed module breakdown in the MR description highlighting core logic. |
| **Over-Limit Block (Red)** | $> 400$ lines | **System flags as over-limit; not reviewed in principle.** The author must split it into smaller, independent MRs. |

- **[Mandatory]** In exceptional cases such as major underlying framework upgrades or full-module refactoring where a single MR exceeds 400 lines, written approval from the corresponding Domain **Tech Lead** and an "Exemption" label on the MR are required before entering review.
- **[Mandatory]** Combining multiple unrelated Jira tickets into a single MR is strictly prohibited.

---

### 2. Automated Pipeline Gates (Hard CI Pipeline Blockers)

Upon creating or updating an MR, the GitLab CI automated pipeline triggers gate checks. **If any single gate fails (red), GitLab enforces a hard system lock on the Merge button (grayed out and disabled).**

```
[Developer Updates MR] ──> Triggers GitLab CI Quality Gate Pipeline
                                     │
  ┌──────────────────────────────────┼──────────────────────────────────┐
  ▼                                  ▼                                  ▼
[1. Build & Compile 100%]     [2. Unit Tests]                    [3. Code Security Scan]
• Syntax & deps compile       • 100% unit test pass rate         • Zero Blocker/Critical SAST
                              • New code coverage ≥ 80%          • Zero secret credential leaks
                                     │                                  │
                                     └──────────────┬───────────────────┘
                                                    │ (All Passed)
                                                    ▼
                                     [Unlocks Human Review & Approval]
```

#### Automated Gate Quality Criteria

| Gate Check Item | Tool / Mechanism | Blocker Baseline | Owner for Failures |
| :--- | :--- | :--- | :--- |
| **Build & Packaging** | GitLab Runner / Maven / Node | Any compile error, type-check failure, or dependency conflict blocks immediately. | Submitter |
| **Unit Test Execution** | JUnit 5 / pytest | Unit test pass rate must be **100%**; a single failing test blocks immediately. | Submitter |
| **Code Coverage** | JaCoCo / QE Team Gate Plugin | Instruction coverage on newly added/modified code in the MR must be at least **80%**. | Submitter |
| **Static Code Analysis (SAST)** | Platform Team SonarQube / SAST Engine | **Blocker = 0 and Critical = 0**; blocks potential memory leaks, unclosed connections, and deadlock hazards. | Submitter |
| **Secret Credential Scan** | GitLab Secret Detection Probe | Any suspected hardcoded DB password, Alibaba Cloud AK/SK, or private key blocks immediately. | Submitter + Security & Compliance Department |
| **Dependency Security Audit** | Nexus Vulnerability DB / Dependency-Check | Introducing third-party JARs with known high-severity RCE or deserialization CVEs blocks immediately. | Submitter |

---

### 3. Human Code Review Mechanism and Approval Rules

Once automated gates pass, the MR enters human Peer Review.

#### 1. Reviewer Roles and Quorum Requirements
- **Two-Person Approval Mechanism**: Every MR must receive **at least 2 approvals from reviewers** before it is eligible for merge.
- **Senior Engineer Requirement**: At least **1 of the 2 approvers must be the corresponding Domain Tech Lead or Designated Owner (module owner / senior engineer)**. Junior/mid-level engineers may not mutually dual-approve each other's merges.
- **Author Exclusion**: Even if the MR author holds Maintainer privileges, clicking Approve on their own MR does not count toward the required quorum.

#### 2. Review SLA and Response Constraints
- **Routine MRs**: Reviewers must provide initial feedback (Approve or actionable Comments) within **4 business hours** of receiving the Feishu MR review notification.
- **Urgent Production Fixes (Hotfix MR)**: The author must call the relevant Domain Tech Lead by phone, and the Tech Lead must respond and complete review within **30 minutes**.

#### 3. Review Interaction Requirements
- For every question or improvement suggestion raised by reviewers (Discussion Thread), the author must reply individually in GitLab or resolve it via a commit.
- **Force-merging with unresolved discussions (Unresolved Threads) is prohibited.** GitLab enforces the server-side setting "All threads must be resolved."

---

### 4. Sensitive Configuration and High-Risk Code Checklist

All reviewers must substantively inspect every line of code against the following checklist:

```
Mandatory Code Review Checklist (CR Checklist):
  [ ] 1. Architecture & Design: Does it respect core domain boundaries? Are cross-domain calls decoupled via ACL?
  [ ] 2. Security & Credentials: Are there hardcoded credentials? Do logs print customer phone numbers or bank details?
  [ ] 3. Storage & Performance: Are there unindexed slow queries? Are SQL/RPC calls executed inside loops?
  [ ] 4. Caching & Expiration: Do Redis keys follow naming conventions? Is a reasonable TTL enforced?
  [ ] 5. Exceptions & Rollback: Are stack traces swallowed in catch blocks? Do long flows have compensation logic?
```

#### Compliant vs. Non-Compliant Examples

| Focus Area | Blocking Anti-Pattern (Bad Practice) | Compliant Implementation (Best Practice) |
| :--- | :--- | :--- |
| **Production Credentials** | `String dbPass = "Prod_PG_2026!#";`<br>Plaintext written in config files or code constants. | Injected from environment variables or Kubernetes Secrets; config files only reference variable placeholders. |
| **Data Masking** | `log.info("User settlement details: {}", userBankCard);`<br>Logging customer bank card numbers in plaintext. | Use masking utilities to log masked values: `log.info("User settlement details: {}", MaskUtil.maskCard(userBankCard));`. |
| **SQL Performance** | Running `SELECT * FROM ... WHERE remark LIKE '%abc%'` on the million-row `order_detail` table, causing a full table scan. | Explicitly select required columns and build targeted indexes or inverted search for high-frequency filter fields. |
| **Cache Safety** | `redisTemplate.opsForValue().set("stock:" + skuId, count);`<br>Missing expiration time, causing cache accumulation to exhaust Redis memory. | `redisTemplate.opsForValue().set("stock:" + skuId, count, 24, TimeUnit.HOURS);`<br>Enforce explicit TTL configuration. |
| **Microservice Concurrency** | Calling downstream Settlement microservice RPC endpoints inside a loop to fetch amounts. | Switch to batch query APIs or Kafka async event notifications to eliminate N+1 remote call amplification. |

---

### 5. Dispute Arbitration and Emergency Fast-Track Channel

1. **Technical Review Dispute Arbitration**:
   When the author and reviewer reach an impasse over a specific code implementation:
   - Tier 1 Arbitration: The owning business domain (Order/Inventory/Settlement/Data) Tech Lead steps in to rule (within 2 business hours);
   - Tier 2 Arbitration: If cross-domain core architecture or shared storage models are involved, escalate to the Wednesday afternoon "Architecture Review Board (ARB)" for collective decision.
2. **Production Major Incident (P0/P1) Hotfix Emergency Green Channel**:
   - Trigger Condition: Irreversible production outage or major blocker where Platform Team SRE has spun up an incident response group.
   - Streamlined Flow: After live verbal review over video/phone and a single online Approve click by the Domain Tech Lead, direct merge to `main` is permitted to trigger the emergency release pipeline;
   - Post-Incident Traceability: Within **24 calendar hours** after service recovery, the author must backfill all unit tests, CI static checks, and standard two-person sign-off records, and undergo a retrospective code audit at the postmortem.

---

### 6. Out of Scope for This Document

For adjacent testing quality gates and production release procedures, see:
- Code branch naming, Jira ticket rules, and trunk protection enforcement: *Self-Hosted GitLab Branching Management and Daily Development Standard*.
- End-to-end automated test gates configured by the Quality Engineering Team (Chengdu) in release pipelines: *Test Platform and Release Quality Gate Management Standard*.
- Business-day 10:00–16:00 release windows, dual-sign-off approvals, and Kubernetes rolling upgrades: *Production Release and Change Management Standard Operating Procedure (SOP)*.
- PostgreSQL 15 schema design, indexing rules, and DDL reviews: *PostgreSQL 15 and Redis Storage Design and Change Standard*.
- Red lines for R&D code and public AI tools: *Compliance Red Lines for R&D Code and Public AI Tools*.
