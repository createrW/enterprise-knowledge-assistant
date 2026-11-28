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
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { request, parseJsonOrText } from "../scripts/lib/http.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = (process.env.CKB_BASE_URL || "http://anythingllm:3001").replace(/\/$/, "");

function parseArgs(argv) {
  const options = { multiUserOnly: false, allowTarget: null };
  for (const arg of argv) {
    if (arg === "--multi-user-only") options.multiUserOnly = true;
    else if (arg.startsWith("--allow-target=")) options.allowTarget = arg.slice("--allow-target=".length);
    else throw new Error(`未知参数：${arg}（可用：--multi-user-only、--allow-target=<主机名>）`);
  }
  return options;
}

// 播种会启用多用户、创建账号、签发 key、改写工作区与 MCP 配置：默认只对本项目演示栈执行
// （compose 服务名或容器名）。其他实例必须用 --allow-target=<主机名> 逐个确认。
const DEMO_HOSTS = ["anythingllm", "ckb-anythingllm"];
function assertSeedTarget(base, allowTarget) {
  let host;
  try {
    host = new URL(base).hostname;
  } catch {
    throw new Error(`CKB_BASE_URL 不是合法的地址：${base}`);
  }
  if (DEMO_HOSTS.includes(host)) return;
  if (allowTarget && allowTarget === host) return;
  throw new Error(
    `拒绝播种 ${base}：只对本项目演示栈（${DEMO_HOSTS.join("、")}）执行。` +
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
// 工作区先用英文名创建以得到稳定的 slug，再改为中文显示名（slug 不随改名变化）
const DEPARTMENTS = [
  { slug: "rd", name: "研发部" },
  { slug: "finance", name: "财务部" },
];
// 两个模型端点（U12）：A 为 mock-llm-a（generic-openai），B 为 mock-llm-b（litellm）。
const MODEL_A = { provider: "generic-openai", model: "ckb-alpha" };
const MODEL_B = { provider: "litellm", model: "ckb-beta" };
// 研发部可以在 A、B 之间选择；财务部只允许 A（AE7）
const ALLOWED_MODELS = { rd: [MODEL_A, MODEL_B], finance: [MODEL_A] };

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

// 演示 key 只在签发时出现一次明文：写入本地 env/demo-keys.env（已被 .gitignore 忽略）
const DEMO_KEYS_FILE = path.join(HERE, "..", "env", "demo-keys.env");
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

async function ensureUsers(token) {
  const { users } = await call("GET", "/admin/users", { token });
  const byName = new Map(users.map((u) => [u.username, u]));
  const ids = {};
  for (const member of MEMBERS) {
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

async function ensureWorkspaces(token, userIds) {
  const { workspaces } = await call("GET", "/admin/workspaces", { token });
  const bySlug = new Map(workspaces.map((w) => [w.slug, w]));
  const result = {};
  for (const dept of DEPARTMENTS) {
    let workspace = bySlug.get(dept.slug);
    if (!workspace) {
      const created = await call("POST", "/admin/workspaces/new", { token, json: { name: dept.slug } });
      workspace = created?.workspace;
      if (!workspace || workspace.slug !== dept.slug) {
        throw new Error(`创建工作区 ${dept.slug} 失败或 slug 不符：${JSON.stringify(created)}`);
      }
    }
    await call("POST", `/workspace/${dept.slug}/update`, {
      token,
      json: {
        name: dept.name,
        ...WORKSPACE_SETTINGS,
        allowedModels: ALLOWED_MODELS[dept.slug],
        allowedMcpServers: MCP_DEPARTMENTS.includes(dept.slug) ? [MCP_SERVER] : [],
      },
    });
    const members = MEMBERS.filter((m) => m.department === dept.slug).map((m) => userIds[m.username]);
    const updated = await call("POST", `/admin/workspaces/${workspace.id}/update-users`, {
      token,
      json: { userIds: members },
    });
    if (!updated?.success) throw new Error(`设置 ${dept.slug} 成员失败：${updated?.error}`);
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

async function ensureDocuments(token) {
  const manifest = JSON.parse(await readFile(path.join(HERE, "docs", "manifest.json"), "utf8"));
  const report = [];
  for (const doc of manifest.documents.filter((d) => d.seed)) {
    const { workspace } = await call("GET", `/workspace/${doc.department}`, { token });
    const existing = (workspace?.documents || []).find((d) => documentTitle(d) === doc.title);
    if (existing) {
      report.push(`${doc.department}/${doc.title}：已存在`);
      continue;
    }
    const bytes = await readFile(path.join(HERE, "docs", doc.file));
    const type = doc.kind === "pdf" ? "application/pdf" : "text/plain";
    const form = new FormData();
    form.append("file", new Blob([bytes], { type }), doc.title);
    const result = await call("POST", `/workspace/${doc.department}/upload-and-embed`, { token, form });
    if (!result?.success) throw new Error(`导入 ${doc.title} 失败：${result?.error}`);
    // 嵌入由后台索引 worker 完成：等任务成功后才算导入完成
    if (result.job) await waitForJob(token, doc.department, result.job.id, doc.title);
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

async function ensureToolCredentials() {
  for (const member of MEMBERS) {
    const token = await login(member.username, member.password);
    await call("PUT", `/mcp-credentials/${MCP_SERVER}`, {
      token,
      json: { credential: requireEnv(`CKB_MCP_TOKEN_${member.username.toUpperCase()}`) },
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
  await call("POST", "/admin/system-preferences", { token, json: { memory_enabled: "false" } });
  console.log("memory：已关闭");
  const userIds = await ensureUsers(token);
  console.log(`用户：${Object.keys(userIds).join(", ")}（另有管理员 ${ADMIN.username}）`);
  console.log(`MCP 服务 ${MCP_SERVER}：${await ensureMcpServer(token)}`);
  const workspaceIds = await ensureWorkspaces(token, userIds);
  console.log(`工作区：${DEPARTMENTS.map((d) => `${d.name}(${d.slug}, id=${workspaceIds[d.slug]})`).join("，")}`);
  console.log(
    `模型白名单：${DEPARTMENTS.map((d) => `${d.name} ${ALLOWED_MODELS[d.slug].map((m) => m.model).join("/")}`).join("，")}；` +
      `MCP 授权：${MCP_DEPARTMENTS.map((slug) => DEPARTMENTS.find((d) => d.slug === slug).name).join("、")} → ${MCP_SERVER}`
  );
  await ensureToolCredentials();
  console.log(`工具凭证：${MEMBERS.map((m) => m.username).join("、")} 已设置 ${MCP_SERVER} 的个人凭证`);
  console.log(`演示 API key（env/demo-keys.env）：${await ensureDemoKeys(token, userIds)}`);
  for (const line of await ensureDocuments(token)) console.log(`文档 ${line}`);
  // 用普通用户登录一次，确认口令可用
  for (const member of MEMBERS) await login(member.username, member.password);
  console.log("播种完成");
}

main().catch((e) => {
  console.error(`播种失败：${e.message}`);
  process.exit(1);
});
