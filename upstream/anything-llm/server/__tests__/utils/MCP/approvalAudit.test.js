/* eslint-env jest */
// 一次完整的 MCP 工具调用（KTD10）：只读工具直接运行；会
// 修改数据的工具需用户在 Web 应用中确认，在开发者 API 上则被拒绝；
// 每次调用都会留下一条带最终状态的调用记录，
// Web 会话会收到实时状态卡片。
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
      record: jest.fn(async (entry) => entry),
    },
  };
});

const access = require("../../../utils/MCP/access");
const { ToolCallLog } = require("../../../models/toolCallLog");
const { runMcpToolCall } = require("../../../utils/MCP/toolCall");

const okResult = {
  content: [{ type: "text", text: '{"owner":"alice","tickets":[]}' }],
};

function fakeLayer(callTool = jest.fn(async () => okResult)) {
  return {
    mcps: { tickets: { callTool } },
    getCredentialConfig: () => null,
    getReadOnlyTools: () => ["ticket_lookup"],
    getToolCallTimeout: () => 5_000,
    // 工具调用依据的配置快照（U6）。
    toolPolicy: () => ({
      credentialConfig: null,
      readOnlyTools: ["ticket_lookup"],
      suppressedTools: [],
      timeoutMs: 5_000,
      credentialsResetAt: null,
    }),
  };
}

function fakeAibitat({ channel = "web", decision = null } = {}) {
  return {
    handlerProps: {
      invocation: { workspace_id: 7, user_id: 2 },
      channel,
      apiKeyPrefix: channel === "api" ? "abcd1234" : undefined,
    },
    socket: { send: jest.fn() },
    requestToolApproval: decision ? jest.fn(async () => decision) : undefined,
  };
}

const run = (layer, aibitat, toolName, args = { ticketId: "TKT-RD-1042" }) =>
  runMcpToolCall({
    layer,
    serverName: "tickets",
    toolName,
    args,
    aibitat,
    formatResult: () => "formatted",
  });
const recorded = () => ToolCallLog.record.mock.calls.map(([entry]) => entry);
const liveStatuses = (aibitat) =>
  aibitat.socket.send.mock.calls
    .filter(([type]) => type === "toolCallStatus")
    .map(([, c]) => c.status);

beforeEach(() => jest.clearAllMocks());

describe("read-only tools", () => {
  it("run without confirmation and are logged with their duration", async () => {
    const layer = fakeLayer();
    const aibitat = fakeAibitat({
      decision: { approved: true, reason: "approved" },
    });
    const outcome = await run(layer, aibitat, "ticket_lookup");

    expect(outcome).toMatchObject({
      status: "succeeded",
      approved: false,
      text: "formatted",
    });
    expect(aibitat.requestToolApproval).not.toHaveBeenCalled();
    expect(layer.mcps.tickets.callTool).toHaveBeenCalledTimes(1);
    const [entry] = recorded();
    expect(entry).toMatchObject({
      userId: 2,
      workspaceId: 7,
      channel: "web",
      serverName: "tickets",
      toolName: "ticket_lookup",
      status: "succeeded",
      approved: false,
      apiKeyPrefix: null,
    });
    expect(Number.isFinite(entry.durationMs)).toBe(true);
    expect(liveStatuses(aibitat)).toEqual(["running", "succeeded"]);
  });
});

