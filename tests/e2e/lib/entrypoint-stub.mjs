// 入口脚本监督逻辑测试用的替身子进程（tests/e2e/entrypoint-supervise.sh）。
// 用法：node entrypoint-stub.mjs <名称> <事件文件> [选项 JSON]
//   handleSignals（默认 true）：false 时不处理信号，与真实 collector 一样被 TERM 直接结束（退出码 143）
//   termDelayMs / termExitCode：收到第一个 TERM 或 INT 后多久、以什么退出码退出（模拟优雅停止）
//   secondSignalExitCode：停止过程中再次收到信号时立即以该退出码退出
//   exitAfterMs / exitCode：不等信号，启动后多久自行退出（模拟崩溃或失去租约）
// 每个事件写一行到事件文件：<毫秒时间戳> <名称> <事件>
import { appendFileSync } from "node:fs";

const [name, eventsFile, optionsJson = "{}"] = process.argv.slice(2);
const options = { handleSignals: true, ...JSON.parse(optionsJson) };
const record = (event) =>
  appendFileSync(eventsFile, `${Date.now()} ${name} ${event}\n`);

record(`start ${process.pid}`);
let signals = 0;
if (options.handleSignals) {
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.on(signal, () => {
      signals += 1;
      record(`got ${signal} ${signals}`);
      if (signals > 1) {
        record("exit-now");
        process.exit(options.secondSignalExitCode ?? 1);
      }
      setTimeout(() => {
        record(`exit ${options.termExitCode ?? 0}`);
        process.exit(options.termExitCode ?? 0);
      }, options.termDelayMs ?? 0);
    });
  }
}
if (options.exitAfterMs !== undefined)
  setTimeout(() => {
    record(`exit ${options.exitCode ?? 0}`);
    process.exit(options.exitCode ?? 0);
  }, options.exitAfterMs);
setInterval(() => {}, 1 << 30);
