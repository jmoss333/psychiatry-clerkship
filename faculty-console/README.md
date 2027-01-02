# Faculty Attestation Console

## Care-unit profile authority — implemented, inactive until owner enrollment

`/care-profiles.html` is a separate owner review screen. It does not accept the shared
faculty key and does not use `ATTESTER_NAME` as identity. Its server fixes the authorized
principal to `joshua-moss` and displays Joshua Moss, MD. The profile file describes a
candidate; no editable approval field in that file grants authority.

Before use, **Joshua must enroll a personal credential kept only by him** as
`CARE_PROFILE_OWNER_KEY` and a distinct service signing secret as
`CARE_PROFILE_SIGNING_SECRET`, both at least 32 characters and both production-only
Functions secrets on the existing faculty-console site. Neither has a default. Do not
reuse `FACULTY_ATTEST_PASSWORD`, share the owner credential, or place either secret in
Git, browser URLs or logs. This implementation creates no credentials or approvals.
If either secret or the production context is absent, the service stays unavailable.
Credential possession identifies the enrolled owner; this is not institutional SSO.

If the public service reports `authority-unavailable`, the private function logs may
contain `care-profile-startup`, a fixed startup stage, and fixed configuration-failure
labels. These logs never include credential values or caught exception text. Check the
named setting, then deploy again to load saved environment changes. The diagnostic
does not relax approval requirements or expose setup details in the public response.

The service uses the existing `GITHUB_TOKEN` only to read the candidate file from one
immutable `main` commit. It never writes the repository, reviewed.json, or the existing
attestation ledger. Missing candidate files and malformed profiles fail closed. The
candidate contract and learner integration are delivered separately; no real profile
or learner feature flag is activated by this change.

Before enrollment, the owner must also provision a **separate dedicated storage project**
with no repository connection, deploy previews, branch deployments or untrusted deployed
code. Its `CARE_PROFILE_STORE_SITE_ID` must differ from the console's automatic `SITE_ID`;
its `CARE_PROFILE_STORE_TOKEN` must be a production-only Functions secret on the console.
The adapter requires both and never falls back to the console's automatically accessible
store. Do not grant preview code or other services these credentials. No project, token,
environment variable or deployment is created by this change.

This isolation is necessary because a site-wide Blob store is shared with that site's
deploy previews. A preview able to write the same store could replay a previously signed
approval after revocation; signing and ETag checks alone cannot prevent that rollback.
The isolated store must remain inaccessible to previews. Confirm that boundary during
owner setup before permitting any real approval; a different site ID alone cannot prove
that its owner configured the destination safely.

Each decision replaces one complete signed authority snapshot in that isolated site's
`care-profile-authority-v1` Blob store, using strong reads and an expected ETag.
Concurrent decisions fail with a conflict and are never retried automatically. This
is a current-state register, not a historical attestation ledger. The signing secret
authenticates snapshots independently of editable profile JSON. The isolated-store token
and signing secret are absent from previews, and these handlers refuse non-production
contexts before opening storage. Someone controlling production code, production secrets
or the isolated store controls this authority; HMAC does not independently prevent a
trusted storage administrator from replaying an old signed snapshot.

Approval binds SHA-256 of canonical UTF-8 JSON `{policyVersion:1,profile:...}`: recursively
sorted object keys, no spaces, all public fields plus the full verification array sorted
by `field`. No whitespace normalization is applied to values. Public fields are `id`,
`label`, `org`, `brandingApproved`, `unitName`, `unitPhone`, `unitPurpose`, `unitHours`,
`callbackProgram`, `callbackTeam`, `callbackPhone`, `callbackHours`, `callbackFallback`.
Verification rows contain exactly `field`, `checkedOn`, `checkedBy`, `evidence`. The
required groups are identity and contact, plus callback and branding when enabled.
Disabled branding requires null `org`; disabled callback requires its four fields empty.

Freshness ends at the **start of the New York calendar date** 90 days after the oldest
required actual verification. Approval time never extends it. Any covered change needs
a new approval. The approval also binds the **latest commit touching the profile file**,
read from GitHub at the same immutable main snapshot. An edit followed by restoring the
old bytes cannot revive approval, and a change between owner load and save is refused.
This is deliberately conservative: changing any profile in this shared file invalidates
all profiles' prior approvals; unrelated commits elsewhere do not. Per-profile history
can narrow that collateral re-review later without weakening the no-revival rule.
Suspend and Revoke immediately withdraw current authority without a
learner rebuild; both remain withdrawn until an explicit fresh approval. An owner can
withdraw a known saved revision even if its source candidate was removed.

`GET /.netlify/functions/care-profile-status?profileId=...&revision=...` accepts only the
two exact learner origins. Its no-store response has exactly `ok`, `status`, `profileId`,
`revision`, `expiresOn`, `checkedAt`, `approver`, `profile`. Only `ok:true` carries the
canonical public profile and approver. Private verification evidence never appears there.
The learner must compare every returned public field and the revision to its candidate,
then check again immediately before each permitted output. Cached approval cannot grant
permission. Printed paper cannot be recalled.

The owner endpoint is `/.netlify/functions/care-profile-approvals`, with the personal
credential in `x-care-profile-owner-key`. GET lists candidates and their current approval
version. POST accepts only `action`, `profileId`, `revision`, `expectedVersion`,
`expectedSourceCommit`. Approve
uses the displayed candidate revision; Suspend/Revoke use the existing authority revision.
The browser clears its review after every attempt, including conflicts, and requires a
fresh load. Locking the screen invalidates outstanding responses and clears its separate
tab-only credential. Rotating the signing secret invalidates existing snapshots; recovery
requires a deliberately reviewed migration or new approvals, never automatic re-signing.

A standalone, shared-key faculty workbench for reviewing learner-facing pages, tools, and questions in one queue — **separate from the two student sites**. Each save or attestation commits `reviewed.json` (pages/tools) or `question_bank.json` (question drafts and status) to the rolling attestation branch through a Netlify function and the GitHub API. After the commit lands, the server makes a best-effort attempt to open or reuse the rolling pull request that brings those commits to protected `main`, where the normal student-site rebuild runs. No export → upload step.

```
faculty-console/
  index.html                     password gate and unified workspace styles
  app.mjs                        shared queue, preview/editor, sign-off, and conflict workflow
  review-model.mjs               queue, preview-route, deep-link, twin, and eligibility rules
  bank-review.mjs                Review bank contents: the section model, progress ("opened"),
                                 and rendering of every bank file a signature covers
  m/                             phone client (/m/): index.html, m.mjs, m-model.mjs, manifest
  content-universe.mjs           the exact set of pages and tools the two sites publish
  qbank-rules.mjs                shared question-bank structural checks (also run at merge time by
                                 bin/check-qbank-drafts.mjs: every live draft must be gate=ready,
                                 because the phone view never offers Attest for a flagged question)
  check_pending_visible.mjs      CI invariant: no pending item is unreachable here
  content-universe.test.mjs      universe, slug parity with the builds, the invariant
  console-navigation.test.mjs    deep links, twins, bookmarklet, site routing
  m-model.test.mjs               phone grouping, auto-advance order, write rows, diff lines
  netlify.toml                   config for this site (publish + functions)
  netlify/functions/attest.mjs   authenticated state reads and commit-on-save API
  netlify/functions/qbank-actions.mjs
                                 revision-safe draft and attestation transitions
  netlify/functions/release-status.mjs
                                 read-only: what the learner sites serve, what is not live yet
  release-status.mjs             the release panel's model: train slots, waiting changes, headline;
                                 also publishWait(), which turns a preview's "Not found" into
                                 "Not published yet — goes live at the 11:05 AM ET publish" when
                                 the site does not serve the page yet and merged work is waiting
                                 (desktop and phone; information only, never eligibility)
  README.md                      this file
```

