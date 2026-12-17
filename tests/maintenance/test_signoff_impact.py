"""Pins bin/signoff_impact.py and its PR workflow: which sign-offs a change reopens.

Each case builds a throwaway repository with the three registries and a signed page, so the
classification is exercised through real git objects and attestation_hash.py's own digests.
"""

import importlib.util
import io
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "bin"))
from _git_env import scrub_inherited_git_env  # noqa: E402
scrub_inherited_git_env()
sys.path.insert(0, str(ROOT / "13_Faculty_Resources" / "_automation"))
from attestation_hash import (  # noqa: E402
    blob_sha, canonical_cotw_registry_entry, clinical_digest, digest,
)
from maintenance.validate_scheduled_workflows import PINNED_ACTIONS  # noqa: E402

_spec = importlib.util.spec_from_file_location("signoff_impact", ROOT / "bin" / "signoff_impact.py")
impact_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(impact_mod)

WORKFLOW = ROOT / ".github" / "workflows" / "pr-signoff-impact.yml"
POST_MERGE = ROOT / ".github" / "workflows" / "post-merge-signoff-drafts.yml"
PAGE = "01_Core/page.md"
PAGE_TEXT = "# Agitation\n\nOffer oral medication first.\n\nKey paper: doi:10.1000/one\n"
OTHER = "01_Core/other.md"
COTW_REGISTRY_PATH = "08_Cases_and_Simulation/case-of-the-week/cotw_registry.json"


def _git(root, *args):
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.invalid")
    out = subprocess.run(["git", *args], cwd=root, capture_output=True, text=True, env=env, check=True)
    return out.stdout.strip()


class Repo:
    """A repository with one signed page (`page.md`) and one unsigned page."""

    def __init__(self, test):
        tmp = tempfile.TemporaryDirectory()
        test.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        _git(self.root, "init", "-q", "-b", "main")
        self.shipped = {"pages": [{"slug": "page.md", "source": PAGE},
                                  {"slug": "other.md", "source": OTHER}]}
        self.meta = {"page.md": {"tldr": "one", "facultyReview": {"status": "reviewed"}}}
        self.write(PAGE, PAGE_TEXT)
        self.write(OTHER, "# Other\n")
        sources = {PAGE: PAGE_TEXT.encode()}
        self.ledger = {
            "page.md": {"status": "reviewed", "by": "Joshua Moss, MD", "at": "2026-09-26",
                        "contentHash": digest("page.md", sources, self.meta["page.md"]),
                        "clinicalHash": clinical_digest("page.md", sources, self.meta["page.md"])},
            "other.md": {"status": "pending", "by": "Pending faculty review", "at": "2026-09-01",
                         "reason": "New page awaiting first faculty review."},
        }
        self.save_registries()
        self.base = self.commit("base")

    def write(self, rel, text):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8")

    def save_registries(self):
        self.write(impact_mod.LEDGER_REL, json.dumps(self.ledger, indent=2))
        self.write(impact_mod.SHIPPED_REL, json.dumps(self.shipped, indent=2))
        self.write(impact_mod.TOPIC_META_REL, json.dumps(self.meta, indent=2))

    def commit(self, message):
        _git(self.root, "add", "-A")
        _git(self.root, "commit", "-q", "--allow-empty", "-m", message)
        return _git(self.root, "rev-parse", "HEAD")

    def impact(self, head):
        return impact_mod.impact(self.base, head, self.root)


