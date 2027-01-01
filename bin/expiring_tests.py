#!/usr/bin/env python3
"""Which tests will start failing soon, only because the date changed?

On 2027-01-01 a browser test that used "2027-01-01" as its future date expired, and every pull
request in the repo went red until it was fixed. This runs the suites with the clock set ahead, so
the next one is found weeks before it blocks anything.

    python3 bin/expiring_tests.py                     # 60 days ahead, every suite
    python3 bin/expiring_tests.py --suite node        # one suite: gates | node | browser
    python3 bin/expiring_tests.py --self-test

How it decides. Each suite runs 60 days ahead. Anything that fails is run again one day ahead:
  fails at 60 days, passes at 1    WILL EXPIRE, if it fails at 60 again (a chance failure would not).
                                   It is then tried at 7, 14 and 30 days, to say when.
  fails at both                    CAN'T TELL. The shifted clock itself upsets it. Never an alarm.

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

REPO = Path(__file__).resolve().parents[1]
SMOKE = REPO / "tests" / "smoke"
CONTROL_DAYS = 1
PROBE_DAYS = (7, 14, 30)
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


def parse_tap(text):
    """{(file, test)} that failed, from node's TAP output. A parent that only relays a failed child is skipped."""
    if not re.search(r"^# tests [1-9]", text, re.M):
        raise CouldNotCheck("the node suite printed no test count")
    failed = set()
    for match in re.finditer(r"^( *)not ok \d+ - ([^\n]*)\n\1  ---\n(.*?)^\1  \.\.\.$", text, re.M | re.S):
        name, detail = match.group(2).strip(), match.group(3)
        if "failureType: 'subtestsFailed'" in detail:
            continue
        where = re.search(r"location: '(.*?):\d+:\d+'", detail)
        path = os.path.relpath(where.group(1), REPO) if where else "?"
        failed.add((path, name))
    return failed


def run_node(days, only=None):
    files = sorted({path for path, _ in only}) if only else [
        str(Path(p).relative_to(REPO)) for g in NODE_FILES for p in sorted(glob.glob(str(REPO / g)))]
    with tempfile.TemporaryDirectory() as state:
        done = subprocess.run(["node", "--test", "--test-reporter=tap", *files], cwd=REPO,
                              env=faked_env(days, state), capture_output=True, text=True)
    return parse_tap(done.stdout)


def parse_gates(text):
    """{("gate", step)} that failed in verify.sh. The node steps are the node suite's job."""
    if len(re.findall(r"^  PASS  ", text, re.M)) < 20:
        raise CouldNotCheck("the local gate did not run")
    failed = re.findall(r"^  FAIL  (.*?)\s+\(exit \d+\)", text, re.M)
    return {("gate", name) for name in failed if not name.startswith("node --test")}


def run_gates(days, only=None):
    with tempfile.TemporaryDirectory() as state:
        done = subprocess.run(["bash", "bin/verify.sh", "--push"], cwd=REPO,
                              env=faked_env(days, state), capture_output=True, text=True)
    return parse_gates(done.stdout)


def parse_browser(report):
    """{(file:line, project + title)} that failed, from Playwright's JSON report."""
    stats = report.get("stats") or {}
    if not stats.get("expected"):
        raise CouldNotCheck("no browser test passed, so the sites were probably not being served")
    failed = set()

    def walk(suite, titles):
        for spec in suite.get("specs", []):
            for test in spec.get("tests", []):
                if test.get("status") == "unexpected":
                    title = " › ".join([*titles, spec["title"]])
                    failed.add((f"{spec['file']}:{spec['line']}", f"[{test['projectName']}] {title}"))
        for child in suite.get("suites", []):
            walk(child, titles if child["title"] == child.get("file") else [*titles, child["title"]])

    for suite in report.get("suites", []):
        walk(suite, [])
    return failed


def run_browser(days, only=None):
    with tempfile.TemporaryDirectory() as out:
        path = Path(out) / "report.json"
        env = {**os.environ, "CLOCK_AHEAD_DAYS": str(days), "PLAYWRIGHT_JSON_OUTPUT_NAME": str(path),
               "NODE_OPTIONS": f"--import {REPO / 'bin' / 'clock_ahead.mjs'}"}
        subprocess.run(["npx", "playwright", "test", "--retries=1", "--reporter=json",
                        *[f"--project={p}" for p in BROWSER_PROJECTS],
                        *sorted({where for where, _ in only or ()})],
                       cwd=SMOKE, env=env, capture_output=True, text=True)
        if not path.is_file():
            raise CouldNotCheck("Playwright wrote no report")
        report = json.loads(path.read_text(encoding="utf-8"))
    if only and not (report.get("stats") or {}).get("expected"):
        # A re-run of failures alone may have no pass at all; it still has to have run something.
        if not (report.get("stats") or {}).get("unexpected"):
            raise CouldNotCheck("the re-run selected no browser test")
        report["stats"]["expected"] = 1
    return parse_browser(report)


