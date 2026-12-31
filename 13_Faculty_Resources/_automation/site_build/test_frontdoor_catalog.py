#!/usr/bin/env python3
"""Contract tests for the site-specific Front Door catalog projection."""
import copy
import json
import os
import subprocess
import sys
import tempfile
import unittest
import warnings


HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import common  # noqa: E402
from frontdoor_catalog import (  # noqa: E402
    DATA_DEFAULTS,
    assert_catalog_resolver_injected,
    build_frontdoor_payload,
    inject_frontdoor_payload,
    reachable_refs,
)


REVISION = "1234567890abcdef1234567890abcdef12345678"
ROTATION_PROJECTION = {
    "schemaVersion": 1, "audience": "ms3", "revision": "sha256-" + "A" * 43,
    "projectionDigest": "sha256-" + "B" * 43, "rotationEditionV2": "disabled",
    "selectionKeys": [], "resolutionRecords": [], "blockedKeys": [],
}


RESIDENT_EXTRAS = [
    "rp-agitation.html",
    "rp-brief-psych.html",
    "rp-canon-quiz.html",
    "rp-post-event-huddle.html",
    "systems_medlegal.md",
    "cl_reference.md",
    "rotation.md",
    "supervision_teaching.md",
    "adv_psychopharm.md",
    "canon_200.md",
]


DEFAULT_GOVERNANCE = {"status": "reviewed", "riskKind": "general", "riskLevel": "low"}
PRACTICE_IDS = [
    "training-briefing",
    "workshop-equipment-checkout",
    "community-event-handoff",
]


def _catalog(refs, governance_by_ref=None):
    """Final-nav-shaped catalog fixture; titles/kinds live here, never in curriculum."""
    governance_by_ref = governance_by_ref or {}
    return [{"section": "Library", "items": [
        {"f": ref, "t": "Title for " + ref,
         "k": "tool" if ref.endswith(".html") else "md",
         "governance": copy.deepcopy(governance_by_ref.get(ref, DEFAULT_GOVERNANCE))}
        for ref in refs
    ]}]


def _practice_packs():
    return [
        {
            "id": "training-briefing", "title": "Training-room briefing",
            "snapshot": [
                "A facilitator asks you to prepare a two-minute update from a shared brief.",
                "The update has a named owner and a scheduled review time.",
            ],
            "change": "A source note is now marked unconfirmed.",
            "statements": [
                {"id": "review-time", "text": "The scheduled review time has not changed."},
                {"id": "source-status", "text": "Every source in the brief is confirmed."},
                {"id": "verification-owner", "text": "The person responsible for checking the source note is clear."},
            ],
            "supervisorQuestions": [
                {"id": "name-uncertainty", "text": "Which uncertainty should I name in the update?"},
                {"id": "confirm-owner", "text": "Who should confirm the source note?"},
                {"id": "prepare-review", "text": "What should I prepare before we review it together?"},
            ],
        },
        {
            "id": "workshop-equipment-checkout", "title": "Workshop equipment checkout",
            "snapshot": [
                "A workshop kit has a named setup owner.",
                "The delivery window is listed on the shared schedule.",
            ],
            "change": "The delivery window moves to after the setup owner leaves.",
            "statements": [
                {"id": "setup-owner", "text": "The setup owner is still named."},
                {"id": "delivery-window", "text": "The kit will arrive during the original delivery window."},
                {"id": "new-time-owner", "text": "The person who will receive the kit at the new time is clear."},
            ],
            "supervisorQuestions": [
                {"id": "handoff-owner", "text": "Who should own the handoff at the new time?"},
                {"id": "plan-parts", "text": "Which parts of the original plan still hold?"},
                {"id": "confirm-before-start", "text": "What needs confirmation before the workshop starts?"},
            ],
        },
        {
            "id": "community-event-handoff", "title": "Community event handoff",
            "snapshot": [
                "A volunteer says the welcome table is set up.",
                "One volunteer owns the remaining setup checklist.",
            ],
            "change": "The accessibility signs have not arrived.",
            "statements": [
                {"id": "table-status", "text": "The welcome table is set up."},
                {"id": "item-status", "text": "Every setup item has arrived."},
                {"id": "sign-owner", "text": "The person who will obtain the signs is clear."},
            ],
            "supervisorQuestions": [
                {"id": "remaining-owner", "text": "Who should own the remaining setup?"},
                {"id": "handoff-check", "text": "Which part of the handoff needs confirmation?"},
                {"id": "opening-check", "text": "What should be checked before the event opens?"},
            ],
        },
    ]


def _app_pathway():
    return {
        "intro": "Choose the starting route that fits what you want to revisit.",
        "practicePacks": _practice_packs(),
        "bridges": {
            "pa": {
                "name": "PA psychiatry bridge", "summary": "First route",
                "refs": ["shared-%02d.md" % number for number in range(1, 9)],
                "selfCheck": {"prompt": "Choose a private next step.",
                              "actions": ["revisit", "supervisor", "another"]},
            },
            "pmhnp": {
                "name": "PMHNP medical-systems bridge", "summary": "Second route",
                "refs": ["shared-%02d.md" % number for number in range(9, 17)],
                "selfCheck": {"prompt": "Choose a private next step.",
                              "actions": ["revisit", "supervisor", "another"]},
            },
        },
        "activities": [
            {"id": activity_id, "name": name, "practiceId": PRACTICE_IDS[index],
             "purpose": "Prepare for supervision.",
             "refs": ["shared-%02d.md" % number],
             "actions": ["prepare", "rehearse", "observe"]}
            for index, (activity_id, name, number) in enumerate((
                ("initial-evaluation", "Initial psychiatric evaluation and presentation", 1),
                ("medication-follow-through", "Medication plan and follow-through", 2),
                ("collateral-transition", "Collateral and safe transition", 3),
            ))
        ],
    }


