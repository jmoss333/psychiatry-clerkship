#!/usr/bin/env python3
"""Approved-head guard: an approval receipt (G1) and a post-approval push tripwire (G2).

Why this exists. Every session here pushes as the same account, and the `main` ruleset does
not dismiss an approval when a new commit lands. On 2026-10-28 two PRs that Josh had approved
(#1115, #1119) received new content from their authoring sessions after the approval, prompted
by a Codex review. Nothing on GitHub showed it; the merging agent caught it by hand.

The two halves:

  receipt  (G1, run by the merging agent when Josh approves a PR)
           Computes a fingerprint of the PR's own change against `main`, posts a receipt
           comment carrying the head SHA, merge base, fingerprint, explicit user-chat evidence
           reference and scope, THEN adds the `josh-approved` label. Receipt first, label
           second, so a `labeled` event never sees a label without its receipt.

  check    (G2, run by .github/workflows/approved-head-guard.yml on every PR push; the PR
           events reach it through approved-head-guard-relay.yml and `workflow_run`, see
           `--from-workflow-run`; a scheduled sweep of every labelled PR runs
           `--all-labelled`)
           No `josh-approved` label            -> pass.
           Label + full head matches receipt   -> pass.
           Label + changed head, or the label has no receipt
                                               -> remove the label, return the PR to draft,
                                                  comment "head changed after approval —
                                                  re-approval needed", fail.

The receipt records the merge base and fingerprint for audit context, but approval is bound to
the full head SHA. Any new commit, including a re-sync from `main`, requires a fresh receipt.
This avoids treating the same added/removed lines at a different location as unchanged.

Limits (documented, not hidden): the chat evidence reference is an honest-session record of the
user's approval, not independent proof of human identity or authorization. Every agent can run
`receipt` as the same account, so this is a tripwire against an honest session pushing after
approval, not a control against a session that means to re-bless its own push. That needs the
separate-identity cutover (T4) and CODEOWNERS.

Returning a PR to draft is best effort. GitHub refuses `convertPullRequestToDraft` to the
workflow's GITHUB_TOKEN ("Resource not accessible by integration"); there is no REST route for
it. Until 2026-12-19 that refusal escaped as "could not check", so every real trip on a ready PR
(#1400, 2026-12-17) ended red as exit 2 and replaced its `failure` status with `error`. Now a
refused draft is reported (a short note beside the trip comment, the status text, the log) and
the run still ends as a trip: exit 1 with a `failure` status. The label removal and the comment
are what carry the revocation; the draft flag is a courtesy.

Exit codes: 0 pass; 1 tripped / refused; 2 could not check (fails closed, changes nothing).
Stdlib only; talks to GitHub through the `gh` CLI. No network in `fingerprint`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass, field
from typing import Callable, Iterable, Optional, Sequence

LABEL = "josh-approved"
STATUS_CONTEXT = "approved-head-guard"
FINGERPRINT_VERSION = "approved-head-fingerprint v1"
DEFAULT_RECEIPT_AUTHORS = ("jmoss333",)
DEFAULT_TRIP_AUTHORS = ("github-actions[bot]",)
TRIP_SENTENCE = "head changed after approval — re-approval needed"
TRIP_MARKER = "<!-- approved-head-guard: tripped -->"
DRAFT_REFUSED_MARKER = "<!-- approved-head-guard: draft-refused -->"
CHAT_APPROVAL_REF_RE = re.compile(
    r"chat://thread/[A-Za-z0-9][A-Za-z0-9._-]{0,127}"
    r"#message/[A-Za-z0-9][A-Za-z0-9._-]{0,127}"
)
RECEIPT_V2_RE = re.compile(
    r"<!-- approved-head-receipt v2 head=(?P<head>[0-9a-f]{40}) "
    r"base=(?P<base>[0-9a-f]{40}) fingerprint=(?P<fingerprint>[0-9a-f]{64}) "
    r"review=(?P<review>[1-9][0-9]*) scope=(?P<scope>[A-Za-z0-9_.-]{1,100}/"
    r"[A-Za-z0-9_.-]{1,100}#[1-9][0-9]*) -->"
)
RECEIPT_V3_RE = re.compile(
    r"<!-- approved-head-receipt v3 head=(?P<head>[0-9a-f]{40}) "
    r"base=(?P<base>[0-9a-f]{40}) fingerprint=(?P<fingerprint>[0-9a-f]{64}) "
    r"chat=(?P<chat>chat://thread/[A-Za-z0-9][A-Za-z0-9._-]{0,127}"
    r"#message/[A-Za-z0-9][A-Za-z0-9._-]{0,127}) scope=(?P<scope>[A-Za-z0-9_.-]{1,100}/"
    r"[A-Za-z0-9_.-]{1,100}#[1-9][0-9]*) -->"
)
# Kept for callers that only need to recognize either retained receipt format.
RECEIPT_RE = re.compile(r"<!-- approved-head-receipt v[23]\b")
SAFE_REPO = re.compile(r"[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}")
SAFE_REF = re.compile(r"[A-Za-z0-9._/-]{1,200}")
SAFE_SHA = re.compile(r"[0-9a-f]{40}")


class GuardError(RuntimeError):
    """The guard could not obtain a trustworthy answer (exit 2, no side effects)."""


# --------------------------------------------------------------------------- git + fingerprint

def git(repo: str, *args: str) -> bytes:
    proc = subprocess.run(
        ["git", "-C", repo, *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if proc.returncode != 0:
        raise GuardError(f"git {' '.join(args[:3])} failed: {proc.stderr.decode(errors='replace').strip()}")
    return proc.stdout


def _raw_entries(repo: str, base: str, head: str) -> list[tuple[str, str, str, str]]:
    """(status, new_mode, new_blob, path) for every changed path, in git's diff order."""
    out = git(repo, "diff", "--raw", "-z", "--no-renames", "--no-abbrev", base, head)
    fields = out.split(b"\0")
    entries = []
    i = 0
    while i < len(fields) and fields[i]:
        meta = fields[i].decode()
        path = fields[i + 1].decode("utf-8", errors="surrogateescape")
        i += 2
        # ":<old_mode> <new_mode> <old_sha> <new_sha> <status>"
        _old_mode, new_mode, _old_sha, new_sha, status = meta.lstrip(":").split(" ")
        entries.append((status, new_mode, new_sha, path))
    return entries


