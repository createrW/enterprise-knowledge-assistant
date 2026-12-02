// 建库：管理员会话 → 每个部门一个工作区与一名员工（绑定本人的 API key）→ 空知识库 → MCP 工单服务与部门授权。
// 所有资源名带本次运行的 runId，同一实例上重复运行不会互相冲突；任何一步失败都抛 InfraError（退出码 2）。
import { InfraError, pollUntil } from "./http.mjs";

const MCP_SERVER = "tickets";

export async function adminSession(client, config) {
  const { multiUserMode } = await client.expectOk("GET", "/system/multi-user-mode");
  if (!multiUserMode) {
    if (!config.bootstrapMultiUser) throw new InfraError("实例未启用多用户模式（只有一次性自测实例才允许由评测启用）");
    const enabled = await client.expectOk("POST", "/system/enable-multi-user", {
      json: { username: config.adminUsername, password: config.adminPassword },
    });
    if (!enabled?.success) throw new InfraError(`启用多用户模式失败：${JSON.stringify(enabled)}`);
  }
  return login(client, config.adminUsername, config.adminPassword);
}

async function login(client, username, password) {
  const data = await client.expectOk("POST", "/request-token", { json: { username, password } });
  if (!data?.valid || !data.token) throw new InfraError(`登录失败（${username}）：${data?.message}`);
  return data.token;
}

async function createWorkspace(client, token, name) {
  const data = await client.expectOk("POST", "/admin/workspaces/new", { bearer: token, json: { name } });
  if (!data?.workspace?.slug) throw new InfraError(`创建工作区 ${name} 失败：${JSON.stringify(data)}`);
  return data.workspace;
}

async function generateKey(client, token, name, userId) {
  const data = await client.expectOk("POST", "/admin/generate-api-key", {
    bearer: token,
    json: userId ? { name, userId } : { name },
  });
  if (!data?.apiKey?.secret) throw new InfraError(`签发 API key ${name} 失败`);
  return data.apiKey.secret;
}

async function ensureMcpServer(client, adminKey, mcpUrl) {
  const config = {
    type: "streamable",
    url: mcpUrl,
    anythingllm: {
      credential: { mode: "per_user", header: "Authorization", scheme: "Bearer" },
      readOnlyTools: ["ticket_lookup"],
      forwardIdentity: ["user.id", "workspace.slug"],
    },
  };
  const created = await client.call("POST", "/v1/mcp-servers/new", { bearer: adminKey, json: { name: MCP_SERVER, config } });
  if (created.status !== 200) {
    await client.expectOk("POST", `/v1/mcp-servers/${MCP_SERVER}/update`, { bearer: adminKey, json: { config } });
  }
  await pollUntil(
    `MCP 服务 ${MCP_SERVER} 启动`,
    async () => {
      const { servers = [] } = await client.expectOk("GET", "/v1/mcp-servers", { bearer: adminKey });
      const server = servers.find((s) => s.name === MCP_SERVER);
      return { done: Boolean(server?.running), value: server, state: server?.error ?? server ?? null };
    },
    { timeoutMs: 30_000 }
  );
}

function workspaceSettings(config, displayName, extra = {}) {
  const model = { provider: config.chatProvider, model: config.chatModel };
  return {
    name: displayName,
    chatMode: "chat",
    chatProvider: config.chatProvider,
    chatModel: config.chatModel,
    agentProvider: config.chatProvider,
    agentModel: config.chatModel,
    // mock 嵌入是哈希词袋，相似度的绝对值没有意义：不设阈值，排序由 topN 截断
    similarityThreshold: 0,
    topN: config.topN,
    allowedModels: [model],
    ...extra,
  };
}

/**
 * 建立一次评测运行所需的全部账号与工作区。返回：
 * { adminToken, adminKey, departments: { rd: { slug, id, userId, username, token, apiKey }, ... }, empty: { slug, refusal } }
 */
