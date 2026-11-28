// 恢复后的应用侧事实（U12，KTD16）。在应用容器内运行：只有这里有 LanceDB、当前密钥与应用自己的解密逻辑。
// 用法（主机侧）：docker exec -i -w /app/server ckb-anythingllm node - < scripts/backup-app-facts.cjs
// 应用模块加载时会向标准输出打日志，结果放在最后一行：CKB_FACTS=<JSON>
//   lancedb：每张表按 docId 统计的行数（只数行，不读正文）
//   credentials：工具凭证总数，以及应用能取出、且符合凭证格式（只含可见 ASCII，没有空白与控制字符，KTD19）的数量；
//                不输出任何明文。旧格式（AES-256-CBC）用错误密钥解密偶尔会“成功”得到乱码，格式检查把它算作无法解密
//   ready：GET /api/ready 的状态码与各项检查（只有布尔值）
const lancedb = require("@lancedb/lancedb");
const path = require("path");

const VALID_CREDENTIAL = /^[\x21-\x7e]+$/;

async function lancedbRows() {
  const storage = process.env.STORAGE_DIR || "/app/server/storage";
  const db = await lancedb.connect(path.resolve(storage, "lancedb"));
  const result = {};
  for (const name of await db.tableNames()) {
    const table = await db.openTable(name);
    const schema = await table.schema();
    const hasDocId = schema.fields.some((field) => field.name === "docId");
    const counts = {};
    if (hasDocId) {
      const rows = await table.query().select(["docId"]).toArray();
      for (const row of rows) {
        const key = row.docId == null ? "(none)" : String(row.docId);
        counts[key] = (counts[key] || 0) + 1;
      }
    } else counts["(none)"] = await table.countRows();
    result[name] = counts;
  }
  return result;
}

async function credentials() {
  const prisma = require("./utils/prisma");
  const { UserMcpCredential } = require("./models/userMcpCredential");
  const rows = await prisma.user_mcp_credentials.findMany({
    select: { userId: true, serverName: true },
  });
  let decryptable = 0;
  for (const { userId, serverName } of rows) {
    const secret = await UserMcpCredential.secretFor(userId, serverName).catch(
      () => null
    );
    if (typeof secret === "string" && VALID_CREDENTIAL.test(secret))
      decryptable += 1;
  }
  return {
    total: rows.length,
    decryptable,
    undecryptable: rows.length - decryptable,
  };
}

async function readiness() {
  try {
    const res = await fetch("http://127.0.0.1:3001/api/ready", {
      signal: AbortSignal.timeout(10_000),
    });
    const body = await res.json().catch(() => null);
    return { status: res.status, checks: body?.checks || null };
  } catch (error) {
    return { status: 0, checks: null, error: error.message };
  }
}

(async () => {
  const facts = {
    lancedb: await lancedbRows(),
    credentials: await credentials(),
    ready: await readiness(),
  };
  process.stdout.write(`\nCKB_FACTS=${JSON.stringify(facts)}\n`);
  // 加载的应用模块可能留下定时器：输出完就退出
  process.exit(0);
})().catch((error) => {
  process.stderr.write(`应用侧事实收集失败：${error.message}\n`);
  process.exit(1);
});
