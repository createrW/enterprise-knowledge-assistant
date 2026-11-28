// 在应用容器内检查某个工作区在 LanceDB 中的残留与某个文档的向量缓存。
// 用法（主机侧）：docker exec -i -w /app/server ckb-anythingllm node - <工作区 slug> <标记文本> <docpath> < 本文件
// 输出一行 JSON，以及同样内容的 key=value 行（供主机侧脚本读取）：exists（表是否存在）、liveRows（当前行数）、
// versions（版本数）、markerInAnyVersion（任一版本中是否还能读出含标记的文本）、vectorCache（该文档的向量缓存是否存在）。
const path = require("path");
const lancedb = require("@lancedb/lancedb");

const [slug, marker, docpath] = process.argv.slice(-3);
(async () => {
  const storage = process.env.STORAGE_DIR || "/app/server/storage";
  const db = await lancedb.connect(path.resolve(storage, "lancedb"));
  const tables = await db.tableNames();
  const out = { exists: tables.includes(slug), liveRows: null, versions: null, markerInAnyVersion: false, vectorCache: null };
  if (out.exists) {
    const table = await db.openTable(slug);
    out.liveRows = await table.countRows();
    const versions = await table.listVersions();
    out.versions = versions.length;
    for (const { version } of versions) {
      await table.checkout(version);
      const rows = await table.query().select(["text"]).toArray();
      if (rows.some((row) => String(row.text || "").includes(marker))) out.markerInAnyVersion = true;
    }
    await table.checkoutLatest();
  }
  const digestPath = path.resolve(storage, "vector-cache");
  const { v5: uuidv5 } = require("uuid");
  out.vectorCache = require("fs").existsSync(path.resolve(digestPath, `${uuidv5(docpath, uuidv5.URL)}.json`));
  console.log(JSON.stringify(out));
  for (const [key, value] of Object.entries(out)) console.log(`${key}=${value}`);
})().catch((error) => {
  console.error(`检查失败：${error.message}`);
  process.exit(1);
});