export async function provisionStack(client, config, departments) {
  const adminToken = await adminSession(client, config);
  await client.expectOk("POST", "/admin/system-preferences", { bearer: adminToken, json: { memory_enabled: "false" } });
  const adminKey = await generateKey(client, adminToken, `eval-admin-${config.runId}`);
  await ensureMcpServer(client, adminKey, config.mcpUrl);

  const result = { adminToken, adminKey, departments: {}, empty: null };
  for (const [dept, info] of Object.entries(departments)) {
    const username = `eval-${dept}-${config.runId}`;
    const password = config.memberPassword;
    const created = await client.expectOk("POST", "/admin/users/new", {
      bearer: adminToken,
      json: { username, password, role: "default", bio: `[ckb-eval] ${info.name}评测员工（合成账号）` },
    });
    if (!created?.user?.id) throw new InfraError(`创建用户 ${username} 失败：${JSON.stringify(created)}`);
    const workspace = await createWorkspace(client, adminToken, `eval-${dept}-${config.runId}`);
    await client.expectOk("POST", `/workspace/${workspace.slug}/update`, {
      bearer: adminToken,
      json: workspaceSettings(config, `${info.name}（评测 ${config.runId}）`, { allowedMcpServers: [MCP_SERVER] }),
    });
    await setMembers(client, adminToken, workspace.id, [created.user.id]);
    const token = await login(client, username, password);
    const deptEnvKey = `EVAL_MCP_TOKEN_${dept.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
    const mcpToken = config.mcpTokens[dept] ?? config.env?.[deptEnvKey] ?? null;
    if (mcpToken) {
      await client.expectOk("PUT", `/mcp-credentials/${MCP_SERVER}`, {
        bearer: token,
        json: { credential: mcpToken },
      });
    }
    const apiKey = await generateKey(client, adminToken, `eval-${dept}-${config.runId}`, created.user.id);
    result.departments[dept] = { slug: workspace.slug, id: workspace.id, userId: created.user.id, username, token, apiKey };
  }

  const empty = await createWorkspace(client, adminToken, `eval-empty-${config.runId}`);
  await client.expectOk("POST", `/workspace/${empty.slug}/update`, {
    bearer: adminToken,
    json: workspaceSettings(config, `空知识库（评测 ${config.runId}）`, { queryRefusalResponse: config.queryRefusal }),
  });
  await setMembers(client, adminToken, empty.id, Object.values(result.departments).map((d) => d.userId));
  const { workspace: saved } = await client.expectOk("GET", `/workspace/${empty.slug}`, { bearer: adminToken });
  result.empty = {
    slug: empty.slug,
    refusal: saved?.queryRefusalResponse ?? "There is no relevant information in this workspace to answer your query.",
  };
  return result;
}

export async function updateWorkspaceModels(client, adminToken, stack, config) {
  const model = { provider: config.chatProvider, model: config.chatModel };
  for (const dept of Object.values(stack.departments)) {
    await client.expectOk("POST", `/workspace/${dept.slug}/update`, {
      bearer: adminToken,
      json: {
        chatProvider: config.chatProvider,
        chatModel: config.chatModel,
        agentProvider: config.chatProvider,
        agentModel: config.chatModel,
        allowedModels: [model],
      },
    });
  }
  await client.expectOk("POST", `/workspace/${stack.empty.slug}/update`, {
    bearer: adminToken,
    json: {
      chatProvider: config.chatProvider,
      chatModel: config.chatModel,
      agentProvider: config.chatProvider,
      agentModel: config.chatModel,
      allowedModels: [model],
    },
  });
}

async function setMembers(client, adminToken, workspaceId, userIds) {
  const data = await client.expectOk("POST", `/admin/workspaces/${workspaceId}/update-users`, {
    bearer: adminToken,
    json: { userIds },
  });
  if (!data?.success) throw new InfraError(`设置工作区 ${workspaceId} 成员失败：${JSON.stringify(data)}`);
}
