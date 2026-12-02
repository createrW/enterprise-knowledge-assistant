> Document ID: ABCHR-1004 (Simulated data, subject to reviewer approval before inclusion)

---
title: Business Travel Application and Corporate Expense Reimbursement Procedures
category: HR & Administration
audience: All Employees, Finance Department, Department Managers
owner: Finance Department
version: 1
status: draft
---

This document specifies pre-travel approval workflows, transportation and lodging budget caps, invoice compliance and authenticity verification requirements, and reimbursement review and payout schedules for domestic business travel (including Shanghai–Chengdu dual-site travel and on-site delivery at ~240 manufacturing client sites) and international business travel by all abc co,ltd employees. This document does not cover fixed-asset procurement, large-value corporate commercial contract payments, or personal commercial accident insurance claim details during business travel. All 380 employees, frequent travelers in Sales & Customer Success, department managers, and Finance Department (12 employees) audit specialists must strictly adhere to these procedures.

---

### I. Pre-Travel Approval and Dual-Site Commute Mechanism

Corporate travel expense management follows the principle of **"Pre-Approval, Budget Control, Post-Verification."** Travel expenses incurred from booking tickets privately without prior approval in the Feishu approval workflow will, in principle, not be reimbursed.

```
[Employee Submits Feishu "Business Travel Request"] ──> Specifies purpose, linked client/Jira, destination city, days & budget
               │
               ▼ (Within 4 business hours)
[Direct Manager Approves] ──> Verifies business necessity and work schedule
               │
   ┌───────────┴────────────────────────────────┐
   ▼ (Domestic routine travel ≤ 7 days)          ▼ (Overseas Japan/Korea travel OR consecutive travel > 7 days)
[Approved ➔ Activates Direct-Bill Booking + Syncs Attendance]  [Dept Head + Finance Budget Countersign (Within 24h)]
```

#### 1. Advance Filing Deadlines and Dual-Site Coordination Rules
- **Routine Domestic Travel**: Submit the request in Feishu "Approval Center" at least **2 business days** in advance to lock in lower-fare flights or train tickets early.
- **Shanghai–Chengdu Dual-Site Travel**: When Shanghai or Chengdu R&D staff need to travel between sites for major technical integration, annual retrospectives, or critical project sprints, approval is granted only after the corresponding Domain Tech Lead confirms that "in-person collaboration is strictly necessary and cannot be replaced by Feishu online meetings." A single dual-site trip is, in principle, capped at **5 business days or fewer**.
- **Emergency Outage Retroactive Filing**: When flying urgently on the same day to address a sudden production-halting P0 outage at a manufacturing client site, employees may book tickets and depart first, but must submit a retroactive travel request in Feishu attached with the client incident ticket ID **by 22:00 on the day of arrival**.
- **Automatic Attendance Sync**: Once a travel request is approved, the attendance system automatically overrides clock-in rules for the travel dates, waiving `ABC-Mobile` desk Wi-Fi verification.

---

### II. Transportation, Lodging Standards, and Receipt Retention

#### 1. Mandatory Caps for Travel Transportation and Lodging Expenses

