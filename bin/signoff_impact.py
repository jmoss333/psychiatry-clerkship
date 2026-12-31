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

QUESTIONS TOO. A question's attestation is its `status` in question_bank.json (an attested
item has no hash; the honest edit demotes it to `draft`, governance-separation). Until
2026-12-10 this report read only the page ledger, so #1404 listed the 12 pages it reopened and
said nothing about qb_sud_002, qb_sud_003 and qb_cog_004 going back to draft; #1405 re-signed
the pages and both sub-ones, and qb_cog_004 was left behind. Per question ATTESTED at base and
still live (not `retired`):
  demoted    the change moves it back to draft
  deleted    the change removes it from the bank
A question retired by the change leaves learners and the console queue; it is not listed.

EVERY ITEM CARRIES ITS CONSOLE LINK: the faculty console's own deep link
(`?item=page:<slug>`, `tool:<slug>`, `question:<id>`; review-model.mjs parseDeepLink), so
the list is the to-do list, not a pointer to one.

WINDOW MODE. `--since DAYS` compares the last first-parent commit of `--head` older than DAYS
days with `--head`, so it lists what was signed then and is not signed now: whatever merges in
between sent back to draft and no sign-off has yet re-signed. A page re-signed in between is
bound at head and drops out; one first signed inside the window and reopened again is not
seen (no signature at the base to compare with). The post-merge workflow
(.github/workflows/post-merge-signoff-drafts.yml) writes both the push and a 14-day window to
its job summary after every merge to main.

Information, never a gate: exit 0 whatever it finds, 2 when it could not check (an input
unreadable at either side). `--check-run` also writes the "Sign-offs (advisory)" Check Run on
the head commit: success when nothing is reopened, neutral otherwise, neutral with the reason
when it could not check -- so an unread diff never reads as "reopens nothing".

    python3 bin/signoff_impact.py                       # merge-base(origin/main, HEAD)..HEAD
    python3 bin/signoff_impact.py --base REV --head REV [--format text|json|markdown]
    python3 bin/signoff_impact.py --base BASE_TIP --head MERGE --report-sha PR_HEAD --check-run
    python3 bin/signoff_impact.py --since 14 [--head origin/main]   # still waiting from recent merges
    python3 bin/signoff_impact.py --base BEFORE --head AFTER --after-merge   # wording for a push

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
from urllib.parse import quote, urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "13_Faculty_Resources" / "_automation"))

from attestation_hash import (  # noqa: E402
    HEX40,
    AttestationHashError,
    clinical_digest,
    cotw_registry_hash_for_slug,
    digest,
    sources_for_slug,
)

LEDGER_REL = "13_Faculty_Resources/reviewed.json"
SHIPPED_REL = "13_Faculty_Resources/_automation/site_build/shipped_pages.json"
TOPIC_META_REL = "topic_meta.json"
QBANK_REL = "question_bank.json"
# The faculty console's address; the deep link is its own `?item=<kind>:<identity>`.
CONSOLE_URL = "https://clerkship-faculty-attest.netlify.app/"
CONSOLE_KINDS = ("page", "tool", "question")
SAFE_IDENTITY = re.compile(r"[A-Za-z0-9_.-]{1,200}")
CHECK_NAME = "Sign-offs (advisory)"
LISTED = 25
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


def base_before(head, days, root=ROOT):
    """The last first-parent commit of `head` committed more than `days` days ago."""
    if not isinstance(days, int) or days < 1:
        raise CouldNotCheck("--since takes a whole number of days, 1 or more")
    proc = _git(["rev-list", "-1", "--first-parent", f"--before={days} days ago", head], root)
    sha = proc.stdout.decode().strip()
    if proc.returncode != 0 or not SAFE_SHA.fullmatch(sha):
        raise CouldNotCheck(f"no commit of {head} is older than {days} days")
    return sha


def console_link(kind, identity):
    """The console's deep link to one item, or None when the console cannot open it."""
    if kind not in CONSOLE_KINDS or not isinstance(identity, str) \
            or SAFE_IDENTITY.fullmatch(identity) is None:
        return None
    return CONSOLE_URL + "?item=" + quote(f"{kind}:{identity}", safe="")


# --------------------------------------------------------------------------------------
# the classification
# --------------------------------------------------------------------------------------


def _inputs(tree):
    ledger, shipped, topic_meta = (tree.json(rel) for rel in (LEDGER_REL, SHIPPED_REL, TOPIC_META_REL))
    if (not isinstance(ledger, dict) or not isinstance(topic_meta, dict)
            or not isinstance(shipped, dict) or not isinstance(shipped.get("pages"), list)):
        raise CouldNotCheck(f"a registry has the wrong shape at {tree.sha[:12]}")
    return ledger, shipped, topic_meta