def _curriculum():
    shared = ["shared-%02d.md" % number for number in range(1, 82)]
    return {
        "appPathway": _app_pathway(),
        "learningPaths": {
            "ms3": {"id": "ms3-six-week", "weeks": [
                {"n": n, "title": "M%d" % n, "theme": "MT%d" % n,
                 "focusCategories": ["safety"],
                 "items": ([{"ref": self_ref, "kind": "read"}] if n == 1 else [])}
                for n, self_ref in [(1, "shared-01.md"), (2, "shared-02.md"),
                                    (3, "shared-03.md"), (4, "shared-04.md"),
                                    (5, "shared-05.md"), (6, "shared-06.md")]
            ]},
            "resident": {"id": "resident-four-week", "weeks": [
                {"n": 1, "title": "R1", "theme": "RT1",
                 "focusCategories": ["safety"],
                 "items": [{"ref": "rp-canon-quiz.html", "kind": "tool"}]},
                {"n": 2, "title": "R2", "theme": "RT2",
                 "focusCategories": ["mood"], "items": []},
                {"n": 3, "title": "R3", "theme": "RT3",
                 "focusCategories": ["ethics"], "items": []},
                {"n": 4, "title": "R4", "theme": "RT4",
                 "focusCategories": ["relational"], "items": []},
            ]},
        },
        "libraryColumns": [
            {"name": "Core", "accent": "topic", "refs": shared},
        ],
        "libraryExclude": [],
        "safetyKit": [],
        "roles": {
            "ms3": [{"id": "core", "name": "Core", "desc": "Core role"}],
            "resident": [{"id": "advanced", "name": "Advanced", "desc": "Advanced role"}],
        },
        "synonyms": {},
        "siteLibrary": {
            "ms3": {"additions": [], "exclusions": []},
            "resident": {
                "additions": [
                    {"column": "Core", "refs": RESIDENT_EXTRAS},
                ],
                "exclusions": [],
            },
        },
        "essentials": {
            "_note": "Synthetic source only",
            "ms3": [{"name": "Core kit", "accent": "topic", "refs": [shared[0]]}],
            "resident": [{"name": "Practice kit", "accent": "tool",
                          "refs": ["rp-agitation.html"]}],
        },
    }


