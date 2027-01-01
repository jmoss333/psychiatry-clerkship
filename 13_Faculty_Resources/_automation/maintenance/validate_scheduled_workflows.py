#!/usr/bin/env python3
"""Validate scheduled-maintenance workflow contracts from parsed YAML."""

from __future__ import annotations

import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path

import yaml
from yaml.nodes import MappingNode, ScalarNode, SequenceNode


REPO_ROOT = Path(__file__).resolve().parents[3]
WORKFLOW_DIR = Path(".github/workflows")
EXPECTED_CRONS = {
    "surveillance-firecrawl.yml": "30 6 * * 1",
    "ci.yml": "0 8 * * 0",
    "surveillance-link-monitor.yml": "0 6 * * 1",
    "surveillance-citations.yml": "0 7 * * 1",
    "surveillance-evidence-watch.yml": "0 8 * * 1",
    "surveillance-guideline.yml": "0 6 1 * *",
    "maintenance-queue-runner.yml": "40 4 * * *",
    "maintenance-sp-health-monitor.yml": "15 */12 * * *",
    "maintenance-production-canary.yml": "20 9 * * *",
    "maintenance-release-watch.yml": "5 10 * * *",
    "maintenance-heartbeat.yml": "45 10 * * *",
    "maintenance-governance-digest.yml": "30 12 * * 1",
    "maintenance-monthly-review.yml": "0 13 1 * *",
    "maintenance-rotation-readiness.yml": "15 13 * * *",
    "maintenance-expiring-tests.yml": "20 5 * * 0",
}
PINNED_ACTIONS = {
    "actions/checkout": "3d3c42e5aac5ba805825da76410c181273ba90b1",
    "actions/setup-python": "6d4fd22b20465ccc0f7354476588e8df7c9ca0e0",
    "actions/setup-node": "949feb2413d6458794dcd2491c4babbbce0c15c1",
    "actions/upload-artifact": "cf430e030ddbb5b0abf93d22962f4752f3646cd9",
    "actions/download-artifact": "9000827ccba6bdab643e8b6fd33ac0654aef8333",
    "actions/cache": "55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
    "lycheeverse/lychee-action": "e7477775783ea5526144ba13e8db5eec57747ce8",
    "actions/create-github-app-token": "f418cff399f7aef4c2f0ad47e25ca7a6abbdd6fc",
}
PIN_TAGS = {
    "actions/checkout": "v7",
    "actions/setup-python": "v7",
    "actions/setup-node": "v7",
    "actions/upload-artifact": "v7",
    "actions/download-artifact": "v8.0.2",
    "actions/cache": "v6",
    "lycheeverse/lychee-action": "v2",
    "actions/create-github-app-token": "v3.4.0",
}
MAINTENANCE_FILES = {
    name for name in EXPECTED_CRONS if name.startswith("maintenance-")
}
SURVEILLANCE_FILES = {
    "surveillance-link-monitor.yml",
    "surveillance-citations.yml",
    "surveillance-evidence-watch.yml",
    "surveillance-guideline.yml",
    "surveillance-resource-intake.yml",
}
ESCALATION_FILE = "automation-failure-escalation.yml"
SCOPED_FILES = set(EXPECTED_CRONS) | {
    "surveillance-resource-intake.yml",
    ESCALATION_FILE,
}
EXPECTED_PERMISSIONS = {
    "surveillance-firecrawl.yml": {"contents": "write", "pull-requests": "write"},
    "ci.yml": {"contents": "read"},
    "maintenance-queue-runner.yml": {
        "contents": "write",
        # The fallback that records a pushed branch whose pull request GitHub
        # refused. Filing an issue is deliberately the one report that does not
        # depend on the setting which caused the refusal.
        "issues": "write",
        "pull-requests": "write",
    },
    "maintenance-sp-health-monitor.yml": {"contents": "read"},
    "maintenance-production-canary.yml": {"contents": "read"},
    # Read-only: main's check runs and the release train's runs, for the release verdict.
    "maintenance-release-watch.yml": {
        "actions": "read",
        "checks": "read",
        "contents": "read",
        # The rolling attestation PR, for the signed-vs-served delivery check (step 2).
        "pull-requests": "read",
    },
    "maintenance-heartbeat.yml": {
        "actions": "read",
        "contents": "read",
        "pull-requests": "read",
    },
    "maintenance-governance-digest.yml": {
        "contents": "read",
        "issues": "write",
        # Read-only listing of the rolling attestation review request.
        "pull-requests": "read",
    },
    "maintenance-monthly-review.yml": {
        "contents": "read",
        "issues": "write",
    },
    "maintenance-rotation-readiness.yml": {
        "contents": "read",
        "issues": "write",
    },
    "maintenance-expiring-tests.yml": {"contents": "read"},
    ESCALATION_FILE: {
        "actions": "read",
        "contents": "read",
        "issues": "write",
    },
    **{
        name: {
            "contents": "write",
            "issues": "write",
            "pull-requests": "write",
        }
        for name in SURVEILLANCE_FILES
    },
}
SP_STATUS_URL = "https://sp-interview-proxy.netlify.app/api/sp/health-status"
MS3_URL = "https://une-ms3-psychiatry.netlify.app"
RES_URL = "https://mmc-psychiatry-residents-sanford.netlify.app"
EXPECTED_CONCURRENCY = {
    "surveillance-firecrawl.yml": {"group": "surveillance-inbox", "cancel-in-progress": False},
    "ci.yml": {
        "group": "ci-${{ github.event_name }}-${{ github.ref }}",
        "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
    },
    "maintenance-governance-digest.yml": {
        "group": "maintenance-governance",
        "cancel-in-progress": False,
    },
    "maintenance-queue-runner.yml": {
        "group": "maintenance-queue-runner",
        "cancel-in-progress": False,
    },
    "maintenance-monthly-review.yml": {
        "group": "maintenance-monthly",
        "cancel-in-progress": False,
    },
    "maintenance-rotation-readiness.yml": {
        "group": "maintenance-rotation",
        "cancel-in-progress": False,
    },
    ESCALATION_FILE: {
        "group": "automation-escalation",
        "cancel-in-progress": False,
    },
    **{
        name: {
            "group": "surveillance-inbox",
            "cancel-in-progress": False,
        }
        for name in SURVEILLANCE_FILES
    },
}
EXPECTED_JOB_IDS = {
    "surveillance-firecrawl.yml": {"evidence-review", "comparison-probe"},
    "ci.yml": {"build-test-validate", "smoke-tests"},
    "maintenance-queue-runner.yml": {"queue-runner"},
    "maintenance-sp-health-monitor.yml": {"monitor"},
    "maintenance-production-canary.yml": {"production-canary"},
    "maintenance-release-watch.yml": {"release-watch"},
    "maintenance-heartbeat.yml": {"heartbeat"},
    "maintenance-governance-digest.yml": {"governance"},
    "maintenance-monthly-review.yml": {"monthly"},
    "maintenance-rotation-readiness.yml": {"rotation"},
    "maintenance-expiring-tests.yml": {"expiring-tests"},
    "surveillance-citations.yml": {"citation-check"},
    "surveillance-evidence-watch.yml": {"evidence-watch"},
    "surveillance-guideline.yml": {"guideline-delta"},
    "surveillance-link-monitor.yml": {"link-audit"},
    "surveillance-resource-intake.yml": {"resource-intake"},
    ESCALATION_FILE: {"escalate"},
}
EXPECTED_STEP_INVENTORIES = {
    "surveillance-firecrawl.yml": {'evidence-review': (('uses', 'actions/checkout'),
                     ('uses', 'actions/setup-python'),
                     ('name', 'Install dependencies'),
                     ('name', 'Prepare run directory'),
                     ('name', 'Hydrate rolling surveillance inbox'),
                     ('name', 'Collect review packets'),
                     ('name', 'Publish rolling surveillance inbox'),
                     ('uses', 'actions/upload-artifact'),
                     ('name', 'Require complete examination')),
        'comparison-probe': (('uses', 'actions/checkout'), ('uses', 'actions/setup-python'),
                             ('name', 'Run paired comparison probe'), ('uses', 'actions/upload-artifact'))},
    "ci.yml": {
        "build-test-validate": (
            ("uses", "actions/checkout"),
            ("name", "Agent docs parity — AGENTS.md must equal CLAUDE.md"),
            ("uses", "actions/setup-python"),
            ("name", "Install — registry schema validation dependencies"),
            ("name", "Unit — scheduled maintenance"),
            ("name", "Validate — scheduled workflow contracts"),
            ("name", "Lint — no hard-coded machine paths in tracked Python"),
            ("name", "Guard — governance/content separation"),
            ("name", "Guard — policy/content separation"),
            ("name", "Guard — citation attribution"),
            ("name", "Unit — media guard"),
            ("name", "Unit — shared build logic (common.py)"),
            ("name", "Unit — pairing block renderer"),
            ("name", "Unit — evidence registry"),
            ("name", "Validate — evidence registry and generated views"),
            ("name", "Unit — citation surveillance"),
            ("name", "Unit — resource intake sanitization"),
            ("name", "Validate — topic_meta.json contract"),
            ("name", "Test — claim-anchor validator"),
            ("name", "Validate — claim anchors resolve to declared evidence"),
            ("name", "Test — evidence-annotation gate"),
            ("name", "Validate — evidence annotations against source spans"),
            ("name", "Test — evidence drill generator"),
            ("name", "Validate — evidence drill is regenerated from current anchors"),
            ("name", "Validate — longitudinal case contract"),
            ("name", "Unit — shelf/COMAT question bank data-quality gate"),
            ("name", "Validate — family systems scenarios contract"),
            ("name", "Test — registry schema gate"),
            ("name", "Validate — registry schemas"),
            ("name", "Test — rotation edition schema gate"),
            ("name", "Validate — rotation edition schema fixtures"),
            ("name", "Test — rotation edition catalog gate"),
            ("name", "Validate — immutable rotation edition catalog"),
            ("name", "Guard — production rotation edition stays exactly empty and disabled"),
            ("name", "Test — ReConnect snapshot provenance"),
            ("name", "Validate — ReConnect snapshot provenance"),
            ("name", "Test — ReConnect sync engine"),
            ("name", "Test — pharmacy registry gate"),
            ("name", "Validate — pharmacy registry"),
            ("name", "Test — RX# retrieval deck builder"),
            ("name", "Validate — RX# deck is regenerated from pharmacy.json"),
            ("name", "Test — pharmacy page never ships an invalid review"),
            ("name", "Test — pharmacy label drift checker"),
            ("name", "Validate — pharmacy label pins agree with the receipt"),
            ("name", "Test — medication card contraindications checker"),
            ("name", "Validate — each medication card says what its label contraindicates"),
            ("name", "Unit — surface governance"),
            ("name", "Unit — tool governance"),
            ("name", "Validate — tool governance"),
            ("name", "Install — faculty export tool dependencies"),
            ("name", "Unit — faculty export tools (adobe packet, faculty polish, pdf library)"),
            ("uses", "actions/setup-node"),
            ("name", "Unit — root node regression tests (tests/*.test.mjs)"),
            ("name", "Validate — WCAG AA contrast tokens"),
            ("name", "Validate — shipped_pages.json is derived from current producers"),
            ("name", "Validate — analytics allowlist freshness"),
            ("name", "Install — metrics collector dependencies"),
            ("name", "Unit — metrics collector"),
            ("name", "Unit — faculty console modules and pending-visibility invariant"),
            ("name", "Validate — question-bank drafts are attestable from the phone"),
            ("name", "Validate — question-bank answer-length cue ratchet"),
            ("name", "Validate — canonical clinical claims"),
            ("name", "Install — managed SP proxy dependencies"),
            ("name", "Test — SP Interview and managed proxy"),
            ("name", "Install — hosted Dana preview dependencies"),
            ("name", "Test — hosted Dana preview suite and public build"),
            ("name", "Red-team tier 1 — gate integrity (deterministic probes)"),
            ("name", "Build + static QA gate (ms3)"),
            ("name", "Build + static QA gate (res)"),
            ("uses", "actions/upload-artifact"),
        ),
        "smoke-tests": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-node"),
            ("uses", "actions/download-artifact"),
            ("uses", "actions/cache"),
            ("name", "Install Playwright + Chromium"),
            ("name", "Start local review servers"),
            ("name", "Check 1: nav crawl + two-audience rotation edition journeys — ms3 + res"),
            ("name", "Check 1a: Interview Room acceptance — ms3"),
            ("name", "Check 1b: Unified faculty attestation workspace"),
            ("name", "Check 2: LFS integrity — Netlify deploy preview"),
            ("name", "Check 3: visual regression — resident site"),
            ("name", "Check 4: offline shell — service worker"),
            ("name", "Check 5: prototype contract — file:// with the network blocked"),
            ("name", "Check 6: hosted preview in a browser under its deployed CSP"),
            ("uses", "actions/upload-artifact"),
        ),
    },
    "maintenance-governance-digest.yml": {
        "governance": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("name", "Install — governance digest dependencies"),
            ("uses", "actions/setup-node"),
            ("name", "Build faculty governance digest"),
            ("name", "Detect stranded faculty attestations"),
            ("uses", "actions/upload-artifact"),
            ("name", "Route faculty governance review"),
            ("name", "Preserve governance gate result"),
        ),
    },
    "maintenance-heartbeat.yml": {
        "heartbeat": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("name", "Install workflow parser"),
            ("name", "Evaluate scheduled workflow freshness"),
            ("name", "Detect stranded auto-merge pull requests"),
            ("name", "Detect automation branches without open pull requests"),
            ("name", "Detect branch ruleset drift"),
            ("uses", "actions/upload-artifact"),
            ("uses", "actions/upload-artifact"),
            ("uses", "actions/upload-artifact"),
        ),
    },
    "maintenance-monthly-review.yml": {
        "monthly": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("name", "Install evidence validation dependencies"),
            ("name", "Build evidence and operations review"),
            ("uses", "actions/upload-artifact"),
            ("name", "Route evidence and operations review"),
            ("name", "Preserve monthly gate result"),
        ),
    },
    "maintenance-production-canary.yml": {
        "production-canary": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("uses", "actions/setup-node"),
            ("name", "Resolve the revision production serves"),
            ("uses", "actions/checkout"),
            ("name", "Install Playwright and Chromium"),
            ("name", "Crawl both public learner sites"),
            ("name", "Build content-free release twin"),
            ("name", "Read Netlify production deploy health"),
            ("name", "Check learner production revision parity"),
            ("uses", "actions/upload-artifact"),
        ),
    },
    "maintenance-release-watch.yml": {
        "release-watch": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-node"),
            ("name", "Read what learners see against main"),
            ("name", "Compare what is signed with what learners see"),
            ("uses", "actions/upload-artifact"),
        ),
    },
    "maintenance-rotation-readiness.yml": {
        "rotation": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("name", "Build rotation readiness passport"),
            ("uses", "actions/upload-artifact"),
            ("name", "Route due rotation review"),
            ("name", "Translate rotation routing result"),
        ),
    },
    "maintenance-expiring-tests.yml": {
        "expiring-tests": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("uses", "actions/setup-node"),
            ("name", "Install — test dependencies and the clock tool"),
            ("name", "Build both sites"),
            ("name", "Start local review servers"),
            ("name", "Run every suite 60 days ahead"),
            ("uses", "actions/upload-artifact"),
        ),
    },
    "maintenance-queue-runner.yml": {
        "queue-runner": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("name", "Install — validator dependencies"),
            ("uses", "actions/setup-node"),
            ("name", "Skip while an automated queue pull request is still open"),
            ("name", "Run the one autonomous queue task"),
            ("name", "Validate — registry schemas and clinical contracts"),
            ("name", "Validate — shipped pages are derived from current producers"),
            ("name", "Unit — root node regression tests (tests/*.test.mjs)"),
            ("name", "Push the automation branch"),
            ("name", "Open the draft pull request"),
            ("name", "Record the pushed branch that has no pull request"),
            ("uses", "actions/upload-artifact"),
        ),
    },
    "maintenance-sp-health-monitor.yml": {
        "monitor": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("name", "Check public content-free Interview Room receipt"),
            ("uses", "actions/upload-artifact"),
        ),
    },
    "surveillance-citations.yml": {
        "citation-check": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("name", "Install dependencies"),
            ("name", "Prepare run directory"),
            ("name", "Hydrate rolling surveillance inbox"),
            ("name", "Check source URLs and cited identifiers"),
            ("name", "Audit — propose identifiers for grandfathered citations "
                     "(Option B, non-blocking)"),
            ("name", "Sync findings into issues and reports"),
            ("name", "Rebuild faculty status page from live issue state"),
            ("uses", "actions/upload-artifact"),
            ("name", "Publish rolling surveillance inbox"),
        ),
    },
    "surveillance-evidence-watch.yml": {
        "evidence-watch": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("name", "Install dependencies"),
            ("name", "Prepare run directory"),
            ("name", "Hydrate rolling surveillance inbox"),
            ("name", "Query PubMed and openFDA for new evidence and label changes"),
            ("name", "Sync findings into issues and reports"),
            ("name", "Rebuild faculty status page from live issue state"),
            ("uses", "actions/upload-artifact"),
            ("name", "Publish rolling surveillance inbox"),
        ),
    },
    "surveillance-guideline.yml": {
        "guideline-delta": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("name", "Install dependencies"),
            ("name", "Prepare run directory"),
            ("name", "Hydrate rolling surveillance inbox"),
            ("name", "Crawl and diff sources"),
            ("name", "Sync findings into issues and reports"),
            ("name", "Rebuild faculty status page from live issue state"),
            ("uses", "actions/upload-artifact"),
            ("name", "Publish rolling surveillance inbox"),
            ("name", "Open attestation update PRs"),
        ),
    },
    "surveillance-link-monitor.yml": {
        "link-audit": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("name", "Prepare run directory"),
            ("name", "Hydrate rolling surveillance inbox"),
            ("uses", "lycheeverse/lychee-action"),
            ("name", "Parse lychee report into findings"),
            ("name", "Sync findings into issues and reports"),
            ("name", "Rebuild faculty status page from live issue state"),
            ("uses", "actions/upload-artifact"),
            ("name", "Publish rolling surveillance inbox"),
        ),
    },
    "surveillance-resource-intake.yml": {
        "resource-intake": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("name", "Install dependencies"),
            ("name", "Prepare run directory"),
            ("name", "Hydrate rolling surveillance inbox"),
            ("name", "Crawl candidate resources"),
            ("name", "Sync findings into digest and report"),
            ("name", "Rebuild faculty status page from live issue state"),
            ("uses", "actions/upload-artifact"),
            ("name", "Publish rolling surveillance inbox"),
        ),
    },
    ESCALATION_FILE: {
        "escalate": (
            ("uses", "actions/checkout"),
            ("uses", "actions/setup-python"),
            ("name", "Read the rolling escalation issue"),
            ("name", "Capture the first error line from the failed run"),
            ("name", "Read the successful queue run outcome"),
            ("name", "Render the escalation decision"),
            ("name", "Upsert the rolling escalation issue"),
        ),
    },
}
# SHA-256 of each GitHub-compatible workflow projection serialized canonically.
# Native true/false values stay typed, `on` stays a string, and action inputs
# use runner-coerced string semantics. Pin comments are validated separately.
EXPECTED_WORKFLOW_CONTRACT_DIGESTS = {
    "surveillance-firecrawl.yml": "4845dc39a03fa1e80da9034f228c8a97e6e86e4ed803d7b09b35c582a3fe88dc",
    ESCALATION_FILE: (
        "8c5d8d5059ab8d0d0336379e7db41cd3980128b2d937667c00609186eb86deca"
    ),
    "ci.yml": "c4c094d61d30411d49c0d333f4784ec2b6601a40d4c99fc640b004f40dc143e8",
    "maintenance-governance-digest.yml": (
        "fa69401d6a2ddbbf4d1b1fba20760ead231e953acf5d9e60d7ae1269e8dc853b"
    ),
    "maintenance-heartbeat.yml": (
        "a200087cad8c8bda9d28134e367c63ccf5ca1487a58ee8d62f14e417f07266e2"
    ),
    "maintenance-monthly-review.yml": (
        "e693d9d4d25371dc57b399cf956a9ebaf213b243cf24892a49bcfad23f90c761"
    ),
    "maintenance-queue-runner.yml": (
        "b4f1c920362f270e4cf71c8dc10a1350f92b3541753a40a6a9435fbb092961ef"
    ),
    "maintenance-release-watch.yml": (
        "5f8f516540d2ee4194133eb59c7e1f85de6b9d6d13db21749b215722e90bdf01"
    ),
    "maintenance-production-canary.yml": (
        "6dcbefb1a7008afd8218cfe6cd7a530fba6c99668430d494f55d83069339ebcc"
    ),
    "maintenance-rotation-readiness.yml": (
        "c46228b9f5477c9430a7014b6a2cccc77d8846b875c2e563d45f8183340838a1"
    ),
    "maintenance-expiring-tests.yml": (
        "8ef4d3c78178f8761b39587f36b4318fbe59794a425f0f124897b1c6b7c04b94"
    ),
    "maintenance-sp-health-monitor.yml": (
        "17dfbaf3e47f76d16daa54e7cb7f4dc6e0e50c26a4552807bd1099274145a2b1"
    ),
    "surveillance-citations.yml": (
        "00f92cb960cf444a70946ed0884eb0e10f8fba96fe73d53b5c468065c6d7decd"
    ),
    "surveillance-evidence-watch.yml": (
        "7d9646766c9d4a982001c70ba2f9b7fc783c419d69a86df4d7c6acf2931ebd8a"
    ),
    "surveillance-guideline.yml": (
        "7a36414d1304f2f600c8cf071539f2114a39c39c9fefbaebb79f75dd299314b5"
    ),
    "surveillance-link-monitor.yml": (
        "3d6210e69d83cc4bab5fbc71be313ca50a3e772bb29a974bd31bf689ed0ad180"
    ),
    "surveillance-resource-intake.yml": (
        "956934d851970f5058e02a98130bdad18d51a095e434f4bef70cdbe231c7f999"
    ),
}


