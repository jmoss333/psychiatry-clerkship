# Scheduled Maintenance Operations

This is the operator index for the repository's scheduled checks. The checks observe,
validate, retain bounded evidence, and route decisions to people. Maintenance receipts
and digests do not retain clinical teaching content. Surveillance evidence may retain
complete normalized text for authoritative public sources explicitly configured as
`full_text`, plus bounded change excerpts; `signal_only` sources remain hash-only. It
never includes PHI, patient data, learner identity, or credentials. The checks
do not edit clinical teaching content, attest or approve it, close review issues, rotate
credentials, enable managed voice, or invent rotation dates.

See also [Curriculum Surveillance](../surveillance/README.md), the
[Git and Netlify deployment plan](../GIT_AND_DEPLOY_PLAN.md), and the Interview Room
[red-team checklist](../../../sp-proxy/REDTEAM_CHECKLIST.md).

## Activation and clocks

GitHub and Netlify cron expressions are UTC. A GitHub schedule is active only when its
workflow file is on the repository's default branch; a branch-local cron is not an active
schedule. Until merge, any external status report must call it `pending_merge`.

The operational handoff specifies one consolidated Codex heartbeat, daily at 08:30
`America/New_York`. Monday rotation-readiness and first Tuesday policy/provider/evidence
(including Zotero) work run conditionally inside that heartbeat, not as separate schedules.
It is controller-managed, not a repository job: verify its definition and next-run time
in Codex before reporting it active. Daylight-saving changes preserve the local time.

## Schedule and evidence matrix

All maintenance and surveillance GitHub artifacts in this matrix are retained for 90
days, the repository-supported ceiling. The existing CI smoke artifact remains 14 days.

| Check | Cadence | Workflow or home | Artifact and retention |
|---|---|---|---|
| Interview Room contract and conditional actor canary | Every 6 hours, `0 */6 * * *` | Netlify `sp-health-canary` | Blob store `sp-health-canary`, key `latest`; not a GitHub artifact |
| Interview Room receipt monitor | Every 12 hours at minute 15, `15 */12 * * *` | `maintenance-sp-health-monitor.yml` | `maintenance-sp-health-${{ github.run_id }}` — 90 days |
| Autonomous queue runner | Daily 04:40 UTC, `40 4 * * *` | `maintenance-queue-runner.yml` | `maintenance-queue-runner-${{ github.run_id }}` — 90 days |
| Production release train | Daily 09:05, 15:05, and 21:05 UTC, `5 9,15,21 * * *` | `production-release-train.yml` | `production-release-train-${{ github.run_id }}` — 90 days |
| Production learner canary | Daily 09:20 UTC, `20 9 * * *` | `maintenance-production-canary.yml` | `maintenance-production-canary-${{ github.run_id }}` — 90 days |
| Internal workflow heartbeat | Daily 10:45 UTC, `45 10 * * *` | `maintenance-heartbeat.yml` | `maintenance-workflow-heartbeat-${{ github.run_id }}`, `maintenance-stranded-prs-${{ github.run_id }}`, `maintenance-automation-branch-prs-${{ github.run_id }}` — 90 days each |
| Clean-room release rehearsal | Sunday 08:00 UTC, `0 8 * * 0` | `ci.yml` | `smoke-test-results-${{ github.run_number }}` — 14 days |
| Tests about to expire | Sunday 05:20 UTC, `20 5 * * 0` | `maintenance-expiring-tests.yml` | `maintenance-expiring-tests-${{ github.run_id }}` — 90 days |
| Faculty governance digest | Monday 12:30 UTC, `30 12 * * 1` | `maintenance-governance-digest.yml` | `maintenance-governance-${{ github.run_id }}` — 90 days |
| Stranded faculty attestations | Monday 12:30 UTC, with the governance digest | `maintenance-governance-digest.yml` | `maintenance-governance-${{ github.run_id }}` — 90 days |
| Evidence and operations review | First day monthly 13:00 UTC, `0 13 1 * *` | `maintenance-monthly-review.yml` | `maintenance-monthly-${{ github.run_id }}` — 90 days |
| Rotation readiness | Daily 13:15 UTC, `15 13 * * *` | `maintenance-rotation-readiness.yml` | `maintenance-rotation-${{ github.run_id }}` — 90 days |
| Link surveillance | Monday 06:00 UTC, `0 6 * * 1` | `surveillance-link-monitor.yml` | `surveillance-link-monitor-${{ github.run_id }}` — 90 days |
| Citation surveillance | Monday 07:00 UTC, `0 7 * * 1` | `surveillance-citations.yml` | `surveillance-citation-monitor-${{ github.run_id }}` — 90 days |
| Evidence watch (PubMed + openFDA) | Monday 08:00 UTC, `0 8 * * 1` | `surveillance-evidence-watch.yml` | `surveillance-evidence-watch-${{ github.run_id }}` — 90 days |
| Guideline surveillance | First day monthly 06:00 UTC, `0 6 1 * *` | `surveillance-guideline.yml` | `surveillance-guideline-monitor-${{ github.run_id }}` — 90 days |
| Resource intake | On demand only | `surveillance-resource-intake.yml` | `surveillance-resource-intake-${{ github.run_id }}` — 90 days |
| Consolidated external deadman and conditional reviews | Daily 08:30 America/New_York; Monday rotation and first-Tuesday policy/evidence work inside the same run | Controller-managed Codex heartbeat; verify current status | Notify only when actionable; no repository artifact |

