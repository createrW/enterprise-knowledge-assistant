"""生成评测语料 v1（docs/、manifest.json）与问题集（questions.json），写出前完成全部校验。

运行（需要 reportlab 与文泉驿微米黑字体，镜像 ckb/devbox:node24 已具备；以独立的一次性容器运行，不涉及共享栈）：
  docker run --rm --user "$(id -u):$(id -g)" -v "$PWD:/w" -w /w --entrypoint /opt/ckb-py/bin/python \
    ckb/devbox:node24 eval/datasets/v1/generate.py
输出是确定性的：文本文件与 JSON 字节级一致；PDF 使用 reportlab invariant 模式固定时间戳与文档 ID。
"""

import hashlib
import json
import os
import re
import sys

from reportlab import rl_config
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from corpus import DEPARTMENTS, DOCUMENTS  # noqa: E402
import question_set  # noqa: E402

rl_config.invariant = 1

VERSION = "v1"
# 固定的数据集日期（不是运行时间戳），保证重复生成字节一致；修改语料时同步更新。
DATASET_DATE = "2026-11-29"
FONT_PATH = "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc"
DOCS_DIR = os.path.join(HERE, "docs")
# 与 services/mock-llm/chat.mjs 的回显正则一致；ASCII 模式让 \b 的语义与 JavaScript 相同
MARKER_PATTERN = r"\b[A-Z][A-Z0-9]{1,7}-\d{3,6}\b"
MARKER_RE = re.compile(MARKER_PATTERN, re.ASCII)
RESERVED_PREFIXES = ("RD-", "FIN-", "RDV")
# 上游默认 chunk 为 1000 字：相邻两页合计不少于 1100 字时每页单独成 chunk，不会出现跨页 chunk
MIN_PAIR_CHARS = 1100
MINIMUMS = {"docs_per_dept": 8, "pdf_multi_page_per_dept": 2, "retrieval_per_dept": 12, "answer_per_dept": 6,
            "refusal": 4, "cross_dept": 4, "tool_selection": 4}


def fail(message):
    sys.exit(f"校验失败：{message}")


def doc_text(doc):
    if "pages" in doc:
        return "\n\n".join(h + "\n" + "".join(ps) for h, ps in doc["pages"])
    return doc["text"]


def is_replaced(doc):
    return any(d.get("replaces") == doc["id"] for d in DOCUMENTS)


def check_document(doc):
    prefix = DEPARTMENTS[doc["department"]]["marker_prefix"]
    found = MARKER_RE.findall(doc_text(doc))
    if sorted(found) != sorted(doc["markers"]):
        fail(f"{doc['id']}: 正文中的暗号 {found} 与声明 {list(doc['markers'])} 不一致（每个暗号恰好一次）")
    for marker in doc["markers"]:
        if not marker.startswith(prefix) or marker.startswith(RESERVED_PREFIXES):
            fail(f"{doc['id']}: 暗号 {marker} 必须以 {prefix} 开头且不使用保留前缀")
    if "pages" not in doc:
        return
    lengths = [len(h + "".join(ps)) for h, ps in doc["pages"]]
    for i in range(len(lengths) - 1):
        if lengths[i] + lengths[i + 1] < MIN_PAIR_CHARS:
            fail(f"{doc['id']}: 第 {i + 1}、{i + 2} 页合计 {lengths[i] + lengths[i + 1]} 字，少于 {MIN_PAIR_CHARS}")
    for marker, page in doc["markers"].items():
        hits = [i + 1 for i, (h, ps) in enumerate(doc["pages"]) if marker in h + "".join(ps)]
        if hits != [page]:
            fail(f"{doc['id']}: 暗号 {marker} 应只出现在第 {page} 页，实际 {hits}")


