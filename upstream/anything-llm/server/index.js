process.env.NODE_ENV === "development"
  ? require("dotenv").config({ path: `.env.${process.env.NODE_ENV}` })
  : require("dotenv").config();

require("./utils/logger")();
// 密钥校验（U13）：生产模式下 JWT_SECRET、SIG_KEY、SIG_SALT 缺失、为占位符或过短即以 78 退出。
// 必须在加载其他应用模块之前：validatedRequest 在模块加载时就实例化加密管理器，缺失时会立刻生成新密钥
require("./utils/security/secretsCheck").enforceSecrets();
// 进程级防护：一个请求内的异步异常不再让进程退出（KTD3）。
const {
  installProcessGuards,
  registerFastShutdownHook,
} = require("./utils/boot/processGuards");
installProcessGuards();
// 追踪（KTD7）：只有设置了 OTEL_EXPORTER_OTLP_ENDPOINT 才初始化 SDK；快速停止时冲刷
const tracing = require("./utils/observability/tracing");
tracing.initTracing();
registerFastShutdownHook(() => tracing.shutdownTracing());
require("./utils/boot/patchSdkTimeouts")();
require("./utils/helpers/modelPricing"); // boots the model pricing cache refresh
const express = require("express");
const bodyParser = require("body-parser");
const { corsPolicy } = require("./utils/security/cors");
const path = require("path");
const { reqBody } = require("./utils/http");
const { systemEndpoints } = require("./endpoints/system");
const { workspaceEndpoints } = require("./endpoints/workspaces");
const { chatEndpoints } = require("./endpoints/chat");
const { embeddedEndpoints } = require("./endpoints/embed");
const { embedManagementEndpoints } = require("./endpoints/embedManagement");
const { getVectorDbClass } = require("./utils/helpers");
const { adminEndpoints } = require("./endpoints/admin");
const { modelRouterEndpoints } = require("./endpoints/modelRouter");
const { inviteEndpoints } = require("./endpoints/invite");
const { utilEndpoints } = require("./endpoints/utils");
const { developerEndpoints } = require("./endpoints/api");
const { extensionEndpoints } = require("./endpoints/extensions");
const { createAppServer, bootServer } = require("./utils/boot");
const { workspaceThreadEndpoints } = require("./endpoints/workspaceThreads");
const { documentEndpoints } = require("./endpoints/document");
const { agentWebsocket } = require("./endpoints/agentWebsocket");
const {
  agentSkillWhitelistEndpoints,
} = require("./endpoints/agentSkillWhitelist");
const { agentFileServerEndpoints } = require("./endpoints/agentFileServer");
const { experimentalEndpoints } = require("./endpoints/experimental");
const { browserExtensionEndpoints } = require("./endpoints/browserExtension");
const { userApiKeyEndpoints } = require("./endpoints/userApiKeys");
const { themePalettesEndpoints } = require("./endpoints/themePalettes");
const { communityHubEndpoints } = require("./endpoints/communityHub");
const { agentFlowEndpoints } = require("./endpoints/agentFlows");
const { mcpServersEndpoints } = require("./endpoints/mcpServers");
const { mcpCredentialEndpoints } = require("./endpoints/mcpCredentials");
const { toolCallLogEndpoints } = require("./endpoints/toolCallLogs");
const { mobileEndpoints } = require("./endpoints/mobile");
const { webPushEndpoints } = require("./endpoints/webPush");
const { telegramEndpoints } = require("./endpoints/telegram");
const { scheduledJobEndpoints } = require("./endpoints/scheduledJobs");
const {
  outlookAgentEndpoints,
} = require("./endpoints/utils/outlookAgentUtils");
const {
  googleAgentSkillEndpoints,
} = require("./endpoints/utils/googleAgentSkillEndpoints");
const { memoryEndpoints } = require("./endpoints/memory");
const { httpLogger } = require("./middleware/httpLogger");
const { httpErrorHandler, requestIdOf } = require("./utils/http/asyncRoute");
const { requestIdMiddleware } = require("./utils/observability/requestId");
const {
  readinessHandler,
  registerDefaultProbes,
} = require("./utils/observability/readiness");
const { startMetricsServer } = require("./utils/observability/metrics");
const { asyncRoute } = require("./utils/http/asyncRoute");
const app = express();
const apiRouter = express.Router();
const FILE_LIMIT = "3GB";
const EMBED_BODY_LIMIT = "1mb";

// 关联 ID 挂在最前面（KTD5）：之后的全部中间件、处理函数、日志与审计事件都在同一个请求上下文里
app.use(requestIdMiddleware);
// 就绪检查（KTD8）：公开、只返回布尔值；/api/ping 仍是存活检查
registerDefaultProbes();
app.get("/api/ready", asyncRoute(readinessHandler));
// Only log HTTP requests in development mode and if the ENABLE_HTTP_LOGGER environment variable is set to true
if (
  process.env.NODE_ENV === "development" &&
  !!process.env.ENABLE_HTTP_LOGGER
) {
  app.use(
    httpLogger({
      enableTimestamps: !!process.env.ENABLE_HTTP_LOGGER_TIMESTAMPS,
    })
  );
}
// 跨域（U13，KTD18）：只对 CORS_ALLOWED_ORIGINS 中的来源开放；嵌入组件、浏览器扩展与开发模式保持上游的反射
app.use(corsPolicy());
// Embed endpoints are public-facing and only accept small payloads, so parse them
// first with a tight limit. The global parsers below skip already-parsed bodies.
app.use("/api/embed", [
  bodyParser.text({ limit: EMBED_BODY_LIMIT }),
  bodyParser.json({ limit: EMBED_BODY_LIMIT }),
  bodyParser.urlencoded({ limit: EMBED_BODY_LIMIT, extended: true }),
]);
app.use(bodyParser.text({ limit: FILE_LIMIT }));
app.use(bodyParser.json({ limit: FILE_LIMIT }));
app.use(
  bodyParser.urlencoded({
    limit: FILE_LIMIT,
    extended: true,
  })
);
app.use((err, request, response, next) => {
  const requestId = requestIdOf(response);
  if (err?.type === "entity.too.large")
    return response
      .status(413)
      .json({ error: "Request payload too large.", requestId });
  if (err instanceof SyntaxError && "body" in err)
    return response
      .status(400)
      .json({ error: "Malformed request body.", requestId });
  if (err)
    return response
      .status(400)
      .json({ error: "Invalid request body.", requestId });
  next();
});

