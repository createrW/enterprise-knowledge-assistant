/* eslint-env jest */
// U6：http-socket（Telegram worker）版的审批与 WebSocket 版一致——会改动外部数据的调用
// （非只读的 MCP 工具）必须逐次确认，不走环境变量的自动批准与技能白名单。
jest.mock("../../../../../models/telemetry", () => ({
  Telemetry: { sendTelemetry: jest.fn() },
}));
jest.mock("../../../../../models/agentSkillWhitelist", () => ({
  AgentSkillWhitelist: { isWhitelisted: jest.fn(async () => true) },
}));
jest.mock("../../../../../utils/helpers/agents", () => ({
  skillIsAutoApproved: jest.fn(() => true),
}));

const {
  httpSocket,
} = require("../../../../../utils/agents/aibitat/plugins/http-socket");
const {
  AgentSkillWhitelist,
} = require("../../../../../models/agentSkillWhitelist");

function installed() {
  const aibitat = {
    onError: jest.fn(),
    onMessage: jest.fn(),
    onTerminate: jest.fn(),
    onInterrupt: jest.fn(),
    introspect: jest.fn(),
  };
  const plugin = httpSocket.plugin({ handler: { send: jest.fn() } });
  plugin.setup(aibitat);
  return aibitat;
}

let logSpy;
beforeEach(() => {
  jest.clearAllMocks();
  logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => logSpy.mockRestore());

describe("httpSocket requestToolApproval", () => {
  it("still auto-approves ordinary skills that are auto-approved or whitelisted", async () => {
    const aibitat = installed();
    const decision = await aibitat.requestToolApproval({
      skillName: "web-browsing",
    });
    expect(decision.approved).toBe(true);
  });

  it("never auto-approves a call that requires explicit approval", async () => {
    const aibitat = installed();
    const decision = await aibitat.requestToolApproval({
      skillName: "tickets:ticket_comment",
      requireExplicitApproval: true,
    });
    // 没有 Telegram 上下文可以询问用户：拒绝，而不是自动批准。
    expect(decision.approved).toBe(false);
    expect(AgentSkillWhitelist.isWhitelisted).not.toHaveBeenCalled();
  });
});
