// 通过 AnythingLLM 的 HTTP API 幂等播种演示数据（只用 Node 标准库）。
// 内容：启用多用户 → 管理员与 alice/bob → 研发部、财务部两个工作区及成员关系 →
//       工作区的聊天/agent 模型（指向 mock）与模型白名单 → 关闭 memory →
//       MCP 工单服务 tickets（每用户凭证，ticket_lookup 只读）与部门授权 → alice/bob 的工具凭证 →
//       alice/bob 的演示 API key（写入 env/demo-keys.env，供官方 CLI 演示使用）→
//       上传带暗号的样例文档并嵌入各自工作区。
// 重复运行只补齐缺失部分；播种创建的账号会把口令同步为 env/ckb.env 中的值（不是播种创建的同名账号不会被改动），
// 仍然有效的演示 key 保持不变。
// 运行：env/bin/seed（在 devbox 中执行，经 ckb-net 访问 anythingllm:3001）
//   --multi-user-only        只启用多用户模式（env/bin/app-up 在实例就绪后立即调用）
//   --allow-target=<主机名>  确认对演示栈以外的实例播种（主机名必须与 CKB_BASE_URL 一致）
import { readFileSync } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { request, parseJsonOrText } from "../scripts/lib/http.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const MODEL_CONFIG = JSON.parse(readFileSync(path.join(REPO_ROOT, "env/stacks/models.json"), "utf8"));
const BASE = (process.env.CKB_BASE_URL || "http://anythingllm:3001").replace(/\/$/, "");

function parseArgs(argv) {
  const options = { multiUserOnly: false, allowTarget: null, corpus: null, lang: "zh", includeEn: false };
  for (const arg of argv) {
    if (arg === "--multi-user-only") options.multiUserOnly = true;
    else if (arg === "--include-en") options.includeEn = true;
    else if (arg.startsWith("--lang=")) options.lang = arg.slice("--lang=".length);
    else if (arg.startsWith("--allow-target=")) options.allowTarget = arg.slice("--allow-target=".length);
    else if (arg.startsWith("--corpus=")) options.corpus = arg.slice("--corpus=".length);
    else throw new Error(`未知参数：${arg}（可用：--multi-user-only、--include-en、--lang=zh|en、--allow-target=<主机名>、--corpus=abc-v1|abc-v1-en）`);
  }
  if (!["zh", "en"].includes(options.lang)) {
    throw new Error(`未知语言：${options.lang}（可选：zh、en）`);
  }
  if (options.corpus && !["abc-v1", "abc-v1-en"].includes(options.corpus)) {
    throw new Error(`未知语料集：${options.corpus}（当前支持 abc-v1、abc-v1-en）`);
  }
  return options;
}

// 播种会启用多用户、创建账号、签发 key、改写工作区与 MCP 配置：默认只对本项目各栈的演示/测试实例执行
// （compose 服务名或容器名）。其他实例必须用 --allow-target=<主机名> 逐个确认。
const DEMO_HOST_RE = /^(anythingllm|ckb(-test|-live)?-anythingllm)$/;
function assertSeedTarget(base, allowTarget) {
  let host;
  try {
    host = new URL(base).hostname;
  } catch {
    throw new Error(`CKB_BASE_URL 不是合法的地址：${base}`);
  }
  if (DEMO_HOST_RE.test(host)) return;
  if (allowTarget && allowTarget === host) return;
  throw new Error(
    `拒绝播种 ${base}：只对本项目标准实例（anythingllm / ckb[-test|-live]-anythingllm）执行。` +
      `确认要播种这个实例时加 --allow-target=${host}`
  );
}

// 播种创建的账号在个人简介开头带这个标记；重复播种只同步带标记账号的口令与状态。
const SEED_MARKER = "[ckb-demo-seed]";
const SEED_BIO = `${SEED_MARKER} 演示账号，由 env/bin/seed 创建，口令以 env/ckb.env 为准。`;
const createdBySeed = (user) => String(user?.bio ?? "").startsWith(SEED_MARKER);

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`缺少环境变量 ${name}（由 env/bin/app-init 写入 env/ckb.env）`);
  return value;
}

