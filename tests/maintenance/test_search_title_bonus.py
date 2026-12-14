"""The search title bonus is plural-insensitive, in the gate and in the learner's SPA alike.

Real miss this pins (#1258's CI, 2026-12-09): `psychotherapy` did not earn the +25 title
bonus on the overview titled "Psychotherapies at a Glance", because the bonus was a bare
substring test. On body text alone the overview tied t_anxiety.md for third on the resident
build and lost the tie, so the search-quality gate failed on a PR that never touched search.
"""

import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SITE_BUILD = ROOT / "13_Faculty_Resources" / "_automation" / "site_build"
sys.path.insert(0, str(SITE_BUILD))

import check_search_quality as gate  # noqa: E402


def tiny_index():
    """Two pages with identical body evidence for the query; only the titles differ."""
    return {
        "n": 2,
        "avgLen": 100,
        "df": {"psychotherapy": 2},
        "postings": {"psychotherapy": [[0, 3], [1, 3]]},
        "synonyms": {},
        "docs": [
            {"t": "Anxiety/Trauma/OCD", "f": "t_anxiety.md", "L": 100},
            {"t": "Psychotherapies at a Glance", "f": "psychotherapy.md", "L": 100},
        ],
    }


class TitleBonus(unittest.TestCase):
    def test_plural_title_earns_the_bonus(self):
        results = gate.run_search(tiny_index(), "psychotherapy")
        self.assertEqual(results[0]["f"], "psychotherapy.md")
        self.assertGreaterEqual(results[0]["score"] - results[1]["score"], 25)

    def test_known_miss_substring_only_rule_ties(self):
        """The old rule gives no bonus here: both pages score the same, so order is luck."""
        results = gate.run_search(tiny_index(), "psychotherapy")
        old = [r["score"] - (25 if "psychotherapy" in r["t"].lower() else 0) for r in results]
        self.assertNotIn("psychotherapy", "psychotherapies at a glance")
        self.assertAlmostEqual(min(old), max(old) - 25)

    def test_whole_words_only(self):
        self.assertEqual(gate.singular_words("Psychotherapies at a Glance"), "psychotherapy at a glance")
        self.assertEqual(gate.singular_words("Class notes"), "class note")
        # "cat" must not earn the bonus on "Communication" by folding.
        self.assertNotIn(" cat ", " " + gate.singular_words("Communication skills") + " ")

    def test_spa_mirror_folds_the_same_way(self):
        spa = (SITE_BUILD / "spa_index.html").read_text(encoding="utf-8")
        self.assertIn("function singularWords(s)", spa)
        self.assertIn("w.length>4 && /ies$/.test(w)) return w.slice(0,-3)+'y'", spa)
        self.assertIn("w.length>3 && /s$/.test(w) && !/ss$/.test(w)) return w.slice(0,-1)", spa)
        self.assertIn("(' '+singularWords(tl)+' ').indexOf(qs)>=0", spa)


if __name__ == "__main__":
    unittest.main()
