#!/usr/bin/env python3
"""Evaluate freshness of scheduled GitHub Actions without assessing itself."""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

import yaml

# Dual-mode: this module runs both as a package (tests) and as a script (workflows).
try:  # package
    from .receipt_summary import BLOCKED_EXIT, classify, deferral, report
except ImportError:  # script - siblings are on sys.path
    from receipt_summary import BLOCKED_EXIT, classify, deferral, report


REPO_ROOT = Path(__file__).resolve().parents[3]
EXPECTATIONS = {
    "maintenance-sp-health-monitor.yml": 16,
    # The approved-head guard's sweep fires twice an hour; 3 h tolerates GitHub's dropped slots.
    "approved-head-guard.yml": 3,
    # Fires every 6 h; 14 h tolerates one missed slot before the heartbeat says so.
    "production-release-train.yml": 14,
    "maintenance-production-canary.yml": 30,
    "maintenance-release-watch.yml": 30,
    "maintenance-queue-runner.yml": 30,
    "maintenance-rotation-readiness.yml": 30,
    "ci.yml": 8 * 24,
    "maintenance-expiring-tests.yml": 8 * 24,
    "maintenance-governance-digest.yml": 8 * 24,
    "surveillance-link-monitor.yml": 8 * 24,
    "surveillance-citations.yml": 8 * 24,
    "surveillance-evidence-watch.yml": 8 * 24,
    "surveillance-firecrawl.yml": 8 * 24,
    "maintenance-monthly-review.yml": 35 * 24,
    "surveillance-guideline.yml": 35 * 24,
}
# The ONLY workflow allowed to declare a cron and go unwatched, because a
# heartbeat that reports on its own freshness cannot fail honestly: if it stops
# running it also stops saying so. Every other cron must appear in EXPECTATIONS,
# which scheduled_workflows_without_expectations() derives from the workflow
# directory rather than from this list -- a remembered list cannot notice a
# workflow nobody added to it. maintenance-queue-runner.yml ran daily from its
# creation until 2026-09-16 with no freshness window at all, and the test that
# was supposed to pin coverage restated this dict literally, so it agreed with
# the omission (docs/SILENT_SHRINK_CHECKLIST.md A1).
UNWATCHED_BY_DESIGN = {"maintenance-heartbeat.yml": "cannot assess its own freshness"}

# The cron each watched workflow is PINNED to. Deliberately a literal and not read
# from the workflow file: changing a schedule restarts activation, so this is the
# "what we last agreed to" side of that comparison. Its key set must equal
# EXPECTATIONS -- two hand-kept lists that must agree is how a workflow ends up in
# one and not the other, so test_the_two_watch_lists_cannot_drift pins the parity.
EXPECTED_CRONS = {
    "maintenance-sp-health-monitor.yml": "15 */12 * * *",
    "approved-head-guard.yml": "17,47 * * * *",
    "production-release-train.yml": "5 9,15,21 * * *",
    "maintenance-production-canary.yml": "20 9 * * *",
    "maintenance-release-watch.yml": "5 10 * * *",
    "maintenance-queue-runner.yml": "40 4 * * *",
    "maintenance-rotation-readiness.yml": "15 13 * * *",
    "ci.yml": "0 8 * * 0",
    "maintenance-expiring-tests.yml": "20 5 * * 0",
    "maintenance-governance-digest.yml": "30 12 * * 1",
    "surveillance-link-monitor.yml": "0 6 * * 1",
    "surveillance-citations.yml": "0 7 * * 1",
    "surveillance-evidence-watch.yml": "0 8 * * 1",
    "surveillance-firecrawl.yml": "30 6 * * 1",
    "maintenance-monthly-review.yml": "0 13 1 * *",
    "surveillance-guideline.yml": "0 6 1 * *",
}


