/* eslint-env jest */
// models-7：模型列表接口只给成员可选的模型；白名单原文与全实例已配置的 provider 只给管理员。
const STORAGE_DIR = require("fs").mkdtempSync(
  require("path").join(require("os").tmpdir(), "workspace-models-")
);
process.env.STORAGE_DIR = STORAGE_DIR;
afterAll(() =>
  require("fs").rmSync(STORAGE_DIR, { recursive: true, force: true })
);

jest.mock("pkce-challenge", () => ({
  default: async () => ({ code_verifier: "", code_challenge: "" }),
}));
const mockWorkspace = {
  id: 1,
  slug: "rd",
  chatProvider: "generic-openai",
  chatModel: "ckb-alpha",
  allowedModels: JSON.stringify([
    { provider: "generic-openai", model: "ckb-alpha" },
    { provider: "litellm", model: "ckb-beta" },
    { provider: "openai", model: "gpt-4o" },
  ]),
};
jest.mock("../../models/workspace", () => ({
  Workspace: {
    getWithUser: jest.fn(async () => mockWorkspace),
    get: jest.fn(async () => mockWorkspace),
  },
}));

const express = require("express");
const { validatedRequest } = require("../../utils/middleware/validatedRequest");
const { workspaceEndpoints } = require("../../endpoints/workspaces");

const ENV = {
  GENERIC_OPEN_AI_BASE_PATH: "http://mock-llm-a:8080/v1",
  LITE_LLM_BASE_PATH: "http://mock-llm-b:8080/v1",
};
beforeAll(() => Object.assign(process.env, ENV));
afterAll(() => Object.keys(ENV).forEach((key) => delete process.env[key]));

function modelsRoute() {
  const routes = [];
  const record =
    (method) =>
    (path, ...handlers) =>
      routes.push({ method, path, handlers: handlers.flat(Infinity) });
  workspaceEndpoints({
    get: record("GET"),
    post: record("POST"),
    put: record("PUT"),
    patch: record("PATCH"),
    delete: record("DELETE"),
    use: () => {},
  });
  return routes.find(
    (r) => r.method === "GET" && r.path === "/workspace/:slug/models"
  );
}

async function modelsAs(user, multiUserMode = true) {
  const route = modelsRoute();
  const app = express();
  const asSession = (_request, response, next) => {
    response.locals.multiUserMode = multiUserMode;
    response.locals.user = user;
    next();
  };
  app.get(
    route.path,
    ...route.handlers.map((h) => (h === validatedRequest ? asSession : h))
  );
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  try {
    const res = await fetch(
      `http://127.0.0.1:${server.address().port}/workspace/rd/models`
    );
    return { status: res.status, body: await res.json() };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

describe("GET /workspace/:slug/models", () => {
  it("members only get the models they may pick", async () => {
    const { status, body } = await modelsAs({ id: 2, role: "default" });
    expect(status).toBe(200);
    expect(body.models.map((m) => `${m.provider}/${m.model}`)).toEqual([
      "generic-openai/ckb-alpha",
      "litellm/ckb-beta",
    ]);
    expect(body).not.toHaveProperty("allowlist");
    expect(body).not.toHaveProperty("providers");
  });

  it("administrators also get the stored allowlist and the configured providers", async () => {
    const { body } = await modelsAs({ id: 1, role: "admin" });
    expect(body.allowlist).toHaveLength(3);
    expect(body.providers).toEqual(["generic-openai", "litellm"]);
  });

  it("single-user mode keeps the editor information", async () => {
    const { body } = await modelsAs(null, false);
    expect(body).toHaveProperty("allowlist");
    expect(body).toHaveProperty("providers");
  });
});
