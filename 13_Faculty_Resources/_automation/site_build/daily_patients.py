#!/usr/bin/env python3
"""daily_patients.py -- the medication page's made-up patients, for the two places outside it.

build()  the patients Today's "One patient today" row can show.
cards()  the same patients as Daily Review cards. A learner meets one there only after missing it in
         a drill. build_deploy.py adds them to pharmacy_public.json as `patientCards`.

The patients are written in the pharmacy page (RX_RULE_OUT and RX_CHECK_FIRST), so that page's
faculty sign-off covers their words; nothing is copied into a second source file. This module runs
the page's own model against the feed this build just wrote, so the home page offers exactly the
patients the page would: every drug card a patient needs is signed today, and its line still holds.
None eligible renders nothing.

SHAPE, sorted by id: [{"id": "acamprosate-kidney", "drill": "What do you check first?", "patient": "..."}]
build_deploy.py inlines it into index.html as `var FD_DAILY_PATIENTS=[...];`. Both sites ship the same
feed, so the resident build keeps the value. fd_today.js (fdDailyPatient) picks one per calendar day.

Usage:
  python3 daily_patients.py --feed <site>/pharmacy_public.json     # print the home page's list
  python3 daily_patients.py --feed <feed> --shipped                # print the feed with patientCards
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
PAGE = HERE.parents[2] / "05_Psychopharmacology" / "Pharmacy" / "pharmacy.html"
NEEDLE = "var FD_DAILY_PATIENTS=null;"
MODEL = ("/* ---- pharmacy page model ----", "/* ---- end pharmacy page model ---- */")
RUN = """
const feed = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
rxVerifiedPublic(feed);
const pick = (drill) => drill.cases(feed).map((c) => ({id: c.id, drill: drill.title, patient: c.patient}));
console.log(JSON.stringify({today: [...pick(RX_DRILLS.rule), ...pick(RX_DRILLS.first)], review: rxPatientCards(feed)}));
"""


def model(page_text: str) -> str:
    start, end = (page_text.find(marker) for marker in MODEL)
    if not 0 <= start < end:
        raise ValueError("the pharmacy page model markers are missing")
    return page_text[start:end]


def run(feed_path) -> dict:
    script = "\n".join(((HERE / "rx_retrieval.js").read_text(encoding="utf-8"),
                        model(PAGE.read_text(encoding="utf-8")), RUN))
    done = subprocess.run(["node", "-", str(feed_path)], input=script, capture_output=True, text=True)
    if done.returncode:
        reason = next((line for line in done.stderr.splitlines() if "Error" in line), "no message")
        raise ValueError("the pharmacy page model did not run: " + reason)
    lists = {name: sorted(rows, key=lambda row: row["id"]) for name, rows in json.loads(done.stdout).items()}
    for rows in lists.values():
        if len({row["id"] for row in rows}) != len(rows):
            raise ValueError("two drill patients share an id")
    return lists


def build(feed_path) -> list[dict]:
    return run(feed_path)["today"]


def cards(feed_path) -> list[dict]:
    return run(feed_path)["review"]


def with_patients(feed: bytes) -> bytes:
    """The bytes of pharmacy_public.json as shipped: the reviewed feed, plus its `patientCards`.

    teaching_dependencies.py compares a finished build against this, byte for byte."""
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "feed.json"
        path.write_bytes(feed)
        data = {**json.loads(feed), "patientCards": cards(path)}
    return (json.dumps(data, ensure_ascii=False, indent=1) + "\n").encode("utf-8")


def inline(feed_path) -> str:
    """The needle's replacement: the list as an inline-safe script assignment."""
    from frontdoor_catalog import _inline_json
    return "var FD_DAILY_PATIENTS=%s;" % _inline_json(build(feed_path))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--feed", required=True, help="a built site's pharmacy_public.json")
    parser.add_argument("--shipped", action="store_true", help="print the feed as shipped, with patientCards")
    args = parser.parse_args(argv)
    if args.shipped:
        print(with_patients(Path(args.feed).read_bytes()).decode("utf-8"), end="")
    else:
        print(json.dumps(build(args.feed), ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
