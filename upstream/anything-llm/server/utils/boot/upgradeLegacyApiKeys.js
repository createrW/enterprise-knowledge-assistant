const prisma = require("../prisma");
const { ApiKey } = require("../../models/apiKeys");

/**
 * 对哈希存储 secret 之前创建的开发者 API key 做一次性启动升级。
 *
 * 每个仍带有明文 `secret` 的 key 都会写入 `secretHash` 和 `secretPrefix`，
 * 并清除明文，全部在一个事务中完成，因此 key 不会处于只迁移一半的状态，
 * 且在仅用哈希查找时仍可正常使用。前缀让管理员能识别出
 * 仍需确认所有者的旧 key。
 * 每次启动都可安全运行：不再有明文 secret 时它什么也不做。
 * @returns {Promise<number>} 本次启动升级的 key 数量
 */
async function upgradeLegacyApiKeys() {
  try {
    const legacyKeys = await prisma.api_keys.findMany({
      where: { secret: { not: null } },
      select: { id: true, secret: true },
    });
    if (legacyKeys.length === 0) return 0;

    await prisma.$transaction(
      legacyKeys.map(({ id, secret }) =>
        prisma.api_keys.update({
          where: { id },
          data: {
            secretHash: ApiKey.hashSecret(secret),
            secretPrefix: ApiKey.secretPrefix(secret),
            secret: null,
          },
        })
      )
    );

    console.log(
      `\x1b[33m[API KEY UPGRADE]\x1b[0m Hashed ${legacyKeys.length} legacy developer API key secret(s). Plaintext secrets are no longer stored.`
    );
    return legacyKeys.length;
  } catch (e) {
    console.error(
      "\x1b[31m[API KEY UPGRADE]\x1b[0m Failed to hash legacy developer API keys",
      e.message
    );
    return 0;
  }
}

module.exports = upgradeLegacyApiKeys;
