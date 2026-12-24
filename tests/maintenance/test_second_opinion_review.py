"""The second-opinion reviewer stays advisory, keeps its key away from forks, and scrubs first.

`.github/workflows/second-opinion-review.yml` sends pull-request patches to the OpenAI API with
the repo secret OPENAI_REVIEW_KEY. Three properties matter more than the review itself, and a
green run would not show any of them breaking:

- it never blocks a merge (job `continue-on-error`, the script exits 0 on runtime failure);
- the key never reaches PR code: `pull_request_target` runs the base branch's workflow and
  script, and nothing may check out or run the PR head;
- curriculum content is never sent, and secret- and PHI-shaped strings are scrubbed first
  (the script's own --self-test, run here so the pre-push hook catches a regression).
"""

import os
import subprocess
import sys
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github" / "workflows" / "second-opinion-review.yml"
SCRIPT = ROOT / "bin" / "second_opinion_review.py"


def _workflow():
    document = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    document["on"] = document.get("on") or document.pop(True)
    return document


class AdvisoryNeverBlocks(unittest.TestCase):
    def test_job_continues_on_error(self):
        job = _workflow()["jobs"]["review"]
        self.assertIs(job.get("continue-on-error"), True)

    def test_runtime_failures_exit_zero(self):
        env = {k: v for k, v in os.environ.items()
               if k not in {"GITHUB_TOKEN", "OPENAI_REVIEW_KEY", "PR_NUMBER"}}
        result = subprocess.run([sys.executable, str(SCRIPT)], env=env,
                                capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


class KeyStaysAwayFromForks(unittest.TestCase):
    def test_trigger_runs_base_branch_code(self):
        triggers = _workflow()["on"]
        self.assertIn("pull_request_target", triggers)
        self.assertNotIn("pull_request", triggers)
        self.assertNotIn("push", triggers)
        self.assertNotIn("synchronize", triggers["pull_request_target"]["types"])

    def test_pr_head_is_never_checked_out_or_run(self):
        text = WORKFLOW.read_text(encoding="utf-8")
        for forbidden in ("pull_request.head.sha", "pull_request.head.ref", "head_ref",
                          "refs/pull/", "merge_commit_sha"):
            self.assertNotIn(forbidden, text)
        for step in _workflow()["jobs"]["review"]["steps"]:
            if str(step.get("uses", "")).startswith("actions/checkout@"):
                self.assertNotIn("ref", step.get("with", {}))
                self.assertNotIn("repository", step.get("with", {}))

    def test_least_privilege(self):
        self.assertEqual(_workflow()["permissions"],
                         {"contents": "read", "pull-requests": "write", "issues": "write"})

    def test_checkout_keeps_no_credentials(self):
        steps = _workflow()["jobs"]["review"]["steps"]
        checkout = [s for s in steps if str(s.get("uses", "")).startswith("actions/checkout@")]
        self.assertEqual(len(checkout), 1)
        self.assertIs(checkout[0]["with"]["persist-credentials"], False)


class ScrubAndFilters(unittest.TestCase):
    def test_self_test_passes(self):
        result = subprocess.run([sys.executable, str(SCRIPT), "--self-test"],
                                capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
