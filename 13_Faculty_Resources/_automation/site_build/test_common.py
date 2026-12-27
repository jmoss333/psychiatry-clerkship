"""Unit tests for common.py — the shared ms3/resident assembly logic.

Run: python3 13_Faculty_Resources/_automation/site_build/test_common.py

Before common.py existed, the assembler had essentially no test coverage: the
only test that executed build_deploy.py asserted exit-0 and that two files
landed. These tests cover the machinery that both audience builds now share,
with particular attention to the two failure classes the extraction was meant
to eliminate:

  1. Silent drift between the two sites' synonym / tool-keyword tables.
  2. HTML transforms that silently no-op on a page authored slightly
     differently (the rp-* bypass).
"""

import ast
import errno
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import common  # noqa: E402


class TestTokenizer(unittest.TestCase):
    def test_drops_stopwords_and_single_chars(self):
        self.assertEqual(common.tok("The a patient is in Bed 4"), ["patient", "bed"])

    def test_splits_on_punctuation_and_lowercases(self):
        self.assertEqual(common.tok("PHQ-9/GAD-7"), ["phq", "gad"])

    def test_handles_none_and_empty(self):
        self.assertEqual(common.tok(None), [])
        self.assertEqual(common.tok(""), [])


class TestSynonyms(unittest.TestCase):
    def test_bidirectional_within_a_group(self):
        syn = common.build_synonyms([["ss", "serotonin syndrome"]])
        self.assertIn("serotonin", syn["ss"])
        self.assertIn("ss", syn["serotonin"])

    def test_token_accumulates_across_groups_without_fusing_them(self):
        """The merge policy that keeps 'cows' from pulling in alcohol pages.

        'opioid' appears in both groups so it gains synonyms from both, but the
        groups themselves must NOT fuse — otherwise 'cows' (opioid withdrawal)
        would expand to 'alcohol', which is a real relevance regression.
        """
        syn = common.build_synonyms(
            [["sud", "alcohol", "opioid"], ["cows", "opioid withdrawal"]]
        )
        self.assertIn("alcohol", syn["opioid"])
        self.assertIn("withdrawal", syn["opioid"])
        self.assertNotIn("alcohol", syn.get("cows", []))
        self.assertNotIn("sud", syn.get("cows", []))

    def test_required_abbreviations_survive_the_merge(self):
        """Mirrors check_search_quality.py's REQUIRED_SYNONYMS."""
        syn = common.build_synonyms()
        for abbrev, expected in {
            "ss": {"serotonin", "syndrome"},
            "td": {"tardive", "dyskinesia"},
            "ama": {"against", "medical", "advice", "discharge"},
            "dts": {"delirium", "tremens"},
            "wke": {"wernicke", "encephalopathy"},
            "aws": {"alcohol", "withdrawal"},
            "eps": {"extrapyramidal", "symptoms"},
        }.items():
            self.assertTrue(
                expected.issubset(set(syn.get(abbrev, []))),
                "%s should expand to %s" % (abbrev, expected),
            )

    def test_union_preserves_both_sites_groups(self):
        """Every group either build previously carried is still represented."""
        merged = {frozenset(g) for g in common.SYNONYM_GROUPS}
        for g in common._GROUPS_MS3 + common._GROUPS_RES_ONLY:
            self.assertIn(frozenset(g), merged)

    def test_resident_originated_concepts_reach_both_sites(self):
        syn = common.build_synonyms()
        self.assertIn("neuromodulation", syn["ect"])
        self.assertIn("involuntary", syn["commitment"])
        self.assertIn("resistant", syn["trs"])


class TestToolKeywords(unittest.TestCase):
    def test_merge_is_a_token_union_not_a_replacement(self):
        merged = common._merge_keywords({"a.html": "one two"}, {"a.html": "two three"})
        self.assertEqual(merged["a.html"].split(), ["one", "two", "three"])

    def test_secondary_only_keys_are_added(self):
        merged = common._merge_keywords({"a.html": "x"}, {"b.html": "y"})
        self.assertEqual(merged["b.html"], "y")

    def test_no_keyword_lost_from_either_former_table(self):
        for table in (common._TOOLKW_MS3, common._TOOLKW_RES):
            for key, value in table.items():
                have = set(common.TOOL_KEYWORDS[key].split())
                self.assertTrue(
                    set(value.split()).issubset(have),
                    "%s lost keywords in the merge" % key,
                )

    def test_resident_only_tools_are_present(self):
        for f in ("rp-agitation.html", "rp-brief-psych.html", "rp-canon-quiz.html"):
            self.assertIn(f, common.TOOL_KEYWORDS)


class _SiteFixture(unittest.TestCase):
    """Builds a throwaway site tree so the HTML passes can be exercised."""

    TOOL = (
        "<!doctype html><html><head><title>T</title>"
        "<style>body{background:#fff}</style></head>"
        '<body><div id="root"></div></body></html>'
    )

    def setUp(self):
        self.dir = tempfile.mkdtemp()
        os.makedirs(os.path.join(self.dir, "tools"))
        os.makedirs(os.path.join(self.dir, "content"))
        self.tool = os.path.join(self.dir, "tools", "t.html")
        with open(self.tool, "w", encoding="utf-8") as fh:
            fh.write(self.TOOL)

    def tearDown(self):
        shutil.rmtree(self.dir, ignore_errors=True)

    def read(self):
        return open(self.tool, encoding="utf-8").read()


class TestPagePasses(_SiteFixture):
    def test_chrome_adds_skip_link_root_and_favicon(self):
        common.apply_page_chrome(self.tool)
        t = self.read()
        self.assertIn('class="skip-link"', t)
        self.assertIn("<main id=\"root\">", t)
        self.assertIn('rel="icon"', t)

    def test_chrome_gives_an_unlabelled_main_an_id(self):
        with open(self.tool, "w", encoding="utf-8") as fh:
            fh.write("<html><head></head><body><main>hi</main></body></html>")
        common.apply_page_chrome(self.tool)
        self.assertIn('<main id="root"', self.read())

    def test_chrome_does_not_duplicate_an_existing_favicon(self):
        with open(self.tool, "w", encoding="utf-8") as fh:
            fh.write(
                '<html><head><link rel="icon" href="/favicon.svg"></head>'
                '<body><main id="root"></main></body></html>'
            )
        common.apply_page_chrome(self.tool)
        self.assertEqual(self.read().count('rel="icon"'), 1)

    def test_dark_mode_adds_init_tokens_motion_and_iframe_shim(self):
        common.apply_dark_mode(self.tool)
        t = self.read()
        self.assertIn("cw_theme", t)
        self.assertIn("clinical-warm.css", t)
        self.assertIn("cc-rise", t)
        self.assertIn("<!--ifn-->", t)
        self.assertIn("<!--hub-->", t)

    def test_direct_open_library_link(self):
        """A tool opened in its own tab gets one way back; the shell index never does, and the
        script is a no-op inside the shell's frame (it tests self against top first)."""
        common.apply_dark_mode(self.tool)
        t = self.read()
        self.assertEqual(t.count("<!--hub-->"), 1)
        self.assertIn("if(window.self!==window.top)return;", t)
        self.assertIn("a.href='/?tab=library'", t)
        self.assertIn("@media print{.cw-hub{display:none}}", t)
        self.assertLess(t.index("<!--hub-->"), t.index("</body>"))

    def test_index_does_not_get_the_library_link(self):
        common.apply_dark_mode(self.tool, is_index=True)
        self.assertNotIn("<!--hub-->", self.read())

    def test_dark_mode_rewrites_hardcoded_white(self):
        common.apply_dark_mode(self.tool)
        self.assertIn("background:var(--surface)", self.read())

    def test_index_does_not_get_the_iframe_shim(self):
        common.apply_dark_mode(self.tool, is_index=True)
        self.assertNotIn("<!--ifn-->", self.read())

    def test_passes_are_idempotent(self):
        common.apply_page_chrome(self.tool)
        common.apply_dark_mode(self.tool)
        once = self.read()
        common.apply_page_chrome(self.tool)
        common.apply_dark_mode(self.tool)
        self.assertEqual(once, self.read())
        self.assertEqual(once.count('class="skip-link"'), 1)
        self.assertEqual(once.count("<!--ifn-->"), 1)
        self.assertEqual(once.count("<!--hub-->"), 1)

    def test_cache_bust_applied_only_when_requested(self):
        with open(self.tool, "w", encoding="utf-8") as fh:
            fh.write('<html><head></head><body><script>fetch("quizzes.json")</script></body></html>')
        common.apply_dark_mode(self.tool, cache_bust="123")
        self.assertIn('quizzes.json?v=123', self.read())


# The pre-paint theme boot is the one piece of theme logic that cannot be imported: it has to run
# in <head> before anything else loads, because its whole job is painting the right attribute
# before first paint. So it exists as more than one copy by necessity -- THEME_INIT here, and the
# inline <script> at the top of spa_index.html -- and two copies that nothing compares are exactly
# how these drifted: the shell learned 'system' on 2026-09-10 and THEME_INIT did not, which left a
# learner on a dark-preferring phone reading a dark shell and light tool pages. These tests pin the
# behaviour, and pin every copy in the tree to the shell's bytes so none can fall behind again.

# .../13_Faculty_Resources/_automation/site_build/test_common.py -> the repository root.
REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))

_SKIP_DIRS = {
    ".git", ".claude", ".worktrees", "worktrees", "_build",
    "node_modules", "__pycache__", ".venv",
}

_SCRIPT_RX = re.compile(r"<script[^>]*>([\s\S]*?)</script>", re.I)
# The boot is recognised by what it DOES, never by how it spells it. The predecessor of this
# check keyed on the literal `var t=localStorage.getItem('cw_theme')`, so the identical boot with
# its variable renamed walked straight past it.
_READS_THEME_KEY = re.compile(r"getItem\(\s*['\"]cw_theme['\"]")


def _strip_html_comments(markup):
    """Drop HTML comments. A comment that names a thing is not the thing.

    _TEMPLATE.html's scaffold header states the rule "Theme-init IIFE is the FIRST <script> in
    <head>" -- with a literal <script> inside the prose -- so a scanner that does not strip
    comments first starts matching inside that sentence and extracts 1187 bytes of documentation
    as though it were a boot. This is the same trap that shipped the whole SPA shell with no dark
    palette on 2026-09-10: _links_clinical_css read a source comment naming clinical-warm.css as
    proof the stylesheet was linked. Strip first, then look.
    """
    return re.sub(r"<!--[\s\S]*?-->", "", markup)