def scheduled_workflows_without_expectations(workflows_dir=None):
    """Workflow files that declare a cron but have no freshness window.

    Derived from the directory, never from EXPECTATIONS, so adding a scheduled
    workflow without watching it is a failure rather than a silence.
    """
    directory = Path(workflows_dir or (REPO_ROOT / ".github" / "workflows"))
    unwatched = {}
    for path in sorted(directory.glob("*.y*ml")):
        try:
            document = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        except yaml.YAMLError as exc:
            raise HeartbeatError(f"{path.name}: unreadable workflow YAML") from exc
        triggers = document.get(True) or document.get("on") or {}
        if not isinstance(triggers, dict):
            continue
        schedule = triggers.get("schedule")
        if not isinstance(schedule, list) or not schedule:
            continue
        if not any(isinstance(entry, dict) and entry.get("cron") for entry in schedule):
            continue
        if path.name in EXPECTATIONS or path.name in UNWATCHED_BY_DESIGN:
            continue
        unwatched[path.name] = [
            entry.get("cron") for entry in schedule if isinstance(entry, dict)
        ]
    return unwatched
SAFE_REPOSITORY = re.compile(r"^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$")
SAFE_WORKFLOW = re.compile(r"^[A-Za-z0-9_.-]{1,128}\.ya?ml$")
SAFE_GIT_SHA = re.compile(r"^(?:[0-9a-f]{40}|[0-9a-f]{64})$")
MAX_API_BYTES = 2_000_000
MAX_RECEIPT_BYTES = 64_000
API_TIMEOUT_SECONDS = 20

# A heartbeat measures pulse, not health.
#
# `gate` records every reason a row is not clean, and the receipt keeps saying so.
# But the EXIT CODE answers a narrower question — is the schedule itself alive,
# and could this run evaluate it? — because that is the only question no other
# automation answers.
#
# This is the module's whole half of receipt_summary.classify's contract: the one
# state another watcher owns. `failed` means the workflow fired exactly on
# schedule and its run then failed. Real, and worth fixing — but
# automation-failure-escalation.yml watches all ten of these workflows on
# `workflow_run` and upserts one rolling issue for precisely this. A heartbeat
# that also fails on it reports nothing new and goes permanently red: on
# 2026-09-04 the canary recovered and the heartbeat stayed red for
# surveillance-citations.yml and surveillance-link-monitor.yml, whose
# `gh pr create` write-back has been failing since long before, and which the
# escalation was already tracking. Daily red for an already-tracked failure is
# how a monitor becomes wallpaper.
#
# Everything else this module can emit is its own by subtraction — `unavailable`
# (the runs could not be read), `provenance_unavailable` (a run could not be tied
# to the current definition), `stale` (it fired, but too long ago), `missing` (it
# never fired inside its window) — and so is any state added here later, which is
# why that list is a comment and not a second frozenset to keep in sync.
DELEGATED_STATES = frozenset({"failed"})

# Where the delegated rows are actually tracked, named in the deferral line so a
# reader can go look instead of assuming nobody is watching.
DELEGATED_WATCHER = "automation-failure-escalation.yml"

# ...and WHICH rows that watcher actually holds. A delegation is a claim about
# another workflow, so it can be false, and this one was.
#
# The escalation's `workflow_run` trigger lists every `maintenance-*` and
# `surveillance-*` workflow and nothing else — a coverage rule its own pin
# (tests/maintenance/test_escalation_issue.py) enforces. EXPECTATIONS below is
# wider than that: it also watches `ci.yml`, whose Sunday `0 8 * * 0` run is the
# clean-room release rehearsal. So between #531 and 2026-09-09 a scheduled CI
# run that fired on time and failed was deferred to a watcher that was not
# watching: the heartbeat exited 0, the escalation never fired, and a failing
# weekly release rehearsal surfaced nowhere. Before #531 the heartbeat caught it
# by going red itself.
#
# Deriving the set from the same prefix rule (rather than listing exceptions)
# means a workflow added to EXPECTATIONS is delegable only if it is the kind the
# escalation watches. DelegationHandoffTests resolves each filename to its
# `name:` and checks the escalation's real list both ways, so this cannot drift
# in either direction: a narrowed escalation fails the test, and so does an
# exclusion that is no longer justified.
ESCALATED_PREFIXES = ("maintenance-", "surveillance-")
ESCALATED_WORKFLOWS = frozenset(
    workflow_file
    for workflow_file in EXPECTATIONS
    if workflow_file.startswith(ESCALATED_PREFIXES)
)


class HeartbeatError(RuntimeError):
    """A workflow run or activation record could not be trusted."""


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        return None


