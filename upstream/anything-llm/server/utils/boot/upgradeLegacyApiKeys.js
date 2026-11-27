const prisma = require("../prisma");
const { ApiKey } = require("../../models/apiKeys");

/**
 * One-time boot upgrade for developer API keys created before secrets were hashed.
 *
 * Every key that still has a plaintext `secret` gets its `secretHash` and `secretPrefix`
 * written and the plaintext cleared, all in one transaction, so a key is never left
 * half-migrated and keeps working with the hash-only lookup. The prefix lets admins
 * recognise legacy keys that still need their owner confirmed.
 * Safe to run on every boot: once no plaintext secrets remain it does nothing.
 * @returns {Promise<number>} number of keys upgraded on this boot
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
