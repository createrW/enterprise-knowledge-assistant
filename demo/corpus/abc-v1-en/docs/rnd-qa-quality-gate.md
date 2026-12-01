> Document ID: ABCRND-1009 (Simulated data, incorporated after reviewer review)

---
title: Testing Platform and Release Quality Gate Policy
category: Engineering
audience: Quality Engineering Team, R&D Engineers across Order/Inventory/Settlement/Data Domains, Tech Leads
owner: Quality Engineering Team
version: 1
status: draft
---

This document defines the automated quality gate standards configured by the `abc co,ltd` Quality Engineering Team (Chengdu R&D Center, 22 staff) in GitLab CI and the internal testing platform, the smoke test thresholds for developer test submissions, staging regression testing and defect blocking redlines, and performance/concurrency load-testing admission criteria for core business systems. This document does not cover GitLab branch naming operational details or production dual-sign-off approval workflows. All test engineers in the Chengdu Quality Engineering Team, R&D engineers across all domains, and Tech Leads must strictly comply with this policy.

---

### 1. End-to-End Release Quality Gate Architecture

Relying on the self-hosted testing platform and GitLab CI, the Quality Engineering Team has established a "Four-Tier Quality Interception Gate." For any code that has not cleared the preceding gate, the pipeline system automatically locks the downstream release button.

```
[Stage 1: Dev Test-Submission Gate] ──> Unit coverage ≥ 80% & 100% core smoke cases passed
                                    │
                                    ▼
[Stage 2: Test Env Automated Gate]  ──> API automated regression ≥ 98% passed & zero Blocker/Critical defects
                                    │
                                    ▼
[Stage 3: Staging Final Acceptance] ──> 1:1 full business E2E regression passed & open defect clearance compliant
                                    │
                                    ▼
[Stage 4: Performance & Load Gate]  ──> Core API P99 ≤ 200ms / error rate < 0.01% (mandatory when triggered)
                                    │
                                    ▼
                      [Unlock Production Release Dual-Sign-Off Eligibility]
```

#### Quality Collaboration Responsibilities
- **Business Domain R&D (Shanghai / Chengdu)**: Responsible for self-testing prior to test submission, writing testable unit and smoke scripts, and fixing assigned blocking defects within SLA timelines.
- **Quality Engineering Team (Chengdu)**: Responsible for maintaining testing platform infrastructure, building the automated regression script library, adjudicating pipeline quality gate checkpoints, and issuing release quality sign-off reports.

---

### 2. Developer Test-Submission Quality Threshold (100% Smoke Test)

After completing feature development and merging into the `develop` branch, developers must transition the corresponding Jira story to `Ready for Test` and trigger deployment to the `test` environment for QA submission.

#### 1. Mandatory Test-Submission Entry Checklist

| Entry Check Item | Hard Threshold | Verification Method |
| :--- | :--- | :--- |
| **Automated Unit Tests** | **100%** execution pass rate; new/modified line coverage **$\ge 80\%$** | GitLab CI automatically pulls JaCoCo / pytest reports as a hard gate |
| **Core Smoke Suite** | **100% pass rate required** on the testing platform's built-in core smoke suite | Automated execution triggered upon test submission (covering order creation, inventory deduction, and reconciliation statement generation) |
| **Requirements & Design Alignment** | Frontend interactive stories have completed R&D self-check with no major deviation from Figma designs | R&D attaches self-test screen recording or core API test screenshots to the Jira ticket |
| **Compliant Test Data Generation** | Must not rely on unsanitized production data; must integrate with the testing platform's synthetic data factory | Test environment configuration check (see *R&D Runtime Environment Management and Data Backflow Prevention Policy*) |

