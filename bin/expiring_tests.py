#!/usr/bin/env python3
"""Which tests will start failing soon, only because the date changed?

On 2027-01-01 a browser test that used "2027-01-01" as its future date expired, and every pull
request in the repo went red until it was fixed. This runs the suites with the clock set ahead, so
the next one is found weeks before it blocks anything.

    python3 bin/expiring_tests.py                     # 60 days ahead, every suite
    python3 bin/expiring_tests.py --suite node        # one suite: gates | node | browser
    python3 bin/expiring_tests.py --self-test

How it decides. Each suite runs 60 days ahead. Anything that fails is run again with the same clock
tool set to today:
  fails ahead, passes today    WILL EXPIRE, if it fails ahead again (a chance failure would not).
                               It is then tried at 1, 7, 14 and 30 days, to say when.
  anything else today          CAN'T TELL: broken already, upset by the clock tool, or skipped.
                               Listed, never an alarm.
A suite that stops early, or ends in an error that no test explains, is never read as clean.

Suites: gates = bin/verify.sh --push; node = the root and faculty-console node tests, by test name;
browser = the two site crawls in tests/smoke, which need both sites built and served (see
maintenance-expiring-tests.yml).

Exit 0 nothing expires; 1 something will; 2 a suite could not be read (never a pass).
Needs the `faketime` command for gates and node (apt install faketime).
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import NamedTuple

REPO = Path(__file__).resolve().parents[1]
SMOKE = REPO / "tests" / "smoke"
TODAY = 0
PROBE_DAYS = (1, 7, 14, 30)
NODE_FILES = ("tests/*.test.mjs", "faculty-console/*.test.mjs")
BROWSER_PROJECTS = ("nav-ms3", "nav-res")
# Files whose subject is how old a file is. They compare the shifted clock with real file timestamps,
# so a failure ahead of time says nothing about the date. Always "can't tell".
READS_FILE_AGES = {"tests/coordination-report.test.mjs"}

class CouldNotCheck(RuntimeError):
    """The suite did not run to a readable result, so it proves nothing."""


def run_shifted(days, command, state_dir):
    """Run a command, and everything it starts, with `date`, Python, Node and bash moved ahead.

    The faketime command, not LD_PRELOAD alone: it holds the shared clock open until the whole run
    ends. Preloaded alone, the first subshell to exit deletes that clock and later steps die at random.
    """
    if not shutil.which("faketime"):
        raise CouldNotCheck("the faketime command is not installed")
    # Timeouts keep their real length, and the gate's own ledger must not record a run from the future.
    return subprocess.run(["faketime", "--exclude-monotonic", "-f", f"+{days}d", *command], cwd=REPO,
                          env={**os.environ, "XDG_STATE_HOME": str(state_dir)}, capture_output=True, text=True)


class Run(NamedTuple):
    """What one run proved. A test in neither set was skipped or never ran, which proves nothing."""
    failed: set
    passed: set


def finished(failed, passed, code, what):
    """The run as a Run, or CouldNotCheck when its exit code and its named failures disagree."""
    if bool(code) != bool(failed):
        raise CouldNotCheck(f"{what} ended with code {code} and {len(failed)} named failure(s)")
    return Run(failed, passed - failed)


def parse_node(text, code):
    """Outcomes by (file, "line: test"), from bin/node_outcomes.mjs."""
    rows = [json.loads(line) for line in text.splitlines() if line.startswith("{")]
    if not rows or rows[-1] != {"end": True}:
        raise CouldNotCheck("the node suite stopped before its end")
    failed, passed, loaded = set(), set(), set()
    for row in rows[:-1]:
        path = os.path.relpath(row["file"], REPO) if row.get("file") else "?"
        loaded.add((path, "(the whole file)"))
        if row["counts"]:
            # A file that breaks while loading fails under its own name.
            whole = os.path.abspath(REPO / row["name"]) == row.get("file")
            (passed if row["ok"] else failed).add((path, "(the whole file)" if whole else f"{row['line']}: {row['name']}"))
    if not failed and not passed:
        raise CouldNotCheck("no node test ran")
    return finished(failed, passed | loaded, code, "the node suite")


def run_node(days, only=None):
    files = sorted({path for path, _ in only}) if only else [
        str(Path(p).relative_to(REPO)) for g in NODE_FILES for p in sorted(glob.glob(str(REPO / g)))]
    with tempfile.TemporaryDirectory() as state:
        done = run_shifted(days, ["node", "--test", f"--test-reporter={REPO / 'bin' / 'node_outcomes.mjs'}", *files], state)
    return parse_node(done.stdout, done.returncode)


def parse_gates(ledger):
    """Outcomes by ("gate", step), from the ledger verify.sh writes. The node steps are the node suite's job.

    A step that only leaves temporary files behind passed: that has nothing to do with the date.
    """
    rows = [json.loads(line) for line in ledger.splitlines()]
    steps = [row for row in rows if row["type"] == "step"]
    if not steps or rows[-1]["type"] != "run" or rows[-1]["steps"] != len(steps):
        raise CouldNotCheck("the local gate stopped before its end")
    failed = {("gate", row["step"]) for row in steps if row["exit"]}
    passed = {("gate", row["step"]) for row in steps} - failed
    return Run({test for test in failed if not test[1].startswith("node --test")}, passed)


def run_gates(days, only=None):
    with tempfile.TemporaryDirectory() as state:
        run_shifted(days, ["bash", "bin/verify.sh", "--push"], state)
        ledger = Path(state) / "clerkship" / "verify-ledger.jsonl"
        if not ledger.is_file():
            raise CouldNotCheck("the local gate wrote no ledger")
        return parse_gates(ledger.read_text(encoding="utf-8"))


def parse_browser(report, code):
    """Outcomes by (file:line, project + title), from Playwright's JSON report."""
    if report.get("errors"):
        raise CouldNotCheck("Playwright stopped on an error: " + report["errors"][0].get("message", "")[:200])
    failed, passed = set(), set()

    def walk(suite, titles):
        for spec in suite.get("specs", []):
            for test in spec.get("tests", []):
                title = " › ".join([*titles, spec["title"]])
                key = (f"{spec['file']}:{spec['line']}", f"[{test['projectName']}] {title}")
                if test.get("status") == "unexpected":
                    failed.add(key)
                elif test.get("status") in ("expected", "flaky"):
                    passed.add(key)
        for child in suite.get("suites", []):
            walk(child, titles if child["title"] == child.get("file") else [*titles, child["title"]])

    for suite in report.get("suites", []):
        walk(suite, [])
    if not failed and not passed:
        raise CouldNotCheck("no browser test ran")
    return finished(failed, passed, code, "the browser suite")


