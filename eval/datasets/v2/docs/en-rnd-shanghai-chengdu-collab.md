> Document ID: ABCRND-1008 (Simulated data, incorporated after reviewer review)

---
title: Shanghai–Chengdu Dual-Site R&D Cross-Regional Collaboration Charter
category: Collaboration
audience: All R&D Center Staff (164), Product Department
owner: R&D Center (Platform Team)
version: 1
status: draft
---

This document defines the technical division of responsibilities between `abc co,ltd`'s Shanghai Headquarters (Zhangjiang) and the Chengdu R&D Center, the golden time windows for cross-regional meeting collaboration, the Feishu Cloud Docs Single Source of Truth (SSOT) retention mechanism, and the cross-site integration testing and release handover workflow. This document does not cover employee attendance check-in or flexible working hours rules (see *Feishu Attendance Check-In and Flexible Working Hours Policy*), nor does it define Jira individual task or defect status fields. All 164 engineers in the R&D Center and 19 staff in the Product Department must strictly comply with this charter.

---

### 1. Shanghai–Chengdu Dual-Site R&D Positioning and Responsibility Boundaries

The company's R&D Center (164 staff total, reporting to the CTO) operates a parallel dual-center strategy. Both Shanghai and Chengdu serve as primary engineering pillars with clearly defined technical focus areas; buck-passing between the two sites due to unclear ownership is strictly prohibited.

| R&D Center Location | Teams & Headcount | Core Technical Focus & Scope | Key Cross-Site Interface Boundaries |
| :--- | :--- | :--- | :--- |
| **Shanghai HQ (Zhangjiang)**<br>99 staff total | • Order Domain Team (31)<br>• Inventory Domain Team (26)<br>• Settlement Domain Team (24)<br>• Platform Team – Shanghai Branch (18) | Owns supply chain collaboration core transaction domain models, order fulfillment, real-time inventory, and financial settlement delivery; leads core business infrastructure and routine sprint releases. | 1. When modifying database schemas (PostgreSQL 15) or Kafka event contracts, notify the Chengdu Data Team at least **3 business days** in advance;<br>2. Ensure 100% smoke test pass rate on stories submitted to QA. |
| **Chengdu R&D Center**<br>65 staff total | • Data Team (33)<br>• Quality Engineering Team (22)<br>• Platform Team – Chengdu Branch (10) | **Focuses on Data Engineering and Quality Engineering**. Owns data warehouse modeling, operational reporting, forecasting algorithms, self-hosted `qwen2.5` model maintenance, and the company-wide testing platform, automation, and release quality gate system. | 1. The Data Team is prohibited from running heavy queries directly against business-domain primary databases and must extract via read-only replicas or CDC;<br>2. The Quality Engineering Team holds adjudication authority over end-to-end regression and performance gates, strictly enforcing test-submission rejection standards. |

---

### 2. Cross-Regional Meeting Time Windows and Remote Collaboration Discipline

Reflecting the company's unified flexible arrival policy (arrival between 09:00–10:30, lunch break 12:00–13:30, and morning commute patterns in Chengdu), the following synchronized collaboration schedule is established for Shanghai and Chengdu:

```
09:00      10:30         12:00      13:30                        18:00   18:30
  ├──────────┤             ├──────────┤                            ├───────┤
  [No Cross-Site] [Local Sync] [Lunch Quiet] [ Cross-Site Golden Window ] [Wrap-up]
  (Flex Commute)                            (13:30 - 18:00 Preferred Scheduling)
```

#### 1. Meeting Time Window Constraints

| Time Slot | Time Range | Scheduling Rules & Restrictions |
| :--- | :--- | :--- |
| **Cross-Site Golden Window** | **13:30–18:00** | All cross-site requirement reviews, technical alignment sessions, Architecture Review Board meetings (ARB, Wednesdays 14:00), and joint retrospectives **must be prioritized within this window**. |
| **Flex-Commute Protected Period** | **09:00–10:30** | **Scheduling any mandatory cross-regional all-hands or agile standups is strictly prohibited**, protecting employees' right to flexible arrival. |
| **Lunch & Post-Work Quiet Hours** | **12:00–13:30** and **after 18:30** | Cross-site recurring meetings are prohibited in principle (exceptions apply only to P0/P1 production incident response or critical release windows). |

#### 2. Remote Video Meeting Etiquette ("Equal Screen Presence Principle")
- **[Mandatory]** **Unified Audio & Screen Setup**: Whenever any remote colleague joins a meeting, the local conference room must test the Feishu video system and enable screen sharing 5 minutes prior to start.
- **[Mandatory]** **No Offline Sidebars in Conference Rooms**: In-room participants must speak clearly toward the room microphone. If a local side conversation among 2–3 people exceeds 30 seconds, the meeting host must immediately interrupt and summarize the key takeaway for the remote site, eliminating the isolation of "Shanghai room wraps up a heated discussion and adjourns while Chengdu couldn't hear or chime in."

---

### 3. Real-Time Feishu Cloud Docs Sync and Ban on Local File Silos

Cross-regional collaboration must uphold **"Async-First Documentation"**, eliminating information asymmetry between sites through cloud transparency.

