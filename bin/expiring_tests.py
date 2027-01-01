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
Needs libfaketime for gates and node (apt install faketime, or pip install libfaketime).
"""

from __future__ import annotations

import argparse
import glob
import json
import os
import re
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
FAKETIME = (
    "/usr/lib/*/faketime/libfaketime.so.1",
    "/usr/lib/faketime/libfaketime.so.1",
    sys.prefix + "/lib/python*/site-packages/libfaketime/vendor/libfaketime/src/libfaketime.so.1",
)


class CouldNotCheck(RuntimeError):
    """The suite did not run to a readable result, so it proves nothing."""


def faketime_library():
    for pattern in FAKETIME:
        for path in sorted(glob.glob(pattern)):
            return path
    raise CouldNotCheck("libfaketime is not installed")


def faked_env(days, state_dir):
    """The environment that moves `date`, Python and Node ahead together."""
    env = dict(os.environ)
    env.update({
        "LD_PRELOAD": faketime_library(), "FAKETIME": f"+{days}d",
        "DONT_FAKE_MONOTONIC": "1",      # timeouts keep their real length
        "FAKETIME_DISABLE_SHM": "1",     # parallel children otherwise collide on a shared semaphore
        "XDG_STATE_HOME": str(state_dir),  # the gate's ledger must not record a run from the future
    })
    return env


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
    """Outcomes by (file, test), from bin/node_outcomes.mjs."""
    rows = [json.loads(line) for line in text.splitlines() if line.startswith("{")]
    if len(rows) < 2 or rows[-1] != {"end": True}:
        raise CouldNotCheck("the node suite stopped before its end")
    failed, passed = set(), set()
    for row in rows[:-1]:
        path = os.path.relpath(row["file"], REPO) if row.get("file") else "?"
        # A file that breaks while loading fails under its own name; otherwise the file itself loaded.
        name = "(the whole file)" if os.path.abspath(REPO / row["name"]) == row.get("file") else row["name"]
        passed.add((path, "(the whole file)"))
        if row["counts"]:
            (passed if row["ok"] else failed).add((path, name))
    return finished(failed, passed, code, "the node suite")


def run_node(days, only=None):
    files = sorted({path for path, _ in only}) if only else [
        str(Path(p).relative_to(REPO)) for g in NODE_FILES for p in sorted(glob.glob(str(REPO / g)))]
    with tempfile.TemporaryDirectory() as state:
        done = subprocess.run(["node", "--test", f"--test-reporter={REPO / 'bin' / 'node_outcomes.mjs'}", *files],
                              cwd=REPO, env=faked_env(days, state), capture_output=True, text=True)
    return parse_node(done.stdout, done.returncode)


def parse_gates(text, code):
    """Outcomes by ("gate", step) from verify.sh. The node steps are the node suite's job."""
    if not re.search(r"^(PUSH-TIER PASS|FAILED \(\d+\): )", text, re.M):
        raise CouldNotCheck("the local gate stopped before its summary line")
    # verify.sh prints a step's name in a 42-character column, and a longer name runs on past it.
    failed = {("gate", name[:42].rstrip()) for name in re.findall(r"^  FAIL  (.*?)\s+\(exit \d+\)", text, re.M)}
    failed |= {("gate", name.rstrip() + " (temp-dir leak)") for name in re.findall(r"^  LEAK  (.{1,42})", text, re.M)}
    passed = {("gate", name.rstrip()) for name in re.findall(r"^  PASS  (.{1,42})", text, re.M)}
    run = finished(failed, passed, code, "the local gate")
    return Run({t for t in run.failed if not t[1].startswith("node --test")}, run.passed)


def run_gates(days, only=None):
    with tempfile.TemporaryDirectory() as state:
        done = subprocess.run(["bash", "bin/verify.sh", "--push"], cwd=REPO,
                              env=faked_env(days, state), capture_output=True, text=True)
    return parse_gates(done.stdout, done.returncode)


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

    def row(name, ok=True, counts=True):
        return json.dumps({"file": str(REPO / "tests/a.test.mjs"), "name": name, "ok": ok, "counts": counts})
    end, where, whole = '{"end":true}', "tests/a.test.mjs", "(the whole file)"
    node = "\n".join([row("old date", ok=False), row("fine"), row("skipped", counts=False),
                      row("parent", ok=False, counts=False), end])
    assert parse_node(node, 1) == Run({(where, "old date")}, {(where, "fine"), (where, whole)})
    assert parse_node("\n".join([row(where, ok=False), end]), 1) == Run({(where, whole)}, set())
    assert refused(parse_node, row("fine"), 0), "a node run cut short is not a pass"
    assert refused(parse_node, "\n".join([row("fine"), end]), 1), "an unexplained error is not a pass"
    gate = [f"  PASS  {'config health':<42} fine", f"  FAIL  {'review cadence':<42} (exit 1)", "  FAIL  node --test tests/*  (exit 1)"]
    assert parse_gates("\n".join([*gate, "FAILED (2): review cadence, node"]), 1) == Run(
        {("gate", "review cadence")}, {("gate", "config health")})
    assert refused(parse_gates, gate[0], 0), "a gate run cut short is not a pass"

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
        except CouldNotCheck as exc:
            blocked.append(f"{name}: COULD NOT CHECK — {exc}")
    lines, found = report_lines(results, args.days)
    text = "\n".join([*lines, *blocked])
    print(text)
    if args.out:
        args.out.write_text(text + "\n", encoding="utf-8")
    return 2 if blocked else 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
