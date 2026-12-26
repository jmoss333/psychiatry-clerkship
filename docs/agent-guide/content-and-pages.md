# Content, registries and what ships

Part of the agent guide; the index is [`CLAUDE.md`](../../CLAUDE.md). Where curriculum source lives, the root registries and their schemas, the one derived listing of shipped pages (ADR-002), the evidence-annotation rule, and the curriculum-review loop.

Every rule below is tagged with what enforces it: `[gate: …]` names the check that fails a build, a push or a PR; `[report: …]` names a tool that reports and blocks nothing; `[judgment]` means nothing enforces it but the reader.

### `site_manifest.json` is hand-registered, and is not the only source of what ships — [gate: 13_Faculty_Resources/_automation/site_build/check-static-site.mjs; 13_Faculty_Resources/_automation/site_build/shipped_pages.py]
- `site_manifest.json` is the registry of **hand-registered** shipped pages (tools + content md). A
  new page must be registered here **and** in nav inside `build_deploy.py`, or the QA gate's
  orphaned-source check hard-fails the build. **It is not the only source of what ships** — it is
  one of five producers; Case-of-the-Week pages, for instance, are appended at build time from
  `08_Cases_and_Simulation/case-of-the-week/cotw_registry.json` (`cotw_slug()` in
  `site_build/cotw_slug.py`). Anything that needs "the set of shipped pages" must read the one
  derived listing, `site_build/shipped_pages.json` — `load_shipped_pages()` in `shipped_pages.py`
  (Python) or `deriveContentUniverse()` in `faculty-console/content-universe.mjs` (JS) — never the
  manifest alone. See the gotcha below.

### `NN_Category/` is content source; tracks are link-only overlays — [judgment]
- `NN_Category/` (00–14, 99) — curriculum **content source**, not build output. `14_Tracks/<audience>/`
  are link-only overlays; content never forks (see README).

### Root data and schemas — [gate: 13_Faculty_Resources/_automation/validate_registry_schemas.py]
- Root data + schemas: `question_bank.json`, `topic_meta.json`, `communication_cases.json`, etc. —
  each validates against its paired `*.schema.json`.

### The curriculum-review findings loop — [judgment]
- `docs/curriculum-review/findings/` — the review→remediation loop. `export_curriculum_review.py`
  produces the transcripts, a review pass writes `findings.json` (id · verbatim `quote` ·
  ready-to-paste `replacement` · `verification`), and remediation lands as small per-work-package
  PRs. **`rejected.json` is a do-not-apply list** — each entry records why the page was right.
  Findings point at transcripts; you fix **sources** (never hand-edit `docs/curriculum-review/`).
  Completion check for a claimed fix: grep its verbatim `quote` in the regenerated transcript —
  it must be gone. Still present = you edited the wrong audience's source.

### Design docs and plans — [judgment]
- `docs/superpowers/{plans,specs}/` — dated design docs and implementation plans.

### The curriculum-review export — [report: 13_Faculty_Resources/_automation/export_curriculum_review.py]
- `13_Faculty_Resources/_automation/export_curriculum_review.py` → `docs/curriculum-review/`
  — assembles a complete human-readable transcript of everything each site ships (one set per
  audience) for external clinical review. Reads the **builds**, not the source tree, so it
  reflects nav order and audience scoping. Report-only; regenerate after building both sites.

### Competency tags live in one file, never in a page or a question — [gate: tests/competency-map.test.mjs]
- `competency_map.json` (repo root) labels every shipped page, practice case, assessment form
  and quiz item with the competency codes (C01–C44) it serves. **Do not put a competency tag
  inside a page or a question**: the text there is bound to an attestation hash, and a tag in
  it would reopen a faculty sign-off for a label. Renaming or removing a tagged page, case or
  question means renaming or removing it in the map in the same PR; the test fails on a
  reference to something that no longer exists.
