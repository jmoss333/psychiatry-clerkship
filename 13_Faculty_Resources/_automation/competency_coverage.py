#!/usr/bin/env python3
"""Rebuild the competency coverage table from competency_map.json.

competency_map.json (repo root) labels every shipped page, practice case, assessment
form and quiz item with the competency codes (C01-C44) it serves. The labels live in
that ONE file on purpose: tagging never edits a page or a question, so it can never
move an attestation hash or reopen a faculty sign-off.

This script joins the map to what actually ships and prints, per competency:
  taught     a shipped page tagged with the role "teach"
  practiced  a shipped page tagged "practice", or a tagged practice case
  assessed   a tagged assessment form, a shipped page tagged "assess", or at least
             ASSESS_MIN_QUESTIONS quiz items that are signed off and not retired
and a verdict (yes = all three, partial = one or two, gap = none), for students
(the ms3 site) and for residents (the res site) separately.

The computed verdict only knows that a tag exists, not whether the content is
enough. So next to it the report shows the last human-reviewed verdict stored in
the map (review.verdict), which may be stricter or more lenient. The map also
stores what the computed verdict was at that review (review.computedAtReview);
when today's differs, the row is marked "changed since review". That is the cue to
re-read the row and update its review, not a failure.

It also lists what is NOT YET TAGGED (a shipped page, case or quiz item the map does
not mention), which is how a new page shows up as work to do.

Modes
  (default)   print the report as markdown
  --json      print the same data as JSON
  --check     integrity only, exit 1 on a finding: the map's shape, unknown competency
              codes, and references to a page, case, form or question that no longer
              exists. Runs in CI through tests/competency-map.test.mjs. It reads no
              review state, so faculty sign-offs can never turn it red.
  --strict    --check, plus fail when anything shipped is not yet tagged. Off in CI:
              completeness is report-only, the same posture as bin/check_path_coverage.py.

"What ships" comes from shipped_pages.json through load_shipped_pages() (ADR-002).

Exit status: 0 clean, 1 findings, 2 could not check.
"""

import argparse
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(HERE, "site_build"))

from shipped_pages import load_shipped_pages  # noqa: E402  (path set above)

MAP_PATH = "competency_map.json"
ASSESS_MIN_QUESTIONS = 3
ROLES = ("teach", "practice", "assess")
SITES = ("ms3", "res")
SITE_LABEL = {"ms3": "Students", "res": "Residents"}
ID_RE = re.compile(r"^C\d{2}$")

# Each case registry: map key -> [(file, list key, sites the file feeds)].
CASE_SOURCES = {
    "communicationCases": [("communication_cases.json", "cases", SITES)],
    "reasoningCases": [
        ("reasoning_cases.json", "cases", ("ms3",)),
        ("reasoning_cases_resident.json", "cases", ("res",)),
    ],
    "familyScenarios": [("family_systems_scenarios.json", "scenarios", SITES)],
}


class CouldNotCheck(Exception):
    pass


def _load(root, rel):
    path = os.path.join(root, rel)
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError) as exc:
        raise CouldNotCheck("%s: %s" % (rel, exc))


def load_world(root=ROOT):
    """Everything the map can point at, read from the real registries."""
    shipped = {}
    for page in load_shipped_pages(root)["pages"]:
        entry = shipped.setdefault(page["source"], {"sites": set(), "title": page["title"]})
        entry["sites"].update(page["sites"])
    cases = {}
    for key, sources in CASE_SOURCES.items():
        found = {}
        for rel, list_key, sites in sources:
            for item in _load(root, rel)[list_key]:
                found.setdefault(item["id"], set()).update(sites)
        cases[key] = found
    questions = {}
    for item in _load(root, "question_bank.json")["items"]:
        questions[item["id"]] = {
            "retired": bool(item.get("retired")),
            "signed": item.get("status") == "attested",
        }
    return {"shipped": shipped, "cases": cases, "questions": questions}