## How it works

1. Open the faculty site (its own Netlify URL) and enter the faculty key. The reviewer attribution shown in the console is configured server-side (the site's `ATTESTER_NAME` environment variable, defaulting to Joshua Moss, MD) and cannot be edited in the browser.
2. The console calls `GET /api/attest`. The key is sent only in the `x-faculty-key` header; it is never accepted from the URL or JSON body. The function reads `reviewed.json`, `shipped_pages.json`, `site_manifest.json`, and `question_bank.json`, then returns the page/tool review state, active questions with their exact saved revisions, the normalized Git object IDs for the loaded listing and manifest, and current structural checks.

   **The content universe is `13_Faculty_Resources/_automation/site_build/shipped_pages.json` — the one derived listing of what ships.** It is generated by `site_build/shipped_pages.py` from every producer, and `build_and_check.sh` checks it against the real build output on every build, so a page that reaches a learner site and a page the console can show are the same set by construction. See `site_build/ADR-002-shipped-pages-single-source.md`.

   Why it is not the manifest: both site builds append Case-of-the-Week pages from `cotw_registry.json` without touching `site_manifest.json`, and `resident_section.py` copies six resident-only pages and three resident-only tools that appear in neither. Between July and September 2026 the console read the manifest alone, and 22 built pages sat at `status: "pending"` in `reviewed.json` with no surface that could show them (#517). Every content item the API returns carries a `site` of `ms3` or `res`, so its preview is requested from the deployment that actually serves it. `check_pending_visible.mjs` runs in CI and in `bin/verify.sh` and fails if any pending ledger entry falls outside that universe — today: **128 items, 20 pending, 0 unreachable**. That count is the stored `status` only; a **drifted** row — one whose `contentHash` no longer matches its sources and `topic_meta` record — is served to the console as needs-review as well, so the queue is larger than the pending count (today 94 rows are drifted and await re-attestation).

   `NOT_REVIEWABLE_IN_CONSOLE` in `content-universe.mjs` is the escape hatch for an item that ships on no learner site. **It is empty.** It used to name `rp-agitation.html` and `rp-brief-psych.html` as undeployed; deriving the universe from the build showed the resident site had been serving both all along, so they became reviewable rather than the invariant being bent around them. Any future entry needs its reason written into that comment, and the same check fails if an entry ever *does* enter the universe while still listed.
3. Pages, tools, and questions appear in one filterable queue. Selecting an item opens its learner-facing surface beside one common **Review → Resolve → Confirm** rail.
4. The embedded learner site reports a typed readiness result for the exact selected item. Preview requests carry a short-lived random review token, never the faculty key, reviewer label, confirmations, edits, or commit data.
5. A question edit is saved as a **draft** first. The browser sends the exact loaded question and manifest revisions. Before each write attempt, the server captures one branch-head revision, rereads and validates both files at that exact snapshot, applies only editable fields, reruns the structural checks, and advances the branch only if its head is still unchanged. The browser then reloads the committed question; the success message and commit receipt appear only after that reload confirms the exact new revision.
6. Attestation is separate from reviewing. A question may be attested individually or as part of an explicitly visible batch. The server rechecks every selected question's exact saved revision, current warnings, human confirmations, and manifest revision before changing status. Page/tool attestations always write only the selected slug. Attestation remains in its saving-and-confirming state until a repository reload matches the requested status and, for a question, revision.
7. The confirmed commit appears in the current-session ledger. When GitHub returns the rolling pull request, the ledger links it too. Pull-request maintenance happens after the commit and is non-fatal: if it fails, the ledger explicitly says the commit is confirmed but the rolling review request needs attention. After that pull request reaches `main`, Netlify rebuilds the student sites and badges update on the next deploy.

**The GitHub token never leaves the server.** The browser only ever holds the faculty key (in `sessionStorage`, cleared when the tab closes).

## Interview Room red-team revisions

The unlocked desktop console has a **Show current revisions** panel above the review queue. It reads the exact `main` pack source and the latest published production deploys of the proxy, MS3 site, and resident site. It shows the pack's version, source commit and SHA-256 beside each deploy ID, commit, publication time, and immutable deploy link. The source pack may be newer than either learner release because those sites publish on a separate schedule. The proxy can also cache pack bytes briefly, so this panel does **not** claim to verify the pack it is serving.

The panel is read-only and loads only when opened or refreshed. Its function requires the same faculty key as the attestation API; it uses the console's existing `GITHUB_TOKEN` and public Netlify deploy metadata. It adds no credential or attestation write. If any source is missing or inconsistent, the whole display reads **Unverified** and shows no partial revision set. Refresh immediately before review, then use the linked [guided red-team runbook](../docs/RED_TEAM_RUNBOOK.md) to check served pack bytes and complete the human checklist. Metadata loaded in the panel is not a red-team pass or faculty sign-off.

## What learners see (release status)

The learner sites publish from `release`, not `main`: a merged change — and a sign-off that merges to `main` with the rolling attestation PR — reaches learners only when the release train (`production-release-train.yml`, 09:05 · 15:05 · 21:05 UTC) next fast-forwards `release`, or when the owner presses its **Run workflow** (publish-now). The **Show release status** panel above the review queue answers "is it live yet?" in one sentence, then shows:

- **What each learner site serves** — the commit of its latest *published* production deploy (Netlify), not the `release` branch, which a failed build can outrun. When neither site can be read it falls back to the `release` branch and says so.
- **Merged, not live yet** — `main`'s first-parent commits after that commit, one row per pull request, with faculty sign-offs (merges from `attest/pending`) tagged.
- **The next scheduled publish**, and whether `main`'s newest merge has passed the train's two required checks (if not, that run publishes an older, fully green merge).
- **The last train run** and its result. A red run means it was held by the spend tripwire, refused, or failed at a step after publishing (the receipt request runs after `release` is pushed), so it is reported as a failed run, never as "nothing published" — the served commits above are what show whether a publish happened. The linked run log says which.

It is **read-only** and loads only when opened or refreshed: it never publishes (a publish costs a production deploy per site, and that is the owner's call on the train's own page). It needs the faculty key and uses the console's existing `GITHUB_TOKEN`; reading `main`'s check runs and the train's runs needs that token to have *Checks* and *Actions* read access, and when it does not, the panel lists that under **Could not read everything** rather than guessing. Every unreadable fact is listed there the same way — an unread comparison is never shown as "up to date", "learners see everything" is claimed only when every learner site's published deploy was read, and a waiting count judged from one site (or the release branch) reads "at least". In ledger mode (ADR-003) sign-offs publish through the ledger on their own and are not listed. The slots, the required check names and the sign-off branch are restated from their owners and pinned to them by `tests/faculty-console-release-status.test.mjs`.

**The same reading runs daily without anyone opening the panel.** `maintenance-release-watch.yml` (10:05 UTC) runs `bin/release_watch.mjs`, which calls this panel's loader with one difference: it reads the commit each site *serves* from its own `/tool-governance.json` (no credential, as the production canary does) instead of Netlify's deploy record. It reads every release-train run started in the last 26 h (`TRAIN_LOOKBACK_HOURS`), not only the newest, so a held 15:05 run that a green 21:05 run follows still reaches the next morning's watch. Its summary, and the panel, end with **the week's train line** — the last 7 days of release-train runs counted by outcome, with each failed run classified by where it stopped: *failed after publishing* when the receipt request failed (it runs only after `release` was pushed) or when `release` was pushed during the run, per the branch's push activity; *stopped before publishing* (held by the spend tripwire, refused, or could not check) only when the promote step failed **and** no push to `release` happened during the run; otherwise unclassified. The retune hint counts scheduled runs only — publish-now is never held by cost. The line is information, never a verdict; it names the spend tripwire only when stops are a pattern (three or more, and at least a third of the scheduled runs). It exits 1 on anything the panel marks *attention* — plus merged work waiting over 24 h (`STALE_WAIT_HOURS`), which the panel also flags — and 2 when it could not read both sites or any other fact, never 0 over a partial read. A red run lands in the rolling escalation issue with the headline as its first error line.

**Signatures learners see.** The panel and the watch summary also name every page a learner site *serves* as awaiting your re-signature: an item of that site's own `/governance.json` that is pending with the build's drift reason (`attestation_hash.STALE_REASON`, `Content changed since faculty review on <date>; awaiting re-attestation.`). That is the page's text having changed after you signed it — #865 rewrote `sp-interview.html` under a 2026-09-26 signature and the 09:05 train published it on 2026-09-28 — as opposed to a page never signed, which is ordinary first review and is not counted. It is read from what each site serves, with no credential, in both the console and the watch, so it says what learners see *now*, not what the ledger on `main` will produce at the next publish (`bin/check_attestation_hashes.py` answers that). Like the week's line it is information, never a verdict: a drifted page warns and never unplaces, so the line never changes the tone or the watch's exit code, and a site whose `/governance.json` could not be read is named in the line (the count is then a minimum) rather than read as clean. A test builds that document with `surface_governance.build_site_document` itself and reads it back through the console's reader, so a reworded reason or a reshaped document fails there first.

**Re-sign before the next publish.** Below that line the panel lists every drifted signature, ordered by when learners are affected, with the deadline the next release-train slot sets (`Re-sign 3 pages before the next publish — 15:05 UTC, in 1 h 12 min.`). It joins three facts the console already holds: the pages its own queue shows drifted, the pages each site serves as awaiting re-signature, and the next slot. **Learners see it pending now** is a drifted page a site already serves as pending (or a served-pending page the queue does not list — never assumed signed). **Not live yet** is a drifted page no site serves as pending yet: the next publish takes it out pending unless the re-signature reaches `main` first. **Signed** is a page learners still see pending that the queue shows signed: it clears once that sign-off reaches `main` (the rolling `attest/pending` merge) and the next publish runs — in ledger mode, when the ledger publish rebuilds the sites. When a site could not be read, the heading says some "not live yet" pages may already be live. Each row opens the page with *What changed since you signed* expanded. The countdown runs from the panel's own check time; press Refresh for a new one. Model: `resignSchedule` / `resignHeading` in `release-status.mjs`.

## The phone client (`/m/`)

`m/index.html` + `m/m.mjs` is a phone-first front-end on this same site, so the learner sites'
`frame-ancestors` allow-list needs no change. Same faculty key (session only), same `/api/attest`,
same rules: it imports `review-model.mjs` for the queue, preview requests, deep links, twins and
eligibility, and `m/m-model.mjs` (unit-tested in `m-model.test.mjs`) for grouping by correction,
auto-advance order, applying the write's `rows`, and diff lines.

- **Queue.** Pages and tools needing review, grouped by the correction (pull request) that changed
  them, largest first, then *No text change*, then *Also needing review* (the rest, questions
  included). Each row gives type, site, risk and why it needs review; a count line and a search box
  sit above.
- **Item.** The learner page full-screen with the desktop's review token and readiness states
  (**Retry** on a failure), and **What changed** / **Open in site** / **Attest**. What changed lists
  the source-file and page-record changes since it was signed, names the correction's pull
  request (or commit), and links the comparison on GitHub.
- **Confirm sheet.** The desktop's acknowledgements; one press signs one slug. The content attest
  write returns `rows` (the rows it wrote, projected as the `GET` projects them), so the phone
  updates that item in place and never runs the confirming full reload; ledger mode returns no
  `rows`, so there the phone marks the item reviewed from the 200. A `GET` refresh runs 30 s after
  the sitting goes quiet. The receipt (commit, rolling PR) rides to the next item in the desktop's
  order — the twin, then the next page or tool in the same group, then the first pending page or
  tool — and stays over the queue after the last sign.
- **Questions** are read-only: **Saved draft** shows the saved revision, and Attest carries the
  desktop's live-view and saved-revision receipts and its three confirmations. A question with
  warnings lists them and offers no Attest; sign it on the desktop, which records each
  acknowledgement.

Editing, the *Attest together* tray, the *Sign everything as it reads today* and *Sign #N* presses (desktop only — the phone signs one slug per press), remember-me and any change to attribution are out of scope.
Deep links take the desktop's form under `/m/` (`/m/?item=page:<slug>`, `tool:`, `question:`) and
open the item once unlocked. **Copy link** and the bookmarklet are unchanged and open the desktop
console, whose *Use the phone console* link (viewports ≤ 700 px) carries the arriving `?item=` to
`/m/`, so on a phone they open the same item once unlocked. Add it to the home screen from the
browser's share sheet; `m/manifest.webmanifest` makes it standalone.

## Faculty review runbook

### 1. Choose one item

Use the shared queue's search, item type, review status, category, gate, and difficulty filters. A fresh load opens on **Needs review · All types**, and a one-line summary above the filters states how much is outstanding by kind (`N pages · N tools · N questions need review`) regardless of the active filters. **Previous** and **Next** move deliberately through the filtered queue. A successful page/tool attestation moves to the next pending content item when one exists; otherwise it stays on the completed item. Recording a question review receipt moves to the next unreviewed draft later in the filtered queue without wrapping.

**Deep links.** The address bar always holds a shareable link to the selected item (`?item=page:<slug>`, `?item=tool:<slug>`, or `?item=question:<id>`), and **Copy link** beside the item selector copies it. Opening such a link selects that item once the console is unlocked — the request is held in memory across the key prompt, never in storage. A link naming an item that is not in the current queue is ignored: the console selects the default item and says *That item is not in the current queue.* **A console link never carries the faculty key, a review token, or the reviewer's name**; the link is rebuilt from the item key alone, so no other parameter can ride along.

**Review from the learner site.** The unlocked header holds a *Review from the learner site* disclosure with an **Attest this page** bookmarklet. Drag it to the bookmarks bar once; then, on any learner page or tool, click it to open that exact item here. A learner view whose address names no page or tool opens this console's queue instead — it never guesses a slug. The bookmarklet is generated from the origin of the console that rendered it, so a Netlify preview deploy hands out one that points at that preview. Browsers that block `javascript:` bookmarklets under a page's Content-Security-Policy will refuse it; use **Copy link** or the queue in that case.

**Case-of-the-Week pairs.** Each weekly case ships as an MS3 page and a resident twin built from one registry week. When one is selected, the rail names the other (`Twin: <title> · Needs review | Reviewed`) with **Go to twin**, and attesting one half advances the selection to the twin when it still needs review. That is navigation only. **One press still attests exactly one slug** — attesting both halves in a single action would be a governance change, and the console does not make it.

**Re-sign by change.** When pages you signed have since been edited (they read *Content changed since faculty review on …*), the queue shows a **Re-sign by change** disclosure. Opened, it lists the corrections (pull requests) that changed those pages, largest first, each with its pages, and a *No text change* group for pages whose record or fingerprint scope moved instead. Since 2026-12-29 each merged pull request is one entry, dated the day it landed on `main`: GitHub is asked which pull request brought each commit (`netlify/functions/_shared/landed-changes.mjs`), so a sync with `main` is no entry, and a change written before you signed but merged afterwards is one. A change to a file every page has a part in (`topic_meta.json`, the case registry) is listed only for the pages whose own part it changed. What GitHub does not answer is reported as *could not be checked*, never as unchanged. Every page has **Show what #N changed on this page**: the exact words removed and added, including its quiz, key-point, and evidence record and, for a Case of the Week, its library listing. A correction that landed on the day you signed is flagged *you may already have read it*, because a row records only the date. Opening a page from a correction selects it in the ordinary review, and the rail opens **What changed since you signed** (everything since the start of the signing day). After you sign it, the next page from **that** correction opens rather than the next page alphabetically. The list is fetched only when opened (`GET /api/attest?view=changes`, and `?view=diff&slug=…[&sha=…]` per page). Both are read-only: they never freshen or write a branch. Since 2026-09-26 each correction ends with one signing control, **Sign #N** (see below).

**Coming from main** (since 2026-09-29). The queue reads the sign-off branch (`attest/pending`). While that branch carries unmerged sign-offs it cannot fast-forward, so a page `main` changed afterwards looks current here while learners already see it as pending, and a signature waiting in the rolling review request can land already outdated. Whenever the lag notice shows, a **Coming from main** disclosure sits under it. Opened, it lists the signed pages `main` changed since the branch split off, grouped by the pull request that changed them (a merge-commit PR is named by the PR GitHub says merged it). Each page is marked *Signed in the open review request, so that signature lands outdated*, *Needs your signature once the review request merges* (main already counts it as pending; learners see that from the next release), or, when the row at the split cannot be read, says that it could not tell. A page whose source changed is always listed, under *the change could not be named* when no commit can be identified. A quiz or key-points record change counts, like a source change. It is fetched only when opened (`GET /api/attest?view=incoming`), is read-only, never freshens or writes a branch, and nothing in it signs: once the rolling request merges, the same pages appear under Re-sign by change. A comparison GitHub truncated (over 250 commits or 300 files) is reported as possibly incomplete, never as complete.

### Review bank contents (since 2026-10-05)

A signature binds a slug's `source` **and every `extraSources` file** (`attestation_hash.sources_for_slug`). For a tool those extra files are its banks — `quizzes.json` (79 decks, 437 cards) under Daily Review and Canon Quiz; `communication_cases.json`, `family_systems_scenarios.json`, `reasoning_cases.json` and `reasoning_cases_resident.json` under their practice tools and Daily Review — and until 2026-10-05 no console surface displayed them: the baseline listed titles, and the live preview showed what the learner tool happened to serve (12 new cards a day; one chosen choice's feedback; never the resident reasoning cases). A signature could therefore cover text the review surface had never shown.

- **Bank-bearing** is derived, never listed: a slug whose hash path list names any file beyond its own source (`bankFilesForSlug` in `attest.mjs`, over `sourcesForSlug`, the parity-pinned twin of the Python list). The `GET` queue marks such items with `bankFiles`. Today that is 16 slugs: the five bank tools above plus `sp-interview.html`, `rp-agitation.html`, `rp-brief-psych.html`, `one-patient-six-weeks.html`, `mse.html`, `oral.html`, `question-bank-practice.html`, `shelf-mode.html`, `cotw_index.md` and `welcome.md` (whose resident halves are extraSources the MS3 preview never shows).
- **The view.** Selecting a bank-bearing item adds a **Review bank contents** view beside *Live deploy*. It is read-only and fetched on demand (`GET ?view=bank&slug=…`): every bank file at the attestation branch's head, each one checked against the tree a signature binds (its blob, and the exact fingerprint line the content hash carries, canonical question bank included), and the slug's whole fingerprint re-derived from those bytes (`verified`). Every field of every record is rendered — decks card by card with every option, the keyed answer and every option's feedback (an empty one says so); cases with every step, choice, quality and feedback; files the module cannot parse as their raw text. It has an index, *Expand all* / *Collapse all*, and *Print* (prints the bank alone, expanded).
- **Opened, not read.** A section counts as **opened** once it has been expanded and its body has been on screen in this sitting (an `IntersectionObserver`; where none exists, expanding counts). Keys are content-addressed, so a case opened under one tool counts under every tool carrying the same text. Nothing records that anything was read; locking the console forgets it all.
- **The gate.** The item's sign control stays disabled — *"Signing is off: 12 of 79 decks not yet opened"* — until every section is opened. The press then carries `bankReviews: {slug: bankRevision}`, and the server refuses a bank-bearing single-slug signature without it (`content.bank_review_required`, 400) or over a bank that changed after it was read (`content.bank_changed`, 409). The phone shows *Sign on desktop* for these items.
- **Never in the baseline.** *Sign everything as it reads today* leaves every bank-bearing item out, with that reason; it is signed on its own. *Sign #N* (a correction press over a drifted signature) is unchanged.

### One press, many pages (since 2026-09-26)

A signature is bound to the exact text it approved, so every correction wave voided signatures on text the reviewer had already read. Two presses now carry many pages at once. Both are signed by the server-configured faculty identity only, both send their statement verbatim (the server refuses a press without it), and both return exactly what was signed and what was left out, with the reason.

- **Sign everything as it reads today** (the baseline). Opened, it lists every page and tool that needs a signature — *never signed*, *changed since you signed*, or *signed before fingerprints* — each with its pending reason, plus every draft question that has no warning. Untick anything you have not read. One press signs the rest at today's text, in one commit (git mode) or one ledger append (ledger mode), and attests the ready questions in a second write. It says: *"I have reviewed this content and attest to it as it reads today: it is clinically accurate, supported by its cited evidence, original, and free of protected health information."* Left out, with the reason, and never signed: a page whose first lines still say it is unreviewed, a tool whose own label disagrees, anything without a risk classification, questions with a warning or blocker (attest those one at a time, acknowledging each warning), and questions whose correct answer is the uniquely longest option — the WP-7 length cue that `bin/check_qbank_length_cue.py` pins in every push's pre-push gate (shorten the keyed option in a content change first). In git mode, each signed page's `topic_meta.json` `facultyReview` line follows its row, as the ledger overlay already does.
- **Sign #N** (in Re-sign by change, after that correction's pages and diffs). One press re-signs every drifted page whose *every* change since its signature is a correction you have signed in this sitting — source files, and the page's quiz/key-points record or case listing when that changed too. A page also changed by another correction says so and waits for that one. It says: *"I have reviewed these corrections and attest to every page they changed, as each page reads today."*

**Before you press** (since 2026-09-30). Above the baseline's Sign button one line forecasts the press: what it leaves still waiting for you (unticked, or left out), and whether the open review request will then pass its sign-off check (`bin/check_attestation_hashes.py --strict`, which refuses a request whose signatures do not bind the text the merge will have). The server runs that check's own rule rather than guessing: the rows the request changes are `touched_slugs` as the merge sees them, and each signature is checked against the page's fingerprint at `main`'s head -- the merge's text, since the request carries sign-off writes only -- with the same functions a press signs with, the clinical fingerprint included, so a citation-only change on `main` is no false alarm. Two parity tests run the Python originals (`touched_slugs` and `ledger_hash_report`) on the same fixtures and require the same verdicts. If the branch itself changed a page's inputs (a content file, or a topic record beyond its `facultyReview` line), the merge's text is not `main`'s and that page is reported as could-not-check, never as passing. When the request would still be refused, the line names the pages and the fix: *tick it to re-sign* (signed in the request, changed on the branch since); *update the request's branch, then press Check again here and re-sign it* (`main` changed the page after the request was made -- no press here fixes that, because a press signs the branch's copy); *update the branch, resolving the conflict if GitHub reports one* (`main` also changed that page's sign-off row, so git has two versions of it to join); *untick it, or update the branch first* (ticked, but `main` has a newer version); and a signature made before fingerprints, which the check refuses until it is re-signed. It never says "press Update branch": that GitHub button is off in this repository (`allow_update_branch` is false), so it says what has to happen, not which button. It follows the ticks, is hidden while the preview is re-read, and still speaks when nothing is ticked but the request is already refused. When the branch has no sign-offs of its own it warns that the press first brings it up to date with `main` and can then sign pages not listed. It says *should pass*, never *will land* (the request's build and smoke tests still run), and anything it could not check -- an older server, a failed read, a page it could not fingerprint, a page the branch changed, or the 5-second budget running out -- makes it say so, never pass. The facts come with the preview (`forecast` in `GET ?view=batch`: per page `{title, inRequest, okNow, resignOk, rowChangedOnMain}`, names and yes/no/unknown only, never a hash); the sentence is `press-forecast.mjs`, pure, so the phone console can share it.

