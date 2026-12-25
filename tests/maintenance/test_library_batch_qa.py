"""Unit tests for bin/library_qa/library_batch_qa.py.

No network and no SDK: every test runs on the standard library. The paid commands are checked
only for the one property that matters offline, that `submit` refuses before contacting the API
when the worst case is above the ceiling.
"""

import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location(
    "library_batch_qa", ROOT / "bin/library_qa/library_batch_qa.py")
qa = importlib.util.module_from_spec(SPEC)
sys.modules["library_batch_qa"] = qa
SPEC.loader.exec_module(qa)

PAGE_TEXT = (
    "# Lithium\n\nCheck a lithium level five to seven days after a dose change. "
    "The usual maintenance range is 0.6 to 1.0 mEq/L in most adults. "
    "Toxicity can present with coarse tremor, ataxia and confusion.\n"
)
OTHER_TEXT = "# Mood\n\nRecheck lithium levels two weeks after any dose change in every patient.\n"


def _page(slug, text, sites=("ms3", "res")):
    return {"slug": slug, "source": f"03_Core_Topics/{slug}", "title": slug, "kind": "page",
            "sites": list(sites), "text": text, "sha": "x",
            "read": {"fk_grade": 10.0, "words_per_sentence": 12.0, "words": 120, "sentences": 10}}


def _result(cid, payload, stop="end_turn", rtype="succeeded"):
    if rtype != "succeeded":
        return {"custom_id": cid, "result": {"type": rtype}}
    return {"custom_id": cid, "result": {"type": "succeeded", "message": {
        "stop_reason": stop,
        "usage": {"input_tokens": 1000, "output_tokens": 2000,
                  "cache_read_input_tokens": 5000, "cache_creation_input_tokens": 0},
        "content": [{"type": "thinking", "thinking": ""},
                    {"type": "text", "text": json.dumps(payload)}]}}}


def _question(quote, correct="B", trap_missing=False):
    opts = []
    for k in "ABCD":
        opts.append({"key": k, "text": f"option {k}", "correct": k == correct,
                     "trap": "" if (k == correct or trap_missing) else f"trap {k}"})
    return {"stem": "A 40-year-old man on lithium ... What is the best next step?",
            "options": opts, "why": "because", "pearl": "pearl", "source_quote": quote,
            "difficulty": "2"}


class RealRepo(unittest.TestCase):
    def test_reads_the_one_shipped_list_without_duplicates(self):
        pages = qa.load_pages()
        self.assertGreaterEqual(sum(p["kind"] == "page" for p in pages), 100)
        sources = [p["source"] for p in pages]
        self.assertEqual(len(sources), len(set(sources)))
        self.assertTrue(all((ROOT / s).is_file() for s in sources))

    def test_requests_use_only_batch_safe_parameters(self):
        pages = qa.load_pages()[:3]
        for p in pages:
            p["read"] = qa.readability(p["text"])
        reqs = qa.build_page_requests(pages, qa.load_evidence())
        self.assertEqual(len({r["custom_id"] for r in reqs}), 3)
        for r in reqs:
            params = r["params"]
            self.assertEqual(params["model"], "claude-opus-5-5")
            for banned in ("stream", "fallbacks", "speed", "tool_choice", "temperature"):
                self.assertNotIn(banned, params)
            self.assertEqual(params["thinking"], {"type": "adaptive"})
            self.assertLessEqual(len(r["custom_id"]), 64)
        # the house standard rides in the cached system prompt, not in each message
        self.assertIn("QUESTION_BANK_STANDARD", reqs[0]["params"]["system"][0]["text"])
        self.assertNotIn("{{QUESTION_BANK_STANDARD}}", reqs[0]["params"]["system"][0]["text"])

    def test_worst_case_bounds_every_token_the_run_can_spend(self):
        pages = [_page("a.md", PAGE_TEXT), _page("b.md", OTHER_TEXT)]
        reqs = qa.build_page_requests(pages, {"doi": {}, "pmid": {}})
        est = qa.estimate(reqs)
        floor = (2 * qa.PAGE_MAX_TOKENS + qa.CROSS_MAX_TOKENS) * qa.PRICE["output"] / 1e6
        self.assertGreaterEqual(est["worst_case_usd"], round(floor, 2))
        self.assertLess(est["expected_usd"], est["worst_case_usd"])


class Pieces(unittest.TestCase):
    def test_quote_must_appear_verbatim_modulo_whitespace_and_markup(self):
        self.assertTrue(qa.quote_found("usual maintenance range is 0.6 to 1.0 mEq/L", PAGE_TEXT))
        self.assertTrue(qa.quote_found("Check a  lithium\nlevel five", PAGE_TEXT))
        self.assertFalse(qa.quote_found("usual maintenance range is 0.8 to 1.2 mEq/L", PAGE_TEXT))
        self.assertFalse(qa.quote_found("lithium", PAGE_TEXT))  # too short to mean anything

    def test_question_shape(self):
        self.assertEqual(qa.check_question(_question("x")), [])
        self.assertIn("a wrong option has no trap", qa.check_question(_question("x", trap_missing=True)))
        q = _question("x")
        q["options"][0]["correct"] = True
        self.assertIn("not exactly one correct option", qa.check_question(q))

    def test_readability_skips_short_pages_and_reference_lists(self):
        self.assertIsNone(qa.readability("Too short.")["fk_grade"])
        body = "The patient slept well. " * 60
        with_refs = body + "\n## References\n1. " + "Extraordinarily polysyllabic bibliography. " * 80
        self.assertEqual(qa.readability(body)["fk_grade"], qa.readability(with_refs)["fk_grade"])

    def test_list_items_without_full_stops_are_separate_sentences(self):
        listy = "\n".join(f"- Trial {i} compared two drugs in adults" for i in range(40))
        r = qa.readability(listy)
        self.assertEqual(r["sentences"], 40)
        self.assertLess(r["fk_grade"], 20)

    def test_identifiers_link_pages_to_stored_spans(self):
        dois, pmids = qa.page_identifiers("see doi:10.1002/wps.20533. PMID: 29792475")
        self.assertIn("10.1002/wps.20533", dois)
        self.assertEqual(pmids, {"29792475"})
        spans = qa.spans_for(_page("a.md", "PMID: 29792475"), qa.load_evidence())
        self.assertTrue(any(s["sourceId"] == "fluckiger-2018" for s in spans))