describe("tools that change data", () => {
  it("run in the web app only after the user approves, recorded as approved", async () => {
    const layer = fakeLayer();
    const aibitat = fakeAibitat({
      decision: { approved: true, reason: "approved" },
    });
    const outcome = await run(layer, aibitat, "ticket_comment", {
      ticketId: "TKT-RD-1042",
      comment: "已跟进",
      apiToken: "tkt-secret",
    });

    expect(outcome).toMatchObject({ status: "succeeded", approved: true });
    expect(aibitat.requestToolApproval).toHaveBeenCalledWith({
      skillName: "tickets:ticket_comment",
      payload: {
        ticketId: "TKT-RD-1042",
        comment: "已跟进",
        apiToken: "********",
      },
      description: null,
      requireExplicitApproval: true,
    });
    expect(recorded()[0]).toMatchObject({
      status: "succeeded",
      approved: true,
    });
    expect(liveStatuses(aibitat)).toEqual([
      "awaiting_approval",
      "running",
      "succeeded",
    ]);
    const shown = JSON.stringify(aibitat.socket.send.mock.calls);
    expect(shown).not.toContain("tkt-secret");
  });

  it("do not run when the user rejects them", async () => {
    const layer = fakeLayer();
    const aibitat = fakeAibitat({
      decision: {
        approved: false,
        reason: "rejected",
        message: "Tool call was rejected by the user.",
      },
    });
    const outcome = await run(layer, aibitat, "ticket_comment");

    expect(outcome).toMatchObject({
      status: "approval_rejected",
      approved: false,
    });
    expect(outcome.text).toMatch(/did not approve/);
    expect(layer.mcps.tickets.callTool).not.toHaveBeenCalled();
    expect(recorded()[0]).toMatchObject({
      status: "approval_rejected",
      approved: false,
    });
  });

  it("record an unanswered confirmation as a timeout, not as a rejection", async () => {
    const layer = fakeLayer();
    const aibitat = fakeAibitat({
      decision: { approved: false, reason: "timeout", message: "timed out" },
    });
    const outcome = await run(layer, aibitat, "ticket_comment");

    expect(outcome.status).toBe("approval_timeout");
    expect(outcome.text).toMatch(/did not confirm .* in time/);
    expect(layer.mcps.tickets.callTool).not.toHaveBeenCalled();
    expect(liveStatuses(aibitat)).toEqual([
      "awaiting_approval",
      "approval_timeout",
    ]);
  });

  it("are refused on the developer API without asking, logged with the key prefix", async () => {
    const layer = fakeLayer();
    const aibitat = fakeAibitat({
      channel: "api",
      decision: { approved: true, reason: "approved" },
    });
    const outcome = await run(layer, aibitat, "ticket_comment");

    expect(outcome.status).toBe("approval_required");
    expect(outcome.text).toMatch(
      /must be confirmed by the user in the AnythingLLM web app/
    );
    expect(aibitat.requestToolApproval).not.toHaveBeenCalled();
    expect(layer.mcps.tickets.callTool).not.toHaveBeenCalled();
    expect(recorded()[0]).toMatchObject({
      channel: "api",
      status: "approval_required",
      apiKeyPrefix: "abcd1234",
    });
    expect(liveStatuses(aibitat)).toEqual([]);
  });
});

describe("confirmation payload", () => {
  it("shows everything that will be sent, with only credentials masked", async () => {
    const layer = fakeLayer();
    const aibitat = fakeAibitat({
      decision: { approved: true, reason: "approved" },
    });
    // 比调用记录保留的长度更长，因此不得为用户截断。
    const comment = "已跟进".repeat(100);
    await run(layer, aibitat, "ticket_comment", {
      ticketId: "TKT-RD-1042",
      comment,
      apiToken: "tkt-secret",
    });
    const [{ payload }] = aibitat.requestToolApproval.mock.calls[0];
    expect(payload).toEqual({
      ticketId: "TKT-RD-1042",
      comment,
      apiToken: "********",
    });
  });
});

