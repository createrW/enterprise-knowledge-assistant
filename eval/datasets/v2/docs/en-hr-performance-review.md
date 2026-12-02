> Document ID: ABCHR-1003 (Simulated data, subject to reviewer approval before inclusion)

---
title: Employee Performance Evaluation (OKRs/KPIs) Workflow and Feedback Mechanism
category: HR & Administration
audience: All Employees, Managers at All Levels, Human Resources Department
owner: Human Resources Department
version: 1
status: draft
---

This document specifies quarterly and annual performance goal setting, employee self-evaluation, manager initial review, cross-domain calibration, documented 1-on-1 performance feedback meetings, and evaluation appeal and intake procedures executed in the Beisen HR system for all abc co,ltd employees. This document does not cover specific bonus multipliers corresponding to performance ratings, salary adjustment ranges, or labor-law termination provisions for incompetence. All 380 active employees (with unified mechanisms across Shanghai Headquarters and the Chengdu R&D Center), managers at all levels, and the Human Resources Department (14 employees) must strictly execute this specification.

---

### I. Role-Adapted Evaluation Models and Beisen Goal-Setting Guide

The company adopts a combined "OKR + KPI" evaluation framework tailored to role characteristics, with the entire goal-setting and scoring lifecycle recorded online in the **Beisen HR System**.

#### 1. Department-Specific Evaluation Framework Alignment Table

| Applicable Departments | Evaluation Framework Model | Primary Assessment Focus Areas | Evaluation Cycle |
| :--- | :--- | :--- | :--- |
| **R&D Center (164), Product Dept (19), Security & Compliance (9), IT Support (11)** | **OKR + Engineering/Ops Baseline** | Attainment of Objectives (O) and Key Results (KRs), code quality / production stability (SLAs), dual-site collaboration efficiency, and compliance with red-line policies. | Quarterly review + Annual comprehensive rating |
| **Sales & Customer Success (151)** | **KPI Quantitative Metrics-Led** | Signed contract value across ~240 manufacturing clients, collection attainment rate, Net Dollar Retention (NDR), and customer ticket response SLAs. | Quarterly review + Annual comprehensive rating |
| **Human Resources (14), Finance (12)** | **OKR + Process Delivery SLA** | Recruiting and onboarding/offboarding turnaround SLAs, zero-error tax/financial compliance rate, and policy adoption. | Quarterly review + Annual comprehensive rating |

#### 2. Goal Setting Deadlines and Positive/Negative Examples
- **Task Push & Lock**: On the first business day of each quarter, Beisen automatically issues goal-setting tasks ➔ Employees must submit 3–5 core quarterly goals **within 5 business days** ➔ Direct managers must hold an alignment conversation and click Lock **within 3 business days**.
- **Mid-Quarter Adjustment Window**: If company strategy shifts or major client delivery changes invalidate original goals, the employee must request—and the direct manager must approve online—modifications prior to the **60th calendar day** of that quarter. **Last-minute tampering with goals right before quarter-end evaluations begin is strictly prohibited.**
- **Positive vs. Negative Examples**:
  - **Positive Example (SMART-compliant)**: `O1: Ensure high-availability delivery for the dual-site supply chain Settlement Domain. KR1: Complete async refactoring of reconciliation batch jobs, reducing P99 latency of core APIs from 450ms to ≤ 180ms; KR2: 0 escaped Blocker production defects this quarter.`
  - **Negative Example (Performative & Unmeasurable)**: `Goal 1: Diligently complete daily coding tasks, cooperate with product managers on development, and improve code quality.`

---

### II. Self-Evaluation, Initial Review, and Cross-Domain Calibration SOP

Quarter-end performance evaluations strictly follow the four-step workflow **"Self-Evaluation ➔ Initial Review ➔ Cross-Domain Calibration ➔ Feedback Meeting"** to prevent unilateral manager bias or inconsistent grading bars.