class _DuplicateMappingKeyError(yaml.YAMLError):
    """A YAML mapping repeats a key at the same nesting level."""


class _UniqueKeyActionsLoader(yaml.SafeLoader):
    """GitHub-compatible boolean/on semantics plus unique mapping keys."""


_BOOL_TAG = "tag:yaml.org,2002:bool"
_NULL_TAG = "tag:yaml.org,2002:null"
_INT_TAG = "tag:yaml.org,2002:int"
_FLOAT_TAG = "tag:yaml.org,2002:float"
_BOOL_PATTERN = re.compile(r"^(?:true|True|TRUE|false|False|FALSE)$")
# Keep PyYAML's process-global SafeLoader resolvers untouched.
_UniqueKeyActionsLoader.yaml_implicit_resolvers = {
    initial: list(resolvers)
    for initial, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.items()
}
for _initial, _resolvers in _UniqueKeyActionsLoader.yaml_implicit_resolvers.items():
    _UniqueKeyActionsLoader.yaml_implicit_resolvers[_initial] = [
        (tag, pattern)
        for tag, pattern in _resolvers
        if tag != _BOOL_TAG
    ]
_UniqueKeyActionsLoader.add_implicit_resolver(
    _BOOL_TAG,
    _BOOL_PATTERN,
    list("tTfF"),
)