const ADMIN = {
  username: process.env.CKB_ADMIN_USERNAME || "admin",
  password: requireEnv("CKB_ADMIN_PASSWORD"),
};
const MEMBERS = [
  { username: "alice", password: requireEnv("CKB_ALICE_PASSWORD"), department: "rd" },
  { username: "bob", password: requireEnv("CKB_BOB_PASSWORD"), department: "finance" },
];
const CORPUS_USERS = [
  ...MEMBERS,
  { username: "carol", password: process.env.CKB_CAROL_PASSWORD || "" },
  { username: "dave", password: process.env.CKB_DAVE_PASSWORD || "" },
];
// 工作区先用英文名创建以得到稳定的 slug，再改为目标语言显示名（slug 不随改名变化）
const DEPARTMENTS_BY_LANG = {
  zh: [
    { slug: "rd", name: "研发部" },
    { slug: "finance", name: "财务部" },
  ],
  en: [
    { slug: "rd", name: "R&D" },
    { slug: "finance", name: "Finance" },
  ],
};
const CORPUS_WORKSPACES_BY_LANG = {
  zh: [
    { slug: "abc-rnd", name: "ABC 研发规范库", members: ["alice"] },
    { slug: "abc-hr", name: "ABC 人力行政库", members: ["carol"] },
    { slug: "abc-sec", name: "ABC 安全合规库", members: ["dave"] },
    { slug: "abc-all", name: "ABC 全员通识库", members: ["alice", "bob", "carol", "dave"] },
  ],
  en: [
    { slug: "abc-rnd", name: "ABC Engineering Standards", members: ["alice"] },
    { slug: "abc-hr", name: "ABC People & HR Policies", members: ["carol"] },
    { slug: "abc-sec", name: "ABC Security & Compliance", members: ["dave"] },
    { slug: "abc-all", name: "ABC Company-Wide Handbook", members: ["alice", "bob", "carol", "dave"] },
  ],
};
const FOOTER_LINKS_BY_LANG = {
  zh: [
    { label: "项目仓库", icon: "GithubLogo", url: "https://github.com/createrW/enterprise-knowledge-assistant" },
    { label: "测试文档", icon: "BookOpen", url: "https://github.com/createrW/enterprise-knowledge-assistant/blob/main/docs/testing.md" },
  ],
  en: [
    { label: "GitHub Repo", icon: "GithubLogo", url: "https://github.com/createrW/enterprise-knowledge-assistant" },
    { label: "Testing Guide", icon: "BookOpen", url: "https://github.com/createrW/enterprise-knowledge-assistant/blob/main/docs/testing.md" },
  ],
};
const SUGGESTED_MESSAGES_BY_LANG = {
  zh: {
    rd: [
      { heading: "值班交接暗号", message: "研发部值班手册里的交接暗号是什么？" },
      { heading: "接口规范版本", message: "请列出当前生效的接口规范 V2 关键要求。" },
    ],
    finance: [
      { heading: "报销制度要点", message: "财务报销制度说明中的关键暗号和审批规则是什么？" },
      { heading: "发票合规模板", message: "差旅及日常报销需要附带哪些合规凭证？" },
    ],
    "abc-rnd": [
      { heading: "代码评审门禁", message: "代码评审（Code Review）与合并门禁规范中关于双签和卡点的要求是什么？" },
      { heading: "研发专网与生产发布", message: "生产发布与变更管理操作规程（SOP）的审批流程是什么？" },
    ],
    "abc-hr": [
      { heading: "员工入职指南", message: "新员工入职指引与双城协同落地指南包含哪些步骤？" },
      { heading: "请假与考勤办法", message: "飞书考勤打卡与弹性工时执行办法如何规定考勤时间？" },
    ],
    "abc-sec": [
      { heading: "安全事件分级 SOP", message: "7×24 安全事件分级与应急响应 SOP 的分级标准是什么？" },
      { heading: "企业数据四级矩阵", message: "企业数据四级分类分级与处理矩阵如何划分 L1 到 L4？" },
    ],
    "abc-all": [
      { heading: "统一账号与权限申请", message: "企业系统统一账号生命周期与权限申请指南中权限开通流程是什么？" },
      { heading: "双城研发专网接入", message: "办公网络接入与双城研发专网访问规范支持哪些接入方式？" },
    ],
  },
  en: {
    rd: [
      { heading: "On-Call Handoff Passphrase", message: "What is the weekly handoff passphrase in the R&D On-Call Handbook?" },
      { heading: "API Spec Version", message: "Summarize the key requirements in the active API Specification." },
    ],
    finance: [
      { heading: "Travel Authorization Code", message: "What is the annual travel authorization code and approval rule?" },
      { heading: "Receipt Compliance", message: "Which invoices and receipts are required for expense reimbursement?" },
    ],
    "abc-rnd": [
      { heading: "Code Review Quality Gate", message: "What are the dual-approval and merge gate rules in the Code Review Policy?" },
      { heading: "Production Release SOP", message: "What is the approval workflow in the Production Release SOP?" },
    ],
    "abc-hr": [
      { heading: "Onboarding Playbook", message: "What are the onboarding steps in the Dual-Site Integration Playbook?" },
      { heading: "Flexible Hours Policy", message: "How are core hours defined in the Attendance and Flexible Working Hours policy?" },
    ],
    "abc-sec": [
      { heading: "24/7 Incident Response SOP", message: "How are security incidents classified in the 24/7 Emergency Response SOP?" },
      { heading: "Data Classification Matrix", message: "How does the Four-Tier Data Classification Matrix define L1 through L4?" },
    ],
    "abc-all": [
      { heading: "Unified Account Lifecycle", message: "What is the access provisioning workflow in the Account Lifecycle Guide?" },
      { heading: "Private R&D Network Access", message: "Which connection methods are permitted for the Dual-Site R&D Private Network?" },
    ],
  },
};
// 模型白名单从 env/stacks/models.json 读取：rd/finance 保持与 e2e 50/90 一致，
// 后续企业语料工作区则按当前栈已配置的 provider 动态解析（跳过未配置项）。
const ALLOWED_MODELS = MODEL_CONFIG.demo;
const SHOWCASE_MODELS = MODEL_CONFIG.showcase || MODEL_CONFIG.demo;

