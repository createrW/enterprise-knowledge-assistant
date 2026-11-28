/* eslint-env jest */
// KTD3：unhandledRejection 只记录与计数，进程继续运行；
// uncaughtException 记录后执行快速停止并以非零码退出。
const { EventEmitter } = require("events");
const {
  installProcessGuards,
  processGuardCounters,
} = require("../../../utils/boot/processGuards");

function fakeProcess() {
  const processRef = new EventEmitter();
  processRef.exitCode = undefined;
  return processRef;
}

function install(overrides = {}) {
  const options = {
    processRef: fakeProcess(),
    logger: { error: jest.fn() },
    exit: jest.fn(),
    shutdown: jest.fn(async () => {}),
    shutdownTimeoutMs: 50,
    ...overrides,
  };
  installProcessGuards(options);
  return options;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe("process guards", () => {
  it("counts and logs unhandled rejections without exiting", async () => {
    const { processRef, logger, exit, shutdown } = install();
    const before = processGuardCounters().unhandledRejection;

    processRef.emit("unhandledRejection", new Error("request blew up"));
    processRef.emit("unhandledRejection", "plain reason");
    await flush();

    expect(processGuardCounters().unhandledRejection).toBe(before + 2);
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(logger.error.mock.calls[0][0]).toMatch(/request blew up/);
    expect(exit).not.toHaveBeenCalled();
    expect(shutdown).not.toHaveBeenCalled();
    expect(processRef.exitCode).toBeUndefined();
  });

  it("runs the fast shutdown and exits non-zero on an uncaught exception", async () => {
    const { processRef, exit, shutdown } = install();
    const before = processGuardCounters().uncaughtException;

    processRef.emit("uncaughtException", new Error("state corrupted"));
    await flush();

    expect(processGuardCounters().uncaughtException).toBe(before + 1);
    expect(shutdown).toHaveBeenCalledWith({ reason: "uncaughtException" });
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
    expect(processRef.exitCode).toBe(1);
  });

  it("exits after the timeout when the shutdown hangs", async () => {
    const { processRef, exit } = install({
      shutdown: () => new Promise(() => {}),
    });
    processRef.emit("uncaughtException", new Error("boom"));
    await flush();
    expect(exit).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(exit).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("still exits when the shutdown itself fails", async () => {
    const { processRef, exit, logger } = install({
      shutdown: async () => {
        throw new Error("lease release failed");
      },
    });
    processRef.emit("uncaughtException", new Error("boom"));
    await flush();
    expect(exit).toHaveBeenCalledWith(1);
    expect(logger.error.mock.calls.map((call) => call[0]).join("\n")).toMatch(
      /lease release failed/
    );
  });

  it("does not start a second shutdown when another exception arrives while stopping", async () => {
    const { processRef, exit, shutdown, logger } = install({
      shutdown: jest.fn(() => new Promise(() => {})),
    });
    processRef.emit("uncaughtException", new Error("first"));
    processRef.emit("uncaughtException", new Error("second"));
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledTimes(2);
  });

  it("installs only once per process object", () => {
    const processRef = fakeProcess();
    const options = {
      processRef,
      logger: { error: jest.fn() },
      exit: jest.fn(),
    };
    expect(installProcessGuards(options)).toBe(true);
    expect(installProcessGuards(options)).toBe(false);
    expect(processRef.listenerCount("unhandledRejection")).toBe(1);
    expect(processRef.listenerCount("uncaughtException")).toBe(1);
  });
});