class FrontdoorCatalogTest(unittest.TestCase):
    def setUp(self):
        self.curriculum = _curriculum()
        self.shared = list(self.curriculum["libraryColumns"][0]["refs"])
        self.ms3_catalog = _catalog(self.shared)
        self.resident_catalog = _catalog(self.shared + RESIDENT_EXTRAS)

    def test_essentials_projects_only_selected_audience_in_order(self):
        for site, catalog in (("ms3", self.ms3_catalog),
                              ("resident", self.resident_catalog)):
            with self.subTest(site=site):
                curriculum = copy.deepcopy(self.curriculum)
                curriculum["essentials"][site].append(
                    {"name": "More", "accent": "topic",
                     "refs": [self.shared[2], self.shared[1]]})
                payload = build_frontdoor_payload(site, curriculum, catalog, REVISION)
                selection = payload["curriculum"]["essentials"]
                self.assertIsInstance(selection, list)
                self.assertEqual(selection, curriculum["essentials"][site])

    def test_column_groups_project_per_site_with_additions_placed_and_exclusions_dropped(self):
        # Library re-cut (2026-10-17): a grouped column's sub-groups ride into the projection; a
        # site addition lands in the sub-group it names; a site exclusion leaves every sub-group.
        curriculum = copy.deepcopy(self.curriculum)
        core = curriculum["libraryColumns"][0]
        core["groups"] = [{"name": "First", "refs": self.shared[:40]},
                          {"name": "Rest", "refs": self.shared[40:]}]
        curriculum["siteLibrary"]["resident"]["additions"] = [
            {"column": "Core", "group": "Rest", "refs": RESIDENT_EXTRAS}]
        curriculum["siteLibrary"]["resident"]["exclusions"] = [self.shared[0]]
        ms3 = build_frontdoor_payload("ms3", curriculum, self.ms3_catalog, REVISION)
        resident = build_frontdoor_payload("resident", curriculum, self.resident_catalog, REVISION)
        ms3_groups = ms3["curriculum"]["libraryColumns"][0]["groups"]
        res_groups = resident["curriculum"]["libraryColumns"][0]["groups"]
        self.assertEqual([g["name"] for g in ms3_groups], ["First", "Rest"])
        self.assertEqual(ms3_groups[0]["refs"], self.shared[:40])
        self.assertEqual(ms3_groups[1]["refs"], self.shared[40:])
        self.assertEqual(res_groups[0]["refs"], self.shared[1:40], "the exclusion leaves its sub-group")
        self.assertEqual(res_groups[1]["refs"], self.shared[40:] + list(RESIDENT_EXTRAS),
                         "the additions join the named sub-group, in order")
        for payload in (ms3, resident):
            column = payload["curriculum"]["libraryColumns"][0]
            self.assertEqual(sorted(column["refs"]),
                             sorted(column["groups"][0]["refs"] + column["groups"][1]["refs"]),
                             "the projected groups still partition the projected column")
        self.assertNotIn("groups", self.curriculum["libraryColumns"][0], "source untouched")

    def test_an_addition_into_a_grouped_column_must_name_an_existing_group(self):
        for addition in ({"column": "Core", "refs": RESIDENT_EXTRAS},
                         {"column": "Core", "group": "Nope", "refs": RESIDENT_EXTRAS}):
            with self.subTest(addition=addition):
                curriculum = copy.deepcopy(self.curriculum)
                curriculum["libraryColumns"][0]["groups"] = [
                    {"name": "First", "refs": self.shared[:40]},
                    {"name": "Rest", "refs": self.shared[40:]}]
                curriculum["siteLibrary"]["resident"]["additions"] = [addition]
                with self.assertRaisesRegex(ValueError, r"must name one of its groups"):
                    build_frontdoor_payload("resident", curriculum, self.resident_catalog, REVISION)
        # A flat column is unchanged by the rule: the projection ignores `group` there.
        curriculum = copy.deepcopy(self.curriculum)
        curriculum["siteLibrary"]["resident"]["additions"] = [
            {"column": "Core", "group": "Anything", "refs": RESIDENT_EXTRAS}]
        resident = build_frontdoor_payload("resident", curriculum, self.resident_catalog, REVISION)
        self.assertNotIn("groups", resident["curriculum"]["libraryColumns"][0])

    def test_essentials_projection_is_deep_copied(self):
        source = copy.deepcopy(self.curriculum)
        ms3 = build_frontdoor_payload("ms3", self.curriculum, self.ms3_catalog, REVISION)
        resident = build_frontdoor_payload(
            "resident", self.curriculum, self.resident_catalog, REVISION)
        self.assertIsInstance(ms3["curriculum"]["essentials"], list)
        self.assertIsInstance(resident["curriculum"]["essentials"], list)
        resident_before = copy.deepcopy(resident["curriculum"]["essentials"])
        ms3["curriculum"]["essentials"][0]["name"] = "Changed"
        ms3["curriculum"]["essentials"][0]["refs"].append(self.shared[1])
        self.assertEqual(self.curriculum, source)
        self.assertEqual(resident["curriculum"]["essentials"], resident_before)

    def test_essentials_projection_rejects_missing_empty_or_wrong_typed_selection(self):
        cases = [
            lambda c: c.pop("essentials"),
            lambda c: c.__setitem__("essentials", None),
            lambda c: c.__setitem__("essentials", []),
            lambda c: c["essentials"].pop("ms3"),
        ]
        for value in (None, {}, [], "bad"):
            cases.append(lambda c, value=value: c["essentials"].__setitem__("ms3", value))
        for mutate in cases:
            with self.subTest(mutate=repr(mutate)):
                curriculum = copy.deepcopy(self.curriculum)
                mutate(curriculum)
                with self.assertRaisesRegex(ValueError, r"curriculum\.essentials\.ms3"):
                    build_frontdoor_payload("ms3", curriculum, self.ms3_catalog, REVISION)

    def test_essentials_does_not_change_full_payload_inventory(self):
        for site, catalog, replacement in (
            ("ms3", self.ms3_catalog, self.shared[1]),
            ("resident", self.resident_catalog, self.shared[1]),
        ):
            with self.subTest(site=site):
                changed = copy.deepcopy(self.curriculum)
                changed["essentials"][site][0]["refs"] = [replacement]
                before = build_frontdoor_payload(site, self.curriculum, catalog, REVISION)
                after = build_frontdoor_payload(site, changed, catalog, REVISION)
                before["curriculum"].pop("essentials")
                after["curriculum"].pop("essentials")
                self.assertEqual(after, before)

    def test_reachable_refs_ignores_essentials_with_and_without_search_resources(self):
        listing = {"pages": [
            {"slug": ref, "title": "Full " + ref,
             "kind": "tool" if ref.endswith(".html") else "page",
             "sites": (["ms3", "res"] if ref in self.shared else ["res"])}
            for ref in self.shared + RESIDENT_EXTRAS
        ]}
        for site, catalog in (("ms3", self.ms3_catalog),
                              ("resident", self.resident_catalog)):
            for shipped in (None, listing):
                with self.subTest(site=site, search=shipped is not None):
                    payload = build_frontdoor_payload(
                        site, self.curriculum, catalog, REVISION, shipped=shipped)
                    expected = reachable_refs(payload)
                    self.assertTrue(expected)
                    self.assertIn(self.shared[-1], expected)
                    payload["curriculum"]["essentials"] = [
                        {"name": "Changed", "accent": "topic", "refs": [self.shared[1]]}]
                    self.assertEqual(reachable_refs(payload), expected)
                    del payload["curriculum"]["essentials"]
                    self.assertEqual(reachable_refs(payload), expected)

    def test_search_covers_shipped_cases_without_changing_library_or_assignments(self):
        case = {"slug": "case.md", "title": "Full teaching case name", "kind": "page", "sites": ["ms3"]}
        other = {"slug": "resident-case.md", "title": "Resident case", "kind": "page", "sites": ["res"]}
        listing = {"pages": [case, other] + [
            {"slug": ref, "title": "Full " + ref, "kind": "page", "sites": ["ms3"]}
            for ref in self.shared]}
        self.curriculum["medicationTerms"] = {"case.md": ["lithium"], "resident-case.md": ["clozapine"]}
        payload = build_frontdoor_payload("ms3", self.curriculum,
            _catalog(self.shared + ["case.md"]), REVISION, shipped=listing)
        self.assertEqual(payload["curriculum"]["medicationTerms"], {"case.md": ["lithium"]})
        self.assertIn("case.md", payload["curriculum"]["searchResources"])
        self.assertNotIn("resident-case.md", payload["curriculum"]["searchResources"])
        self.assertEqual(payload["curriculum"]["searchTitles"]["case.md"], "Full teaching case name")
        self.assertEqual(payload["curriculum"]["libraryColumns"], self.curriculum["libraryColumns"])
        self.assertNotIn("case.md", reachable_refs(payload))
        self.assertEqual(reachable_refs(payload), set(self.shared))
        # A missing nav record must fail, not quietly shrink the shipped universe.
        with self.assertRaisesRegex(ValueError, "case.md"):
            build_frontdoor_payload("ms3", self.curriculum, self.ms3_catalog, REVISION, shipped=listing)

    def test_search_exclusion_cannot_hide_a_placed_resource_or_unknown_slug(self):
        listing = {"pages": [{"slug": ref, "title": ref, "kind": "page", "sites": ["ms3"]}
                             for ref in self.shared]}
        for ref in (self.shared[0], "not-shipped.md"):
            self.curriculum["searchExclude"] = [{"ref": ref, "reason": "fixture"}]
            with self.assertRaisesRegex(ValueError, "searchExclude"):
                build_frontdoor_payload("ms3", self.curriculum, self.ms3_catalog, REVISION, shipped=listing)

    def test_landing_destinations_get_reader_metadata_without_library_or_path_placement(self):
        original = copy.deepcopy(self.curriculum)
        refs = ["week%d.md" % n for n in range(1, 7)]
        for week, ref in zip(self.curriculum["learningPaths"]["ms3"]["weeks"], refs):
            week["landingRef"] = ref
        payload = build_frontdoor_payload(
            "ms3", self.curriculum, _catalog(self.shared + refs), REVISION
        )
        titles = {row[1]: row[2] for row in payload["manifest"]["md"]}
        for ref in refs:
            self.assertEqual(titles.get(ref), "Title for " + ref)
        self.assertEqual(payload["curriculum"]["libraryColumns"], original["libraryColumns"])
        self.assertEqual([w["items"] for w in payload["curriculum"]["weeks"]],
                         [w["items"] for w in original["learningPaths"]["ms3"]["weeks"]])
        self.assertTrue(set(refs).isdisjoint(reachable_refs(payload)))
        self.curriculum["libraryColumns"][0]["refs"].append("week1.md")
        placed = build_frontdoor_payload(
            "ms3", self.curriculum, _catalog(self.shared + refs), REVISION
        )
        self.assertIn("week1.md", reachable_refs(placed))

    def test_landing_destinations_fail_closed_without_final_markdown_catalog_metadata(self):
        for ref in ("missing.md", "landing.html"):
            with self.subTest(ref=ref):
                self.curriculum["learningPaths"]["ms3"]["weeks"][0]["landingRef"] = ref
                with self.assertRaisesRegex(ValueError, "landingRef"):
                    build_frontdoor_payload(
                        "ms3", self.curriculum, _catalog(self.shared + ["landing.html"]), REVISION
                    )

    def test_site_projections_have_expected_placed_counts_and_roles(self):
        ms3 = build_frontdoor_payload("ms3", self.curriculum, self.ms3_catalog, REVISION)
        resident = build_frontdoor_payload("resident", self.curriculum, self.resident_catalog, REVISION)

        self.assertEqual(ms3["audience"], "ms3")
        self.assertEqual(resident["audience"], "resident")
        self.assertEqual(ms3["coreRevision"], REVISION)
        self.assertEqual(resident["coreRevision"], REVISION)

        self.assertEqual(sum(len(column["refs"]) for column in ms3["curriculum"]["libraryColumns"]), 81)
        self.assertEqual(sum(len(column["refs"]) for column in resident["curriculum"]["libraryColumns"]), 91)
        self.assertEqual(ms3["roles"], self.curriculum["roles"]["ms3"])
        self.assertEqual(resident["roles"], self.curriculum["roles"]["resident"])
        self.assertNotEqual(ms3["roles"], resident["roles"])
        self.assertNotIn("appPathway", ms3["curriculum"])
        self.assertEqual(
            [pack["id"] for pack in resident["curriculum"]["appPathway"]["practicePacks"]],
            ["training-briefing", "workshop-equipment-checkout", "community-event-handoff"],
        )
        self.assertEqual(resident["curriculum"]["appPathway"], self.curriculum["appPathway"])
        app_refs = {
            ref
            for bridge in resident["curriculum"]["appPathway"]["bridges"].values()
            for ref in bridge["refs"]
        }
        manifest_refs = {
            entry[1] for group in resident["manifest"].values() for entry in group
        }
        self.assertTrue(app_refs.issubset(manifest_refs))
        self.assertTrue(all(isinstance(ref, str)
                            for column in resident["curriculum"]["libraryColumns"]
                            for ref in column["refs"]))
        self.assertEqual(ms3["curriculum"]["path"],
                         {"id": "ms3-six-week", "weekCount": 6})
        self.assertEqual(resident["curriculum"]["path"],
                         {"id": "resident-four-week", "weekCount": 4})
        self.assertEqual(len(ms3["curriculum"]["weeks"]), 6)
        self.assertEqual(len(resident["curriculum"]["weeks"]), 4)
        self.assertNotIn("learningPaths", ms3["curriculum"])
        self.assertNotIn("learningPaths", resident["curriculum"])
        self.assertIn("rp-canon-quiz.html", {
            entry[1] for group in resident["manifest"].values() for entry in group})

    def test_payload_and_injection_carry_one_closed_rotation_catalog_projection(self):
        payload = build_frontdoor_payload("ms3", self.curriculum, self.ms3_catalog, REVISION,
                                         ROTATION_PROJECTION)
        self.assertEqual(payload["rotationEditionCatalog"], ROTATION_PROJECTION)
        with tempfile.NamedTemporaryFile("w+", encoding="utf-8") as page:
            page.write("\n".join([
                "var FD_CURRICULUM={};", "var FD_TOPIC_META={};", "var FD_TOOL_REGISTRY={};",
                "var FD_SITE_MANIFEST={};", "var FD_ROLES=[];", "var FD_AUDIENCE=\"\";",
                "var FD_CORE_REVISION=\"\";", "var FD_ROTATION_EDITION_CATALOG={};",
            ]))
            page.flush()
            inject_frontdoor_payload(page.name, payload, {}, {})
            page.seek(0)
            rendered = page.read()
        self.assertEqual(rendered.count("var FD_ROTATION_EDITION_CATALOG="), 1)
        self.assertIn('"rotationEditionV2": "disabled"', rendered)

    def test_projection_rejects_a_missing_site_path_wrong_id_missing_catalog_ref_or_kind_mismatch(self):
        cases = (
            ("missing", lambda c: c["learningPaths"].pop("resident"),
             self.resident_catalog, "learningPaths.resident"),
            ("id", lambda c: c["learningPaths"]["resident"].update({"id": "wrong"}),
             self.resident_catalog, "resident-four-week"),
            ("catalog", lambda c: c["learningPaths"]["resident"]["weeks"][0].update(
                {"items": [{"ref": "missing.md", "kind": "read"}]}),
             self.resident_catalog, "missing.md"),
            ("kind", lambda c: c["learningPaths"]["resident"]["weeks"][0].update(
                {"items": [{"ref": "rp-canon-quiz.html", "kind": "read"}]}),
             self.resident_catalog, "rp-canon-quiz.html"),
        )
        for label, mutate, catalog, message in cases:
            with self.subTest(label=label):
                curriculum = copy.deepcopy(self.curriculum)
                mutate(curriculum)
                with self.assertRaisesRegex(ValueError, message):
                    build_frontdoor_payload("resident", curriculum, catalog, REVISION)

    def test_resident_extra_titles_and_kinds_come_from_final_catalog(self):
        payload = build_frontdoor_payload("resident", self.curriculum, self.resident_catalog, REVISION)
        entries = payload["manifest"]["tools"] + payload["manifest"]["md"]
        resolved = {entry[1]: entry[2] for entry in entries}

        self.assertEqual(set(RESIDENT_EXTRAS), set(RESIDENT_EXTRAS) & set(resolved))
        for ref in RESIDENT_EXTRAS:
            self.assertEqual(resolved[ref], "Title for " + ref)
        self.assertEqual({entry[1] for entry in payload["manifest"]["tools"]},
                         {ref for ref in self.shared + RESIDENT_EXTRAS if ref.endswith(".html")})

    def test_library_excluded_pages_keep_their_title_in_the_shell_manifest(self):
        """A libraryExclude page is `known` to the shell, so it needs a manifest entry (2026-09-19).

        Until then every reader-side fallback synthesized {title: ref}: ?tool=feedback.html painted
        "feedback.html" as the page heading, the iframe title and the document title. Only refs
        with a final catalog entry on this site qualify; an excluded ref the site does not ship
        must not conjure an entry."""
        curriculum = copy.deepcopy(self.curriculum)
        curriculum["libraryExclude"] = [
            {"ref": "extra.html", "reason": "excluded but shipped"},
            {"ref": "ghost.html", "reason": "excluded and not shipped anywhere"},
        ]
        catalog = _catalog(self.shared + ["extra.html"])
        payload = build_frontdoor_payload("ms3", curriculum, catalog, REVISION)
        entries = {entry[1]: entry for group in payload["manifest"].values() for entry in group}
        self.assertIn("extra.html", entries)
        self.assertEqual(entries["extra.html"][2], "Title for extra.html")
        self.assertEqual(entries["extra.html"][3], DEFAULT_GOVERNANCE)
        self.assertNotIn("ghost.html", entries)
        excluded_refs = {row["ref"] for row in payload["curriculum"]["libraryExclude"]}
        self.assertEqual(excluded_refs, {"extra.html"}, "only actually shipped exclusions may become known direct routes")
        placed_refs = {ref for column in payload["curriculum"]["libraryColumns"] for ref in column["refs"]}
        self.assertNotIn("extra.html", placed_refs, "a manifest entry is identity, not Library placement")

    def test_projected_manifest_preserves_each_site_governance_triplet_without_mutating_inputs(self):
        shared_pending = {"status": "pending", "riskKind": "clinical", "riskLevel": "high"}
        resident_pending = {"status": "pending", "riskKind": "legal", "riskLevel": "moderate"}
        governance = {
            self.shared[0]: shared_pending,
            RESIDENT_EXTRAS[0]: resident_pending,
        }
        curriculum = copy.deepcopy(self.curriculum)
        ms3_catalog = _catalog(self.shared, governance)
        resident_catalog = _catalog(self.shared + RESIDENT_EXTRAS, governance)
        original_ms3_catalog = copy.deepcopy(ms3_catalog)
        original_resident_catalog = copy.deepcopy(resident_catalog)

        ms3 = build_frontdoor_payload("ms3", curriculum, ms3_catalog, REVISION)
        resident = build_frontdoor_payload("resident", curriculum, resident_catalog, REVISION)
        ms3_entries = {entry[1]: entry for group in ms3["manifest"].values() for entry in group}
        resident_entries = {entry[1]: entry for group in resident["manifest"].values() for entry in group}

        self.assertEqual(ms3_entries[self.shared[0]][3], shared_pending)
        self.assertEqual(resident_entries[self.shared[0]][3], shared_pending)
        self.assertEqual(resident_entries[RESIDENT_EXTRAS[0]][3], resident_pending)
        self.assertEqual(curriculum, self.curriculum)
        self.assertEqual(ms3_catalog, original_ms3_catalog)
        self.assertEqual(resident_catalog, original_resident_catalog)

    def test_projection_fails_closed_for_missing_malformed_extra_or_conflicting_governance(self):
        missing = _catalog(self.shared)
        missing[0]["items"][0].pop("governance")
        malformed = _catalog(self.shared)
        malformed[0]["items"][0]["governance"]["riskLevel"] = "unreviewed"
        extra = _catalog(self.shared)
        extra[0]["items"][0]["governance"]["reason"] = "not a compact triplet"
        conflicting = _catalog(self.shared)
        duplicate = copy.deepcopy(conflicting[0]["items"][0])
        duplicate["governance"] = {"status": "pending", "riskKind": "clinical", "riskLevel": "high"}
        conflicting.append({"section": "Duplicate", "items": [duplicate]})

        for name, catalog in (("missing", missing), ("malformed", malformed),
                              ("extra", extra), ("conflicting", conflicting)):
            with self.subTest(name=name):
                with self.assertRaises(ValueError):
                    build_frontdoor_payload("ms3", self.curriculum, catalog, REVISION)

    def test_every_emitted_ref_resolves_and_input_is_not_mutated(self):
        original = copy.deepcopy(self.curriculum)
        payload = build_frontdoor_payload("resident", self.curriculum, self.resident_catalog, REVISION)
        manifest_refs = {entry[1] for group in payload["manifest"].values() for entry in group}
        placed = {ref for column in payload["curriculum"]["libraryColumns"]
                  for ref in column["refs"]}

        self.assertEqual(placed, manifest_refs)
        self.assertEqual(self.curriculum, original)

    def test_duplicate_placed_ref_fails(self):
        duplicate = copy.deepcopy(self.curriculum)
        duplicate["siteLibrary"]["resident"]["additions"].append(
            {"column": "Core", "refs": [RESIDENT_EXTRAS[0]]})

        with self.assertRaisesRegex(ValueError, "duplicate"):
            build_frontdoor_payload("resident", duplicate, self.resident_catalog, REVISION)

    def test_unplaced_ref_fails_when_final_catalog_has_no_entry(self):
        unplaced_catalog = _catalog(self.shared + RESIDENT_EXTRAS[:-1])

        with self.assertRaisesRegex(ValueError, RESIDENT_EXTRAS[-1]):
            build_frontdoor_payload("resident", self.curriculum, unplaced_catalog, REVISION)

    def test_resident_replacement_consumes_a_json_value_with_semicolons(self):
        payload = build_frontdoor_payload("resident", self.curriculum, self.resident_catalog, REVISION)
        previous = '{"_note":"old; MS3 payload"}'
        with tempfile.NamedTemporaryFile("w+", encoding="utf-8") as page:
            page.write("\n".join([
                "var FD_CURRICULUM=" + previous + ";",
                "var FD_TOPIC_META={};",
                "var FD_TOOL_REGISTRY={};",
                "var FD_SITE_MANIFEST={};",
                "var FD_ROLES=[];",
                "var FD_AUDIENCE=\"\";",
                "var FD_CORE_REVISION=\"\";",
                "var FD_ROTATION_EDITION_CATALOG={};",
            ]))
            page.flush()
            inject_frontdoor_payload(page.name, payload, {"note": "new; resident"}, {"tools": []})
            page.seek(0)
            rendered = page.read()

        self.assertNotIn(previous, rendered)
        self.assertEqual(rendered.count("var FD_CURRICULUM="), 1)
        self.assertIn('"note": "new; resident"', rendered)
        start = rendered.index("var FD_CURRICULUM=") + len("var FD_CURRICULUM=")
        _, end = json.JSONDecoder().raw_decode(rendered[start:])
        self.assertTrue(rendered[start + end:].startswith(";\nvar FD_TOPIC_META="), rendered)

    def test_inline_json_escapes_html_and_javascript_line_separators(self):
        payload = build_frontdoor_payload("resident", self.curriculum, self.resident_catalog, REVISION)
        hostile = "</script><!--&\u2028\u2029"
        with tempfile.NamedTemporaryFile("w+", encoding="utf-8") as page:
            page.write("\n".join([
                "var FD_CURRICULUM={};",
                "var FD_TOPIC_META={};",
                "var FD_TOOL_REGISTRY={};",
                "var FD_SITE_MANIFEST={};",
                "var FD_ROLES=[];",
                "var FD_AUDIENCE=\"\";",
                "var FD_CORE_REVISION=\"\";",
                "var FD_ROTATION_EDITION_CATALOG={};",
            ]))
            page.flush()
            inject_frontdoor_payload(page.name, payload, {"hostile": hostile}, {"tools": []})
            page.seek(0)
            rendered = page.read()
            js_check = subprocess.run(
                ["node", "--check", page.name], capture_output=True, text=True)

        self.assertNotIn("</script>", rendered.lower())
        self.assertNotIn("<!--", rendered)
        self.assertNotIn("&", rendered)
        self.assertNotIn("\u2028", rendered)
        self.assertNotIn("\u2029", rendered)
        self.assertEqual(js_check.returncode, 0, js_check.stderr)
        start = rendered.index("var FD_TOPIC_META=") + len("var FD_TOPIC_META=")
        parsed, end = json.JSONDecoder().raw_decode(rendered[start:])
        self.assertEqual(parsed, {"hostile": hostile})
        self.assertEqual(rendered[start + end], ";")

    def test_projection_removes_placed_refs_from_library_exclusions(self):
        curriculum = copy.deepcopy(self.curriculum)
        curriculum["libraryExclude"] = [
            {"ref": ref, "reason": "MS3-only placement"}
            for ref in RESIDENT_EXTRAS
        ]
        payload = build_frontdoor_payload("resident", curriculum, self.resident_catalog, REVISION)
        placed = {ref for column in payload["curriculum"]["libraryColumns"]
                  for ref in column["refs"]}
        excluded = {entry["ref"] for entry in payload["curriculum"]["libraryExclude"]}

        self.assertTrue(set(RESIDENT_EXTRAS).issubset(placed))
        self.assertTrue(placed.isdisjoint(excluded))
        self.assertTrue(set(RESIDENT_EXTRAS).isdisjoint(excluded))

    def test_real_curriculum_projection_pins_site_counts_and_resident_extras(self):
        repo = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
        with open(os.path.join(repo, "curriculum.json"), encoding="utf-8") as fh:
            curriculum = json.load(fh)
        refs = {
            ref for column in curriculum["libraryColumns"] for ref in column["refs"]
        }
        refs.update(ref for site in ("ms3", "resident")
                    for addition in curriculum["siteLibrary"][site]["additions"] for ref in addition["refs"])
        refs.update(week["landingRef"] for week in curriculum["learningPaths"]["ms3"]["weeks"])
        catalog = _catalog(sorted(refs), {"prepare-for-tomorrow.html": {"status": "pending", "riskKind": "clinical", "riskLevel": "moderate"}})
        ms3 = build_frontdoor_payload("ms3", curriculum, catalog, REVISION)
        resident = build_frontdoor_payload("resident", curriculum, catalog, REVISION)
        prep = "prepare-for-tomorrow.html"
        self.assertIn(prep, {r for c in ms3["curriculum"]["libraryColumns"] for r in c["refs"]})
        self.assertIn(prep, {r for c in ms3["curriculum"]["essentials"] for r in c["refs"]})
        self.assertNotIn(prep, {r for c in resident["curriculum"]["libraryColumns"] for r in c["refs"]})
        self.assertNotIn(prep, {r for c in resident["curriculum"]["essentials"] for r in c["refs"]})
        entry = next(i for i in ms3["manifest"]["tools"] if i[1] == prep)
        self.assertEqual(entry[3]["status"], "pending")
        resident_placed = {
            ref for column in resident["curriculum"]["libraryColumns"]
            for ref in column["refs"]
        }
        resident_excluded = {
            entry["ref"] for entry in resident["curriculum"]["libraryExclude"]
        }
        resident_additions = [
            ref for addition in curriculum["siteLibrary"]["resident"]["additions"]
            for ref in addition["refs"]
        ]

        # Keep the independent reviewed totals so a change in the authored source must
        # be acknowledged. Three Chairs adds one entry to each full Library and none to Essentials.
        # Safety Events adds one more to each full Library and none to Essentials.
        # Restraint and Seclusion adds one more to each full Library and none to Essentials.
        # De-escalation Rehearsal adds one more to each full Library and none to Essentials.
        # The pacing case (pacing-case.html, 2026-12-29) adds one more to each and none to Essentials.
        # The Family Turn Map adds one more to each full Library and none to Essentials.
        # Anxiety in Clinic (t_gad.md, 2026-11-26) adds one more to each and none to Essentials.
        shared_refs = [ref for column in curriculum["libraryColumns"] for ref in column["refs"]]
        for site, payload, library_count, count in (
            ("ms3", ms3, 100, 31), ("resident", resident, 104, 35),  # ms3 +1: ms3_book_catalog.md (MS3-only OUR Place catalog, 2026-11-19)
        ):
            selection = payload["curriculum"]["essentials"]
            essential_refs = [ref for section in selection for ref in section["refs"]]
            library_refs = [ref for column in payload["curriculum"]["libraryColumns"]
                            for ref in column["refs"]]
            site_config = curriculum["siteLibrary"][site]
            additions = [ref for addition in site_config["additions"] for ref in addition["refs"]]
            expected_refs = [ref for ref in shared_refs + additions
                             if ref not in site_config["exclusions"]]
            self.assertEqual(len(library_refs), library_count, site)
            self.assertCountEqual(library_refs, expected_refs, site)
            self.assertEqual(library_refs.count("family-listening-lab.html"), 1, site)
            self.assertEqual(library_refs.count("family-turn-map.html"), 1, site)
            self.assertEqual(library_refs.count("three-chairs.html"), 1, site)
            placed_refs = set(library_refs)
            self.assertEqual(selection, curriculum["essentials"][site])
            self.assertEqual(len(essential_refs), count)
            self.assertTrue(set(essential_refs).issubset(placed_refs))
        self.assertEqual(resident_additions, RESIDENT_EXTRAS)
        self.assertTrue(set(RESIDENT_EXTRAS).issubset(resident_placed))
        self.assertTrue(set(RESIDENT_EXTRAS).isdisjoint(resident_excluded))

    def test_payload_requires_a_supported_site_and_lowercase_full_revision(self):
        for site, revision, message in (
            ("faculty", REVISION, "unsupported site"),
            ("ms3", "ABCDEF1234567890abcdef1234567890abcdef12", "revision"),
            ("ms3", "abc123", "revision"),
        ):
            with self.subTest(site=site, revision=revision):
                with self.assertRaisesRegex(ValueError, message):
                    build_frontdoor_payload(site, self.curriculum, self.ms3_catalog, revision)

    def test_injects_all_eight_values_once_and_boots_them_for_shell_and_curator_shapes(self):
        payload = build_frontdoor_payload("resident", self.curriculum, self.resident_catalog, REVISION)
        with open(os.path.join(HERE, "frontdoor", "fd_edition_catalog.js"), encoding="utf-8") as source:
            catalog_body = source.read()
        fixtures = {
            "shell": "\n".join([
                "var FD_CURRICULUM={};", "var FD_TOPIC_META={};", "var FD_TOOL_REGISTRY={};",
                "var FD_SITE_MANIFEST={};", "var FD_ROLES=[];", "var FD_AUDIENCE=\"\";",
                "var FD_CORE_REVISION=\"\";", "var FD_ROTATION_EDITION_CATALOG={};", "/*__FD_DATA__*/", "/*__FD_EDITION_CATALOG__*/", "/*__FD_EDITION_CONTRACT__*/",
                "/*__FD_EDITION_PROJECT__*/", "/*__FD_EDITION_STUDENT__*/",
                "var FD_BOOT_CONTEXT={audience:FD_AUDIENCE,revision:FD_CORE_REVISION};",
            ]),
            "curator": "\n".join([
                "var FD_AUDIENCE=\"\";", "var FD_CORE_REVISION=\"\";", "var FD_CURRICULUM={};",
                "var FD_TOPIC_META={};", "var FD_TOOL_REGISTRY={};", "var FD_SITE_MANIFEST={};",
                "var FD_ROLES=[];", "var FD_ROTATION_EDITION_CATALOG={};", "/*__FD_DATA__*/", "/*__FD_EDITION_CATALOG__*/", "/*__FD_EDITION_CONTRACT__*/",
                "/*__FD_EDITION_PROJECT__*/", "/*__FD_EDITION_STUDENT__*/",
                "var FD_BOOT_CONTEXT={audience:FD_AUDIENCE,revision:FD_CORE_REVISION};",
            ]),
        }
        for name, fixture in fixtures.items():
            with self.subTest(name=name), tempfile.NamedTemporaryFile("w+", suffix=".js", encoding="utf-8") as page:
                page.write(fixture)
                page.flush()
                inject_frontdoor_payload(page.name, payload, {"site": name}, {"tools": []})
                with warnings.catch_warnings():
                    warnings.simplefilter("ignore", ResourceWarning)
                    self.assertTrue(common.inject_shared_snippets(page.name))
                with open(page.name, encoding="utf-8") as rendered_page:
                    rendered = rendered_page.read()
                for needle in ("FD_CURRICULUM", "FD_TOPIC_META", "FD_TOOL_REGISTRY", "FD_SITE_MANIFEST",
                               "FD_ROLES", "FD_AUDIENCE", "FD_CORE_REVISION", "FD_ROTATION_EDITION_CATALOG"):
                    self.assertEqual(rendered.count("var %s=" % needle), 1, needle)
                self.assertLess(rendered.index("function fdEsc("), rendered.index("var FD_EDITION_RULES="))
                self.assertEqual(rendered.count(catalog_body), 1)
                self.assertLess(rendered.index("var FD_ROTATION_EDITION_CATALOG="), rendered.index(catalog_body))
                self.assertLess(rendered.index("var FD_EDITION_CATALOG="), rendered.index("var FD_EDITION_RULES="))
                self.assertLess(rendered.index("var FD_EDITION_RULES="), rendered.index("FD_BOOT_CONTEXT"))
                result = subprocess.run(
                    ["node", "-e", "const fs=require('fs');const t=fs.readFileSync(process.argv[1],'utf8');const x=new Function(t+';return {audience:FD_AUDIENCE,revision:FD_CORE_REVISION,boot:FD_BOOT_CONTEXT}')();process.stdout.write(JSON.stringify(x));", page.name],
                    check=True, capture_output=True, text=True,
                )
                self.assertEqual(json.loads(result.stdout), {
                    "audience": "resident", "revision": REVISION,
                    "boot": {"audience": "resident", "revision": REVISION},
                })

    def test_trusted_catalog_revision_is_substituted_for_fresh_ms3_and_reused_resident_assembler_paths(self):
        """A fresh resolver sentinel and an inherited prior-audience literal must both be rebound."""
        revisions = ("sha256-" + "M" * 43, "sha256-" + "R" * 43)
        ms3_projection = {
            **ROTATION_PROJECTION, "revision": revisions[0], "audience": "ms3",
        }
        resident_projection = {
            **ROTATION_PROJECTION, "revision": revisions[1], "audience": "resident",
        }
        fixture = "\n".join([
            "var FD_ROTATION_EDITION_CATALOG=%s;" % json.dumps(
                ms3_projection, ensure_ascii=False, sort_keys=True
            ),
            "/*__FD_EDITION_CATALOG__*/",
        ])
        with tempfile.NamedTemporaryFile("w+", suffix=".js", encoding="utf-8") as page:
            page.write(fixture)
            page.flush()
            self.assertTrue(common.inject_shared_snippets(page.name))

            # Fresh MS3 assembly replaces the checked-in sentinel.
            assert_catalog_resolver_injected(page.name, revisions[0])
            with open(page.name, encoding="utf-8") as rendered_page:
                ms3 = rendered_page.read()
            self.assertEqual(ms3.count("var EXPECTED_REVISION='%s';" % revisions[0]), 1)
            self.assertNotIn("__FD_CATALOG_EXPECTED_REVISION__", ms3)

            # Resident assembly inherits the MS3 body, replaces the audience payload, and
            # must replace the already-substituted trusted literal rather than trusting it.
            old_value = "var FD_ROTATION_EDITION_CATALOG=" + json.dumps(
                ms3_projection, ensure_ascii=False, sort_keys=True
            ) + ";"
            new_value = "var FD_ROTATION_EDITION_CATALOG=" + json.dumps(
                resident_projection, ensure_ascii=False, sort_keys=True
            ) + ";"
            self.assertEqual(ms3.count(old_value), 1)
            page.seek(0)
            page.truncate()
            page.write(ms3.replace(old_value, new_value))
            page.flush()
            assert_catalog_resolver_injected(page.name, revisions[1])
            with open(page.name, encoding="utf-8") as rendered_page:
                resident = rendered_page.read()
            self.assertEqual(resident.count("var EXPECTED_REVISION='%s';" % revisions[1]), 1)
            self.assertNotIn("var EXPECTED_REVISION='%s';" % revisions[0], resident)

    def test_injected_tool_metadata_only_names_this_sites_tools(self):
        payload = build_frontdoor_payload("resident", self.curriculum, self.resident_catalog, REVISION)
        allowed = payload["manifest"]["tools"][0][1]
        registry = {"_note": "Retain metadata", "tools": [
            {"file": allowed, "title": "Shared tool"},
            {"file": "prepare-for-tomorrow.html", "title": "MS3 only"},
        ]}
        with tempfile.NamedTemporaryFile(mode="w+", encoding="utf-8", suffix=".html") as page:
            page.write("\n".join("var %s=%s;" % (name, default) for name, default in DATA_DEFAULTS.items()))
            page.flush()
            inject_frontdoor_payload(page.name, payload, {}, registry)
            page.seek(0)
            metadata = json.JSONDecoder().raw_decode(page.read().split("var FD_TOOL_REGISTRY=", 1)[1])[0]
        self.assertEqual(metadata, {"_note": "Retain metadata", "tools": [registry["tools"][0]]})
        self.assertEqual(len(registry["tools"]), 2, "projection must not mutate the shared registry")

    def test_real_curator_source_can_be_reinjected_without_ms3_payload_residue(self):
        repo = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
        source = os.path.join(
            repo, "13_Faculty_Resources", "Rotation_Curation", "rotation-curator.html"
        )
        with open(os.path.join(repo, "curriculum.json"), encoding="utf-8") as fh:
            curriculum = json.load(fh)
        refs = {
            ref for column in curriculum["libraryColumns"] for ref in column["refs"]
        }
        refs.update(
            ref
            for audience in ("ms3", "resident")
            for addition in curriculum["siteLibrary"][audience]["additions"]
            for ref in addition["refs"]
        )
        refs.update(week["landingRef"] for week in curriculum["learningPaths"]["ms3"]["weeks"])
        catalog = _catalog(sorted(refs), {"prepare-for-tomorrow.html": {"status": "pending", "riskKind": "clinical", "riskLevel": "moderate"}})
        ms3 = build_frontdoor_payload("ms3", curriculum, catalog, "a" * 40)
        resident = build_frontdoor_payload("resident", curriculum, catalog, "b" * 40)

        with tempfile.NamedTemporaryFile("w+", suffix=".html", encoding="utf-8") as page:
            with open(source, encoding="utf-8") as source_page:
                page.write(source_page.read())
            page.flush()
            inject_frontdoor_payload(page.name, ms3, {"site": "ms3"}, {"tools": []})
            inject_frontdoor_payload(
                page.name, resident, {"site": "resident"}, {"tools": []}
            )
            with open(page.name, encoding="utf-8") as rendered_page:
                rendered = rendered_page.read()

        self.assertIn('var FD_AUDIENCE="resident";', rendered)
        self.assertIn('var FD_CORE_REVISION="' + "b" * 40 + '";', rendered)
        self.assertIn('"id": "resident-four-week"', rendered)
        self.assertNotIn('var FD_AUDIENCE="ms3";', rendered)
        self.assertNotIn('"id": "ms3-six-week"', rendered)
        self.assertNotIn("a" * 40, rendered)
        for needle in (
            "FD_CURRICULUM", "FD_TOPIC_META", "FD_TOOL_REGISTRY",
            "FD_SITE_MANIFEST", "FD_ROLES", "FD_AUDIENCE", "FD_CORE_REVISION", "FD_ROTATION_EDITION_CATALOG",
        ):
            self.assertEqual(rendered.count("var %s=" % needle), 1, needle)


class ReachableRefsTest(unittest.TestCase):
    """Search includes manifest refs except destinations added only for reader identity."""

    def test_returns_every_manifest_ref(self):
        payload = {"manifest": {
            "tools": [["", "mse.html", "MSE", {}]],
            "md": [["", "t_sleep.md", "Sleep", {}], ["", "a.md", "A", {}]],
        }}
        self.assertEqual(reachable_refs(payload), {"mse.html", "t_sleep.md", "a.md"})

    def test_tolerates_a_missing_or_empty_manifest(self):
        self.assertEqual(reachable_refs({}), set())
        self.assertEqual(reachable_refs({"manifest": {}}), set())


if __name__ == "__main__":
    unittest.main()
