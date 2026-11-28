const winston = require("winston");
const { redactText } = require("../security/redact");
const { currentContext } = require("../observability/requestContext");

// triple-beam 的 MESSAGE：传输层实际写出的文本
const MESSAGE = Symbol.for("message");
// 终端颜色码以控制字符 ESC 开头，这里就是要匹配它
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPES = /\u001b\[[0-9;]*m/g;
// 调用方显式传入请求上下文时使用的键（例如连接关闭时已经不在请求的异步链里）
const CONTEXT_KEY = "request_context";
// 由格式本身生成、调用方传入的同名字段不能覆盖的键
const RESERVED = new Set([
  "time",
  "level",
  "service",
  "message",
  "request_id",
  "trace_id",
  "client_request_id",
  "origin",
  CONTEXT_KEY,
]);

/** LOG_FORMAT=json 时输出 JSON 行（KTD9）；否则保持上游的彩色文本。 */
function jsonLogsEnabled(env = process.env) {
  return (
    String(env.LOG_FORMAT || "")
      .trim()
      .toLowerCase() === "json"
  );
}

/**
 * JSON 行格式：每条日志一行 JSON。固定字段为时间、级别、服务、消息、关联 ID、追踪 ID，
 * 有则附带调用方传入的关联 ID 与用户 ID；调用方传入的结构化字段（例如访问日志的路由、
 * 状态码、耗时）附加在后面。消息去掉终端颜色码，并经过统一脱敏。
 * 服务名在创建格式时固定（winston 在格式化之前已把默认字段与调用方字段合并，
 * 格式里分辨不出 service 是谁写的）。
 */
const jsonLineFormat = winston.format((info, options = {}) => {
  const context = info[CONTEXT_KEY] ?? currentContext();
  const line = {
    time: new Date().toISOString(),
    level: info.level,
    service: options.service ?? info.service,
    message: redactText(String(info.message ?? "").replace(ANSI_ESCAPES, "")),
    request_id: context?.requestId ?? null,
    trace_id: context?.traceId ?? null,
  };
  if (context?.clientRequestId)
    line.client_request_id = context.clientRequestId;
  if (context?.userId != null) line.user_id = context.userId;
  if (info.origin) line.origin = info.origin;
  for (const [key, value] of Object.entries(info)) {
    if (RESERVED.has(key) || key in line) continue;
    line[key] = value;
  }
  info[MESSAGE] = JSON.stringify(line);
  return info;
});

/** 上游的彩色文本格式；消息同样经过统一脱敏，格式本身不变。 */
const textLineFormat = winston.format.combine(
  winston.format.colorize(),
  winston.format.printf(({ level, message, service, origin = "" }) => {
    return `\x1b[36m[${service}]\x1b[0m${origin ? `\x1b[33m[${origin}]\x1b[0m` : ""} ${level}: ${redactText(String(message))}`;
  })
);

class Logger {
  logger = console;
  json = false;
  static _instance;
  /** @param {{service?: string}} [options] 服务名：主进程为 backend，后台任务子进程为 bg-worker */
  constructor({ service = "backend" } = {}) {
    if (Logger._instance) return Logger._instance;
    this.json = jsonLogsEnabled();
    this.logger =
      process.env.NODE_ENV === "production" || this.json
        ? this.getWinstonLogger(this.json, service)
        : console;
    Logger._instance = this;
  }

  getWinstonLogger(json = false, service = "backend") {
    const logger = winston.createLogger({
      level: "info",
      defaultMeta: { service },
      transports: [
        new winston.transports.Console({
          format: json ? jsonLineFormat({ service }) : textLineFormat,
        }),
      ],
    });

    function formatArgs(args) {
      return args
        .map((arg) => {
          if (arg instanceof Error) {
            return arg.stack; // If argument is an Error object, return its stack trace
          } else if (typeof arg === "object") {
            return JSON.stringify(arg); // Convert objects to JSON string
          } else {
            return arg; // Otherwise, return as-is
          }
        })
        .join(" ");
    }

    console.log = function (...args) {
      logger.info(formatArgs(args));
    };
    console.error = function (...args) {
      logger.error(formatArgs(args));
    };
    if (json) {
      // JSON 模式下每一行都必须是 JSON：info、warn、debug 也经过 winston，级别按名称对应
      console.info = function (...args) {
        logger.info(formatArgs(args));
      };
      console.warn = function (...args) {
        logger.warn(formatArgs(args));
      };
      console.debug = function (...args) {
        logger.debug(formatArgs(args));
      };
    } else {
      console.info = function (...args) {
        logger.warn(formatArgs(args));
      };
    }
    return logger;
  }
}

/**
 * Sets and overrides Console methods for logging when called.
 * This is a singleton method and will not create multiple loggers.
 * @param {{service?: string}} [options] - 只在本进程第一次调用时生效
 * @returns {winston.Logger | console} - instantiated logger interface.
 */
function setLogger(options) {
  return new Logger(options).logger;
}

/**
 * 写一条带结构化字段的日志（例如访问日志）。JSON 模式下字段成为 JSON 的键；
 * 文本模式下以 JSON 附在消息后面。
 * @param {"info"|"warn"|"error"|"debug"} level
 * @param {string} message
 * @param {Record<string, unknown>} [fields]
 * @param {object|null} [context] 请求上下文；默认取当前异步链中的上下文
 */
function logStructured(
  level,
  message,
  fields = {},
  context = currentContext()
) {
  const instance = new Logger();
  if (instance.json) {
    instance.logger.log(level, message, { ...fields, [CONTEXT_KEY]: context });
    return;
  }
  const line = `${message} ${JSON.stringify(fields)}`;
  if (level === "error") console.error(line);
  else console.log(line);
}

module.exports = setLogger;
module.exports.jsonLogsEnabled = jsonLogsEnabled;
module.exports.jsonLineFormat = jsonLineFormat;
module.exports.logStructured = logStructured;
module.exports.CONTEXT_KEY = CONTEXT_KEY;
