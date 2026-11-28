-- 索引任务加固（U4）。只新增列与索引，不删除数据。

-- 被重启打断的次数：与 attempts 分开计数，超过上限的任务标为失败，
-- 防止每次尝试都让进程崩溃的任务无限循环。
ALTER TABLE "document_index_jobs" ADD COLUMN "interruptions" INTEGER NOT NULL DEFAULT 0;

-- 建部分唯一索引前，把同一工作区文档路径下多余的活动 embed/replace 任务
-- （保留 id 最小的一条）标为已取消。
UPDATE "document_index_jobs"
SET "status" = 'cancelled',
    "lockedAt" = NULL,
    "lastError" = 'Cancelled by migration: another active job already indexes this document.',
    "lastUpdatedAt" = CURRENT_TIMESTAMP
WHERE "status" IN ('queued', 'processing')
  AND "operation" IN ('embed', 'replace')
  AND "id" NOT IN (
    SELECT MIN("id") FROM "document_index_jobs"
    WHERE "status" IN ('queued', 'processing')
      AND "operation" IN ('embed', 'replace')
    GROUP BY "workspaceId", "docpath"
  );

-- 同一个旧版本只允许一个活动的替换任务；多余的同样标为已取消。
UPDATE "document_index_jobs"
SET "status" = 'cancelled',
    "lockedAt" = NULL,
    "lastError" = 'Cancelled by migration: another active job already replaces this document.',
    "lastUpdatedAt" = CURRENT_TIMESTAMP
WHERE "status" IN ('queued', 'processing')
  AND "operation" = 'replace'
  AND "replacesDocId" IS NOT NULL
  AND "id" NOT IN (
    SELECT MIN("id") FROM "document_index_jobs"
    WHERE "status" IN ('queued', 'processing')
      AND "operation" = 'replace'
      AND "replacesDocId" IS NOT NULL
    GROUP BY "workspaceId", "replacesDocId"
  );

-- Prisma schema 无法表达部分索引，以下两个索引只在迁移中维护
-- （见 schema.prisma 中 document_index_jobs 的注释）。
CREATE UNIQUE INDEX IF NOT EXISTS "document_index_jobs_one_active_per_docpath"
ON "document_index_jobs" ("workspaceId", "docpath")
WHERE "status" IN ('queued', 'processing') AND "operation" IN ('embed', 'replace');

CREATE UNIQUE INDEX IF NOT EXISTS "document_index_jobs_one_active_replacement"
ON "document_index_jobs" ("workspaceId", "replacesDocId")
WHERE "status" IN ('queued', 'processing') AND "operation" = 'replace' AND "replacesDocId" IS NOT NULL;
