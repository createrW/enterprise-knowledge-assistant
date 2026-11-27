-- 工作区成员在对话中可选择的模型（{provider, model} 的 JSON 列表）。
-- AlterTable
ALTER TABLE "workspaces" ADD COLUMN "allowedModels" TEXT;
