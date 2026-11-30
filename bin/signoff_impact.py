#!/usr/bin/env python3
"""Which faculty sign-offs a change reopens, said before it merges.

WHY THIS EXISTS. On 2026-09-28 #865 rewrote `sp-interview.html` under a 2026-09-26 signature.
Nothing said so until after the merge, when `bin/check_attestation_hashes.py` was run by hand
and the 09:05 release train had already published the page to learners as "awaiting
re-attestation". #884 made that visible once it is live; this makes it visible while there is
still a choice: re-sign right after the merge, hold the PR, or land an open attestation
sitting first (CLAUDE.md, "Order content merges around an open attestation sitting").

WHAT IT READS. Only git objects: the ledger, `shipped_pages.json`, `topic_meta.json` and each
attested source, at BASE and at HEAD, through `git cat-file`. It never checks out or runs the
head's code, so the PR workflow (.github/workflows/pr-signoff-impact.yml) can run it over any
PR. The hashing is attestation_hash.py's own (`digest`, `clinical_digest`); nothing here
re-derives what "bound" means.

WHAT IT REPORTS, per row REVIEWED at base and bound to the base text:
  reopened   the change edits the text the signature covers, so the row renders pending
  demoted    the change itself moves the row back to pending in reviewed.json (registration)
  removed    the change stops shipping the page, or deletes a source the signature covers
  citations  bound at head only by `clinicalHash`: the signature holds, but its citations
             changed (reported, never silent -- #672 was a citation change)
A row that was already drifted at base is not this change's doing and is counted, not listed.
A row the change does not touch -- no source, listing, topic_meta record or ledger row differs
-- cannot change state and is not recomputed.

Information, never a gate: exit 0 whatever it finds, 2 when it could not check (an input
unreadable at either side). `--check-run` also writes the "Sign-offs (advisory)" Check Run on
the head commit: success when nothing is reopened, neutral otherwise, neutral with the reason
when it could not check -- so an unread diff never reads as "reopens nothing".

    python3 bin/signoff_impact.py                       # merge-base(origin/main, HEAD)..HEAD
    python3 bin/signoff_impact.py --base REV --head REV [--format text|json|markdown]
    python3 bin/signoff_impact.py --base BASE_TIP --head MERGE --report-sha PR_HEAD --check-run

In the PR workflow the base is the base branch's tip and the head is GitHub's test merge
commit, so the answer is what merging would do to `main` -- not what the branch did against an
older merge-base, which would count a sign-off `main` has since re-attested as reopened.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "13_Faculty_Resources" / "_automation"))

from attestation_hash import (  # noqa: E402
    HEX40,
    QUESTION_BANK_PATH,
    AttestationHashError,
    clinical_digest,
    cotw_registry_hash_for_slug,
    digest,
    source_blob_sha,
    sources_for_slug,
)

LEDGER_REL = "13_Faculty_Resources/reviewed.json"
SHIPPED_REL = "13_Faculty_Resources/_automation/site_build/shipped_pages.json"
TOPIC_META_REL = "topic_meta.json"
CHECK_NAME = "Sign-offs (advisory)"
LISTED = 25
# The faculty console's own deep link (faculty-console/review-model.mjs buildDeepLink): the
# origin and `?item=<type>:<identity>`, nothing else. The console is a static app, so it
# answers 200 for any key; whether a key names an item it lists is console_universe()'s job.
CONSOLE_ORIGIN = "https://clerkship-faculty-attest.netlify.app/"
# change_type -> what faculty must do. The order is the order of the report.
CHANGE_TYPES = ("text_changed", "demoted", "cosmetic", "removed", "signed_here", "citations_only",
                "already_awaiting", "new_item")
NEEDS_SIGNATURE = ("text_changed", "demoted", "cosmetic")
API_VERSION = "2022-11-28"
SAFE_REPOSITORY = re.compile(r"[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}")
SAFE_SHA = re.compile(r"[0-9a-f]{40}")


class CouldNotCheck(Exception):
    """An input this report depends on is unreadable: exit 2, never "reopens nothing"."""


# --------------------------------------------------------------------------------------
# git objects, read as data
# --------------------------------------------------------------------------------------


def _git(args, root=ROOT):
    """git with every GIT_* variable dropped (bin/check_attestation_hashes.py `_git`)."""
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env["GIT_OPTIONAL_LOCKS"] = "0"
    return subprocess.run(["git", *args], cwd=str(root), capture_output=True, env=env)


def resolve(rev, root=ROOT):
    proc = _git(["rev-parse", "--verify", "--quiet", f"{rev}^{{commit}}"], root)
    sha = proc.stdout.decode().strip()
    if proc.returncode != 0 or not SAFE_SHA.fullmatch(sha):
        raise CouldNotCheck(f"cannot resolve {rev!r} to a commit")
    return sha


class Tree:
    """One side of the diff: file bytes at a commit, cached."""

    def __init__(self, sha, root=ROOT):
        self.sha, self.root, self._cache = sha, root, {}

    def blob(self, path):
        """Bytes of `path` at this commit, or None when the commit does not carry it."""
        if path not in self._cache:
            proc = _git(["cat-file", "blob", f"{self.sha}:{path}"], self.root)
            self._cache[path] = proc.stdout if proc.returncode == 0 else None
        return self._cache[path]

    def json(self, path):
        data = self.blob(path)
        if data is None:
            raise CouldNotCheck(f"{path} is absent at {self.sha[:12]}")
        try:
            return json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, ValueError) as exc:
            raise CouldNotCheck(f"{path} is unparsable at {self.sha[:12]}: {exc}") from exc


def changed_paths(base, head, root=ROOT):
    proc = _git(["diff", "--name-only", "--no-renames", base, head], root)
    if proc.returncode != 0:
        raise CouldNotCheck("cannot diff %s..%s" % (base[:12], head[:12]))
    return set(filter(None, proc.stdout.decode("utf-8", "replace").splitlines()))


# --------------------------------------------------------------------------------------
# the classification
# --------------------------------------------------------------------------------------


def _inputs(tree):
    ledger, shipped, topic_meta = (tree.json(rel) for rel in (LEDGER_REL, SHIPPED_REL, TOPIC_META_REL))
    if (not isinstance(ledger, dict) or not isinstance(topic_meta, dict)
            or not isinstance(shipped, dict) or not isinstance(shipped.get("pages"), list)):
        raise CouldNotCheck(f"a registry has the wrong shape at {tree.sha[:12]}")
    return ledger, shipped, topic_meta


def binding(tree, shipped, topic_meta, slug, row):
    """How a reviewed `row` stands against the text at `tree`:

    'bound' (contentHash matches), 'clinical' (only clinicalHash matches), 'stale',
    'removed' (no site ships the slug, or an attested source is gone), or 'malformed'.
    """
    stored = row.get("contentHash")
    if not isinstance(stored, str) or not HEX40.fullmatch(stored):
        return "malformed"
    paths = sources_for_slug(shipped, slug)
    sources = {path: tree.blob(path) for path in paths}
    if not paths or any(data is None for data in sources.values()):
        return "removed"
    record = topic_meta.get(slug)
    try:
        cotw_registry_hash = cotw_registry_hash_for_slug(shipped, slug)
        if digest(slug, sources, record, cotw_registry_hash) == stored:
            return "bound"
        clinical = row.get("clinicalHash")
        if isinstance(clinical, str) and HEX40.fullmatch(clinical) \
                and clinical_digest(slug, sources, record, cotw_registry_hash) == clinical:
            return "clinical"
    except AttestationHashError:
        return "removed"
    return "stale"


def _touched(slug, base_in, head_in, changed):
    """Could this change have moved the row's state? Only then is it recomputed."""
    (b_ledger, b_shipped, b_meta), (h_ledger, h_shipped, h_meta) = base_in, head_in
    b_paths, h_paths = sources_for_slug(b_shipped, slug), sources_for_slug(h_shipped, slug)
    def projection_or_missing(shipped):
        # A base predating CotW projection hashes cannot establish a bound historical
        # signature. Still compare it as absent: adopting the coverage is relevant to
        # that row, and binding() will count it as already awaiting rather than making
        # this advisory report fail.
        try:
            return cotw_registry_hash_for_slug(shipped, slug)
        except AttestationHashError:
            return None
    return (b_paths != h_paths or any(path in changed for path in set(b_paths) | set(h_paths))
            or projection_or_missing(b_shipped) != projection_or_missing(h_shipped)
            or b_meta.get(slug) != h_meta.get(slug) or b_ledger.get(slug) != h_ledger.get(slug))


