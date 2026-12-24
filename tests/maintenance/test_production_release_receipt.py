import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


REPO_ROOT = Path(__file__).resolve().parents[2]
MAINTENANCE = REPO_ROOT / "13_Faculty_Resources" / "_automation" / "maintenance"
sys.path.insert(0, str(MAINTENANCE))

import production_release_receipt as receipt  # noqa: E402
from test_dialog_focus_report import fixture as dialog_fixture
import dialog_focus_report


SHA = "970d615056e880ead5722c69f1b12dad40714e33"
OTHER_SHA = "a" * 40
REPOSITORY = "jmoss333/psychiatry-clerkship"


class FacultyReleasePilotTests(unittest.TestCase):
    def test_pilot_distinguishes_exactly_signed_and_changed_release_source(self):
        def encode(document):
            return json.dumps(document).encode()

        paths = {"week1.md": "page.md", "reflection.html": "tool.html"}
        files = {
            "13_Faculty_Resources/_automation/site_build/shipped_pages.json": encode({
                "pages": [{"slug": slug, "source": path} for slug, path in paths.items()],
            }),
            "topic_meta.json": b"{}",
            "page.md": b"# Same page\n",
            "tool.html": b"<p>Current tool</p>",
        }
        from attestation_hash import digest
        page_hash = digest("week1.md", {"page.md": files["page.md"]}, None)
        tool_hash = digest("reflection.html", {"tool.html": b"<p>Earlier tool</p>"}, None)
        files["13_Faculty_Resources/reviewed.json"] = encode({
            "week1.md": {"status": "reviewed", "contentHash": page_hash},
            "reflection.html": {"status": "reviewed", "contentHash": tool_hash},
        })

        def git_show(command, **kwargs):
            self.assertEqual(command[:2], ["git", "show"])
            revision, path = command[2].split(":", 1)
            self.assertEqual(revision, SHA)
            return mock.Mock(stdout=files[path])

        with mock.patch.object(receipt.subprocess, "run", side_effect=git_show):
            pilot = receipt.faculty_release_pilot(SHA)
        self.assertEqual([item["state"] for item in pilot["items"]], ["exact_match", "different_bytes"])
        self.assertEqual(pilot["items"][0]["sourceDigest"], page_hash)
        self.assertNotEqual(pilot["items"][1]["sourceDigest"], tool_hash)

    def test_optional_pilot_is_bound_into_evidence_without_changing_release_verdict(self):
        core = {
            "releaseSha": SHA, "repository": REPOSITORY,
            **{key: {"status": "PASS"} for key in ("ci", "deployments", "servedRevision", "staticCanary")},
        }
        plain = receipt.build_receipt(core, {"status": "PASS"}, dialog_focus={"status": "PASS"}, trigger="test")
        core["facultyReleasePilot"] = {"state": "unavailable", "items": []}
        collected = receipt.build_receipt(core, {"status": "PASS"}, dialog_focus={"status": "PASS"}, trigger="test")
        self.assertEqual(plain["status"], collected["status"])
        self.assertNotEqual(plain["evidenceSha256"], collected["evidenceSha256"])