def _head_theme_boot(markup):
    """This page's pre-paint theme boot, or None if it has none.

    A boot is an inline <script> before </head> whose body reads cw_theme out of localStorage and
    stamps data-theme. Scoping to <head> is deliberate and is the reason this does not fire on
    every tool that owns its own light/dark toggle: decision-aids.html, review.html,
    interview-circle.html and feedback.html all read or write cw_theme and set data-theme from
    <body>, legitimately and as their own state. The cost of that scope is stated in the test.
    """
    t = _strip_html_comments(markup)
    end = t.lower().find("</head")
    if end == -1:
        end = len(t)
    for m in _SCRIPT_RX.finditer(t):
        if m.start() >= end:
            break
        body = m.group(1)
        if _READS_THEME_KEY.search(body) and "data-theme" in body:
            return body
    return None


def _boot_census(root):
    """Every pre-paint theme boot in the tree, as sorted (label, script body) pairs.

    THEME_INIT is a copy like any other; it is listed explicitly only because it lives in a .py
    file as a string constant, where a walk over <head> cannot see it.
    """
    boots = [("common.py:THEME_INIT", _inline_script(common.THEME_INIT))]
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in _SKIP_DIRS]
        for name in filenames:
            if not name.endswith(".html"):
                continue
            full = os.path.join(dirpath, name)
            with open(full, encoding="utf-8", errors="ignore") as fh:
                boot = _head_theme_boot(fh.read())
            if boot is not None:
                boots.append((os.path.relpath(full, root), boot))
    return sorted(boots)


# A FLOOR on the census, not a pin: 15 today -- THEME_INIT, spa_index.html, and the 13 pages that
# carried a boot of their own until 2026-09-10. Adding a page with a boot raises the real count
# and needs no edit here; only a DROP is a signal. Its whole job is that a parity assertion over
# an empty census is green, so without it a walk that silently stops finding files would report
# success over nothing -- docs/SILENT_SHRINK_CHECKLIST.md, which is the reason this line exists.
MIN_THEME_BOOTS = 15

# Drives a boot script the way a browser would: fake storage, a fake documentElement that records
# what got painted, and a window whose matchMedia answers the scenario. Mirrors the harness in
# tests/theme-boot.test.mjs so the two copies are measured identically.
_BOOT_DRIVER = """
const boot = process.argv[1];
const out = {};
for (const sc of JSON.parse(process.argv[2])) {
  let painted = null;
  const localStorage = { getItem: (k) => {
    if (sc.storageThrows) throw new Error('site data blocked');
    return k === 'cw_theme' ? sc.stored : null;
  } };
  const document = { documentElement: { setAttribute: (_, v) => { painted = v; } } };
  const window = sc.matchMedia === false ? {}
    : { matchMedia: (q) => ({ matches: /dark/.test(q) && sc.prefersDark }) };
  new Function('localStorage', 'document', 'window', boot)(localStorage, document, window);
  out[sc.name] = painted;
}
process.stdout.write(JSON.stringify(out));
"""

# matchMedia exists unless a scenario opts out, and storage answers unless a scenario makes it
# throw. The last three cases are the ones about an ABSENT capability rather than a stored value:
# a browser with no matchMedia, and a browser that throws on any localStorage access at all
# (Chrome with site data blocked). The OS must still be consulted in the latter -- resolving it
# inside the storage try meant a storage-blocked learner on a dark OS got no attribute, and
# clinical-warm.css scopes the dark palette to [data-theme="dark"], so no attribute is a white
# page they cannot opt out of.
_SCENARIOS = [
    {"name": "unset_on_a_dark_os", "stored": None, "prefersDark": True},
    {"name": "unset_on_a_light_os", "stored": None, "prefersDark": False},
    {"name": "stored_light_on_a_dark_os", "stored": "light", "prefersDark": True},
    {"name": "stored_dark_on_a_light_os", "stored": "dark", "prefersDark": False},
    {"name": "stored_system_on_a_dark_os", "stored": "system", "prefersDark": True},
    {"name": "stored_junk_on_a_dark_os", "stored": "banana", "prefersDark": True},
    {"name": "no_matchmedia_at_all", "stored": None, "prefersDark": True, "matchMedia": False},
    {"name": "storage_blocked_on_a_dark_os", "stored": None, "prefersDark": True,
     "storageThrows": True},
    {"name": "storage_blocked_on_a_light_os", "stored": None, "prefersDark": False,
     "storageThrows": True},
]

EXPECTED_PAINT = {
    "unset_on_a_dark_os": "dark",
    "unset_on_a_light_os": "light",
    "stored_light_on_a_dark_os": "light",
    "stored_dark_on_a_light_os": "dark",
    "stored_system_on_a_dark_os": "dark",
    "stored_junk_on_a_dark_os": "dark",
    "no_matchmedia_at_all": "light",
    "storage_blocked_on_a_dark_os": "dark",
    "storage_blocked_on_a_light_os": "light",
}


def _inline_script(markup):
    """The JS inside the first bare <script>...</script>, with the tags stripped."""
    m = re.search(r"<script>([\s\S]*?)</script>", markup)
    assert m, "no inline <script> found"
    return m.group(1)


def _shell_boot():
    """The shell's own pre-paint boot script, read from spa_index.html."""
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "spa_index.html")
    with open(path, encoding="utf-8") as fh:
        return _inline_script(fh.read())


class TestThemeInit(unittest.TestCase):
    def _paint(self, boot_js):
        """What each scenario paints onto documentElement, by running the real script in node."""
        result = subprocess.run(
            ["node", "-e", _BOOT_DRIVER, boot_js, json.dumps(_SCENARIOS)],
            check=True, capture_output=True, text=True,
        )
        return json.loads(result.stdout)

    def test_theme_init_resolves_system_and_unset_through_the_media_query(self):
        self.assertEqual(self._paint(_inline_script(common.THEME_INIT)), EXPECTED_PAINT)

    def test_theme_init_is_byte_identical_to_the_shell_boot_script(self):
        self.assertEqual(
            _inline_script(common.THEME_INIT), _shell_boot(),
            "THEME_INIT and spa_index.html's boot script are one behaviour in two copies; "
            "change both or neither",
        )

    def test_the_shell_and_the_injection_agree_scenario_for_scenario(self):
        """Byte-equality above is the guard; this proves the bytes they share are the right ones."""
        self.assertEqual(self._paint(_shell_boot()), EXPECTED_PAINT)

    def test_boot_census_ignores_repository_management_worktrees(self):
        with tempfile.TemporaryDirectory() as root:
            for directory in (".worktrees", "worktrees"):
                nested = os.path.join(root, directory, "old-branch")
                os.makedirs(nested)
                with open(os.path.join(nested, "stale.html"), "w", encoding="utf-8") as fh:
                    fh.write("<html><head><script>"
                             "localStorage.getItem('cw_theme');"
                             "document.documentElement.setAttribute('data-theme','stale');"
                             "</script></head></html>")

            labels = [label for label, _ in _boot_census(root)]
            self.assertEqual(labels, ["common.py:THEME_INIT"])

    def test_every_pre_paint_theme_boot_in_the_tree_carries_the_shell_bytes(self):
        """One assertion for both directions of drift, because both are the same defect.

        FORWARD (the unguarded one, and why this replaced its predecessor): fifteen copies of
        this boot exist and only two of them -- THEME_INIT and spa_index.html -- were pinned to
        each other. Teach the shell a fourth mode and the other thirteen fall silently behind,
        which is precisely the split-brain retired on 2026-09-10, recurring with nothing red.

        BACKWARD: a page that adopts the retired two-state boot is caught by the same comparison,
        because the retired boot is not equal to the current one. It no longer matters how the
        reintroduced copy spells its variables -- the predecessor keyed on a literal and a rename
        defeated it.

        WHAT THIS DOES NOT SEE, stated so nobody mistakes green for coverage:
          * A theme read placed outside <head>. That is the exact shape
            question-bank-practice.html carried until 2026-09-10 -- a deferred read at the bottom
            of <body> -- and the literal needle this replaced did catch it. The scope is the
            price of not firing on the four tools that legitimately own their theme from <body>;
            a boot down there is not a pre-paint boot at all, and the build's page contract is
            what is supposed to require one.
          * A page with NO boot. Parity over a census cannot speak about a page that is not in
            it, and four shipped pages are in exactly that position today -- apply_dark_mode()
            skips THEME_INIT wherever 'cw_theme' already appears, which their own <body> theme
            code trips. Reported with this change; remediating them is not this test's job.
        """
        census = _boot_census(REPO_ROOT)
        self.assertGreaterEqual(
            len(census), MIN_THEME_BOOTS,
            "the theme-boot census shrank to %d (floor %d): the walk stopped finding boots it "
            "used to find, so the parity check below is now passing over a smaller set than it "
            "claims to check. Fix the walk, or lower the floor deliberately if pages really "
            "went away. Found: %s" % (
                len(census), MIN_THEME_BOOTS, [label for label, _ in census]),
        )
        shell = _shell_boot()
        drifted = [label for label, body in census if body != shell]
        self.assertEqual(
            drifted, [],
            "these theme boots are not byte-identical to spa_index.html's: %s. Every copy paints "
            "before first paint and they must agree -- a copy left behind is a learner reading a "
            "dark shell and a light page. Change them all or none." % drifted,
        )


