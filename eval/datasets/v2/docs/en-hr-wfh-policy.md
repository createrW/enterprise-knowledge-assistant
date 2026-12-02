> Document ID: ABCHR-1006 (Simulated data, subject to reviewer approval before inclusion)

---
title: Hybrid Work and Work-From-Home (WFH) Application Management Rules
category: HR & Administration
audience: All Employees, Department Managers, Human Resources Department
owner: Human Resources Department
version: 1
status: draft
---

This document specifies the weekly quota cap, Feishu advance approval and filing rules, real-time responsiveness and meeting attendance discipline during remote work, and corporate VPN and endpoint security baselines for hybrid work and Work-From-Home (WFH) across all abc co,ltd employees. This document does not cover cross-city business travel applications and expense reimbursements, nor personal sick leave, annual leave, or other time-off filing rules. All 380 active employees (with unified standards across Shanghai Headquarters and the Chengdu R&D Center), department managers, Human Resources, and the IT Support Department must strictly comply with these rules.

---

### I. WFH Quota Caps and Applicability Boundaries

The company promotes a controlled hybrid work model to give employees schedule flexibility while maintaining high-efficiency physical collaboration and R&D delivery cadence across Shanghai and Chengdu.

#### 1. Rigid Quotas and Restriction Clauses

| Control Dimension | Prescribed Metric / Rule | Notes & Restrictions |
| :--- | :--- | :--- |
| **Weekly Quota Cap** | **Maximum 2 business days per week** | Calculated on a calendar week basis (Monday to Friday). **Unused weekly quota resets automatically; carrying over, accumulating across weeks, or borrowing ahead is strictly prohibited.** |
| **Minimum Request Increment** | **0.5 day (half-day)** | May be requested in half-days (Morning 09:30–12:00 / Afternoon 13:30–18:30) or full days, up to 2 days/week total. |
| **Team Concurrency Ratio** | **$\le 30\%$ per team on a single day** | When more than 30% of a minimal business unit (e.g., an Order Domain Squad or SRE rotation group) requests WFH on the same day, the direct manager must stagger schedules or reject excess requests. |
| **Critical Event Restrictions** | In-person collaboration required on key milestones | Employees serving as Wednesday Architecture Review Board (ARB) presenters, primary production release owners on release day, or on-site client hosts **may not apply for WFH on that day in principle**. |

#### 2. Role Applicability Matrix

| Applicability Category | Covered Departments & Roles | Execution Standard |
| :--- | :--- | :--- |
| **Standard Eligible** | R&D Center domain engineers, Data Team, QA Team, Product Dept, Finance Dept, HR Dept | Eligible for up to 2 WFH days/week (new hires in their first month should integrate on-site and are not recommended to apply in principle). |
| **Rotation-Restricted** | Platform Team primary on-call SREs, IT Support on-site operations staff | Must be physically on-site on days assigned to physical network support, endpoint delivery, or production emergency on-call duty; eligible on non-duty days. |
| **Business Off-Site** | Sales & Customer Success staff during on-site client delivery or client visits | Must use the "Off-Site / Business Travel" workflow; does not consume WFH quota. |

#### 3. Positive vs. Negative Examples
- **Positive Example**: Zhang, an algorithm engineer in the Chengdu Data Team with no on-site review items on Tuesday or Thursday, submits a 2-day WFH request for Tuesday and Thursday in Feishu by 16:00 Monday specifying concrete deliverables, and the direct manager approves it within 2 hours.
- **Negative Examples**:
  - An employee did not use WFH last week and submits a consecutive 4-day WFH request from Monday to Thursday this week. (**Violation**: Quota cannot be accumulated across weeks.)
  - Waking up to rain on Wednesday morning, an employee skips Feishu approval and simply messages a teammate verbally on WeChat/Feishu saying "Working from home today." (**Violation**: Unapproved WFH constitutes unauthorized absenteeism.)

---

### II. Feishu Advance Filing and Approval SOP

All remote work must be pre-approved in the Feishu approval workflow; working from home without prior approval is prohibited.

```
[Employee Submits Request] ──(Feishu Workplace > Approvals > Remote Work (WFH) Request)──> [Submit by 18:00 1 business day prior]
                                                                                                   │
                                                                                                   ▼
[Direct Manager (Team Lead) Reviews] ──(Checks quota, team concurrency & daily deliverables; SLA: 4 business hours)
        │
        ├── Approved ──> [System updates Feishu attendance status to "WFH"; waives desk Wi-Fi + GPS check for the day]
        │
        └── Rejected ──> [Employee must commute to Zhangjiang / Chengdu office and clock in normally]
```

#### 1. Approval Elements and SLA Details

| Process Node | Responsible Party | Operational Requirements & SLA | Special Exception Handling |
| :--- | :--- | :--- | :--- |
| **Submit Filing** | Employee | Must submit **by 18:00 at least 1 business day prior**, specifying dates, duration, **concrete quantifiable daily deliverable goals**, and an emergency phone number. | In sudden extreme weather or mild morning indisposition (still fit to work), submit the Feishu request **by 09:30 AM the same day** at the latest and notify the direct manager simultaneously via phone/voice call. |
| **Manager Review** | Direct Manager | Verify weekly cumulative days $\le 2$, no conflicting in-person meetings, and team WFH ratio $\le 30\%$.<br>**SLA: Within 4 business hours of receipt.** | If the direct manager is on leave, the system automatically routes to the next-level department head or designated delegate. |

---

### III. Attendance Alignment and Communication Responsiveness Discipline During WFH

Work-From-Home is a change of work location, not time off; work cadence and output expectations remain identical to working on-site.

