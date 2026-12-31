"""The second-opinion reviewer stays advisory, keeps its key away from forks, and scrubs first.

`.github/workflows/second-opinion-review.yml` sends pull-request patches to the OpenAI API with
the repo secret OPENAI_REVIEW_KEY. Three properties matter more than the review itself, and a
green run would not show any of them breaking:

- it never blocks a merge (job `continue-on-error`, the script exits 0 on runtime failure);
- the key never reaches PR code: the review runs on `workflow_run` from the relay, so the
  workflow and script always come from `main`, and nothing may check out or run the PR head;
- it can start at all: `pull_request_target` is blocked on this public repository (every run
  from 2026-12-18 to 2026-12-31 failed at startup with no jobs), so it must not come back;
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
RELAY = ROOT / ".github" / "workflows" / "second-opinion-review-relay.yml"
SCRIPT = ROOT / "bin" / "second_opinion_review.py"


def _workflow(path=WORKFLOW):
    document = yaml.safe_load(path.read_text(encoding="utf-8"))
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
    def test_trigger_runs_main_branch_code(self):
        triggers = _workflow()["on"]
        self.assertEqual(set(triggers), {"workflow_run", "workflow_dispatch"})
        relay_name = _workflow(RELAY)["name"]
        self.assertEqual(triggers["workflow_run"]["workflows"], [relay_name])
        self.assertEqual(triggers["workflow_run"]["types"], ["completed"])
        condition = _workflow()["jobs"]["review"]["if"]
        self.assertIn("github.event.workflow_run.event == 'pull_request'", condition)
        self.assertIn("github.event.workflow_run.conclusion == 'success'", condition)

    def test_no_pull_request_target(self):
        for path in (WORKFLOW, RELAY):
            self.assertNotIn("pull_request_target", _workflow(path)["on"], path.name)

    def test_relay_holds_nothing(self):
        relay = _workflow(RELAY)
        self.assertEqual(set(relay["on"]), {"pull_request"})
        self.assertNotIn("synchronize", relay["on"]["pull_request"]["types"])
        self.assertEqual(relay["permissions"], {})
        text = RELAY.read_text(encoding="utf-8")
        self.assertNotIn("secrets.", text)
        for job in relay["jobs"].values():
            self.assertEqual(job.get("permissions"), {})
            for step in job["steps"]:
                self.assertNotIn("uses", step)

    def test_relay_path_matches_script(self):
        rel = RELAY.relative_to(ROOT).as_posix()
        self.assertIn(f'RELAY_WORKFLOW_PATH = "{rel}"', SCRIPT.read_text(encoding="utf-8"))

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
        self.assertEqual(_workflow()["permissions"], {})
        self.assertEqual(_workflow()["jobs"]["review"]["permissions"],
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