class TestContentPasses(_SiteFixture):
    def test_strip_review_banners(self):
        p = os.path.join(self.dir, "content", "a.md")
        open(p, "w", encoding="utf-8").write(
            "# Title\n> **Review status:** pending\n\nBody text\n"
        )
        common.strip_review_banners(self.dir)
        t = open(p, encoding="utf-8").read()
        self.assertNotIn("Review status", t)
        self.assertIn("Body text", t)

    def test_a_page_never_ships_a_sentence_about_its_own_review(self):
        """The site's notice above a page says whether it is reviewed. The page must not say it too."""
        cases = [
            # Whole lines go.
            ("> **Reviewed and attested by Ann Faculty, MD (2026-07-09).**", ""),
            ("**Pending re-attestation:** relapse figures changed 2026-11-22 (Rodolico 2022)", ""),
            # Inside a line, only the words about the review go.
            ('*Use them to explain the "why."* · **Pending re-attestation:** figures changed 2026-11-22',
             '*Use them to explain the "why."*'),
            ("*A summary. Reviewed and attested by Ann Faculty, MD (2026-07-09). Ann Faculty, MD | Psychiatrist*",
             "*A summary. Ann Faculty, MD | Psychiatrist*"),
            ("*Educational; no PHI. Reviewed and attested by Ann Faculty, MD — 2026-07-01.*",
             "*Educational; no PHI.*"),
            ("*Audio overviews; reviewed and attested by Ann Faculty, MD (2026-07-09); no PHI.*",
             "*Audio overviews; no PHI.*"),
            ("*Numbers are evidence-anchored and reviewed and attested by Ann Faculty, MD (2026-07-09); use them.*",
             "*Numbers are evidence-anchored; use them.*"),
            ("*Added 2026-07-04 — reviewed and attested by Ann Faculty, MD (2026-07-09). Scored out of 10.",
             "*Added 2026-07-04. Scored out of 10."),
            ("*Drafted from abstracts with AI assistance and carry faculty signature as of 2026-08-23.*",
             "*Drafted from abstracts with AI assistance.*"),
            ("*Fictional composite; no protected health information. Pending faculty attestation.*",
             "*Fictional composite; no protected health information.*"),
            # Teaching text that only sounds like it stays.
            ("Pending endorsement, a person may be held for 24 hours.",
             "Pending endorsement, a person may be held for 24 hours."),
            ("The note was reviewed and attested by the attending the same day.",
             "The note was reviewed and attested by the attending the same day."),
            ("Construct orientation. Full text pending faculty review.",
             "Construct orientation. Full text pending faculty review."),
        ]
        p = os.path.join(self.dir, "content", "a.md")
        for line, kept in cases:
            with self.subTest(line=line):
                open(p, "w", encoding="utf-8").write("# Title\n\nBefore.\n\n%s\n\nAfter.\n" % line)
                common.strip_review_banners(self.dir)
                paragraphs = [x for x in open(p, encoding="utf-8").read().split("\n") if x]
                self.assertEqual(paragraphs, [x for x in ("# Title", "Before.", kept, "After.") if x])

    def test_a_tool_never_ships_a_label_about_its_own_review(self):
        tool = os.path.join(self.dir, "tools", "family-meeting-sim.html")
        os.makedirs(os.path.dirname(tool), exist_ok=True)
        open(tool, "w", encoding="utf-8").write(
            "'<strong>' + title + '</strong><span class=\"pill draft\">Draft</span><span>' + setting +"
            "'<span class=\"pill draft\">Draft · faculty review pending</span>' + rest"
        )
        common.strip_review_banners(self.dir)
        self.assertEqual(open(tool, encoding="utf-8").read(),
                         "'<strong>' + title + '</strong><span>' + setting +'' + rest")

    def test_facilitator_notes_carry_a_label_that_is_true_on_a_learner_page(self):
        """Faculty decision facilitator-material-relabel-only: the notes stay, the label is revised."""
        cases = [
            ("## Facilitator Notes (Not for Learner Distribution)",
             "## Facilitator Notes (try the questions first)"),
            ("### Facilitator Notes *(not for distribution to learners before the session)*",
             "### Facilitator Notes (try the questions first)"),
            ("## Facilitator notes — keep separate; not for learner distribution",
             "## Facilitator notes (try the questions first)"),
            ("## Facilitator notes", "## Facilitator notes (try the questions first)"),
            ("## PART 2 — FACILITATOR GUIDE\n*(Keep separate from the learner handout.)*",
             "## PART 2 — FACILITATOR GUIDE (try the questions first)"),
            # Only the first such heading opens the notes; the ones inside them stay.
            ("# PART 2 — FACILITATOR GUIDE (not for learner distribution)\n## Facilitator Notes",
             "# PART 2 — FACILITATOR GUIDE (try the questions first)\n## Facilitator Notes"),
            # A sentence that mentions the notes is not their heading.
            ("Teaching points are in the Facilitator Guide (Part 2).",
             "Teaching points are in the Facilitator Guide (Part 2)."),
        ]
        p = os.path.join(self.dir, "content", "a.md")
        for before, after in cases:
            with self.subTest(before=before):
                with open(p, "w", encoding="utf-8") as fh:
                    fh.write("# Case\n\n%s\n\nText.\n" % before)
                for _ in range(2):   # the resident build starts from the finished student build
                    common.label_facilitator_notes(self.dir)
                with open(p, encoding="utf-8") as fh:
                    self.assertEqual(fh.read(), "# Case\n\n%s\n\nText.\n" % after)

    def test_contrast_fix(self):
        p = os.path.join(self.dir, "content", "a.md")
        open(p, "w", encoding="utf-8").write("color:#87786a")
        common.apply_contrast_fix([p])
        self.assertIn("#665a4f", open(p, encoding="utf-8").read())


class TestOneReviewStatement(_SiteFixture):
    """Whether a page is reviewed is said once, by the site's own notice above it.

    That notice is read from the sign-off ledger on every build. A sentence in the page, a label in a
    tool or a line in a description is fixed text, so it goes wrong the day the page is signed or
    changed. On 2026-12-27 six signed pages still called themselves pending, and three pages waiting
    for a new signature still said they had been reviewed in July.
    """

    FIXED_WORDS = re.compile(
        r"review status:"
        r"|(?:reviewed|attested|signed(?: off)?) by (?:Dr\. |Joshua )?Moss"
        r"|(?<!full text )pending (?:re-?attestation|faculty (?:review|attestation))"
        r"|faculty review pending|faculty-attested \d{4}|attested \d{4}-\d\d-\d\d"
        r"|faculty signature as of",
        re.IGNORECASE,
    )
    # Labels each practice case from that case's own review record, so its words are never fixed.
    LABELS_FROM_DATA = {"communication-practice.html"}

    def _shipped(self):
        listing = os.path.join(os.path.dirname(os.path.abspath(__file__)), "shipped_pages.json")
        with open(listing, encoding="utf-8") as fh:
            pages = json.load(fh)["pages"]
        self.assertGreater(len(pages), 150, "the listing of shipped pages shrank")
        return pages

    def _as_built(self, page):
        folder = "tools" if page["slug"].endswith(".html") else "content"
        path = os.path.join(self.dir, folder, page["slug"])
        os.makedirs(os.path.dirname(path), exist_ok=True)
        shutil.copyfile(os.path.join(REPO_ROOT, page["source"]), path)
        common.strip_review_banners(self.dir)
        common.label_facilitator_notes(self.dir)
        with open(path, encoding="utf-8") as fh:
            text = fh.read()
        os.remove(path)
        return text

    def test_no_shipped_page_or_tool_states_its_own_review(self):
        found = []
        for page in self._shipped():
            if page["slug"] in self.LABELS_FROM_DATA:
                continue
            text = self._as_built(page)
            found += ["%s: …%s…" % (page["slug"], text[max(0, m.start() - 40):m.end() + 40].replace("\n", " "))
                      for m in self.FIXED_WORDS.finditer(text)]
        self.assertEqual(found, [], "these pages state their own review in fixed words. Take the words out: "
                                    "the notice above every page already says it, and stays right.")

    def test_no_shipped_page_says_it_is_not_for_its_reader(self):
        """Every shipped page is open to every learner on its site, so none may claim otherwise."""
        closed = re.compile(r"not for (?:the )?(?:learner|distribution)|do not distribute|keep separate from"
                            r"|^#+ .*faculty review", re.IGNORECASE | re.MULTILINE)
        found = [(page["slug"], m.group(0)) for page in self._shipped() if page["slug"].endswith(".md")
                 for m in closed.finditer(self._as_built(page))]
        self.assertEqual(found, [])

    def test_every_listed_tool_label_is_still_in_its_tool(self):
        sources = {p["slug"]: p["source"] for p in self._shipped()}
        for slug, rows in common._TOOL_REVIEW_WORDS.items():
            with open(os.path.join(REPO_ROOT, sources[slug]), encoding="utf-8") as fh:
                text = fh.read()
            for words, _ in rows:
                self.assertIn(words, text, "%s no longer says this: delete its row" % slug)

    def test_the_resident_build_also_cleans_the_tools_it_adds_itself(self):
        build = os.path.join(os.path.dirname(os.path.abspath(__file__)), "resident_section.py")
        with open(build, encoding="utf-8") as fh:
            text = fh.read()
        self.assertGreater(text.rindex("common.strip_review_banners(OUT)"),
                           text.index("for src,dst,_title in PROTO_TOOLS:"))

    def test_both_builds_label_the_facilitator_notes(self):
        for name in ("build_deploy.py", "resident_section.py"):
            with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), name), encoding="utf-8") as fh:
                self.assertTrue("common.label_facilitator_notes(OUT)" in fh.read(), name + " never labels them")

    def test_no_short_description_states_a_review(self):
        with open(os.path.join(REPO_ROOT, "curriculum.json"), encoding="utf-8") as fh:
            hints = json.load(fh)["libraryHints"]
        with open(os.path.join(REPO_ROOT, "pairings.json"), encoding="utf-8") as fh:
            blurbs = {p["id"]: p.get("blurb", "") for p in json.load(fh)["pairings"]}
        self.assertTrue(hints and blurbs)
        found = {k: v for k, v in list(hints.items()) + list(blurbs.items()) if self.FIXED_WORDS.search(v)}
        self.assertEqual(found, {})


class TestPageContract(_SiteFixture):
    """The gate that makes a silently-skipped transform a build failure."""

    def test_untreated_page_fails_the_contract(self):
        failures = common.page_contract_failures(self.dir)
        self.assertEqual(len(failures), 1)
        self.assertEqual(failures[0][0], os.path.join("tools", "t.html"))
        self.assertTrue(len(failures[0][1]) >= 4)

    def test_fully_treated_page_passes(self):
        common.apply_full_page_pass(self.dir)
        self.assertEqual(common.page_contract_failures(self.dir), [])

    def test_catches_the_rp_bypass_regression(self):
        """A page given only the old skip-link-only subset must still fail.

        This is the exact prior state of rp-agitation / rp-brief-psych /
        rp-canon-quiz: skip-link present, everything else missing.
        """
        with open(self.tool, "w", encoding="utf-8") as fh:
            fh.write(
                '<html><head><link rel="icon" href="/favicon.svg">'
                '<style>[data-theme="dark"]{--bg:#000}</style>'
                "<script>localStorage.getItem('cw_theme')</script></head>"
                '<body><a class="skip-link" href="#root">Skip</a>'
                '<main id="root"></main></body></html>'
            )
        failures = common.page_contract_failures(self.dir)
        self.assertEqual(len(failures), 1)
        self.assertIn("in-iframe link interceptor", failures[0][1])

    def test_assert_raises_systemexit_on_failure(self):
        with self.assertRaises(SystemExit):
            common.assert_page_contract(self.dir)


