-- Models members of a workspace may pick for a chat (JSON list of {provider, model}).
-- AlterTable
ALTER TABLE "workspaces" ADD COLUMN "allowedModels" TEXT;
