"""Synthetic cases for the approved-head guard (bin/approved_head_guard.py) and its workflow.

Every case builds a throwaway git repository in a temp dir and drives the real fingerprint
code against it; GitHub is a recording fake, so nothing touches the network.
"""

import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.append(str(ROOT / "bin"))
from _git_env import scrub_inherited_git_env  # noqa: E402

# Builds git repositories: an inherited GIT_DIR (pre-push hook) would aim them at this repo.
scrub_inherited_git_env()

SCRIPT = ROOT / "bin" / "approved_head_guard.py"
WORKFLOW = ROOT / ".github" / "workflows" / "approved-head-guard.yml"
RELAY = ROOT / ".github" / "workflows" / "approved-head-guard-relay.yml"

_spec = importlib.util.spec_from_file_location("approved_head_guard", SCRIPT)
guard = importlib.util.module_from_spec(_spec)
sys.modules["approved_head_guard"] = guard  # dataclasses resolve annotations via sys.modules
_spec.loader.exec_module(guard)

GIT_ENV = {
    **os.environ,
    "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
    "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid",
    "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": os.devnull,
}


class Repo:
    def __init__(self, path):
        self.path = str(path)
        self.git("init", "-q", "-b", "main")

    def git(self, *args):
        return subprocess.run(
            ["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
             "-C", self.path, *args],
            env=GIT_ENV, check=True, capture_output=True, text=True,
        ).stdout.strip()

    def write(self, name, text=None, data=None):
        p = Path(self.path) / name
        p.parent.mkdir(parents=True, exist_ok=True)
        if data is not None:
            p.write_bytes(data)
        else:
            p.write_text(text, encoding="utf-8")

    def commit(self, msg):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", msg)
        return self.git("rev-parse", "HEAD")


def lines(n, tag="line"):
    return "".join(f"{tag} {i}\n" for i in range(1, n + 1))


class FakeGitHub(guard.GitHub):
    """Records every call; answers pulls/comments from fixtures."""

    def __init__(self, pull, comments=(), review=None):
        self.calls = []
        self._pull = pull
        self._comments = list(comments)
        self._review = review or {
            "state": "APPROVED", "commit_id": pull["head"]["sha"],
            "user": {"login": "jmoss333"},
        }
        super().__init__("owner/repo", self._run)

    def _run(self, args, stdin):
        self.calls.append((tuple(args), stdin))
        if args[:2] == ["api", "repos/owner/repo/pulls/7"]:
            return json.dumps(self._pull)
        if args[0] == "api" and "/reviews/" in args[1]:
            return json.dumps(self._review)
        if args[0] == "api" and "--paginate" in args:
            return json.dumps([self._comments])
        return "{}"

    def verbs(self):
        out = []
        for args, stdin in self.calls:
            if args[:2] == ("pr", "ready"):
                out.append("draft")
            elif "DELETE" in args:
                out.append("unlabel")
            elif any(a.endswith("/comments") for a in args) and "POST" in args:
                out.append("comment")
            elif any(a.endswith("/labels") for a in args) and "POST" in args:
                out.append("label")
            elif any("/statuses/" in a for a in args):
                out.append("status:" + json.loads(stdin)["state"])
        return out

    def posted_bodies(self):
        return [json.loads(stdin)["body"] for args, stdin in self.calls
                if stdin and any(a.endswith("/comments") for a in args)]


def pull(head, labels=(), draft=False, state="open"):
    return {"state": state, "draft": draft, "head": {"sha": head}, "base": {"ref": "main"},
            "labels": [{"name": n} for n in labels]}


def receipt_comment(head, base, fp, login="jmoss333", cid=1):
    return {"id": cid, "user": {"login": login},
            "body": guard.receipt_body(
                head, base, fp, "Josh Moss, MD",
                "chat://thread/test-session#message/test-approval", "owner/repo#7")}


