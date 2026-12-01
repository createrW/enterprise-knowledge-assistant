"""Generate English demo knowledge-base documents and manifest (demo/docs-en/).

Translated counterpart of demo/make-docs.py. Every document preserves the exact
unique marker (e.g. RD-7731 on page 2, RD-7733 on page 3, FIN-4402 on page 2)
and keeps each PDF page within 650-980 characters (with adjacent page pairs >= 1200
characters) so each page becomes a single clean chunk without cross-page merging.

Run inside devbox:
  env/bin/dx /opt/ckb-py/bin/python demo/make-docs-en.py
Output is deterministic (reportlab invariant mode).
"""

import json
import os
import sys

from reportlab import rl_config
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

rl_config.invariant = 1

OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "docs-en")

DOCUMENTS = [
    {
        "id": "rd-oncall-en",
        "department": "rd",
        "file": "rd-oncall-handbook-en.pdf",
        "title": "R&D On-Call Handbook.pdf",
        "seed": True,
        "pages": [
            (
                "Chapter 1: On-Call Scope and Responsibilities",
                [
                    "This handbook governs all backend, frontend, mobile, and platform engineers in the R&D Department, plus QA "
                    "engineers seconded during an active rotation. Shifts run from Monday 10:00 AM to the next Monday 10:00 AM; "
                    "any swap requires submission two business days ahead and approval from both squad leads.",
                    "The on-call engineer triages production alerts, handles urgent escalations, coordinates release rollbacks, "
                    "and pages service owners. Acknowledge after-hours alerts within 15 minutes and post an initial assessment "
                    "within 30 minutes; escalate per Chapter 3 rather than debugging alone.",
                    "Log every alert source, blast radius, mitigation step, and follow-up item in the incident tracker within two "
                    "hours of closure. Emergency release pauses, rate-limit overrides, or flag toggles must revert within 12 hours, "
                    "and any production data repair requires dual engineer sign-off.",
                ],
            ),
            (
                "Chapter 2: Shift Handoff Protocol",
                [
                    "A mandatory handoff meeting runs every Monday at 10:00 AM with outgoing and incoming engineers. Both review "
                    "open alerts, active rollouts, temporary rate-limit or flag overrides, and urgent tickets, signing each item "
                    "in the handoff log.",
                    "After review, the incoming engineer posts weekly handoff passphrase RD-7731 in the R&D on-call channel to "
                    "take formal ownership. Until that passphrase is posted, the outgoing engineer retains full on-call duty and "
                    "must continue responding to production pages.",
                    "Platform rotates the passphrase quarterly for internal R&D use only; never paste it into tickets, external "
                    "emails, or public docs. Report suspected leaks immediately and archive signed handoff logs for two years.",
                ],
            ),
            (
                "Chapter 3: Incident Escalation Workflow",
                [
                    "Severity-1 incidents (core user journey down or data corruption) require phone escalation to the Duty "
                    "Manager within 5 minutes and an immediate incident bridge. Severity-2 issues (partial degradation) escalate "
                    "after 30 minutes; Severity-3 issues are handled by the on-call engineer in the daily digest.",
                    "When calling the R&D emergency hotline, state escalation code RD-7733 so the Duty Manager can locate this "
                    "runbook immediately and assign an Incident Commander (IC) within 10 minutes.",
                    "The IC owns status updates, task assignment, timeline logging, and rollback approval. Capacity, failover, or "
                    "route changes require IC approval; blameless postmortems with due dates are required within 48 hours.",
                ],
            ),
        ],
        "markers": {"RD-7731": 2, "RD-7733": 3},
    },
    {
        "id": "rd-api-v1-en",
        "department": "rd",
        "file": "rd-api-spec-v1-en.txt",
        "title": "API Specification.txt",
        "seed": True,
        "text": (
            "R&D HTTP API Specification (Version 1)\n\n"
            "1. All external endpoints must use HTTPS, start with /api/v1, and name resources with plural nouns.\n"
            "2. Request and response payloads use JSON with camelCase field names; timestamps use ISO 8601 with timezone offsets.\n"
            "3. Error responses return code and message fields mapped consistently to standard HTTP status codes.\n"
            "4. Pagination uses page and pageSize query parameters (default 20 items per page, maximum 100).\n"
            "5. Specification reference RDV1-1001; effective upon publication. Legacy endpoints must migrate within two sprints.\n"
        ),
        "markers": {"RDV1-1001": None},
    },
    {
        "id": "rd-api-v2-en",
        "department": "rd",
        "file": "rd-api-spec-v2-en.txt",
        "title": "API Specification.txt",
        "seed": False,
        "text": (
            "R&D HTTP API Specification (Version 2)\n\n"
            "1. All external endpoints must use HTTPS, start with /api/v2, and name resources with plural nouns.\n"
            "2. Request and response payloads use JSON with camelCase field names; timestamps use UTC epoch milliseconds.\n"
            "3. Error responses return code, message, and traceId fields for distributed request correlation.\n"
            "4. Pagination switches to cursor-based cursor and limit parameters (maximum limit 50).\n"
            "5. Specification reference RDV2-2002, superseding Version 1 immediately upon publication.\n"
        ),
        "markers": {"RDV2-2002": None},
    },
    {
        "id": "fin-reimburse-en",
        "department": "finance",
        "file": "fin-reimbursement-policy-en.pdf",
        "title": "Finance Reimbursement Policy.pdf",
        "seed": True,
        "pages": [
            (
                "Chapter 1: General Provisions",
                [
                    "This policy governs business expense reimbursement for all full-time employees, probationary staff, and "
                    "authorized contractors. Submit claims within 30 calendar days of the expense (by January 15 for year-end "
                    "items); late claims require written department-head justification and Finance review.",
                    "Attach valid tax invoices or official electronic receipts matching the company's legal name and tax ID. "
                    "Claims under CNY 5,000 require department-head approval; CNY 5,000-20,000 add Finance Manager sign-off; "
                    "above CNY 20,000 also require VP approval. Self-approval is prohibited and escalates automatically.",
                    "Hospitality claims must list guest organizations and headcount (pre-approval above CNY 300/person). Finance "
                    "audits at least 10% of claims quarterly; fraudulent submissions trigger clawback and disciplinary action.",
                ],
            ),
            (
                "Chapter 2: Business Travel Standards",
                [
                    "Submit a travel request with purpose, itinerary, and estimated cost for department-head approval before "
                    "booking; emergency trips must be filed within two business days of departure.",
                    "A daily per diem of CNY 120 covers meals and local transit. Enter annual travel authorization code FIN-4402 "
                    "in the remarks field of every travel reimbursement form; claims missing this code are returned automatically.",
                    "Hotel caps are CNY 800/night in Tier-1 cities and CNY 500/night elsewhere. Default to second-class rail or "
                    "economy airfare. Reimburse airport transfers against receipts (note reasons for taxis after 22:00); payouts "
                    "run on the 5th and 20th once the post-trip report is attached within five business days.",
                ],
            ),
        ],
        "markers": {"FIN-4402": 2},
    },
    {
        "id": "fin-budget-en",
        "department": "finance",
        "file": "fin-budget-guide-en.txt",
        "title": "Budget Planning Guide.txt",
        "seed": True,
        "text": (
            "Finance Annual Budget Planning Guide\n\n"
            "1. Every department must submit next year's draft budget across headcount, procurement, travel, and projects by October 31.\n"
            "2. Budgets are broken down quarterly; cross-quarter reallocations exceeding 15% require formal re-approval.\n"
            "3. Capital expenditures above CNY 500,000 per item must include a feasibility study and payback period calculation.\n"
            "4. Internal budget verification token FIN-5503 is restricted to budget-system validation and must not be shared externally.\n"
        ),
        "markers": {"FIN-5503": None},
    },
]