class ClassificationTests(unittest.TestCase):
    def test_editing_signed_text_reopens_the_signature(self):
        repo = Repo(self)
        repo.write(PAGE, PAGE_TEXT.replace("oral medication", "oral medication and a quiet room"))
        result = repo.impact(repo.commit("edit"))
        self.assertEqual([(r["slug"], r["why"], r["signedAt"]) for r in result["reopened"]],
                         [("page.md", "reopened", "2026-09-26")])
        self.assertEqual(result["examined"], 1)
        self.assertEqual(result["signed"], 1)

    def test_a_topic_meta_edit_reopens_it_and_the_faculty_review_block_does_not(self):
        repo = Repo(self)
        repo.meta["page.md"]["facultyReview"] = {"status": "reviewed", "reviewer": "x"}
        repo.save_registries()
        self.assertEqual(repo.impact(repo.commit("governance block"))["reopened"], [])
        repo.meta["page.md"]["tldr"] = "two"
        repo.save_registries()
        self.assertEqual([r["slug"] for r in repo.impact(repo.commit("record"))["reopened"]], ["page.md"])

    def test_an_untouched_signed_page_is_not_recomputed(self):
        repo = Repo(self)
        repo.write(OTHER, "# Other, edited\n")
        result = repo.impact(repo.commit("unsigned page only"))
        self.assertEqual(result["reopened"], [])
        self.assertEqual(result["examined"], 0)

    def test_a_citation_only_change_keeps_the_signature_and_is_reported(self):
        repo = Repo(self)
        repo.write(PAGE, PAGE_TEXT.replace("10.1000/one", "10.1000/two"))
        result = repo.impact(repo.commit("citation"))
        self.assertEqual(result["reopened"], [])
        self.assertEqual([c["slug"] for c in result["citations"]], ["page.md"])

    def test_moving_the_row_back_to_pending_is_reported_as_this_change_reopening_it(self):
        repo = Repo(self)
        repo.ledger["page.md"] = {"status": "pending", "by": "Pending faculty review", "at": "2026-09-28",
                                  "reason": "Rewritten; awaiting review."}
        repo.save_registries()
        self.assertEqual([r["why"] for r in repo.impact(repo.commit("demote"))["reopened"]], ["demoted"])

    def test_deleting_an_attested_source_or_unshipping_the_page_is_reported(self):
        repo = Repo(self)
        (repo.root / PAGE).unlink()
        self.assertEqual([r["why"] for r in repo.impact(repo.commit("delete"))["reopened"]], ["removed"])
        repo2 = Repo(self)
        repo2.shipped["pages"] = [p for p in repo2.shipped["pages"] if p["slug"] != "page.md"]
        repo2.save_registries()
        self.assertEqual([r["why"] for r in repo2.impact(repo2.commit("unship"))["reopened"]], ["removed"])

    def test_a_row_already_drifted_on_the_base_is_counted_not_blamed(self):
        repo = Repo(self)
        repo.write(PAGE, PAGE_TEXT + "\nAn earlier edit.\n")
        repo.base = repo.commit("already drifted")
        repo.write(PAGE, PAGE_TEXT + "\nAn earlier edit, edited again.\n")
        result = repo.impact(repo.commit("edit again"))
        self.assertEqual(result["reopened"], [])
        self.assertEqual(result["alreadyAwaiting"], 1)

    def test_a_re_attestation_reopens_nothing(self):
        repo = Repo(self)
        repo.write(PAGE, PAGE_TEXT + "\nNew text.\n")
        repo.ledger["page.md"]["contentHash"] = digest(
            "page.md", {PAGE: (PAGE_TEXT + "\nNew text.\n").encode()}, repo.meta["page.md"])
        repo.save_registries()
        self.assertEqual(repo.impact(repo.commit("edit and re-sign"))["reopened"], [])

    def test_a_cotw_summary_change_reopens_only_its_rendered_audience(self):
        repo = Repo(self)
        ms3 = "cotw_20260105_demo_ms3.md"
        resident = "cotw_20260105_demo_res.md"
        registry = {
            "weeks": [{
                "date": "2026-01-05", "topic": "demo", "label": "Demo",
                "ms3_src": "demo-ms3.md", "res_src": "demo-res.md",
                "tldr_ms3": "MS3 summary.", "tldr_res": "Resident summary.",
            }]
        }
        ms3_source = "08_Cases_and_Simulation/case-of-the-week/demo-ms3.md"
        resident_source = "08_Cases_and_Simulation/case-of-the-week/demo-res.md"
        repo.write(ms3_source, "# MS3 case\n")
        repo.write(resident_source, "# Resident case\n")
        repo.write(COTW_REGISTRY_PATH, json.dumps(registry))
        repo.shipped["pages"].extend([
            {"slug": ms3, "source": ms3_source,
             "cotwRegistryHash": blob_sha(canonical_cotw_registry_entry(ms3, registry))},
            {"slug": resident, "source": resident_source,
             "cotwRegistryHash": blob_sha(canonical_cotw_registry_entry(resident, registry))},
        ])
        for slug, source in ((ms3, ms3_source), (resident, resident_source)):
            sources = {source: (repo.root / source).read_bytes()}
            repo.ledger[slug] = {
                "status": "reviewed", "by": "Joshua Moss, MD", "at": "2026-09-26",
                "contentHash": digest(slug, sources, None, next(
                    page["cotwRegistryHash"] for page in repo.shipped["pages"] if page["slug"] == slug
                )),
            }
        repo.save_registries()
        repo.base = repo.commit("cotw signed")

        registry["weeks"][0]["tldr_ms3"] = "MS3 summary, revised."
        repo.write(COTW_REGISTRY_PATH, json.dumps(registry))
        for page in repo.shipped["pages"]:
            if page["slug"] in {ms3, resident}:
                page["cotwRegistryHash"] = blob_sha(canonical_cotw_registry_entry(page["slug"], registry))
        repo.save_registries()
        result = repo.impact(repo.commit("revise ms3 summary"))
        self.assertEqual([row["slug"] for row in result["reopened"]], [ms3])

    def test_a_pre_projection_cotw_listing_is_already_awaiting_not_uncheckable(self):
        repo = Repo(self)
        slug = "cotw_20260105_demo_ms3.md"
        source = "08_Cases_and_Simulation/case-of-the-week/demo-ms3.md"
        registry = {"weeks": [{
            "date": "2026-01-05", "topic": "demo", "label": "Demo",
            "ms3_src": "demo-ms3.md", "res_src": "demo-res.md",
            "tldr_ms3": "MS3 summary.", "tldr_res": "Resident summary.",
        }]}
        repo.write(source, "# MS3 case\n")
        repo.write(COTW_REGISTRY_PATH, json.dumps(registry))
        repo.shipped["pages"].append({"slug": slug, "source": source})
        repo.ledger[slug] = {
            "status": "reviewed", "by": "Joshua Moss, MD", "at": "2026-09-26",
            # Historical CotW signatures predate the derived registry projection.
            "contentHash": blob_sha(f"{source} {blob_sha((repo.root / source).read_bytes())}\n".encode()),
        }
        repo.save_registries()
        repo.base = repo.commit("cotw signed before derived projections")

        repo.shipped["pages"][-1]["cotwRegistryHash"] = blob_sha(
            canonical_cotw_registry_entry(slug, registry)
        )
        repo.save_registries()
        result = repo.impact(repo.commit("adopt derived projection"))
        self.assertEqual(result["reopened"], [])
        self.assertEqual(result["examined"], 1)
        self.assertEqual(result["alreadyAwaiting"], 1)

    def test_an_unreadable_side_is_could_not_check_never_reopens_nothing(self):
        repo = Repo(self)
        (repo.root / impact_mod.LEDGER_REL).unlink()
        head = repo.commit("ledger gone")
        with self.assertRaises(impact_mod.CouldNotCheck):
            repo.impact(head)
        err = io.StringIO()
        from contextlib import redirect_stderr
        with redirect_stderr(err):
            code = impact_mod.main(["--root", str(repo.root), "--base", repo.base, "--head", head],
                                   stream=io.StringIO())
        self.assertEqual(code, 2)
        self.assertIn("could not check", err.getvalue())
        with self.assertRaises(impact_mod.CouldNotCheck):
            impact_mod.impact("no-such-rev", head, repo.root)


