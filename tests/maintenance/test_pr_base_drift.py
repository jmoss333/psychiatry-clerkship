"""Pins the read-only PR base-drift advisory and its least-privilege workflow."""

import importlib
import io
import os
import json
import subprocess
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

import yaml


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "13_Faculty_Resources" / "_automation"))
try:
    drift = importlib.import_module("maintenance.pr_base_drift")
except ModuleNotFoundError:
    drift = None
from maintenance.validate_scheduled_workflows import PINNED_ACTIONS

WORKFLOW = ROOT / ".github" / "workflows" / "pr-base-drift.yml"


class Response:
    def __init__(self, payload=None, *, status=200):
        self.raw = json.dumps(payload).encode("utf-8")
        self.status = status
        self.closed = False

    def read(self, limit):
        return self.raw

    def close(self):
        self.closed = True


class Opener:
    def __init__(self, *responses):
        self.responses = iter(responses)
        self.requests = []

    def open(self, request, *, timeout):
        self.requests.append((request, timeout))
        return next(self.responses)


def report(verdict, *, conflicts=False, behind=0, material=None):
    return {
        "verdict": verdict,
        "mergeConflicts": conflicts,
        "commitsBehindBase": behind,
        "materialDivergence": list(material or []),
        "alreadyOnBase": ["page.md"] if verdict == "SUPERSEDED" else [],
    }


