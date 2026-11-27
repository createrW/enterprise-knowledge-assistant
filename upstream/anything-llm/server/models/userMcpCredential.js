const prisma = require("../utils/prisma");
const { EncryptionManager } = require("../utils/EncryptionManager");

const MAX_CREDENTIAL_LENGTH = 4096;

/**
 * A user's own credential for an MCP server in `per_user` credential mode
 * (KTD10). Stored encrypted; the only way to read it back in plain text is
 * `secretFor`, used when a tool call of that user is sent to that server.
 * Everything else reports whether a credential is configured, never its value.
 */
const UserMcpCredential = {
  /**
   * Save (or replace) a user's credential for a server.
   * @param {number} userId
   * @param {string} serverName
   * @param {string} credential
   * @returns {Promise<{ok: boolean, error: string|null}>}
   */
  set: async function (userId, serverName, credential) {
    if (typeof credential !== "string" || !credential.trim())
      return { ok: false, error: "A credential is required." };
    if (credential.length > MAX_CREDENTIAL_LENGTH)
      return { ok: false, error: "The credential is too long." };
    const encrypted = new EncryptionManager().encrypt(credential.trim());
    if (!encrypted)
      return { ok: false, error: "Could not store the credential." };
    try {
      await prisma.user_mcp_credentials.upsert({
        where: {
          userId_serverName: {
            userId: Number(userId),
            serverName: String(serverName),
          },
        },
        create: {
          userId: Number(userId),
          serverName: String(serverName),
          credential: encrypted,
        },
        update: { credential: encrypted, lastUpdatedAt: new Date() },
      });
      return { ok: true, error: null };
    } catch (error) {
      console.error("UserMcpCredential.set", error.message);
      return { ok: false, error: "Could not store the credential." };
    }
  },

  /** @returns {Promise<boolean>} true when a credential was deleted */
  remove: async function (userId, serverName) {
    const { count } = await prisma.user_mcp_credentials.deleteMany({
      where: { userId: Number(userId), serverName: String(serverName) },
    });
    return count > 0;
  },

  /**
   * The plain credential, for injecting into this user's own tool call.
   * @returns {Promise<string|null>} null when none is configured or it cannot be decrypted
   */
  secretFor: async function (userId, serverName) {
    if (!userId || !serverName) return null;
    const row = await prisma.user_mcp_credentials.findUnique({
      where: {
        userId_serverName: {
          userId: Number(userId),
          serverName: String(serverName),
        },
      },
    });
    if (!row) return null;
    return new EncryptionManager().decrypt(row.credential) || null;
  },

  /**
   * Which of the given servers the user has a credential for.
   * @param {number} userId
   * @param {string[]} serverNames
   * @returns {Promise<{serverName: string, configured: boolean, updatedAt: Date|null}[]>}
   */
  statusFor: async function (userId, serverNames = []) {
    const rows = await prisma.user_mcp_credentials.findMany({
      where: { userId: Number(userId), serverName: { in: serverNames } },
      select: { serverName: true, lastUpdatedAt: true },
    });
    const byServer = new Map(rows.map((row) => [row.serverName, row]));
    return serverNames.map((serverName) => ({
      serverName,
      configured: byServer.has(serverName),
      updatedAt: byServer.get(serverName)?.lastUpdatedAt ?? null,
    }));
  },

  /**
   * For administrators: who has configured a credential for which server.
   * @returns {Promise<{userId: number, serverName: string, updatedAt: Date}[]>}
   */
  configuredAll: async function () {
    const rows = await prisma.user_mcp_credentials.findMany({
      select: { userId: true, serverName: true, lastUpdatedAt: true },
      orderBy: [{ userId: "asc" }, { serverName: "asc" }],
    });
    return rows.map(({ userId, serverName, lastUpdatedAt }) => ({
      userId,
      serverName,
      updatedAt: lastUpdatedAt,
    }));
  },
};

module.exports = { UserMcpCredential, MAX_CREDENTIAL_LENGTH };
