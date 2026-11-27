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

-- Existing keys were not tied to an identity. Bind each key to the user that created it
-- (when that user still exists) but keep it disabled until an administrator confirms or
-- reassigns the owner, so a key handed out by an admin never silently carries admin rights.
-- Keys whose creator no longer exists, and keys created in single-user mode, stay unbound.
UPDATE "api_keys"
SET "userId" = "createdBy", "legacyDisabled" = 1
WHERE "createdBy" IS NOT NULL AND "createdBy" IN (SELECT "id" FROM "users");

PRAGMA foreign_key_check;
PRAGMA foreign_keys=ON;
