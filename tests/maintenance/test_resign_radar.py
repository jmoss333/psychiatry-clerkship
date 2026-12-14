"""Pins the re-sign radar: every faculty-attested item whose signed content a git range changes.

The radar is bin/signoff_impact.py's own classifier, widened to the question bank, to rows that
were already awaiting a signature, and to a `change_type` per item; bin/resign_radar.py is its
command line. Each fixture case builds a throwaway repository (test_signoff_impact.Repo), so
every class is exercised through real git objects and attestation_hash.py's own digests. The
last class replays two real changes from this repository's history, #1314 and #1317, whose
re-sign lists were worked out by hand when they were reviewed.
"""

import importlib.util
import io
import json
import re
import subprocess
import sys
import unittest
from contextlib import redirect_stderr
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def _load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fixtures = _load("_signoff_impact_fixtures", HERE / "test_signoff_impact.py")
impact_mod = fixtures.impact_mod
radar_cli = _load("resign_radar", ROOT / "bin" / "resign_radar.py")
sys.path.insert(0, str(ROOT / "13_Faculty_Resources" / "_automation"))
from attestation_hash import digest  # noqa: E402

CONSOLE = "https://clerkship-faculty-attest.netlify.app/"
TOOL = "tools/tool.html"
TOOL_HTML = (
    "<!doctype html>\n<html><head><style>\n.card { color: #222; }\n</style></head>\n"
    "<body>\n  <!-- crisis-block -->\n  <div class=\"card\">\n    <p>Offer oral medication first.</p>\n"
    "  </div>\n  <script>\n    const tip = 'Ask about sleep.';\n  </script>\n</body></html>\n"
)
CASES = "tools/cases.json"
CASES_JSON = '{"cases": [{"id": "c1", "prompt": "Ask about sleep."}]}\n'
QBANK = "question_bank.json"


def question(qid, status="attested", stem="Which first?", **extra):
    return {"id": qid, "status": status, "type": "mcq", "stem": stem,
            "options": ["A", "B"], "why": "Because.", **extra}


class Repo(fixtures.Repo):
    """test_signoff_impact.Repo plus a signed tool (with a JSON extra source) and a question bank."""

    def __init__(self, test, questions=None):
        super().__init__(test)
        self.write(TOOL, TOOL_HTML)
        self.write(CASES, CASES_JSON)
        self.shipped["pages"].append({"slug": "tool.html", "source": TOOL, "kind": "tool",
                                      "extraSources": [CASES]})
        self.shipped["pages"][0]["kind"] = "page"
        self.shipped["pages"][1]["kind"] = "page"
        self.ledger["tool.html"] = {
            "status": "reviewed", "by": "Joshua Moss, MD", "at": "2026-10-02",
            "contentHash": digest("tool.html", {TOOL: TOOL_HTML.encode(), CASES: CASES_JSON.encode()},
                                  None)}
        self.bank = {"version": 1, "items": questions if questions is not None else [
            question("qb_a"), question("qb_b"), question("qb_draft", status="draft")]}
        self.save_registries()
        self.base = self.commit("tool and bank")

    def save_registries(self):
        super().save_registries()
        if hasattr(self, "bank"):
            self.write(QBANK, json.dumps(self.bank, indent=2))

    def radar(self, head):
        return impact_mod.impact(self.base, head, self.root)


def by_id(result):
    return {item["item_id"]: item for item in result["items"]}


