> Document ID: ABCHR-1008 (Simulated data, subject to reviewer approval before inclusion)

---
title: Feishu Attendance Clock-In and Flexible Working Hours Implementation Rules
category: HR & Administration
audience: All Employees, Department Managers, Human Resources Department
owner: Human Resources Department
version: 1
status: draft
---

This document specifies daily working hours, the 9:00–10:30 flexible arrival window and on-duty duration calculation standards, Feishu "Desk Wi-Fi + GPS" dual-verification clock-in operations, and missed-punch and exception correction approval workflows for all abc co,ltd employees. This document does not cover legal classifications of statutory working-hour systems under labor law, specific payroll deduction formulas for tardiness or absenteeism, or statutory annual leave day conversions. All 380 active employees (across both Shanghai Headquarters and the Chengdu R&D Center), managers at all levels, and Human Resources attendance administrators must strictly adhere to these rules.

---

### I. Working Schedule and Flexible Hours Calculation Standards

The company implements a working-hours management model combining a flexible schedule with standard core hours. Provided business collaboration and required on-duty duration are met, employees have the flexibility to adjust their arrival and departure times independently.

```
[Flexible Arrival Window: 9:00 - 10:30]
     │
     ├── Arrive at 09:00 ──(+ 1.5h Lunch Break + 8h Full On-Duty)──> Permitted Departure at 18:30
     ├── Arrive at 09:30 ──(+ 1.5h Lunch Break + 8h Full On-Duty)──> Permitted Departure at 19:00
     ├── Arrive at 10:00 ──(+ 1.5h Lunch Break + 8h Full On-Duty)──> Permitted Departure at 19:30
     └── Arrive at 10:30 ──(+ 1.5h Lunch Break + 8h Full On-Duty)──> Permitted Departure at 20:00
```

#### 1. Schedule Baseline and On-Duty Duration Calculation Table

| Time Item | Prescribed Window / Duration | Attendance & Calculation Standard |
| :--- | :--- | :--- |
| **Standard Reference Schedule** | **9:30–18:30** | General company alignment hours; baseline window for cross-domain agile ceremonies and business meetings. |
| **Lunch & Meal Break** | **12:00–13:30 (1.5 hours)** | Automatically deducted by the system; **not counted toward effective daily working hours**. |
| **Flexible Arrival Window** | **9:00–10:30** | Clocking in at any time within this window counts as normal attendance. |
| **Minimum Daily On-Duty Hours** | **Full 8 hours (480 minutes)** | **Hard baseline**: Clock-out time − Clock-in time − 1.5 hours lunch break $\ge 8$ hours. |
| **Arrival After 10:30** | 10:31 and later | Recorded by the system as a "Late Arrival Exception," requiring a punch-correction or leave approval request. |
| **Less Than 8 Hours On-Duty** | Net on-duty after lunch deduction $< 8$ hours | Recorded by the system as an "Insufficient Hours Exception," requiring a supplemental leave request. |

#### 2. Positive vs. Negative Examples
- **Positive Examples**:
  - R&D Engineer Li clocks in at 9:10 AM, takes lunch from 12:00–13:30, and clocks out at 18:45 PM. Total span is 9 hours 35 minutes; minus the 1.5-hour lunch break, net on-duty time is 8 hours 5 minutes, meeting the 8-hour requirement. Attendance is normal.
  - QA Engineer Wang clocks in at 10:20 AM and clocks out at 19:55 PM. Total span is 9 hours 35 minutes; minus the 1.5-hour lunch break, net on-duty time is 8 hours 5 minutes. Attendance is normal.
- **Negative Examples**:
  - An employee arrives at 9:00 AM and clocks out at 17:30 PM. Total span is 8.5 hours; minus the 1.5-hour lunch break, net on-duty time is only 7 hours. The system automatically flags a "Severe Insufficient Hours Exception."
  - An employee arrives at 10:45 AM. Even though they work overtime until 21:00 PM, arriving outside the 9:00–10:30 flexible window still triggers a "Late Arrival Exception," requiring a ticket explaining the reason to their direct manager.

---

### II. Feishu Attendance "Desk Wi-Fi + GPS" Dual-Verification Clock-In Mechanism

To ensure the authenticity and accuracy of attendance records, Shanghai Headquarters (Zhangjiang Office) and the Chengdu R&D Center enforce unified Feishu attendance rules utilizing **dual cross-verification of geofencing and desk network connectivity**.

```
[Employee Clocks In via Feishu Mobile App]
        │
        ├──> [Check 1: GPS Geofence] ──> Coordinates within 200 meters of office physical perimeter
        │
        ├──> [Check 2: Desk Wi-Fi]    ──> Phone connected to designated corporate Wi-Fi BSSID / intranet
        │
        ▼ (Both satisfied simultaneously)
[Clock-In Recorded Successfully (Identical Rules in Shanghai & Chengdu)]
```

