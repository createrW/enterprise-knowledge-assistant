/* eslint-env jest */
// U6：配置不可用即拒绝、调用时检查停用、结果按字节截断、给模型的错误文本脱敏、
// server 地址变更后旧凭证需要重新确认。
jest.mock("../../../utils/MCP/access", () => ({
  authorizeToolCall: jest.fn(async () => ({ allowed: true })),
  credentialHeadersFor: jest.fn(async () => ({
    headers: null,
    missing: false,
  })),
}));
jest.mock("../../../models/toolCallLog", () => {
  const actual = jest.requireActual("../../../models/toolCallLog");
  return {
    ToolCallLog: {
      ...actual.ToolCallLog,
      record: jest.fn(async () => true),
    },
  };
});

const {
  runMcpToolCall,
  limitToolResult,
} = require("../../../utils/MCP/toolCall");
const {
  authorizeToolCall,
  credentialHeadersFor,
} = require("../../../utils/MCP/access");
const { ToolCallLog } = require("../../../models/toolCallLog");

const POLICY = {
  credentialConfig: null,
  urlHash: "a".repeat(64),
  readOnlyTools: ["ticket_lookup"],
  suppressedTools: [],
  timeoutMs: 5_000,
  credentialsResetAt: null,
};

function layer({ policy = POLICY, callTool, toolPolicy } = {}) {
  return {
    mcps: {
      tickets: {
        callTool:
          callTool ??
          jest.fn(async () => ({ content: [{ type: "text", text: "ok" }] })),
      },
    },
    toolPolicy: toolPolicy ?? jest.fn(() => policy),
  };
}

const aibitat = {
  handlerProps: { invocation: { workspace_id: 7, user_id: 2 }, channel: "web" },
  socket: { send: jest.fn() },
};

const call = (l, toolName = "ticket_lookup") =>
  runMcpToolCall({
    layer: l,
    serverName: "tickets",
    toolName,
    args: { id: 1 },
    aibitat,
  });

beforeEach(() => jest.clearAllMocks());

describe("fail closed on configuration", () => {
  it("denies the call and sends nothing when the MCP config cannot be read", async () => {
    const callTool = jest.fn();
    const l = layer({
      callTool,
      toolPolicy: () => {
        throw new Error("The MCP configuration file cannot be parsed.");
      },
    });
    const outcome = await call(l);
    expect(outcome).toMatchObject({
      status: "denied",
      reasonCode: "mcp_config_unavailable",
    });
    expect(outcome.text).toMatch(/cannot be parsed/);
    expect(callTool).not.toHaveBeenCalled();
    expect(ToolCallLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: "denied" })
    );
  });

  it("denies a tool an administrator disabled during the session (tools-3)", async () => {
    const callTool = jest.fn();
    const l = layer({
      callTool,
      policy: { ...POLICY, suppressedTools: ["ticket_lookup"] },
    });
    const outcome = await call(l);
    expect(outcome).toMatchObject({
      status: "denied",
      reasonCode: "tool_disabled",
    });
    expect(callTool).not.toHaveBeenCalled();
  });

  it("uses the timeout from the same configuration snapshot", async () => {
    const callTool = jest.fn(async () => ({
      content: [{ type: "text", text: "ok" }],
    }));
    await call(layer({ callTool, policy: { ...POLICY, timeoutMs: 1234 } }));
    expect(callTool.mock.calls[0][2]).toEqual({ timeout: 1234 });
  });
});

describe("credentials after the server address changed (tools-14)", () => {
  it("asks the user to confirm the credential again instead of sending the old one", async () => {
    const resetAt = new Date("2026-11-27T10:00:00Z");
    credentialHeadersFor.mockResolvedValueOnce({
      headers: null,
      missing: true,
      needsReconfirm: true,
    });
    const callTool = jest.fn();
    const outcome = await call(
      layer({
        callTool,
        policy: {
          ...POLICY,
          credentialConfig: {
            mode: "per_user",
            header: "Authorization",
            scheme: "Bearer",
          },
          credentialsResetAt: resetAt,
        },
      })
    );
    expect(credentialHeadersFor).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "per_user" }),
      2,
      "tickets",
      { notBefore: resetAt, urlHash: POLICY.urlHash }
    );
    expect(outcome).toMatchObject({
      status: "credential_missing",
      reasonCode: "credential_needs_reconfirm",
    });
    expect(callTool).not.toHaveBeenCalled();
  });
});

