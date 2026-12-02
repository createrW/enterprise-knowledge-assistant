> Document ID: ABCSEC-1005 (Simulated data, incorporated after reviewer review)

---
title: R&D Security (DevSecOps) and Third-Party Dependency Scanning Policy
category: Engineering
audience: Platform Team, Security & Compliance Department, R&D Engineers Across All Domains
owner: Security & Compliance Department
version: 1
status: draft
---

This document establishes the shift-left security (DevSecOps) technical gates enforced throughout the software development lifecycle at `abc co,ltd`, covering GitLab CI Static Application Security Testing (SAST) and secret detection, Nexus private dependency onboarding and open-source license auditing, Harbor container image vulnerability blocking baselines, and encrypted injection standards for production configurations and secrets. This document does not cover employee endpoint antivirus configuration or 24/7 post-incident emergency response procedures (see *24/7 Security Incident Classification, Emergency Response, and Handling SOP*). Platform Team CI/CD engineers, Security & Compliance Department reviewers, and engineers across all R&D business domains must strictly comply with this policy.

---

### 1. End-to-End DevSecOps Security Gate Architecture

Software supply chain defenses span every automated stage from local code push to Alibaba Cloud ACK container deployment. Whenever a high-risk blocking condition is detected, the pipeline system immediately locks downstream progression.

```
[1. Code Push]        ──> Secret Detection (blocks plaintext credentials/AKSK; zero tolerance)
        │
        ▼
[2. MR Gate (CI)]     ──> SAST static vulnerability scan + SCA open-source dependency & license audit
        │
        ▼
[3. Image Build]      ──> Nexus private registry pull + Harbor Trivy vulnerability scan
        │
        ▼
[4. ACK Deploy Gate]  ──> Harbor admission policy (blocks pulling images with Critical / High CVEs)
```

---

### 2. GitLab CI Static Security Scanning (SAST) and Secret Detection

Our self-hosted GitLab 16.x (`git.abc-internal.com`) enforces mandatory pipeline security gates across all backend, frontend, and big data repositories.

#### 1. Mandatory Pipeline Template Inclusion Standard
- **[Mandatory]** **Mandatory Security Template Inheritance**: Every repository's root `.gitlab-ci.yml` must include the centrally managed security template maintained by the Platform Team. **Business teams are strictly prohibited from deleting or commenting out security jobs, or setting `allow_failure: true` to bypass blocks**.
  ```yaml
  # Positive Example: Standard inclusion of Platform Team security baseline template in .gitlab-ci.yml
  include:
    - project: 'platform/ci-templates'
      ref: 'v2.4.0'
      file: '/security/devsecops-baseline.yml'
  ```
  - **Negative Example**: `sast-scan: { allow_failure: true }` (overriding default template attributes to wave through high-severity vulnerabilities).

#### 2. Scanning Engines and Hard Blocking Thresholds

| Scan Type | Underlying Engine | Key Risk Scope Checked | Pipeline Hard Blocking Baseline |
| :--- | :--- | :--- | :--- |
| **Secret Detection** | GitLab Secret Detection (Gitleaks) | Database passwords, Alibaba Cloud AK/SK, RSA/SSH private keys, JWT signing secrets, `abc-gateway` tokens. | **Absolute Zero Tolerance (trips circuit breaker if $\ge 1$ secret found)**. Not only blocks the MR, but also requires immediate revocation of committed historical credentials. |
| **Static Application Security (SAST)** | SonarQube Security Rules + Semgrep | SQL concatenation injection, Broken Object Level Authorization / IDOR, XSS, insecure deserialization, hardcoded weak PRNGs. | **Critical / High security defects must equal $= 0$**. |
| **Configuration Audit (IaC)** | Trivy Config / Checkov | `Dockerfile` running as root, Kubernetes YAML mounting host directories or setting `privileged: true`. | Any high-risk privileged container configuration immediately blocks the build. |

---

