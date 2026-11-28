/* eslint-env jest */
// models-5：对话请求有单次截止时间（LLM_REQUEST_TIMEOUT_MS），且优先于上游 patchSdkTimeouts
// 的 10 分钟全局默认值；重试次数仍由 ANYTHINGLLM_MAX_RETRIES 控制（默认 0，不重试）。
const http = require("http");

let server;
let hits = 0;
let baseUrl;

beforeAll(async () => {
  server = http.createServer((request) => {
    // 只计数，不响应：模拟一个卡住的模型服务。
    if (request.url.endsWith("/chat/completions")) hits += 1;
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.GENERIC_OPEN_AI_BASE_PATH = baseUrl;
  process.env.GENERIC_OPEN_AI_MODEL_PREF = "ckb-alpha";
  process.env.GENERIC_OPEN_AI_API_KEY = "mock-key";
  process.env.LLM_REQUEST_TIMEOUT_MS = "300";
  delete process.env.ANYTHINGLLM_MAX_RETRIES;
  delete process.env.ANYTHINGLLM_FETCH_TIMEOUT;
  // 与生产启动顺序一致：先打全局补丁，再加载 provider。
  require("../../../../utils/boot/patchSdkTimeouts")();
});

afterAll(async () => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
  for (const key of [
    "GENERIC_OPEN_AI_BASE_PATH",
    "GENERIC_OPEN_AI_MODEL_PREF",
    "GENERIC_OPEN_AI_API_KEY",
    "LLM_REQUEST_TIMEOUT_MS",
  ])
    delete process.env[key];
});

beforeEach(() => {
  hits = 0;
});

const quiet = () =>
  ["log", "warn", "error"].map((level) =>
    jest.spyOn(console, level).mockImplementation(() => {})
  );

it("a sync chat that gets no answer fails after the configured deadline, without retrying", async () => {
  const spies = quiet();
  try {
    const {
      GenericOpenAiLLM,
    } = require("../../../../utils/AiProviders/genericOpenAi");
    const llm = new GenericOpenAiLLM();
    const started = Date.now();
    await expect(
      llm.getChatCompletion([{ role: "user", content: "hi" }], {})
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(hits).toBe(1);
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
});

it("a streaming chat that gets no answer fails after the configured deadline", async () => {
  const spies = quiet();
  try {
    const {
      GenericOpenAiLLM,
    } = require("../../../../utils/AiProviders/genericOpenAi");
    const llm = new GenericOpenAiLLM();
    const started = Date.now();
    await expect(
      llm.streamGetChatCompletion([{ role: "user", content: "hi" }], {})
    ).rejects.toThrow(/timed out/i);
    expect(Date.now() - started).toBeLessThan(5_000);
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
});
