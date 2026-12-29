import contextlib
import importlib.util
import io
import json
import shutil
import subprocess
import sys
import tempfile
import tomllib
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

import yaml


ROOT = Path(__file__).resolve().parents[2]
SURV = ROOT / "13_Faculty_Resources" / "_automation" / "surveillance"
BIN = SURV / "bin"
FIXTURES = Path(__file__).with_name("fixtures")
sys.path.insert(0, str(BIN))
sys.path.append(str(ROOT / "bin"))
from _git_env import scrub_inherited_git_env  # noqa: E402

# Builds git repositories: an inherited GIT_DIR would aim them at the repo running this file.
scrub_inherited_git_env()

import build_status
import lib_surveillance as L
import run_citation_check
import run_guideline_surv
import run_link_monitor
import sync_findings


def load_report_branch():
    path = BIN / "report_branch.py"
    spec = importlib.util.spec_from_file_location("report_branch", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class FakeRunner:
    def __init__(self, responses=None):
        self.responses = responses or {}
        self.calls = []

    def __call__(self, command, **kwargs):
        command = list(command)
        self.calls.append((command, kwargs))
        response = self.responses.get(tuple(command))
        if response is None:
            response = subprocess.CompletedProcess(command, 0, "", "")
        if response.returncode and kwargs.get("check", True):
            raise subprocess.CalledProcessError(
                response.returncode,
                command,
                output=response.stdout,
                stderr=response.stderr,
            )
        return response


class RealGitRunner:
    def __init__(self):
        self.calls = []

    def __call__(self, command, **kwargs):
        command = list(command)
        self.calls.append((command, kwargs))
        if command[:3] == ["gh", "pr", "list"]:
            return subprocess.CompletedProcess(command, 0, "[]\n", "")
        return subprocess.run(command, **kwargs)


def completed(command, returncode=0, stdout="", stderr=""):
    return subprocess.CompletedProcess(list(command), returncode, stdout, stderr)


class SurveillanceMaintenanceTests(unittest.TestCase):
    def setUp(self):
        self._temp = tempfile.TemporaryDirectory()
        self.temp_dir = Path(self._temp.name)

    def tearDown(self):
        self._temp.cleanup()

    def fixture_reviewed(self):
        path = self.temp_dir / "reviewed.json"
        path.write_text("{}\n", encoding="utf-8")
        return path

    def write_report_fixture(
        self,
        *,
        fingerprint,
        status,
        severity="P1",
        when="2026-07-28",
        summary="historical finding",
        stem="guideline_delta",
        affects=None,
    ):
        finding = {
            "finding_id": fingerprint,
            "fingerprint": fingerprint,
            "job": "guideline-surveillance",
            "source_id": fingerprint.split("::", 1)[0],
            "detected_at": f"{when}T06:00:00+00:00",
            "change_type": "modified",
            "severity": severity,
            "summary": summary,
            "status": status,
            "affects": list(affects or []),
        }
        path = self.temp_dir / f"{stem}_{when}.json"
        path.write_text(json.dumps([finding]), encoding="utf-8")
        return path

    def surveillance_sandbox(self):
        """A copy of the surveillance tree whose lib_surveillance derives its own history/.

        A test that omits --out-dir is asking where the default points, so it must not point
        into the repository. Copying is what relocates it: Python realpath-resolves
        sys.path[0], so a symlinked bin/ would still import the repository's lib_surveillance
        and write the repository's history/ -- passing while dirtying the tree.
        """
        sandbox = self.temp_dir / "surveillance"
        sandbox.mkdir()
        shutil.copytree(BIN, sandbox / "bin", ignore=shutil.ignore_patterns("__pycache__"))
        shutil.copytree(SURV / "config", sandbox / "config")
        return sandbox

    def run_sync(self, *, findings, checked_sources, out_dir, job, bin_dir=BIN):
        """out_dir=None omits the flag -- the shape every scheduled workflow passes."""
        findings_path = self.temp_dir / "findings.json"
        findings_path.write_text(json.dumps(findings), encoding="utf-8")
        issues_out = self.temp_dir / "issue-state.json"
        command = [
            sys.executable,
            str(bin_dir / "sync_findings.py"),
            "--findings",
            str(findings_path),
            "--job",
            job,
            "--checked-sources",
            str(checked_sources),
            "--issues-out",
            str(issues_out),
            "--dry-run",
        ]
        if out_dir is not None:
            command += ["--out-dir", str(out_dir)]
        return subprocess.run(
            command,
            cwd=ROOT,
            text=True,
            capture_output=True,
            check=False,
        )

    def run_collector(self, script, *arguments):
        return subprocess.run(
            [sys.executable, str(BIN / script), *map(str, arguments)],
            cwd=ROOT,
            text=True,
            capture_output=True,
            check=False,
        )

    def test_link_and_citation_reports_do_not_overwrite(self):
        link = L.write_report("link-source-monitor", [], when="2026-07-28", base=self.temp_dir)
        citation = L.write_report("citation-monitor", [], when="2026-07-28", base=self.temp_dir)
        self.assertEqual(
            {Path(p).name for p in link},
            {"link_audit_2026-07-28.json", "link_audit_2026-07-28.csv"},
        )
        self.assertEqual(
            {Path(p).name for p in citation},
            {"citation_audit_2026-07-28.json", "citation_audit_2026-07-28.csv"},
        )

    def test_zero_findings_stamp_every_checked_source(self):
        checked = self.temp_dir / "checked.json"
        checked.write_text(
            '["apa-practice-guidelines", "doi:10.1/example"]',
            encoding="utf-8",
        )
        result = self.run_sync(
            findings=[],
            checked_sources=checked,
            out_dir=self.temp_dir,
            job="citation-monitor",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(
            set(json.loads((self.temp_dir / "last_run.json").read_text(encoding="utf-8"))),
            {"apa-practice-guidelines", "doi:10.1/example"},
        )

    def test_out_dir_defaults_to_history_because_production_never_passes_it(self):
        # #711 added an unconditional os.makedirs(args.out_dir) while --out-dir had no
        # default. Every test here passes --out-dir and every scheduled workflow does not,
        # so the suite stayed green while all four surveillance jobs crashed nightly with
        # "TypeError: expected str, bytes or os.PathLike object, not NoneType". Break this
        # test by restoring `ap.add_argument("--out-dir", help=...)` with no default.
        args = sync_findings.build_parser().parse_args(
            [
                "--findings", "f.json",
                "--job", "citation-monitor",
                "--checked-sources", "c.json",
                "--issues-out", "i.json",
                "--dry-run",
            ]
        )
        self.assertIsNotNone(args.out_dir)
        self.assertEqual(str(args.out_dir), str(L.HISTORY))

    def test_every_scheduled_workflow_invokes_sync_findings_without_out_dir(self):
        # The assertion above only means something while production really takes the
        # default. If a workflow starts passing --out-dir, that job leaves the defaulted
        # path and this pin has to be re-argued rather than silently weakened.
        workflows = sorted((ROOT / ".github" / "workflows").glob("surveillance-*.yml"))
        self.assertTrue(workflows, "no surveillance workflows found")
        callers = []
        for path in workflows:
            text = path.read_text(encoding="utf-8")
            if "sync_findings.py" not in text:
                continue
            callers.append(path.name)
            block = text.split("sync_findings.py", 1)[1].split("\n      - ", 1)[0]
            self.assertNotIn(
                "--out-dir",
                block,
                f"{path.name} passes --out-dir; the production default is no longer exercised",
            )
        self.assertEqual(len(callers), 5, f"expected 5 surveillance callers, got {callers}")

    def test_sync_completes_end_to_end_on_the_production_flag_set(self):
        """The two pins above read the parsed value and the workflow files; neither RUNS the
        line that crashed. #711's os.makedirs(args.out_dir) was reached only after the issues
        had been created, so the failure was a partial completion, and a default that parses
        correctly but resolves somewhere unwritable would still lose every report.

        This one executes the whole production flag set and checks where the output landed.
        --dry-run is the single addition, to stay off the network; the absence of --out-dir is
        the variable under test. Break it by restoring the undefaulted add_argument, or by
        pointing the default anywhere but lib_surveillance's own history/.
        """
        sandbox = self.surveillance_sandbox()
        checked = self.temp_dir / "checked.json"
        checked.write_text('["apa-practice-guidelines"]', encoding="utf-8")

        result = self.run_sync(
            findings=[],
            checked_sources=checked,
            out_dir=None,
            job="citation-monitor",
            bin_dir=sandbox / "bin",
        )

        self.assertEqual(result.returncode, 0, result.stderr)
        history = sandbox / "history"
        snapshot = history / "issue_snapshot.json"
        self.assertTrue(snapshot.is_file(), f"no issue_snapshot.json under {history}")
        self.assertEqual(json.loads(snapshot.read_text(encoding="utf-8"))["schemaVersion"], 1)
        self.assertTrue((history / "last_run.json").is_file())

    def test_checked_source_contract_rejects_malformed_duplicate_and_blank_values(self):
        invalid_values = (
            {"not": "an array"},
            ["duplicate", "duplicate"],
            ["blank", "  "],
            ["valid", 7],
        )
        for index, value in enumerate(invalid_values):
            with self.subTest(value=value):
                checked = self.temp_dir / f"checked-{index}.json"
                checked.write_text(json.dumps(value), encoding="utf-8")
                result = self.run_sync(
                    findings=[],
                    checked_sources=checked,
                    out_dir=self.temp_dir / f"out-{index}",
                    job="citation-monitor",
                )
                self.assertNotEqual(result.returncode, 0)

    def test_validate_checked_sources_sorts_literal_ids(self):
        self.assertEqual(
            L.validate_checked_sources(["pmid:7", "doi:10.1/example", "apa"]),
            ["apa", "doi:10.1/example", "pmid:7"],
        )

    def test_missing_empty_non_object_and_unrecognized_lychee_reports_fail(self):
        cases = {
            "missing": None,
            "empty": "",
            "non-object": "[]",
            "unrecognized": '{"links": []}',
        }
        for name, raw in cases.items():
            with self.subTest(name=name):
                report = self.temp_dir / f"{name}.json"
                if raw is not None:
                    report.write_text(raw, encoding="utf-8")
                result = self.run_collector(
                    "run_link_monitor.py",
                    "--lychee",
                    report,
                    "--out",
                    self.temp_dir / f"{name}-findings.json",
                    "--checked-out",
                    self.temp_dir / f"{name}-checked.json",
                )
                self.assertNotEqual(result.returncode, 0)

    def test_valid_empty_lychee_report_is_a_zero_finding_check(self):
        report = self.temp_dir / "lychee.json"
        out = self.temp_dir / "findings.json"
        checked = self.temp_dir / "checked.json"
        report.write_text('{"fail_map": {}}', encoding="utf-8")
        result = self.run_collector(
            "run_link_monitor.py",
            "--lychee",
            report,
            "--out",
            out,
            "--checked-out",
            checked,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(out.read_text(encoding="utf-8")), [])
        self.assertEqual(json.loads(checked.read_text(encoding="utf-8")), ["link-monitor"])

    def test_zero_finding_collectors_write_checked_receipts(self):
        intake_fixture = self.temp_dir / "intake.json"
        intake_fixture.write_text("[]", encoding="utf-8")
        intake_out = self.temp_dir / "intake-findings.json"
        intake_checked = self.temp_dir / "intake-checked.json"
        intake = self.run_collector(
            "run_resource_intake.py",
            "--fixture",
            intake_fixture,
            "--out",
            intake_out,
            "--checked-out",
            intake_checked,
        )
        self.assertEqual(intake.returncode, 0, intake.stderr)
        self.assertEqual(json.loads(intake_out.read_text(encoding="utf-8")), [])
        self.assertEqual(
            json.loads(intake_checked.read_text(encoding="utf-8")),
            ["resource-intake"],
        )

        guideline_fixture = self.temp_dir / "guideline.json"
        guideline_fixture.write_text(
            '{"apa-practice-guidelines": "unchanged baseline"}',
            encoding="utf-8",
        )
        baseline_dir = self.temp_dir / "baselines"
        baseline_dir.mkdir()
        (baseline_dir / "apa-practice-guidelines.json").write_text(
            json.dumps(
                {
                    "hash": L.sha_full("unchanged baseline"),
                    "chars": len("unchanged baseline"),
                    "checked_at": "2026-07-01T00:00:00+00:00",
                    "text": "unchanged baseline",
                }
            ),
            encoding="utf-8",
        )
        guideline_out = self.temp_dir / "guideline-findings.json"
        guideline_checked = self.temp_dir / "guideline-checked.json"
        guideline = self.run_collector(
            "run_guideline_surv.py",
            "--fixture",
            guideline_fixture,
            "--source",
            "apa-practice-guidelines",
            "--baseline-dir",
            baseline_dir,
            "--out",
            guideline_out,
            "--checked-out",
            guideline_checked,
        )
        self.assertEqual(guideline.returncode, 0, guideline.stderr)
        self.assertEqual(json.loads(guideline_out.read_text(encoding="utf-8")), [])
        self.assertEqual(
            json.loads(guideline_checked.read_text(encoding="utf-8")),
            ["apa-practice-guidelines"],
        )

        citation_root = self.temp_dir / "empty-curriculum"
        citation_root.mkdir()
        citation_out = self.temp_dir / "citation-findings.json"
        citation_checked = self.temp_dir / "citation-checked.json"
        citation = self.run_collector(
            "run_citation_check.py",
            "--skip-sources",
            "--root",
            citation_root,
            "--out",
            citation_out,
            "--checked-out",
            citation_checked,
        )
        self.assertEqual(citation.returncode, 0, citation.stderr)
        self.assertEqual(json.loads(citation_out.read_text(encoding="utf-8")), [])
        self.assertEqual(json.loads(citation_checked.read_text(encoding="utf-8")), [])

    def test_citation_receipt_names_every_attempted_identifier(self):
        page = (
            self.temp_dir
            / "07_Evidence_and_Reading"
            / "Inpatient_Evidence"
            / "evidence.md"
        )
        page.parent.mkdir(parents=True)
        page.write_text("Evidence DOI 10.1000/example.", encoding="utf-8")
        checked = []
        with (
            mock.patch.object(
                run_citation_check,
                "classify_doi",
                return_value=(True, None, 302, "https://publisher.example/article", "ok"),
            ),
            mock.patch.object(run_citation_check.time, "sleep"),
        ):
            findings = run_citation_check.check_citations(self.temp_dir, checked)
        self.assertEqual(findings, [])
        self.assertEqual(checked, ["doi:10.1000/example"])

    def test_fingerprint_marker_roundtrips_dotted_link_fingerprints(self):
        # Link-monitor fingerprints embed URL domains ('link:www.samhsa.gov::...').
        # A character class missing '.' truncated read-back to 'link:www', so the
        # same finding re-filed as a new issue every weekly run (#211/#246/#265).
        fingerprint = "link:www.samhsa.gov::broken-link::6bae3107ce29193b"
        body = L.FP_MARKER.format(fp=fingerprint)
        match = L.FP_RE.search(body)
        self.assertIsNotNone(match)
        self.assertEqual(match.group(1), fingerprint)

    def test_issue_snapshot_preserves_dotted_domain_fingerprints(self):
        raw = [
            {
                "number": 265,
                "html_url": "https://github.com/owner/repo/issues/265",
                "state": "open",
                "closed_at": None,
                "body": "<!-- surveillance:fp=link:www.samhsa.gov::broken-link::6bae3107ce29193b -->",
                "labels": [{"name": "surveillance"}],
            },
        ]
        snapshot = sync_findings.normalize_issue_snapshot(raw)
        self.assertEqual(
            [item["fingerprint"] for item in snapshot],
            ["link:www.samhsa.gov::broken-link::6bae3107ce29193b"],
        )

    def test_lychee_excludes_surveillance_generated_tree(self):
        config = tomllib.loads((SURV / "lychee.toml").read_text(encoding="utf-8"))
        self.assertIn(
            "13_Faculty_Resources/_automation/surveillance",
            config.get("exclude_path", []),
            "link monitor must not crawl its own committed reports "
            "(STATUS.md / history/) — that files phantom findings",
        )

    def test_lychee_excludes_superpowers_planning_docs(self):
        # docs/superpowers/{plans,specs}/ are dated internal design docs (see repo
        # CLAUDE.md), not learner-facing curriculum. They routinely quote example
        # localhost URLs (dev-server walkthroughs) that 404 in CI and file phantom
        # findings-about-findings, e.g. #288 (localhost:8080 in a WS2 review plan).
        config = tomllib.loads((SURV / "lychee.toml").read_text(encoding="utf-8"))
        self.assertIn(
            "docs/superpowers",
            config.get("exclude_path", []),
            "link monitor must not crawl dated plan/spec docs under docs/superpowers/",
        )

    def test_issue_snapshot_normalization_excludes_pull_requests(self):
        raw = [
            {
                "number": 123,
                "html_url": "https://github.com/owner/repo/issues/123",
                "state": "closed",
                "closed_at": "2026-07-28T12:00:00Z",
                "body": "<!-- surveillance:fp=source::modified::abc -->",
                "labels": [{"name": "P1"}, {"name": "surveillance"}],
            },
            {
                "number": 124,
                "html_url": "https://github.com/owner/repo/issues/124",
                "state": "open",
                "closed_at": None,
                "body": "<!-- surveillance:fp=source::modified::open -->",
                "labels": [{"name": "surveillance"}, {"name": "P0"}],
            },
            {
                "number": 125,
                "html_url": "https://github.com/owner/repo/pull/125",
                "state": "open",
                "closed_at": None,
                "body": "<!-- surveillance:fp=source::modified::pull-request -->",
                "labels": [{"name": "surveillance"}],
                "pull_request": {
                    "url": "https://api.github.com/repos/owner/repo/pulls/125"
                },
            },
        ]
        snapshot = sync_findings.normalize_issue_snapshot(raw)
        self.assertEqual(
            snapshot,
            [
                {
                    "number": 123,
                    "url": "https://github.com/owner/repo/issues/123",
                    "state": "CLOSED",
                    "closedAt": "2026-07-28T12:00:00Z",
                    "fingerprint": "source::modified::abc",
                    "labels": ["P1", "surveillance"],
                },
                {
                    "number": 124,
                    "url": "https://github.com/owner/repo/issues/124",
                    "state": "OPEN",
                    "closedAt": None,
                    "fingerprint": "source::modified::open",
                    "labels": ["P0", "surveillance"],
                },
            ],
        )

    def test_issue_snapshot_fetch_uses_fingerprint_marker_not_mutable_label(self):
        calls = []
        raw_issue = {
            "number": 126,
            "html_url": "https://github.com/owner/repo/issues/126",
            "state": "open",
            "closed_at": None,
            "body": "<!-- surveillance:fp=source::modified::label-removed -->",
            "labels": [{"name": "P1"}],
        }

        unrelated_issue = {
            "number": 127,
            "html_url": "https://github.com/owner/repo/issues/127",
            "state": "open",
            "closed_at": None,
            "body": "Ordinary issue without a surveillance fingerprint.",
            "labels": [],
        }

        def fake_gh(method, url, token, data=None):
            calls.append((method, url, token, data))
            return [raw_issue, unrelated_issue], {}

        with mock.patch.object(sync_findings, "_gh", side_effect=fake_gh):
            snapshot = sync_findings.fetch_issue_snapshot("owner/repo", "token")

        self.assertEqual(len(calls), 1)
        self.assertNotIn("labels=", calls[0][1])
        self.assertEqual(
            [item["fingerprint"] for item in snapshot],
            ["source::modified::label-removed"],
        )

    def test_open_issue_is_reconciled_when_fresh_severity_is_lower(self):
        fingerprint = "fda-drug-safety::broken-link::7415e355b41cccda"
        finding = {
            "finding_id": fingerprint,
            "fingerprint": fingerprint,
            "job": "link-source-monitor",
            "source_id": "fda-drug-safety",
            "source_name": "FDA Drug Safety Communications",
            "source_url": "https://www.fda.gov/drugs/example",
            "source_type": "html",
            "detected_at": "2026-09-22T10:43:02+00:00",
            "change_type": "broken-link",
            "severity": "P1",
            "severity_cap": "P1",
            "summary": "FDA citation issue (broken-link)",
            "evidence": {"http_status": 404},
            "affects": ["04_Acute_and_Safety/suicide-risk.md"],
            "recommended_action": "Verify from a non-runner network.",
            "status": "new",
        }
        findings_path = self.temp_dir / "findings.json"
        findings_path.write_text(json.dumps([finding]), encoding="utf-8")
        checked_path = self.temp_dir / "checked.json"
        checked_path.write_text(json.dumps(["fda-drug-safety"]), encoding="utf-8")
        issues_out = self.temp_dir / "issues.json"
        history = self.temp_dir / "history"
        existing_issue = {
            "number": 721,
            "url": "https://github.com/owner/repo/issues/721",
            "state": "OPEN",
            "closedAt": None,
            "fingerprint": fingerprint,
            "labels": ["P0", "faculty-review", "link-source-monitor", "surveillance"],
        }
        calls = []

        def fake_gh(method, url, token, data=None):
            calls.append((method, url, token, data))
            return {
                "number": 721,
                "html_url": "https://github.com/owner/repo/issues/721",
                "state": "open",
                "closed_at": None,
                "title": data["title"],
                "body": data["body"],
                "labels": [{"name": label} for label in data["labels"]],
            }, {}

        argv = [
            "sync_findings.py",
            "--findings", str(findings_path),
            "--job", "citation-monitor",
            "--checked-sources", str(checked_path),
            "--issues-out", str(issues_out),
            "--repo", "owner/repo",
            "--out-dir", str(history),
        ]
        with (
            mock.patch.object(sys, "argv", argv),
            mock.patch.object(sync_findings, "fetch_issue_snapshot", return_value=[existing_issue]),
            mock.patch.object(sync_findings, "_gh", side_effect=fake_gh),
            mock.patch.object(L, "load_dismissed", return_value={}),
            mock.patch.dict(sync_findings.os.environ, {"GITHUB_TOKEN": "token"}),
        ):
            sync_findings.main()

        self.assertEqual(len(calls), 1)
        method, url, token, data = calls[0]
        self.assertEqual(method, "PATCH")
        self.assertTrue(url.endswith("/repos/owner/repo/issues/721"))
        self.assertEqual(token, "token")
        self.assertTrue(data["title"].startswith("[P1][fda-drug-safety]"))
        self.assertIn("**Severity:** P1", data["body"])
        self.assertNotIn("**Severity:** P0", data["body"])
        self.assertEqual(
            data["labels"],
            ["P1", "faculty-review", "link-source-monitor", "surveillance"],
        )
        saved = json.loads(issues_out.read_text(encoding="utf-8"))
        self.assertEqual(saved[0]["labels"], data["labels"])

    def test_acute_path_escalation_respects_explicit_severity_cap(self):
        finding = {
            "severity": "P1",
            "severity_cap": "P1",
            "affects": ["04_Acute_and_Safety/suicide-risk.md"],
        }

        self.assertEqual(L.escalate(finding), "P1")
        self.assertNotIn("_escalation", finding)

    def test_browser_required_404_carries_its_p1_cap_into_sync(self):
        source = {
            "id": "fda-drug-safety",
            "name": "FDA Drug Safety Communications",
            "url": "https://www.fda.gov/drugs/example",
            "type": "html",
            "severity_default": "P0",
            "link_check": "browser_required",
        }
        with (
            mock.patch.object(L, "load_registry", return_value={"sources": [source]}),
            mock.patch.object(
                run_citation_check,
                "classify",
                return_value=(False, "broken-link", 404, None, "http 404"),
            ),
            mock.patch.object(run_citation_check.time, "sleep"),
        ):
            findings = run_citation_check.check_registry_sources()

        self.assertEqual(len(findings), 1)
        finding = findings[0]
        self.assertEqual(finding["severity"], "P1")
        self.assertEqual(finding["severity_cap"], "P1")
        finding["affects"] = ["04_Acute_and_Safety/suicide-risk.md"]
        self.assertEqual(L.escalate(finding), "P1")

    def test_closed_issue_overrides_historical_open_status(self):
        self.write_report_fixture(
            fingerprint="source::modified::abc",
            status="issue-open",
        )
        state = build_status.compute(
            self.temp_dir,
            reviewed_path=self.fixture_reviewed(),
            issues_path=FIXTURES / "issues-open-closed.json",
        )
        self.assertEqual(state["p0"], [])
        self.assertEqual(state["p1"], [])
        self.assertEqual(state["issueTruth"], "live")

    def test_open_issue_remains_active(self):
        self.write_report_fixture(
            fingerprint="source::modified::open",
            status="triaged",
            severity="P0",
        )
        state = build_status.compute(
            self.temp_dir,
            reviewed_path=self.fixture_reviewed(),
            issues_path=FIXTURES / "issues-open-closed.json",
        )
        self.assertEqual(len(state["p0"]), 1)
        self.assertEqual(
            state["p0"][0]["github_issue"],
            "https://github.com/owner/repo/issues/124",
        )

    def test_unissued_overflow_remains_active_with_live_snapshot(self):
        self.write_report_fixture(
            fingerprint="source::modified::overflow",
            status="new",
        )
        state = build_status.compute(
            self.temp_dir,
            reviewed_path=self.fixture_reviewed(),
            issues_path=FIXTURES / "issues-open-closed.json",
        )
        self.assertEqual(
            [item["fingerprint"] for item in state["p1"]],
            ["source::modified::overflow"],
        )

    def test_live_snapshot_preserves_only_unresolved_absent_history(self):
        cases = (
            (
                "source::modified::historical-open",
                "issue-open",
                "guideline_delta",
                "04_Acute_and_Safety/historical-open.md",
            ),
            (
                "source::modified::historical-triaged",
                "triaged",
                "link_audit",
                "04_Acute_and_Safety/historical-triaged.md",
            ),
            (
                "source::modified::historical-actioned",
                "actioned",
                "citation_audit",
                "04_Acute_and_Safety/historical-actioned.md",
            ),
            (
                "source::modified::historical-dismissed",
                "dismissed",
                "resource_intake",
                "04_Acute_and_Safety/historical-dismissed.md",
            ),
        )
        for fingerprint, status, stem, affected_page in cases:
            self.write_report_fixture(
                fingerprint=fingerprint,
                status=status,
                stem=stem,
                affects=[affected_page],
            )

        state = build_status.compute(
            self.temp_dir,
            reviewed_path=self.fixture_reviewed(),
            issues_path=FIXTURES / "issues-open-closed.json",
        )

        self.assertEqual(
            {item["fingerprint"] for item in state["p1"]},
            {
                "source::modified::historical-open",
                "source::modified::historical-triaged",
            },
        )
        self.assertEqual(
            {item["page"] for item in state["overdue"]},
            {
                "04_Acute_and_Safety/historical-open.md",
                "04_Acute_and_Safety/historical-triaged.md",
            },
        )

    def test_resource_intake_freshness_uses_on_demand_registry_cadence(self):
        (self.temp_dir / "last_run.json").write_text(
            json.dumps({"resource-intake": "2026-01-01T00:00:00+00:00"}),
            encoding="utf-8",
        )
        reviewed = self.fixture_reviewed()
        for age, expected_stale in ((32, False), (3650, False), (3651, True)):
            with self.subTest(age=age):
                with mock.patch.object(build_status, "_days_since", return_value=age):
                    state = build_status.compute(
                        self.temp_dir,
                        reviewed_path=reviewed,
                    )

                resource_intake = next(
                    item
                    for item in state["freshness"]
                    if item["source"] == "resource-intake"
                )
                self.assertIs(resource_intake["stale"], expected_stale)

    def test_report_history_uses_only_newest_record_per_fingerprint(self):
        self.write_report_fixture(
            fingerprint="source::modified::repeat",
            status="new",
            severity="P0",
            when="2026-07-27",
            summary="old",
        )
        self.write_report_fixture(
            fingerprint="source::modified::repeat",
            status="new",
            severity="P1",
            when="2026-07-28",
            summary="new",
        )
        state = build_status.compute(
            self.temp_dir,
            reviewed_path=self.fixture_reviewed(),
        )
        self.assertEqual(state["p0"], [])
        self.assertEqual([item["summary"] for item in state["p1"]], ["new"])
        self.assertEqual(state["issueTruth"], "offline-report-fallback")
        self.assertIn("offline-report-fallback", build_status.render_md(state))

    def test_hydrate_rejects_inbox_diff_outside_generated_paths(self):
        report_branch = load_report_branch()
        branch = "automation/surveillance-inbox"
        responses = {
            ("git", "rev-parse", "--verify", f"refs/remotes/origin/{branch}"): completed(
                [], stdout="a" * 40 + "\n"
            ),
            (
                "gh",
                "pr",
                "list",
                "--head",
                branch,
                "--base",
                "main",
                "--state",
                "open",
                "--json",
                "number",
                "--limit",
                "2",
            ): completed([], stdout='[{"number": 9}]\n'),
            (
                "git",
                "diff",
                "--name-only",
                f"origin/main...origin/{branch}",
            ): completed(
                [],
                stdout=(
                    "13_Faculty_Resources/_automation/surveillance/history/run.json\n"
                    "README.md\n"
                ),
            ),
        }
        with self.assertRaises(ValueError):
            report_branch.hydrate(
                repo_root=self.temp_dir,
                state_path=self.temp_dir / "state.json",
                base="main",
                branch=branch,
                runner=FakeRunner(responses),
            )

    def test_hydrate_persists_exact_remote_sha(self):
        report_branch = load_report_branch()
        branch = "automation/surveillance-inbox"
        sha = "8f" * 20
        responses = {
            ("git", "rev-parse", "--verify", f"refs/remotes/origin/{branch}"): completed(
                [], stdout=sha + "\n"
            ),
            (
                "gh",
                "pr",
                "list",
                "--head",
                branch,
                "--base",
                "main",
                "--state",
                "open",
                "--json",
                "number",
                "--limit",
                "2",
            ): completed([], stdout='[{"number": 19}]\n'),
            (
                "git",
                "diff",
                "--name-only",
                f"origin/main...origin/{branch}",
            ): completed(
                [],
                stdout="13_Faculty_Resources/_automation/surveillance/STATUS.md\n",
            ),
        }
        state_path = self.temp_dir / "state.json"
        runner = FakeRunner(responses)
        report_branch.hydrate(
            repo_root=self.temp_dir,
            state_path=state_path,
            base="main",
            branch=branch,
            runner=runner,
        )
        commands = [call[0] for call in runner.calls]
        self.assertIn(
            [
                "git",
                "fetch",
                "origin",
                "+refs/heads/main:refs/remotes/origin/main",
            ],
            commands,
        )
        self.assertIn(
            [
                "git",
                "fetch",
                "origin",
                (
                    "+refs/heads/automation/surveillance-inbox:"
                    "refs/remotes/origin/automation/surveillance-inbox"
                ),
            ],
            commands,
        )
        self.assertEqual(
            json.loads(state_path.read_text(encoding="utf-8")),
            {
                "base": "main",
                "branch": branch,
                "expectedRemoteSha": sha,
                "openPrNumber": 19,
            },
        )

    def test_hydrate_allows_diverged_main_when_inbox_changes_only_generated_paths(self):
        report_branch = load_report_branch()
        origin = self.temp_dir / "origin.git"
        repo = self.temp_dir / "repo"

        subprocess.run(
            ["git", "init", "--bare", str(origin)],
            check=True,
            text=True,
            capture_output=True,
        )
        subprocess.run(
            ["git", "init", "-b", "main", str(repo)],
            check=True,
            text=True,
            capture_output=True,
        )
        for key, value in (
            ("user.name", "Surveillance Test"),
            ("user.email", "surveillance-test@example.invalid"),
        ):
            subprocess.run(
                ["git", "config", key, value],
                cwd=repo,
                check=True,
                text=True,
                capture_output=True,
            )

        history = repo / report_branch.ALLOWED_PATHS[0]
        status_md = repo / report_branch.ALLOWED_PATHS[1]
        status_html = repo / report_branch.ALLOWED_PATHS[2]
        history.mkdir(parents=True)
        (history / ".gitkeep").write_text("", encoding="utf-8")
        status_md.write_text("base status\n", encoding="utf-8")
        status_html.write_text("<p>base status</p>\n", encoding="utf-8")
        (repo / "README.md").write_text("base\n", encoding="utf-8")
        subprocess.run(
            ["git", "add", "."],
            cwd=repo,
            check=True,
            text=True,
            capture_output=True,
        )
        subprocess.run(
            ["git", "commit", "-m", "base"],
            cwd=repo,
            check=True,
            text=True,
            capture_output=True,
        )
        subprocess.run(
            ["git", "remote", "add", "origin", str(origin)],
            cwd=repo,
            check=True,
            text=True,
            capture_output=True,
        )
        subprocess.run(
            ["git", "push", "-u", "origin", "main"],
            cwd=repo,
            check=True,
            text=True,
            capture_output=True,
        )

        branch = "automation/surveillance-inbox"
        subprocess.run(
            ["git", "switch", "-c", branch],
            cwd=repo,
            check=True,
            text=True,
            capture_output=True,
        )
        status_md.write_text("inbox status\n", encoding="utf-8")
        subprocess.run(
            ["git", "commit", "-am", "inbox report"],
            cwd=repo,
            check=True,
            text=True,
            capture_output=True,
        )
        subprocess.run(
            ["git", "push", "-u", "origin", branch],
            cwd=repo,
            check=True,
            text=True,
            capture_output=True,
        )
        expected_remote_sha = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=repo,
            check=True,
            text=True,
            capture_output=True,
        ).stdout.strip()

        subprocess.run(
            ["git", "switch", "main"],
            cwd=repo,
            check=True,
            text=True,
            capture_output=True,
        )
        (repo / "README.md").write_text("main advanced independently\n", encoding="utf-8")
        subprocess.run(
            ["git", "commit", "-am", "advance main"],
            cwd=repo,
            check=True,
            text=True,
            capture_output=True,
        )
        subprocess.run(
            ["git", "push", "origin", "main"],
            cwd=repo,
            check=True,
            text=True,
            capture_output=True,
        )

        state_path = self.temp_dir / "diverged-state.json"
        report_branch.hydrate(
            repo_root=repo,
            state_path=state_path,
            base="main",
            branch=branch,
            runner=RealGitRunner(),
        )

        state = json.loads(state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["expectedRemoteSha"], expected_remote_sha)
        self.assertEqual(status_md.read_text(encoding="utf-8"), "inbox status\n")
        self.assertEqual(
            (repo / "README.md").read_text(encoding="utf-8"),
            "main advanced independently\n",
        )

    def test_publish_stages_only_allowed_generated_paths(self):
        report_branch = load_report_branch()
        branch = "automation/surveillance-inbox"
        state_path = self.temp_dir / "state.json"
        state_path.write_text(
            json.dumps(
                {
                    "base": "main",
                    "branch": branch,
                    "expectedRemoteSha": None,
                    "openPrNumber": 4,
                }
            ),
            encoding="utf-8",
        )
        dirty = (
            " M 13_Faculty_Resources/_automation/surveillance/STATUS.md\n"
            "?? 13_Faculty_Resources/_automation/surveillance/history/new.json\n"
        )
        runner = FakeRunner(
            {
                ("git", "status", "--porcelain=v1", "--untracked-files=all"): completed(
                    [], stdout=dirty
                ),
                ("git", "diff", "--cached", "--quiet"): completed([], returncode=1),
            }
        )
        report_branch.publish(
            repo_root=self.temp_dir,
            state_path=state_path,
            runner=runner,
        )
        commands = [call[0] for call in runner.calls]
        self.assertIn(
            ["git", "add", "--", *report_branch.ALLOWED_PATHS],
            commands,
        )
        self.assertNotIn(["git", "add", "."], commands)

    def test_publish_uses_exact_force_with_lease(self):
        report_branch = load_report_branch()
        branch = "automation/surveillance-inbox"
        expected_remote_sha = "91" * 20
        state_path = self.temp_dir / "state.json"
        state_path.write_text(
            json.dumps(
                {
                    "base": "main",
                    "branch": branch,
                    "expectedRemoteSha": expected_remote_sha,
                    "openPrNumber": 4,
                }
            ),
            encoding="utf-8",
        )
        runner = FakeRunner(
            {
                ("git", "status", "--porcelain=v1", "--untracked-files=all"): completed(
                    [],
                    stdout=(
                        " M 13_Faculty_Resources/_automation/surveillance/status.html\n"
                    ),
                ),
                ("git", "diff", "--cached", "--quiet"): completed([], returncode=1),
            }
        )
        report_branch.publish(
            repo_root=self.temp_dir,
            state_path=state_path,
            runner=runner,
        )
        push = next(call[0] for call in runner.calls if call[0][:2] == ["git", "push"])
        self.assertEqual(
            push,
            [
                "git",
                "push",
                "origin",
                f"HEAD:refs/heads/{branch}",
                f"--force-with-lease=refs/heads/{branch}:{expected_remote_sha}",
            ],
        )

    def test_publish_rejects_an_unexpected_dirty_path(self):
        report_branch = load_report_branch()
        state_path = self.temp_dir / "state.json"
        state_path.write_text(
            json.dumps(
                {
                    "base": "main",
                    "branch": "automation/surveillance-inbox",
                    "expectedRemoteSha": None,
                    "openPrNumber": None,
                }
            ),
            encoding="utf-8",
        )
        runner = FakeRunner(
            {
                ("git", "status", "--porcelain=v1", "--untracked-files=all"): completed(
                    [], stdout=" M reviewed.json\n"
                ),
            }
        )
        with self.assertRaises(ValueError):
            report_branch.publish(
                repo_root=self.temp_dir,
                state_path=state_path,
                runner=runner,
            )

    def test_first_publish_creates_one_titled_pr_and_returns_to_base(self):
        report_branch = load_report_branch()
        branch = "automation/surveillance-inbox"
        state_path = self.temp_dir / "state.json"
        state_path.write_text(
            json.dumps(
                {
                    "base": "main",
                    "branch": branch,
                    "expectedRemoteSha": None,
                    "openPrNumber": None,
                }
            ),
            encoding="utf-8",
        )
        runner = FakeRunner(
            {
                ("git", "status", "--porcelain=v1", "--untracked-files=all"): completed(
                    [],
                    stdout=(
                        " M 13_Faculty_Resources/_automation/surveillance/STATUS.md\n"
                    ),
                ),
                ("git", "diff", "--cached", "--quiet"): completed([], returncode=1),
            }
        )
        report_branch.publish(
            repo_root=self.temp_dir,
            state_path=state_path,
            runner=runner,
        )
        commands = [call[0] for call in runner.calls]
        self.assertIn(
            [
                "gh",
                "pr",
                "create",
                "--base",
                "main",
                "--head",
                branch,
                "--title",
                "surveillance: refresh maintenance inbox",
                "--body",
                "Automated, content-free surveillance reports for faculty review.",
            ],
            commands,
        )
        self.assertEqual(commands[-1], ["git", "switch", "main"])

    def _publish_state(self, branch="automation/surveillance-inbox"):
        state_path = self.temp_dir / "state.json"
        state_path.write_text(
            json.dumps(
                {
                    "base": "main",
                    "branch": branch,
                    "expectedRemoteSha": None,
                    "openPrNumber": None,
                }
            ),
            encoding="utf-8",
        )
        return state_path

    @staticmethod
    def _publish_responses(create, pr_list=None):
        responses = {
            ("git", "status", "--porcelain=v1", "--untracked-files=all"): completed(
                [], stdout=" M 13_Faculty_Resources/_automation/surveillance/STATUS.md\n"
            ),
            ("git", "diff", "--cached", "--quiet"): completed([], returncode=1),
            (
                "gh", "pr", "create",
                "--base", "main",
                "--head", "automation/surveillance-inbox",
                "--title", "surveillance: refresh maintenance inbox",
                "--body", "Automated, content-free surveillance reports for faculty review.",
            ): create,
        }
        if pr_list is not None:
            responses[
                (
                    "gh", "pr", "list",
                    "--head", "automation/surveillance-inbox",
                    "--base", "main",
                    "--state", "open",
                    "--json", "number",
                    "--limit", "2",
                )
            ] = pr_list
        return responses

    # hydrate reads openPrNumber; publish spends it up to 9.5 minutes later (that is the
    # citations run's own gap between its two steps). Anything that opens the PR inside that
    # window made `gh pr create` exit 1 and failed the job AFTER the reports were pushed —
    # the shape of both weekly jobs' failures on 2026-08-31.
    def test_publish_adopts_a_pr_opened_between_hydrate_and_create(self):
        report_branch = load_report_branch()
        runner = FakeRunner(
            self._publish_responses(
                create=completed([], returncode=1, stderr="a pull request already exists\n"),
                pr_list=completed([], stdout='[{"number": 431}]\n'),
            )
        )
        result = report_branch.publish(
            repo_root=self.temp_dir,
            state_path=self._publish_state(),
            runner=runner,
        )
        self.assertEqual(result, {"changed": True, "pullRequest": 431})
        self.assertEqual(
            [call[0] for call in runner.calls][-1], ["git", "switch", "main"]
        )

    def test_publish_still_fails_when_no_pr_exists_to_adopt(self):
        report_branch = load_report_branch()
        runner = FakeRunner(
            self._publish_responses(
                create=completed(
                    [],
                    returncode=1,
                    stderr="GitHub Actions is not permitted to create pull requests\n",
                ),
                pr_list=completed([], stdout="[]\n"),
            )
        )
        with self.assertRaises(subprocess.CalledProcessError) as caught:
            report_branch.publish(
                repo_root=self.temp_dir,
                state_path=self._publish_state(),
                runner=runner,
            )
        # The whole point: gh's reason must reach the log. `capture_output=True` hid it
        # behind a bare "returned non-zero exit status 1" for two weeks of red runs.
        self.assertIn("not permitted to create pull requests", str(caught.exception))

    def test_a_failed_command_reports_its_stderr(self):
        report_branch = load_report_branch()
        runner = FakeRunner(
            {("git", "push"): completed([], returncode=1, stderr="stale info\n")}
        )
        with self.assertRaises(subprocess.CalledProcessError) as caught:
            report_branch._run(runner, ["git", "push"], self.temp_dir)
        self.assertIn("stale info", str(caught.exception))

    def test_surveillance_workflows_share_truthful_pinned_publication_contract(self):
        workflows = {
            "surveillance-link-monitor.yml": "0 6 * * 1",
            "surveillance-citations.yml": "0 7 * * 1",
            "surveillance-evidence-watch.yml": "0 8 * * 1",
            "surveillance-guideline.yml": "0 6 1 * *",
            "surveillance-resource-intake.yml": None,
        }
        pins = {
            "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
            "actions/setup-python@6d4fd22b20465ccc0f7354476588e8df7c9ca0e0",
            "actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9",
        }
        for filename, cron in workflows.items():
            with self.subTest(workflow=filename):
                path = ROOT / ".github" / "workflows" / filename
                model = yaml.load(path.read_text(encoding="utf-8"), Loader=yaml.BaseLoader)
                self.assertEqual(model["concurrency"]["group"], "surveillance-inbox")
                self.assertEqual(
                    model["permissions"],
                    {
                        "contents": "write",
                        "issues": "write",
                        "pull-requests": "write",
                    },
                )
                events = model["on"]
                if cron is None:
                    self.assertNotIn("schedule", events)
                else:
                    self.assertEqual(events["schedule"], [{"cron": cron}])
                steps = next(iter(model["jobs"].values()))["steps"]
                uses = {step["uses"] for step in steps if "uses" in step}
                self.assertTrue(pins.issubset(uses))
                checkout = next(step for step in steps if step.get("uses", "").startswith("actions/checkout@"))
                self.assertEqual(
                    checkout["with"],
                    {"fetch-depth": "0", "lfs": "false", "ref": "main"},
                )
                artifact = next(step for step in steps if step.get("uses", "").startswith("actions/upload-artifact@"))
                self.assertEqual(artifact["if"], "always()")
                self.assertEqual(artifact["with"]["retention-days"], "90")
                commands = "\n".join(step.get("run", "") for step in steps)
                self.assertIn("report_branch.py hydrate", commands)
                self.assertIn("--checked-sources", commands)
                self.assertIn("--issues-out", commands)
                self.assertIn("--issues-json", commands)
                self.assertIn("report_branch.py publish", commands)
                self.assertNotIn("git push", commands)


class OpenAlexFallbackTests(unittest.TestCase):
    """An exact OpenAlex match stands in for doi.org / NCBI only when they cannot be reached.

    doi.org is the authority on whether a DOI resolves. When it answers "not found" the link a
    learner clicks is dead, whatever an index says, so OpenAlex is never asked to overrule it.
    """

    DOI = "10.1000/example"
    UNREACHABLE = (False, "broken-link", None, None, "doi.org unreachable after retries: timed out")

    def setUp(self):
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)
        page = self.root / "07_Evidence_and_Reading" / "evidence.md"
        page.parent.mkdir(parents=True)
        self.page = page

    def check(self, text, primary, openalex):
        """Run check_citations with the primary route stubbed and OpenAlex's reply scripted.

        `openalex` is the JSON body OpenAlex returns, raw bytes, or an exception to raise.
        Returns (findings, checked, printed, urls OpenAlex was asked for).
        """
        self.page.write_text(text, encoding="utf-8")
        asked, checked, printed = [], [], io.StringIO()

        def urlopen(request, timeout=None):
            asked.append(request.full_url)
            if isinstance(openalex, Exception):
                raise openalex
            body = openalex if isinstance(openalex, bytes) else json.dumps(openalex).encode()
            return io.BytesIO(body)

        with (
            mock.patch.object(run_citation_check, "classify_doi", return_value=primary),
            mock.patch.object(run_citation_check, "classify", return_value=primary),
            mock.patch.object(run_citation_check.urllib.request, "urlopen", urlopen),
            mock.patch.object(run_citation_check.time, "sleep"),
            contextlib.redirect_stdout(printed),
        ):
            findings = run_citation_check.check_citations(self.root, checked)
        return findings, checked, printed.getvalue(), asked

    def test_exact_doi_match_counts_when_doi_org_is_unreachable(self):
        findings, checked, printed, asked = self.check(
            "Evidence DOI 10.1000/Example.",
            self.UNREACHABLE,
            {"id": "https://openalex.org/W1", "doi": "https://doi.org/10.1000/example",
             "is_retracted": False},
        )
        self.assertEqual(findings, [])
        self.assertEqual(checked, ["doi:10.1000/Example"])
        self.assertEqual(len(asked), 1)
        self.assertTrue(asked[0].startswith("https://api.openalex.org/works/doi:10.1000/Example"))
        self.assertIn("doi:10.1000/Example", printed)
        self.assertIn("OpenAlex", printed)

    def test_exact_pmid_match_counts_when_ncbi_is_unreachable(self):
        findings, checked, _printed, asked = self.check(
            "PMID: 14992971",
            (False, "broken-link", 502, None, "http 502"),
            {"id": "https://openalex.org/W2", "doi": None, "is_retracted": False,
             "ids": {"pmid": "https://pubmed.ncbi.nlm.nih.gov/14992971"}},
        )
        self.assertEqual(findings, [])
        self.assertEqual(checked, ["pmid:14992971"])
        self.assertTrue(asked[0].startswith("https://api.openalex.org/works/pmid:14992971"))

    def test_openalex_cannot_overrule_a_doi_that_doi_org_says_does_not_exist(self):
        findings, _checked, _printed, asked = self.check(
            "Evidence DOI 10.1000/example.",
            (False, "broken-link", 404, None, "doi.org http 404"),
            {"id": "https://openalex.org/W1", "doi": "https://doi.org/10.1000/example",
             "is_retracted": False},
        )
        self.assertEqual([f["source_id"] for f in findings], ["doi:10.1000/example"])
        self.assertEqual(asked, [])

    def test_a_different_work_is_not_a_match(self):
        findings, _checked, _printed, _asked = self.check(
            "Evidence DOI 10.1000/example.",
            self.UNREACHABLE,
            {"id": "https://openalex.org/W1", "doi": "https://doi.org/10.1000/example.2",
             "is_retracted": False},
        )
        self.assertEqual([f["change_type"] for f in findings], ["broken-link"])

    def test_a_retracted_match_is_reported_not_accepted(self):
        findings, _checked, _printed, _asked = self.check(
            "Evidence DOI 10.1000/example.",
            self.UNREACHABLE,
            {"id": "https://openalex.org/W1", "doi": "https://doi.org/10.1000/example",
             "is_retracted": True},
        )
        self.assertEqual([f["change_type"] for f in findings], ["retracted"])
        self.assertIn("OpenAlex marks this work retracted", findings[0]["recommended_action"])

    def test_no_usable_openalex_answer_leaves_the_finding_standing(self):
        for name, reply in {
            "unreachable": urllib.error.URLError("blocked"),
            "not found": urllib.error.HTTPError("u", 404, "Not Found", {}, None),
            "not json": b"<html>busy</html>",
            "no identifier": {"id": "https://openalex.org/W1"},
        }.items():
            with self.subTest(name):
                findings, _checked, _printed, asked = self.check(
                    "Evidence DOI 10.1000/example.", self.UNREACHABLE, reply)
                self.assertEqual([f["change_type"] for f in findings], ["broken-link"])
                self.assertEqual(len(asked), 1)


