/**
 * 服务启动（KTD15）。
 *
 * index.js 先用 createAppServer 创建 HTTP 或 HTTPS 服务器并挂上 WebSocket，再注册全部路由，
 * 最后调用 bootServer：安装停止信号处理、注册就绪探针，按顺序执行启动任务，全部成功后才开始监听。
 * 两条启动路径共用同一套启动任务（原来 HTTP 与 HTTPS 各有一份监听回调，HTTPS 还在路由注册之前就开始监听）。
 * 启动任务失败时走停止流程（释放已取得的租约、停止已启动的 worker），以任务的退出码退出，不开始监听。
 */
const http = require("http");
const { DocumentIndexWorker } = require("../DocumentIndexWorker");
const { InstanceLease, LEASE_EXIT_CODE } = require("./instanceLease");
const {
  BootTaskError,
  runBootTasks,
  bootTasks,
  registerBootProbes,
  EXIT_FAILURE,
} = require("./runBootTasks");
const { createShutdown } = require("./shutdown");

// Testing SSL? You can make a self signed certificate and point the ENVs to that location
// make a directory in server called 'sslcert' - cd into it
// - openssl genrsa -aes256 -passout pass:gsahdg -out server.pass.key 4096
// - openssl rsa -passin pass:gsahdg -in server.pass.key -out server.key
// - rm server.pass.key
// - openssl req -new -key server.key -out server.csr
// Update .env keys with the correct values and boot. These are temporary and not real SSL certs - only use for local.
// Test with https://localhost:3001/api/ping
// build and copy frontend to server/public with correct API_BASE and start server in prod model and all should be ok

/**
 * 创建服务器但不监听。设置了 ENABLE_HTTPS 且证书可读时为 HTTPS，否则（含读取证书失败）为 HTTP。
 * @returns {{server: import("http").Server, protocol: "HTTP"|"HTTPS"}}
 */
function createAppServer(app) {
  if (!app) throw new Error('No "app" defined - crashing!');
  if (process.env.ENABLE_HTTPS) {
    try {
      console.log(
        `\x1b[33m[SSL BOOT ENABLED]\x1b[0m Loading the certificate and key for HTTPS mode...`
      );
      const fs = require("fs");
      const https = require("https");
      const credentials = {
        key: fs.readFileSync(process.env.HTTPS_KEY_PATH),
        cert: fs.readFileSync(process.env.HTTPS_CERT_PATH),
      };
      return {
        server: https.createServer(credentials, app),
        protocol: "HTTPS",
      };
    } catch (e) {
      console.error(
        `\x1b[31m[SSL BOOT FAILED]\x1b[0m ${e.message} - falling back to HTTP boot.`,
        {
          ENABLE_HTTPS: process.env.ENABLE_HTTPS,
          HTTPS_KEY_PATH: process.env.HTTPS_KEY_PATH,
          HTTPS_CERT_PATH: process.env.HTTPS_CERT_PATH,
          stacktrace: e.stack,
        }
      );
    }
  }
  return { server: http.createServer(app), protocol: "HTTP" };
}

/** 开始监听；端口被占用等错误以拒绝返回。 */
function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port);
  });
}

/** 停止后台任务（Bree）并冲刷上游遥测（原来在 SIGINT 时做）。 */
async function stopBackground() {
  const { BackgroundService } = require("../BackgroundWorkers");
  await BackgroundService._instance?.stop();
  const { Telemetry } = require("../../models/telemetry");
  await Telemetry.flush();
}

/**
 * 执行启动任务后开始监听。
 * @param {import("express").Express} app
 * @param {import("http").Server} server createAppServer 创建的服务器
 * @param {object} [options]
 * @returns {Promise<{started: boolean, controller: ReturnType<typeof createShutdown>}>}
 */
async function bootServer(
  app,
  server,
  {
    port = 3001,
    protocol = "HTTP",
    lease = new InstanceLease(),
    worker = DocumentIndexWorker.instance(),
    logger = console,
    exit = (code) => process.exit(code),
    sleep,
    processRef = process,
  } = {}
) {
  if (!app || !server)
    throw new Error("bootServer needs the app and its server");
  const tracing = require("../observability/tracing");
  const { registerFastShutdownHook } = require("./processGuards");

  let bootCompleted = false;
  const controller = createShutdown({
    getServer: () => server,
    worker,
    lease,
    stopBackground,
    flushTracing: () => tracing.shutdownTracing(),
    exit,
    logger,
  });
  controller.install(processRef);
  // 未捕获异常时的快速停止（KTD3）也释放租约，重启后的进程不必等租约过期
  registerFastShutdownHook(() => lease.release());
  registerBootProbes({
    lease,
    isBootCompleted: () => bootCompleted,
    isShuttingDown: () => controller.state.shuttingDown,
  });

  const tasks = bootTasks({
    lease,
    worker,
    // 失去租约：另一个实例可能已经在写，不等待索引尝试、不释放租约，尽快退出
    onLeaseLost: ({ reason }) =>
      controller.shutdown({
        reason: `lease lost (${reason})`,
        exitCode: LEASE_EXIT_CODE,
        drainMs: 0,
        releaseLease: false,
      }),
  });

  try {
    const outcome = await runBootTasks(tasks.beforeListen, {
      logger,
      sleep,
      shouldStop: () => controller.state.shuttingDown,
    });
    // 启动期间收到了停止信号：停止流程负责退出
    if (outcome.aborted || controller.state.shuttingDown)
      return { started: false, controller };
    await listen(server, port);
  } catch (error) {
    if (controller.state.shuttingDown) return { started: false, controller };
    const exitCode =
      error instanceof BootTaskError ? error.exitCode : EXIT_FAILURE;
    const where = error instanceof BootTaskError ? ` at "${error.task}"` : "";
    logger.error(
      `[boot] startup failed${where}: ${error?.cause?.message || error?.message}; exiting with code ${exitCode} without serving requests`
    );
    await controller.shutdown({
      reason: "startup failed",
      exitCode,
      drainMs: 0,
    });
    return { started: false, controller };
  }

  bootCompleted = true;
  logger.log(`Primary server in ${protocol} mode listening on port ${port}`);
  // 预热任务不阻塞监听，失败只记录
  runBootTasks(tasks.afterListen, { logger, sleep }).catch((error) =>
    logger.error(`[boot] warm-up tasks failed: ${error?.message}`)
  );
  return { started: true, controller };
}

module.exports = {
  createAppServer,
  bootServer,
  listen,
};