# --------------------------------------------------------------------------------------
# the radar: one item per attested thing a change reopens, with what faculty must do
# --------------------------------------------------------------------------------------


def console_url(item_id):
    """The console address of `item_id` (`page:x.md`, `tool:y.html`, `question:qb_z`)."""
    return CONSOLE_ORIGIN + "?" + urlencode({"item": item_id})


def _shipped_slugs(shipped):
    return {page.get("slug") for page in shipped.get("pages", []) if isinstance(page, dict)} - {None}


def _kind(shipped, slug):
    for page in shipped.get("pages", []):
        if isinstance(page, dict) and page.get("slug") == slug and page.get("kind") in ("page", "tool"):
            return page["kind"]
    return None


def _bank(tree):
    """{id: item} for the questions the console lists at `tree`: every item not retired."""
    data = tree.blob(QUESTION_BANK_PATH)
    if data is None:
        return {}
    try:
        doc = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise CouldNotCheck(f"{QUESTION_BANK_PATH} is unparsable at {tree.sha[:12]}: {exc}") from exc
    if not isinstance(doc, dict) or not isinstance(doc.get("items"), list):
        raise CouldNotCheck(f"{QUESTION_BANK_PATH} has the wrong shape at {tree.sha[:12]}")
    return {item["id"]: item for item in doc["items"]
            if isinstance(item, dict) and isinstance(item.get("id"), str) and item.get("retired") is not True}


