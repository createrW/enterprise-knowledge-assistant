const MCPHypervisor = require("./hypervisor");
const { resolveMCPIdentity, withMCPIdentity } = require("./identity");
const { isServerAllowed, credentialHeadersFor } = require("./access");
const { runMcpToolCall } = require("./toolCall");

// JSON-RPC "Method not found". A server that does not implement `ping`
// answers with this code, which still proves it is alive.
const JSONRPC_METHOD_NOT_FOUND = -32601;

/**
 * Check whether an MCP server client is reachable. A server that answers
 * `ping` with JSON-RPC -32601 ("Method not found") is alive but does not
 * implement `ping` - treat it as reachable so its tools can still be listed
 * and used. Any other ping failure (transport errors, timeouts) is rethrown
 * so the server is still reported as down.
 * @param {import("@modelcontextprotocol/sdk/client/index.js").Client} mcp - The connected MCP client
 * @returns {Promise<boolean>} true when the server answered the ping request
 */
async function isMCPServerReachable(mcp) {
  try {
    return !!(await mcp.ping());
  } catch (error) {
    if (error?.code === JSONRPC_METHOD_NOT_FOUND) return true;
    throw error;
  }
}

// The SDK returns one page per call. Only expose the list once every page
// has loaded, so a later-page error cannot silently hide tools.
async function listAllMCPTools(mcp, _meta = undefined) {
  const tools = [];
  const seenCursors = new Set();
  let cursor;
  do {
    const params = {
      ...(cursor !== undefined && { cursor }),
      ...(_meta && { _meta }),
    };
    const page = await mcp.listTools(
      Object.keys(params).length ? params : undefined
    );
    tools.push(...page.tools);
    cursor = page.nextCursor;
    if (cursor !== undefined) {
      if (seenCursors.has(cursor))
        throw new Error("MCP tools/list returned a repeated pagination cursor");
      seenCursors.add(cursor);
    }
  } while (cursor !== undefined);
  return tools;
}

/**
 * 修改 server 时处理凭证重置时间（U6，tools-14）：URL 变了，员工此前保存的凭证
 * 是给旧地址的，需要重新确认（记下 credentialsResetAt，早于它保存的凭证不再使用）；
 * URL 没变时沿用已有的重置时间（管理员提交的定义里通常不带这个字段）。
 * 写成模块级函数：MCPCompatibilityLayer 是单例，子类上的私有成员会在第二次构造时
 * 重复安装而报错。
 * @param {object|undefined} previous - 修改前的 server 定义
 * @param {object} config - 新的 server 定义
 * @returns {object}
 */
function withCredentialReset(previous, config) {
  if (!config || typeof config !== "object" || Array.isArray(config))
    return config;
  const previousReset = previous?.anythingllm?.credentialsResetAt;
  const urlChanged =
    typeof previous?.url === "string" && previous.url !== config.url;
  const resetAt = urlChanged ? new Date().toISOString() : previousReset;
  if (!resetAt) return config;
  return {
    ...config,
    anythingllm: { ...(config.anythingllm || {}), credentialsResetAt: resetAt },
  };
}

class MCPCompatibilityLayer extends MCPHypervisor {
  static _instance;

  constructor() {
    super();
    if (MCPCompatibilityLayer._instance) return MCPCompatibilityLayer._instance;
    MCPCompatibilityLayer._instance = this;
  }

  /**
   * Get all of the active MCP servers as plugins we can load into agents.
   * This will also boot all MCP servers if they have not been started yet.
   * @returns {Promise<string[]>} Array of flow names in @@mcp_{name} format
   */
  async activeMCPServers() {
    await this.bootMCPServers();
    return Object.keys(this.mcps).flatMap((name) => `@@mcp_${name}`);
  }

