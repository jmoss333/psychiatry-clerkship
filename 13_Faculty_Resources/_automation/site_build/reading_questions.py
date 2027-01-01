#!/usr/bin/env python3
"""reading_questions.py -- one attested question inside a reading, after the section it tests.

WHY THIS EXISTS
A long reading is easy to skim and hard to recall. The library already holds faculty-attested
questions tied to these pages, but a learner has to leave the page and draw one at random in the
practice tool to meet them. This puts a chosen question where the learner has just read the
answer, closed until they tap it, so the page still reads straight through.

WHAT IT NEVER DOES
It writes no teaching text and grants no review. reading_questions.json holds the page, question
id, section, and optional source question for replay. The words come from the PUBLIC bank
(qbank_public.project_question_bank), so a question that is a draft, retired or staged for
re-review drops off the page on the next build with no second copy to withdraw. The page's own
Markdown is untouched, so neither the page's attestation nor the question's is reopened.

WHAT FAILS THE BUILD
A placement that names a question the bank does not have, a question that does not list the page
among its `pages`, a type the reader cannot show, or a section title that is not on the built
page exactly once. A section title is a `##` heading, or, on the topic pages written without any,
the bold label a paragraph opens with ("**Initial workup** — ..."): the same sections the reader
shows under "On this page". An un-attested question is not a failure: it is left out and named in
the log.

WHAT IT WRITES
  OUT/reading_questions.json   {"schemaVersion": 1, "questions": {id: {...}}}, fetched on tap
                               "replays" links a missed item to a different, still-released question
  index.html                   var FD_READING_QUESTIONS={page: [{"id", "after"}]}; so the reader
                               knows which pages have one without a request on every page

Usage:
  python3 reading_questions.py --check     # validate the placements against the bank (no build)
"""
from __future__ import annotations

import argparse
import html
import json
import re
import sys
from pathlib import Path

import qbank_public

HERE = Path(__file__).resolve().parent
LIB = HERE.parents[2]
PLACEMENTS = HERE / "reading_questions.json"
FILENAME = "reading_questions.json"
NEEDLE = "var FD_READING_QUESTIONS=null;"
# The reader shows one stem and one set of choices. Two-tier and relational items need the
# practice tool's second step or its framing, so they stay there.
TYPES = ("sba",)
FIELDS = ("page", "question", "after")
REPLAY_FIELD = "replayFrom"
HEADING_RE = re.compile(r"^##[ \t]+(.+?)[ \t]*#*[ \t]*$", re.M)
# A paragraph that opens with a bold label: fdGuideLeadLabel in frontdoor/fd_guide.js, which
# decides what the reader treats as a section. tests/fd-reading-question.test.mjs holds the two
# to the same answers.
LEAD_RE = re.compile(r"\*\*([^*\n]+)\*\*(.*)", re.S)
LEAD_MAX = 80


def load_placements(path=PLACEMENTS) -> list:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if data.get("version") != 1 or not isinstance(data.get("placements"), list):
        raise ValueError("reading questions: expected version 1 and a placements list")
    return data["placements"]


def check_placements(placements: list, bank: dict) -> None:
    """Shape and bank agreement. Says nothing about review status, which changes daily."""
    items = {item["id"]: item for item in bank["items"]}
    used, spots, replay_sources = set(), set(), set()
    for row in placements:
        if not isinstance(row, dict) or set(row) - {REPLAY_FIELD} != set(FIELDS) or not all(
                isinstance(row[field], str) and row[field].strip() for field in FIELDS):
            raise ValueError("reading questions: a placement needs exactly page, question and after")
        page, question, after = (row[field] for field in FIELDS)
        item = items.get(question)
        if item is None:
            raise ValueError("reading questions: %s is not in the question bank" % question)
        if page not in item.get("pages", []):
            raise ValueError("reading questions: %s does not list %s among its pages" % (question, page))
        if item.get("type") not in TYPES:
            raise ValueError("reading questions: %s is type %s, which a reading cannot show"
                             % (question, item.get("type")))
        if question in used:
            raise ValueError("reading questions: %s is placed twice" % question)
        if (page, after) in spots:
            raise ValueError("reading questions: two questions follow '%s' on %s" % (after, page))
        used.add(question)
        spots.add((page, after))
        if REPLAY_FIELD in row:
            source_id = row[REPLAY_FIELD]
            source = items.get(source_id) if isinstance(source_id, str) else None
            if source is None or source_id == question or page not in source.get("pages", []):
                raise ValueError("reading questions: replayFrom must be a distinct bank item for %s" % page)
            if source_id in replay_sources:
                raise ValueError("reading questions: %s has two replay destinations" % source_id)
            replay_sources.add(source_id)