class EvidenceSelectionTests(unittest.TestCase):
    def test_ci_requires_a_completed_successful_push_on_main_for_the_exact_sha(self):
        payload = {
            "workflow_runs": [
                {
                    "id": 8,
                    "head_sha": OTHER_SHA,
                    "head_branch": "main",
                    "event": "push",
                    "status": "completed",
                    "conclusion": "success",
                    "run_number": 80,
                    "run_attempt": 1,
                    "html_url": "https://github.example/runs/8",
                },
                {
                    "id": 9,
                    "head_sha": SHA,
                    "head_branch": "main",
                    "event": "push",
                    "status": "in_progress",
                    "conclusion": None,
                    "run_number": 81,
                    "run_attempt": 1,
                    "html_url": "https://github.example/runs/9",
                },
            ]
        }
        waiting = receipt.select_ci_evidence(payload, SHA)
        self.assertEqual(waiting["status"], "UNKNOWN")
        self.assertEqual(waiting["runId"], 9)

        payload["workflow_runs"][1].update(status="completed", conclusion="success")
        passed = receipt.select_ci_evidence(payload, SHA)
        self.assertEqual(passed["status"], "PASS")
        self.assertEqual(passed["runId"], 9)
        self.assertEqual(passed["url"], "https://github.example/runs/9")

        payload["workflow_runs"][1]["conclusion"] = "failure"
        failed = receipt.select_ci_evidence(payload, SHA)
        self.assertEqual(failed["status"], "FAIL")
        self.assertEqual(failed["conclusion"], "failure")

    def test_deploy_requires_ready_production_record_for_exact_sha(self):
        site = {
            "name": "ms3",
            "siteId": "94717a39-679b-4c78-ae02-7b19e809592e",
            "baseUrl": "https://une-ms3-psychiatry.netlify.app",
        }
        deploys = [
            {
                "id": "wrong",
                "context": "production",
                "commit_ref": OTHER_SHA,
                "state": "ready",
                "created_at": "2026-09-23T20:00:00Z",
                "published_at": "2026-09-23T20:02:00Z",
                "deploy_ssl_url": "https://wrong.example",
            },
            {
                "id": "0123456789abcdef01234567",
                "context": "production",
                "commit_ref": SHA,
                "state": "ready",
                "created_at": "2026-09-23T19:50:00Z",
                "published_at": "2026-09-23T19:53:39Z",
                "deploy_ssl_url": "https://main--une-ms3-psychiatry.netlify.app",
            },
        ]
        evidence = receipt.select_deploy_evidence(site, deploys, SHA)
        self.assertEqual(evidence["status"], "PASS")
        self.assertEqual(evidence["deployId"], "0123456789abcdef01234567")
        self.assertEqual(evidence["commitRef"], SHA)
        self.assertEqual(
            evidence["permalinkUrl"],
            "https://0123456789abcdef01234567--une-ms3-psychiatry.netlify.app",
        )

        deploys[1]["state"] = "error"
        evidence = receipt.select_deploy_evidence(site, deploys, SHA)
        self.assertEqual(evidence["status"], "FAIL")

        deploys[1].update(state="ready", id="not-a-safe-deploy-id")
        evidence = receipt.select_deploy_evidence(site, deploys, SHA)
        self.assertEqual(evidence["status"], "UNKNOWN")
        self.assertIsNone(evidence["permalinkUrl"])

        evidence = receipt.select_deploy_evidence(site, deploys[:1], SHA)
        self.assertEqual(evidence["status"], "UNKNOWN")
        self.assertIsNone(evidence["deployId"])

    def test_served_revision_must_match_the_requested_release_not_only_the_other_site(self):
        parity = {
            "schemaVersion": 1,
            "status": "matched",
            "observations": [
                {
                    "checkedAt": "2026-09-23T20:01:16+00:00",
                    "status": "matched",
                    "sites": [
                        {"name": "ms3", "revision": OTHER_SHA},
                        {"name": "res", "revision": OTHER_SHA},
                    ],
                }
            ],
        }
        self.assertEqual(receipt.served_revision_evidence(parity, SHA)["status"], "FAIL")
        for site in parity["observations"][0]["sites"]:
            site["revision"] = SHA
        exact = receipt.served_revision_evidence(parity, SHA)
        self.assertEqual(exact["status"], "PASS")
        self.assertEqual(exact["sites"]["ms3"], SHA)
        self.assertEqual(exact["sites"]["res"], SHA)