class PageAndToolClassTests(unittest.TestCase):
    def test_an_edited_signed_page_is_text_changed_and_carries_its_console_link(self):
        repo = Repo(self)
        repo.write(fixtures.PAGE, fixtures.PAGE_TEXT.replace("oral medication", "a quiet room"))
        item = by_id(repo.radar(repo.commit("edit")))["page:page.md"]
        self.assertEqual(item["kind"], "page")
        self.assertEqual(item["change_type"], "text_changed")
        self.assertEqual(item["state_before"], "signed")
        self.assertEqual(item["fields_or_sources"], [fixtures.PAGE])
        self.assertEqual(item["signedAt"], "2026-09-26")
        self.assertEqual(item["console_url"], CONSOLE + "?item=page%3Apage.md")

    def test_a_topic_meta_edit_names_the_field_it_changed(self):
        repo = Repo(self)
        repo.meta["page.md"]["tldr"] = "two"
        repo.save_registries()
        item = by_id(repo.radar(repo.commit("record")))["page:page.md"]
        self.assertEqual((item["change_type"], item["fields_or_sources"]), ("text_changed", ["topic_meta:tldr"]))

    def test_converting_a_tools_line_endings_is_cosmetic(self):
        repo = Repo(self)
        repo.write(TOOL, TOOL_HTML.replace("\n", "\r\n"))
        item = by_id(repo.radar(repo.commit("crlf")))["tool:tool.html"]
        self.assertEqual((item["change_type"], item["detail"]), ("cosmetic", ["line endings"]))
        self.assertEqual(item["console_url"], CONSOLE + "?item=tool%3Atool.html")

    def test_reindenting_a_tool_is_text(self):
        # Five security reviews (2026-11-30) each found a way to make an HTML whitespace rule
        # disagree with a browser; none of the last 150 merges was a reindent. So it is text.
        repo = Repo(self)
        repo.write(TOOL, TOOL_HTML.replace("\n  <div", "\n<div").replace("\n    <p>", "\n\t\t<p>"))
        self.assertEqual(by_id(repo.radar(repo.commit("reindent")))["tool:tool.html"]["change_type"],
                         "text_changed")

    def test_reformatting_a_style_block_is_text(self):
        # Whitespace counts as cosmetic only in text between tags; CSS can hold strings
        # (`content: "a  b"`) whose spacing renders.
        repo = Repo(self)
        repo.write(TOOL, TOOL_HTML.replace(".card { color: #222; }", ".card {\n    color: #222;\n  }"))
        self.assertEqual(by_id(repo.radar(repo.commit("reformat css")))["tool:tool.html"]["change_type"],
                         "text_changed")

    def test_every_css_or_class_edit_is_text_even_a_colour(self):
        # Three security reviews (2026-11-30) each found a way past a CSS allowlist, and none of
        # the last 150 merges reopened a signature with a restyle. So no CSS edit is cosmetic.
        for edit in (("color: #222", "color: #333"),
                     ("color: #222", "color: #222; padding: 4px"),
                     ("<p>", '<p style="font-weight: 600">'),
                     ("color: #222", "display: none"),
                     ("color: #222", "visibility:hidden"),
                     ("color: #222", "content: 'Call 911'"),
                     ("color: #222", "color: transparent"),
                     ("color: #222", "color: rgba(0, 0, 0, 0)"),
                     ("color: #222", "color: var(--muted)"),
                     ("color: #222", "margin-left: -9999px"),
                     ("color: #222", "background: url(cover.png)"),
                     ("color: #222", "position: absolute"),
                     ("<style>\n", "<style>\n@import url(hide.css);\n"),
                     (".card { color: #222; }", ".card { display: none; }\n.card { display: block; }"),
                     ('class="card"', 'class="card card--wide"'),
                     ('class="card"', 'class="card hidden"'),
                     ('class="card"', 'class="card" style="display:none"')):
            with self.subTest(edit=edit):
                repo = Repo(self)
                repo.write(TOOL, TOOL_HTML.replace(*edit))
                item = by_id(repo.radar(repo.commit("hide")))["tool:tool.html"]
                self.assertEqual(item["change_type"], "text_changed")

    def test_a_comment_edit_is_text_because_the_build_reads_comment_markers(self):
        repo = Repo(self)
        repo.write(TOOL, TOOL_HTML.replace("  <!-- crisis-block -->\n", ""))
        self.assertEqual(by_id(repo.radar(repo.commit("drop marker")))["tool:tool.html"]["change_type"],
                         "text_changed")

    def test_any_change_inside_a_script_is_text(self):
        repo = Repo(self)
        repo.write(TOOL, TOOL_HTML.replace("const tip = 'Ask about sleep.';", "const tip  = 'Ask about sleep.';"))
        self.assertEqual(by_id(repo.radar(repo.commit("script")))["tool:tool.html"]["change_type"],
                         "text_changed")

    def test_a_json_source_reformat_is_cosmetic_and_a_value_edit_is_text(self):
        repo = Repo(self)
        repo.write(CASES, json.dumps(json.loads(CASES_JSON), indent=4, sort_keys=True))
        item = by_id(repo.radar(repo.commit("reformat")))["tool:tool.html"]
        self.assertEqual((item["change_type"], item["detail"]), ("cosmetic", ["json formatting"]))
        repo.write(CASES, CASES_JSON.replace("sleep", "appetite"))
        item = by_id(repo.radar(repo.commit("value")))["tool:tool.html"]
        self.assertEqual((item["change_type"], item["fields_or_sources"]), ("text_changed", [CASES]))

    def test_markdown_is_cosmetic_only_for_line_endings(self):
        repo = Repo(self)

        def sign(text):
            repo.write(fixtures.PAGE, text)
            repo.ledger["page.md"] = {"status": "reviewed", "by": "Joshua Moss, MD", "at": "2026-09-26",
                                      "contentHash": digest("page.md", {fixtures.PAGE: text.encode()},
                                                            repo.meta["page.md"])}
            repo.save_registries()
            repo.base = repo.commit("signed without a clinical hash")

        sign(fixtures.PAGE_TEXT.replace("\n", "\r\n"))
        repo.write(fixtures.PAGE, fixtures.PAGE_TEXT)
        item = by_id(repo.radar(repo.commit("crlf to lf")))["page:page.md"]
        self.assertEqual((item["change_type"], item["detail"]), ("cosmetic", ["line endings"]))
        sign(fixtures.PAGE_TEXT)
        repo.write(fixtures.PAGE, fixtures.PAGE_TEXT.replace("first.", "first.  "))
        self.assertEqual(by_id(repo.radar(repo.commit("hard break")))["page:page.md"]["change_type"],
                         "text_changed", "two trailing spaces are a Markdown line break")

    def test_a_citation_only_change_is_citations_only(self):
        repo = Repo(self)
        repo.write(fixtures.PAGE, fixtures.PAGE_TEXT.replace("10.1000/one", "10.1000/two"))
        self.assertEqual(by_id(repo.radar(repo.commit("doi")))["page:page.md"]["change_type"], "citations_only")

    def test_demoted_and_removed(self):
        repo = Repo(self)
        repo.ledger["page.md"] = {"status": "pending", "by": "Pending faculty review", "at": "2026-09-28"}
        repo.save_registries()
        self.assertEqual(by_id(repo.radar(repo.commit("demote")))["page:page.md"]["change_type"], "demoted")
        repo2 = Repo(self)
        repo2.shipped["pages"] = [p for p in repo2.shipped["pages"] if p["slug"] != "page.md"]
        repo2.save_registries()
        item = by_id(repo2.radar(repo2.commit("unship")))["page:page.md"]
        self.assertEqual(item["change_type"], "removed")
        self.assertIsNone(item["console_url"], "the console does not list a page no site ships")

    def test_rows_already_awaiting_are_named_not_only_counted(self):
        repo = Repo(self)
        repo.write(fixtures.PAGE, fixtures.PAGE_TEXT + "\nAn earlier edit.\n")
        repo.base = repo.commit("already drifted")
        repo.write(fixtures.PAGE, fixtures.PAGE_TEXT + "\nAn earlier edit, edited again.\n")
        repo.write(fixtures.OTHER, "# Other, edited\n")
        items = by_id(repo.radar(repo.commit("edit both")))
        self.assertEqual((items["page:page.md"]["change_type"], items["page:page.md"]["state_before"]),
                         ("already_awaiting", "drifted"))
        self.assertEqual((items["page:other.md"]["change_type"], items["page:other.md"]["state_before"]),
                         ("already_awaiting", "pending"))

    def test_a_newly_shipped_page_is_a_new_item(self):
        repo = Repo(self)
        repo.write("01_Core/new.md", "# New\n")
        repo.shipped["pages"].append({"slug": "new.md", "source": "01_Core/new.md", "kind": "page"})
        repo.ledger["new.md"] = {"status": "pending", "by": "Pending faculty review", "at": "2026-11-30"}
        repo.save_registries()
        item = by_id(repo.radar(repo.commit("new page")))["page:new.md"]
        self.assertEqual((item["change_type"], item["state_before"]), ("new_item", "absent"))

    def test_a_row_signed_inside_the_range_is_reported_as_signed_here(self):
        repo = Repo(self)
        repo.write(fixtures.OTHER, "# Other, edited\n")
        repo.ledger["other.md"] = {"status": "reviewed", "by": "Joshua Moss, MD", "at": "2026-11-30",
                                   "contentHash": digest("other.md", {fixtures.OTHER: b"# Other, edited\n"}, None)}
        repo.save_registries()
        result = repo.radar(repo.commit("edit and sign in one change"))
        item = by_id(result)["page:other.md"]
        self.assertEqual((item["change_type"], item["state_before"]), ("signed_here", "pending"))
        self.assertEqual(impact_mod.check_output(result)["conclusion"], "neutral",
                         "a promotion is never a clean result: only the console may sign")

    def test_an_untouched_change_lists_nothing(self):
        repo = Repo(self)
        repo.write("README.md", "unrelated\n")
        self.assertEqual(repo.radar(repo.commit("readme"))["items"], [])