def console_universe(tree):
    """Every key the console lists at `tree`: shipped pages and tools by `kind:slug`, plus every
    question not retired (attest.mjs filters `retired !== true`). A radar link outside this set
    would open the console on an item it cannot find."""
    shipped = tree.json(SHIPPED_REL)
    keys = {f"{_kind(shipped, slug)}:{slug}" for slug in _shipped_slugs(shipped) if _kind(shipped, slug)}
    return keys | {f"question:{qid}" for qid in _bank(tree)}


def _question_fields(before, after):
    """Content keys whose values differ; `status` is governance, not content."""
    return sorted(key for key in set(before) | set(after)
                  if key not in ("status", "retired", "retiredReason") and before.get(key) != after.get(key))


def _question_items(base_tree, head_tree):
    before, after = _bank(base_tree), _bank(head_tree)
    items = []
    for qid in sorted(set(before) | set(after)):
        old, new = before.get(qid), after.get(qid)
        if old is None:
            # Born attested: a promotion the console did not make in this range's own words.
            items.append((qid, "signed_here" if new.get("status") == "attested" else "new_item", "absent", []))
        elif old.get("status") != "attested" and new is not None and new.get("status") == "attested":
            items.append((qid, "signed_here", old.get("status") or "draft", _question_fields(old, new)))
        elif old.get("status") == "attested":
            if new is None:
                items.append((qid, "removed", "attested", []))
            elif _question_fields(old, new):
                items.append((qid, "text_changed", "attested", _question_fields(old, new)))
            elif new.get("status") != "attested":
                items.append((qid, "demoted", "attested", ["status"]))
        elif new is not None and new.get("status") != "attested" and _question_fields(old, new):
            items.append((qid, "already_awaiting", old.get("status") or "draft", _question_fields(old, new)))
    return items


def _record_fields(before, after):
    before = before if isinstance(before, dict) else {}
    after = after if isinstance(after, dict) else {}
    return [f"topic_meta:{key}" for key in sorted(set(before) | set(after))
            if key != "facultyReview" and before.get(key) != after.get(key)]


def _explain(slug, base_tree, head_tree, base_in, head_in):
    """Why a signature bound at base is unbound at head: (change_type, what changed, detail).

    `cosmetic` only when every changed source passes cosmetic_change() and nothing else that
    the signature covers moved; anything that cannot be shown cosmetic is `text_changed`."""
    (_, b_shipped, b_meta), (_, h_shipped, h_meta) = base_in, head_in
    b_paths, h_paths = sources_for_slug(b_shipped, slug), sources_for_slug(h_shipped, slug)
    what, labels, textual = [], set(), False
    for path in sorted(set(b_paths) | set(h_paths)):
        old, new = base_tree.blob(path), head_tree.blob(path)
        if path not in b_paths or path not in h_paths or old is None or new is None:
            what.append(path)
            textual = True
            continue
        if source_blob_sha(path, old) == source_blob_sha(path, new):
            continue
        what.append(path)
        label = cosmetic_change(path, old, new)
        if label is None:
            textual = True
        else:
            labels.add(label)
    fields = _record_fields(b_meta.get(slug), h_meta.get(slug))
    try:
        cotw_moved = cotw_registry_hash_for_slug(b_shipped, slug) != cotw_registry_hash_for_slug(h_shipped, slug)
    except AttestationHashError:
        cotw_moved = True
    if fields or cotw_moved or textual or not what:
        return "text_changed", what + fields + (["cotw_registry"] if cotw_moved else []) \
            or [LEDGER_REL], []
    return "cosmetic", what, sorted(labels)


def _item(kind, identity, change_type, state, what, universe, signed_at=None, detail=()):
    item_id = f"{kind}:{identity}"
    return {"item_id": item_id, "kind": kind, "change_type": change_type,
            "fields_or_sources": list(what), "state_before": state,
            "console_url": console_url(item_id) if item_id in universe else None,
            "signedAt": signed_at, "detail": list(detail)}


