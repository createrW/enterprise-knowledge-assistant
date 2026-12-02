> Document ID: ABCSEC-1007 (Simulated data, incorporated after reviewer review)

---
title: Employee Corporate Endpoint Device Management and Security Baseline
category: Platform & IT
audience: All Employees, IT Support Department
owner: IT Support Department
version: 1
status: draft
---

This document defines the standardized provisioning, acceptance registration, and inventory audit requirements for `abc co,ltd` employee workstations, the endpoint full-disk encryption, screen-lock, and strong password security baselines, the prohibition against installing non-standard or high-risk cracked software, and data sanitization standards during device loss, repair, return, and retirement. This document does not cover office Wi-Fi or VPN authentication policies (see *Office Network Access and Dual-Site R&D Private Network Access Policy*) or business handover checklists upon employee offboarding. All 380 active employees (including contractors and interns) and the IT Support Department (11 staff) must strictly comply with this policy.

---

### 1. Standardized Provisioning, Acceptance Inspection, and Asset Inventory

All employee corporate endpoints are procured, pre-configured to compliance baselines, and registered in the asset management system by the IT Support Department. **R&D and business personnel are strictly prohibited from routinely using unmanaged personal computers to handle company business**.

#### 1. Issuance Acceptance Inspection and Accountability Binding
- **Standardized Delivery**: On a new hire's start date, they pick up a corporate laptop pre-installed with the enterprise security baseline (MDM device management, EDR protection, DLP probe, and corporate VPN) at the Shanghai Zhangjiang or Chengdu R&D Center IT Service Desk.
- **Dual-Sign-Off Inspection**: At pickup, the employee verifies the Asset Tag, hardware Serial Number (SN), physical condition, and OEM charger/accessories in person, and clicks to sign off in the Feishu "IT Fixed Asset Ledger," binding primary device security accountability to the recipient.
- **[Mandatory]** **No Unauthorized Modification or Lending**: Employees are strictly prohibited from disassembling devices to add/replace hard drives or memory, or privately lending company laptops to colleagues or external parties without IT Support Department approval to update the registered custodian.

#### 2. Periodic Asset Inventory Audits
- Every **June and December**, the IT Support Department initiates a company-wide fixed asset inventory audit via Feishu;
- All device holders must scan the asset QR code or confirm device possession status on their workstation within **3 business days** of receiving the audit notice. Devices unconfirmed past the deadline and unreachable after follow-up will trigger asset anomaly alerts and network quarantine.

---

### 2. Endpoint Full-Disk Encryption, Screen Lock, and Strong Password Baselines

To prevent leakage of core source code or customer commercial data if a laptop is lost during Zhangjiang/Chengdu commutes or business travel, endpoints must enforce the following security configurations (pushed and locked by MDM; individuals have no permission to disable them):

| Security Baseline Dimension | Mandatory Technical Requirement | Compliance Verification & Enforcement |
| :--- | :--- | :--- |
| **Full-Disk Encryption** | • **macOS**: **FileVault** full-disk encryption mandatory;<br>• **Windows**: **BitLocker** (AES-256 encryption) mandatory. | Recovery keys are automatically encrypted and escrowed in the IT Support Department MDM platform; **employees are strictly prohibited from disabling full-disk encryption**. |
| **Auto & Manual Screen Lock** | • Leaving workstation for more than **3 minutes** requires manual screen lock;<br>• System auto-locks and blanks screen after **5 minutes** of idle inactivity. | Waking the screen requires re-entering the login password; disabling wake-password verification in system settings is strictly prohibited. |
| **Strong Password Complexity** | OS login password length **$\ge 12$ characters**, containing at least three of: uppercase letters, lowercase letters, digits, and special symbols. | Using employee IDs, pinyin names, birthdates, or weak passwords like `123456` is prohibited; password validity is **90 days**, with mandatory rotation prompts upon expiration. |
| **Security Patches & EDR** | Endpoint EDR antivirus and DLP probes must remain continuously active; critical OS security patches must be installed with a reboot within **48 hours** of push. | Terminating EDR/DLP daemon processes via any command line or admin privilege is strictly prohibited. |

---

### 3. Software Installation Standards and Ban on High-Risk Cracked Software

Downloading non-standard software or using pirated/cracked tools easily introduces trojans, backdoors, and ransomware into the corporate intranet, while creating software copyright infringement liability.

#### 1. Software Acquisition Positive/Negative Examples and Allow/Block Lists