def _split_blocks(patch: bytes) -> list[list[bytes]]:
    blocks: list[list[bytes]] = []
    for line in patch.split(b"\n"):
        if line.startswith(b"diff --git "):
            blocks.append([])
            continue
        if blocks:
            blocks[-1].append(line)
    return blocks


def normalised_diff(repo: str, base: str, head: str) -> bytes:
    """The PR's own change, independent of where `main` currently is."""
    entries = _raw_entries(repo, base, head)
    patch = git(
        repo, "-c", "core.quotePath=false", "diff", "-U0", "--no-color", "--no-ext-diff",
        "--no-textconv", "--no-renames", "--full-index", base, head,
    )
    blocks = _split_blocks(patch)
    if len(blocks) != len(entries):
        raise GuardError(f"diff has {len(blocks)} file blocks but {len(entries)} raw entries")
    out: list[bytes] = [FINGERPRINT_VERSION.encode()]
    for (status, new_mode, new_sha, path), block in zip(entries, blocks):
        out.append(b"file " + path.encode("utf-8", errors="surrogateescape")
                   + f" status={status} mode={new_mode}".encode())
        in_header = True
        binary = False
        for line in block:
            if in_header:
                if line.startswith(b"@@"):
                    in_header = False
                    out.append(b"@@")
                elif line.startswith((b"Binary files ", b"GIT binary patch")):
                    binary = True
                continue
            if line.startswith(b"@@"):
                out.append(b"@@")
            elif line[:1] in (b"+", b"-", b"\\"):
                out.append(line)
        if binary:
            out.append(f"binary {new_sha}".encode())
    return b"\n".join(out) + b"\n"