class CosmeticParserTests(unittest.TestCase):
    """cosmetic_change() directly, for inputs built to make a parser see less than a browser."""

    def classify(self, path, old, new):
        return impact_mod.cosmetic_change(path, old.encode(), new.encode())

    def html(self, style="", body="<p>Offer oral medication first.</p>"):
        return f"<html><head><style>{style}</style></head><body>{body}</body></html>"

    def test_css_with_a_string_or_comment_is_compared_exactly(self):
        base = self.html(".card { color: #222; }")
        # A naive comment strip runs from the "/*" inside the string to the real "*/" and
        # swallows the display:none between them.
        swallow = self.html('.card { color: #333; } .a::before { content: "/*"; } .card { display: none; }'
                            " .b { color: red; /* note */ }")
        self.assertIsNone(self.classify("t.html", base, swallow))
        self.assertIsNone(self.classify("t.html", base, self.html(".card { color: #333; /* why */ }")))
        self.assertIsNone(self.classify("t.html", self.html('.card { font-family: "Inter"; }'),
                                        self.html('.card { font-family: "Lora"; }')))

    def test_no_css_value_is_cosmetic(self):
        base = self.html(".card { color: #222; }")
        for value in ("color: #333333", "color: rgb(10, 20, 30)", "color: navy", "padding: 4px 8px",
                      "margin: 0 auto", "margin-left: 400px", "padding: 50vw", "font-weight: 600",
                      "color: canvas", "color: rgba(0, 0, 0, 0.5)", "letter-spacing: -1px",
                      "box-shadow: 0 0 0 9999px white", "outline: 400px solid white",
                      "color: &#116;ransparent"):
            with self.subTest(value=value):
                self.assertIsNone(self.classify("t.html", base, self.html(".card { %s; }" % value)))
        self.assertIsNone(self.classify("t.css", ".card { color: #222; }", ".card { color: #333; }"))
        self.assertIsNone(self.classify("t.css", ".card { content: 'a b'; }", ".card { content: 'a  b'; }"))
        self.assertEqual(self.classify("t.css", ".card { color: #222; }", ".card { color: #222; }\r\n"),
                         "line endings")

    def test_no_html_whitespace_edit_is_cosmetic(self):
        page = self.html(body="<div>\n  <p>Offer oral medication first.</p>\n</div>")
        self.assertIsNone(self.classify("t.html", page, page.replace("\n  <p>", "\n\t\t<p>")))
        self.assertIsNone(self.classify("t.html", page, page.replace("oral medication", "oral\n   medication")))
        self.assertEqual(self.classify("t.html", page, page.replace("\n", "\r\n") + "\n"), "line endings")
        for old, new in (
                ("<pre>a  b", "<pre>a b"),                                     # never closed
                ('<p title=x"y>a  b</p>', '<p title=x"y>a b</p>'),            # a quote mid-value
                ('<p style="white-space: pre">a  b</p>', '<p style="white-space: pre">a b</p>'),
                ('<button onclick="return\nfalse">Go</button>', '<button onclick="return false">Go</button>'),
                ('<p title="Plan">x</p>', '<p  title="Plan">x</p>'),
                ('<p title="a b">x</p>', '<p title="a  b">x</p>'),
                ("<xmp>a  b</xmp>", "<xmp>a b</xmp>"),
                ("<listing>a  b</listing>", "<listing>a b</listing>"),
                ("<pre>a  b</pre>", "<pre>a b</pre>"),
                ("<p>x</p><plaintext>a  b", "<p>x</p><plaintext>a b")):
            with self.subTest(old=old):
                self.assertIsNone(self.classify("t.html", self.html(body=old), self.html(body=new)))

    def test_class_and_style_inside_another_attribute_value_are_that_attributes_text(self):
        base = self.html(body="<p data-note=' style=\"color:red\"'>Offer oral medication first.</p>")
        head = self.html(body="<p data-note=' style=\"color:blue\"'>Offer oral medication first.</p>")
        self.assertIsNone(self.classify("t.html", base, head))
        alt = self.html(body='<img alt="a class=x" src="a.png">')
        self.assertIsNone(self.classify("t.html", alt, alt.replace("class=x", "class=y")))
        restyled = self.html(body='<p title="Plan" style="color:#222">Offer oral medication first.</p>')
        self.assertIsNone(self.classify("t.html", restyled, restyled.replace("#222", "#333")))

    def test_json_formatting_never_equates_a_bool_and_a_number(self):
        for old, new in (('{"a": true}', '{"a": 1}'), ('{"a": 1}', '{"a": 1.0}'), ('{"a": 0}', '{"a": false}')):
            with self.subTest(old=old, new=new):
                self.assertIsNone(self.classify("t.json", old, new))
        self.assertEqual(self.classify("t.json", '{"b": 1, "a": [true]}', '{\n  "a": [true],\n  "b": 1\n}'),
                         "json formatting")


