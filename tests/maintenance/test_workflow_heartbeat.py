import contextlib
import io
import os
import json
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "13_Faculty_Resources" / "_automation"))
sys.path.append(str(ROOT / "bin"))
from _git_env import scrub_inherited_git_env  # noqa: E402

# Builds git repositories: an inherited GIT_DIR would aim them at the repo running this file.
scrub_inherited_git_env()

from maintenance import workflow_heartbeat as heartbeat_module  # noqa: E402
from maintenance.receipt_summary import (  # noqa: E402
    DEFERRED_ROW_STATES,
    FAILED_MARKER,
)
from maintenance.workflow_heartbeat import (  # noqa: E402
    EXPECTATIONS,
    HeartbeatError,
    _cron_present,
    annotate_release_train_hold,
    attach_release_train_protective_hold,
    derive_schedule_activation,
    evaluate_runs,
    fetch_release_train_receipt,
    fetch_runs,
)


NOW = datetime(2026, 7, 28, 12, tzinfo=timezone.utc)
RUN_SHA = "3" * 40
ACTIVATION_SHA = "2" * 40
WORKFLOW_BLOB_SHA = "1" * 40


def run_record(
    *,
    age_hours=1,
    conclusion="success",
    status="completed",
    event="schedule",
    run_id=101,
    head_sha=RUN_SHA,
):
    updated = NOW - timedelta(hours=age_hours)
    created = updated - timedelta(minutes=5)
    return {
        "id": run_id,
        "html_url": f"https://github.com/example/repo/actions/runs/{run_id}",
        "event": event,
        "status": status,
        "conclusion": conclusion,
        "created_at": created.isoformat().replace("+00:00", "Z"),
        "updated_at": updated.isoformat().replace("+00:00", "Z"),
        "head_sha": head_sha,
        "private": "PRIVATE SECRET SENTINEL",
    }


def activation_record(*, activated_at, commit_sha=ACTIVATION_SHA):
    return {
        "activated_at": activated_at,
        "commit_sha": commit_sha,
        "blob_sha": WORKFLOW_BLOB_SHA,
    }


def provenance_for(
    workflow_file,
    *,
    activated_at=NOW - timedelta(days=365),
    run_shas=(RUN_SHA,),
):
    return {
        "activation_records": {
            workflow_file: activation_record(activated_at=activated_at),
        },
        "run_provenance": {
            workflow_file: {head_sha: True for head_sha in run_shas},
        },
    }


