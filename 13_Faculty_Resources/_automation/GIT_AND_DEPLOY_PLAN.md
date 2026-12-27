# Git + Netlify-from-Git Plan — Psychiatry Clerkship Library

**Owner:** Joshua Moss, MD · **Created:** 2026-07-01 · **Updated:** 2026-09-27
**Goal:** put the library under version control and move both sites to *deploy-from-Git* so concurrent editing (multiple chats/sessions) can never again silently clobber the live sites.

> **Status (2026-07-07): build-on-push is LIVE and verified on both sites.** §1 cleanup ✅ · §2 pushed to `jmoss333/psychiatry-clerkship` (private) ✅ · §6 media migrated to Git LFS (100 `.m4a` + 7 `.mp4`) ✅ · resident source/deploy drift reconciled ✅ · Netlify LFS env vars set on both sites ✅ · both sites git-linked and production deploys ready ✅ · media verified live as real files, not pointer stubs ✅ · build-ignore hook added to skip doc-only rebuilds (§7) ✅ — *retired 2026-09-03, see §7*. **The manual `netlify deploy --dir` flow can be retired.** Ongoing watch-item: Git-LFS bandwidth (see §6).
>
> **Superseded in part (2026-09-25): the learner sites no longer deploy on push.** Both publish the `release` branch, which the release train moves to the newest fully green `main` commit three times a day — see §11. A merge to `main` deploys nothing learner-facing.

---

## 0. What's already done (2026-07-01)
- **Repo initialized** at `~/Psychiatry-Clerkship-Library` with a clean baseline commit `a7793cc` (361 files, ~12 MB). `git fsck` clean, working tree clean.
- **`.gitignore`** added — versions the curated *text* source (markdown, HTML, build scripts, JSON config) and excludes large binaries (audio/video/decks/PDFs under `**/_source/` + download folders) and generated build output. Ignored files still live on disk; use Git LFS later if you want them versioned.
- **Build scripts made session-portable** (`_automation/site_build/build_deploy.py`, `resident_section.py`): paths now derive from the script location and honor `OUT_DIR` / `MS3_DIR` env vars — exactly what CI needs.