def _utc_now():
    return datetime.now(timezone.utc)


def _as_utc(value):
    if not isinstance(value, datetime) or value.tzinfo is None:
        raise HeartbeatError("timestamp is not timezone-aware")
    return value.astimezone(timezone.utc)


def _parse_timestamp(value):
    if not isinstance(value, str) or not value or len(value) > 40:
        raise HeartbeatError("timestamp is invalid")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as exc:
        raise HeartbeatError("timestamp is invalid") from exc
    if parsed.tzinfo is None or parsed.utcoffset() != timedelta(0):
        raise HeartbeatError("timestamp is not UTC")
    return parsed.astimezone(timezone.utc)


def _parse_git_timestamp(value):
    if not isinstance(value, str) or not value or len(value) > 40:
        raise HeartbeatError("git timestamp is invalid")
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError as exc:
        raise HeartbeatError("git timestamp is invalid") from exc
    if parsed.tzinfo is None:
        raise HeartbeatError("git timestamp is not timezone-aware")
    return parsed.astimezone(timezone.utc)


def _safe_run_url(value):
    if not isinstance(value, str) or len(value) > 2048:
        return False
    try:
        parsed = urlsplit(value)
    except ValueError:
        return False
    return (
        parsed.scheme == "https"
        and parsed.hostname == "github.com"
        and parsed.username is None
        and parsed.password is None
        and not parsed.query
        and not parsed.fragment
        and re.fullmatch(
            r"/[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}/actions/runs/[1-9][0-9]*",
            parsed.path,
        )
        is not None
    )


def _empty_workflow(workflow_file, state, age_hours=None):
    return {
        "workflowFile": workflow_file,
        "runId": None,
        "runUrl": None,
        "createdAt": None,
        "updatedAt": None,
        "status": None,
        "conclusion": None,
        "ageHours": age_hours,
        "state": state,
    }


def _normalize_run(workflow_file, raw, now):
    if not isinstance(raw, dict):
        raise HeartbeatError("workflow run is malformed")
    run_id = raw.get("id")
    status = raw.get("status")
    conclusion = raw.get("conclusion")
    run_url = raw.get("html_url")
    head_sha = raw.get("head_sha")
    if (
        type(run_id) is not int
        or run_id <= 0
        or status != "completed"
        or not isinstance(conclusion, str)
        or not conclusion
        or len(conclusion) > 64
        or not _safe_run_url(run_url)
        or not isinstance(head_sha, str)
        or SAFE_GIT_SHA.fullmatch(head_sha) is None
    ):
        raise HeartbeatError("workflow run is malformed")
    created = _parse_timestamp(raw.get("created_at"))
    updated = _parse_timestamp(raw.get("updated_at"))
    if updated < created or updated > now:
        raise HeartbeatError("workflow run timestamps are malformed")
    age = (now - updated).total_seconds() / 3600
    return {
        "workflowFile": workflow_file,
        "runId": run_id,
        "runUrl": run_url,
        "createdAt": raw["created_at"],
        "updatedAt": raw["updated_at"],
        "status": status,
        "conclusion": conclusion,
        "ageHours": round(age, 3),
        "state": "success",
    }, created, updated, head_sha


def _normalize_activation(value, now=None):
    if not isinstance(value, dict) or set(value) != {
        "activated_at",
        "blob_sha",
        "commit_sha",
    }:
        raise HeartbeatError("activation provenance is malformed")
    activated_at = _as_utc(value["activated_at"])
    commit_sha = value["commit_sha"]
    blob_sha = value["blob_sha"]
    if (
        (now is not None and activated_at > now)
        or not isinstance(commit_sha, str)
        or SAFE_GIT_SHA.fullmatch(commit_sha) is None
        or not isinstance(blob_sha, str)
        or SAFE_GIT_SHA.fullmatch(blob_sha) is None
    ):
        raise HeartbeatError("activation provenance is malformed")
    return activated_at, commit_sha, blob_sha