class WorkflowHeartbeatTests(unittest.TestCase):
    def _evaluate_with_provenance(
        self,
        runs,
        *,
        activation,
        run_provenance,
    ):
        try:
            return evaluate_runs(
                {"ci.yml": 192},
                {"ci.yml": runs},
                now=NOW,
                activation_records={"ci.yml": activation},
                run_provenance={"ci.yml": run_provenance},
            )
        except TypeError as exc:
            self.fail(f"exact run provenance is unavailable: {exc}")

    def test_failed_scheduled_run_blocks(self):
        receipt = evaluate_runs(
            {"maintenance-production-canary.yml": 30},
            {
                "maintenance-production-canary.yml": [
                    run_record(conclusion="failure")
                ]
            },
            now=NOW,
            **provenance_for("maintenance-production-canary.yml"),
        )
        self.assertEqual(receipt["gate"], "blocked")
        self.assertEqual(receipt["workflows"][0]["state"], "failed")

    def test_exact_failed_release_train_run_gets_a_valid_protective_hold(self):
        receipt = evaluate_runs(
            {"production-release-train.yml": 14},
            {"production-release-train.yml": [run_record(conclusion="failure")]},
            now=NOW,
            **provenance_for("production-release-train.yml"),
        )
        artifact = {
            "schemaVersion": 1,
            "workflowFile": "production-release-train.yml",
            "runId": 101,
            "outcome": "held",
            "protectiveHold": {
                "reason": "spend_tripwire",
                "observedAt": "2026-07-28T11:00:00+00:00",
                "nextEligiblePublishAt": "2026-07-28T15:05:00+00:00",
                "observedDeploys": {"learnerSites": 9, "allSites": 15},
                "projectedDeploys": {"learnerSites": 11, "allSites": 17},
                "budgets": {"learnerSites": 10, "allSites": 24},
                "triggeredBudgets": ["learnerSites"],
            },
        }
        attach_release_train_protective_hold(receipt, artifact)
        row = receipt["workflows"][0]
        self.assertEqual(row["state"], "failed")
        self.assertEqual(
            row["protectiveHold"]["nextEligiblePublishAt"],
            "2026-07-28T15:05:00+00:00",
        )

    def test_wrong_run_or_malformed_hold_stays_an_ordinary_failure(self):
        def failed_receipt():
            return evaluate_runs(
                {"production-release-train.yml": 14},
                {"production-release-train.yml": [run_record(conclusion="failure")]},
                now=NOW,
                **provenance_for("production-release-train.yml"),
            )

        wrong_run = {
            "schemaVersion": 1,
            "workflowFile": "production-release-train.yml",
            "runId": 999,
            "outcome": "held",
            "protectiveHold": {},
        }
        malformed = {
            "schemaVersion": 1,
            "workflowFile": "production-release-train.yml",
            "runId": 101,
            "outcome": "held",
            "protectiveHold": {
                "reason": "spend_tripwire",
                "nextEligiblePublishAt": "not-a-time",
            },
        }
        wrong_slot = {
            "schemaVersion": 1,
            "workflowFile": "production-release-train.yml",
            "runId": 101,
            "outcome": "held",
            "protectiveHold": {
                "reason": "spend_tripwire",
                "observedAt": "2026-07-28T11:00:00+00:00",
                "nextEligiblePublishAt": "2026-07-28T16:00:00+00:00",
                "observedDeploys": {"learnerSites": 9, "allSites": 15},
                "projectedDeploys": {"learnerSites": 11, "allSites": 17},
                "budgets": {"learnerSites": 10, "allSites": 24},
                "triggeredBudgets": ["learnerSites"],
            },
        }
        for artifact in (wrong_run, malformed, wrong_slot, None):
            with self.subTest(artifact=artifact):
                receipt = failed_receipt()
                attach_release_train_protective_hold(receipt, artifact)
                row = receipt["workflows"][0]
                self.assertEqual(row["state"], "failed")
                self.assertNotIn("protectiveHold", row)

    def test_annotation_loader_is_called_for_the_exact_failed_run(self):
        receipt = evaluate_runs(
            {"production-release-train.yml": 14},
            {"production-release-train.yml": [run_record(conclusion="failure")]},
            now=NOW,
            **provenance_for("production-release-train.yml"),
        )
        artifact = {
            "schemaVersion": 1,
            "workflowFile": "production-release-train.yml",
            "runId": 101,
            "outcome": "held",
            "protectiveHold": {
                "reason": "spend_tripwire",
                "observedAt": "2026-07-28T11:00:00+00:00",
                "nextEligiblePublishAt": "2026-07-28T15:05:00+00:00",
                "observedDeploys": {"learnerSites": 9, "allSites": 15},
                "projectedDeploys": {"learnerSites": 11, "allSites": 17},
                "budgets": {"learnerSites": 10, "allSites": 24},
                "triggeredBudgets": ["learnerSites"],
            },
        }
        calls = []

        def loader(repository, run_id, token):
            calls.append((repository, run_id, token))
            return artifact

        self.assertTrue(annotate_release_train_hold(
            receipt,
            "example/repo",
            "PRIVATE TOKEN SENTINEL",
            loader=loader,
        ))
        self.assertEqual(calls, [("example/repo", 101, "PRIVATE TOKEN SENTINEL")])
        self.assertIn("protectiveHold", receipt["workflows"][0])
        self.assertNotIn("PRIVATE TOKEN SENTINEL", json.dumps(receipt))

    def test_unavailable_artifact_leaves_the_failed_row_unannotated(self):
        receipt = evaluate_runs(
            {"production-release-train.yml": 14},
            {"production-release-train.yml": [run_record(conclusion="failure")]},
            now=NOW,
            **provenance_for("production-release-train.yml"),
        )

        def unavailable(*_args):
            raise HeartbeatError("artifact unavailable")

        self.assertFalse(annotate_release_train_hold(
            receipt,
            "example/repo",
            "PRIVATE TOKEN SENTINEL",
            loader=unavailable,
        ))
        self.assertNotIn("protectiveHold", receipt["workflows"][0])

    def test_artifact_fetch_is_bound_to_run_name_and_one_bounded_json_file(self):
        artifact = {
            "schemaVersion": 1,
            "workflowFile": "production-release-train.yml",
            "runId": 101,
            "outcome": "refused",
        }
        calls = []

        def runner(command, **kwargs):
            calls.append((command, kwargs))
            Path(kwargs["cwd"], "production-release-train.json").write_text(
                json.dumps(artifact),
                encoding="utf-8",
            )
            return subprocess.CompletedProcess(command, 0, "", "")

        got = fetch_release_train_receipt(
            "example/repo",
            101,
            "PRIVATE TOKEN SENTINEL",
            runner=runner,
        )
        self.assertEqual(got, artifact)
        command, kwargs = calls[0]
        self.assertEqual(command, [
            "gh", "run", "download", "101",
            "--repo", "example/repo",
            "--name", "production-release-train-101",
            "--dir", ".",
        ])
        self.assertEqual(kwargs["env"]["GH_TOKEN"], "PRIVATE TOKEN SENTINEL")
        self.assertNotIn("PRIVATE TOKEN SENTINEL", " ".join(command))

    def test_artifact_fetch_rejects_download_failure_or_extra_files(self):
        def failed(command, **_kwargs):
            return subprocess.CompletedProcess(command, 1, "", "not found")

        with self.assertRaises(HeartbeatError):
            fetch_release_train_receipt("example/repo", 101, "tok", runner=failed)

        def extra(command, **kwargs):
            Path(kwargs["cwd"], "production-release-train.json").write_text(
                "{}", encoding="utf-8"
            )
            Path(kwargs["cwd"], "unexpected.txt").write_text("x", encoding="utf-8")
            return subprocess.CompletedProcess(command, 0, "", "")

        with self.assertRaises(HeartbeatError):
            fetch_release_train_receipt("example/repo", 101, "tok", runner=extra)

        def missing_cli(*_args, **_kwargs):
            raise OSError("gh unavailable")

        with self.assertRaises(HeartbeatError):
            fetch_release_train_receipt("example/repo", 101, "tok", runner=missing_cli)

    def test_expectation_list_is_exact_and_excludes_heartbeat_itself(self):
        self.assertEqual(
            EXPECTATIONS,
            {
                "maintenance-sp-health-monitor.yml": 16,
                "approved-head-guard.yml": 3,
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
            },
        )
        self.assertEqual(
            heartbeat_module._expected_cron(
                "maintenance-queue-runner.yml"
            ),
            "40 4 * * *",
        )
        self.assertNotIn("maintenance-heartbeat.yml", EXPECTATIONS)

    def test_every_cron_in_the_repo_has_a_freshness_window(self):
        # The pin above restates EXPECTATIONS from the same memory that wrote it,
        # so it agreed for months that maintenance-queue-runner.yml -- a DAILY
        # workflow -- needed no freshness window. This derives the answer from the
        # workflow directory instead, so a newly scheduled workflow fails until
        # someone decides how stale it is allowed to get.
        self.assertEqual(heartbeat_module.scheduled_workflows_without_expectations(), {})

    def test_an_unwatched_cron_is_reported_with_its_schedule(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory / "brand-new-nightly.yml").write_text(
                "name: Brand New\non:\n  schedule:\n    - cron: '0 3 * * *'\njobs: {}\n"
            )
            unwatched = heartbeat_module.scheduled_workflows_without_expectations(directory)
        self.assertEqual(unwatched, {"brand-new-nightly.yml": ["0 3 * * *"]})

    def test_a_dispatch_only_workflow_is_not_reported_as_unwatched(self):
        # surveillance-resource-intake.yml declares no cron: freshness does not
        # apply to a workflow that only ever runs when a human asks.
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            (directory / "dispatch-only.yml").write_text(
                "name: Dispatch Only\non:\n  workflow_dispatch:\njobs: {}\n"
            )
            self.assertEqual(
                heartbeat_module.scheduled_workflows_without_expectations(directory), {}
            )

    def test_the_two_watch_lists_cannot_drift(self):
        # EXPECTATIONS says how stale a workflow may get; EXPECTED_CRONS says which
        # schedule it is pinned to. maintenance-queue-runner.yml was missing from
        # BOTH, and nothing compared them.
        self.assertEqual(set(EXPECTATIONS), set(heartbeat_module.EXPECTED_CRONS))

    def test_each_pinned_cron_matches_the_workflow_file(self):
        workflows = Path(heartbeat_module.REPO_ROOT) / ".github" / "workflows"
        for name, pinned in heartbeat_module.EXPECTED_CRONS.items():
            document = yaml.safe_load((workflows / name).read_text(encoding="utf-8"))
            triggers = document.get(True) or document.get("on")
            crons = [e["cron"] for e in triggers["schedule"] if isinstance(e, dict)]
            self.assertIn(pinned, crons, name)

    def test_the_heartbeat_itself_stays_exempt_with_a_recorded_reason(self):
        self.assertIn("maintenance-heartbeat.yml", heartbeat_module.UNWATCHED_BY_DESIGN)
        for name, reason in heartbeat_module.UNWATCHED_BY_DESIGN.items():
            self.assertTrue(str(reason).strip(), name)

    def test_fresh_success_is_ready_and_normalized(self):
        receipt = evaluate_runs(
            {"ci.yml": 192},
            {"ci.yml": [run_record()]},
            now=NOW,
            **provenance_for("ci.yml"),
        )
        self.assertEqual(receipt["gate"], "ready")
        workflow = receipt["workflows"][0]
        self.assertEqual(
            set(workflow),
            {
                "workflowFile",
                "runId",
                "runUrl",
                "createdAt",
                "updatedAt",
                "status",
                "conclusion",
                "ageHours",
                "state",
            },
        )
        self.assertEqual(workflow["state"], "success")
        self.assertEqual(workflow["ageHours"], 1.0)
        self.assertNotIn("PRIVATE SECRET SENTINEL", str(receipt))

    def test_exact_freshness_boundary_passes_but_older_success_is_stale(self):
        exact = evaluate_runs(
            {"ci.yml": 192},
            {"ci.yml": [run_record(age_hours=192)]},
            now=NOW,
            **provenance_for("ci.yml"),
        )
        stale = evaluate_runs(
            {"ci.yml": 192},
            {"ci.yml": [run_record(age_hours=192.01)]},
            now=NOW,
            **provenance_for("ci.yml"),
        )
        self.assertEqual(exact["gate"], "ready")
        self.assertEqual(exact["workflows"][0]["state"], "success")
        self.assertEqual(stale["gate"], "blocked")
        self.assertEqual(stale["workflows"][0]["state"], "stale")

    def test_failure_cancelled_and_malformed_runs_block(self):
        cases = (
            ([run_record(conclusion="failure")], "failed"),
            ([run_record(conclusion="cancelled")], "failed"),
            ([{**run_record(), "html_url": "javascript:alert(1)"}], "unavailable"),
            (
                [
                    {
                        **run_record(),
                        "html_url": (
                            "https://github.com/example/repo/actions/runs/1"
                            "?token=PRIVATE_SECRET_SENTINEL"
                        ),
                    }
                ],
                "unavailable",
            ),
            ([{**run_record(), "updated_at": "not-a-date"}], "unavailable"),
        )
        for runs, state in cases:
            with self.subTest(state=state):
                receipt = evaluate_runs(
                    {"ci.yml": 192},
                    {"ci.yml": runs},
                    now=NOW,
                    **provenance_for("ci.yml"),
                )
                self.assertEqual(receipt["gate"], "blocked")
                self.assertEqual(receipt["workflows"][0]["state"], state)

    def test_manual_runs_do_not_satisfy_scheduled_freshness(self):
        activation = NOW - timedelta(hours=3)
        receipt = evaluate_runs(
            {"ci.yml": 192},
            {"ci.yml": [run_record(event="workflow_dispatch")]},
            now=NOW,
            **provenance_for("ci.yml", activated_at=activation),
        )
        self.assertEqual(receipt["gate"], "ready")
        self.assertEqual(receipt["workflows"][0]["state"], "pending_first_run")
        self.assertIsNone(receipt["workflows"][0]["runId"])

    def test_first_run_grace_uses_activation_and_exact_boundary(self):
        exact = evaluate_runs(
            {"ci.yml": 192},
            {"ci.yml": []},
            now=NOW,
            **provenance_for(
                "ci.yml",
                activated_at=NOW - timedelta(hours=192),
            ),
        )
        expired = evaluate_runs(
            {"ci.yml": 192},
            {"ci.yml": []},
            now=NOW,
            **provenance_for(
                "ci.yml",
                activated_at=NOW
                - timedelta(hours=192, microseconds=1),
            ),
        )
        self.assertEqual(exact["gate"], "ready")
        self.assertEqual(exact["workflows"][0]["state"], "pending_first_run")
        self.assertEqual(expired["gate"], "blocked")
        self.assertEqual(expired["workflows"][0]["state"], "missing")

    def test_api_unavailable_and_missing_activation_provenance_block(self):
        unavailable = evaluate_runs(
            {"ci.yml": 192},
            {"ci.yml": None},
            now=NOW,
            **provenance_for("ci.yml", activated_at=NOW),
        )
        no_provenance = evaluate_runs(
            {"ci.yml": 192},
            {"ci.yml": []},
            now=NOW,
            activation_records={},
            run_provenance={},
        )
        self.assertEqual(unavailable["workflows"][0]["state"], "unavailable")
        self.assertEqual(unavailable["gate"], "blocked")
        self.assertEqual(
            no_provenance["workflows"][0]["state"],
            "provenance_unavailable",
        )
        self.assertEqual(no_provenance["gate"], "blocked")

    def test_latest_completed_scheduled_run_wins(self):
        receipt = evaluate_runs(
            {"ci.yml": 192},
            {
                "ci.yml": [
                    run_record(
                        run_id=103,
                        age_hours=0.5,
                        status="in_progress",
                        conclusion=None,
                    ),
                    run_record(run_id=102, age_hours=2, conclusion="success"),
                    run_record(run_id=101, age_hours=3, conclusion="failure"),
                ]
            },
            now=NOW,
            **provenance_for("ci.yml"),
        )
        self.assertEqual(receipt["gate"], "ready")
        self.assertEqual(receipt["workflows"][0]["runId"], 102)

    def test_success_before_current_activation_uses_first_run_grace(self):
        receipt = evaluate_runs(
            {"ci.yml": 192},
            {"ci.yml": [run_record(age_hours=6)]},
            now=NOW,
            **provenance_for(
                "ci.yml",
                activated_at=NOW - timedelta(minutes=5),
            ),
        )
        self.assertEqual(receipt["gate"], "ready")
        self.assertEqual(
            receipt["workflows"][0]["state"],
            "pending_first_run",
        )
        self.assertIsNone(receipt["workflows"][0]["runId"])

    def test_missing_and_malformed_head_sha_fail_closed(self):
        cases = (
            {key: value for key, value in run_record().items() if key != "head_sha"},
            run_record(head_sha="not-a-commit"),
            run_record(head_sha="A" * 40),
        )
        for run in cases:
            with self.subTest(head_sha=run.get("head_sha")):
                receipt = evaluate_runs(
                    {"ci.yml": 192},
                    {"ci.yml": [run]},
                    now=NOW,
                    **provenance_for(
                        "ci.yml",
                        activated_at=NOW - timedelta(days=1),
                        run_shas=(),
                    ),
                )
                self.assertEqual(receipt["gate"], "blocked")
                self.assertEqual(
                    receipt["workflows"][0]["state"],
                    "unavailable",
                )

    def test_run_head_without_activation_commit_does_not_satisfy_heartbeat(self):
        receipt = self._evaluate_with_provenance(
            [run_record()],
            activation=activation_record(
                activated_at=NOW - timedelta(hours=2),
            ),
            run_provenance={RUN_SHA: False},
        )
        self.assertEqual(receipt["gate"], "ready")
        self.assertEqual(
            receipt["workflows"][0]["state"],
            "pending_first_run",
        )

    def test_valid_descendant_run_satisfies_current_workflow_contract(self):
        receipt = self._evaluate_with_provenance(
            [run_record()],
            activation=activation_record(
                activated_at=NOW - timedelta(hours=2),
            ),
            run_provenance={RUN_SHA: True},
        )
        self.assertEqual(receipt["gate"], "ready")
        self.assertEqual(receipt["workflows"][0]["state"], "success")

    def test_main_derives_activation_even_when_completed_runs_exist(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / "heartbeat.json"
            current_activation = activation_record(
                activated_at=NOW - timedelta(minutes=5),
            )
            with (
                mock.patch.object(
                    heartbeat_module,
                    "EXPECTATIONS",
                    {"ci.yml": 192},
                ),
                mock.patch.object(
                    heartbeat_module,
                    "fetch_runs",
                    return_value=[run_record(age_hours=6)],
                ),
                mock.patch.object(
                    heartbeat_module,
                    "derive_schedule_activation",
                    return_value=current_activation,
                ) as derive,
                mock.patch.object(
                    heartbeat_module,
                    "_run_matches_activation",
                    return_value=True,
                ) as matcher,
                mock.patch.dict(
                    os.environ,
                    {
                        "GITHUB_REPOSITORY": "example/repo",
                        "GITHUB_TOKEN": "PRIVATE TOKEN SENTINEL",
                    },
                ),
            ):
                code = heartbeat_module.main(
                    [
                        "--out",
                        str(output),
                        "--repo-root",
                        str(root),
                    ],
                    now=lambda: NOW,
                )

            self.assertEqual(code, 0)
            derive.assert_called_once_with(root, "ci.yml", "0 8 * * 0")
            matcher.assert_called_once_with(
                root,
                "ci.yml",
                RUN_SHA,
                current_activation,
            )
            receipt = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual(
                receipt["workflows"][0]["state"],
                "pending_first_run",
            )
            self.assertNotIn(RUN_SHA, output.read_text(encoding="utf-8"))

    def test_actions_api_query_is_schedule_only_and_token_is_not_returned(self):
        class Response:
            status = 200
            headers = {"Content-Type": "application/json"}

            def read(self, size):
                self.assertion = size
                return json.dumps({"workflow_runs": [run_record()]}).encode()

            def close(self):
                self.closed = True

            def __enter__(self):
                return self

            def __exit__(self, *_args):
                self.close()

        class Opener:
            def __init__(self):
                self.requests = []

            def open(self, request, timeout):
                self.requests.append((request, timeout))
                return Response()

        opener = Opener()
        result = fetch_runs(
            "example/repo",
            "maintenance-production-canary.yml",
            token="PRIVATE TOKEN SENTINEL",
            opener=opener,
        )
        self.assertEqual(len(result), 1)
        request, _timeout = opener.requests[0]
        self.assertEqual(
            request.full_url,
            (
                "https://api.github.com/repos/example/repo/actions/workflows/"
                "maintenance-production-canary.yml/runs"
                "?event=schedule&per_page=10"
            ),
        )
        self.assertNotIn("PRIVATE TOKEN SENTINEL", json.dumps(result))

    def test_activation_is_schedule_change_commit_not_file_creation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            subprocess.run(["git", "init", "-q", str(root)], check=True)
            subprocess.run(
                ["git", "-C", str(root), "config", "user.name", "Fixture"],
                check=True,
            )
            subprocess.run(
                [
                    "git",
                    "-C",
                    str(root),
                    "config",
                    "user.email",
                    "fixture@example.invalid",
                ],
                check=True,
            )
            workflows = root / ".github" / "workflows"
            workflows.mkdir(parents=True)
            ci = workflows / "ci.yml"

            self._commit(
                root,
                ci,
                "name: CI\non:\n  workflow_dispatch:\n",
                "create old workflow",
                "2026-06-01T00:00:00+00:00",
            )
            activation_commit = self._commit(
                root,
                ci,
                (
                    "name: CI\non:\n  workflow_dispatch:\n  schedule:\n"
                    "    - cron: \"0 8 * * 0\"\n"
                ),
                "add schedule",
                "2026-07-28T10:00:00-04:00",
            )
            note = root / "note.txt"
            self._commit(
                root,
                note,
                "unrelated\n",
                "unrelated change",
                "2026-07-28T11:00:00+00:00",
            )

            activation = derive_schedule_activation(
                root,
                "ci.yml",
                "0 8 * * 0",
            )
            self.assertEqual(
                activation,
                {
                    "activated_at": datetime(
                        2026,
                        7,
                        28,
                        14,
                        tzinfo=timezone.utc,
                    ),
                    "commit_sha": activation_commit,
                    "blob_sha": subprocess.run(
                        [
                            "git",
                            "-C",
                            str(root),
                            "rev-parse",
                            "HEAD:.github/workflows/ci.yml",
                        ],
                        check=True,
                        capture_output=True,
                        text=True,
                    ).stdout.strip(),
                },
            )

    def test_same_cron_workflow_change_restarts_exact_activation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self._init_repo(root)
            workflows = root / ".github" / "workflows"
            workflows.mkdir(parents=True)
            ci = workflows / "ci.yml"
            scheduled = (
                "name: CI\non:\n  workflow_dispatch:\n  schedule:\n"
                "    - cron: \"0 8 * * 0\"\n"
            )
            self._commit(
                root,
                ci,
                scheduled,
                "add schedule",
                "2026-07-27T10:00:00+00:00",
            )
            current_commit = self._commit(
                root,
                ci,
                scheduled.replace("name: CI", "name: CI current contract"),
                "change workflow contract",
                "2026-07-28T10:00:00+00:00",
            )

            activation = derive_schedule_activation(
                root,
                "ci.yml",
                "0 8 * * 0",
            )
            self.assertIsInstance(
                activation,
                dict,
                "activation must bind the exact workflow contract",
            )
            self.assertEqual(
                activation["activated_at"],
                datetime(2026, 7, 28, 10, tzinfo=timezone.utc),
            )
            self.assertEqual(activation["commit_sha"], current_commit)

    def test_run_head_proof_requires_activation_ancestry_and_exact_blob(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self._init_repo(root)
            workflows = root / ".github" / "workflows"
            workflows.mkdir(parents=True)
            ci = workflows / "ci.yml"
            old_commit = self._commit(
                root,
                ci,
                "name: CI\non:\n  workflow_dispatch:\n",
                "old workflow",
                "2026-07-27T09:00:00+00:00",
            )
            scheduled = (
                "name: CI\non:\n  workflow_dispatch:\n  schedule:\n"
                "    - cron: \"0 8 * * 0\"\n"
            )
            self._commit(
                root,
                ci,
                scheduled,
                "activate schedule",
                "2026-07-28T09:00:00+00:00",
            )
            note = root / "note.txt"
            descendant = self._commit(
                root,
                note,
                "descendant\n",
                "descendant",
                "2026-07-28T10:00:00+00:00",
            )
            activation = {
                "activated_at": datetime(
                    2026,
                    7,
                    28,
                    9,
                    tzinfo=timezone.utc,
                ),
                "commit_sha": subprocess.run(
                    ["git", "-C", str(root), "rev-parse", "HEAD^"],
                    check=True,
                    capture_output=True,
                    text=True,
                ).stdout.strip(),
                "blob_sha": subprocess.run(
                    [
                        "git",
                        "-C",
                        str(root),
                        "rev-parse",
                        "HEAD:.github/workflows/ci.yml",
                    ],
                    check=True,
                    capture_output=True,
                    text=True,
                ).stdout.strip(),
            }
            matcher = getattr(
                heartbeat_module,
                "_run_matches_activation",
                None,
            )
            self.assertIsNotNone(
                matcher,
                "workflow run ancestry proof is unavailable",
            )
            self.assertFalse(
                matcher(root, "ci.yml", old_commit, activation)
            )
            self.assertTrue(
                matcher(root, "ci.yml", descendant, activation)
            )
            changed = self._commit(
                root,
                ci,
                scheduled.replace("name: CI", "name: changed"),
                "change exact blob",
                "2026-07-28T11:00:00+00:00",
            )
            self.assertFalse(
                matcher(root, "ci.yml", changed, activation)
            )

    def test_remove_and_readd_exact_blob_restarts_activation(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self._init_repo(root)
            workflows = root / ".github" / "workflows"
            workflows.mkdir(parents=True)
            ci = workflows / "ci.yml"
            scheduled = (
                "name: CI\non:\n  workflow_dispatch:\n  schedule:\n"
                "    - cron: \"0 8 * * 0\"\n"
            )
            self._commit(
                root,
                ci,
                scheduled,
                "add schedule",
                "2026-07-27T10:00:00+00:00",
            )
            self._delete_and_commit(
                root,
                ci,
                "remove workflow",
                "2026-07-28T09:00:00+00:00",
            )
            readd_commit = self._commit(
                root,
                ci,
                scheduled,
                "readd workflow",
                "2026-07-28T10:00:00+00:00",
            )

            try:
                activation = derive_schedule_activation(
                    root,
                    "ci.yml",
                    "0 8 * * 0",
                )
            except HeartbeatError as exc:
                self.fail(
                    f"confirmed workflow removal must be a boundary: {exc}"
                )
            self.assertEqual(activation["commit_sha"], readd_commit)
            self.assertEqual(
                activation["activated_at"],
                datetime(2026, 7, 28, 10, tzinfo=timezone.utc),
            )

    def test_ancestral_blob_read_error_is_not_a_valid_boundary(self):
        workflow_file = "ci.yml"
        relative = ".github/workflows/ci.yml"
        current_commit = "c" * 40
        older_commit = "d" * 40
        current_blob = "a" * 40
        older_blob = "b" * 40
        scheduled = (
            "name: CI\non:\n  workflow_dispatch:\n  schedule:\n"
            "    - cron: \"0 8 * * 0\"\n"
        )
        responses = {
            ("show", f"HEAD:{relative}"): (0, scheduled),
            ("rev-parse", f"HEAD:{relative}"): (0, current_blob + "\n"),
            (
                "rev-list",
                "--first-parent",
                "HEAD",
                "--",
                relative,
            ): (0, f"{current_commit}\n{older_commit}\n"),
            ("rev-parse", f"{current_commit}:{relative}"): (
                0,
                current_blob + "\n",
            ),
            ("rev-parse", f"{older_commit}:{relative}"): (
                0,
                older_blob + "\n",
            ),
            ("show", f"{older_commit}:{relative}"): (128, ""),
            ("show", "-s", "--format=%cI", current_commit): (
                0,
                "2026-07-28T10:00:00+00:00\n",
            ),
        }

        def fake_run_git(_root, args, *, allow_failure=False):
            returncode, stdout = responses[tuple(args)]
            return subprocess.CompletedProcess(
                args,
                returncode,
                stdout=stdout,
                stderr="fixture read failure" if returncode else "",
            )

        with mock.patch.object(
            heartbeat_module,
            "_run_git",
            side_effect=fake_run_git,
        ):
            with self.assertRaisesRegex(HeartbeatError, "unavailable"):
                derive_schedule_activation(
                    Path("/fixture"),
                    workflow_file,
                    "0 8 * * 0",
                )

    def test_malformed_ancestral_yaml_invalidates_activation_provenance(self):
        malformed_sources = (
            "name: CI\non:\n  schedule: [\n",
            "name: CI\non:\n  schedule: {}\n",
            "name: CI\non: schedule\n",
            "name: CI\non: [push, schedule]\n",
        )
        for malformed in malformed_sources:
            with self.subTest(malformed=malformed):
                with tempfile.TemporaryDirectory() as directory:
                    root = Path(directory)
                    subprocess.run(["git", "init", "-q", str(root)], check=True)
                    subprocess.run(
                        ["git", "-C", str(root), "config", "user.name", "Fixture"],
                        check=True,
                    )
                    subprocess.run(
                        [
                            "git",
                            "-C",
                            str(root),
                            "config",
                            "user.email",
                            "fixture@example.invalid",
                        ],
                        check=True,
                    )
                    workflows = root / ".github" / "workflows"
                    workflows.mkdir(parents=True)
                    ci = workflows / "ci.yml"
                    self._commit(
                        root,
                        ci,
                        "name: CI\non:\n  workflow_dispatch:\n",
                        "create old workflow",
                        "2026-06-01T00:00:00+00:00",
                    )
                    self._commit(
                        root,
                        ci,
                        malformed,
                        "malformed schedule history",
                        "2026-07-20T00:00:00+00:00",
                    )
                    self._commit(
                        root,
                        ci,
                        (
                            "name: CI\non:\n  workflow_dispatch:\n  schedule:\n"
                            "    - cron: \"0 8 * * 0\"\n"
                        ),
                        "restore scheduled workflow",
                        "2026-07-28T10:00:00+00:00",
                    )

                    with self.assertRaisesRegex(HeartbeatError, "malformed"):
                        derive_schedule_activation(root, "ci.yml", "0 8 * * 0")

    def test_valid_non_schedule_trigger_forms_remain_absent(self):
        expected = "0 8 * * 0"
        self.assertFalse(_cron_present("name: CI\non: push\n", expected))
        self.assertFalse(
            _cron_present(
                "name: CI\non: [push, pull_request]\n",
                expected,
            )
        )

    def _commit(self, root, path, content, message, timestamp):
        path.write_text(content, encoding="utf-8")
        subprocess.run(["git", "-C", str(root), "add", str(path)], check=True)
        environment = {
            **os.environ,
            "GIT_AUTHOR_DATE": timestamp,
            "GIT_COMMITTER_DATE": timestamp,
        }
        subprocess.run(
            ["git", "-C", str(root), "commit", "-q", "-m", message],
            check=True,
            env=environment,
        )
        return subprocess.run(
            ["git", "-C", str(root), "rev-parse", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()

    def _init_repo(self, root):
        subprocess.run(["git", "init", "-q", str(root)], check=True)
        subprocess.run(
            ["git", "-C", str(root), "config", "user.name", "Fixture"],
            check=True,
        )
        subprocess.run(
            [
                "git",
                "-C",
                str(root),
                "config",
                "user.email",
                "fixture@example.invalid",
            ],
            check=True,
        )

    def _delete_and_commit(self, root, path, message, timestamp):
        path.unlink()
        subprocess.run(["git", "-C", str(root), "add", str(path)], check=True)
        environment = {
            **os.environ,
            "GIT_AUTHOR_DATE": timestamp,
            "GIT_COMMITTER_DATE": timestamp,
        }
        subprocess.run(
            ["git", "-C", str(root), "commit", "-q", "-m", message],
            check=True,
            env=environment,
        )


class PulseVersusDelegatedTests(unittest.TestCase):
    """The exit code follows the pulse, not every unclean row.

    A heartbeat's subject is whether each watched schedule is still firing and
    whether this run could evaluate it. A workflow that fired exactly on time
    and then failed is real, but automation-failure-escalation.yml watches all
    ten of these workflows and upserts one rolling issue for it — so a heartbeat
    that also goes red reports nothing new and becomes wallpaper.
    """

    def _row(self, workflow_file, state):
        return {"workflowFile": workflow_file, "state": state}

    def _receipt(self, *rows, gate="blocked"):
        return {"schemaVersion": 1, "gate": gate, "workflows": list(rows)}

    def test_the_2026_09_04_receipt_no_longer_exits_non_zero(self):
        # The exact rows from the run that stayed red after the canary recovered.
        receipt = self._receipt(
            self._row("surveillance-citations.yml", "failed"),
            self._row("surveillance-link-monitor.yml", "failed"),
            self._row("ci.yml", "pending_first_run"),
            self._row("maintenance-governance-digest.yml", "pending_first_run"),
        )
        pulse, delegated = heartbeat_module.classify_blockers(receipt)
        self.assertEqual(pulse, [])
        self.assertEqual(
            [name for name, _ in delegated],
            ["surveillance-citations.yml", "surveillance-link-monitor.yml"],
        )

    # Written out rather than read from the module. A test that takes the
    # classifier's own input to predict the classifier's output proves only that
    # the module is self-consistent; these four are the states evaluate_runs
    # emits for "the schedule itself is wrong", named independently.
    PULSE_STATES = (
        "unavailable",             # the runs could not be read
        "provenance_unavailable",  # a run could not be tied to the definition
        "stale",                   # it fired, but too long ago
        "missing",                 # it never fired inside its window
    )

    def test_every_pulse_state_still_exits_non_zero(self):
        for state in self.PULSE_STATES:
            with self.subTest(state=state):
                receipt = self._receipt(self._row("ci.yml", state))
                pulse, _ = heartbeat_module.classify_blockers(receipt)
                self.assertEqual([name for name, _ in pulse], ["ci.yml"])

    def test_a_pulse_failure_wins_over_a_delegated_one(self):
        receipt = self._receipt(
            self._row("surveillance-citations.yml", "failed"),
            self._row("maintenance-production-canary.yml", "stale"),
        )
        pulse, delegated = heartbeat_module.classify_blockers(receipt)
        self.assertEqual(
            [name for name, _ in pulse], ["maintenance-production-canary.yml"]
        )
        self.assertEqual(
            [name for name, _ in delegated], ["surveillance-citations.yml"]
        )

    def test_delegation_is_declared_narrowly_and_names_its_watcher(self):
        # The whole of this module's half of the fleet contract: one state, and
        # the watcher that actually owns it.
        self.assertEqual(heartbeat_module.DELEGATED_STATES, frozenset({"failed"}))
        self.assertEqual(
            heartbeat_module.DELEGATED_WATCHER,
            "automation-failure-escalation.yml",
        )
        # pending_first_run is receipt_summary's to defer, not this module's to
        # delegate: nothing is wrong yet, so there is nobody to hand it to.
        self.assertNotIn("pending_first_run", heartbeat_module.DELEGATED_STATES)
        self.assertIn("pending_first_run", DEFERRED_ROW_STATES)

    def test_a_state_nobody_classified_is_this_steward_s(self):
        # The hole the fleet contract closes. Classification is subtractive, so
        # a state added to evaluate_runs later lands in `pulse` and goes red.
        # Enumerating the owned states instead — which is what this module did
        # before — dropped an unknown state through both frozensets and exited
        # 0, turning a brand-new failure mode into silence.
        receipt = self._receipt(self._row("ci.yml", "quota_exhausted"))
        pulse, delegated = heartbeat_module.classify_blockers(receipt)
        self.assertEqual([name for name, _ in pulse], ["ci.yml"])
        self.assertEqual(delegated, [])

    def test_main_exits_two_on_a_state_nobody_classified(self):
        code, stderr = self._run_main_with_receipt(
            self._receipt(self._row("ci.yml", "quota_exhausted"))
        )
        self.assertEqual(code, 2)
        self.assertIn(f"heartbeat {FAILED_MARKER}:", stderr)
        self.assertNotIn("schedule is alive", stderr)

    def test_pending_first_run_alone_is_not_a_blocker(self):
        receipt = self._receipt(
            self._row("ci.yml", "pending_first_run"), gate="ready"
        )
        self.assertEqual(heartbeat_module.classify_blockers(receipt), ([], []))

    def test_a_malformed_receipt_names_no_blockers_rather_than_raising(self):
        for receipt in (None, {}, {"workflows": "not-a-list"}, {"workflows": [None]}):
            with self.subTest(receipt=receipt):
                self.assertEqual(
                    heartbeat_module.classify_blockers(receipt), ([], [])
                )

    def _run_main_with_receipt(self, receipt):
        """Drive main() to its exit with a canned receipt, capturing stderr."""
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "heartbeat.json"
            stderr = io.StringIO()
            with (
                mock.patch.object(
                    heartbeat_module, "fetch_runs", return_value=[]
                ),
                mock.patch.object(
                    heartbeat_module,
                    "derive_schedule_activation",
                    return_value=NOW,
                ),
                mock.patch.object(
                    heartbeat_module, "evaluate_runs", return_value=receipt
                ),
                mock.patch.dict(
                    os.environ,
                    {
                        "GITHUB_REPOSITORY": "example/repo",
                        "GITHUB_TOKEN": "PRIVATE TOKEN SENTINEL",
                    },
                ),
                contextlib.redirect_stderr(stderr),
            ):
                code = heartbeat_module.main(
                    ["--out", str(output)], now=lambda: NOW
                )
            return code, stderr.getvalue()

    def test_main_exits_zero_and_defers_when_only_watched_runs_failed(self):
        code, stderr = self._run_main_with_receipt(
            self._receipt(
                self._row("surveillance-citations.yml", "failed"),
                self._row("surveillance-link-monitor.yml", "failed"),
            )
        )
        self.assertEqual(code, 0)
        # The lead must not read as this steward's failure...
        self.assertTrue(stderr.startswith("heartbeat: gate=blocked"))
        # ...but the deferral must be stated, and name where it is tracked.
        self.assertIn("schedule is alive", stderr)
        self.assertIn("automation-failure-escalation.yml", stderr)
        self.assertIn("surveillance-citations.yml:failed", stderr)

    def test_main_exits_two_when_a_schedule_stopped_firing(self):
        code, stderr = self._run_main_with_receipt(
            self._receipt(self._row("maintenance-production-canary.yml", "stale"))
        )
        self.assertEqual(code, 2)
        self.assertIn(f"heartbeat {FAILED_MARKER}:", stderr)
        # A pulse failure is not a deferral; it must not claim the schedule is fine.
        self.assertNotIn("schedule is alive", stderr)

    def test_main_exits_zero_when_every_row_is_healthy(self):
        code, stderr = self._run_main_with_receipt(
            self._receipt(self._row("ci.yml", "success"), gate="ready")
        )
        self.assertEqual(code, 0)
        self.assertNotIn(FAILED_MARKER, stderr)

    def test_a_workflow_the_escalation_does_not_watch_is_not_delegable(self):
        self.assertNotIn("ci.yml", heartbeat_module.ESCALATED_WORKFLOWS)
        self.assertIn(
            "surveillance-citations.yml", heartbeat_module.ESCALATED_WORKFLOWS
        )

    def test_a_failed_ci_run_stays_this_heartbeats_own(self):
        # The regression this closes. ci.yml's Sunday run is the clean-room
        # release rehearsal; the escalation's workflow_run list does not cover
        # it, so deferring it would hand the failure to nobody.
        pulse, delegated = heartbeat_module.classify_blockers(
            self._receipt(self._row("ci.yml", "failed"))
        )
        self.assertEqual([name for name, _ in pulse], ["ci.yml"])
        self.assertEqual(delegated, [])

    def test_main_exits_two_when_only_an_unwatched_workflow_failed(self):
        code, stderr = self._run_main_with_receipt(
            self._receipt(self._row("ci.yml", "failed"))
        )
        self.assertEqual(code, 2)
        self.assertIn(f"heartbeat {FAILED_MARKER}:", stderr)
        # It must not claim someone else has this one.
        self.assertNotIn("schedule is alive", stderr)

    def test_a_watched_workflow_failure_is_still_deferred(self):
        # ...and the fix must not swallow the deferral it was built for.
        pulse, delegated = heartbeat_module.classify_blockers(
            self._receipt(self._row("surveillance-citations.yml", "failed"))
        )
        self.assertEqual(pulse, [])
        self.assertEqual(
            [name for name, _ in delegated], ["surveillance-citations.yml"]
        )

    def test_the_receipt_records_the_pulse_alongside_the_gate(self):
        # evaluate_runs must emit `pulse` so the uploaded artifact is
        # self-describing, without changing what `gate` means.
        receipt = evaluate_runs(
            {"ci.yml": 1},
            {"ci.yml": []},
            now=NOW,
            activation_records={"ci.yml": None},
            run_provenance={"ci.yml": {}},
        )
        self.assertEqual(receipt["gate"], "blocked")
        self.assertEqual(receipt["pulse"], "blocked")
        self.assertIn("workflows", receipt)


class DelegationHandoffTests(unittest.TestCase):
    """A delegation is a claim about another workflow. Verify it.

    `DELEGATED_WATCHER` is a string in a log line: on its own it asserts that
    automation-failure-escalation.yml is holding these rows, and asserts it just
    as confidently when that is false. It was false for `ci.yml` from #531 until
    2026-09-09 — the heartbeat deferred a failed clean-room release rehearsal to
    a watcher whose `workflow_run` list has never included CI, so both jobs were
    green and nobody was looking.

    So the handoff is re-derived here from the two YAML files on every run,
    resolving each EXPECTATIONS filename to the workflow `name:` the escalation
    actually matches on. It is checked in BOTH directions on purpose:

    - narrowing the escalation's list breaks the first test, which is the drift
      this exists to catch;
    - widening it breaks the second, which says the exclusion is no longer
      justified and ESCALATED_PREFIXES should widen with it.

    Either way the pin fails loudly rather than leaving a monitor deferring into
    a void.
    """

    ESCALATION = (
        Path(__file__).resolve().parents[2]
        / ".github"
        / "workflows"
        / heartbeat_module.DELEGATED_WATCHER
    )

    @classmethod
    def setUpClass(cls):
        document = yaml.safe_load(cls.ESCALATION.read_text(encoding="utf-8"))
        # PyYAML parses the bare key `on` as boolean True.
        triggers = document.get("on") or document.get(True)
        cls.watched = set(triggers["workflow_run"]["workflows"])

    def _workflow_name(self, workflow_file):
        path = self.ESCALATION.parent / workflow_file
        self.assertTrue(path.exists(), f"{workflow_file} is watched but absent")
        return yaml.safe_load(path.read_text(encoding="utf-8"))["name"]

    def test_the_watcher_named_in_the_deferral_line_exists(self):
        # The line points a reader somewhere; the somewhere has to be real.
        self.assertTrue(self.ESCALATION.exists())
        self.assertTrue(self.watched, "the escalation watches nothing at all")

    def test_every_delegable_workflow_is_actually_watched(self):
        for workflow_file in sorted(heartbeat_module.ESCALATED_WORKFLOWS):
            with self.subTest(workflow=workflow_file):
                self.assertIn(
                    self._workflow_name(workflow_file),
                    self.watched,
                    f"{workflow_file} is delegated to {heartbeat_module.DELEGATED_WATCHER}, "
                    "which does not watch it — the deferral would go nowhere",
                )

    def test_every_excluded_workflow_is_excluded_because_nobody_watches_it(self):
        unwatched = set(EXPECTATIONS) - heartbeat_module.ESCALATED_WORKFLOWS
        for workflow_file in sorted(unwatched):
            with self.subTest(workflow=workflow_file):
                self.assertNotIn(
                    self._workflow_name(workflow_file),
                    self.watched,
                    f"{workflow_file} IS watched now — widen ESCALATED_PREFIXES "
                    "so its failures are deferred rather than double-reported",
                )

    def test_the_exclusion_is_not_vacuous(self):
        # If EXPECTATIONS ever became all-maintenance/surveillance, the test
        # above would pass over an empty set and stop meaning anything. Today
        # ci.yml, production-release-train.yml and approved-head-guard.yml are the
        # rows the escalation does not cover (none is maintenance-*/surveillance-*),
        # so a failed run of any keeps the heartbeat itself red; when that stops
        # being true this assertion is the prompt to re-read the set. A guard sweep
        # that trips a PR fails by design; the next slot, with the label gone, passes.
        self.assertEqual(
            set(EXPECTATIONS) - heartbeat_module.ESCALATED_WORKFLOWS,
            {"ci.yml", "production-release-train.yml", "approved-head-guard.yml"},
        )


if __name__ == "__main__":
    unittest.main()
