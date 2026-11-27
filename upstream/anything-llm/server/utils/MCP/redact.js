/**
 * 展示给管理员的 MCP server 列表：env 和 header 的值（token、
 * API key、凭证）会被遮蔽，名称保留。
 * @param {object[]} servers - 来自 MCPCompatibilityLayer.servers()
 * @returns {object[]}
 */
function redactServers(servers = []) {
  const redact = (values) =>
    values && typeof values === "object"
      ? Object.fromEntries(Object.keys(values).map((key) => [key, "********"]))
      : values;
  return servers.map((server) => {
    if (!server?.config || typeof server.config !== "object") return server;
    const config = { ...server.config };
    if ("env" in config) config.env = redact(config.env);
    if ("headers" in config) config.headers = redact(config.headers);
    return { ...server, config };
  });
}

module.exports = { redactServers };