  /**
   * Convert an MCP server name to an AnythingLLM Agent plugin
   * @param {string} name - The base name of the MCP server to convert - not the tool name. eg: `docker-mcp` not `docker-mcp:list-containers`
   * @param {Object} aibitat - The aibitat object to pass to the plugin
   * @returns {Promise<{name: string, description: string, plugin: Function}[]|null>} Array of plugin configurations or null if not found
   */
  async convertServerToolsToPlugins(name, aibitat = null) {
    const mcp = this.mcps[name];
    if (!mcp) return null;

    // 部门授权（KTD10）：会话只能获得其工作区所允许的 MCP server 的工具。
    // 每次调用在 handler 中会再次校验。
    const invocation = aibitat?.handlerProps?.invocation;
    if (invocation && !isServerAllowed(invocation.workspace, name)) {
      this.log(
        `MCP server ${name} is not allowed in workspace ${invocation.workspace?.slug} - its tools are not loaded.`
      );
      return null;
    }

    // 与 tools/call 使用同一套凭证版本策略（S1）：凭证模式和地址变更时间取自同一份配置快照，
    // 配置不可用时无从判断凭证版本，与 tools/call 一样不放行。
    let policy;
    try {
      policy = this.toolPolicy(name);
    } catch (error) {
      this.log(
        `MCP server ${name}: ${error.message} - its tools are not loaded.`
      );
      return null;
    }

    const identity = await resolveMCPIdentity(
      this.getForwardIdentityFields(name),
      aibitat
    );
    // 调用者本人的凭证：server 为 per_user 且凭证是给这个地址确认的才使用。
    // 地址以这个 client 实际连接的为准，而不是配置里当前写的：配置已改、尚未刷新，
    // 或与地址变更交错时，旧凭证也到不了别的地址；client 没有记录地址时按对不上处理。
    // 没有可用的凭证时照常发现工具（不带凭证），调用时再提示员工配置或重新确认。
    const userId = invocation?.user_id ? Number(invocation.user_id) : null;
    const { headers: credentialHeaders, needsReconfirm } =
      await credentialHeadersFor(policy.credentialConfig, userId, name, {
        urlHash: mcp.ckbUrlHash ?? null,
        notBefore: policy.credentialsResetAt,
      });
    if (needsReconfirm)
      this.log(
        `MCP server ${name}: the credential of user ${userId} was not confirmed for the current server address and is not sent - tools are listed without it.`
      );

    let tools;
    try {
      tools = await withMCPIdentity(
        identity,
        () => listAllMCPTools(mcp, identity?._meta),
        credentialHeaders
      );
    } catch (error) {
      this.log(`Failed to list tools for MCP server ${name}:`, error);
      return null;
    }
    if (!tools || !tools.length) return null;

    const suppressedTools = this.getSuppressedTools(name);
    const totalTools = tools.length;
    tools = tools.filter((tool) => !suppressedTools.includes(tool.name));
    const suppressedCount = totalTools - tools.length;

    if (suppressedCount > 0) {
      this.log(
        `MCP server ${name}: ${suppressedCount} tool(s) suppressed, ${tools.length} tool(s) enabled`
      );
    }

    if (!tools.length) {
      this.log(`MCP server ${name}: All tools are suppressed, skipping`);
      return null;
    }

    const plugins = [];
    for (const tool of tools) {
      plugins.push({
        name: `${name}-${tool.name}`,
        description: tool.description,
        plugin: function () {
          return {
            name: `${name}-${tool.name}`,
            setup: (aibitat) => {
              aibitat.function({
                super: aibitat,
                name: `${name}-${tool.name}`,
                controller: new AbortController(),
                description: tool.description,
                isMCPTool: true,
                examples: [],
                parameters: {
                  $schema: "http://json-schema.org/draft-07/schema#",
                  ...tool.inputSchema,
                },
                handler: async function (args = {}) {
                  // 服务日志与调试输出只出现脱敏后的参数（U6，tools-12）。
                  const {
                    redact,
                    redactText,
                    maskSecrets,
                  } = require("../security/redact");
                  aibitat.handlerProps.log(
                    `Executing MCP server: ${name}:${tool.name} with args:`,
                    JSON.stringify(redact(args))
                  );
                  aibitat.introspect(
                    `Executing MCP server: ${name} with ${JSON.stringify(maskSecrets(args), null, 2)}`
                  );
                  let outcome;
                  try {
                    outcome = await runMcpToolCall({
                      layer: new MCPCompatibilityLayer(),
                      serverName: name,
                      toolName: tool.name,
                      toolDescription: tool.description ?? null,
                      args,
                      aibitat,
                      identity,
                      formatResult: MCPCompatibilityLayer.returnMCPResult,
                    });
                  } catch (error) {
                    // 与上游一致的最后兜底：工具失败不能结束 agent 的这一轮。
                    const message = redactText(
                      error?.message || "An unknown error occurred"
                    );
                    aibitat.handlerProps.log(
                      `MCP server: ${name}:${tool.name} failed with error:`,
                      message
                    );
                    return `The tool ${name}:${tool.name} failed with error: ${message}`;
                  }
                  aibitat.handlerProps.log(
                    `MCP server: ${name}:${tool.name} ${outcome.status}`,
                    redactText(outcome.error ?? "")
                  );
                  aibitat.introspect(
                    outcome.status === "succeeded"
                      ? `MCP server: ${name}:${tool.name} completed successfully`
                      : `MCP server: ${name}:${tool.name} ${outcome.status}: ${redactText(outcome.error ?? "")}`
                  );
                  return outcome.text;
                },
              });
            },
          };
        },
        toolName: `${name}:${tool.name}`,
      });
    }

    return plugins;
  }