def integrity(cmap, world, root=ROOT):
    """Findings that mean the map is wrong, whatever the faculty queue looks like."""
    out = []
    comps = cmap.get("competencies")
    tags = cmap.get("tags")
    if not isinstance(comps, list) or not isinstance(tags, dict):
        return ["competency_map.json needs a 'competencies' list and a 'tags' object"]
    ids = [c.get("id") for c in comps]
    for cid in ids:
        if not isinstance(cid, str) or not ID_RE.match(cid):
            out.append("competency id %r is not of the form C01" % (cid,))
    for cid in sorted({c for c in ids if ids.count(c) > 1}, key=str):
        out.append("competency %s is defined twice" % cid)
    known = set(ids)
    for comp in comps:
        if comp.get("level") not in ("both", "resident", "ms3"):
            out.append("%s: level must be both, resident or ms3" % comp.get("id"))
        for field in ("verdict", "computedAtReview"):
            if (comp.get("review") or {}).get(field) not in (None, "yes", "partial", "gap"):
                out.append("%s: review.%s must be yes, partial or gap" % (comp.get("id"), field))

    def codes(where, value):
        if not isinstance(value, list) or not value:
            out.append("%s: needs a non-empty list of competency codes" % where)
            return
        for code in value:
            if code not in known:
                out.append("%s: unknown competency code %r" % (where, code))
        if len(set(value)) != len(value):
            out.append("%s: a competency code is repeated" % where)

    untagged = (cmap.get("untagged") or {}).get("pages") or {}
    for source, entry in (tags.get("pages") or {}).items():
        where = "tags.pages[%s]" % source
        if source not in world["shipped"]:
            out.append("%s: not a shipped page source (renamed or removed?)" % where)
        if source in untagged:
            out.append("%s: also listed under untagged.pages" % where)
        roles = entry.get("roles") if isinstance(entry, dict) else None
        if not isinstance(roles, list) or not roles or any(r not in ROLES for r in roles):
            out.append("%s: roles must be a non-empty list drawn from %s" % (where, "/".join(ROLES)))
        codes(where, entry.get("competencies") if isinstance(entry, dict) else None)
    for source, reason in untagged.items():
        if source not in world["shipped"]:
            out.append("untagged.pages[%s]: not a shipped page source" % source)
        if not isinstance(reason, str) or not reason.strip():
            out.append("untagged.pages[%s]: needs a reason" % source)
    for key in CASE_SOURCES:
        for case_id, value in (tags.get(key) or {}).items():
            where = "tags.%s[%s]" % (key, case_id)
            if case_id not in world["cases"][key]:
                out.append("%s: no such case in its registry" % where)
            codes(where, value)
    for key in ("caseJourneys", "assessmentForms"):
        for rel, value in (tags.get(key) or {}).items():
            where = "tags.%s[%s]" % (key, rel)
            if not os.path.isfile(os.path.join(root, rel)):
                out.append("%s: file does not exist" % where)
            codes(where, value)
    for qid, value in (tags.get("questions") or {}).items():
        where = "tags.questions[%s]" % qid
        if qid not in world["questions"]:
            out.append("%s: no such question in question_bank.json" % where)
        codes(where, value)
    return out


def not_yet_tagged(cmap, world):
    tags = cmap["tags"]
    pages = tags.get("pages") or {}
    skipped = (cmap.get("untagged") or {}).get("pages") or {}
    out = {
        "pages": sorted(s for s in world["shipped"] if s not in pages and s not in skipped),
        "questions": sorted(
            q for q, meta in world["questions"].items()
            if not meta["retired"] and q not in (tags.get("questions") or {})
        ),
    }
    for key in CASE_SOURCES:
        out[key] = sorted(c for c in world["cases"][key] if c not in (tags.get(key) or {}))
    return out


def _verdict(legs):
    count = sum(1 for leg in legs if leg)
    return "yes" if count == 3 else ("partial" if count else "gap")


