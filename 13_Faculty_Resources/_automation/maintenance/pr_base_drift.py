#!/usr/bin/env python3
"""Report how current main differs from the bases of open pull requests.

The reporter reads GitHub's open PR inventory and analyzes Git objects without
checking out contributor code. The workflow publishes a Markdown step summary.
Use --dry-run to inspect the existing JSON evidence for each selected PR.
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


ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "bin"))
from pr_preflight import PreflightError, analyse, changed_files, git  # noqa: E402


API_VERSION = "2022-11-28"
API_TIMEOUT_SECONDS = 20
MAX_API_BYTES = 2_000_000
MAX_OPEN_PULLS = 200
MAX_RENDERED_PATHS = 12
SAFE_REPOSITORY = re.compile(r"[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}")
SAFE_SHA = re.compile(r"[0-9a-f]{40}")


class DriftError(RuntimeError):
    """The advisory could not obtain a complete, trustworthy result."""


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        return None


def _repository(value):
    if not isinstance(value, str) or SAFE_REPOSITORY.fullmatch(value) is None:
        raise DriftError("repository is invalid")
    return value


def _token(value):
    if (not isinstance(value, str) or not value or len(value) > 4096
            or any(ord(char) < 33 or ord(char) > 126 for char in value)):
        raise DriftError("token is unavailable or invalid")
    return value


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise DriftError("API object is ambiguous")
        result[key] = value
    return result


def _reject_constant(_value):
    raise DriftError("API response is not JSON")


def _api_json(repository, token, endpoint, *, opener=None):
    repository = _repository(repository)
    token = _token(token)
    if (not isinstance(endpoint, str) or not endpoint or endpoint.startswith("/")
            or "\n" in endpoint or "\r" in endpoint):
        raise DriftError("API endpoint is invalid")
    request = Request(
        f"https://api.github.com/repos/{repository}/{endpoint}",
        method="GET",
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "X-GitHub-Api-Version": API_VERSION,
        },
    )
    client = opener or build_opener(_NoRedirect())
    try:
        response = client.open(request, timeout=API_TIMEOUT_SECONDS)
        try:
            if getattr(response, "status", None) != 200:
                raise DriftError("API response failed")
            raw = response.read(MAX_API_BYTES + 1)
        finally:
            response.close()
    except DriftError:
        raise
    except Exception as exc:
        raise DriftError("API is unavailable") from exc
    if not isinstance(raw, bytes) or len(raw) > MAX_API_BYTES:
        raise DriftError("API response is invalid or over limit")
    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_object,
                          parse_constant=_reject_constant)
    except (UnicodeDecodeError, ValueError, RecursionError) as exc:
        raise DriftError("API response is malformed") from exc


def _pull(item):
    if (not isinstance(item, dict) or not isinstance(item.get("number"), int)
            or isinstance(item.get("number"), bool)
            or not 1 <= item["number"] <= 1_000_000_000
            or item.get("state") != "open"
            or not isinstance(item.get("base"), dict)
            or item["base"].get("ref") != "main"
            or not isinstance(item.get("head"), dict)
            or not isinstance(item["head"].get("sha"), str)
            or SAFE_SHA.fullmatch(item["head"]["sha"]) is None):
        raise DriftError("pull request entry is malformed")
    return {"number": item["number"], "headSha": item["head"]["sha"]}


def fetch_open_pulls(repository, token, *, opener=None):
    """Return a complete, bounded inventory of open PR numbers and head SHAs."""
    rows = []
    seen = set()
    for page in range(1, 4):
        endpoint = "pulls?" + urlencode({
            "state": "open", "base": "main", "per_page": 100, "page": page,
        })
        payload = _api_json(repository, token, endpoint, opener=opener)
        if not isinstance(payload, list) or len(payload) > 100:
            raise DriftError("pull request listing is malformed")
        normalized = [_pull(item) for item in payload]
        if page == 3:
            if normalized:
                raise DriftError("more than 200 open pull requests; scan would be partial")
            return rows
        for row in normalized:
            if row["number"] in seen:
                raise DriftError("pull request listing is ambiguous")
            seen.add(row["number"])
            rows.append(row)
        if len(normalized) < 100:
            return rows
    raise DriftError("pull request scan is incomplete")


def fetch_pull(repository, number, token, *, opener=None):
    if not isinstance(number, int) or isinstance(number, bool) or not 1 <= number <= 1_000_000_000:
        raise DriftError("pull request number is invalid")
    return _pull(_api_json(repository, token, f"pulls/{number}", opener=opener))


def _safe_path(value):
    if not isinstance(value, str):
        return "[invalid path]"
    cleaned = re.sub(r"[\x00-\x1f\x7f`]", "?", value)
    return cleaned[:160] + ("..." if len(cleaned) > 160 else "")


def _behind_phrase(count):
    count = count if isinstance(count, int) and count >= 0 else 0
    return f"{count} commit{'s' if count != 1 else ''} behind main"


def build_report_output(report):
    """Map a preflight report to an advisory result with bounded detail."""
    if not isinstance(report, dict):
        raise DriftError("analysis report is malformed")
    verdict = report.get("verdict")
    behind = report.get("commitsBehindBase", 0)
    if verdict == "DIVERGENT" and report.get("mergeConflicts") is True:
        return {
            "conclusion": "neutral",
            "title": "Merge conflict with main",
            "summary": (
                f"Advisory only: this PR is {_behind_phrase(behind)} and no longer "
                "merges cleanly with main. Update the branch before relying on its CI "
                "or deploy preview."
            ),
            "text": "No branch was changed. This check never rebases, pushes, merges, or comments.",
        }
    if verdict == "DIVERGENT":
        paths = report.get("materialDivergence")
        if not isinstance(paths, list):
            raise DriftError("material divergence is malformed")
        shown = [_safe_path(path) for path in paths[:MAX_RENDERED_PATHS]]
        lines = [f"- `{path}`" for path in shown]
        if len(paths) > MAX_RENDERED_PATHS:
            lines.append(f"- ... and {len(paths) - MAX_RENDERED_PATHS} more")
        return {
            "conclusion": "neutral",
            "title": "Base drift touches this PR's files or tests",
            "summary": (
                f"Advisory only: this PR is {_behind_phrase(behind)}, and main changed "
                "a file owned by the PR or a test that can alter its signal. The merge "
                "is currently clean, but CI and branch-head previews may differ."
            ),
            "text": "\n".join(lines) or "No renderable path was returned.",
        }
    if verdict == "SUPERSEDED":
        return {
            "conclusion": "neutral",
            "title": "Changes may already be on main",
            "summary": (
                "Advisory only: every file changed by this PR now has the same blob on "
                "main. Review whether the PR has been superseded before merging."
            ),
            "text": "No branch was changed.",
        }
    if verdict == "STALE":
        return {
            "conclusion": "success",
            "title": f"Mergeable; {_behind_phrase(behind)}",
            "summary": (
                f"The branch is {_behind_phrase(behind)}, but this scan found no overlap "
                "with the PR's files or test files. This does not replace review or "
                "required checks."
            ),
            "text": "No branch was changed.",
        }
    if verdict == "CURRENT":
        return {
            "conclusion": "success",
            "title": "Current with main",
            "summary": (
                "The PR head is current with the examined main revision. This does not "
                "replace review or required checks."
            ),
            "text": "No branch was changed.",
        }
    raise DriftError("analysis verdict is unknown")


def unavailable_output():
    return {
        "conclusion": "neutral",
        "title": "Base-drift evidence unavailable",
        "summary": (
            "Advisory only: the scan could not obtain complete evidence. Treat the PR's "
            "relationship to main as unknown and inspect it manually."
        ),
        "text": "No branch was changed.",
    }


def render_summary_item(repository, number, head_sha, output):
    return (
        f"## [PR #{number}](https://github.com/{repository}/pull/{number})"
        f" · {output['title']}\n\n"
        f"Examined head `{head_sha}`.\n\n"
        f"{output['summary']}\n\n{output['text']}\n"
    )


def _git_fetch(root, *refspecs):
    proc = subprocess.run(
        ["git", "fetch", "--quiet", "--no-tags", "origin", *refspecs],
        cwd=str(root), capture_output=True, text=True,
    )
    if proc.returncode != 0:
        raise DriftError("git fetch failed")


def _analyse_pull(root, base, pull, repository, token, *, opener=None):
    expected = pull["headSha"]
    for attempt in range(2):
        _git_fetch(root, f"pull/{pull['number']}/head")
        observed = git(["rev-parse", "FETCH_HEAD"], root)
        if observed == expected:
            break
        if attempt == 0:
            refreshed = fetch_pull(repository, pull["number"], token, opener=opener)
            expected = refreshed["headSha"]
    else:
        raise DriftError("pull request head changed during the scan")
    merge_base = git(["merge-base", base, observed], root)
    pr_files = changed_files(root, merge_base, observed)
    return observed, analyse(pr_files, observed, base, root)


def main(argv=None, *, opener=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo-root", type=Path, default=ROOT)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--pr", type=int, action="append", default=[])
    args = parser.parse_args(argv)

    repository = os.environ.get("GITHUB_REPOSITORY")
    token = os.environ.get("GITHUB_TOKEN")
    try:
        _repository(repository)
        _token(token)
        root = args.repo_root.resolve()
        if not (root / ".git").exists():
            raise DriftError("repository checkout is unavailable")
        _git_fetch(root, "+refs/heads/main:refs/remotes/origin/main")
        base = git(["rev-parse", "origin/main"], root)
        pulls = fetch_open_pulls(repository, token, opener=opener)
        wanted = set(args.pr)
        if any(not isinstance(number, int) or not 1 <= number <= 1_000_000_000 for number in wanted):
            raise DriftError("pull request filter is invalid")
        if wanted:
            pulls = [pull for pull in pulls if pull["number"] in wanted]
            missing = wanted - {pull["number"] for pull in pulls}
            if missing:
                raise DriftError("requested pull request is not open against main")
    except (DriftError, PreflightError) as exc:
        if not args.dry_run:
            print("# PR base drift advisory\n\nOpen PR evidence is unavailable. Inspect the workflow log.")
        print(f"pr-base-drift: unavailable: {exc}", file=sys.stderr)
        return 2

    if not args.dry_run:
        print(f"# PR base drift advisory\n\nExamined {len(pulls)} open PRs against main `{base}`.\n")
    failures = []
    for pull in pulls:
        head_sha = pull["headSha"]
        try:
            head_sha, report = _analyse_pull(
                root, base, pull, repository, token, opener=opener,
            )
            output = build_report_output(report)
        except Exception as exc:
            failures.append(pull["number"])
            output = unavailable_output()
            print(f"pr-base-drift: #{pull['number']} unavailable: {exc}", file=sys.stderr)
        if args.dry_run:
            print(json.dumps({"number": pull["number"], "headSha": head_sha, **output},
                             sort_keys=True))
        else:
            print(render_summary_item(repository, pull["number"], head_sha, output))
    if failures:
        print("pr-base-drift: incomplete for PR(s): "
              + ", ".join(f"#{number}" for number in sorted(set(failures))), file=sys.stderr)
        return 2
    if args.dry_run:
        print(f"pr-base-drift: examined {len(pulls)} open PR(s) against current main")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