#### 2. Test-Submission Rejection Mechanism (Ping-Pong Interception Rules)
- **Single-Failure Rejection**: If the automated smoke test triggered upon submission produces **even 1 failed case**, or if process startup fails after deployment to the `test` environment, the testing platform **immediately terminates the submission and rejects it** (reverting the Jira status to `In Progress`).
- **Rejection Escalation Redline**: If the same Jira ticket accumulates **2 test-submission rejections**, the testing platform automatically sends an alert notification via Feishu to the domain Tech Lead and the Quality Engineering Team Lead; upon **3 accumulated rejections**, the developer must conduct a retrospective on self-testing blind spots before being permitted to resubmit.

---

### 3. Staging Regression Testing and Defect Blocking Redlines

Once code advances to `release/*` or `staging` branches and enters the staging environment, the Quality Engineering Team launches full automated regression testing (covering API integration tests and core-scenario UI E2E regression).

#### 1. Jira Defect Severity Tiers and Release Blocking Standards

| Jira Defect Severity | Manufacturing SaaS Business Scenario Definition | R&D Fix SLA | Production Release Blocking Gate |
| :--- | :--- | :--- | :--- |
| **Blocker (Fatal / Blocking)** | • System outage or core service endpoints completely unavailable;<br>• Order collaboration workflow completely deadlocked, or inventory deduction causes overselling / negative stock;<br>• Reconciliation/settlement amount calculation errors or PG dirty data corruption;<br>• Cross-tenant data leakage or high-severity security vulnerability. | Fix proposed and merged within **$\le 4$ hours** | **Zero Tolerance (Must $= 0$)**<br>System hard-locks the release button; deployment is strictly prohibited. |
| **Critical (Severe)** | • Major business logic malfunction with a partial workaround available;<br>• Bulk import/export prolonged timeout blocking or inaccurate core report figures;<br>• Complete failure of critical external integration (ERP/WMS) callback retries. | Fixed within **$\le 24$ hours** | **Zero Tolerance (Must $= 0$)**<br>Hard-blocks release; in exceptional cases, requires joint waiver approval from both CTO and QA Lead. |
| **Major (Moderate)** | • Errors in non-core edge features;<br>• Minor sorting discrepancies under specific query filters with a clear workaround. | Fixed within 1 sprint cycle | **Controlled Waiver**: No more than **2** carried over per release, requiring dual sign-off by domain Tech Lead and QA representative and logging into the next sprint plan. |
| **Minor (Trivial)** | • UI pixel misalignment, typos, or non-standard wording in non-critical prompts. | Fixed opportunistically in a future release | **Non-Blocking**: Tracked in the Jira defect backlog. |

#### 2. Regression Test Pass Criteria
The staging automated regression suite (approx. 1,200+ core API scenarios) must achieve **100% pass rate on core backbone cases**, and the overall automated pass rate must be at least **99%** (isolated non-code errors caused by third-party sandbox network fluctuations are permitted only after manual verification and tagging).

---

### 4. Performance Load Testing and Concurrency Baseline Admission Requirements

The supply chain collaboration system faces high-concurrency spikes during manufacturing customers' concentrated production scheduling, bulk order placement, and month-end reconciliation periods. Specific changes must strictly pass the performance load-testing gate.

```
[Trigger Condition Met] ──> [Chengdu QA Platform Generates 1M-Scale Baseline Load Dataset]
                                    │
                                    ▼
[Run JMeter / K6 Mixed Load Scenarios (Sustained load ≥ 30 minutes)]
                                    │
        ┌───────────────────────────┼───────────────────────────┐
        ▼                           ▼                           ▼
[Availability ≥ 99.99%]    [Core Write P99 ≤ 200ms]    [PG Pool / Pod Usage < 75%]
        │                           │                           │
        └───────────────────────────┼───────────────────────────┘
                                    ▼
                       [Issue "Performance Admission Pass Report"]
```

#### 1. Four Mandatory Triggers for Dedicated Load Testing
Any change meeting any of the following criteria **must undergo mandatory performance and concurrency load testing** before entering final staging acceptance:
1. Refactoring of core high-concurrency paths such as order submission, inventory locking/deduction, or the reconciliation/settlement batch processing engine;
2. Schema changes to core million-row PostgreSQL 15 business tables, composite index adjustments, or Redis 7 cache key structure refactoring;
3. New bulk import/export endpoints or long-chain asynchronous LLM analysis endpoints;
4. Prior to quarterly public cloud major baseline upgrades or on-premises offline major baseline releases.

