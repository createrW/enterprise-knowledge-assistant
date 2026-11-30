const prisma = require("../utils/prisma");
const { EncryptionManager } = require("../utils/EncryptionManager");

const MAX_CREDENTIAL_LENGTH = 4096;
// 凭证会放进 HTTP 请求头：只允许可见 ASCII（0x21-0x7E），不含空白与控制字符（U6，tools-7）。
const VISIBLE_ASCII = /^[\x21-\x7e]+$/;
// server 地址的指纹：SHA-256 的小写十六进制（utils/MCP 的 serverUrlHashOf）。
const URL_HASH = /^[0-9a-f]{64}$/;

/** 凭证是否是给 `urlHash` 这个地址确认的。两边都是 null（旧数据、拿不到地址）不算对上。 */
function isBoundTo(row, urlHash) {
  return typeof urlHash === "string" && row.serverUrlHash === urlHash;
}

/**
 * 用户自己在 `per_user` 凭证模式下对某个 MCP server 的凭证
 * （KTD10）。加密存储，并绑定到确认它时 server 的地址：只有发往那个地址的请求才会带上它。
 * 以明文读回的途径只有两个：`resolveForUse`，用于把该用户的工具调用发给该 server；
 * `secretFor` 只做解密，供备份核对等维护用途，不得用来发送。
 * 其余方法只报告是否已配置凭证，绝不返回其值。
 */
const UserMcpCredential = {
  /**
   * 保存（或替换）用户对某个 server 的凭证，并把它绑定到 `serverUrlHash` 所代表的地址。
   * 重新保存即重新确认：保存时间与地址指纹一起更新。
   * @param {number} userId
   * @param {string} serverName
   * @param {string} credential
   * @param {{serverUrlHash: string|null}} binding - 确认凭证时 server 地址的指纹
   * @returns {Promise<{ok: boolean, error: string|null}>}
   */
  set: async function (userId, serverName, credential, { serverUrlHash } = {}) {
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
    if (typeof serverUrlHash !== "string" || !URL_HASH.test(serverUrlHash))
      return {
        ok: false,
        error:
          "The address of the tool service is unknown, so the credential was not saved.",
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
          serverUrlHash,
        },
        update: {
          credential: encrypted,
          serverUrlHash,
          lastUpdatedAt: new Date(),
        },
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
   * 发给 server 的凭证，发现与调用共用这一个判断：
   * - valid：可以发送，附带明文；
   * - needs_reconfirm：有凭证，但不是给 `urlHash` 这个地址确认的（旧数据没有地址、地址对不上），
   *   或者早于 `notBefore`（server 地址变更的时间）；
   * - missing：没有配置，或无法解密。
   * 两个选项必须显式传入，缺省会抛出：`urlHash` 为 null 表示当前拿不到地址（按对不上处理），
   * `notBefore` 为 null 表示没有重置时间。这样不会因为漏传参数而悄悄跳过检查。
   * @param {number} userId
   * @param {string} serverName
   * @param {{urlHash: string|null, notBefore: Date|null}} options
   * @returns {Promise<{state: "valid", secret: string} | {state: "needs_reconfirm"} | {state: "missing"}>}
   */
  resolveForUse: async function (
    userId,
    serverName,
    { urlHash, notBefore } = {}
  ) {
    if (urlHash === undefined || notBefore === undefined)
      throw new TypeError(
        "resolveForUse needs urlHash and notBefore (null when unknown)"
      );
    if (!userId || !serverName) return { state: "missing" };
    const row = await prisma.user_mcp_credentials.findUnique({
      where: {
        userId_serverName: {
          userId: Number(userId),
          serverName: String(serverName),
        },
      },
    });
    if (!row) return { state: "missing" };
    const afterReset = !notBefore || new Date(row.lastUpdatedAt) >= notBefore;
    if (!isBoundTo(row, urlHash) || !afterReset)
      return { state: "needs_reconfirm" };
    const secret = new EncryptionManager().decrypt(row.credential);
    return secret ? { state: "valid", secret } : { state: "missing" };
  },

  /**
   * 解密后的明文凭证，不检查地址，只供备份核对等维护用途；
   * 发给 server 的凭证一律走 `resolveForUse`。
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
   * @param {Map<string, string|null>} [urlHashByServer] - server 当前地址的指纹；
   *   不是给这个地址确认的凭证（包括旧数据）标记为需要重新确认。没有某个 server 的条目
   *   （拿不到当前地址）时不比较
   * @returns {Promise<{serverName: string, configured: boolean, needsReconfirm: boolean, updatedAt: Date|null}[]>}
   */
  statusFor: async function (
    userId,
    serverNames = [],
    resetAtByServer = new Map(),
    urlHashByServer = new Map()
  ) {
    const rows = await prisma.user_mcp_credentials.findMany({
      where: { userId: Number(userId), serverName: { in: serverNames } },
      select: { serverName: true, lastUpdatedAt: true, serverUrlHash: true },
    });
    const byServer = new Map(rows.map((row) => [row.serverName, row]));
    return serverNames.map((serverName) => {
      const row = byServer.get(serverName);
      if (!row)
        return {
          serverName,
          configured: false,
          needsReconfirm: false,
          updatedAt: null,
        };
      const resetAt = resetAtByServer.get(serverName);
      const staleByTime = !!resetAt && new Date(row.lastUpdatedAt) < resetAt;
      const otherAddress =
        urlHashByServer.has(serverName) &&
        !isBoundTo(row, urlHashByServer.get(serverName));
      return {
        serverName,
        configured: true,
        needsReconfirm: staleByTime || otherAddress,
        updatedAt: row.lastUpdatedAt,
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