def coverage(cmap, world):
    """One row per competency, with the evidence for each leg on each site."""
    tags = cmap["tags"]
    rows = []
    for comp in cmap["competencies"]:
        cid = comp["id"]
        evidence = {site: {role: [] for role in ROLES} for site in SITES}
        for source, entry in (tags.get("pages") or {}).items():
            if cid not in entry["competencies"] or source not in world["shipped"]:
                continue
            for site in world["shipped"][source]["sites"]:
                if site in evidence:
                    for role in entry["roles"]:
                        evidence[site][role].append(source)
        for key in CASE_SOURCES:
            for case_id, value in (tags.get(key) or {}).items():
                if cid in value:
                    for site in world["cases"][key].get(case_id, ()):
                        evidence[site]["practice"].append("%s:%s" % (key, case_id))
        for rel, value in (tags.get("caseJourneys") or {}).items():
            if cid in value:
                for site in SITES:
                    evidence[site]["practice"].append(rel)
        for rel, value in (tags.get("assessmentForms") or {}).items():
            if cid in value:
                for site in SITES:
                    evidence[site]["assess"].append(rel)
        tagged_q = [q for q, value in (tags.get("questions") or {}).items()
                    if cid in value and q in world["questions"]
                    and not world["questions"][q]["retired"]]
        signed_q = [q for q in tagged_q if world["questions"][q]["signed"]]
        sites = {}
        for site in SITES:
            ev = evidence[site]
            assessed = bool(ev["assess"]) or len(signed_q) >= ASSESS_MIN_QUESTIONS
            sites[site] = {
                "teach": sorted(set(ev["teach"])),
                "practice": sorted(set(ev["practice"])),
                "assess": sorted(set(ev["assess"])),
                "verdict": _verdict((ev["teach"], ev["practice"], assessed)),
            }
        review = comp.get("review") or {}
        # A resident-level competency is judged on the resident site only.
        judged = ("res",) if comp.get("level") == "resident" else SITES
        best = "yes" if all(sites[s]["verdict"] == "yes" for s in judged) else (
            "gap" if all(sites[s]["verdict"] == "gap" for s in judged) else "partial")
        rows.append({
            "id": cid,
            "title": comp.get("title", ""),
            "level": comp.get("level"),
            "researchRank": comp.get("researchRank"),
            "sites": sites,
            "questions": {"tagged": len(tagged_q), "signedOff": len(signed_q)},
            "computed": best,
            "reviewed": review.get("verdict"),
            "reviewGap": review.get("gap", ""),
            "reviewedAt": review.get("reviewedAt"),
            # The computed verdict as it stood when a person last reviewed the row. A
            # difference from today's is news: tags or shipped pages changed underneath
            # the review. A difference between computed and reviewed alone is not: the
            # reviewer saw the same tags and judged the content thin (or sufficient).
            "changedSinceReview": review.get("computedAtReview") not in (None, best),
        })
    return rows