class TestSearchIndex(_SiteFixture):
    def test_indexes_markdown_and_tools_and_skips_hidden(self):
        open(os.path.join(self.dir, "content", "a.md"), "w", encoding="utf-8").write(
            "# Catatonia\nLorazepam challenge.\n"
        )
        nav = [
            {
                "section": "Sec",
                "items": [
                    {"t": "A", "f": "a.md", "k": "md"},
                    {"t": "T", "f": "t.html", "k": "tool"},
                    {"t": "H", "f": "hidden.md", "k": "md", "hidden": True},
                ],
            }
        ]
        idx = common.build_search_index(nav, self.dir, tool_keywords={"t.html": "widget"})
        self.assertEqual(idx["n"], 2)
        self.assertEqual([d["f"] for d in idx["docs"]], ["a.md", "t.html"])
        self.assertIn("lorazepam", idx["postings"])
        self.assertIn("widget", idx["postings"])

    def test_indexes_activity_text_and_image_descriptions_without_layout_markup(self):
        page = os.path.join(self.dir, "content", "a.md")
        with open(page, "w", encoding="utf-8") as handle:
            handle.write('# Reading\nWhen A < B, compare C > D.\n'
                         '<button class="tilelayout" aria-controls="internalpanel">Compare calls</button>\n'
                         '<img alt="Parent at the window" src="internalpath.avif">\n'
                         '<textarea placeholder="Summarize the interview"></textarea>\n'
                         '<a href="https://pubmed.ncbi.nlm.nih.gov/28027111/">Read the paper</a>\n'
                         '<a href="https://doi.org/10.1000/abcd1234">Second paper</a>')
        nav = [{"section": "Guide", "items": [{"t": "Reading", "f": "a.md", "k": "md"}]}]
        index = common.build_search_index(nav, self.dir)
        self.assertIn("A < B, compare C", index["docs"][0]["snip"])
        for term in ["calls", "window", "summarize", "28027111", "abcd1234"]:
            self.assertIn(term, index["postings"])
        self.assertNotIn("pubmed.ncbi", index["docs"][0]["snip"])
        for term in ["tilelayout", "internalpanel", "internalpath"]:
            self.assertNotIn(term, index["postings"])

    def test_indexes_a_hidden_item_that_is_reachable(self):
        """A Library-placed page must be searchable even when nav hides it.

        The regression this pins: `hidden` meant "not in the sidebar", the sidebar
        was replaced by the Library tab, and this function kept reading hidden as
        "do not index" — so 19 resident pages the Library displayed were absent
        from search entirely.
        """
        for name in ("a.md", "hidden.md", "excluded.md"):
            open(os.path.join(self.dir, "content", name), "w", encoding="utf-8").write(
                "# Sleep\nSleep-wake disorders.\n"
            )
        nav = [
            {
                "section": "Sec",
                "items": [
                    {"t": "A", "f": "a.md", "k": "md"},
                    {"t": "H", "f": "hidden.md", "k": "md", "hidden": True},
                    {"t": "X", "f": "excluded.md", "k": "md", "hidden": True},
                ],
            }
        ]
        idx = common.build_search_index(nav, self.dir, reachable_refs={"a.md", "hidden.md"})
        self.assertEqual([d["f"] for d in idx["docs"]], ["a.md", "hidden.md"])

    def test_hidden_and_unreachable_stays_out(self):
        """week1..week6.md and rotation-curator.html are hidden AND deliberately
        outside the Library (curriculum.json libraryExclude). Widening the rule to
        'index everything hidden' would ship those; the reachable set is the line."""
        open(os.path.join(self.dir, "content", "week1.md"), "w", encoding="utf-8").write("wk\n")
        nav = [{"section": "S", "items": [
            {"t": "W", "f": "week1.md", "k": "md", "hidden": True}]}]
        idx = common.build_search_index(nav, self.dir, reachable_refs={"a.md"})
        self.assertEqual(idx["docs"], [])

    def test_title_outweighs_body(self):
        open(os.path.join(self.dir, "content", "a.md"), "w", encoding="utf-8").write("delirium\n")
        nav = [{"section": "S", "items": [{"t": "Delirium", "f": "a.md", "k": "md"}]}]
        idx = common.build_search_index(nav, self.dir)
        # title weight 4 + body weight 1
        self.assertEqual(idx["postings"]["delirium"][0][1], 5)

    def test_writes_the_index_file(self):
        nav = [{"section": "S", "items": []}]
        common.build_search_index(nav, self.dir)
        self.assertTrue(os.path.exists(os.path.join(self.dir, "search-index.json")))


class TestCopyRequiredSources(unittest.TestCase):
    def test_copies_all_pairs(self):
        lib = tempfile.mkdtemp()
        dest = tempfile.mkdtemp()
        try:
            os.makedirs(os.path.join(lib, "14_Tracks"))
            with open(os.path.join(lib, "14_Tracks", "a.md"), "w", encoding="utf-8") as fh:
                fh.write("# resident welcome")
            n = common.copy_required_sources([("14_Tracks/a.md", "welcome.md")], lib, dest)
            self.assertEqual(n, 1)
            with open(os.path.join(dest, "welcome.md"), encoding="utf-8") as fh:
                self.assertEqual(fh.read(), "# resident welcome")
        finally:
            shutil.rmtree(lib)
            shutil.rmtree(dest)

    def test_missing_source_aborts_with_exit_1(self):
        """Audit repro 2026-08-01: renaming resident_welcome.md produced a GREEN
        resident build that shipped MS3 welcome content under the resident nav
        title. A missing required source must abort the build."""
        lib = tempfile.mkdtemp()
        dest = tempfile.mkdtemp()
        try:
            with self.assertRaises(SystemExit) as ctx:
                common.copy_required_sources(
                    [("14_Tracks/RENAMED.md", "welcome.md"),
                     ("14_Tracks/also_gone.md", "rotation.md")],
                    lib, dest, label="resident content",
                )
            self.assertEqual(ctx.exception.code, 1)
        finally:
            shutil.rmtree(lib)
            shutil.rmtree(dest)


class TestCopytreeWithVirtiofsRetry(unittest.TestCase):
    def helper(self):
        helper = getattr(common, "copytree_with_virtiofs_retry", None)
        self.assertIsNotNone(
            helper,
            "common.copytree_with_virtiofs_retry must protect bind-mounted build outputs",
        )
        return helper

    def test_success_copies_normally_without_sleeping(self):
        source = tempfile.mkdtemp()
        destination_root = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, source, ignore_errors=True)
        self.addCleanup(shutil.rmtree, destination_root, ignore_errors=True)
        destination = os.path.join(destination_root, "copied")
        with open(os.path.join(source, "asset.txt"), "w", encoding="utf-8") as handle:
            handle.write("bytes")

        def unexpected_sleep(_seconds):
            self.fail("a successful first copy must not sleep")

        result = self.helper()(source, destination, sleeper=unexpected_sleep)

        self.assertEqual(result, destination)
        with open(os.path.join(destination, "asset.txt"), encoding="utf-8") as handle:
            self.assertEqual(handle.read(), "bytes")

    def test_all_eperm_errors_wait_two_seconds_and_retry_into_partial_tree(self):
        first_error = shutil.Error(
            [
                ("source/a", "destination/a", "[Errno 1] Operation not permitted"),
                ("source/b", "destination/b", PermissionError(errno.EPERM, "denied")),
            ]
        )
        calls = []
        sleeps = []

        def fake_copytree(*args, **kwargs):
            calls.append((args, kwargs))
            if len(calls) == 1:
                raise first_error
            return "destination"

        with mock.patch.object(common.shutil, "copytree", side_effect=fake_copytree):
            result = self.helper()("source", "destination", sleeper=sleeps.append)

        self.assertEqual(result, "destination")
        self.assertEqual(sleeps, [2])
        self.assertEqual(
            calls,
            [
                (("source", "destination"), {}),
                (("source", "destination"), {"dirs_exist_ok": True}),
            ],
        )

    def test_mixed_error_list_propagates_without_sleep_or_retry(self):
        mixed_error = shutil.Error(
            [
                ("source/a", "destination/a", "[Errno 1] Operation not permitted"),
                ("source/b", "destination/b", "[Errno 13] Permission denied"),
            ]
        )
        sleeper = mock.Mock()
        with mock.patch.object(common.shutil, "copytree", side_effect=mixed_error) as copytree:
            with self.assertRaises(shutil.Error) as caught:
                self.helper()("source", "destination", sleeper=sleeper)

        self.assertIs(caught.exception, mixed_error)
        self.assertEqual(copytree.call_count, 1)
        sleeper.assert_not_called()

    def test_eperm_text_in_an_eacces_path_does_not_trigger_retry(self):
        hostile_path_error = shutil.Error(
            [
                (
                    "source/a",
                    "destination/[Errno 1]/a",
                    "[Errno 13] Permission denied: 'destination/[Errno 1]/a'",
                )
            ]
        )
        sleeper = mock.Mock()
        with mock.patch.object(
            common.shutil, "copytree", side_effect=hostile_path_error
        ) as copytree:
            with self.assertRaises(shutil.Error) as caught:
                self.helper()("source", "destination", sleeper=sleeper)

        self.assertIs(caught.exception, hostile_path_error)
        self.assertEqual(copytree.call_count, 1)
        sleeper.assert_not_called()

    def test_second_failure_propagates_unchanged(self):
        first_error = shutil.Error(
            [("source/a", "destination/a", "[Errno 1] Operation not permitted")]
        )
        second_error = shutil.Error(
            [("source/b", "destination/b", "[Errno 1] Operation not permitted")]
        )
        sleeper = mock.Mock()
        with mock.patch.object(
            common.shutil, "copytree", side_effect=[first_error, second_error]
        ) as copytree:
            with self.assertRaises(shutil.Error) as caught:
                self.helper()("source", "destination", sleeper=sleeper)

        self.assertIs(caught.exception, second_error)
        self.assertEqual(copytree.call_count, 2)
        sleeper.assert_called_once_with(2)

    def test_both_bind_mounted_build_copies_use_the_retry_helper(self):
        here = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(here, "build_deploy.py"), encoding="utf-8") as handle:
            ms3_source = handle.read()
        with open(os.path.join(here, "resident_section.py"), encoding="utf-8") as handle:
            resident_source = handle.read()

        self.assertIn(
            'common.copytree_with_virtiofs_retry(_aud, OUT+"/audio")',
            ms3_source,
            "the MS3 Landmark audio tree must use the bounded virtiofs retry",
        )
        self.assertIn(
            "common.copytree_with_virtiofs_retry(MS3, OUT)",
            resident_source,
            "the resident MS3 base tree must use the bounded virtiofs retry",
        )


