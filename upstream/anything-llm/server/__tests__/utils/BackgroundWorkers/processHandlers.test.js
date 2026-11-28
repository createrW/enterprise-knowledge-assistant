/* eslint-env jest */
// U11（KTD15、KTD3）：后台任务服务启动后不得接管进程级的信号与异常处理。
// 上游在 boot() 里调用 @ladjs/graceful 的 listen()，它会：
//   - 为 SIGTERM、SIGINT、SIGHUP、SIGUSR2 安装处理，停掉 Bree 后直接 process.exit，
//     服务端的优雅停止（等待索引尝试、释放租约）因此被截断；
//   - 把 unhandledRejection 重新抛出、在 uncaughtException 时立即 process.exit(1)，
//     违背“未处理的拒绝只记录、进程继续运行”（KTD3），也让快速停止钩子来不及执行。
// 停止 Bree 由服务端的停止流程显式调用 BackgroundService.stop() 完成。
jest.mock("@mintplex-labs/bree", () =>
  jest.fn().mockImplementation(() => ({
    start: jest.fn(),
    stop: jest.fn(async () => {}),
    config: { jobs: [] },
  }))
);
jest.mock("../../../models/documentSyncQueue", () => ({
  DocumentSyncQueue: { enabled: jest.fn(async () => false) },
}));
jest.mock("../../../models/systemSettings", () => ({
  SystemSettings: {
    autoMemoriesEnabled: jest.fn(async () => false),
    // 多用户模式下不注册定时任务（与演示栈一致）
    isMultiUserMode: jest.fn(async () => true),
  },
}));
jest.mock("../../../models/scheduledJobRun", () => ({
  ScheduledJobRun: { failOrphanedRuns: jest.fn(async () => 0) },
}));

const EVENTS = [
  "SIGTERM",
  "SIGINT",
  "SIGHUP",
  "SIGUSR2",
  "unhandledRejection",
  "uncaughtException",
  "message",
];

describe("BackgroundService process handlers", () => {
  let logSpy;
  beforeEach(() => {
    logSpy = jest.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => logSpy.mockRestore());

  it("boots without installing process-level signal or error handlers", async () => {
    const { BackgroundService } = require("../../../utils/BackgroundWorkers");
    const before = Object.fromEntries(
      EVENTS.map((event) => [event, process.listenerCount(event)])
    );
    const service = new BackgroundService();
    await service.boot();
    try {
      const after = Object.fromEntries(
        EVENTS.map((event) => [event, process.listenerCount(event)])
      );
      expect(after).toEqual(before);
    } finally {
      await service.stop();
    }
  });
});