def impact(base, head, root=ROOT):
    """The sign-offs merging `head` onto `base` reopens. Raises CouldNotCheck.

    `items` is the radar: one entry per attested page, tool or question whose state this
    change moves, with its change_type (CHANGE_TYPES) and console link. `reopened`,
    `citations` and the counts are the page-level summary the Check Run title is built from.
    """
    base_tree, head_tree = Tree(resolve(base, root), root), Tree(resolve(head, root), root)
    base_in, head_in = _inputs(base_tree), _inputs(head_tree)
    changed = changed_paths(base_tree.sha, head_tree.sha, root)
    b_ledger, b_shipped, b_meta = base_in
    h_ledger, h_shipped, h_meta = head_in
    universe = console_universe(head_tree)
    result = {"base": base_tree.sha, "head": head_tree.sha, "reopened": [], "citations": [],
              "questions": [], "items": [], "signed": 0, "examined": 0, "alreadyAwaiting": 0}
    items = result["items"]
    slugs = set(b_ledger) | set(h_ledger) | _shipped_slugs(b_shipped) | _shipped_slugs(h_shipped)
    for slug in sorted(slugs):
        row = b_ledger.get(slug)
        reviewed = isinstance(row, dict) and row.get("status") == "reviewed"
        result["signed"] += reviewed
        if not _touched(slug, base_in, head_in, changed):
            continue
        kind = _kind(h_shipped, slug) or _kind(b_shipped, slug) or "page"
        ships_at_base, ships_at_head = (bool(sources_for_slug(s, slug)) for s in (b_shipped, h_shipped))
        head_row = h_ledger.get(slug)
        # A signature that is bound at head but was not bound at base (or was re-hashed) was
        # written inside this range. Only the console may do that (governance separation
        # L2-L4 gates it); the radar names it so a promotion never reads as a clean result.
        head_signed = (isinstance(head_row, dict) and head_row.get("status") == "reviewed"
                       and binding(head_tree, h_shipped, h_meta, slug, head_row) in ("bound", "clinical"))
        if not reviewed:
            if head_signed:
                state = "pending" if isinstance(row, dict) else ("unsigned" if ships_at_base else "absent")
                items.append(_item(kind, slug, "signed_here", state, [LEDGER_REL], universe, head_row.get("at")))
            elif ships_at_head and ships_at_base:
                state = "pending" if isinstance(row, dict) else "unsigned"
                items.append(_item(kind, slug, "already_awaiting", state, [], universe))
            elif ships_at_head:
                items.append(_item(kind, slug, "new_item", "absent", [], universe))
            continue
        result["examined"] += 1
        before = binding(base_tree, b_shipped, b_meta, slug, row)
        if before not in ("bound", "clinical"):
            result["alreadyAwaiting"] += 1
            if head_signed and head_row != row:
                items.append(_item(kind, slug, "signed_here", "drifted", [LEDGER_REL], universe, head_row.get("at")))
            elif ships_at_head:
                items.append(_item(kind, slug, "already_awaiting", "drifted", [], universe, row.get("at")))
            continue
        entry = {"slug": slug, "signedAt": row.get("at"), "by": row.get("by")}
        if not isinstance(head_row, dict) or head_row.get("status") != "reviewed":
            result["reopened"].append({**entry, "why": "demoted"})
            text = binding(head_tree, h_shipped, h_meta, slug, row)
            if text in ("bound", "clinical"):
                items.append(_item(kind, slug, "demoted", "signed", [LEDGER_REL], universe, row.get("at")))
            else:
                change_type, what, detail = _explain(slug, base_tree, head_tree, base_in, head_in)
                items.append(_item(kind, slug, "text_changed" if change_type == "text_changed" else "demoted",
                                   "signed", what, universe, row.get("at"), detail))
            continue
        after = binding(head_tree, h_shipped, h_meta, slug, head_row)
        if after in ("bound", "clinical") and head_row.get("contentHash") != row.get("contentHash"):
            items.append(_item(kind, slug, "signed_here", "signed", [LEDGER_REL], universe, head_row.get("at")))
        elif after in ("stale", "malformed"):
            result["reopened"].append({**entry, "why": "reopened"})
            change_type, what, detail = _explain(slug, base_tree, head_tree, base_in, head_in)
            items.append(_item(kind, slug, change_type, "signed", what, universe, row.get("at"), detail))
        elif after == "removed":
            result["reopened"].append({**entry, "why": "removed"})
            items.append(_item(kind, slug, "removed", "signed",
                               [p for p in sources_for_slug(b_shipped, slug) if head_tree.blob(p) is None],
                               universe, row.get("at")))
        elif after == "clinical" and before == "bound":
            result["citations"].append(entry)
            items.append(_item(kind, slug, "citations_only", "signed",
                               [p for p in sources_for_slug(h_shipped, slug) if p in changed],
                               universe, row.get("at")))
    if QUESTION_BANK_PATH in changed:
        for qid, change_type, state, fields in _question_items(base_tree, head_tree):
            items.append(_item("question", qid, change_type, state, fields, universe))
            if change_type in ("text_changed", "demoted", "removed"):
                result["questions"].append({"id": qid, "why": change_type})
    items.sort(key=lambda item: (CHANGE_TYPES.index(item["change_type"]), item["item_id"]))
    return result