SUITES = {"gates": run_gates, "node": run_node, "browser": run_browser}


def examine(run, days):
    """(expiring: {test: first failing probe day}, unclear: {test}) for one suite."""
    ahead = run(days)
    if not ahead:
        return {}, set()
    unclear = {test for test in ahead if test[0] in READS_FILE_AGES}
    if ahead - unclear:
        unclear |= ahead & run(CONTROL_DAYS, ahead - unclear)
    expiring = {test: days for test in ahead - unclear}
    if expiring:  # once more at the same date: a test that failed once by chance has not expired
        again = run(days, set(expiring))
        expiring = {test: days for test in expiring if test in again}
    for probe in sorted((d for d in PROBE_DAYS if CONTROL_DAYS < d < days), reverse=True):
        if not expiring:
            break
        for test in run(probe, set(expiring)) & set(expiring):
            expiring[test] = probe
    return expiring, unclear


def report_lines(results, days):
    lines, found = [], 0
    for name, (expiring, unclear) in results.items():
        found += len(expiring)
        lines.append(f"{name}: {len(expiring)} will expire within {days} days, {len(unclear)} can't tell")
        for (where, test), when in sorted(expiring.items(), key=lambda item: (item[1], item[0])):
            lines.append(f"  WILL EXPIRE within {when} days: {where} — {test}")
        for where, test in sorted(unclear):
            lines.append(f"  can't tell: {where} — {test}")
    return lines, found


def self_test():
    tap = ("TAP version 13\nnot ok 1 - old date\n  ---\n  location: '%s/tests/a.test.mjs:3:1'\n"
           "  failureType: 'testCodeFailure'\n  ...\nok 2 - fine\n  ---\n  duration_ms: 1\n  ...\n"
           "not ok 3 - parent\n  ---\n  failureType: 'subtestsFailed'\n  ...\n# tests 3\n") % REPO
    assert parse_tap(tap) == {("tests/a.test.mjs", "old date")}
    gate = "\n".join(["  PASS  step"] * 20 + ["  FAIL  review cadence      (exit 1)", "  FAIL  node --test tests/*  (exit 1)"])
    assert parse_gates(gate) == {("gate", "review cadence")}
    spec = {"title": "t", "file": "a.spec.js", "line": 9, "tests": [{"status": "unexpected", "projectName": "nav-ms3"}]}
    browser = {"stats": {"expected": 1}, "suites": [{"title": "a.spec.js", "file": "a.spec.js", "suites": [
        {"title": "group", "file": "a.spec.js", "specs": [spec]}]}]}
    assert parse_browser(browser) == {("a.spec.js:9", "[nav-ms3] group › t")}
    for parse, empty in ((parse_tap, ""), (parse_gates, "  PASS  one"), (parse_browser, {"suites": []})):
        try:
            parse(empty)
        except CouldNotCheck:
            continue
        raise AssertionError(f"{parse.__name__} read an empty run as a pass")
    # One test fails from day 10 on, one fails on any shifted clock, one never fails.
    asked = []

    def fake(days, only=None):
        asked.append(days)
        return {t for t in {("f", "dated"), ("f", "touchy")} if t[1] == "touchy" or days >= 10}
    assert examine(fake, 60) == ({("f", "dated"): 14}, {("f", "touchy")}) and asked == [60, 1, 60, 30, 14, 7]
    assert examine(lambda days, only=None: set(), 60) == ({}, set())
    once = iter([{("f", "chance")}, set(), set()])
    assert examine(lambda days, only=None: next(once), 60) == ({}, set()), "a chance failure is not an expiry"
    aged = {(sorted(READS_FILE_AGES)[0], "t")}
    assert examine(lambda days, only=None: aged if days > 20 else set(), 60) == ({}, aged)
    assert all((REPO / path).is_file() for path in READS_FILE_AGES), "READS_FILE_AGES names a missing file"
    lines, found = report_lines({"node": ({("f", "dated"): 14}, {("f", "touchy")})}, 60)
    assert found == 1 and "WILL EXPIRE within 14 days: f — dated" in lines[1] and "can't tell: f — touchy" in lines[2]
    print("self-test: OK — parsers, empty runs refused, expiry separated from clock-sensitive tests")


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--days", type=int, default=60)
    parser.add_argument("--suite", action="append", choices=sorted(SUITES), help="default: all three")
    parser.add_argument("--out", type=Path, help="also write the report here")
    parser.add_argument("--self-test", action="store_true")
    args = parser.parse_args()
    if args.self_test:
        return self_test()
    if args.days <= CONTROL_DAYS:
        parser.error(f"--days must be more than {CONTROL_DAYS}")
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
