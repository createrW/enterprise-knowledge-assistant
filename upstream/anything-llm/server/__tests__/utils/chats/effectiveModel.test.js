/* eslint-env jest */
// models-3 / models-5：费用按本次请求实际生效的模型计算（成员选择的模型，而不是工作区默认模型）；
// 同步对话在客户端断开时中止模型调用。
//
// chatSync 内部经 utils/helpers/chat/sources.js 的 activeDocIdsForWorkspace 真实查询
// prisma.workspace_documents，这里不桩掉 utils/prisma，走真实 schema；utils/files/index.js
// 顶层还需要 STORAGE_DIR（非 development 模式下用它拼文档目录路径），必须在加载
// apiChatHandler 之前设置好，否则 require 本身就会抛出。
const fs = require("fs");
const os = require("os");
const path = require("path");
const storageTestDir = fs.mkdtempSync(
  path.join(os.tmpdir(), "effective-model-test-storage-")
);
process.env.STORAGE_DIR = storageTestDir;
jest.mock("../../../utils/prisma", () => {
  // jest 的 mock 工厂不允许引用外层作用域的普通变量（即使只是 `const fs = require(...)`），
  // 只认工厂内部自己的绑定，所以 fs/os/path 在这里各自重新 require 一次。
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const { spawnSync } = require("child_process");
  const SERVER_DIR = path.resolve(__dirname, "../../..");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "effective-model-test-db-"));
  fs.cpSync(path.join(SERVER_DIR, "prisma"), path.join(dir, "prisma"), {
    recursive: true,
  });
  const schema = path.join(dir, "prisma", "schema.prisma");
  fs.writeFileSync(
    schema,
    fs
      .readFileSync(schema, "utf8")
      .replace(
        "file:../storage/anythingllm.db",
        `file:${path.join(dir, "test.db")}`
      )
  );
  const migrate = spawnSync(
    process.execPath,
    [
      require.resolve("prisma/build/index.js"),
      "migrate",
      "deploy",
      "--schema",
      schema,
    ],
    { cwd: SERVER_DIR, encoding: "utf8", timeout: 60_000 }
  );
  if (migrate.status !== 0)
    throw new Error(`migrate deploy failed: ${migrate.stderr}`);
  const { PrismaClient } = require("@prisma/client");
  const {
    installSqliteBusyRetry,
  } = require("../../../utils/prisma/sqliteBusyRetry");
  const client = new PrismaClient({
    datasources: { db: { url: `file:${path.join(dir, "test.db")}` } },
  });
  installSqliteBusyRetry(client);
  client.__testDbDir = dir;
  return client;
});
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

afterAll(async () => {
  const prisma = require("../../../utils/prisma");
  await prisma.$disconnect();
  fs.rmSync(prisma.__testDbDir, { recursive: true, force: true });
  delete process.env.STORAGE_DIR;
  fs.rmSync(storageTestDir, { recursive: true, force: true });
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