| Software Category | Compliant Positive Example (Permitted) | Non-Compliant Negative Example (Strictly Prohibited) |
| :--- | :--- | :--- |
| **Dev Tools & Environments** | Licensed IDEA, VS Code, Docker Desktop, Git, JDK, etc. downloaded from the internal Nexus mirror or corporate "IT Software Center." | "Cracked / portable activated" IDEs, Navicat crack patches, or KMS activators downloaded from cloud drives or third-party crack sites (extremely high-risk malware vectors). |
| **Office & Design Tools** | Corporate-licensed WPS/Office, Figma client, Feishu, enterprise-certified PDF readers. | Unlicensed pirated Adobe Creative Cloud keygens, or unverified freeware archivers/screen recorders bundled with adware popups. |
| **Remote Control & Network Tools** | Standardized enterprise VPN client and compliant bastion host tools deployed by the company. | Unauthorized remote-control software such as Sunlogin, TeamViewer, AnyDesk, or intranet tunneling tools such as `frp`/`ngrok`. |

#### 2. Non-Standard Commercial Software Procurement Request Workflow
If a specific manufacturing project requires specialized commercial software not listed in the IT Software Center:
1. Submit a "Non-Standard / Commercial Software Onboarding & Procurement Request" in the Feishu Approval Center;
2. Reviewed for business necessity by the **Direct Manager** (SLA: 4 business hours);
3. **IT Support Department and Security & Compliance Department** evaluate software security risks and commercial licensing costs (SLA: **within 3 business days**);
4. Upon approval, IT distributes the installer centrally and tracks the license under asset management.

---

### 4. Data Sanitization Standards for Device Loss, Repair, Return, and Retirement

Every transition point in the device lifecycle carries residual data leakage risk and must strictly follow tiered data erasure procedures.

```
[Trigger Event]
   ├── Lost / Stolen  ──(Report within 15 min)──> IT MDM issues "Remote Lock + Remote Wipe" within 10 min
   │
   ├── Hardware Repair──(Hand over to IT)──────> IT removes / securely wipes drive before sending to OEM service
   │
   ├── Offboarding    ──(In-person check)──────> Confirm handover complete ➔ IT performs full-disk wipe & OS reimage
   │
   └── End-of-Life    ──(Irreversible destroy)─> Destroy encryption keys + physical punching/degaussing (NIST SP 800-88)
```

#### Scenario-Specific Handling Standards and SLAs

| Handling Scenario | Workflow & Responsible Party | Mandatory Data Security & Erasure Standard |
| :--- | :--- | :--- |
| **1. Device Lost or Stolen** | Device holder must report to the Security Incident Response Team and IT Support Department within **15 minutes** of discovering the loss. | IT issues Remote Lock and full-disk Remote Wipe commands via MDM within **10 minutes**; simultaneously revokes the device's `ABC-Corp` 802.1X certificate and VPN credentials. |
| **2. Hardware Failure Repair** | **Employees are strictly prohibited from taking corporate laptops directly to street repair shops or shipping them privately for repair!** All repairs must go through Zhangjiang or Chengdu IT Support. | If motherboard/drive factory repair is needed, IT engineers back up data, confirm business transfer, and perform complete secure erasure of the original disk (or retain the encrypted drive) before shipping bare hardware. |
| **3. Offboarding / Transfer Return** | Per the *Employee Offboarding Handover and Asset/Access Revocation Procedure*, return by **17:30** on the final working day to the IT Service Desk (remote employees ship by 12:00 the next day). | After inspecting condition, accessories, and encryption keys in person, IT wipes the user partition using professional disk-overwrite tools and reimages the OS. |
| **4. Asset Retirement & Destruction** | When devices reach depreciation end-of-life or are irreparably damaged, IT Support batches them for retirement approval. | Retired SSDs/HDDs follow **NIST SP 800-88 Purge** standards: cryptographic key erasure plus certified physical mechanical punching/shredding by an authorized destruction vendor, with dual sign-off by IT and Security retained in the destruction ledger. |

---

### 5. Exception Handling and Service Desk Channels

- **Device pickup inspection, accessory replacement, licensed software requests, and repair intake**: IT Support Service Desk (Feishu group: `[IT] Office Network & Device Support`, internal ext.: `8001`).
- **Emergency device lock on loss, suspected trojan/ransomware infection**: Security & Compliance Department 24/7 Incident Response Team (Feishu direct ping: `@sec-incident-response`, internal ext.: `8009`).

---

### 6. Out of Scope / Related Policies

For adjacent network access, confidentiality conduct, and offboarding clearance procedures, refer to:
- Office Wi-Fi 802.1X authentication, corporate VPN setup, and production bastion controls: *Office Network Access and Dual-Site R&D Private Network Access Policy*.
- Anti-shoulder-surfing, Clean Desk Policy, and conference room whiteboard erasure: *Trade Secret Protection and Confidentiality Code of Conduct*.
- Penalty valuation for unreturned offboarding hardware and automated 18:00 account lockout: *Employee Offboarding Handover and Asset/Access Revocation Procedure*.
- On-scene network isolation procedures when an endpoint is infected with ransomware: *24/7 Security Incident Classification, Emergency Response, and Handling SOP*.
- Using `abc-gateway` on endpoints and prohibition on pasting source code into public AI: *R&D Code and Public AI Tool Compliance Redlines*.
