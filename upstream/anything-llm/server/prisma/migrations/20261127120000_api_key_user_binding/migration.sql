-- RedefineTables
PRAGMA foreign_keys=OFF;
CREATE TABLE "new_api_keys" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "name" TEXT,
    "secret" TEXT,
    "secretHash" TEXT,
    "secretPrefix" TEXT,
    "createdBy" INTEGER,
    "userId" INTEGER,
    "lastUsedAt" DATETIME,
    "legacyDisabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUpdatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "api_keys_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
INSERT INTO "new_api_keys" ("createdAt", "createdBy", "id", "lastUpdatedAt", "name", "secret") SELECT "createdAt", "createdBy", "id", "lastUpdatedAt", "name", "secret" FROM "api_keys";
DROP TABLE "api_keys";
ALTER TABLE "new_api_keys" RENAME TO "api_keys";
CREATE UNIQUE INDEX "api_keys_secret_key" ON "api_keys"("secret");
CREATE UNIQUE INDEX "api_keys_secretHash_key" ON "api_keys"("secretHash");
CREATE INDEX "api_keys_userId_idx" ON "api_keys"("userId");

-- 已有密钥没有绑定身份。将每个密钥绑定到创建它的用户（该用户仍存在时），
-- 但保持禁用，直到管理员确认或重新指定所有者，避免管理员发出的密钥悄悄带有管理员权限。
-- 创建者已不存在的密钥，以及单用户模式下创建的密钥，保持未绑定。
UPDATE "api_keys"
SET "userId" = "createdBy", "legacyDisabled" = 1
WHERE "createdBy" IS NOT NULL AND "createdBy" IN (SELECT "id" FROM "users");

PRAGMA foreign_key_check;
PRAGMA foreign_keys=ON;
