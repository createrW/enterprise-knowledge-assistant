const prisma = require("../utils/prisma");
const { EncryptionManager } = require("../utils/EncryptionManager");

const MAX_CREDENTIAL_LENGTH = 4096;

/**
 * 用户自己在 `per_user` 凭证模式下对某个 MCP server 的凭证
 * （KTD10）。加密存储；以明文读回的唯一途径是
 * `secretFor`，用于把该用户的工具调用发给该 server 时。
 * 其余方法只报告是否已配置凭证，绝不返回其值。
 */
const UserMcpCredential = {
  /**
   * 保存（或替换）用户对某个 server 的凭证。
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

  /** @returns {Promise<boolean>} 删除了凭证时为 true */
  remove: async function (userId, serverName) {
    const { count } = await prisma.user_mcp_credentials.deleteMany({
      where: { userId: Number(userId), serverName: String(serverName) },
    });
    return count > 0;
  },

  /**
   * 明文凭证，用于注入该用户自己的工具调用。
   * @returns {Promise<string|null>} 未配置或无法解密时为 null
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
   * 用户已为其配置凭证的 server（在给定列表中）。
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
   * 供管理员使用：谁为哪个 server 配置了凭证。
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