def merge_base(repo: str, base: str, head: str) -> str:
    return git(repo, "merge-base", base, head).decode().strip()


def fingerprint(repo: str, base_ref: str, head_ref: str) -> tuple[str, str]:
    """Return (merge_base_sha, fingerprint_hex) of head's change against base_ref."""
    mb = merge_base(repo, base_ref, head_ref)
    head = git(repo, "rev-parse", "--verify", f"{head_ref}^{{commit}}").decode().strip()
    return mb, hashlib.sha256(normalised_diff(repo, mb, head)).hexdigest()


# --------------------------------------------------------------------------- receipts + decision

@dataclass(frozen=True)
class Receipt:
    head: str
    base: str
    fingerprint: str
    comment_id: int = 0
    author: str = ""
    chat_approval_ref: str = ""
    scope: str = ""


def receipt_body(head: str, base: str, fp: str, approved_by: str, chat_approval_ref: str,
                 approval_scope: str, note: str = "") -> str:
    lines = [
        f"<!-- approved-head-receipt v3 head={head} base={base} fingerprint={fp} "
        f"chat={chat_approval_ref} scope={approval_scope} -->",
        f"**Approval receipt** — {approved_by} approved head `{head[:12]}`.",
        "",
        f"- Label: `{LABEL}`",
        f"- Head SHA: `{head}`",
        f"- Merge base with `main`: `{base}`",
        f"- Diff fingerprint (`{FINGERPRINT_VERSION}`): `{fp}`",
        f"- User-chat approval evidence: `{chat_approval_ref}`",
        f"- Approval scope: `{approval_scope}`",
        "",
        "The approved-head guard requires every later run to match this full head SHA. Any new "
        "commit removes the label and returns the PR to draft. After approval the owning session "
        "does not push content here — fixes go in a follow-up PR, or it comments and asks for "
        "re-approval.",
        "",
        "This chat-evidence pointer is an honest-session tripwire record; it does not independently "
        "authenticate a human reviewer or prove authorization.",
    ]
    if note:
        lines += ["", note]
    return "\n".join(lines)


@dataclass(frozen=True)
class ApprovalState:
    receipt: Optional[Receipt] = None
    revoked: bool = False


def parse_receipt(body: str, comment_id: int, author: str) -> Optional[Receipt]:
    """Parse a current chat-evidence receipt or a retained v2 review receipt."""
    m = RECEIPT_V3_RE.search(body)
    if m:
        return Receipt(m["head"], m["base"], m["fingerprint"], comment_id, author,
                       m["chat"], m["scope"])
    m = RECEIPT_V2_RE.search(body)
    if m:
        return Receipt(m["head"], m["base"], m["fingerprint"], comment_id, author,
                       f"legacy-github-review:{m['review']}", m["scope"])
    return None


def latest_approval_state(comments: Iterable[dict], authors: Sequence[str],
                          trip_authors: Sequence[str] = DEFAULT_TRIP_AUTHORS) -> ApprovalState:
    """Newest approval event; a later trip revokes older receipts until a new one is posted."""
    state = ApprovalState()
    allowed = {a.lower() for a in authors}
    trusted_trip_authors = {a.lower() for a in trip_authors}
    for c in comments:
        body = c.get("body") or ""
        login = ((c.get("user") or {}).get("login") or "").lower()
        if TRIP_MARKER in body and login in trusted_trip_authors:
            state = ApprovalState(revoked=True)
            continue
        if login not in allowed:
            continue
        receipt = parse_receipt(body, int(c.get("id") or 0), login)
        if receipt:
            state = ApprovalState(receipt)
    return state


def latest_receipt(comments: Iterable[dict], authors: Sequence[str]) -> Optional[Receipt]:
    """Compatibility helper for callers that only need the current unrevoked receipt."""
    return latest_approval_state(comments, authors).receipt


@dataclass
class Decision:
    ok: bool
    reason: str
    actions: list = field(default_factory=list)  # subset of ["unlabel", "draft", "comment"]


