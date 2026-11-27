/**
 * MCP server list as shown to administrators: env and header values (tokens,
 * API keys, credentials) are masked, their names kept.
 * @param {object[]} servers - from MCPCompatibilityLayer.servers()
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