class CollectionWindowTests(unittest.TestCase):
    def test_accepts_an_hour_for_serialized_main_ci_to_reach_the_exact_sha(self):
        config = receipt.production_canary._load_config(
            receipt.production_canary.DEFAULT_CONFIG_PATH
        )
        parity = {
            "schemaVersion": 1,
            "status": "matched",
            "observations": [
                {
                    "checkedAt": "2026-09-24T14:35:00+00:00",
                    "status": "matched",
                    "sites": [
                        {"name": "ms3", "revision": SHA},
                        {"name": "res", "revision": SHA},
                    ],
                }
            ],
        }
        with (
            mock.patch.object(
                receipt,
                "_fetch_ci",
                return_value={"status": "PASS", "runId": 100},
            ),
            mock.patch.object(
                receipt,
                "_fetch_deploy",
                side_effect=lambda token, site, release_sha: {
                    "name": site["name"],
                    "siteId": site["siteId"],
                    "baseUrl": site["baseUrl"],
                    "status": "PASS",
                    "deployId": "0123456789abcdef01234567" if site["name"] == "ms3" else "89abcdef0123456701234567",
                    "commitRef": release_sha,
                    "permalinkUrl": (
                        "https://0123456789abcdef01234567--une-ms3-psychiatry.netlify.app"
                        if site["name"] == "ms3"
                        else "https://89abcdef0123456701234567--mmc-psychiatry-residents-sanford.netlify.app"
                    ),
                },
            ),
            mock.patch.object(
                receipt.production_revision_parity,
                "check",
                return_value=parity,
            ) as parity_check,
            mock.patch.object(
                receipt.production_canary,
                "probe",
                return_value={"sites": []},
            ) as canary_probe,
        ):
            core = receipt.collect_core_evidence(
                release_sha=SHA,
                verifier_sha=OTHER_SHA,
                repository=REPOSITORY,
                config=config,
                github_token="github-token",
                netlify_token="netlify-token",
                wait_seconds=3600,
            )

        self.assertEqual(core["releaseSha"], SHA)
        self.assertEqual(core["verifierSha"], OTHER_SHA)
        self.assertEqual(core["servedRevision"]["status"], "PASS")
        immutable_urls = {
            "https://0123456789abcdef01234567--une-ms3-psychiatry.netlify.app",
            "https://89abcdef0123456701234567--mmc-psychiatry-residents-sanford.netlify.app",
        }
        self.assertEqual(
            {site["baseUrl"] for site in parity_check.call_args.args[0]["sites"]},
            immutable_urls,
        )
        self.assertEqual(
            {site["baseUrl"] for site in canary_probe.call_args.args[0]["sites"]},
            immutable_urls,
        )