def _questions(tree):
    """question_bank.json items by id, or None when this commit carries no bank."""
    if tree.blob(QBANK_REL) is None:
        return None
    bank = tree.json(QBANK_REL)
    items = bank.get("items") if isinstance(bank, dict) else None
    if not isinstance(items, list):
        raise CouldNotCheck(f"{QBANK_REL} has no items list at {tree.sha[:12]}")
    return {item["id"]: item for item in items
            if isinstance(item, dict) and isinstance(item.get("id"), str)}


def _kind(shipped, slug):
    for page in shipped.get("pages", []):
        if isinstance(page, dict) and page.get("slug") == slug:
            return page.get("kind") if page.get("kind") in ("page", "tool") else "page"
    return "page"


def question_impact(base_tree, head_tree, result):
    """Questions attested at base that the change sends back to draft or deletes."""
    before, after = _questions(base_tree), _questions(head_tree)
    if before is None and after is None:
        return
    if before is None or after is None:
        missing = base_tree if before is None else head_tree
        raise CouldNotCheck(f"{QBANK_REL} is absent at {missing.sha[:12]}")
    for qid in sorted(before):
        item = before[qid]
        if item.get("status") != "attested" or item.get("retired") is True:
            continue
        result["questionsSigned"] += 1
        head_item = after.get(qid)
        entry = {"slug": qid, "kind": "question", "signedAt": None, "by": None}
        if head_item is None:
            result["reopened"].append({**entry, "why": "deleted", "console": None})
        elif head_item.get("retired") is True:
            continue
        elif head_item.get("status") != "attested":
            result["reopened"].append({**entry, "why": "demoted",
                                       "console": console_link("question", qid)})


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


def impact(base, head, root=ROOT):
    """The sign-offs merging `head` onto `base` reopens. Raises CouldNotCheck."""
    base_tree, head_tree = Tree(resolve(base, root), root), Tree(resolve(head, root), root)
    base_in, head_in = _inputs(base_tree), _inputs(head_tree)
    changed = changed_paths(base_tree.sha, head_tree.sha, root)
    b_ledger, b_shipped, b_meta = base_in
    h_ledger, h_shipped, h_meta = head_in
    result = {"base": base_tree.sha, "head": head_tree.sha, "reopened": [], "citations": [],
              "signed": 0, "examined": 0, "alreadyAwaiting": 0, "questionsSigned": 0}
    for slug in sorted(b_ledger):
        row = b_ledger[slug]
        if not isinstance(row, dict) or row.get("status") != "reviewed":
            continue
        result["signed"] += 1
        if not _touched(slug, base_in, head_in, changed):
            continue
        result["examined"] += 1
        before = binding(base_tree, b_shipped, b_meta, slug, row)
        if before not in ("bound", "clinical"):
            result["alreadyAwaiting"] += 1
            continue
        kind = _kind(b_shipped, slug)
        entry = {"slug": slug, "kind": kind, "signedAt": row.get("at"), "by": row.get("by")}
        link = console_link(kind, slug)
        head_row = h_ledger.get(slug)
        if not isinstance(head_row, dict) or head_row.get("status") != "reviewed":
            result["reopened"].append({**entry, "why": "demoted", "console": link})
            continue
        after = binding(head_tree, h_shipped, h_meta, slug, head_row)
        if after in ("stale", "malformed"):
            result["reopened"].append({**entry, "why": "reopened", "console": link})
        elif after == "removed":
            # A page that stops shipping leaves the console queue: nothing to open there.
            result["reopened"].append({**entry, "why": "removed", "console": None})
        elif after == "clinical" and before == "bound":
            result["citations"].append(entry)
    question_impact(base_tree, head_tree, result)
    return result


# --------------------------------------------------------------------------------------
# rendering
# --------------------------------------------------------------------------------------

WHY = {
    "reopened": "its text changes",
    "demoted": "this change moves it back to pending",
    "removed": "a source it covers is removed or the page stops shipping",
}
QUESTION_WHY = {
    "demoted": "moved back to draft",
    "deleted": "deleted from the bank",
}
# In a window the change is several merges, so the page reasons are told in the past tense.
WINDOW_WHY = {
    "reopened": "its text changed",
    "demoted": "moved back to pending",
    "removed": "a source it covers was removed or the page stopped shipping",
}


def _why(item, result=None):
    if item.get("kind") == "question":
        return QUESTION_WHY[item["why"]]
    return (WINDOW_WHY if (result or {}).get("since") else WHY)[item["why"]]


def _noun(count):
    return "faculty sign-off" if count == 1 else "faculty sign-offs"


def _plural(count, word):
    return f"{count} {word}{'' if count == 1 else 's'}"


