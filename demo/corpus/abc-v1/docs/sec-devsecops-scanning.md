> 文档编号：ABCSEC-1005（模拟数据，由 reviewer 评审后纳入）

---
title: 研发安全（DevSecOps）与第三方依赖扫描规程
category: 工程
audience: 平台组、安全与合规部、各域研发工程师
owner: 安全与合规部
version: 1
status: draft
---

本文件规定 abc co,ltd 在软件研发全生命周期中执行的安全左移（DevSecOps）技术门禁，涵盖 GitLab CI 静态安全扫描（SAST）与密钥检测、Nexus 私有依赖包引入与开源许可证审计、Harbor 容器镜像漏洞阻断基线，以及生产配置与密钥的加密注入标准。本文档不包含员工办公终端防病毒配置，不包含安全事件爆发后的 7×24 应急响应流程（见《7×24 安全事件分级、应急响应与处置 SOP》）。平台组 CI/CD 工程师、安全与合规部审核人员及研发中心各业务域工程师必须严格遵守本规程。

---

### 一、DevSecOps 全链路安全门禁架构

软件供应链安全防线贯穿从本地代码提交到阿里云 ACK 容器部署的每一个自动化环节，发现高危阻断项时流水线系统直接锁死下游流转。

```
[1. 代码推送 (Push)] ──> Secret Detection (拦截明文账密/AKSK，零容忍)
        │
        ▼
[2. MR 门禁 (CI)]    ──> SAST 静态漏洞扫描 + SCA 开源依赖与协议合规排查
        │
        ▼
[3. 镜像构建 (Build)]──> Nexus 私有库拉包 + Harbor Trivy 漏洞扫描
        │
        ▼
[4. ACK 部署准入]    ──> Harbor 阻断策略 (拦截含 Critical / High CVE 镜像拉取)
```

---

### 二、GitLab CI 静态安全扫描（SAST）与密钥检测

自建 GitLab 16.x (`git.abc-internal.com`) 强制对所有后端、前端及大数据仓库开启流水线安全卡点。

#### 1. 流水线强制模板接入规范
- 【硬性要求】**强制继承安全模板**：所有项目根目录的 `.gitlab-ci.yml` 必须强制引入平台组统一托管的安全模板，**严禁业务团队擅自删减、注释安全 Job，或配置 `allow_failure: true` 绕过拦截**。
  ```yaml
  # 正例：在业务工程 .gitlab-ci.yml 中标准引入平台组安全基线模板
  include:
    - project: 'platform/ci-templates'
      ref: 'v2.4.0'
      file: '/security/devsecops-baseline.yml'
  ```
  - **反例**：`sast-scan: { allow_failure: true }`（私自覆盖默认模板属性放行高危漏洞）。

#### 2. 扫描引擎与红线阻断指标表

| 扫描类型 | 底层执行引擎 | 重点排查风险范围 | 流水线硬性阻断基线 |
| :--- | :--- | :--- | :--- |
| **密钥泄露检测 (Secret)** | GitLab Secret Detection (Gitleaks) | 数据库连接密码、阿里云 AK/SK、RSA/SSH 私钥、JWT 签名秘钥、`abc-gateway` Token。 | **绝对零容忍（检出 $\ge 1$ 条即熔断）**。不仅阻断 MR，且须立刻吊销已提交过的历史凭证。 |
| **静态代码安全 (SAST)** | SonarQube 安全规则 + Semgrep | SQL 拼接注入、未授权越权（IDOR）、XSS、不安全反序列化、硬编码弱随机数。 | **Critical / High 级别安全缺陷必须 $= 0$**。 |
| **配置文件审计 (IaC)** | Trivy Config / Checkov | `Dockerfile` 使用 root 权限、Kubernetes YAML 挂载宿主机目录或 `privileged: true`。 | 存在高危特权容器配置直接拦截构建。 |

---

### 三、Nexus 私有依赖包引入与开源协议合规

公司所有研发工程构建必须彻底隔绝直接从公网拉取未审计第三方库的风险。

#### 1. 唯一仓库源锁定原则
- 【硬性要求】**Nexus 唯一代理源**：本地开发与 GitLab CI 中的 Maven (`settings.xml`)、npm (`.npmrc`)、PyPI (`pip.conf`) 配置文件必须统一指向内网私有仓库 `https://nexus.abc-internal.com`。严禁配置直接穿透公网中央库。
- **新依赖引入审批流**：当所需开源组件或大版本尚未在 Nexus 白名单收录时：
  1. 申请人发起飞书「新增第三方开源依赖申请单」，写明组件名、版本号、引入用途；
  2. 安全与合规部执行 SCA 历史漏洞与许可证传染性排查（处理时限：**1 个工作日内**）；
  3. 审核通过后由平台组同步导入 Nexus 隔离代理库解锁拉取。

#### 2. 开源许可证（License）合规矩阵表
由于 abc co,ltd 核心供应链协同 SaaS 及私有化部署包属于商业闭源软件资产，所有引入的第三方依赖必须遵守下述协议白名单：

| 合规等级 | 覆盖开源许可证列表 | 准入判定与隔离要求 |
| :--- | :--- | :--- |
| **绿灯允许 (Whitelist)** | `MIT`、`Apache-2.0`、`BSD-2-Clause`、`BSD-3-Clause`、`ISC` | **直接准入**。正常保留原始版权与协议声明文件即可。 |
| **黄灯评估 (Review)** | `LGPL-2.1` / `LGPL-3.0`、`MPL-2.0`、`EPL-2.0` | **需安全与合规部专项评估**。仅限动态链接且未修改开源库源码的场景，严禁静态编译打包混淆。 |
| **红灯严禁 (Blacklist)** | `GPL-2.0` / `GPL-3.0`、`AGPL-3.0`、`SSPL` | **绝对禁止引入**。具有强传染性要求商业衍生软件必须开源（含网络 SaaS 服务的 AGPL），违者一票阻断构建。 |

