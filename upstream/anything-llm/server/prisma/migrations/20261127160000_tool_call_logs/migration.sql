-- agent 发起的 MCP 工具调用的调用记录。
-- CreateTable
CREATE TABLE "tool_call_logs" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER,
    "workspaceId" INTEGER,
    "channel" TEXT NOT NULL,
    "serverName" TEXT NOT NULL,
    "toolName" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "approved" BOOLEAN NOT NULL DEFAULT false,
    "arguments" TEXT,
    "resultPreview" TEXT,
    "error" TEXT,
    "durationMs" INTEGER,
    "apiKeyPrefix" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "tool_call_logs_userId_createdAt_idx" ON "tool_call_logs"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "tool_call_logs_createdAt_idx" ON "tool_call_logs"("createdAt");
