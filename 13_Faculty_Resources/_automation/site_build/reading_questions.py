#!/usr/bin/env python3
"""reading_questions.py -- one attested question inside a reading, after the section it tests.

WHY THIS EXISTS
A long reading is easy to skim and hard to recall. The library already holds faculty-attested
questions tied to these pages, but a learner has to leave the page and draw one at random in the
practice tool to meet them. This puts a chosen question where the learner has just read the
answer, closed until they tap it, so the page still reads straight through.

WHAT IT NEVER DOES
It writes no teaching text and grants no review. reading_questions.json holds placements only: a
page, a question id and the heading it follows. The words come from the PUBLIC bank
(qbank_public.project_question_bank), so a question that is a draft, retired or staged for
re-review drops off the page on the next build with no second copy to withdraw. The page's own
Markdown is untouched, so neither the page's attestation nor the question's is reopened.

WHAT FAILS THE BUILD
A placement that names a question the bank does not have, a question that does not list the page
among its `pages`, a type the reader cannot show, or a heading that is not on the built page
exactly once. An un-attested question is not a failure: it is left out and named in the log.

WHAT IT WRITES
  OUT/reading_questions.json   {"schemaVersion": 1, "questions": {id: {...}}}, fetched on tap
  index.html                   var FD_READING_QUESTIONS={page: [{"id", "after"}]}; so the reader
                               knows which pages have one without a request on every page

Usage:
  python3 reading_questions.py --check     # validate the placements against the bank (no build)
"""
from __future__ import annotations

import argparse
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
HEADING_RE = re.compile(r"^##[ \t]+(.+?)[ \t]*#*[ \t]*$", re.M)


def load_placements(path=PLACEMENTS) -> list:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if data.get("version") != 1 or not isinstance(data.get("placements"), list):
        raise ValueError("reading questions: expected version 1 and a placements list")
    return data["placements"]


def check_placements(placements: list, bank: dict) -> None:
    """Shape and bank agreement. Says nothing about review status, which changes daily."""
    items = {item["id"]: item for item in bank["items"]}
    used, spots = set(), set()
    for row in placements:
        if not isinstance(row, dict) or set(row) != set(FIELDS) or not all(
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


def check_headings(placements: list, content_dir) -> None:
    for row in placements:
        path = Path(content_dir) / row["page"]
        if not path.is_file():
            raise ValueError("reading questions: %s is not a built page" % row["page"])
        found = HEADING_RE.findall(path.read_text(encoding="utf-8")).count(row["after"])
        if found != 1:
            raise ValueError("reading questions: %s has the heading '%s' %d times, expected once"
                             % (row["page"], row["after"], found))


def derive(placements: list, public_bank: dict) -> tuple[dict, dict, list]:
    """(learner file, page index, withheld ids) from already-checked placements. Pure."""
    released = {item["id"]: item for item in public_bank["items"]}
    questions, index, withheld = {}, {}, []
    for row in placements:
        item = released.get(row["question"])
        if item is None:
            withheld.append(row["question"])
            continue
        questions[item["id"]] = {key: item[key] for key in
                                 ("pages", "category", "stem", "options", "why", "pearl")}
        index.setdefault(row["page"], []).append({"id": item["id"], "after": row["after"]})
    return {"schemaVersion": 1, "questions": questions}, index, withheld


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