```
[Last Business Day of Quarter] Beisen pushes performance evaluation tasks
         │
         ▼ (Within 3 business days)
[1. Employee Self-Evaluation] ──> Objective evidence-based self-review citing quantified deliverables, Jira outputs & peer feedback
         │
         ▼ (Within 5 business days)
[2. Direct Manager Initial Review] ──> Verifies self-review facts; assigns proposed rating & commentary based on ongoing observation
         │
         ▼ (Within 5 business days)
[3. Department / Cross-Domain Calibration] ──> Second-Level Head + Domain Tech Leads + HRBP align grading standards
         │
         ▼ (After HR approval)
[4. 1-on-1 Performance Feedback & System Sign-Off (Within 7 business days)] ──> In-person/video feedback ➔ Documented & archived in Beisen
```

#### 1. Performance Rating Tier Definition Table

| Rating Code | Rating Label | Core Behavioral & Outcome Characteristics | Calibration Evidence Requirement |
| :--- | :--- | :--- | :--- |
| **S** | **Outstanding** | Far exceeds role expectations; achieved company-wide recognized breakthrough impact in core technical innovation, million-yuan benchmark client delivery, or major cost reduction/efficiency gains. | Direct manager must present hard metrics, client commendations, or core architecture ADRs in writing at the Calibration meeting for group consensus. |
| **A** | **Exceeds** | Consistently exceeds role expectations; delivers complex project goals ahead of schedule with high quality, and serves as a clear role model in cross-site collaboration, code reviews, or mentoring new hires. | Must provide clear, quantifiable comparisons of above-expectation KR outcomes. |
| **B** | **Meets** | Conscientiously fulfills job responsibilities, completes the vast majority of assigned OKR/KPI tasks on quality and schedule, with zero severe security or quality red-line incidents. | Baseline rating for solid core contributors; standard evidence verification suffices. |
| **C** | **Needs Improvement** | Key goals unmet; delivery velocity or code quality (e.g., repeated QA rejections, causing P1 production incidents) is noticeably below peer average. | **[Mandatory Evidence]**: Must provide at least 2 documented prior written coaching reminders or specific defect/negligence logs—surprise low ratings are prohibited. |
| **D** | **Unsatisfactory** | Gross negligence, inability to perform core role duties, or severe violations such as breaching corporate data security red lines or major attendance misconduct. | Must be jointly verified by HRBP, Department Head, and senior leadership with conclusive evidence of violation/negligence. |

#### 2. Mandatory Cross-Domain Calibration Discipline
- **[Mandatory]** **Dual-Site Bar Alignment**: Both R&D Center sites (Shanghai business domains vs. Chengdu Data/QA teams) must hold a joint calibration session via Feishu video attended by the R&D Center Head, all Domain Tech Leads, and HRBP. Siloed grading disparities (e.g., "Team A gives everyone A/S while Team B grades overly harshly") are strictly prohibited.
- **[Mandatory]** **Red-Line Automatic Rating Cap**: Any employee found responsible by Security & Compliance for a Level-2 or higher security red-line violation during the quarter (such as pasting source code into public AI tools or illegally backflowing production data) shall receive a performance rating **capped no higher than C** for that cycle.

---

### III. Mandatory Content and System Documentation for 1-on-1 Performance Feedback Meetings

- **[Mandatory]** **Feedback Before Rating Release**: Once finalized at the calibration meeting, all performance ratings remain locked in "Pending Feedback Release" status. Direct managers must complete an individual 1-on-1 in-person or video meeting of at least **30 minutes** with each direct report **within 7 business days**. **Clicking "Release Score" in Beisen to send cold ratings without any prior verbal conversation is strictly prohibited.**

#### Standard 4-Step Agenda for 1-on-1 Performance Feedback Meetings

| Meeting Segment | Recommended Time Allocation | Mandatory Discussion Topics |
| :--- | :--- | :--- |
| **1. Achievement Recognition & Fact Review** | 10 minutes | Manager opens by recognizing the employee's specific quarterly business highlights and positive contributions, anchored in concrete Jira tasks or peer commendations. |
| **2. Gap Analysis & Rating Explanation** | 10 minutes | Grounded in peer-calibrated standards, candidly explain areas for improvement (focusing on work behaviors/outcomes, not personality) and the objective basis behind the rating. |
| **3. Next-Quarter Development Plan (IDP)** | 5 minutes | Jointly define next quarter's skill growth focus or business ownership plan (e.g., mentoring on a cross-domain project or leading an ADR). |
| **4. Two-Way Listening & Feedback Intake** | 5 minutes | Reserve dedicated time for the employee to speak openly; record genuine suggestions on team processes, toolchains (e.g., CI/CD, test gates), or management style. |