  /**
   * Returns the MCP servers that were loaded or attempted to be loaded
   * so that we can display them in the frontend for review or error logging.
   * @returns {Promise<{
   *   name: string,
   *   running: boolean,
   *   tools: {name: string, description: string, inputSchema: Object}[],
   *   process: {pid: number, cmd: string}|null,
   *   error: string|null
   * }[]>} - The active MCP servers
   */
  async servers() {
    await this.bootMCPServers();
    const servers = [];
    for (const [name, result] of Object.entries(this.mcpLoadingResults)) {
      const config = this.mcpServerConfigs.find((s) => s.name === name);

      if (result.status === "failed") {
        servers.push({
          name,
          config: config?.server || null,
          running: false,
          tools: [],
          error: result.message,
          process: null,
        });
        continue;
      }

      const mcp = this.mcps[name];
      if (!mcp) {
        delete this.mcpLoadingResults[name];
        delete this.mcps[name];
        continue;
      }

      // ping() and listTools() can throw - e.g. when a tool's outputSchema
      // contains a $ref the MCP SDK cannot resolve. If we let that bubble up
      // it crashes the entire list, so a single bad server would hide every
      // other server. Keep the server visible with its error instead.
      try {
        const online = await isMCPServerReachable(mcp);
        const tools = (online ? await listAllMCPTools(mcp) : []).filter(
          (tool) => !tool.name.startsWith("handle_mcp_connection_mcp_")
        );
        servers.push({
          name,
          config: config?.server || null,
          running: online,
          tools,
          error: null,
          process: {
            pid: mcp.transport?.process?.pid || null,
          },
        });
      } catch (error) {
        this.log(`Failed to list tools for MCP server ${name}:`, error);
        servers.push({
          name,
          config: config?.server || null,
          running: false,
          tools: [],
          error: error?.message || "Failed to load tools for this MCP server.",
          process: null,
        });
      }
    }
    return servers;
  }

  /**
   * Toggle the MCP server (start or stop)
   * @param {string} name - The name of the MCP server to toggle
   * @returns {Promise<{success: boolean, error: string | null}>}
   */
  async toggleServerStatus(name) {
    const server = this.mcpServerConfigs.find((s) => s.name === name);
    if (!server)
      return {
        success: false,
        error: `MCP server ${name} not found in config file.`,
      };
    const mcp = this.mcps[name];
    const online = mcp ? await isMCPServerReachable(mcp) : false; // If the server is not in the mcps object, it is not running

    if (online) {
      const killed = this.pruneMCPServer(name);
      return {
        success: killed,
        error: killed ? null : `Failed to kill MCP server: ${name}`,
      };
    } else {
      const startupResult = await this.startMCPServer(name);
      return { success: startupResult.success, error: startupResult.error };
    }
  }

  /**
   * Delete the MCP server - will also remove it from the config file
   * @param {string} name - The name of the MCP server to delete
   * @returns {Promise<{success: boolean, error: string | null}>}
   */
  async deleteServer(name) {
    const server = this.mcpServerConfigs.find((s) => s.name === name);
    if (!server)
      return {
        success: false,
        error: `MCP server ${name} not found in config file.`,
      };

    // 先删除员工为该 server 保存的凭证：删不掉就不删除 server，否则以后同名的
    // 新 server 会沿用旧凭证（U6，tools-14）。
    try {
      const { UserMcpCredential } = require("../../models/userMcpCredential");
      await UserMcpCredential.removeForServer(name);
    } catch (error) {
      this.log(
        `Failed to remove credentials of MCP server ${name}:`,
        error.message
      );
      return {
        success: false,
        error: `Could not remove the stored credentials of ${name}; the server was not deleted.`,
      };
    }

    // Removing local configuration must not depend on the server being reachable.
    this.pruneMCPServer(name);
    try {
      this.removeMCPServerFromConfig(name);
    } catch (error) {
      return { success: false, error: error.message };
    }

    delete this.mcps[name];
    delete this.mcpLoadingResults[name];
    this.log(`MCP server was killed and removed from config file: ${name}`);
    return { success: true, error: null };
  }

