> Document ID: ABCRND-1011 (Simulated data, incorporated after reviewer review)

---
title: Production Release and Change Management SOP
category: Engineering
audience: Domain Tech Leads, On-Duty Platform SREs, Core Domain R&D Engineers
owner: Platform Team
version: 1
status: draft
---

This document defines the production release windows, freeze mechanisms, dual-sign-off approval workflows, Kubernetes rolling upgrade procedures, and standard rollback and database compatibility procedures upon release failure for the `abc co,ltd` production runtime environment (Alibaba Cloud ACK dual-region clusters). This document does not cover microservice-specific business logic test cases or physical hardware delivery processes at on-premises customer sites. Tech Leads across the Order, Inventory, Settlement, and Data domains, on-duty Platform Team SREs, and the Quality Engineering Team Lead must strictly follow this SOP.

---

### 1. Production Release Windows and Freeze Mechanisms

To protect business continuity for approximately 240 manufacturing customers during production operations and billing settlement cycles, production releases must be executed within controlled time windows; ad-hoc releases outside permitted windows are strictly prohibited.

```
Regular Business Days (Mon - Thu):
  00:00           10:00               16:00                     24:00
    [ Non-Release ]  [ Permitted Window ]  [ Evening Maint / Monitoring (No Release) ]

Friday:
  00:00           10:00               16:00                     24:00
    [ Non-Release ]  [ Permitted Window ]  [ Weekend Global Freeze (Strictly Prohibited) ]

Statutory Holidays:
  [ Global freeze begins at 00:00 on the last business day before the holiday until 10:00 on the first business day after ]
```

#### 1. Release Window and Freeze Rules Matrix

| Time Category | Specific Time Range | Release Control Status | Entry Requirements & Notes |
| :--- | :--- | :--- | :--- |
| **Daily Release Window** | Business Days (Mon–Fri) **10:00–16:00** | **Open for Release** | Avoids manufacturing customers' morning production scheduling and dispatch peak (09:00–10:00) and evening settlement/clearing period; normal releases permitted. |
| **Daily Off-Window** | Business Days **16:00 to next day 10:00** | **Daily Freeze** | Routine releases prohibited in principle to safeguard nightly batch jobs and cross-region data replication stability. |
| **Weekend Regular Freeze** | **After Friday 16:00** through Monday 10:00 | **Weekend Freeze (Strict)** | Blocks off-hours weekend deployments to prevent incidents when full engineering staffing is unavailable for rapid coordination. |
| **Statutory Holiday Freeze** | **Full day prior to holiday** and all holiday days | **Global Freeze (Highest)** | Full-pipeline freeze during statutory holidays; all non-emergency changes prohibited. |
| **Emergency Release (Hotfix)** | 24/7 Year-Round | **Special Exception** | Restricted exclusively to stopping P0/P1 production outages or patching critical security vulnerabilities. |

#### 2. Positive vs. Negative Examples
- **Positive Example**: The Order Domain plans a routine sprint release for Tuesday at 14:00, completes staging regression on Monday, submits the release approval form 4 hours in advance, and executes a smooth rolling deployment within the permitted window.
- **Negative Examples**:
  - A developer forces a release request at 17:30 on Friday due to feature delays;
  - Submitting a non-urgent feature deployment at 15:00 on the afternoon before the National Day holiday.
  *Consequence of Violation: If a latent defect is introduced, full staff cannot be rapidly mobilized over the weekend or holiday, risking supply chain production halts for manufacturing customers.*

---

### 2. "Tech Lead + On-Duty SRE" Dual-Sign-Off Approval Workflow

All application deployments and infrastructure changes targeting the production environment (Shanghai and Zhangjiakou region ACK clusters) must complete online dual sign-off in the Feishu "Production Release and Change Approval Workflow"—**both approvals are mandatory without exception**.

