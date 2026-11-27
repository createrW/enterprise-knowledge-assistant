/* eslint-env jest */
// Per-user MCP credentials and department authorization (KTD10), against an
// in-process streamable MCP server and the real shared MCP client:
// - every call carries the caller's own credential, also when the calls of two
//   users interleave on the one shared client;
// - a missing credential fails closed: the server is never contacted;
// - a workspace only gets the tools of servers it allows, and every call checks
//   membership and the allowlist again.
const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");
const crypto = require("crypto");
const { Server } = require("@modelcontextprotocol/sdk/server/index.js");
const {
  StreamableHTTPServerTransport,
} = require("@modelcontextprotocol/sdk/server/streamableHttp.js");
const {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} = require("@modelcontextprotocol/sdk/types.js");

jest.mock("pkce-challenge", () => ({
  default: async () => ({ code_verifier: "", code_challenge: "" }),
}));

const mockSecrets = new Map([
  [2, "alice-secret-credential"],
  [3, "bob-secret-credential"],
]);
const mockState = {
  allowed: ["tickets"],
  members: new Set([2, 3, 4]),
  suspended: new Set(),
  workspaceMissing: false,
};
jest.mock("../../../models/toolCallLog", () => ({
  ToolCallLog: { record: jest.fn(), redact: (v) => v, redactText: (t) => t },
}));
jest.mock("../../../models/userMcpCredential", () => ({
  UserMcpCredential: {
    secretFor: jest.fn(async (userId) => mockSecrets.get(Number(userId)) ?? null),
  },
}));
jest.mock("../../../models/user", () => ({
  User: {
    get: jest.fn(async ({ id }) => ({
      id,
      username: `user${id}`,
      role: "default",
      suspended: mockState.suspended.has(id) ? 1 : 0,
    })),
  },
}));
jest.mock("../../../models/workspace", () => ({
  Workspace: {
    get: jest.fn(async ({ id }) =>
      mockState.workspaceMissing
        ? null
        : { id, slug: "rd", allowedMcpServers: JSON.stringify(mockState.allowed) }
    ),
    getWithUser: jest.fn(async (user, { id }) =>
      mockState.members.has(user.id) ? { id, slug: "rd" } : null
    ),
  },
}));

const MCPCompatibilityLayer = require("../../../utils/MCP");
const MCPHypervisor = require("../../../utils/MCP/hypervisor");
const { redactServers } = require("../../../utils/MCP/redact");
const { checkMcpSettingsUpdate, authorizeToolCall } = require("../../../utils/MCP/access");

const fingerprint = (value) =>
  value ? crypto.createHash("sha256").update(value).digest("hex").slice(0, 8) : null;

/** Stateless MCP server whose `whoami` tool echoes which credential called it. */
function startServer() {
  const received = [];
  const httpServer = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const mcpServer = new Server(
      { name: "tickets-test", version: "1.0.0" },
      { capabilities: { tools: {} } }
    );
    const authOf = (extra) => extra?.requestInfo?.headers?.authorization ?? null;
    mcpServer.setRequestHandler(ListToolsRequestSchema, async (_r, extra) => {
      received.push({ method: "tools/list", auth: authOf(extra) });
      return { tools: [{ name: "whoami", inputSchema: { type: "object" } }] };
    });
    mcpServer.setRequestHandler(CallToolRequestSchema, async (r, extra) => {
      const auth = authOf(extra);
      received.push({ method: "tools/call", auth, args: r.params.arguments });
      // Overlap concurrent calls on the shared client.
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { content: [{ type: "text", text: `caller=${fingerprint(auth)}` }] };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on("close", () => transport.close());
    await mcpServer.connect(transport);
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
  });
  return new Promise((resolve) =>
    httpServer.listen(0, () => resolve({ httpServer, received }))
  );
}

function fakeAibitat(userId) {
  return {
    handlerProps: {
      invocation: {
        workspace: { id: 7, slug: "rd", allowedMcpServers: JSON.stringify(mockState.allowed) },
        workspace_id: 7,
        user_id: userId,
      },
      log: () => {},
    },
    introspect: () => {},
  };
}

async function loadTools(layer, aibitat) {
  const plugins = await layer.convertServerToolsToPlugins("tickets", aibitat);
  if (!plugins) return null;
  const fns = {};
  for (const p of plugins)
    p.plugin().setup({ ...aibitat, function: (def) => (fns[def.name] = def) });
  return fns;
}

