/**
 * 请求上下文（KTD5）：用 AsyncLocalStorage 在异步调用链中携带关联 ID 等请求级信息，
 * 日志、审计事件与错误响应据此带上同一个关联 ID。与 MCP 身份透传
 * （utils/MCP/identity.js）使用各自独立的存储，互不影响。
 *
 * 上下文字段：
 * - requestId        服务端生成的关联 ID（UUID）。写入响应头 X-Request-Id、日志与审计事件；创建后不再改变。
 * - clientRequestId  调用方传入、格式合法的 X-Request-Id。只记入日志，不进入审计记录，
 *                    避免调用方借此伪造与其他请求的关联关系。
 * - traceId          追踪 ID（接入追踪后填写）。
 * - entry            入口：web | api | embed | agent_ws | internal。
 * - userId           鉴权之后得知的用户 ID。
 * - keyPrefix        经 API key 鉴权时 key 的前缀（不是 key 本身）。
 */
const { AsyncLocalStorage, AsyncResource } = require("node:async_hooks");
const crypto = require("node:crypto");

/** @typedef {{requestId: string, clientRequestId: string|null, traceId: string|null, entry: string, userId: number|null, keyPrefix: string|null}} RequestContext */

/** @type {AsyncLocalStorage<RequestContext>} */
const storage = new AsyncLocalStorage();
const ANNOTATABLE = ["traceId", "entry", "userId", "keyPrefix"];
const BOUND = Symbol("ckb.requestContextBound");

/**
 * @param {{entry?: string, clientRequestId?: string|null}} [options]
 * @returns {RequestContext}
 */
function createRequestContext({
  entry = "internal",
  clientRequestId = null,
} = {}) {
  return {
    requestId: crypto.randomUUID(),
    clientRequestId,
    traceId: null,
    entry,
    userId: null,
    keyPrefix: null,
  };
}

/** @returns {RequestContext|null} 当前的请求上下文；不在请求中时为 null。 */
function currentContext() {
  return storage.getStore() ?? null;
}

/** @returns {string|null} 当前请求的关联 ID；不在请求中时为 null。 */
function currentRequestId() {
  return storage.getStore()?.requestId ?? null;
}

/**
 * 在给定上下文中执行 fn：fn 及其发起的全部异步操作都读到这个上下文。
 * @template T
 * @param {RequestContext} context
 * @param {() => T} fn
 * @returns {T}
 */
function runWithContext(context, fn) {
  return storage.run(context, fn);
}

/**
 * 给当前上下文补充鉴权后才知道的信息（用户、key 前缀、入口、追踪 ID）。
 * 关联 ID 不可修改；不在请求中时什么也不做。
 * @param {Partial<RequestContext>} fields
 */
function annotateContext(fields = {}) {
  const context = storage.getStore();
  if (!context) return;
  for (const key of ANNOTATABLE)
    if (fields[key] !== undefined) context[key] = fields[key];
}

/**
 * 把事件发射器的 emit 绑定到当前上下文。
 * 流事件（数据块、结束、关闭）由连接层触发，监听器默认运行在连接建立时的上下文里：
 * 例如 multer 读完上传后调用 next()，之后的处理函数就读不到请求上下文。
 * 绑定之后，这些监听器在当前请求的上下文中执行。同一个发射器只绑定一次。
 * @template {import("node:events").EventEmitter} E
 * @param {E} emitter
 * @returns {E}
 */
function bindEmitterToContext(emitter) {
  if (!emitter || typeof emitter.emit !== "function" || emitter[BOUND])
    return emitter;
  const original = emitter.emit;
  emitter.emit = AsyncResource.bind(function boundEmit(...args) {
    return original.apply(emitter, args);
  });
  emitter[BOUND] = true;
  return emitter;
}

module.exports = {
  createRequestContext,
  currentContext,
  currentRequestId,
  runWithContext,
  annotateContext,
  bindEmitterToContext,
};
