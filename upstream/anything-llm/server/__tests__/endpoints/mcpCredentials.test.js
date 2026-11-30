/* eslint-env jest */
// 员工工具凭证的会话端点（KTD10）：保存时把凭证绑定到此刻 server 配置里的地址；
// 状态接口把不是给当前地址确认的凭证（手工改配置文件后、旧数据）标记为需要重新确认，
// 把配置此刻读不出来的服务标记为 unavailable（N3）。
// 这些处理函数此前只有 e2e 60 间接覆盖。
process.env.SIG_KEY = "test-signing-key-for-mcp-credential-endpoint";
process.env.SIG_SALT = "test-signing-salt-for-mcp-credential-endpoint";

const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");
const express = require("express");
const bodyParser = require("body-parser");

jest.mock("pkce-challenge", () => ({
  default: async () => ({ code_verifier: "", code_challenge: "" }),
}));

const mockDb = { rows: [], nextId: 1 };
jest.mock("../../utils/prisma", () => {
  const sameKey = (row, key) =>
    row.userId === key.userId && row.serverName === key.serverName;
  const pick = (row, select) =>
    select
      ? Object.fromEntries(
          Object.keys(select).map((field) => [field, row[field]])
        )
      : { ...row };
  return {
    user_mcp_credentials: {
      upsert: jest.fn(async ({ where, create, update }) => {
        const existing = mockDb.rows.find((row) =>
          sameKey(row, where.userId_serverName)
        );
        if (existing) return Object.assign(existing, update);
        const row = {
          id: mockDb.nextId++,
          createdAt: new Date(),
          lastUpdatedAt: new Date(),
          ...create,
        };
        mockDb.rows.push(row);
        return row;
      }),
      findMany: jest.fn(async ({ where = {}, select } = {}) =>
        mockDb.rows
          .filter(
            (row) =>
              (where.userId === undefined || row.userId === where.userId) &&
              (where.serverName?.in === undefined ||
                where.serverName.in.includes(row.serverName))
          )
          .map((row) => pick(row, select))
      ),
    },
  };
});
jest.mock("../../models/toolCallLog", () => ({
  ToolCallLog: { record: jest.fn(), redact: (v) => v, redactText: (t) => t },
}));
jest.mock("../../models/eventLogs", () => ({
  EventLogs: { logEvent: jest.fn(async () => {}) },
}));
jest.mock("../../models/user", () => ({
  User: { where: jest.fn(async () => []) },
}));
const allowing = (...names) => [
  { id: 7, slug: "rd", allowedMcpServers: JSON.stringify(names) },
];
const mockState = {
  user: { id: 2, role: "default" },
  workspaces: allowing("tickets"),
  // 在工作区查询期间执行：credentialServersFor 读完配置之后有一次异步等待，
  // 用它模拟请求处理到一半时配置文件被改动。
  duringWorkspaceLookup: null,
};
jest.mock("../../models/workspace", () => ({
  Workspace: {
    whereWithUser: jest.fn(async () => {
      mockState.duringWorkspaceLookup?.();
      return mockState.workspaces;
    }),
    where: jest.fn(async () => mockState.workspaces),
  },
}));
// 身份与角色校验由各自的中间件测试覆盖：这里放行，用户由下面的中间件注入。
jest.mock("../../utils/middleware/validatedRequest", () => ({
  validatedRequest: (_req, _res, next) => next(),
}));
jest.mock("../../utils/middleware/multiUserProtected", () => ({
  ROLES: { all: "<all>", admin: "admin" },
  flexUserRoleValid: () => (_req, _res, next) => next(),
}));

const MCPCompatibilityLayer = require("../../utils/MCP");
const MCPHypervisor = require("../../utils/MCP/hypervisor");
const { mcpCredentialEndpoints } = require("../../endpoints/mcpCredentials");

const URL_A = "http://tickets.internal/mcp";
const URL_B = "http://tickets-new.internal/mcp";
const hashOf = (url) => MCPHypervisor.serverUrlHashOf({ url });