def evaluate_runs(
    expectations,
    runs_by_workflow,
    *,
    now,
    activation_records,
    run_provenance,
):
    """Evaluate only completed scheduled runs and produce a bounded receipt."""
    now = _as_utc(now)
    if not isinstance(expectations, dict) or not isinstance(runs_by_workflow, dict):
        raise HeartbeatError("heartbeat inputs are malformed")
    if not isinstance(activation_records, dict) or not isinstance(
        run_provenance,
        dict,
    ):
        raise HeartbeatError("activation provenance is malformed")

    workflows = []
    gate = "ready"
    for workflow_file in sorted(expectations):
        limit = expectations[workflow_file]
        if (
            not isinstance(workflow_file, str)
            or SAFE_WORKFLOW.fullmatch(workflow_file) is None
            or type(limit) is not int
            or limit <= 0
        ):
            raise HeartbeatError("heartbeat expectation is malformed")
        runs = runs_by_workflow.get(workflow_file, [])
        if runs is None or not isinstance(runs, list):
            workflows.append(_empty_workflow(workflow_file, "unavailable"))
            gate = "blocked"
            continue

        parsed_completed = []
        malformed = False
        for raw in runs:
            if not isinstance(raw, dict):
                malformed = True
                break
            if raw.get("event") != "schedule":
                continue
            if raw.get("status") != "completed":
                continue
            try:
                normalized, created, updated, head_sha = _normalize_run(
                    workflow_file,
                    raw,
                    now,
                )
            except HeartbeatError:
                malformed = True
                break
            parsed_completed.append(
                (created, updated, head_sha, normalized)
            )
        if malformed:
            workflows.append(_empty_workflow(workflow_file, "unavailable"))
            gate = "blocked"
            continue

        activation_record = activation_records.get(workflow_file)
        if activation_record is None:
            workflows.append(
                _empty_workflow(workflow_file, "provenance_unavailable")
            )
            gate = "blocked"
            continue
        try:
            activation, _commit_sha, _blob_sha = _normalize_activation(
                activation_record,
                now,
            )
        except HeartbeatError:
            workflows.append(
                _empty_workflow(workflow_file, "provenance_unavailable")
            )
            gate = "blocked"
            continue

        workflow_provenance = run_provenance.get(workflow_file)
        if not isinstance(workflow_provenance, dict):
            workflows.append(
                _empty_workflow(workflow_file, "provenance_unavailable")
            )
            gate = "blocked"
            continue
        completed = []
        proof_unavailable = False
        for created, updated, head_sha, normalized in parsed_completed:
            contains_activation = workflow_provenance.get(head_sha)
            if type(contains_activation) is not bool:
                proof_unavailable = True
                break
            if (
                not contains_activation
                or created < activation
                or updated < activation
            ):
                continue
            completed.append((updated, normalized))
        if proof_unavailable:
            workflows.append(
                _empty_workflow(workflow_file, "provenance_unavailable")
            )
            gate = "blocked"
            continue
        if completed:
            latest_updated, latest = max(completed, key=lambda item: item[0])
            if latest["conclusion"] != "success":
                latest["state"] = "failed"
                gate = "blocked"
            elif (now - latest_updated).total_seconds() / 3600 > limit:
                latest["state"] = "stale"
                gate = "blocked"
            workflows.append(latest)
            continue

        raw_age = (now - activation).total_seconds() / 3600
        age = round(raw_age, 3)
        state = "pending_first_run" if raw_age <= limit else "missing"
        workflows.append(_empty_workflow(workflow_file, state, age))
        if state == "missing":
            gate = "blocked"

    pulse_blockers, _delegated = classify_blockers({"workflows": workflows})
    return {
        "schemaVersion": 1,
        "generatedAt": now.isoformat(timespec="seconds"),
        "gate": gate,
        # Additive: `gate` still records every unclean row. `pulse` records the
        # subset the heartbeat itself owns, and is what the exit code follows.
        "pulse": "blocked" if pulse_blockers else "ready",
        "workflows": workflows,
    }