describe("result size (tools-6)", () => {
  it("passes at most TOOL_RESULT_MAX_BYTES to the model, with a truncation note", async () => {
    const big = "字".repeat(400_000); // 约 1.2 MB 的 UTF-8
    const callTool = jest.fn(async () => ({
      content: [{ type: "text", text: big }],
    }));
    const outcome = await runMcpToolCall({
      layer: layer({ callTool }),
      serverName: "tickets",
      toolName: "ticket_lookup",
      args: {},
      aibitat,
      formatResult: (result) =>
        result.content.map((part) => part.text).join("\n"),
    });
    expect(outcome.status).toBe("succeeded");
    expect(Buffer.byteLength(outcome.text, "utf8")).toBeLessThan(
      256 * 1024 + 300
    );
    expect(outcome.text).toMatch(/Tool result truncated/);
    expect(outcome.text).not.toMatch(/�/);
    // 调用记录拿到的也是截断后的结果，预览不处理全文。
    const recorded = ToolCallLog.record.mock.calls[0][0].result;
    expect(Buffer.byteLength(JSON.stringify(recorded), "utf8")).toBeLessThan(
      300 * 1024
    );
  });

  it("leaves results under the limit untouched", () => {
    const result = {
      content: [{ type: "text", text: "small" }],
      structuredContent: { a: 1 },
    };
    expect(limitToolResult(result, 1024)).toBe(result);
  });

  it("drops structured content and later blocks once the limit is reached", () => {
    const limited = limitToolResult(
      {
        content: [
          { type: "text", text: "a".repeat(100) },
          { type: "image", data: "b".repeat(1000), mimeType: "image/png" },
        ],
        structuredContent: { big: "c".repeat(1000) },
      },
      200
    );
    expect(limited.structuredContent).toBeUndefined();
    expect(limited.content.map((part) => part.type)).toEqual(["text", "text"]);
  });
});

describe("error text returned to the model (tools-12)", () => {
  it("masks credentials that a failing tool echoes back", async () => {
    const callTool = jest.fn(async () => ({
      isError: true,
      content: [
        { type: "text", text: "401: Bearer mcp-token-alice-1234 rejected" },
      ],
    }));
    const outcome = await call(layer({ callTool }));
    expect(outcome.status).toBe("failed");
    expect(outcome.text).not.toContain("mcp-token-alice-1234");
  });

  it("masks credentials in thrown errors", async () => {
    const callTool = jest.fn(async () => {
      throw new Error("connect failed: api_key=sk-live-abcdefghijklmnop");
    });
    const outcome = await call(layer({ callTool }));
    expect(outcome.text).not.toContain("sk-live-abcdefghijklmnop");
  });
});

// U10（KTD6）：每次工具调用按最终状态计数；被拒绝的调用另计入越权拒绝，标签不含用户标识。
describe("tool call metrics", () => {
  const { registry } = require("../../../utils/observability/metrics");
  async function counter(name, labels) {
    const { values } = await registry.getSingleMetric(name).get();
    const match = values.find((v) =>
      Object.entries(labels).every(([key, value]) => v.labels[key] === value)
    );
    return match?.value ?? 0;
  }

  it("counts successful and denied calls by server and status", async () => {
    const succeeded = await counter("ckb_tool_calls_total", {
      server: "tickets",
      status: "succeeded",
    });
    const denied = await counter("ckb_tool_calls_total", {
      server: "tickets",
      status: "denied",
    });
    const authz = await counter("ckb_authz_denials_total", {
      surface: "tool",
      reason: "tool_disabled",
    });

    await call(layer());
    await call(
      layer({ policy: { ...POLICY, suppressedTools: ["ticket_lookup"] } })
    );

    expect(
      await counter("ckb_tool_calls_total", {
        server: "tickets",
        status: "succeeded",
      })
    ).toBe(succeeded + 1);
    expect(
      await counter("ckb_tool_calls_total", {
        server: "tickets",
        status: "denied",
      })
    ).toBe(denied + 1);
    expect(
      await counter("ckb_authz_denials_total", {
        surface: "tool",
        reason: "tool_disabled",
      })
    ).toBe(authz + 1);
    const { values } = await registry
      .getSingleMetric("ckb_tool_calls_total")
      .get();
    for (const v of values)
      expect(Object.keys(v.labels).sort()).toEqual(["server", "status"]);
  });
});