QBANK = {"items": [
    {"id": "qb_a_001", "status": "attested", "stem": "One?"},
    {"id": "qb_a_002", "status": "attested", "stem": "Two?"},
    {"id": "qb_a_003", "status": "draft", "stem": "Never signed?"},
    {"id": "qb_a_004", "status": "attested", "stem": "Four?"},
]}


def _commit_dated(repo, message, date):
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.invalid", GIT_COMMITTER_NAME="t",
               GIT_COMMITTER_EMAIL="t@example.invalid", GIT_AUTHOR_DATE=date, GIT_COMMITTER_DATE=date)
    _git(repo.root, "add", "-A")
    subprocess.run(["git", "commit", "-q", "--allow-empty", "-m", message], cwd=repo.root,
                   env=env, check=True, capture_output=True)
    return _git(repo.root, "rev-parse", "HEAD")


class QuestionTests(unittest.TestCase):
    """A question's signature is its status; #1404 sent qb_cog_004 back to draft unlisted."""

    def repo_with_bank(self):
        repo = Repo(self)
        repo.bank = json.loads(json.dumps(QBANK))
        repo.write(impact_mod.QBANK_REL, json.dumps(repo.bank, indent=2))
        repo.base = repo.commit("bank")
        return repo

    def save_bank(self, repo):
        repo.write(impact_mod.QBANK_REL, json.dumps(repo.bank, indent=2))

    def test_an_attested_question_sent_back_to_draft_is_listed_with_its_console_link(self):
        repo = self.repo_with_bank()
        repo.bank["items"][0]["status"] = "draft"
        repo.bank["items"][0]["stem"] = "One, reworded?"
        self.save_bank(repo)
        result = repo.impact(repo.commit("demote"))
        self.assertEqual([(r["slug"], r["kind"], r["why"], r["console"]) for r in result["reopened"]], [
            ("qb_a_001", "question", "demoted",
             "https://clerkship-faculty-attest.netlify.app/?item=question%3Aqb_a_001")])
        self.assertEqual(result["questionsSigned"], 3)

    def test_retiring_or_editing_a_draft_lists_nothing_and_deleting_is_listed_without_a_link(self):
        repo = self.repo_with_bank()
        repo.bank["items"][1]["retired"] = True
        repo.bank["items"][1]["status"] = "draft"
        repo.bank["items"][2]["stem"] = "Never signed, edited?"
        repo.bank["items"].pop(3)
        self.save_bank(repo)
        result = repo.impact(repo.commit("retire, edit a draft, delete"))
        self.assertEqual([(r["slug"], r["why"], r["console"]) for r in result["reopened"]],
                         [("qb_a_004", "deleted", None)])

    def test_a_re_attested_question_is_not_listed(self):
        repo = self.repo_with_bank()
        repo.bank["items"][0]["stem"] = "One, reworded and signed again?"
        self.save_bank(repo)
        self.assertEqual(repo.impact(repo.commit("edit + re-sign (a window spans both)"))["reopened"], [])

    def test_a_bank_present_on_one_side_only_is_could_not_check(self):
        repo = self.repo_with_bank()
        (repo.root / impact_mod.QBANK_REL).unlink()
        with self.assertRaises(impact_mod.CouldNotCheck):
            repo.impact(repo.commit("bank gone"))
        repo2 = self.repo_with_bank()
        repo2.write(impact_mod.QBANK_REL, '{"items": "not a list"}')
        with self.assertRaises(impact_mod.CouldNotCheck):
            repo2.impact(repo2.commit("bank broken"))