## 0b. Completed 2026-07-02
- **Pushed to GitHub** — private repo `jmoss333/psychiatry-clerkship`, `main` in sync.
- **Media → Git LFS** — 100 `.m4a` (~344 MB) plus 7 `.mp4` files tracked and pushed; `git lfs fsck` OK. `.gitattributes` covers `*.mp3/*.m4a/*.wav/*.mp4`; deploy-critical media types are un-ignored in `.gitignore`.
- **Resident source/deploy drift reconciled** — 4 tools that were hand-copied into the deploy dir (`orientation-video`, `rp-agitation`, `rp-brief-psych`, `rp-canon-quiz`) are now built from git-tracked `_prototypes/` via `resident_section.py`, with faithful nav placement + search keywords. A fresh resident build is now **byte-identical** to the live site (was missing these 4 before).
- **Netlify LFS env vars set** on both sites: `GIT_LFS_ENABLED=true` and `GIT_LFS_FETCH_INCLUDE=*.m4a,*.mp4` for builds. *(Superseded 2026-09-02, then measured 2026-09-14: both were **removed** from both sites on 2026-09-14, and removing them changed nothing. Netlify's checkout materialises LFS objects whether or not they are set; a cache-reusing build downloads ~0 MB, and the real cost is ~455 MB per **fresh clone**, i.e. per "Clear cache and deploy". See `site_build/NETLIFY_LFS_RUNBOOK.md`.)*
- **`.netlify/` gitignored** (CLI local state must never be committed).

## 1. ⚠️ One-time cleanup — run in your NATIVE terminal (not Cowork)
The Cowork sandbox mounts your folder in a way that blocks git from deleting its own lock/temp files, so it left some behind. From macOS Terminal:
```bash
cd ~/Psychiatry-Clerkship-Library
rm -f .git/*.lock .git/objects/maintenance.lock
find .git/objects -name 'tmp_obj_*' -delete
git gc --prune=now          # packs objects, clears the ~445 stray temp blobs
git status                  # should be clean; commit a7793cc present
```
**Going forward, run all git operations natively (Terminal) or via Desktop Commander** — not from the Cowork sandbox — to avoid the lock-file issue.

## 2. Push to a PRIVATE GitHub remote
This is a clinical teaching resource. Before pushing:
- **Confirm no PHI** in tracked files (content is synthetic/de-identified by design; the PHI-risk binaries are already gitignored).
- Use a **private** repo.
```bash
gh repo create psychiatry-clerkship --private --source=. --remote=origin
git push -u origin main
```

## 3. Netlify: switch both sites from manual deploy → build-on-push
Today both sites deploy manually via `netlify deploy --dir=…` from whatever session runs it — that's the root of the concurrency collisions. Target: one Git repo → two Netlify sites, each auto-building on push.

**Key fact:** the resident site is *derived from* the MS3 build, so its build runs BOTH scripts. Both scripts now accept `OUT_DIR` (and resident accepts `MS3_DIR`), and `/_build/` is gitignored.

**Site A — MS3 (`une-ms3-psychiatry`)**
- Link the GitHub repo to the existing site (Netlify UI → Site config → Build & deploy → Link repository), or `netlify link`.
- Build command:
  ```
  OUT_DIR=_build/ms3 python3 13_Faculty_Resources/_automation/site_build/build_deploy.py
  ```
- Publish directory: `_build/ms3`
- Production branch: `release` (since 2026-09-25; §11)

**Site B — Resident (`mmc-psychiatry-residents-sanford`)**
- Link the SAME repo to this site.
- Build command:
  ```
  OUT_DIR=_build/ms3 python3 13_Faculty_Resources/_automation/site_build/build_deploy.py && MS3_DIR=_build/ms3 OUT_DIR=_build/res python3 13_Faculty_Resources/_automation/site_build/resident_section.py
  ```
- Publish directory: `_build/res`
- Production branch: `release` (since 2026-09-25; §11)

**Site IDs (confirmed 2026-07-02, team ReConnect Psychiatry):**
- MS3 `une-ms3-psychiatry` — `94717a39-679b-4c78-ae02-7b19e809592e`
- Resident `mmc-psychiatry-residents-sanford` — `af64d5d4-e0b5-4f03-9857-be40e3b48329`

**Both sites**
- ⚠️ **Media must reach the build as real bytes, not pointer stubs.** Target state (§6a, 2026-09-02): **no** LFS env vars on the site — `site_build/lfs_pull_cached.sh` runs inside the build command and pulls media from Netlify's persistent cache, spending GitHub LFS bandwidth only on objects the cache lacks. Legacy state (2026-07 → 2026-09): `GIT_LFS_ENABLED=true` plus `GIT_LFS_FETCH_INCLUDE=*.m4a,*.mp4` in each site's build environment, which makes Netlify fetch all ~433 MB at clone time on every production build and exhausted the monthly quota on 2026-08-30. Whichever state a site is in, the setting lives in the **Netlify UI env vars, NOT `netlify.toml`** — `netlify.toml` is read *after* the repo is cloned, too late to affect a clone-time fetch. This is why the committed `netlify.toml` carries no build settings at all (only the always-build rule, §7). Switch-over steps: `site_build/NETLIFY_LFS_RUNBOOK.md`.
- Build image includes Python 3 by default; if needed set env `PYTHON_VERSION=3.11`. Netlify installs `requirements.txt` (jsonschema, needed by the build-gate validators) automatically during dependency install.
- Confirm each site's **publish dir** and **build command** in its own settings (one repo can back multiple sites with different commands).
- Keep build command / publish dir in each site's **UI settings** (two sites need different commands from one repo). Any legacy LFS env var still present is UI-only too, and §6a is retiring it. The repo `netlify.toml` is deliberately minimal — it carries **only** `ignore = "/bin/false"` (always build, for the two learner sites; §7 explains why they must not be scoped and why the satellites now are), no build command or env, so it does not override either site's UI build settings.

After this, the workflow was: **edit source → commit → push → both sites rebuild and deploy automatically.** No more `netlify deploy` by hand, no more two-session clobbering. *Since 2026-09-25 the last step is the release train's, not the push's: merge to `main`, and the next train slot (or publish-now) publishes both sites — §11.*

## 4. Working agreement (prevents recurrence)
- **Source is truth; deploy folders are build artifacts.** Never hand-edit `clerkship-hub-deploy/` or `mmc-resident-deploy/` — change the source and rebuild.
- **One change → one commit → one push.** Concurrent sessions now surface as merge conflicts (visible + resolvable), not silent overwrites.
- **Attestation is git-tracked:** `reviewed.json` changes + clinical-content commits give you a provenance trail (who attested what, when).

## 5. Interim (until §3 is wired)
Keep deploying manually, but from **one** session at a time, and always **rebuild from source** first:
```bash
cd ~/Psychiatry-Clerkship-Library/13_Faculty_Resources/_automation/site_build
OUT_DIR=~/clerkship-hub-deploy python3 build_deploy.py
MS3_DIR=~/clerkship-hub-deploy OUT_DIR=~/mmc-resident-deploy python3 resident_section.py
netlify deploy --prod --dir=~/clerkship-hub-deploy      # MS3
netlify deploy --prod --dir=~/mmc-resident-deploy       # Resident
```
> ~~Note: the deployed sites currently carry ~10 pages beyond this build script's list…~~ **Resolved 2026-07-02:** a from-scratch build was diffed against both live deploys. MS3 had **no** real-content gap (the 4 "extra" files were `.netlify/plugins/node_modules` junk). Resident was missing **4 tools**, now reconciled into `resident_section.py` (see §0b). Fresh builds are now byte-identical to live. Re-run this diff after any parallel-session edits.

## 6. ✅ MEDIA — migrated to Git LFS (2026-07-02; hardened 2026-07-07)
**Done:** the **100 `.m4a` files (~344 MB)** — landmark-trial overviews (`07_Evidence_and_Reading/Landmark_Trials/audio/`) and NotebookLM briefs (`12_Media/audio_oe/`) — plus **7 `.mp4` files** are now Git LFS-tracked and pushed (`git lfs fsck` OK). Until 2026-09-02 both Netlify sites needed `GIT_LFS_ENABLED=true` and `GIT_LFS_FETCH_INCLUDE=*.m4a,*.mp4`; §6a replaces that with the in-build cached pull and those vars are now to be removed. A local build confirms media lands in both `_build/ms3` and `_build/res`. **Still verify empirically after LFS changes:** media URLs should return real multi-MB files (HTTP 200, appropriate audio/video content type), not ~130-byte pointer stubs — see §3 caution. Historical context (why this mattered) below.

<sub>Originally these were **gitignored**, so a git-CI build would have deployed both sites **without audio** (silent regression); the manual `netlify deploy --dir` flow didn't hit this because it copies audio from local disk. That risk is closed once the empirical check passes.</sub>

**Fix — track the media with Git LFS** (`.gitattributes` already added for `*.mp3/*.m4a/*.wav/*.mp4`). Run natively:
```bash
cd ~/Psychiatry-Clerkship-Library
git lfs install
# stop ignoring the audio types so LFS can track them (keep decks/PDFs ignored):
sed -i '' '/^\*\.mp3$/d;/^\*\.m4a$/d;/^\*\.wav$/d' .gitignore
git add .gitattributes .gitignore
git add 07_Evidence_and_Reading/Landmark_Trials/audio \
        12_Media/audio_oe
git lfs ls-files | head        # verify the 100 files are LFS-tracked (not regular blobs)
git commit -m "chore: track site audio via Git LFS (landmark + NotebookLM briefs)"
git push
```
**2026-07-07 incident note:** the MS3 production build failed when Netlify checked out LFS pointer stubs for audio. Recovery was: `git lfs push --all origin`, confirm `GIT_LFS_ENABLED=true`, add `GIT_LFS_FETCH_INCLUDE=*.m4a,*.mp4`, and trigger a new production deploy. The targeted guard is now `13_Faculty_Resources/_automation/site_build/check_lfs_media.py`, and the operational checklist is `13_Faculty_Resources/_automation/site_build/NETLIFY_LFS_RUNBOOK.md`.
**Quota note:** the current tree has roughly 433 MB of LFS-tracked media, which fits GitHub LFS storage, but LFS **bandwidth** is metered per account (10 GB/mo on the current plan, reset on the 1st). **2026-08-30 incident:** it bit. The month's quota went on roughly 11 full re-fetches of the ~433 MB tree (previews and CI never fetch) — *corrected 2026-09-14: those were fresh clones (cache clears), not ordinary production builds, which reuse Netlify's cached repo and download nothing;* GitHub's 90% and 100% notices arrived 40 minutes apart and every production deploy of both sites failed the LFS gate until the 2026-09-01 reset. Runbook: `site_build/NETLIFY_LFS_RUNBOOK.md`, "Incident pattern 2".

### 6a. LFS bandwidth — cached pull (IMPLEMENTED 2026-09-02; INERT, measured 2026-09-14) and the remaining escape hatches
**Decision recorded 2026-07-02, revised 2026-09-02 after the 2026-08-30 outage.** The assumption that "Netlify likely caches LFS objects across builds" was wrong for the clone-time fetch; it does not.

**0. Implemented — fetch inside the build, from Netlify's persistent cache.** `site_build/lfs_pull_cached.sh` (run by `build_and_check.sh` before the site build) points `lfs.storage` at `$NETLIFY_CACHE_DIR/git-lfs` — a directory Netlify persists between builds of a site, all contexts — and runs `git lfs pull`, which downloads only objects the store lacks. Steady-state bandwidth ≈ 0 MB/build; one full fetch after a "Clear cache and deploy"; the log prints `~N MB downloaded from GitHub this build` as a running meter. It is a no-op locally and in GitHub Actions. **Activation is a UI step, per site: delete `GIT_LFS_ENABLED` and `GIT_LFS_FETCH_INCLUDE`, then clear-cache deploy once** — until then the clone still pays first and the script just says so. **Measured 2026-09-14: that activation was performed on both sites and the cached pull never engaged.** Netlify's checkout still materialises every object regardless of the env vars, so the script finds real bytes, does nothing, and the `~N MB` meter never prints. Steady state was already ~0 MB per cache-reusing build; the cost is ~455 MB per fresh clone. Do not repeat the switch-over expecting a saving (runbook, "How media reach the build"). (The §7 build-ignore hook would have saved LFS bandwidth on this path too, but it was retired on 2026-09-03 for the reason given there; a doc-only build on the cached path costs ~0 MB from GitHub anyway.)

If bandwidth still creeps (media churn, frequent cache clears), in order of preference:
1. **Zero-effort stopgap:** buy the **$5/mo GitHub 50 GB LFS data pack** (also the only way to deploy *before* the monthly reset once the quota is spent). No re-architecture.
2. **Real fix — move audio off git to object storage + CDN, reference by absolute URL.** Removes audio from the repo entirely: no LFS, no build-time checkout, no GitHub LFS bandwidth meter. The build scripts would emit `<audio src="https://cdn/…/xyz.m4a">` instead of copying local files into `_build/*/audio*`.
   - **Cloudflare R2** (recommended): S3-compatible, **zero egress fees**, cheap storage, public bucket + custom domain. Best fit for "serve static audio forever, cheaply."
   - **Backblaze B2**: similar; free egress via the Cloudflare CDN alliance.
   - **AWS S3 + CloudFront**: works but egress costs + more setup.
   - **Netlify Blobs**: Netlify-native but aimed at runtime KV data; serving static media wants a function — more friction than R2 for plain assets.
   - Migration touch-points: (a) upload the 100 `.m4a` to the bucket; (b) in `build_deploy.py`/`resident_section.py`, swap the local audio-copy step for URL rewriting; (c) keep the manual `netlify deploy --dir` flow working during transition; (d) then un-track audio from LFS. Pull current R2 + Netlify docs before writing any of it.
3. **Do NOT** use a database (e.g. Netlify's Neon/Postgres extension) for this — it's for relational data, not media blobs; it trades the LFS bandwidth cap for function compute + egress + latency and is strictly worse.

**Sequencing:** linking the repos (§3) is harmless, but **don't treat build-on-push as your deploy mechanism until the first CI build is verified to include audio.** Until then, keep the manual `netlify deploy --dir` flow (§5), which includes audio from disk. If a first CI build ships audio-less, roll back with one manual deploy.

## 7. Build-ignore — retired 2026-09-03, RE-SCOPED 2026-09-10 (satellites only)
From 2026-07-02 to 2026-09-03 `netlify.toml` registered `site_build/netlify-ignore.sh` as a build-ignore hook: it cancelled the build when every changed file was a Markdown doc under `_automation/` or anything under `_automation/surveillance/`, saving a ~40 s build per site per doc-only push. It was retired on 2026-09-03 in favour of `ignore = "/bin/false"` (always build) in every `netlify.toml` — exit code 1 = "content changed, build" — which also overrode Netlify's *default* rule for the sites with a base directory. **On 2026-09-10 that was narrowed:** the root file still says `/bin/false`, because it governs the two learner sites, which are built from the whole repository; the four satellite files (`sp-proxy/`, `faculty-console/`, `metrics/`, `Outreach/alex-tour/`) now run `site_build/netlify_ignore_scoped.sh <their own directory>` and skip a **production** build whose diff does not touch that directory. Deploy previews and branch deploys always build.

**Why.** Netlify records an ignore cancel — from the default base-directory rule or from a custom hook, identically — as a **failed deploy**: the API record has `state: "error"` and `error_message: "Failed during stage 'checking build content for changes': Canceled build due to no content change"`; the dashboard shows "Canceled" but files it under the "Unsuccessful" filter (`?status=error`). The "Deploy failed" email notification (added 2026-09-02 to `sp-interview-proxy`, `une-ms3-psychiatry`, `mmc-psychiatry-residents-sanford` after the 2026-08-31 LFS-budget outage went unnoticed) fires on that state, with a body that names only the site and quotes that message — no branch, no context. On 2026-09-02 `sp-interview-proxy` alone recorded ~75 such cancels in a day (58 deploy previews + 16 production merges), zero real failures. An alarm that rings 75 times a day for nothing is no alarm. Netlify's own GitHub commit-status integration, by contrast, reports the same cancel as `success` ("Deploy Preview canceled.") — the classification is inconsistent on Netlify's side, so the only reliable fix is to never produce the state.

**What it cost, and why the price changed (2026-09-10).** The paragraph below priced always-build in build MINUTES, which is what Netlify used to bill. It does not any more. Under credit pricing **build minutes, deploy previews, branch deploys and cancelled/failed deploys are all free**, and the only metered thing is a **production deploy at 15 credits (~$0.10), flat, regardless of duration**. So "one extra ~40 s build per site" was really "$0.10 per site per merge to main". Measured over the 163 first-parent merges from 2026-08-27 to 2026-09-10: `Outreach/alex-tour/` was touched by 2 of them and billed for 163; `sp-proxy/` and `faculty-console/` by 19 each and billed for 163. 513 of 815 charged production deploys were byte-identical republishes — about $110/month. Full audit: [NETLIFY_COST_REDUCTION_PLAN.md](NETLIFY_COST_REDUCTION_PLAN.md).

**Where the alarm went.** The reason always-build was worth paying for was that the "Deploy failed" email was the *only* thing that could see a deploy FREEZE — a site whose builds all fail keeps serving its last good publish, so no crawl detects it (2026-08-31). That alarm now lives in `bin/check_netlify_deploy_health.py`, which reads production deploy state from the Netlify API, discards exactly the no-content-change cancel, treats an unrecognised state as a finding rather than a pass, and runs daily inside `maintenance-production-canary.yml`. It is **live**: the `NETLIFY_AUTH_TOKEN` repository secret exists, and the 2026-09-27 canary run printed per-site production deploy counts (verified 2026-09-27). Without the secret it records `status: "skipped"` so the gap is legible rather than a pass. Per-site notifications must match: "Deploy failed" stays ON for the two learner sites (which never produce a no-op cancel) and goes OFF for `sp-interview-proxy`, `clerkship-faculty-attest` and `psychiatry-workforce-tour`.

**What it costs.** One extra build per site per doc-only push (~40 s on the student sites, ~10–30 s on the small sites), publishing byte-identical output. The service-worker `VERSION` is a content hash that already excludes commit-stamped files (`common.py`, "Service worker emission"), so an identical rebuild does not move it and no learner re-downloads anything. Git-LFS bandwidth is unaffected on either fetch path: the legacy clone-time fetch always ran *before* the hook, and the §6a cached pull reads from Netlify's cache (~0 MB from GitHub). Netlify's own "Skipped" deploys (a newer commit on the same branch superseded a queued build; `skipped: true`, message "Skipped") are also `state: "error"` and cannot be prevented from the repo; whether the email fires on those is unverified as of 2026-09-03.

**Reading a deploy list after this change.** A "Canceled" entry on a **satellite** site (`sp-interview-proxy`, `clerkship-faculty-attest`, `psychiatry-workforce-tour`) is now the normal, intended outcome of a merge that did not touch its directory. One on a merge that DID touch it is a defect: compare the site's published commit with `main` (`git diff <published commit> origin/main -- <its directory>`). That happened to the console and the tour in December 2026, because the rule compared with Netlify's cached commit, which on a build without a cache is the commit being built; since 2026-12-27 every satellite compares with its published commit (`--published-baseline`). A "Canceled" entry on `une-ms3-psychiatry` or `mmc-psychiatry-residents-sanford` is a defect: someone scoped a site that must not be scoped, or removed `ignore = "/bin/false"` from the root toml. "Failed" still means a real failure — read the log. `tests/maintenance/test_netlify_ignore_scoped.py` pins both halves of that rule.

## 8. Scheduled operations and hosted evidence (2026-07-29)

The [scheduled maintenance operations runbook](maintenance/README.md) is now the operator source of
truth for cadence, artifacts, production canaries, workflow heartbeat provenance, review issues,
rotation readiness, and pause/resume procedures. The
[surveillance runbook](surveillance/README.md) owns the rolling generated-report inbox.

- GitHub cron runs only after the workflow exists on the default branch. A workflow file on a topic
  branch is implementation evidence, not an active schedule.
- The daily public-site canary verifies the deployed root, navigation, search index, and served-media
  cache/integrity contracts. It complements, but does not replace, the build and static-QA gates.
- The Interview Room proxy writes a bounded Netlify Blob health receipt every six hours. GitHub
  checks its public content-free status 15 minutes later; operators still inspect the scheduled
  function inventory/logs after deploy, configuration, or red-team changes.
- GitHub artifacts retain maintenance/surveillance evidence for 90 days; the existing CI smoke
  artifact remains at 14 days. Maintenance receipts do not retain clinical teaching content.
  Surveillance artifacts may include complete normalized public-source baselines for entries
  explicitly configured as `full_text`, plus bounded change excerpts; `signal_only` sources remain
  hash-only. Neither class of artifact may contain credentials, learner identity, patient data, or
  PHI.
- GitHub can compare the red-team receipt with the canonical SP pack in git. Only the external,
  authenticated Netlify deadman can separately compare it with the latest hosted SP deploy.

## 9. Offline-shell service-worker kill switch (SW_KILL)

Both sites ship a service worker (`sw.js`, emitted per-site by `common.py`'s
`emit_service_worker()` from `sw_template.js`) that precaches the shell so it keeps working
offline / after Add to Home Screen. If it ever misbehaves in production (stale content stuck
in the precache, a bad fetch-interception edge case, anything that makes disabling it faster
than debugging it), there is a build-time rollback switch — no code change required.

**To disable (both sites, every client):**
1. In **each** Netlify site's UI — `une-ms3-psychiatry` **and**
   `mmc-psychiatry-residents-sanford` — go to Site config → Environment variables and set
   `SW_KILL=1`.
2. Trigger a new deploy on **both** sites with "Trigger deploy" in each site's UI (it rebuilds the current `release` head, picking up the new env var). Pushing to `main` no longer deploys the learner sites (§11), and the release train publishes nothing when `release` is already at the newest green commit. The
   build re-emits `sw.js` with `KILL=true` baked in (see `_SW_KILL_ANCHOR` /
   `emit_service_worker(..., kill=...)` in `common.py`).
3. On every client's next visit, the installed worker's `activate` handler sees `KILL=true`,
   deletes all `cw-precache-*` caches, and calls `self.registration.unregister()` (see
   `sw_template.js`) — no manual per-device action needed, and no forced reload is required
   (the kill takes effect on the worker's normal activate lifecycle).
4. Confirm: open either site, DevTools → Application → Service Workers should show no
   registration (or a controller-less one mid-transition), and Application → Cache Storage
   should show zero `cw-precache-*` entries after one navigation.

**To re-enable:** unset `SW_KILL` (or set it to anything other than `1`) in both sites' env
vars and redeploy both. The next build emits `KILL=false` and registration resumes normally
via the `SW_REGISTER` snippet (`sw_register.js`) on the client's next page load.

Both sites must be flipped together — `SW_KILL` is a per-site Netlify build env var, not a
runtime flag, so leaving one site set and the other unset ships inconsistent offline behavior
between the MS3 and resident learner populations.

## 10. Deploy-preview CSP — the Netlify Drawer (#430, 2026-09-16)

Both learner sites ship a `Content-Security-Policy` whose `frame-src` is `'self'` (the whole
`_headers` payload is one string literal in `site_build/build_deploy.py`, pinned byte-for-byte by
`tests/faculty-console-handler.test.mjs`). On a **deploy preview** Netlify injects
`<script async src="/.netlify/scripts/cdp">` into every served HTML page; the script is same-origin
so it passes `script-src 'self'`, but the drawer it opens frames `https://app.netlify.com/`, which
`frame-src 'self'` blocks — every preview page logged *"Framing https://app.netlify.com/ violates
the site's frame-src 'self' Content Security Policy directive"*, console noise that hides real
preview-only failures. Production pages receive no such injection.

**Policy (issue #430, option 1): widen `frame-src` to `'self' https://app.netlify.com` in the
`deploy-preview` context only.** Netlify sets `CONTEXT` per build (`production`, `deploy-preview`,
`branch-deploy`); `common.py`'s `preview_headers(text, context)` returns the payload unchanged for
every value but `deploy-preview`, and for that one rewrites the single `frame-src` directive on the
`Content-Security-Policy` line and nothing else. `apply_preview_headers()` runs it over the
already-written `_build/<site>/_headers` and rewrites the file only if it changed, so **production
and branch-deploy output stays byte-identical** and no other directive, header, or Cache-Control
block moves. It is idempotent: the resident build re-applies it to the `_headers` it inherits
through `shutil.copytree`, and that is a no-op. The transform fails loudly rather than silently
no-opping if the literal's `frame-src` ever changes shape. `TestPreviewHeaders` in
`site_build/test_common.py` (CI + `bin/verify.sh`) pins all of it, including the two source-text
assertions that the two build scripts still call it.

Reproduce locally: `CONTEXT=deploy-preview bash 13_Faculty_Resources/_automation/site_build/build_and_check.sh ms3`
and diff `_build/ms3/_headers` against a build with `CONTEXT` unset — the only difference must be
the one `frame-src` directive.


## 11. Release train — the learner sites publish `release`, not `main` (2026-09-25)

**Why.** Every Netlify production deploy is billed (15 credits, ~$0.10) however small the change, and
both learner sites used to publish every merge to `main`: two deploys per merge, ~270 in a fortnight,
over the monthly plan. Both sites' production branch is now `release`, and
`.github/workflows/production-release-train.yml` moves it. Decision and numbers:
[NETLIFY_COST_REDUCTION_PLAN.md](NETLIFY_COST_REDUCTION_PLAN.md) B1–B2.

**How it moves.** At 09:05, 15:05 and 21:05 UTC (GitHub's cron often starts 10–20 min late)
`maintenance/release_train.py` fast-forwards `release` to the newest first-parent `main` commit
whose required checks both concluded `success`. It walks back past a running or red head, only
ever fast-forwards, and refuses otherwise. **Never push `release` by hand except to repair it.**
Each promotion is one production deploy on each learner site, and dispatches
`production-release-verification.yml` for the exact commit published — that receipt, not the
train's run, says whether the publish landed. The satellite sites (`sp-interview-proxy`,
`clerkship-faculty-attest`, `psychiatry-workforce-tour`) still build from `main` (§7).

**Publish now.** Actions → "Production — Release train" → Run workflow, with a reason. It is the
path for a safety or crisis-contact fix and is never held by cost.

**The spend tripwire.** Netlify's auto-recharge has no ceiling, so the cap lives in the train:
before a *scheduled* promotion it counts billable production deploys over the trailing 24 h and
holds (a red run, which emails the owner) when publishing would pass its budget. The run summary
prints the per-site counts; read them before assuming a red train is broken. The budget values
and their reasoning live in `release_train.py`'s docstring and constants, not here, so this page
cannot drift from them. **A hold is visible downstream:** while `release` lags `main`, a check
that judges production with `main`'s smoke specs fails on changes that have not shipped — on
2026-09-27 a held 09:05 slot turned the production canary and the workflow heartbeat red against
a healthy site (#851 re-scopes the budget; #857 makes the canary crawl with the specs of the
revision production serves).

**What is live.** Both sites report the commit they were built from in `/tool-governance.json`
(every item's `source.revision`). `maintenance/production_revision_parity.py` reads both and fails
when they differ; the daily canary runs it.

**Rollback under the train.** Publishing an older deploy in the Netlify UI is still the instant
first move, but it does not hold on its own: Netlify's docs ("Manage deploys → Rollbacks",
checked 2026-09-27) say that with auto publishing on, any new Git-triggered production deploy
overwrites a rolled-back version — here, the next train promotion, which carries the bad commit
unless it has been reverted. Per learner site: (1) Deploys → last-known-good → Publish deploy;
(2) optionally "Lock to stop auto publishing" while the fix is in flight; (3) revert or fix on
`main` through a PR, then publish-now — never reset `release` backwards; (4) if locked, "Unlock to
start auto publishing", confirm the fixed deploy is the published one, and confirm both sites
serve the same revision. The step-by-step lives in the `clerkship-deploy` skill.

---
*Prepared 2026-07-01; deployment migration completed 2026-07-02; scheduled-operations handoff linked
2026-07-29. Baseline commit `a7793cc`. Manual deploys can remain retired; follow the maintenance
runbook and watch Git-LFS bandwidth per §6. Release train documented in §11, 2026-09-27.*
