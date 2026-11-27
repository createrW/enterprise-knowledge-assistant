const crypto = require("crypto");
const prisma = require("../utils/prisma");
const { ROLES } = require("../utils/middleware/multiUserProtected");

/**
 * Columns that are safe to return to clients. The secret is only ever shown once,
 * in the response that creates the key; afterwards only its prefix is visible.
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

const ApiKey = {
  tablename: "api_keys",
  writable: ["name"],

  makeSecret: () => {
    const uuidAPIKey = require("uuid-apikey");
    return uuidAPIKey.create().apiKey;
  },

  /**
   * Developer API keys are high-entropy random secrets, so a single SHA-256 is enough
   * to store them safely while keeping the lookup an indexed equality match.
   * @param {string} secret
   * @returns {string} hex digest
   */
  hashSecret: (secret) =>
    crypto.createHash("sha256").update(String(secret)).digest("hex"),

  /** Non-secret leading characters used to recognise a key in listings. */
  secretPrefix: (secret) => String(secret).slice(0, PREFIX_LENGTH),

  /**
   * Remove secret material from an api_keys record before it leaves the server.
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
   * Create a key owned by `userId`. In multi-user mode every key must be owned by a
   * user; in single-user mode keys are created without an owner.
   * The plaintext secret is returned in this response only and is never persisted.
   * @param {{name?: string|null, userId?: number|null, createdBy?: number|null}} params
   * @returns {Promise<{apiKey: object|null, error: string|null}>}
   */
  create: async function ({
    name = null,
    userId = null,
    createdBy = null,
  } = {}) {
    try {
      const normalizedName =
        typeof name === "string" && name.trim().length > 0 ? name.trim() : null;
      const secret = this.makeSecret();
      const apiKey = await prisma.api_keys.create({
        data: {
          name: normalizedName,
          secretHash: this.hashSecret(secret),
          secretPrefix: this.secretPrefix(secret),
          userId: userId ? Number(userId) : null,
          createdBy: createdBy ? Number(createdBy) : null,
        },
        select: PUBLIC_FIELDS,
      });

      return { apiKey: { ...apiKey, secret }, error: null };
    } catch (error) {
      console.error("FAILED TO CREATE API KEY.", error.message);
      return { apiKey: null, error: error.message };
    }
  },

  /**
   * Resolve the key presented by a client. Only the hash of the secret is compared;
   * the owning user (if any) is included so callers can check its status.
   * @param {string} secret
   * @returns {Promise<object|null>} api_keys record with `user`, or null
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
   * Record that a key was used, at most once per minute per key so that busy API
   * clients do not turn every request into a write.
   * @param {{id: number, lastUsedAt?: Date|null}} apiKey
   * @returns {Promise<boolean>} true when the timestamp was written
   */
  touchLastUsed: async function (apiKey = null, now = new Date()) {
    if (!apiKey?.id) return false;
    const last = apiKey.lastUsedAt ? new Date(apiKey.lastUsedAt).getTime() : 0;
    if (now.getTime() - last < LAST_USED_THROTTLE_MS) return false;
    try {
      await prisma.api_keys.update({
        where: { id: apiKey.id },
        data: { lastUsedAt: now },
      });
      return true;
    } catch (error) {
      console.error("FAILED TO UPDATE API KEY USAGE.", error.message);
      return false;
    }
  },

  /**
   * Keys owned by a user, newest first, without secret material.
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
   * Revoke (delete) a key. Administrators may revoke any key; everyone else may only
   * revoke keys they own. Keys the actor may not touch are reported as not found.
   * @param {number} id
   * @param {{id: number, role: string}|null} actor - null in single-user mode
   * @returns {Promise<{success: boolean, error: string|null}>}
   */
  revoke: async function (id, actor = null) {
    try {
      const where = { id: Number(id) };
      if (actor && actor.role !== ROLES.admin) where.userId = actor.id;
      const { count } = await prisma.api_keys.deleteMany({ where });
      if (count === 0) return { success: false, error: "API key not found." };
      return { success: true, error: null };
    } catch (error) {
      console.error("FAILED TO REVOKE API KEY.", error.message);
      return { success: false, error: error.message };
    }
  },

  /**
   * Assign the owner of a key and re-enable it. Used by administrators to confirm
   * (or reassign) the owner of a key created before keys were bound to users.
   * @param {number} id
   * @param {number} userId - the confirmed owner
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
   * Keys with their owner (`user`) and creator (`createdBy`) resolved for admin listings.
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
