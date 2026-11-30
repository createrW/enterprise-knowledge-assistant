/* eslint-env jest */
// S1：员工的工具凭证绑定到确认它时 MCP server 的地址。发现（tools/list）与执行（tools/call）
// 按同一套规则处理：不是给当前地址确认的凭证（地址变更之前保存的、手工改配置文件后的、
// 没有地址的旧数据）既不随 tools/list 也不随 tools/call 发出，员工重新保存之后恢复。
//
// 这里不 mock 版本判断本身：进程内的 streamable MCP server（旧地址 A、新地址 B）、真实的共享
// MCP client、真实的 UserMcpCredential（内存版 prisma）和真实的 saveServer 一起运行。
// 只 mock secretFor 的话，版本策略根本不会被执行到。
process.env.SIG_KEY = "test-signing-key-for-credential-version";
process.env.SIG_SALT = "test-signing-salt-for-credential-version";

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

// 内存版 user_mcp_credentials。lastUpdatedAt 由测试直接设置，不依赖墙钟的先后；
// gate 让一次凭证读取停在 findUnique，用来模拟它与地址变更交错。
const mockDb = { rows: [], nextId: 1, gate: null };
jest.mock("../../../utils/prisma", () => {
  const pick = (row, select) =>
    select
      ? Object.fromEntries(
          Object.keys(select).map((field) => [field, row[field]])
        )
      : { ...row };
  const sameKey = (row, key) =>
    row.userId === key.userId && row.serverName === key.serverName;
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
      findUnique: jest.fn(async ({ where }) => {
        if (mockDb.gate) {
          mockDb.gate.entered();
          await mockDb.gate.opened;
        }
        return (
          mockDb.rows.find((row) => sameKey(row, where.userId_serverName)) ??
          null
        );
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
jest.mock("../../../models/toolCallLog", () => ({
  ToolCallLog: {
    record: jest.fn(),
    redact: (v) => v,
    redactText: (t) => t,
    // 审批卡展示脱敏后的参数：等待审批的调用（9.1）会用到它。
    maskSecrets: (v) => v,
  },
}));
// 部门授权与成员关系由 credentials.test.js 覆盖：这里所有用户都是成员且未被停用。
jest.mock("../../../models/user", () => ({
  User: {
    get: jest.fn(async ({ id }) => ({
      id,
      username: `user${id}`,
      role: "default",
      suspended: 0,
    })),
  },
}));
jest.mock("../../../models/workspace", () => ({
  Workspace: {
    get: jest.fn(async ({ id }) => ({
      id,
      slug: "rd",
      allowedMcpServers: JSON.stringify(["tickets"]),
    })),
    getWithUser: jest.fn(async (_user, { id }) => ({ id, slug: "rd" })),
  },
}));

const MCPCompatibilityLayer = require("../../../utils/MCP");
const MCPHypervisor = require("../../../utils/MCP/hypervisor");
const { UserMcpCredential } = require("../../../models/userMcpCredential");
const { ToolCallLog } = require("../../../models/toolCallLog");

const ALICE = 2;
const BOB = 3;
const CAROL = 4;
const DAVE = 5;
const ERIN = 6;

const fingerprint = (value) =>
  value
    ? crypto.createHash("sha256").update(value).digest("hex").slice(0, 8)
    : null;

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

/**
 * 等到 n 个请求同时到达才一起放行：并发重叠由屏障保证，不靠睡眠。
 * 到不齐时抛出带数量的错误，而不是让测试挂到超时。
 */
function barrier(n) {
  let arrived = 0;
  const open = deferred();
  return {
    async arrive() {
      if (++arrived >= n) open.resolve();
      let timer;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`barrier: ${arrived}/${n} requests arrived`)),
          3000
        );
      });
      try {
        await Promise.race([open.promise, timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * 无状态 streamable MCP server。每个请求都记下调用者的凭证头与转发的用户 id，
 * 所以并发时也能把"哪个用户的请求带了哪个凭证"对应起来。
 * `hold[method]` 设置屏障后，该方法的请求要等齐才返回。
 */
function startServer() {
  const received = [];
  const hold = { "tools/list": null, "tools/call": null };
  const httpServer = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const mcpServer = new Server(
      { name: "tickets-test", version: "1.0.0" },
      { capabilities: { tools: {} } }
    );
    const record = (method, extra, args) => {
      const headers = { ...(extra?.requestInfo?.headers ?? {}) };
      received.push({
        method,
        userId: headers["x-anythingllm-user-id"] ?? null,
        auth: headers.authorization ?? null,
        args,
        headers,
      });
      return headers.authorization ?? null;
    };
    mcpServer.setRequestHandler(ListToolsRequestSchema, async (_r, extra) => {
      record("tools/list", extra);
      await hold["tools/list"]?.arrive();
      return { tools: [{ name: "whoami", inputSchema: { type: "object" } }] };
    });
    mcpServer.setRequestHandler(CallToolRequestSchema, async (r, extra) => {
      const auth = record("tools/call", extra, r.params.arguments);
      await hold["tools/call"]?.arrive();
      return {
        content: [{ type: "text", text: `caller=${fingerprint(auth)}` }],
      };
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => transport.close());
    await mcpServer.connect(transport);
    await transport.handleRequest(
      req,
      res,
      body ? JSON.parse(body) : undefined
    );
  });
  return new Promise((resolve) =>
    httpServer.listen(0, () =>
      resolve({
        httpServer,
        received,
        hold,
        url: `http://localhost:${httpServer.address().port}`,
      })
    )
  );
}

const serverConfig = (url, extra = {}) => ({
  type: "streamable",
  url,
  anythingllm: {
    credential: { mode: "per_user", header: "Authorization", scheme: "Bearer" },
    readOnlyTools: ["whoami"],
    // 转发用户 id：让服务端能把每个请求（含 tools/list）对应到发起它的用户。
    forwardIdentity: ["user.id"],
    ...extra,
  },
});

function fakeAibitat(userId) {
  return {
    handlerProps: {
      invocation: {
        workspace: {
          id: 7,
          slug: "rd",
          allowedMcpServers: JSON.stringify(["tickets"]),
        },
        workspace_id: 7,
        user_id: userId,
      },
      log: () => {},
    },
    introspect: () => {},
  };
}

async function loadTools(layer, userId, aibitat = fakeAibitat(userId)) {
  const plugins = await layer.convertServerToolsToPlugins("tickets", aibitat);
  if (!plugins) return null;
  const fns = {};
  for (const p of plugins)
    p.plugin().setup({ ...aibitat, function: (def) => (fns[def.name] = def) });
  return fns;
}

const whoami = (fns, args = {}) => fns["tickets-whoami"].handler(args);
const listsOf = (server) =>
  server.received
    .filter((r) => r.method === "tools/list")
    .map(({ userId, auth }) => ({ userId, auth }));
const callsOf = (server) =>
  server.received.filter((r) => r.method === "tools/call");
const rowOf = (userId) =>
  mockDb.rows.find((r) => r.userId === userId && r.serverName === "tickets");

describe("MCP credentials after the server address changed (S1)", () => {
  const MINUTE = 60_000;
  let storageDir;
  let configPath;
  let layer;
  let oldAddress;
  let newAddress;
  let logs;
  let logSpy;
  let errorSpy;

  const moveServer = async (url, extra = {}) =>
    expect(
      await layer.saveServer("tickets", serverConfig(url, extra), {
        create: false,
      })
    ).toMatchObject({ success: true, running: true });

  const editAddress = (url) =>
    fs.writeFileSync(
      configPath,
      JSON.stringify({ mcpServers: { tickets: serverConfig(url) } })
    );

  /**
   * 与真实端点一样，凭证绑定到保存时配置里的地址（serverUrlHash 可以显式指定）。
   * agedMs：把保存时间改到过去，表示"早在地址变更之前就保存了"。
   */
  async function saveCredential(
    userId,
    secret,
    { agedMs = 0, serverUrlHash = layer.toolPolicy("tickets").urlHash } = {}
  ) {
    expect(
      await UserMcpCredential.set(userId, "tickets", secret, { serverUrlHash })
    ).toEqual({ ok: true, error: null });
    if (agedMs) rowOf(userId).lastUpdatedAt = new Date(Date.now() - agedMs);
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    storageDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "mcp-credential-version-")
    );
    process.env.STORAGE_DIR = storageDir;
    configPath = path.join(
      storageDir,
      "plugins",
      "anythingllm_mcp_servers.json"
    );
    MCPCompatibilityLayer._instance = undefined;
    MCPHypervisor._instance = undefined;
    logs = [];
    logSpy = jest
      .spyOn(console, "log")
      .mockImplementation((...a) => logs.push(a));
    errorSpy = jest
      .spyOn(console, "error")
      .mockImplementation((...a) => logs.push(a));
    mockDb.rows.splice(0);
    mockDb.gate = null;
    oldAddress = await startServer();
    newAddress = await startServer();
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(
      configPath,
      JSON.stringify({ mcpServers: { tickets: serverConfig(oldAddress.url) } })
    );
    layer = new MCPCompatibilityLayer();
    await layer.bootMCPServers();
  });

  afterEach(() => {
    layer?.pruneMCPServers();
    MCPCompatibilityLayer._instance = undefined;
    MCPHypervisor._instance = undefined;
    for (const server of [oldAddress, newAddress]) {
      server.httpServer.closeAllConnections();
      server.httpServer.close();
    }
    logSpy.mockRestore();
    errorSpy.mockRestore();
    delete process.env.STORAGE_DIR;
    fs.rmSync(storageDir, { recursive: true, force: true });
  });

  it("tools/list withholds a credential saved before the address change and still lists the tools", async () => {
    await saveCredential(ALICE, "alice-old-secret", { agedMs: MINUTE });

    // 对照：地址变更之前，员工本人的凭证照常随 tools/list 发出。
    expect(await loadTools(layer, ALICE)).not.toBeNull();
    expect(listsOf(oldAddress)).toEqual([
      { userId: String(ALICE), auth: "Bearer alice-old-secret" },
    ]);

    await moveServer(newAddress.url);
    const fns = await loadTools(layer, ALICE);

    expect(fns).toHaveProperty(["tickets-whoami"]);
    expect(listsOf(newAddress)).toEqual([
      { userId: String(ALICE), auth: null },
    ]);
    expect(JSON.stringify(newAddress.received)).not.toContain(
      "alice-old-secret"
    );
    expect(JSON.stringify(logs)).not.toContain("alice-old-secret");
  });

  it("tools/call refuses that credential too: the new address never sees the call", async () => {
    await saveCredential(BOB, "bob-old-secret", { agedMs: MINUTE });
    // 会话在地址变更之前就加载了工具。
    const fns = await loadTools(layer, BOB);
    expect(await whoami(fns)).toBe(
      `caller=${fingerprint("Bearer bob-old-secret")}`
    );
    oldAddress.received.splice(0);

    await moveServer(newAddress.url);
    const text = await whoami(fns);

    expect(text).toMatch(
      /must be confirmed again because the server address changed/
    );
    expect(callsOf(newAddress)).toEqual([]);
    expect(callsOf(oldAddress)).toEqual([]);
    expect(ToolCallLog.record).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "credential_missing", userId: BOB })
    );
  });

  it("re-saving restores both phases for that user only, and the next address change resets it again", async () => {
    await saveCredential(ALICE, "alice-old-secret", { agedMs: MINUTE });
    await saveCredential(BOB, "bob-old-secret", { agedMs: MINUTE });
    await saveCredential(DAVE, "dave-old-secret", { agedMs: MINUTE });
    await moveServer(newAddress.url);

    // alice 换了新值，bob 原样再保存一次：重新确认的是"保存"这个动作，不是值有没有变。
    await saveCredential(ALICE, "alice-new-secret");
    await saveCredential(BOB, "bob-old-secret");

    const alice = await loadTools(layer, ALICE);
    const bob = await loadTools(layer, BOB);
    const dave = await loadTools(layer, DAVE);
    expect(listsOf(newAddress)).toEqual([
      { userId: String(ALICE), auth: "Bearer alice-new-secret" },
      { userId: String(BOB), auth: "Bearer bob-old-secret" },
      { userId: String(DAVE), auth: null },
    ]);
    expect(await whoami(alice)).toBe(
      `caller=${fingerprint("Bearer alice-new-secret")}`
    );
    expect(await whoami(bob)).toBe(
      `caller=${fingerprint("Bearer bob-old-secret")}`
    );
    expect(await whoami(dave)).toMatch(/must be confirmed again/);
    expect(callsOf(newAddress).map((c) => c.userId)).toEqual([
      String(ALICE),
      String(BOB),
    ]);

    // 再次变更地址：此前（包括刚重新保存的）凭证再次失效。
    rowOf(ALICE).lastUpdatedAt = new Date(Date.now() - 1000);
    rowOf(BOB).lastUpdatedAt = new Date(Date.now() - 1000);
    oldAddress.received.splice(0);
    await moveServer(oldAddress.url);
    expect(await loadTools(layer, ALICE)).not.toBeNull();
    expect(listsOf(oldAddress)).toEqual([
      { userId: String(ALICE), auth: null },
    ]);
    expect(await whoami(alice)).toMatch(/must be confirmed again/);
    expect(callsOf(oldAddress)).toEqual([]);
  });

  it("keeps concurrent users apart: every request carries only its own credential, or none", async () => {
    for (const [userId, secret] of [
      [ALICE, "alice-old-secret"],
      [BOB, "bob-old-secret"],
      [DAVE, "dave-old-secret"],
      [ERIN, "erin-old-secret"],
    ])
      await saveCredential(userId, secret, { agedMs: MINUTE });
    await moveServer(newAddress.url);
    // alice 与 dave 重新保存；bob 与 erin 仍是旧的；carol 从未配置。
    await saveCredential(ALICE, "alice-new-secret");
    await saveCredential(DAVE, "dave-new-secret");
    const expectedAuth = {
      [ALICE]: "Bearer alice-new-secret",
      [DAVE]: "Bearer dave-new-secret",
      [BOB]: null,
      [CAROL]: null,
      [ERIN]: null,
    };
    const users = Object.keys(expectedAuth).map(Number);

    // 五个用户的发现同时在途，共用同一个 MCP client。
    newAddress.hold["tools/list"] = barrier(users.length);
    const loaded = Object.fromEntries(
      await Promise.all(
        users.map(async (id) => [id, await loadTools(layer, id)])
      )
    );
    const lists = listsOf(newAddress);
    expect(lists).toHaveLength(users.length);
    for (const { userId, auth } of lists)
      expect(auth).toBe(expectedAuth[userId]);

    // 每人调用两次；只有 alice 与 dave 的四次调用会到达服务端，并同时在途。
    newAddress.hold["tools/call"] = barrier(4);
    const results = await Promise.all(
      users.flatMap((id) =>
        [1, 2].map(async (n) => [id, await whoami(loaded[id], { n })])
      )
    );

    for (const [id, text] of results) {
      if (expectedAuth[id])
        expect(text).toBe(`caller=${fingerprint(expectedAuth[id])}`);
      else if (id === CAROL)
        expect(text).toMatch(/needs the user's own credential for tickets/);
      else expect(text).toMatch(/must be confirmed again/);
    }
    const calls = callsOf(newAddress);
    expect(calls).toHaveLength(4);
    for (const { userId, auth } of calls)
      expect(auth).toBe(expectedAuth[userId]);
    expect(JSON.stringify(newAddress.received)).not.toMatch(
      /bob-old-secret|erin-old-secret|alice-old-secret|dave-old-secret/
    );
  });

  it("a discovery in flight while the address changes never delivers the old credential to the new address", async () => {
    await saveCredential(ALICE, "alice-old-secret", { agedMs: MINUTE });
    const entered = deferred();
    const opened = deferred();
    mockDb.gate = { entered: entered.resolve, opened: opened.promise };

    // 发现已经取得旧地址的 client，停在读取凭证处。
    const pending = loadTools(layer, ALICE);
    await entered.promise;
    await moveServer(newAddress.url);
    opened.resolve();
    await pending;

    expect(JSON.stringify(newAddress.received)).not.toContain(
      "alice-old-secret"
    );

    // 对照：没有交错时，重新保存的凭证照常发往新地址。
    mockDb.gate = null;
    await saveCredential(ALICE, "alice-new-secret");
    expect(await loadTools(layer, ALICE)).not.toBeNull();
    expect(listsOf(newAddress)).toEqual([
      { userId: String(ALICE), auth: "Bearer alice-new-secret" },
    ]);
  });

  it("fails closed in both phases when the MCP configuration cannot be read", async () => {
    await saveCredential(ALICE, "alice-old-secret");
    const fns = await loadTools(layer, ALICE);
    expect(fns).not.toBeNull();
    oldAddress.received.splice(0);

    fs.writeFileSync(configPath, "{not json");

    expect(await loadTools(layer, ALICE)).toBeNull();
    expect(await whoami(fns)).toMatch(
      /not available: The MCP configuration file cannot be parsed/
    );
    expect(oldAddress.received).toEqual([]);
    expect(ToolCallLog.record).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "denied", userId: ALICE })
    );
  });

  it("an edit that does not move the address keeps the credential valid in both phases", async () => {
    await saveCredential(ALICE, "alice-old-secret", { agedMs: MINUTE });

    const edited = await layer.saveServer(
      "tickets",
      serverConfig(oldAddress.url, { timeout: 30 }),
      { create: false }
    );
    expect(edited).toMatchObject({ success: true, running: true });
    const fns = await loadTools(layer, ALICE);

    expect(listsOf(oldAddress)).toEqual([
      { userId: String(ALICE), auth: "Bearer alice-old-secret" },
    ]);
    expect(await whoami(fns)).toBe(
      `caller=${fingerprint("Bearer alice-old-secret")}`
    );
  });

  it("catches an address changed by hand-editing the config file and reloading, which stamps no reset time", async () => {
    await saveCredential(ALICE, "alice-old-secret", { agedMs: MINUTE });
    const before = await loadTools(layer, ALICE);
    expect(await whoami(before)).toBe(
      `caller=${fingerprint("Bearer alice-old-secret")}`
    );

    // 运维手工改配置文件再点"刷新"：不经过 saveServer，不会盖章。
    editAddress(newAddress.url);
    await layer.reloadMCPServers();
    expect(layer.toolPolicy("tickets").credentialsResetAt).toBeNull();

    const fns = await loadTools(layer, ALICE);
    expect(fns).not.toBeNull();
    expect(listsOf(newAddress)).toEqual([
      { userId: String(ALICE), auth: null },
    ]);
    expect(await whoami(fns)).toMatch(/must be confirmed again/);
    expect(callsOf(newAddress)).toEqual([]);
    expect(JSON.stringify(newAddress.received)).not.toContain(
      "alice-old-secret"
    );

    // 凭证是给原来的地址确认的：改回去之后无需重新确认。
    editAddress(oldAddress.url);
    await layer.reloadMCPServers();
    oldAddress.received.splice(0);
    const restored = await loadTools(layer, ALICE);
    expect(listsOf(oldAddress)).toEqual([
      { userId: String(ALICE), auth: "Bearer alice-old-secret" },
    ]);
    expect(await whoami(restored)).toBe(
      `caller=${fingerprint("Bearer alice-old-secret")}`
    );
  });

  it("asks once for data saved before address binding existed, and recovers when it is saved again", async () => {
    await saveCredential(ALICE, "alice-old-secret", { agedMs: MINUTE });
    rowOf(ALICE).serverUrlHash = null; // 迁移前写入的行没有地址
    const fns = await loadTools(layer, ALICE);

    expect(listsOf(oldAddress)).toEqual([
      { userId: String(ALICE), auth: null },
    ]);
    expect(await whoami(fns)).toMatch(/must be confirmed again/);
    expect(callsOf(oldAddress)).toEqual([]);

    await saveCredential(ALICE, "alice-old-secret");
    oldAddress.received.splice(0);
    const again = await loadTools(layer, ALICE);
    expect(listsOf(oldAddress)).toEqual([
      { userId: String(ALICE), auth: "Bearer alice-old-secret" },
    ]);
    expect(await whoami(again)).toBe(
      `caller=${fingerprint("Bearer alice-old-secret")}`
    );
  });

  it("sends no credential through a client that did not record its address", async () => {
    await saveCredential(ALICE, "alice-old-secret");
    expect(layer.mcps.tickets.ckbUrlHash).toBe(
      MCPHypervisor.serverUrlHashOf({ url: oldAddress.url })
    );
    layer.mcps.tickets.ckbUrlHash = undefined;

    expect(await loadTools(layer, ALICE)).not.toBeNull();
    expect(listsOf(oldAddress)).toEqual([
      { userId: String(ALICE), auth: null },
    ]);
  });

  it("an explicit reset time still invalidates credentials at an unchanged address", async () => {
    await saveCredential(ALICE, "alice-old-secret", { agedMs: MINUTE });
    const reset = await layer.saveServer(
      "tickets",
      serverConfig(oldAddress.url, {
        credentialsResetAt: new Date().toISOString(),
      }),
      { create: false }
    );
    expect(reset).toMatchObject({ success: true, running: true });

    const fns = await loadTools(layer, ALICE);
    expect(listsOf(oldAddress)).toEqual([
      { userId: String(ALICE), auth: null },
    ]);
    expect(await whoami(fns)).toMatch(/must be confirmed again/);

    await saveCredential(ALICE, "alice-old-secret");
    oldAddress.received.splice(0);
    expect(await loadTools(layer, ALICE)).not.toBeNull();
    expect(listsOf(oldAddress)).toEqual([
      { userId: String(ALICE), auth: "Bearer alice-old-secret" },
    ]);
  });

  // 9.1：写操作工具要等员工本人批准，最长 120 秒，这期间管理员可以改地址。批准之后、发送
  // 之前要按此刻的状态重新校验，而不是沿用调用开始时的快照。审批停在 deferred 上，改地址
  // 发生在"审批已发出"之后、"批准"之前，不靠睡眠。
  describe("a write tool waiting for the user's approval (9.1)", () => {
    // whoami 不在 readOnlyTools 里，必须等本人批准；其余配置与外层相同。
    const WRITES = { readOnlyTools: [] };

    /** 调用停在"审批已发出、等待批准"：返回仍在等待的调用与放行它的函数。 */
    async function startApprovedCall(userId) {
      const asked = deferred();
      const decision = deferred();
      const aibitat = {
        ...fakeAibitat(userId),
        requestToolApproval: jest.fn(() => {
          asked.resolve();
          return decision.promise;
        }),
      };
      const fns = await loadTools(layer, userId, aibitat);
      const pending = whoami(fns);
      await asked.promise;
      return {
        aibitat,
        pending,
        approve: () => decision.resolve({ approved: true, reason: "approved" }),
      };
    }

    const sentTo = (server) =>
      callsOf(server).map(({ userId, auth }) => ({ userId, auth }));

    beforeEach(async () => {
      // 只把 whoami 改成要审批；地址没动，凭证仍然有效。
      await moveServer(oldAddress.url, WRITES);
    });

    it("refuses the approved call and sends nothing when the address moved during the wait", async () => {
      await saveCredential(ALICE, "alice-old-secret", { agedMs: MINUTE });
      const { aibitat, pending, approve } = await startApprovedCall(ALICE);

      await moveServer(newAddress.url, WRITES);
      approve();
      const text = await pending;

      // 旧凭证到不了新地址；旧 client 已被取代，旧地址也没有收到调用。
      expect(sentTo(newAddress)).toEqual([]);
      expect(callsOf(oldAddress)).toEqual([]);
      expect(JSON.stringify(newAddress.received)).not.toContain(
        "alice-old-secret"
      );
      expect(text).toMatch(
        /must be confirmed again because the server address changed/
      );
      expect(aibitat.requestToolApproval).toHaveBeenCalledTimes(1);
      expect(ToolCallLog.record).toHaveBeenLastCalledWith(
        expect.objectContaining({
          status: "credential_missing",
          approved: true,
          userId: ALICE,
        })
      );
    });

    it("sends as usual when the address did not move during the wait, even though an edit replaced the client", async () => {
      await saveCredential(ALICE, "alice-old-secret", { agedMs: MINUTE });
      const { pending, approve } = await startApprovedCall(ALICE);

      // 只改超时：saveServer 会换掉 client，但地址没动，凭证仍是给这个地址确认的。
      await moveServer(oldAddress.url, { ...WRITES, timeout: 30 });
      approve();

      expect(await pending).toBe(
        `caller=${fingerprint("Bearer alice-old-secret")}`
      );
      expect(sentTo(oldAddress)).toEqual([
        { userId: String(ALICE), auth: "Bearer alice-old-secret" },
      ]);
      expect(callsOf(newAddress)).toEqual([]);
      expect(ToolCallLog.record).toHaveBeenLastCalledWith(
        expect.objectContaining({
          status: "succeeded",
          approved: true,
          userId: ALICE,
        })
      );
    });

    it("uses the credential the user re-confirmed for the new address while the approval was pending", async () => {
      await saveCredential(ALICE, "alice-old-secret", { agedMs: MINUTE });
      const { pending, approve } = await startApprovedCall(ALICE);

      await moveServer(newAddress.url, WRITES);
      await saveCredential(ALICE, "alice-new-secret"); // 绑定到此刻配置里的新地址
      approve();

      expect(await pending).toBe(
        `caller=${fingerprint("Bearer alice-new-secret")}`
      );
      expect(sentTo(newAddress)).toEqual([
        { userId: String(ALICE), auth: "Bearer alice-new-secret" },
      ]);
      expect(JSON.stringify(newAddress.received)).not.toContain(
        "alice-old-secret"
      );
      expect(callsOf(oldAddress)).toEqual([]);
    });
  });
});