# --------------------------------------------------------------------------------------
# cosmetic: a change no learner can see, shown rather than assumed
# --------------------------------------------------------------------------------------
#
# Decision A (2026-11-30): a cosmetic edit still voids the signature -- the fingerprint binds
# bytes, and changing that is a separate governance decision -- but the radar files it apart
# from the reread list, so faculty can re-sign it in one click. What counts as cosmetic is
# deliberately narrow; every rule below fails toward "text":
#
#   · whitespace between tags of an HTML source (runs collapse to one space, as a browser
#     renders them), but never inside <script>, <pre> or <textarea>;
#   · CSS in <style> blocks, `style` attributes and .css sources, when every declaration that
#     differs is on an ALLOWLIST of properties that cannot hide, move or inject text (colour,
#     padding, margin, border, font weight and family, spacing, shadows -- _SAFE_PROPERTY) with
#     a value in a positive grammar (_safe_value: opaque colours, bounded non-negative
#     lengths, plain keywords; never var(), url(), calc(), system colours or escapes); CSS
#     holding a string or a comment is compared whole. Every other
#     declaration, every at-rule statement (@import) and the ORDER of those declarations is
#     compared exactly, with its selector and @-rule nesting. An allowlist, not a list of
#     "hiding" properties: those can always be escaped (2026-11-30 security review);
#   · JSON sources whose canonical re-serialisations are equal (key order, indentation; a bool
#     never equals a number);
#   · line endings, for any text source.
#
# Never cosmetic: any `class` change (a class can be hidden by a stylesheet the source does not
# carry), anything in a <script> (the tools render their teaching text from JS), any HTML
# comment (the build reads comment markers: `<!-- crisis-block -->` places the crisis block),
# any other attribute (`hidden`, `aria-hidden`, `href`, `onclick`), and any Markdown edit beyond
# line endings (two trailing spaces are a line break; indentation is a code block).
#
# What the allowlist still cannot see: a colour set equal to its background. A `styles` item is
# therefore labelled "glance that nothing is hidden", not "nothing to check".

_SPECIAL = re.compile(r"(<script\b[^>]*>.*?</script\s*>|<pre\b[^>]*>.*?</pre\s*>"
                      r"|<textarea\b[^>]*>.*?</textarea\s*>|<!--.*?-->|<style\b[^>]*>.*?</style\s*>)",
                      re.IGNORECASE | re.DOTALL)
_STYLE_BLOCK = re.compile(r"(<style\b[^>]*>)(.*?)(</style\s*>)", re.IGNORECASE | re.DOTALL)
_TAG = re.compile(r"<[A-Za-z][^<>]*>")
_TAG_NAME = re.compile(r"<[A-Za-z][^\s/>]*")
_ATTR = re.compile(r"""\s*([^\s"'=<>/`]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'=<>`]+))?""")
_SAFE_PROPERTY = re.compile(
    r"(?:color|background-color|accent-color|caret-color|fill|stroke|stroke-width"
    r"|border(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?(?:-(?:color|width|style))?"
    r"|border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius"
    r"|outline(?:-(?:color|width|style|offset))?"
    r"|(?:padding|margin)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?"
    r"|font-weight|font-family|font-style|line-height|letter-spacing|word-spacing"
    r"|text-decoration(?:-(?:color|line|style|thickness))?|text-underline-offset|text-align"
    r"|box-shadow|text-shadow|gap|row-gap|column-gap|cursor|transition(?:-[a-z]+)*)")
# A value is safe only when every token is in this positive grammar (second security review,
# 2026-11-30: a denylist of hiding values can always be escaped): an opaque hex colour (3 or 6
# digits), rgb()/hsl() with no alpha or alpha 1, a non-negative number with a common unit under
# a per-unit ceiling, or a plain keyword that is not a system colour or a CSS-wide keyword.
_SAFE_LENGTH = re.compile(r"([0-9]{1,4}(?:\.[0-9]+)?|\.[0-9]+)(px|pt|em|rem|ch|ex|%|vh|vw|s|ms|deg)?",
                          re.IGNORECASE)
_LENGTH_CEILING = {"": 1000, "px": 400, "pt": 300, "em": 25, "rem": 25, "ch": 100, "ex": 50,
                   "%": 100, "vh": 100, "vw": 100, "s": 10, "ms": 10000, "deg": 360}
_SAFE_HEX = re.compile(r"#(?:[0-9a-f]{3}|[0-9a-f]{6})", re.IGNORECASE)
_SAFE_WORD = re.compile(r"[a-z][a-z-]*", re.IGNORECASE)
_UNSAFE_WORDS = frozenset((
    "transparent currentcolor inherit initial unset revert revert-layer canvas canvastext field "
    "fieldtext graytext buttonface buttontext buttonborder highlight highlighttext linktext "
    "visitedtext activetext mark marktext accentcolor accentcolortext selecteditem "
    "selecteditemtext").split())
_CSS_FUNCTION = re.compile(r"([A-Za-z-]+)\(([^()]*)\)")


def _safe_length(token):
    match = _SAFE_LENGTH.fullmatch(token)
    return bool(match) and float(match.group(1)) <= _LENGTH_CEILING[(match.group(2) or "").lower()]


def _safe_value(value):
    value = re.sub(r"\s*!important\s*$", "", value.strip(), flags=re.IGNORECASE)
    functions = _CSS_FUNCTION.findall(value)
    for name, args in functions:
        parts = [part for part in re.split(r"[\s,/]+", args) if part]
        opaque = len(parts) == 3 or (len(parts) == 4 and parts[3] in ("1", "1.0", "100%"))
        if name.lower() not in ("rgb", "rgba", "hsl", "hsla") or not opaque \
                or not all(_safe_length(part) for part in parts):
            return False
    rest = _CSS_FUNCTION.sub(" ", value)
    if "(" in rest or ")" in rest:
        return False                                   # nested or unbalanced: not this grammar
    tokens = [token for token in re.split(r"[\s,/]+", rest) if token]
    return bool(tokens or functions) and all(
        _SAFE_HEX.fullmatch(token) or _safe_length(token)
        or (_SAFE_WORD.fullmatch(token) and token.lower() not in _UNSAFE_WORDS)
        for token in tokens)


