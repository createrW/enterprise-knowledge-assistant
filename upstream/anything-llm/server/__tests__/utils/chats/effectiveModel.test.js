/* eslint-env jest */
// models-3 / models-5：费用按本次请求实际生效的模型计算（成员选择的模型，而不是工作区默认模型）；
// 同步对话在客户端断开时中止模型调用。
jest.mock("../../../models/workspaceChats", () => ({
  WorkspaceChats: {
    new: jest.fn(async () => ({ chat: { id: 1 } })),
    markThreadHistoryInvalidV2: jest.fn(),
  },
}));
jest.mock("../../../models/telemetry", () => ({
  Telemetry: { sendTelemetry: jest.fn() },
}));
jest.mock("../../../utils/chats/index", () => ({
  chatPrompt: jest.fn(async () => "system prompt"),
  sourceIdentifier: jest.fn(),
  recentChatHistory: jest.fn(async () => ({ rawHistory: [], chatHistory: [] })),
  grepAllSlashCommands: jest.fn(async (message) => message),
}));
jest.mock("../../../utils/helpers", () => ({
  getVectorDbClass: jest.fn(),
  resolveProviderConnector: jest.fn(),
}));
jest.mock("../../../utils/helpers/modelPricing", () => ({
  addChatCostToMetrics: jest.fn((metrics) => metrics),
}));
jest.mock("../../../utils/helpers/chat/responses", () => ({
  writeResponseChunk: jest.fn(),
}));
jest.mock("../../../utils/helpers/abortSignals", () => ({
  abortConnectorOnClientDisconnect: jest.fn(),
}));
jest.mock("../../../utils/agents/ephemeral", () => ({
  EphemeralAgentHandler: { isAgentInvocation: jest.fn(async () => false) },
  EphemeralEventListener: jest.fn(),
}));

const { ApiChatHandler } = require("../../../utils/chats/apiChatHandler");
const {
  getVectorDbClass,
  resolveProviderConnector,
} = require("../../../utils/helpers");
const { addChatCostToMetrics } = require("../../../utils/helpers/modelPricing");
const {
  abortConnectorOnClientDisconnect,
} = require("../../../utils/helpers/abortSignals");

const workspace = {
  id: 1,
  slug: "rd",
  chatMode: "chat",
  chatProvider: "generic-openai",
  chatModel: "ckb-alpha",
};

const connector = {
  model: "ckb-beta",
  promptWindowLimit: () => 8000,
  compressMessages: jest.fn(async () => [{ role: "user", content: "hi" }]),
  getChatCompletion: jest.fn(async () => ({
    textResponse: "answer",
    metrics: { prompt_tokens: 3, completion_tokens: 1 },
  })),
};

beforeEach(() => {
  jest.clearAllMocks();
  resolveProviderConnector.mockResolvedValue({
    connector,
    routingMetadata: null,
  });
  getVectorDbClass.mockReturnValue({
    hasNamespace: jest.fn(async () => false),
    namespaceCount: jest.fn(async () => 0),
  });
});

describe("ApiChatHandler.chatSync", () => {
  it("prices the reply with the provider the member picked, not the workspace default", async () => {
    await ApiChatHandler.chatSync({
      workspace,
      message: "hi",
      mode: "chat",
      modelChoice: { provider: "litellm", model: "ckb-beta" },
    });
    expect(resolveProviderConnector).toHaveBeenCalledWith(
      expect.objectContaining({
        workspace: expect.objectContaining({
          chatProvider: "litellm",
          chatModel: "ckb-beta",
        }),
      })
    );
    const [, { workspace: priced, connector: pricedConnector }] =
      addChatCostToMetrics.mock.calls[0];
    expect(priced.chatProvider).toBe("litellm");
    expect(priced.chatModel).toBe("ckb-beta");
    expect(pricedConnector.model).toBe("ckb-beta");
  });

  it("uses the workspace default when no model was picked", async () => {
    await ApiChatHandler.chatSync({ workspace, message: "hi", mode: "chat" });
    const [, { workspace: priced }] = addChatCostToMetrics.mock.calls[0];
    expect(priced.chatProvider).toBe("generic-openai");
  });

  it("binds the model call to the client connection so a disconnect aborts it", async () => {
    const clientResponse = { on: jest.fn() };
    await ApiChatHandler.chatSync({
      workspace,
      message: "hi",
      mode: "chat",
      clientResponse,
    });
    expect(abortConnectorOnClientDisconnect).toHaveBeenCalledWith(
      clientResponse,
      connector
    );
  });
});