class TestApplyVerifiedReplacements(unittest.TestCase):
    def test_applies_substitutions_in_order(self):
        out = common.apply_verified_replacements(
            "MS3 Clerkship hub",
            [("MS3 Clerkship", "Resident Rotation"), ("hub", "library")],
        )
        self.assertEqual(out, "Resident Rotation library")

    def test_stale_needle_aborts(self):
        """A reworded spa_index header must FAIL the resident build, not
        silently revert resident branding to MS3 text (audit finding: six
        unverified ix.replace() calls)."""
        with self.assertRaises(SystemExit) as ctx:
            common.apply_verified_replacements(
                "the header was reworded",
                [("old header copy", "resident copy")],
                label="resident index rebrand",
            )
        self.assertEqual(ctx.exception.code, 1)


class TestReproducibility(unittest.TestCase):
    def test_quiz_cache_bust_stable_for_identical_content(self):
        d = tempfile.mkdtemp()
        try:
            qp = os.path.join(d, "quizzes.json")
            with open(qp, "w", encoding="utf-8") as fh:
                fh.write('{"decks":[]}')
            first = common.quiz_cache_bust(qp)
            second = common.quiz_cache_bust(qp)
            self.assertEqual(first, second)
            self.assertEqual(len(first), 12)
        finally:
            shutil.rmtree(d)

    def test_quiz_cache_bust_changes_when_content_changes(self):
        d = tempfile.mkdtemp()
        try:
            qp = os.path.join(d, "quizzes.json")
            with open(qp, "w", encoding="utf-8") as fh:
                fh.write('{"decks":[]}')
            first = common.quiz_cache_bust(qp)
            with open(qp, "w", encoding="utf-8") as fh:
                fh.write('{"decks":[{"t":"new"}]}')
            self.assertNotEqual(first, common.quiz_cache_bust(qp))
        finally:
            shutil.rmtree(d)

    def test_synonym_keys_sorted_for_reproducible_index(self):
        """The synonyms dict was populated by iterating Python sets, so JSON key
        order varied with hash randomization — one of the two sources that made
        identical builds byte-differ."""
        syn = common.build_synonyms()
        self.assertEqual(list(syn.keys()), sorted(syn.keys()))