| Expense Category | City Tier / Trip Condition | Booking & Reimbursement Cap | Special Exception Approval Notes |
| :--- | :--- | :--- | :--- |
| **Airfare** | All domestic routes (including Shanghai–Chengdu & short-haul Japan/Korea) | **Economy Class** only (prioritize flights booked $\ge 3$ days ahead at $\le 40\%$ discount / 60% of full fare or lower) | First Class / Business Class strictly prohibited. If overnight emergency rescue leaves no economy seats, Department Head special approval is required for full-fare economy or upgrade differential. |
| **High-Speed Rail / Bullet Train** | Domestic railway routes | **Second Class Seat** only (including D-train Second Class) | If one-way rail travel exceeds **5 hours** and no suitable direct flight exists that day, First Class Seat may be requested separately. |
| **Lodging Cap**<br>(RMB/person·night, tax-inclusive) | • **Tier-1 Cities**: Shanghai, Beijing, Shenzhen, Guangzhou<br>• **New Tier-1 & Provincial Capitals**: Chengdu, Hangzhou, Suzhou, Nanjing, etc.<br>• **Other Cities**: Tier-3/4 cities and counties housing manufacturing parks | • Tier-1 Cities: **$\le 550$ RMB/night**<br>• New Tier-1 / Capitals: **$\le 420$ RMB/night**<br>• Other Prefecture Cities / Counties: **$\le 320$ RMB/night** | During major trade expos or peak statutory seasons when nearby corporate-rate hotels surge, overages within $20\%$ require pre-travel Feishu approval by the Department Director; **unapproved overages are borne personally**. |
| **Local Ground Transit** | Between airport/train station, client factories, and hotel at destination | Prioritize corporate ride-hailing aggregator (corporate monthly billing, no out-of-pocket) or subway/bus | **Cross-city ride-sharing (carpool), private car rentals (without corporate B2B approval), and luxury chauffeured cars are strictly non-reimbursable.** |
| **Overseas (Japan / Korea)** | On-site delivery support for Japanese/Korean manufacturing clients | Economy class airfare; lodging and meal caps must be submitted via a "Cross-Border Travel Budget Form" in Feishu by city for Finance approval. | Foreign card purchases must retain complete merchant receipts and exchange-rate settlement screenshots for the transaction date. |

#### 2. Booking Channels and Direct-Bill Discipline
- **[Mandatory]** **Direct-Bill Corporate Travel Platform**: Airfare, train tickets, and corporate-rate hotels must be booked preferentially through the embedded "Corporate Travel Platform" in Feishu using "Corporate Monthly Settlement" to minimize personal out-of-pocket advances and paper receipt handling.
- **[Mandatory]** **No Arbitrage or Points-Chasing**: Bypassing corporate-rate channels to book overpriced external listings simply to earn personal OTA points or airline miles is strictly prohibited.

---

### III. Invoice Headers, Compliance Verification, and Finance Rejection Red Lines

The Finance Department audits every reimbursement claim strictly in accordance with national tax compliance laws. All submitted invoices must be authentic, lawful, and valid; **fabricating, altering, or proxy-issuing invoices is strictly prohibited**.

#### 1. Invoice Issuance Standards and Document Retention Requirements
- **Company Header & Tax ID**: Must strictly use the company's legally registered full Chinese corporate name (copy in real time from Feishu "Finance Wiki - Invoicing Info Card"; **typing from memory or omitting/misspelling the Tax ID is strictly prohibited**).
- **Original Electronic Invoices**: When receiving fully digitalized e-invoices or VAT electronic general invoices, **the original PDF or OFD file must be uploaded to the reimbursement system** for automated tax deduplication and authenticity verification; uploading only mobile screenshots or blurry photos is strictly prohibited.
- **Rail & Air Travel Vouchers**:
  - Airfare requires a complete *Itinerary/Receipt for Air Transportation E-Ticket* or digitalized air e-ticket (self-made payment screenshots from third-party travel apps are unacceptable);
  - Rail travel requires a railway e-ticket or official paper reimbursement voucher.

#### 2. Common Finance Rejection Errors (Positive vs. Negative Examples)

| Audit Dimension | Compliant Positive Example (Fast Approval) | Frequent Rejection Example (Immediate Rejection / Denial) |
| :--- | :--- | :--- |
| **Invoice Header & Line Items** | Header and Tax ID match corporate invoicing info 100%; lodging invoice item reads `*Lodging Services*Room Fee`; meal invoice reads `*Catering Services*Meals`. | Issued to "Personal" or abbreviated company name; or lodging receipt bundles personal laundry, SPA, or tobacco/alcohol gifts disguised as "Office Supplies." |
| **Date & Location Logic** | Business trip to a Suzhou client site Nov 10–12; submitted taxi and hotel invoices have issue dates and consumption locations in Suzhou during that window. | Applied for travel to Chengdu, yet attached weekend dining or taxi invoices issued near a residential neighborhood in Shanghai. |
| **Consecutive Serials & Anomalous Invoices** | Legitimate e-invoices or machine-printed taxi receipts issued truthfully per trip leg. | Submitting multiple consecutively numbered fixed-denomination tear-off taxi stubs, rounded-hundred lump-sum dining invoices, or duplicate transit charges overlapping the exact same itinerary timeframe. |
| **Reimbursement Timeliness** | All e-invoices compiled and submitted within 15 calendar days after trip completion. | Crossing calendar years, or digging up receipts older than **60 calendar days** (**December 20** each year is the annual cutoff for current-year receipts). |