class JourneyAndReceiptTests(unittest.TestCase):
    # Literal expectations: unrelated passing tests cannot stand in for these journeys.
    PATH_CARE = "production release journey binds the Path and Care interactions to the served revision"
    MED_DESKTOP = "production medication search verifies names, punctuation and safety priority on desktop"
    MED_PHONE = "production medication search verifies names, punctuation and safety priority on phone"

    @classmethod
    def _playwright_report(cls, ms3_status="expected", res_status="expected", include_res=True):
        specs = []
        for project, status in [("release-ms3", ms3_status), ("release-res", res_status)]:
            if project == "release-res" and not include_res:
                continue
            for title in (cls.PATH_CARE, cls.MED_DESKTOP, cls.MED_PHONE):
                specs.append({
                    "title": title,
                    "tests": [{
                        "projectName": project,
                        "expectedStatus": "passed",
                        "status": status,
                        "results": [{"status": "passed" if status == "expected" else "failed", "duration": 120}],
                    }],
                })
        return {"suites": [{"title": "production-release.spec.js", "specs": specs}], "errors": []}

    def test_journeys_require_navigation_and_both_medication_viewports_for_each_site(self):
        passed = receipt.summarize_playwright(self._playwright_report())
        self.assertEqual(passed["status"], "PASS")
        self.assertEqual(passed["passed"], 6)
        self.assertEqual(passed["projects"], ["release-ms3", "release-res"])

        missing = receipt.summarize_playwright(self._playwright_report(include_res=False))
        self.assertEqual(missing["status"], "UNKNOWN")
        self.assertEqual(missing["missingProjects"], ["release-res"])

        failed = receipt.summarize_playwright(self._playwright_report(res_status="unexpected"))
        self.assertEqual(failed["status"], "FAIL")
        self.assertEqual(failed["failed"], 3)

    def test_old_navigation_only_report_does_not_claim_medication_coverage(self):
        report = self._playwright_report()
        report["suites"][0]["specs"] = [s for s in report["suites"][0]["specs"] if s["title"] == self.PATH_CARE]
        result = receipt.summarize_playwright(report)
        self.assertEqual(result["status"], "UNKNOWN")
        self.assertEqual(len(result["missingJourneys"]), 4)
        self.assertIn({"project": "release-res", "title": self.MED_PHONE}, result["missingJourneys"])

    def test_one_omitted_medication_journey_cannot_be_replaced_by_an_unrelated_or_duplicate_pass(self):
        for replacement in ("an unrelated passing test", self.MED_DESKTOP):
            with self.subTest(replacement=replacement):
                report = self._playwright_report()
                report["suites"][0]["specs"][-1]["title"] = replacement
                result = receipt.summarize_playwright(report)
                self.assertEqual(result["status"], "UNKNOWN")
                self.assertEqual(result["missingJourneys"], [{"project": "release-res", "title": self.MED_PHONE}])

    def test_failed_flaky_skipped_and_expected_failure_medication_results_are_not_passes(self):
        for outcome, final_status, expected in [
            ("unexpected", "failed", "FAIL"), ("flaky", "passed", "FAIL"),
            ("skipped", "skipped", "UNKNOWN"), ("expected", "failed", "FAIL"),
        ]:
            with self.subTest(outcome=outcome, final_status=final_status):
                report = self._playwright_report()
                row = report["suites"][0]["specs"][-1]["tests"][0]
                row.update(status=outcome, results=[{"status": final_status, "duration": 120}])
                self.assertEqual(receipt.summarize_playwright(report)["status"], expected)

    def test_runner_errors_prevent_green_even_when_all_listed_tests_pass(self):
        report = self._playwright_report()
        report["errors"] = [{"message": "browser runner interrupted"}]
        self.assertEqual(receipt.summarize_playwright(report)["status"], "FAIL")

    def test_receipt_uses_fail_before_unknown_and_binds_every_group_to_the_sha(self):
        core = {
            "schemaVersion": 1,
            "releaseSha": SHA,
            "repository": REPOSITORY,
            "collectedAt": "2026-09-23T20:04:00+00:00",
            "ci": {"status": "PASS", "runId": 100, "url": "https://github.example/runs/100"},
            "deployments": {
                "status": "PASS",
                "sites": [
                    {"name": "ms3", "status": "PASS", "siteId": "site-ms3", "deployId": "deploy-ms3", "commitRef": SHA},
                    {"name": "res", "status": "PASS", "siteId": "site-res", "deployId": "deploy-res", "commitRef": SHA},
                ],
            },
            "servedRevision": {"status": "PASS", "sites": {"ms3": SHA, "res": SHA}},
            "staticCanary": {"status": "UNKNOWN", "error": "transport unavailable"},
        }
        journeys = receipt.summarize_playwright(self._playwright_report())
        combined = receipt.build_receipt(
            core,
            journeys,
            trigger="workflow_dispatch",
            generated_at="2026-09-23T20:05:00+00:00",
        )
        self.assertEqual(combined["status"], "UNKNOWN")
        self.assertEqual(combined["verifierSha"], SHA)
        self.assertRegex(combined["evidenceSha256"], r"^[0-9a-f]{64}$")
        self.assertEqual(combined["releaseSha"], SHA)

        core["servedRevision"]["status"] = "FAIL"
        combined = receipt.build_receipt(
            core,
            journeys,
            trigger="push",
            generated_at="2026-09-23T20:05:00+00:00",
        )
        self.assertEqual(combined["status"], "FAIL")

    def test_dialog_failures_and_missing_evidence_prevent_a_green_receipt(self):
        core, report, proof = dialog_fixture(SHA)
        core.update(repository=REPOSITORY, ci={"status": "PASS"}, servedRevision={"status": "PASS"}, staticCanary={"status": "PASS"})
        core["deployments"]["status"] = "PASS"
        journeys = receipt.summarize_playwright(self._playwright_report())
        missing = receipt.build_receipt(core, journeys, trigger="workflow_dispatch")
        self.assertEqual(missing["status"], "UNKNOWN")
        report["suites"][0]["specs"][0]["tests"][0]["results"][0]["status"] = "failed"
        failed = receipt.build_receipt(core, journeys, trigger="workflow_dispatch",
                                       dialog_focus=dialog_focus_report.summarize(core, report, proof))
        self.assertEqual(failed["status"], "FAIL")
        self.assertNotEqual(missing["evidenceSha256"], failed["evidenceSha256"])

    def test_markdown_names_ids_links_and_the_evidence_boundary(self):
        core = {
            "schemaVersion": 1,
            "releaseSha": SHA,
            "repository": REPOSITORY,
            "collectedAt": "2026-09-23T20:04:00+00:00",
            "ci": {"status": "PASS", "runId": 100, "url": "https://github.example/runs/100"},
            "deployments": {
                "status": "PASS",
                "sites": [
                    {"name": "ms3", "status": "PASS", "siteId": "site-ms3", "deployId": "deploy-ms3", "commitRef": SHA, "permalinkUrl": "https://deploy-ms3.example"},
                    {"name": "res", "status": "PASS", "siteId": "site-res", "deployId": "deploy-res", "commitRef": SHA, "url": "https://res.example"},
                ],
            },
            "servedRevision": {"status": "PASS", "sites": {"ms3": SHA, "res": SHA}},
            "staticCanary": {"status": "PASS", "sites": [{"name": "ms3", "mediaChecked": 50}, {"name": "res", "mediaChecked": 50}]},
        }
        combined = receipt.build_receipt(
            core,
            receipt.summarize_playwright(self._playwright_report()),
            trigger="push",
            dialog_focus=dialog_focus_report.summarize(*dialog_fixture(SHA)),
            generated_at="2026-09-23T20:05:00+00:00",
        )
        markdown = receipt.render_markdown(combined)
        self.assertIn("Production release verification: PASS", markdown)
        self.assertIn(SHA, markdown)
        self.assertIn("deploy-ms3", markdown)
        self.assertIn("https://deploy-ms3.example", markdown)
        self.assertIn("deploy-res", markdown)
        self.assertIn("https://github.example/runs/100", markdown)
        self.assertIn("does not establish faculty approval", markdown)
        self.assertIn("native VoiceOver", markdown)
        self.assertIn(self.MED_DESKTOP, markdown)
        self.assertIn(self.MED_PHONE, markdown)
        self.assertIn("release-ms3", markdown)
        self.assertIn("release-res", markdown)