class Outputs(unittest.TestCase):
    def test_build_outputs_keeps_only_verifiable_material(self):
        a, b = _page("lithium.md", PAGE_TEXT), _page("mood.md", OTHER_TEXT, sites=("res",))
        good_q = _question("Check a lithium level five to seven days after a dose change.")
        page_raw = {
            qa.custom_id(a): _result(qa.custom_id(a), {
                "page_summary": "s",
                "findings": [
                    {"severity": "high", "type": "possibly_outdated_or_unsafe",
                     "quote": "The usual maintenance range is 0.6 to 1.0 mEq/L",
                     "detail": "d", "suggested_fix": "f"},
                    {"severity": "high", "type": "unsupported_claim",
                     "quote": "a sentence the page never says at all", "detail": "d",
                     "suggested_fix": "f"}],
                "key_claims": [{"topic": "lithium level timing", "claim": "5-7 days",
                                "quote": "Check a lithium level five to seven days"}],
                "questions": [good_q, _question("not on the page anywhere at all"),
                              _question("Toxicity can present with coarse tremor", trap_missing=True)],
                "notes_for_reviewer": ""}),
            qa.custom_id(b): _result(qa.custom_id(b), {}, rtype="errored"),
        }
        cross_raw = {"cross_pages": _result("cross_pages", {"contradictions": [
            {"severity": "medium", "topic": "lithium level timing",
             "page_a": "lithium.md", "quote_a": "five to seven days after a dose change",
             "page_b": "mood.md", "quote_b": "two weeks after any dose change",
             "explanation": "5-7 days vs 2 weeks", "likely_current": "5-7 days; confirm"},
            {"severity": "high", "topic": "made up", "page_a": "lithium.md",
             "quote_a": "five to seven days after a dose change", "page_b": "mood.md",
             "quote_b": "a quote mood.md does not contain", "explanation": "x",
             "likely_current": "x"}]})}
        with tempfile.TemporaryDirectory() as d:
            out = Path(d)
            totals = qa.build_outputs([a, b], page_raw, cross_raw, out, {"run_id": "t", "commit": "abc1234"})
            self.assertEqual(totals["findings"], 1)
            self.assertEqual(totals["questions"], 1)
            self.assertEqual(totals["contradictions"], 1)
            self.assertEqual(totals["dropped_unverifiable"],
                             {"finding_quotes": 1, "claim_quotes": 0, "questions": 2,
                              "contradiction_quotes": 1})
            self.assertEqual(totals["failures"], [{"slug": "mood.md", "reason": "errored"}])
            items = json.loads((out / "questions_draft.json").read_text())["items"]
            self.assertEqual(items[0]["status"], "ai-draft-pending-faculty-review")
            self.assertNotIn("id", items[0])  # never a question_bank.json id
            self.assertEqual(sum(o["c"] for o in items[0]["options"]), 1)
            rows = json.loads((out / "crq_rows.json").read_text())
            self.assertEqual(sorted(r["kind"] for r in rows),
                             ["cross-page-contradiction", "page-findings", "question-drafts"])
            for name in ("review_sheet.csv", "contradictions.csv", "readability.csv",
                         "summary.md", "cost.json"):
                self.assertTrue((out / name).is_file(), name)
            self.assertGreater(json.loads((out / "cost.json").read_text())["usd"], 0)

    def test_refusal_and_truncation_are_failures_not_findings(self):
        self.assertEqual(qa.parse_message_json({"stop_reason": "refusal", "content": []}),
                         (None, "refusal"))
        self.assertEqual(qa.parse_message_json({"stop_reason": "max_tokens", "content": []}),
                         (None, "max_tokens"))


class Ceiling(unittest.TestCase):
    def test_submit_refuses_before_any_network_call(self):
        with tempfile.TemporaryDirectory() as d, \
                mock.patch.object(qa, "_client", side_effect=AssertionError("network")):
            rc = qa.main(["submit", "--out", d, "--max-usd", "0.01", "--limit", "2"])
            self.assertEqual(rc, 2)
            self.assertFalse((Path(d) / "state.json").exists())

    def test_paid_commands_stop_without_a_key(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.dict("os.environ", {}, clear=True):
            with self.assertRaises(SystemExit):
                qa.main(["submit", "--out", d, "--limit", "1"])


if __name__ == "__main__":
    unittest.main()
