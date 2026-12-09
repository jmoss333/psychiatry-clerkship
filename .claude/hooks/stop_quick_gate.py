#!/usr/bin/env python3
"""Stop hook: do not leave the tree red.

When the agent is about to stop with uncommitted, non-media changes, run the cheap local
checks that CI would run first and that a red state would otherwise hide:

  * CLAUDE.md / AGENTS.md byte parity (if either changed)
  * the validator for every changed root registry (clerkship_guards.REGISTRY_VALIDATORS)
  * node --test tests/*.test.mjs when anything the node suite covers changed — a red node test
    silently aborts build_and_check.sh and leaves _build/ serving stale output

Failures block the stop once (stop_hook_active guards the loop) with the failing output as
the reason, so the agent fixes or explains them before ending. A clean tree, or a tree with
only media phantoms, passes silently. Set CLERKSHIP_STOP_GATE=off to disable.

A red node suite is reported with the TAP block of each failing test (its error and the
stderr it carried) and the path of the whole run's output, saved under $TMPDIR. On
2026-11-29 only the `not ok` lines survived, so a launcher flake that named its own cause in
stderr could not be diagnosed afterwards.

Every check shares one deadline that ends before Claude Code's own Stop timeout, because a
hook cancelled at that timeout counts as "no decision" and the stop goes ahead unchecked. A
suite still running at the deadline is killed with its whole process group and reported as
unfinished, which is not the same as red.
"""

from __future__ import annotations

import hashlib
import json
import os
import signal
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

try:
    import clerkship_guards as G
except Exception:  # pragma: no cover
    sys.exit(0)

NODE_SCOPE_PREFIXES = (
    "tests/", "tools/", "_prototypes/", "faculty-console/", "sp-proxy/",
    G.TOOLING_PREFIX + "site_build/", ".github/workflows/", ".claude/", "bin/",
)
NODE_SCOPE_SUFFIXES = (".mjs", ".js", ".html", ".json", ".css", ".yml", ".md")

# The Stop hook's `timeout` in .claude/settings.json (pinned equal by tests/hooks.test.mjs).
SETTINGS_STOP_TIMEOUT_S = 600
# Time kept back to kill a late suite, save its log and print the decision.
HOOK_MARGIN_S = 30
DEFAULT_BUDGET_S = SETTINGS_STOP_TIMEOUT_S - HOOK_MARGIN_S
# A loaded full suite took 252 s on 2026-11-29, past the old fixed 240 s.

TIMED_OUT = 124
FAILURE_BLOCKS = 4
FAILURE_BLOCK_LINES = 40


def budget_seconds() -> int:
    """The whole gate's budget. The override exists for tests; production takes the default."""
    raw = os.environ.get("CLERKSHIP_STOP_GATE_BUDGET_S", "")
    try:
        value = int(raw)
    except ValueError:
        return DEFAULT_BUDGET_S
    return value if 0 < value <= DEFAULT_BUDGET_S else DEFAULT_BUDGET_S


def run(cmd: list[str], root: Path, timeout: float) -> tuple[int, str]:
    """Run cmd in its own process group; on timeout kill the group and keep what it printed."""
    if timeout <= 0:
        return TIMED_OUT, ""
    try:
        proc = subprocess.Popen(
            cmd, cwd=root, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            start_new_session=True,
        )
    except OSError as exc:
        return 127, str(exc)
    try:
        out, err = proc.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        # node --test runs each file in a child of its own; killing only the parent would leave
        # them running. EPERM is Darwin's answer for a group of unreaped zombies: already done.
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass
        try:
            out, err = proc.communicate(timeout=10)
        except subprocess.TimeoutExpired as exc:
            # A descendant outside the group still holds the pipe; keep what was read.
            out, err = _as_text(exc.stdout), _as_text(exc.stderr)
        return TIMED_OUT, (out or "") + (err or "")
    return proc.returncode, (out or "") + (err or "")


def _as_text(value: bytes | str | None) -> str:
    """TimeoutExpired carries partial output as bytes even with text=True."""
    if isinstance(value, bytes):
        return value.decode("utf-8", "replace")
    return value or ""


def save_log(root: Path, text: str) -> str | None:
    """Keep the whole run where the reason can point at it: one file per checkout, overwritten.

    gettempdir() is per-user on macOS but can be a shared /tmp elsewhere (devcontainer, CI),
    so the directory must be ours and private, and the scratch file is created exclusively —
    never a name another user could have planted a symlink at.
    """
    key = hashlib.sha1(str(root).encode("utf-8")).hexdigest()[:10]
    directory = Path(tempfile.gettempdir()) / "clerkship-stop-gate"
    path = directory / ("%s-%s-node-suite.log" % (root.name, key))
    scratch = None
    try:
        try:
            directory.mkdir(mode=0o700)
        except FileExistsError:
            pass
        info = os.lstat(directory)
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            return None
        fd, scratch = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=directory)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.replace(scratch, path)
    except OSError:
        if scratch:
            try:
                os.unlink(scratch)
            except OSError:
                pass
        return None
    return str(path)