// 先创建服务器（HTTP 或 HTTPS）并挂上 WebSocket，路由里的 .ws 依赖它；监听等全部路由注册、
// 启动任务完成之后再开始（KTD15）。
const { server, protocol } = createAppServer(app);
require("@mintplex-labs/express-ws").default(app, server);

// 限流（U13，KTD17）：trust proxy 按 TRUST_PROXY 设置，限流器挂在路由之前（请求体已解析）
require("./utils/security/rateLimits").installRateLimits(app);

app.use("/api", apiRouter);
systemEndpoints(apiRouter);
themePalettesEndpoints(apiRouter);
extensionEndpoints(apiRouter);
workspaceEndpoints(apiRouter);
workspaceThreadEndpoints(apiRouter);
chatEndpoints(apiRouter);
adminEndpoints(apiRouter);
modelRouterEndpoints(apiRouter);
inviteEndpoints(apiRouter);
embedManagementEndpoints(apiRouter);
utilEndpoints(apiRouter);
documentEndpoints(apiRouter);
agentWebsocket(apiRouter);
agentSkillWhitelistEndpoints(apiRouter);
agentFileServerEndpoints(apiRouter);
experimentalEndpoints(apiRouter);
developerEndpoints(app, apiRouter);
communityHubEndpoints(apiRouter);
agentFlowEndpoints(apiRouter);
mcpServersEndpoints(apiRouter);
mcpCredentialEndpoints(apiRouter);
toolCallLogEndpoints(apiRouter);
mobileEndpoints(apiRouter);
webPushEndpoints(apiRouter);
telegramEndpoints(apiRouter);
scheduledJobEndpoints(apiRouter);
outlookAgentEndpoints(apiRouter);
googleAgentSkillEndpoints(apiRouter);
memoryEndpoints(apiRouter);
// Externally facing embedder endpoints
embeddedEndpoints(apiRouter);

// Externally facing browser extension endpoints
browserExtensionEndpoints(apiRouter);
userApiKeyEndpoints(apiRouter);

if (process.env.NODE_ENV !== "development") {
  const { MetaGenerator } = require("./utils/boot/MetaGenerator");
  const IndexPage = new MetaGenerator();

  app.get("/manifest.json", async function (_, response) {
    IndexPage.generateManifest(response);
    return;
  });

  app.use(
    express.static(path.resolve(__dirname, "public"), {
      extensions: ["js"],
      setHeaders: (res) => {
        // Disable I-framing of entire site UI
        res.removeHeader("X-Powered-By");
        res.setHeader("X-Frame-Options", "DENY");
      },
    })
  );

  app.get("/robots.txt", function (_, response) {
    response.type("text/plain");
    response.send("User-agent: *\nDisallow: /").end();
  });

  app.use("/", function (_, response) {
    IndexPage.generate(response);
    return;
  });
} else {
  // Debug route for development connections to vectorDBs
  apiRouter.post("/v/:command", async (request, response) => {
    try {
      const VectorDb = getVectorDbClass();
      const { command } = request.params;
      if (!Object.getOwnPropertyNames(VectorDb).includes(command)) {
        response.status(500).json({
          message: "invalid interface command",
          commands: Object.getOwnPropertyNames(VectorDb),
        });
        return;
      }

      try {
        const body = reqBody(request);
        const resBody = await VectorDb[command](body);
        response.status(200).json({ ...resBody });
      } catch (e) {
        // console.error(e)
        console.error(JSON.stringify(e));
        response.status(500).json({ error: e.message });
      }
      return;
    } catch (e) {
      console.error(e.message, e);
      response.sendStatus(500).end();
    }
  });
}

// 全部路由之后的统一错误处理：不含堆栈的 JSON 响应（KTD3）。
app.use(httpErrorHandler);

app.all("*", function (_, response) {
  response.sendStatus(404);
});

// 启动任务在监听之前按顺序执行，失败时以明确的退出码退出；HTTP 与 HTTPS 共用（KTD15）
bootServer(app, server, { port: process.env.SERVER_PORT || 3001, protocol });

if (process.env.CKB_AUTO_APPROVE_TOOLS === "1") {
  console.warn(
    "[SECURITY WARNING] CKB_AUTO_APPROVE_TOOLS=1 is enabled: non-read-only MCP tools will be auto-approved in Web sessions without explicit confirmation."
  );
}

// 指标（KTD6）：独立的内部端口，不向宿主机发布；METRICS_PORT=off 时不启动
startMetricsServer();
