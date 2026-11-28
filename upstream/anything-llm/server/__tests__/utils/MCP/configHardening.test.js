/* eslint-env jest */
// U6：MCP 配置严格读取（缺失或损坏时授权读取一律拒绝、写入不覆盖损坏的文件）、
// 读取有缓存且写入后立即失效、凭证请求头不能使用保留前缀；删除 server 时删除员工凭证，
// 修改 URL 时记录凭证重置时间。
const fs = require("fs");
const os = require("os");
const path = require("path");

jest.mock("pkce-challenge", () => ({
  default: async () => ({ code_verifier: "", code_challenge: "" }),
}));
jest.mock("../../../models/userMcpCredential", () => ({
  UserMcpCredential: { removeForServer: jest.fn(async () => 2) },
}));

const MCPHypervisor = require("../../../utils/MCP/hypervisor");
const MCPCompatibilityLayer = require("../../../utils/MCP");
const { UserMcpCredential } = require("../../../models/userMcpCredential");

let storageDir;
let configPath;
let logSpy;

function writeConfig(content) {
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(
    configPath,
    typeof content === "string" ? content : JSON.stringify(content, null, 2)
  );
}

const ticketsServer = (extra = {}) => ({
  type: "sse",
  url: "http://mock-mcp:8090/sse",
  anythingllm: {
    autoStart: false,
    credential: { mode: "per_user", header: "Authorization", scheme: "Bearer" },
    readOnlyTools: ["ticket_lookup"],
    ...extra,
  },
});

beforeEach(() => {
  jest.clearAllMocks();
  storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-config-"));
  process.env.STORAGE_DIR = storageDir;
  configPath = path.join(storageDir, "plugins", "anythingllm_mcp_servers.json");
  // 两个类各有自己的单例：都要重置，新实例才会用本测试的存储目录。
  MCPCompatibilityLayer._instance = undefined;
  MCPHypervisor._instance = undefined;
  logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  MCPCompatibilityLayer._instance = undefined;
  MCPHypervisor._instance = undefined;
  logSpy.mockRestore();
  fs.rmSync(storageDir, { recursive: true, force: true });
  delete process.env.STORAGE_DIR;
});

describe("strict configuration reads (tools-10)", () => {
  it("builds the tool policy from the config", () => {
    writeConfig({ mcpServers: { tickets: ticketsServer({ timeout: 9 }) } });
    const policy = new MCPCompatibilityLayer().toolPolicy("tickets");
    expect(policy).toMatchObject({
      credentialConfig: {
        mode: "per_user",
        header: "Authorization",
        scheme: "Bearer",
      },
      readOnlyTools: ["ticket_lookup"],
      suppressedTools: [],
      timeoutMs: 9000,
      credentialsResetAt: null,
    });
  });

  it.each([
    ["is not JSON", "{not json"],
    ["has no mcpServers object", JSON.stringify({ servers: [] })],
  ])("refuses tool policies when the config %s", (_label, content) => {
    writeConfig({ mcpServers: { tickets: ticketsServer() } });
    const layer = new MCPCompatibilityLayer();
    writeConfig(content);
    expect(() => layer.toolPolicy("tickets")).toThrow(/MCP configuration file/);
    // 管理界面仍能打开：列表为空而不是报错。
    expect(layer.mcpServerConfigs).toEqual([]);
  });

  it("refuses a server that is no longer configured", () => {
    writeConfig({ mcpServers: {} });
    expect(() => new MCPCompatibilityLayer().toolPolicy("tickets")).toThrow(
      /no longer configured/
    );
  });

  it("does not overwrite a damaged config when saving", () => {
    writeConfig({ mcpServers: {} });
    const layer = new MCPCompatibilityLayer();
    writeConfig("{damaged");
    const result = layer.writeMCPServerToConfig("wiki", ticketsServer());
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/cannot be parsed/);
    expect(fs.readFileSync(configPath, "utf8")).toBe("{damaged");
  });

  it("caches parsed config and sees its own writes immediately", () => {
    writeConfig({ mcpServers: { tickets: ticketsServer() } });
    const layer = new MCPCompatibilityLayer();
    const readSpy = jest.spyOn(fs, "readFileSync");
    try {
      layer.toolPolicy("tickets");
      layer.toolPolicy("tickets");
      const reads = readSpy.mock.calls.filter(
        ([file]) => file === configPath
      ).length;
      expect(reads).toBeLessThanOrEqual(1);
      layer.updateSuppressedTools("tickets", "ticket_lookup", false);
      expect(layer.toolPolicy("tickets").suppressedTools).toEqual([
        "ticket_lookup",
      ]);
    } finally {
      readSpy.mockRestore();
    }
  });
});

describe("credential header rules", () => {
  it.each([
    [
      "the reserved X-AnythingLLM- prefix",
      { header: "X-AnythingLLM-User" },
      /reserved/,
    ],
    [
      "a header name with a space",
      { header: "Auth Token" },
      /HTTP header name/,
    ],
    [
      "a scheme with a space",
      { header: "Authorization", scheme: "Bearer token" },
      /single word/,
    ],
  ])("refuses %s when saving", (_label, credential, message) => {
    writeConfig({ mcpServers: {} });
    const result = new MCPCompatibilityLayer().writeMCPServerToConfig(
      "tickets",
      ticketsServer({ credential: { mode: "per_user", ...credential } })
    );
    expect(result.success).toBe(false);
    expect(result.error).toMatch(message);
  });
});

describe("credential lifecycle with the server definition (tools-14)", () => {
  it("deleting a server deletes the employees' credentials for it first", async () => {
    writeConfig({ mcpServers: { tickets: ticketsServer() } });
    const result = await new MCPCompatibilityLayer().deleteServer("tickets");
    expect(result.success).toBe(true);
    expect(UserMcpCredential.removeForServer).toHaveBeenCalledWith("tickets");
    expect(JSON.parse(fs.readFileSync(configPath, "utf8")).mcpServers).toEqual(
      {}
    );
  });

  it("keeps the server when its credentials cannot be removed", async () => {
    writeConfig({ mcpServers: { tickets: ticketsServer() } });
    UserMcpCredential.removeForServer.mockRejectedValueOnce(
      new Error("SQLITE_BUSY")
    );
    const result = await new MCPCompatibilityLayer().deleteServer("tickets");
    expect(result.success).toBe(false);
    expect(
      Object.keys(JSON.parse(fs.readFileSync(configPath, "utf8")).mcpServers)
    ).toEqual(["tickets"]);
  });

  it("changing the URL marks earlier credentials for reconfirmation; other edits keep the mark", async () => {
    writeConfig({ mcpServers: { tickets: ticketsServer() } });
    const layer = new MCPCompatibilityLayer();
    const moved = await layer.saveServer(
      "tickets",
      { ...ticketsServer(), url: "http://new-host:8090/sse" },
      { create: false }
    );
    expect(moved.success).toBe(true);
    const resetAt = layer.toolPolicy("tickets").credentialsResetAt;
    expect(resetAt).toBeInstanceOf(Date);

    await layer.saveServer(
      "tickets",
      { ...ticketsServer({ timeout: 30 }), url: "http://new-host:8090/sse" },
      { create: false }
    );
    expect(layer.toolPolicy("tickets").credentialsResetAt).toEqual(resetAt);
  });
});
