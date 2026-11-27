const { v4: uuidv4 } = require("uuid");
const { safeJsonParse } = require("../http");

/**
 * Per-workspace model allowlist (KTD9). A workspace's `allowedModels` is a JSON
 * list of `{provider, model}` choices its members may pick for a chat; an empty
 * list allows only the workspace default (`chatProvider`/`chatModel`). A pick
 * applies to one request only and is never written back to the workspace.
 */

/** Environment a provider needs before its models can be offered. */
const PROVIDER_REQUIRED_ENV = {
  "generic-openai": ["GENERIC_OPEN_AI_BASE_PATH"],
  litellm: ["LITE_LLM_BASE_PATH"],
  openai: ["OPEN_AI_KEY"],
  azure: ["AZURE_OPENAI_ENDPOINT"],
  anthropic: ["ANTHROPIC_API_KEY"],
  gemini: ["GEMINI_API_KEY"],
  ollama: ["OLLAMA_BASE_PATH"],
  lmstudio: ["LMSTUDIO_BASE_PATH"],
  localai: ["LOCAL_AI_BASE_PATH"],
};

const MAX_NAME_LENGTH = 200;

/** @typedef {{provider: string, model: string}} ModelChoice */

/** @returns {boolean} */
function isProviderConfigured(provider) {
  const required = PROVIDER_REQUIRED_ENV[provider];
  return !!required && required.every((key) => !!process.env[key]);
}

/** Providers whose models can be put on an allowlist. */
function configuredProviders() {
  return Object.keys(PROVIDER_REQUIRED_ENV).filter(isProviderConfigured);
}

/** @returns {ModelChoice|null} a well-formed choice, or null */
function asChoice(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { provider, model } = value;
  const valid = (text) =>
    typeof text === "string" &&
    text.trim().length > 0 &&
    text.length <= MAX_NAME_LENGTH;
  if (!valid(provider) || !valid(model)) return null;
  return { provider: provider.trim(), model: model.trim() };
}

const sameChoice = (a, b) =>
  !!a && !!b && a.provider === b.provider && a.model === b.model;

/**
 * Model the workspace answers with when no model is picked: its chatProvider
 * and chatModel, falling back to the system provider and that provider's
 * configured model.
 * @param {{chatProvider?: string|null, chatModel?: string|null}} workspace
 * @returns {ModelChoice|null}
 */
function defaultModelOf(workspace = {}) {
  const provider = workspace?.chatProvider || process.env.LLM_PROVIDER || null;
  if (!provider) return null;
  let model = workspace?.chatModel || null;
  if (!model) {
    try {
      const { getLLMProvider } = require(".");
      model = getLLMProvider({ provider, model: null })?.model || null;
    } catch {
      model = null;
    }
  }
  return model ? { provider, model } : null;
}

/**
 * The stored allowlist (as saved; may name providers no longer configured).
 * @returns {ModelChoice[]}
 */
function storedAllowlist(workspace = {}) {
  const list = safeJsonParse(workspace?.allowedModels, []);
  return Array.isArray(list) ? list.map(asChoice).filter(Boolean) : [];
}

/**
 * Models members may pick right now: the allowlist entries whose provider is
 * configured, or only the default model when the allowlist is empty.
 * @returns {ModelChoice[]}
 */
function allowedModelsOf(workspace = {}) {
  const list = storedAllowlist(workspace);
  if (list.length === 0) {
    const fallback = defaultModelOf(workspace);
    return fallback ? [fallback] : [];
  }
  return list.filter((choice) => isProviderConfigured(choice.provider));
}

/**
 * Validate the model a chat request picked.
 * @param {object} workspace
 * @param {unknown} value - the request's `model` field
 * @returns {{status: 200, choice: ModelChoice|null} | {status: 400, error: string} | {status: 403, error: string, allowedModels: ModelChoice[]}}
 */
function resolveModelChoice(workspace, value) {
  if (value === undefined || value === null)
    return { status: 200, choice: null };
  const choice = asChoice(value);
  if (!choice)
    return {
      status: 400,
      error:
        "Invalid model: expected an object with non-empty `provider` and `model` strings.",
    };
  const allowed = allowedModelsOf(workspace);
  if (!allowed.some((entry) => sameChoice(entry, choice)))
    return {
      status: 403,
      error: "This model is not allowed in this workspace.",
      allowedModels: allowed,
    };
  return { status: 200, choice };
}

/**
 * Validate the model a chat request picked. When the request must not go on it
 * is answered here, in the shape chat errors use: 400 for a malformed choice,
 * 403 for a model off the allowlist (with the models that are allowed).
 * @param {import("express").Response} response
 * @param {object} workspace
 * @param {unknown} model - the request's `model` field
 * @returns {{choice: ModelChoice|null}|null} null when the request was answered
 */