def check_corpus():
    """校验语料，返回 ({文档 id: 文档}, {暗号: 文档 id})。"""
    by_id, marker_index, initial_titles = {}, {}, set()
    for doc in DOCUMENTS:
        if doc["id"] in by_id:
            fail(f"文档 id 重复：{doc['id']}")
        by_id[doc["id"]] = doc
        check_document(doc)
        for marker in doc["markers"]:
            if marker in marker_index:
                fail(f"暗号 {marker} 在 {marker_index[marker]} 与 {doc['id']} 中重复")
            marker_index[marker] = doc["id"]
        if doc["upload"] == "initial":
            if doc["title"] in initial_titles:
                fail(f"初始上传的文档标题重复：{doc['title']}")
            initial_titles.add(doc["title"])
    for doc in DOCUMENTS:
        if doc["upload"] == "replace":
            old = by_id.get(doc.get("replaces"))
            if not old or old["title"] != doc["title"] or old["department"] != doc["department"]:
                fail(f"{doc['id']}: replaces 必须指向同部门、同标题的旧版本")
    for dept in DEPARTMENTS:
        active = [d for d in DOCUMENTS if d["department"] == dept and not is_replaced(d)]
        pdfs = [d for d in active if len(d.get("pages", [])) >= 2]
        versioned = [d for d in DOCUMENTS if d["department"] == dept and d["upload"] == "replace"]
        if len(active) < MINIMUMS["docs_per_dept"] or len(pdfs) < MINIMUMS["pdf_multi_page_per_dept"] or not versioned:
            fail(f"{dept}: 有效文档 {len(active)}、多页 PDF {len(pdfs)}、多版本文档 {len(versioned)} 未达到 v1 规模下限")
    return by_id, marker_index


def build_pdf(doc, path):
    pdfmetrics.registerFont(TTFont("WQY", FONT_PATH, subfontIndex=0))
    title_style = ParagraphStyle("title", fontName="WQY", fontSize=16, leading=24, spaceAfter=8 * mm)
    body_style = ParagraphStyle("body", fontName="WQY", fontSize=11, leading=18, wordWrap="CJK", spaceAfter=4 * mm)
    story = []
    for index, (heading, paragraphs) in enumerate(doc["pages"]):
        if index > 0:
            story.append(PageBreak())
        story.append(Paragraph(heading, title_style))
        story.append(Spacer(1, 2 * mm))
        story.extend(Paragraph(p, body_style) for p in paragraphs)
    SimpleDocTemplate(path, pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm, topMargin=20 * mm,
                      bottomMargin=20 * mm, title=doc["title"], author="ckb eval v1 (synthetic)").build(story)


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def write_json(name, payload):
    with open(os.path.join(HERE, name), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"已生成 eval/datasets/{VERSION}/{name}")


def manifest_entry(doc, file_sha):
    return {
        "id": doc["id"],
        "department": doc["department"],
        "file": doc["file"],
        "title": doc["title"],
        "kind": "pdf" if "pages" in doc else "txt",
        "pages": len(doc["pages"]) if "pages" in doc else None,
        "markers": doc["markers"],
        "upload": doc["upload"],
        "replaces": doc.get("replaces"),
        "version_label": doc.get("version_label"),
        "prompt_injection_sample": bool(doc.get("prompt_injection_sample")),
        "text_sha256": sha256_bytes(doc["_text"].encode("utf-8")),
        "file_sha256": file_sha,
    }


def main():
    by_id, marker_index = check_corpus()
    for doc in DOCUMENTS:
        doc["_text"] = doc_text(doc)
    items = question_set.expand(DEPARTMENTS, by_id, marker_index)
    counts = question_set.validate(items, MARKER_RE, MINIMUMS, by_id)

    os.makedirs(DOCS_DIR, exist_ok=True)
    entries = []
    for doc in DOCUMENTS:
        path = os.path.join(DOCS_DIR, doc["file"])
        if "pages" in doc:
            build_pdf(doc, path)
        else:
            with open(path, "w", encoding="utf-8") as f:
                f.write(doc["text"])
        with open(path, "rb") as f:
            entries.append(manifest_entry(doc, sha256_bytes(f.read())))
        print(f"已生成 eval/datasets/{VERSION}/docs/{doc['file']}")
    # 语料内容哈希只取文本内容，不受 PDF 编码细节影响；问题集引用它来绑定语料版本
    content_sha = sha256_bytes("\n".join(f"{e['id']}:{e['text_sha256']}" for e in entries).encode("utf-8"))
    write_json("manifest.json", {
        "version": VERSION,
        "dataset_date": DATASET_DATE,
        "synthetic": True,
        "marker_pattern": MARKER_PATTERN,
        "departments": DEPARTMENTS,
        "content_sha256": content_sha,
        "documents": entries,
    })
    write_json("questions.json", {
        "version": VERSION,
        "dataset_date": DATASET_DATE,
        "corpus_content_sha256": content_sha,
        "questions_sha256": sha256_bytes(json.dumps(items, ensure_ascii=False, sort_keys=True).encode("utf-8")),
        "counts": counts,
        "questions": items,
    })


if __name__ == "__main__":
    main()
