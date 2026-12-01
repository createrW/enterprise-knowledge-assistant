/**
 * 对话路径上模型调用的指标与追踪（KTD6、KTD7）。
 *
 * 网页对话、/v1 对话、嵌入组件与 OpenAI 兼容接口都经 resolveProviderConnector 取得连接器，
 * 在那里包装一次，四条路径的模型调用就都被计入，不必逐个调用点改。
 *
 * 对话失败在 SSE 中以 abort 帧表达、HTTP 状态恒为 200，所以成败按调用结果判定：
 * - 同步调用：返回即成功，抛错按错误类型分为 timeout / aborted / error；
 * - 流式调用：上游的 handleStream 在流出错或客户端断开时写 abort 帧后正常返回，不抛错。
 *   这里包装流的迭代器记下迭代中的错误（照原样抛给上游处理），并记下客户端是否在流结束
 *   前断开，handleStream 返回时据此判定结果。token 数取自 LLMPerformanceMonitor 写入的
 *   stream.metrics。
 */
const { recordLlmCall, recordLlmTtft } = require("./metrics");
const { startSpan, endSpan } = require("./tracing");

const INSTRUMENTED = Symbol("ckb.llmInstrumented");
const CALL = Symbol("ckb.llmCall");

/** 按错误判定调用结果：用户或客户端中止、超时、其他错误。 */
function classifyLlmError(error) {
  const name = String(error?.name || "");
  const message = String(error?.message || "");
  if (/abort/i.test(name) || error?.code === "ABORT_ERR") return "aborted";
  if (/timeout/i.test(name) || /timed?[\s-]?out/i.test(message))
    return "timeout";
  return "error";
}

function begin(labels) {
  return {
    labels,
    startedAt: process.hrtime.bigint(),
    span: startSpan("llm.chat", {
      "gen_ai.system": labels.provider,
      "gen_ai.request.model": labels.model,
    }),
    error: null,
    done: false,
    ttftRecorded: false,
  };
}

function markTtft(call) {
  if (!call || call.ttftRecorded) return;
  call.ttftRecorded = true;
  const ttftSeconds = Number(process.hrtime.bigint() - call.startedAt) / 1e9;
  recordLlmTtft({ ...call.labels, ttftSeconds });
}

function settle(call, outcome, usage = null, error = null) {
  if (call.done) return;
  call.done = true;
  const durationSeconds =
    Number(process.hrtime.bigint() - call.startedAt) / 1e9;
  recordLlmCall({
    ...call.labels,
    outcome,
    durationSeconds,
    promptTokens: usage?.prompt_tokens,
    completionTokens: usage?.completion_tokens,
  });
  endSpan(call.span, {
    error: outcome === "success" ? null : error || new Error(outcome),
    attributes: {
      "ckb.llm.outcome": outcome,
      "gen_ai.usage.input_tokens": usage?.prompt_tokens,
      "gen_ai.usage.output_tokens": usage?.completion_tokens,
    },
  });
}

/** 包装流式响应：记录首字延迟（TTFT）与流中的错误（照原样抛出，上游处理方式不变）。 */
function watchStream(stream, call) {
  if (!stream || typeof stream !== "object") return;
  const iterate = stream[Symbol.asyncIterator];
  if (typeof iterate === "function") {
    stream[Symbol.asyncIterator] = function () {
      const iterator = iterate.call(stream);
      return {
        async next(...args) {
          try {
            const result = await iterator.next(...args);
            if (!result?.done) markTtft(call);
            return result;
          } catch (error) {
            call.error = error;
            throw error;
          }
        },
        return: async (value) =>
          iterator.return ? iterator.return(value) : { done: true, value },
        [Symbol.asyncIterator]() {
          return this;
        },
      };
    };
  }
  if (typeof stream.on === "function") {
    stream.on("streamEvent", (event) => {
      if (event?.type === "content_block_delta") markTtft(call);
    });
    stream.on("error", (error) => {
      call.error = error;
    });
  }
}

/**
 * 包装一个对话连接器的 getChatCompletion、streamGetChatCompletion 与 handleStream。
 * 同一个实例只包装一次。
 * @param {object} connector
 * @param {{provider: string, model: string}} labels
 */
function instrumentChatConnector(connector, { provider, model }) {
  if (!connector || typeof connector !== "object" || connector[INSTRUMENTED])
    return connector;
  const labels = {
    provider: provider || "unknown",
    model: model || connector.model || "unknown",
  };

  if (typeof connector.getChatCompletion === "function") {
    const original = connector.getChatCompletion.bind(connector);
    connector.getChatCompletion = async (...args) => {
      const call = begin(labels);
      try {
        const result = await original(...args);
        settle(call, "success", result?.metrics);
        return result;
      } catch (error) {
        settle(call, classifyLlmError(error), null, error);
        throw error;
      }
    };
  }

  if (typeof connector.streamGetChatCompletion === "function") {
    const original = connector.streamGetChatCompletion.bind(connector);
    connector.streamGetChatCompletion = async (...args) => {
      const call = begin(labels);
      let stream;
      try {
        stream = await original(...args);
      } catch (error) {
        settle(call, classifyLlmError(error), null, error);
        throw error;
      }
      if (stream && typeof stream === "object") {
        stream[CALL] = call;
        watchStream(stream, call);
      } else {
        settle(call, "success");
      }
      return stream;
    };
  }

  if (typeof connector.handleStream === "function") {
    const original = connector.handleStream.bind(connector);
    connector.handleStream = async (response, stream, ...rest) => {
      const call = stream?.[CALL];
      if (!call) return original(response, stream, ...rest);
      let clientLeft = false;
      const onClose = () => {
        clientLeft = true;
      };
      response?.once?.("close", onClose);
      try {
        const text = await original(response, stream, ...rest);
        const outcome = call.error
          ? classifyLlmError(call.error)
          : clientLeft
            ? "aborted"
            : "success";
        settle(call, outcome, stream.metrics, call.error);
        return text;
      } catch (error) {
        settle(call, classifyLlmError(error), stream.metrics, error);
        throw error;
      } finally {
        response?.removeListener?.("close", onClose);
      }
    };
  }

  connector[INSTRUMENTED] = true;
  return connector;
}

module.exports = { instrumentChatConnector, classifyLlmError };
