/* eslint-env jest */
// 与 server 一致：collector 与 server 在同一个容器里运行，LOG_FORMAT=json 时同样只输出 JSON 行，
// 日志采集端不会遇到混杂的彩色文本。
const path = require("path");
const { spawnSync } = require("child_process");

const COLLECTOR_DIR = path.resolve(__dirname, "../../..");
const script = `
  require("./utils/logger")();
  console.log("\\x1b[32mprocessed\\x1b[0m", { file: "a.pdf" });
  console.warn("warn line");
  console.error(new Error("boom"));
`;
const run = (env) =>
  spawnSync(process.execPath, ["-e", script], {
    cwd: COLLECTOR_DIR,
    env: { PATH: process.env.PATH, ...env },
    encoding: "utf8",
    timeout: 30_000,
  });

describe("collector logger", () => {
  it("writes only JSON lines without colour codes when LOG_FORMAT=json", () => {
    const { stdout, status } = run({
      NODE_ENV: "production",
      LOG_FORMAT: "json",
    });
    expect(status).toBe(0);
    const lines = stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(
      lines.map((l) => [l.service, l.level, l.message.split("\n")[0]])
    ).toEqual([
      ["collector", "info", 'processed {"file":"a.pdf"}'],
      ["collector", "warn", "warn line"],
      ["collector", "error", "Error: boom"],
    ]);
  });

  it("keeps the upstream text format when LOG_FORMAT is not set", () => {
    const { stdout, status } = run({ NODE_ENV: "production" });
    expect(status).toBe(0);
    expect(stdout).toContain("[collector]");
  });
});