---

### IV. Reimbursement Workflow Cycle and Payout Schedule

Once submitted in the Feishu Reimbursement Center, claims strictly follow the transparent review and payment cycle below:

```
[Submit in Feishu Reimbursement Within 15 Calendar Days of Return]
               │
               ▼ (Within 2 business days)
[Direct Manager Business Review] ──> Verifies business travel purpose and itinerary authenticity
               │
               ▼ (Within 3 business days)
[Finance Accountant Compliance Verification] ──> Verifies Tax ID, invoice authenticity, policy caps & attachment completeness
               │
               ▼ (Enters Fixed Payout Queue)
[Bi-Monthly Batch Payout to Employee Payroll Account]
```

#### Fixed Payout Schedule (Bi-Monthly Settlement Windows)

| Finance Final Approval & Archiving Window | Target Batch Payout Date | Exception & Rollover Rules |
| :--- | :--- | :--- |
| **1st – 15th of the Month** (Approved & archived by Finance) | Paid **by the 25th of the same month** | If falling on a statutory holiday or weekend, rolled over to the next nearest business day. |
| **16th – End of the Month** (Approved & archived by Finance) | Paid **by the 10th of the following month** | Cross-year claims accepted after annual closing (Dec 20) roll over to the first January batch of the next year. |

---

### V. Paper Voucher Drop-Off and Rejection Support Channels

1. **Paper Invoice Submission Process**:
   - For reimbursements involving only paper fixed-denomination receipts or paper high-speed rail tickets, after submitting the digital claim in Feishu and printing the *Reimbursement Cover Sheet*, neatly affix paper receipts onto the attachment sheet (without covering QR codes or amounts);
   - **Shanghai Staff**: Drop into the dedicated Finance Department document drop-box at Zhangjiang **by Friday 17:00 each week**;
   - **Chengdu Staff**: Hand over to the Chengdu Admin front desk for safekeeping; shipped via bi-weekly Friday consolidated SF Express to Shanghai Zhangjiang Finance for settlement (no personal shipping cost).
2. **Rejection Inquiries & Invoicing Support**:
   - Invoice verification failures, cross-period special receipt settlement, or foreign currency conversion inquiries for overseas travel: contact Finance Reimbursement Audit Group (Feishu Group: `[Finance] Reimbursement & Invoicing Q&A`, POC: `@Finance-Reimbursement-Audit`).
   - Corporate travel direct-bill account errors or corporate ride-hailing issues: contact `@IT-ServiceDesk` or `@HR-Admin-Support`.

---

### VI. Out of Scope for This Document

Related attendance management, offboarding financial clearance, and dual-site collaboration procedures are detailed in:
- Flexible arrival, daily attendance clock-in, and off-site exception punch corrections: see *Feishu Attendance Clock-In and Flexible Working Hours Implementation Rules*.
- Cross-regional co-working and communication norms between Shanghai HQ and Chengdu R&D Center: see *Shanghai–Chengdu Dual-Site Cross-Regional R&D Collaboration Agreement*.
- Settlement of outstanding petty cash advances and unsubmitted claims upon employee offboarding: see *Employee Offboarding Handover and Asset/Access Revocation Procedures*.
- On-site access and data bring-back security restrictions for overseas Japanese/Korean clients: see *Cross-Border Business and Overseas Customer Data Compliance Interaction Guide*.