---

### 四、Harbor 容器镜像安全基线与高危阻断

所有推送至生产及预发环境的业务容器镜像，均须经过 Harbor (`harbor.abc-internal.com`) 集成的 **Trivy** 漏洞扫描引擎核验。

#### 1. Dockerfile 安全构建强制规范
- 【硬性要求】**受控基础镜像**：`Dockerfile` 中的 `FROM` 语句必须引用公司基线镜像库 `harbor.abc-internal.com/base/` 下经过安全加固、剔除多余 Shell/调试工具的精简基础镜像（如 Alpine/Distroless 定制版）。**严禁直接从公网 DockerHub 拉取镜像或使用 `:latest` 不定版本标签**。
- 【硬性要求】**最小权限运行（Non-Root）**：镜像内禁止以 `root` 用户启动应用，必须在 Dockerfile 末尾显式创建并使用低权限普通用户（UID $\ge 1000$）：
  ```dockerfile
  # 正例：使用平台组基线镜像并切换至非 root 业务用户运行
  FROM harbor.abc-internal.com/base/openjdk17-alpine:2026.10
  RUN addgroup -S abcapp && adduser -S abcapp -G abcapp -u 10001
  USER 10001
  ```
- 【硬性要求】**多阶段构建（Multi-stage Build）**：构建最终运行时镜像时必须采用多阶段拷贝，仅复制编译后的 `.jar` 或二进制产物，严禁把源码、`.git` 目录、Maven 缓存或编译器留在生产镜像中。

#### 2. Harbor 漏洞拦截门禁基线
Harbor 针对 `prod-*` 及 `staging-*` 镜像项目仓库开启强拦截策略（Prevent Vulnerable Images from Running）：
- **硬性阻断阈值**：镜像中只要检出 **Critical（严重）$\ge 1$ 个** 或 **High（高危）$\ge 1$ 个** 且官方已发布修复版本的 CVE 漏洞（如 Log4j2 RCE、OpenSSL 高危溢出），**Harbor 直接拒绝阿里云 ACK 集群拉取该镜像**，同时推送告警至提交人及安全与合规部。

---

### 五、生产配置与密钥脱敏托管规范

生产环境凭据、数据库连接串与加密密钥属于最高机密资产（L4），必须与代码、镜像完全分离。

#### 1. 密钥分离存储与注入架构
- 【硬性要求】**代码与镜像零明文**：GitLab 仓库中的 `application-prod.yml`、`values.yaml` 及镜像环境变量严禁出现明文生产账密。
- **标准动态挂载流程**：
  1. 平台组 SRE 与各域负责人将生产敏感密钥录入**阿里云 KMS 托管服务**；
  2. 通过 ACK 集群内的 Secret 同步组件动态映射为 Kubernetes `Secret` 资源；
  3. 业务 Pod 启动时通过 `envFrom` 环境变量或只读加密内存卷（`/var/run/secrets`）按需获取。

#### 2. 正例与反例判别

| 场景 | 规范正例 (Best Practice) | 危险反例 (Bad Practice) |
| :--- | :--- | :--- |
| **PostgreSQL 密码配置** | `password: ${PG_PROD_PASSWORD}`<br>通过 ACK Secret 动态注入容器内存环境变量。 | `password: "Abc@Prod_2026#99"`<br>直接明文提交至 GitLab 配置目录并打入容器。 |
| **OSS 上传 AK/SK** | 使用阿里云 ACK 节点 RAM 角色（RRSA / Pod Identity）免 AK/SK 动态获取临时 STS 令牌。 | 在项目工程内新建 `oss.properties` 存放永久有效的根账号 AccessKey 与 SecretKey。 |

---

### 六、漏洞临时豁免与应急通报通道

1. **暂无修复补丁漏洞的临时豁免机制**：
   若扫描出的高危第三方依赖漏洞尚无上游官方安全修复版本，且当前业务架构通过网络隔离确定无法被触发利用时：
   - 对应域 Tech Lead 提交飞书「安全扫描门禁豁免申请」，附带详尽的漏洞不可达技术证明及外围缓解方案（如增加 WAF 拦截规则）；
   - 经**安全与合规部**审核签署后，授予最长不超过 **30 个自然日** 的临时豁免期（到期前必须升级修复，否则自动恢复拦截）。
2. **安全误提交应急补救**：
   若不慎将真实密钥推送到内网 GitLab 仓库（即使随后立即通过新提交删除），该密钥已被视作泄露：
   - 当事人必须在 **15 分钟内** 联系安全应急响应小组（`@安全应急响应小组`）与平台组当班 SRE，立刻轮换吊销原密钥并申请清理仓库历史痕迹。
3. **支持通道**：
   - CI 安全模板报错、Nexus/Harbor 故障：`@平台组-CI/CD支持`
   - 开源协议合规与 CVE 豁免咨询：`@安全与合规部-DevSecOps`

---

### 七、本篇未覆盖

邻近代码评审、双交付发布及安全应急规程详见：
- 人工 Code Review 核查清单与单次 MR 规模限制，见《代码评审（Code Review）与合并门禁规范》。
- 研发各仓库分支命名规范与 Push Rules 钩子机制，见《自建 GitLab 分支管理与日常开发规范》。
- 私有化客户离线制品导出打包与验签流程，见《制造业供应链 SaaS 私有化与公有云双交付版本管理规范》。
- 安全事件爆发后的 7×24 现场隔离与溯源 SOP，见《7×24 安全事件分级、应急响应与处置 SOP》。
- 企业数据资产定级与存储加解密要求，见《企业数据四级分类分级与处理矩阵》。
