const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");
const {
  Server: MCPTestServer,
} = require("@modelcontextprotocol/sdk/server/index.js");
const {
  SSEServerTransport,
} = require("@modelcontextprotocol/sdk/server/sse.js");
const {
  ListToolsRequestSchema,
} = require("@modelcontextprotocol/sdk/types.js");

// pkce-challenge (used by the MCP SDK's OAuth support, which these tests
// never exercise) is ESM-only under the hood and cannot be loaded by jest
// without --experimental-vm-modules.
jest.mock("pkce-challenge", () => ({
  default: async () => ({ code_verifier: "", code_challenge: "" }),
}));

const MCPHypervisor = require("../../../utils/MCP/hypervisor");

/**
 * Minimal in-process SSE MCP server so the hypervisor has something real
 * to connect to. GET opens the event stream, POST /messages carries the
 * JSON-RPC messages.
 */
function startSSETestServer() {
  const transports = {};
  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET") {
      const transport = new SSEServerTransport("/messages", res);
      transports[transport.sessionId] = transport;
      const mcpServer = new MCPTestServer(
        { name: "test-sse-server", version: "1.0.0" },
        { capabilities: { tools: {} } }
      );
      mcpServer.setRequestHandler(ListToolsRequestSchema, async () => ({
        tools: [],
      }));
      await mcpServer.connect(transport);
      return;
    }

    if (req.method === "POST" && url.pathname === "/messages") {
      const transport = transports[url.searchParams.get("sessionId")];
      if (!transport) {
        res.writeHead(400).end();
        return;
      }
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () =>
        transport.handlePostMessage(req, res, JSON.parse(body))
      );
      return;
    }

    res.writeHead(404).end();
  });

  return new Promise((resolve) =>
    httpServer.listen(0, () => resolve(httpServer))
  );
}

describe("MCPHypervisor server definition parsing & validation", () => {
  let storageDir;
  let hypervisor;

  beforeEach(() => {
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-hypervisor-"));
    process.env.STORAGE_DIR = storageDir;
    MCPHypervisor._instance = undefined;
    jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    if (hypervisor) hypervisor.pruneMCPServers();
    MCPHypervisor._instance = undefined;
    hypervisor = undefined;
    delete process.env.STORAGE_DIR;
    fs.rmSync(storageDir, { recursive: true, force: true });
    jest.restoreAllMocks();
  });

  function bootWithConfig(servers) {
    fs.mkdirSync(path.join(storageDir, "plugins"), { recursive: true });
    fs.writeFileSync(
      path.join(storageDir, "plugins", "anythingllm_mcp_servers.json"),
      JSON.stringify({ mcpServers: servers }, null, 2)
    );
    hypervisor = new MCPHypervisor();
    return hypervisor.bootMCPServers();
  }

  it("assumes SSE for a url-only server definition (issue #5917)", async () => {
    const sseServer = await startSSETestServer();
    const port = sseServer.address().port;

    try {
      const results = await bootWithConfig({
        "url-only": { url: `http://localhost:${port}` },
      });
      expect(results["url-only"].status).toBe("success");
    } finally {
      if (typeof sseServer.closeAllConnections === "function")
        sseServer.closeAllConnections();
      sseServer.close();
    }
  });

  it("rejects an explicit unknown type value", async () => {
    const results = await bootWithConfig({
      "bogus-type": { type: "websocket", url: "http://localhost:1/mcp" },
    });
    expect(results["bogus-type"].status).toBe("failed");
    expect(results["bogus-type"].message).toMatch(
      /type must have sse or streamable value/
    );
  });

  it("rejects an http type definition without a url", async () => {
    const results = await bootWithConfig({
      "missing-url": { type: "sse" },
    });
    expect(results["missing-url"].status).toBe("failed");
    expect(results["missing-url"].message).toMatch(/missing required "url"/);
  });

  it("rejects an http type definition with an invalid url", async () => {
    const results = await bootWithConfig({
      "bad-url": { type: "streamable", url: "not a url" },
    });
    expect(results["bad-url"].status).toBe("failed");
    expect(results["bad-url"].message).toMatch(/invalid URL/);
  });

  it("rejects a definition with neither command nor url", async () => {
    const results = await bootWithConfig({
      "empty-def": {},
    });
    expect(results["empty-def"].status).toBe("failed");
    expect(results["empty-def"].message).toMatch(/command or url is required/);
  });

  it("rejects a stdio definition with non-array args", async () => {
    const results = await bootWithConfig({
      "bad-args": { command: "node", args: "not-an-array" },
    });
    expect(results["bad-args"].status).toBe("failed");
    expect(results["bad-args"].message).toMatch(/args must be an array/);
  });
});

