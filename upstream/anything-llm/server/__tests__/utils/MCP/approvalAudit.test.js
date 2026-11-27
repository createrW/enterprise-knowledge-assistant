/* eslint-env jest */
// One MCP tool call end to end (KTD10): read-only tools run directly; tools that
// change data are confirmed by the user in the web app and refused on the
// developer API; every call leaves one audit record with its final status, and
// web sessions get live status cards.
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
    // Longer than the audit log keeps, so it must not be cut for the user.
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
    // The card can say how long the tool was given.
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
    // The card gets the reason code to explain it in the user's language.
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