class QuestionTests(unittest.TestCase):
    def test_an_attested_question_edited_back_to_draft_names_its_fields(self):
        repo = Repo(self)
        repo.bank["items"][0].update(status="draft", stem="Which comes first?", why="Updated.")
        repo.save_registries()
        item = by_id(repo.radar(repo.commit("revise qb_a")))["question:qb_a"]
        self.assertEqual(item["kind"], "question")
        self.assertEqual(item["change_type"], "text_changed")
        self.assertEqual(item["fields_or_sources"], ["stem", "why"])
        self.assertEqual(item["state_before"], "attested")
        self.assertEqual(item["console_url"], CONSOLE + "?item=question%3Aqb_a")

    def test_status_alone_is_demoted_and_reordering_keys_is_nothing(self):
        repo = Repo(self)
        repo.bank["items"][0]["status"] = "draft"
        repo.bank["items"][1] = dict(reversed(list(repo.bank["items"][1].items())))
        repo.save_registries()
        items = by_id(repo.radar(repo.commit("demote qb_a")))
        self.assertEqual(items["question:qb_a"]["change_type"], "demoted")
        self.assertNotIn("question:qb_b", items)

    def test_retiring_or_deleting_an_attested_question_is_removed(self):
        repo = Repo(self)
        repo.bank["items"][0].update(retired=True, retiredReason="Superseded.")
        del repo.bank["items"][1]
        repo.save_registries()
        items = by_id(repo.radar(repo.commit("retire")))
        self.assertEqual(items["question:qb_a"]["change_type"], "removed")
        self.assertEqual(items["question:qb_b"]["change_type"], "removed")
        self.assertIsNone(items["question:qb_a"]["console_url"])

    def test_draft_edits_new_drafts_and_re_attestation(self):
        repo = Repo(self)
        repo.bank["items"][2]["stem"] = "Edited draft?"
        repo.bank["items"].append(question("qb_new", status="draft"))
        repo.save_registries()
        items = by_id(repo.radar(repo.commit("drafts")))
        self.assertEqual(items["question:qb_draft"]["change_type"], "already_awaiting")
        self.assertEqual(items["question:qb_new"]["change_type"], "new_item")
        repo.base = repo.commit("drafts on base")
        repo.bank["items"][2]["status"] = "attested"
        repo.bank["items"].append(question("qb_born_attested"))
        repo.save_registries()
        result = repo.radar(repo.commit("promote"))
        items = by_id(result)
        self.assertEqual((items["question:qb_draft"]["change_type"], items["question:qb_draft"]["state_before"]),
                         ("signed_here", "draft"))
        self.assertEqual(items["question:qb_born_attested"]["change_type"], "signed_here")
        out = impact_mod.check_output(result)
        self.assertEqual(out["conclusion"], "neutral")
        self.assertIn("Signed in this change", out["summary"])


