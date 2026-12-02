const { v4: uuidv4 } = require("uuid");
const { safeJsonParse } = require("../http");

/**
 * 工作区级模型白名单（KTD9）。工作区的 `allowedModels` 是 JSON 列表，列出成员
 * 在对话中可选的 `{provider, model}`；列表为空时只允许工作区默认模型
 * （`chatProvider`/`chatModel`）。所选模型只对本次请求生效，绝不写回工作区。
 */

/** provider 的模型可供选择之前所需的环境变量。 */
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
  // 用 hasOwn：`constructor` 一类的键会取到原型上的属性，导致 TypeError 与 500。
  if (
    typeof provider !== "string" ||
    !Object.hasOwn(PROVIDER_REQUIRED_ENV, provider)
  )
    return false;
  const required = PROVIDER_REQUIRED_ENV[provider];
  return required.every((key) => !!process.env[key]);
}

/** 其模型可以加入白名单的 provider。 */
function configuredProviders() {
  return Object.keys(PROVIDER_REQUIRED_ENV).filter(isProviderConfigured);
}

/** @returns {ModelChoice|null} 格式正确的选择，否则为 null */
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
 * 未选择模型时工作区用来作答的模型：其 chatProvider 和 chatModel，缺省时回退
 * 到系统 provider 及该 provider 已配置的模型。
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
 * 已存储的白名单（按保存时的原样；可能包含已不再配置的 provider）。
 * @returns {ModelChoice[]}
 */
function storedAllowlist(workspace = {}) {
  const list = safeJsonParse(workspace?.allowedModels, []);
  return Array.isArray(list) ? list.map(asChoice).filter(Boolean) : [];
}

/**
 * 成员当前可选的模型：provider 已配置的白名单条目；白名单为空时只有默认模型。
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
 * 校验对话请求所选的模型。
 * @param {object} workspace
 * @param {unknown} value - 请求的 `model` 字段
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
 * 校验对话请求所选的模型。请求不能继续时在此直接响应，沿用对话错误的格式：
 * 选择格式错误返回 400，模型不在白名单内返回 403（并附上允许的模型）。
 * @param {import("express").Response} response
 * @param {object} workspace
 * @param {unknown} model - 请求的 `model` 字段
 * @returns {{choice: ModelChoice|null}|null} 请求已被响应时为 null
 */
function pickModelOrReject(response, workspace, model) {
  const startedAt = process.hrtime.bigint();
  const picked = resolveModelChoice(workspace, model);
  require("../observability/metrics").recordChatStage(
    "auth_allowlist",
    Number(process.hrtime.bigint() - startedAt) / 1e9
  );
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
 * 对话请求的单次截止时间（`LLM_REQUEST_TIMEOUT_MS`，默认 120 秒），作为请求级选项传给
 * OpenAI 兼容的 SDK。上游 patchSdkTimeouts 只在请求没有自带 timeout 时才填入
 * 全局默认值（10 分钟），因此这里的值优先；重试次数仍由其 ANYTHINGLLM_MAX_RETRIES 统一控制。
 * @returns {{timeout: number}}
 */
function llmRequestOptions() {
  const value = Number(process.env.LLM_REQUEST_TIMEOUT_MS);
  return {
    timeout: Number.isFinite(value) && value > 0 ? Math.floor(value) : 120_000,
  };
}

/**
 * 审计事件里记录的模型：本次请求实际生效的 provider 与 model
 * （成员的选择，否则为工作区默认模型），而不是工作区设置里的默认值。
 * @param {object} workspace
 * @param {ModelChoice|null} choice
 * @returns {{chatProvider: string, chatModel: string}}
 */
function chatEventModel(workspace, choice = null) {
  const effective = choice ?? defaultModelOf(workspace);
  return {
    chatProvider: effective?.provider ?? "unknown",
    chatModel: effective?.model ?? "System Default",
  };
}

/**
 * 对话用来解析 LLM 的工作区：所选模型只在本次请求中替换工作区默认模型。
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
 * 工作区更新后将保留的 chatProvider/chatModel，与 Workspace 的字段校验和
 * Workspace.update 的行为保持一致。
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
 * 检查工作区更新中的模型设置：谁可以修改白名单、白名单的结构、其中的
 * provider，以及默认模型在非空白名单中仍然存在。
 * @param {object} workspace - 当前的工作区记录
 * @param {object} updates - 请求体
 * @param {{isAdmin: boolean}} actor - 调用方是否为管理员（单用户模式下始终为 true）
 * @returns {{status: number, code: string, params?: object, error: string}|null} 更新可以继续时为 null
 */
function checkModelSettingsUpdate(workspace = {}, updates = {}, { isAdmin }) {
  // 表单每次保存都会发送所有字段：与已存储内容相同的白名单不算变更
  // （也不需要管理员权限）。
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

/** 用于存储的规范化白名单（JSON 文本；列表为空时为 null）。 */
function serializeAllowlist(value) {
  if (!Array.isArray(value)) return null;
  const list = [];
  for (const choice of value.map(asChoice).filter(Boolean))
    if (!list.some((existing) => sameChoice(existing, choice)))
      list.push(choice);
  return list.length ? JSON.stringify(list) : null;
}

/**
 * 读取环境变量 `CKB_MODEL_LABELS`（JSON 对象）解析 provider 展示名；
 * 未配置、空串或解析失败时回退到 provider 原名。
 * @param {string} provider
 * @param {Record<string, string|undefined>} [env]
 * @returns {string}
 */
function providerLabel(provider, env = process.env) {
  const raw = env?.CKB_MODEL_LABELS;
  if (typeof raw === "string" && raw.trim()) {
    const map = safeJsonParse(raw, null);
    if (
      map &&
      typeof map === "object" &&
      !Array.isArray(map) &&
      Object.hasOwn(map, provider) &&
      typeof map[provider] === "string" &&
      map[provider].trim()
    ) {
      return map[provider].trim();
    }
  }
  return provider;
}

/**
 * 组装返回给 Web / `/v1` 模型发现接口的单条可选模型。
 * @param {ModelChoice} choice
 * @param {ModelChoice|null} fallback
 * @param {Record<string, string|undefined>} [env]
 */
function presentModelChoice(choice, fallback = null, env = process.env) {
  return {
    ...choice,
    label:
      choice?.model === "mock-llm"
        ? "Mock (deterministic)"
        : providerLabel(choice.provider, env),
    default: sameChoice(choice, fallback),
  };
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
  chatEventModel,
  llmRequestOptions,
  checkModelSettingsUpdate,
  serializeAllowlist,
  providerLabel,
  presentModelChoice,
};