class TestSharedSnippets(unittest.TestCase):
    MARKER = "/*__SM2_APPLY_GRADE__*/"

    def _page(self, body):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        p = os.path.join(d, "t.html")
        open(p, "w", encoding="utf-8").write(body)
        return p

    def test_marker_is_replaced_with_snippet_body(self):
        p = self._page("<script>var DAY=86400000;\n" + self.MARKER + "\n</script>")
        self.assertTrue(common.inject_shared_snippets(p))
        t = open(p, encoding="utf-8").read()
        self.assertIn("function applyGrade(card, grade, opts)", t)
        self.assertNotIn(self.MARKER, t)

    def test_injection_is_idempotent(self):
        p = self._page("<script>var DAY=86400000;\n" + self.MARKER + "\n</script>")
        common.inject_shared_snippets(p)
        first = open(p, encoding="utf-8").read()
        self.assertFalse(common.inject_shared_snippets(p))
        self.assertEqual(open(p, encoding="utf-8").read(), first)

    def test_phi_snippet_expands_with_short_signature(self):
        p = self._page("<script>\n/*__PHI_HEURISTIC__*/\n</script>")
        self.assertTrue(common.inject_shared_snippets(p))
        t = open(p, encoding="utf-8").read()
        self.assertIn("function looksLikePhi(t){", t)
        self.assertNotIn("/*__PHI_HEURISTIC__*/", t)

    def test_sw_register_snippet_expands_with_short_signature(self):
        p = self._page("<script>\n/*__SW_REGISTER__*/\n</script>")
        self.assertTrue(common.inject_shared_snippets(p))
        t = open(p, encoding="utf-8").read()
        self.assertIn("function registerClerkshipSW(){", t)
        self.assertNotIn("/*__SW_REGISTER__*/", t)

    def test_calib_log_snippet_expands_with_short_signature(self):
        p = self._page("<script>\n/*__CALIB_LOG__*/\n</script>")
        self.assertTrue(common.inject_shared_snippets(p))
        t = open(p, encoding="utf-8").read()
        self.assertIn("function calibLog(evt){", t)
        self.assertNotIn("/*__CALIB_LOG__*/", t)

    def test_phase_policy_snippet_expands_with_short_signature(self):
        p = self._page("<script>\n/*__PHASE_POLICY__*/\n</script>")
        self.assertTrue(common.inject_shared_snippets(p))
        t = open(p, encoding="utf-8").read()
        self.assertIn("function shelfDaysUntil(shelfStr, nowMs){", t)
        self.assertNotIn("/*__PHASE_POLICY__*/", t)

    def test_sess_capsule_snippet_expands_with_short_signature(self):
        p = self._page("<script>\n/*__SESS_CAPSULE__*/\n</script>")
        self.assertTrue(common.inject_shared_snippets(p))
        t = open(p, encoding="utf-8").read()
        self.assertIn("function sessLoad(tool, nowMs){", t)
        self.assertNotIn("/*__SESS_CAPSULE__*/", t)

    def test_fd_state_snippet_expands_with_short_signature(self):
        p = self._page("<script>\n/*__FD_STATE__*/\n</script>")
        self.assertTrue(common.inject_shared_snippets(p))
        t = open(p, encoding="utf-8").read()
        self.assertIn("var FD_STORE='cw_frontdoor_v1';", t)
        self.assertNotIn("/*__FD_STATE__*/", t)

    def test_qr_generator_marker_expands_to_the_exact_local_curator_only_vendor(self):
        marker = "/*__QR_GENERATOR_1_4_4__*/"
        p = self._page("<script>\n%s\n</script>" % marker)
        self.assertTrue(common.inject_shared_snippets(p))
        t = open(p, encoding="utf-8").read()
        self.assertIn("QR Code Generator for JavaScript", t)
        self.assertIn("var qrcode = function()", t)
        self.assertNotIn(marker, t)

    def test_every_frontdoor_snippet_expands(self):
        """All Front Door markers resolve through the frontdoor subdirectory."""
        markers = [
            ("/*__FD_DATA__*/", "function fdEsc("),
            ("/*__FD_ICONS__*/", "function fdIcon(name, opts){"),
            ("/*__FD_EDITION_CATALOG__*/", "var FD_EDITION_CATALOG="),
            ("/*__FD_EDITION_V1_SALVAGE__*/", "var fdEditionV1ValidateForSalvage;"),
            ("/*__FD_TODAY__*/", "function fdTodayProgress("),
            ("/*__FD_DUE__*/", "function fdDueRow("),
            ("/*__FD_SHELL__*/", "function fdKeyAction("),
            ("/*__FD_PATH__*/", "function fdPath("),
            ("/*__FD_LIBRARY__*/", "function fdLibrary("),
            ("/*__FD_READER__*/", "function fdReaderNeighbours("),
            ("/*__FD_SEARCH__*/", "function fdExpandQuery("),
            ("/*__FD_SHEET__*/", "function fdSheet("),
        ]
        for marker, needle in markers:
            p = self._page("<script>\n%s\n</script>" % marker)
            self.assertTrue(common.inject_shared_snippets(p), marker)
            t = open(p, encoding="utf-8").read()
            self.assertIn(needle, t, marker)
            self.assertNotIn(marker, t, marker)

    def test_all_snippet_signatures_are_short_and_unique(self):
        # Whole-line signatures are exact-substring dup-probes (common.py _snippet_signature);
        # long ones silently degrade to no-ops when the file is rewrapped. Cap them.
        sigs = []
        for fname in common.SNIPPET_MARKERS.values():
            body = open(os.path.join(os.path.dirname(common.__file__), fname), encoding="utf-8").read()
            sig = common._snippet_signature(body)
            self.assertIsNotNone(sig, fname)
            self.assertLess(len(sig), 60, "%s signature too long: %r" % (fname, sig))
            sigs.append(sig)
        self.assertEqual(len(sigs), len(set(sigs)), "duplicate snippet signatures")

    def test_snippet_signature_skips_a_long_function_for_a_short_later_one(self):
        long_function = "function unwieldy(" + ("argument," * 12) + "){"
        short_function = "function stableProbe(){}"
        body = "%s\n%s\n" % (long_function, short_function)

        self.assertGreaterEqual(len(long_function), 60)
        self.assertEqual(common._snippet_signature(body), short_function)

    def test_unexpanded_marker_fails_the_page_contract(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        os.makedirs(os.path.join(d, "tools"))
        page = (
            '<a class="skip-link">s</a><div id="root"></div><script>cw_theme'
            + self.MARKER
            + '</script><style>[data-theme="dark"]{}</style>'
            + '<link rel="icon"><!--ifn--><!--hub-->'
        )
        open(os.path.join(d, "tools", "t.html"), "w", encoding="utf-8").write(page)
        failures = common.page_contract_failures(d)
        self.assertTrue(
            any("unexpanded shared-snippet marker" in m for _, ms in failures for m in ms)
        )

    def test_duplicated_marker_fails_the_page_contract(self):
        """A consumer that pastes the marker twice gets two live copies of
        applyGrade() silently defined — worse than the unexpanded-marker case,
        since nothing about it looks broken at a glance. Must hard-fail too.
        """
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        os.makedirs(os.path.join(d, "tools"))
        page = (
            '<a class="skip-link">s</a><div id="root"></div>'
            "<script>cw_theme;var DAY=86400000;\n"
            + self.MARKER + "\n" + self.MARKER
            + '\n</script><style>[data-theme="dark"]{}</style>'
            '<link rel="icon"><!--ifn--><!--hub-->'
        )
        p = os.path.join(d, "tools", "t.html")
        open(p, "w", encoding="utf-8").write(page)
        self.assertTrue(common.inject_shared_snippets(p))

        failures = common.page_contract_failures(d)
        self.assertTrue(
            any("injected more than once" in m for _, ms in failures for m in ms),
            failures,
        )

    # ---- icon sprite (icon_sprite.py, C1) -------------------------------------------------
    _INDEX_OK = (
        '<a class="skip-link">s</a><script>cw_theme</script>'
        '<link rel="stylesheet" href="/clinical-warm.css"><link rel="icon">'
    )

    def _sprite_site(self, index_html, tool_extra=""):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        os.makedirs(os.path.join(d, "tools"))
        open(os.path.join(d, "index.html"), "w", encoding="utf-8").write(index_html)
        open(os.path.join(d, "tools", "t.html"), "w", encoding="utf-8").write(
            '<a class="skip-link">s</a><div id="root"></div><script>cw_theme</script>'
            '<link rel="stylesheet" href="/clinical-warm.css"><link rel="icon"><!--ifn--><!--hub-->' + tool_extra)
        return d

    def _messages(self, d):
        return [m for _, ms in common.page_contract_failures(d) for m in ms]

    def test_index_with_one_sprite_passes(self):
        d = self._sprite_site(self._INDEX_OK + '<svg id="fd-icon-sprite"></svg>')
        self.assertEqual(common.page_contract_failures(d), [])

    def test_a_dark_block_of_its_own_does_not_excuse_a_missing_stylesheet(self):
        # Every page links the shared stylesheet since 2026-12-25 (the Clear look). A tool that
        # ships its own dark palette used to be exempt, which is how eight of them kept the old look.
        d = self._sprite_site(self._INDEX_OK + '<svg id="fd-icon-sprite"></svg>')
        p = os.path.join(d, "tools", "t.html")
        page = open(p, encoding="utf-8").read().replace(
            '<link rel="stylesheet" href="/clinical-warm.css">', '<style>[data-theme="dark"]{}</style>')
        open(p, "w", encoding="utf-8").write(page)
        self.assertEqual(self._messages(d), ["shared design tokens (clinical-warm.css link)"])

    def test_index_without_sprite_fails(self):
        d = self._sprite_site(self._INDEX_OK)
        self.assertTrue(any("exactly one icon sprite" in m for m in self._messages(d)))

    def test_index_with_two_sprites_fails(self):
        d = self._sprite_site(self._INDEX_OK + '<svg id="fd-icon-sprite"></svg>' * 2)
        self.assertTrue(any("found 2" in m for m in self._messages(d)))

    def test_unexpanded_sprite_marker_fails_on_any_page(self):
        d = self._sprite_site(self._INDEX_OK + '<svg id="fd-icon-sprite"></svg>',
                              tool_extra="<!--fd-icon-sprite-->")
        self.assertTrue(any("unexpanded icon sprite marker" in m for m in self._messages(d)))


class TestIconSprite(unittest.TestCase):
    """icon_sprite.py: the build step that turns the vendored Lucide subset into <symbol>s."""

    def setUp(self):
        import icon_sprite
        self.mod = icon_sprite
        self.data = icon_sprite.load_icons()

    def test_render_is_deterministic_and_order_independent(self):
        a = self.mod.render_sprite(self.data)
        shuffled = dict(self.data)
        shuffled["icons"] = dict(reversed(list(self.data["icons"].items())))
        self.assertEqual(a, self.mod.render_sprite(self.data))
        self.assertEqual(a, self.mod.render_sprite(shuffled))

    def test_one_symbol_per_glyph_with_verbatim_body(self):
        out = self.mod.render_sprite(self.data)
        for name, entry in self.data["icons"].items():
            self.assertEqual(out.count('<symbol id="ic-%s"' % name), 1, name)
            self.assertIn('viewBox="0 0 24 24">%s</symbol>' % entry["body"], out)
        self.assertEqual(out.count("<symbol "), len(self.data["icons"]))

    def test_sprite_is_hidden_and_inert(self):
        out = self.mod.render_sprite(self.data)
        head = out[:out.index("<!--")]
        for attr in ('id="fd-icon-sprite"', 'aria-hidden="true"', 'focusable="false"',
                     'width="0"', 'height="0"', "position:absolute"):
            self.assertIn(attr, head)
        self.assertNotRegex(out, r"<script|\son[a-z]+=|<title|#[0-9a-fA-F]{3,6}\b")

    def test_licence_notices_are_verbatim_and_comment_safe(self):
        out = self.mod.render_sprite(self.data)
        lic = open(os.path.join(os.path.dirname(self.mod.__file__), "vendor",
                                "lucide-static-1.54.0.LICENSE"), encoding="utf-8").read()
        self.assertIn(self.mod._ISC, lic)
        self.assertIn(self.mod._MIT, lic)
        comment = out[out.index("<!--") + 4:out.index("-->")]
        self.assertIn(self.mod._ISC, comment)
        self.assertIn(self.mod._MIT, comment)
        self.assertIn("lucide-static@1.54.0", comment)
        self.assertNotIn("--", comment)
        self.assertEqual(out.count("-->"), 1)

    def test_inject_requires_exactly_one_marker(self):
        sprite = self.mod.render_sprite(self.data)
        ok = self.mod.inject_sprite_text("<body><!--fd-icon-sprite--><main></main>", sprite)
        self.assertEqual(ok, "<body>%s<main></main>" % sprite)
        for bad in ("<body></body>", "<!--fd-icon-sprite--><!--fd-icon-sprite-->"):
            with self.assertRaises(self.mod.SpriteError):
                self.mod.inject_sprite_text(bad, sprite)
        with self.assertRaises(self.mod.SpriteError):
            self.mod.inject_sprite_text(ok + "<!--fd-icon-sprite-->", sprite)

    def test_rejects_markup_that_is_not_plain_shapes(self):
        bad = dict(self.data)
        bad["icons"] = {"sun": {"body": '<path d="M0 0"/><script>x</script>', "feather": False}}
        with self.assertRaises(self.mod.SpriteError):
            self.mod.render_sprite(bad)
        bad["icons"] = {"Bad Name": {"body": '<path d="M0 0"/>', "feather": False}}
        with self.assertRaises(self.mod.SpriteError):
            self.mod.render_sprite(bad)


class TestServiceWorkerEmission(unittest.TestCase):
    def _site(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d, True)
        os.makedirs(os.path.join(d, "tools"))
        os.makedirs(os.path.join(d, "audio"))
        open(os.path.join(d, "index.html"), "w").write("<!doctype html>x")
        open(os.path.join(d, "nav.json"), "w").write("[]")
        open(os.path.join(d, "tools", "t.html"), "w").write("<!doctype html>t")
        open(os.path.join(d, "audio", "a.m4a"), "w").write("fake-lfs-bytes")
        open(os.path.join(d, "tool-governance.json"), "w").write(
            '{"revision": "aaaaaaa"}'
        )
        return d

    def test_emits_precache_excluding_media_with_root_mapping(self):
        d = self._site()
        common.emit_service_worker(d)
        sw = open(os.path.join(d, "sw.js"), encoding="utf-8").read()
        pre = json.loads(sw.split("/*__PRECACHE_START__*/")[1].split("/*__PRECACHE_END__*/")[0])
        self.assertIn("/", pre)
        self.assertNotIn("/index.html", pre)
        self.assertIn("/nav.json", pre)
        self.assertIn("/tools/t.html", pre)
        self.assertTrue(all("/audio/" not in p for p in pre))
        self.assertNotIn("/sw.js", pre)
        self.assertIn("CW_OFFLINE_VERIFY", sw)
        self.assertIn("offlineVerifyUrls", sw)

    def test_version_is_deterministic_and_media_independent(self):
        d = self._site()
        common.emit_service_worker(d)
        v1 = open(os.path.join(d, "sw.js")).read().split("VERSION='")[1].split("'")[0]
        open(os.path.join(d, "audio", "a.m4a"), "w").write("different-bytes")
        common.emit_service_worker(d)
        v2 = open(os.path.join(d, "sw.js")).read().split("VERSION='")[1].split("'")[0]
        self.assertEqual(v1, v2)
        open(os.path.join(d, "nav.json"), "w").write("[1]")
        common.emit_service_worker(d)
        v3 = open(os.path.join(d, "sw.js")).read().split("VERSION='")[1].split("'")[0]
        self.assertNotEqual(v1, v3)

    def test_budget_failure_and_kill_mode(self):
        d = self._site()
        # One byte over the budget, so the fixture keeps failing whatever the budget is.
        over = common.SW_PRECACHE_BUDGET_BYTES + 1
        open(os.path.join(d, "big.json"), "wb").write(b"0" * over)
        with self.assertRaises(SystemExit):
            common.emit_service_worker(d)
        os.remove(os.path.join(d, "big.json"))
        common.emit_service_worker(d, kill=True)
        self.assertIn("var KILL=true;", open(os.path.join(d, "sw.js")).read())

    def test_budget_is_raised_value_and_matches_static_check(self):
        """The precache budget is enforced twice: by the emitter here and again by
        check-static-site.mjs on the built site. If the two disagree, a build passes one and
        fails the other. Pinned at 12 MiB by the owner's decision of 2026-12-19 (was 11 MiB from
        2026-11-22)."""
        self.assertEqual(common.SW_PRECACHE_BUDGET_BYTES, 12 * 1024 * 1024)
        mjs = open(os.path.join(os.path.dirname(os.path.abspath(common.__file__)),
                                "check-static-site.mjs"), encoding="utf-8").read()
        found = re.findall(r"const SW_PRECACHE_BUDGET_BYTES = (\d+) \* 1024 \* 1024;", mjs)
        self.assertEqual(found, ["12"])

    def test_tool_governance_excluded_and_version_stable_across_revision_changes(self):
        """tool-governance.json embeds current_revision() = git rev-parse HEAD, so
        every commit (docs-only included) would otherwise change its bytes and
        churn VERSION for every learner. It must be excluded from PRECACHE and
        from the VERSION hash — same treatment as sw.js/robots.txt/404.html. It
        is already served max-age=0,must-revalidate via _headers, so precaching
        it buys no offline value anyway."""
        d = self._site()
        common.emit_service_worker(d)
        sw1 = open(os.path.join(d, "sw.js"), encoding="utf-8").read()
        v1 = sw1.split("VERSION='")[1].split("'")[0]
        pre1 = json.loads(sw1.split("/*__PRECACHE_START__*/")[1].split("/*__PRECACHE_END__*/")[0])
        self.assertNotIn("/tool-governance.json", pre1)

        open(os.path.join(d, "tool-governance.json"), "w").write(
            '{"revision": "bbbbbbb"}'
        )
        common.emit_service_worker(d)
        sw2 = open(os.path.join(d, "sw.js"), encoding="utf-8").read()
        v2 = sw2.split("VERSION='")[1].split("'")[0]
        pre2 = json.loads(sw2.split("/*__PRECACHE_START__*/")[1].split("/*__PRECACHE_END__*/")[0])
        self.assertEqual(v1, v2)
        self.assertNotIn("/tool-governance.json", pre2)

    def test_faculty_curator_and_share_card_are_not_precached(self):
        """D-2026-11-29-01: the faculty edition builder and the social-preview image are kept
        out of the offline cache. The match is on the exact path: a learner tool sitting next to
        the curator, and an ordinary PNG at the root, are still precached, so the rule cannot
        widen into dropping a whole directory or file type."""
        d = self._site()
        open(os.path.join(d, "tools", "rotation-curator.html"), "w").write("<!doctype html>c")
        open(os.path.join(d, "og-card.png"), "wb").write(b"\x89PNG-card")
        open(os.path.join(d, "icon.png"), "wb").write(b"\x89PNG-icon")
        os.makedirs(os.path.join(d, "illustrations"))
        open(os.path.join(d, "illustrations", "og-card.png"), "wb").write(b"\x89PNG-art")
        common.emit_service_worker(d)
        sw = open(os.path.join(d, "sw.js"), encoding="utf-8").read()
        pre = json.loads(sw.split("/*__PRECACHE_START__*/")[1].split("/*__PRECACHE_END__*/")[0])
        self.assertNotIn("/tools/rotation-curator.html", pre)
        self.assertNotIn("/og-card.png", pre)
        self.assertIn("/tools/t.html", pre)
        self.assertIn("/icon.png", pre)
        self.assertIn("/illustrations/og-card.png", pre)

    def test_every_precache_url_resolves_to_a_servable_file(self):
        """Regression for the 2026-10-16 P0: /_headers was precached, Netlify serves it
        as 404, cache.addAll() rejected and the worker never installed on either site.
        Every PRECACHE URL must map to a real file in the built site that Netlify will
        actually serve -- never a Netlify control file and never a dot-path."""
        d = self._site()
        open(os.path.join(d, "_headers"), "w").write("/*\n  X-Frame-Options: DENY\n")
        open(os.path.join(d, "_redirects"), "w").write("/old /new 301\n")
        open(os.path.join(d, "netlify.toml"), "w").write("[build]\n")
        os.makedirs(os.path.join(d, ".cache"))
        open(os.path.join(d, ".cache", "x.json"), "w").write("{}")
        open(os.path.join(d, ".DS_Store"), "w").write("x")
        common.emit_service_worker(d)
        sw = open(os.path.join(d, "sw.js"), encoding="utf-8").read()
        pre = json.loads(sw.split("/*__PRECACHE_START__*/")[1].split("/*__PRECACHE_END__*/")[0])
        for reserved in ("/_headers", "/_redirects", "/netlify.toml", "/.cache/x.json",
                         "/.DS_Store"):
            self.assertNotIn(reserved, pre)
        self.assertTrue(pre, "precache list should not be empty")
        for url in pre:
            rel = "index.html" if url == "/" else url[1:]
            self.assertTrue(os.path.isfile(os.path.join(d, rel)),
                            "precache URL does not resolve in the built site: " + url)
            self.assertNotIn(rel, common.SW_NETLIFY_RESERVED_ROOT_NAMES)
            self.assertFalse(any(s.startswith(".") for s in rel.split("/")), url)

    def test_template_anchor_repeated_fails_loudly(self):
        """A future template edit that repeats a substitution anchor (e.g. two
        `VERSION='__VERSION__';` lines) must fail loudly rather than silently
        substituting only the first occurrence and shipping a broken sw.js."""
        d = self._site()
        template_path = os.path.join(
            os.path.dirname(os.path.abspath(common.__file__)), common.SW_TEMPLATE_NAME
        )
        original = open(template_path, encoding="utf-8").read()
        self.addCleanup(lambda: open(template_path, "w", encoding="utf-8").write(original))
        open(template_path, "w", encoding="utf-8").write(
            original + "\nvar VERSION='__VERSION__';\n"
        )
        with self.assertRaises(AssertionError):
            common.emit_service_worker(d)


class TestPreviewHeaders(unittest.TestCase):
    """Deploy-preview CSP widening for the Netlify Drawer (issue #430).

    Netlify injects `/.netlify/scripts/cdp` into deploy-preview HTML; its drawer
    frames https://app.netlify.com/, which `frame-src 'self'` blocks. The fix
    widens frame-src in the `deploy-preview` CONTEXT only. The contract these
    tests defend is asymmetric: the preview allowance is a convenience, the
    production CSP staying byte-identical is not.
    """

    SAMPLE = (
        "/*\n"
        "  X-Content-Type-Options: nosniff\n"
        "  Content-Security-Policy: default-src 'self'; img-src 'self' data:; "
        "script-src 'self' 'unsafe-inline'; frame-src 'self'; "
        "frame-ancestors 'self' https://clerkship-faculty-attest.netlify.app\n"
        "/*.html\n"
        "  Cache-Control: public, max-age=0, must-revalidate\n"
    )

    @staticmethod
    def _write(path, text):
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)

    @staticmethod
    def _read(path):
        with open(path, encoding="utf-8") as fh:
            return fh.read()

    # ---- contexts that must change nothing -------------------------------

    def test_production_context_is_byte_identical(self):
        self.assertEqual(common.preview_headers(self.SAMPLE, "production"), self.SAMPLE)

    def test_empty_context_is_byte_identical(self):
        """A local build (and any build Netlify did not label) sees CONTEXT=''."""
        self.assertEqual(common.preview_headers(self.SAMPLE, ""), self.SAMPLE)

    def test_branch_deploy_context_is_byte_identical(self):
        self.assertEqual(common.preview_headers(self.SAMPLE, "branch-deploy"), self.SAMPLE)

    def test_unknown_context_is_byte_identical(self):
        """Fail closed on a context nobody anticipated: leave the CSP alone."""
        self.assertEqual(common.preview_headers(self.SAMPLE, "deploy_preview"), self.SAMPLE)
        self.assertEqual(common.preview_headers(self.SAMPLE, "DEPLOY-PREVIEW"), self.SAMPLE)

    # ---- the preview rewrite ---------------------------------------------

    def test_deploy_preview_widens_frame_src_only(self):
        out = common.preview_headers(self.SAMPLE, "deploy-preview")
        before = self.SAMPLE.split("\n")
        after = out.split("\n")
        self.assertEqual(len(before), len(after))
        changed = [i for i, (b, a) in enumerate(zip(before, after)) if b != a]
        self.assertEqual(len(changed), 1, "exactly one line may change")
        line = after[changed[0]]
        self.assertIn("Content-Security-Policy:", line)
        self.assertIn("frame-src 'self' https://app.netlify.com;", line)
        # Every other directive on that line survives untouched.
        self.assertEqual(
            before[changed[0]].replace(
                "frame-src 'self';", "frame-src 'self' https://app.netlify.com;"
            ),
            line,
        )

    def test_deploy_preview_leaves_other_directives_alone(self):
        out = common.preview_headers(self.SAMPLE, "deploy-preview")
        for directive in (
            "default-src 'self';",
            "img-src 'self' data:;",
            "script-src 'self' 'unsafe-inline';",
            "frame-ancestors 'self' https://clerkship-faculty-attest.netlify.app",
        ):
            self.assertIn(directive, out)
        self.assertIn("  X-Content-Type-Options: nosniff\n", out)
        self.assertIn("/*.html\n  Cache-Control: public, max-age=0, must-revalidate\n", out)
        self.assertEqual(out.count("https://app.netlify.com"), 1)

    def test_only_the_csp_line_is_rewritten(self):
        """A `frame-src 'self';` outside the CSP line must not be touched.

        Netlify's _headers format allows arbitrary header names, so the literal
        token can legitimately appear elsewhere. Scoping the rewrite to the CSP
        line is what makes "only the frame-src directive changed" checkable
        rather than hopeful.
        """
        decoy = self.SAMPLE + "  X-Note: frame-src 'self'; not a policy\n"
        out = common.preview_headers(decoy, "deploy-preview")
        self.assertIn("  X-Note: frame-src 'self'; not a policy\n", out)
        self.assertEqual(out.count("https://app.netlify.com"), 1)

    def test_is_idempotent(self):
        once = common.preview_headers(self.SAMPLE, "deploy-preview")
        twice = common.preview_headers(once, "deploy-preview")
        self.assertEqual(once, twice)
        self.assertEqual(twice.count("https://app.netlify.com"), 1)

    # ---- drift must fail loudly, never silently no-op --------------------

    def test_missing_csp_line_raises(self):
        with self.assertRaises(ValueError):
            common.preview_headers("/*\n  X-Content-Type-Options: nosniff\n", "deploy-preview")

    def test_changed_frame_src_shape_raises(self):
        drifted = self.SAMPLE.replace("frame-src 'self';", "frame-src 'self' https://example.org;")
        with self.assertRaises(ValueError):
            common.preview_headers(drifted, "deploy-preview")

    def test_drift_still_cannot_affect_production(self):
        """The loud failure above is preview-scoped; production returns early."""
        drifted = self.SAMPLE.replace("frame-src 'self';", "frame-src 'self' https://example.org;")
        self.assertEqual(common.preview_headers(drifted, "production"), drifted)

    # ---- the REAL payload, not just a fixture ----------------------------

    def _learner_headers_literal(self):
        """The `_headers` payload as build_deploy.py actually writes it.

        Extracted the same way tests/faculty-console-handler.test.mjs extracts
        it, so this test reads the shipped string rather than a copy of it: a
        fixture-only test would keep passing while the real CSP drifted out from
        under the transform (docs/SILENT_SHRINK_CHECKLIST.md).
        """
        here = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(here, "build_deploy.py"), encoding="utf-8") as fh:
            src = fh.read()
        match = re.search(
            r'open\(OUT\+"/_headers","w",encoding="utf-8"\)\.write\(("(?:\\.|[^"\\])*")\)',
            src,
        )
        self.assertIsNotNone(
            match, "the learner _headers payload must remain a statically-inspectable literal"
        )
        return ast.literal_eval(match.group(1))

    def test_real_learner_payload_is_untouched_in_production(self):
        payload = self._learner_headers_literal()
        self.assertEqual(common.preview_headers(payload, "production"), payload)
        self.assertEqual(common.preview_headers(payload, ""), payload)
        self.assertNotIn("app.netlify.com", payload)

    def test_real_learner_payload_is_widened_on_a_preview(self):
        payload = self._learner_headers_literal()
        out = common.preview_headers(payload, "deploy-preview")
        self.assertNotEqual(out, payload)
        self.assertIn("frame-src 'self' https://app.netlify.com;", out)
        self.assertEqual(out.count("https://app.netlify.com"), 1)
        self.assertEqual(
            payload.replace("frame-src 'self';", "frame-src 'self' https://app.netlify.com;"),
            out,
        )

    # ---- the file-level wrapper ------------------------------------------

    def test_apply_writes_only_when_the_text_changed(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        path = os.path.join(d, "_headers")
        self._write(path, self.SAMPLE)

        self.assertFalse(common.apply_preview_headers(d, context="production"))
        self.assertEqual(self._read(path), self.SAMPLE)

        self.assertTrue(common.apply_preview_headers(d, context="deploy-preview"))
        widened = self._read(path)
        self.assertIn("frame-src 'self' https://app.netlify.com;", widened)

        # Second pass over an already-widened file (the resident build's case).
        self.assertFalse(common.apply_preview_headers(d, context="deploy-preview"))
        self.assertEqual(self._read(path), widened)

    def test_apply_reads_context_from_the_environment_by_default(self):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        path = os.path.join(d, "_headers")
        self._write(path, self.SAMPLE)
        previous = os.environ.get("CONTEXT")

        def _restore():
            if previous is None:
                os.environ.pop("CONTEXT", None)
            else:
                os.environ["CONTEXT"] = previous

        self.addCleanup(_restore)
        os.environ["CONTEXT"] = "deploy-preview"
        self.assertTrue(common.apply_preview_headers(d))
        self.assertIn("app.netlify.com", self._read(path))

    # ---- the wiring itself ------------------------------------------------

    def test_build_deploy_applies_the_transform_after_writing_headers(self):
        """Source-text pin: the wiring cannot be dropped and leave the unit green.

        preview_headers() is pure, so every behavioural test above would still
        pass with the call deleted from the build. This is the test that fails
        when #430 quietly comes back.
        """
        here = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(here, "build_deploy.py"), encoding="utf-8") as fh:
            src = fh.read()
        write_at = src.find('open(OUT+"/_headers","w",encoding="utf-8").write(')
        apply_at = src.find("common.apply_preview_headers(OUT")
        self.assertNotEqual(write_at, -1, "build_deploy.py must still write _headers")
        self.assertNotEqual(
            apply_at, -1, "build_deploy.py must apply the deploy-preview CSP widening (#430)"
        )
        self.assertLess(write_at, apply_at, "the widening must run AFTER the _headers write")

    def test_resident_build_applies_the_transform_too(self):
        """The resident site inherits _headers through copytree; it re-applies
        the transform anyway, so the preview allowance cannot vanish with a
        future change to how the resident build produces the file."""
        here = os.path.dirname(os.path.abspath(__file__))
        with open(os.path.join(here, "resident_section.py"), encoding="utf-8") as fh:
            src = fh.read()
        copytree_at = src.find("common.copytree_with_virtiofs_retry(MS3, OUT)")
        apply_at = src.find("common.apply_preview_headers(OUT")
        self.assertNotEqual(copytree_at, -1)
        self.assertNotEqual(
            apply_at, -1, "resident_section.py must apply the deploy-preview CSP widening (#430)"
        )
        self.assertLess(copytree_at, apply_at)


