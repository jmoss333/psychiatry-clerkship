#!/usr/bin/env python3
"""library_batch_qa.py — one Message Batches pass over every shipped library page.

ADVISORY ONLY. This tool never edits a page, a registry, question_bank.json or reviewed.json.
It writes a review sheet, draft practice questions and Clinical Review Queue row drafts into an
output folder for faculty review, and nothing else.

What it checks, per shipped page (site_build/shipped_pages.json, the one list of what ships):
  * citations: missing, mismatched, unsupported by the stored verbatim span
    (evidence_annotations.json), missing or malformed DOI/PMID;
  * internal contradictions and possibly outdated statements on the page;
  * reading level (Flesch-Kincaid grade, computed here, no model) and outliers within audience;
  * 3-5 draft single-best-answer practice questions per teachable page (QUESTION_BANK_STANDARD.md);
  * then a second, small batch compares every page's key-claims ledger to find contradictions
    BETWEEN pages.
Every quote the model returns is checked against the page text; one that is not found verbatim
is kept out of the sheet and counted as unverifiable.

Spend is bounded before anything is sent: `submit` computes the worst case (every request using
its full max_tokens) and refuses to submit when that exceeds --max-usd. The API key should come
from a capped Console workspace as well, so the workspace limit is a second stop.

Commands (the first two make no network call and need no key):
  plan      enumerate pages, score reading level, build requests, print the cost estimate
  report    rebuild the outputs from saved raw results in --out (offline)
  submit    plan + ceiling check + create the page batch          (needs ANTHROPIC_API_KEY)
  wait      poll the batch named in --out/state.json until it ends  (needs key)
  collect   download page results, run the cross-page batch, write the outputs (needs key)
  run       submit + wait + collect                               (needs key)

Outputs in --out: plan.md, state.json, raw/*.jsonl, review_sheet.csv, contradictions.csv,
readability.csv, questions_draft.json, crq_rows.json, summary.md, cost.json.

The anthropic SDK is imported only by the commands that call the API, so `plan`, `report`
and the unit tests run on the standard library alone.
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import os
import re
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
SHIPPED = ROOT / "13_Faculty_Resources/_automation/site_build/shipped_pages.json"
ANNOTATIONS = ROOT / "evidence_annotations.json"
REGISTRY = ROOT / "evidence_registry.json"
QB_STANDARD = ROOT / "QUESTION_BANK_STANDARD.md"

MODEL = "claude-opus-5-5"
EFFORT = "high"
PAGE_MAX_TOKENS = 32000
CROSS_MAX_TOKENS = 64000
# Batch prices, USD per million tokens: half the standard Opus 5.5 rate ($4 in / $20 out).
# Cache writes use the 1-hour TTL (2x input); cache reads are 0.1x input.
PRICE = {"input": 2.00, "output": 10.00, "cache_write": 4.00, "cache_read": 0.10}
CHARS_PER_TOKEN = 3.0  # deliberately low, so the estimate overstates input
DEFAULT_MAX_USD = 60.0
POLL_SECONDS = 60
MIN_TOOL_WORDS = 150

FINDING_TYPES = [
    "missing_citation", "mismatched_citation", "unsupported_claim", "identifier_problem",
    "needs_source_check", "internal_contradiction", "possibly_outdated_or_unsafe",
    "unclear_or_misleading",
]
SEVERITIES = ["high", "medium", "low"]

# ---------------------------------------------------------------- schemas (structured outputs)

_FINDING = {
    "type": "object",
    "additionalProperties": False,
    "required": ["severity", "type", "quote", "detail", "suggested_fix"],
    "properties": {
        "severity": {"type": "string", "enum": SEVERITIES},
        "type": {"type": "string", "enum": FINDING_TYPES},
        "quote": {"type": "string"},
        "detail": {"type": "string"},
        "suggested_fix": {"type": "string"},
    },
}
_OPTION = {
    "type": "object",
    "additionalProperties": False,
    "required": ["key", "text", "correct", "trap"],
    "properties": {
        "key": {"type": "string", "enum": ["A", "B", "C", "D"]},
        "text": {"type": "string"},
        "correct": {"type": "boolean"},
        "trap": {"type": "string"},
    },
}
PAGE_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["page_summary", "findings", "key_claims", "questions", "notes_for_reviewer"],
    "properties": {
        "page_summary": {"type": "string"},
        "findings": {"type": "array", "items": _FINDING},
        "key_claims": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["topic", "claim", "quote"],
                "properties": {
                    "topic": {"type": "string"},
                    "claim": {"type": "string"},
                    "quote": {"type": "string"},
                },
            },
        },
        "questions": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["stem", "options", "why", "pearl", "source_quote", "difficulty"],
                "properties": {
                    "stem": {"type": "string"},
                    "options": {"type": "array", "items": _OPTION},
                    "why": {"type": "string"},
                    "pearl": {"type": "string"},
                    "source_quote": {"type": "string"},
                    "difficulty": {"type": "string", "enum": ["1", "2", "3"]},
                },
            },
        },
        "notes_for_reviewer": {"type": "string"},
    },
}
CROSS_SCHEMA = {
    "type": "object",
    "additionalProperties": False,
    "required": ["contradictions"],
    "properties": {
        "contradictions": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["severity", "topic", "page_a", "quote_a", "page_b", "quote_b",
                             "explanation", "likely_current"],
                "properties": {
                    "severity": {"type": "string", "enum": SEVERITIES},
                    "topic": {"type": "string"},
                    "page_a": {"type": "string"},
                    "quote_a": {"type": "string"},
                    "page_b": {"type": "string"},
                    "quote_b": {"type": "string"},
                    "explanation": {"type": "string"},
                    "likely_current": {"type": "string"},
                },
            },
        }
    },
}

# ---------------------------------------------------------------- pages


def load_pages(root: Path = ROOT, include_tools: bool = True) -> list[dict]:
    """Every shipped page once, read from the one derived listing (ADR-002)."""
    data = json.loads((root / SHIPPED.relative_to(ROOT)).read_text(encoding="utf-8"))
    seen, pages = set(), []
    for entry in data["pages"]:
        src = entry["source"]
        if src in seen:
            continue
        kind = entry.get("kind", "page")
        if kind == "tool" and not include_tools:
            continue
        path = root / src
        if not path.is_file():
            continue
        seen.add(src)
        raw = path.read_text(encoding="utf-8", errors="replace")
        text = html_to_text(raw) if src.endswith((".html", ".htm")) else raw
        if kind == "tool" and len(text.split()) < MIN_TOOL_WORDS:
            continue  # a script-rendered tool: its static HTML holds nothing to review
        pages.append({
            "slug": entry["slug"],
            "source": src,
            "title": entry.get("title", ""),
            "kind": kind,
            "sites": entry.get("sites", []),
            "text": text,
            "sha": hashlib.sha256(raw.encode("utf-8")).hexdigest()[:12],
        })
    pages.sort(key=lambda p: p["source"])
    return pages


def html_to_text(html: str) -> str:
    html = re.sub(r"(?is)<(script|style|template)[^>]*>.*?</\1>", " ", html)
    html = re.sub(r"(?s)<!--.*?-->", " ", html)
    html = re.sub(r"(?i)<br\s*/?>|</(p|div|li|h[1-6]|tr)>", "\n", html)
    html = re.sub(r"<[^>]+>", " ", html)
    for a, b in (("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&nbsp;", " "),
                 ("&#39;", "'"), ("&quot;", '"'), ("&mdash;", "—"), ("&ndash;", "–")):
        html = html.replace(a, b)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in html.splitlines()]
    return "\n".join(ln for ln in lines if ln)


# ---------------------------------------------------------------- evidence spans

DOI_RE = re.compile(r"\b(10\.\d{4,9}/[^\s\])>,;\"']+)", re.I)
PMID_RE = re.compile(r"\bPMID:?\s*(\d{6,9})\b", re.I)


def page_identifiers(text: str) -> tuple[set, set]:
    dois = {d.rstrip(".").lower() for d in DOI_RE.findall(text)}
    pmids = set(PMID_RE.findall(text))
    return dois, pmids


def load_evidence(root: Path = ROOT) -> dict:
    """Index stored verbatim spans by DOI and PMID."""
    index = {"doi": {}, "pmid": {}}
    try:
        ann = json.loads((root / ANNOTATIONS.relative_to(ROOT)).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return index
    for a in ann.get("annotations", []):
        v = a.get("verifiedAgainst") or {}
        rec = {
            "sourceId": a.get("sourceId", ""),
            "spanType": v.get("spanType", ""),
            "sourceSpan": v.get("sourceSpan", ""),
            "claims": [c.get("claimText", "") for c in a.get("claims", [])],
        }
        if v.get("doi"):
            index["doi"].setdefault(v["doi"].lower(), []).append(rec)
        if v.get("pmid"):
            index["pmid"].setdefault(str(v["pmid"]), []).append(rec)
    return index


def spans_for(page: dict, evidence: dict) -> list[dict]:
    dois, pmids = page_identifiers(page["text"])
    out, seen = [], set()
    for key, ids in (("doi", dois), ("pmid", pmids)):
        for ident in sorted(ids):
            for rec in evidence[key].get(ident, []):
                if rec["sourceId"] in seen:
                    continue
                seen.add(rec["sourceId"])
                out.append(dict(rec, identifier=f"{key}:{ident}"))
    return out


# ---------------------------------------------------------------- reading level (no model)


def _prose(text: str) -> str:
    text = re.sub(r"(?s)^---\n.*?\n---\n", "", text)                   # front matter
    text = re.sub(r"(?s)```.*?```", " ", text)                           # code
    text = re.sub(r"(?s)<!--.*?-->", " ", text)
    text = re.split(r"(?im)^#+\s*references\s*$", text)[0]               # reference list
    # A paragraph or list item ends a sentence even without a full stop, so
    # bullet lists and link lists don't read as one 1,000-word sentence.
    blocks, cur = [], []
    for ln in text.splitlines():
        s = ln.strip()
        skip = not s or s.startswith(("|", "#", ">")) or re.match(r"^[-*_]{3,}$", s)
        item = re.match(r"^\s*([-*+]|\d+\.)\s+", s) if not skip else None
        if (skip or item) and cur:
            blocks.append(" ".join(cur))
            cur = []
        if skip:
            continue
        cur.append(re.sub(r"^\s*([-*+]|\d+\.)\s+", "", s))
    if cur:
        blocks.append(" ".join(cur))
    prose = " ".join(b if re.search(r"[.!?][\"')\]]*$", b) else b + "." for b in blocks)
    prose = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", prose)               # links
    prose = re.sub(r"[*_`]", "", prose)
    return prose


def _syllables(word: str) -> int:
    w = re.sub(r"[^a-z]", "", word.lower())
    if not w:
        return 0
    if len(w) <= 3:
        return 1
    w = re.sub(r"(?:es|ed|e)$", "", w) or w
    return max(1, len(re.findall(r"[aeiouy]+", w)))


def readability(text: str) -> dict:
    prose = _prose(text)
    sentences = [s for s in re.split(r"(?<=[.!?])\s+", prose) if re.search(r"[A-Za-z]", s)]
    words = re.findall(r"[A-Za-z][A-Za-z'-]*", prose)
    if len(words) < 100 or not sentences:
        return {"words": len(words), "sentences": len(sentences), "fk_grade": None,
                "words_per_sentence": None}
    syl = sum(_syllables(w) for w in words)
    wps = len(words) / len(sentences)
    grade = 0.39 * wps + 11.8 * (syl / len(words)) - 15.59
    return {"words": len(words), "sentences": len(sentences), "fk_grade": round(grade, 1),
            "words_per_sentence": round(wps, 1)}


def audience(page: dict) -> str:
    return "ms3" if "ms3" in page["sites"] else "res"


def flag_reading_outliers(pages: list[dict]) -> None:
    """Tukey fences within each audience. A flag means 'look', not 'wrong'."""
    for group in ("ms3", "res"):
        grades = [p["read"]["fk_grade"] for p in pages
                  if audience(p) == group and p["read"]["fk_grade"] is not None]
        if len(grades) < 8:
            continue
        q1, _, q3 = statistics.quantiles(grades, n=4)
        lo, hi = q1 - 1.5 * (q3 - q1), q3 + 1.5 * (q3 - q1)
        med = statistics.median(grades)
        for p in pages:
            g = p["read"]["fk_grade"]
            if audience(p) != group or g is None:
                continue
            p["read"]["audience_median"] = round(med, 1)
            p["read"]["outlier"] = "high" if g > hi else ("low" if g < lo else "")


# ---------------------------------------------------------------- requests


def system_blocks() -> list[dict]:
    template = (HERE / "prompt_page.md").read_text(encoding="utf-8")
    standard = QB_STANDARD.read_text(encoding="utf-8")
    text = template.replace("{{QUESTION_BANK_STANDARD}}", standard)
    return [{"type": "text", "text": text, "cache_control": {"type": "ephemeral", "ttl": "1h"}}]


def page_user_content(page: dict, spans: list[dict]) -> str:
    meta = {k: page[k] for k in ("slug", "source", "title", "kind", "sites")}
    meta["reading_level"] = page["read"]
    parts = ["<page_metadata>", json.dumps(meta, indent=1), "</page_metadata>",
             "<page_text>", page["text"], "</page_text>"]
    if spans:
        parts += ["<stored_evidence_spans>", json.dumps(spans, indent=1),
                  "</stored_evidence_spans>"]
    else:
        parts.append("<stored_evidence_spans>none stored for this page's identifiers"
                     "</stored_evidence_spans>")
    if page["kind"] == "tool":
        parts.append("This is an interactive tool; its visible text was extracted from HTML. "
                     "Review it for findings only and return an empty questions list.")
    return "\n".join(parts)


def custom_id(page: dict) -> str:
    base = re.sub(r"[^A-Za-z0-9_-]", "_", page["slug"])[:48]
    return f"p_{base}_{hashlib.sha1(page['source'].encode()).hexdigest()[:8]}"


def build_page_requests(pages: list[dict], evidence: dict) -> list[dict]:
    system = system_blocks()
    reqs = []
    for p in pages:
        reqs.append({
            "custom_id": custom_id(p),
            "params": {
                "model": MODEL,
                "max_tokens": PAGE_MAX_TOKENS,
                "thinking": {"type": "adaptive"},
                "output_config": {"effort": EFFORT,
                                  "format": {"type": "json_schema", "schema": PAGE_SCHEMA}},
                "system": system,
                "messages": [{"role": "user", "content": page_user_content(p, spans_for(p, evidence))}],
            },
        })
    return reqs


def build_cross_request(ledger: list[dict]) -> dict:
    by_topic = {}
    for row in ledger:
        by_topic.setdefault(row["topic"].strip().lower(), []).append(row)
    lines = []
    for topic in sorted(by_topic):
        lines.append(f"## {topic}")
        for r in by_topic[topic]:
            lines.append(f"- [{r['slug']}] {r['claim']} | quote: \"{r['quote']}\"")
    return {
        "custom_id": "cross_pages",
        "params": {
            "model": MODEL,
            "max_tokens": CROSS_MAX_TOKENS,
            "thinking": {"type": "adaptive"},
            "output_config": {"effort": EFFORT,
                              "format": {"type": "json_schema", "schema": CROSS_SCHEMA}},
            "system": (HERE / "prompt_cross.md").read_text(encoding="utf-8"),
            "messages": [{"role": "user", "content": "<claims_ledger>\n" + "\n".join(lines)
                          + "\n</claims_ledger>"}],
        },
    }


def _chars(req: dict) -> int:
    p = req["params"]
    sys_text = p["system"] if isinstance(p["system"], str) else "".join(b["text"] for b in p["system"])
    return len(sys_text) + sum(len(m["content"]) for m in p["messages"])


def estimate(reqs: list[dict], cross_reserve: bool = True) -> dict:
    """Worst case assumes no cache hits and every request spending its whole max_tokens."""
    in_tok = sum(_chars(r) for r in reqs) / CHARS_PER_TOKEN
    out_cap = sum(r["params"]["max_tokens"] for r in reqs)
    sys_tok = (len(system_blocks()[0]["text"]) / CHARS_PER_TOKEN) if reqs else 0
    # Expected: system prompt cached after the first request; ~9k output tokens a page
    # (thinking included). An estimate, printed beside the hard worst case.
    page_body = in_tok - sys_tok * len(reqs)
    expected_in = page_body * PRICE["input"] + sys_tok * PRICE["cache_write"] \
        + sys_tok * max(0, len(reqs) - 1) * PRICE["cache_read"]
    expected = (expected_in + len(reqs) * 9000 * PRICE["output"]) / 1e6
    worst = (in_tok * PRICE["cache_write"] + out_cap * PRICE["output"]) / 1e6
    if cross_reserve:  # ledger <= 25 claims x ~60 tokens a page, one request
        cross_in = len(reqs) * 25 * 60 + 2000
        worst += (cross_in * PRICE["input"] + CROSS_MAX_TOKENS * PRICE["output"]) / 1e6
        expected += (cross_in * PRICE["input"] + 20000 * PRICE["output"]) / 1e6
    return {"requests": len(reqs), "input_tokens_est": int(in_tok), "max_output_tokens": out_cap,
            "expected_usd": round(expected, 2), "worst_case_usd": round(worst, 2)}


# ---------------------------------------------------------------- validation of results

_WS = re.compile(r"\s+")
_FMT = re.compile(r"[*_`]")


def _norm(s: str) -> str:
    s = s.replace("\u2019", "'").replace("\u2018", "'").replace("\u201c", '"').replace("\u201d", '"')
    return _WS.sub(" ", _FMT.sub("", s)).strip().lower()


def quote_found(quote: str, text: str) -> bool:
    q = _norm(quote).strip(" .\"'…")
    if len(q) < 12:
        return False
    return q in _norm(text)


def check_question(q: dict) -> list[str]:
    problems = []
    opts = q.get("options", [])
    if len(opts) != 4:
        problems.append(f"{len(opts)} options, needs 4")
    if sorted(o.get("key") for o in opts) != ["A", "B", "C", "D"]:
        problems.append("keys are not A-D")
    if sum(1 for o in opts if o.get("correct")) != 1:
        problems.append("not exactly one correct option")
    if any(not o.get("correct") and not o.get("trap", "").strip() for o in opts):
        problems.append("a wrong option has no trap")
    return problems


def parse_message_json(message: dict) -> tuple[dict | None, str]:
    if message.get("stop_reason") == "refusal":
        return None, "refusal"
    if message.get("stop_reason") == "max_tokens":
        return None, "max_tokens"
    for block in message.get("content", []):
        if block.get("type") == "text":
            try:
                return json.loads(block["text"]), ""
            except json.JSONDecodeError:
                return None, "invalid_json"
    return None, "no_text_block"


# ---------------------------------------------------------------- outputs


def usage_cost(usage: dict) -> float:
    return (usage.get("input_tokens", 0) * PRICE["input"]
            + usage.get("output_tokens", 0) * PRICE["output"]
            + usage.get("cache_creation_input_tokens", 0) * PRICE["cache_write"]
            + usage.get("cache_read_input_tokens", 0) * PRICE["cache_read"]) / 1e6


def read_raw(path: Path) -> dict:
    out = {}
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            if line.strip():
                rec = json.loads(line)
                out[rec["custom_id"]] = rec
    return out


def build_outputs(pages: list[dict], page_raw: dict, cross_raw: dict, out: Path,
                  run_meta: dict) -> dict:
    by_id = {custom_id(p): p for p in pages}
    sheet, ledger, questions, failures = [], [], [], []
    dropped = {"finding_quotes": 0, "claim_quotes": 0, "questions": 0, "contradiction_quotes": 0}
    cost = 0.0
    for cid, page in sorted(by_id.items(), key=lambda kv: kv[1]["source"]):
        rec = page_raw.get(cid)
        if not rec:
            failures.append({"slug": page["slug"], "reason": "no_result"})
            continue
        if rec["result"]["type"] != "succeeded":
            failures.append({"slug": page["slug"], "reason": rec["result"]["type"]})
            continue
        msg = rec["result"]["message"]
        cost += usage_cost(msg.get("usage", {}))
        data, err = parse_message_json(msg)
        if data is None:
            failures.append({"slug": page["slug"], "reason": err})
            continue
        for f in data.get("findings", []):
            if not quote_found(f["quote"], page["text"]):
                dropped["finding_quotes"] += 1
                continue
            sheet.append({"slug": page["slug"], "source": page["source"], "title": page["title"],
                          "severity": f["severity"], "type": f["type"], "quote": f["quote"],
                          "detail": f["detail"], "suggested_fix": f["suggested_fix"]})
        for c in data.get("key_claims", []):
            if quote_found(c["quote"], page["text"]):
                ledger.append({"slug": page["slug"], **c})
            else:
                dropped["claim_quotes"] += 1
        for n, q in enumerate(data.get("questions", []), 1):
            problems = check_question(q)
            if not quote_found(q.get("source_quote", ""), page["text"]):
                problems.append("source_quote not found on page")
            if problems:
                dropped["questions"] += 1
                continue
            questions.append({
                "draft_id": f"draft_{re.sub(r'[^a-z0-9]+', '_', page['slug'].lower()).strip('_')}_{n}",
                "status": "ai-draft-pending-faculty-review",
                "type": "sba",
                "stem": q["stem"],
                "options": [{"key": o["key"], "text": o["text"], "c": bool(o["correct"]),
                             **({} if o["correct"] else {"trap": o["trap"]})} for o in q["options"]],
                "why": q["why"], "pearl": q["pearl"], "difficulty": int(q["difficulty"]),
                "pages": [page["slug"]], "source_quote": q["source_quote"],
            })
        page["notes"] = data.get("notes_for_reviewer", "")

    contradictions = []
    text_by_slug = {p["slug"]: p["text"] for p in pages}
    for rec in cross_raw.values():
        if rec["result"]["type"] != "succeeded":
            failures.append({"slug": "(cross-page pass)", "reason": rec["result"]["type"]})
            continue
        msg = rec["result"]["message"]
        cost += usage_cost(msg.get("usage", {}))
        data, err = parse_message_json(msg)
        if data is None:
            failures.append({"slug": "(cross-page pass)", "reason": err})
            continue
        for c in data["contradictions"]:
            ok = (c["page_a"] != c["page_b"]
                  and quote_found(c["quote_a"], text_by_slug.get(c["page_a"], ""))
                  and quote_found(c["quote_b"], text_by_slug.get(c["page_b"], "")))
            if ok:
                contradictions.append(c)
            else:
                dropped["contradiction_quotes"] += 1

    rank = {s: i for i, s in enumerate(SEVERITIES)}
    sheet.sort(key=lambda r: (rank[r["severity"]], r["source"]))
    contradictions.sort(key=lambda c: rank[c["severity"]])

    out.mkdir(parents=True, exist_ok=True)
    _write_csv(out / "review_sheet.csv", sheet,
               ["severity", "type", "slug", "title", "source", "quote", "detail", "suggested_fix"])
    _write_csv(out / "contradictions.csv", contradictions,
               ["severity", "topic", "page_a", "quote_a", "page_b", "quote_b", "explanation",
                "likely_current"])
    _write_csv(out / "readability.csv",
               [{"slug": p["slug"], "source": p["source"], "audience": audience(p), **p["read"]}
                for p in pages],
               ["slug", "source", "audience", "fk_grade", "words_per_sentence", "words",
                "sentences", "audience_median", "outlier"])
    (out / "questions_draft.json").write_text(json.dumps({
        "_note": "AI-drafted practice questions, pending faculty review. NOT question_bank.json "
                 "items: no ids, no categories, never shipped from here.",
        "items": questions}, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    rows = crq_rows(pages, sheet, contradictions, questions, run_meta)
    (out / "crq_rows.json").write_text(json.dumps(rows, indent=1, ensure_ascii=False) + "\n",
                                       encoding="utf-8")
    totals = {
        "pages": len(pages), "pages_reviewed": len(pages) - len(failures),
        "findings": len(sheet),
        "findings_by_severity": {s: sum(1 for r in sheet if r["severity"] == s) for s in SEVERITIES},
        "contradictions": len(contradictions), "questions": len(questions),
        "reading_outliers": sum(1 for p in pages if p["read"].get("outlier")),
        "dropped_unverifiable": dropped, "failures": failures,
        "cost_usd_from_usage": round(cost, 2), "crq_rows": len(rows),
    }
    (out / "cost.json").write_text(json.dumps({"model": MODEL, "batch_prices_per_mtok": PRICE,
                                               "usd": round(cost, 2)}, indent=1) + "\n")
    (out / "summary.md").write_text(summary_md(totals, sheet, contradictions, pages, run_meta),
                                    encoding="utf-8")
    return totals


def crq_rows(pages, sheet, contradictions, questions, run_meta) -> list[dict]:
    """One Clinical Review Queue row per page with a high or medium finding, one per
    high/medium cross-page contradiction, and one per library folder for its question drafts."""
    rows = []
    by_page = {}
    for r in sheet:
        by_page.setdefault(r["slug"], []).append(r)
    for slug, items in by_page.items():
        serious = [i for i in items if i["severity"] in ("high", "medium")]
        if not serious:
            continue
        top = "high" if any(i["severity"] == "high" for i in serious) else "medium"
        rows.append({"kind": "page-findings", "priority": top, "slug": slug,
                     "source": items[0]["source"],
                     "title": f"Library QA: {items[0]['title'] or slug} ({len(serious)} to check)",
                     "items": serious, "run": run_meta})
    for c in contradictions:
        if c["severity"] in ("high", "medium"):
            rows.append({"kind": "cross-page-contradiction", "priority": c["severity"],
                         "title": f"Library QA: {c['page_a']} vs {c['page_b']} on {c['topic']}",
                         "items": [c], "run": run_meta})
    by_folder = {}
    src_by_slug = {p["slug"]: p["source"] for p in pages}
    for q in questions:
        folder = src_by_slug.get(q["pages"][0], "").split("/")[0]
        by_folder.setdefault(folder, []).append(q["draft_id"])
    for folder, ids in sorted(by_folder.items()):
        rows.append({"kind": "question-drafts", "priority": "low",
                     "title": f"Library QA: {len(ids)} draft questions from {folder}",
                     "items": ids, "run": run_meta})
    return rows


def summary_md(t, sheet, contradictions, pages, meta) -> str:
    sev = t["findings_by_severity"]
    lines = [
        "# Library batch QA",
        "",
        f"Run {meta.get('run_id', 'local')} at {meta.get('commit', '?')[:7]}, "
        f"model {MODEL}, {meta.get('finished', '')}. Advisory only: nothing in the library changed.",
        "",
        f"- Pages reviewed: {t['pages_reviewed']} of {t['pages']}",
        f"- Findings: {t['findings']} (high {sev['high']}, medium {sev['medium']}, low {sev['low']})",
        f"- Contradictions between pages: {t['contradictions']}",
        f"- Draft practice questions: {t['questions']}",
        f"- Reading-level outliers: {t['reading_outliers']}",
        f"- Clinical Review Queue rows drafted: {t['crq_rows']}",
        f"- Model output dropped because a quote was not found verbatim: {t['dropped_unverifiable']}",
        f"- Cost from reported usage: ${t['cost_usd_from_usage']}",
        "",
    ]
    if t["failures"]:
        lines += ["## Pages without a usable result", ""]
        lines += [f"- {f['slug']}: {f['reason']}" for f in t["failures"]] + [""]
    high = [r for r in sheet if r["severity"] == "high"]
    if high:
        lines += ["## High-severity findings", ""]
        for r in high:
            lines.append(f"- **{r['slug']}** ({r['type']}): {r['detail']}")
        lines.append("")
    if contradictions:
        lines += ["## Contradictions between pages", ""]
        for c in contradictions:
            lines.append(f"- {c['severity']}: {c['page_a']} vs {c['page_b']} on {c['topic']}. "
                         f"{c['explanation']}")
        lines.append("")
    outliers = [p for p in pages if p["read"].get("outlier")]
    if outliers:
        lines += ["## Reading-level outliers", ""]
        for p in outliers:
            r = p["read"]
            lines.append(f"- {p['slug']}: grade {r['fk_grade']} ({r['outlier']}; "
                         f"{audience(p)} median {r['audience_median']})")
    return "\n".join(lines) + "\n"


def _write_csv(path: Path, rows: list[dict], fields: list[str]) -> None:
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow(r)


# ---------------------------------------------------------------- API (lazy import)


def _client():
    if not os.environ.get("ANTHROPIC_API_KEY"):
        sys.exit("ANTHROPIC_API_KEY is not set; nothing was sent.")
    import anthropic  # noqa: PLC0415  (only the paid commands need the SDK)
    return anthropic.Anthropic()


def _submit(client, reqs: list[dict]) -> str:
    batch = client.messages.batches.create(requests=reqs)
    return batch.id


def _wait(client, batch_id: str, max_wait_min: float) -> bool:
    deadline = time.time() + max_wait_min * 60
    while True:
        b = client.messages.batches.retrieve(batch_id)
        c = b.request_counts
        print(f"[{datetime.now(timezone.utc):%H:%M:%S}] {batch_id} {b.processing_status}: "
              f"processing {c.processing}, succeeded {c.succeeded}, errored {c.errored}",
              flush=True)
        if b.processing_status == "ended":
            return True
        if time.time() > deadline:
            return False
        time.sleep(POLL_SECONDS)


def _download(client, batch_id: str, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        for r in client.messages.batches.results(batch_id):
            fh.write(json.dumps(r.to_dict(), ensure_ascii=False) + "\n")


# ---------------------------------------------------------------- commands


def prepare(args) -> tuple[list[dict], list[dict], dict]:
    pages = load_pages(include_tools=not args.no_tools)
    if args.limit:
        pages = pages[: args.limit]
    for p in pages:
        p["read"] = readability(p["text"])
    flag_reading_outliers(pages)
    reqs = build_page_requests(pages, load_evidence())
    return pages, reqs, estimate(reqs)


def submitted_pages(pages: list[dict], state: dict) -> list[dict]:
    """After submission, the page set is the one that was submitted, whatever --limit says."""
    shas = state.get("page_shas")
    if not shas:
        return pages
    return [p for p in pages if custom_id(p) in shas]


def load_state(out: Path) -> dict:
    f = out / "state.json"
    return json.loads(f.read_text()) if f.is_file() else {}


def save_state(out: Path, state: dict) -> None:
    out.mkdir(parents=True, exist_ok=True)
    (out / "state.json").write_text(json.dumps(state, indent=1) + "\n")


def cmd_plan(args) -> int:
    pages, reqs, est = prepare(args)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    kinds = {k: sum(1 for p in pages if p["kind"] == k) for k in ("page", "tool")}
    with_spans = sum(1 for r in reqs if "none stored" not in r["params"]["messages"][0]["content"])
    text = (f"# Library batch QA plan\n\n- Pages: {kinds['page']} markdown pages, {kinds['tool']} tools\n"
            f"- Pages with stored evidence spans: {with_spans}\n- Model: {MODEL}, effort {EFFORT}, "
            f"Message Batches (half price)\n- Requests: {est['requests']} page requests + 1 cross-page\n"
            f"- Input tokens (overestimate): {est['input_tokens_est']:,}\n"
            f"- Expected cost: about ${est['expected_usd']}\n"
            f"- Worst case (every request uses its full max_tokens, no cache hits): "
            f"${est['worst_case_usd']}\n- Ceiling for this run: ${args.max_usd}\n")
    (out / "plan.md").write_text(text)
    print(text)
    if est["worst_case_usd"] > args.max_usd:
        print(f"Worst case ${est['worst_case_usd']} is above the ${args.max_usd} ceiling: "
              "submit would refuse.")
    return 0


def cmd_submit(args) -> int:
    out = Path(args.out)
    state = load_state(out)
    if state.get("page_batch_id") and not args.force:
        print(f"Already submitted: {state['page_batch_id']} (use --force to submit again).")
        return 0
    pages, reqs, est = prepare(args)
    if est["worst_case_usd"] > args.max_usd:
        print(f"REFUSED: worst case ${est['worst_case_usd']} exceeds --max-usd {args.max_usd}. "
              "Nothing was sent.")
        return 2
    client = _client()
    batch_id = _submit(client, reqs)
    state.update({"page_batch_id": batch_id, "submitted": _now(), "model": MODEL,
                  "estimate": est, "commit": _commit(), "page_shas": {custom_id(p): p["sha"] for p in pages}})
    save_state(out, state)
    print(f"Submitted {len(reqs)} page requests as {batch_id}. "
          f"Expected ~${est['expected_usd']}, worst case ${est['worst_case_usd']}.")
    return 0


def cmd_wait(args) -> int:
    out = Path(args.out)
    state = load_state(out)
    bid = args.batch_id or state.get("page_batch_id")
    if not bid:
        sys.exit("No batch id: run submit first or pass --batch-id.")
    if args.batch_id:
        state["page_batch_id"] = bid
        save_state(out, state)
    return 0 if _wait(_client(), bid, args.max_wait_min) else 3


def cmd_collect(args) -> int:
    out = Path(args.out)
    state = load_state(out)
    bid = args.batch_id or state.get("page_batch_id")
    if not bid:
        sys.exit("No batch id: run submit first or pass --batch-id.")
    client = _client()
    if not _wait(client, bid, args.max_wait_min):
        print("Page batch still running; collect again later with the same --batch-id.")
        return 3
    _download(client, bid, out / "raw/pages.jsonl")
    pages, _, _ = prepare(args)
    pages = submitted_pages(pages, state)
    page_raw = read_raw(out / "raw/pages.jsonl")
    # The ledger comes from verified quotes only, so a hallucinated claim never reaches pass 2.
    ledger = _ledger(pages, page_raw)
    if ledger and not args.skip_cross:
        cross_id = state.get("cross_batch_id")
        if not cross_id:
            cross_id = _submit(client, [build_cross_request(ledger)])
            state["cross_batch_id"] = cross_id
            save_state(out, state)
        if not _wait(client, cross_id, args.max_wait_min):
            print("Cross-page batch still running; run collect again to finish.")
            return 3
        _download(client, cross_id, out / "raw/cross.jsonl")
    return cmd_report(args)


def _ledger(pages, page_raw) -> list[dict]:
    rows = []
    for p in pages:
        rec = page_raw.get(custom_id(p))
        if not rec or rec["result"]["type"] != "succeeded":
            continue
        data, _ = parse_message_json(rec["result"]["message"])
        for c in (data or {}).get("key_claims", []):
            if quote_found(c["quote"], p["text"]):
                rows.append({"slug": p["slug"], **c})
    return rows


def cmd_report(args) -> int:
    out = Path(args.out)
    state = load_state(out)
    pages, _, _ = prepare(args)
    pages = submitted_pages(pages, state)
    meta = {"run_id": os.environ.get("GITHUB_RUN_ID", "local"),
            "commit": state.get("commit") or _commit(), "finished": _now(),
            "page_batch_id": state.get("page_batch_id", ""),
            "cross_batch_id": state.get("cross_batch_id", "")}
    changed = [p["slug"] for p in pages
               if state.get("page_shas", {}).get(custom_id(p), p["sha"]) != p["sha"]]
    if changed:
        print(f"Note: {len(changed)} page(s) changed since submission; their quotes are checked "
              f"against today's text: {', '.join(changed)}")
    meta["pages_changed_since_submit"] = changed
    totals = build_outputs(pages, read_raw(out / "raw/pages.jsonl"),
                           read_raw(out / "raw/cross.jsonl"), out, meta)
    print(json.dumps({k: v for k, v in totals.items() if k != "failures"}, indent=1))
    return 0


def cmd_run(args) -> int:
    rc = cmd_submit(args)
    return rc if rc else cmd_collect(args)


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _commit() -> str:
    head = ROOT / ".git/HEAD"
    try:
        ref = head.read_text().strip()
        if ref.startswith("ref: "):
            p = ROOT / ".git" / ref[5:]
            return p.read_text().strip() if p.is_file() else os.environ.get("GITHUB_SHA", "")
        return ref
    except OSError:
        return os.environ.get("GITHUB_SHA", "")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("command", choices=["plan", "submit", "wait", "collect", "run", "report"])
    ap.add_argument("--out", default=str(ROOT / "_build/library-qa"))
    ap.add_argument("--max-usd", type=float, default=DEFAULT_MAX_USD)
    ap.add_argument("--max-wait-min", type=float, default=330.0)
    ap.add_argument("--batch-id", default="")
    ap.add_argument("--limit", type=int, default=0, help="first N pages only (a cheap trial)")
    ap.add_argument("--no-tools", action="store_true", help="markdown pages only")
    ap.add_argument("--skip-cross", action="store_true")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args(argv)
    return {"plan": cmd_plan, "submit": cmd_submit, "wait": cmd_wait, "collect": cmd_collect,
            "run": cmd_run, "report": cmd_report}[args.command](args)


if __name__ == "__main__":
    sys.exit(main())