class DecisionTests(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(drift, "the base-drift advisory module must exist")

    def test_conflict_is_neutral_and_explicitly_advisory(self):
        output = drift.build_report_output(report("DIVERGENT", conflicts=True, behind=4))
        self.assertEqual(output["conclusion"], "neutral")
        self.assertEqual(output["title"], "Merge conflict with main")
        self.assertIn("advisory", output["summary"].lower())
        self.assertIn("4 commits", output["summary"])

    def test_clean_material_drift_is_neutral_and_names_bounded_paths(self):
        paths = [f"tests/file-{n}.test.mjs" for n in range(20)]
        output = drift.build_report_output(report("DIVERGENT", behind=2, material=paths))
        self.assertEqual(output["conclusion"], "neutral")
        self.assertEqual(output["title"], "Base drift touches this PR's files or tests")
        self.assertIn("tests/file-0.test.mjs", output["text"])
        self.assertNotIn("tests/file-19.test.mjs", output["text"])
        self.assertIn("more", output["text"])

    def test_stale_without_material_overlap_stays_successful(self):
        output = drift.build_report_output(report("STALE", behind=7))
        self.assertEqual(output["conclusion"], "success")
        self.assertEqual(output["title"], "Mergeable; 7 commits behind main")
        self.assertNotIn("safe to merge", output["summary"].lower())

    def test_current_is_success_and_superseded_is_neutral(self):
        current = drift.build_report_output(report("CURRENT"))
        superseded = drift.build_report_output(report("SUPERSEDED", behind=3))
        self.assertEqual(current["conclusion"], "success")
        self.assertEqual(current["title"], "Current with main")
        self.assertEqual(superseded["conclusion"], "neutral")
        self.assertEqual(superseded["title"], "Changes may already be on main")

    def test_untrusted_paths_cannot_inject_markdown_or_control_characters(self):
        output = drift.build_report_output(
            report("DIVERGENT", material=["bad\n## forged", "tick`path", "x" * 400])
        )
        self.assertNotIn("\n## forged", output["text"])
        self.assertNotIn("tick`path", output["text"])
        self.assertLess(len(output["text"]), 1000)


class APITests(unittest.TestCase):
    def setUp(self):
        self.assertIsNotNone(drift, "the base-drift advisory module must exist")

    def test_open_pull_listing_is_get_only_paginated_and_bounded(self):
        first = [
            {"number": n + 1, "state": "open", "base": {"ref": "main"},
             "head": {"sha": f"{n + 1:040x}"}}
            for n in range(100)
        ]
        second = [
            {"number": 101, "state": "open", "base": {"ref": "main"},
             "head": {"sha": "f" * 40}}
        ]
        pages = [Response(first), Response(second)]
        opener = Opener(*pages)
        pulls = drift.fetch_open_pulls("owner/repo", "token", opener=opener)
        self.assertEqual(len(pulls), 101)
        self.assertTrue(all(page.closed for page in pages))
        self.assertEqual([request.get_method() for request, _ in opener.requests], ["GET", "GET"])
        self.assertTrue(opener.requests[0][0].full_url.endswith("state=open&base=main&per_page=100&page=1"))
        self.assertTrue(opener.requests[1][0].full_url.endswith("state=open&base=main&per_page=100&page=2"))

    def test_invalid_or_oversized_pull_inventory_fails_closed(self):
        bad = {"number": 1, "state": "open", "base": {"ref": "main"},
               "head": {"sha": "not-a-sha"}}
        with self.assertRaises(drift.DriftError):
            drift.fetch_open_pulls("owner/repo", "token", opener=Opener(Response([bad])))

        full = [
            {"number": n + 1, "state": "open", "base": {"ref": "main"},
             "head": {"sha": f"{n + 1:040x}"}}
            for n in range(100)
        ]
        with self.assertRaises(drift.DriftError):
            drift.fetch_open_pulls(
                "owner/repo", "token", opener=Opener(Response(full), Response(full), Response([full[0]]))
            )

    def test_summary_reports_both_success_and_missing_evidence_using_get_only(self):
        revision = "c" * 40
        heads = ["a" * 40, "b" * 40]
        inventory = [
            {"number": number, "state": "open", "base": {"ref": "main"}, "head": {"sha": head}}
            for number, head in enumerate(heads, start=1)
        ]
        opener = Opener(Response(inventory))
        output = io.StringIO()
        errors = io.StringIO()
        with patch.dict(os.environ, {"GITHUB_REPOSITORY": "owner/repo", "GITHUB_TOKEN": "test-token"}), \
                patch.object(drift, "_git_fetch"), patch.object(drift, "git", return_value=revision), \
                patch.object(drift, "_analyse_pull", side_effect=[
                    (heads[0], report("CURRENT")), drift.DriftError("second PR could not be read"),
                ]), redirect_stdout(output), redirect_stderr(errors):
            self.assertEqual(drift.main(["--repo-root", str(ROOT)], opener=opener), 2)

        self.assertEqual(len(opener.requests), 1)
        request, _ = opener.requests[0]
        self.assertEqual(request.get_method(), "GET")
        self.assertIsNone(request.data)
        self.assertIn(f"main `{revision}`", output.getvalue())
        self.assertIn("[PR #1](https://github.com/owner/repo/pull/1) · Current with main", output.getvalue())
        self.assertIn("[PR #2](https://github.com/owner/repo/pull/2) · Base-drift evidence unavailable", output.getvalue())
        self.assertIn("incomplete for PR(s): #2", errors.getvalue())


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.assertTrue(WORKFLOW.is_file(), "the base-drift workflow must exist")
        self.document = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
        self.triggers = self.document.get("on", self.document.get(True))

    def test_main_moves_and_manual_refresh_are_the_only_triggers(self):
        self.assertEqual(self.triggers, {
            "push": {"branches": ["main"]},
            "workflow_dispatch": None,
        })

    def test_permissions_are_read_only(self):
        self.assertEqual(
            self.document["permissions"],
            {"contents": "read", "pull-requests": "read"},
        )

    def test_exact_protected_main_is_required_before_checkout(self):
        job = self.document["jobs"]["base-drift"]
        self.assertEqual(job.get("if"), "github.ref == 'refs/heads/main' && github.ref_protected")
        guard = job["steps"][0]["run"]
        for ref, protected, allowed in (
            ("refs/heads/main", "true", True),
            ("refs/heads/main", "false", False),
            ("refs/heads/Main", "true", False),
            ("refs/heads/feature", "true", False),
            ("refs/tags/main", "true", False),
            ("", "", False),
        ):
            with self.subTest(ref=ref, protected=protected):
                result = subprocess.run(
                    ["/bin/bash", "-e", "-c", guard],
                    env={"GITHUB_REF": ref, "GITHUB_REF_PROTECTED": protected},
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(result.returncode == 0, allowed, result.stdout + result.stderr)

    def test_workflow_runs_the_trusted_reporter_without_branch_mutation(self):
        steps = self.document["jobs"]["base-drift"]["steps"]
        checkout = [step for step in steps if str(step.get("uses", "")).startswith("actions/checkout@")]
        self.assertEqual(checkout, [steps[1]])
        self.assertEqual(checkout[0]["with"], {
            "ref": "${{ github.sha }}",
            "fetch-depth": 0,
            "lfs": False,
            "persist-credentials": False,
        })
        run = "\n".join(str(step.get("run", "")) for step in steps)
        self.assertIn('maintenance/pr_base_drift.py >> "$GITHUB_STEP_SUMMARY"', run)
        for forbidden in ("git push", "git rebase", "gh pr comment", "/comments", "check-runs"):
            self.assertNotIn(forbidden, run)

    def test_every_action_is_pinned_to_the_repository_approved_sha(self):
        steps = self.document["jobs"]["base-drift"]["steps"]
        for step in steps:
            uses = step.get("uses")
            if not uses:
                continue
            action, _, revision = uses.partition("@")
            self.assertEqual(PINNED_ACTIONS.get(action), revision)

    def test_reporter_source_contains_no_check_branch_or_comment_mutation(self):
        source = (ROOT / "13_Faculty_Resources" / "_automation" / "maintenance"
                  / "pr_base_drift.py").read_text(encoding="utf-8")
        for forbidden in ("git push", "git rebase", "gh pr comment", "/comments", "check-runs"):
            self.assertNotIn(forbidden, source)


if __name__ == "__main__":
    unittest.main()
