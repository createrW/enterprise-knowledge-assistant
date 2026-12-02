> Document ID: ABCHR-1007 (Simulated data, subject to reviewer approval before inclusion)

---
title: Leave Application and Time-Off Management Operating Procedures
category: HR & Administration
audience: All Employees, Department Managers, Human Resources Department
owner: Human Resources Department
version: 1
status: draft
---

This document specifies advance filing deadlines, tiered approval workflows, work handover confirmation mechanisms, and early return (leave cancellation) and leave extension procedures for leave requests initiated by abc co,ltd employees in the Beisen HR system. This document does not cover specific leave entitlements (such as exact days of annual leave, sick leave, or maternity leave), tenure conversion formulas, or wage payment percentages during leave. All 380 active employees (with unified procedures across Shanghai Headquarters and the Chengdu R&D Center), team managers at all levels, and Human Resources attendance administrators must strictly follow these procedures.

---

### I. Leave Filing Portal and Advance Notice Standards

All leave requests must be initiated in the **Beisen HR System** (accessible via PC or the embedded "Beisen Leave & Attendance" app in Feishu Workplace). Once approved, records automatically sync to the Feishu attendance calendar; employees do not need to submit duplicate requests in Feishu.

#### 1. Leave Filing Deadlines and Supporting Document Requirements Table

| Planned Consecutive Leave Duration | Mandatory Advance Submission Deadline | Minimum System Increment | Handover Backup Requirement | Supporting Document Requirements |
| :--- | :--- | :--- | :--- | :--- |
| **$\le 1$ business day** | Submit **by 18:00 at least 1 business day prior** to leave | 0.5 day (half-day) | Recommended to designate a backup (mandatory for critical on-call roles) | Sick leave requires retroactive submission of an official hospital registration/diagnosis certificate. |
| **$2 \sim 3$ business days** | Submit **at least 3 business days prior** to leave | 0.5 day (half-day) | **Mandatory** (must be confirmed online by the backup) | Sick leave, marriage leave, etc., require uploading scanned copies of corresponding supporting documents. |
| **$> 3$ business days (Extended Leave)** | Submit **at least 7 calendar days prior** to leave | 0.5 day (half-day) | **Mandatory** + **Mandatory emergency contact info** | Maternity leave, extended sick leave, etc., require submitting complete original statutory certificates to HR in advance for verification. |

> [!IMPORTANT]
> Regarding specific entitlement days, company-tenure and cumulative work-history conversion standards, medical treatment periods, and paid wage percentages for annual leave, sick leave, maternity leave, paternity leave, marriage leave, bereavement leave, and other statutory leave types, these operating procedures do not prescribe numerical values. Specific standards are subject to the latest official releases from the Human Resources Department. [Pending HR/Legal Confirmation]

---

### II. Leave Approval Workflow SOP

Based on the consecutive leave days and leave type requested, the Beisen system automatically routes the request to the appropriate approval nodes.

```
[Employee Submits Leave Request in Beisen]
            │
            ▼ (If leave > 1 business day)
[Work Handover Backup Confirmation] ──(Clicks "Confirm Handover" in Feishu Card; SLA: 4 business hours)
            │
            ▼
[Direct Manager (Team Lead) Approval] ──(Evaluates project schedule & staffing capacity; SLA: 24 hours)
            │
   ┌────────┴───────────────────────────────┐
   ▼ (Leave ≤ 3 business days & no doc check) ▼ (Leave > 3 business days, or Sick/Statutory Special Leave)
[Approved; Syncs to Feishu Calendar]          [Department Head Countersign] ──> [HR Attendance Specialist Verifies Docs]
                                                                                          │
                                                                                          ▼
                                                                           [Approved; Syncs to Feishu Calendar]
```

#### 1. Approval Node Responsibilities and SLA Table

| Approval Node | Responsible Party | Core Review Responsibilities | Processing SLA | Absence or Timeout Handling |
| :--- | :--- | :--- | :--- | :--- |
| **Node 1: Handover Confirmation** | Designated peer colleague (Backup) | Confirms awareness of the requester's ongoing tasks, code branches, and client contacts, and agrees to cover follow-ups. | **4 business hours** | The request remains paused and cannot advance to manager approval until the backup confirms. |
| **Node 2: Business Initial Review** | Direct Manager (Tech Lead / Team Lead) | Verifies delivery windows, agile sprint schedules, team staffing coverage, and soundness of handover arrangements. | **24 hours** (**2 hours** for urgent requests) | If unapproved after 24 hours, the system sends a Feishu Urgent reminder and copies the Department Head. |
| **Node 3: Department Countersign** | Second-Level Department Head (Director / R&D Lead) | **Trigger**: Single consecutive leave **exceeding 3 business days**.<br>Verifies cross-week work continuity and safeguards for major milestones. | **24 hours** | If the head is traveling, their pre-configured Beisen delegate exercises approval authority. |
| **Node 4: HR Verification** | HR Attendance Specialist | **Trigger**: Leave types requiring statutory/medical certificates (sick leave, maternity leave, marriage leave, etc.).<br>Verifies authenticity and completeness of uploaded documents. | **Within 2 business days** | Missing or illegible certificates are returned to the applicant for supplementation and are not yet archived under that leave type. |

