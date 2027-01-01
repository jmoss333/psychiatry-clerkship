#!/usr/bin/env python3
"""core_questions.py -- the order in which Today's five brings in the question bank.

A short list met twice is worth more than a long one met once, so Today's five (todays_five.js) works
from a core list: 40 questions for the six-week site and 24 for the four-week one. Nobody has picked
that list yet. Until someone does, this is the rule: the questions authors marked high-yield first, one
topic after another, then the rest of the bank in the same turn.

Only released questions are in the built question_bank.json (qbank_public.py), and only signed ones
pass the filter here; todays_five.js can ask nothing that is not in `ids`.

SHAPE: {"n": 40, "ids": ["qb_saf_001", ...]} -- every signed question; the first n are the core list.
build_deploy.py inlines it into index.html as `var FD_CORE_QUESTIONS={...};` and resident_section.py
swaps in its own by matching that exact value.

Usage:
  python3 core_questions.py --bank <site>/question_bank.json --site ms3|res
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

NEEDLE = "var FD_CORE_QUESTIONS=null;"
SIZE = {"ms3": 40, "res": 24}
# Safety leads; a topic not named here comes after these, by name.
TOPICS = ("safety", "psychosis", "mood", "substance", "pharm", "neurocog", "anxiety", "personality",
          "relational", "ethics", "otherdx", "childdev")


def teaching_order(items: list[dict]) -> list[str]:
    signed = [i for i in items if i.get("status") == "attested" and not i.get("retired")]
    out: list[str] = []
    for high_yield in (True, False):
        waiting: dict[str, list[str]] = {}
        for item in sorted(signed, key=lambda i: i["id"]):
            if bool(item.get("hy")) is high_yield:
                waiting.setdefault(item["category"], []).append(item["id"])
        topics = [t for t in TOPICS if t in waiting] + sorted(set(waiting) - set(TOPICS))
        while any(waiting.values()):
            out += [waiting[t].pop(0) for t in topics if waiting[t]]
    return out


def build(bank: dict, site: str) -> dict:
    ids = teaching_order(bank["items"])
    return {"n": min(SIZE[site], len(ids)), "ids": ids}


def inline(bank_path, site: str) -> str:
    """The needle's replacement: the list as an inline-safe script assignment."""
    from frontdoor_catalog import _inline_json
    return "var FD_CORE_QUESTIONS=%s;" % _inline_json(build(json.loads(Path(bank_path).read_text(encoding="utf-8")), site))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--bank", required=True, help="a built site's question_bank.json")
    parser.add_argument("--site", choices=sorted(SIZE), default="ms3")
    args = parser.parse_args(argv)
    print(json.dumps(build(json.loads(Path(args.bank).read_text(encoding="utf-8")), args.site), indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