class ConsoleLinkTests(unittest.TestCase):
    def test_pages_and_tools_link_by_their_shipped_kind(self):
        repo = Repo(self)
        repo.shipped["pages"][0]["kind"] = "tool"
        repo.save_registries()
        repo.base = repo.commit("page.md is a tool")
        repo.write(PAGE, PAGE_TEXT + "\nEdited.\n")
        [row] = repo.impact(repo.commit("edit"))["reopened"]
        self.assertEqual((row["kind"], row["console"]),
                         ("tool", "https://clerkship-faculty-attest.netlify.app/?item=tool%3Apage.md"))

    def test_an_unsafe_identity_gets_no_link(self):
        self.assertEqual(impact_mod.console_link("page", "t_mood.md"),
                         "https://clerkship-faculty-attest.netlify.app/?item=page%3At_mood.md")
        for kind, identity in (("page", "../reviewed.json"), ("page", "a b"), ("page", ""),
                               ("medication", "lithium"), ("page", None)):
            self.assertIsNone(impact_mod.console_link(kind, identity))


class WindowTests(unittest.TestCase):
    """--since: signed then, not signed now, whatever merged in between."""

    def build(self):
        repo = Repo(self)
        repo.bank = json.loads(json.dumps(QBANK))
        repo.write(impact_mod.QBANK_REL, json.dumps(repo.bank, indent=2))
        month_ago = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 30 * 86400))
        repo.base = _commit_dated(repo, "signed, a month ago", month_ago)
        # A content merge reopens the page and two questions ...
        repo.write(PAGE, PAGE_TEXT + "\nRevised.\n")
        repo.bank["items"][0]["status"] = "draft"
        repo.bank["items"][1]["status"] = "draft"
        repo.write(impact_mod.QBANK_REL, json.dumps(repo.bank, indent=2))
        repo.commit("content merge")
        # ... and the sign-off merge re-signs the page and one question, missing the other.
        sources = {PAGE: (PAGE_TEXT + "\nRevised.\n").encode()}
        repo.ledger["page.md"]["contentHash"] = digest("page.md", sources, repo.meta["page.md"])
        repo.ledger["page.md"]["clinicalHash"] = clinical_digest("page.md", sources, repo.meta["page.md"])
        repo.bank["items"][1]["status"] = "attested"
        repo.save_registries()
        repo.write(impact_mod.QBANK_REL, json.dumps(repo.bank, indent=2))
        repo.commit("sign-off merge")
        return repo

    def test_the_question_the_sign_off_missed_is_still_listed(self):
        repo = self.build()
        out = io.StringIO()
        code = impact_mod.main(["--root", str(repo.root), "--since", "14", "--format", "json"], stream=out)
        self.assertEqual(code, 0)
        result = json.loads(out.getvalue())
        self.assertEqual(result["base"], repo.base)
        self.assertEqual(result["since"], 14)
        self.assertEqual([r["slug"] for r in result["reopened"]], ["qb_a_001"])

    def test_window_wording_and_a_window_older_than_the_repository(self):
        repo = self.build()
        out = io.StringIO()
        impact_mod.main(["--root", str(repo.root), "--since", "14", "--format", "markdown"], stream=out)
        text = out.getvalue()
        self.assertIn("1 faculty sign-off sent back to draft in the last 14 days is still waiting: "
                      "qb_a_001", text)
        self.assertIn("| `qb_a_001` | question | — | moved back to draft | "
                      "[open](https://clerkship-faculty-attest.netlify.app/?item=question%3Aqb_a_001) |",
                      text)
        from contextlib import redirect_stderr
        with redirect_stderr(io.StringIO()):
            self.assertEqual(impact_mod.main(["--root", str(repo.root), "--since", "3650"],
                                             stream=io.StringIO()), 2)
            self.assertEqual(impact_mod.main(["--root", str(repo.root), "--since", "14",
                                              "--base", repo.base], stream=io.StringIO()), 2)
            self.assertEqual(impact_mod.main(["--root", str(repo.root), "--since", "0"],
                                             stream=io.StringIO()), 2)

    def test_after_merge_wording(self):
        result = {"base": "a" * 40, "head": "b" * 40, "signed": 1, "examined": 1, "alreadyAwaiting": 0,
                  "questionsSigned": 0, "afterMerge": True, "citations": [],
                  "reopened": [{"slug": "t_mood.md", "kind": "page", "signedAt": "2026-12-01",
                                "why": "reopened",
                                "console": impact_mod.console_link("page", "t_mood.md")}]}
        text = impact_mod.render_markdown(result)
        self.assertIn("**This merge reopened 1 faculty sign-off: t_mood.md.**", text)
        self.assertIn("[open](https://clerkship-faculty-attest.netlify.app/?item=page%3At_mood.md)", text)
        self.assertEqual(impact_mod.title({**result, "reopened": []}),
                         "This merge reopened no faculty sign-off")