#### 2. Mandatory Performance Baseline Admission Metrics

| Core Observation Dimension | Load Test Baseline Threshold | Load Test Duration | Action on Non-Compliance |
| :--- | :--- | :--- | :--- |
| **API Response Latency** | • Core write APIs (order placement / stock reservation / write-off): **$P99 \le 200\text{ ms}$**<br>• Core read APIs (order list / real-time inventory dashboard): **$P99 \le 150\text{ ms}$** | Steady-state continuous load **$\ge 30$ minutes** | Block release; on-duty domain R&D and Platform Team DBA analyze slow SQL and lock contention. |
| **System Error Rate** | Non-rate-limiting API error rate **$< 0.01\%$**;<br>High-concurrency inventory deduction must exhibit zero overselling, deadlocks, or unexpected transaction rollbacks. | Continuous full-run monitoring | Block release; immediately classify as a `Critical` performance defect for remediation. |
| **Throughput Comparison (TPS)** | Under identical hardware allocation, baseline TPS of the new version **must not degrade by more than $5\%$** compared to the previous stable production release. | Step-up load comparison | Return to R&D to investigate serialization overhead, N+1 RPC calls, or connection pool leaks. |
| **Container & Storage Utilization** | • Alibaba Cloud ACK business Pod peak CPU utilization **$< 70\%$**, with no monotonically increasing memory leak trend;<br>• Production-aligned test PG 15 primary connection pool utilization **$< 75\%$**, with no long-running transaction buildup. | Steady-state plus 15-minute post-load observation | Tune container HPA scaling thresholds, optimize JVM/Go memory parameters, and refine database indexes. |

---

### 5. Exception Handling and Escalation Channels

1. **Production Emergency Hotfix Gate Waiver Mechanism**:
   - When a P0/P1 production outage requires an immediate emergency release to stop the bleeding, the corresponding domain Tech Lead proposes it in the Feishu incident channel. Upon **waiver confirmation from the Quality Engineering Team Lead**, the "Hotfix Emergency Gate Fast-Track Mode" is enabled on the testing platform;
   - Fast-track mode retains only core smoke cases (completing within 5 minutes) and bypasses time-consuming full regression and load testing, provided that full regression verification is retroactively completed within **24 hours** after service recovery.
2. **Shanghai–Chengdu Dual-Site QA Collaboration & Support Channels**:
   - **Testing platform failures & stuck pipelines**: Feishu direct ping `@qe-test-platform-oncall` (Chengdu team responds within 15 minutes).
   - **Test environment synthetic data script requests & adjustments**: Submit a ticket on the testing platform or contact `@qe-synthetic-data-poc`.
   - **Quality gate waiver appeals**: Submit a written justification in Feishu for dual-sign-off adjudication by the Quality Engineering Team Lead and the corresponding domain Tech Lead.

---

### 6. Out of Scope / Related Policies

For adjacent engineering collaboration, branching workflows, and storage standards, refer to:
- Daily commit message standards, GitLab branch checkout, and merge strategies: *Self-Hosted GitLab Branch Management and Daily Development Standards*.
- Single-MR line-count limits, static analysis (SAST) gates, and peer review mechanisms: *Code Review and Merge Gate Policy*.
- Production release windows, dual-sign-off approval flows, and rollback procedures: *Production Release and Change Management SOP*.
- PostgreSQL 15 schema design and lock-free DDL changes on large tables: *PostgreSQL 15 and Redis Storage Design and Change Policy*.
- Cross-regional joint testing and schedule coordination between Shanghai HQ and the Chengdu R&D Center: *Shanghai–Chengdu Dual-Site R&D Cross-Regional Collaboration Charter*.