function pickModelOrReject(response, workspace, model) {
  const picked = resolveModelChoice(workspace, model);
  if (picked.status === 200) return { choice: picked.choice };
  response.status(picked.status).json({
    id: uuidv4(),
    type: "abort",
    textResponse: null,
    sources: [],
    close: true,
    error: picked.error,
    ...(picked.allowedModels ? { allowedModels: picked.allowedModels } : {}),
  });
  return null;
}

/**
 * The workspace a chat should resolve its LLM from: the picked model replaces
 * the workspace default for this request only.
 * @param {object} workspace
 * @param {ModelChoice|null} choice
 */
function withModelChoice(workspace, choice = null) {
  if (!choice) return workspace;
  return {
    ...workspace,
    chatProvider: choice.provider,
    chatModel: choice.model,
  };
}

/**
 * The chatProvider/chatModel a workspace update will leave, mirroring the
 * Workspace field validations and Workspace.update.
 */
function updatedDefaults(workspace = {}, updates = {}) {
  const has = (key) => Object.prototype.hasOwnProperty.call(updates, key);
  let chatProvider = workspace.chatProvider ?? null;
  let chatModel = workspace.chatModel ?? null;
  if (has("chatProvider")) {
    const value = updates.chatProvider;
    chatProvider =
      !value || typeof value !== "string" || value === "none" ? null : value;
  }
  if (has("chatModel")) {
    const value = updates.chatModel;
    chatModel = !value || typeof value !== "string" ? null : value;
  }
  if (chatProvider === "default") {
    chatProvider = null;
    chatModel = null;
  }
  if (chatProvider === "anythingllm-router") chatModel = null;
  return { chatProvider, chatModel };
}

/**
 * Check the model settings of a workspace update: who may change the allowlist,
 * its shape, its providers, and that the default model stays on a non-empty list.
 * @param {object} workspace - current workspace record
 * @param {object} updates - request body
 * @param {{isAdmin: boolean}} actor - whether the caller is an administrator (always true in single-user mode)
 * @returns {{status: number, code: string, params?: object, error: string}|null} null when the update may proceed
 */
function checkModelSettingsUpdate(workspace = {}, updates = {}, { isAdmin }) {
  // Forms send every field on each save: an allowlist equal to the stored one
  // is not a change (and needs no administrator).
  const touchesList =
    Object.prototype.hasOwnProperty.call(updates, "allowedModels") &&
    (!Array.isArray(updates.allowedModels) ||
      serializeAllowlist(updates.allowedModels) !==
        (workspace.allowedModels ?? null));
  const touchesDefault = ["chatProvider", "chatModel"].some((key) =>
    Object.prototype.hasOwnProperty.call(updates, key)
  );
  if (!touchesList && !touchesDefault) return null;
  if (touchesList && !isAdmin)
    return {
      status: 403,
      code: "allowlist_admin_only",
      error: "Only administrators can change the allowed models.",
    };

  let list = storedAllowlist(workspace);
  if (touchesList) {
    const raw = updates.allowedModels;
    if (!Array.isArray(raw))
      return {
        status: 400,
        code: "allowlist_invalid",
        error: "allowedModels must be a list.",
      };
    list = [];
    for (const entry of raw) {
      const choice = asChoice(entry);
      if (!choice)
        return {
          status: 400,
          code: "allowlist_invalid",
          error: "Every allowed model needs a provider and a model name.",
        };
      if (!isProviderConfigured(choice.provider))
        return {
          status: 400,
          code: "provider_not_configured",
          params: { provider: choice.provider },
          error: `The provider "${choice.provider}" is not configured.`,
        };
      if (!list.some((existing) => sameChoice(existing, choice)))
        list.push(choice);
    }
  }
  if (list.length === 0) return null;

  const fallback = defaultModelOf(updatedDefaults(workspace, updates));
  if (!list.some((choice) => sameChoice(choice, fallback))) {
    const name = fallback ? `${fallback.provider} / ${fallback.model}` : "none";
    return {
      status: 400,
      code: "default_not_allowed",
      params: { model: name },
      error: `The workspace default model (${name}) must be one of the allowed models.`,
    };
  }
  return null;
}

/** Normalized allowlist for storage (JSON text, or null for an empty list). */
function serializeAllowlist(value) {
  if (!Array.isArray(value)) return null;
  const list = [];
  for (const choice of value.map(asChoice).filter(Boolean))
    if (!list.some((existing) => sameChoice(existing, choice)))
      list.push(choice);
  return list.length ? JSON.stringify(list) : null;
}

module.exports = {
  PROVIDER_REQUIRED_ENV,
  isProviderConfigured,
  configuredProviders,
  sameChoice,
  defaultModelOf,
  storedAllowlist,
  allowedModelsOf,
  resolveModelChoice,
  pickModelOrReject,
  withModelChoice,
  checkModelSettingsUpdate,
  serializeAllowlist,
};
