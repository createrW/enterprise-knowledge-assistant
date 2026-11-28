const prisma = require("../prisma");
const { ApiKey } = require("../../models/apiKeys");

/**
 * 回收已删除内容占用的空闲页。SQLite 删除或改写数据后旧内容仍留在文件的空闲页里，
 * 只有 VACUUM 重写整个文件才会清除；启动阶段可能有并发请求持有读事务，因此重试几次。
 * @param {{attempts?: number, delayMs?: number}} [options]
 * @returns {Promise<boolean>}
 */
async function vacuumDatabase({ attempts = 3, delayMs = 1000 } = {}) {
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      await prisma.$executeRawUnsafe("VACUUM");
      return true;
    } catch (error) {
      if (attempt === attempts) {
        console.error(
          "\x1b[31m[API KEY UPGRADE]\x1b[0m VACUUM failed; plaintext of the upgraded keys may remain in free database pages until the next successful VACUUM.",
          error.message
        );
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return false;
}

/**
 * 对哈希存储 secret 之前创建的开发者 API key 做一次性启动升级。
 *
 * 每个仍带有明文 `secret` 的 key 都会写入 `secretHash` 和 `secretPrefix`，
 * 并清除明文，全部在一个事务中完成，因此 key 不会处于只迁移一半的状态，
 * 且在仅用哈希查找时仍可正常使用。前缀让管理员能识别出
 * 仍需确认所有者的旧 key。
 * 每次启动都可安全运行：不再有明文 secret 时它什么也不做。
 * 升级成功后执行一次 VACUUM，清除数据库文件空闲页里残留的旧明文。
 * 升级失败时记录后重新抛出：启动任务重试 3 次，仍失败则以非零码退出，不再静默放行（KTD15）。
 * @param {{vacuumRetryDelayMs?: number}} [options]
 * @returns {Promise<number>} 本次启动升级的 key 数量
 */
async function upgradeLegacyApiKeys({ vacuumRetryDelayMs = 1000 } = {}) {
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
    await vacuumDatabase({ delayMs: vacuumRetryDelayMs });
    return legacyKeys.length;
  } catch (e) {
    // 失败时全部旧 key 保持原样：明文仍在库中，且按哈希查找不到，调用方会收到 403。
    console.error(
      "\x1b[31m[API KEY UPGRADE]\x1b[0m Failed to hash legacy developer API keys; legacy keys stay unusable and their plaintext stays stored until the upgrade succeeds.",
      e.message
    );
    throw e;
  }
}

module.exports = upgradeLegacyApiKeys;
module.exports.vacuumDatabase = vacuumDatabase;
