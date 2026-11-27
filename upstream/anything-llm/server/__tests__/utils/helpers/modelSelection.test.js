/* eslint-env jest */
// Workspace model allowlist: what a chat may pick (default model only when the
// list is empty), how a pick is validated, and the rules for saving the list or
// changing the default model.
jest.mock("../../../utils/helpers", () => ({
  getLLMProvider: jest.fn(({ provider, model }) => ({
    model: model ?? { "generic-openai": "ckb-alpha", litellm: "ckb-beta" }[provider],
  })),
}));

const {
  allowedModelsOf,
  checkModelSettingsUpdate,
  configuredProviders,
  defaultModelOf,
  resolveModelChoice,
  serializeAllowlist,
  withModelChoice,
} = require("../../../utils/helpers/modelSelection");

const A = { provider: "generic-openai", model: "ckb-alpha" };
const B = { provider: "litellm", model: "ckb-beta" };
const ENV = {
  LLM_PROVIDER: "generic-openai",
  GENERIC_OPEN_AI_BASE_PATH: "http://mock-llm-a:8080/v1",
  LITE_LLM_BASE_PATH: "http://mock-llm-b:8080/v1",
};
const saved = {};
beforeAll(() => {
  for (const [key, value] of Object.entries(ENV)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  delete process.env.OPEN_AI_KEY;
});
afterAll(() => {
  for (const key of Object.keys(ENV)) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

const workspace = (allowed = null, extra = {}) => ({
  id: 1,
  chatProvider: null,
  chatModel: null,
  allowedModels: allowed ? JSON.stringify(allowed) : null,
  ...extra,
});

describe("what a chat may pick", () => {
  it("only configured providers are offered", () => {
    expect(configuredProviders()).toEqual(["generic-openai", "litellm"]);
  });

  it("the default model is the workspace's provider and model, falling back to the system ones", () => {
    expect(defaultModelOf(workspace())).toEqual(A);
    expect(defaultModelOf(workspace(null, { chatProvider: "litellm" }))).toEqual(B);
    expect(
      defaultModelOf(workspace(null, { chatProvider: "litellm", chatModel: "other" }))
    ).toEqual({ provider: "litellm", model: "other" });
  });

  it("an empty allowlist allows only the default model", () => {
    expect(allowedModelsOf(workspace())).toEqual([A]);
    expect(resolveModelChoice(workspace(), null)).toEqual({ status: 200, choice: null });
    expect(resolveModelChoice(workspace(), A)).toEqual({ status: 200, choice: A });
    expect(resolveModelChoice(workspace(), B)).toEqual({
      status: 403,
      error: "This model is not allowed in this workspace.",
      allowedModels: [A],
    });
  });

  it("allows exactly the listed models whose provider is still configured", () => {
    const gone = { provider: "openai", model: "gpt-x" };
    const ws = workspace([A, B, gone]);
    expect(allowedModelsOf(ws)).toEqual([A, B]);
    expect(resolveModelChoice(ws, B)).toEqual({ status: 200, choice: B });
    expect(resolveModelChoice(ws, gone)).toMatchObject({ status: 403, allowedModels: [A, B] });
    expect(
      resolveModelChoice(ws, { provider: "litellm", model: "ckb-gamma" })
    ).toMatchObject({ status: 403 });
  });

  it.each([
    ["a bare model name", "ckb-beta"],
    ["a list", [B]],
    ["a missing model", { provider: "litellm" }],
    ["an empty provider", { provider: " ", model: "ckb-beta" }],
    ["a non-string model", { provider: "litellm", model: 7 }],
    ["an overlong name", { provider: "litellm", model: "x".repeat(201) }],
  ])("rejects %s as malformed (400)", (_label, value) => {
    expect(resolveModelChoice(workspace([A, B]), value)).toMatchObject({ status: 400 });
  });

  it("applies a pick to a copy of the workspace, never to the workspace itself", () => {
    const ws = workspace([A, B]);
    const picked = withModelChoice(ws, B);
    expect(picked).toMatchObject({ id: 1, chatProvider: "litellm", chatModel: "ckb-beta" });
    expect(ws.chatProvider).toBeNull();
    expect(withModelChoice(ws, null)).toBe(ws);
  });
});

describe("saving the allowlist and the default model", () => {
  const admin = { isAdmin: true };

  it("lets only administrators change the allowlist", () => {
    expect(checkModelSettingsUpdate(workspace(), { allowedModels: [A] }, { isAdmin: false })).toEqual({
      status: 403,
      code: "allowlist_admin_only",
      error: "Only administrators can change the allowed models.",
    });
    // Other settings (and the default model with an empty list) are not affected.
    expect(checkModelSettingsUpdate(workspace(), { openAiTemp: 0.2 }, { isAdmin: false })).toBeNull();
    expect(checkModelSettingsUpdate(workspace(), { chatProvider: "litellm" }, { isAdmin: false })).toBeNull();
    // Forms resend every field: the unchanged stored list is not an edit.
    expect(
      checkModelSettingsUpdate(workspace([A, B]), { allowedModels: [A, B], openAiTemp: 0.5 }, { isAdmin: false })
    ).toBeNull();
    expect(checkModelSettingsUpdate(workspace(), { allowedModels: [] }, { isAdmin: false })).toBeNull();
  });

  it.each([
    ["not a list", { allowedModels: "generic-openai:ckb-alpha" }],
    ["an entry without a model", { allowedModels: [A, { provider: "litellm" }] }],
  ])("rejects an allowlist that is %s (400)", (_label, updates) => {
    expect(checkModelSettingsUpdate(workspace(), updates, admin)).toMatchObject({
      status: 400,
      code: "allowlist_invalid",
    });
  });

  it("rejects providers that are not configured", () => {
    expect(
      checkModelSettingsUpdate(workspace(), { allowedModels: [A, { provider: "openai", model: "gpt-x" }] }, admin)
    ).toEqual({
      status: 400,
      code: "provider_not_configured",
      params: { provider: "openai" },
      error: 'The provider "openai" is not configured.',
    });
  });

  it("requires the default model on a non-empty allowlist", () => {
    expect(checkModelSettingsUpdate(workspace(), { allowedModels: [B] }, admin)).toEqual({
      status: 400,
      code: "default_not_allowed",
      params: { model: "generic-openai / ckb-alpha" },
      error:
        "The workspace default model (generic-openai / ckb-alpha) must be one of the allowed models.",
    });
    expect(checkModelSettingsUpdate(workspace(), { allowedModels: [A, B, A] }, admin)).toBeNull();
    // Saving the list together with a new default that is on it.
    expect(
      checkModelSettingsUpdate(workspace(), { allowedModels: [B], chatProvider: "litellm", chatModel: "ckb-beta" }, admin)
    ).toBeNull();
    expect(checkModelSettingsUpdate(workspace([A]), { allowedModels: [] }, admin)).toBeNull();
    expect(checkModelSettingsUpdate(workspace([A]), { allowedModels: null }, admin)).toMatchObject({ status: 400 });
  });

  it("keeps the default model on the stored allowlist when the default changes", () => {
    const ws = workspace([A, B]);
    expect(checkModelSettingsUpdate(ws, { chatProvider: "litellm", chatModel: "ckb-beta" }, admin)).toBeNull();
    expect(
      checkModelSettingsUpdate(ws, { chatProvider: "litellm", chatModel: "ckb-gamma" }, admin)
    ).toMatchObject({ status: 400 });
    // Resetting to the system default (generic-openai / ckb-alpha) is fine while A is listed...
    expect(checkModelSettingsUpdate(ws, { chatProvider: "default" }, admin)).toBeNull();
    // ...and refused when it is not.
    expect(
      checkModelSettingsUpdate(workspace([B], { chatProvider: "litellm" }), { chatProvider: "default" }, admin)
    ).toMatchObject({ status: 400 });
  });

  it("stores a normalized, de-duplicated list, or nothing for an empty one", () => {
    expect(serializeAllowlist([A, { provider: " litellm ", model: "ckb-beta" }, A])).toBe(
      JSON.stringify([A, B])
    );
    expect(serializeAllowlist([])).toBeNull();
    expect(serializeAllowlist("nope")).toBeNull();
  });
});