function resolveConfiguredModels(candidates = [], configuredProviders = []) {
  const configured = new Set(configuredProviders);
  const out = [];
  for (const entry of candidates) {
    if (!configured.has(entry.provider)) continue;
    const model = entry.modelEnv ? process.env[entry.modelEnv] || entry.defaultModel || "" : entry.model;
    if (model && !out.some((x) => x.provider === entry.provider && x.model === model)) {
      out.push({ provider: entry.provider, model });
    }
  }
  return out;
}

// mock 工单系统（U13/U14/U15）：每次调用携带调用者本人的凭证；只有 ticket_lookup 只读，ticket_comment 每次都要在 Web 中确认
const MCP_SERVER = "tickets";
const MCP_CONFIG = {
  type: "streamable",
  url: "http://mock-mcp:8090/mcp",
  anythingllm: {
    credential: { mode: "per_user", header: "Authorization", scheme: "Bearer" },
    readOnlyTools: ["ticket_lookup"],
    forwardIdentity: ["user.id", "workspace.slug"],
  },
};
const MCP_DEPARTMENTS = ["rd", "finance"];

// 演示 key 只在签发时出现一次明文：写入当前栈对应的 demo-keys.env（已被 .gitignore 忽略）
const DEMO_KEYS_FILE = process.env.CKB_DX_DEMO_KEYS_FILE || process.env.CKB_DEMO_KEYS_FILE || path.join(HERE, "..", "env", "demo-keys.env");
const demoKeyName = (username) => `demo-cli-${username}`;

const WORKSPACE_SETTINGS = {
  // automatic 模式会把支持原生工具调用的模型请求都转入 agent 流程；
  // 演示的知识问答用 chat 模式，工具调用用上游的 @agent 前缀触发
  chatMode: "chat",
  chatProvider: "generic-openai",
  chatModel: "ckb-alpha",
  agentProvider: "generic-openai",
  agentModel: "ckb-alpha",
  // mock 嵌入是哈希词袋，相似度的绝对值没有意义：不设阈值，靠部门 namespace 隔离 + topN 保证结果确定
  similarityThreshold: 0,
  topN: 4,
};

