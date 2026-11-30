-- 索引失败的瞬时/永久分类（R1）。只新增一列，不改动已有数据。
-- 取值见 utils/DocumentIndexWorker/errorClassification.js 的 ErrorKind：
-- missing_source、embedder_config、embedder_rate_limited、embedder_server_error、
-- network、timeout、unknown。

ALTER TABLE "document_index_jobs" ADD COLUMN "errorKind" TEXT;