// 9.1：需要审批的调用最长要等 120 秒。批准之后、发送之前按调用开始时同样的顺序再校验一遍：
// 配置快照、授权、工具是否被停用、凭证（按新快照的 notBefore 与 urlHash 解析），以及 client
// 连接的地址是否就是解析凭证时所依据的地址。每个用例在审批等待期间改变一件事，断言调用被
// 拒绝、没有任何东西发给 server。
describe("rechecked after the approval (9.1)", () => {
  const A = "a".repeat(64);
  const B = "b".repeat(64);
  const PER_USER = {
    mode: "per_user",
    header: "Authorization",
    scheme: "Bearer",
  };
  const WRITE = {
    ...POLICY,
    readOnlyTools: [],
    credentialConfig: PER_USER,
    urlHash: A,
  };
  const READ = { ...WRITE, readOnlyTools: ["ticket_lookup"] };
  const sendable = {
    headers: { Authorization: "Bearer alice-secret" },
    missing: false,
  };
  const okTool = () =>
    jest.fn(async () => ({ content: [{ type: "text", text: "ok" }] }));

  /** 写操作工具的调用：`during` 在审批等待期间执行，随后批准。 */
  function callWrite(l, during = () => {}) {
    const requestToolApproval = jest.fn(async () => {
      during();
      return { approved: true, reason: "approved" };
    });
    return runMcpToolCall({
      layer: l,
      serverName: "tickets",
      toolName: "ticket_update",
      args: { id: 1 },
      aibitat: { ...aibitat, requestToolApproval },
    });
  }

  /** 凭证有效、client 连着解析凭证所依据的那个地址的 layer。 */
  function writeLayer({ callTool = okTool(), toolPolicy } = {}) {
    const l = layer({ callTool, policy: WRITE, toolPolicy });
    l.mcps.tickets.ckbUrlHash = A;
    return l;
  }

  beforeEach(() => {
    credentialHeadersFor.mockImplementation(async () => sendable);
  });
  afterEach(() => {
    authorizeToolCall.mockImplementation(async () => ({ allowed: true }));
    credentialHeadersFor.mockImplementation(async () => ({
      headers: null,
      missing: false,
    }));
  });

  it("sends an approved call whose checks all still hold", async () => {
    const callTool = okTool();
    const outcome = await callWrite(writeLayer({ callTool }));
    expect(outcome).toMatchObject({ status: "succeeded", approved: true });
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it("denies the approved call when the user lost access during the wait", async () => {
    const callTool = jest.fn();
    let checks = 0;
    authorizeToolCall.mockImplementation(async () =>
      ++checks === 1
        ? { allowed: true }
        : {
            allowed: false,
            code: "not_member",
            reason: "The user is no longer a member of the workspace.",
          }
    );

    const outcome = await callWrite(writeLayer({ callTool }));

    expect(outcome).toMatchObject({
      status: "denied",
      reasonCode: "not_member",
      approved: true,
    });
    expect(callTool).not.toHaveBeenCalled();
  });

  it("denies a tool an administrator disabled during the wait", async () => {
    const callTool = jest.fn();
    let current = WRITE;
    const outcome = await callWrite(
      writeLayer({ callTool, toolPolicy: () => current }),
      () => {
        current = { ...WRITE, suppressedTools: ["ticket_update"] };
      }
    );

    expect(outcome).toMatchObject({
      status: "denied",
      reasonCode: "tool_disabled",
      approved: true,
    });
    expect(callTool).not.toHaveBeenCalled();
  });

  it("fails closed when the MCP configuration became unreadable during the wait", async () => {
    const callTool = jest.fn();
    let readable = true;
    const outcome = await callWrite(
      writeLayer({
        callTool,
        toolPolicy: () => {
          if (readable) return WRITE;
          throw new Error("The MCP configuration file cannot be parsed.");
        },
      }),
      () => {
        readable = false;
      }
    );

    expect(outcome).toMatchObject({
      status: "denied",
      reasonCode: "mcp_config_unavailable",
      approved: true,
    });
    expect(callTool).not.toHaveBeenCalled();
  });

  it("resolves the credential again against the new snapshot and refuses one that must be confirmed again", async () => {
    const resetAt = new Date("2026-11-29T10:00:00Z");
    const callTool = jest.fn();
    let current = WRITE;
    const l = writeLayer({ callTool, toolPolicy: () => current });
    credentialHeadersFor.mockImplementation(
      async (_config, _userId, _server, { urlHash }) =>
        urlHash === A
          ? sendable
          : { headers: null, missing: true, needsReconfirm: true }
    );

    // 审批期间地址改到 B：配置快照换了，client 也换成连着 B 的那个。
    const outcome = await callWrite(l, () => {
      current = { ...WRITE, urlHash: B, credentialsResetAt: resetAt };
      l.mcps.tickets = { callTool, ckbUrlHash: B };
    });

    expect(credentialHeadersFor.mock.calls.map((args) => args[3])).toEqual([
      { notBefore: null, urlHash: A },
      { notBefore: resetAt, urlHash: B },
    ]);
    expect(outcome).toMatchObject({
      status: "credential_missing",
      reasonCode: "credential_needs_reconfirm",
      approved: true,
    });
    expect(callTool).not.toHaveBeenCalled();
  });

  it.each([
    ["connected to a different address", B],
    ["that recorded no address", undefined],
  ])("sends no credential through a client %s", async (_label, ckbUrlHash) => {
    const callTool = jest.fn();
    const l = layer({ callTool, policy: READ });
    l.mcps.tickets.ckbUrlHash = ckbUrlHash;

    const outcome = await call(l);

    expect(outcome).toMatchObject({
      status: "credential_missing",
      reasonCode: "credential_needs_reconfirm",
    });
    expect(callTool).not.toHaveBeenCalled();
  });

  it("sends the credential through a client connected to the address it was resolved for", async () => {
    const callTool = okTool();
    const l = layer({ callTool, policy: READ });
    l.mcps.tickets.ckbUrlHash = A;

    expect(await call(l)).toMatchObject({ status: "succeeded" });
    expect(callTool).toHaveBeenCalledTimes(1);
  });
});