- **System Summary & Employee Acknowledgment**: Within **2 business days** after the meeting, the manager must enter a concise "Meeting Conclusion & Improvement Plan Summary" in Beisen and unlock the rating for the employee to click "Confirm Read."

---

### IV. Performance Rating Appeal Channel and HR Intake Mechanism

If an employee believes their final rating severely contradicts objective delivery facts, did not receive a 1-on-1 feedback meeting, or suffered clear personal bias from their manager, they have the right to file a formal appeal.

```
[Official Rating Released in Beisen] ──(Within 5 business days)──> [Employee Submits Written Appeal (Feishu/HR Appeal Email + Objective Evidence)]
                                                                               │
                                                                               ▼ (Within 2 business days)
[HR Performance & Employee Relations Group Opens Formal Case] ──> Pulls raw delivery & calibration records
                                                                               │
                                                                               ▼ (Within 7 business days)
[HRBP + Skip-Level Manager + Independent 3rd-Party Rep Conduct Independent Review Interviews] ──> Issues Written Appeal Ruling
```

#### Appeal Rules and Anti-Retaliation Protection
1. **Appeal Deadline & Evidence Requirements**: Must be submitted **within 5 business days** of official rating release (late submissions are deemed acceptance of the evaluation). The appeal must cite concrete objective evidence (such as merged GitLab MR lists, on-time Jira delivery records, written Customer Success commendations, or mid-quarter check-in logs).
2. **HR Intake SLA**: Human Resources confirms case intake **within 2 business days** and issues a final review ruling **within 7 business days** (upholding the original rating or returning it to the department for reassessment and adjustment).
3. **[Mandatory]** **Zero Tolerance for Retaliation**: Both during the appeal investigation and after closure, direct managers are strictly prohibited from retaliating against the appellant through any overt or covert means (such as arbitrarily denying valid WFH requests or maliciously assigning dead-end busywork). Any manager found by HR to have engaged in retaliation will be held directly accountable for managerial misconduct.

---

### V. Compensation, Bonuses, and Labor Law Boundary Clarification

For the following core matters involving employee financial distribution and statutory labor rights, this workflow specification sets no custom figures or legal determinations:
1. **Year-end bonus multipliers, monthly/quarterly performance pay payout ratios, and annual salary adjustment standards** tied to each performance rating tier;
2. **Legal prerequisites for a Performance Improvement Plan (PIP)** triggered by consecutive low ratings (such as C/D), statutory procedures for role reassignment due to incompetence, termination of employment, and economic compensation formulas.

For all compensation policies and labor-law applicability clauses listed above, specific standards are subject to the latest official releases from Human Resources, Finance, and external legal counsel. [Pending HR/Legal Confirmation]

---

### VI. Exception Handling and Consultation Contacts

- **Beisen Appraisal Form Permission Mismatches, Delegate Setup, or Stuck Scoring Nodes**: Contact HR Performance Operations Group (Feishu Direct: `@HR-Performance-Development`).
- **Formal Performance Rating Appeal Intake and Review Status Inquiries**: Contact `@HR-Employee-Relations` on Feishu, or submit materials via the company's dedicated internal HR appeal channel.

---

### VII. Out of Scope for This Document

Related team collaboration, onboarding/offboarding evaluations, and data security discipline are detailed in:
- New-hire Week-1 guidance, Buddy mechanism, and probation legal boundaries: see *Employee Onboarding Guide and Dual-Site Integration Playbook*.
- Offboarding work handover, asset return, and automated 18:00 access revocation: see *Employee Offboarding Handover and Asset/Access Revocation Procedures*.
- Daily Feishu collaboration and Jira Epic/Story/Task effort breakdown standards: see *Feishu and Jira Agile Project Collaboration Guide*.
- Shanghai–Chengdu dual-site team boundaries and efficient remote collaboration rules: see *Shanghai–Chengdu Dual-Site Cross-Regional R&D Collaboration Agreement*.
- Disciplinary determinations and handling workflows for triggering security or data red lines: see *Compliance Red Lines for R&D Source Code and Public AI Tools* and *Trade Secret Protection and Confidentiality Code of Conduct*.
