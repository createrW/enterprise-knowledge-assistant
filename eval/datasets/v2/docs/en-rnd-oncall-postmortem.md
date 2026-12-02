> Document ID: ABCRND-1010 (Simulated data, incorporated after reviewer sign-off)

---
title: Production Incident On-Call, Response, and Postmortem Management Standard
category: Engineering
audience: Platform Team, Domain Tech Leads, Product Department
owner: Platform Team
version: 1
status: draft
---

This document specifies the severity classification standards for sudden production anomalies at `abc co,ltd`, Platform Team SRE On-Call rotation and shift handover procedures, rapid mitigation response SLAs for live incidents, Feishu emergency collaboration mechanisms, and blameless postmortem requirements. This document does not cover unit test coding standards for engineers, nor does it cover specialized information security incident handling triggered by cyberattacks or ransomware (which are led by the Security & Compliance Department's Incident Response Team under security SOPs). All Platform Team members, Tech Leads across Order/Inventory/Settlement/Data domains, on-call R&D engineers, and Product Department leads must strictly enforce this standard.

---

### 1. Production Incident Severity Classification and Response SLAs

Production incidents are classified into four severity levels (P0–P3) based on blast radius across manufacturing customers' supply chains, downtime duration, and financial/operational risk.

```
[Monitoring Alert / Customer Success Escalation] ──> On-Call SRE performs initial triage within 5 min
                                                           │
  ┌────────────────────────────────────────────────────────┼────────────────────────────────────────────────────────┐
  ▼                                                        ▼                                                        ▼
[P0: Critical Outage]                             [P1: Major Incident]                                     [P2 / P3: Moderate / Minor]
• Core platform down / mass factory line stoppage • Single domain blocked / key API latency spike          • Minor feature glitch / alert noise
• MTTA ≤ 5 min / MTTR ≤ 30 min                    • MTTA ≤ 10 min / MTTR ≤ 60 min                          • MTTA ≤ 20 min / Scheduled fix by impact
```

#### Production Incident Severity Matrix

| Severity Level | Core Business Impact Definition (Manufacturing Context) | Ack SLA (MTTA) | Mitigation SLA (MTTR) | Emergency Collaboration Mode |
| :--- | :--- | :--- | :--- | :--- |
| **P0 (Critical)** | • Complete unavailability of core production clusters;<br>• Blocks production scheduling, shipping, or settlement/reconciliation for $\ge 10$ manufacturing customers;<br>• Production PostgreSQL 15 primary database outage or core data corruption. | **$\le 5$ minutes** | **$\le 30$ minutes** | Automatically spins up a dedicated Feishu P0 incident group and pages the CTO, Platform Team Lead, all Domain Tech Leads, and Product Department Head by phone. |
| **P1 (Major)** | • Disrupted core workflow in one of Order Collaboration, Inventory Visibility, or Reconciliation & Settlement;<br>• Impacts critical business operations for $3 \sim 9$ manufacturing customers;<br>• Single-region Alibaba Cloud cluster failover; core microservice 5xx error rate $> 5\%$. | **$\le 10$ minutes** | **$\le 60$ minutes** | Spins up a Feishu P1 incident group; On-Call SRE, owning Domain Tech Lead, and Customer Success on-call staff collaborate on resolution. |
| **P2 (Moderate)** | • Non-core path degraded (e.g., slow report exports, historical order query latency);<br>• Intermittent timeouts recovered via retries, or non-blocking issue affecting a single customer;<br>• Dependent service running in degraded fallback mode. | **$\le 20$ minutes** | **$\le 120$ minutes** | Responded to in Feishu tech alert channel; owning domain on-call engineer leads the fix while SRE monitors system health. |
| **P3 (Minor)** | • Localized single-Pod restart with zero dropped requests;<br>• Internal admin back-office UI errors that do not affect external manufacturing customer collaboration workflows. | **$\le 30$ minutes** | **$\le 4$ hours** | Logged as a Jira defect and scheduled for investigation and fix in the next business-day window. |

---

### 2. Platform Team SRE On-Call Rotation and Shift Handover Standards

The Platform Team (28 members total: 18 in Shanghai / 10 in Chengdu) provides 7×24 production reliability coverage via an On-Call rotation system.

#### 1. On-Call Rotation Structure and Requirements
- **Dual-Responder Matrix**: Each week designates 1 **Primary SRE** and 1 **Secondary SRE**, rotating every Monday at 10:00.
- **On-Call Readiness Red Lines**:
  - **[Mandatory]** Keep mobile phone powered on 24 hours a day with ringer unmuted, and pin Feishu alert notifications;
  - **[Mandatory]** Carry work laptop and corporate VPN hardware authentication token at all times to guarantee network connectivity and console access within **5 minutes** of an alert.

#### 2. Daily Shift Handover SOP
Two fixed handovers occur daily (**09:30** morning shift handover, **18:30** evening shift handover):
1. **Prometheus / Grafana Monitoring Review**: Inspect transient alerts, CPU/memory utilization, and disk growth rates over the past 12 hours;
2. **Production Change & Release Reconciliation**: Hand over release records executed that day (per *Production Release and Change Management Standard Operating Procedure (SOP)*) and open observation items;
3. **Open Incidents & Temporary Overrides Tracking**: Verify any active temporary rate-limit rules, degradation toggles, or temporary firewall allowlist exceptions;
4. **Handover Sign-Off**: Both outgoing and incoming SREs verify item by item and complete dual sign-off checkboxes on the Feishu "SRE On-Call Handover Board."

---

### 3. Emergency Response SLAs and Feishu War-Room Creation SOP

```
[Monitoring Alert Triggered / Support Escalation]
            │
            ▼ (≤ 5 minutes)
[On-Call SRE Confirms Incident Severity (P0/P1)]
            │
            ▼ (Automated System Trigger)
[Create Feishu Group: [Incident-P0/P1] YYYYMMDD-Domain Summary]
            │
            ├──> Auto-page & invite: All SREs, Owning Domain Tech Lead, Product Lead, CTO
            ├──> Launch Feishu Video War-Room Bridge
            │
            ▼
[Incident Commander (IC) Assumes Unified Command & Executes Mitigation Orders]
```

#### 1. Incident Commander (IC) Mechanism
- **IC Designation**: Upon incident declaration, **the Primary On-Call SRE automatically serves as IC by default**. If complex cross-domain architectural logic is involved, command may be formally handed over to the owning Domain Tech Lead after assessment.
- **IC Authority and Responsibilities**:
  - Holds supreme on-scene command authority, coordinating actions across R&D, QA, and SRE;
  - Decides when to roll back, rate-limit, or degrade features; **no one may SSH into production or execute state-changing commands without IC authorization**;
  - Assigns a dedicated communicator (typically the Product Department Lead) to align external messaging with Customer Success.

#### 2. External Customer Communication Discipline
- **[Mandatory]** Engineers involved in an incident are strictly prohibited from posting raw system error stack traces or making blame-shifting technical remarks in external customer WeChat/Feishu groups without redaction and authorization.
- **[Recommended]** During P0/P1 incidents, Product and Customer Success should broadcast unified status updates provided by the IC to impacted customers every **30 minutes**.

---

### 4. "Mitigation First" Principle and Operational Authority

During a live production outage, responders must abandon the slow habit of "finding which exact line of code is buggy first" and strictly enforce **"Mitigation Before Investigation; Recovery Before Root Cause."**

```
Mitigation Decision Flow:
  [Was the outage triggered by a recent release?]
      ├── Yes ──> [IMMEDIATE ROLLBACK] Run kubectl rollout undo or revert to stable image (≤ 3 min)
      └── No  ──> [Traffic spike or resource saturation?]
                    ├── Yes ──> [IMMEDIATE RATE-LIMIT / DEGRADE] Enable gateway throttling; disable non-core modules
                    └── No  ──> [ISOLATE & SELF-HEAL] Scale out Pod replicas or restart hung containers
```

#### 1. Tiered Mitigation Action Matrix

| Mitigation Action | Applicable Scenario | Execution Action & Tooling | Authorization Level |
| :--- | :--- | :--- | :--- |
| **One-Click Rollback** | Outage occurs during a release window or within 1 hour of a new deployment. | Run rollback script per *Production Release and Change Management SOP* to restore previous stable Harbor image tag. | **On-Call SRE decides directly**; no extra ticket required. |
| **Gateway Rate Limiting** | Sudden traffic burst saturating DB connection pools or driving CPU to 100%. | Enable throttling on non-core endpoints at the ingress gateway to protect core order placement transactions. | On-Call SRE + Domain Tech Lead. |
| **Feature Degradation** | Complex Settlement or Inventory queries dragging down the database. | Disable dashboard auto-refresh, batch report generation, and offline batch jobs via dynamic config center. | Owning Domain Tech Lead. |
| **Restart & Isolation** | Localized memory leak, thread deadlock, or network hang. | Isolate unhealthy Pods, drain traffic, capture heap/thread dumps, and restart Pods. | On-Call SRE. |

#### 2. Privileged Access Exemption Mechanism
During active P0 critical outage firefighting, to guarantee mitigation within 30 minutes, On-Call SREs hold break-glass privileges allowing immediate execution of mitigation commands on the production bastion host without waiting for standard access tickets; all keystrokes and sessions are fully recorded by bastion audit logs.

---

### 5. Blameless Postmortems and Action Item Closure

Once a production incident is fully resolved, a postmortem review must be held to capture lessons learned and implement structural engineering improvements.

```
[Service Restored] ──(Within 24h)──> [Blameless Postmortem] ──> [5 Whys Root Cause] ──> [Create Jira Action Items] ──(Within 4 wks)──> [Verified Closed]
```

#### 1. Postmortem Scheduling SLAs and Required Attendees
- **Scheduling SLA**: P0 incidents within **24 calendar hours** of resolution; P1/P2 incidents within **48 calendar hours**.
- **Required Attendees**: On-Call SRE, owning Domain Tech Lead, key engineers involved, Quality Engineering release gate owner, and Product Department Lead. CTO attendance is mandatory for P0 incidents.

#### 2. Blameless Culture Baseline
- **[Mandatory] Focus on Systems, Not Individuals**: The goal of a postmortem is not to identify "who slipped up and wrote a bug" for punishment, but to ask: "Why did our system allow defective code to merge? Why didn't test gates catch it? Why didn't monitoring alert earlier? Why did the architecture lack isolation/degradation resilience?"
- **[Mandatory] No Personal Attacks or Blame**: Accusatory or finger-pointing language is strictly prohibited in postmortem meetings and written reports.

#### 3. Standard "5 Whys" Root-Cause Analysis Example
- *Why did the Order service hang?* ➔ Because the PostgreSQL connection pool was exhausted.
- *Why was the connection pool exhausted?* ➔ Because the Inventory domain executed a full-table-scan slow SQL query blocking for 10 seconds.
- *Why did a full-table-scan slow SQL reach production?* ➔ Because the developer added a new query filter condition without creating a composite index.
- *Why wasn't the missing index caught before release?* ➔ Because the test environment had tiny data volume (only hundreds of rows) and SQL review did not run `EXPLAIN`.
- *Why was SQL gate validation missing?* ➔ **Root Cause: Lack of an automated slow-SQL static analysis gate in the CI pipeline.** (Driving systemic preventive controls.)

#### 4. Action Items Closure Metrics
- Within **24 hours** after the postmortem, the Domain Tech Lead must extract concrete engineering improvements, log all of them in Jira, and tag them `Incident-Action-Item`;
- **Completion SLA**: All Action Items from production incidents must be implemented, deployed, and closed within **2 sprints (4 weeks)**;
- The Quality Engineering Team tracks Action Item completion; failure to close items on schedule freezes QA submission for new feature work in that domain's next sprint.

---

### 6. Out of Scope for This Document

For adjacent observability, release, and security incident procedures, see:
- Production release window controls, dual-sign-off workflows, and canary rollouts: *Production Release and Change Management Standard Operating Procedure (SOP)*.
- Prometheus metrics configuration, Grafana dashboards, and alert tiering governance: *Production Observability Integration and Alert Tiering Governance Guide*.
- External cyberattacks, data breaches, and Security Incident Response Team 7×24 handling: *7×24 Security Incident Classification, Emergency Response, and Handling SOP*.
- Customer production business defect submission and support ticket collaboration: *Production Business Defect and Customer Ticket Escalation Mechanism*.