def run_browser(days, only=None):
    with tempfile.TemporaryDirectory() as out:
        path = Path(out) / "report.json"
        env = {**os.environ, "CLOCK_AHEAD_DAYS": str(days), "PLAYWRIGHT_JSON_OUTPUT_NAME": str(path),
               "NODE_OPTIONS": f"--import {REPO / 'bin' / 'clock_ahead.mjs'}"}
        done = subprocess.run(["npx", "playwright", "test", "--retries=1", "--max-failures=0", "--reporter=json",
                               *[f"--project={p}" for p in BROWSER_PROJECTS],
                               *sorted({where for where, _ in only or ()})],
                              cwd=SMOKE, env=env, capture_output=True, text=True)
        if not path.is_file():
            raise CouldNotCheck("Playwright wrote no report")
        report = json.loads(path.read_text(encoding="utf-8"))
    run = parse_browser(report, done.returncode)
    if not only and not run.passed:
        raise CouldNotCheck("no browser test passed, so the sites were probably not being served")
    return run


SUITES = {"gates": run_gates, "node": run_node, "browser": run_browser}


def examine(run, days):
    """(expiring: {test: first failing probe day}, unclear: {test}) for one suite."""
    ahead = run(days).failed
    unclear = {test for test in ahead if test[0] in READS_FILE_AGES}
    suspects = ahead - unclear
    if suspects:
        unclear |= suspects - run(TODAY, suspects).passed
        suspects -= unclear
    if suspects:  # once more at the same date: a test that failed once by chance has not expired
        again = run(days, suspects)
        unclear |= suspects - again.failed - again.passed
        suspects &= again.failed
    expiring = {test: days for test in suspects}
    for probe in sorted((d for d in PROBE_DAYS if d < days), reverse=True):
        if not expiring:
            break
        for test in run(probe, set(expiring)).failed & set(expiring):
            expiring[test] = probe
    return expiring, unclear


def report_lines(results, days):
    lines, found = [], 0
    for name, (expiring, unclear) in results.items():
        found += len(expiring)
        lines.append(f"{name}: {len(expiring)} will expire within {days} days, {len(unclear)} can't tell")
        for (where, test), when in sorted(expiring.items(), key=lambda item: (item[1], item[0])):
            lines.append(f"  WILL EXPIRE within {when} day{'s' if when > 1 else ''}: {where} — {test}")
        for where, test in sorted(unclear):
            lines.append(f"  can't tell: {where} — {test}")
    return lines, found