def _normalized_protective_hold(artifact, expected_run_id):
    """Return a bounded hold only when it belongs to the exact failed run."""
    if (
        not isinstance(artifact, dict)
        or artifact.get("schemaVersion") != 1
        or artifact.get("workflowFile") != "production-release-train.yml"
        or artifact.get("runId") != expected_run_id
        or artifact.get("outcome") != "held"
    ):
        return None
    hold = artifact.get("protectiveHold")
    expected_keys = {
        "reason",
        "observedAt",
        "nextEligiblePublishAt",
        "observedDeploys",
        "projectedDeploys",
        "budgets",
        "triggeredBudgets",
    }
    if not isinstance(hold, dict) or set(hold) != expected_keys:
        return None
    if hold.get("reason") != "spend_tripwire":
        return None
    try:
        observed_at = _parse_timestamp(hold.get("observedAt"))
        next_at = _parse_timestamp(hold.get("nextEligiblePublishAt"))
    except HeartbeatError:
        return None
    if (
        next_at <= observed_at
        or next_at.hour not in (9, 15, 21)
        or next_at.minute != 5
        or next_at.second != 0
        or next_at.microsecond != 0
    ):
        return None
    count_keys = {"learnerSites", "allSites"}
    normalized = {}
    for field in ("observedDeploys", "projectedDeploys", "budgets"):
        value = hold.get(field)
        if not isinstance(value, dict) or set(value) != count_keys:
            return None
        if any(type(item) is not int or item < 0 for item in value.values()):
            return None
        normalized[field] = dict(value)
    if any(item <= 0 for item in normalized["budgets"].values()):
        return None
    for key in count_keys:
        if normalized["projectedDeploys"][key] != normalized["observedDeploys"][key] + 2:
            return None
    triggered = hold.get("triggeredBudgets")
    if (
        not isinstance(triggered, list)
        or not triggered
        or len(triggered) != len(set(triggered))
        or any(item not in count_keys for item in triggered)
    ):
        return None
    computed = {
        key
        for key in count_keys
        if normalized["projectedDeploys"][key] > normalized["budgets"][key]
    }
    if set(triggered) != computed:
        return None
    return {
        "reason": "spend_tripwire",
        "observedAt": observed_at.isoformat(timespec="seconds"),
        "nextEligiblePublishAt": next_at.isoformat(timespec="seconds"),
        **normalized,
        "triggeredBudgets": list(triggered),
    }


def attach_release_train_protective_hold(receipt, artifact):
    """Annotate an exact failed train row; invalid evidence stays a failure."""
    if not isinstance(receipt, dict) or not isinstance(receipt.get("workflows"), list):
        return False
    for row in receipt["workflows"]:
        if (
            not isinstance(row, dict)
            or row.get("workflowFile") != "production-release-train.yml"
            or row.get("state") != "failed"
            or type(row.get("runId")) is not int
        ):
            continue
        hold = _normalized_protective_hold(artifact, row["runId"])
        if hold is None:
            return False
        row["protectiveHold"] = hold
        return True
    return False


def annotate_release_train_hold(
    receipt,
    repository,
    token,
    *,
    loader=None,
):
    """Load evidence for only the exact failed train run, then attach it."""
    if not isinstance(receipt, dict) or not isinstance(receipt.get("workflows"), list):
        return False
    row = next(
        (
            item for item in receipt["workflows"]
            if isinstance(item, dict)
            and item.get("workflowFile") == "production-release-train.yml"
            and item.get("state") == "failed"
            and type(item.get("runId")) is int
        ),
        None,
    )
    if row is None:
        return False
    loader = loader or fetch_release_train_receipt
    try:
        artifact = loader(repository, row["runId"], token)
    except HeartbeatError:
        return False
    return attach_release_train_protective_hold(receipt, artifact)


def classify_blockers(receipt):
    """Split a receipt's blocking rows into (pulse, delegated).

    This module's binding of the fleet contract in receipt_summary.classify. A
    caller decides its exit code from `pulse` alone; `delegated` is for the log
    line, so a human still sees what the escalation is carrying.

    A `failed` row is only handed over when the escalation actually watches that
    workflow; otherwise it stays ours, because a deferral to nobody is silence.
    """
    return classify(
        receipt,
        delegated=DELEGATED_STATES,
        delegable=ESCALATED_WORKFLOWS,
    )