class RenderingTests(unittest.TestCase):
    RESULT = {"base": "a" * 40, "head": "b" * 40, "signed": 132, "examined": 2, "alreadyAwaiting": 0,
              "reopened": [{"slug": "sp-interview.html", "signedAt": "2026-09-26", "by": "x", "why": "reopened"}],
              "citations": []}

    def test_titles_and_conclusions(self):
        out = impact_mod.check_output(self.RESULT)
        self.assertEqual(out["conclusion"], "neutral")
        self.assertEqual(out["title"], "Reopens 1 faculty sign-off: sp-interview.html")
        self.assertIn("| `sp-interview.html` | page | 2026-09-26 | its text changes | — |", out["summary"])
        self.assertIn("never blocks a merge", out["summary"])
        clean = impact_mod.check_output({**self.RESULT, "reopened": []})
        self.assertEqual((clean["conclusion"], clean["title"]), ("success", "Reopens no faculty sign-off"))
        blind = impact_mod.check_output(error="topic_meta.json is absent at abc")
        self.assertEqual(blind["conclusion"], "neutral")
        self.assertIn("not a clean result", blind["summary"])

    def test_the_check_run_is_one_post_on_the_pr_head_and_nothing_else(self):
        sent = []

        class Opener:
            def open(self, request, timeout):
                sent.append(request)

                class R:
                    status = 201

                    def close(self):
                        pass
                return R()

        impact_mod.write_check_run("jmoss333/psychiatry-clerkship", "t", "c" * 40,
                                   impact_mod.check_output(self.RESULT), opener=Opener())
        self.assertEqual(len(sent), 1)
        self.assertEqual(sent[0].get_method(), "POST")
        self.assertTrue(sent[0].full_url.endswith("/repos/jmoss333/psychiatry-clerkship/check-runs"))
        body = json.loads(sent[0].data)
        self.assertEqual((body["name"], body["head_sha"], body["conclusion"]),
                         (impact_mod.CHECK_NAME, "c" * 40, "neutral"))
        with self.assertRaises(ValueError):
            impact_mod.write_check_run("jmoss333/psychiatry-clerkship", "t", "HEAD", {}, opener=Opener())


