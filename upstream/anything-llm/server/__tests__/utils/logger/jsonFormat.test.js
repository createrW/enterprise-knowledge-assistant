/* eslint-env jest */
// KTD9：LOG_FORMAT=json 时每条日志是一行合法 JSON，带关联 ID 与追踪 ID，去掉颜色码并脱敏；
// 未设置时保持上游的彩色文本格式。
const path = require("path");
const { spawnSync } = require("child_process");
const {
  jsonLineFormat,
  jsonLogsEnabled,
  CONTEXT_KEY,
} = require("../../../utils/logger");
const {
  createRequestContext,
  runWithContext,
} = require("../../../utils/observability/requestContext");

const MESSAGE = Symbol.for("message");
const SERVER_DIR = path.resolve(__dirname, "../../..");

// 与 winston 传输层一样调用：transform(info, format.options)
function render(info) {
  const format = jsonLineFormat({ service: "backend" });
  const out = format.transform({ service: "backend", ...info }, format.options);
  return JSON.parse(out[MESSAGE]);
}

describe("JSON log line format", () => {
  it("renders the fixed fields as one JSON object without colour codes", () => {
    const line = render({
      level: "info",
      message: "\x1b[32m[Event Logged]\x1b[0m - login_event",
    });
    expect(line).toMatchObject({
      level: "info",
      service: "backend",
      message: "[Event Logged] - login_event",
      request_id: null,
      trace_id: null,
    });
    expect(new Date(line.time).toISOString()).toBe(line.time);
  });

  it("takes the request id, client id and user from the current request context", () => {
    const context = createRequestContext({ clientRequestId: "gateway-123" });
    context.userId = 7;
    const line = runWithContext(context, () =>
      render({ level: "warn", message: "inside a request" })
    );
    expect(line).toMatchObject({
      request_id: context.requestId,
      client_request_id: "gateway-123",
      user_id: 7,
    });
  });

  it("prefers an explicitly passed context over the async one", () => {
    const explicit = createRequestContext();
    const ambient = createRequestContext();
    const line = runWithContext(ambient, () =>
      render({ level: "info", message: "closed", [CONTEXT_KEY]: explicit })
    );
    expect(line.request_id).toBe(explicit.requestId);
    expect(line).not.toHaveProperty(CONTEXT_KEY);
  });

  it("masks credentials in the message", () => {
    const line = render({
      level: "error",
      message:
        "upstream said Authorization: Bearer tkt-abcdef123456 token=s3cr3t",
    });
    expect(line.message).not.toContain("tkt-abcdef123456");
    expect(line.message).not.toContain("s3cr3t");
  });

  it("appends structured fields but never lets them override the fixed ones", () => {
    const context = createRequestContext();
    const line = render({
      level: "info",
      message: "http_request",
      route: "/api/workspace/:slug/chat",
      status: 200,
      duration_ms: 12,
      request_id: "forged",
      service: "forged",
      [CONTEXT_KEY]: context,
    });
    expect(line).toMatchObject({
      route: "/api/workspace/:slug/chat",
      status: 200,
      duration_ms: 12,
      request_id: context.requestId,
      service: "backend",
    });
  });

  it("is enabled only by LOG_FORMAT=json", () => {
    expect(jsonLogsEnabled({ LOG_FORMAT: "json" })).toBe(true);
    expect(jsonLogsEnabled({ LOG_FORMAT: " JSON " })).toBe(true);
    expect(jsonLogsEnabled({ LOG_FORMAT: "text" })).toBe(false);
    expect(jsonLogsEnabled({})).toBe(false);
  });
});

describe("console output of the server logger", () => {
  const script = `
    require("./utils/logger")();
    console.log("hello", { a: 1 });
    console.info("info line");
    console.warn("warn line");
    console.error(new Error("boom"));
  `;
  const run = (env) =>
    spawnSync(process.execPath, ["-e", script], {
      cwd: SERVER_DIR,
      env: { PATH: process.env.PATH, ...env },
      encoding: "utf8",
      timeout: 30_000,
    });

  it("writes only JSON lines when LOG_FORMAT=json", () => {
    const { stdout, status } = run({
      NODE_ENV: "production",
      LOG_FORMAT: "json",
    });
    expect(status).toBe(0);
    const lines = stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.level, l.message.split("\n")[0]])).toEqual([
      ["info", 'hello {"a":1}'],
      ["info", "info line"],
      ["warn", "warn line"],
      ["error", "Error: boom"],
    ]);
    expect(lines[3].message).toContain("at ");
    expect(lines.every((l) => l.service === "backend")).toBe(true);
  });

  it("keeps the upstream text format when LOG_FORMAT is not set", () => {
    const { stdout, status } = run({ NODE_ENV: "production" });
    expect(status).toBe(0);
    expect(stdout).toContain("[backend]");
    expect(() => JSON.parse(stdout.trim().split("\n")[0])).toThrow();
  });
});

describe("background job processes", () => {
  it("log as bg-worker in JSON mode", () => {
    const { stdout, status } = spawnSync(
      process.execPath,
      [
        "-e",
        `require("./utils/logger")({ service: "bg-worker" });
         console.log("[EncryptionManager] Loaded existing key & salt");`,
      ],
      {
        cwd: SERVER_DIR,
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "production",
          LOG_FORMAT: "json",
        },
        encoding: "utf8",
        timeout: 30_000,
      }
    );
    expect(status).toBe(0);
    expect(JSON.parse(stdout.trim())).toMatchObject({
      service: "bg-worker",
      level: "info",
      message: "[EncryptionManager] Loaded existing key & salt",
    });
  });

  // Bree 以子进程运行任务，子进程的 console 输出直接进入容器日志：
  // 每个任务入口都必须在加载其他模块之前初始化日志模块，否则会混入原样文本。
  it("every job entry initialises the logger before requiring anything else", () => {
    const fs = require("fs");
    const jobsDir = path.join(SERVER_DIR, "jobs");
    const entries = fs.readdirSync(jobsDir).filter((f) => f.endsWith(".js"));
    expect(entries.length).toBeGreaterThan(0);
    for (const file of entries) {
      const firstRequire = fs
        .readFileSync(path.join(jobsDir, file), "utf8")
        .split("\n")
        .find(
          (line) => /\brequire\(/.test(line) && !/^\s*(\/\/|\*)/.test(line)
        );
      expect([file, firstRequire?.trim().split(";")[0]]).toEqual([
        file,
        'require("../utils/logger")({ service: "bg-worker" })',
      ]);
    }
  });
});