def self_test():
    def refused(parse, *args):
        try:
            parse(*args)
        except CouldNotCheck:
            return True
        return False

    def row(name, ok=True, counts=True, line=7):
        return json.dumps({"file": str(REPO / "tests/a.test.mjs"), "line": line, "name": name, "ok": ok, "counts": counts})
    end, where, whole = '{"end":true}', "tests/a.test.mjs", "(the whole file)"
    node = "\n".join([row("old date", ok=False), row("old date", line=9), row("skipped", counts=False),
                      row("parent", ok=False, counts=False), end])
    assert parse_node(node, 1) == Run({(where, "7: old date")}, {(where, "9: old date"), (where, whole)})
    assert parse_node("\n".join([row(where, ok=False), end]), 1) == Run({(where, whole)}, set())
    assert refused(parse_node, row("fine"), 0), "a node run cut short is not a pass"
    assert refused(parse_node, "\n".join([row("fine"), end]), 1), "an unexplained error is not a pass"
    assert refused(parse_node, "\n".join([row("skipped", counts=False), end]), 0), "nothing but skips is not a pass"
    steps = [{"type": "step", "step": name, "exit": code, "leak": leak} for name, code, leak in (
        ("unit — config health", 0, True), ("unit — review cadence", 1, False), ("node --test tests/*", 1, False))]
    gate = "\n".join(json.dumps(line) for line in [*steps, {"type": "run", "steps": 3, "failed": 3}])
    assert parse_gates(gate) == Run({("gate", "unit — review cadence")}, {("gate", "unit — config health")})
    assert refused(parse_gates, json.dumps(steps[0])), "a gate run cut short is not a pass"

    def browser(status, **more):
        spec = {"title": "t", "file": "a.spec.js", "line": 9, "tests": [{"status": status, "projectName": "nav-ms3"}]}
        return {"suites": [{"title": "a.spec.js", "file": "a.spec.js", "suites": [
            {"title": "group", "file": "a.spec.js", "specs": [spec]}]}], **more}
    key = {("a.spec.js:9", "[nav-ms3] group › t")}
    assert parse_browser(browser("unexpected"), 1) == Run(key, set())
    assert parse_browser(browser("expected"), 0) == Run(set(), key)
    assert refused(parse_browser, browser("expected", errors=[{"message": "timed out"}]), 1)
    assert refused(parse_browser, browser("expected"), 1) and refused(parse_browser, browser("skipped"), 0)

    # Four tests: one fails from day 10 on, one from tomorrow, one on any run, one ahead but is skipped today.
    asked, every = [], {("f", "dated"), ("f", "tomorrow"), ("f", "broken"), ("f", "skipped")}

    def fake(days, only=None):
        asked.append(days)
        failed = {("f", "broken")} | ({("f", "tomorrow"), ("f", "skipped")} if days >= 1 else set())
        failed |= {("f", "dated")} if days >= 10 else set()
        return Run(failed, every - failed - ({("f", "skipped")} if days == 0 else set()))
    assert examine(fake, 60) == ({("f", "dated"): 14, ("f", "tomorrow"): 1}, {("f", "broken"), ("f", "skipped")})
    assert asked == [60, 0, 60, 30, 14, 7, 1]
    assert examine(lambda days, only=None: Run(set(), every), 60) == ({}, set())
    chance = {("f", "chance")}
    once = iter([Run(chance, set()), Run(set(), chance), Run(set(), chance)])
    assert examine(lambda days, only=None: next(once), 60) == ({}, set()), "a chance failure is not an expiry"
    aged = {(sorted(READS_FILE_AGES)[0], "t")}
    assert examine(lambda days, only=None: Run(aged, set()), 60) == ({}, aged)
    assert all((REPO / path).is_file() for path in READS_FILE_AGES), "READS_FILE_AGES names a missing file"
    lines, found = report_lines({"node": ({("f", "dated"): 14}, {("f", "touchy")})}, 60)
    assert found == 1 and "WILL EXPIRE within 14 days: f — dated" in lines[1] and "can't tell: f — touchy" in lines[2]
    print("self-test: OK — cut-short and unexplained runs refused, expiry separated from broken, skipped and chance failures")


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--days", type=int, default=60)
    parser.add_argument("--suite", action="append", choices=sorted(SUITES), help="default: all three")
    parser.add_argument("--out", type=Path, help="also write the report here")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    if args.days <= TODAY:
        parser.error("--days must be at least 1")
    results, blocked = {}, []
    for name in args.suite or SUITES:
        try:
            results[name] = examine(SUITES[name], args.days)
        except (CouldNotCheck, ValueError, KeyError, TypeError) as exc:  # the rest: output that did not parse
            blocked.append(f"{name}: COULD NOT CHECK — {type(exc).__name__}: {exc}")
    lines, found = report_lines(results, args.days)
    text = "\n".join([*lines, *blocked])
    print(text)
    if args.out:
        args.out.write_text(text + "\n", encoding="utf-8")
    return 2 if blocked else 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
