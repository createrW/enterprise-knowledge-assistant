> Document ID: ABCHR-1005 (Simulated data, subject to reviewer approval before inclusion)

---
title: Overtime (Extended Work) Application and Comp Time Reconciliation Rules
category: HR & Administration
audience: All Employees, Department Managers, Human Resources Department, Finance Department
owner: Human Resources Department
version: 1
status: draft
---

This document specifies pre-approval procedures for extended work (overtime) by all abc co,ltd employees, retroactive logging channels for emergency production on-call duty and outage firefighting, and comp time (compensatory time off) reconciliation workflows in the Beisen system. This document does not cover statutory overtime pay calculation formulas under labor law, statutory holiday overtime multipliers, comp time conversion ratios, or legal classifications of working-hour systems. All 380 active employees (with unified procedures across Shanghai Headquarters and the Chengdu R&D Center), managers at all levels, Human Resources, and Finance personnel must strictly comply with these rules.

---

### I. Pre-Approval Mechanism and Qualification Principles for Extended Work

The company discourages inefficient, performative "presenteeism overtime." All routine extended work operates under a **"Pre-Approval + Deliverable Verification"** system; staying in the office outside working hours without prior manager approval does not qualify for overtime logging.

```
[Employee Initiates Pre-Approval] ──(Feishu Approval Center > Extended Work Request)──> [Lists Linked Jira ID & Expected Deliverable]
        │
        ├── Weekday Overtime: Submit by 18:00 same day ──> [Direct Manager Approves (Within 4 business hours)]
        │
        └── Weekend / Non-Working Day: Submit by 18:00 1 business day prior ──> [Direct Manager Initial Review + Dept Head Countersign]
                                                                                            │
                                                                                            ▼
                                                                    [Actual Hours Matched with Punch/Logs ➔ Synced to Beisen]
```

#### 1. Advance Filing Deadlines and Approval Chains

| Extended Work Type | Mandatory Advance Submission Deadline | Approval Workflow Chain | Mandatory Verification Evidence |
| :--- | :--- | :--- | :--- |
| **Weekday Extended Work** | Submit **by 18:00 on the same day** | Employee Request ➔ Direct Manager Approval (SLA: 4 business hours) | Actual Feishu clock-in/clock-out logs (or remote VPN/GitLab activity trail) + Jira/deliverable description |
| **Non-Working Day (Weekends, etc.)** | Submit **by 18:00 at least 1 business day prior** | Employee Request ➔ Direct Manager Initial Review ➔ Second-Level Department Head Countersign | Feishu on-site punch records (or compliant remote logs) + task delivery output |