### 3. Nexus Private Dependency Onboarding and Open-Source License Compliance

All company R&D builds must completely eliminate the risk of pulling unaudited third-party libraries directly from the public internet.

#### 1. Single-Registry Lock-In Principle
- **[Mandatory]** **Nexus as Exclusive Proxy Source**: Maven (`settings.xml`), npm (`.npmrc`), and PyPI (`pip.conf`) configurations in both local development and GitLab CI must point uniformly to the internal private registry `https://nexus.abc-internal.com`. Direct pass-through to public central repositories is strictly prohibited.
- **New Dependency Onboarding Approval Workflow**: When a required open-source component or major version is not yet allowlisted in Nexus:
  1. The requester submits a "New Third-Party Open-Source Dependency Request" in Feishu, specifying component name, version, and intended use;
  2. The Security & Compliance Department performs SCA historical vulnerability and license copyleft/viral-risk screening (SLA: **within 1 business day**);
  3. Upon approval, the Platform Team imports the artifact into the isolated Nexus proxy repository to unlock pulls.

#### 2. Open-Source License Compliance Matrix
Because `abc co,ltd`'s core supply chain collaboration SaaS and on-premises deployment packages are closed-source commercial software assets, all third-party dependencies must comply with the following license allowlist:

| Compliance Tier | Covered Open-Source Licenses | Admission Ruling & Isolation Requirement |
| :--- | :--- | :--- |
| **Green (Whitelist)** | `MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC` | **Direct Approval**. Simply retain original copyright and license notice files as required. |
| **Yellow (Review)** | `LGPL-2.1` / `LGPL-3.0`, `MPL-2.0`, `EPL-2.0` | **Requires Security & Compliance Special Review**. Permitted only for dynamic linking without modifying the open-source library's source code; static linking or obfuscated bundling is strictly prohibited. |
| **Red (Blacklist)** | `GPL-2.0` / `GPL-3.0`, `AGPL-3.0`, `SSPL` | **Strictly Prohibited**. Strong copyleft terms require derivative commercial software (including network SaaS under AGPL) to be open-sourced; violations trigger an immediate build block. |

---

### 4. Harbor Container Image Security Baseline and High-Severity Blocking

All business container images pushed to production and staging environments must pass **Trivy** vulnerability scanning integrated into Harbor (`harbor.abc-internal.com`).

#### 1. Mandatory Dockerfile Secure Build Standards
- **[Mandatory]** **Controlled Base Images**: `FROM` statements in `Dockerfile`s must reference hardened, minimal base images (such as customized Alpine/Distroless variants stripped of unnecessary shells and debugging tools) from the corporate baseline registry `harbor.abc-internal.com/base/`. **Pulling directly from public DockerHub or using the mutable `:latest` tag is strictly prohibited**.
- **[Mandatory]** **Least-Privilege Execution (Non-Root)**: Containers must not run applications as `root`; a low-privilege non-root user (UID $\ge 1000$) must be explicitly created and switched to at the end of the Dockerfile:
  ```dockerfile
  # Positive Example: Use Platform Team baseline image and switch to non-root app user
  FROM harbor.abc-internal.com/base/openjdk17-alpine:2026.10
  RUN addgroup -S abcapp && adduser -S abcapp -G abcapp -u 10001
  USER 10001
  ```
- **[Mandatory]** **Multi-Stage Builds**: Final runtime images must use multi-stage builds that copy only compiled `.jar` or binary artifacts. Leaving source code, `.git` directories, Maven caches, or compilers inside production images is strictly prohibited.

#### 2. Harbor Vulnerability Blocking Gate Baseline
Harbor enforces strict blocking ("Prevent Vulnerable Images from Running") on `prod-*` and `staging-*` image repositories:
- **Hard Blocking Threshold**: Whenever an image contains **$\ge 1$ Critical** or **$\ge 1$ High** CVE vulnerability for which an upstream fix has been released (e.g., Log4j2 RCE, high-severity OpenSSL buffer overflows), **Harbor directly blocks Alibaba Cloud ACK clusters from pulling the image** and pushes alerts to both the committer and the Security & Compliance Department.