describe("MCP transport logging (tools-1)", () => {
  let storageDir;

  beforeEach(() => {
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-transport-log-"));
    process.env.STORAGE_DIR = storageDir;
    MCPHypervisor._instance = undefined;
  });

  afterEach(() => {
    MCPHypervisor._instance = undefined;
    fs.rmSync(storageDir, { recursive: true, force: true });
    delete process.env.STORAGE_DIR;
  });

  it("logs only the method and request id of each JSON-RPC message, never its body", async () => {
    let hypervisor;
    const sseServer = await startSSETestServer();
    const port = sseServer.address().port;
    const lines = [];
    const logSpy = jest
      .spyOn(console, "log")
      .mockImplementation((...args) => lines.push(args.map(String).join(" ")));
    try {
      const pluginsDir = path.join(storageDir, "plugins");
      fs.mkdirSync(pluginsDir, { recursive: true });
      fs.writeFileSync(
        path.join(pluginsDir, "anythingllm_mcp_servers.json"),
        JSON.stringify({
          mcpServers: { quiet: { url: `http://localhost:${port}` } },
        })
      );
      hypervisor = new MCPHypervisor();
      const results = await hypervisor.bootMCPServers();
      expect(results.quiet.status).toBe("success");

      const transport = lines.filter((line) =>
        line.includes("Transport message")
      );
      expect(transport.length).toBeGreaterThan(0);
      for (const line of transport) {
        expect(line).toMatch(/method=\S+ id=\S+/);
        expect(line).not.toMatch(
          /jsonrpc|"result"|protocolVersion|\[object Object\]/
        );
      }
    } finally {
      // 先断开客户端，避免测试结束后 SSE 客户端还在重连并写日志。
      hypervisor?.pruneMCPServers();
      logSpy.mockRestore();
      if (typeof sseServer.closeAllConnections === "function")
        sseServer.closeAllConnections();
      sseServer.close();
    }
  });
});

describe("server address fingerprint", () => {
  const hashOf = (url) => MCPHypervisor.serverUrlHashOf({ url });

  it("is 64 lowercase hex characters", () => {
    expect(hashOf("http://tickets.internal/mcp")).toMatch(/^[0-9a-f]{64}$/);
  });

  it.each([
    [
      "protocol and host case, and the default port",
      "HTTP://Tickets.Internal:80/mcp",
      "http://tickets.internal/mcp",
    ],
    [
      "a missing trailing slash on the bare origin",
      "http://tickets.internal",
      "http://tickets.internal/",
    ],
    [
      "a fragment, which is never sent",
      "http://tickets.internal/mcp#section",
      "http://tickets.internal/mcp",
    ],
  ])("ignores %s", (_label, a, b) => {
    expect(hashOf(a)).toBe(hashOf(b));
  });

  it.each([
    ["the host", "http://other.internal/mcp"],
    ["the port", "http://tickets.internal:8090/mcp"],
    ["the protocol", "https://tickets.internal/mcp"],
    ["the path", "http://tickets.internal/mcp2"],
    ["a trailing slash on a path", "http://tickets.internal/mcp/"],
    ["the query string", "http://tickets.internal/mcp?tenant=a"],
  ])("tells %s apart", (_label, other) => {
    expect(hashOf(other)).not.toBe(hashOf("http://tickets.internal/mcp"));
  });

  it("is null when there is no usable address", () => {
    expect(MCPHypervisor.serverUrlHashOf({ command: "node" })).toBeNull();
    expect(MCPHypervisor.serverUrlHashOf({ url: 42 })).toBeNull();
    expect(MCPHypervisor.serverUrlHashOf({ url: "not a url" })).toBeNull();
    expect(MCPHypervisor.serverUrlHashOf(undefined)).toBeNull();
  });
});