MIN_PAGE_CHARS = 600
MAX_PAGE_CHARS = 980
MIN_PAIR_CHARS = 1200


def build_pdf(doc, path):
    title_style = ParagraphStyle(
        "title", fontName="Helvetica-Bold", fontSize=15, leading=22, spaceAfter=6 * mm
    )
    body_style = ParagraphStyle(
        "body", fontName="Helvetica", fontSize=10.5, leading=16, spaceAfter=4 * mm
    )
    story = []
    for index, (heading, paragraphs) in enumerate(doc["pages"]):
        if index > 0:
            story.append(PageBreak())
        story.append(Paragraph(heading, title_style))
        story.append(Spacer(1, 2 * mm))
        for para in paragraphs:
            story.append(Paragraph(para, body_style))
    template = SimpleDocTemplate(
        path,
        pagesize=A4,
        leftMargin=20 * mm,
        rightMargin=20 * mm,
        topMargin=20 * mm,
        bottomMargin=20 * mm,
        title=doc["title"],
        author="ckb demo",
    )
    template.build(story)


def check_markers(doc):
    if "pages" in doc:
        lengths = [len(heading + " " + " ".join(paragraphs)) for heading, paragraphs in doc["pages"]]
        for idx, ln in enumerate(lengths):
            if ln < MIN_PAGE_CHARS or ln > MAX_PAGE_CHARS:
                sys.exit(
                    f"{doc['id']}: page {idx + 1} has {ln} chars (expected {MIN_PAGE_CHARS}..{MAX_PAGE_CHARS} for 1-page-per-chunk)"
                )
        for i in range(len(lengths) - 1):
            if lengths[i] + lengths[i + 1] < MIN_PAIR_CHARS:
                sys.exit(f"{doc['id']}: pages {i + 1}+{i + 2} sum to {lengths[i] + lengths[i + 1]} < {MIN_PAIR_CHARS}")
        for marker, page in doc["markers"].items():
            hits = [i + 1 for i, (h, ps) in enumerate(doc["pages"]) if marker in h + " ".join(ps)]
            if hits != [page]:
                sys.exit(f"{doc['id']}: marker {marker} expected on page {page}, got {hits}")
    else:
        for marker in doc["markers"]:
            if doc["text"].count(marker) != 1:
                sys.exit(f"{doc['id']}: marker {marker} must appear once")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    manifest = []
    for doc in DOCUMENTS:
        check_markers(doc)
        path = os.path.join(OUT_DIR, doc["file"])
        if "pages" in doc:
            build_pdf(doc, path)
            kind = "pdf"
        else:
            with open(path, "w", encoding="utf-8") as f:
                f.write(doc["text"])
            kind = "txt"
        manifest.append(
            {
                "id": doc["id"],
                "department": doc["department"],
                "file": doc["file"],
                "title": doc["title"],
                "kind": kind,
                "seed": doc["seed"],
                "pages": len(doc["pages"]) if kind == "pdf" else None,
                "markers": doc["markers"],
            }
        )
        print(f"Generated demo/docs-en/{doc['file']}")
    with open(os.path.join(OUT_DIR, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump({"documents": manifest}, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print("Generated demo/docs-en/manifest.json")


if __name__ == "__main__":
    main()