```
[Releaser submits Feishu Release Request]
            │
            ├──> Must link Jira Release version & Harbor image Tag
            ├──> Attach full staging regression pass report
            ├──> Attach rollback plan & DB compatibility confirmation
            │
            ▼
[1st Sign-Off: Business Domain Tech Lead] ──(Reviews business logic, blast radius & test sufficiency; SLA: 2 hours)
            │ (Approved)
            ▼
[2nd Sign-Off: On-Duty Platform SRE]       ──(Reviews ACK resource headroom, release window, alerts & rollback scripts; SLA: 1 hour)
            │ (Approved)
            ▼
   [Release ticket cleared for automated deployment pipeline]
```

#### 1. Approval Responsibilities and Review Criteria

| Approval Node | Designated Approver | Core Review Criteria & Scope of Responsibility | Preconditions for Rejection |
| :--- | :--- | :--- | :--- |
| **1st Sign-Off (Business)** | Domain Tech Lead<br>(Order / Inventory / Settlement / Data) | • Verify Code Review (CR) dual sign-off is complete;<br>• Verify 100% pass rate on QA staging automated regression;<br>• Assess cross-microservice API coordination impact. | Unresolved blocking defects in staging; oversized MR not split; missing Jira Release link. |
| **2nd Sign-Off (Ops)** | On-Duty Platform SRE | • Verify current time is within a permitted release window;<br>• Verify Alibaba Cloud ACK cluster CPU/memory utilization is within safe headroom (< 70%);<br>• Verify rollback image Tag exists and is valid;<br>• Verify Prometheus alerting rules are attached. | Active freeze period; missing clear rollback plan; high-risk table-locking SQL in database scripts. |

#### 2. Emergency Change (Hotfix) Fast-Track Flow
When a critical production incident requires an off-window release:
- The **On-Duty SRE Lead** must confirm the incident severity as P0/P1 in the emergency response channel;
- The approval chain escalates to: **Domain Tech Lead + Platform Team Lead (or CTO)** emergency verbal joint approval; the SRE opens the operations fast-track channel, and formal approval records must be retroactively filed within 4 hours.

---

### 3. Kubernetes (ACK) Rolling Deployment and Health Check Verification

Production environments uniformly adopt Kubernetes `RollingUpdate` across dual-region multi-replica deployments to achieve zero-downtime upgrades.

#### 1. Mandatory Deployment Rolling Update Baseline Parameters
```yaml
spec:
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 25%         # Create at most 25% extra Pods to ensure smooth handoff
      maxUnavailable: 0     # Strictly forbid unavailable replicas; maintain available Pods >= baseline replica count
```
- **[Mandatory]** `maxUnavailable` must be explicitly configured as `0`. Reducing active service replicas during deployment is prohibited.

#### 2. Mandatory Liveness and Readiness Probes
Every microservice Pod must configure standard health check endpoints; faking healthy statuses is strictly prohibited:
```yaml
readinessProbe:
  httpGet:
    path: /actuator/health/readiness
    port: 8080
  initialDelaySeconds: 20
  periodSeconds: 5
  failureThreshold: 3
livenessProbe:
  httpGet:
    path: /actuator/health/liveness
    port: 8080
  initialDelaySeconds: 40
  periodSeconds: 10
  failureThreshold: 3
```

#### 3. Deployment Execution and 15-Minute Canary Observation SOP
1. **Phase 1 (Canary Traffic Verification)**:
   - Update 1 Pod instance first and route 10% of production traffic to it;
   - Observe Prometheus and Grafana business monitoring dashboards for **15 minutes**;
   - Core metrics to watch: HTTP 5xx error rate $< 0.05\%$, no step-function spike in P99 latency, and no surge in `ERROR` stack traces in Loki real-time logs.
2. **Phase 2 (Full Rolling Rollout)**:
   - After canary verification passes, the releaser notifies the SRE to proceed with rolling out the remaining Pods;
   - Shanghai region (primary) and Zhangjiakou region (active-active/standby) roll out in staggered batches separated by at least 10 minutes.

---

### 4. Deployment Failure and Standard Rollback SOP