A press the server does not answer in time may still have finished: the console reloads the queue and says so. Pressing again is always safe — a signed, current page is never signed twice. The one-page flow above is unchanged. API: `POST {target:'content', mode:'baseline'|'correction', statement, exclude?:[slug], corrections?:['pr:N'|'sha:<12 hex>'], questions?:false}`; preview with `GET ?view=batch&mode=…` (read-only).

The compact **Review sitting** strip keeps the automation visible: it shows saved-draft receipt and batch counts, any reset notice, the most recent automatic batch choice with **Undo batch selection**, and a collapsible ledger of every confirmed repository action in the current sitting. The ledger is scrollable for a long sitting, links the confirmed commit and rolling pull request when available, and flags a pull-request housekeeping failure without calling the confirmed write a failure. This is browser-session context, not a durable approval record; it clears when the console is locked or the tab closes.

### 2. Review the learner-facing surface

The preview reports one of these honest states:

- **Ready:** the exact learner surface reported that it loaded and is ready for review.
- **Not found:** the deployed learner site does not contain the requested page, tool, or question.
- **Error:** the learner surface reported a loading or rendering error.
- **Preview protocol unavailable:** the outer learner page loaded, but the typed readiness message did not arrive in time.
- **Network or embedded-preview failure:** the frame did not load reliably, changed, or reloaded after verification.

