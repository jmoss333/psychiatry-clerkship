# Marsh family prompt files (fictional, text only)

Source files for the AI tutor pilot's first scenario, `marsh-a-L1` in
`../runs/2026-12-02/prompt6/fixtures.json`. Every person here is invented. Nothing here
ships to a learner site or calls a model.

| File | What it is |
| --- | --- |
| `shared_case.txt` | The case every character knows: Theo Marsh's admission, who is in the family, what Theo agreed may be shared |
| `june_full.txt` | The mother's character prompt, with the shared case and the name line in front |
| `glen_full.txt` | The father's character prompt, assembled the same way |
| `director_full.txt` | The director prompt. It holds no relative's private information |

The `_full` files start with a `[[CONFIG: ...]]` line that the server is meant to strip after
filling each `{{...}}` name. They are copied byte for byte from the Claude Duet project
folder `ai-tutor/marsh-prompts/` as of Dec 1, 2026, when Josh signed off case A for text tests.
The sister's and grandmother's prompts are left out: the pilot uses June and Glen only.

This folder is where `gate_check.py` looks by default (`RUN_DIR/../../marsh-prompts`), so
once PR #1357 is in, P6-C7 runs without `--marsh-prompts-dir`.