def _construct_actions_bool(loader, node):
    value = loader.construct_scalar(node)
    if _BOOL_PATTERN.fullmatch(value) is None:
        raise yaml.constructor.ConstructorError(
            "while constructing a boolean",
            node.start_mark,
            "expected true or false",
            node.start_mark,
        )
    return value.lower() == "true"


def _construct_actions_null(loader, node):
    value = loader.construct_scalar(node)
    if value not in {"", "~", "null", "Null", "NULL"}:
        raise yaml.constructor.ConstructorError(
            "while constructing a null",
            node.start_mark,
            "expected an empty or null value",
            node.start_mark,
        )
    return None


def _construct_actions_int(loader, node):
    value = loader.construct_scalar(node)
    if ":" in value:
        raise yaml.constructor.ConstructorError(
            "while constructing an integer",
            node.start_mark,
            "legacy sexagesimal values are not supported",
            node.start_mark,
        )
    return yaml.constructor.SafeConstructor.construct_yaml_int(loader, node)


def _construct_actions_float(loader, node):
    value = loader.construct_scalar(node)
    if ":" in value:
        raise yaml.constructor.ConstructorError(
            "while constructing a float",
            node.start_mark,
            "legacy sexagesimal values are not supported",
            node.start_mark,
        )
    return yaml.constructor.SafeConstructor.construct_yaml_float(loader, node)