def section_titles(text: str) -> list:
    """The page's section titles in order: its ## headings or, when it has none, its bold leads."""
    headings = HEADING_RE.findall(text)
    if headings:
        return headings
    titles = []
    for block in re.split(r"\n[ \t]*\n", text):
        match = LEAD_RE.match(block.strip("\n"))
        if not match:
            continue
        raw = " ".join(html.unescape(match.group(1)).split())
        label, rest = raw.rstrip(" .:\u2013\u2014-"), match.group(2).strip()
        if 2 <= len(label) <= LEAD_MAX and (
                not rest or raw.endswith((".", ":")) or rest[0] in "\u2013\u2014:-"):
            titles.append(label)
    return titles


def guide_section_id(title: str) -> str:
    # Same anchor as fdGuideSlug in frontdoor/fd_guide.js, without the guide- prefix.
    title = re.sub(r"[\u2010-\u2015\u2018-\u201f]", " ", title.lower())
    title = re.sub(r"[^a-z0-9\u00c0-\uffff]+", " ", title).strip()
    return re.sub(r"\s+", "-", title)[:110] or "section"


def check_headings(placements: list, content_dir) -> None:
    for row in placements:
        path = Path(content_dir) / row["page"]
        if not path.is_file():
            raise ValueError("reading questions: %s is not a built page" % row["page"])
        titles = section_titles(path.read_text(encoding="utf-8"))
        found = titles.count(row["after"])
        if found != 1:
            raise ValueError("reading questions: %s has the section '%s' %d times, expected once"
                             % (row["page"], row["after"], found))
        if REPLAY_FIELD in row and [guide_section_id(title) for title in titles].count(
                guide_section_id(row["after"])) != 1:
            raise ValueError("reading questions: %s has an ambiguous replay section anchor" % row["page"])


def derive(placements: list, public_bank: dict) -> tuple[dict, dict, list]:
    """(learner file, page index, withheld ids) from already-checked placements. Pure."""
    released = {item["id"]: item for item in public_bank["items"]}
    questions, index, replays, withheld = {}, {}, {}, []
    for row in placements:
        item = released.get(row["question"])
        if item is None:
            withheld.append(row["question"])
            continue
        questions[item["id"]] = {key: item[key] for key in
                                 ("pages", "category", "stem", "options", "why", "pearl")}
        placement = {"id": item["id"], "after": row["after"]}
        index.setdefault(row["page"], []).append(placement)
        source_id = row.get(REPLAY_FIELD)
        if source_id in released:
            placement[REPLAY_FIELD] = source_id
            replays[source_id] = {
                "page": row["page"], "section": guide_section_id(row["after"]),
                "title": row["after"], "question": item["id"],
            }
    return {"schemaVersion": 1, "questions": questions, "replays": replays}, index, withheld


def build(out, public_bank: dict, canonical_bank: dict, placements=None) -> tuple[dict, list]:
    """Validate, write OUT/reading_questions.json and return (page index, withheld ids)."""
    rows = load_placements() if placements is None else placements
    check_placements(rows, canonical_bank)
    check_headings(rows, Path(out) / "content")
    document, index, withheld = derive(rows, public_bank)
    (Path(out) / FILENAME).write_text(
        json.dumps(document, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return index, withheld


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", required=True)
    parser.parse_args(argv)
    bank = json.loads((LIB / "question_bank.json").read_text(encoding="utf-8"))
    try:
        rows = load_placements()
        check_placements(rows, bank)
        _document, _index, withheld = derive(rows, qbank_public.project_question_bank(bank))
    except ValueError as error:
        print("reading-questions:", error, file=sys.stderr)
        return 1
    print("reading-questions: %d placed, %d withheld until attested%s"
          % (len(rows), len(withheld), (": " + ", ".join(withheld)) if withheld else ""))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