class DraftTreesFlagTest(unittest.TestCase):
    """Safety-drawer draft trees render only on a deploy preview (2026-10-10 spec §4.7)."""
    SHELL = "a\nvar FD_DRAFT_TREES=false;\nb"

    def test_a_deploy_preview_turns_the_flag_on(self):
        self.assertIn("var FD_DRAFT_TREES=true;",
                      common.apply_draft_trees_flag(self.SHELL, "deploy-preview"))

    def test_production_and_branch_deploys_stay_byte_identical(self):
        for context in ("production", "branch-deploy", "dev", ""):
            self.assertEqual(common.apply_draft_trees_flag(self.SHELL, context), self.SHELL, context)

    def test_a_missing_or_duplicated_needle_fails_the_build(self):
        for text in ("no needle here", self.SHELL + self.SHELL):
            with self.assertRaises(ValueError):
                common.apply_draft_trees_flag(text, "production")

    def test_the_real_shell_carries_the_needle_exactly_once(self):
        path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "spa_index.html")
        with open(path, encoding="utf-8") as fh:
            self.assertEqual(fh.read().count(common.DRAFT_TREES_NEEDLE), 1)


class TestOutcomesFlag(unittest.TestCase):
    """CLERKSHIP_OUTCOMES (L8 outcomes design, DRAFT): default off, fail closed."""

    PAGE = ("<html><head><title>t</title></head><body><script>"
            "function cwOutcomeTally(evt){}</script></body></html>")

    def _page(self, text):
        d = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, d)
        p = os.path.join(d, "tool.html")
        with open(p, "w", encoding="utf-8") as fh:
            fh.write(text)
        return d, p

    def test_default_is_off_and_production_takes_the_default(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("CLERKSHIP_OUTCOMES", None)
            self.assertEqual(common.outcomes_mode(), "off")
            self.assertFalse(common.outcomes_enabled())
        # The build reads the env, never a hard-coded True.
        src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "build_deploy.py"),
                   encoding="utf-8").read()
        self.assertIn("_OUTCOMES = common.outcomes_enabled()", src)
        self.assertIn("inject_outcomes=_OUTCOMES", src)

    def test_invalid_value_raises(self):
        with mock.patch.dict(os.environ, {"CLERKSHIP_OUTCOMES": "maybe"}):
            with self.assertRaises(ValueError):
                common.outcomes_mode()

    def test_on_value(self):
        with mock.patch.dict(os.environ, {"CLERKSHIP_OUTCOMES": " ON "}):
            self.assertTrue(common.outcomes_enabled())

    def test_disabled_never_stamps(self):
        d, p = self._page(self.PAGE)
        self.assertFalse(common.apply_outcomes_flag(p))
        self.assertFalse(common.apply_outcomes_flag(p, enabled=False))
        self.assertEqual(common.outcomes_flag_leaks(d), [])

    def test_enabled_stamps_once_and_only_tally_pages(self):
        d, p = self._page(self.PAGE)
        self.assertTrue(common.apply_outcomes_flag(p, enabled=True))
        self.assertFalse(common.apply_outcomes_flag(p, enabled=True))
        text = open(p, encoding="utf-8").read()
        self.assertEqual(text.count(common.OUTCOMES_FLAG_TAG), 1)
        self.assertEqual(common.outcomes_flag_leaks(d), ["tool.html"])
        _, q = self._page("<html><head></head><body>no tally</body></html>")
        self.assertFalse(common.apply_outcomes_flag(q, enabled=True))

    def test_tally_marker_follows_calib_log_marker(self):
        keys = list(common.SNIPPET_MARKERS)
        self.assertLess(keys.index("/*__CALIB_LOG__*/"), keys.index("/*__OUTCOME_TALLY__*/"))

    def test_injected_calib_log_carries_the_tally(self):
        _, p = self._page("<html><head></head><body><script>/*__CALIB_LOG__*/</script></body></html>")
        common.inject_shared_snippets(p)
        text = open(p, encoding="utf-8").read()
        self.assertIn("function calibLog(", text)
        self.assertIn("function cwOutcomeTally(", text)
        self.assertNotIn("/*__OUTCOME_TALLY__*/", text)
        self.assertNotIn(common.OUTCOMES_FLAG_TAG, text)