class CitationScanTests(unittest.TestCase):
    def test_a_colon_after_a_bracketed_doi_is_not_part_of_the_doi(self):
        # "(doi:10.1002/14651858.CD000088.pub3):" filed #1511 and #1512 against live papers.
        with tempfile.TemporaryDirectory() as tmp:
            page = Path(tmp) / "12_Media" / "narration" / "x.listen.md"
            page.parent.mkdir(parents=True)
            page.write_text("Pharoah (doi:10.1002/14651858.CD000088.pub3): said", encoding="utf-8")
            found = [ident for _k, ident, _u, _p in
                     run_citation_check.scan_curriculum_citations(tmp)]
        self.assertEqual(found, ["10.1002/14651858.CD000088.pub3"])


class SourceIntegrityWiringTests(unittest.TestCase):
    """The weekly job asks about registry sources and about every other cited paper. Each half
    files what it found whatever happens to the other, and the receipt the monthly review ages
    is written only when both looked."""

    ROW = {"pmid": "5", "doi": "", "licensesClaims": False, "recordedCorrectionStatus": "none-known",
           "supersededBy": [], "worst": "P1",
           "findings": [{"kind": "retracted", "severity": "P1",
                         "signal": {"via": "pubmed", "refSource": "J. 2020"}}]}
    COUNTS = {"sourcesDeclared": 1, "sourcesIdentified": 1, "pubmedExamined": 1, "crossrefExamined": 0,
              "unverifiableById": [], "doiNotInCrossref": [], "sourcesWithFindings": 1,
              "findingCounts": {"P0": 0, "P1": 1, "P2": 0}}

    def run_job(self, registry_error=None, cited_error=None):
        module = run_citation_check._integrity_module()
        registry = {**self.COUNTS, "rows": [{**self.ROW, "id": "in-registry"}]}
        cited = {**self.COUNTS, "filesRead": 2, "identifiersFound": 9, "identifiersInRegistry": 8,
                 "pmcNotInPubmed": [],
                 "rows": [{**self.ROW, "id": "pmid:5", "citedIn": ["03_Core_Topics/a.md"]}]}
        with (
            tempfile.TemporaryDirectory() as tmp,
            mock.patch.object(module, "examine", side_effect=registry_error, return_value=registry),
            mock.patch.object(module, "examine_cited", side_effect=cited_error, return_value=cited) as asked,
            mock.patch.object(run_citation_check, "_integrity_module", return_value=module),
            contextlib.redirect_stdout(io.StringIO()),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            path = Path(tmp) / "receipt.json"
            findings = run_citation_check.check_source_integrity(receipt_path=str(path))
            receipt = json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
        # The cited half subtracts what the registry covers, so it must be handed all of it.
        self.assertEqual(asked.call_args.args[0], module.load_registry())
        return [(f["source_id"], f["change_type"]) for f in findings], findings, receipt

    def test_both_halves_file_and_the_receipt_counts_both(self):
        filed, findings, receipt = self.run_job()
        self.assertEqual(filed, [("in-registry", "retracted"), ("pmid:5", "retracted")])
        self.assertEqual(findings[1]["affects"], ["03_Core_Topics/a.md"])
        self.assertEqual(receipt["sourcesDeclared"], 1)
        self.assertEqual(receipt["citedPapers"]["identifiersFound"], 9)

    def test_a_failed_cited_half_keeps_the_registry_findings_and_writes_no_receipt(self):
        for error in (run_citation_check._integrity_module().IntegrityError("HTTP 429"), KeyError("bug")):
            filed, findings, receipt = self.run_job(cited_error=error)
            self.assertEqual(filed, [("in-registry", "retracted"), ("source-integrity", "check-unavailable")])
            self.assertIn("cited papers", findings[1]["summary"])
            self.assertIsNone(receipt)

    def test_a_failed_registry_half_keeps_the_cited_findings_and_writes_no_receipt(self):
        module = run_citation_check._integrity_module()
        with mock.patch.object(run_citation_check, "_integrity_module", return_value=module):
            filed, _findings, receipt = self.run_job(registry_error=module.IntegrityError("HTTP 429"))
        self.assertEqual(filed, [("source-integrity", "check-unavailable"), ("pmid:5", "retracted")])
        self.assertIsNone(receipt)


class SuppressionSemanticsTests(unittest.TestCase):
    """A closed issue is a FIXED condition, not a permanently silenced one.

    Until 2026-09-16 sync_findings dedup'd against state=all, so closing an issue
    removed that fingerprint from monitoring forever. Measured cost at the time:
    103 distinct URLs suppressed by 118 closed issues, and two FDA drug-safety
    pages actively failing in the link monitor with no way to raise an issue.
    """

    @staticmethod
    def _issue(number, fingerprint, state):
        return {
            "number": number,
            "url": f"https://github.com/owner/repo/issues/{number}",
            "state": state,
            "closedAt": None if state == "OPEN" else "2026-07-28T12:00:00Z",
            "fingerprint": fingerprint,
            "labels": ["surveillance"],
        }

    def test_open_issue_suppresses_so_no_duplicate_is_opened(self):
        snapshot = [self._issue(1, "source::modified::open", "OPEN")]
        suppressed = sync_findings.suppressed_fingerprints(snapshot, {})
        self.assertIn("source::modified::open", suppressed)

    def test_closed_issue_does_not_suppress_a_recurrence(self):
        snapshot = [self._issue(2, "source::modified::fixed", "CLOSED")]
        suppressed = sync_findings.suppressed_fingerprints(snapshot, {})
        self.assertNotIn("source::modified::fixed", suppressed)

    def test_registered_dismissal_suppresses_permanently(self):
        dismissed = {"link:doi.org::broken-link::abc": {"reason": "DOI excluded by lychee"}}
        suppressed = sync_findings.suppressed_fingerprints([], dismissed)
        self.assertIn("link:doi.org::broken-link::abc", suppressed)

    def test_the_fda_regression_can_file_again(self):
        # The exact shape of the live defect: both FDA drug-safety fingerprints sat
        # on issues closed as COMPLETED (#266/#247/#124 and #290/#267/#248/#212),
        # so a fresh failure could never open an issue.
        fda = "link:www.fda.gov::broken-link::f48ddedaa541bacf"
        snapshot = [self._issue(290, fda, "CLOSED"), self._issue(267, fda, "CLOSED")]
        suppressed = sync_findings.suppressed_fingerprints(snapshot, {})
        self.assertNotIn(fda, suppressed)

    def test_shipped_dismissal_registry_loads_and_every_entry_has_a_reason(self):
        dismissed = L.load_dismissed()
        self.assertTrue(dismissed)
        for fingerprint, record in dismissed.items():
            self.assertTrue(str(record.get("reason") or "").strip(), fingerprint)

    def test_a_reasonless_dismissal_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "dismissed.json"
            path.write_text(json.dumps({"dismissed": {"a::b::c": {"reason": "  "}}}))
            with self.assertRaises(ValueError):
                L.load_dismissed(path)

    def test_a_missing_registry_suppresses_nothing_rather_than_everything(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(L.load_dismissed(Path(tmp) / "absent.json"), {})


class LinkConfirmationTests(unittest.TestCase):
    """No finding is filed on a single probe.

    lychee reports cached errors and checks thousands of links from one CI IP;
    #632 (P0, on the C-SSRS safety surface) and #436/#437 all answered 200 on a
    direct GET while their issues stayed open.
    """

    @staticmethod
    def _finding(url):
        return {"source_url": url, "evidence": {"http_status": None}}

    def test_a_candidate_that_answers_is_not_filed(self):
        findings = [self._finding("https://example.org/alive")]
        confirmed, unconfirmed = run_link_monitor.confirm(findings, probe=lambda url: 200)
        self.assertEqual(confirmed, [])
        self.assertEqual(len(unconfirmed), 1)
        self.assertEqual(unconfirmed[0]["evidence"]["confirm_status"], 200)

    def test_a_candidate_that_still_fails_is_filed(self):
        findings = [self._finding("https://example.org/dead")]
        confirmed, unconfirmed = run_link_monitor.confirm(findings, probe=lambda url: 404)
        self.assertEqual(len(confirmed), 1)
        self.assertEqual(unconfirmed, [])
        self.assertEqual(confirmed[0]["evidence"]["confirm_status"], 404)

    def test_a_method_refusal_is_treated_as_reachable_not_broken(self):
        # 405/406 are the #436/#437 class: the server refuses this client, not the URL.
        for code in (405, 406):
            confirmed, unconfirmed = run_link_monitor.confirm(
                [self._finding("https://www.aacom.org/x")], probe=lambda url, c=code: c
            )
            self.assertEqual(confirmed, [], code)
            self.assertEqual(len(unconfirmed), 1, code)

    def test_no_answer_at_all_is_still_filed(self):
        confirmed, _ = run_link_monitor.confirm(
            [self._finding("https://gone.invalid/")], probe=lambda url: None
        )
        self.assertEqual(len(confirmed), 1)
        self.assertIsNone(confirmed[0]["evidence"]["confirm_status"])



class DispositionTests(unittest.TestCase):
    """A finding CI cannot verify is classified, never silenced.

    #665 and #666 filed P1s for fda.gov and healthquality.va.gov, both of which
    serve 200 to any ordinary browser. A second probe cannot catch that: it runs
    from the SAME address as the first, so it reproduces an IP-level block instead
    of detecting it. Classification is the thing that helps; re-probing is not.
    """

    @staticmethod
    def _finding(url, severity="P1"):
        return {"source_url": url, "severity": severity, "evidence": {"http_status": None},
                "fingerprint": "fp::broken-link::" + url[-8:], "status": "new"}

    def test_a_host_this_runner_cannot_reach_is_environment_not_actionable(self):
        hosts = {"www.fda.gov": {"reason": "404s CI", "verifiedAt": "2026-09-16"}}
        filed, reachable = run_link_monitor.confirm(
            [self._finding("https://www.fda.gov/drugs/x")],
            probe=lambda url: 404, unreachable=hosts)
        self.assertEqual(reachable, [])
        self.assertEqual(len(filed), 1)
        self.assertEqual(filed[0]["disposition"], "environment")

    def test_an_unrecorded_host_that_still_fails_is_actionable(self):
        filed, _ = run_link_monitor.confirm(
            [self._finding("https://www.admsep.org/csi-emodules.php")],
            probe=lambda url: 404, unreachable={})
        self.assertEqual(filed[0]["disposition"], "actionable")

    def test_a_candidate_that_answers_is_dropped_before_classification(self):
        hosts = {"www.fda.gov": {"reason": "404s CI", "verifiedAt": "2026-09-16"}}
        filed, reachable = run_link_monitor.confirm(
            [self._finding("https://www.fda.gov/drugs/x")],
            probe=lambda url: 200, unreachable=hosts)
        self.assertEqual(filed, [])
        self.assertEqual(len(reachable), 1)
        self.assertNotIn("disposition", reachable[0])

    def test_only_actionable_findings_open_issues(self):
        # Calls the real partition, not a copy of it. The first version of this test
        # reimplemented the filter inline and therefore passed while sync_findings was
        # reverted to file everything -- a vacuous test of exactly the kind
        # bin/check_vacuity.py exists to catch.
        env = self._finding("https://www.fda.gov/drugs/x")
        env["disposition"] = "environment"
        act = self._finding("https://www.admsep.org/gone")
        act["disposition"] = "actionable"
        judged = self._finding("https://example.org/unclear", severity="P2")
        judged["disposition"] = "needs-judgment"

        issues, digest, unfiled = sync_findings.partition_by_disposition([env, act, judged])

        self.assertEqual([f["source_url"] for f in issues], ["https://www.admsep.org/gone"])
        self.assertEqual(digest, [])
        self.assertEqual({f["source_url"] for f in unfiled},
                         {"https://www.fda.gov/drugs/x", "https://example.org/unclear"})

    def test_a_finding_with_no_disposition_still_files(self):
        # Every producer other than the link monitor emits no disposition yet; they must
        # keep filing rather than silently becoming unfiled.
        plain = self._finding("https://example.org/broken")
        issues, _, unfiled = sync_findings.partition_by_disposition([plain])
        self.assertEqual(len(issues), 1)
        self.assertEqual(unfiled, [])

    def test_the_registry_demands_a_reason_and_a_verification_date(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "hosts.json"
            path.write_text(json.dumps({"hosts": {"a.example": {"verifiedAt": "2026-09-16"}}}))
            with self.assertRaises(ValueError):
                L.load_ci_unreachable(path)
            path.write_text(json.dumps({"hosts": {"a.example": {"reason": "blocked"}}}))
            with self.assertRaises(ValueError):
                L.load_ci_unreachable(path)

    def test_a_missing_registry_classifies_nothing_rather_than_everything(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(L.load_ci_unreachable(Path(tmp) / "absent.json"), {})

    def test_verification_age_makes_a_rotting_entry_visible(self):
        hosts = {"a.example": {"reason": "x", "verifiedAt": "2026-09-16"}}
        self.assertEqual(L.oldest_verification_age(hosts, "2026-09-16"), 0)
        self.assertEqual(L.oldest_verification_age(hosts, "2026-12-25"), 100)
        self.assertIsNone(L.oldest_verification_age({}))

    def test_the_shipped_registry_loads_and_every_host_is_accounted_for(self):
        hosts = L.load_ci_unreachable()
        self.assertTrue(hosts)
        for host, record in hosts.items():
            self.assertTrue(str(record.get("reason") or "").strip(), host)
            self.assertTrue(str(record.get("verifiedAt") or "").strip(), host)



if __name__ == "__main__":
    unittest.main()


MINIMAL_PDF = (
    b"%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n"
    b"2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n"
    b"3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\n"
    b"xref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000052 00000 n \n"
    b"0000000101 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n160\n%%EOF\n"
)


class GuidelinePdfSourceTests(unittest.TestCase):
    """A `type: pdf` guideline source is read directly, not through the page crawler.

    The crawler returned 0 characters for the SPRAVATO REMS overview on every run from
    2026-07-04 to 2026-09-01, so the source raised a P1 "removed" alarm monthly and never
    earned a baseline. These pin the contract of the direct path: non-PDF bytes are the
    dead-scraper case (""), a text-less PDF still yields a REAL examination (a byte
    signature that flips when the document is re-issued), and the dispatcher routes a pdf
    source to fetch_pdf rather than to Apify.
    """

    def test_non_pdf_bytes_are_the_dead_scraper_case(self):
        self.assertEqual(run_guideline_surv.pdf_text(b""), "")
        self.assertEqual(run_guideline_surv.pdf_text(b"<html>not a pdf</html>"), "")

    def test_textless_pdf_yields_a_byte_signature_not_silence(self):
        out = run_guideline_surv.pdf_text(MINIMAL_PDF)
        self.assertTrue(out.startswith("pdf-bytes sha256="), out)
        self.assertIn("size=%d" % len(MINIMAL_PDF), out)
        # a re-issued document is a different examination result
        self.assertNotEqual(out, run_guideline_surv.pdf_text(MINIMAL_PDF + b"\n%tweak\n"))

    def test_pdf_source_is_fetched_directly_not_via_apify(self):
        calls = []
        with mock.patch.object(run_guideline_surv, "fetch_pdf", lambda s: calls.append(("pdf", s["id"])) or "some text"), \
             mock.patch.object(run_guideline_surv, "fetch_apify", lambda s, t: calls.append(("apify", s["id"])) or "some text"), \
             mock.patch.object(run_guideline_surv.L, "load_registry", lambda: {"sources": [
                 {"id": "p", "job": "guideline-surveillance", "type": "pdf", "name": "P", "url": "https://x/p.pdf"},
                 {"id": "h", "job": "guideline-surveillance", "type": "html", "name": "H", "url": "https://x/h"},
             ]}), \
             mock.patch.dict("os.environ", {"APIFY_TOKEN": "t"}), \
             tempfile.TemporaryDirectory() as tmp:
            argv = ["run_guideline_surv.py", "--baseline-dir", str(Path(tmp) / "bl"),
                    "--out", str(Path(tmp) / "f.json"), "--checked-out", str(Path(tmp) / "c.json")]
            with mock.patch.object(sys, "argv", argv):
                run_guideline_surv.main()
            self.assertEqual(sorted(calls), [("apify", "h"), ("pdf", "p")])
            self.assertEqual(json.loads((Path(tmp) / "c.json").read_text()), ["h", "p"])


class GuidelineSpacingChurnTests(unittest.TestCase):
    """A PDF re-extraction that only moves whitespace is reported, not escalated (#927).

    Re-rendering the SPRAVATO REMS overview split and joined words ("S trategy" ->
    "Strategy", "1 -855" -> "1-855"); normalize_text cannot undo a space inside a word, so
    the hash moved and a P1 was filed against an unchanged document. Whitespace can still
    carry meaning ("now here" / "nowhere"), so the case is never silenced: on a PDF it
    becomes a capped P2 digest finding; on an HTML source nothing changes. Driven through
    evaluate() and L.escalate() with a real baseline file on disk.
    """

    SOURCE = {"id": "rems", "name": "REMS overview", "url": "https://example.org/rems.pdf",
              "type": "pdf", "severity_default": "P1"}
    OLD = "Risk Evaluation and Mitigation S trategy. Call 1 -855-382-6022 for questions."
    RESPACED = "Risk Evaluation and Mitigation Strategy.\nCall 1-855-382-6022 for questions."

    def _evaluate(self, new_text, source=None, old=None):
        source = source or self.SOURCE
        with tempfile.TemporaryDirectory() as tmp:
            norm = L.normalize_text(self.OLD if old is None else old)
            prev = {"hash": L.sha_full(norm), "chars": len(norm), "checked_at": "2026-09-19"}
            if source.get("modality") != "signal_only":
                prev["text"] = norm
            (Path(tmp) / f"{source['id']}.json").write_text(json.dumps(prev), encoding="utf-8")
            return run_guideline_surv.evaluate(source, new_text, tmp)

    def test_pdf_spacing_churn_is_a_capped_p2_with_its_diff_not_silence(self):
        finding, record = self._evaluate(self.RESPACED)
        self.assertIsNotNone(finding, "spacing churn must still be reported, never dropped")
        self.assertEqual((finding["severity"], finding["severity_cap"]), ("P2", "P2"))
        self.assertTrue(finding["evidence"]["spacing_only"])
        self.assertIn("diff_excerpt", finding["evidence"])
        self.assertIsNotNone(record)
        # An acute-path citation cannot escalate it back into an issue.
        finding["affects"] = [L.ACUTE_PREFIXES[0] + "x.md"]
        self.assertEqual(L.escalate(finding), "P2")

    def test_html_spacing_churn_keeps_the_registry_severity(self):
        source = dict(self.SOURCE, id="fda", type="html")
        finding, _ = self._evaluate("Treatment is nowhere.", source=source, old="Treatment is now here.")
        self.assertEqual(finding["severity"], "P1")
        self.assertNotIn("severity_cap", finding)

    def test_a_changed_word_in_a_pdf_still_files_at_registry_severity(self):
        finding, _ = self._evaluate(
            "Risk Evaluation and Mitigation Strategy. Call 1-855-382-6023 for questions.")
        self.assertEqual((finding["change_type"], finding["severity"]), ("modified", "P1"))
        self.assertNotIn("spacing_only", finding["evidence"])

    def test_a_signal_only_source_has_no_text_to_compare_and_keeps_its_severity(self):
        source = dict(self.SOURCE, id="dsm", modality="signal_only")
        finding, _ = self._evaluate(self.RESPACED, source=source)
        self.assertEqual(finding["severity"], "P1")
