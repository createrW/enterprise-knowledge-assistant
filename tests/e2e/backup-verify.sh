#!/usr/bin/env bash
# 恢复后的校验脚本 scripts/backup-verify.py（U12，KTD16）：在临时 SQLite 库上构造各种输入，确认每一项检查都能发现问题。
# 不需要应用栈；在 devbox 中运行。
#   一切正常 → 通过；某个活动文档在 LanceDB 中没有行 → 失败；关键表行数与备份时不同 → 失败；
#   密钥一致却有凭证无法解密 → 失败；就绪检查不是 200 → 失败；密钥不一致（已接受）时凭证无法解密 → 通过并说明。
# 用法：tests/e2e/backup-verify.sh
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$REPO_DIR"
if [ "${CKB_IN_DEVBOX:-0}" != 1 ]; then
  exec "$REPO_DIR/env/bin/dx" env CKB_IN_DEVBOX=1 bash /workspace/tests/e2e/backup-verify.sh </dev/null
fi

SERVER=/workspace/upstream/anything-llm/server
VERIFY=/workspace/scripts/backup-verify.py
WORK="$(mktemp -d)"
trap 'rm -rf "${WORK:?}"' EXIT
failures=0
check() {
  local label="$1"
  shift
  if "$@"; then
    echo "  ✔ $label"
  else
    echo "  ✖ $label"
    failures=$((failures + 1))
  fi
}

echo "准备：按当前迁移建库，写入一个工作区、一份文档与它的两条向量记录"
mkdir -p "$WORK/prisma"
cp -r "$SERVER/prisma/migrations" "$WORK/prisma/"
sed "s#file:../storage/anythingllm.db#file:$WORK/test.db#" "$SERVER/prisma/schema.prisma" >"$WORK/prisma/schema.prisma"
(cd "$SERVER" && npx prisma migrate deploy --schema "$WORK/prisma/schema.prisma" >"$WORK/migrate.log" 2>&1)
sqlite3 "$WORK/test.db" <<'SQL'
INSERT INTO workspaces (id, name, slug) VALUES (1, '研发部', 'rd');
INSERT INTO workspace_documents (docId, filename, docpath, workspaceId) VALUES ('doc-1', 'a.txt', 'custom-documents/a.json', 1);
INSERT INTO document_vectors (docId, vectorId) VALUES ('doc-1', 'v-1'), ('doc-1', 'v-2');
SQL
python3 - "$WORK" <<'PY'
import json, sqlite3, sys
work = sys.argv[1]
db = sqlite3.connect(f"{work}/test.db")
tables = ["workspaces", "workspace_documents", "document_vectors", "workspace_chats", "tool_call_logs", "user_mcp_credentials", "users", "api_keys"]
counts = {t: db.execute(f'SELECT count(*) FROM "{t}"').fetchone()[0] for t in tables}
json.dump({"table_counts": counts}, open(f"{work}/manifest.json", "w"))
good = {"lancedb": {"rd": {"doc-1": 2}}, "credentials": {"total": 0, "decryptable": 0, "undecryptable": 0},
        "ready": {"status": 200, "checks": {"database": True}}}
json.dump(good, open(f"{work}/good.json", "w"))
missing = json.loads(json.dumps(good)); missing["lancedb"] = {"rd": {}}
json.dump(missing, open(f"{work}/missing-vectors.json", "w"))
not_ready = json.loads(json.dumps(good)); not_ready["ready"] = {"status": 503, "checks": {"database": False}}
json.dump(not_ready, open(f"{work}/not-ready.json", "w"))
PY

run() {
  local facts="$1" keys="$2"
  out="$(python3 "$VERIFY" --db "$WORK/test.db" --manifest "$WORK/manifest.json" --facts "$WORK/$facts" --keys-match "$keys")" && code=0 || code=$?
}

echo "1. 一切正常：通过"
run good.json true
check "退出码 0（实际 ${code}）" test "$code" = 0

echo "2. 活动文档在 LanceDB 中没有行：失败"
run missing-vectors.json true
check "退出码 1（实际 ${code}）" test "$code" = 1
check "指出 documents_have_vectors" grep -q '"documents_have_vectors": false' <<<"$out"

echo "3. 关键表行数与备份时不同：失败"
sqlite3 "$WORK/test.db" "INSERT INTO workspace_chats (workspaceId, prompt, response) VALUES (1, 'q', 'a');"
run good.json true
check "退出码 1（实际 ${code}）" test "$code" = 1
check "指出 table_counts 与差异的表" grep -q '"table_counts": false' <<<"$out"
check "差异中列出 workspace_chats" grep -q 'workspace_chats' <<<"$out"
sqlite3 "$WORK/test.db" "DELETE FROM workspace_chats;"

echo "4. 密钥一致却有凭证无法解密：失败；密钥不一致（已接受）：通过并说明"
sqlite3 "$WORK/test.db" "INSERT INTO users (id, username, password) VALUES (9, 'alice', 'x'); INSERT INTO user_mcp_credentials (userId, serverName, credential) VALUES (9, 'tickets', 'enc');"
python3 - "$WORK" <<'PY'
import json, sqlite3, sys
work = sys.argv[1]
db = sqlite3.connect(f"{work}/test.db")
m = json.load(open(f"{work}/manifest.json"))
for t in ("users", "user_mcp_credentials"):
    m["table_counts"][t] = db.execute(f'SELECT count(*) FROM "{t}"').fetchone()[0]
json.dump(m, open(f"{work}/manifest.json", "w"))
facts = json.load(open(f"{work}/good.json"))
facts["credentials"] = {"total": 1, "decryptable": 0, "undecryptable": 1}
json.dump(facts, open(f"{work}/undecryptable.json", "w"))
PY
run undecryptable.json true
check "密钥一致：退出码 1（实际 ${code}）" test "$code" = 1
check "密钥一致：指出 credentials" grep -q '"credentials": false' <<<"$out"
run undecryptable.json false
check "密钥不一致且已接受：退出码 0（实际 ${code}）" test "$code" = 0
check "密钥不一致且已接受：说明凭证需要重新填写" grep -q 'credentials_note' <<<"$out"

echo "5. 就绪检查不是 200：失败"
python3 - "$WORK" <<'PY'
import json, sys
work = sys.argv[1]
facts = json.load(open(f"{work}/not-ready.json"))
facts["credentials"] = {"total": 1, "decryptable": 1, "undecryptable": 0}
json.dump(facts, open(f"{work}/not-ready.json", "w"))
PY
run not-ready.json true
check "退出码 1（实际 ${code}）" test "$code" = 1
check "指出 ready" grep -q '"ready": false' <<<"$out"

if [ "$failures" -gt 0 ]; then
  echo "恢复校验脚本测试：${failures} 项失败" >&2
  exit 1
fi
echo "恢复校验脚本测试：全部通过"