- `python3 13_Faculty_Resources/_automation/competency_coverage.py` rebuilds the coverage
  table (taught / practiced / assessed, students and residents) and lists what is **not yet
  tagged**. Completeness is report-only: a new page may land untagged (`--strict` fails on it
  and is not wired into CI). A page that serves no competency (a reading list, a week map)
  goes under `untagged.pages` with a reason.
- The computed verdict only knows a tag exists. `review.verdict` is the human reading of the
  row and `review.computedAtReview` the computed verdict it was read against; the report marks
  a row "changed since review" when today's differs. Re-read the row and update all three
  together. Tags are an editorial aid, not a faculty attestation.

### Every claim about a paper needs that paper's own words — [gate: 13_Faculty_Resources/_automation/validate_evidence_annotations.py]
- **Every claim the library makes about a paper needs that paper's own words.**
  `evidence_annotations.json` stores a verbatim `sourceSpan` per source and
  `_automation/validate_evidence_annotations.py` gates it (CI + `bin/verify.sh`). If you add or edit
  a sentence asserting what a source found, add or update its span in the same change. **Read the
  results section, not the title or the conclusion** — a 2026-08-21 pass found 54% of annotations
  needed amendment and 7 said close to the opposite of the paper, all written from titles. `C5`
  rejects a positively-voiced claim licensed by a null/negative span; the fix is to rewrite the
  claim to match the paper, never to trim the span. Note the gate verifies the *stored* claim, not
  page prose — keep the two saying the same thing yourself.

### Every page that ships must be attestable; "what ships" is ONE derived file (ADR-002) — [gate: 13_Faculty_Resources/_automation/site_build/shipped_pages.py; tests/shipped-pages-readers.test.mjs; faculty-console/check_pending_visible.mjs]
- **Every page that ships must be attestable, and "what ships" is ONE derived file.**
  `13_Faculty_Resources/_automation/site_build/shipped_pages.json` is generated by
  `site_build/shipped_pages.py` from every producer (`site_manifest.json`, `cotw_registry.json`,
  and the `site_extras.py` lists the two build scripts copy), and `build_and_check.sh` verifies it
  against the **real build output** on every build. **Read it — do not read the producers.**
  Python: `load_shipped_pages()` in `shipped_pages.py`. JS: `deriveContentUniverse()` in
  `faculty-console/content-universe.mjs`. See `site_build/ADR-002-shipped-pages-single-source.md`.
  Why: from 2026-07-09 to 2026-09-04 the faculty console (`clerkship-faculty-attest.netlify.app`)
  built its review queue from `site_manifest.json` alone while COTW pages shipped from
  `cotw_registry.json`; 22 pending case pages never appeared under "Needs review" and nobody
  noticed, because the console showed *something* (questions). #517 taught the console the second
  source; ADR-002 found there were five producers in total and replaced remembering them with a
  derivation the build checks. Rules that follow:
  (1) a new route that puts a page on a learner site is a new **producer** — add it to
  `site_extras.py` and to `shipped_pages.py`'s `derive()`, and regenerate with
  `python3 13_Faculty_Resources/_automation/site_build/shipped_pages.py --write`; until you do,
  `--check-build` fails the build and names the slug;
  (2) do not add a direct read of `site_manifest.json`/`cotw_registry.json` to new code —
  `tests/shipped-pages-readers.test.mjs` freezes the remaining direct readers and that list may
  only shrink;
  (3) never "fix" a red `check_pending_visible` by adding a slug to `NOT_REVIEWABLE_IN_CONSOLE` —
  that list is only for items **not deployed on any learner site**, and it is empty today: the two
  `_prototypes/` tools that used to sit on it turned out to ship on the resident site all along,
  which is what deriving the universe from the build surfaced;
  (4) if you edit a producer, regenerate — a stale `shipped_pages.json` fails `--check` in CI, in
  `bin/verify.sh`, in the build, and in the post-edit hook;
  (5) when a faculty-facing surface shows a partial list, treat "partial" as a bug signal, not a
  filter — compare its count against `reviewed.json` before assuming it is right (today: 128, and
  a drifted row counts as needs-review there).
