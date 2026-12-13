#!/usr/bin/env python3
"""No API key or secret may sit in this public repository outside the server functions folders.

GATE (docs/agent-guide/gates.md, "API keys and secrets live only in the server functions").
Runs in bin/verify.sh (so in the pre-push hook) and as its own workflow,
.github/workflows/secret-scan.yml, on every pull request and every push to main.

REAL PROPERTY. No tracked file outside an exempt folder, and no line ADDED by any commit in the
range being pushed, carries a string shaped like a credential:

  anthropic-key     sk-ant-…                  openai-key        sk-… / sk-proj-… (32+ chars)
  aws-access-key    AKIA… / ASIA… (20 chars)  github-token      ghp_/gho_/ghu_/ghs_/ghr_…, github_pat_…
  google-api-key    AIza… (39 chars)          slack-token       xoxb-/xoxp-/xoxa-/xoxr-/xoxs-…
  stripe-live-key   sk_live_/rk_live_…        elevenlabs-key    sk_ + 48 hex
  netlify-token     nfp_…                     firecrawl-key     fc- + 32 hex
  private-key       a PEM "BEGIN … PRIVATE KEY" header followed by a base64 body
  assigned-secret   api_key / secret / token / password / auth assigned a quoted 24+ char
                    value that mixes letters and digits and is not a placeholder

EXEMPT: any path with a `netlify/functions/` segment (sp-proxy, sp-preview, faculty-console,
metrics). Those folders are server-side: they READ keys from the environment, and this rule is
the line that keeps every other file — the static sites, tests, docs, prototypes — from ever
holding one. The exemption is a path rule, not a pass: a key hard-coded in a function is still
wrong, it is just not this gate's to catch.

Inputs: `git ls-files` and the working tree (default); every commit from the merge-base with
--range's base to HEAD, merges included, each against its first parent (--range), added lines
only (a PEM key is matched in the whole post-commit file and reported when it covers an added
line). The range mode exists because a key added in one commit and deleted in the next is in
public history and in neither tree.

A FINDING NEVER ECHOES THE MATCHED TEXT: CI logs are public. It prints the path, the line, the
rule and a redacted shape (first 4 characters, then the length).

WHAT IT DOES NOT CHECK. A key with no recognisable prefix that is not assigned to a key-like name
(it cannot tell a bare 40-character token from a hash); binary and Git-LFS files; files over
8 MiB; pull-request titles, bodies and commit messages; history older than --range's base;
the built sites (they are assembled from tracked files, which are checked). It is not a
substitute for rotating a key that leaked: once pushed, a key is public, and deleting it from
the tree does not take it back.

KNOWN-MISS FIXTURES (--self-test builds each in a scratch repository and requires exit 1):
  KM-1 a fake Anthropic-shaped key in a test file     KM-2 a fake AWS access key id in JSON
  KM-3 a PEM private-key header in a text file        KM-4 an assigned secret in a .env-style file
  KM-5 a key added in one commit and removed in the next (tree clean, --range must fail)
  KM-6 KM-5 in files whose names git quotes in a patch header (non-ASCII, a double quote)
  KM-7 a key written while resolving a merge, then removed
  KM-8 a PEM body added under a header already in the file, then removed
and requires exit 0 for the same key under a netlify/functions/ folder, for env-var READS
(process.env.ANTHROPIC_API_KEY), for placeholders, for hex digests and for prose like "risk-".

Exit 0 clean, 1 a finding, 2 could not check (git failed, or nothing was examined).

    python3 bin/check_secrets.py                      # tracked tree
    python3 bin/check_secrets.py --range origin/main  # every commit since the merge-base
    python3 bin/check_secrets.py --self-test
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# A token boundary: the key must not be the tail of a longer word ("risk-evaluation…").
_B = r"(?<![A-Za-z0-9_\-])"
_E = r"(?![A-Za-z0-9_\-])"

RULES: tuple[tuple[str, re.Pattern], ...] = (
    ("anthropic-key", re.compile(_B + r"sk-ant-[A-Za-z0-9_\-]{20,}")),
    ("openai-key", re.compile(_B + r"sk-(?!ant-)(?:proj-|svcacct-|admin-)?[A-Za-z0-9_\-]{32,}" + _E)),
    ("aws-access-key", re.compile(_B + r"(?:AKIA|ASIA)[0-9A-Z]{16}" + _E)),
    ("github-token", re.compile(_B + r"(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})")),
    ("google-api-key", re.compile(_B + r"AIza[0-9A-Za-z_\-]{35}" + _E)),
    ("slack-token", re.compile(_B + r"xox[abposr]-[0-9]{6,}-[A-Za-z0-9\-]{6,}")),
    ("stripe-live-key", re.compile(_B + r"(?:sk|rk)_live_[A-Za-z0-9]{16,}")),
    ("elevenlabs-key", re.compile(_B + r"sk_[0-9a-f]{48}" + _E)),
    ("netlify-token", re.compile(_B + r"nfp_[A-Za-z0-9]{30,}")),
    ("firecrawl-key", re.compile(_B + r"fc-[0-9a-f]{32}" + _E)),
)

# A PEM header alone is not a key (tests assert that a header-only string is REJECTED). It is a
# finding when a base64 body of at least one full 64-column line follows, raw or flattened to a
# literal \n — so it is matched against the whole text, not line by line.
PEM_RE = re.compile(r"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----(?:\s|\\n)+[A-Za-z0-9+/=]{60,}")

# name = "value" / name: 'value' / NAME=value — the name must END in a key-like word.
ASSIGNED_RE = re.compile(
    r"(?i)(?:api[_\-]?key|secret(?:[_\-]?key)?|access[_\-]?token|auth[_\-]?token|bearer|"
    r"password|passwd|client[_\-]?secret|private[_\-]?key)[\"']?\s*[:=]\s*[\"']?"
    r"([A-Za-z0-9_\-+/=.]{24,})[\"']?"
)
PLACEHOLDER_RE = re.compile(
    r"(?i)(?:x{4,}|\*{3,}|example|placeholder|your[_\-]|changeme|redacted|dummy|synthetic|fake|sample|<|\$\{|process\.env|"
    r"os\.environ|getenv|secrets\.|env\.)"
)
HEX_ONLY_RE = re.compile(r"^[0-9a-fA-F]+$")

EXEMPT_SEGMENT = "netlify/functions/"
MAX_TEXT_BYTES = 8 * 1024 * 1024
LFS_HEADER = b"version https://git-lfs"


class GitError(RuntimeError):
    pass


def exempt(rel: str) -> bool:
    rel = rel.replace("\\", "/")
    return rel.startswith(EXEMPT_SEGMENT) or ("/" + EXEMPT_SEGMENT) in rel


def redact(token: str) -> str:
    return f"{token[:4]}…({len(token)} chars)"


def assigned_value_is_secret(value: str) -> bool:
    if PLACEHOLDER_RE.search(value) or HEX_ONLY_RE.match(value):
        return False
    if not (re.search(r"[A-Za-z]", value) and re.search(r"[0-9]", value)):
        return False
    # A dotted path or a URL fragment is a reference, not a key.
    if value.count(".") >= 2 or value.count("/") >= 2:
        return False
    return True


def find_in_line(line: str) -> list[tuple[str, str]]:
    found: list[tuple[str, str]] = []
    for name, rx in RULES:
        for m in rx.finditer(line):
            found.append((name, m.group(0)))
    if not found:
        for m in ASSIGNED_RE.finditer(line):
            if assigned_value_is_secret(m.group(1)):
                found.append(("assigned-secret", m.group(1)))
    return found


def scan_text(rel: str, data: bytes) -> list[str]:
    if exempt(rel) or data.startswith(LFS_HEADER) or len(data) > MAX_TEXT_BYTES or b"\0" in data[:8192]:
        return []
    return scan_string(rel, data.decode("utf-8", errors="replace"))


def scan_string(rel: str, text: str, line_numbers: bool = True) -> list[str]:
    out = []
    for n, line in enumerate(text.splitlines(), 1):
        for rule, tok in find_in_line(line):
            out.append(f"{rel}:{n if line_numbers else '+'}: {rule} {redact(tok)}")
    for m in PEM_RE.finditer(text):
        n = text.count("\n", 0, m.start()) + 1
        out.append(f"{rel}:{n if line_numbers else '+'}: private-key {redact(m.group(0))}")
    return out


def git(root: Path, *args: str) -> bytes:
    proc = subprocess.run(["git", *args], cwd=root, capture_output=True, timeout=300)
    if proc.returncode != 0:
        raise GitError(f"git {' '.join(args[:3])} failed: {proc.stderr.decode(errors='replace').strip()[:200]}")
    return proc.stdout


def scan_tree(root: Path) -> tuple[int, list[str]]:
    paths = [p for p in git(root, "ls-files", "-z").decode("utf-8", "replace").split("\0") if p]
    findings: list[str] = []
    examined = 0
    for rel in paths:
        fp = root / rel
        if not fp.is_file() or fp.is_symlink():
            continue
        examined += 1
        try:
            if fp.stat().st_size > MAX_TEXT_BYTES:
                continue
            findings += scan_text(rel, fp.read_bytes())
        except OSError:
            continue
    return examined, findings


EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
HUNK_RE = re.compile(r"^@@+ (?:-\S+ )+\+(\d+)(?:,(\d+))? @@")


def scan_range(root: Path, base: str) -> tuple[int, list[str]]:
    """Every line a commit in merge-base(base)..HEAD added, merge commits included.

    Each commit is diffed against its FIRST parent (the empty tree for a root commit). For an
    ordinary commit that is its own change; for a merge it is everything the merge brought onto
    the branch, including a line written while resolving it, which `--no-merges` would skip.
    """
    mb = git(root, "merge-base", base, "HEAD").decode().strip()
    commits = git(root, "rev-list", f"{mb}..HEAD").decode().split()
    findings: list[str] = []
    for sha in commits:
        parents = git(root, "rev-list", "--parents", "-n", "1", sha).decode().split()[1:]
        parent = parents[0] if parents else EMPTY_TREE
        # File names come from -z output, never from the patch's "+++ b/…" header: git quotes a
        # header path holding non-ASCII bytes, quotes or control characters ("b/cl\\303\\251.txt"),
        # and a parser that misreads it skips the file's added lines without a word.
        raw = git(root, "diff-tree", "-r", "-z", "--no-renames", "--diff-filter=d", "--name-only",
                  parent, sha)
        for rel in [n for n in raw.decode("utf-8", "surrogateescape").split("\0") if n]:
            if exempt(rel):
                continue
            shown = rel.encode("utf-8", "surrogateescape").decode("utf-8", "replace")
            patch = git(root, "diff", "--no-color", "--no-ext-diff", "-U0", "--no-renames", "--text",
                        parent, sha, "--", f":(literal){rel}").decode("utf-8", "replace")
            added_text, added_lines, lineno = [], set(), None
            for line in patch.splitlines():
                m = HUNK_RE.match(line)
                if m:
                    lineno = int(m.group(1))
                elif lineno is not None and line.startswith("+"):
                    added_text.append(line[1:])
                    added_lines.add(lineno)
                    lineno += 1
            if not added_lines:
                continue
            for rule, tok in [hit for l in added_text for hit in find_in_line(l)]:
                findings.append(f"{sha[:10]} {shown}:+: {rule} {redact(tok)}")
            # A PEM key spans lines, and the header it needs may be context the commit did not
            # touch: match it in the whole post-commit file, and report it when the match covers
            # a line this commit added.
            blob = git(root, "cat-file", "blob", f"{sha}:{rel}")
            if blob.startswith(LFS_HEADER) or len(blob) > MAX_TEXT_BYTES or b"\0" in blob[:8192]:
                continue
            text = blob.decode("utf-8", "replace")
            for m in PEM_RE.finditer(text):
                first = text.count("\n", 0, m.start()) + 1
                last = text.count("\n", 0, m.end()) + 1
                if any(first <= n <= last for n in added_lines):
                    findings.append(f"{sha[:10]} {shown}:{first}: private-key {redact(m.group(0))}")
    return len(commits), findings


# ─── self-test ──────────────────────────────────────────────────────────────────────────────
# Every key below is MADE UP for this test. None was ever issued by any provider. Each is
# assembled from pieces so that this file passes its own scan.
FAKE_ANTHROPIC = "sk-" + "ant-" + "api03-" + "FAKEkeyForSelfTest0000NotReal0000000000"
FAKE_AWS = "AK" + "IA" + "FAKE0SELF0TEST00"
FAKE_PEM = "-----BEGIN " + "RSA PRIVATE KEY-----\n" + "FAKEselfTEST0" * 6
FAKE_ASSIGNED = "API" + "_KEY=" + "\"q7Rz2Lm9Vt4Kx8Wp3Nb6Hd1Fs5Gj0Yc\""


def self_test():
    # The fixtures below are throwaway repositories: an inherited GIT_DIR (from a hook) would
    # point their git calls at the real one. tests/git-env-isolation.test.mjs pins this line.
    sys.path.insert(0, str(ROOT / "bin"))
    from _git_env import scrub_inherited_git_env
    scrub_inherited_git_env()
    failures: list[str] = []

    def expect(label, got, want):
        if got != want:
            failures.append(f"{label}: exit {got}, wanted {want}")

    def g(root, *args):
        subprocess.run(["git", *args], cwd=root, check=True, capture_output=True,
                       env={**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t",
                            "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t"})

    def repo(tmp: str, files: dict[str, str]) -> Path:
        root = Path(tempfile.mkdtemp(dir=tmp))
        g(root, "init", "-q", "-b", "main")
        (root / "README.md").write_text("seed\n")
        g(root, "add", "-A"); g(root, "commit", "-qm", "seed")
        for rel, body in files.items():
            (root / rel).parent.mkdir(parents=True, exist_ok=True)
            (root / rel).write_text(body)
        g(root, "add", "-A"); g(root, "commit", "-q", "--allow-empty", "-m", "files")
        return root

    def tree_exit(root: Path) -> int:
        _, f = scan_tree(root)
        return 1 if f else 0

    with tempfile.TemporaryDirectory(prefix="check-secrets-") as tmp:
        expect("KM-1 anthropic key in a test", tree_exit(repo(tmp, {
            "tests/x.test.mjs": f"const key = '{FAKE_ANTHROPIC}';\n"})), 1)
        expect("KM-2 aws key id in json", tree_exit(repo(tmp, {
            "cfg/a.json": f'{{"id": "{FAKE_AWS}"}}\n'})), 1)
        expect("KM-3 pem header", tree_exit(repo(tmp, {"notes/k.txt": FAKE_PEM + "\n"})), 1)
        expect("KM-4 assigned secret", tree_exit(repo(tmp, {"tools/.env.local": FAKE_ASSIGNED + "\n"})), 1)

        # KM-5: added then removed — the tree is clean, the range is not.
        root = repo(tmp, {})
        g(root, "branch", "base")
        (root / "leak.md").write_text(f"key {FAKE_ANTHROPIC}\n")
        g(root, "add", "-A"); g(root, "commit", "-qm", "add")
        (root / "leak.md").unlink()
        g(root, "add", "-A"); g(root, "commit", "-qm", "remove")
        expect("KM-5 tree after removal", tree_exit(root), 0)
        _, f = scan_range(root, "base")
        expect("KM-5 range catches it", 1 if f else 0, 1)

        # KM-7: a key written while resolving a merge, then removed (rev-list --no-merges missed it).
        root = repo(tmp, {"a.md": "one\n"})
        g(root, "branch", "base")
        g(root, "checkout", "-q", "-b", "side")
        (root / "b.md").write_text("side\n"); g(root, "add", "-A"); g(root, "commit", "-qm", "side")
        g(root, "checkout", "-q", "main")
        (root / "c.md").write_text("main\n"); g(root, "add", "-A"); g(root, "commit", "-qm", "main")
        g(root, "merge", "-q", "--no-ff", "--no-commit", "side")
        (root / "a.md").write_text(f"one {FAKE_ANTHROPIC}\n"); g(root, "add", "-A")
        g(root, "commit", "-qm", "merge")
        (root / "a.md").write_text("one\n"); g(root, "add", "-A"); g(root, "commit", "-qm", "remove")
        expect("KM-7 tree after removal", tree_exit(root), 0)
        _, f = scan_range(root, "base")
        expect("KM-7 range catches a merge-introduced key", 1 if f else 0, 1)

        # KM-8: a PEM body added under a header that was already there, then removed.
        header = FAKE_PEM.split("\n")[0]
        root = repo(tmp, {"k.txt": header + "\n"})
        g(root, "branch", "base")
        (root / "k.txt").write_text(FAKE_PEM + "\n"); g(root, "add", "-A"); g(root, "commit", "-qm", "body")
        (root / "k.txt").write_text(header + "\n"); g(root, "add", "-A"); g(root, "commit", "-qm", "remove")
        expect("KM-8 tree after removal", tree_exit(root), 0)
        _, f = scan_range(root, "base")
        expect("KM-8 range catches a PEM body added under an old header", 1 if f else 0, 1)

        # KM-6: the same, in files whose names git quotes in a patch header (non-ASCII, a quote).
        for odd in ("cl\u00e9.txt", 'we"ird name.md'):
            root = repo(tmp, {})
            g(root, "branch", "base")
            (root / odd).write_text(f"key {FAKE_ANTHROPIC}\n")
            g(root, "add", "-A"); g(root, "commit", "-qm", "add")
            (root / odd).unlink()
            g(root, "add", "-A"); g(root, "commit", "-qm", "remove")
            _, f = scan_range(root, "base")
            expect(f"KM-6 range catches a key in {odd!r}", 1 if f else 0, 1)

        # Look-alikes that must pass.
        expect("exempt: server functions folder", tree_exit(repo(tmp, {
            "sp-proxy/netlify/functions/chat.mjs": f"const k = '{FAKE_ANTHROPIC}';\n",
            "metrics/netlify/functions/lib/k.mjs": FAKE_ASSIGNED + "\n"})), 0)
        expect("look-alikes", tree_exit(repo(tmp, {
            "a.mjs": "const k = process.env.ANTHROPIC_API_KEY;\nconst t = process.env.GITHUB_TOKEN;\n",
            "b.md": "fda-removes-risk-evaluation-and-mitigation-strategy-rems-program-antipsychotic\n"
                    "API_KEY=your_api_key_here_xxxxxxxxxxxxxxxx\n"
                    "secret: \"${{ secrets.TUTOR_REDTEAM_ANTHROPIC_KEY }}\"\n"
                    "token = \"3f2a9c0e1b7d4f6a8c2e0b9d7f5a3c1e9b7d5f3a\"\n",
            "c.yml": "password: ${{ secrets.PW }}\n",
            "d.mjs": "const bad = '-----BEGIN " + "PRIVATE KEY-----\\nAAAA\\n-----END PRIVATE KEY-----';\n"
                     "const s = {SIGNING_SECRET:'synthetic-signing-key-00000000000000000'};\n"})), 0)
        # Redaction: a finding must not carry the matched text.
        root = repo(tmp, {"t.md": FAKE_ANTHROPIC + "\n"})
        _, f = scan_tree(root)
        if not f or any(FAKE_ANTHROPIC in line for line in f):
            failures.append("redaction: finding missing or echoes the key")

    if failures:
        print("check_secrets self-test FAILED:\n  " + "\n  ".join(failures))
        return 1
    print("check_secrets self-test: 8 known-miss fixtures caught, look-alikes and exempt folder pass")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    ap.add_argument("--range", metavar="BASE", help="scan lines added by every commit since merge-base(BASE, HEAD)")
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args()
    if a.self_test:
        return self_test()
    try:
        if a.range:
            examined, findings = scan_range(ROOT, a.range)
            what = f"{examined} commit(s) since {a.range}"
            if examined == 0:
                print(f"check_secrets: no commits since {a.range}; nothing to scan")
                return 0
        else:
            examined, findings = scan_tree(ROOT)
            what = f"{examined} tracked file(s)"
            if examined == 0:
                print("check_secrets: examined nothing — could not check")
                return 2
    except (GitError, OSError, subprocess.TimeoutExpired) as exc:
        print(f"check_secrets: could not check: {exc}")
        return 2
    if findings:
        print(f"check_secrets: {len(findings)} secret-shaped string(s) outside netlify/functions/ in {what}:")
        for line in findings:
            print("  " + line)
        print("Move the key to an environment variable read by a server function, and ROTATE it: "
              "a pushed key is public even after it is deleted.")
        return 1
    print(f"check_secrets: clean — {what}, netlify/functions/ exempt")
    return 0


if __name__ == "__main__":
    sys.exit(main())
