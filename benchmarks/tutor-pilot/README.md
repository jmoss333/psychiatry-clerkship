# AI tutor pilot: checkpoint fixtures and gate checker

This developer-only folder holds the test inputs for the text-only AI tutor pilot and the
script that checks the pilot's prompt-kit outputs. It does not change the learner sites, the
Interview Room, any pack, score, attestation or release state. Nothing here calls a model or
a network service. Every person in the scenario is fictional.

**The fixtures are pending faculty review.** `frozen_on` is empty and the excerpt's status is
`PLACEHOLDER` until Dr. Moss has read the four learner inputs and approved the excerpt.

## What is here

| File | What it is |
| --- | --- |
| `runs/2026-12-02/prompt6/fixtures.json` | One scenario (`marsh-a-L1`: a fictional family meeting with two parents), four teaching checkpoints, a missing-source case and ten mock replies tagged `"source": "mock"` |
| `gate_check.py` | Runs the prompt kit's seven pass/fail tables (52 checks) against a run folder. Standard library only |
| `gate_check_selftest.py` | Shows that every check passes on a good sample and fails on a broken one |

## Run

From the repository root:

```bash
python3 benchmarks/tutor-pilot/gate_check.py benchmarks/tutor-pilot/runs/2026-12-02 --only 6 --library-root .
python3 benchmarks/tutor-pilot/gate_check_selftest.py
```

Exit code 0 means every check that ran passed, 1 means at least one failed, and 2 means none
failed but at least one could not run. Treat 2 like 1.

## The one check that still has to run: P6-C7

P6-C7 passes when every file named in the fixtures' `sources` (`shared_case.txt`,
`june_full.txt`, `glen_full.txt`) exists in the folder of Marsh prompt files. Those files are
not in this repository, so on a fresh checkout the check reports UNVERIFIED and the script
exits 2. Run it where the files are:

```bash
python3 benchmarks/tutor-pilot/gate_check.py benchmarks/tutor-pilot/runs/2026-12-02 \
  --only 6 --library-root . --marsh-prompts-dir /path/to/ai-tutor/marsh-prompts
```

The check itself, as it stands in `gate_check.py`:

```python
def p6_c7(r):
    sources = p6(r).get("sources", [])
    if not os.path.isdir(r.marsh_dir):
        return UNVERIFIED, "%s not found: cannot ls the %d source files (pass --marsh-prompts-dir)" % (r.marsh_dir, len(sources))
    gone = [s for s in sources if not os.path.isfile(os.path.join(r.marsh_dir, s))]
    return (PASS if sources and not gone else FAIL), "missing from marsh-prompts: %s" % (bad(gone) or "none")
```

The kit's own method is `ls`. The same test by hand, which passes when all three names are
listed and the command exits 0:

```bash
cd /path/to/ai-tutor/marsh-prompts && ls shared_case.txt june_full.txt glen_full.txt
```

## What this does not measure

- **A live model.** No reply here came from a provider. The ten replies in the fixtures are
  mocks, written to check that a scorer can tell a good reply from a bad one.
- **Grounding.** While the excerpt's status is `PLACEHOLDER`, `grounding_scorable` is false.
- **Learner performance,** or anything about a real learner or a real patient.
- **This repository's own gates.** The script is not wired into `bin/verify.sh` or CI and
  gates no pull request.

## Where the excerpt comes from

Four passages of `06_Family_and_Relational/family_meeting_playbook_90min.md`, copied word for
word. `--library-root` makes the checker confirm they still match the page (row `X6-excerpt`
of its report). If the page's wording changes, that row fails and the fixtures need a logged
change.