class TestPrePostFlag(unittest.TestCase):
    """CLERKSHIP_PREPOST (L8 outcomes design, DRAFT): default off, fail closed."""

    SHELL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "spa_index.html")

    def test_default_is_off_and_production_takes_the_default(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("CLERKSHIP_PREPOST", None)
            self.assertEqual(common.prepost_mode(), "off")
            self.assertFalse(common.prepost_enabled())
        src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "build_deploy.py"),
                   encoding="utf-8").read()
        self.assertIn("_PREPOST=common.prepost_enabled()", src)
        self.assertIn("common.apply_prepost_marker(_spa_t,_PREPOST)", src)

    def test_invalid_value_raises(self):
        with mock.patch.dict(os.environ, {"CLERKSHIP_PREPOST": "yes"}):
            with self.assertRaises(ValueError):
                common.prepost_mode()

    def test_the_real_shell_carries_the_marker_once_and_is_not_a_shared_snippet(self):
        with open(self.SHELL_PATH, encoding="utf-8") as fh:
            self.assertEqual(fh.read().count(common.PREPOST_MARKER), 1)
        self.assertNotIn(common.PREPOST_MARKER, common.SNIPPET_MARKERS)

    def test_off_expands_to_nothing_on_expands_to_the_snippet(self):
        with open(self.SHELL_PATH, encoding="utf-8") as fh:
            shell = fh.read()
        off = common.apply_prepost_marker(shell)
        self.assertNotIn(common.PREPOST_MARKER, off)
        self.assertNotIn(common.PREPOST_SIGNATURE, off)
        self.assertNotIn("cw_prepost_v1", off)
        on = common.apply_prepost_marker(shell, enabled=True)
        self.assertEqual(on.count(common.PREPOST_SIGNATURE), 1)
        self.assertIn("function fdPrepostHandleClick(", on)

    def test_missing_or_duplicated_marker_fails_closed(self):
        for text in ("no marker", common.PREPOST_MARKER * 2):
            with self.assertRaises(ValueError):
                common.apply_prepost_marker(text)

    def test_snippet_never_transmits(self):
        with open(common.PREPOST_SNIPPET, encoding="utf-8") as fh:
            body = fh.read()
        for forbidden in ("sendBeacon", "XMLHttpRequest", "cwAnalytics", "method:'POST'",
                          'method:"POST"', "sessionStorage", "document.cookie"):
            self.assertNotIn(forbidden, body)
        # Its only network call is the same-origin GET of the forms file.
        self.assertEqual(re.findall(r"fetch\(([^)]*)\)", body), ["'prepost_forms.json'"])



if __name__ == "__main__":
    unittest.main(verbosity=2)