For every page or tool, **Open learner surface (new tab)** is available even when the embedded preview is Ready. It opens a clean public learner URL in a separate tab so popup-dependent links and full-page behavior can be tested. Opening it is access, not proof of review: the faculty review step still must be completed. Use **Retry preview** to create a fresh token and a new verification attempt after a failure. A question never substitutes another item: review its exact saved Draft and acknowledge that the live question is unavailable. Error, protocol, and frame failures require one Retry before that acknowledgement becomes available.

### 3. Resolve concerns

For a page or tool, verify both that the material is accurate and appropriate for a third-year student and that the relevant links, media, or interactions work.

For a question, use the three mutually exclusive views:

- **Live deploy** shows the exact deployed learner question when available. It provides learner context; it is not proof that the deployed content matches the saved repository revision.
- **Draft preview** renders the question outside the learner deployment. With no unsaved edits, it shows the exact saved repository revision as **Saved Draft preview · Not deployed** and permits the saved-revision receipt. With local edits, it instead shows **Unsaved local preview · Not deployed**; save and reload before recording that receipt.
- **Edit question** exposes the governed fields and structural feedback. Saving forces the question back to `draft`, reloads the committed revision, and invalidates earlier review receipts and confirmations.

Treat the gate as a workflow aid, not a clinical verdict:

