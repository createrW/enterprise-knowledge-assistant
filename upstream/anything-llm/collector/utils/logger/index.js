const winston = require("winston");

// triple-beam 的 MESSAGE：传输层实际写出的文本
const MESSAGE = Symbol.for("message");
// 终端颜色码以控制字符 ESC 开头，这里就是要匹配它
// eslint-disable-next-line no-control-regex
const ANSI_ESCAPES = /\u001b\[[0-9;]*m/g;

/** 与 server 一致：LOG_FORMAT=json 时每条日志一行 JSON，否则保持上游的彩色文本。 */
function jsonLogsEnabled(env = process.env) {
  return (
    String(env.LOG_FORMAT || "")
      .trim()
      .toLowerCase() === "json"
  );
}

const jsonLineFormat = winston.format((info) => {
  const line = {
    time: new Date().toISOString(),
    level: info.level,
    service: info.service,
    message: String(info.message ?? "").replace(ANSI_ESCAPES, ""),
  };
  if (info.origin) line.origin = info.origin;
  info[MESSAGE] = JSON.stringify(line);
  return info;
});

class Logger {
  logger = console;
  static _instance;
  constructor() {
    if (Logger._instance) return Logger._instance;
    const json = jsonLogsEnabled();
    this.logger =
      process.env.NODE_ENV === "production" || json
        ? this.getWinstonLogger(json)
        : console;
    Logger._instance = this;
  }

  getWinstonLogger(json = false) {
    const logger = winston.createLogger({
      level: "info",
      defaultMeta: { service: "collector" },
      transports: [
        new winston.transports.Console({
          format: json
            ? jsonLineFormat()
            : winston.format.combine(
                winston.format.colorize(),
                winston.format.printf(
                  ({ level, message, service, origin = "" }) => {
                    return `\x1b[36m[${service}]\x1b[0m${
                      origin ? `\x1b[33m[${origin}]\x1b[0m` : ""
                    } ${level}: ${message}`;
                  }
                )
              ),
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
 * @returns {winston.Logger | console} - instantiated logger interface.
 */
function setLogger() {
  return new Logger().logger;
}
module.exports = setLogger;
module.exports.jsonLogsEnabled = jsonLogsEnabled;
module.exports.jsonLineFormat = jsonLineFormat;
