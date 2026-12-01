/* eslint-env jest */
// /v1 的失败任务重试与模型发现：直接调用路由的处理函数，数据库模型与 worker 均被替换。
const STORAGE_DIR = require("fs").mkdtempSync(
  require("path").join(require("os").tmpdir(), "retry-models-")
);
process.env.STORAGE_DIR = STORAGE_DIR;
afterAll(() =>
  require("fs").rmSync(STORAGE_DIR, { recursive: true, force: true })
);

jest.mock("pkce-challenge", () => ({
  default: async () => ({ code_verifier: "", code_challenge: "" }),
}));
jest.mock("../../../models/workspace", () => ({
  Workspace: { get: jest.fn(), getWithUser: jest.fn() },
}));
jest.mock("../../../models/documentIndexJob", () => ({
  DocumentIndexJob: { retry: jest.fn(), present: jest.fn() },
}));
jest.mock("../../../models/eventLogs", () => ({
  EventLogs: { logEvent: jest.fn() },
}));
const mockWake = jest.fn();
jest.mock("../../../utils/DocumentIndexWorker", () => ({
  enqueueReplacement: jest.fn(),
  enqueueEmbeds: jest.fn(),
  DocumentIndexWorker: { instance: () => ({ wake: mockWake }) },
}));

const { Workspace } = require("../../../models/workspace");
const { DocumentIndexJob } = require("../../../models/documentIndexJob");
const { EventLogs } = require("../../../models/eventLogs");
const {
  apiWorkspaceDocumentEndpoints,
} = require("../../../endpoints/api/workspace/documents");
const {
  apiWorkspaceModelEndpoints,
} = require("../../../endpoints/api/workspace/models");

function handlerOf(register, key) {
  const routes = {};
  const record =
    (method) =>
    (path, ...handlers) => {
      routes[`${method} ${path}`] = handlers.flat(Infinity).pop();
    };
  register({ get: record("GET"), post: record("POST") });
  return routes[key];
}

function fakeResponse(locals = {}) {
  const response = { locals };
  response.status = jest.fn(() => response);
  response.json = jest.fn(() => response);
  response.sendStatus = jest.fn(() => response);
  response.end = jest.fn(() => response);
  return response;
}

describe("POST /v1/workspace/:slug/index-jobs/:id/retry", () => {
  const retry = handlerOf(
    apiWorkspaceDocumentEndpoints,
    "POST /v1/workspace/:slug/index-jobs/:id/retry"
  );
  const request = { params: { slug: "rd", id: "12" } };
  const workspace = { id: 7, name: "R&D" };

  beforeEach(() => jest.clearAllMocks());

  it("requeues the job, wakes the worker and returns the presented job", async () => {
    Workspace.get.mockResolvedValue(workspace);
    const job = { id: 12, docpath: "custom-documents/a.json" };
    DocumentIndexJob.retry.mockResolvedValue({ job, error: null });
    DocumentIndexJob.present.mockReturnValue({ id: 12, status: "queued" });
    const response = fakeResponse({ multiUserMode: true, user: { id: 3 } });

    await retry(request, response);

    expect(DocumentIndexJob.retry).toHaveBeenCalledWith("12", 7);
    expect(mockWake).toHaveBeenCalledTimes(1);
    expect(DocumentIndexJob.present).toHaveBeenCalledWith(job, {
      includeErrors: true,
    });
    expect(EventLogs.logEvent).toHaveBeenCalledWith(
      "document_index_job_retried",
      {
        jobId: 12,
        docpath: job.docpath,
        workspaceName: "R&D",
        via: "api",
        apiKeyPrefix: null,
      },
      3
    );
    expect(response.status).toHaveBeenCalledWith(200);
    expect(response.json).toHaveBeenCalledWith({
      job: { id: 12, status: "queued" },
      error: null,
    });
  });

  it("answers 400 with the error when the job cannot be retried", async () => {
    Workspace.get.mockResolvedValue(workspace);
    DocumentIndexJob.retry.mockResolvedValue({
      job: null,
      error: "Only failed jobs can be retried.",
    });
    const response = fakeResponse();

    await retry(request, response);

    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith({
      job: null,
      error: "Only failed jobs can be retried.",
    });
    expect(mockWake).not.toHaveBeenCalled();
    expect(EventLogs.logEvent).not.toHaveBeenCalled();
  });

  it("answers 404 for an unknown workspace without touching jobs", async () => {
    Workspace.get.mockResolvedValue(null);
    const response = fakeResponse();

    await retry(request, response);

    expect(response.status).toHaveBeenCalledWith(404);
    expect(DocumentIndexJob.retry).not.toHaveBeenCalled();
  });
});

describe("GET /v1/workspace/:slug/models", () => {
  const models = handlerOf(
    apiWorkspaceModelEndpoints,
    "GET /v1/workspace/:slug/models"
  );
  const A = { provider: "generic-openai", model: "ckb-alpha" };
  const B = { provider: "litellm", model: "ckb-beta" };

  // 只有环境里配置了的服务商，其白名单项才会被列出。
  beforeAll(() => {
    process.env.GENERIC_OPEN_AI_BASE_PATH = "http://mock-a/v1";
    process.env.LITE_LLM_BASE_PATH = "http://mock-b/v1";
  });
  afterAll(() => {
    delete process.env.GENERIC_OPEN_AI_BASE_PATH;
    delete process.env.LITE_LLM_BASE_PATH;
  });

  async function call(workspace) {
    const response = fakeResponse({ workspace });
    await models({ params: { slug: "rd" } }, response);
    expect(response.status).toHaveBeenCalledWith(200);
    return response.json.mock.calls[0][0];
  }

  it("lists only default and models, flagging the default one", async () => {
    const body = await call({
      chatProvider: A.provider,
      chatModel: A.model,
      allowedModels: JSON.stringify([A, B]),
    });

    expect(Object.keys(body).sort()).toEqual(["default", "models"]);
    expect(body.default).toEqual(A);
    expect(body.models).toEqual([
      { ...A, label: "generic-openai", default: true },
      { ...B, label: "litellm", default: false },
    ]);
    expect(body).not.toHaveProperty("allowlist");
    expect(body).not.toHaveProperty("providers");
  });

  it("returns only the default model when no allowlist is set", async () => {
    const body = await call({
      chatProvider: A.provider,
      chatModel: A.model,
      allowedModels: null,
    });

    expect(body.models).toEqual([
      { ...A, label: "generic-openai", default: true },
    ]);
  });
});
