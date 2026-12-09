#!/usr/bin/env python3
"""content_updates.py -- the per-site list behind Today's "Updated since you read it" rows.

WHY THIS EXISTS
Pages change mid-rotation, and some changes are corrections a learner who already read the page
must come back for (2026-11-24: a Case of the Week question taught the wrong dialysis threshold
for lithium and was rewritten after learners had read it). The reader already tells a learner
once, on opening such a page, that it changed (frontdoor/fd_page_changed.js). That notice only
reaches a learner who happens to reopen the page. This list lets Today say it first: "a page you
marked read was updated -- reread it" (fd_today.js fdUpdatedReads).

WHAT COUNTS AS AN UPDATE
The author's marker, nothing else -- the same rule the reader notice follows. A page opts in with
one HTML comment in its Markdown whose text is `content-updated: YYYY-MM-DD`. A typo fix or a
link repair leaves it alone and nothing is announced. This module never fingerprints text and
never reads git history: a list that fired on copy edits would teach learners to ignore it.

WHAT IT READS AND WRITES
It reads the BUILT pages (OUT/content/*.md), so the list is exactly what the site ships -- the
resident build derives its own from its own tree. It writes no teaching text: each entry is a
page ref and a date. Titles come from the Front Door index at render time. It never reads or
writes the attestation ledger and never edits a page.

SHAPE: a list, newest first, ties by ref --
  [{"ref": "example.md", "updated": "2026-11-24"}, ...]
build_deploy.py inlines it into index.html as `var FD_CONTENT_UPDATES=[...];` (the same
verified-needle mechanism as FD_COTW_NEWEST), and resident_section.py swaps in its own value by
matching the exact MS3 one.

Usage:
  python3 content_updates.py --content DIR     # print the list for DIR/*.md as JSON
"""
from __future__ import annotations

import argparse
import datetime as _dt
import glob
import json
import os
import re
import sys

# The reader's own pattern (fd_page_changed.js fdPageContentVersion): the first marker wins, and
# tests/content-updated-marker.test.mjs keeps it to one per shipped page.
MARKER_RE = re.compile(r"<!-{2}\s*content-updated:\s*(\d{4}-\d{2}-\d{2})\s*-{2}>", re.I)
NEEDLE = "var FD_CONTENT_UPDATES=null;"


def page_version(text: str) -> str:
    """The page's content-updated day as YYYY-MM-DD, or '' when it has none or it is not a real day."""
    match = MARKER_RE.search(text or "")
    if not match:
        return ""
    day = match.group(1)
    try:
        _dt.date.fromisoformat(day)
    except ValueError:
        return ""
    return day


def derive(content_dir: str) -> list[dict]:
    """Every shipped reading in content_dir that carries a marker, newest first. Pure over the tree."""
    rows = []
    for path in glob.glob(os.path.join(content_dir, "*.md")):
        with open(path, encoding="utf-8") as fh:
            day = page_version(fh.read())
        if day:
            rows.append({"ref": os.path.basename(path), "updated": day})
    rows.sort(key=lambda r: r["ref"])
    rows.sort(key=lambda r: r["updated"], reverse=True)
    return rows


def inline(content_dir: str) -> str:
    """The needle's replacement: the list as an inline-safe script assignment."""
    from frontdoor_catalog import _inline_json
    return "var FD_CONTENT_UPDATES=%s;" % _inline_json(derive(content_dir))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--content", required=True, help="a built site's content directory")
    args = parser.parse_args(argv)
    print(json.dumps(derive(args.content), ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