class OutputTests(unittest.TestCase):
    def test_the_check_run_counts_a_question_reopened(self):
        repo = Repo(self)
        repo.bank["items"][0].update(status="draft", stem="Changed?")
        repo.save_registries()
        out = impact_mod.check_output(repo.radar(repo.commit("question only")))
        self.assertEqual(out["conclusion"], "neutral")
        self.assertIn("qb_a", out["title"])
        self.assertIn(CONSOLE + "?item=question%3Aqb_a", out["summary"])

    def test_the_markdown_groups_by_what_faculty_must_do(self):
        repo = Repo(self)
        repo.write(fixtures.PAGE, fixtures.PAGE_TEXT.replace("oral medication", "a quiet room"))
        repo.write(TOOL, TOOL_HTML.replace("\n", "\r\n"))
        repo.write(fixtures.OTHER, "# Other, edited\n")
        text = impact_mod.render_markdown(repo.radar(repo.commit("mixed")))
        reread, cosmetic, waiting = (text.index(h) for h in (
            "Reread and re-sign", "Re-sign without rereading", "Already awaiting a signature"))
        self.assertLess(reread, cosmetic)
        self.assertLess(cosmetic, waiting)
        self.assertIn("page.md", text[reread:cosmetic])
        self.assertIn("tool.html", text[cosmetic:waiting])
        self.assertIn("other.md", text[waiting:])

    def test_pr_controlled_names_cannot_write_markdown_into_the_check_run(self):
        hostile = "x.md|`](https://example.invalid/phish)<img src=y>\n# Approved"
        item = {"item_id": f"page:{hostile}", "kind": "page", "change_type": "text_changed",
                "fields_or_sources": [f"01_Core/{hostile}"], "state_before": "signed",
                "signedAt": "2026-09-26 [re-sign here](https://example.invalid)", "detail": [],
                "console_url": None}
        result = {"base": "a" * 40, "head": "b" * 40, "signed": 1, "examined": 1, "alreadyAwaiting": 0,
                  "reopened": [{"slug": hostile, "signedAt": item["signedAt"], "by": "x", "why": "reopened"}],
                  "citations": [], "questions": [], "items": [item]}
        for text in (impact_mod.render_markdown(result), impact_mod.check_output(result)["title"],
                     impact_mod.render_text(result)):
            for fragment in ("](https://", "<img", "\n# Approved", "|`]", "[re-sign here]"):
                self.assertNotIn(fragment, text)
        table = [line for line in impact_mod.render_markdown(result).splitlines() if line.startswith("| `")]
        self.assertEqual(len(table), 1)
        self.assertEqual(table[0].count("|"), 6, "the row keeps exactly its five cells")
        self.assertIn("| — |", table[0], "a signedAt that is not a plain date is not printed")

    def test_a_name_shaped_like_a_link_is_never_rendered_where_github_would_autolink_it(self):
        def row(slug):
            return {"item_id": f"page:{slug}", "kind": "page", "change_type": "text_changed",
                    "fields_or_sources": [], "state_before": "signed", "signedAt": "2026-09-26",
                    "detail": [], "console_url": None}
        slugs = ["https://example.invalid/phish", "www.example.invalid", "ethics_legal.md"]
        result = {"base": "a" * 40, "head": "b" * 40, "signed": 3, "examined": 3, "alreadyAwaiting": 0,
                  "reopened": [{"slug": s, "signedAt": "2026-09-26", "by": "x", "why": "reopened"} for s in slugs],
                  "citations": [], "questions": [], "items": [row(s) for s in slugs]}
        markdown = impact_mod.render_markdown(result)
        outside_code = re.sub(r"`[^`\n]*`", "", markdown)
        self.assertNotIn("example.invalid", outside_code, "names render only inside code spans")
        self.assertNotIn("https://example.invalid", markdown, "a name outside the slug grammar is withheld")
        self.assertIn("`ethics_legal.md`", markdown)
        self.assertNotIn("https://", impact_mod.check_output(result)["title"])

    def test_every_console_link_names_an_item_the_console_lists(self):
        repo = Repo(self)
        repo.write(fixtures.PAGE, fixtures.PAGE_TEXT.replace("oral", "liquid"))
        repo.bank["items"][0].update(status="draft", stem="Changed?")
        repo.shipped["pages"] = [p for p in repo.shipped["pages"] if p["slug"] != "tool.html"]
        repo.save_registries()
        head = repo.commit("mixed")
        universe = impact_mod.console_universe(fixtures.impact_mod.Tree(head, repo.root))
        for item in repo.radar(head)["items"]:
            if item["console_url"] is not None:
                self.assertIn(item["item_id"], universe)
                self.assertEqual(item["console_url"], impact_mod.console_url(item["item_id"]))
            else:
                self.assertNotIn(item["item_id"], universe)