describe("per-user MCP credentials and department authorization", () => {
  let storageDir;
  let layer;
  let server;
  let logs;

  beforeEach(async () => {
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-credentials-"));
    process.env.STORAGE_DIR = storageDir;
    MCPCompatibilityLayer._instance = undefined;
    MCPHypervisor._instance = undefined;
    logs = [];
    jest.spyOn(console, "log").mockImplementation((...args) => logs.push(args));
    jest.spyOn(console, "error").mockImplementation((...args) => logs.push(args));
    mockState.allowed = ["tickets"];
    mockState.members = new Set([2, 3, 4]);
    mockState.suspended = new Set();
    mockState.workspaceMissing = false;
    server = await startServer();
    fs.mkdirSync(path.join(storageDir, "plugins"), { recursive: true });
    fs.writeFileSync(
      path.join(storageDir, "plugins", "anythingllm_mcp_servers.json"),
      JSON.stringify({
        mcpServers: {
          tickets: {
            type: "streamable",
            url: `http://localhost:${server.httpServer.address().port}`,
            headers: { "X-Static": "static-config-value" },
            anythingllm: {
              credential: { mode: "per_user", header: "Authorization", scheme: "Bearer" },
              readOnlyTools: ["whoami"],
            },
          },
        },
      })
    );
    layer = new MCPCompatibilityLayer();
    await layer.bootMCPServers();
  });

  afterEach(() => {
    layer?.pruneMCPServers();
    MCPCompatibilityLayer._instance = undefined;
    MCPHypervisor._instance = undefined;
    server.httpServer.closeAllConnections();
    server.httpServer.close();
    delete process.env.STORAGE_DIR;
    fs.rmSync(storageDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  const calls = () => server.received.filter((r) => r.method === "tools/call");

  it("sends each caller's own credential, also when two users' calls interleave on the shared client", async () => {
    const alice = await loadTools(layer, fakeAibitat(2));
    const bob = await loadTools(layer, fakeAibitat(3));

    const results = await Promise.all([
      alice["tickets-whoami"].handler({ n: 1 }),
      bob["tickets-whoami"].handler({ n: 2 }),
      alice["tickets-whoami"].handler({ n: 3 }),
      bob["tickets-whoami"].handler({ n: 4 }),
    ]);

    const aliceFp = fingerprint("Bearer alice-secret-credential");
    const bobFp = fingerprint("Bearer bob-secret-credential");
    expect(results).toEqual([
      expect.stringContaining(aliceFp),
      expect.stringContaining(bobFp),
      expect.stringContaining(aliceFp),
      expect.stringContaining(bobFp),
    ]);
    const byCall = new Map(calls().map((c) => [c.args.n, c.auth]));
    expect(byCall).toEqual(
      new Map([
        [1, "Bearer alice-secret-credential"],
        [2, "Bearer bob-secret-credential"],
        [3, "Bearer alice-secret-credential"],
        [4, "Bearer bob-secret-credential"],
      ])
    );
    // Tool lists were fetched with each user's own credential too.
    const lists = server.received.filter((r) => r.method === "tools/list");
    expect(lists.map((r) => r.auth)).toEqual([
      "Bearer alice-secret-credential",
      "Bearer bob-secret-credential",
    ]);
  });

  it("fails closed without a credential: the server never sees the call", async () => {
    const fns = await loadTools(layer, fakeAibitat(4)); // member without a credential
    const text = await fns["tickets-whoami"].handler({});
    expect(text).toMatch(/needs the user's own credential for tickets/);
    expect(calls()).toEqual([]);
  });

  it("loads no tools of a server the workspace does not allow", async () => {
    mockState.allowed = [];
    expect(await loadTools(layer, fakeAibitat(2))).toBeNull();
    expect(server.received.filter((r) => r.method !== "initialize")).toEqual([]);
  });

  it("re-checks membership on every call: a member removed mid-session is refused", async () => {
    const fns = await loadTools(layer, fakeAibitat(2));
    mockState.members.delete(2);
    const text = await fns["tickets-whoami"].handler({});
    expect(text).toMatch(/not available: The user is no longer a member/);
    expect(calls()).toEqual([]);
  });

  it("re-checks the workspace allowlist on every call, e.g. for a tool kept from before", async () => {
    const fns = await loadTools(layer, fakeAibitat(3));
    mockState.allowed = ["another-server"];
    const text = await fns["tickets-whoami"].handler({});
    expect(text).toMatch(/not available: The workspace is not allowed to use tickets/);
    expect(calls()).toEqual([]);
  });

  it("re-checks that the user is active on every call: an employee suspended mid-session is refused", async () => {
    const fns = await loadTools(layer, fakeAibitat(2));
    mockState.suspended.add(2);
    expect(await authorizeToolCall({ workspace_id: 7, user_id: 2 }, "tickets")).toMatchObject({
      allowed: false,
      code: "user_inactive",
    });
    const text = await fns["tickets-whoami"].handler({});
    expect(text).toMatch(/not available: The user is not active/);
    expect(calls()).toEqual([]);
  });

  it("refuses a call whose workspace was deleted mid-session (workspace_missing)", async () => {
    const fns = await loadTools(layer, fakeAibitat(2));
    mockState.workspaceMissing = true;
    expect(await authorizeToolCall({ workspace_id: 7, user_id: 2 }, "tickets")).toMatchObject({
      allowed: false,
      code: "workspace_missing",
    });
    const text = await fns["tickets-whoami"].handler({});
    expect(text).toMatch(/not available: The workspace no longer exists/);
    expect(calls()).toEqual([]);
  });

  it("refuses an invocation without a workspace (no_workspace)", async () => {
    expect(await authorizeToolCall({ user_id: 2 }, "tickets")).toMatchObject({
      allowed: false,
      code: "no_workspace",
    });
    expect(await authorizeToolCall(null, "tickets")).toMatchObject({
      allowed: false,
      code: "no_workspace",
    });
    const aibitat = fakeAibitat(2);
    const fns = await loadTools(layer, aibitat);
    // 会话已加载工具后，调用时的 invocation 丢失工作区。
    delete aibitat.handlerProps.invocation.workspace;
    delete aibitat.handlerProps.invocation.workspace_id;
    const text = await fns["tickets-whoami"].handler({});
    expect(text).toMatch(/not available: The agent session has no workspace/);
    expect(calls()).toEqual([]);
  });

  it("never writes a credential to the logs", async () => {
    const fns = await loadTools(layer, fakeAibitat(2));
    await fns["tickets-whoami"].handler({});
    const logged = JSON.stringify(logs, (_key, value) =>
      value instanceof Error ? value.message : value
    );
    expect(logged).not.toContain("alice-secret-credential");
  });

  it("masks header and env values in the server list shown to administrators", async () => {
    const [listed] = redactServers(await layer.servers());
    expect(listed.config.headers).toEqual({ "X-Static": "********" });
    expect(JSON.stringify(listed)).not.toContain("static-config-value");
  });

  it("refuses per_user credentials on stdio servers and unknown credential modes", () => {
    const stdio = layer.writeMCPServerToConfig("local-tool", {
      command: "node",
      args: ["tool.js"],
      anythingllm: { credential: { mode: "per_user" } },
    });
    expect(stdio).toEqual({
      success: false,
      error: 'MCP server "local-tool": per_user credentials need an HTTP (sse or streamable) server',
    });
    const shared = layer.writeMCPServerToConfig("other", {
      type: "streamable",
      url: "http://localhost:1/mcp",
      anythingllm: { credential: { mode: "shared" } },
    });
    expect(shared.success).toBe(false);
    expect(layer.getCredentialConfig("tickets")).toEqual({
      mode: "per_user",
      header: "Authorization",
      scheme: "Bearer",
    });
  });

  describe("saving a workspace's MCP allowlist", () => {
    const admin = { isAdmin: true };
    const stored = { allowedMcpServers: JSON.stringify(["tickets"]) };

    it("lets only administrators change it, and ignores an unchanged list", () => {
      expect(checkMcpSettingsUpdate({}, { allowedMcpServers: ["tickets"] }, { isAdmin: false })).toMatchObject({
        status: 403,
        code: "mcp_allowlist_admin_only",
      });
      expect(checkMcpSettingsUpdate(stored, { allowedMcpServers: ["tickets"] }, { isAdmin: false })).toBeNull();
      expect(checkMcpSettingsUpdate({}, { allowedMcpServers: [] }, { isAdmin: false })).toBeNull();
      expect(checkMcpSettingsUpdate({}, { name: "rd" }, { isAdmin: false })).toBeNull();
    });

    it("accepts configured servers and refuses unknown ones or a malformed list", () => {
      expect(checkMcpSettingsUpdate({}, { allowedMcpServers: ["tickets"] }, admin)).toBeNull();
      expect(checkMcpSettingsUpdate(stored, { allowedMcpServers: [] }, admin)).toBeNull();
      expect(checkMcpSettingsUpdate({}, { allowedMcpServers: ["tickets", "nope"] }, admin)).toEqual({
        status: 400,
        code: "mcp_server_unknown",
        params: { server: "nope" },
        error: "Unknown MCP server: nope",
      });
      expect(checkMcpSettingsUpdate({}, { allowedMcpServers: "tickets" }, admin)).toMatchObject({
        status: 400,
        code: "mcp_allowlist_invalid",
      });
    });
  });
});