#### 1. Dual-Verification Technical Parameters and Operational Requirements
- **Clock-In Medium**: The Attendance module inside the "Feishu App" installed on the employee's personal mobile phone.
- **Frequency Requirement**: **2 punches** required per business day (Clock-In + Clock-Out).
- **GPS Geofence Baseline**:
  - Shanghai Headquarters: Zhangjiang High-Tech Office Park, effective GPS radius **200 meters**;
  - Chengdu R&D Center: Tianfu Software Park Office Area, High-Tech Zone, effective GPS radius **200 meters**.
- **Wi-Fi Verification Baseline**: Must connect to the corporate office-dedicated SSID configured by the IT Support Department (not the Guest Wi-Fi). The Feishu backend matches the connected AP's BSSID MAC address in real time.

#### 2. Code of Conduct and Prohibitions
- **[Mandatory]** Using virtual GPS spoofing software, location-tampering plugins, jailbroken app-cloning tools, or proxy clock-in tools is strictly prohibited. Once the backend detects an "emulator environment" or "location jump," the system automatically blocks the punch record and refers the case to HR and Security & Compliance for formal investigation.
- **[Recommended]** Upon arriving at your desk and before leaving, verify that your phone has successfully connected to the corporate intranet Wi-Fi before opening Feishu to clock in/out, preventing location-drift exceptions caused by network switching.

---

### III. Attendance Exceptions and Punch-Correction Application SOP

When a punch is missing or abnormal due to off-site business duties, momentary network drops, device malfunctions, or personal oversight, employees must submit a punch-correction request through the standard workflow.

```
[Attendance Exception / Missed Punch Occurs]
            │
            ▼ (Within 2 business days of the exception)
[Employee Submits "Exception Punch-Correction Request" in Feishu] ──> Specifies missed timestamp and true reason
            │
            ▼ (Within 24 hours)
[Direct Manager (Team Lead) Approves] ──> Verifies work deliverables or on-site presence
            │
            ▼ (System Auto-Calibration)
[Feishu Attendance Status Automatically Updates to "Normal"]
```

#### 1. Punch-Correction Workflow Elements and SLAs

| Workflow Node | Responsible Party | Operational Requirements & SLA | Consequences of Overdue / Exception |
| :--- | :--- | :--- | :--- |
| **Submit Request** | Employee | Submit in Feishu "Workplace - Attendance - Correction Request" with a work-related explanation.<br>**SLA: Within 2 business days after the exception.** | After 2 business days, the system channel closes automatically; monthly attendance locks and marks it as an attendance anomaly. |
| **Manager Review** | Direct Manager | Verify the employee's actual on-duty work output or off-site assignment on that day and approve in Feishu Approval Center.<br>**SLA: Within 24 hours of receipt.** | Overdue manager reviews trigger automated system escalation reminders. |
| **Data Calibration** | Feishu System / HR | Once approved by the manager, the attendance report updates in real time and clears the anomaly flag. | Archived uniformly to the Beisen HR system prior to monthly attendance closing. |

#### 2. Mandatory Limits on Punch-Correction Frequency and Quota
- **Monthly Limit**: Each employee is permitted a **maximum of 3 punch-correction requests** per calendar month (covering both missed punches and network anomalies).
- **Over-Quota Control**: Starting from the 4th cumulative correction in a calendar month, the Feishu approval flow automatically routes additionally to the **Department Head (Second-Level Director)** for approval; requests lacking solid objective evidence (such as an IT network outage ticket) beyond the quota will be denied.

---

### IV. HR Compliance and Legal Boundary Clarification

Legal classifications of working-hour systems referenced in these rules (such as standard working hours vs. comprehensive working hours), legal definitions of tardiness and absenteeism along with corresponding wage deduction formulas, and overtime pay multipliers for statutory holidays and rest days fall outside the direct scope of these operational procedures. Specific standards are subject to the latest official releases from the Human Resources Department. [Pending HR/Legal Confirmation]

---

### V. Exception Support and Service Contacts

- **Attendance Rules and Scheduling Exception Inquiries**: Human Resources Attendance Specialist (Feishu Direct: `@HR-Attendance-Leave`)
- **Desk Wi-Fi Access and Clock-In Hardware Troubleshooting**: IT Support Service Desk (Feishu Group: `[IT] Office Network & Device Support`, Internal Ext: `8001`)
- **Off-Site Duty Filing and Cross-Regional Business Travel Clock-In Adjustments**: Sales & Customer Success Department / respective domain administrative coordinators.

---

### VI. Out of Scope for This Document

Related remote work, leave, and overtime compensation rules are detailed in:
- Up to 2 days/week remote work quota and approval workflow: see *Hybrid Work and Work-From-Home (WFH) Application Management Rules*.
- Beisen leave filing, approval routing, and backup handover mechanism: see *Leave Application and Time-Off Management Operating Procedures*.
- Pre-approval for overtime, comp time redemption deadlines, and production firefighting retroactive logs: see *Overtime (Extended Work) Application and Comp Time Reconciliation Rules*.
- Office intranet Wi-Fi and VPN access security baselines: see *Office Network Access and Dual-Site R&D Private Network Specification*.