class WorkflowTests(unittest.TestCase):
    def setUp(self):
        self.document = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
        self.triggers = self.document.get("on", self.document.get(True))
        self.steps = self.document["jobs"]["signoff-impact"]["steps"]

    def test_pull_request_is_the_only_trigger_never_pull_request_target(self):
        self.assertEqual(set(self.triggers), {"pull_request"})
        self.assertNotIn("pull_request_target", self.triggers)

    def test_permissions_are_read_only(self):
        self.assertEqual(self.document["permissions"], {"contents": "read"})
        self.assertNotIn("permissions", self.document["jobs"]["signoff-impact"])

    def test_it_compares_the_base_tip_with_the_test_merge_and_writes_a_summary(self):
        step = [s for s in self.steps if "signoff_impact.py" in str(s.get("run", ""))]
        self.assertEqual(len(step), 1)
        env, run = step[0]["env"], step[0]["run"]
        # The base tip is the merge-base of the base branch and the test merge, computed at
        # run time; the event's base.sha refreshes only when the merge-base moves, so on a PR
        # held open while main advances it is stale (#1119, 2026-11-10) and is the fallback only.
        self.assertEqual(env["BASE_REF"], "${{ github.base_ref }}")
        self.assertEqual(env["EVENT_BASE_SHA"], "${{ github.event.pull_request.base.sha }}")
        self.assertNotIn("BASE_SHA", env)
        self.assertEqual(env["MERGE_SHA"], "${{ github.sha }}")
        self.assertNotIn("GITHUB_TOKEN", env)
        self.assertIn('BASE_SHA="$EVENT_BASE_SHA"', run)
        self.assertIn('if MERGE_BASE="$(git merge-base "origin/$BASE_REF" "$MERGE_SHA" 2>/dev/null)"; '
                      'then BASE_SHA="$MERGE_BASE"; fi', run)
        self.assertNotIn("|| true", run)
        for flag in ('--base "$BASE_SHA"', '--head "$MERGE_SHA"', '--format markdown', '>> "$GITHUB_STEP_SUMMARY"'):
            self.assertIn(flag, run)
        self.assertNotIn("--check-run", run)
        self.assertNotIn('--base "$EVENT_BASE_SHA"', run)

    def test_actions_are_pinned_and_the_checkout_holds_no_credential(self):
        checkout = [s for s in self.steps if str(s.get("uses", "")).startswith("actions/checkout@")]
        self.assertEqual(len(checkout), 1)
        self.assertEqual(checkout[0]["with"]["fetch-depth"], 0)
        self.assertIs(checkout[0]["with"]["persist-credentials"], False)
        for step in self.steps:
            if step.get("uses"):
                action, _, revision = step["uses"].partition("@")
                self.assertEqual(PINNED_ACTIONS.get(action), revision)

    def test_neither_the_workflow_nor_the_reporter_mutates_a_branch_or_comments(self):
        source = (ROOT / "bin" / "signoff_impact.py").read_text(encoding="utf-8")
        run = "\n".join(str(step.get("run", "")) for step in self.steps)
        for text in (source, run):
            for forbidden in ("git push", "git rebase", "gh pr comment", "/comments", "/merge"):
                self.assertNotIn(forbidden, text)