async function call(method, route, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(json);
  } else if (form) {
    body = form;
  }
  const res = await request(`${BASE}/api${route}`, { method, headers, body });
  if (!res.ok) throw new Error(`${method} ${route} -> HTTP ${res.status}: ${res.text.slice(0, 300)}`);
  return parseJsonOrText(res.text);
}

async function login(username, password) {
  const data = await call("POST", "/request-token", { json: { username, password } });
  if (!data?.valid || !data.token) throw new Error(`登录失败（${username}）：${data?.message}`);
  return data.token;
}

async function ensureMultiUser() {
  const { multiUserMode } = await call("GET", "/system/multi-user-mode");
  if (multiUserMode) return "已启用";
  const result = await call("POST", "/system/enable-multi-user", { json: ADMIN });
  if (!result?.success) throw new Error(`启用多用户失败：${result?.error}`);
  return "已启用（本次）";
}

async function ensureUsers(token, list = MEMBERS) {
  const { users } = await call("GET", "/admin/users", { token });
  const byName = new Map(users.map((u) => [u.username, u]));
  const ids = {};
  for (const member of list) {
    if (!member.password) {
      throw new Error(`缺少环境变量 CKB_${member.username.toUpperCase()}_PASSWORD（请先执行 env/bin/app-init）`);
    }
    let user = byName.get(member.username);
    if (!user) {
      const created = await call("POST", "/admin/users/new", {
        token,
        json: { username: member.username, password: member.password, role: "default", bio: SEED_BIO },
      });
      if (!created?.user) throw new Error(`创建用户 ${member.username} 失败：${created?.error}`);
      user = created.user;
    } else if (!createdBySeed(user)) {
      // 同名账号不是播种创建的：不改它的口令、角色与停用状态，后续步骤也无法以它的身份登录
      throw new Error(
        `用户 ${member.username} 已存在，但不是播种创建的账号（个人简介没有 ${SEED_MARKER} 标记），播种不会改动它。` +
          "演示栈请执行 env/bin/app-reset 重建；其他实例请先处理这个账号"
      );
    } else {
      const updated = await call("POST", `/admin/user/${user.id}`, {
        token,
        json: { password: member.password, role: "default", suspended: 0 },
      });
      if (!updated?.success) throw new Error(`更新用户 ${member.username} 失败：${updated?.error}`);
    }
    ids[member.username] = user.id;
  }
  return ids;
}