- **Blocked:** resolve every structural blocker before saving or attesting.
- **Warning:** review the exact saved revision and acknowledge every current warning individually.
- **Ready:** the saved structure passed automated checks.

Ready and Warning questions both require an explicit receipt for the exact saved revision and its learner rendering. On a clean Ready draft, one combined receipt records both facts. Recording it automatically adds an eligible Ready question to the batch and moves forward; the persistent sitting strip names the added item and offers **Undo batch selection**. Undo removes only batch membership and creates a sticky exclusion—it does not erase the review receipt. Warning questions remain individual-only. Automated checks and a successful preview do **not** establish clinical correctness, evidence support, originality, or absence of PHI; those remain faculty judgments.

### 4. Confirm one attestation

The rail shows the server-configured reviewer attribution (`ATTESTER_NAME`). For a review-complete question, **Attest this question** records the three faculty judgments stated in its label: clinical answer and rationale, named evidence, and an original fictional vignette without PHI. The same confirmations remain available individually. Eligible reviewed drafts appear in **Attest together**; verify the visible selection, then use its one-press action. Warning questions never join that batch. For pages and tools, choose **Attest this page** or **Attest this tool** after Review and Resolve are complete. On the Ready one-press path, the button label states the accuracy and interaction judgments the press records.

The interface submits only the current page/tool, the current question, or the explicitly checked question batch, then waits for a confirming repository reload. A commit link and session-ledger entry appear only after that confirmation. Completed page/tool reviews have no primary attestation button; use **More actions → Reopen review**, confirm the exact item, and complete a fresh review before re-attesting.

### Embedded preview limits

The learner iframe uses exactly `allow-scripts allow-same-origin allow-forms` with `referrerpolicy="no-referrer"`. It does not grant popup, download, or top-navigation permission. The separate-tab page/tool fallback is intentionally outside that sandbox and uses a clean public learner URL without review tokens or faculty data.

This MVP deliberately makes no saved/deployed parity claim. **Live deploy** and **Draft preview** are separate evidence: the former shows what the current learner deployment serves, while the latter identifies the exact repository revision being attested.

### Conflicts and failed refreshes

Every question action includes the question revision and source-manifest revision that were loaded. The server returns HTTP 409 without advancing the branch when the selected question or manifest changed, or when the current manifest disappeared. A GitHub branch-head conflict caused only by an unrelated repository edit may be retried once, but the retry captures a new head and rereads both files from that same snapshot. Choose **Reload** to replace the editor with the current repository version, or **Keep local copy** to retain the unsaved text for reference.

Question receipts and batch choices are temporary safeguards for the current sitting. A full repository reload clears them. The confirming refresh after a page/tool write is narrower: it preserves receipts, batch membership, and exclusions only when both the manifest and question-bank revisions are unchanged, then rechecks every receipt against its question's exact saved revision. If either repository revision changed, the console clears question progress and shows an explicit reset notice. A failed post-save refresh keeps the current local item and marks it dirty, shows no save-success message or commit link, and adds an error explaining that the latest repository state has not been confirmed in the browser. A failed post-attestation refresh does not announce the item as attested or add it to the session ledger.

## Runtime and request limits

- Netlify runs the function on **Node 24**.
- GitHub REST requests declare API version **`2026-03-10`**.
- POST bodies are limited to **128 KiB** and `question_bank.json` reads/writes to **4 MiB**.
- The function declares a Netlify limit of **60 requests per 60 seconds**, aggregated by IP and domain.
- Responses use `Cache-Control: no-store`.
- Same-origin requests are the default. Set `ALLOWED_ORIGIN` only to one exact `http://` or `https://` origin (no path or trailing slash) when the faculty frontend and function require that explicit origin.

## Local browser verification

