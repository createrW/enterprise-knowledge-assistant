const prisma = require("../utils/prisma");
const { EncryptionManager } = require("../utils/EncryptionManager");

const MAX_CREDENTIAL_LENGTH = 4096;
// 凭证会放进 HTTP 请求头：只允许可见 ASCII（0x21-0x7E），不含空白与控制字符（U6，tools-7）。
const VISIBLE_ASCII = /^[\x21-\x7e]+$/;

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
    // 首尾空白多半是复制粘贴带来的，去掉后再校验；错误文本不带出原值。
    if (!VISIBLE_ASCII.test(credential.trim()))
      return {
        ok: false,
        error:
          "The credential may only contain visible ASCII characters, without spaces, line breaks or full-width characters.",
      };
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

  /**
   * 删除所有员工为某个 server 保存的凭证（删除 server 时调用）。
   * 数据库错误向上抛出，调用方据此放弃删除 server。
   * @param {string} serverName
   * @returns {Promise<number>} 删除的条数
   */
  removeForServer: async function (serverName) {
    const { count } = await prisma.user_mcp_credentials.deleteMany({
      where: { serverName: String(serverName) },
    });
    return count;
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
  secretFor: async function (userId, serverName, { notBefore = null } = {}) {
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
    // server 地址变更之后保存的凭证才有效；更早的需要员工重新确认（U6，tools-14）。
    if (notBefore && new Date(row.lastUpdatedAt) < notBefore) return null;
    return new EncryptionManager().decrypt(row.credential) || null;
  },

  /**
   * 用户已为其配置凭证的 server（在给定列表中）。
   * @param {number} userId
   * @param {string[]} serverNames
   * @param {Map<string, Date>} [resetAtByServer] - server 地址变更的时间；
   *   早于它保存的凭证标记为需要重新确认
   * @returns {Promise<{serverName: string, configured: boolean, needsReconfirm: boolean, updatedAt: Date|null}[]>}
   */
  statusFor: async function (
    userId,
    serverNames = [],
    resetAtByServer = new Map()
  ) {
    const rows = await prisma.user_mcp_credentials.findMany({
      where: { userId: Number(userId), serverName: { in: serverNames } },
      select: { serverName: true, lastUpdatedAt: true },
    });
    const byServer = new Map(rows.map((row) => [row.serverName, row]));
    return serverNames.map((serverName) => {
      const row = byServer.get(serverName);
      const resetAt = resetAtByServer.get(serverName);
      return {
        serverName,
        configured: !!row,
        needsReconfirm:
          !!row && !!resetAt && new Date(row.lastUpdatedAt) < resetAt,
        updatedAt: row?.lastUpdatedAt ?? null,
      };
    });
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