def _construct_unique_mapping(loader, node, deep=False):
    mapping = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=deep)
        try:
            duplicate = key in mapping
        except TypeError as exc:
            raise yaml.constructor.ConstructorError(
                "while constructing a mapping",
                node.start_mark,
                "found an unhashable key",
                key_node.start_mark,
            ) from exc
        if duplicate:
            raise _DuplicateMappingKeyError("duplicate mapping key")
        mapping[key] = loader.construct_object(value_node, deep=deep)
    return mapping


_UniqueKeyActionsLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG,
    _construct_unique_mapping,
)
_UniqueKeyActionsLoader.add_constructor(
    _BOOL_TAG,
    _construct_actions_bool,
)
_UniqueKeyActionsLoader.add_constructor(
    _NULL_TAG,
    _construct_actions_null,
)
_UniqueKeyActionsLoader.add_constructor(
    _INT_TAG,
    _construct_actions_int,
)
_UniqueKeyActionsLoader.add_constructor(
    _FLOAT_TAG,
    _construct_actions_float,
)


CRITICAL_STEPS = {
    "ci.yml": {
        "build-test-validate": (
            (
                "Unit — scheduled maintenance",
                "python3 -m unittest discover -s tests/maintenance "
                "-p 'test_*.py' -v",
                None,
                "required CI gate",
            ),
            (
                "Validate — scheduled workflow contracts",
                "python3 13_Faculty_Resources/_automation/maintenance/"
                "validate_scheduled_workflows.py",
                None,
                "required CI gate",
            ),
            # PR-only by design: the base is the merge-base of `origin/<github.base_ref>` and
            # the checkout, a range only a PR has, and the rule is about a PR's range. The `if`
            # is therefore pinned as part of the contract — widening it to every event would
            # make the step exit 2 on every push, and exit 2 is a failure, not a skip. The
            # event's `base.sha` is the fallback only: GitHub refreshes it just when the
            # merge-base moves, so on a PR held open while main advances it is stale and the
            # range carries other PRs' commits (#1119, 2026-11-10). The deck and attestation
            # commands are load-bearing too: on attest/pending the console's own promotions
            # still have to bind to the text they attest.
            (
                "Guard — governance/content separation",
                'BASE_SHA="$EVENT_BASE_SHA"\n'
                'if MERGE_BASE="$(git merge-base "origin/$BASE_REF" HEAD 2>/dev/null)"; '
                'then BASE_SHA="$MERGE_BASE"; fi\n'
                'if [[ ! "$BASE_SHA" =~ ^[0-9a-f]{40}$ ]]; then '
                'echo "::error::no base sha"; exit 2; fi\n'
                'echo "PR base $BASE_SHA = merge-base(origin/$BASE_REF, HEAD); '
                'event base.sha $EVENT_BASE_SHA"\n'
                "python3 bin/check_governance_separation.py "
                '--base "$BASE_SHA" --head HEAD --head-branch "$HEAD_BRANCH"\n'
                'python3 bin/check_deck_card_stability.py --base "$BASE_SHA"\n'
                'if [ "$HEAD_BRANCH" = "attest/pending" ]; then\n'
                "  python3 bin/check_attestation_hashes.py --strict "
                '--base "$BASE_SHA"\n'
                "fi",
                "github.event_name == 'pull_request'",
                "required CI gate",
            ),
            # PR-only, for the same reason as the step above: the rule is about a PR's commit
            # range, measured from the same merge-base with the same fallback. The self-test is
            # inside the same `run:` deliberately — a falsification that does not run beside the
            # gate it falsifies is what check_vacuity.py exists to catch, and pinning both
            # commands here is what stops a later agent from clearing a red by deleting one of
            # them and recomputing the digest.
            (
                "Guard — policy/content separation",
                'BASE_SHA="$EVENT_BASE_SHA"\n'
                'if MERGE_BASE="$(git merge-base "origin/$BASE_REF" HEAD 2>/dev/null)"; '
                'then BASE_SHA="$MERGE_BASE"; fi\n'
                'if [[ ! "$BASE_SHA" =~ ^[0-9a-f]{40}$ ]]; then '
                'echo "::error::no base sha"; exit 2; fi\n'
                "python3 bin/check_policy_content_separation.py --self-test\n"
                'python3 bin/check_policy_content_separation.py --base "$BASE_SHA"',
                "github.event_name == 'pull_request'",
                "required CI gate",
            ),
            # NOT PR-only: a citation's attribution is a property of the tree, not of a diff,
            # so this runs on every event. All three commands are pinned. The third is the
            # falsification for the Option-B sweep, whose GATE half deliberately does not run
            # here — it searches PubMed live and belongs on a schedule, not in the merge path.
            (
                "Guard — citation attribution",
                "python3 bin/check_citation_attribution.py --self-test\n"
                "python3 bin/check_citation_attribution.py\n"
                "python3 bin/audit_citation_allowlist.py --self-test",
                None,
                "required CI gate",
            ),
            (
                "Unit — root node regression tests (tests/*.test.mjs)",
                "node --test tests/*.test.mjs",
                None,
                "required CI gate",
            ),
            # Both commands pinned: the self-test plants a flagged and a blocked draft and asserts
            # they go red, so deleting it to clear a red would leave a gate that can pass over
            # nothing. See bin/check-qbank-drafts.mjs (decision qbank-drafts-phone-attestable).
            (
                "Validate — question-bank drafts are attestable from the phone",
                "node bin/check-qbank-drafts.mjs --self-test\n"
                "node bin/check-qbank-drafts.mjs",
                None,
                "required CI gate",
            ),
            # Self-test and live check pinned together, for the same reason as the step above.
            (
                "Validate — question-bank answer-length cue ratchet",
                "python3 bin/check_qbank_length_cue.py --self-test\n"
                "python3 bin/check_qbank_length_cue.py",
                None,
                "required CI gate",
            ),
            (
                "Validate — canonical clinical claims",
                "python3 bin/validate_canonical_claims.py --self-test\n"
                "python3 bin/validate_canonical_claims.py",
                None,
                "required CI gate",
            ),
            (
                "Build + static QA gate (ms3)",
                "bash 13_Faculty_Resources/_automation/site_build/"
                "build_and_check.sh ms3",
                None,
                "required CI build gate",
            ),
            (
                "Build + static QA gate (res)",
                "bash 13_Faculty_Resources/_automation/site_build/"
                "build_and_check.sh res",
                None,
                "required CI build gate",
            ),
        ),
        "smoke-tests": (
            (
                "Check 1: nav crawl + two-audience rotation edition journeys — ms3 + res",
                "cd tests/smoke\n"
                "npx playwright test --project=nav-ms3 --project=nav-res",
                None,
                "required CI navigation gate",
            ),
            (
                "Check 2: LFS integrity — Netlify deploy preview",
                """cd tests/smoke
# Derive the deploy-preview URL from the PR number (if this is a PR run).
# Netlify deploy previews use the pattern:
#   https://deploy-preview-{PR}--{site-slug}.netlify.app
# Probe first; skip gracefully if the deploy isn't live yet.
PR_NUM="${{ github.event.pull_request.number }}"
if [ "${{ github.event_name }}" = "pull_request" ] && [ -n "$PR_NUM" ]; then
  MS3_CANDIDATE="https://deploy-preview-${PR_NUM}--une-ms3-psychiatry.netlify.app"
  RES_CANDIDATE="https://deploy-preview-${PR_NUM}--mmc-psychiatry-residents-sanford.netlify.app"
  if curl -sf --head --max-time 8 "$MS3_CANDIDATE" >/dev/null 2>&1; then
    export MS3_DEPLOY_URL="$MS3_CANDIDATE"
    export RES_DEPLOY_URL="$RES_CANDIDATE"
    echo "Deploy preview ready — LFS check will run against $MS3_CANDIDATE"
  else
    echo "Deploy preview not yet live — LFS check will be skipped (set MS3_DEPLOY_URL manually to force)"
  fi
else
  export MS3_DEPLOY_URL="https://une-ms3-psychiatry.netlify.app"
  export RES_DEPLOY_URL="https://mmc-psychiatry-residents-sanford.netlify.app"
  echo "Scheduled/manual release rehearsal — LFS check will run against production learner sites"
fi
npx playwright test --project=lfs""",
                None,
                "required CI LFS gate",
            ),
        ),
    },
    "maintenance-sp-health-monitor.yml": {
        "monitor": (
            (
                "Check public content-free Interview Room receipt",
                "python3 13_Faculty_Resources/_automation/maintenance/"
                "sp_health_monitor.py --url "
                "https://sp-interview-proxy.netlify.app/api/sp/health-status "
                '--out "$RUNNER_TEMP/sp-health-monitor.json"',
                None,
                "required SP health gate",
            ),
        ),
    },
    "maintenance-release-watch.yml": {
        "release-watch": (
            (
                "Read what learners see against main",
                'node bin/release_watch.mjs --out "$RUNNER_TEMP/release-watch.json"',
                None,
                "required release watch",
            ),
            (
                "Compare what is signed with what learners see",
                'python3 bin/check_attestation_delivery.py --out "$RUNNER_TEMP/attestation-delivery.json"',
                "always()",
                "required attestation delivery check",
            ),
        ),
    },
    "maintenance-production-canary.yml": {
        "production-canary": (
            (
                "Check learner production revision parity",
                "python3 13_Faculty_Resources/_automation/maintenance/"
                "production_revision_parity.py --attempts 3 --retry-delay 60 "
                '--out "$RUNNER_TEMP/production-revision-parity.json"',
                "always()",
                "required production revision parity gate",
            ),
            (
                "Resolve the revision production serves",
                "python3 13_Faculty_Resources/_automation/maintenance/"
                "production_revision_parity.py --attempts 3 --retry-delay 60 "
                '--out "$RUNNER_TEMP/served-revision.json" '
                '--github-output "$GITHUB_OUTPUT"',
                None,
                "required production served-revision resolution",
            ),
            (
                "Install Playwright and Chromium",
                "cd served/tests/smoke\nnpm ci\n"
                "npx playwright install chromium --with-deps",
                None,
                "required production canary install",
            ),
            (
                "Crawl both public learner sites",
                "cd served/tests/smoke\n"
                "npx playwright test --project=canary-ms3 "
                "--project=canary-res --workers=2 --retries=2",
                None,
                "required production navigation gate",
            ),
            (
                "Build content-free release twin",
                "python3 13_Faculty_Resources/_automation/maintenance/"
                "production_canary.py --config "
                "13_Faculty_Resources/_automation/maintenance/"
                'maintenance_config.json --source-sha "$GITHUB_SHA" '
                '--out "$RUNNER_TEMP/release-twin.json"',
                "always()",
                "required production release-twin gate",
            ),
        ),
    },
    "maintenance-heartbeat.yml": {
        "heartbeat": (
            (
                "Install workflow parser",
                "python3 -m pip install PyYAML==6.0.2",
                None,
                "required heartbeat parser install",
            ),
            (
                "Evaluate scheduled workflow freshness",
                "python3 13_Faculty_Resources/_automation/maintenance/"
                'workflow_heartbeat.py --out "$RUNNER_TEMP/'
                'workflow-heartbeat.json"',
                None,
                "required heartbeat gate",
            ),
            (
                "Detect stranded auto-merge pull requests",
                "python3 13_Faculty_Resources/_automation/maintenance/"
                'stranded_prs.py --out "$RUNNER_TEMP/stranded-prs.json"',
                "always()",
                "required stranded pull request gate",
            ),
            (
                "Detect automation branches without open pull requests",
                "python3 13_Faculty_Resources/_automation/maintenance/"
                'automation_branch_prs.py --out "$RUNNER_TEMP/automation-branch-prs.json"',
                "always()",
                "required automation branch pull request gate",
            ),
            (
                "Detect branch ruleset drift",
                "python3 bin/check_ruleset_drift.py",
                "always()",
                "required ruleset drift gate",
            ),
        ),
    },
    "maintenance-governance-digest.yml": {
        "governance": (
            (
                "Build faculty governance digest",
                """mkdir -p "$RUNNER_TEMP/maintenance-governance"
set +e
node 13_Faculty_Resources/_automation/maintenance/governance_digest.mjs \\
  --out-json "$RUNNER_TEMP/maintenance-governance/governance.json" \\
  --out-md "$RUNNER_TEMP/maintenance-governance/governance.md"
code=$?
set -e
echo "exit_code=$code" >> "$GITHUB_OUTPUT"
exit 0""",
                None,
                "required governance capture",
            ),
            (
                "Detect stranded faculty attestations",
                """mkdir -p "$RUNNER_TEMP/maintenance-governance"
set +e
python3 13_Faculty_Resources/_automation/maintenance/stranded_attestations.py \\
  --out "$RUNNER_TEMP/maintenance-governance/stranded-attestations.json"
code=$?
set -e
echo "exit_code=$code" >> "$GITHUB_OUTPUT"
exit 0""",
                None,
                "required stranded-attestation capture",
            ),
            (
                "Route faculty governance review",
                "python3 13_Faculty_Resources/_automation/maintenance/"
                "maintenance_issue.py --kind governance "
                '--report "$RUNNER_TEMP/maintenance-governance/governance.json" '
                '--run-url "$RUN_URL" '
                '--artifact-url "$ARTIFACT_URL"',
                "always()",
                "required governance router",
            ),
            (
                "Preserve governance gate result",
                """for code in "${{ steps.governance.outputs.exit_code }}" \\
            "${{ steps.attestations.outputs.exit_code }}"; do
  case "$code" in
    "0") ;;
    "1"|"2") exit "$code" ;;
    *) exit 2 ;;
  esac
done
exit 0""",
                "always()",
                "governance finalizer",
            ),
        ),
    },
    "maintenance-monthly-review.yml": {
        "monthly": (
            (
                "Build evidence and operations review",
                """mkdir -p "$RUNNER_TEMP/maintenance-monthly"
set +e
python3 tools/evidence_registry/validate.py --check-generated
evidence_code=$?
python3 13_Faculty_Resources/_automation/maintenance/monthly_review.py \\
  --out-json "$RUNNER_TEMP/maintenance-monthly/monthly.json" \\
  --out-md "$RUNNER_TEMP/maintenance-monthly/monthly.md"
review_code=$?
set -e
if [ "$evidence_code" -ne 0 ] && [ "$review_code" -eq 0 ]; then
  review_code=2
fi
echo "exit_code=$review_code" >> "$GITHUB_OUTPUT"
exit 0""",
                None,
                "required monthly capture",
            ),
            (
                "Route evidence and operations review",
                "python3 13_Faculty_Resources/_automation/maintenance/"
                "maintenance_issue.py --kind monthly "
                '--report "$RUNNER_TEMP/maintenance-monthly/monthly.json" '
                '--run-url "$RUN_URL" '
                '--artifact-url "$ARTIFACT_URL"',
                "always()",
                "required monthly router",
            ),
            (
                "Preserve monthly gate result",
                """code="${{ steps.monthly.outputs.exit_code }}"
case "$code" in
  "0") exit 0 ;;
  "1"|"2") exit "$code" ;;
  *) exit 2 ;;
esac""",
                "always()",
                "monthly finalizer",
            ),
        ),
    },
    "maintenance-rotation-readiness.yml": {
        "rotation": (
            (
                "Build rotation readiness passport",
                """mkdir -p "$RUNNER_TEMP/maintenance-rotation"
set +e
python3 13_Faculty_Resources/_automation/maintenance/rotation_readiness.py \\
  --config 13_Faculty_Resources/_automation/maintenance/rotation_blocks.json \\
  --out-json "$RUNNER_TEMP/maintenance-rotation/rotation.json" \\
  --out-md "$RUNNER_TEMP/maintenance-rotation/rotation.md"
code=$?
set -e
echo "exit_code=$code" >> "$GITHUB_OUTPUT"
exit 0""",
                None,
                "required rotation capture",
            ),
            (
                "Route due rotation review",
                "python3 13_Faculty_Resources/_automation/maintenance/"
                "maintenance_issue.py --kind rotation "
                '--report "$RUNNER_TEMP/maintenance-rotation/rotation.json" '
                '--run-url "$RUN_URL" '
                '--artifact-url "$ARTIFACT_URL"',
                "${{ always() && steps.rotation.outputs.exit_code == '10' }}",
                "required rotation router",
            ),
            (
                "Translate rotation routing result",
                """code="${{ steps.rotation.outputs.exit_code }}"
case "$code" in
  "0"|"10") exit 0 ;;
  "1"|"2") exit "$code" ;;
  *) exit 2 ;;
esac""",
                "always()",
                "rotation finalizer",
            ),
        ),
    },
}


