-- 员工凭证绑定其确认时所对应的 MCP server 地址（SHA-256 十六进制，不存地址本身）。
-- NULL 表示旧数据：重新保存之前不会被发送。
-- AlterTable
ALTER TABLE "user_mcp_credentials" ADD COLUMN "serverUrlHash" TEXT;