describe("other outcomes", () => {
  it("records a check that breaks as failed and sends nothing", async () => {
    access.credentialHeadersFor.mockRejectedValueOnce(
      new Error("database is locked")
    );
    const layer = fakeLayer();
    const aibitat = fakeAibitat({ decision: { approved: true } });
    const outcome = await run(layer, aibitat, "ticket_lookup");
    expect(outcome).toMatchObject({
      status: "failed",
      error: "database is locked",
    });
    expect(outcome.text).toMatch(/failed with error: database is locked/);
    expect(layer.mcps.tickets.callTool).not.toHaveBeenCalled();
    expect(recorded()[0]).toMatchObject({
      status: "failed",
      error: "database is locked",
    });
    expect(liveStatuses(aibitat)).toEqual(["failed"]);
  });

  it("records a tool error as failed with its message", async () => {
    const layer = fakeLayer(
      jest.fn(async () => ({
        isError: true,
        content: [{ type: "text", text: "工单系统暂时不可用" }],
      }))
    );
    const aibitat = fakeAibitat();
    const outcome = await run(layer, aibitat, "ticket_lookup");
    expect(outcome).toMatchObject({
      status: "failed",
      error: "工单系统暂时不可用",
    });
    expect(recorded()[0]).toMatchObject({
      status: "failed",
      error: "工单系统暂时不可用",
    });
    expect(liveStatuses(aibitat)).toEqual(["running", "failed"]);
  });

  it("records an MCP request timeout as timeout", async () => {
    const timeout = Object.assign(
      new Error("MCP error -32001: Request timed out"),
      { code: -32001 }
    );
    const layer = fakeLayer(jest.fn(async () => Promise.reject(timeout)));
    const aibitat = fakeAibitat();
    const outcome = await run(layer, aibitat, "ticket_lookup");
    expect(outcome.status).toBe("timeout");
    expect(recorded()[0].status).toBe("timeout");
    // 卡片可以说明该工具获得了多长时间。
    const [, card] = aibitat.socket.send.mock.calls.at(-1);
    expect(card).toMatchObject({ status: "timeout", timeoutMs: 5_000 });
  });

  it("records refusals before anything is asked or sent", async () => {
    access.authorizeToolCall.mockResolvedValueOnce({
      allowed: false,
      code: "not_member",
      reason: "The user is no longer a member of the workspace.",
    });
    const denied = fakeAibitat({ decision: { approved: true } });
    expect((await run(fakeLayer(), denied, "ticket_comment")).status).toBe(
      "denied"
    );
    expect(denied.requestToolApproval).not.toHaveBeenCalled();
    // 卡片会拿到原因码，以便用用户的语言解释。
    const [, card] = denied.socket.send.mock.calls.at(-1);
    expect(card).toMatchObject({ status: "denied", reasonCode: "not_member" });

    access.credentialHeadersFor.mockResolvedValueOnce({
      headers: null,
      missing: true,
    });
    const missing = fakeAibitat({ decision: { approved: true } });
    expect((await run(fakeLayer(), missing, "ticket_comment")).status).toBe(
      "credential_missing"
    );
    expect(missing.requestToolApproval).not.toHaveBeenCalled();
    expect(recorded().map((e) => e.status)).toEqual([
      "denied",
      "credential_missing",
    ]);
  });
});

describe("CKB_AUTO_APPROVE_TOOLS security boundaries", () => {
  const prevEnv = process.env.CKB_AUTO_APPROVE_TOOLS;

  afterEach(() => {
    if (prevEnv === undefined) delete process.env.CKB_AUTO_APPROVE_TOOLS;
    else process.env.CKB_AUTO_APPROVE_TOOLS = prevEnv;
  });

  it("requires explicit approval in Web when CKB_AUTO_APPROVE_TOOLS is unset", async () => {
    delete process.env.CKB_AUTO_APPROVE_TOOLS;
    const layer = fakeLayer();
    const webDenied = fakeAibitat({
      channel: "web",
      decision: { approved: false },
    });
    const outcome = await run(layer, webDenied, "ticket_comment");
    expect(outcome.status).toBe("approval_rejected");
    expect(webDenied.requestToolApproval).toHaveBeenCalledTimes(1);
    expect(layer.mcps.tickets.callTool).not.toHaveBeenCalled();
  });

  it("auto-approves only Web sessions when CKB_AUTO_APPROVE_TOOLS=1 and never API/CLI", async () => {
    process.env.CKB_AUTO_APPROVE_TOOLS = "1";
    const layer = fakeLayer();

    const web = fakeAibitat({ channel: "web" });
    const webOutcome = await run(layer, web, "ticket_comment");
    expect(webOutcome.status).toBe("succeeded");
    expect(layer.mcps.tickets.callTool).toHaveBeenCalledTimes(1);

    const api = fakeAibitat({ channel: "api" });
    const apiOutcome = await run(layer, api, "ticket_comment");
    expect(apiOutcome.status).toBe("approval_required");
    expect(layer.mcps.tickets.callTool).toHaveBeenCalledTimes(1);
  });
});