---

### 5. Production Configuration and Secret Masking / Custody Standards

Production credentials, database connection strings, and encryption keys are top-tier confidential assets (L4) and must be completely separated from source code and container images.

#### 1. Secret Separation Storage and Injection Architecture
- **[Mandatory]** **Zero Plaintext in Code or Images**: `application-prod.yml`, `values.yaml` in GitLab repositories, and container image environment variables must never contain plaintext production credentials.
- **Standard Dynamic Mounting Workflow**:
  1. Platform SREs and domain leads store production sensitive secrets in **Alibaba Cloud KMS** managed services;
  2. A Secret sync controller inside the ACK cluster dynamically maps them to Kubernetes `Secret` objects;
  3. Business Pods retrieve them on demand at startup via `envFrom` environment variables or read-only encrypted in-memory volumes (`/var/run/secrets`).

#### 2. Positive vs. Negative Examples

| Scenario | Best Practice (Positive Example) | Bad Practice (Negative Example) |
| :--- | :--- | :--- |
| **PostgreSQL Password Config** | `password: ${PG_PROD_PASSWORD}`<br>Dynamically injected into container memory env vars via ACK Secret. | `password: "Abc@Prod_2026#99"`<br>Committed in plaintext to GitLab config directories and baked into the image. |
| **OSS Upload AK/SK** | Use Alibaba Cloud ACK node RAM roles (RRSA / Pod Identity) to obtain temporary STS tokens dynamically without static AK/SK. | Creating `oss.properties` in the project repo containing permanent root-account AccessKey and SecretKey. |

---

### 6. Temporary Vulnerability Waivers and Emergency Notification Channels

1. **Temporary Waiver Mechanism for Unpatched Vulnerabilities**:
   If a scanned high-severity third-party dependency vulnerability has no upstream official security patch yet, and the current business architecture is demonstrably unreachable/unexploitable due to network isolation:
   - The domain Tech Lead submits a "Security Scan Gate Waiver Request" in Feishu, attaching a detailed technical proof of vulnerability unreachability and compensating perimeter mitigations (e.g., adding WAF blocking rules);
   - Upon review and sign-off by the **Security & Compliance Department**, a temporary waiver of no more than **30 calendar days** is granted (must be upgraded and remediated before expiration, otherwise blocking automatically resumes).
2. **Emergency Remediation for Accidental Secret Commits**:
   If a real secret is accidentally pushed to the internal GitLab repository—even if immediately removed in a subsequent commit—that secret must be treated as compromised:
   - The individual must contact the Security Incident Response Team (`@sec-incident-response`) and the on-duty Platform SRE within **15 minutes** to immediately rotate/revoke the original secret and request repository history scrubbing.
3. **Support Channels**:
   - CI security template errors, Nexus/Harbor outages: `@platform-cicd-support`
   - Open-source license compliance and CVE waiver inquiries: `@sec-devsecops`

---

### 7. Out of Scope / Related Policies

For adjacent code review, dual-delivery release, and security incident procedures, refer to:
- Manual Code Review checklists and single-MR size limits: *Code Review and Merge Gate Policy*.
- Repository branch naming conventions and Push Rules hooks: *Self-Hosted GitLab Branch Management and Daily Development Standards*.
- On-premises customer offline artifact export, packaging, and signature verification: *Manufacturing Supply Chain SaaS On-Premises and Public Cloud Dual-Delivery Release Management Policy*.
- 24/7 containment, forensics, and response SOP after security incidents occur: *24/7 Security Incident Classification, Emergency Response, and Handling SOP*.
- Enterprise data asset classification and storage encryption/decryption requirements: *Enterprise Four-Tier Data Classification and Handling Matrix*.