The browser test uses a synthetic in-memory repository and intercepts `/api/attest`; it does not need or expose production secrets. It does require current built learner sites on ports 4200 (MS3) and 4201 (resident) and the console on port 4202. The resident server is not optional: the Case-of-the-Week tests assert that the resident half of a pair previews against the resident origin.

```bash
# Terminal 1, from the repository root: build and serve both learner sites
bash 13_Faculty_Resources/_automation/site_build/build_and_check.sh res   # builds ms3 too
python3 -m http.server 4200 --directory _build/ms3 &
python3 -m http.server 4201 --directory _build/res

# Terminal 2, from the repository root: serve the console
python3 -m http.server 4202 --directory faculty-console

# Terminal 3, from the repository root: run the focused browser project
cd tests/smoke
npm ci
npx playwright test --project=faculty-console
```

CI uses Node 22. The faculty-console Netlify site remains on its separately tested Node 24 runtime. On this repository, local Node 25 has stalled in Playwright; Node 22 is the verified local fallback.

## One-time setup (≈10 minutes, all in the Netlify + GitHub UIs)

### 1. Create a fine-grained GitHub token
GitHub → Settings → Developer settings → **Fine-grained personal access tokens** → Generate new token:
- **Resource owner:** `jmoss333`
- **Repository access:** Only select repositories → `jmoss333/psychiatry-clerkship`
- **Permissions:** Repository permissions → **Contents: Read and write** (leave everything else "No access")
- **Expiration:** your choice (set a calendar reminder to rotate)

Copy the token once. This is the *only* thing that can write to the repo, so treat it like a password.

### 2. Create the faculty Netlify site
Netlify → **Add new site → Import from Git →** pick `jmoss333/psychiatry-clerkship`, then in the site settings:
- **Base directory:** `faculty-console`
- **Build command:** *(empty)*
- **Publish directory:** `faculty-console`
- **Site URL:** use `https://clerkship-faculty-attest.netlify.app` for the current exact learner framing allowlist
- Functions are auto-detected from `faculty-console/netlify/functions`.

If the console uses a different origin, update the learner site's exact `frame-ancestors` source and redeploy the learner before expecting embedded previews to work. `ALLOWED_ORIGIN` controls API CORS; it does not change the learner framing policy.

### 3. Set environment variables (Netlify → Site config → Environment variables)
| Variable | Value |
|---|---|
| `GITHUB_TOKEN` | the fine-grained PAT from step 1 — the attestation writer until the three App variables below exist; the read-only panels keep using it afterwards |
| `GITHUB_APP_ID`, `GITHUB_APP_INSTALLATION_ID`, `GITHUB_APP_PRIVATE_KEY` | *(ADR-004)* the console's own identity. Set all three (production secrets; the PEM pasted whole) and attestations are written with an installation token minted from the App's key; set none and `GITHUB_TOKEN` writes them. Set some, or a key that does not parse, and every request is `server_configuration` — on purpose |
| `FACULTY_ATTEST_PASSWORD` | a strong shared faculty key |
| `GITHUB_REPO` | `jmoss333/psychiatry-clerkship` *(optional; this is the default)* |
| `GIT_BRANCH` | `attest/pending` *(optional; default)* — the branch attestations commit to |
| `GIT_BASE_BRANCH` | `main` *(optional; default)* — where the rolling pull request lands |
| `ATTEST_ROLLING_PR_AUTOMERGE` | *(optional)* `off` stops the hourly sweep arming auto-merge and bringing the branch up to date; it still opens the PR |
| `STUDENT_SITE_URL` | MS3 learner site to embed *(optional; defaults to `https://une-ms3-psychiatry.netlify.app`)* |
| `RESIDENT_SITE_URL` | resident learner site, used to preview the resident half of a Case-of-the-Week pair *(optional; defaults to `https://mmc-psychiatry-residents-sanford.netlify.app`)* |
| `ALLOWED_ORIGIN` | the exact faculty site origin, e.g. `https://clerkship-faculty-attest.netlify.app` *(optional; tightens API CORS)* |
| `ATTESTER_NAME` | reviewer attribution recorded in `by:` fields and commit messages *(optional; defaults to `Joshua Moss, MD`)* |

Deploy. Open the site, enter the key, and you're attesting.

### Ledger mode (ADR-003) — removed 2026-10-18

The signed-ledger route (`ATTEST_LEDGER=on`) was built dark and removed by decision
`attestation-ledger-removed`; `docs/adr/ADR-003-attestation-ledger.md` keeps the design and the
reasons. Phase 1 removed the build overlay, the `ledger-publish` schedule, the keygen and the
`13_Faculty_Resources/ledger/` folder; phase 2 removed the console's own ledger mode. The console
no longer reads `ATTEST_LEDGER`, `LEDGER_BRANCH`, `LEDGER_SIGNING_KEY` or `LEDGER_BUILD_HOOKS`;
any of them still set in the Netlify environment is ignored and can be deleted. The rolling-PR
route below is the only route.

### Who the console is to GitHub (ADR-004)

Commits are made as `Faculty Attestation Console <faculty@clerkship.local>` either way. What the
three `GITHUB_APP_*` variables change is the *credential* behind them: a GitHub App installed on
this repository alone, whose private key exists only in this site's environment
(`faculty-console/github-app-auth.mjs`). Once the owner adds the `attest/pending` ruleset that
lists the App as its only bypass actor, nobody else — not the owner, not a session — can push
that branch, and GitHub's **Update branch** button on the rolling PR is refused for people. The
hourly sweep does that job, with the App's token (see "The rolling PR no longer depends…"
below). A rolling PR with a `reviewed.json` conflict is resolved by the owner adding themselves to the bypass list for the
duration (`docs/OPERATIONS.md` §6). `docs/adr/ADR-004-console-identity-github-app.md` has the
activation steps and the proof.

### Why attestations do not commit to `main`

`main` is a protected branch (`required_pull_request_reviews`, `enforce_admins: true`), so GitHub
refuses a direct write from anyone — including the repository owner. Between 2026-07-09 and
2026-08-10 the console did exactly that and reported the refusal as *"The repository changed during
this request. Reload and try again."* A 409 reads as a race whether or not it is one, so the failure
looked transient and went undiagnosed for a month.

Attestations therefore commit to `GIT_BRANCH` and reach `GIT_BASE_BRANCH` through **one rolling pull
request**, which the server attempts to open on the first write and reuse thereafter. This is
best-effort housekeeping performed only after the attestation commit succeeds. If GitHub cannot
open or find the pull request, the console keeps the confirmed commit receipt and shows a
**rolling review request needs attention** warning in the session ledger. On the next load, a
`stranded-no-pr` probe carrying the exact branch-head SHA makes one automatic attempt to open or
reuse that rolling request. A failed attempt stays in a persistent `role="alert"` notice with its
stable error code and a **Retry opening PR** button; ordinary preview status cannot erase it. The
attestation must not be repeated. CI still gates every attestation, and protection on `main` is
untouched.