def failure_blocks(out: str) -> list[str]:
    """The TAP block (`not ok` through `...`) of each failing test, parents of failed subtests skipped."""
    lines = out.splitlines()
    blocks: list[str] = []
    for index, line in enumerate(lines):
        stripped = line.lstrip(" ")
        if not stripped.startswith("not ok"):
            continue
        end = line[: len(line) - len(stripped)] + "  ..."
        block = [line]
        for follow in lines[index + 1:]:
            block.append(follow)
            if follow == end:
                break
        if any("failureType: 'subtestsFailed'" in row for row in block):
            continue
        if len(block) > FAILURE_BLOCK_LINES:
            block = block[:FAILURE_BLOCK_LINES] + ["  [... cut; the saved log has the rest]"]
        blocks.append("\n".join(block))
        if len(blocks) == FAILURE_BLOCKS:
            break
    return blocks


def changed_files(root: Path) -> list[str]:
    code, out = run(["git", "status", "--porcelain"], root, 20)
    if code != 0:
        return []
    files = []
    for line in out.splitlines():
        if len(line) < 4:
            continue
        path = line[3:].split(" -> ")[-1].strip()
        if Path(path).suffix.lower() in G.MEDIA_EXTS:
            continue
        files.append(path)
    return files


def main() -> int:
    if os.environ.get("CLERKSHIP_STOP_GATE", "").lower() == "off":
        return 0
    try:
        event = json.load(sys.stdin)
    except ValueError:
        return 0
    if event.get("stop_hook_active"):
        return 0
    deadline = time.monotonic() + budget_seconds()

    def remaining(cap: float) -> float:
        return min(cap, deadline - time.monotonic())

    root = G.repo_root(event)
    changed = changed_files(root)
    if not changed:
        return 0

    failures: list[str] = []

    if "CLAUDE.md" in changed or "AGENTS.md" in changed:
        try:
            same = (root / "CLAUDE.md").read_bytes() == (root / "AGENTS.md").read_bytes()
        except OSError:
            same = True
        if not same:
            failures.append("CLAUDE.md and AGENTS.md differ. Run: cp CLAUDE.md AGENTS.md")

    seen = set()
    for rel in changed:
        for validator in G.REGISTRY_VALIDATORS.get(rel, []):
            if validator in seen or not (root / validator).exists():
                continue
            seen.add(validator)
            code, out = run([sys.executable, str(root / validator)], root, remaining(150))
            if code == TIMED_OUT:
                failures.append("%s did not finish within the stop gate's budget; it was not run to "
                                "completion, so this is not a validator failure. Re-run it." % validator)
            elif code != 0:
                failures.append("%s failed (exit %d):\n%s" % (validator, code, "\n".join(out.splitlines()[-15:])))

    node_scope = any(
        rel.startswith(NODE_SCOPE_PREFIXES) or (("/" not in rel) and rel.endswith(NODE_SCOPE_SUFFIXES))
        for rel in changed
    )
    if node_scope and (root / "tests").is_dir():
        # TAP pinned: node 25 prints the spec reporter even into a pipe, which has no `not ok`.
        suite = sorted(str(p) for p in (root / "tests").glob("*.test.mjs"))
        budget = remaining(DEFAULT_BUDGET_S)
        code, out = run(["node", "--test", "--test-reporter=tap"] + suite, root, budget)
        if code == TIMED_OUT:
            log = save_log(root, out)
            failures.append(
                "node --test tests/*.test.mjs did not finish within %ds (the stop gate's budget), so "
                "it was killed. This is not a test failure: a loaded machine does this. Partial "
                "output: %s. Re-run `node --test tests/*.test.mjs` and read its `not ok` lines "
                "before stopping." % (max(0, int(budget)), log or "(could not be saved)")
            )
        elif code != 0:
            log = save_log(root, out)
            not_ok = [line for line in out.splitlines() if line.startswith("not ok")]
            summary = [line for line in out.splitlines() if line.startswith(("# pass", "# fail"))]
            blocks = failure_blocks(out)
            failures.append(
                "node --test tests/*.test.mjs is red (%s). Failing: %s.\n\n%s\n\nFull output: %s\n\n"
                "A red node test silently aborts build_and_check.sh, so fix it before stopping — or "
                "say why it cannot be fixed here (e.g. a missing Python dep in the sandbox)."
                % (", ".join(summary) or "exit %d" % code, "; ".join(not_ok[:6]) or "see output",
                   "\n\n".join(blocks) or "\n".join(out.splitlines()[-15:]),
                   log or "(could not be saved)")
            )

    if failures:
        print(json.dumps({
            "decision": "block",
            "reason": "Uncommitted changes leave the tree red:\n\n" + "\n\n".join(failures),
        }))
    return 0


if __name__ == "__main__":
    sys.exit(main())
