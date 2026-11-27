/* eslint-env jest */
// KTD15：agent 调用的 socket 只能用发起该调用的用户的会话 JWT 打开，
// 并通过 WebSocket 子协议提供；被拒绝的
// socket 不会消耗该调用的任何内容。
process.env.JWT_SECRET = "test-jwt-secret-for-agent-socket";
// agent 运行时在加载时解析存储文件夹。
const STORAGE_DIR = require("fs").mkdtempSync(
  require("path").join(require("os").tmpdir(), "agent-socket-")
);
process.env.STORAGE_DIR = STORAGE_DIR;
afterAll(() =>
  require("fs").rmSync(STORAGE_DIR, { recursive: true, force: true })
);

jest.mock("../../../models/systemSettings", () => ({
  SystemSettings: { isMultiUserMode: jest.fn(async () => true) },
}));
jest.mock("../../../models/user", () => ({
  User: {
    get: jest.fn(async ({ id }) =>
      [2, 3, 4].includes(id) ? { id, suspended: id === 4 ? 1 : 0 } : null
    ),
  },
}));
jest.mock("../../../models/workspace", () => ({
  Workspace: { getWithUser: jest.fn(async () => ({ id: 7 })) },
}));
jest.mock("../../../models/workspaceAgentInvocation", () => ({
  WorkspaceAgentInvocation: {
    getWithWorkspace: jest.fn(async () => ({
      uuid: "invocation-1",
      user_id: 2,
      workspace_id: 7,
      closed: false,
      workspace: { id: 7, slug: "rd" },
    })),
    close: jest.fn(),
  },
}));
jest.mock("../../../utils/chats/agents", () => ({
  getAndClearInvocationAttachments: jest.fn(() => []),
  getAndClearInvocationReasoningEffort: jest.fn(() => null),
}));

const { makeJWT } = require("../../../utils/http");
const { SystemSettings } = require("../../../models/systemSettings");
const chatAgents = require("../../../utils/chats/agents");
const {
  socketMayJoin,
  AGENT_SOCKET_PROTOCOL,
} = require("../../../utils/agents/socketAuth");
const { AgentHandler } = require("../../../utils/agents");

const invocation = { user_id: 2 };
const upgrade = (protocols) => ({
  headers: protocols ? { "sec-websocket-protocol": protocols } : {},
});

describe("socketMayJoin", () => {
  it("lets the invocation's own user in with their session token", async () => {
    const token = makeJWT({ id: 2, username: "alice" }, "1h");
    expect(
      await socketMayJoin(
        upgrade(`${AGENT_SOCKET_PROTOCOL}, ${token}`),
        invocation
      )
    ).toBe(true);
  });

  it.each([
    ["no token at all", null],
    ["the protocol name without a token", AGENT_SOCKET_PROTOCOL],
    [
      "another user's token",
      `${AGENT_SOCKET_PROTOCOL}, ${makeJWT({ id: 3 }, "1h")}`,
    ],
    [
      "a suspended user's token",
      `${AGENT_SOCKET_PROTOCOL}, ${makeJWT({ id: 4 }, "1h")}`,
    ],
    [
      "a token of an unknown user",
      `${AGENT_SOCKET_PROTOCOL}, ${makeJWT({ id: 99 }, "1h")}`,
    ],
    ["a forged token", `${AGENT_SOCKET_PROTOCOL}, header.payload.signature`],
    ["a token without the protocol name", makeJWT({ id: 2 }, "1h")],
  ])("refuses %s", async (_label, protocols) => {
    expect(await socketMayJoin(upgrade(protocols), invocation)).toBe(false);
  });

  describe("single-user mode", () => {
    const authToken = process.env.AUTH_TOKEN;
    afterEach(() => {
      if (authToken === undefined) delete process.env.AUTH_TOKEN;
      else process.env.AUTH_TOKEN = authToken;
    });

    it("keeps instances without a password open", async () => {
      SystemSettings.isMultiUserMode.mockResolvedValueOnce(false);
      delete process.env.AUTH_TOKEN;
      expect(await socketMayJoin(upgrade(null), { user_id: null })).toBe(true);
    });

    it("asks for the session token on password-protected instances", async () => {
      SystemSettings.isMultiUserMode.mockResolvedValueOnce(false);
      process.env.AUTH_TOKEN = "instance-password";
      expect(await socketMayJoin(upgrade(null), { user_id: null })).toBe(false);
    });
  });
});

describe("AgentHandler.init with an upgrade request", () => {
  beforeEach(() => jest.clearAllMocks());

  it("refuses another user's socket before consuming the invocation", async () => {
    const intruder = makeJWT({ id: 3 }, "1h");
    const handler = await new AgentHandler({
      uuid: "invocation-1",
      upgradeRequest: upgrade(`${AGENT_SOCKET_PROTOCOL}, ${intruder}`),
    }).init();
    expect(handler.socketRefused).toBe(true);
    expect(chatAgents.getAndClearInvocationAttachments).not.toHaveBeenCalled();
    expect(
      chatAgents.getAndClearInvocationReasoningEffort
    ).not.toHaveBeenCalled();
  });

  it("does not refuse the invocation's own user", async () => {
    const owner = makeJWT({ id: 2 }, "1h");
    const handler = new AgentHandler({
      uuid: "invocation-1",
      upgradeRequest: upgrade(`${AGENT_SOCKET_PROTOCOL}, ${owner}`),
    });
    // 提供方设置需要已配置的 LLM；此处是否成功并不
    // 重要，重点是 socket 检查放行了所有者。
    await handler.init().catch(() => null);
    expect(handler.socketRefused).toBe(false);
    expect(handler.invocation).toMatchObject({ uuid: "invocation-1" });
  });
});