def fetch_runs(repository, workflow_file, *, token, opener=None):
    """Fetch the schedule-only run page for one exact workflow file."""
    if not isinstance(repository, str) or SAFE_REPOSITORY.fullmatch(repository) is None:
        raise HeartbeatError("GitHub repository is invalid")
    if not isinstance(workflow_file, str) or SAFE_WORKFLOW.fullmatch(workflow_file) is None:
        raise HeartbeatError("workflow file is invalid")
    if not isinstance(token, str) or not token:
        raise HeartbeatError("GITHUB_TOKEN is unavailable")
    encoded = quote(workflow_file, safe="")
    url = (
        f"https://api.github.com/repos/{repository}/actions/workflows/{encoded}/runs"
        "?event=schedule&per_page=10"
    )
    request = Request(
        url,
        method="GET",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    client = opener or build_opener(_NoRedirect())
    try:
        response = client.open(request, timeout=API_TIMEOUT_SECONDS)
        try:
            status = getattr(response, "status", None)
            if status != 200:
                raise HeartbeatError("GitHub workflow API returned a failure")
            raw = response.read(MAX_API_BYTES + 1)
        finally:
            response.close()
    except HeartbeatError:
        raise
    except Exception as exc:
        raise HeartbeatError("GitHub workflow API is unavailable") from exc
    if not isinstance(raw, bytes) or len(raw) > MAX_API_BYTES:
        raise HeartbeatError("GitHub workflow API response is too large")
    try:
        payload = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HeartbeatError("GitHub workflow API response is malformed") from exc
    if not isinstance(payload, dict) or not isinstance(
        payload.get("workflow_runs"), list
    ):
        raise HeartbeatError("GitHub workflow API response is malformed")
    return payload["workflow_runs"]


def fetch_release_train_receipt(
    repository,
    run_id,
    token,
    *,
    runner=subprocess.run,
):
    """Fetch the one small receipt artifact for one exact train run."""
    if not isinstance(repository, str) or SAFE_REPOSITORY.fullmatch(repository) is None:
        raise HeartbeatError("GitHub repository is invalid")
    if type(run_id) is not int or run_id <= 0:
        raise HeartbeatError("release-train run id is invalid")
    if not isinstance(token, str) or not token:
        raise HeartbeatError("GITHUB_TOKEN is unavailable")
    expected_name = f"production-release-train-{run_id}"
    command = [
        "gh",
        "run",
        "download",
        str(run_id),
        "--repo",
        repository,
        "--name",
        expected_name,
        "--dir",
        ".",
    ]
    with tempfile.TemporaryDirectory(prefix="release-train-receipt-") as directory:
        environment = os.environ.copy()
        environment["GH_TOKEN"] = token
        try:
            result = runner(
                command,
                cwd=directory,
                env=environment,
                check=False,
                capture_output=True,
                text=True,
            )
        except OSError as exc:
            raise HeartbeatError("GitHub CLI is unavailable") from exc
        if type(getattr(result, "returncode", None)) is not int or result.returncode != 0:
            raise HeartbeatError("exact release-train artifact is unavailable")
        files = [path for path in Path(directory).rglob("*") if path.is_file()]
        expected = Path(directory) / "production-release-train.json"
        if files != [expected]:
            raise HeartbeatError("release-train artifact contents are malformed")
        try:
            if expected.stat().st_size > MAX_RECEIPT_BYTES:
                raise HeartbeatError("release-train receipt is too large")
            raw_receipt = expected.read_bytes()
        except OSError as exc:
            raise HeartbeatError("release-train receipt is unavailable") from exc
    try:
        receipt = json.loads(raw_receipt)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HeartbeatError("release-train receipt is malformed") from exc
    if not isinstance(receipt, dict):
        raise HeartbeatError("release-train receipt is malformed")
    return receipt


def _run_git(root, args, *, allow_failure=False):
    result = subprocess.run(
        ["git", "-C", str(root), *args],
        check=False,
        capture_output=True,
        text=True,
    )
    if result.returncode != 0 and not allow_failure:
        raise HeartbeatError("git activation provenance is unavailable")
    return result


def _git_sha(result):
    value = result.stdout.strip()
    if SAFE_GIT_SHA.fullmatch(value) is None:
        raise HeartbeatError("git activation provenance is malformed")
    return value


def _run_matches_activation(root, workflow_file, head_sha, activation):
    """Prove a run commit descends from activation and has its exact blob."""
    root = Path(root)
    if SAFE_WORKFLOW.fullmatch(workflow_file or "") is None:
        raise HeartbeatError("workflow file is invalid")
    if not isinstance(head_sha, str) or SAFE_GIT_SHA.fullmatch(head_sha) is None:
        raise HeartbeatError("workflow run head SHA is malformed")
    _activated_at, activation_commit, activation_blob = _normalize_activation(
        activation
    )
    relative = f".github/workflows/{workflow_file}"

    commit = _run_git(
        root,
        ["cat-file", "-e", f"{head_sha}^{{commit}}"],
        allow_failure=True,
    )
    if commit.returncode != 0:
        raise HeartbeatError("git run provenance is unavailable")
    ancestor = _run_git(
        root,
        [
            "merge-base",
            "--is-ancestor",
            activation_commit,
            head_sha,
        ],
        allow_failure=True,
    )
    if ancestor.returncode == 1:
        return False
    if ancestor.returncode != 0:
        raise HeartbeatError("git run provenance is unavailable")
    blob = _run_git(
        root,
        ["rev-parse", f"{head_sha}:{relative}"],
        allow_failure=True,
    )
    if blob.returncode != 0:
        tree_entry = _run_git(
            root,
            ["ls-tree", "--name-only", head_sha, "--", relative],
            allow_failure=True,
        )
        if tree_entry.returncode == 0 and not tree_entry.stdout.strip():
            return False
        raise HeartbeatError("git run provenance is unavailable")
    return _git_sha(blob) == activation_blob


def _cron_present(source, expected_cron):
    try:
        parsed = yaml.load(source, Loader=yaml.BaseLoader)
    except yaml.YAMLError as exc:
        raise HeartbeatError("workflow schedule YAML is malformed") from exc
    if not isinstance(parsed, dict) or "on" not in parsed:
        raise HeartbeatError("workflow schedule YAML is malformed")
    trigger = parsed["on"]
    if isinstance(trigger, str):
        if not trigger:
            raise HeartbeatError("workflow schedule YAML is malformed")
        if trigger == "schedule":
            raise HeartbeatError("workflow schedule YAML is malformed")
        return False
    if isinstance(trigger, list):
        if any(not isinstance(item, str) or not item for item in trigger):
            raise HeartbeatError("workflow schedule YAML is malformed")
        if "schedule" in trigger:
            raise HeartbeatError("workflow schedule YAML is malformed")
        return False
    if not isinstance(trigger, dict):
        raise HeartbeatError("workflow schedule YAML is malformed")
    if "schedule" not in trigger:
        return False
    schedule = trigger["schedule"]
    if not isinstance(schedule, list):
        raise HeartbeatError("workflow schedule YAML is malformed")
    crons = []
    for item in schedule:
        if not isinstance(item, dict) or set(item) != {"cron"}:
            raise HeartbeatError("workflow schedule YAML is malformed")
        cron = item["cron"]
        if not isinstance(cron, str):
            raise HeartbeatError("workflow schedule YAML is malformed")
        crons.append(cron)
    return expected_cron in crons


def derive_schedule_activation(root, workflow_file, expected_cron):
    """Derive the commit that introduced the exact current workflow blob."""
    root = Path(root)
    if SAFE_WORKFLOW.fullmatch(workflow_file or "") is None:
        raise HeartbeatError("workflow file is invalid")
    if not isinstance(expected_cron, str) or not expected_cron:
        raise HeartbeatError("expected cron is invalid")
    relative = f".github/workflows/{workflow_file}"

    head = _run_git(root, ["show", f"HEAD:{relative}"])
    if not _cron_present(head.stdout, expected_cron):
        raise HeartbeatError("expected schedule is not active at HEAD")
    head_blob = _git_sha(_run_git(root, ["rev-parse", f"HEAD:{relative}"]))
    history = _run_git(
        root,
        ["rev-list", "--first-parent", "HEAD", "--", relative],
    )
    commits = [line for line in history.stdout.splitlines() if line]
    if not commits or any(SAFE_GIT_SHA.fullmatch(item) is None for item in commits):
        raise HeartbeatError("workflow schedule has no git provenance")

    candidate = None
    for commit in commits:
        blob = _run_git(
            root,
            ["rev-parse", f"{commit}:{relative}"],
            allow_failure=True,
        )
        if blob.returncode != 0:
            tree_entry = _run_git(
                root,
                ["ls-tree", "--name-only", commit, "--", relative],
                allow_failure=True,
            )
            if tree_entry.returncode == 0 and not tree_entry.stdout.strip():
                break
            raise HeartbeatError("git activation provenance is unavailable")
        if _git_sha(blob) != head_blob:
            previous = _run_git(
                root,
                ["show", f"{commit}:{relative}"],
                allow_failure=True,
            )
            if previous.returncode != 0:
                raise HeartbeatError(
                    "git activation provenance is unavailable"
                )
            _cron_present(previous.stdout, expected_cron)
            break
        candidate = commit
    if candidate is None:
        raise HeartbeatError("workflow schedule activation is unavailable")

    timestamp = _run_git(
        root,
        ["show", "-s", "--format=%cI", candidate],
    ).stdout.strip()
    return {
        "activated_at": _parse_git_timestamp(timestamp),
        "blob_sha": head_blob,
        "commit_sha": candidate,
    }


def main(argv=None, *, opener=None, now=_utc_now):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--repo-root", type=Path, default=REPO_ROOT)
    args = parser.parse_args(argv)
    checked_at = _as_utc(now())
    repository = os.environ.get("GITHUB_REPOSITORY")
    token = os.environ.get("GITHUB_TOKEN")
    runs = {}
    activations = {}
    provenance = {}
    for workflow_file in EXPECTATIONS:
        try:
            runs[workflow_file] = fetch_runs(
                repository,
                workflow_file,
                token=token,
                opener=opener,
            )
        except HeartbeatError:
            runs[workflow_file] = None
            continue
        try:
            activation = derive_schedule_activation(
                args.repo_root,
                workflow_file,
                _expected_cron(workflow_file),
            )
        except HeartbeatError:
            continue
        activations[workflow_file] = activation
        provenance[workflow_file] = {}
        for item in runs[workflow_file]:
            if (
                not isinstance(item, dict)
                or item.get("event") != "schedule"
                or item.get("status") != "completed"
            ):
                continue
            head_sha = item.get("head_sha")
            if (
                not isinstance(head_sha, str)
                or SAFE_GIT_SHA.fullmatch(head_sha) is None
                or head_sha in provenance[workflow_file]
            ):
                continue
            try:
                provenance[workflow_file][head_sha] = (
                    _run_matches_activation(
                        args.repo_root,
                        workflow_file,
                        head_sha,
                        activation,
                    )
                )
            except HeartbeatError:
                provenance[workflow_file][head_sha] = None
    receipt = evaluate_runs(
        EXPECTATIONS,
        runs,
        now=checked_at,
        activation_records=activations,
        run_provenance=provenance,
    )
    annotate_release_train_hold(
        receipt,
        repository,
        token,
        loader=lambda repo, run_id, auth: fetch_release_train_receipt(
            repo,
            run_id,
            auth,
        ),
    )
    # Name every unclean workflow before exiting — without this the log gives no
    # hint which one (see receipt_summary). The verdict is passed explicitly:
    # only a pulse failure is this steward's, so only that may read as "failed".
    pulse_blockers, delegated = classify_blockers(receipt)
    report(receipt, "heartbeat", stream=sys.stderr, failed=bool(pulse_blockers))
    if not pulse_blockers:
        # Only claim the schedule is alive when it demonstrably is. On a pulse
        # failure the deferral is beside the point and the summary above says so.
        line = deferral(
            "heartbeat",
            delegated,
            watcher=DELEGATED_WATCHER,
            note="schedule is alive",
        )
        if line:
            print(line, file=sys.stderr)
    try:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(
            json.dumps(receipt, indent=2, sort_keys=True) + "\n",
            encoding="utf-8",
        )
    except OSError:
        print("heartbeat failed: receipt write failed", file=sys.stderr)
        return BLOCKED_EXIT
    return BLOCKED_EXIT if pulse_blockers else 0


def _expected_cron(workflow_file):
    return EXPECTED_CRONS[workflow_file]


if __name__ == "__main__":
    raise SystemExit(main())