def decide(labels: Iterable[str], receipt: Optional[Receipt], current_fp: str,
           head_sha: str, revoked: bool = False) -> Decision:
    has_label = LABEL in set(labels)
    if revoked:
        actions = ["unlabel"] if has_label else []
        actions += ["draft"]
        return Decision(False, "a previous approval was revoked; a fresh receipt is required", actions)
    if not has_label:
        return Decision(True, f"no `{LABEL}` label — nothing to guard")
    if receipt is None:
        return Decision(False, f"`{LABEL}` is present but no approval receipt was found",
                        ["unlabel", "draft", "comment"])
    if receipt.head == head_sha:
        return Decision(True, "head exactly matches the approved head")
    return Decision(False, "the current head does not exactly match the approved head",
                    ["comment", "unlabel", "draft"])


def trip_comment(decision: Decision, receipt: Optional[Receipt], head_sha: str,
                 current_fp: str) -> str:
    lines = [
        TRIP_MARKER,
        f"**{TRIP_SENTENCE[0].upper()}{TRIP_SENTENCE[1:]}.**",
        "",
        f"The approved-head guard found that {decision.reason}. It is revoking `{LABEL}` and "
        "returning this PR to draft. Nothing was reverted.",
        "",
        f"- Current head: `{head_sha}`",
        f"- Current fingerprint: `{current_fp}`",
    ]
    if receipt is not None:
        lines += [f"- Approved head: `{receipt.head}`",
                  f"- Approved fingerprint: `{receipt.fingerprint}`"]
    lines += [
        "",
        "To proceed: Josh re-reviews the current head; the merging agent then re-runs "
        "`approved_head_guard.py receipt`. Or move the post-approval change to a follow-up PR "
        "and restore this branch to the approved diff.",
    ]
    return "\n".join(lines)


def draft_refused_comment() -> str:
    return "\n".join([
        DRAFT_REFUSED_MARKER,
        "The guard could not return this PR to draft: GitHub does not let the workflow token do "
        "that. Treat it as a draft until a fresh approval receipt is posted. The label removal "
        "and the comment above still stand.",
    ])


# --------------------------------------------------------------------------- GitHub (via gh)

Runner = Callable[[Sequence[str], Optional[str]], str]


def gh_runner(args: Sequence[str], stdin: Optional[str] = None) -> str:
    proc = subprocess.run(["gh", *args], input=stdin, text=True, capture_output=True, check=False)
    if proc.returncode != 0:
        raise GuardError(f"gh {' '.join(args[:2])} failed: {proc.stderr.strip()}")
    return proc.stdout