def _error(errors, name, message):
    errors.append(f"{name}: {message}")


def _action_input_string(value):
    if value is None:
        return ""
    if type(value) is bool:
        return "true" if value else "false"
    if type(value) in {int, float}:
        return str(value)
    return value


def _normalize_action_inputs(workflow):
    jobs = workflow.get("jobs")
    if not isinstance(jobs, dict):
        return
    for job in jobs.values():
        if not isinstance(job, dict) or not isinstance(job.get("steps"), list):
            continue
        for step in job["steps"]:
            if (
                not isinstance(step, dict)
                or not isinstance(step.get("uses"), str)
                or not isinstance(step.get("with"), dict)
            ):
                continue
            step["with"] = {
                key: _action_input_string(value)
                for key, value in step["with"].items()
            }


def _load(root, name, errors):
    path = root / WORKFLOW_DIR / name
    try:
        source = path.read_text(encoding="utf-8")
        parsed = yaml.load(source, Loader=_UniqueKeyActionsLoader)
    except _DuplicateMappingKeyError:
        _error(errors, name, "duplicate mapping key is forbidden")
        return None, ""
    except (OSError, UnicodeDecodeError, yaml.YAMLError) as exc:
        _error(errors, name, f"cannot parse workflow ({type(exc).__name__})")
        return None, ""
    if not isinstance(parsed, dict):
        _error(errors, name, "workflow root must be a mapping")
        return None, source
    _normalize_action_inputs(parsed)
    return parsed, source


