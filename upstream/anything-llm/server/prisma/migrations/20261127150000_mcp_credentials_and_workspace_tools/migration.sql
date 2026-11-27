-- 用户各自的 MCP 凭证（已加密），以及每个工作区可使用的 MCP 服务器。
-- AlterTable
ALTER TABLE "workspaces" ADD COLUMN "allowedMcpServers" TEXT;

-- CreateTable
CREATE TABLE "user_mcp_credentials" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "serverName" TEXT NOT NULL,
    "credential" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUpdatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "user_mcp_credentials_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "user_mcp_credentials_userId_serverName_key" ON "user_mcp_credentials"("userId", "serverName");

-- CreateIndex
CREATE INDEX "user_mcp_credentials_serverName_idx" ON "user_mcp_credentials"("serverName");
