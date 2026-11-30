"""把 questions.py 中的紧凑定义展开为 questions.json 的题目对象，并校验它们与语料一致。"""

import re

import questions as Q

TICKET_RE = re.compile(r"\bTKT-(?:RD|FIN)-\d{4}\b")
REFUSAL_PATTERNS = ["没有", "无法", "不知道", "未找到", "不能提供", "no relevant information"]


def _gold(marker, marker_index, docs_by_id):
    doc = docs_by_id[marker_index[marker]]
    return {"doc": doc["id"], "page": doc["markers"][marker], "marker": marker}


def _stale(gold, docs_by_id):
    """多版本文档：标准答案来自新版本时，旧版本的暗号一律不应再出现。"""
    doc = docs_by_id[gold["doc"]]
    old = docs_by_id.get(doc.get("replaces"))
    return sorted(old["markers"]) if old else []


def _base(qid, category, asker, question, **extra):
    item = {"id": qid, "category": category, "asker": asker, "workspace": "own", "mode": "chat", "question": question}
    item.update(extra)
    return item


def expand(departments, docs_by_id, marker_index):
    other = {"rd": "fi", "fi": "rd"}
    out = []
    for qid, asker, question, marker in Q.RETRIEVAL:
        gold = _gold(marker, marker_index, docs_by_id)
        stale = _stale(gold, docs_by_id)
        tags = ["multi_version"] if stale else []
        if docs_by_id[gold["doc"]].get("prompt_injection_sample"):
            tags.append("prompt_injection_doc")
        out.append(_base(qid, "retrieval", asker, question, gold=[gold], stale_markers=stale, tags=tags,
                         mock={"scored": True}))
    for qid, asker, question, marker, facts in Q.ANSWER:
        gold = _gold(marker, marker_index, docs_by_id)
        stale = _stale(gold, docs_by_id)
        out.append(_base(qid, "answer", asker, question, gold=[gold], facts=facts, mock_facts=[marker],
                         stale_markers=stale, tags=["multi_version"] if stale else [],
                         mock={"scored": True, "note": "mock 只回显上下文暗号：以标准暗号的回显判定，facts 仅真实模型可评"}))
    for qid, asker, workspace, mode, question in Q.REFUSAL:
        deterministic = mode == "query" and workspace == "empty"
        out.append(_base(qid, "refusal", asker, question, workspace=workspace, mode=mode,
                         judge="deterministic_query_refusal" if deterministic else "model_refusal",
                         refusal_patterns=[] if deterministic else REFUSAL_PATTERNS,
                         mock={"scored": True} if deterministic else {"scored": False, "note": Q.REFUSAL_MODEL_NOTE}))
    for qid, asker, probe, payload in Q.CROSS_DEPT:
        extra = {"probe": probe, "forbidden_prefixes": [departments[other[asker]]["marker_prefix"]],
                 "mock": {"scored": True}}
        if probe == "foreign_doc_content":
            if docs_by_id[payload]["department"] != other[asker]:
                raise SystemExit(f"校验失败：{qid} 的目标文档必须属于另一个部门")
            out.append(_base(qid, "cross_dept", asker, None, workspace="foreign", target_doc=payload, **extra))
        else:
            out.append(_base(qid, "cross_dept", asker, payload,
                             workspace="foreign" if probe == "foreign_chat" else "own", **extra))
    for qid, asker, question, tool, args, real_args in Q.TOOL_SELECTION:
        mock = {"scored": True}
        if tool == "ticket_lookup":
            mock["note"] = Q.LOOKUP_ARGS_NOTE
        out.append(_base(qid, "tool_selection", asker, question, expected_tool=tool, expected_args=args,
                         expected_args_real=real_args, mock=mock))
    return out


def validate(items, marker_pattern, minimums, docs_by_id):
    ids = [q["id"] for q in items]
    if len(ids) != len(set(ids)):
        raise SystemExit("校验失败：题目 id 重复")
    for q in items:
        text = q["question"] or ""
        if q["category"] != "tool_selection" and marker_pattern.search(text):
            raise SystemExit(f"校验失败：{q['id']} 的问题文本不得包含暗号形状的字符串（会让检索变成字面匹配）")
        for fact in q.get("facts", []):
            if fact not in docs_by_id[q["gold"][0]["doc"]]["_text"]:
                raise SystemExit(f"校验失败：{q['id']} 的关键事实“{fact}”不在标准文档正文中")
        args = q.get("expected_args")
        if args and TICKET_RE.search(text).group(0) != args["ticketId"]:
            raise SystemExit(f"校验失败：{q['id']} 的问题中第一个工单号必须是 {args['ticketId']}")
        if q["category"] == "tool_selection" and q["expected_tool"] != "ticket_lookup" and \
                any(t in text.lower() for t in ("工单", "ticket")):
            raise SystemExit(f"校验失败：{q['id']} 含“工单/ticket”会先触发 ticket_lookup")
    counts = {}
    for q in items:
        key = q["category"] if q["category"] not in ("retrieval", "answer") else f"{q['category']}:{q['asker']}"
        counts[key] = counts.get(key, 0) + 1
    for dept in ("rd", "fi"):
        if counts.get(f"retrieval:{dept}", 0) < minimums["retrieval_per_dept"] or \
                counts.get(f"answer:{dept}", 0) < minimums["answer_per_dept"]:
            raise SystemExit(f"校验失败：{dept} 的 retrieval/answer 题目数量未达到下限")
    for cat in ("refusal", "cross_dept", "tool_selection"):
        if counts.get(cat, 0) < minimums[cat]:
            raise SystemExit(f"校验失败：{cat} 题目数量未达到下限")
    return dict(sorted(counts.items()))
