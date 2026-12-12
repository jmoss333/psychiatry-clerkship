#!/usr/bin/env python3
"""Re-sign radar: every faculty-attested item whose signed content a git range changes.

A thin command line over bin/signoff_impact.py, which holds the one classifier (the same one
the PR workflow's "Sign-offs (advisory)" Check Run prints). For each page, tool and question
the range moves it names a change_type, what changed, and the item's faculty-console link:

  text_changed      the signed text changed: reread and re-sign
  demoted           the change itself moves the item back to pending: re-sign
  cosmetic          only line endings or JSON layout changed: the site still shows it
                    pending, so it needs a signature, but no reread (everything else,
                    whitespace and CSS included, is text: see signoff_impact.cosmetic_change)
  removed           the item stops shipping (page) or is retired or deleted (question)
  citations_only    the signature holds (clinicalHash); its citations changed
  already_awaiting  edited here, but it was already unsigned or drifted before the range
  new_item          new in the range; needs a first signature

    python3 bin/resign_radar.py                                  # merge-base(origin/main, HEAD)..HEAD
    python3 bin/resign_radar.py --base REV --head REV [--json] [--fail-on-stale]

Reads git objects only; never runs the head's code and never writes. Exit 0, or 1 with
--fail-on-stale when anything needs a signature (text_changed, demoted, cosmetic), or 2 when it
could not check -- an unread range is never reported as "nothing to re-sign".
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import sys
from pathlib import Path

_SPEC = importlib.util.spec_from_file_location("signoff_impact", Path(__file__).resolve().with_name("signoff_impact.py"))
signoff_impact = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(signoff_impact)


def main(argv=None, stream=None):
    stream = stream or sys.stdout
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", default=None, help="default: merge-base of origin/main and --head")
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--json", action="store_true", help="one JSON object per item")
    parser.add_argument("--fail-on-stale", action="store_true",
                        help="exit 1 when anything needs a signature (off by default: drift is a notice)")
    parser.add_argument("--root", default=str(signoff_impact.ROOT), help=argparse.SUPPRESS)
    args = parser.parse_args(argv)
    root = Path(args.root)
    try:
        result = signoff_impact.impact(args.base or signoff_impact.default_base(args.head, root),
                                       args.head, root)
    except signoff_impact.CouldNotCheck as exc:
        print(f"resign-radar: could not check: {exc}", file=sys.stderr)
        return 2
    if args.json:
        stream.write(json.dumps(result["items"], indent=2) + "\n")
    else:
        stream.write(signoff_impact.render_text(result))
    stale = any(item["change_type"] in signoff_impact.NEEDS_SIGNATURE for item in result["items"])
    return 1 if args.fail_on_stale and stale else 0


if __name__ == "__main__":
    sys.exit(main())