## State meanings

- `ready`: the automated gate found no action that its contract treats as blocking.
  It is not clinical approval or proof of every hosted control plane.
- `review`: the run succeeded but queued a human or faculty decision. Automation may
  update a rolling issue, but it has not approved the underlying material.
- `blocked`: required evidence is invalid, unavailable, unsafe, stale, or failed. Do
  not release or advance the affected workflow on the strength of that receipt.
- `configuration_required`: no authoritative rotation block is configured. This is
  intentionally quiet and creates no daily issue; a faculty-provided date and opaque
  ID are required.
- `pending_first_run`: the exact current workflow blob was recently activated and no
  qualifying scheduled run exists yet, within that workflow's freshness allowance.
  It is temporary grace, not success. It becomes `missing` and blocks when grace expires.

### Release-train protective holds

Every release-train run uploads one small, content-free receipt bound to its exact Actions
run ID. When the spend tripwire deliberately holds a scheduled publish, the receipt records
the observed and projected learner/account deploy counts, both budgets, and the first future
configured train slot that would fit **if no additional billable deploys occur**. The internal
heartbeat copies that bounded object into the exact failed workflow row as `protectiveHold`.
That annotation distinguishes a working cost guard from broken deployment code; it does not
turn the failed run green or claim that publication is guaranteed at the projected time.

The heartbeat accepts the annotation only when the artifact name, embedded run ID, workflow,
outcome, counts, budgets, and timestamps validate against the exact latest qualifying failed
run. Missing, expired, duplicate, mismatched, or malformed evidence leaves the row as an
ordinary `failed` release-train row with no `protectiveHold`. Never infer a protective hold
from a log message alone, and do not retry or change configuration merely because the projected
slot has not arrived; inspect the named run and any deploys added since `observedAt` first.

## Gate versus exit code

**A receipt can read `blocked` on a job that exited green, and that is correct.**
`gate` records every reason a row is not clean — it is the full record and never
narrows. The exit code answers something narrower: *is any of this mine?*

Each steward declares one thing, `DELEGATED_STATES` in its own module, naming the
states another watcher already owns; `receipt_summary.classify` subtracts those,
plus the healthy and the merely-not-yet-fresh (`DEFERRED_ROW_STATES`), and the
steward exits non-zero on whatever is left. Anything unrecognised counts as its
own, so a state added later goes red rather than passing in silence.

- **Workflow heartbeat** delegates `failed` to `automation-failure-escalation.yml`,
  **but only for the workflows that escalation actually watches**. A watched
  workflow that fired exactly on schedule and then failed is that escalation's
  rolling issue, not a heartbeat failure — the heartbeat's subject is whether the
  schedule still fires at all. When it defers, it says so on stderr and names where
  the rows are tracked, so a green run is never a silent one.
- **Interview Room monitor** and **stranded-PR monitor** delegate nothing
  (`frozenset()`): nothing else watches the proxy or auto-merge, so everything they
  see is theirs. The empty set is a deliberate declaration, not an omission.

Operator consequence: when triaging a red steward, read its **first stderr line**,
which names the rows that actually stopped it. Do not infer the exit code from
`gate` in the artifact — for the heartbeat the two legitimately differ, and its
receipt records the distinction in an additional `pulse` field.

