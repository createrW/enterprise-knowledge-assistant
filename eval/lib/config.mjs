// 运行配置：全部来自环境变量，在边界处一次性解析；缺少必需项属于基础设施失败（退出码 2）。
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { InfraError } from "./http.mjs";

export const EVAL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function required(env, name) {
  const value = env[name];
  if (!value) throw new InfraError(`缺少环境变量 ${name}`);
  return value;
}

function positiveInt(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) throw new InfraError(`${name} 必须是正整数，实际为 ${raw}`);
  return value;
}

export function loadConfig(env = process.env) {
  const mode = env.EVAL_MODE || "mock";
  if (mode !== "mock" && mode !== "real") throw new InfraError(`EVAL_MODE 只能是 mock 或 real，实际为 ${mode}`);
  // runId 只含小写字母与数字：同时用于工作区名（slug）与用户名（须以字母开头）
  const runId = env.EVAL_RUN_ID || `r${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  if (!/^[a-z][a-z0-9]{3,20}$/.test(runId)) throw new InfraError(`EVAL_RUN_ID 只能是小写字母开头的 4-21 位字母数字：${runId}`);
  return {
    mode,
    runId,
    baseUrl: required(env, "EVAL_BASE_URL"),
    adminUsername: env.EVAL_ADMIN_USERNAME || "admin",
    adminPassword: required(env, "EVAL_ADMIN_PASSWORD"),
    bootstrapMultiUser: env.EVAL_BOOTSTRAP_MULTI_USER === "1",
    memberPassword: env.EVAL_MEMBER_PASSWORD || randomBytes(18).toString("base64url"),
    chatProvider: env.EVAL_CHAT_PROVIDER || "generic-openai",
    chatModel: env.EVAL_CHAT_MODEL || "ckb-alpha",
    topN: positiveInt(env, "EVAL_TOP_N", 4),
    mcpUrl: env.EVAL_MCP_URL || "http://mock-mcp:8090/mcp",
    mcpTokens: { rd: required(env, "EVAL_MCP_TOKEN_RD"), fi: required(env, "EVAL_MCP_TOKEN_FI") },
    env,
    concurrency: positiveInt(env, "EVAL_CONCURRENCY", 1),
    maxCostUsd: env.EVAL_MAX_COST_USD ? Number(env.EVAL_MAX_COST_USD) : null,
    reuseStackJson: env.EVAL_REUSE_STACK_JSON || null,
    saveStackJson: env.EVAL_SAVE_STACK_JSON || null,
    reconfigureModels: env.EVAL_RECONFIGURE_MODELS === "1",
    queryRefusal: env.EVAL_QUERY_REFUSAL || "评测知识库中没有可以回答该问题的资料。",
    datasetDir: path.resolve(env.EVAL_DATASET || path.join(EVAL_DIR, "datasets/v1")),
    thresholdsPath: path.resolve(env.EVAL_THRESHOLDS || path.join(EVAL_DIR, "thresholds", `${mode}.json`)),
    reportDir: path.resolve(env.EVAL_REPORT_DIR || path.join(EVAL_DIR, "reports", `${mode}-${runId}`)),
    indexTimeoutMs: positiveInt(env, "EVAL_INDEX_TIMEOUT_MS", 180_000),
    requestTimeoutMs: positiveInt(env, "EVAL_REQUEST_TIMEOUT_MS", 120_000),
  };
}

async function readJson(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    throw new InfraError(`读取 ${file} 失败：${error.message}`, { cause: error });
  }
}

/** 读取数据集与阈值，并确认阈值文件是为这个模式、这个版本的问题集固定的。 */
export async function loadInputs(config) {
  const manifest = await readJson(path.join(config.datasetDir, "manifest.json"));
  const questions = await readJson(path.join(config.datasetDir, "questions.json"));
  const thresholds = await readJson(config.thresholdsPath);
  if (questions.corpus_content_sha256 !== manifest.content_sha256) {
    throw new InfraError("questions.json 与 manifest.json 的语料哈希不一致：请重新运行 eval/datasets/v1/generate.sh");
  }
  if (thresholds.mode !== config.mode) throw new InfraError(`阈值文件的模式是 ${thresholds.mode}，本次运行是 ${config.mode}`);
  if (thresholds.dataset?.version !== questions.version || thresholds.dataset?.questions_sha256 !== questions.questions_sha256) {
    throw new InfraError("阈值文件绑定的数据集版本或问题集哈希与当前问题集不一致：问题集变化后需要重新评审并固定阈值");
  }
  return { manifest, questions, thresholds };
}
