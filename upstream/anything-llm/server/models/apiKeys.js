const crypto = require("crypto");
const prisma = require("../utils/prisma");
const { writeTransaction } = require("../utils/prisma/writeTransaction");
const { ROLES } = require("../utils/middleware/multiUserProtected");

/**
 * 可安全返回给客户端的列。密钥只会在创建它的响应中显示一次，
 * 之后只能看到其前缀。
 */
const PUBLIC_FIELDS = {
  id: true,
  name: true,
  secretPrefix: true,
  createdBy: true,
  userId: true,
  lastUsedAt: true,
  legacyDisabled: true,
  createdAt: true,
  lastUpdatedAt: true,
};
const USER_FIELDS = {
  select: { id: true, username: true, role: true, suspended: true },
};
const PREFIX_LENGTH = 8;
const LAST_USED_THROTTLE_MS = 60_000;
const MAX_NAME_LENGTH = 64;
const MAX_ACTIVE_KEYS_PER_OWNER = 20;
// 失败时返回给调用方的通用文案，不外露数据库错误原文。
const CREATE_FAILED = "Could not create the API key.";
const REVOKE_FAILED = "Could not revoke the API key.";

class ApiKeyLimitError extends Error {}

const ApiKey = {
  tablename: "api_keys",
  writable: ["name"],
  MAX_NAME_LENGTH,
  MAX_ACTIVE_KEYS_PER_OWNER,

  /**
   * 校验并规范化 key 名称：去掉首尾空白，空名称视为未命名；
   * 最长 64 个字符（按字符计，不按字节），不允许控制字符。
   * @param {unknown} name
   * @returns {{name: string|null, error: string|null}}
   */
  normalizeName: function (name) {
    if (name === null || name === undefined) return { name: null, error: null };
    if (typeof name !== "string")
      return { name: null, error: "The key name must be text." };
    const trimmed = name.trim();
    if (trimmed.length === 0) return { name: null, error: null };
    if ([...trimmed].length > MAX_NAME_LENGTH)
      return {
        name: null,
        error: `The key name must be at most ${MAX_NAME_LENGTH} characters.`,
      };
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(trimmed))
      return {
        name: null,
        error: "The key name must not contain control characters.",
      };
    return { name: trimmed, error: null };
  },

  makeSecret: () => {
    const uuidAPIKey = require("uuid-apikey");
    return uuidAPIKey.create().apiKey;
  },

  /**
   * 开发者 API key 是高熵随机密钥，因此单次 SHA-256 足以安全存储，
   * 同时让查找保持为带索引的等值匹配。
   * @param {string} secret
   * @returns {string} 十六进制摘要
   */
  hashSecret: (secret) =>
    crypto.createHash("sha256").update(String(secret)).digest("hex"),

  /** 用于在列表中识别 key 的非机密开头字符。 */
  secretPrefix: (secret) => String(secret).slice(0, PREFIX_LENGTH),

  /**
   * 在 api_keys 记录离开服务器之前，移除其中的机密内容。
   * @param {object|null} apiKey
   * @returns {object|null}
   */
  filterFields: function (apiKey = null) {
    if (!apiKey) return apiKey;
    const {
      secret: _secret,
      secretHash: _secretHash,
      user: _user,
      ...rest
    } = apiKey;
    return rest;
  },

  /**
   * 创建归属于 `userId` 的 key。多用户模式下每个 key 必须有所属用户；
   * 单用户模式下创建的 key 没有所属用户。
   * 明文密钥只在本次响应中返回，绝不持久化。
   * 每个所属用户最多 20 把 key：计数与插入在同一个先取写锁的事务里，
   * 并发创建依次执行，不会超过上限。
   * @param {{name?: string|null, userId?: number|null, createdBy?: number|null}} params
   * @returns {Promise<{apiKey: object|null, error: string|null,
   *   reason: null|"invalid_name"|"too_many_keys"|"internal"}>}
   */
  create: async function ({
    name = null,
    userId = null,
    createdBy = null,
  } = {}) {
    const { name: normalizedName, error: nameError } = this.normalizeName(name);
    if (nameError)
      return { apiKey: null, error: nameError, reason: "invalid_name" };

    const ownerId = userId ? Number(userId) : null;
    try {
      const secret = this.makeSecret();
      const apiKey = await writeTransaction(async (tx) => {
        const owned = await tx.api_keys.count({ where: { userId: ownerId } });
        if (owned >= MAX_ACTIVE_KEYS_PER_OWNER) throw new ApiKeyLimitError();
        return await tx.api_keys.create({
          data: {
            name: normalizedName,
            secretHash: this.hashSecret(secret),
            secretPrefix: this.secretPrefix(secret),
            userId: ownerId,
            createdBy: createdBy ? Number(createdBy) : null,
          },
          select: PUBLIC_FIELDS,
        });
      });

      return { apiKey: { ...apiKey, secret }, error: null, reason: null };
    } catch (error) {
      if (error instanceof ApiKeyLimitError)
        return {
          apiKey: null,
          error: `An owner can have at most ${MAX_ACTIVE_KEYS_PER_OWNER} API keys. Revoke an unused key first.`,
          reason: "too_many_keys",
        };
      console.error("FAILED TO CREATE API KEY.", error.message);
      return { apiKey: null, error: CREATE_FAILED, reason: "internal" };
    }
  },

  /**
   * 解析客户端出示的 key。只比较密钥的哈希；
   * 若有所属用户则一并返回，便于调用方检查其状态。
   * @param {string} secret
   * @returns {Promise<object|null>} 带 `user` 的 api_keys 记录，或 null
   */
  findBySecret: async function (secret) {
    if (typeof secret !== "string" || secret.length === 0) return null;
    try {
      return await prisma.api_keys.findUnique({
        where: { secretHash: this.hashSecret(secret) },
        include: { user: true },
      });
    } catch (error) {
      console.error("FAILED TO FIND API KEY.", error.message);
      return null;
    }
  },

  /**
   * 记录 key 被使用过，每个 key 每分钟最多写一次，
   * 避免繁忙的 API 客户端把每个请求都变成一次写入。
   * @param {{id: number, lastUsedAt?: Date|null}} apiKey
   * @returns {Promise<boolean>} 写入了时间戳时为 true
   */
  touchLastUsed: async function (apiKey = null, now = new Date()) {
    if (!apiKey?.id) return false;
    const last = apiKey.lastUsedAt ? new Date(apiKey.lastUsedAt).getTime() : 0;
    // 快速路径：鉴权时读到的值已在节流窗口内，无需访问数据库
    if (now.getTime() - last < LAST_USED_THROTTLE_MS) return false;
    try {
      // 节流条件写在 WHERE 里，由一条 UPDATE 原子地判断：同一把 key 的并发请求读到的都是旧值，
      // 只有第一条真正写入，其余更新 0 行。不用 update()：它在 SQLite 上是先读后写的事务，
      // 并发写入时锁升级冲突会立即失败；key 在此期间被删除时它还会抛“记录不存在”。
      const { count } = await prisma.api_keys.updateMany({
        where: {
          id: apiKey.id,
          OR: [
            { lastUsedAt: null },
            {
              lastUsedAt: {
                lt: new Date(now.getTime() - LAST_USED_THROTTLE_MS),
              },
            },
          ],
        },
        data: { lastUsedAt: now },
      });
      return count > 0;
    } catch (error) {
      console.error("FAILED TO UPDATE API KEY USAGE.", error.message);
      return false;
    }
  },

  /**
   * 用户名下的 key，按时间倒序，不含机密内容。
   * @param {number} userId
   * @returns {Promise<object[]>}
   */
  forUser: async function (userId) {
    if (!userId) return [];
    try {
      return await prisma.api_keys.findMany({
        where: { userId: Number(userId) },
        select: PUBLIC_FIELDS,
        orderBy: { createdAt: "desc" },
      });
    } catch (error) {
      console.error("FAILED TO LIST USER API KEYS.", error.message);
      return [];
    }
  },

  /**
   * 撤销（删除）key。管理员可撤销任意 key；其他人只能撤销自己的 key。
   * 操作者无权触碰的 key 按未找到处理。
   * @param {number} id
   * @param {{id: number, role: string}|null} actor - 单用户模式下为 null
   * @returns {Promise<{success: boolean, error: string|null,
   *   reason: null|"not_found"|"internal"}>}
   */
  revoke: async function (id, actor = null) {
    try {
      const where = { id: Number(id) };
      if (actor && actor.role !== ROLES.admin) where.userId = actor.id;
      const { count } = await prisma.api_keys.deleteMany({ where });
      if (count === 0)
        return {
          success: false,
          error: "API key not found.",
          reason: "not_found",
        };
      return { success: true, error: null, reason: null };
    } catch (error) {
      console.error("FAILED TO REVOKE API KEY.", error.message);
      return { success: false, error: REVOKE_FAILED, reason: "internal" };
    }
  },

  /**
   * 指定 key 的所属用户并重新启用它。供管理员确认
   * （或重新指派）在 key 绑定用户之前创建的 key 的所属用户。
   * @param {number} id
   * @param {number} userId - 确认后的所属用户
   * @returns {Promise<{apiKey: object|null, error: string|null}>}
   */
  assignOwner: async function (id, userId) {
    try {
      const owner = await prisma.users.findUnique({
        where: { id: Number(userId) },
      });
      if (!owner) return { apiKey: null, error: "User not found." };

      const apiKey = await prisma.api_keys.update({
        where: { id: Number(id) },
        data: { userId: owner.id, legacyDisabled: false },
        select: PUBLIC_FIELDS,
      });
      return { apiKey, error: null };
    } catch (error) {
      console.error("FAILED TO ASSIGN API KEY OWNER.", error.message);
      return { apiKey: null, error: error.message };
    }
  },

  get: async function (clause = {}) {
    try {
      const apiKey = await prisma.api_keys.findFirst({
        where: clause,
        select: PUBLIC_FIELDS,
      });
      return apiKey;
    } catch (error) {
      console.error("FAILED TO GET API KEY.", error.message);
      return null;
    }
  },

  count: async function (clause = {}) {
    try {
      const count = await prisma.api_keys.count({ where: clause });
      return count;
    } catch (error) {
      console.error("FAILED TO COUNT API KEYS.", error.message);
      return 0;
    }
  },

  delete: async function (clause = {}) {
    try {
      await prisma.api_keys.deleteMany({ where: clause });
      return true;
    } catch (error) {
      console.error("FAILED TO DELETE API KEY.", error.message);
      return false;
    }
  },

  where: async function (clause = {}, limit) {
    try {
      const apiKeys = await prisma.api_keys.findMany({
        where: clause,
        take: limit,
        select: PUBLIC_FIELDS,
      });
      return apiKeys;
    } catch (error) {
      console.error("FAILED TO GET API KEYS.", error.message);
      return [];
    }
  },

  /**
   * 管理员列表用：解析出所属用户（`user`）和创建者（`createdBy`）的 key。
   * @param {object} clause
   * @param {number} [limit]
   * @returns {Promise<object[]>}
   */
  whereWithUser: async function (clause = {}, limit) {
    try {
      const { User } = require("./user");
      const apiKeys = await prisma.api_keys.findMany({
        where: clause,
        take: limit,
        select: { ...PUBLIC_FIELDS, user: USER_FIELDS },
      });

      for (const apiKey of apiKeys) {
        if (!apiKey.createdBy) continue;
        const user = await User.get({ id: apiKey.createdBy });
        if (!user) continue;

        apiKey.createdBy = {
          id: user.id,
          username: user.username,
          role: user.role,
        };
      }

      return apiKeys;
    } catch (error) {
      console.error("FAILED TO GET API KEYS WITH USER.", error.message);
      return [];
    }
  },
};

module.exports = { ApiKey };