_CSS_PIECE = re.compile(r"[{};]|[^{};]+")
_SPACE = re.compile(r"\s+")


def _safe_declaration(text):
    name, colon, value = text.partition(":")
    return bool(colon) and _SAFE_PROPERTY.fullmatch(name.strip().lower()) is not None and _safe_value(value)


def _css_signature(css, inline=False):
    """CSS reduced to what a restyle may not change: every declaration not on the allowlist, in
    order, with its selector and @-rule nesting, and every statement outside a block (@import).
    Allowlisted declarations drop out, so a colour or padding change leaves this unchanged.

    CSS holding a string, a comment or an escape is returned whole: this is a small tokenizer,
    not a CSS parser, and a "/*" inside a string is where the two would disagree."""
    if any(marker in css for marker in ('"', "'", "/*", "\\")):
        return "verbatim | " + _SPACE.sub(" ", css).strip()
    stack, kept, pending = (["style"] if inline else []), [], [""]

    def flush():
        text = _SPACE.sub(" ", pending[0]).strip()
        pending[0] = ""
        if text and not (stack and _safe_declaration(text)):
            kept.append(" > ".join(stack) + " | " + text)

    for piece in _CSS_PIECE.findall(css):
        if piece == "{":
            stack.append(_SPACE.sub(" ", pending[0]).strip())
            pending[0] = ""
        elif piece == "}":
            flush()
            if stack and not (inline and len(stack) == 1):
                stack.pop()
            else:
                kept.append("} unbalanced")
        elif piece == ";":
            flush()
        else:
            pending[0] += piece
    flush()
    return "\n".join(kept)


def _strip_styling(tag):
    """A start tag with `class` kept exactly (token order aside) and `style` reduced to its
    non-allowlisted declarations; an attribute with nothing left is dropped.

    The tag is walked attribute by attribute, so a `style=` inside another attribute's value
    stays that attribute's text. A tag this walk cannot read is returned whole, which makes
    any change to it text."""
    head = _TAG_NAME.match(tag)
    if head is None or not tag.endswith(">"):
        return tag
    out, body, index = [head.group(0)], tag[head.end():-1], 0
    while body[index:].strip() not in ("", "/"):
        match = _ATTR.match(body, index)
        if match is None or match.end() == index:
            return tag
        name, value = match.group(1).lower(), match.group(2)
        if name in ("class", "style") and value is not None:
            raw = value[1:-1] if value[:1] in ("'", '"') else value
            kept = " ".join(sorted(raw.split())) if name == "class" else _css_signature(raw, inline=True)
            if kept:
                out.append(f' {name}="{kept}"')
        else:
            out.append(" " + match.group(0).strip())
        index = match.end()
    return "".join(out) + body[index:].strip() + ">"


def _html_skeleton(text, styling):
    """The HTML with whitespace collapsed outside the verbatim segments; with `styling` False,
    CSS is reduced to its hiding signature (see the block comment above)."""
    out = []
    for index, part in enumerate(_SPECIAL.split(text)):
        if index % 2 and not part.lower().startswith("<style"):
            out.append(part)                      # script / pre / textarea / comment: verbatim
        elif index % 2:
            opening, css, closing = _STYLE_BLOCK.match(part).groups()
            body = _SPACE.sub(" ", css).strip() if styling else _css_signature(css)
            out.append(_SPACE.sub(" ", opening) + body + closing)
        else:
            part = _SPACE.sub(" ", part)
            out.append(part if styling else _TAG.sub(lambda m: _strip_styling(m.group(0)), part))
    return "".join(out).strip()


def cosmetic_change(path, old, new):
    """The label of a change no learner can see ('line endings', 'whitespace', 'styles',
    'json formatting'), or None when it cannot be shown to be cosmetic."""
    try:
        old_text, new_text = old.decode("utf-8"), new.decode("utf-8")
    except UnicodeDecodeError:
        return None
    old_text, new_text = (t.replace("\r\n", "\n").replace("\r", "\n") for t in (old_text, new_text))
    if old_text.rstrip("\n") == new_text.rstrip("\n"):
        return "line endings"
    lower = path.lower()
    if lower.endswith(".json"):
        # Canonical re-serialisations, not `==`: Python's equality says True == 1 == 1.0.
        try:
            canonical = [json.dumps(json.loads(text), sort_keys=True, ensure_ascii=False)
                         for text in (old_text, new_text)]
        except ValueError:
            return None
        return "json formatting" if canonical[0] == canonical[1] else None
    if lower.endswith((".html", ".htm")):
        if _html_skeleton(old_text, True) == _html_skeleton(new_text, True):
            return "whitespace"
        if _html_skeleton(old_text, False) == _html_skeleton(new_text, False):
            return "styles"
        return None
    if lower.endswith(".css"):
        if _SPACE.sub(" ", old_text).strip() == _SPACE.sub(" ", new_text).strip():
            return "whitespace"
        return "styles" if _css_signature(old_text) == _css_signature(new_text) else None
    return None