def _is_pr_number(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


class GitHub:
    def __init__(self, repo: str, run: Runner = gh_runner):
        if not SAFE_REPO.fullmatch(repo or ""):
            raise GuardError("repository is invalid")
        self.repo = repo
        self.run = run

    def pull(self, number: int) -> dict:
        return json.loads(self.run(["api", f"repos/{self.repo}/pulls/{number}"], None))

    def pulls_for_commit(self, sha: str) -> list:
        if not SAFE_SHA.fullmatch(sha or ""):
            raise GuardError("commit SHA is invalid")
        return json.loads(self.run(["api", f"repos/{self.repo}/commits/{sha}/pulls"], None)
                          or "[]")

    def comments(self, number: int) -> list:
        out = self.run(["api", "--paginate", "--slurp",
                        f"repos/{self.repo}/issues/{number}/comments?per_page=100"], None)
        pages = json.loads(out or "[]")
        return [c for page in pages for c in (page if isinstance(page, list) else [page])]

    def comment(self, number: int, body: str) -> None:
        self.run(["api", "-X", "POST", f"repos/{self.repo}/issues/{number}/comments",
                  "--input", "-"], json.dumps({"body": body}))

    def add_label(self, number: int) -> None:
        self.run(["api", "-X", "POST", f"repos/{self.repo}/issues/{number}/labels",
                  "--input", "-"], json.dumps({"labels": [LABEL]}))

    def remove_label(self, number: int) -> None:
        try:
            self.run(["api", "-X", "DELETE",
                      f"repos/{self.repo}/issues/{number}/labels/{LABEL}"], None)
        except GuardError as exc:  # already gone is fine
            if "404" not in str(exc) and "Not Found" not in str(exc):
                raise

    def to_draft(self, number: int) -> None:
        self.run(["pr", "ready", str(number), "--undo", "-R", self.repo], None)

    def status(self, sha: str, ok: bool, description: str, state: str = "") -> None:
        state = state or ("success" if ok else "failure")
        if state not in ("success", "failure", "error"):
            raise GuardError(f"commit status state {state!r} is invalid")
        payload = {"state": state, "context": STATUS_CONTEXT, "description": description[:139]}
        self.run(["api", "-X", "POST", f"repos/{self.repo}/statuses/{sha}", "--input", "-"],
                 json.dumps(payload))

    def labelled_pulls(self) -> list:
        """Open PR numbers that carry the label, read from the issues API (PRs are issues)."""
        out = self.run(["api", "--paginate", "--slurp",
                        f"repos/{self.repo}/issues?state=open&labels={LABEL}&per_page=100"], None)
        pages = json.loads(out or "[]")
        numbers = []
        for page in pages:
            for item in page if isinstance(page, list) else [page]:
                if not isinstance(item, dict) or not isinstance(item.get("pull_request"), dict):
                    continue
                number = item.get("number")
                if _is_pr_number(number) and number not in numbers:
                    numbers.append(number)
        return numbers


def _fetch_pr(repo_dir: str, number: int, base_ref: str) -> tuple[str, str]:
    """Fetch PR head + base objects for analysis only. Returns local (base, head) refs."""
    if not SAFE_REF.fullmatch(base_ref) or ".." in base_ref:
        raise GuardError("base ref is invalid")
    head_local = f"refs/approved-head-guard/pr-{number}"
    base_local = "refs/approved-head-guard/base"
    git(repo_dir, "fetch", "--no-tags", "--quiet", "origin",
        f"+refs/pull/{number}/head:{head_local}", f"+refs/heads/{base_ref}:{base_local}")
    return base_local, head_local


def _labels(pull: dict) -> list:
    return [lab.get("name", "") for lab in pull.get("labels") or []]


# --------------------------------------------------------------------------- commands

def cmd_fingerprint(args) -> int:
    mb, fp = fingerprint(args.repo_dir, args.base, args.head)
    print(json.dumps({"merge_base": mb, "fingerprint": fp}))
    return 0


def cmd_receipt(args, gh: Optional[GitHub] = None) -> int:
    gh = gh or GitHub(args.repo)
    pull = gh.pull(args.pr)
    if pull.get("state") != "open":
        print(f"PR #{args.pr} is not open; no receipt written.", file=sys.stderr)
        return 1
    head = (pull.get("head") or {}).get("sha", "")
    if not SAFE_SHA.fullmatch(head):
        raise GuardError("PR head SHA is missing")
    expected_head = args.expect_head.lower()
    if not SAFE_SHA.fullmatch(expected_head):
        print("Refusing: --expect-head must be the full 40-character SHA Josh reviewed.",
              file=sys.stderr)
        return 1
    if head != expected_head:
        print(f"Refusing: PR head is {head}, but Josh approved {args.expect_head}. "
              "Ask for re-approval of the current head.", file=sys.stderr)
        return 1
    expected_scope = f"{args.repo}#{args.pr}"
    if not CHAT_APPROVAL_REF_RE.fullmatch(args.chat_approval_ref):
        print("Refusing: --chat-approval-ref must be chat://thread/<thread>#message/<message>.",
              file=sys.stderr)
        return 1
    if args.approval_scope.lower() != expected_scope.lower():
        print(f"Refusing: --approval-scope must be {expected_scope}.", file=sys.stderr)
        return 1
    base_ref = (pull.get("base") or {}).get("ref") or args.base_ref
    if args.local_refs:
        base_local, head_local = args.local_refs
    else:
        base_local, head_local = _fetch_pr(args.repo_dir, args.pr, base_ref)
    if git(args.repo_dir, "rev-parse", f"{head_local}^{{commit}}").decode().strip() != head:
        raise GuardError("fetched head does not match the PR head; retry")
    mb, fp = fingerprint(args.repo_dir, base_local, head_local)
    body = receipt_body(head, mb, fp, args.approved_by, args.chat_approval_ref,
                        args.approval_scope, args.note or "")
    if args.dry_run:
        print(body)
        return 0
    gh.comment(args.pr, body)     # receipt first …
    gh.add_label(args.pr)         # … label second
    print(json.dumps({"pr": args.pr, "head": head, "merge_base": mb, "fingerprint": fp,
                      "label": LABEL}))
    return 0


def cmd_check(args, gh: Optional[GitHub] = None) -> int:
    gh = gh or GitHub(args.repo)
    pull = gh.pull(args.pr)
    head = (pull.get("head") or {}).get("sha", "")
    if not SAFE_SHA.fullmatch(head):
        raise GuardError("PR head SHA is missing")
    labels = _labels(pull)
    if pull.get("state") != "open":
        decision = Decision(True, "PR is not open" if pull.get("state") != "open"
                            else f"no `{LABEL}` label — nothing to guard")
        current_fp, receipt = "", None
    else:
        approval_state = latest_approval_state(gh.comments(args.pr), args.receipt_authors)
        receipt = approval_state.receipt
        current_fp = ""
        if LABEL in labels:
            base_ref = (pull.get("base") or {}).get("ref") or args.base_ref
            if args.local_refs:
                base_local, head_local = args.local_refs
            else:
                base_local, head_local = _fetch_pr(args.repo_dir, args.pr, base_ref)
            if git(args.repo_dir, "rev-parse", f"{head_local}^{{commit}}").decode().strip() != head:
                raise GuardError("fetched head does not match the PR head (a newer push is in flight)")
            _mb, current_fp = fingerprint(args.repo_dir, base_local, head_local)
        expected_scope = f"{args.repo}#{args.pr}"
        if approval_state.revoked:
            decision = decide(labels, receipt, current_fp, head, revoked=True)
        elif receipt is not None and receipt.scope.lower() != expected_scope.lower():
            decision = Decision(False, "the approval receipt scope does not match this PR",
                                ["comment", "unlabel", "draft"])
        else:
            decision = decide(labels, receipt, current_fp, head)

    summary = f"approved-head-guard PR #{args.pr} @ {head[:12]}: " \
              f"{'PASS' if decision.ok else 'TRIPPED'} — {decision.reason}"
    print(summary)
    step_summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if step_summary:
        with open(step_summary, "a", encoding="utf-8") as fh:
            fh.write(summary + "\n")

    draft_refused = ""
    if args.apply and not decision.ok:
        if "comment" in decision.actions:
            gh.comment(args.pr, trip_comment(decision, receipt, head, current_fp))
        if "unlabel" in decision.actions:
            gh.remove_label(args.pr)
        if "draft" in decision.actions and not pull.get("draft"):
            try:
                gh.to_draft(args.pr)
            except GuardError as exc:
                # Best effort: the token may not convert to draft. The trip stands (exit 1).
                draft_refused = str(exc)
                print(f"approved-head-guard PR #{args.pr}: could not return to draft: {exc}",
                      file=sys.stderr)
                if step_summary:
                    with open(step_summary, "a", encoding="utf-8") as fh:
                        fh.write(f"PR #{args.pr}: could not return to draft: {exc}\n")
                if "comment" in decision.actions:
                    gh.comment(args.pr, draft_refused_comment())
    if args.status:
        reason = decision.reason
        if draft_refused:
            reason = f"{reason} (not returned to draft: token refused)"
        gh.status(head, decision.ok, reason)
    return 0 if decision.ok else 1


RELAY_WORKFLOW_PATH = ".github/workflows/approved-head-guard-relay.yml"


def prs_from_workflow_run(event: dict, gh: GitHub) -> list:
    """The open PR numbers a relay run stands for, read from a `workflow_run` event.

    The relay (approved-head-guard-relay.yml) runs on `pull_request` with no permissions and
    does nothing but finish. Its completion starts the guard from `main`, so the PR's own copy of
    this script and of the guard workflow is never what judges it. Only numbers and SHAs are
    taken from the event, each checked against a strict pattern; everything the decision rests
    on (labels, head, receipts) is re-read from the API.
    """
    run = event.get("workflow_run") or {}
    if run.get("event") != "pull_request":
        raise GuardError(f"workflow_run came from a {run.get('event')!r} run, not pull_request")
    run_path = str(run.get("path") or "")
    if run_path != RELAY_WORKFLOW_PATH and not run_path.startswith(RELAY_WORKFLOW_PATH + "@"):
        raise GuardError(f"workflow_run came from {run_path!r}, not the relay")
    numbers = []
    pull_requests = run.get("pull_requests") or []
    if not isinstance(pull_requests, list):
        raise GuardError("workflow_run pull_requests is not a list")
    for pr in pull_requests:
        number = pr.get("number") if isinstance(pr, dict) else None
        if _is_pr_number(number) and number not in numbers:
            numbers.append(number)
    if numbers:
        return numbers
    # GitHub leaves pull_requests empty in some cases (some stacked bases; heads in a fork, which
    # this lookup may not find either); fall back to the PRs whose current head is the commit the
    # relay ran on.
    head_sha = _event_head_sha(event)
    if not head_sha:
        raise GuardError("workflow_run head SHA is missing")
    for pr in gh.pulls_for_commit(head_sha):
        if not isinstance(pr, dict):
            continue
        number = pr.get("number")
        if (pr.get("state") == "open" and (pr.get("head") or {}).get("sha") == head_sha
                and _is_pr_number(number) and number not in numbers):
            numbers.append(number)
    return numbers


def _event_head_sha(event: dict) -> str:
    run = event.get("workflow_run") if isinstance(event, dict) else None
    sha = str((run or {}).get("head_sha") or "") if isinstance(run, dict) else ""
    return sha if SAFE_SHA.fullmatch(sha) else ""


def _post_could_not_check(args, gh: GitHub, sha: str, exc: Exception) -> None:
    """Fail closed where the PR shows it: an `error` status on the head the run was about.

    Runs started by `workflow_run` or `schedule` are not listed among a PR's checks, so a guard
    that could not decide would otherwise be visible only in the Actions tab.
    """
    if not (args.status and SAFE_SHA.fullmatch(sha or "")):
        return
    try:
        gh.status(sha, False, f"could not check: {exc}", state="error")
    except Exception as post_exc:  # the exit code still says 2; never mask the first error
        print(f"approved-head-guard: could not post the error status: {post_exc}",
              file=sys.stderr)


def _check_each(args, gh: GitHub, numbers: Sequence[int], fallback_sha: str = "") -> int:
    """cmd_check for every PR; the worst result wins (2 > 1 > 0)."""
    worst = 0
    for number in numbers:
        one = argparse.Namespace(**{**vars(args), "pr": number})
        try:
            code = cmd_check(one, gh)
        except GuardError as exc:
            print(f"approved-head-guard: PR #{number}: could not check: {exc}", file=sys.stderr)
            sha = fallback_sha
            try:
                sha = (gh.pull(number).get("head") or {}).get("sha", "") or fallback_sha
            except Exception:  # the head is unreadable too; use the event's, if any
                pass
            _post_could_not_check(args, gh, sha, exc)
            code = 2
        worst = max(worst, code)
    return worst


def cmd_check_workflow_run(args, gh: Optional[GitHub] = None) -> int:
    """G2 for every PR a relay run stands for; the worst result wins (2 > 1 > 0)."""
    gh = gh or GitHub(args.repo)
    path = args.event_path or os.environ.get("GITHUB_EVENT_PATH", "")
    if not path:
        raise GuardError("no workflow_run event: set GITHUB_EVENT_PATH or --event-path")
    try:
        with open(path, encoding="utf-8") as fh:
            event = json.load(fh)
    except (OSError, ValueError) as exc:
        raise GuardError(f"workflow_run event is unreadable: {exc}") from exc
    head_sha = _event_head_sha(event)
    try:
        numbers = prs_from_workflow_run(event, gh)
    except GuardError as exc:
        _post_could_not_check(args, gh, head_sha, exc)
        raise
    if not numbers:
        print("approved-head-guard: no open PR has this head any more — nothing to guard")
        return 0
    return _check_each(args, gh, numbers, head_sha)


def cmd_check_all_labelled(args, gh: Optional[GitHub] = None) -> int:
    """The scheduled sweep: G2 for every open PR that carries the label.

    It starts from main on a schedule, so a PR that edits, renames or removes the relay cannot
    stop it; a labelled PR whose head moved is tripped by the next sweep at the latest.
    """
    gh = gh or GitHub(args.repo)
    numbers = gh.labelled_pulls()
    if not numbers:
        print(f"approved-head-guard: no open PR carries `{LABEL}` — nothing to guard")
        return 0
    return _check_each(args, gh, numbers)


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--repo-dir", default=".", help="local git checkout (default: .)")
    sub = p.add_subparsers(dest="cmd", required=True)

    f = sub.add_parser("fingerprint", help="print merge base + fingerprint of HEAD vs BASE")
    f.add_argument("--base", default="origin/main")
    f.add_argument("--head", default="HEAD")
    f.set_defaults(func=cmd_fingerprint)

    for name, fn, helptext in (
        ("receipt", cmd_receipt, "G1: post the approval receipt, then add the label"),
        ("check", cmd_check, "G2: verify the label against the receipt"),
    ):
        s = sub.add_parser(name, help=helptext)
        s.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", ""))
        if name == "receipt":
            s.add_argument("--pr", type=int, required=True)
        else:
            target = s.add_mutually_exclusive_group(required=True)
            target.add_argument("--pr", type=int)
            target.add_argument("--from-workflow-run", action="store_true",
                                help="check the PR(s) behind the relay run in GITHUB_EVENT_PATH")
            target.add_argument("--all-labelled", action="store_true",
                                help=f"check every open PR that carries `{LABEL}` (the sweep)")
            s.add_argument("--event-path", default="", help=argparse.SUPPRESS)  # tests
        s.add_argument("--base-ref", default="main")
        s.add_argument("--local-refs", nargs=2, metavar=("BASE", "HEAD"),
                       help=argparse.SUPPRESS)  # tests: skip the fetch
        s.set_defaults(func=fn)
        if name == "receipt":
            s.add_argument("--expect-head", required=True,
                           help="the full SHA Josh reviewed; refuse unless it exactly matches")
            s.add_argument("--chat-approval-ref", required=True,
                           help="chat://thread/<thread>#message/<message> evidence pointer")
            s.add_argument("--approval-scope", required=True,
                           help="explicit approval scope: owner/repo#PR-number")
            s.add_argument("--approved-by", default="Josh Moss, MD")
            s.add_argument("--note", default="")
            s.add_argument("--dry-run", action="store_true")
        else:
            s.add_argument("--apply", action="store_true",
                           help="on a trip: remove the label, set draft, comment")
            s.add_argument("--status", action="store_true",
                           help=f"post a `{STATUS_CONTEXT}` commit status on the head")
            s.add_argument("--receipt-authors", nargs="+", default=list(
                filter(None, os.environ.get("APPROVAL_RECEIPT_AUTHORS", "").split(",")))
                or list(DEFAULT_RECEIPT_AUTHORS))
    return p


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = build_parser().parse_args(argv)
    if getattr(args, "from_workflow_run", False):
        args.func = cmd_check_workflow_run
    elif getattr(args, "all_labelled", False):
        args.func = cmd_check_all_labelled
    try:
        return args.func(args)
    except GuardError as exc:
        print(f"approved-head-guard: could not check: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