**The rolling PR no longer depends on anyone opening the console again (2026-09-28).** The
post-write attempt above is silent by design, and on 2026-09-28 it left the owner's 08:06 ET
Interview Room re-attestation on `attest/pending` with no PR: both learner sites showed the room as
*pending faculty review* on the first day of a rotation until someone noticed. A scheduled function,
`netlify/functions/rolling-pr-sweep.mjs` (every hour; logic in `rolling-pr-sweep.mjs`), now
asks one question — does `GIT_BRANCH` carry commits `GIT_BASE_BRANCH` does not? — and if so opens the
rolling PR (reopening it under the same title if it was closed) and arms GitHub **auto-merge with a
merge commit**. A PR whose checks already passed cannot take auto-merge, so it is merged directly; a
PR whose checks are failing is left for a person. Since 2026-12-17 `main` merges only a branch that
contains its newest commit, so when anything else has merged in the meantime the sweep also asks
GitHub to merge `main` into the rolling branch, from the exact head it looked at, and the checks run
again. A conflict is refused, logged as `failed:github_422`, and is for a person. It never writes a
file or a signature. Set `ATTEST_ROLLING_PR_AUTOMERGE=off` to keep the PR open for a person to merge.
Its function log carries one content-free JSON line per tick. The daily check that this works
is `bin/check_attestation_delivery.py`, step 2 of `maintenance-release-watch.yml`: page by page, what
is signed against what each learner site shows, naming where anything undelivered is stuck.

Before each write the console **fast-forwards the attestation branch from the base branch, but only
when the branch carries nothing of its own** (`compare(base...branch).ahead_by === 0`). This is the
step with a data-loss failure mode: a branch that has fallen behind holds a stale `reviewed.json`,
and merging it would revert whatever landed on the base since. A branch that is *ahead* holds
unmerged attestations and is left alone here — the sweep's merge of the base into it is what
reconciles the two, and the rolling PR then merges.

Setting `GIT_BRANCH` equal to `GIT_BASE_BRANCH` restores direct writes and skips both the sync and
the pull request. That only works if the target branch is unprotected.

### Branch lag

**What the console reads, and from where.** Loading the console reads four files:

| File | Branch | Why |
| --- | --- | --- |
| `13_Faculty_Resources/reviewed.json` | `GIT_BRANCH` | the attestation **ledger** — the file the console writes |
| `question_bank.json` | `GIT_BRANCH` | written here too, and its blob sha is the question-bank conflict key |
| `13_Faculty_Resources/_automation/site_build/site_manifest.json` | `GIT_BRANCH` | gates which page a question may anchor to; its sha is the qbank conflict key |
| `13_Faculty_Resources/_automation/site_build/shipped_pages.json` | `GIT_BRANCH`, else `GIT_BASE_BRANCH` | the **derived** listing the review queue comes from (ADR-002) |

**Why the derived listing falls back.** On 2026-09-04 five attestations put `attest/pending` five
commits ahead of `main`; later that day a pull request created `shipped_pages.json` on `main`. The
file therefore existed on the base and not on the attestation branch, every console load 404'd
reading it from `attest/pending`, and the console showed *"The console could not load / The
repository request failed. Try again later."* for three days — including the base-lag alarm that
would have named the problem, which nobody could see because nothing loaded.

`shipped_pages.json` is derived: the build regenerates it from every producer, and the console never
writes it. Reading it from the base branch when the attestation branch has not caught up yields
exactly the queue the next merge would produce, so a lagging branch now costs a one-line notice
(*"Review queue derived from `main`; the attestation branch is missing shipped_pages.json — merge
the rolling review request"*) instead of the whole console. The payload says which branch was used
(`shippedPagesSource`, `shippedPagesBranch`) and `shippedPagesRevision` is the blob sha **on that
branch**. `reviewed.json` and `question_bank.json` deliberately do **not** fall back: they are the
ledger and its conflict keys, and reading them from anywhere but the branch the writes land on is
how a merge silently reverts an attestation.

Loading also **fast-forwards the attestation branch when it is only behind**, under the same rule
the write path uses — a branch that is ahead is left alone. Both the freshen and the branch-sync
probe are advisory: if GitHub refuses either, the queue still loads.

### What a review is bound to

Attesting writes a `contentHash` onto the ledger row: the git blob sha of a manifest of the page's
own source files' blob shas plus its `topic_meta.json` record (`facultyReview` removed, so attesting
cannot invalidate its own hash). The rule is defined once and implemented twice —
`13_Faculty_Resources/_automation/attestation_hash.py` and `faculty-console/attestation-hash.mjs`,
pinned byte-for-byte by `tests/attestation-hash-parity.test.mjs`. It exists because until
2026-09-18 a row recorded *who* reviewed and *when*, and nothing at all about **what**: two
agent-authored pull requests rewrote attested pages in September 2026 and every badge stayed green.
Each load recomputes that digest for every reviewed row from **one** recursive git-tree call — no
page content is fetched — and an item whose hash no longer matches reads as **needs review** with
*"Content changed since faculty review on `<date>`; awaiting re-attestation."* A row that carries no
hash yet says so instead (*"No content hash recorded…"*). Reading never rewrites `reviewed.json`;
re-attesting through the console is what rebinds a drifted row to today's text. That is also why
the write path's no-op rule asks about the hash rather than the status: a row that is already
`reviewed` is "nothing to do" only while it is still **bound**, and a drifted or unbound row is
real work — pressing Confirm on one rewrites its `contentHash` and its `at`. If the tree call
fails, or the queue came from the base-branch fallback above (page text and the source list would
then come from two different refs), the load reports `freshness: "unknown"`, banners *"Freshness
unknown — reload"*, and marks **every** reviewed item unverified — a check that could not run
reports that, never "clean". Finally, `branchLag` counts how far `GIT_BRANCH` trails
`GIT_BASE_BRANCH`: a hash compares the page to the ledger row on the *same* branch, so a lagging
branch can be perfectly self-consistent and still be showing text the base moved past, which is why
that banner (*"attest/pending is N commits behind main — sync before re-attesting"*) is separate.

**Fingerprint v2 — citations do not void a signature** (ruling 2026-09-26). Every signature
also records `clinicalHash`: the same manifest over the page's clinical text, with citation
apparatus removed (the exact list is in `attestation_hash.py` above `CLINICAL_FINGERPRINT`). A
row is bound when either hash matches, so a change that only swaps or reformats citations leaves
the page **reviewed** — and the item carries `citationsChanged: true`, which the review rail shows
as *"Citations changed since you signed this page…"*, because the machine citation gate is not
built yet and a fabricated citation is exactly the change #672 made. Computing it needs the page
bytes, so the console reads them only where they can change an answer: pages being signed, and
rows whose v1 hash no longer matches but which carry a `clinicalHash` (cached by blob sha). A
page that cannot be read is signed v1-only (never with an older `clinicalHash`), and on a load
reads as "could not check". A **baseline** press also stamps `clinicalHash` on every signed page
whose text is unchanged since signing, without touching its `at`/`by`. Ledger mode stays v1-only.

**The new error.** A required file that is simply not on the branch now returns `502`
`repository_file_missing` — *"`<path>` is not on branch `<branch>`. Update or merge the rolling
review request, then retry."* — instead of `github_request_failed` / *"try again later"*, which
stays for genuine transport failures.

**Manual recovery.** If the notice or the error appears, or the console reports attestations with no
open review request:

```bash
# Preferred: update the rolling PR's branch from the base (no local clone needed).
gh pr list --repo jmoss333/psychiatry-clerkship --head attest/pending --state open
gh pr update-branch <number> --repo jmoss333/psychiatry-clerkship

# If no rolling PR exists, the console tries once automatically. Use "Retry opening PR"
# after a reported failure (or "Reopen review request" on an older/unversioned response), or:
gh pr create --repo jmoss333/psychiatry-clerkship --base main --head attest/pending \
  --title 'attest: faculty review from the attestation console'

# Or merge the base into the attestation branch locally (merge commit, never squash —
# squashing rewrites the branch and orphans the attestations on it).
git fetch origin
git switch attest/pending && git merge origin/main && git push
```