### A delegation is a claim, and claims get checked

Naming a watcher does not make it watch. The escalation's `workflow_run` trigger
covers every `maintenance-*` and `surveillance-*` workflow **and nothing else**,
while the heartbeat also watches `ci.yml` for the Sunday clean-room release
rehearsal. From #531 until 2026-09-09 a scheduled CI run that fired on time and
failed was handed to a watcher that had never been listening: heartbeat green,
escalation silent, failing release rehearsal visible nowhere.

So `classify` takes a second restriction — which **rows** may be handed off, not
just which states — and `ci.yml` failures stay the heartbeat's own. The pairing is
re-derived from both YAML files by `DelegationHandoffTests`, which resolves each
watched filename to the `name:` the escalation matches on and checks it **both
ways**: narrowing the escalation's list fails the test, and so does widening it
past what the heartbeat still keeps.

Operator consequence: a red heartbeat naming `ci.yml:failed` is correct and is
nobody else's. If you ever want that row escalated instead, the escalation must
first learn to watch CI — and because `ci.yml` also runs on every pull request,
that needs a `github.event.workflow_run.event == 'schedule'` guard or the rolling
issue fills with ordinary red PRs.

## Local operator checks

Run from the repository root. These commands keep generated reports under `/tmp`; the
production and status probes use the public network. The heartbeat additionally requires
`GITHUB_REPOSITORY` and `GITHUB_TOKEN` to be exported through a secure shell and a
full-history checkout of the current default branch. Never print or paste a token.

```bash
python3 13_Faculty_Resources/_automation/maintenance/validate_scheduled_workflows.py \
  > /tmp/scheduled-workflow-validation.txt 2>&1

python3 13_Faculty_Resources/_automation/maintenance/production_canary.py \
  --config 13_Faculty_Resources/_automation/maintenance/maintenance_config.json \
  --source-sha "$(git rev-parse HEAD)" \
  --out /tmp/release-twin.json

node 13_Faculty_Resources/_automation/maintenance/governance_digest.mjs \
  --out-json /tmp/governance-digest.json \
  --out-md /tmp/governance-digest.md

python3 13_Faculty_Resources/_automation/maintenance/monthly_review.py \
  --out-json /tmp/monthly-review.json \
  --out-md /tmp/monthly-review.md

python3 13_Faculty_Resources/_automation/maintenance/rotation_readiness.py \
  --config 13_Faculty_Resources/_automation/maintenance/rotation_blocks.json \
  --out-json /tmp/rotation-passport.json \
  --out-md /tmp/rotation-passport.md

python3 13_Faculty_Resources/_automation/maintenance/sp_health_monitor.py \
  --out /tmp/sp-health-monitor.json

python3 13_Faculty_Resources/_automation/maintenance/workflow_heartbeat.py \
  --repo-root . \
  --out /tmp/workflow-heartbeat.json
```