class Scenario(unittest.TestCase):
    """main: a.txt (30 lines). PR branch: edits line 5 of a.txt, adds pr.md."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.repo = Repo(self.tmp.name)
        self.repo.write("a.txt", lines(30))
        self.repo.write("other.txt", "x\n")
        self.repo.commit("base")
        self.repo.git("checkout", "-q", "-b", "pr")
        text = lines(30).replace("line 5\n", "line 5 — approved wording\n")
        self.repo.write("a.txt", text)
        self.repo.write("pr.md", "# new page\n")
        self.approved_head = self.repo.commit("pr change")
        self.approved_base, self.approved_fp = guard.fingerprint(self.repo.path, "main", "pr")

    def tearDown(self):
        self.tmp.cleanup()

    def check(self, gh, *extra):
        args = guard.build_parser().parse_args(
            ["--repo-dir", self.repo.path, "check", "--repo", "owner/repo", "--pr", "7",
             "--local-refs", "main", "pr", *extra])
        return guard.cmd_check(args, gh)

    def approved_gh(self, head, **kw):
        return FakeGitHub(pull(head, labels=[guard.LABEL], **kw),
                          [receipt_comment(self.approved_head, self.approved_base,
                                           self.approved_fp)])

    def resync_from_main(self):
        """main moves: same file, far-away line + a new file; then main is merged into pr."""
        self.repo.git("checkout", "-q", "main")
        self.repo.write("a.txt", lines(30).replace("line 25\n", "line 25 changed on main\n"))
        self.repo.write("main-only.txt", "landed on main\n")
        self.repo.commit("main moves")
        self.repo.git("checkout", "-q", "pr")
        self.repo.git("merge", "-q", "--no-edit", "main")
        return self.repo.git("rev-parse", "HEAD")


class ResyncOnly(Scenario):
    def test_resync_from_main_keeps_the_fingerprint(self):
        new_head = self.resync_from_main()
        self.assertNotEqual(new_head, self.approved_head)
        _mb, fp = guard.fingerprint(self.repo.path, "main", "pr")
        self.assertEqual(fp, self.approved_fp)

    def test_resync_requires_a_fresh_receipt(self):
        new_head = self.resync_from_main()
        gh = self.approved_gh(new_head)
        self.assertEqual(self.check(gh, "--apply", "--status"), 1)
        self.assertEqual(gh.verbs(), ["comment", "unlabel", "draft", "status:failure"])

    def test_main_moving_without_a_resync_also_passes(self):
        self.repo.git("checkout", "-q", "main")
        self.repo.write("other.txt", "y\n")
        self.repo.commit("main moves, pr not re-synced")
        gh = self.approved_gh(self.approved_head)
        self.assertEqual(self.check(gh, "--apply"), 0)
        self.assertEqual(gh.verbs(), [])


class ContentChange(Scenario):
    def push_content(self):
        text = (Path(self.repo.path) / "a.txt").read_text()
        self.repo.write("a.txt", text.replace("line 6\n", "line 6 — changed after approval\n"))
        return self.repo.commit("post-approval content")

    def test_content_change_trips_unlabels_drafts_comments_and_fails(self):
        head = self.push_content()
        gh = self.approved_gh(head)
        self.assertEqual(self.check(gh, "--apply", "--status"), 1)
        self.assertEqual(gh.verbs(), ["comment", "unlabel", "draft", "status:failure"])
        body = gh.posted_bodies()[-1]
        self.assertIn(guard.TRIP_SENTENCE, body.lower())
        self.assertIn(self.approved_head, body)
        self.assertIn(head, body)
        self.assertIsNone(guard.RECEIPT_RE.search(body), "a trip comment is never a receipt")

    def test_content_change_after_a_resync_still_trips(self):
        self.resync_from_main()
        head = self.push_content()
        self.assertEqual(self.check(self.approved_gh(head), "--apply"), 1)

    def test_conflict_resolution_that_rewrites_approved_lines_trips(self):
        self.repo.git("checkout", "-q", "main")
        self.repo.write("a.txt", lines(30).replace("line 5\n", "line 5 — main's wording\n"))
        self.repo.commit("main edits the same line")
        self.repo.git("checkout", "-q", "pr")
        subprocess.run(["git", "-C", self.repo.path, "merge", "-q", "main"], env=GIT_ENV,
                       capture_output=True)
        self.repo.write("a.txt", lines(30).replace("line 5\n", "line 5 — merged wording\n"))
        head = self.repo.commit("resolve")
        self.assertEqual(self.check(self.approved_gh(head)), 1)

    def test_binary_change_trips(self):
        self.repo.write("img.bin", data=b"\x00\x01\x02")
        self.repo.commit("binary before approval")
        _mb, before = guard.fingerprint(self.repo.path, "main", "pr")
        self.repo.write("img.bin", data=b"\x00\x01\x03")
        self.repo.commit("binary after approval")
        _mb, after = guard.fingerprint(self.repo.path, "main", "pr")
        self.assertNotEqual(before, after)

    def test_draft_pr_is_not_re_drafted(self):
        head = self.push_content()
        gh = self.approved_gh(head, draft=True)
        self.assertEqual(self.check(gh, "--apply"), 1)
        self.assertEqual(gh.verbs(), ["comment", "unlabel"])

    def test_without_apply_it_only_reports(self):
        head = self.push_content()
        gh = self.approved_gh(head)
        self.assertEqual(self.check(gh), 1)
        self.assertEqual(gh.verbs(), [])

    def test_moving_an_identical_substitution_to_another_hunk_trips(self):
        self.repo.git("checkout", "-q", "main")
        self.repo.write("duplicate.txt", "target\nmiddle\ntarget\n")
        self.repo.commit("add duplicate targets")
        self.repo.git("checkout", "-q", "pr")
        self.repo.git("merge", "-q", "--no-edit", "main")
        self.repo.write("duplicate.txt", "approved\nmiddle\ntarget\n")
        approved_head = self.repo.commit("approve first target")
        approved_base, approved_fp = guard.fingerprint(self.repo.path, "main", "pr")
        self.repo.write("duplicate.txt", "target\nmiddle\napproved\n")
        moved_head = self.repo.commit("move approved substitution")
        _base, moved_fp = guard.fingerprint(self.repo.path, "main", "pr")
        self.assertEqual(moved_fp, approved_fp, "the old normalized diff cannot see the move")
        gh = FakeGitHub(pull(moved_head, labels=[guard.LABEL]),
                        [receipt_comment(approved_head, approved_base, approved_fp)])
        self.assertEqual(self.check(gh), 1)


class NoLabel(Scenario):
    def test_no_label_passes_even_after_content_change(self):
        self.repo.write("pr.md", "# rewritten\n")
        head = self.repo.commit("unapproved work in progress")
        gh = FakeGitHub(pull(head, labels=["documentation"]))
        self.assertEqual(self.check(gh, "--apply", "--status"), 0)
        self.assertEqual(gh.verbs(), ["status:success"])

    def test_closed_pr_passes(self):
        gh = FakeGitHub(pull(self.approved_head, labels=[guard.LABEL], state="closed"))
        self.assertEqual(self.check(gh, "--apply"), 0)
        self.assertEqual(gh.verbs(), [])

    def test_revoked_approval_does_not_pass_after_the_label_is_removed(self):
        receipt = receipt_comment(self.approved_head, self.approved_base, self.approved_fp)
        decision = guard.Decision(False, "the approved head changed", ["unlabel", "draft", "comment"])
        revocation = {"id": 2, "user": {"login": "github-actions[bot]"},
                      "body": guard.trip_comment(decision, None, self.approved_head, self.approved_fp)}
        gh = FakeGitHub(pull(self.approved_head, draft=True), [receipt, revocation])
        self.assertEqual(self.check(gh, "--apply", "--status"), 1)
        self.assertEqual(gh.verbs(), ["status:failure"])

    def test_old_receipt_cannot_be_reused_after_revocation_on_a_label_event(self):
        receipt = receipt_comment(self.approved_head, self.approved_base, self.approved_fp)
        decision = guard.Decision(False, "the approved head changed", ["unlabel", "draft", "comment"])
        revocation = {"id": 2, "user": {"login": "github-actions[bot]"},
                      "body": guard.trip_comment(decision, None, self.approved_head, self.approved_fp)}
        gh = FakeGitHub(pull(self.approved_head, labels=[guard.LABEL]), [receipt, revocation])
        self.assertEqual(self.check(gh), 1)

    def test_untrusted_comment_cannot_forge_a_revocation(self):
        receipt = receipt_comment(self.approved_head, self.approved_base, self.approved_fp)
        forged = {"id": 2, "user": {"login": "untrusted"}, "body": guard.TRIP_MARKER}
        gh = FakeGitHub(pull(self.approved_head, labels=[guard.LABEL]), [receipt, forged])
        self.assertEqual(self.check(gh), 0)

    def test_revocation_reapplies_draft_when_the_pr_is_marked_ready(self):
        receipt = receipt_comment(self.approved_head, self.approved_base, self.approved_fp)
        decision = guard.Decision(False, "the approved head changed", ["comment", "unlabel", "draft"])
        revocation = {"id": 2, "user": {"login": "github-actions[bot]"},
                      "body": guard.trip_comment(decision, None, self.approved_head, self.approved_fp)}
        gh = FakeGitHub(pull(self.approved_head, draft=False), [receipt, revocation])
        self.assertEqual(self.check(gh, "--apply"), 1)
        self.assertEqual(gh.verbs(), ["draft"])



class DraftRefused(Scenario):
    """GitHub refuses convertPullRequestToDraft to GITHUB_TOKEN (PR #1400, 2026-12-17).

    The refusal must not turn a trip into "could not check" (exit 2, an `error` status): the
    trip stands, the status is `failure`, and the PR is told it was not returned to draft.
    """

    REFUSAL = ("gh pr ready failed: API call failed: GraphQL: Resource not accessible by "
               "integration (convertPullRequestToDraft)")

    def refusing(self, gh):
        inner = gh.run

        def run(args, stdin):
            if list(args[:2]) == ["pr", "ready"]:
                gh.calls.append((tuple(args), stdin))
                raise guard.GuardError(self.REFUSAL)
            return inner(args, stdin)

        gh.run = run
        return gh

    def statuses(self, gh):
        return [json.loads(stdin) for args, stdin in gh.calls
                if any("/statuses/" in a for a in args)]

    def test_a_refused_draft_still_trips_with_a_failure_status(self):
        self.repo.write("a.txt", lines(30).replace("line 6\n", "line 6 — changed\n"))
        head = self.repo.commit("post-approval content")
        gh = self.refusing(self.approved_gh(head))
        self.assertEqual(self.check(gh, "--apply", "--status"), 1)
        self.assertEqual(gh.verbs(), ["comment", "unlabel", "draft", "comment", "status:failure"])
        bodies = gh.posted_bodies()
        self.assertIn(guard.TRIP_MARKER, bodies[0])
        self.assertIn(guard.DRAFT_REFUSED_MARKER, bodies[1])
        self.assertNotIn(guard.TRIP_MARKER, bodies[1], "the note is not a second revocation")
        self.assertIn("not returned to draft", self.statuses(gh)[-1]["description"])

    def test_label_without_receipt_and_a_refused_draft_is_a_trip_not_an_error(self):
        gh = self.refusing(FakeGitHub(pull(self.approved_head, labels=[guard.LABEL]), []))
        self.assertEqual(self.check(gh, "--apply", "--status"), 1)
        self.assertEqual(self.statuses(gh)[-1]["state"], "failure")

    def test_repeat_revocation_with_a_refused_draft_adds_no_comment(self):
        receipt = receipt_comment(self.approved_head, self.approved_base, self.approved_fp)
        decision = guard.Decision(False, "the approved head changed", ["comment", "unlabel", "draft"])
        revocation = {"id": 2, "user": {"login": "github-actions[bot]"},
                      "body": guard.trip_comment(decision, None, self.approved_head, self.approved_fp)}
        gh = self.refusing(FakeGitHub(pull(self.approved_head, draft=False), [receipt, revocation]))
        self.assertEqual(self.check(gh, "--apply", "--status"), 1)
        self.assertEqual(gh.verbs(), ["draft", "status:failure"])

    def test_the_refusal_note_does_not_revoke_a_later_receipt(self):
        note = {"id": 2, "user": {"login": "github-actions[bot]"},
                "body": guard.draft_refused_comment()}
        receipt = receipt_comment(self.approved_head, self.approved_base, self.approved_fp)
        state = guard.latest_approval_state([note, receipt], ["jmoss333"])
        self.assertFalse(state.revoked)
        self.assertIsNotNone(state.receipt)

    def test_other_gh_failures_are_still_could_not_check(self):
        gh = FakeGitHub(pull(self.approved_head, labels=[guard.LABEL]), [])
        inner = gh.run

        def run(args, stdin):
            if "DELETE" in args:
                raise guard.GuardError("gh api failed: HTTP 500")
            return inner(args, stdin)

        gh.run = run
        with self.assertRaises(guard.GuardError):
            self.check(gh, "--apply", "--status")


class Receipts(Scenario):
    def test_label_without_receipt_trips(self):
        gh = FakeGitHub(pull(self.approved_head, labels=[guard.LABEL]), [])
        self.assertEqual(self.check(gh, "--apply"), 1)
        self.assertEqual(gh.verbs(), ["comment", "unlabel", "draft"])

    def test_receipt_from_an_unlisted_author_is_ignored(self):
        gh = FakeGitHub(pull(self.approved_head, labels=[guard.LABEL]),
                        [receipt_comment(self.approved_head, self.approved_base,
                                         self.approved_fp, login="someone-else")])
        self.assertEqual(self.check(gh), 1)

    def test_newest_receipt_wins(self):
        stale = receipt_comment("0" * 40, "0" * 40, "f" * 64, cid=1)
        fresh = receipt_comment(self.approved_head, self.approved_base, self.approved_fp, cid=2)
        self.assertEqual(guard.latest_receipt([stale, fresh], ["jmoss333"]).comment_id, 2)
        self.assertEqual(guard.latest_receipt([fresh, stale], ["jmoss333"]).comment_id, 1)

    def run_receipt(self, gh, *extra):
        args = guard.build_parser().parse_args(
            ["--repo-dir", self.repo.path, "receipt", "--repo", "owner/repo", "--pr", "7",
             "--local-refs", "main", "pr", "--expect-head", self.approved_head,
             "--chat-approval-ref", "chat://thread/test-session#message/test-approval",
             "--approval-scope", "owner/repo#7", *extra])
        return guard.cmd_receipt(args, gh)

    def test_receipt_refuses_a_short_expected_head(self):
        gh = FakeGitHub(pull(self.approved_head))
        self.assertEqual(self.run_receipt(gh, "--expect-head", self.approved_head[:12]), 1)
        self.assertEqual(gh.verbs(), [])

    def test_receipt_parser_requires_chat_reference_and_scope(self):
        subparsers = next(action for action in guard.build_parser()._actions
                          if getattr(action, "choices", None))
        help_text = subparsers.choices["receipt"].format_help()
        self.assertIn("--chat-approval-ref", help_text)
        self.assertIn("--approval-scope", help_text)

    def test_receipt_refuses_a_reference_or_scope_for_another_pr(self):
        gh = FakeGitHub(pull(self.approved_head))
        self.assertEqual(self.run_receipt(gh, "--approval-scope", "owner/repo#8"), 1)
        self.assertEqual(gh.verbs(), [])

    def test_receipt_accepts_a_shaped_chat_reference_without_review_api_access(self):
        gh = FakeGitHub(pull(self.approved_head))
        self.assertEqual(self.run_receipt(gh), 0)
        self.assertEqual(gh.verbs(), ["comment", "label"])
        self.assertFalse(any("/reviews/" in arg for call, _ in gh.calls for arg in call))
        body = gh.posted_bodies()[0]
        self.assertIn("chat://thread/test-session#message/test-approval", body)
        self.assertIsNotNone(guard.RECEIPT_RE.search(body))

    def test_legacy_v2_receipt_still_guards_its_exact_head(self):
        body = (f"<!-- approved-head-receipt v2 head={self.approved_head} "
                f"base={self.approved_base} fingerprint={self.approved_fp} "
                "review=1 scope=owner/repo#7 -->")
        gh = FakeGitHub(pull(self.approved_head, labels=[guard.LABEL]),
                        [{"id": 1, "user": {"login": "jmoss333"}, "body": body}])
        self.assertEqual(self.check(gh), 0)

    def test_receipt_refuses_an_unshaped_chat_reference(self):
        gh = FakeGitHub(pull(self.approved_head))
        self.assertEqual(self.run_receipt(gh, "--chat-approval-ref", "Josh said yes"), 1)
        self.assertEqual(gh.verbs(), [])

    def test_receipt_scope_is_rechecked_before_a_label_can_pass(self):
        body = guard.receipt_body(
            self.approved_head, self.approved_base, self.approved_fp, "Josh Moss, MD",
            "chat://thread/test-session#message/test-approval", "owner/repo#8")
        gh = FakeGitHub(pull(self.approved_head, labels=[guard.LABEL]),
                        [{"id": 1, "user": {"login": "jmoss333"}, "body": body}])
        self.assertEqual(self.check(gh), 1)

    def test_receipt_refuses_when_head_moved_since_josh_looked(self):
        gh = FakeGitHub(pull(self.approved_head))
        self.assertEqual(self.run_receipt(gh, "--expect-head", "d" * 40), 1)
        self.assertEqual(gh.verbs(), [])

    def test_dry_run_writes_nothing(self):
        gh = FakeGitHub(pull(self.approved_head))
        self.assertEqual(self.run_receipt(gh, "--expect-head", self.approved_head, "--dry-run"), 0)
        self.assertEqual(gh.verbs(), [])


def relay_event(pull_requests=(), head_sha="a" * 40, event="pull_request",
                path=".github/workflows/approved-head-guard-relay.yml"):
    return {"workflow_run": {"event": event, "path": path, "head_sha": head_sha,
                             "head_branch": "pr",
                             "pull_requests": [{"number": n} for n in pull_requests]}}


class LookupGitHub(FakeGitHub):
    """FakeGitHub that also answers commits/<sha>/pulls."""

    def __init__(self, pull, comments=(), commit_pulls=()):
        super().__init__(pull, comments)
        self._commit_pulls = list(commit_pulls)

    def _run(self, args, stdin):
        if args[0] == "api" and "/commits/" in args[1] and args[1].endswith("/pulls"):
            self.calls.append((tuple(args), stdin))
            return json.dumps(self._commit_pulls)
        return super()._run(args, stdin)


class WorkflowRunEvent(Scenario):
    """The guard learns which PR to check from the relay's workflow_run event."""

    def run_event(self, gh, event, *extra):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
            json.dump(event, fh)
        self.addCleanup(os.unlink, fh.name)
        args = guard.build_parser().parse_args(
            ["--repo-dir", self.repo.path, "check", "--repo", "owner/repo",
             "--from-workflow-run", "--event-path", fh.name,
             "--local-refs", "main", "pr", *extra])
        return guard.cmd_check_workflow_run(args, gh)

    def test_pr_number_from_the_event_passes_the_approved_head(self):
        gh = self.approved_gh(self.approved_head)
        self.assertEqual(self.run_event(gh, relay_event([7]), "--status"), 0)
        self.assertEqual(gh.verbs(), ["status:success"])

    def test_pr_number_from_the_event_trips_a_moved_head(self):
        self.repo.write("pr.md", "# new page, edited after approval\n")
        moved = self.repo.commit("post-approval edit")
        gh = self.approved_gh(moved)
        self.assertEqual(self.run_event(gh, relay_event([7]), "--apply", "--status"), 1)
        self.assertEqual(gh.verbs(), ["comment", "unlabel", "draft", "status:failure"])

    def test_empty_pull_requests_falls_back_to_the_commit_lookup(self):
        gh = LookupGitHub(pull(self.approved_head, labels=[guard.LABEL]),
                          [receipt_comment(self.approved_head, self.approved_base,
                                           self.approved_fp)],
                          commit_pulls=[{"number": 7, "state": "open",
                                         "head": {"sha": self.approved_head}}])
        self.assertEqual(self.run_event(gh, relay_event([], head_sha=self.approved_head),
                                        "--status"), 0)
        self.assertIn("status:success", gh.verbs())

    def test_no_open_pr_for_the_head_is_nothing_to_guard(self):
        gh = LookupGitHub(pull(self.approved_head), commit_pulls=[
            {"number": 7, "state": "closed", "head": {"sha": self.approved_head}}])
        self.assertEqual(self.run_event(gh, relay_event([], head_sha=self.approved_head),
                                        "--apply", "--status"), 0)
        self.assertEqual(gh.verbs(), [])

    def test_a_run_from_another_event_or_workflow_cannot_check(self):
        gh = self.approved_gh(self.approved_head)
        for event in (relay_event([7], event="push"),
                      relay_event([7], path=".github/workflows/ci.yml")):
            with self.assertRaises(guard.GuardError):
                self.run_event(gh, event)
        self.assertEqual(gh.verbs(), [])

    def test_main_reports_could_not_check_without_an_event(self):
        env = {k: v for k, v in os.environ.items() if k != "GITHUB_EVENT_PATH"}
        proc = subprocess.run(
            [sys.executable, str(SCRIPT), "check", "--repo", "owner/repo", "--from-workflow-run"],
            env=env, capture_output=True, text=True)
        self.assertEqual(proc.returncode, 2, proc.stderr)
        self.assertIn("could not check", proc.stderr)

    def test_pr_and_event_modes_are_exclusive(self):
        with self.assertRaises(SystemExit):
            guard.build_parser().parse_args(
                ["check", "--repo", "owner/repo", "--pr", "7", "--from-workflow-run"])
        with self.assertRaises(SystemExit):
            guard.build_parser().parse_args(
                ["check", "--repo", "owner/repo", "--all-labelled", "--from-workflow-run"])

    def test_a_foreign_run_posts_an_error_status_on_its_head(self):
        # Runs started by workflow_run are not listed among a PR's checks, so "could not check"
        # must show where the PR shows it: an `error` status on the head the run was about.
        gh = self.approved_gh(self.approved_head)
        with self.assertRaises(guard.GuardError):
            self.run_event(gh, relay_event([7], path=".github/workflows/renamed.yml",
                                           head_sha=self.approved_head), "--status")
        self.assertEqual(gh.verbs(), ["status:error"])
        args, _stdin = gh.calls[-1]
        self.assertIn(f"repos/owner/repo/statuses/{self.approved_head}", args)

    def test_a_relay_path_pinned_to_a_ref_is_the_relay(self):
        gh = self.approved_gh(self.approved_head)
        event = relay_event([7], path=guard.RELAY_WORKFLOW_PATH + "@refs/pull/7/merge")
        self.assertEqual(self.run_event(gh, event, "--status"), 0)
        self.assertEqual(gh.verbs(), ["status:success"])

    def test_malformed_pull_request_entries_are_ignored(self):
        gh = self.approved_gh(self.approved_head)
        event = relay_event([7])
        event["workflow_run"]["pull_requests"] = ["7", {"number": True}, {"number": "8"},
                                                  {"number": 7}]
        self.assertEqual(guard.prs_from_workflow_run(event, gh), [7])
        event["workflow_run"]["pull_requests"] = {"number": 7}
        with self.assertRaises(guard.GuardError):
            guard.prs_from_workflow_run(event, gh)

    def test_one_pr_that_cannot_be_checked_fails_the_run_and_shows_on_its_head(self):
        # PR 7 passes; PR 8's fetched head does not match the API's head. The worst result (2)
        # wins, and PR 8's head gets the error status.
        other = "b" * 40
        prs = {7: pull(self.approved_head, labels=[guard.LABEL]),
               8: pull(other, labels=[guard.LABEL])}

        class TwoPRs(FakeGitHub):
            def _run(inner, args, stdin):
                for number, body in prs.items():
                    if args[:2] == ["api", f"repos/owner/repo/pulls/{number}"]:
                        inner.calls.append((tuple(args), stdin))
                        return json.dumps(body)
                return FakeGitHub._run(inner, args, stdin)

        gh = TwoPRs(prs[7], [receipt_comment(self.approved_head, self.approved_base,
                                              self.approved_fp)])
        self.assertEqual(self.run_event(gh, relay_event([7, 8]), "--apply", "--status"), 2)
        self.assertEqual(gh.verbs(), ["status:success", "status:error"])
        args, _stdin = [c for c in gh.calls if any("/statuses/" in a for a in c[0])][-1]
        self.assertIn(f"repos/owner/repo/statuses/{other}", args)

    def test_main_routes_an_event_to_the_workflow_run_check(self):
        gh = self.approved_gh(self.approved_head)
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fh:
            json.dump(relay_event([7]), fh)
        self.addCleanup(os.unlink, fh.name)
        with mock.patch.object(guard, "GitHub", lambda repo: gh):
            code = guard.main(["--repo-dir", self.repo.path, "check", "--repo", "owner/repo",
                               "--from-workflow-run", "--event-path", fh.name,
                               "--local-refs", "main", "pr", "--status"])
        self.assertEqual(code, 0)
        self.assertEqual(gh.verbs(), ["status:success"])


class SweepGitHub(FakeGitHub):
    """FakeGitHub that also answers the labelled-issues listing."""

    def __init__(self, pull, comments=(), issues=()):
        super().__init__(pull, comments)
        self._issues = list(issues)

    def _run(self, args, stdin):
        if args[0] == "api" and any(a.startswith("repos/owner/repo/issues?") for a in args):
            self.calls.append((tuple(args), stdin))
            return json.dumps([self._issues])
        return super()._run(args, stdin)


class Sweep(Scenario):
    """The scheduled sweep checks every open labelled PR, whatever a PR did to the relay."""

    def sweep(self, gh, *extra):
        args = guard.build_parser().parse_args(
            ["--repo-dir", self.repo.path, "check", "--repo", "owner/repo", "--all-labelled",
             "--local-refs", "main", "pr", *extra])
        return guard.cmd_check_all_labelled(args, gh)

    def gh(self, head, issues):
        return SweepGitHub(pull(head, labels=[guard.LABEL]),
                           [receipt_comment(self.approved_head, self.approved_base,
                                            self.approved_fp)], issues)

    def test_lists_only_open_labelled_prs(self):
        gh = self.gh(self.approved_head, [])
        self.assertEqual(self.sweep(gh, "--apply", "--status"), 0)
        args, _stdin = gh.calls[0]
        listing = [a for a in args if a.startswith("repos/owner/repo/issues?")][0]
        self.assertIn("state=open", listing)
        self.assertIn(f"labels={guard.LABEL}", listing)
        self.assertEqual(gh.verbs(), [])

    def test_an_approved_head_passes(self):
        gh = self.gh(self.approved_head, [{"number": 7, "pull_request": {}}])
        self.assertEqual(self.sweep(gh, "--apply", "--status"), 0)
        self.assertEqual(gh.verbs(), ["status:success"])

    def test_a_moved_head_is_tripped_without_any_pr_event(self):
        self.repo.write("pr.md", "# edited, and the relay was removed in the same push\n")
        moved = self.repo.commit("post-approval edit")
        gh = self.gh(moved, [{"number": 7, "pull_request": {}}])
        self.assertEqual(self.sweep(gh, "--apply", "--status"), 1)
        self.assertEqual(gh.verbs(), ["comment", "unlabel", "draft", "status:failure"])

    def test_issues_that_are_not_prs_are_ignored(self):
        gh = self.gh(self.approved_head, [{"number": 7}, {"number": True, "pull_request": {}},
                                          "junk"])
        self.assertEqual(self.sweep(gh, "--apply", "--status"), 0)
        self.assertEqual(gh.verbs(), [])

    def test_main_routes_the_sweep(self):
        gh = self.gh(self.approved_head, [{"number": 7, "pull_request": {}}])
        with mock.patch.object(guard, "GitHub", lambda repo: gh):
            code = guard.main(["--repo-dir", self.repo.path, "check", "--repo", "owner/repo",
                               "--all-labelled", "--local-refs", "main", "pr", "--status"])
        self.assertEqual(code, 0)
        self.assertEqual(gh.verbs(), ["status:success"])


class DecideTable(unittest.TestCase):
    R = guard.Receipt("a" * 40, "b" * 40, "c" * 64)

    def test_table(self):
        L = [guard.LABEL]
        self.assertTrue(guard.decide([], None, "x", "h").ok)
        self.assertTrue(guard.decide(L, self.R, "c" * 64, "a" * 40).ok)
        self.assertFalse(guard.decide(L, self.R, "c" * 64, "d" * 40).ok)
        self.assertTrue(guard.decide(L, self.R, "e" * 64, "a" * 40).ok)
        self.assertFalse(guard.decide(L, None, "c" * 64, "a" * 40).ok)


class WorkflowContract(unittest.TestCase):
    def setUp(self):
        self.doc = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
        self.on = self.doc.get("on") or self.doc.get(True)

    def test_runs_trusted_base_code_on_every_push(self):
        # GitHub blocks pull_request_target on public repos by default (2026-12-02); every run
        # from 2026-12-03 failed at startup. workflow_run runs main's copy, as the old trigger did.
        # The schedule is the sweep a PR cannot switch off by editing the relay.
        self.assertEqual(set(self.on), {"workflow_run", "schedule", "workflow_dispatch"})
        self.assertEqual(self.on["workflow_run"]["types"], ["completed"])
        relay = yaml.safe_load(RELAY.read_text(encoding="utf-8"))
        self.assertEqual(self.on["workflow_run"]["workflows"], [relay["name"]])

    def test_the_sweep_is_scheduled_and_watched_by_the_heartbeat(self):
        sys.path.insert(0, str(ROOT / "13_Faculty_Resources" / "_automation"))
        from maintenance import workflow_heartbeat
        crons = [entry["cron"] for entry in self.on["schedule"]]
        self.assertEqual(crons, [workflow_heartbeat.EXPECTED_CRONS[WORKFLOW.name]])
        self.assertIn(WORKFLOW.name, workflow_heartbeat.EXPECTATIONS)
        steps = self.doc["jobs"]["guard"]["steps"]
        run = [s["run"] for s in steps if "run" in s][0]
        self.assertIn("--all-labelled", run)
        self.assertIn('"$EVENT_NAME" = "workflow_run"', run)

    def test_concurrency_never_cancels_and_never_crosses_forks(self):
        concurrency = self.doc["concurrency"]
        self.assertIs(concurrency["cancel-in-progress"], False)
        for part in ("github.event_name", "workflow_run.head_repository.full_name",
                     "workflow_run.head_branch"):
            self.assertIn(part, concurrency["group"])

    def test_never_uses_pull_request_target(self):
        for path in (WORKFLOW, RELAY):
            doc = yaml.safe_load(path.read_text(encoding="utf-8"))
            self.assertNotIn("pull_request_target", doc.get("on") or doc.get(True), path.name)

    def test_relay_listens_to_every_guarded_pr_event(self):
        relay = yaml.safe_load(RELAY.read_text(encoding="utf-8"))
        on = relay.get("on") or relay.get(True)
        self.assertEqual(set(on), {"pull_request"})
        for kind in ("opened", "synchronize", "labeled", "reopened", "ready_for_review"):
            self.assertIn(kind, on["pull_request"]["types"])

    def test_relay_has_no_permissions_and_runs_nothing_from_the_pr(self):
        relay = yaml.safe_load(RELAY.read_text(encoding="utf-8"))
        self.assertEqual(relay["permissions"], {})
        for job in relay["jobs"].values():
            self.assertEqual(job["permissions"], {})
            self.assertEqual(job["runs-on"], "ubuntu-latest")
            for s in job["steps"]:
                self.assertNotIn("uses", s, "the relay checks nothing out")
                self.assertNotIn("${{", s.get("run", ""))
        self.assertEqual(guard.RELAY_WORKFLOW_PATH,
                         str(RELAY.relative_to(ROOT)).replace(os.sep, "/"))

    def test_guard_reads_its_pr_from_the_event_not_an_expression(self):
        steps = self.doc["jobs"]["guard"]["steps"]
        run = [s["run"] for s in steps if "run" in s]
        self.assertEqual(len(run), 1)
        self.assertIn("--from-workflow-run", run[0])
        self.assertIn("--apply", run[0])
        self.assertIn("--status", run[0])

    def test_least_privilege(self):
        self.assertEqual(self.doc["permissions"], {})
        job = self.doc["jobs"]["guard"]
        self.assertEqual(job["permissions"],
                         {"contents": "read", "pull-requests": "write", "statuses": "write"})

    def test_hosted_runner_only(self):
        for job in self.doc["jobs"].values():
            self.assertEqual(job["runs-on"], "ubuntu-latest")

    def test_never_checks_out_or_runs_pr_code(self):
        steps = self.doc["jobs"]["guard"]["steps"]
        checkout = [s for s in steps if str(s.get("uses", "")).startswith("actions/checkout@")]
        self.assertEqual(len(checkout), 1)
        self.assertNotIn("ref", checkout[0].get("with", {}))
        for s in steps:
            self.assertNotIn("${{", s.get("run", ""), "no expression interpolation in run:")

    def test_actions_are_pinned_to_the_repo_allowlist(self):
        sys.path.insert(0, str(ROOT / "13_Faculty_Resources" / "_automation"))
        from maintenance.validate_scheduled_workflows import PINNED_ACTIONS
        for job in self.doc["jobs"].values():
            for s in job["steps"]:
                if "uses" in s:
                    action, _, rev = s["uses"].partition("@")
                    self.assertEqual(PINNED_ACTIONS.get(action), rev, s["uses"])


if __name__ == "__main__":
    unittest.main()