  /**
   * Create or replace an MCP server definition in the config file, then
   * (re)start it. The definition is kept even if the server fails to start,
   * so it can be fixed with another update - the start outcome is reported
   * separately via `running` and `startError`.
   * @param {string} name - The name of the MCP server
   * @param {Object} config - The full server definition (replaces any existing one)
   * @param {{create: boolean}} options - create: true to add (name must be new), false to update (name must exist)
   * @returns {Promise<{success: boolean, error: string | null, running: boolean, startError: string | null}>}
   */
  async saveServer(name, config, { create }) {
    const exists = this.mcpServerConfigs.some((s) => s.name === name);
    const fail = (error) => ({
      success: false,
      error,
      running: false,
      startError: null,
    });
    if (create && exists)
      return fail(`MCP server ${name} already exists in config file.`);
    if (!create && !exists)
      return fail(`MCP server ${name} not found in config file.`);

    if (!create)
      config = withCredentialReset(
        this.mcpServerConfigs.find((s) => s.name === name)?.server,
        config
      );
    const written = this.writeMCPServerToConfig(name, config);
    if (!written.success) return fail(written.error);

    // Stop the old instance so the new definition takes effect.
    this.pruneMCPServer(name);
    delete this.mcpLoadingResults[name];

    if (config.anythingllm?.autoStart === false) {
      this.mcpLoadingResults[name] = {
        status: "failed",
        message: `MCP server ${name} has anythingllm.autoStart property set to false, boot skipped!`,
      };
      return { success: true, error: null, running: false, startError: null };
    }

    const started = await this.startMCPServer(name);
    return {
      success: true,
      error: null,
      running: started.success,
      startError: started.success ? null : started.error,
    };
  }

  /**
   * Return the useful MCP payload as a string for the agent.
   * Text blocks are returned as-is so JSON inside them is not escaped again.
   * Error results keep the full envelope so the agent sees `isError: true`.
   * `structuredContent` is only used when the server sent no content blocks,
   * since the spec treats text content as the model-facing representation.
   * Images, mixed blocks, and anything else still stringify the whole result,
   * with circular references and bigints made safe.
   * @param {Object} result - The MCP CallToolResult
   * @returns {string} The result as a string
   */
  static returnMCPResult(result) {
    if (typeof result !== "object" || result === null) return String(result);
    if (result.isError) return MCPCompatibilityLayer.#serialize(result);

    const blocks = Array.isArray(result.content) ? result.content : [];
    if (
      blocks.length > 0 &&
      blocks.every(
        (block) => block?.type === "text" && typeof block.text === "string"
      )
    ) {
      return blocks.map((block) => block.text).join("\n");
    }

    if (
      blocks.length === 0 &&
      result.structuredContent &&
      typeof result.structuredContent === "object"
    ) {
      return MCPCompatibilityLayer.#serialize(result.structuredContent);
    }

    return MCPCompatibilityLayer.#serialize(result);
  }

  /**
   * JSON.stringify that survives bigints and circular references.
   * @param {unknown} value
   * @returns {string}
   */
  static #serialize(value) {
    const seen = new WeakSet();
    try {
      return JSON.stringify(value, (_key, item) => {
        if (typeof item === "bigint") return item.toString();
        if (typeof item === "object" && item !== null) {
          if (seen.has(item)) return "[Circular]";
          seen.add(item);
        }
        return item;
      });
    } catch (e) {
      return `[Unserializable: ${e.message}]`;
    }
  }

  /**
   * Toggle tool suppression for an MCP server.
   * The server must be running so the tool name can be checked against the
   * tools it reports. A name already in suppressedTools can always be
   * re-enabled, so entries for tools the server no longer has can be cleared.
   * To suppress tools before a server's first start, set
   * `anythingllm.suppressedTools` in its config instead.
   * @param {string} serverName - The name of the MCP server
   * @param {string} toolName - The name of the tool to toggle
   * @param {boolean} enabled - Whether the tool should be enabled (true) or suppressed (false)
   * @returns {Promise<{success: boolean, error: string | null, suppressedTools: string[]}>}
   */
  async toggleToolSuppression(serverName, toolName, enabled) {
    const fail = (error) => ({ success: false, error, suppressedTools: [] });
    if (!this.mcpServerConfigs.some((s) => s.name === serverName))
      return fail(`MCP server ${serverName} not found in config file.`);

    const clearingStaleEntry =
      enabled === true &&
      this.getSuppressedTools(serverName).includes(toolName);
    if (!clearingStaleEntry) {
      const mcp = this.mcps[serverName];
      if (!mcp)
        return fail(
          `MCP server ${serverName} is not running - start it to toggle its tools.`
        );

      let tools;
      try {
        tools = await listAllMCPTools(mcp);
      } catch (error) {
        return fail(
          `Failed to list tools for MCP server ${serverName}: ${error.message}`
        );
      }
      if (!tools.some((tool) => tool.name === toolName))
        return fail(`Tool ${toolName} not found on MCP server ${serverName}.`);
    }

    return this.updateSuppressedTools(serverName, toolName, enabled);
  }
}
module.exports = MCPCompatibilityLayer;