#### 1. Core Technical Artifact Retention Standards
- **[Mandatory]** **Cloud Single Source of Truth (SSOT)**: All technical design docs, API contract specifications, integration memos, test reports, and architecture review records **must be 100% authored in the corporate Feishu Cloud Docs space** and bi-directionally linked to Jira tickets and GitLab MRs.
- **[Mandatory]** **Ban on Static Local File Circulation**: Authoring API specs locally in Word/text editors and sending static offline attachments named `Order_API_Final_v4_1130.docx` via Feishu chat is strictly prohibited (as it frequently causes the two sites to build against mismatched versions).
- **[Recommended]** **24-Hour Async Pre-Read**: For complex cross-site alignment proposals, the initiator should share the Feishu Cloud Doc link in the project channel at least **24 hours** before the meeting, inviting remote peers to raise questions ahead of time via Feishu inline Comments so the live meeting focuses solely on resolving open comment threads—improving efficiency by over 50%.

#### 2. Positive vs. Negative Examples
- **Positive Example**: The Shanghai Order Domain Tech Lead updates fields on the purchase order return API, immediately updates the shared Feishu API doc, `@`-mentions the Chengdu Data Team warehouse engineer and QA point of contact with a change diff comment, and both teams proceed with parallel development after online confirmation.
- **Negative Example**: A Shanghai developer verbally agrees with a Chengdu QA engineer to change an API field type without updating the doc or Jira, causing the Chengdu automated test pipeline to fail across the board overnight.

---

### 4. Cross-Regional Integration Testing and Release Handover SOP

For the common cross-site relay workflow of "Shanghai Business Domain Dev ➔ Chengdu QA Testing / Data Team Processing ➔ Platform Team Release," execute the following standardized handover protocol:

```
[1. Contract First]  ──> Shanghai Dev & Chengdu QA/Data align on Feishu API/table contracts early (parallel prep)
       │
       ▼ (Test submission cutoff: 15:00 same day)
[2. Ticket Handover] ──> 100% smoke pass ➔ Jira assigned to Chengdu QA ➔ 15-min live video Walkthrough
       │
       ▼ (Merged to release/* for staging acceptance)
[3. Joint Triage]    ──> Blocking bugs debugged via live screen share in dedicated [Project] Feishu group (SLA ≤ 30 min)
       │
       ▼ (Released in weekday 10:00–16:00 window)
[4. Joint Watch]     ──> Shanghai Dev + Chengdu QA/Data Rep + On-Duty SRE co-monitor online for 30 min
```

#### Four Mandatory Cross-Site Handover Rules
1. **Daily 15:00 Test-Submission Cutoff**: When Shanghai business domains hand off builds to the Chengdu Quality Engineering Team, merging into `test` and passing smoke self-checks must in principle be completed **before 15:00** on business days. Dumping last-minute test submissions onto remote QA engineers near 18:00 is prohibited.
2. **15-Minute Handover Walkthrough**: Upon submitting complex cross-site integration features for testing, the lead developer must proactively host a **15-minute** Feishu screen-share walkthrough covering core business flows and exception branches to ensure QA accurately understands the scope of changes.
3. **Rapid Defect Triage SLA**: When Chengdu QA or the Data Team detects a cross-site API anomaly in the test environment and logs a Jira defect, Shanghai R&D must respond and inspect Loki logs within **30 minutes**. If ownership remains disputed for over 1 hour, immediately escalate to both Tech Leads for a 10-minute online triage ruling.
4. **Joint Dual-Site Release Escort**: For jointly delivered releases (such as simultaneous core algorithm or data warehouse rollouts), each site assigns one lead engineer to stay online on Feishu throughout the production deployment and co-monitor Grafana dashboards for 30 minutes to confirm stability before closing delivery.

---

### 5. Exception Handling and Support Channels

- **Conference room A/V issues, cross-site screen-casting, or Wi-Fi lag**: Contact the Zhangjiang or Chengdu local IT Support Service Desk (Feishu group: `[IT] Office Network & Device Support`, internal ext. `8001`).
- **Cross-site scheduling resource conflicts or collaboration friction arbitration**: Escalate to domain Tech Leads for joint resolution; if unresolved, escalate to the R&D Center PMO or Platform Team Lead (Feishu contact: `@rnd-pmo`).

---

### 6. Out of Scope / Related Policies

For adjacent project management, documentation standards, and meeting discipline, refer to:
- Feishu group naming conventions, messaging etiquette, and Jira workflow statuses: *Feishu and Jira Agile Project Collaboration Guide*.
- Mandatory meeting agenda rules ("No Agenda, No Meeting") and action-item tracking: *Company Recurring Meeting Operations and Effective Meeting Discipline*.
- Feishu Knowledge Base directory hierarchy, technical design templates, and archival lifecycle: *Internal Technical and Business Documentation Authoring, Retention, and Archiving Policy*.
- Automated smoke thresholds and defect blocking criteria configured in CI pipelines: *Testing Platform and Release Quality Gate Policy*.
- First-week dual-site onboarding guidance and Buddy program for new hires: *Employee Onboarding and Dual-Site Collaboration Guide*.