class PullRequestAttachmentTests(unittest.TestCase):
    def test_comment_is_created_once_then_updated_by_marker(self):
        calls = []
        comments = []

        def request_json(method, path, payload=None):
            calls.append((method, path, payload))
            if path.endswith(f"/commits/{SHA}/pulls?per_page=100"):
                return [
                    {
                        "number": 743,
                        "html_url": "https://github.example/pull/743",
                        "merged_at": "2026-09-23T19:50:00Z",
                        "merge_commit_sha": SHA,
                        "base": {"ref": "main"},
                    }
                ]
            if path.endswith("/issues/743/comments?per_page=100&page=1"):
                return list(comments)
            if method == "POST" and path.endswith("/issues/743/comments"):
                comments.append({"id": 55, "body": payload["body"]})
                return comments[-1]
            if method == "PATCH" and path.endswith("/issues/comments/55"):
                comments[0]["body"] = payload["body"]
                return comments[0]
            raise AssertionError((method, path, payload))

        minimal = {
            "schemaVersion": 1,
            "status": "PASS",
            "releaseSha": SHA,
            "generatedAt": "2026-09-23T20:05:00+00:00",
            "repository": REPOSITORY,
        }
        created = receipt.attach_receipt_comment(
            minimal,
            artifact_url="https://github.example/artifacts/1",
            run_url="https://github.example/actions/runs/1",
            request_json=request_json,
        )
        self.assertEqual(created["status"], "created")
        self.assertIn(receipt.COMMENT_MARKER_PREFIX + SHA, comments[0]["body"])
        self.assertIn("https://github.example/artifacts/1", comments[0]["body"])

        updated = receipt.attach_receipt_comment(
            {**minimal, "status": "FAIL"},
            artifact_url="https://github.example/artifacts/2",
            run_url="https://github.example/actions/runs/2",
            request_json=request_json,
        )
        self.assertEqual(updated["status"], "updated")
        self.assertEqual(len(comments), 1)
        self.assertIn("FAIL", comments[0]["body"])
        self.assertIn("https://github.example/artifacts/2", comments[0]["body"])

    def test_no_exact_merged_pr_is_non_applicable_not_a_false_attachment(self):
        def request_json(method, path, payload=None):
            del method, payload
            if path.endswith(f"/commits/{SHA}/pulls?per_page=100"):
                return [{
                    "number": 700,
                    "merged_at": None,
                    "merge_commit_sha": SHA,
                    "base": {"ref": "main"},
                }]
            raise AssertionError(path)

        result = receipt.attach_receipt_comment(
            {
                "schemaVersion": 1,
                "status": "PASS",
                "releaseSha": SHA,
                "generatedAt": "2026-09-23T20:05:00+00:00",
                "repository": REPOSITORY,
            },
            artifact_url="https://github.example/artifacts/1",
            run_url="https://github.example/actions/runs/1",
            request_json=request_json,
        )
        self.assertEqual(result["status"], "not_applicable")

    def test_existing_marker_on_a_later_comment_page_is_updated_without_duplicate(self):
        calls = []

        def request_json(method, path, payload=None):
            calls.append((method, path, payload))
            if path.endswith(f"/commits/{SHA}/pulls?per_page=100"):
                return [{
                    "number": 743,
                    "html_url": "https://github.example/pull/743",
                    "merged_at": "2026-09-23T19:50:00Z",
                    "merge_commit_sha": SHA,
                    "base": {"ref": "main"},
                }]
            if path.endswith("/issues/743/comments?per_page=100&page=1"):
                return [{"id": number, "body": f"ordinary comment {number}"} for number in range(1, 101)]
            if path.endswith("/issues/743/comments?per_page=100&page=2"):
                return [{"id": 101, "body": receipt.COMMENT_MARKER_PREFIX + SHA + " -->\nold"}]
            if method == "PATCH" and path.endswith("/issues/comments/101"):
                return {"id": 101, "body": payload["body"]}
            raise AssertionError((method, path, payload))

        result = receipt.attach_receipt_comment(
            {
                "schemaVersion": 1,
                "status": "PASS",
                "releaseSha": SHA,
                "generatedAt": "2026-09-23T20:05:00+00:00",
                "repository": REPOSITORY,
            },
            artifact_url="https://github.example/artifacts/2",
            run_url="https://github.example/actions/runs/2",
            request_json=request_json,
        )
        self.assertEqual(result["status"], "updated")
        self.assertEqual(
            [call[1] for call in calls if call[0] == "POST"],
            [],
            "finding the marker on page two must not create a duplicate comment",
        )