# --------------------------------------------------------------------------------------
# rendering
# --------------------------------------------------------------------------------------

GROUPS = (
    ("Reread and re-sign", ("text_changed", "demoted")),
    ("Re-sign without rereading (cosmetic)", ("cosmetic",)),
    ("Removed", ("removed",)),
    ("Signed in this change (only the faculty console may sign)", ("signed_here",)),
    ("Citations changed; the signature holds", ("citations_only",)),
    ("Already awaiting a signature (not this change's doing)", ("already_awaiting",)),
    ("New: needs a first signature", ("new_item",)),
)


def why(item):
    change_type, detail = item["change_type"], item.get("detail") or []
    if change_type == "text_changed":
        return "its text changes"
    if change_type == "demoted":
        return "this change moves it back to pending"
    if change_type == "cosmetic":
        return ("styling only: glance that nothing is hidden" if "styles" in detail
                else "formatting only (" + ", ".join(detail) + ")")
    if change_type == "removed":
        return ("the question is retired or deleted" if item["kind"] == "question"
                else "a source it covers is removed or the page stops shipping")
    if change_type == "signed_here":
        return f"was {item['state_before']}; signed inside this range"
    if change_type == "citations_only":
        return "citations changed; clinical text unchanged"
    if change_type == "already_awaiting":
        return f"already {item['state_before']} before this change"
    return "new; nothing signed yet"


def _plural(count, word):
    return f"{count} {word}{'' if count == 1 else 's'}"


# Slugs, ids, paths and dates come from the registries a PR edits. They reach the Check Run's
# Markdown and the terminal, so each is reduced to plain text: no code-span, table, link or
# HTML delimiters, no control characters, and a date only when it is a date.
_NOT_PLAIN = re.compile(r"[`|\[\]<>\\\x00-\x1f\x7f]")
_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


def _plain(text, limit=160):
    return _NOT_PLAIN.sub("", str(text))[:limit]


def _date(value):
    return value if isinstance(value, str) and _DATE.fullmatch(value) else None


def _reopened_names(result):
    return [_plain(item["slug"]) for item in result["reopened"]] + \
        [_plain(q["id"]) for q in result.get("questions", [])]


def _signed_here(result):
    return [_plain(item["item_id"].split(":", 1)[1]) for item in result.get("items", [])
            if item["change_type"] == "signed_here"]


def title(result):
    names = _reopened_names(result)
    if not names and _signed_here(result):
        signed = _signed_here(result)
        more = f" +{len(signed) - 3} more" if len(signed) > 3 else ""
        return f"Reopens no faculty sign-off; signs {_plural(len(signed), 'item')} here: {', '.join(signed[:3])}{more}"
    if not names:
        return "Reopens no faculty sign-off"
    more = f" +{len(names) - 3} more" if len(names) > 3 else ""
    return f"Reopens {_plural(len(names), 'faculty sign-off')}: {', '.join(names[:3])}{more}"


def _what(item, limit=3):
    what = [f"`{_plain(entry)}`" for entry in item["fields_or_sources"]]
    return ", ".join(what[:limit]) + (f" +{len(what) - limit} more" if len(what) > limit else "")


def render_markdown(result):
    lines = [f"**{title(result)}.**", ""]
    if _reopened_names(result):
        lines += [
            "Once this merges and the release train publishes it, learners see the items below as "
            "awaiting your re-signature until you re-attest in the faculty console (Needs review). "
            "If an `attest/pending` sign-off PR is open, land it first.",
            "",
        ]
    items = result.get("items", [])
    for heading, types in GROUPS:
        rows = [item for item in items if item["change_type"] in types]
        if not rows:
            continue
        lines += [f"#### {heading}", "", "| Item | Signed | Why | What changed | Console |",
                  "| --- | --- | --- | --- | --- |"]
        for item in rows[:LISTED]:
            identity = _plain(item["item_id"].split(":", 1)[1])
            # console_url is built here from CONSOLE_ORIGIN and a urlencoded key, never read from a registry.
            link = f"[open]({item['console_url']})" if item["console_url"] else "not in the console"
            lines.append(f"| `{identity}` | {_date(item.get('signedAt')) or '—'} | {why(item)} "
                         f"| {_what(item)} | {link} |")
        if len(rows) > LISTED:
            lines.append(f"| … | | +{len(rows) - LISTED} more | | |")
        lines.append("")
    lines.append(
        f"Examined {result['examined']} of {result['signed']} signed rows this change touches"
        + (f"; {result['alreadyAwaiting']} of those were already awaiting re-signature on the base"
           if result["alreadyAwaiting"] else "")
        + f". Base `{result['base'][:12]}`, head `{result['head'][:12]}`. Information only: this "
          "check never blocks a merge."
    )
    return "\n".join(lines) + "\n"


