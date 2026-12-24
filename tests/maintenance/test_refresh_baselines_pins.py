"""Pin the credential and artifact boundaries on read-only baseline collection."""

import subprocess
import sys
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "13_Faculty_Resources" / "_automation"))

from maintenance.validate_scheduled_workflows import PINNED_ACTIONS  # noqa: E402

WORKFLOWS = ROOT / ".github" / "workflows"


class RefreshBaselinesPins(unittest.TestCase):
    def setUp(self):
        path = WORKFLOWS / "collect-visual-baselines.yml"
        self.source = path.read_text(encoding="utf-8")
        self.workflow = yaml.safe_load(self.source)
        self.job = self.workflow["jobs"]["refresh-baselines"]
        self.steps = self.job["steps"]

    def test_legacy_dispatch_is_removed(self):
        self.assertFalse((WORKFLOWS / "refresh-baselines.yml").exists())

    def test_job_has_no_write_authority_or_secrets(self):
        self.assertEqual(self.workflow["permissions"], {"contents": "read"})
        self.assertNotIn("permissions", self.job)
        self.assertNotIn("environment", self.job)
        for forbidden in ("secrets.", "github.token", "git push", "git commit", "actions/cache@"):
            self.assertNotIn(forbidden, self.source)
        self.assertEqual(self.job["runs-on"], "ubuntu-latest")

    def test_dispatch_builds_only_its_protected_main_commit(self):
        triggers = self.workflow.get("on", self.workflow.get(True))
        self.assertEqual(triggers, {"workflow_dispatch": None})
        self.assertEqual(
            self.job["if"], "github.ref == 'refs/heads/main' && github.ref_protected"
        )
        checkouts = [
            step for step in self.steps if step.get("uses", "").startswith("actions/checkout@")
        ]
        self.assertEqual(checkouts, [self.steps[1]])
        self.assertEqual(checkouts[0]["with"], {
            "ref": "${{ github.sha }}",
            "lfs": False,
            "persist-credentials": False,
        })

    def test_guard_checks_the_exact_protected_branch_before_checkout(self):
        for ref, protected, allowed in (
            ("refs/heads/main", "true", True),
            ("refs/heads/main", "false", False),
            ("refs/heads/Main", "true", False),
            ("refs/heads/feature", "true", False),
            ("refs/tags/main", "true", False),
        ):
            with self.subTest(ref=ref, protected=protected):
                result = subprocess.run(
                    ["/bin/bash", "-e", "-c", self.steps[0]["run"]],
                    env={"GITHUB_REF": ref, "GITHUB_REF_PROTECTED": protected},
                    capture_output=True,
                    text=True,
                    check=False,
                )
                self.assertEqual(result.returncode == 0, allowed, result.stdout + result.stderr)

    def test_only_pngs_leave_the_runner_in_a_sha_labeled_artifact(self):
        uploads = [step for step in self.steps if step.get("uses", "").startswith("actions/upload-artifact@")]
        self.assertEqual(len(uploads), 1)
        self.assertIs(uploads[0], self.steps[-1])
        config = uploads[0]["with"]
        self.assertEqual(config["path"], "tests/smoke/baseline/**/*.png")
        self.assertEqual(config["name"], "visual-baselines-${{ github.sha }}")
        self.assertEqual(config["if-no-files-found"], "error")

    def test_every_action_is_pinned_to_an_approved_sha(self):
        for step in self.steps:
            if "uses" in step:
                action, _, pin = step["uses"].partition("@")
                self.assertEqual(PINNED_ACTIONS.get(action), pin)


if __name__ == "__main__":
    unittest.main()