#### 1. Schedule Alignment and Clock-In Standards
- On WFH days, the **9:00–10:30 flexible start** remains in effect; after deducting the **12:00–13:30** lunch break, net effective on-duty working hours must still reach a **full 8 hours** (per *Feishu Attendance Clock-In and Flexible Working Hours Implementation Rules*).
- Once the Feishu approval passes, the attendance system automatically lifts the physical "Desk Wi-Fi + GPS" dual check for that day; employees must complete both morning and evening online clock-ins via the Feishu "Remote Clock-In" page matching actual start/end times.

#### 2. Communication Responsiveness SLAs and Meeting Etiquette
- **[Mandatory]** **Instant Messaging Response SLA**: During core collaboration hours (09:30–12:00, 13:30–18:30), Feishu work messages must be answered **within 15 minutes**; `@mentions` in group chats or Feishu Urgent notifications must be answered **within 5 minutes**; phone calls from collaborating staff on duty must be answered immediately.
- **[Mandatory]** **Standup & Regular Meeting Attendance**: Remote employees must join team agile standups and Shanghai–Chengdu cross-site syncs on time. When joining video meetings, ensure stable internet and a quiet environment without background noise, keep microphones muted when not speaking, and turn on cameras whenever requested by the team.
- **[Mandatory]** **Daily Wrap-Up Transparency**: Before logging off at 18:30 each day, update task statuses in Jira or post a daily progress summary in the team Feishu group.
- **[Recommended]** On WFH days, update your Feishu status signature to "Working From Home (WFH)" and keep your Calendar busy blocks transparent so Shanghai and Chengdu colleagues can easily schedule meetings.

---

### IV. Device Security and Network Compliance Requirements During WFH

Because remote work operates outside the physical badge-access perimeter of the office, all employees must strictly uphold corporate information security and network boundary red lines.

| Security Dimension | Mandatory Requirement | Consequence of Violation |
| :--- | :--- | :--- |
| **Intranet VPN & MFA** | Accessing self-hosted GitLab (`git.abc-internal.com`), Jira, Nexus, Harbor, internal wikis, or `abc-gateway` **requires enabling the unified corporate VPN and completing Multi-Factor Authentication (MFA)**. | Internal services cannot be resolved without VPN; setting up unauthorized tunneling proxies to bypass the gateway is strictly prohibited. |
| **Managed Endpoint Restriction** | **Using personal home computers, tablets, or other unmanaged devices** to pull corporate repo code, log into production/staging consoles, or download internal company docs is strictly prohibited; only IT-issued work laptops with full-disk encryption enabled may be used. | Unmanaged devices accessing the intranet trigger security probe blocks and are reported to Security & Compliance. |
| **Wireless & Physical Environment Security** | **Connecting to unencrypted free public Wi-Fi in cafes, airports, or malls** to process L3 (Restricted) or L4 (Confidential) business data is strictly prohibited; prevent shoulder surfing and lock the laptop screen whenever stepping away for more than **3 minutes** (`Win+L` / `Ctrl+Cmd+Q`). | Incidents resulting in customer supply-chain business data leakage are prosecuted strictly under corporate security red lines. |
| **AI Tool Usage Red Lines** | Employees remain strictly bound by *Compliance Red Lines for R&D Source Code and Public AI Tools* during WFH; pasting internal source code or customer data into external public AI web pages while off the office network is strictly prohibited. | Triggers endpoint DLP client audit alerts and immediate account suspension. |

---

### V. Violation Handling, Emergency Outages, and Support Contacts

#### 1. Unreachable Status and Misconduct Handling
- If an employee is consecutively unreachable for more than **60 minutes** during core working hours without valid explanation (such as an unreported internet or power outage), the direct manager may immediately classify the day as an unauthorized absence anomaly, report it to HR, and **freeze the employee's WFH eligibility for the next 30 calendar days**.
- Unauthorized remote work without filing, or using virtual software to spoof online status / simulate activity, will result in immediate revocation of annual WFH eligibility and a formal disciplinary notice upon verification.

#### 2. Sudden Home Internet / Power Outage Emergency Workflow
1. **Notify Within 15 Minutes**: Use mobile cellular data to inform your direct manager on Feishu of the sudden outage;
2. **Work Transition (Within 30 Minutes)**: If connectivity or power cannot be restored within 1 hour, the employee must immediately choose one of two options:
   - Bring the laptop to the nearest Zhangjiang Headquarters or Chengdu R&D Center to work on-site;
   - Submit a 0.5-day personal leave or comp time request in Beisen and hand over urgent tasks for the day.

#### 3. Support Contacts
- **WFH Quota & Attendance Anomaly Verification**: HR Attendance Specialist (Feishu Direct: `@HR-Attendance-Leave`)
- **Corporate VPN Drops, MFA Token Reset & Endpoint Faults**: IT Support Service Desk (Feishu Group: `[IT] Office Network & Device Support`, Internal Ext: `8001`)

---

### VI. Out of Scope for This Document

Related HR attendance, network access, and device security specifications are detailed in:
- Flexible arrival window (9:00–10:30), 8-hour on-duty calculation, and punch-correction workflow: see *Feishu Attendance Clock-In and Flexible Working Hours Implementation Rules*.
- Filing and handover procedures in Beisen for annual leave, sick leave, and personal leave: see *Leave Application and Time-Off Management Operating Procedures*.
- Pre-approval for extended work (overtime) and comp time redemption: see *Overtime (Extended Work) Application and Comp Time Reconciliation Rules*.
- Intranet VPN configuration, MFA multi-factor authentication, and dual-site private network access: see *Office Network Access and Dual-Site R&D Private Network Specification*.
- Work laptop full-disk encryption baseline, screen-lock policy, and lost-device handling: see *Employee Office Endpoint Device Management and Security Baseline*.