def _steps(workflow):
    jobs = workflow.get("jobs")
    if not isinstance(jobs, dict):
        return []
    result = []
    for job in jobs.values():
        if isinstance(job, dict) and isinstance(job.get("steps"), list):
            result.extend(
                step for step in job["steps"] if isinstance(step, dict)
            )
    return result


def _validate_job_boundaries(name, workflow, errors):
    if "defaults" in workflow:
        _error(errors, name, "workflow defaults override is forbidden")
    if "shell" in workflow:
        _error(errors, name, "workflow shell override is forbidden")
    if "continue-on-error" in workflow:
        _error(errors, name, "workflow continue-on-error is forbidden")
    jobs = workflow.get("jobs")
    if not isinstance(jobs, dict):
        return
    expected_job_ids = EXPECTED_JOB_IDS.get(name)
    if expected_job_ids is not None and set(jobs) != expected_job_ids:
        _error(errors, name, "job IDs do not match the exact workflow contract")
    for job_id, job in jobs.items():
        if not isinstance(job, dict):
            _error(errors, name, f"job {job_id!r} must be a mapping")
            continue
        if "uses" in job:
            _error(errors, name, f"job-level uses is forbidden for {job_id!r}")
        # The manual evidence probe has a strictly narrower read-only token.
        readonly_probe = (name == "surveillance-firecrawl.yml" and job_id == "comparison-probe"
                          and job.get("permissions") == {"contents": "read"})
        if name == "surveillance-firecrawl.yml" and job_id == "comparison-probe" and not readonly_probe:
            _error(errors, name, "comparison probe must have contents: read only")
        if "permissions" in job and not readonly_probe:
            _error(
                errors,
                name,
                f"job-level permissions override is forbidden for {job_id!r}",
            )
        if "defaults" in job:
            _error(errors, name, f"job defaults override is forbidden for {job_id!r}")
        if "shell" in job:
            _error(errors, name, f"job shell override is forbidden for {job_id!r}")
        if "continue-on-error" in job:
            _error(
                errors,
                name,
                f"job continue-on-error is forbidden for {job_id!r}",
            )
        job_env = job.get("env")
        if isinstance(job_env, dict) and any(
            isinstance(value, str)
            and re.search(r"\$\{\{[^}]*\brunner\s*(?:\.|\[)", value)
            for value in job_env.values()
        ):
            _error(
                errors,
                name,
                "runner context is unavailable in job-level env",
            )
        firecrawl_condition = {
            "evidence-review": "${{ github.event_name != 'workflow_dispatch' || !inputs.comparison_probe }}",
            "comparison-probe": "${{ github.event_name == 'workflow_dispatch' && inputs.comparison_probe }}",
        }.get(job_id) if name == "surveillance-firecrawl.yml" else None
        if firecrawl_condition and job.get("if") != firecrawl_condition:
            _error(errors, name, "Firecrawl manual probe and scheduled collection must be isolated")
        if name in EXPECTED_CRONS and "if" in job and not firecrawl_condition:
            _error(
                errors,
                name,
                f"job {job_id!r} must not exclude schedule events",
            )


def _step_identity(step):
    uses = step.get("uses")
    if isinstance(uses, str):
        return "uses", uses.partition("@")[0]
    return "name", step.get("name")


def _validate_step_inventory(name, workflow, errors):
    jobs = workflow.get("jobs")
    if not isinstance(jobs, dict):
        return
    for job_id, expected in EXPECTED_STEP_INVENTORIES[name].items():
        job = jobs.get(job_id)
        raw_steps = job.get("steps") if isinstance(job, dict) else None
        if not isinstance(raw_steps, list) or any(
            not isinstance(step, dict) for step in raw_steps
        ):
            _error(errors, name, f"step inventory is malformed for job {job_id!r}")
            continue
        actual = tuple(_step_identity(step) for step in raw_steps)
        if actual != expected:
            _error(
                errors,
                name,
                f"step inventory does not match exact contract for job {job_id!r}",
            )


def _validate_execution_boundaries(name, workflow, errors):
    for step in _steps(workflow):
        if "defaults" in step:
            _error(errors, name, "step defaults override is forbidden")
        if "shell" in step:
            _error(errors, name, "step shell override is forbidden")
        if "continue-on-error" in step:
            _error(errors, name, "step continue-on-error is forbidden")