When a production release causes metric anomalies or business blocking, teams must strictly follow the principle of **"Mitigate First, Investigate Later"** and execute an immediate rollback.

```
[Release Triggers Anomaly] ──> Rollback Redline Hit ──> On-Duty SRE Immediately Presses Rollback
                                        │
         ┌──────────────────────────────┴──────────────────────────────┐
         ▼                                                             ▼
  [Scenario A: App-Layer Code Only]                           [Scenario B: Includes PG 15 DB Changes]
  • Execute kubectl rollout undo                              • Immediately roll back app to previous image Tag
  • Or re-select stable Harbor Tag                            • Assess DDL compatibility: run prepared Down script
  • Recovery SLA: ≤ 3 minutes                                 • Verify primary-replica replication lag normalizes
```

#### 1. Mandatory Rollback Redline Thresholds

| Monitoring Dimension | Rollback Trigger Threshold | Sustained Duration | Required Action |
| :--- | :--- | :--- | :--- |
| **Service Availability** | Endpoint HTTP 5xx error rate $\ge 1\%$ | Sustained for 2 minutes | SRE executes one-click rollback immediately without filing a new ticket. |
| **Performance Latency** | Core endpoint (order / stock check / reconciliation) P99 latency increase $> 100\%$ | Sustained for 3 minutes | SRE intervenes to degrade or roll back. |
| **Container Health** | Pods repeatedly enter `CrashLoopBackOff` or fail probes consecutively | More than 2 replicas down | Immediately abort rollout and execute full rollback. |
| **Business Correctness** | Manufacturing customers report batch order state deadlock or inventory reconciliation discrepancy | Immediate determination | Domain Tech Lead issues immediate rollback command. |

#### 2. Mandatory Database Backward Compatibility Requirements
- **[Mandatory]** **No Breaking Changes**: Production releases must never include backward-incompatible DDL operations (such as directly dropping columns, directly renaming existing columns, or adding a `NOT NULL` column without a default value to million-row tables).
- **[Mandatory]** **Two-Phase Deployment Pattern**:
  - Phase 1: Deploy DB scripts compatible with both old and new code (adding nullable columns, adding indexes) while old code continues running normally;
  - Phase 2: Clean up deprecated fields only after the new code has run stably in production for 24 hours.
- **[Mandatory]** Every release must include a reversible `Down` rollback script that has passed backward-compatibility dry-runs in the staging environment.

#### 3. Standard Rollback Time Metric
Application-only image rollbacks must complete traffic restoration within **3 minutes**. Application rollbacks are led end-to-end by the on-duty Platform SRE, with developers assisting in log analysis.

---

### 5. Emergency Assistance and Incident Escalation Channels

- **Rapid Assistance for Release Anomalies**:
  - Dedicated Feishu release channel: `[Ops] Production Release Coordination`
  - Page on-duty Platform SRE: Direct Feishu ping `@oncall-sre` or call the SRE emergency mobile number.
- **Major Production Incident Caused by Release**:
  - If rollback fails to restore service or more than 2 manufacturing customers are blocked from placing orders, the SRE must spin up a P0 emergency incident channel within **5 minutes** and notify the responsible domain Tech Lead, Quality Engineering Team Lead, and CTO.

---

### 6. Out of Scope / Related Policies

For adjacent release management, architecture review, and postmortem procedures, refer to:
- Code merge entry criteria and automated CI gate blocking: *Code Review and Merge Gate Policy*.
- Isolation matrix between on-premises and public cloud versions for ~240 customers: *Manufacturing Supply Chain SaaS On-Premises and Public Cloud Dual-Delivery Release Management Policy*.
- Data isolation across R&D environments and prohibition on production data backflow: *R&D Runtime Environment Management and Data Backflow Prevention Policy*.
- Production monitoring instrumentation, Grafana dashboards, and alert severity governance: *Production Observability Integration and Alert Tiering Governance Guide*.
- Rapid production incident response, mitigation-first principles, and blameless postmortems: *Production Incident On-Call, Response, and Postmortem Management Policy*.