class CliArtifactTests(unittest.TestCase):
    def test_finalize_writes_json_markdown_and_exact_json_digest(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            core_path = root / "core.json"
            journey_path = root / "journeys.json"
            json_path = root / "receipt.json"
            markdown_path = root / "receipt.md"
            digest_path = root / "receipt.json.sha256"
            core_path.write_text(json.dumps({
                "schemaVersion": 1,
                "releaseSha": SHA,
                "repository": REPOSITORY,
                "collectedAt": "2026-09-23T20:04:00+00:00",
                "ci": {"status": "PASS", "runId": 100},
                "deployments": {"status": "PASS", **dialog_fixture(SHA)[0]["deployments"]},
                "servedRevision": {"status": "PASS", "sites": {"ms3": SHA, "res": SHA}},
                "staticCanary": {"status": "PASS", "sites": []},
            }), encoding="utf-8")
            journey_path.write_text(json.dumps(JourneyAndReceiptTests._playwright_report()), encoding="utf-8")

            _, dialog_report, dialog_targets = dialog_fixture(SHA)
            dialog_path, target_path = root / "dialogs.json", root / "targets.json"
            dialog_path.write_text(json.dumps(dialog_report))
            target_path.write_text(json.dumps(dialog_targets))
            exit_code = receipt.main([
                "finalize",
                "--dialogs", str(dialog_path), "--dialog-targets", str(target_path),
                "--core", str(core_path),
                "--journeys", str(journey_path),
                "--trigger", "workflow_dispatch",
                "--json-out", str(json_path),
                "--markdown-out", str(markdown_path),
                "--digest-out", str(digest_path),
                "--generated-at", "2026-09-23T20:05:00+00:00",
            ])
            self.assertEqual(exit_code, 0)
            written = json.loads(json_path.read_text(encoding="utf-8"))
            self.assertEqual(written["status"], "PASS")
            # Old reports without query attachments must not claim stable rankings.
            self.assertEqual(written["evidence"]["dialogFocus"]["passed"], 140)
            self.assertIn("Dialog-focus regression results", markdown_path.read_text())
            self.assertIn("medicationSearchRanking", written)
            self.assertEqual(written["medicationSearchRanking"]["status"], "CURRENT_UNAVAILABLE")
            self.assertIn("Medication-search ranking changes", markdown_path.read_text(encoding="utf-8"))
            expected_digest = receipt.sha256(json_path.read_bytes()).hexdigest()
            self.assertEqual(digest_path.read_text(encoding="utf-8").split()[0], expected_digest)
            self.assertIn("Production release verification: PASS", markdown_path.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