describe("employee tool credential endpoints", () => {
  let storageDir;
  let configPath;
  let apiServer;
  let baseUrl;
  let consoleSpies;

  const writeConfig = (url, names = ["tickets"]) => {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        mcpServers: Object.fromEntries(
          names.map((name) => [
            name,
            {
              type: "streamable",
              url,
              anythingllm: {
                autoStart: false,
                credential: {
                  mode: "per_user",
                  header: "Authorization",
                  scheme: "Bearer",
                },
              },
            },
          ])
        ),
      })
    );
  };

  async function api(method, route, body) {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // 非 JSON 的响应只比较状态码
    }
    return { status: res.status, text, json };
  }

  const statusOf = async () => (await api("GET", "/mcp-credentials")).json;

  beforeEach(async () => {
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-cred-endpoint-"));
    process.env.STORAGE_DIR = storageDir;
    configPath = path.join(
      storageDir,
      "plugins",
      "anythingllm_mcp_servers.json"
    );
    MCPCompatibilityLayer._instance = undefined;
    MCPHypervisor._instance = undefined;
    consoleSpies = ["log", "error"].map((method) =>
      jest.spyOn(console, method).mockImplementation(() => {})
    );
    mockDb.rows.splice(0);
    mockState.user = { id: 2, role: "default" };
    mockState.workspaces = allowing("tickets");
    mockState.duringWorkspaceLookup = null;
    writeConfig(URL_A);

    const app = express();
    app.use(bodyParser.json());
    app.use((_req, res, next) => {
      res.locals.user = mockState.user;
      next();
    });
    mcpCredentialEndpoints(app);
    apiServer = http.createServer(app);
    await new Promise((resolve) => apiServer.listen(0, resolve));
    baseUrl = `http://localhost:${apiServer.address().port}`;
  });

  afterEach(async () => {
    apiServer.closeAllConnections();
    await new Promise((resolve) => apiServer.close(resolve));
    MCPCompatibilityLayer._instance = undefined;
    MCPHypervisor._instance = undefined;
    consoleSpies.forEach((spy) => spy.mockRestore());
    delete process.env.STORAGE_DIR;
    fs.rmSync(storageDir, { recursive: true, force: true });
  });

  it("binds a saved credential to the address currently in the config, and never echoes it", async () => {
    const saved = await api("PUT", "/mcp-credentials/tickets", {
      credential: "alice-secret",
    });

    expect(saved.status).toBe(200);
    expect(saved.json).toEqual({ configured: true, error: null });
    expect(saved.text).not.toContain("alice-secret");
    expect(mockDb.rows).toHaveLength(1);
    expect(mockDb.rows[0].serverUrlHash).toBe(hashOf(URL_A));
    expect(JSON.stringify(mockDb.rows)).not.toContain("alice-secret");
  });

  it("reports a credential as needing confirmation once the address is edited by hand, and clears that when it is saved again", async () => {
    await api("PUT", "/mcp-credentials/tickets", {
      credential: "alice-secret",
    });
    expect(await statusOf()).toEqual({
      servers: [
        expect.objectContaining({
          serverName: "tickets",
          configured: true,
          needsReconfirm: false,
          unavailable: false,
        }),
      ],
    });

    // 手工改配置文件：没有盖章任何重置时间，仍然被发现。
    writeConfig(URL_B);
    expect(
      new MCPCompatibilityLayer().toolPolicy("tickets").credentialsResetAt
    ).toBeNull();
    expect((await statusOf()).servers[0]).toMatchObject({
      configured: true,
      needsReconfirm: true,
      unavailable: false,
    });

    await api("PUT", "/mcp-credentials/tickets", {
      credential: "alice-secret",
    });
    expect(mockDb.rows[0].serverUrlHash).toBe(hashOf(URL_B));
    expect((await statusOf()).servers[0]).toMatchObject({
      configured: true,
      needsReconfirm: false,
      unavailable: false,
    });
  });

  it("reports data saved before address binding existed as needing confirmation", async () => {
    mockDb.rows.push({
      id: 99,
      userId: 2,
      serverName: "tickets",
      credential: "legacy-ciphertext",
      createdAt: new Date(),
      lastUpdatedAt: new Date(),
      serverUrlHash: null,
    });

    expect((await statusOf()).servers[0]).toMatchObject({
      configured: true,
      needsReconfirm: true,
      unavailable: false,
    });
  });

  it("stores nothing when the server configuration cannot be read", async () => {
    fs.writeFileSync(configPath, "{not json");

    const saved = await api("PUT", "/mcp-credentials/tickets", {
      credential: "alice-secret",
    });

    // 配置读不出来时没有可保存的服务，也就无从绑定地址。
    expect(saved.status).toBe(404);
    expect(mockDb.rows).toEqual([]);
  });

  it("refuses to save when the server definition exists but its address cannot be fingerprinted", async () => {
    writeConfig(URL_A);
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    config.mcpServers.tickets.url = "not a url";
    fs.writeFileSync(configPath, JSON.stringify(config));

    const saved = await api("PUT", "/mcp-credentials/tickets", {
      credential: "alice-secret",
    });

    expect(saved.status).toBe(400);
    expect(saved.json).toMatchObject({ configured: false });
    expect(saved.json.error).toMatch(/address of the tool service is unknown/);
    expect(mockDb.rows).toEqual([]);
  });

  it("keeps reporting the credential problem first when both the credential and the address are bad", async () => {
    const saved = await api("PUT", "/mcp-credentials/tickets", {
      credential: "has a space",
    });

    expect(saved.status).toBe(400);
    expect(saved.json.error).toMatch(/visible ASCII/);
    expect(mockDb.rows).toEqual([]);
  });

  it("answers 404 and stores nothing for a service the user cannot hold a credential for", async () => {
    const saved = await api("PUT", "/mcp-credentials/unknown-service", {
      credential: "alice-secret",
    });

    expect(saved.status).toBe(404);
    expect(saved.json).toEqual({
      configured: false,
      error: "No such tool service.",
    });
    expect(mockDb.rows).toEqual([]);
  });

  // 状态接口先读一遍配置列出服务，随后逐个读取 toolPolicy。两次读取之间配置被改坏、
  // 或服务被删掉时，这个服务的调用会被 mcp_config_unavailable 拒绝，列表不能再把它显示成可用（N3）。
  describe("when the configuration of a service goes away while the list is being built", () => {
    const save = (serverName) =>
      api("PUT", `/mcp-credentials/${serverName}`, {
        credential: "alice-secret",
      });

    it.each([
      [
        "the file stops parsing",
        () => fs.writeFileSync(configPath, "{not json"),
      ],
      [
        "the service is removed from it",
        () => fs.writeFileSync(configPath, JSON.stringify({ mcpServers: {} })),
      ],
    ])(
      "marks the service unavailable instead of presenting it as ready: %s",
      async (_reason, breakConfig) => {
        await save("tickets");
        mockState.duringWorkspaceLookup = breakConfig;

        const listed = await api("GET", "/mcp-credentials");

        expect(listed.status).toBe(200);
        expect(listed.json.servers).toEqual([
          expect.objectContaining({
            serverName: "tickets",
            configured: true,
            needsReconfirm: false,
            unavailable: true,
          }),
        ]);
        expect(listed.text).not.toContain("alice-secret");
      }
    );

    it("marks only the service whose configuration went away", async () => {
      writeConfig(URL_A, ["tickets", "wiki"]);
      mockState.workspaces = allowing("tickets", "wiki");
      await save("tickets");
      mockState.duringWorkspaceLookup = () => writeConfig(URL_A, ["tickets"]);

      const listed = await api("GET", "/mcp-credentials");

      expect(listed.json.servers).toEqual([
        expect.objectContaining({
          serverName: "tickets",
          configured: true,
          needsReconfirm: false,
          unavailable: false,
        }),
        expect.objectContaining({
          serverName: "wiki",
          configured: false,
          needsReconfirm: false,
          unavailable: true,
        }),
      ]);
    });
  });
});