#### 2. Positive vs. Negative Examples for Valid Recognition
- **Positive Example**: Due to a quarterly on-premises release upgrade for Manufacturing Customer A, Platform Team and Settlement Domain engineers must perform a downtime cutover on Saturday. By 15:00 on Friday, the team lead submits the group overtime approval in Feishu linked to the release approval ID; engineers punch in on-site on Saturday, retain upgrade verification logs, and submit for post-event system matching.
- **Negative Examples**:
  - An employee clocks in at 10:25 AM, meaning under flexible hours their normal 8-hour shift ends at 19:55 PM; however, after having dinner at 18:30, they stay at their desk until 20:30 and submit a standalone overtime request. (**Not Recognized**: Completing the normal 8-hour on-duty span within one's flexible arrival window does not constitute extended work.)
  - Without submitting any pre-approval in Feishu, an employee stays in the office until 22:00 every day for a week studying personal materials, then asks their manager at month-end to retroactively sign off overtime. (**Not Recognized**: No pre-approval and no clear business delivery output.)

---

### II. Retroactive Logging Channel for Emergency Production On-Call and Outage Firefighting

For unforeseen emergencies such as urgent production outage recovery or security incident response, a **"Mitigate First, Log Retroactively Later"** channel applies.

```
[Production P0/P1 Outage / Security Emergency Occurs]
                │
                ▼ (On-call staff immediately engage in mitigation; no pre-approval ticket needed)
[Outage Resolved & Emergency State Closed]
                │
                ▼ (Within 2 business days after resolution)
[Employee Submits "Emergency Production Rescue Retroactive Request" in Feishu] ──> Attaches incident chat link or Jira Incident ID
                │
                ▼ (Within 2 business days)
[On-Call Incident Commander (IC) / Tech Lead Corroborates ➔ Direct Manager Approves ➔ Synced to Beisen]
```

#### Mandatory Rules for Emergency Retroactive Logging
- **Eligible Scope**: Limited strictly to Platform Team SRE On-Call emergency response, Security & Compliance 24/7 Incident Response Team emergency handling, and domain R&D engineers urgently paged to execute hotfixes or assist troubleshooting during P0/P1 production incidents.
- **Retroactive Deadline**: The retroactive request must be submitted in Feishu **within 2 business days** after the emergency task concludes; the channel closes once overdue.
- **Mandatory Evidence**: The form must include the Feishu incident war-room group name, Jira `Incident` ticket ID, and production recovery timestamp logs, verified and corroborated by the Platform Team On-Call IC or Security Incident Response Lead.

---

### III. Comp Time Balance Sync and Reconciliation Workflow in Beisen

Extended work records that are approved in Feishu and pass clock-in/deliverable verification are synced to the **Beisen HR System** after monthly attendance closing.

#### 1. Comp Time Reconciliation Steps
1. **Ledger Posting**: Within **3 business days** after the monthly attendance cycle closes, HR completes cross-verification of approved tickets and punch/activity logs and updates employee comp time balances in Beisen.
2. **Requesting Comp Time Off**: Employees initiate a time-off request in Beisen (or the embedded "Beisen Leave & Attendance" app in Feishu Workplace), selecting leave type **"Comp Time"**, with a minimum increment of **0.5 day (half-day)**.
3. **Approval Routing**: Follows tiered approvals under *Leave Application and Time-Off Management Operating Procedures*:
   - Consecutive comp time $\le 3$ business days: Direct manager approval;
   - Consecutive comp time $> 3$ business days: Direct manager initial review + second-level department head countersign;
   - Submit at least 1 business day in advance and designate a work handover backup.
4. **Automated FIFO Deduction**: Beisen automatically deducts the earliest-accrued comp time records first following a **"First-In, First-Out (FIFO)"** principle.

#### 2. Comp Time Usage and Management Reminders
- **[Mandatory]** When employees accumulate substantial comp time due to intensive deliveries or emergency firefighting, direct managers should proactively coordinate backup coverage so employees can schedule time off promptly.
- **[Recommended]** At the end of each quarter, Beisen automatically sends reminders of pending comp time balances to employees and direct managers; employees are encouraged to schedule comp time during off-peak business periods (e.g., non-release days, outside month-end settlement peaks).
- **Comp Time Expiration and Conversion Clarification**: Specific expiration cutoffs for comp time records, handling of expired unused balances, and whether balances may be converted or carried over are subject to the latest official releases from the Human Resources Department. [Pending HR/Legal Confirmation]

---

### IV. Overtime Pay and Statutory Calculation Boundary Clarification

For the following core calculation standards and legal classifications governed by national labor laws and compensation/benefit policies, these rules do not establish any custom numerical values, multipliers, or clauses:
1. Final legal determination of the statutory working-hour system applicable to the company (standard working hours, comprehensive working hours, or flexible/non-fixed working hours);
2. **Comp time conversion ratios** and **overtime wage multipliers** corresponding respectively to weekday extended work, rest-day overtime, and statutory holiday overtime;
3. Calculation base standards for overtime wages, payroll tax withholding methods, and priority rules between overtime pay and comp time.

For all matters listed above, specific standards are subject to the latest official releases from the Human Resources Department and Finance Department. [Pending HR/Legal Confirmation]

---

### V. Exception Handling and Support Contacts

- **Overtime Verification Failure Due to Attendance Punch Anomaly**: Contact the HR Attendance Specialist with work output evidence within 2 business days (Feishu Direct: `@HR-Attendance-Leave`).
- **Beisen Comp Time Balance Display Delay or Deduction Error**: Contact HR Leave & Attendance Group; if caused by a system sync fault, escalate to IT Support Service Desk (Feishu: `@IT-ServiceDesk`).
- **Emergency Production Incident Corroboration**: Contact the On-Call SRE Team Lead (Feishu: `@OnCall-SRE`).
- **Payroll Cycle Inquiries**: Contact Finance Payroll Coordinator (Feishu: `@Finance-Payroll`).

---

### VI. Out of Scope for This Document

Related attendance management, leave filing, and incident response specifications are detailed in:
- Flexible arrival window (9:00–10:30), 8-hour on-duty requirement, and punch-correction workflow: see *Feishu Attendance Clock-In and Flexible Working Hours Implementation Rules*.
- Routine leave filing in Beisen, handover backup mechanism, and statutory leave boundaries: see *Leave Application and Time-Off Management Operating Procedures*.
- Up to 2 days/week remote work filing and online responsiveness requirements: see *Hybrid Work and Work-From-Home (WFH) Application Management Rules*.
- Rapid response SLAs, mitigation command, and blameless postmortems for production outages: see *Production Incident On-Call, Response, and Postmortem Management Specification*.