async function ensureBranding(token, lang = "zh") {
  await call("POST", "/admin/system-preferences", {
    token,
    json: {
      memory_enabled: "false",
      custom_app_name: lang === "en" ? "Enterprise Knowledge Assistant" : "企业知识助手",
      footer_data: JSON.stringify(FOOTER_LINKS_BY_LANG[lang] || FOOTER_LINKS_BY_LANG.zh),
    },
  });
  try {
    const logoBytes = await readFile(path.join(HERE, "branding", "logo.png"));
    const form = new FormData();
    form.append("logo", new Blob([logoBytes], { type: "image/png" }), "ckb-logo.png");
    await call("POST", "/system/upload-logo", { token, form });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

async function ensureSuggestedMessages(token, slug, lang = "zh") {
  const dict = SUGGESTED_MESSAGES_BY_LANG[lang] || SUGGESTED_MESSAGES_BY_LANG.zh;
  const messages = dict[slug];
  if (!messages?.length) return;
  await call("POST", `/workspace/${slug}/suggested-messages`, { token, json: { messages } });
}

async function ensureWorkspaces(token, userIds, { lang = "zh", defs = DEPARTMENTS_BY_LANG[lang], candidatesFn = (slug) => ((lang === "en" ? SHOWCASE_MODELS : ALLOWED_MODELS)[slug] || []), membersFn = (slug) => MEMBERS.filter((m) => m.department === slug).map((m) => userIds[m.username]), mcpFn = (slug) => (MCP_DEPARTMENTS.includes(slug) ? [MCP_SERVER] : []) } = {}) {
  const { workspaces } = await call("GET", "/admin/workspaces", { token });
  const bySlug = new Map(workspaces.map((w) => [w.slug, w]));
  const result = {};
  for (const dept of defs) {
    let workspace = bySlug.get(dept.slug);
    if (!workspace) {
      const created = await call("POST", "/admin/workspaces/new", { token, json: { name: dept.slug } });
      workspace = created?.workspace;
      if (!workspace || workspace.slug !== dept.slug) {
        throw new Error(`创建工作区 ${dept.slug} 失败或 slug 不符：${JSON.stringify(created)}`);
      }
    }
    const { providers: configured = [] } = await call("GET", `/workspace/${dept.slug}/models`, { token });
    const allowedModels = resolveConfiguredModels(candidatesFn(dept.slug), configured);
    const defaultChoice = allowedModels[0];
    await call("POST", `/workspace/${dept.slug}/update`, {
      token,
      json: {
        name: dept.name,
        ...WORKSPACE_SETTINGS,
        ...(defaultChoice
          ? {
              chatProvider: defaultChoice.provider,
              chatModel: defaultChoice.model,
              agentProvider: defaultChoice.provider,
              agentModel: defaultChoice.model,
            }
          : {}),
        allowedModels,
        allowedMcpServers: mcpFn(dept.slug),
      },
    });
    const members = membersFn(dept.slug);
    const updated = await call("POST", `/admin/workspaces/${workspace.id}/update-users`, {
      token,
      json: { userIds: members },
    });
    if (!updated?.success) throw new Error(`设置 ${dept.slug} 成员失败：${updated?.error}`);
    await ensureSuggestedMessages(token, dept.slug, lang);
    result[dept.slug] = workspace.id;
  }
  return result;
}

function documentTitle(doc) {
  try {
    return JSON.parse(doc.metadata || "{}").title || doc.filename;
  } catch {
    return doc.filename;
  }
}

async function ensureDocuments(token, docsDir = path.join(HERE, "docs")) {
  const manifest = JSON.parse(await readFile(path.join(docsDir, "manifest.json"), "utf8"));
  const mimeOf = (kind) => (kind === "pdf" ? "application/pdf" : kind === "md" ? "text/markdown" : "text/plain");
  const fileDir = manifest.corpus ? path.join(docsDir, "docs") : docsDir;
  const existingByWs = new Map();
  const report = [];
  for (const doc of manifest.documents.filter((d) => d.seed || manifest.corpus)) {
    if (!existingByWs.has(doc.department)) {
      const { workspace } = await call("GET", `/workspace/${doc.department}`, { token });
      existingByWs.set(
        doc.department,
        new Set((workspace?.documents || []).map((d) => documentTitle(d)))
      );
    }
    const seen = existingByWs.get(doc.department);
    if (seen.has(doc.title)) {
      report.push(`${doc.department}/${doc.title}：已存在`);
      continue;
    }
    const bytes = await readFile(path.join(fileDir, doc.file));
    const form = new FormData();
    form.append("file", new Blob([bytes], { type: mimeOf(doc.kind) }), doc.title);
    const result = await call("POST", `/workspace/${doc.department}/upload-and-embed`, { token, form });
    if (!result?.success) throw new Error(`导入 ${doc.title} 失败：${result?.error}`);
    // 嵌入由后台索引 worker 完成：等任务成功后才算导入完成
    if (result.job) await waitForJob(token, doc.department, result.job.id, doc.title);
    seen.add(doc.title);
    report.push(`${doc.department}/${doc.title}：已导入（${result.document.location}）`);
  }
  return report;
}

async function waitForJob(token, slug, jobId, title, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { jobs } = await call("GET", `/workspace/${slug}/index-jobs`, { token });
    const job = jobs.find((j) => j.id === jobId);
    if (job?.status === "succeeded") return job;
    if (job && ["failed", "cancelled"].includes(job.status))
      throw new Error(`索引 ${title} 失败：任务 ${jobId} 状态 ${job.status}（${job.lastError || "无详情"}）`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`等待索引 ${title} 超时（任务 ${jobId}）`);
}

/** 管理员 /v1 key：只在本次播种中用于配置 MCP 服务，用完即删。 */
async function withAdminKey(token, fn) {
  const { apiKey } = await call("POST", "/admin/generate-api-key", { token, json: { name: "seed-admin-temp" } });
  try {
    return await fn(apiKey.secret);
  } finally {
    await call("DELETE", `/admin/delete-api-key/${apiKey.id}`, { token });
  }
}

async function ensureMcpServer(token) {
  return withAdminKey(token, async (key) => {
    const v1 = (method, route, json) =>
      request(`${BASE}/api/v1${route}`, {
        method,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: json === undefined ? undefined : JSON.stringify(json),
      });
    const created = await v1("POST", "/mcp-servers/new", { name: MCP_SERVER, config: MCP_CONFIG });
    if (!created.ok) {
      const updated = await v1("POST", `/mcp-servers/${MCP_SERVER}/update`, { config: MCP_CONFIG });
      if (!updated.ok) throw new Error(`配置 MCP 服务 ${MCP_SERVER} 失败：HTTP ${updated.status} ${updated.text.slice(0, 300)}`);
    }
    const listed = await v1("GET", "/mcp-servers");
    if (!listed.ok) throw new Error(`读取 MCP 服务列表失败：HTTP ${listed.status}`);
    const { servers = [] } = parseJsonOrText(listed.text) ?? {};
    const server = servers.find((s) => s.name === MCP_SERVER);
    if (!server?.running) throw new Error(`MCP 服务 ${MCP_SERVER} 未运行：${JSON.stringify(server?.error ?? server)}`);
    return created.ok ? "已创建" : "已存在（配置已同步）";
  });
}

async function ensureToolCredentials(list = MEMBERS) {
  const fallbackTokens = {
    carol: "tkt-carol-demo",
    dave: "tkt-dave-demo",
  };
  for (const member of list) {
    if (!member.password) continue;
    const envName = `CKB_MCP_TOKEN_${member.username.toUpperCase()}`;
    const credential = process.env[envName] || fallbackTokens[member.username] || requireEnv(envName);
    const token = await login(member.username, member.password);
    await call("PUT", `/mcp-credentials/${MCP_SERVER}`, {
      token,
      json: { credential },
    });
  }
}

/** 读取上次写入的演示 key（不存在时为空对象）。 */
async function readDemoKeys() {
  try {
    const text = await readFile(DEMO_KEYS_FILE, "utf8");
    return Object.fromEntries(
      text
        .split("\n")
        .map((line) => line.match(/^CKB_DEMO_KEY_([A-Z]+)=(.+)$/))
        .filter(Boolean)
        .map(([, user, secret]) => [user.toLowerCase(), secret.trim()])
    );
  } catch {
    return {};
  }
}

/** alice/bob 各一把绑定本人的演示 key；仍然有效就保留，否则吊销同名旧 key 后重新签发。 */
async function ensureDemoKeys(token, userIds) {
  const known = await readDemoKeys();
  const { apiKeys = [] } = await call("GET", "/admin/api-keys", { token });
  const result = {};
  for (const member of MEMBERS) {
    const secret = known[member.username];
    if (secret) {
      const res = await request(`${BASE}/api/v1/auth`, { headers: { authorization: `Bearer ${secret}` } });
      if (res.ok) {
        result[member.username] = { secret, status: "仍然有效" };
        continue;
      }
    }
    for (const stale of apiKeys.filter((k) => k.name === demoKeyName(member.username)))
      await call("DELETE", `/admin/delete-api-key/${stale.id}`, { token });
    const { apiKey } = await call("POST", "/admin/generate-api-key", {
      token,
      json: { name: demoKeyName(member.username), userId: userIds[member.username] },
    });
    result[member.username] = { secret: apiKey.secret, status: "已签发" };
  }
  const lines = [
    "# 演示用 API key（由 env/bin/seed 签发，绑定对应员工；只在本机使用，不要提交）",
    ...MEMBERS.map((m) => `CKB_DEMO_KEY_${m.username.toUpperCase()}=${result[m.username].secret}`),
    "",
  ];
  await writeFileAtomic(DEMO_KEYS_FILE, lines.join("\n"));
  return MEMBERS.map((m) => `${m.username}（${result[m.username].status}）`).join("，");
}

/** 先写同目录临时文件（权限 600）再改名：中途失败时原文件保持完整，读到的总是完整内容。 */
async function writeFileAtomic(file, content) {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    // 先删掉可能残留的同名临时文件：writeFile 的 mode 只在新建文件时生效
    await rm(tmp, { force: true });
    await writeFile(tmp, content, { mode: 0o600 });
    await rename(tmp, file);
  } catch (error) {
    await rm(tmp, { force: true });
    throw error;
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  assertSeedTarget(BASE, options.allowTarget);
  console.log(`播种目标：${BASE}`);
  console.log(`多用户模式：${await ensureMultiUser()}`);
  if (options.multiUserOnly) return;
  const token = await login(ADMIN.username, ADMIN.password);
  await ensureBranding(token, options.lang);
  console.log("系统配置：已关闭 memory，已设置品牌名称、徽标与页脚链接");

  if (options.corpus) {
    const userIds = await ensureUsers(token, CORPUS_USERS);
    console.log(`语料用户：${Object.keys(userIds).join(", ")}（另有管理员 ${ADMIN.username}）`);
    console.log(`MCP 服务 ${MCP_SERVER}：${await ensureMcpServer(token)}`);
    const defs = CORPUS_WORKSPACES_BY_LANG[options.lang] || CORPUS_WORKSPACES_BY_LANG.zh;
    const workspaceIds = await ensureWorkspaces(token, userIds, {
      lang: options.lang,
      defs,
      candidatesFn: () => MODEL_CONFIG.corpus?.candidates || [],
      membersFn: (slug) => (defs.find((d) => d.slug === slug)?.members || []).map((u) => userIds[u]),
      mcpFn: () => [MCP_SERVER],
    });
    await ensureToolCredentials(CORPUS_USERS);
    console.log(`语料工作区（${options.corpus}）：${defs.map((d) => `${d.name}(${d.slug}, id=${workspaceIds[d.slug]})`).join("，")}`);
    for (const line of await ensureDocuments(token, path.join(HERE, "corpus", options.corpus))) {
      console.log(`语料文档 ${line}`);
    }
    for (const member of CORPUS_USERS) await login(member.username, member.password);
    console.log(`语料（${options.corpus}）播种完成`);
    return;
  }

  const depts = DEPARTMENTS_BY_LANG[options.lang] || DEPARTMENTS_BY_LANG.zh;
  const activeModelMap = options.lang === "en" ? SHOWCASE_MODELS : ALLOWED_MODELS;
  const userIds = await ensureUsers(token);
  console.log(`用户：${Object.keys(userIds).join(", ")}（另有管理员 ${ADMIN.username}）`);
  console.log(`MCP 服务 ${MCP_SERVER}：${await ensureMcpServer(token)}`);
  const workspaceIds = await ensureWorkspaces(token, userIds, { lang: options.lang, defs: depts });
  console.log(`工作区：${depts.map((d) => `${d.name}(${d.slug}, id=${workspaceIds[d.slug]})`).join("，")}`);
  console.log(
    `模型白名单：${depts.map((d) => `${d.name} ${(activeModelMap[d.slug] || []).map((m) => m.model || m.defaultModel).join("/")}`).join("，")}；` +
      `MCP 授权：${MCP_DEPARTMENTS.map((slug) => depts.find((d) => d.slug === slug).name).join("、")} → ${MCP_SERVER}`
  );
  await ensureToolCredentials();
  console.log(`工具凭证：${MEMBERS.map((m) => m.username).join("、")} 已设置 ${MCP_SERVER} 的个人凭证`);
  console.log(`演示 API key（env/demo-keys.env）：${await ensureDemoKeys(token, userIds)}`);
  const primaryDocsDir = options.lang === "en" ? path.join(HERE, "docs-en") : path.join(HERE, "docs");
  for (const line of await ensureDocuments(token, primaryDocsDir)) console.log(`文档 ${line}`);
  if (options.includeEn && options.lang !== "en") {
    for (const line of await ensureDocuments(token, path.join(HERE, "docs-en"))) console.log(`英文副本 ${line}`);
  }
  // 用普通用户登录一次，确认口令可用
  for (const member of MEMBERS) await login(member.username, member.password);
  console.log("播种完成");
}

main().catch((e) => {
  console.error(`播种失败：${e.message}`);
  process.exit(1);
});