`maintenance_issue.py` is deliberately not a local inspection command: it has no dry-run
mode and creates or updates GitHub issues. Let the reviewed workflow call it. Surveillance
collector and offline-fixture commands are in the
[surveillance runbook](../surveillance/README.md#local-operator-runs).

## Internal heartbeat provenance

First-run grace is tied to the exact current workflow, not merely to a cron string. From
a full-history default-branch checkout, the heartbeat first confirms that parsed `HEAD`
contains the expected cron, records the workflow's Git blob SHA, and walks the path's
first-parent history. The activation commit is the oldest commit in the current contiguous
suffix with that exact blob. Any workflow-byte change starts a new activation window even
when the cron is unchanged.

A completed scheduled run qualifies only when:

- its created and updated timestamps are not earlier than activation;
- the activation commit is an ancestor of the run's head SHA; and
- the workflow blob at the run head exactly equals the activation blob.

Missing or malformed Git, YAML, ancestry, blob, or Actions API proof produces a blocking
provenance state. This prevents an older run with the same cron but different permissions
or steps from satisfying the current workflow. The run head SHA is used for this proof but
is not serialized into the bounded heartbeat receipt.

## Interview Room health path

Netlify runs `sp-health-canary` every six hours at `0 */6 * * *`. It reuses the
server-only learner passcode for one authenticated `GET /api/sp` contract check and,
only when `learnerReady` is true, one live actor `POST /api/sp`. That POST spends one
actor turn against the shared rotation budget; the canary never invokes evaluator,
speech, transcription, or synthesis. It replaces strong-consistency Blob key
`sp-health-canary/latest` with a bounded, content-free receipt; prompts and replies
are not retained. The public credential-free
`GET /api/sp/health-status` response is `Cache-Control: no-store`.

GitHub checks that status every 12 hours at minute 15 (`15 */12 * * *`): nominally
00:15 and 12:15 UTC, sampling the 00:00 and 12:00 canary slots. It samples alternating
six-hour slots, not every slot. A success blocks if it is more than eight hours old or
if `nextRun` is more than ten minutes late; missing, malformed, failed, and unavailable
receipts also block. These freshness checks detect stale or lost receipts when polled,
but do not provide continuous coverage of intervening slots.

The public receipt is the alert surface, not the only operational proof. After a deploy,
pack/model change, credential rotation, or forced canary failure, inspect Netlify's
`sp-health-canary` scheduled-function invocations and logs. Confirm the expected six-hour
slots and that failure logs contain only `event`, `state`, and an allow-listed
`failureCode`. Apply red-team check D6 to both a success and a forced failure. A green
learner-ready receipt proves the authenticated contract and one bounded actor reply,
not evaluator behavior, the safety screen, voice behavior, clinical quality, privacy
approval, or release readiness. A non-learner-ready success does not prove actor capability.
Neither replaces the full red-team checklist or faculty/privacy activation gates.

## Production cache and integrity contract

For both learner sites, the daily canary requires:

- `/`: HTTP 200 HTML; `Cache-Control` includes `public`, `max-age=0`, and
  `must-revalidate`; valid CSP; `X-Content-Type-Options: nosniff`; and
  `Referrer-Policy: strict-origin-when-cross-origin`.
- `/nav.json`: HTTP 200 JSON; the same `public, max-age=0, must-revalidate`
  contract; a non-empty section/item structure with non-empty `t`, `f`, and `k`.
- `/search-index.json`: HTTP 200 JSON; `public, max-age=86400`; schema version 1,
  non-empty documents/postings, matching `n`, and consistent document frequencies.
- every unique `served: true` media path in `media_manifest.json`: request
  `Range: bytes=0-511`; accept only HTTP 200/206 with an allowed media content type,
  `public, max-age=604800`, exactly 512 prefix bytes, and
  `Content-Range: bytes 0-511/<full length>` where the full length is greater than 512.
  Reject Git LFS pointer prefixes.
- each media response: one non-empty quoted strong `ETag` (never `W/`). The receipt
  hashes sorted `path|full length|ETag|prefix SHA-256` records, so the strong ETag
  represents drift outside the downloaded prefix.

The release twin contains hashes, counts, URLs, and the expected SP contract. Hashes are
identifiers, not faculty approval and not proof that an authenticated Netlify deploy is
current.

## Review issue lifecycles

Governance and monthly workflows upload evidence first. On `review` or `blocked`, the
router creates or updates at most one open issue using a fixed ownership marker; `ready`
creates or updates nothing. Rotation creates or updates one issue per validated opaque
block ID only for `due` or `overdue`; `configuration_required`, `not_due`, `active`, and
`complete` create nothing. Ambiguous marker matches fail closed. Routers search only open
issues, so a persistent condition may create a new issue after a person closes the prior
one; automation itself never reopens or closes it.

Automation never closes these issues, records a faculty decision, edits clinical
content, or writes attestation. Faculty review the linked run and artifact, make any
separately reviewed content/registry change, record attestation through the authoritative
faculty path, and close the issue manually when the work is genuinely complete.

Surveillance uses a separate rolling branch and PR. A collector emits findings plus an
explicit checked-source list, syncs idempotent issues and dated reports, rebuilds status
from live issue truth, uploads the run artifact, and publishes generated state to
`automation/surveillance-inbox`. The rolling branch helper rejects every path except:

- `13_Faculty_Resources/_automation/surveillance/history/**`
- `13_Faculty_Resources/_automation/surveillance/STATUS.md`
- `13_Faculty_Resources/_automation/surveillance/status.html`

It never pushes to `main`. An existing open or closed surveillance fingerprint is
deduplicated; automation does not comment on, reopen, or update that issue. Guideline
findings can open a separate attestation-routed proposal PR, but faculty remain the
authority for the edit, review stamp, and issue closure.

## Failure escalation

The watched maintenance and surveillance workflows report completion to
`automation-failure-escalation.yml`
(`workflow_run`), which folds the event into one rolling issue,
`automation: scheduled job failures`, under the marker
`<!-- automation:failure-escalation -->`. The body lists each failing workflow, its
consecutive-failure count, the run link, and the first error line. A successful non-queue
workflow flips its failing row to recovered and resets the count.

For the exact workflow `Maintenance — Autonomous Queue Runner`, a successful run must
also supply `outcome.txt` from its queue artifact: only `did-work` can recover that
workflow's failing row. `nothing-to-do` is idle/neutral and cannot recover a prior failure;
a missing or unrecognized outcome (including unreadable evidence) is unverified. Both
leave the prior failing row unchanged. Workflow recovery does not resolve older branches
without PRs; the independent branch steward below continues to report them.

It shares no code path with `maintenance_issue.py` on purpose — the escalation has to keep
reporting when that path is the thing that broke. State round-trips through a JSON block in
the issue body, so the escalation depends on nothing but GitHub itself, and a malformed body
degrades to an empty state rather than wedging the job.

The same rule applies here as everywhere else: **automation records recovery but never
closes the row.** A person closes it once the underlying job is genuinely healthy. This is
enforced, not merely documented — `validate_scheduled_workflows.py` rejects an issue-closing
command in any scoped workflow, and `tests/maintenance/test_escalation_issue.py` asserts that
no input produces a close decision.

## A pushed branch with no pull request

The independent `automation_branch_prs.py` steward runs inside the internal heartbeat,
even when the other checks fail. It uses GitHub GET only and owns exact
`automation/surveillance-inbox` plus the queue grammar imported from
`queue_pr_fallback.py`: `automation/queue-[a-z0-9][a-z0-9-]{0,63}-YYYY-MM-DD`.
Other automation names are not rendered. Its bounded, content-free receipt lists
`missing_open_pr` for each owned branch without an exact same-repository open head;
an open draft counts, but closed/merged PRs and same-named fork heads do not.
Any incomplete, ambiguous, malformed, over-limit, or inaccessible evidence produces
state `unavailable`, `gate=blocked`, and exit 2, never an empty healthy result.
Missing-PR rows also block with exit 2. The steward never opens or closes PRs or issues,
never edits or merges them, and never deletes branches; resolution remains human after
reviewing the exact branch and its evidence. This receipt is separate from the queue
publication fallback below, which can create or update its own issue.

The queue runner pushes its branch and *then* asks GitHub to open the draft pull request.
Those two operations do not share a permission. `contents: write` covers the push; opening
a pull request is additionally gated by **Settings → Actions → General → Workflow
permissions → Allow GitHub Actions to create and approve pull requests**, which no workflow
file can grant itself. With that box off, `gh pr create` is refused:

```
pull request create failed: GraphQL: GitHub Actions is not permitted to
create or approve pull requests (createPullRequest)
```

Before `queue_pr_fallback.py` the refusal simply killed the step, leaving the branch on the
remote carrying completed, verified work with nothing anywhere saying why it had no pull
request. Four consecutive scheduled runs failed that way (2026-09-10 … 2026-09-13); two
orphan branches survived it and one needed its pull request opened by hand days later.

The fallback folds the refusal into one marker-owned rolling issue,
`automation: queue branch pushed without a pull request`, under
`<!-- automation:queue-branch-without-pull-request -->`, listing each branch, its task, how
many nights it has recurred, the verbatim refusal, and a **pre-filled compare URL** so a
person resolves a row in one click. Filing an issue works precisely because `issues: write`
is an ordinary workflow permission — it is not gated by the setting that just refused the
pull request, which is the whole reason this report can exist.

**It does not turn the run green.** The workflow's job is to deliver a reviewable draft pull
request; delivering half of that is not a pass, and reporting success over the half that
worked is the failure `docs/SILENT_SHRINK_CHECKLIST.md` is a list of. The refused step stays
red, so the heartbeat and the escalation deadman go on seeing the truth; this issue carries
the detail neither of them can. Classification is subtractive — a refusal the module does
not recognise is reported verbatim as `unknown`, never dropped.

`tests/maintenance/test_queue_pr_fallback.py` executes the workflow's own `run:` bodies
against a fake `gh`, because every defect this exists for lived in a path nobody ran until
04:40 UTC. That is how the truncation bug in the decision handoff was found: the module
appends to `--output`, so a file that is not truncated yields `create\nupdate` and an issue
number with a newline in it.

## Rotation configuration and manual boundary

`rotation_blocks.json` accepts only an opaque ID, ISO start/end dates, and
`planned`, `active`, or `completed`. The following are synthetic format examples only;
never copy their dates into the live config unless an authoritative faculty source
confirms them:

```json
{
  "schemaVersion": 1,
  "blocks": [
    {
      "id": "rot-2026-hx-a1b2c3d4e5f60718",
      "startsOn": "2026-08-10",
      "endsOn": "2026-09-20",
      "status": "planned"
    },
    {
      "id": "rot-2027-hx-1a2b3c4d5e6f7081",
      "startsOn": "2027-01-04",
      "endsOn": "2027-02-14",
      "status": "planned"
    }
  ]
}
```

Never add a name, email, learner/institution ID, assignment, patient information, or a
secret. A human must supply the authoritative dates and non-identifying ID. The
learner passcode is fixed and non-rotating at ordinary block turnover; only the separate
operations credential rotates then, performed by an authorized operator. An incident
involving suspected disclosure requires separate incident response, including emergency
learner-passcode replacement when appropriate.
Before the new block, preserve the prior content-free usage receipt and run the Interview Room
red-team checklist and golden transcript. Do not put credential values in git, issues,
artifacts, chat, or logs. Managed voice remains disabled until all required external
faculty and privacy gates are recorded.

GitHub's monthly report compares the red-team receipt's pack hash and timestamp with the
canonical SP pack and its latest Git change: this is **pack-versus-red-team recency**.
GitHub cannot prove the hosted deploy. The external Codex deadman, using authenticated
Netlify metadata, separately compares the receipt with the latest SP deploy
timestamp/commit: this is **deploy-versus-red-team recency**. Neither check substitutes
for faculty attestation.

## Updating workflow pins or contracts

Third-party actions must stay at an approved immutable full commit SHA. Every literal
`uses:` line must retain its semantic tag comment such as `# v7`; whole-step YAML aliases
for remote actions are intentionally forbidden because one aliased source line cannot
provide a semantic tag for every parsed `uses` occurrence.

For an intentional update:

1. Verify the upstream release and immutable commit, then update `PINNED_ACTIONS` and
   `PIN_TAGS` in `validate_scheduled_workflows.py`.
2. Update every literal workflow occurrence and its tag comment. Update the validator's
   expected job IDs, step inventory, commands, permissions, cadence, or artifact rules
   when the intended semantics changed.
3. Load the edited workflow with the validator's GitHub-compatible typed loader and
   recompute its canonical `_contract_digest`; review the parsed semantic diff before
   replacing only that file's `EXPECTED_WORKFLOW_CONTRACT_DIGESTS` value. The projection
   keeps `true`/`false` and null typed, preserves `on` as a string, coerces action inputs
   as the runner does, and rejects duplicate keys and legacy sexagesimal values. Pin
   comments are checked separately from the digest.
4. Update the exact expectations in `tests/maintenance/test_scheduled_workflows.py`, then
   run the scheduled-workflow unit tests and validator. Never weaken the contract to make
   an unrelated runner or account failure green.

A rebase that leaves the parsed workflow unchanged does not require a new typed contract
digest. A semantic workflow change does. A comment-only workflow change does not alter
that digest, but it does alter the exact Git blob used by heartbeat activation; every
literal action line must still pass its separate semantic-tag check.

## Pause and resume

For a temporary GitHub pause, open **Actions**, choose the exact workflow, use its
overflow menu to **Disable workflow**, and record the owner, reason, and expected resume
date. Do not delete the cron as a pause mechanism. Re-enable from the same menu, run one
manual dispatch when safe, and confirm a fresh artifact before clearing the pause.
Do not disable `ci.yml` merely to pause its Sunday rehearsal: that would also disable the
PR and push safety gates. Pause that schedule only through a separately reviewed workflow
change.

For a Codex heartbeat, open Codex Automations, choose the exact automation, and pause it.
On resume, re-check its prompt, `America/New_York` cadence, read-only scope, notification
policy, and next-run time. A paused or unavailable controller must be reported honestly;
it does not make the repository checks green.

The Netlify scheduled canary has no repository runtime pause switch. To pause it, remove
the scheduled-function export through a reviewed SP-proxy change and deploy, preserve the
latest bounded receipt and invocation evidence, and coordinate the GitHub receipt monitor
and external deadman so their expected blocking state is explicit. To resume, restore the
schedule through review, deploy, confirm a fresh six-hour invocation and receipt, and run
the required success/failure log check plus red-team checklist. Never delete or invalidate
a credential merely to simulate a pause.

## Netlify production deploy health

`bin/check_netlify_deploy_health.py` runs inside the daily production canary and is the
alarm for a deploy FREEZE — the failure mode a liveness crawl cannot see, because a site
whose builds are all failing keeps serving its last good publish. That is what happened on
2026-08-31, when the GitHub-LFS budget was exhausted and every production deploy failed for
a day and a half with both learner sites still up.

Netlify's own alarm for this is a per-site "Deploy failed" email, and it stopped being
usable the moment any site used a build-ignore rule: Netlify records a SKIP as a failed
deploy, state `error`, message `Canceled build due to no content change`. From 2026-09-03
the repository resolved that by never skipping (`ignore = "/bin/false"` everywhere), which
kept the email honest and cost about $110/month, because a Netlify production deploy is 15
credits (~$0.10) flat while build minutes, deploy previews, branch deploys and cancelled
deploys are not metered at all. Since 2026-09-10 the satellites skip no-op builds again
(`site_build/netlify_ignore_scoped.sh`) and this tool carries the alarm.

Reading the result:

| Receipt `status` | Meaning | Action |
| --- | --- | --- |
| `success` | No non-benign production failure in the lookback window | none |
| `failed` | A real failed production deploy, or a deploy state this tool does not recognise | read `findings`, open the deploy in Netlify |
| `skipped` | `NETLIFY_AUTH_TOKEN` is not set, so nothing was read | add the repository secret; **the alarm is not armed until you do** |
| `undetermined` | The API was unreachable or unparseable (exit 2) | re-run; if it persists, treat it as an outage, not a pass |

`skipped` exits 0 by design — a daily steward that goes red for a missing secret trains
everyone to ignore it — so `skipped` is what to look for when asking "is this actually
watching anything?". An unrecognised deploy state is a FINDING rather than silence, so
Netlify adding a state surfaces as noise rather than as a quiet gap in coverage.

Per-site notification settings that must match this arrangement: keep "Deploy failed" ON
for `une-ms3-psychiatry` and `mmc-psychiatry-residents-sanford` (they still always build,
so the email never fires on a no-op); turn it OFF for `sp-interview-proxy`,
`clerkship-faculty-attest` and `psychiatry-workforce-tour`.

### The preview gate (since 2026-09-25)

The same daily run also runs `bin/check_preview_gate.py`: every Netlify preview that
`main`'s ruleset REQUIRES must be one its site can actually build. On 2026-09-25 #802 moved
the learner sites' production branch to `release`. Netlify builds a PR preview only when the
PR's base is the production branch or a branch-deploy branch, so PRs into `main` stopped
getting learner-site previews while the ruleset still required them. Every PR sat blocked for
seven hours with all its own checks green. Nothing flagged it: production was fine, and the
ruleset had not changed.

It checks two things, independently:

| Check | What it reads | Rings when |
| --- | --- | --- |
| Settings (predictive) | the committed ruleset fixture + each site's Netlify settings | a required site cannot build a preview for a PR into `main`: previews off, builds stopped, linked elsewhere, or `main` is neither its production nor a branch-deploy branch |
| Evidence (symptom) | the deploy records this run already paged | a PR got previews on the sibling sites more than an hour ago but has none (in any state) on a required site |

A finding fails the canary step exactly like a failed production deploy; the receipt's
`previewGate` section names the site, the check it strands, and the fix. The usual fix is
free: Netlify → the site → Branches and deploy contexts → Branch deploys → add `main`
(previews and branch deploys cost 0 credits). Its `--self-test` runs in `bin/verify.sh` and
also fails any push whose ruleset requires a preview from a site missing from `SITES`.

## Operator response

When a gate fails, preserve the artifact, identify whether the evidence is repository,
public-production, or authenticated-control-plane evidence, and route the smallest
human action. Do not treat unrelated CI noise as proof that the named check failed, and
do not treat a local green check as proof that production recovered.
