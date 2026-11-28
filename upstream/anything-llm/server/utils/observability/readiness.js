/**
 * 就绪检查（KTD8）：公开的 GET /api/ready 只返回布尔结果，全部探针通过返回 200，否则 503。
 * /api/ping 仍是存活检查；编排的健康检查改用就绪检查。
 *
 * 就绪检查由可注册的探针组成：本模块注册数据库、向量库与索引 worker 心跳三项，
 * U11 注册租约与启动任务。每个探针有超时，异常与超时都按“未通过”处理；
 * 同一时刻的多次检查合并为一次执行，频繁的健康检查不会叠加压力。
 * 响应中只有探针名与布尔值，不暴露错误信息。
 */
const { setReadinessSource } = require("./metrics");

const DEFAULT_PROBE_TIMEOUT_MS = 2_000;
/** @type {Map<string, () => boolean|Promise<boolean>>} */
const probes = new Map();
let inFlight = null;

/**
 * 注册（或替换）一个就绪探针。探针返回 true 表示通过；返回其他值、抛错或超时都算未通过。
 * @returns {() => void} 取消注册
 */
function registerProbe(name, check) {
  probes.set(name, check);
  return () => {
    if (probes.get(name) === check) probes.delete(name);
  };
}

async function runProbe(check, timeoutMs) {
  let timer;
  try {
    const outcome = await Promise.race([
      Promise.resolve().then(check),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
    return outcome === true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 运行全部探针。没有任何探针时视为未就绪（启动尚未完成）。
 * @returns {Promise<{ready: boolean, checks: Record<string, boolean>}>}
 */
function evaluateReadiness({ timeoutMs = DEFAULT_PROBE_TIMEOUT_MS } = {}) {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const entries = [...probes.entries()];
    const results = await Promise.all(
      entries.map(([, check]) => runProbe(check, timeoutMs))
    );
    const checks = Object.fromEntries(
      entries.map(([name], index) => [name, results[index]])
    );
    return { ready: entries.length > 0 && results.every(Boolean), checks };
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** GET /api/ready 的处理函数。 */
async function readinessHandler(_request, response) {
  const { ready, checks } = await evaluateReadiness();
  response.status(ready ? 200 : 503).json({ ready, checks });
}

/** 注册 U10 的三项探针：数据库可查询、向量库可连接、索引 worker 心跳新鲜。 */
function registerDefaultProbes() {
  registerProbe("database", async () => {
    const prisma = require("../prisma");
    await prisma.$queryRaw`SELECT 1`;
    return true;
  });
  registerProbe("vectorDb", async () => {
    const { getVectorDbClass } = require("../helpers");
    const vectorDb = getVectorDbClass();
    if (typeof vectorDb.heartbeat === "function") await vectorDb.heartbeat();
    else await vectorDb.connect();
    return true;
  });
  registerProbe("indexWorker", () => {
    const { DocumentIndexWorker } = require("../DocumentIndexWorker");
    return DocumentIndexWorker.instance().isAlive();
  });
}

setReadinessSource(evaluateReadiness);

module.exports = {
  registerProbe,
  evaluateReadiness,
  readinessHandler,
  registerDefaultProbes,
  DEFAULT_PROBE_TIMEOUT_MS,
};
