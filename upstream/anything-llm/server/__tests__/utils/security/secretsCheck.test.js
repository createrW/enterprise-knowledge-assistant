/* eslint-env jest */
// U13（tools-8、migrations-3）：生产模式下 JWT_SECRET、SIG_KEY、SIG_SALT 缺失、为占位符或公开的默认值、
// 或短于 32 个字符时以 78 退出，日志写明是哪一项与原因，但不输出值；开发模式只告警。
// 校验必须在 index.js 加载其他模块之前执行（validatedRequest 在加载时就实例化加密管理器）。
const fs = require("fs");
const path = require("path");
const {
  enforceSecrets,
  secretProblems,
  CONFIG_ERROR_EXIT_CODE,
} = require("../../../utils/security/secretsCheck");

const good = (overrides = {}) => ({
  NODE_ENV: "production",
  JWT_SECRET: "a".repeat(64),
  SIG_KEY: "b".repeat(64),
  SIG_SALT: "c".repeat(64),
  ...overrides,
});

function run(env) {
  const logger = { warn: jest.fn(), error: jest.fn() };
  const exit = jest.fn();
  const ok = enforceSecrets({ env, logger, exit });
  const logged = [...logger.warn.mock.calls, ...logger.error.mock.calls]
    .flat()
    .join(" ");
  return { ok, exit, logger, logged };
}

describe("startup secrets check", () => {
  it("passes with random values of at least 32 characters", () => {
    const { ok, exit, logged } = run(good());
    expect(ok).toBe(true);
    expect(exit).not.toHaveBeenCalled();
    expect(logged).toBe("");
  });

  it.each([
    ["SIG_KEY", undefined, "SIG_KEY is not set"],
    ["SIG_KEY", "__GENERATE__", "SIG_KEY is still a placeholder"],
    ["SIG_SALT", "salt", "SIG_SALT is still a placeholder"],
    ["JWT_SECRET", "my-random-string-for-seeding", "JWT_SECRET is still a placeholder"],
    ["JWT_SECRET", "x".repeat(31), "JWT_SECRET is shorter than 32 characters"],
    ["SIG_SALT", "   ", "SIG_SALT is not set"],
  ])("refuses to start in production when %s is %p", (name, value, message) => {
    const { ok, exit, logger, logged } = run(good({ [name]: value }));
    expect(ok).toBe(false);
    expect(exit).toHaveBeenCalledWith(CONFIG_ERROR_EXIT_CODE);
    expect(CONFIG_ERROR_EXIT_CODE).toBe(78);
    expect(logger.error).toHaveBeenCalled();
    expect(logged).toContain(message);
    if (value && value.trim()) expect(logged).not.toContain(value);
  });

  it("names every problem at once", () => {
    const { logged } = run(good({ SIG_KEY: "", JWT_SECRET: "short" }));
    expect(logged).toMatch(/JWT_SECRET is shorter than 32 characters; SIG_KEY is not set/);
    expect(secretProblems(good({ SIG_KEY: "", JWT_SECRET: "short" }))).toEqual([
      { name: "JWT_SECRET", reason: "too_short" },
      { name: "SIG_KEY", reason: "missing" },
    ]);
  });

  it("only warns in development", () => {
    const { ok, exit, logger } = run(good({ NODE_ENV: "development", SIG_KEY: "" }));
    expect(ok).toBe(false);
    expect(exit).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("runs in index.js before any module that instantiates the encryption manager", () => {
    const source = fs.readFileSync(path.resolve(__dirname, "../../../index.js"), "utf8");
    const check = source.indexOf('require("./utils/security/secretsCheck").enforceSecrets()');
    expect(check).toBeGreaterThan(0);
    // 端点模块（会加载 validatedRequest）一定在 index.js 中；其余模式出现时同样必须在校验之后
    expect(source.indexOf('require("./endpoints/')).toBeGreaterThan(check);
    for (const later of ['require("./utils/middleware/', 'require("./utils/boot")']) {
      const at = source.indexOf(later);
      if (at !== -1) expect(at).toBeGreaterThan(check);
    }
  });
});
