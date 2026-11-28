/* eslint-env jest */
// U11（KTD15）：优雅停止。收到 SIGTERM：就绪检查转为不通过、停止接收新连接、等待当前索引尝试
// （有时限）、停止后台任务、冲刷追踪、释放租约，以 0 退出；每一步与整体都有时限。
// 失去租约时不等待索引尝试、不释放租约，以 75 退出；停止中再次收到信号立即退出。
const http = require("http");
const { EventEmitter } = require("events");
const {
  createShutdown,
  WATCHDOG_EXTRA_MS,
} = require("../../../utils/boot/shutdown");

const quietLogger = () => ({
  log: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
});

function harness(overrides = {}) {
  const order = [];
  const server = new EventEmitter();
  server.listening = true;
  server.close = jest.fn((callback) => {
    order.push("server close");
    server.listening = false;
    callback?.();
  });
  server.closeIdleConnections = jest.fn();
  server.closeAllConnections = jest.fn();
  const worker = {
    stop: jest.fn(async ({ timeoutMs }) => {
      order.push(`worker stop ${timeoutMs}`);
      return { drained: true, jobId: null };
    }),
  };
  const lease = {
    release: jest.fn(async () => {
      order.push("lease release");
      return true;
    }),
  };
  let resolveExit;
  const exited = new Promise((resolve) => (resolveExit = resolve));
  const exit = jest.fn((code) => {
    order.push(`exit ${code}`);
    resolveExit(code);
  });
  const logger = quietLogger();
  const controller = createShutdown({
    getServer: () => server,
    worker,
    lease,
    stopBackground: async () => order.push("background stop"),
    flushTracing: async () => order.push("tracing flush"),
    graceMs: 30_000,
    stepTimeoutMs: 50,
    exit,
    logger,
    ...overrides,
  });
  const processRef = new EventEmitter();
  controller.install(processRef);
  return {
    controller,
    processRef,
    server,
    worker,
    lease,
    exit,
    exited,
    order,
    logger,
  };
}

describe("graceful shutdown", () => {
  it("stops in order on SIGTERM and exits 0", async () => {
    const { controller, processRef, order, exited } = harness();
    processRef.emit("SIGTERM");
    // 就绪检查立即转为不通过
    expect(controller.state).toEqual({ shuttingDown: true, reason: "SIGTERM" });
    expect(await exited).toBe(0);
    expect(order).toEqual([
      "server close",
      "worker stop 30000",
      "background stop",
      "tracing flush",
      "lease release",
      "exit 0",
    ]);
  });

  it("leaves an attempt that outlives the grace period to the next start", async () => {
    const { processRef, worker, exited, logger, lease } = harness();
    worker.stop.mockResolvedValueOnce({ drained: false, jobId: 7 });
    processRef.emit("SIGTERM");
    expect(await exited).toBe(0);
    expect(logger.warn.mock.calls.flat().join(" ")).toMatch(
      /indexing job 7 was still running after 30s; it will be requeued on the next start/
    );
    expect(lease.release).toHaveBeenCalled();
  });

  it("does not wait for indexing or release the lease when the lease is lost", async () => {
    const { controller, order, exited, lease } = harness();
    controller.shutdown({
      reason: "lease lost",
      exitCode: 75,
      drainMs: 0,
      releaseLease: false,
    });
    expect(await exited).toBe(75);
    expect(order).toContain("worker stop 0");
    expect(lease.release).not.toHaveBeenCalled();
  });

  it("exits immediately on a second signal", async () => {
    const { processRef, worker, exit } = harness();
    worker.stop.mockReturnValueOnce(new Promise(() => {}));
    processRef.emit("SIGINT");
    processRef.emit("SIGINT");
    expect(exit).toHaveBeenCalledWith(130);
  });

  it("moves on when a step hangs and still releases the lease", async () => {
    const { processRef, exited, lease, logger } = harness({
      flushTracing: () => new Promise(() => {}),
    });
    processRef.emit("SIGTERM");
    expect(await exited).toBe(0);
    expect(lease.release).toHaveBeenCalled();
    expect(logger.warn.mock.calls.flat().join(" ")).toMatch(
      /flushing traces did not finish within 50ms/
    );
  });

  it("exits through the watchdog when the whole shutdown hangs", async () => {
    jest.useFakeTimers();
    try {
      const { processRef, worker, exit } = harness({ graceMs: 1_000 });
      worker.stop.mockReturnValueOnce(new Promise(() => {}));
      processRef.emit("SIGTERM");
      await jest.advanceTimersByTimeAsync(1_000 + WATCHDOG_EXTRA_MS - 1);
      expect(exit).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("lets an in-flight HTTP request finish while refusing new connections", async () => {
    let requestArrived;
    const arrived = new Promise((resolve) => (requestArrived = resolve));
    const server = http.createServer((_req, res) => {
      requestArrived();
      setTimeout(() => res.end("done"), 200);
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address();
    const { processRef, exited, order } = harness({
      getServer: () => server,
    });

    const inFlight = fetch(`http://127.0.0.1:${port}/slow`).then((r) =>
      r.text()
    );
    await arrived;
    processRef.emit("SIGTERM");
    await new Promise((resolve) => setImmediate(resolve));
    await expect(fetch(`http://127.0.0.1:${port}/new`)).rejects.toThrow();
    expect(await inFlight).toBe("done");
    expect(await exited).toBe(0);
    expect(order.at(-1)).toBe("exit 0");
    expect(server.listening).toBe(false);
  });
});