def title(result):
    reopened = result["reopened"]
    since, merged = result.get("since"), result.get("afterMerge")
    if not reopened:
        if since:
            return f"Nothing sent back to draft in the last {since} days is still waiting"
        return "This merge reopened no faculty sign-off" if merged else "Reopens no faculty sign-off"
    names = ", ".join(item["slug"] for item in reopened[:3])
    more = f" +{len(reopened) - 3} more" if len(reopened) > 3 else ""
    count = f"{len(reopened)} {_noun(len(reopened))}"
    if since:
        return (f"{count} sent back to draft in the last {since} days "
                f"{'is' if len(reopened) == 1 else 'are'} still waiting: {names}{more}")
    if merged:
        return f"This merge reopened {count}: {names}{more}"
    return f"Reopens {count}: {names}{more}"


def _lead(result):
    reopened = result["reopened"]
    one = len(reopened) == 1
    if result.get("since"):
        return ("Signed on the base, not signed now: a merge since then sent "
                + ("it" if one else "them") + " back and no sign-off has re-signed "
                + ("it" if one else "them") + " yet. Open each link and re-attest.")
    if result.get("afterMerge"):
        return ("Learners see " + ("this item" if one else "these items")
                + " as awaiting your re-signature once the release train publishes this. "
                  "Open each link and re-attest; a draft question stays off the learner "
                  "sites until you do.")
    return ("Once this merges and the release train publishes it, learners see "
            + ("this item" if one else "these items")
            + " as awaiting your re-signature until you re-attest in the faculty console "
              "(Needs review); a question sent back to draft stays off the learner sites "
              "until then. If an `attest/pending` sign-off PR is open, land it first.")


def render_markdown(result):
    lines = [f"**{title(result)}.**", ""]
    reopened = result["reopened"]
    if reopened:
        lines += [
            _lead(result),
            "",
            "| Item | Kind | Signed | Why | Console |",
            "| --- | --- | --- | --- | --- |",
        ]
        for item in reopened[:LISTED]:
            link = f"[open]({item['console']})" if item.get("console") else "—"
            lines.append(f"| `{item['slug']}` | {item.get('kind', 'page')} | "
                         f"{item.get('signedAt') or '—'} | {_why(item, result)} | {link} |")
        if len(reopened) > LISTED:
            lines.append(f"| … | | | +{len(reopened) - LISTED} more | |")
        lines.append("")
    if result["citations"]:
        names = ", ".join(f"`{item['slug']}`" for item in result["citations"])
        lines += [f"Citations change under a signature that still holds (clinical text unchanged): {names}.", ""]
    lines.append(
        f"Examined {result['examined']} of {result['signed']} signed rows "
        + ("the merges in this window touch" if result.get("since") else "this change touches")
        + (f"; {result['alreadyAwaiting']} of those were already awaiting re-signature on the base"
           if result["alreadyAwaiting"] else "")
        + f", and {result.get('questionsSigned', 0)} attested questions"
        + f". Base `{result['base'][:12]}`, head `{result['head'][:12]}`. Information only: this "
          "check never blocks a merge."
    )
    return "\n".join(lines) + "\n"


def render_text(result):
    out = [title(result) + "."]
    for item in result["reopened"]:
        signed = f"signed {item['signedAt']}" if item.get("signedAt") else item.get("kind", "page")
        out.append(f"  REOPENS {item['slug']} ({signed}): {_why(item, result)}")
        if item.get("console"):
            out.append(f"      {item['console']}")
    for item in result["citations"]:
        out.append(f"  CITATIONS CHANGED {item['slug']} (signature holds)")
    out.append(f"examined {result['examined']} of {result['signed']} signed rows and "
               f"{result.get('questionsSigned', 0)} attested questions; "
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
    return {"conclusion": "neutral" if result["reopened"] else "success",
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


def main(argv=None, stream=None):
    stream = stream or sys.stdout
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--base", default=None, help="default: merge-base of origin/main and HEAD")
    parser.add_argument("--since", type=int, default=None, metavar="DAYS",
                        help="base = the last first-parent commit of --head older than DAYS days: "
                             "what recent merges sent back to draft that is still not re-signed")
    parser.add_argument("--after-merge", action="store_true",
                        help="word the report for a push that already landed (post-merge workflow)")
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
        if args.since is not None and args.base is not None:
            raise CouldNotCheck("pass --base or --since, not both")
        base = base_before(args.head, args.since, root) if args.since is not None else args.base
        if base is None:
            proc = _git(["merge-base", "origin/main", args.head], root)
            base = proc.stdout.decode().strip()
            if proc.returncode != 0 or not base:
                raise CouldNotCheck("no merge-base with origin/main; pass --base")
        result = impact(base, args.head, root)
        result["since"] = args.since
        result["afterMerge"] = bool(args.after_merge)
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
