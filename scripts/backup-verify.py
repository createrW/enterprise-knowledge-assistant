#!/usr/bin/env python3
"""恢复后的校验（U12，KTD16）。在 devbox 镜像的一次性容器中运行，数据库只读挂载。

输入：
  --db        恢复后的数据库文件
  --manifest  备份清单（manifest.json）
  --facts     应用侧事实（scripts/backup-app-facts.cjs 的 CKB_FACTS JSON），"-" 表示从标准输入读取
  --keys-match true|false  当前密钥指纹是否与清单一致（不一致时须已显式接受“凭证将无法解密”）

检查：
  1. PRAGMA integrity_check 为 ok
  2. 关键表的行数与备份时一致（清单记录了备份时的行数）
  3. 每个活动文档都有向量：document_vectors 中该 docId 的记录数大于 0，
     且等于 LanceDB 中所属工作区那张表里该 docId 的行数
  4. 工具凭证：总数与备份时一致；密钥一致时全部能解密，不一致时报告无法解密的数量（不算失败）
  5. 就绪检查为 200

输出一行 JSON 报告（不含任何正文或凭证）；全部通过退出 0，否则退出 1。
"""
import argparse
import json
import os
import shutil
import sqlite3
import sys
import tempfile

CHECKED_TABLES = [
    "workspaces",
    "workspace_documents",
    "document_vectors",
    "workspace_chats",
    "tool_call_logs",
    "user_mcp_credentials",
    "users",
    "api_keys",
]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--db", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--facts", required=True)
    parser.add_argument("--keys-match", required=True, choices=["true", "false"])
    args = parser.parse_args()

    manifest = json.load(open(args.manifest, encoding="utf-8"))
    facts = json.load(sys.stdin if args.facts == "-" else open(args.facts, encoding="utf-8"))
    keys_match = args.keys_match == "true"
    report = {"checks": {}, "problems": []}

    def fail(name, message):
        report["checks"][name] = False
        report["problems"].append(f"{name}: {message}")

    tmpdb_dir = tempfile.TemporaryDirectory()
    db = None
    try:
        db_dir = os.path.dirname(os.path.abspath(args.db))
        db_base = os.path.basename(args.db)
        for suffix in ("", "-wal", "-shm"):
            src = os.path.join(db_dir, f"{db_base}{suffix}")
            if os.path.exists(src):
                shutil.copy2(src, os.path.join(tmpdb_dir.name, f"{db_base}{suffix}"))
        db = sqlite3.connect(os.path.join(tmpdb_dir.name, db_base))

        integrity = db.execute("PRAGMA integrity_check").fetchone()[0]
        report["checks"]["integrity"] = integrity == "ok"
        if integrity != "ok":
            report["problems"].append(f"integrity: {integrity}")

        counts = {}
        for table in CHECKED_TABLES:
            try:
                counts[table] = db.execute(f'SELECT count(*) FROM "{table}"').fetchone()[0]
            except sqlite3.Error:
                counts[table] = None
        report["table_counts"] = counts
        expected_counts = manifest.get("table_counts", {})
        differing = {
            table: {"backup": expected_counts.get(table), "restored": counts.get(table)}
            for table in CHECKED_TABLES
            if expected_counts.get(table) != counts.get(table)
        }
        if differing:
            fail("table_counts", json.dumps(differing, ensure_ascii=False))
        else:
            report["checks"]["table_counts"] = True

        rows = db.execute(
            """
            SELECT w.slug, wd.docId,
                   (SELECT count(*) FROM document_vectors dv WHERE dv.docId = wd.docId)
            FROM workspace_documents wd JOIN workspaces w ON w.id = wd.workspaceId
            """
        ).fetchall()
    finally:
        if db is not None:
            db.close()
        tmpdb_dir.cleanup()
    lancedb = facts.get("lancedb", {})
    missing = []
    for slug, doc_id, vector_records in rows:
        lance_rows = lancedb.get(slug, {}).get(doc_id, 0)
        if vector_records == 0 or vector_records != lance_rows:
            missing.append({"workspace": slug, "docId": doc_id, "document_vectors": vector_records, "lancedb_rows": lance_rows})
    report["documents"] = {"active": len(rows), "inconsistent": len(missing)}
    if missing:
        fail("documents_have_vectors", json.dumps(missing[:10], ensure_ascii=False))
    else:
        report["checks"]["documents_have_vectors"] = True

    credentials = facts.get("credentials", {})
    report["credentials"] = credentials
    if credentials.get("total") != counts.get("user_mcp_credentials"):
        fail("credentials", "应用读到的凭证数量与数据库不一致")
    elif keys_match and credentials.get("undecryptable", 0) != 0:
        fail("credentials", f"密钥指纹一致，但有 {credentials.get('undecryptable')} 条凭证无法解密")
    else:
        report["checks"]["credentials"] = True
        if not keys_match:
            report["credentials_note"] = "密钥与备份时不同（已显式接受）：这些凭证需要员工重新填写"

    ready = facts.get("ready", {})
    if ready.get("status") != 200:
        fail("ready", f"就绪检查返回 {ready.get('status')}：{json.dumps(ready.get('checks'), ensure_ascii=False)}")
    else:
        report["checks"]["ready"] = True

    report["ok"] = all(report["checks"].values()) and not report["problems"]
    print(json.dumps(report, ensure_ascii=False))
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