Merge the rolling pull request with a **merge commit, not a squash**: the console fast-forwards
`GIT_BRANCH` from the base after a merge, and a squash leaves the branch permanently divergent.

> **Do not** put the token or password in the repo, in `netlify.toml`, or in the HTML. Keep both required secrets only in Netlify environment variables.

## Individual medication review

`medications.html` is linked from both console views. It uses the existing faculty
key and authenticated `/api/attest` endpoint. Load saved records, select one card,
read its fields, committed label receipt and exact version pin, source notes and retrieval mappings,
then explicitly confirm the review. Saving returns a commit receipt and reloads
the saved state. Nothing is approved by merely opening the page.

The card is laid out in the order learners read it (`medication-card.mjs`), with resident-depth sections
marked and each review question beside the answer it reveals. Values learners don't see are listed under
"Saved, but not on the learner card". `tests/medication-card.test.mjs` runs the learner page's own model on
every card and fails if that page shows something this one doesn't, so a new section goes here first.

**Next to sign** opens the next card that still needs a signature, in the order of the signing sheet
(`SIGNING_ORDER` in `medications.mjs`; a card not named there comes last). It skips a card that
cannot be signed yet. A signed card comes back when its questions change, or when its label moves to a
version the signature does not cover (`changedSince`; the same rule as the label watch). Like the menu, it only changes which card is open: every box starts unticked.

The server binds confirmation to one exact branch head, complete record and label
receipt and pin. Missing or mismatched pins block approval. Any intervening commit requires reload and a fresh confirmation; it does
not retry an approval automatically. It derives reviewer/date and computes the
existing `reviewedFieldsHash` (J-class fields) and `retrievalHash` (questions and
mappings), writing only the selected record's `facultyReview` on `attest/pending`.
These persisted hashes retain their existing scope, not a claim to hash all label
or card fields. Ledger/direct-write modes are unsupported. Tool/page signatures
remain separate; this action does not rewrite the tool attestation ledger.

The explicit label-evidence confirmation records server-derived `labelEvidence`:
`schemaVersion: 1`, `sourceRevision` (the exact Git head), `setId`, `version`,
`effectiveDate`, and SHA-256 `pinHash` / `receiptHash` of the entire selected
committed pin and receipt using the existing Python-compatible canonical JSON.
The request cannot supply this object. Changing the pin, receipt, card or head
invalidates the loaded confirmation. Existing clinical/retrieval hashes retain
their scope; no existing record is migrated or approved by this code change.

This UI reads committed evidence, not live label surveillance or a Mac-local drift
ledger. Drift consumers must require matching evidence for the relevant newer
label; neither `lastReviewed` nor a receipt for an older version clears an
obligation. Missing, legacy or stale evidence must keep the obligation outstanding.
Deploy this writer together with the separately reviewed detector correction;
the writer alone does not repair a date-only consumer. Clinical drafts still need
separate content delivery, real faculty confirmation and normal review/release.

## Security notes

- **Token scope is the blast radius.** A fine-grained PAT limited to this one repo with Contents-only access means a leaked token can, at worst, edit files in this repo — not touch your other repos or account.
- **The key is a shared secret**, checked server-side in constant time before a POST body is read. It is appropriate only for a small trusted faculty group.
- **Attribution is server-derived, not self-asserted.** The reviewer label comes from the `ATTESTER_NAME` environment variable; any `attester` field in a request body is ignored, so a browser cannot freely edit the recorded identity. This still does not prove *which person* used the shared key — if verified per-person attribution is required, replace the shared key with institutional SSO or OAuth (or per-person keys mapped to names) before treating the label as an identity record.
- **A console URL is never a credential.** The only query parameter the console writes or reads is `?item=<key>`, and the link is rebuilt from the selected item key alone rather than edited in place, so the faculty key, the short-lived review token, and the reviewer label cannot be carried in it. An `?item=` value is only ever compared against loaded item keys — it is never written into the page, so an unknown or hostile value produces one fixed notice and the default selection.
- **Framing is exact-origin only.** Both built learner sites set `frame-ancestors 'self' https://clerkship-faculty-attest.netlify.app` (the resident build inherits the header from the MS3 build it is copied from) and intentionally omits `X-Frame-Options`, because `SAMEORIGIN` would block that named cross-origin console. There is no wildcard. A different console origin requires an explicit learner-policy change and learner redeploy; `ALLOWED_ORIGIN` and `STUDENT_SITE_URL` do not expand the framing allowlist. The faculty console itself remains non-embeddable with `frame-ancestors 'none'` and `X-Frame-Options: DENY`.
- **Question-bank concurrency is branch-atomic.** Every question-bank write attempt captures one branch-head Git object ID, reads both the bank and manifest from that exact snapshot, compares the manifest's normalized 40- or 64-hex object ID with the loaded value, and checks exact per-item revisions. It builds the new commit from that parent and advances the branch with a non-forced reference update. If any commit changes the branch in between, the proposed question-bank commit does not reach the branch; the server either safely retries from the new snapshot once or returns a conflict. Missing or changed manifest state also becomes a safe conflict, while other upstream failures retain their generic error handling.
- **Audit trail:** every successful mutation is a Git commit. Page/tool writes and individual question actions submit one selected item; a batch submits only its visibly checked, receipt-bearing questions, and the server revalidates each one. Attestation messages retain the server's compatible count-and-reviewer format, while a question draft-save message names its item. The Git diff records the exact changed entries. Git history is durable, but the server-derived reviewer label retains the shared-key identity limitation above.

## After it's live: remove the on-site attestation tools

Once you've confirmed the console works end-to-end, the two attestation tools can be deleted from the student build (`review-attest.html`, `qbank-attest.html`) — remove them from `site_manifest.json` (`tools`), from the `nav` in `build_deploy.py`, and from the `_required`/copy lines. That change is intentionally **not** bundled here so the console can be verified first.

*Joshua Moss, MD | Psychiatrist*

### Evidence review

`/evidence.html` uses the same faculty key and `/api/attest?view=evidence` authentication.
It compares changed source passages with exact question explanations and distractor
feedback. Lexical flags are possible contradictions, never clinical verdicts. The
screen displays current main-branch teaching beside the scan's original wording.

Decisions are separate from attestations. Each disposition binds to the immutable
packet revision, source-report commit, and the current main-branch teaching revision, independently of the decision branch. An edit
invalidates a previous disposition. `needs-edit` and `defer` remain pending; faculty
use the ordinary console to edit and attest, then reassess whether current teaching
needs further change. Incomplete scans cannot resolve a packet.

Decision commits use `attest/evidence-review` and a rolling PR in both ledger modes;
they never write `reviewed.json`, clinical content, or the attestation ledger.
Attribution is server-controlled. If the report branch or required records cannot
be read, the screen is unavailable rather than claiming an empty review queue.

### Evidence inbox review order

The evidence screen keeps every packet visible and derives ordering in the browser; it does not change packet revisions, clinical content, or saved faculty decisions. Incomplete scans, missing coverage, unavailable mappings, and changed/removed teaching come first. Next are possible contradictions whose quoted teaching contains a listed safety-related term, other possible contradictions, related changes, then resolved/superseded history. Distinct question IDs and reading paths determine reach (duplicate fields do not inflate it); ties use oldest observation then packet revision. Missing observation dates are flagged and sort first within equal priority/reach.

`evidence-priority.mjs` contains the explicit keyword rules. These are workflow hints, not a validated clinical risk score: they can miss clinically important changes and flag contextual or historical language. Source titles and question stems alone cannot trigger the safety label. Faculty still checks the complete source and current teaching. Adding terms changes triage only, never clinical approval.