class PostMergeWorkflowTests(unittest.TestCase):
    """After a merge to main: what it sent back, and what recent merges left waiting."""

    def setUp(self):
        self.document = yaml.safe_load(POST_MERGE.read_text(encoding="utf-8"))
        self.triggers = self.document.get("on", self.document.get(True))
        [self.job_id] = self.document["jobs"]
        self.steps = self.document["jobs"][self.job_id]["steps"]

    def test_it_runs_on_pushes_to_main_only_with_read_only_permissions(self):
        self.assertEqual(self.triggers, {"push": {"branches": ["main"]}})
        self.assertEqual(self.document["permissions"], {"contents": "read"})
        self.assertNotIn("permissions", self.document["jobs"][self.job_id])
        # Not a maintenance-/surveillance- name: the escalation workflow watches those by name.
        self.assertFalse(POST_MERGE.name.startswith(("maintenance-", "surveillance-")))

    def test_it_reports_the_push_and_the_14_day_window_into_the_summary(self):
        [step] = [s for s in self.steps if "signoff_impact.py" in str(s.get("run", ""))]
        env, run = step["env"], step["run"]
        self.assertEqual(env, {"BEFORE_SHA": "${{ github.event.before }}", "AFTER_SHA": "${{ github.sha }}"})
        self.assertIn('--base "$BEFORE_SHA" --head "$AFTER_SHA" --after-merge --format markdown', run)
        self.assertIn('--since 14 --head "$AFTER_SHA" --format markdown', run)
        self.assertIn('>> "$GITHUB_STEP_SUMMARY"', run)
        self.assertNotIn("|| true", run)
        self.assertNotIn("--check-run", run)

    def test_actions_are_pinned_and_the_checkout_holds_no_credential(self):
        checkout = [s for s in self.steps if str(s.get("uses", "")).startswith("actions/checkout@")]
        self.assertEqual(len(checkout), 1)
        self.assertEqual(checkout[0]["with"]["fetch-depth"], 0)
        self.assertIs(checkout[0]["with"]["persist-credentials"], False)
        for step in self.steps:
            if step.get("uses"):
                action, _, revision = step["uses"].partition("@")
                self.assertEqual(PINNED_ACTIONS.get(action), revision)

    def test_it_never_mutates_or_comments(self):
        run = "\n".join(str(step.get("run", "")) for step in self.steps)
        for forbidden in ("git push", "gh ", "/comments", "/merge", "GITHUB_TOKEN"):
            self.assertNotIn(forbidden, run)


if __name__ == "__main__":
    unittest.main()