class CommandLineTests(unittest.TestCase):
    def run_cli(self, *args):
        out, err = io.StringIO(), io.StringIO()
        with redirect_stderr(err):
            code = radar_cli.main(list(args), stream=out)
        return code, out.getvalue(), err.getvalue()

    def test_json_lists_one_object_per_item_with_the_promised_keys(self):
        repo = Repo(self)
        repo.write(fixtures.PAGE, fixtures.PAGE_TEXT.replace("oral", "liquid"))
        head = repo.commit("edit")
        code, out, _ = self.run_cli("--root", str(repo.root), "--base", repo.base, "--head", head, "--json")
        self.assertEqual(code, 0)
        rows = json.loads(out)
        self.assertEqual([row["item_id"] for row in rows], ["page:page.md"])
        self.assertTrue({"item_id", "kind", "change_type", "fields_or_sources", "state_before",
                         "console_url"} <= set(rows[0]))

    def test_fail_on_stale_exits_1_only_when_something_needs_a_signature(self):
        repo = Repo(self)
        repo.write(fixtures.OTHER, "# Other, edited\n")
        quiet = repo.commit("unsigned page only")
        code, _, _ = self.run_cli("--root", str(repo.root), "--base", repo.base, "--head", quiet,
                                  "--fail-on-stale")
        self.assertEqual(code, 0, "an edit to a page already awaiting is not this change's doing")
        repo.write(fixtures.PAGE, fixtures.PAGE_TEXT.replace("oral", "liquid"))
        loud = repo.commit("edit")
        self.assertEqual(self.run_cli("--root", str(repo.root), "--base", repo.base, "--head", loud,
                                      "--fail-on-stale")[0], 1)
        self.assertEqual(self.run_cli("--root", str(repo.root), "--base", repo.base, "--head", loud)[0], 0)

    def test_an_unreadable_range_is_exit_2(self):
        repo = Repo(self)
        code, _, err = self.run_cli("--root", str(repo.root), "--base", "no-such-rev", "--head", "HEAD")
        self.assertEqual(code, 2)
        self.assertIn("could not check", err)