#### 2. Positive vs. Negative Examples
- **Positive Example**: A Settlement Domain engineer needs 4 consecutive business days off for family matters. They submit the request in Beisen 8 days in advance, designate a senior domain engineer as backup (who confirms in Feishu within 1 hour), receive initial approval from the Settlement Domain Tech Lead and countersignature from the R&D Center Head the next day, and then take leave smoothly.
- **Negative Examples**:
  - An employee fails to arrive on Monday morning and sends a private Feishu message to their manager at 11:00 AM saying "Family matter, taking today off" without filing in Beisen. (**Violation**: Unapproved absence constitutes unauthorized absenteeism.)
  - An employee plans to take Friday off (1 day), submits the request only at 22:00 on Thursday night, and turns off their phone early Friday morning to travel before either the backup or manager sees or approves it. (**Violation**: Failing to apply at least 1 business day ahead and departing without approval.)

---

### III. Work Handover and Critical On-Call Shift-Swap Mechanism

Personal leave must not create operational gaps in production operations, project delivery, or customer responsiveness.

- **[Mandatory]** **Clear Handover Checklist**: When filling out handover notes in Beisen, employees must clearly list: **Open Jira Ticket IDs**, **Unmerged GitLab Branch Names**, and **Pending Customer Tickets and POCs**.
- **[Mandatory]** **SRE & Critical On-Call Shift Swaps**: When on-call Platform Team SREs, Security Incident Response Team members, or lead engineers during a production release window request leave, they must first complete a peer "Shift Swap" approval in the team schedule. Direct managers must immediately reject leave requests that lack a completed shift swap.
- **[Mandatory]** **Emergency Contact for Extended Leave**: For leave exceeding 3 business days, an alternate phone number and emergency reachable hours must be entered in Beisen.
- **[Recommended]** Before leave takes effect, set your Feishu auto-reply to "On Leave (Start–End Dates); for urgent matters please contact handover backup `@Name`" and mark your calendar as "Out of Office."

---

### IV. Sudden Emergencies, Early Return (Cancellation), and Leave Extensions

#### 1. Retroactive Filing Channel for Sudden Illness or Emergencies
When sudden acute illness requiring hospitalization, critical family medical emergencies, or force majeure prevents advance filing under normal deadlines:
1. **Same-Day Notification**: By **09:30 AM** on the same day at the latest, notify your direct manager verbally via phone call, voice message, or through an immediate family member on Feishu, stating the reason and estimated leave duration;
2. **Online Retroactive Filing**: Once stabilized or within **2 business days** of returning to work, complete the formal leave application in Beisen; for sick leave, simultaneously upload official emergency/outpatient records and doctor's leave recommendations;
3. **Manager & HR Verification**: Approved retroactively upon verification of authenticity by the direct manager and HR.

#### 2. Early Return (Leave Cancellation) and Leave Extension
- **Leave Cancellation (Early Return)**: If plans change and the employee returns to work early, they must initiate a "Leave Cancellation Request" in Beisen on the day of return; upon manager approval, the system automatically restores unused leave balance and resumes normal clock-in tracking.
- **Leave Extension**: If extending an ongoing leave is genuinely necessary, a new extension request must be submitted in Beisen at least **4 business hours before** the original leave ends (retroactive extensions submitted after the scheduled return time are prohibited).

---

### V. Legal Boundaries and Pending Confirmations

Regarding core statutory leave entitlements and legal determinations under national and local labor regulations—including but not limited to:
- Exact statutory annual leave days, conversion formulas for company tenure and total social service years, and handling of unused annual leave;
- Statutory sick-leave medical period calculations, sick-leave wage payment ratios, and compliant deduction bases;
- Exact entitlements and payroll calculation standards for maternity leave, nursing leave, parental leave, paternity leave, marriage leave, and bereavement leave;
- Salary deduction calculation ratios and statutory compliance bases during personal unpaid leave.

None of the above labor-law or statutory-benefit terms are defined or preset with custom values in these operating procedures. Specific standards are subject to the latest official releases from the Human Resources Department. [Pending HR/Legal Confirmation]

---

### VI. Exception Help and Service Contacts

- **Leave Balance Errors, Document Review, and Policy Inquiries**: HR Leave & Attendance Group (Feishu Direct: `@HR-Attendance-Leave`)
- **Beisen Login Errors, Stuck Approval Workflows, and Feishu Sync Delays**: IT Support Service Desk (Feishu Group: `[IT] Office Systems Support`, Internal Ext: `8001`)

---

### VII. Out of Scope for This Document

Related attendance clock-in, remote work, and overtime compensation specifications are detailed in:
- Daily flexible arrival (9:00–10:30), 8-hour on-duty calculation, and missed-punch correction workflow: see *Feishu Attendance Clock-In and Flexible Working Hours Implementation Rules*.
- Up to 2 days/week remote work application approval and responsiveness standards: see *Hybrid Work and Work-From-Home (WFH) Application Management Rules*.
- Advance overtime approval and comp time utilization/reconciliation rules: see *Overtime (Extended Work) Application and Comp Time Reconciliation Rules*.
- Employee offboarding initiation, work asset transfer, and system account revocation: see *Employee Offboarding Handover and Asset/Access Revocation Procedures*.
