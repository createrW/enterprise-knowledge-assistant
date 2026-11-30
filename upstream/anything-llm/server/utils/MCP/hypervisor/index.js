const { safeJsonParse } = require("../../http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const {
  StdioClientTransport,
} = require("@modelcontextprotocol/sdk/client/stdio.js");
const {
  SSEClientTransport,
} = require("@modelcontextprotocol/sdk/client/sse.js");
const {
  StreamableHTTPClientTransport,
} = require("@modelcontextprotocol/sdk/client/streamableHttp.js");
const { patchShellEnvironmentPath } = require("../../helpers/shell");
const { isCloud } = require("../../helpers/runtime");
const {
  forwardIdentityFields,
  identityFetch,
  stripReservedHeaders,
} = require("../identity");
const { redactText } = require("../../security/redact");

/** MCP 配置文件缺失或无法解析：与授权相关的读取一律拒绝（U6，tools-10）。 */
class McpConfigUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = "McpConfigUnavailableError";
  }
}

const RESERVED_HEADER_PREFIX = "x-anythingllm-";

/**
 * @typedef {'stdio' | 'http'} MCPServerTypes
 */

/**
 * server 定义的凭证模式（`anythingllm.credential`）。目前只有 `per_user`：
 * 每次 tool call 都在 `header` 中携带调用者本人的凭证，并加上 `scheme` 前缀
 * （例如 "Authorization: Bearer <credential>"）。
 * @param {object} server - 来自 MCP 配置文件的 server 定义
 * @returns {{mode: "per_user", header: string, scheme: string|null}|null}
 */
function credentialConfigOf(server = {}) {
  const credential = server?.anythingllm?.credential;
  if (!credential || credential.mode !== "per_user") return null;
  const header =
    typeof credential.header === "string" &&
    /^[A-Za-z0-9-]+$/.test(credential.header)
      ? credential.header
      : "Authorization";
  const scheme =
    typeof credential.scheme === "string" && credential.scheme.trim()
      ? credential.scheme.trim()
      : null;
  return { mode: "per_user", header, scheme };
}

/**
 * server 地址的指纹（SHA-256 小写十六进制）。员工凭证绑定到它被确认时所对应的地址，
 * 库里只存这个指纹：地址的查询串里可能带令牌，不能入库。
 * 规范化交给 `new URL`（协议与主机名大小写、默认端口），丢弃 #fragment，查询串保留。
 * @param {object} server - 来自 MCP 配置文件的 server 定义
 * @returns {string|null} 没有可用地址（stdio、地址无法解析）时为 null
 */
function serverUrlHashOf(server) {
  if (typeof server?.url !== "string") return null;
  try {
    const url = new URL(server.url);
    url.hash = "";
    return crypto.createHash("sha256").update(url.href).digest("hex");
  } catch {
    return null;
  }
}

/**
 * @class MCPHypervisor
 * @description A class that manages MCP servers found in the storage/plugins/anythingllm_mcp_servers.json file.
 * This class is responsible for booting, stopping, and reloading MCP servers - it is the user responsibility for the MCP server definitions
 * to me correct and also functioning tools depending on their deployment (docker vs local) as well as the security of said tools
 * since MCP is basically arbitrary code execution.
 *
 * @notice This class is a singleton.
 * @notice Each MCP tool has dependencies specific to it and this call WILL NOT check for them.
 * For example, if the tools requires `npx` then the context in which AnythingLLM mains process is running will need to access npx.
 * This is typically not common in our pre-built image so may not function. But this is the case anywhere MCP is used.
 *
 * AnythingLLM will take care of porting MCP servers to agent-callable functions via @agent directive.
 * @see MCPCompatibilityLayer.convertServerToolsToPlugins
 */
class MCPHypervisor {
  static _instance;
  static serverUrlHashOf = serverUrlHashOf;
  /**
   * The path to the JSON file containing the MCP server definitions.
   * @type {string}
   */
  mcpServerJSONPath;

  /**
   * The MCP servers currently running. `ckbUrlHash` is the fingerprint of the
   * address each client was started with (null for servers without a url).
   * @type { { [key: string]: Client & {transport: {_process: import('child_process').ChildProcess}, aibitatToolIds: string[], ckbUrlHash: string|null} } }
   */
  mcps = {};
  /**
   * The results of the MCP server loading process.
   * @type { { [key: string]: {status: 'success' | 'failed', message: string} } }
   */
  mcpLoadingResults = {};
  #booted = false;
  #bootPromise = null;