def render(rows, missing, findings):
    lines = ["# Competency coverage", ""]
    lines.append("Rebuilt from `competency_map.json` and what ships. Rule: covered (yes) means "
                 "a teaching page, a practice surface and an assessment (a form, or at least "
                 "%d signed-off quiz items). Partial means one or two. Gap means none."
                 % ASSESS_MIN_QUESTIONS)
    lines.append("")
    tally = {}
    for row in rows:
        tally[row["computed"]] = tally.get(row["computed"], 0) + 1
    lines.append("**Computed:** %d yes, %d partial, %d gap. **Rows whose computed verdict has "
                 "changed since they were last reviewed:** %d."
                 % (tally.get("yes", 0), tally.get("partial", 0), tally.get("gap", 0),
                    sum(1 for r in rows if r["changedSinceReview"])))
    lines += ["", "| Code | Competency | Rank | Students T/P/A | Residents T/P/A | Quiz items "
              "(signed off / tagged) | Computed | Reviewed | |", "|---|---|---|---|---|---|---|---|---|"]

    def cell(row, site):
        if site == "ms3" and row["level"] == "resident":
            return "resident-level"
        s = row["sites"][site]
        return "%d / %d / %d (%s)" % (len(s["teach"]), len(s["practice"]), len(s["assess"]),
                                      s["verdict"])

    for row in rows:
        lines.append("| %s | %s | %s | %s | %s | %d / %d | %s | %s | %s |" % (
            row["id"], row["title"], row["researchRank"] or "", cell(row, "ms3"),
            cell(row, "res"), row["questions"]["signedOff"], row["questions"]["tagged"],
            row["computed"], row["reviewed"] or "not reviewed",
            "changed since review" if row["changedSinceReview"] else ""))
    lines += ["", "T/P/A = number of teaching pages / practice surfaces / assessment forms. "
              "Quiz items count toward assessment on both sites."]

    open_rows = [r for r in rows if r["computed"] != "yes" or r["reviewed"] not in (None, "yes")]
    if open_rows:
        lines += ["", "## Open rows", ""]
        for row in sorted(open_rows, key=lambda r: (r["researchRank"] or 999, r["id"])):
            lacking = []
            for site in SITES:
                if site == "ms3" and row["level"] == "resident":
                    continue
                s = row["sites"][site]
                gaps = [name for name, have in (
                    ("teaching", s["teach"]), ("practice", s["practice"]),
                    ("assessment", s["assess"] or row["questions"]["signedOff"]
                     >= ASSESS_MIN_QUESTIONS)) if not have]
                if gaps:
                    lacking.append("%s lack %s" % (SITE_LABEL[site].lower(), " and ".join(gaps)))
            note = "; ".join(lacking) if lacking else "all three legs are tagged"
            lines.append("- **%s %s** (rank %s). Computed: %s. Reviewed %s: %s. %s"
                         % (row["id"], row["title"], row["researchRank"] or "none", note,
                            row["reviewedAt"] or "never", row["reviewed"] or "not reviewed",
                            row["reviewGap"]))

    total = sum(len(v) for v in missing.values())
    lines += ["", "## Not yet tagged (%d)" % total, ""]
    if not total:
        lines.append("Nothing. Every shipped page, case and live quiz item is either tagged or "
                     "listed with a reason under `untagged`.")
    for key, items in missing.items():
        for item in items:
            lines.append("- %s: `%s`" % (key, item))
    if findings:
        lines += ["", "## Map errors (%d)" % len(findings), ""]
        lines += ["- " + f for f in findings]
    return "\n".join(lines) + "\n"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--root", default=ROOT)
    parser.add_argument("--json", action="store_true")
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args(argv)
    try:
        cmap = _load(args.root, MAP_PATH)
        world = load_world(args.root)
    except Exception as exc:  # exit 2 blocks like exit 1, but says "could not check"
        print("competency_coverage: could not check: %s" % exc, file=sys.stderr)
        return 2
    findings = integrity(cmap, world, args.root)
    if findings and (args.check or args.strict):
        for finding in findings:
            print("competency_map: " + finding, file=sys.stderr)
        return 1
    if findings:
        # A broken map cannot be joined safely; report the errors and stop.
        print(render([], {}, findings))
        return 1
    missing = not_yet_tagged(cmap, world)
    total = sum(len(v) for v in missing.values())
    if args.check or args.strict:
        print("competency_map: %d competencies, map is consistent, %d shipped item(s) not yet "
              "tagged" % (len(cmap["competencies"]), total))
        if args.strict and total:
            for key, items in missing.items():
                for item in items:
                    print("competency_map: not yet tagged: %s %s" % (key, item), file=sys.stderr)
            return 1
        return 0
    rows = coverage(cmap, world)
    if args.json:
        print(json.dumps({"rows": rows, "notYetTagged": missing}, indent=1, sort_keys=True))
    else:
        print(render(rows, missing, findings))
    return 0


if __name__ == "__main__":
    sys.exit(main())