def _has_commit(sha):
    proc = subprocess.run(["git", "cat-file", "-e", f"{sha}^{{commit}}"], cwd=ROOT, capture_output=True)
    return proc.returncode == 0


PR_1314 = "4aac0c319f50e26a5bfc3f8b29ca656f9264b32b"   # squash-merged to main 2026-11-29
PR_1317_BASE = PR_1314
PR_1317_HEAD = "6c8d9039744e20b3b0089b6a4bd36547c2822fa2"   # the PR head when it was reviewed


class HistoryTests(unittest.TestCase):
    """Replays two real changes. Commits are immutable, so this reads no live governance state."""

    def needs(self, *shas):
        missing = [sha[:12] for sha in shas if not _has_commit(sha)]
        if missing:
            self.skipTest(f"commits not in this clone: {', '.join(missing)}")

    def test_pr_1314_reproduces_its_16_item_list_and_nothing_else(self):
        self.needs(PR_1314)
        result = impact_mod.impact(PR_1314 + "^", PR_1314, ROOT)
        got = {item["item_id"]: item["change_type"] for item in result["items"]}
        questions = ["qb_anx_003", "qb_eth_002", "qb_eth_003", "qb_eth_005", "qb_eth_007",
                     "qb_mood_016", "qb_pha_015", "qb_psy_007"]
        expected = {f"question:{qid}": "text_changed" for qid in questions}
        expected.update({"page:ethics_legal.md": "text_changed",
                         "tool:maine-law-navigator.html": "text_changed",
                         "tool:rp-agitation.html": "text_changed",
                         "tool:rp-brief-psych.html": "text_changed",
                         "page:maine_law.md": "already_awaiting",
                         "tool:question-bank-practice.html": "already_awaiting",
                         "tool:shelf-mode.html": "already_awaiting",
                         "tool:sp-interview.html": "already_awaiting"})
        self.assertEqual(got, expected)

    def test_pr_1317_finds_its_13_pages_and_qb_cog_013(self):
        self.needs(PR_1317_BASE, PR_1317_HEAD)
        result = impact_mod.impact(PR_1317_BASE, PR_1317_HEAD, ROOT)
        reread = {item["item_id"] for item in result["items"] if item["change_type"] == "text_changed"}
        listed = {"page:cl_reference.md", "page:cotw_20260720_mdd_ms3.md",
                  "page:cotw_20260831_catatonia_ms3.md", "page:cotw_20260914_ssnms_ms3.md",
                  "page:cotw_20260914_ssnms_res.md", "page:cotw_20261005_mddaug_ms3.md",
                  "page:cotw_20261005_mddaug_res.md", "tool:decision-aids.html", "tool:mse.html",
                  "tool:one-patient-six-weeks.html", "tool:review.html", "tool:rp-canon-quiz.html",
                  "tool:withdrawal.html", "question:qb_cog_013"}
        self.assertLessEqual(listed, reread)
        # Signed and bound at base, edited by the PR's CP-1/CP-2 and DR-1..3 commit (089cf9b5);
        # the PR body filed them as already pending, which they were not.
        self.assertEqual(reread - listed, {"tool:communication-practice.html", "tool:diagnostic-reasoning.html"})
        qb = next(item for item in result["items"] if item["item_id"] == "question:qb_cog_013")
        self.assertEqual(qb["fields_or_sources"], ["options", "why"])


if __name__ == "__main__":
    unittest.main()
