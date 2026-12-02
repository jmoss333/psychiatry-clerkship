"""Pin the credential and artifact boundaries on read-only baseline collection."""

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

    def test_dispatch_checks_a_full_commit_before_checking_out(self):
        triggers = self.workflow.get("on", self.workflow.get(True))
        self.assertEqual(set(triggers), {"workflow_dispatch"})
        required = triggers["workflow_dispatch"]["inputs"]["head_sha"]["required"]
        self.assertIs(required, True)
        self.assertEqual(
            self.job["if"], "github.ref == format('refs/heads/{0}', github.event.repository.default_branch)"
        )
        self.assertIn("^[0-9a-f]{40}$", self.steps[0]["run"])
        self.assertEqual(self.steps[0]["env"]["TARGET_SHA"], "${{ inputs.head_sha }}")
        self.assertEqual(self.steps[1]["with"]["ref"], "${{ inputs.head_sha }}")
        self.assertIs(self.steps[1]["with"]["persist-credentials"], False)

    def test_only_pngs_leave_the_runner_in_a_sha_labeled_artifact(self):
        uploads = [step for step in self.steps if step.get("uses", "").startswith("actions/upload-artifact@")]
        self.assertEqual(len(uploads), 1)
        self.assertIs(uploads[0], self.steps[-1])
        config = uploads[0]["with"]
        self.assertEqual(config["path"], "tests/smoke/baseline/**/*.png")
        self.assertEqual(config["name"], "visual-baselines-${{ inputs.head_sha }}")
        self.assertEqual(config["if-no-files-found"], "error")

    def test_every_action_is_pinned_to_an_approved_sha(self):
        for step in self.steps:
            if "uses" in step:
                action, _, pin = step["uses"].partition("@")
                self.assertEqual(PINNED_ACTIONS.get(action), pin)


if __name__ == "__main__":
    unittest.main()
