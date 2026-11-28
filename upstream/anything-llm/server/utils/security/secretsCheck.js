/**
 * 密钥启动校验（U13，附录 A：tools-8、migrations-3）。
 *
 * JWT_SECRET 签发登录会话，SIG_KEY 与 SIG_SALT 派生加密工具凭证等数据的密钥。生产模式下任何一项缺失、
 * 仍是占位符或公开的默认值、或短于 32 个字符，服务拒绝启动（退出码 78），日志写明是哪一项与原因（不输出值）：
 *   - 缺失时上游的加密管理器会悄悄生成新的 SIG_KEY 与 SIG_SALT 并写回配置，已存的凭证从此无法解密；
 *   - 占位符或公开的默认值等于没有密钥，任何人都能伪造会话。
 * 开发模式（NODE_ENV=development）只告警，保持上游的本地开发体验。
 *
 * 必须在加载其他应用模块之前调用：validatedRequest 在模块加载时就实例化加密管理器，缺失时会立刻生成新密钥，
 * 放在启动任务里执行就来不及了。
 */
const CONFIG_ERROR_EXIT_CODE = 78;
const REQUIRED_SECRETS = ["JWT_SECRET", "SIG_KEY", "SIG_SALT"];
const MIN_LENGTH = 32;
// 本项目模板的占位符，以及上游示例配置中公开的默认值
const KNOWN_PLACEHOLDERS = new Set([
  "__GENERATE__",
  "my-random-string-for-seeding",
  "passphrase",
  "salt",
]);

/**
 * @param {Record<string, string|undefined>} env
 * @returns {{name: string, reason: "missing"|"placeholder"|"too_short"}[]}
 */
function secretProblems(env = process.env) {
  const problems = [];
  for (const name of REQUIRED_SECRETS) {
    const value = String(env[name] ?? "").trim();
    if (!value) problems.push({ name, reason: "missing" });
    else if (KNOWN_PLACEHOLDERS.has(value))
      problems.push({ name, reason: "placeholder" });
    else if (value.length < MIN_LENGTH)
      problems.push({ name, reason: "too_short" });
  }
  return problems;
}

const REASON_TEXT = {
  missing: "is not set",
  placeholder: "is still a placeholder or a published default",
  too_short: `is shorter than ${MIN_LENGTH} characters`,
};

/**
 * 校验密钥；生产模式下有问题就以 78 退出，开发模式只告警。
 * @returns {boolean} 是否全部合格
 */
function enforceSecrets({
  env = process.env,
  logger = console,
  exit = (code) => process.exit(code),
} = {}) {
  const problems = secretProblems(env);
  if (problems.length === 0) return true;
  const details = problems
    .map(({ name, reason }) => `${name} ${REASON_TEXT[reason]}`)
    .join("; ");
  if (env.NODE_ENV === "development") {
    logger.warn(
      `[secrets] ${details}. Allowed in development only; production refuses to start.`
    );
    return false;
  }
  logger.error(
    `[secrets] refusing to start: ${details}. Set random values of at least ${MIN_LENGTH} characters ` +
      `(env/bin/app-init generates them). Changing SIG_KEY or SIG_SALT makes stored tool credentials undecryptable. ` +
      `Exit code ${CONFIG_ERROR_EXIT_CODE}.`
  );
  exit(CONFIG_ERROR_EXIT_CODE);
  return false;
}

module.exports = {
  CONFIG_ERROR_EXIT_CODE,
  REQUIRED_SECRETS,
  MIN_LENGTH,
  secretProblems,
  enforceSecrets,
};
