#!/usr/bin/env python3
"""daily_patients.py -- the made-up patients Today's "One patient today" row can show.

The patients are written in the pharmacy page (RX_RULE_OUT and RX_CHECK_FIRST), so that page's
faculty sign-off covers their words; nothing is copied into a second source file. This module runs
the page's own model against the feed this build just wrote, so the home page offers exactly the
patients the page would: every drug card a patient needs is signed today, and its line still holds.
None eligible renders nothing.

SHAPE, sorted by id: [{"id": "acamprosate-kidney", "drill": "What do you check first?", "patient": "..."}]
build_deploy.py inlines it into index.html as `var FD_DAILY_PATIENTS=[...];`. Both sites ship the same
feed, so the resident build keeps the value. fd_today.js (fdDailyPatient) picks one per calendar day.

Usage:
  python3 daily_patients.py --feed <site>/pharmacy_public.json     # print the list as JSON
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PAGE = HERE.parents[2] / "05_Psychopharmacology" / "Pharmacy" / "pharmacy.html"
NEEDLE = "var FD_DAILY_PATIENTS=null;"
MODEL = ("/* ---- pharmacy page model ----", "/* ---- end pharmacy page model ---- */")
RUN = """
const feed = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
rxVerifiedPublic(feed);
const pick = (drill, cases) => cases.map((c) => ({id: c.id, drill, patient: c.patient}));
console.log(JSON.stringify([...pick("Who can\\u2019t have this?", rxRuleOutCases(feed)),
  ...pick('What do you check first?', rxCheckFirstCases(feed))]));
"""


def model(page_text: str) -> str:
    start, end = (page_text.find(marker) for marker in MODEL)
    if not 0 <= start < end:
        raise ValueError("the pharmacy page model markers are missing")
    return page_text[start:end]


def build(feed_path) -> list[dict]:
    script = "\n".join(((HERE / "rx_retrieval.js").read_text(encoding="utf-8"),
                        model(PAGE.read_text(encoding="utf-8")), RUN))
    done = subprocess.run(["node", "-", str(feed_path)], input=script, capture_output=True, text=True)
    if done.returncode:
        reason = next((line for line in done.stderr.splitlines() if "Error" in line), "no message")
        raise ValueError("the pharmacy page model did not run: " + reason)
    rows = sorted(json.loads(done.stdout), key=lambda row: row["id"])
    if len({row["id"] for row in rows}) != len(rows):
        raise ValueError("two drill patients share an id")
    return rows


def inline(feed_path) -> str:
    """The needle's replacement: the list as an inline-safe script assignment."""
    from frontdoor_catalog import _inline_json
    return "var FD_DAILY_PATIENTS=%s;" % _inline_json(build(feed_path))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--feed", required=True, help="a built site's pharmacy_public.json")
    print(json.dumps(build(parser.parse_args(argv).feed), ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