  constructor() {
    if (MCPHypervisor._instance) return MCPHypervisor._instance;
    MCPHypervisor._instance = this;
    this.className = "MCPHypervisor";
    this.log("Initializing MCP Hypervisor - subsequent calls will boot faster");
    this.#setupConfigFile();
    return this;
  }

  /**
   * Setup the MCP server definitions file.
   * Will create the file/directory if it doesn't exist already in storage/plugins with blank options
   */
  #setupConfigFile() {
    this.mcpServerJSONPath =
      process.env.NODE_ENV === "development"
        ? path.resolve(
            __dirname,
            `../../../storage/plugins/anythingllm_mcp_servers.json`
          )
        : path.resolve(
            process.env.STORAGE_DIR ??
              path.resolve(__dirname, `../../../storage`),
            `plugins/anythingllm_mcp_servers.json`
          );

    if (!fs.existsSync(this.mcpServerJSONPath)) {
      fs.mkdirSync(path.dirname(this.mcpServerJSONPath), { recursive: true });
      fs.writeFileSync(
        this.mcpServerJSONPath,
        JSON.stringify({ mcpServers: {} }, null, 2),
        { encoding: "utf8" }
      );
      this.#invalidateConfigCache();
    }

    this.log(`MCP Config File: ${this.mcpServerJSONPath}`);
  }

  log(text, ...args) {
    console.log(`\x1b[36m[${this.className}]\x1b[0m ${text}`, ...args);
  }

  /** 解析后的配置缓存，按文件的修改时间与大小判断是否仍然有效；写配置时失效。 */
  #configCache = null;

  #invalidateConfigCache() {
    this.#configCache = null;
  }

  /**
   * 严格读取 MCP 配置（带缓存）。文件缺失、无法解析或没有 mcpServers 对象时抛出
   * McpConfigUnavailableError，供工具调用默认拒绝。
   * @returns {{name: string, server: object}[]}
   */
  readMcpConfigStrict() {
    let stat;
    try {
      stat = fs.statSync(this.mcpServerJSONPath);
    } catch {
      throw new McpConfigUnavailableError(
        "The MCP configuration file is missing."
      );
    }
    const key = `${stat.mtimeMs}:${stat.size}`;
    if (this.#configCache?.key === key) return this.#configCache.servers;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.mcpServerJSONPath, "utf8"));
    } catch {
      throw new McpConfigUnavailableError(
        "The MCP configuration file cannot be parsed."
      );
    }
    if (
      !parsed ||
      typeof parsed.mcpServers !== "object" ||
      parsed.mcpServers === null ||
      Array.isArray(parsed.mcpServers)
    )
      throw new McpConfigUnavailableError(
        "The MCP configuration file has no mcpServers object."
      );
    const servers = Object.entries(parsed.mcpServers).map(([name, server]) => ({
      name,
      server,
    }));
    this.#configCache = { key, servers };
    return servers;
  }

  /**
   * 写配置前读取：文件不存在时从空配置开始；文件存在但无法解析时拒绝写入，
   * 以免一次保存把整份配置覆盖掉。
   * @returns {{mcpServers: object}}
   */
  #readConfigForWrite() {
    if (!fs.existsSync(this.mcpServerJSONPath)) return { mcpServers: {} };
    const parsed = safeJsonParse(
      fs.readFileSync(this.mcpServerJSONPath, "utf8"),
      null
    );
    if (
      !parsed ||
      typeof parsed.mcpServers !== "object" ||
      parsed.mcpServers === null ||
      Array.isArray(parsed.mcpServers)
    )
      throw new Error(
        "The MCP configuration file cannot be parsed; fix it before saving changes."
      );
    return parsed;
  }

  /**
   * Get the MCP servers from the JSON file.
   * 配置不可用时记录并返回空列表（管理界面仍可打开）；授权相关的读取用 toolPolicy。
   * @returns { { name: string, server: { command: string, args: string[], env: { [key: string]: string } } }[] } The MCP servers.
   */
  get mcpServerConfigs() {
    try {
      return this.readMcpConfigStrict();
    } catch (error) {
      this.log(`MCP config unavailable: ${error.message}`);
      return [];
    }
  }

  /**
   * 一次工具调用所依据的 server 配置快照（U6）：凭证模式、地址指纹、只读工具、
   * 已停用的工具、超时与凭证重置时间。配置不可用或该 server 已不在配置中时抛出
   * McpConfigUnavailableError，调用方记为 denied。
   * @param {string} serverName
   */
  toolPolicy(serverName) {
    const config = this.readMcpConfigStrict().find(
      (s) => s.name === serverName
    );
    if (!config)
      throw new McpConfigUnavailableError(
        `MCP server ${serverName} is no longer configured.`
      );
    const options = config.server?.anythingllm ?? {};
    const list = (value) =>
      Array.isArray(value)
        ? value.filter((item) => typeof item === "string")
        : [];
    const timeout = Number(options.timeout);
    const resetAt = Date.parse(options.credentialsResetAt ?? "");
    return {
      credentialConfig: credentialConfigOf(config.server),
      urlHash: serverUrlHashOf(config.server),
      readOnlyTools: list(options.readOnlyTools),
      suppressedTools: list(options.suppressedTools),
      timeoutMs:
        Number.isFinite(timeout) && timeout > 0 ? timeout * 1000 : 60_000,
      credentialsResetAt: Number.isFinite(resetAt) ? new Date(resetAt) : null,
    };
  }

  /**
   * Remove the MCP server from the config file
   * @param {string} name - The name of the MCP server to remove
   * @returns {boolean} - True if the MCP server was removed, false otherwise
   */
  removeMCPServerFromConfig(name) {
    const servers = this.#readConfigForWrite();
    if (!Object.hasOwn(servers.mcpServers, name)) return false;

    delete servers.mcpServers[name];
    fs.writeFileSync(
      this.mcpServerJSONPath,
      JSON.stringify(servers, null, 2),
      "utf8"
    );
    this.#invalidateConfigCache();
    this.log(`MCP server ${name} removed from config file`);
    return true;
  }

  /**
   * Validate a server definition and write it to the config file under `name`,
   * replacing any existing definition with that name.
   * @param {string} name - The name of the MCP server
   * @param {Object} server - The server definition (same shape as an entry in `mcpServers`)
   * @returns {{success: boolean, error: string | null}}
   */
  writeMCPServerToConfig(name, server) {
    try {
      if (typeof name !== "string" || !name.trim() || name === "__proto__")
        throw new Error("MCP server name is required.");
      if (!server || typeof server !== "object" || Array.isArray(server))
        throw new Error("MCP server config must be an object.");

      const serverType = this.#parseServerType(server);
      if (!serverType)
        throw new Error("MCP server config must have a command or url.");
      this.#validateServerDefinitionByType(name, server, serverType);

      const servers = this.#readConfigForWrite();
      servers.mcpServers[name] = server;
      fs.writeFileSync(
        this.mcpServerJSONPath,
        JSON.stringify(servers, null, 2),
        "utf8"
      );
      this.#invalidateConfigCache();
      this.log(`MCP server ${name} written to config file`);
      return { success: true, error: null };
    } catch (error) {
      return { success: false, error: error.message };
    }
  }

  /**
   * Update the suppressed tools for an MCP server
   * @param {string} serverName - The name of the MCP server
   * @param {string} toolName - The name of the tool to toggle
   * @param {boolean} enabled - Whether the tool should be enabled (true) or suppressed (false)
   * @returns {{success: boolean, error: string | null, suppressedTools: string[]}}
   */
  updateSuppressedTools(serverName, toolName, enabled) {
    let servers;
    try {
      servers = this.#readConfigForWrite();
    } catch (error) {
      return { success: false, error: error.message, suppressedTools: [] };
    }

    // Own-key check so names like "constructor" don't resolve to Object built-ins.
    if (!Object.prototype.hasOwnProperty.call(servers.mcpServers, serverName)) {
      return {
        success: false,
        error: `MCP server ${serverName} not found in config file.`,
        suppressedTools: [],
      };
    }

    const server = servers.mcpServers[serverName];
    if (!server.anythingllm) server.anythingllm = {};
    if (!Array.isArray(server.anythingllm.suppressedTools))
      server.anythingllm.suppressedTools = [];

    const suppressedTools = server.anythingllm.suppressedTools;

    if (enabled) {
      const index = suppressedTools.indexOf(toolName);
      if (index > -1) suppressedTools.splice(index, 1);
    } else {
      if (!suppressedTools.includes(toolName)) suppressedTools.push(toolName);
    }

    server.anythingllm.suppressedTools = suppressedTools;
    servers.mcpServers[serverName] = server;

    fs.writeFileSync(
      this.mcpServerJSONPath,
      JSON.stringify(servers, null, 2),
      "utf8"
    );
    this.#invalidateConfigCache();

    this.log(
      `MCP server ${serverName} tool ${toolName} ${enabled ? "enabled" : "suppressed"}`
    );
    return { success: true, error: null, suppressedTools };
  }

  /**
   * Which identity fields to forward to an MCP server.
   * Set per server via `anythingllm.forwardIdentity` - true, or a list of
   * "user", "workspace" and/or single fields like "user.id", "workspace.slug".
   * @param {string} serverName - The name of the MCP server
   * @returns {string[]} e.g. ["user.id", "workspace.slug"]
   */
  getForwardIdentityFields(serverName) {
    const config = this.mcpServerConfigs.find((s) => s.name === serverName);
    return forwardIdentityFields(config?.server?.anythingllm?.forwardIdentity);
  }

  /**
   * Get the suppressed tools for an MCP server
   * @param {string} serverName - The name of the MCP server
   * @returns {string[]} - Array of suppressed tool names
   */
  getSuppressedTools(serverName) {
    const config = this.mcpServerConfigs.find((s) => s.name === serverName);
    return config?.server?.anythingllm?.suppressedTools || [];
  }

  /**
   * Get the tool call timeout for an MCP server in milliseconds.
   * Set per server via `anythingllm.timeout` (in seconds) in the MCP config file.
   * Falls back to 60 seconds when unset or not a positive number.
   * @param {string} serverName - The name of the MCP server
   * @returns {number} - Timeout in milliseconds
   */
  getToolCallTimeout(serverName) {
    const DEFAULT_TIMEOUT_SECONDS = 60;
    const config = this.mcpServerConfigs.find((s) => s.name === serverName);
    const timeout = Number(config?.server?.anythingllm?.timeout);
    if (!Number.isFinite(timeout) || timeout <= 0)
      return DEFAULT_TIMEOUT_SECONDS * 1000;
    return timeout * 1000;
  }

  /**
   * 对 server 的 tool call 如何认证（`anythingllm.credential`）。
   * @param {string} serverName
   * @returns {{mode: "per_user", header: string, scheme: string|null}|null} server 不需要按用户凭证时为 null
   */
  getCredentialConfig(serverName) {
    const config = this.mcpServerConfigs.find((s) => s.name === serverName);
    return credentialConfigOf(config?.server);
  }

  /**
   * server 中无需确认即可运行的工具（`anythingllm.readOnlyTools`）。
   * 以 server 配置为准，不采用工具自身的 annotations，
   * 因为那只是 MCP server 给出的提示。
   * @param {string} serverName
   * @returns {string[]}
   */
  getReadOnlyTools(serverName) {
    const config = this.mcpServerConfigs.find((s) => s.name === serverName);
    const tools = config?.server?.anythingllm?.readOnlyTools;
    return Array.isArray(tools)
      ? tools.filter((tool) => typeof tool === "string")
      : [];
  }

  /**
   * Reload the MCP servers - can be used to reload the MCP servers without restarting the server or app
   * and will also apply changes to the config file if any where made.
   */
  async reloadMCPServers() {
    // Let an in-flight scan finish before replacing its clients and results.
    while (this.#bootPromise) await this.#bootPromise.catch(() => {});
    this.pruneMCPServers();
    await this.bootMCPServers();
  }

  /**
   * Start a single MCP server by its server name - public method
   * @param {string} name - The name of the MCP server to start
   * @returns {Promise<{success: boolean, error: string | null}>}
   */
  async startMCPServer(name) {
    if (this.mcps[name])
      return { success: false, error: `MCP server ${name} already running` };
    const config = this.mcpServerConfigs.find((s) => s.name === name);
    if (!config)
      return {
        success: false,
        error: `MCP server ${name} not found in config file`,
      };

    try {
      await this.#startMCPServer(config);
      this.mcpLoadingResults[name] = {
        status: "success",
        message: `Successfully connected to MCP server: ${name}`,
      };

      return { success: true, message: `MCP server ${name} started` };
    } catch (e) {
      this.log(`Failed to start single MCP server: ${name}`, {
        error: e.message,
        code: e.code,
        syscall: e.syscall,
        path: e.path,
        stack: e.stack,
      });
      this.mcpLoadingResults[name] = {
        status: "failed",
        message: `Failed to start MCP server: ${name} [${e.code || "NO_CODE"}] ${e.message}`,
      };

      // Clean up failed connection
      if (this.mcps[name]) {
        this.mcps[name].close();
        delete this.mcps[name];
      }

      return { success: false, error: e.message };
    }
  }
  /**
   * Prune a single MCP server by its server name
   * @param {string} name - The name of the MCP server to prune
   * @returns {boolean} - True if the MCP server was pruned, false otherwise
   */
  pruneMCPServer(name) {
    if (!name || !this.mcps[name]) return true;

    this.log(`Pruning MCP server: ${name}`);
    const mcp = this.mcps[name];
    if (!mcp.transport) return true;
    const childProcess = mcp.transport._process;
    if (childProcess) childProcess.kill("SIGTERM");
    mcp.transport.close();

    delete this.mcps[name];
    this.mcpLoadingResults[name] = {
      status: "failed",
      message: `Server was stopped manually by the administrator.`,
      manuallyStopped: true,
    };
    return true;
  }

  /**
   * Prune the MCP servers - pkills and forgets all MCP servers
   * @returns {void}
   */
  pruneMCPServers() {
    this.log(`Pruning ${Object.keys(this.mcps).length} MCP servers...`);

    for (const name of Object.keys(this.mcps)) {
      if (!this.mcps[name]) continue;
      const mcp = this.mcps[name];
      if (!mcp.transport) continue;
      const childProcess = mcp.transport._process;
      if (childProcess)
        this.log(`Killing MCP ${name} (PID: ${childProcess.pid})`, {
          killed: childProcess.kill("SIGTERM"),
        });

      mcp.transport.close();
      mcp.close();
    }
    this.mcps = {};
    this.mcpLoadingResults = {};
    this.#booted = false;
  }

  /**
   * Build the MCP server environment variables - ensures proper PATH and NODE_PATH
   * inheritance across all platforms and deployment scenarios.
   * @param {Object} server - The server definition
   * @returns {Promise<{env: { [key: string]: string } | {}}}> - The environment variables
   */
  async #buildMCPServerENV(server) {
    const shellEnv = await patchShellEnvironmentPath();
    let baseEnv = {
      PATH:
        shellEnv.PATH ||
        process.env.PATH ||
        "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
      NODE_PATH:
        shellEnv.NODE_PATH ||
        process.env.NODE_PATH ||
        "/usr/local/lib/node_modules",
      ...shellEnv, // Include all shell environment variables
    };

    // Docker-specific environment setup
    if (process.env.ANYTHING_LLM_RUNTIME === "docker") {
      baseEnv = {
        // Fixed: NODE_PATH should point to modules directory, not node binary
        NODE_PATH: "/usr/local/lib/node_modules",
        PATH: "/usr/local/bin:/usr/bin:/bin",
        ...baseEnv, // Allow inheritance to override docker defaults if needed
      };
    }

    // No custom environment specified - return base environment
    if (!server?.env || Object.keys(server.env).length === 0) {
      return { env: baseEnv };
    }

    // Merge user-specified environment with base environment
    // User environment takes precedence over defaults
    return {
      env: {
        ...baseEnv,
        ...server.env,
      },
    };
  }

  /**
   * Parse the server type from the server definition
   * @param {Object} server - The server definition
   * @returns {MCPServerTypes | null} - The server type
   */
  #parseServerType(server) {
    if (
      server.type === "sse" ||
      server.type === "streamable" ||
      server.type === "http"
    )
      return "http";
    if (Object.prototype.hasOwnProperty.call(server, "command")) return "stdio";
    if (Object.prototype.hasOwnProperty.call(server, "url")) return "http";
    return null;
  }

  /**
   * Validate the server definition by type
   * - Will throw an error if the server definition is invalid
   * @param {string} name - The name of the MCP server
   * @param {Object} server - The server definition
   * @param {MCPServerTypes} type - The server type
   * @returns {void}
   */
  #validateServerDefinitionByType(name, server, type) {
    const credential = server?.anythingllm?.credential;
    if (credential !== undefined && credential !== null) {
      if (credential?.mode !== "per_user")
        throw new Error(
          `MCP server "${name}": anythingllm.credential.mode must be "per_user"`
        );
      // stdio server 是一个共享进程，无法为每次调用单独提供凭证。
      if (type !== "http")
        throw new Error(
          `MCP server "${name}": per_user credentials need an HTTP (sse or streamable) server`
        );
      const header = credential.header ?? "Authorization";
      if (typeof header !== "string" || !/^[A-Za-z0-9-]+$/.test(header))
        throw new Error(
          `MCP server "${name}": anythingllm.credential.header must be an HTTP header name (letters, digits and "-")`
        );
      // 保留前缀用于本项目转发的身份头，凭证不能冒用（否则可伪造身份）。
      if (header.toLowerCase().startsWith(RESERVED_HEADER_PREFIX))
        throw new Error(
          `MCP server "${name}": anythingllm.credential.header must not use the reserved X-AnythingLLM- prefix`
        );
      const scheme = credential.scheme;
      if (
        scheme !== undefined &&
        scheme !== null &&
        (typeof scheme !== "string" ||
          !/^[A-Za-z0-9._~+/-]+$/.test(scheme.trim()))
      )
        throw new Error(
          `MCP server "${name}": anythingllm.credential.scheme must be a single word such as "Bearer"`
        );
    }

    if (type === "http") {
      // "type" is optional for http servers - when omitted, SSE is assumed
      // (see createHttpTransport). An explicit unknown value is a config error.
      if (
        server.type !== undefined &&
        !["sse", "streamable", "http"].includes(server.type)
      ) {
        throw new Error("MCP server type must have sse or streamable value.");
      }

      if (!server.url) {
        throw new Error(
          `MCP server "${name}": missing required "url" for ${server.type || "sse"} transport`
        );
      }

      try {
        new URL(server.url);
      } catch {
        throw new Error(`MCP server "${name}": invalid URL "${server.url}"`);
      }
      return;
    }

    if (type === "stdio") {
      if (
        Object.prototype.hasOwnProperty.call(server, "args") &&
        !Array.isArray(server.args)
      )
        throw new Error("MCP server args must be an array");
    }
    return;
  }

  /**
   * Setup the server transport by type and server definition
   * @param {Object} server - The server definition
   * @param {MCPServerTypes} type - The server type
   * @returns {Promise<StdioClientTransport | StreamableHTTPClientTransport | SSEClientTransport>} - The server transport
   */
  async #setupServerTransport(server, type) {
    // if not stdio then it is http or sse
    if (type !== "stdio") return this.createHttpTransport(server);

    return new StdioClientTransport({
      command: server.command,
      args: server?.args ?? [],
      ...(await this.#buildMCPServerENV(server)),
    });
  }

  /**
   * Create MCP client transport for http MCP server.
   * @param {Object} server - The server definition
   * @returns {StreamableHTTPClientTransport | SSEClientTransport} - The server transport
   */
  createHttpTransport(server) {
    const url = new URL(server.url);
    // Reserved X-AnythingLLM-* config headers are only dropped for servers that
    // opt in to identity forwarding - other servers send their headers as-is.
    const forwardsIdentity =
      forwardIdentityFields(server.anythingllm?.forwardIdentity).length > 0;
    const options = {
      requestInit: {
        headers: forwardsIdentity
          ? stripReservedHeaders(server.headers, (msg) => this.log(msg))
          : server.headers,
      },
      fetch: identityFetch,
    };

    // If the server block has a type property then use that to determine the transport type
    switch (server.type) {
      case "streamable":
      case "http":
        return new StreamableHTTPClientTransport(url, options);
      default:
        return new SSEClientTransport(url, options);
    }
  }

  /**
   * @private Start a single MCP server by its server definition from the JSON file
   * @param {string} name - The name of the MCP server to start
   * @param {Object} server - The server definition
   * @returns {Promise<boolean>}
   */
  async #startMCPServer({ name, server }) {
    if (!name) throw new Error("MCP server name is required");
    if (!server) throw new Error("MCP server definition is required");
    const serverType = this.#parseServerType(server);
    if (!serverType) throw new Error("MCP server command or url is required");

    this.#validateServerDefinitionByType(name, server, serverType);
    this.log(`Attempting to start MCP server: ${name}`);
    const mcp = new Client({ name: name, version: "1.0.0" });
    // 凭证只发往它被确认时所对应的地址：记下这个 client 实际连接的地址，发送凭证前以它为准。
    mcp.ckbUrlHash = serverUrlHashOf(server);
    const transport = await this.#setupServerTransport(server, serverType);

    // Add connection event listeners
    transport.onclose = () => this.log(`${name} - Transport closed`);
    transport.onerror = (error) =>
      this.log(
        `${name} - Transport error: ${redactText(error?.message || String(error))}`
      );
    // 报文正文（工具参数与结果）可能含业务数据与凭证，只记方法名与请求 ID（U6，tools-1）。
    transport.onmessage = (message) =>
      this.log(
        `${name} - Transport message: method=${message?.method ?? "-"} id=${message?.id ?? "-"}`
      );

    // Connect and await the connection with a timeout
    this.mcps[name] = mcp;
    const connectionPromise = mcp.connect(transport);

    let timeoutId;
    const timeoutPromise = new Promise((_, reject) => {
      timeoutId = setTimeout(
        () => reject(new Error("Connection timeout")),
        30_000
      ); // 30 second timeout
    });

    try {
      await Promise.race([connectionPromise, timeoutPromise]);
      if (timeoutId) clearTimeout(timeoutId);
    } catch (error) {
      if (timeoutId) clearTimeout(timeoutId);
      throw error;
    }
    return true;
  }

  /**
   * Scan the MCP server definitions and allow retry if no server could start.
   * @returns { Promise<{ [key: string]: {status: string, message: string} }> } The results of the boot process.
   */
  async bootMCPServers() {
    if (isCloud()) return this.mcpLoadingResults; // MCP servers are not offered on cloud
    if (this.#booted) return this.mcpLoadingResults;
    this.#bootPromise ??= this.#bootConfiguredMCPServers().finally(() => {
      this.#bootPromise = null;
    });
    return this.#bootPromise;
  }

  async #bootConfiguredMCPServers() {
    const serverDefinitions = this.mcpServerConfigs;
    for (const { name, server } of serverDefinitions) {
      // Preserve servers already started or explicitly stopped through the API.
      if (
        Object.hasOwn(this.mcps, name) ||
        this.mcpLoadingResults[name]?.manuallyStopped
      )
        continue;

      if (
        server.anythingllm?.hasOwnProperty("autoStart") &&
        server.anythingllm.autoStart === false
      ) {
        this.log(
          `MCP server ${name} has anythingllm.autoStart property set to false, skipping boot!`
        );
        this.mcpLoadingResults[name] = {
          status: "failed",
          message: `MCP server ${name} has anythingllm.autoStart property set to false, boot skipped!`,
        };
        continue;
      }

      try {
        await this.#startMCPServer({ name, server });
        // Verify the connection is alive?
        // if (!(await mcp.ping())) throw new Error('Connection failed to establish');
        this.mcpLoadingResults[name] = {
          status: "success",
          message: `Successfully connected to MCP server: ${name}`,
        };
      } catch (e) {
        this.log(`Failed to start MCP server: ${name}`, {
          error: e.message,
          code: e.code,
          syscall: e.syscall,
          path: e.path,
          stack: e.stack, // Adding stack trace for better debugging
        });
        this.mcpLoadingResults[name] = {
          status: "failed",
          message: `Failed to start MCP server: ${name} [${e.code || "NO_CODE"}] ${e.message}`,
        };

        // Clean up failed connection
        if (this.mcps[name]) {
          this.mcps[name].close();
          delete this.mcps[name];
        }
      }
    }

    const runningServers = Object.keys(this.mcps);
    this.#booted = runningServers.length > 0;
    this.log(
      `Successfully started ${runningServers.length} MCP servers:`,
      runningServers
    );
    return this.mcpLoadingResults;
  }
}

module.exports = MCPHypervisor;