def render_text(result):
    out = [title(result) + "."]
    items = result.get("items", [])
    for heading, types in GROUPS:
        rows = [item for item in items if item["change_type"] in types]
        if rows:
            out.append(f"{heading.upper()} ({len(rows)})")
        for item in rows:
            signed = f" signed {_date(item.get('signedAt'))}" if _date(item.get("signedAt")) else ""
            what = ", ".join(_plain(entry) for entry in item["fields_or_sources"])
            out.append(f"  {_plain(item['item_id'])}{signed}: {why(item)}" + (f" ({what})" if what else ""))
            out.append(f"      {item['console_url'] or 'not listed in the console'}")
    out.append(f"examined {result['examined']} of {result['signed']} signed rows; "
               f"{result['alreadyAwaiting']} already awaiting re-signature on the base "
               f"({result['base'][:12]}..{result['head'][:12]})")
    return "\n".join(out) + "\n"


# --------------------------------------------------------------------------------------
# the Check Run (PR workflow only)
# --------------------------------------------------------------------------------------


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        return None


def check_output(result=None, error=None):
    """The Check Run body: success only for a complete read that reopens nothing."""
    if error is not None:
        return {"conclusion": "neutral",
                "title": "Could not check which sign-offs this change reopens",
                "summary": f"Could not check: {error}. Nothing is known about sign-offs for this "
                           "head; it is not a clean result."}
    # A promotion inside the range is never a clean result: only the console may sign.
    return {"conclusion": "neutral" if _reopened_names(result) or _signed_here(result) else "success",
            "title": title(result)[:240], "summary": render_markdown(result)[:60000]}


def write_check_run(repository, token, head_sha, output, opener=None):
    if SAFE_REPOSITORY.fullmatch(repository or "") is None or SAFE_SHA.fullmatch(head_sha or "") is None:
        raise ValueError("repository or head sha is invalid")
    body = {"name": CHECK_NAME, "head_sha": head_sha, "status": "completed",
            "conclusion": output["conclusion"],
            "output": {"title": output["title"], "summary": output["summary"]}}
    request = Request(
        f"https://api.github.com/repos/{repository}/check-runs",
        data=json.dumps(body).encode("utf-8"), method="POST",
        headers={"Accept": "application/vnd.github+json", "Authorization": f"Bearer {token}",
                 "Content-Type": "application/json", "X-GitHub-Api-Version": API_VERSION,
                 "User-Agent": "signoff-impact"},
    )
    response = (opener or build_opener(_NoRedirect)).open(request, timeout=20)
    try:
        if response.status not in (200, 201):
            raise OSError(f"check run write answered {response.status}")
    finally:
        response.close()


def default_base(head, root=ROOT):
    """merge-base(origin/main, head): what a branch changed, for a run before pushing."""
    proc = _git(["merge-base", "origin/main", head], root)
    base = proc.stdout.decode().strip()
    if proc.returncode != 0 or not base:
        raise CouldNotCheck("no merge-base with origin/main; pass --base")
    return base


def main(argv=None, stream=None):
    stream = stream or sys.stdout
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", default=None, help="default: merge-base of origin/main and HEAD")
    parser.add_argument("--head", default="HEAD")
    parser.add_argument("--root", default=str(ROOT), help=argparse.SUPPRESS)
    parser.add_argument("--format", choices=("text", "json", "markdown"), default="text")
    parser.add_argument("--check-run", action="store_true",
                        help="also write the advisory Check Run (GITHUB_TOKEN, GITHUB_REPOSITORY)")
    parser.add_argument("--report-sha", default=None,
                        help="the commit the Check Run is attached to (the PR head); default --head")
    args = parser.parse_args(argv)

    result, error = None, None
    root = Path(args.root)
    try:
        result = impact(args.base or default_base(args.head, root), args.head, root)
    except CouldNotCheck as exc:
        error = str(exc)

    if error is not None:
        print(f"signoff-impact: could not check: {error}", file=sys.stderr)
    elif args.format == "json":
        stream.write(json.dumps(result, indent=2) + "\n")
    elif args.format == "markdown":
        stream.write(render_markdown(result))
    else:
        stream.write(render_text(result))

    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if args.check_run:
        output = check_output(result, error)
        if summary_path:
            with open(summary_path, "a", encoding="utf-8") as handle:
                handle.write(f"## {CHECK_NAME}\n\n{output['summary']}\n")
        try:
            write_check_run(os.environ.get("GITHUB_REPOSITORY", ""), os.environ.get("GITHUB_TOKEN", ""),
                            args.report_sha or resolve(args.head, root), output)
        except (OSError, ValueError, CouldNotCheck) as exc:
            # A fork PR's token is read-only. The step summary above still carries the result.
            print(f"::warning title={CHECK_NAME}::check run not written: {exc}", file=sys.stderr)
    return 2 if error is not None else 0


if __name__ == "__main__":
    sys.exit(main())