def _contract_digest(value):
    canonical = json.dumps(
        value,
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    return hashlib.sha256(canonical).hexdigest()


def _validate_exact_workflow_contract(name, workflow, errors):
    if _contract_digest(workflow) != EXPECTED_WORKFLOW_CONTRACT_DIGESTS[name]:
        _error(
            errors,
            name,
            "workflow contract, including job and step contract, "
            "does not match exact contract",
        )


def _normalized_run(step):
    run = step.get("run")
    return run.strip() if isinstance(run, str) else None


def _validate_critical_steps(name, workflow, errors):
    jobs = workflow.get("jobs")
    if not isinstance(jobs, dict):
        return
    for job_id, expected_steps in CRITICAL_STEPS.get(name, {}).items():
        job = jobs.get(job_id)
        if not isinstance(job, dict) or not isinstance(job.get("steps"), list):
            _error(errors, name, f"required job {job_id!r} is missing")
            continue
        steps = [step for step in job["steps"] if isinstance(step, dict)]
        for step_name, expected_run, expected_if, label in expected_steps:
            matches = [step for step in steps if step.get("name") == step_name]
            if len(matches) != 1:
                _error(
                    errors,
                    name,
                    f"{label} must appear exactly once",
                )
                continue
            step = matches[0]
            if _normalized_run(step) != expected_run.strip():
                _error(errors, name, f"{label} command structure is invalid")
            if expected_if is None:
                if "if" in step:
                    _error(errors, name, f"{label} must not exclude schedule events")
            elif step.get("if") != expected_if:
                _error(errors, name, f"{label} must not exclude schedule events")


def _runs(steps):
    return "\n".join(
        step.get("run", "") for step in steps if isinstance(step.get("run", ""), str)
    )


def _values(value):
    if isinstance(value, dict):
        return [item for nested in value.values() for item in _values(nested)]
    if isinstance(value, list):
        return [item for nested in value for item in _values(nested)]
    return [value]


def _validate_cron(name, workflow, errors):
    try:
        schedule = workflow["on"]["schedule"]
    except (KeyError, TypeError):
        _error(errors, name, "schedule trigger is missing")
        return
    expected = [{"cron": EXPECTED_CRONS[name]}]
    if schedule != expected:
        _error(errors, name, f"schedule must be exactly {expected!r}")


def _mapping_node_value(node, key):
    if not isinstance(node, MappingNode):
        return None
    for key_node, value_node in node.value:
        if isinstance(key_node, ScalarNode) and key_node.value == key:
            return value_node
    return None


def _step_use_source_lines(source):
    document = yaml.compose(source, Loader=yaml.BaseLoader)
    jobs = _mapping_node_value(document, "jobs")
    if not isinstance(jobs, MappingNode):
        return []
    lines = source.splitlines()
    occurrences = []
    # An aliased action step reuses this mark and therefore cannot reuse one
    # semantic-tag comment for multiple parsed `uses` occurrences.
    seen_source_keys = set()
    for _job_key, job in jobs.value:
        steps = _mapping_node_value(job, "steps")
        if not isinstance(steps, SequenceNode):
            continue
        for step in steps.value:
            if not isinstance(step, MappingNode):
                continue
            for key_node, value_node in step.value:
                if (
                    not isinstance(key_node, ScalarNode)
                    or key_node.value != "uses"
                    or not isinstance(value_node, ScalarNode)
                    or key_node.start_mark.index in seen_source_keys
                ):
                    continue
                seen_source_keys.add(key_node.start_mark.index)
                occurrences.append(
                    (
                        value_node.value,
                        lines[key_node.start_mark.line],
                    )
                )
    return occurrences


def _validate_actions(name, source, steps, errors):
    parsed_counts = Counter()
    for step in steps:
        uses = step.get("uses")
        if not isinstance(uses, str) or uses.startswith("./"):
            continue
        action, separator, revision = uses.partition("@")
        if (
            separator != "@"
            or action not in PINNED_ACTIONS
            or revision != PINNED_ACTIONS[action]
        ):
            _error(errors, name, f"unapproved action reference {uses!r}")
            continue
        parsed_counts[(action, revision)] += 1

    tagged_counts = Counter()
    for uses, source_line in _step_use_source_lines(source):
        action, separator, revision = uses.partition("@")
        if (
            separator != "@"
            or action not in PINNED_ACTIONS
            or revision != PINNED_ACTIONS[action]
        ):
            continue
        tagged_line = re.compile(
            rf"[ \t]*(?:-[ \t]+)?uses:[ \t]*{re.escape(action)}@"
            rf"{revision}[ \t]+#[ \t]*{PIN_TAGS[action]}[ \t]*"
        )
        if tagged_line.fullmatch(source_line):
            tagged_counts[(action, revision)] += 1

    for (action, revision), parsed_count in parsed_counts.items():
        tagged_count = tagged_counts[(action, revision)]
        if tagged_count != parsed_count:
            _error(
                errors,
                name,
                f"{action} pin must retain semantic tag on every occurrence "
                f"({tagged_count}/{parsed_count})",
            )


def _validate_uploads(name, steps, errors):
    for step in steps:
        uses = step.get("uses", "")
        if not isinstance(uses, str) or not uses.startswith(
            "actions/upload-artifact@"
        ):
            continue
        config = step.get("with")
        if not isinstance(config, dict):
            _error(errors, name, "artifact upload is missing configuration")
            continue
        try:
            retention = int(config["retention-days"])
        except (KeyError, TypeError, ValueError):
            _error(errors, name, "artifact retention is missing or malformed")
            continue
        if retention > 90 or retention <= 0:
            _error(errors, name, "artifact retention must be between 1 and 90 days")
        if name in MAINTENANCE_FILES | SURVEILLANCE_FILES and retention != 90:
            _error(errors, name, "maintenance evidence retention must be 90 days")
        if name == "ci.yml" and config.get("name") == "built-sites":
            # Job-to-job transfer, not evidence: shortest allowed retention,
            # and success-only (a failed build leaves nothing for smoke).
            if retention != 1:
                _error(errors, name, "built-sites transfer retention must be 1 day")
            if "if" in step:
                _error(errors, name, "built-sites transfer must upload only on success")
            continue
        if name == "ci.yml" and retention != 14:
            _error(errors, name, "existing CI smoke artifact retention must remain 14 days")
        if step.get("if") != "always()":
            _error(errors, name, "artifact uploads must run with if: always()")


def _validate_permissions(name, workflow, errors):
    if workflow.get("permissions") != EXPECTED_PERMISSIONS[name]:
        _error(errors, name, "permissions do not match the least-privilege contract")


def _validate_concurrency(name, workflow, errors):
    expected = EXPECTED_CONCURRENCY.get(name)
    if expected is not None and workflow.get("concurrency") != expected:
        _error(errors, name, "concurrency does not match the safe event contract")


def _validate_ci(workflow, errors):
    name = "ci.yml"
    trigger = workflow.get("on")
    jobs = workflow.get("jobs")
    if not isinstance(trigger, dict) or "schedule" not in trigger:
        _error(errors, name, "schedule trigger is not reachable")
    if not isinstance(jobs, dict):
        _error(errors, name, "jobs mapping is missing")
        return
    build = jobs.get("build-test-validate")
    smoke = jobs.get("smoke-tests")
    if not isinstance(build, dict) or not isinstance(smoke, dict):
        _error(errors, name, "authoritative CI jobs are missing")
        return
    if smoke.get("needs") != "build-test-validate":
        _error(errors, name, "smoke-tests must need build-test-validate")
    if "if" in build or "if" in smoke:
        _error(errors, name, "authoritative CI jobs may not exclude schedule events")

    build_steps = build.get("steps", [])
    smoke_steps = smoke.get("steps", [])
    if not isinstance(build_steps, list) or not isinstance(smoke_steps, list):
        _error(errors, name, "authoritative CI steps are malformed")
        return
    res = None
    try:
        ms3 = next(
            index
            for index, step in enumerate(build_steps)
            if step.get("name") == "Build + static QA gate (ms3)"
        )
        res = next(
            index
            for index, step in enumerate(build_steps)
            if step.get("name") == "Build + static QA gate (res)"
        )
        if ms3 >= res:
            raise ValueError
    except (StopIteration, ValueError, AttributeError):
        _error(errors, name, "build-test-validate must build ms3 then res")

    handoff = [
        index
        for index, step in enumerate(build_steps)
        if str(step.get("uses", "")).startswith("actions/upload-artifact@")
        and isinstance(step.get("with"), dict)
        and step["with"].get("name") == "built-sites"
    ]
    if (
        len(handoff) != 1
        or build_steps[handoff[0]]["with"].get("path") != "_build"
        or (res is not None and handoff[0] < res)
    ):
        _error(
            errors,
            name,
            "build-test-validate must publish built-sites after both build gates",
        )

    downloads = [
        index
        for index, step in enumerate(smoke_steps)
        if str(step.get("uses", "")).startswith("actions/download-artifact@")
    ]
    servers = [
        index
        for index, step in enumerate(smoke_steps)
        if step.get("name") == "Start local review servers"
    ]
    if (
        len(downloads) != 1
        or not isinstance(smoke_steps[downloads[0]].get("with"), dict)
        or smoke_steps[downloads[0]]["with"].get("name") != "built-sites"
        or smoke_steps[downloads[0]]["with"].get("path") != "_build"
        or len(servers) != 1
        or downloads[0] >= servers[0]
    ):
        _error(errors, name, "smoke-tests must consume built-sites before serving")


def _validate_production_canary(workflow, errors):
    name = "maintenance-production-canary.yml"
    steps = _steps(workflow)
    run = _runs(steps)
    values = _values(workflow)
    for required in (
        "--project=canary-ms3",
        "--project=canary-res",
        "production_canary.py",
    ):
        if required not in run:
            _error(errors, name, f"production canary step is missing: {required}")
    # The canary must not reuse the nav-* projects. Those carry the client-runtime
    # fault-injection suites, which against live Netlify produce transport noise and no
    # production signal — the 2026-08-21..09-02 daily-red regression. Composition of the
    # canary-* projects is pinned separately by tests/canary-scope.test.mjs.
    for forbidden in ("--project=nav-ms3", "--project=nav-res"):
        if forbidden in run:
            _error(
                errors,
                name,
                f"production canary must not run the build-only project {forbidden}",
            )
    for url in (MS3_URL, RES_URL):
        if url not in values:
            _error(errors, name, f"production URL is missing: {url}")
    _validate_canary_served_revision(steps, errors)


SERVED_REF = "${{ steps.served.outputs.revision }}"
SERVED_SMOKE_DIR = "cd served/tests/smoke\n"


def _validate_canary_served_revision(steps, errors):
    """The crawl must use the specs of the revision both learner sites serve.

    The learner sites publish `release`, which the release train can hold behind
    main; crawling them with main's specs failed a healthy site on 2026-09-27
    (#839). The `release` head is no better -- Netlify may still be building it.
    Each rule below has a mutation test in test_scheduled_workflows.py.
    """
    name = "maintenance-production-canary.yml"

    def index_of(predicate):
        found = [i for i, step in enumerate(steps) if isinstance(step, dict) and predicate(step)]
        return found[0] if len(found) == 1 else None

    resolve = index_of(lambda s: s.get("id") == "served")
    checkout = index_of(
        lambda s: str(s.get("uses", "")).startswith("actions/checkout@")
        and isinstance(s.get("with"), dict) and s["with"].get("path") == "served"
    )
    crawl = index_of(lambda s: s.get("name") == "Crawl both public learner sites")
    install = index_of(lambda s: s.get("name") == "Install Playwright and Chromium")
    resolve_run = str(steps[resolve].get("run", "")) if resolve is not None else ""
    if (
        resolve is None
        or "production_revision_parity.py" not in resolve_run
        or '--github-output "$GITHUB_OUTPUT"' not in resolve_run
        or checkout is None
        or not resolve < checkout
    ):
        _error(errors, name, "production canary must resolve the served revision before crawling")
    if checkout is not None:
        served = steps[checkout]["with"]
        if served.get("ref") != SERVED_REF:
            _error(errors, name, "production canary must crawl the revision production serves")
        # Action inputs load as strings, GitHub's own coercion (see _load).
        if str(served.get("lfs")).lower() != "false":
            _error(errors, name, "production canary served checkout must not fetch Git LFS")
    for index in (install, crawl):
        if (
            index is None
            or checkout is None
            or index < checkout
            or not str(steps[index].get("run", "")).startswith(SERVED_SMOKE_DIR)
        ):
            _error(errors, name, "production canary must crawl from the served checkout")
            break


def _validate_sp_monitor(workflow, errors):
    name = "maintenance-sp-health-monitor.yml"
    run = _runs(_steps(workflow))
    if SP_STATUS_URL not in run:
        _error(errors, name, "public status endpoint is missing")
    scrubbed = run.replace(SP_STATUS_URL, "")
    if "/api/sp" in scrubbed:
        _error(errors, name, "monitor calls a non-status Interview Room route")
    values = "\n".join(str(value) for value in _values(workflow))
    if re.search(
        r"passcode|student-key|authorization|x[-_ ]?key|"
        r"github\.token|secrets\.",
        values,
        re.IGNORECASE,
    ):
        _error(errors, name, "monitor workflow references a credential")


def _step_index(steps, predicate):
    for index, step in enumerate(steps):
        if predicate(step):
            return index
    return None


def _validate_review_workflow(name, workflow, step_id, errors):
    steps = _steps(workflow)
    capture = _step_index(steps, lambda step: step.get("id") == step_id)
    upload = _step_index(steps, lambda step: step.get("id") == "upload")
    route = _step_index(
        steps,
        lambda step: "maintenance_issue.py" in step.get("run", ""),
    )
    enforce = _step_index(steps, lambda step: step.get("id") == "enforce")
    if None in {capture, upload, route, enforce}:
        _error(errors, name, "capture/upload/route/enforce sequence is incomplete")
        return
    if not capture < upload < route < enforce:
        _error(errors, name, "artifact must upload before routing and gate restore")
    if steps[upload].get("if") != "always()" or steps[route].get("if") != "always()":
        _error(errors, name, "upload and issue routing must use if: always()")
    if "${{ steps.upload.outputs.artifact-url }}" not in _values(steps[route]):
        _error(errors, name, "issue router does not receive upload artifact-url")
    capture_run = steps[capture].get("run", "")
    if "set +e" not in capture_run or "exit_code" not in capture_run:
        _error(errors, name, "report exit code is not captured")
    enforce_values = _values(steps[enforce])
    if not any(
        f"${{{{ steps.{step_id}.outputs.exit_code }}}}" in str(value)
        for value in enforce_values
    ):
        _error(errors, name, "captured report exit code is not restored")
    if steps[enforce].get("if") != "always()":
        _error(errors, name, "gate restoration must use if: always()")
    if name == "maintenance-monthly-review.yml":
        if steps[capture].get("env", {}).get("NETLIFY_AUTH_TOKEN") != "${{ secrets.NETLIFY_AUTH_TOKEN }}":
            _error(errors, name, "monthly deploy lookup must use the read-only Netlify token")
        if (
            "tools/evidence_registry/validate.py --check-generated"
            not in capture_run
            or capture_run.index("tools/evidence_registry/validate.py --check-generated")
            > capture_run.index("monthly_review.py")
        ):
            _error(errors, name, "evidence validation must precede monthly review")


def _validate_rotation(workflow, errors):
    name = "maintenance-rotation-readiness.yml"
    steps = _steps(workflow)
    capture = _step_index(steps, lambda step: step.get("id") == "rotation")
    upload = _step_index(steps, lambda step: step.get("id") == "upload")
    route = _step_index(
        steps,
        lambda step: "maintenance_issue.py" in step.get("run", ""),
    )
    enforce = _step_index(steps, lambda step: step.get("id") == "enforce")
    if None in {capture, upload, route, enforce}:
        _error(errors, name, "rotation capture/upload/route/enforce sequence is incomplete")
        return
    if not capture < upload < route < enforce:
        _error(errors, name, "rotation upload/routing order is invalid")
    if "set +e" not in steps[capture].get("run", ""):
        _error(errors, name, "rotation exit 10 is not captured")
    condition = steps[route].get("if", "")
    if "always()" not in condition or "exit_code == '10'" not in condition:
        _error(errors, name, "rotation issue routing is not limited to exit 10")
    if "${{ steps.upload.outputs.artifact-url }}" not in _values(steps[route]):
        _error(errors, name, "rotation router does not receive upload artifact-url")
    enforce_run = steps[enforce].get("run", "")
    if '"0"|"10"' not in enforce_run or 'exit "$code"' not in enforce_run:
        _error(errors, name, "rotation 0/10 exit translation is missing")
    if steps[enforce].get("if") != "always()":
        _error(errors, name, "rotation result translation must use if: always()")


def _validate_forbidden(name, steps, errors):
    run = _runs(steps)
    forbidden = {
        "visual baseline mutation": r"--update-snapshots|update-baselines",
        "automatic issue closure": r"\b(?:gh\s+)?issue\s+close\b",
        "direct GitHub issue API": (
            r"https://api\.github\.com/[^\s\"']*/issues(?:/[^\s\"']*)?"
            r"|\bgh\s+api\b[^\n]*(?:/issues\b|issues/)"
        ),
        "direct push to main": r"\bgit\s+push[^\n]*(?:origin\s+)?main\b",
        "clinical or attestation registry": (
            r"\b(?:question_bank|reviewed|topic_meta)\.json\b"
        ),
    }
    for label, pattern in forbidden.items():
        if re.search(pattern, run, re.IGNORECASE):
            _error(errors, name, f"forbidden {label} command")


def validate_repository(root=REPO_ROOT):
    """Return every parsed workflow contract error; an empty list is valid."""
    root = Path(root)
    errors = []
    documents = {}
    sources = {}
    for name in sorted(SCOPED_FILES):
        document, source = _load(root, name, errors)
        if document is not None:
            documents[name] = document
            sources[name] = source
    for name, workflow in documents.items():
        steps = _steps(workflow)
        _validate_job_boundaries(name, workflow, errors)
        _validate_step_inventory(name, workflow, errors)
        _validate_execution_boundaries(name, workflow, errors)
        _validate_exact_workflow_contract(name, workflow, errors)
        _validate_actions(name, sources[name], steps, errors)
        _validate_uploads(name, steps, errors)
        _validate_permissions(name, workflow, errors)
        _validate_concurrency(name, workflow, errors)
        _validate_critical_steps(name, workflow, errors)
        _validate_forbidden(name, steps, errors)
        if name in EXPECTED_CRONS:
            _validate_cron(name, workflow, errors)

    if "ci.yml" in documents:
        _validate_ci(documents["ci.yml"], errors)
    if "maintenance-production-canary.yml" in documents:
        _validate_production_canary(
            documents["maintenance-production-canary.yml"],
            errors,
        )
    if "maintenance-sp-health-monitor.yml" in documents:
        _validate_sp_monitor(documents["maintenance-sp-health-monitor.yml"], errors)
    for name, step_id in (
        ("maintenance-governance-digest.yml", "governance"),
        ("maintenance-monthly-review.yml", "monthly"),
    ):
        if name in documents:
            _validate_review_workflow(name, documents[name], step_id, errors)
    if "maintenance-rotation-readiness.yml" in documents:
        _validate_rotation(
            documents["maintenance-rotation-readiness.yml"],
            errors,
        )
    return sorted(errors)


def main():
    errors = validate_repository()
    if errors:
        for error in errors:
            print(f"scheduled-workflow: {error}", file=sys.stderr)
        return 1
    print(f"scheduled-workflow: {len(SCOPED_FILES)} workflow contracts OK")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
