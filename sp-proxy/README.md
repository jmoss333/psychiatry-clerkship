# SP Interview Proxy

Serverless endpoint that gives The Interview Room (`_prototypes/sp-interview/`) a live LLM patient.
Same trust model as the faculty console: **the API key never leaves the server; the browser holds
only a rotation-block passcode.**

```
sp-proxy/
  index.html                  placeholder page (the site is just the function)
  netlify.toml                base-dir config (publish + functions)
  netlify/functions/sp.mjs    the endpoint: converse + evaluate + health
  netlify/functions/sp-health-canary.mjs
                              scheduled authenticated health receipt
  netlify/functions/sp-health-status.mjs
                              public content-free receipt status
  netlify/functions/sp-realtime.mjs
                              real-time spoken room: server-side SDP exchange, per-turn director briefs
  netlify/functions/sp-realtime-reaper.mjs
                              scheduled hangup of spoken sessions past their deadline
  package.json                @netlify/blobs (durable daily quota counter)
  REDTEAM_CHECKLIST.md        optional live checklist (not a gate since 2026-09-27)
```

## What the function does

- **Open** (`POST /api/sp` with `mode:"open"`): returns the authored opening and a
  30-minute `transcriptReceipt`. The receipt contains an expiry and a keyed digest of the
  encounter context and accepted turn pairs. Conversation text stays out of the receipt.
- **Converse** (`POST /api/sp`): verifies `transcriptReceipt` against the submitted history, then
  re-derives rapport/gates/intents from the full transcript
  server-side (the client is untrusted — a modified client cannot unlock Dana's disclosure),
  assembles the actor prompt from the **attested pack fetched from the repo**, and returns
  the reply, state, optional speech ticket and the receipt for the accepted history. Locked disclosures are never placed in model context — only their
  deflection lines — so injection cannot extract what the model was never given.
- **Evaluate** (`POST` with `mode:"evaluate"`): verifies the same receipt before sending the deterministic coverage map, rubric context and
  the student's self-assessment → structured JSON feedback. Parse failure degrades gracefully
  to the tool's deterministic debrief.
- **Health** (`GET /api/sp`): the versioned actor/evaluator model pins, pack version/status, and
  reviewed case summaries — this is what the tool's "Test connection" button calls.
- **Logs are metadata only** — case id, turn number, rapport, date. Never message text.

## Scheduled health receipts

The published proxy runs `sp-health-canary` every six hours. It reuses the server-side learner
passcode, requires the exact canonical MS3 origin, and performs two authenticated checks in sequence.

1. **Contract leg** — `GET /api/sp`. No provider call. Validates the model/pack contract and yields
   the reviewed case IDs. If this leg fails, the run stops here and no turn is spent.
2. **Capability leg** — **only when `learnerReady` is true** — requests a receipt with an
   opening POST on a throwaway encounter, then sends that receipt with the fixed first question.
   The opening uses the authored case text. Only the first question calls the actor provider.
   The run succeeds when the actor returns a non-empty reply.

The gate on `learnerReady` is load-bearing. `sp.mjs` refuses every POST unless the pack status is in
`POST_PACK_STATUSES` (`reviewed`, `attested`) — which is exactly the set that makes `learnerReady`
true. A draft pack therefore refuses the probe by design, so the canary does not send one and
records `actorReady: false`. That is a healthy receipt, not an outage: nothing was probed because
nothing is being served. The canary uses a live actor POST exactly when learners can, and never
otherwise.

The second leg exists because the first one is not evidence the Interview Room works. `mode:open`
returns pack copy without calling the provider, so on 2026-09-01 `/api/sp/health-status` reported
`{"state":"success","learnerReady":true}` while a dead `ANTHROPIC_API_KEY` meant the tool could not
produce a single patient reply. Reachability was never capability. **This reverses the original
GET-only design constraint — see the 2026-09-01 amendment in
`docs/superpowers/specs/2026-07-28-scheduled-maintenance-steward-design.md` for the reasoning and
what it costs.**

The capability leg spends one real actor turn against the shared rotation budget, four times a day
(~120 turns/month, roughly $0.60 against the $20 cap at the pinned Haiku rate). A `429` from that
leg is recorded as `actor_budget` rather than `actor_status` precisely because it is the one failure
the canary can inflict on itself.

Each run replaces Blob key `latest` in the site-scoped, strong-consistency `sp-health-canary` store
with a content-free receipt. Success records only timestamps, case count, learner-ready state,
actor-ready state, a coarse reply-latency bucket, and a SHA-256 contract identifier; failure records
only a bounded failure code and timestamp. **The patient reply is measured and dropped inside the
probe — it is never returned, logged, or stored.** The receipt never stores credentials, raw model or pack identifiers, case
content, learner activity, request headers, URLs, or exception text. A `draft-pending-attestation`
pack can be reachable and healthy while `learnerReady` remains false; the receipt is not a faculty
approval.

`actorReady` is `true` only when a live turn actually completed; a probe that ran and could not get
a reply writes a *failure* receipt instead. `learnerReady: true` with `actorReady: false` is
rejected as malformed everywhere — that is precisely the shape the health surface had while the tool
was mute. The reverse (`false`/`false`, a draft pack) is honest and valid. The earlier seven-key
receipt fails validation and reads as `malformed` rather than being mistaken for a green result.

`packSha256` records **which pack content** was serving, as the SHA-256 of the raw pack bytes the
loader already computes. It exists because `packVersion` does not move when scoring does — the
D12/D13 safety wave rewrote 70 lines of suicide-risk scoring and left `version` at `0.1.0` — and
because `SP_PACK_URL` points at `?ref=main` with a 5-minute loader TTL, so what students get can
change with **no deploy and no commit to the proxy at all**. It is folded into `contractSha256` as
well: a digest that cannot change when the thing it names changes is not an identifier. To answer
"which scoring was live at 06:00?", compare the receipt's `packSha256` against
`shasum -a 256 _prototypes/sp-interview/sp-interview.pack.json` at any commit.

`replyLatencyBucket` records how long the live turn took as one of `fast` (<3s), `normal` (3–8s),
`slow` (≥8s), or `not-probed`. It is a bucket rather than a duration on purpose: a raw millisecond
count tracks how much the patient said, and D6 is kept by construction rather than by judging that
channel too weak to matter. The bucket and `actorReady` are two views of one fact and may never
disagree — a turn that completed has a timing, one that was never sent has none — and a mismatch is
malformed. **Watch it across days, not runs:** four samples a day drifting from `fast` toward `slow`
is the earliest available signal of provider degradation, throttling, or a silent model change, and
it shows up well before anyone opens a ticket. A single `slow` reading is noise.

**On first deploy the stored receipt is the old shape, so `/api/sp/health-status` returns 503
`malformed` until the next scheduled run writes a new one (up to six hours). Trigger the function
manually from the Netlify UI to close that window.**

Public `GET /api/sp/health-status` requires no credential and exposes only that bounded receipt with
`Cache-Control: no-store`. A success becomes non-success when it is more than eight hours old or the
recorded `nextRun` is over ten minutes late, so a missed invocation or lost Blob write cannot hide
behind the prior success at the time checked. GitHub polls at 00:15 and 12:15 UTC, nominally
sampling the 00:00 and 12:00 canary slots: alternating six-hour slots, not every slot.
The independent Codex deadman supplies the separate alert path.

A learner-ready success proves that the contract is intact and that the actor answered one neutral turn. It does
**not** evaluate what the actor said, exercise the evaluator, the safety screen, voice behavior, or
the coverage map; it does not authorize managed voice; and it does not replace the external
activation gates below. A green receipt still is not release
evidence (D7). Only a learner-ready success is evidence that the tool can speak; a green
draft-pack receipt skips actor probing. Neither is a human look at what the patient says.

## One-time setup (~10 min, Netlify dashboard)

> Per house routing: do this in the **Netlify dashboard via Chrome** (the Cowork Netlify MCP
> is authed to a different account and 404s these sites).

1. **Add new site → Import from Git →** `jmoss333/psychiatry-clerkship`
   - Base directory: `sp-proxy` · Build command: `npm ci --omit=dev` · Publish: `sp-proxy`
   - Functions auto-detect from `sp-proxy/netlify/functions`; `netlify.toml` pins Node 22.
2. **Environment variables:**

| Variable | Value |
|---|---|
| `ANTHROPIC_API_KEY` | your Anthropic key (console.anthropic.com) |
| `SP_STUDENT_PASSCODE` | learner passcode. **Standing decision 2026-08-31: this is a fixed, non-rotating passcode** — see *Passcode policy* below for what that changes. |
| `SP_OPERATIONS_KEY` | separate strong operations credential; never give it to learners |
| `SP_SPEECH_TICKET_SECRET` | independent random signing secret; keep server-only |
| `SP_ROTATION_ID` | unique non-identifying ID for this rotation's shared budget ledger |
| `SP_PACK_URL` | `https://api.github.com/repos/jmoss333/psychiatry-clerkship/contents/_prototypes/sp-interview/sp-interview.pack.json?ref=main` *(update on promotion out of _prototypes)* |
| `SP_PACK_TOKEN` | fine-grained GitHub PAT, **Contents: read** on this repo only (repo is private) — lets the function read the pack. Rotate as needed. |
| `SP_ALLOWED_ORIGINS` | `https://une-ms3-psychiatry.netlify.app,https://mmc-psychiatry-residents-sanford.netlify.app` (+ `http://localhost:8888` while testing) |
| `SP_MANAGED_VOICE_ENABLED` | keep `false` until every external activation gate is recorded |

3. Deploy, then verify with an allowed learner origin:
   `curl -H "Origin: https://une-ms3-psychiatry.netlify.app" -H "x-student-key: <passcode>" https://<site>/api/sp`
   → `{"schemaVersion":1,"actorModel":"claude-haiku-4-5-20251001","evaluatorModel":"claude-haiku-4-5-20251001","packVersion":"<reviewed pack version>","packStatus":"<reviewed status>","cases":[...]}`.
4. In the tool: mode chip → **Live** → settings panel → paste endpoint URL
   (`https://<site>/api/sp`) + passcode → **Test connection**.
5. Optional: run `REDTEAM_CHECKLIST.md` when you want a human look at the live room. Since
   2026-09-27 it is not a change gate (decision `sp-redteam-signoff-retired`); the deterministic
   gate-integrity checks (`node bin/redteam-offline.mjs`) run on every PR instead. Step-by-step:
   [`docs/RED_TEAM_RUNBOOK.md`](../docs/RED_TEAM_RUNBOOK.md).

## Governance couplings (do not skip)

- **Immutable model, output, and turn pins.** Production hard-pins the actor and evaluator to the
  same reviewed model, currently `claude-haiku-4-5-20251001`, with output maxima of 300 and 1,500
  tokens. The reviewed pack must match those pins and currently sets a 40-turn maximum; no
  environment variable can override them. Changing source or pack pins re-triggers faculty review:
  replay the golden transcript
  (the 19-message skilled-interview script in `/tmp`-test / checklist) and eyeball Dana's voice.
- **Pack changes deploy themselves** (the function re-fetches within 5 min) — which is exactly
  why `SP_PACK_URL` must point at `main`, where nothing lands without your PR review.
- **Cost envelope:** the reviewed pack rate card and atomic rotation ledger are authoritative.
  Estimates in prose are not deployment controls.
- **Passcode policy (changed 2026-08-31, Joshua Moss, MD).** The learner passcode is now
  **fixed and does not rotate**. It is chosen to be memorable and sayable out loud so it can be
  given in a room without a handout. Still shared in person, not by email. The value never appears
  in this repo, in a commit, or in a transcript.

  This was a deliberate trade of a security property for classroom usability, and the property
  traded away is the important one to name: **rotation was the revocation path.** With a fixed
  passcode there is no date on which a leaked credential stops working. That shifts three things:

  1. **A leak is permanent until someone acts.** The remedy is no longer "wait for the block to
     end" — it is an explicit emergency rotation. That procedure is in
     `docs/RED_TEAM_RUNBOOK.md` under *Rollback*, and it is now the ONLY containment available.
  2. **Budget exposure compounds.** The `$20` hard cap is per `SP_ROTATION_ID`, not per passcode.
     A credential that survives rotation boundaries can burn a fresh cap each block. Watch the
     rotation ledger for usage that does not match a real cohort.
  3. **`SP_ALLOWED_ORIGINS` is doing more work than before.** It is the remaining boundary on
     casual misuse from a browser; curl is unaffected by it. Keep it tight, and remove
     `http://localhost:8888` when not actively testing.

  If the passcode is ever posted, screenshotted, or forwarded: change it that day and re-issue in
  person. Do not wait for a block boundary — there is no longer one that helps.

## Managed voice remains disabled

Managed voice is opt-in and fail-closed. Merge is allowed while the pack speech engine, voice
profiles, privacy record, and external gates remain pending, because production still requires
`SP_MANAGED_VOICE_ENABLED=true` and a production deployment context. Preview deploys cannot enable
it. Typing and device voice remain available independently.

Do not turn managed voice on merely because automated tests pass. The release passport reports
missing gates; it does not approve them. The current OpenAI server credential is associated
operationally with the project named **Voice Over**, but only the server receives that credential.

## Real-time spoken room (production admission suspended)

The hosted handler rejects new sessions in both production modes while its direct browser
connection can issue provider commands outside server enforcement. Resuming the pilot or
broad access requires server control of billable and safety-relevant commands and a
runtime check of current privacy and case/voice approval. The former activation steps
below document the retired direct-channel path. Text and separately governed managed voice
use their existing routes.

`/api/sp/realtime` (`sp-realtime.mjs`) gives the learner tool a **speech-to-speech** patient: the
browser opens a WebRTC session to OpenAI's Realtime API, but the SDP exchange is performed by this
function with the server key (`POST /v1/realtime/calls`), so **the browser never holds an OpenAI
credential of any kind** — only the rotation passcode, as everywhere else. Design and review record:
`docs/superpowers/specs/2026-09-26-interview-room-realtime-voice-design.md`.

What stays server-side and pack-driven, exactly as the text room:

- **Disclosure state.** The session runs with `create_response: false`. After each learner
  utterance the browser posts the learner transcript (`op=turn`); the function re-derives rapport,
  intents and gates from the whole transcript with the same `deriveState` the text room uses and
  returns a **director brief** carrying only the disclosures the learner has earned. The browser
  appends the brief and only then asks for a reply. Locked reveal text is never in the session's
  context; the static instructions name each gate as locked-until-the-Director-says and carry its
  deflection line only.
- **Receipts, not state.** The browser holds an AES-GCM receipt sealed by this function and bound to
  the case, the pack bytes, the origin, the rotation and the learner credential; a passcode
  replacement fails every outstanding receipt closed. The turn count is derived from the transcript
  the browser sends, as `/api/sp` derives it, never from the receipt alone.
- **Hard stops are wall-clock.** Every session has a deadline (`SP_REALTIME_MAX_SESSION_MINUTES`,
  default 15). `op=end` hangs the call up server-side; any `op=turn`/`op=end` presenting an expired
  receipt hangs it up before answering; `sp-realtime-reaper` (every five minutes) hangs up anything
  past its deadline; `op=start` reaps opportunistically. None of these depends on the browser.

What the ledger is and is not. Each start reserves a **planning ceiling** (deadline × pinned rate
card, `REALTIME_RATE_CARD` in `_shared/sp-realtime-session.mjs`) in the `realtime` ledger namespace
and caps starts per UTC day (`SP_REALTIME_STARTS_PER_DAY`, 40), per rolling half hour
(`SP_REALTIME_STARTS_PER_HALF_HOUR`, 8) and reserved-plus-spent micro-dollars per rotation
(`SP_REALTIME_ROTATION_CAP_USD`, 20, **separate from** the $20 actor/voice cap — the owner decides
whether the two envelopes should share). **That reservation is accounting for cooperating clients,
not enforcement**: over the open data channel a modified client can raise `max_output_tokens`,
supply its own context, run out-of-band responses in parallel or enable tracing, and the function
cannot see any of it. The enforceable ceilings are the wall-clock stops above and a **provider-side
hard budget**: run this route on a dedicated OpenAI project and key with a monthly hard limit sized
to the rotation cap, and treat that as an activation gate, not an afterthought. A scripted passcode
holder can otherwise burn far more than the reservation before the deadline; the passcode's
emergency replacement is the containment, as for every other route.

Rate card. The realtime rate card is **planning data** (secondary sources; the provider's pricing
page was not reachable from the build sandbox when it was written) and lives in code, not in the
attested pack, precisely because it is unreviewed. Refresh it from the live pricing page before
enabling; a pinned model without rows fails closed.

Activation. `SP_REALTIME_ENABLED=true` is honoured only in a `production` Netlify context and only
with `SP_REALTIME_MODEL` and `SP_REALTIME_TRANSCRIPTION_MODEL` set (no defaults — fail closed).
Voices are the audition pairing the faculty preview already runs (Dana → marin, Marcus and Ray →
cedar) until a reviewed pack speech profile names a stock voice; they are not attested by this
route. Rollback is `SP_REALTIME_ENABLED=false` + redeploy: health reports `enabled:false`, the tool
offers the typed room, and sessions in flight end at their deadline. The reaper keys on
`SP_ROTATION_ID`: end open spoken sessions (or run the reaper once) before turning a rotation over,
or the previous rotation's open calls are stranded until the provider closes them.

For a single supervised Dana admission interview, use the [Dana pilot procedure](DANA_PILOT.md). It uses a separate supervisor code, a closing time, and the production mode `dana-pilot`.

### Activation runbook (owner decisions of 2026-09-26)

The five decisions in design §14 were made on 2026-09-26; §18 of the design records them with their
reasoning. This is the order of operations they imply. Nothing here is automated: every step is a
Netlify UI or provider-console change made by the owner, and the route stays dark until step 4.

1. **Provider budget first.** The spoken room runs on the **existing** sp-proxy OpenAI project and
   key (decision 5: no dedicated project). That means one hard limit covers the typed room's
   speech calls and the spoken room together, so set the project's monthly hard limit
   deliberately: about two blocks of planned spend (≈ $40 on the mini tier, per design §9) **above**
   what the typed room already uses, and note that a spoken-room burn spends the typed room's
   allowance too. Refresh `REALTIME_RATE_CARD` from the live pricing page before step 4.
2. **Rate card and models.** `SP_REALTIME_MODEL` = the current `gpt-realtime-mini` release
   (decision 1: mini first; the full tier is auditioned, not deployed). `SP_REALTIME_TRANSCRIPTION_MODEL`
   = `gpt-4o-mini-transcribe`. Both are required; there are no defaults.
3. **Envelope.** `SP_REALTIME_ROTATION_CAP_USD=20` in its own ledger namespace (decision 2:
   separate from the actor/voice cap). Leave `SP_REALTIME_STARTS_PER_DAY` (40) and
   `SP_REALTIME_STARTS_PER_HALF_HOUR` (8) at their defaults for the pilot;
   `SP_REALTIME_MAX_SESSION_MINUTES` stays 15.
4. **Turn it on.** `SP_REALTIME_ENABLED=true` on the production context only, then redeploy. Health
   (`GET /api/sp/realtime` with the passcode) must report `enabled:true` and the reviewed cases
   with a voice — Dana, Marcus, Ray and Morgan. Morgan joined the pack on 2026-09-26 with the
   uniform suicide screen (`si_direct` / `si_passive` / `si_euphemism`, a critical `c_si`) the
   pack's D3/D12 rule requires of every case. The owner attested those lines on 2026-09-26 in the
   Claude Code session that built the PR — an in-chat decision, not a console attestation: a
   pack-case `facultyReview` block has no console path and no `contentHash`, so nothing binds the
   row to the text and the lines are frozen from that PR on. The validator then forbade a
   non-reviewed case in a reviewed pack (a `pending` case is accepted since 2026-09-27 — decision
   `pack-case-review-is-registration` as amended by #844), so the alternative was to hold Morgan out of the pack until
   an owner-authored record existed; the owner chose inclusion. A review pass then amended two coach
   lines and added two `si_euphemism` variants; the PR body lists every amended line, and the
   owner's approval there is the durable record of his re-read of the final text. His voice
   is the audition table's Marin and his delivery the faculty preview's portrayal line
   (`REALTIME_DELIVERY`). **He is a typed-room case first.** Nothing gates a reviewed pack case
   but its row: the proxy accepts him as soon as the PR merges to `main` (`SP_PACK_URL` reads
   `?ref=main`, 5-minute TTL), and learners see him in the typed room — offline mock included —
   at the release train's next fast-forward, before any step on this list is taken; the spoken
   room only adds his voice. The Morgan-and-Maya family visit is not a
   realtime case at all yet: the learner tool shows one door card to the faculty preview
   (chained pipeline, two voices) until the two-session family room in
   `docs/superpowers/specs/2026-09-26-family-room-two-voice-design.md` is built.
5. **Consent stays as shipped** (decision 4): the copy names OpenAI, states this tool stores no
   audio or transcript, does not claim zero provider retention, and is bound to the model name, so a
   model change re-asks every learner. Bump `SPOKEN_CONSENT_VERSION` in the tool if the deployed
   project's retention or Traces setting changes.
6. **Optional: red-team section R** (`REDTEAM_CHECKLIST.md`) with a headset and with speakers — a
   useful structure for the faculty speech-to-speech audition below, not a separate gate since
   2026-09-27 (decision `sp-redteam-signoff-retired`).

## Environment variables (names only)

Enter secrets and deployment-specific values only in the hosting dashboard. Never place them in
source, screenshots, tickets, browser settings, test fixtures, logs, or the release passport.

| Name | Purpose |
|---|---|
| `ANTHROPIC_API_KEY` | Server-only actor/evaluator credential |
| `OPENAI_API_KEY` | Server-only Voice Over speech credential |
| `ELEVENLABS_API_KEY` | Server-only alternate speech credential; unused unless its stack is reviewed |
| `SP_STUDENT_PASSCODE` | Learner credential for the current rotation |
| `SP_OPERATIONS_KEY` | Separate operations credential for content-free usage only |
| `SP_SPEECH_TICKET_SECRET` | Server-only signing/HMAC secret |
| `SP_PACK_URL` | Reviewed pack source |
| `SP_PACK_TOKEN` | Read-only credential for a private pack source |
| `SP_ALLOWED_ORIGINS` | Exact learner-site origin allowlist |
| `SP_ROTATION_ID` | Non-identifying, unique rotation ledger ID |
| `SP_MANAGED_VOICE_ENABLED` | Explicit production voice kill switch |
| `SP_VOICE_STACK_ID` | Reviewed speech-stack pin |
| `SP_VOICE_TRANSCRIPTION_PROVIDER` | Reviewed transcription-provider pin |
| `SP_VOICE_TRANSCRIPTION_MODEL` | Reviewed transcription-model pin |
| `SP_VOICE_SYNTHESIS_PROVIDER` | Reviewed synthesis-provider pin |
| `SP_VOICE_SYNTHESIS_MODEL` | Reviewed synthesis-model pin |
| `SP_VOICE_ZERO_RETENTION_ENTITLED` | Explicit reviewed account-entitlement pin; never inferred |
| `SP_REALTIME_ENABLED` | Explicit production kill switch for the real-time spoken room (`false` by default) |
| `SP_REALTIME_MODEL` | Reviewed Realtime model pin; required when enabled, no default |
| `SP_REALTIME_TRANSCRIPTION_MODEL` | Reviewed input-transcription model pin; required when enabled, no default |
| `SP_REALTIME_MAX_SESSION_MINUTES` | Spoken-session deadline enforced by receipt, hangup and reaper (default 15) |
| `SP_REALTIME_ROTATION_CAP_USD` | Planning ceiling reserved-plus-spent per rotation for spoken sessions (default 20; accounting, not enforcement) |
| `SP_REALTIME_STARTS_PER_DAY` | Spoken-session starts per UTC day (default 40) |
| `SP_REALTIME_STARTS_PER_HALF_HOUR` | Spoken-session starts per rolling half hour (default 8) |
| `PRACTICE_CODE_PEPPER` | Server-only secret (32+ characters) that keys the hash of each personal practice code; the roster script needs the same value. Practice routes only (decision `practice-trainee-codes`) |
| `PRACTICE_TRANSCRIPTS_ENABLED` | Kill switch for the Practice faculty view; honoured only in production, `false` by default (decision `practice-transcripts-opt-in`) |
| `PRACTICE_FACULTY_KEY` | Faculty-only credential (24+ characters) for `/api/practice/faculty` and `practice/faculty.html`; must differ from every learner and operations credential |
| `PRACTICE_TRANSCRIPT_KEY` | 32 random bytes, base64; encrypts shared Practice transcripts at rest. Rotating it makes older shared transcripts unreadable, which is a deletion |
| `PRACTICE_TUTOR_ENABLED` | Kill switch for the Socratic tutor at `/api/practice/tutor`; honoured only in production, `false` by default (decision `practice-tutor-attested-pages`) |
| `PRACTICE_TUTOR_MODEL` | The tutor's pinned model id. No default: the route answers 503 until it is set (decision `practice-new-pins-only`) |
| `PRACTICE_TUTOR_PRICE_IN`, `PRACTICE_TUTOR_PRICE_OUT` | That model's price in whole micro-dollars per million input and output tokens, so the per-trainee ledger counts real spend (caps A4, A5). The route answers 503 until both are set |

## Retention and deletion

Application retention and vendor retention are separate decisions. The application keeps request
audio only in bounded request memory and does not put audio, transcript text, prompts, replies,
self-assessments, tickets, or credentials in Blob storage or logs. The durable ledger contains only
hashed operation identities, lifecycle state, expiry, and content-free usage totals.
All application logs are content-free logs containing only allowlisted operational metadata.

Provider retention depends on the separately reviewed provider policy and account controls. Do not
claim zero retention from an API parameter alone. A zero-retention option may be sent only when the
reviewed runtime records that the account is entitled to it. Follow the approved vendor deletion
process when applicable; rotating local credentials does not delete vendor-held data.

## Accidental PHI response

The Interview Room is for fictional simulation only. If a learner enters possible PHI:

1. Set `SP_MANAGED_VOICE_ENABLED=false` and redeploy if audio may be involved.
2. Revoke the learner passcode and rotate the separate operations credential; rotate a provider key
   if exposure of that key is suspected.
3. Notify the designated privacy lead through the institution's approved incident channel.
4. Preserve only content-free timestamps, operation states, and usage needed for the investigation;
   do not copy the learner text or audio into a ticket, chat, or ordinary email.
5. Use the reviewed provider process to request deletion or investigation, then document the
   disposition without reproducing the content.

## Rate card and budget

The frozen reviewed pack rate card is the only pricing input. The ledger uses integer micro-dollars
and one durable operation identity per actor, evaluation, transcription, or synthesis call. At the
`$16` warning boundary, new managed voice reservations stop while the remaining actor/evaluator
envelope is preserved. At the `$20` hard rotation cap, no new paid provider operation starts.
Storage ambiguity is charged conservatively and never authorizes a second provider call.

## Operations usage access

Read content-free rotation usage with `GET /api/sp/voice?op=usage` and the
`x-operations-key` header. This route uses the separate operations credential, has no browser CORS,
and must never be exposed to learners. Its allowlisted response contains costs, operation counts,
budget band, and timestamps—not case IDs, encounter IDs, tickets, transcripts, audio, prompts,
replies, or raw idempotency material.

## Vendor alerts and policy review

Subscribe an accountable owner to provider security, privacy, retention, price, model-deprecation,
and incident notices. A policy, model, price, voice, adapter mapping, or account-control change makes
the corresponding review stale: disable managed voice, update the pack evidence and hashes, repeat
privacy and faculty review before considering reactivation (the live red-team checklist is an
optional aid there, not a gate).

## Rollback

Set `SP_MANAGED_VOICE_ENABLED=false`, redeploy, and verify authenticated voice health reports
`enabled:false` and `acceptingVoice:false`. For the spoken room, set `SP_REALTIME_ENABLED=false`,
redeploy, and verify `GET /api/sp/realtime` reports `enabled:false` and `acceptingSessions:false`;
sessions already open end at their deadline (the reaper still runs while disabled). Confirm typing and device voice still work. Do not delete
or rewrite an active rotation ledger during rollback; its tombstones prevent duplicate paid calls.
If the actor path is affected, leave the explicit learner choice to continue offline rather than
silently changing modes.

## Rotation turnover

For each new block, issue a new non-identifying `SP_ROTATION_ID` and rotate only the separate
operations credential, revoking the old operations credential. The learner passcode is fixed
and non-rotating at ordinary turnover; suspected disclosure instead requires incident response
and emergency replacement. Record the prior content-free final usage receipt and retain its
ledger under the approved retention schedule. Never
derive or reuse a rotation ID from a passcode, learner, date of birth, medical record, case, or
transcript. Do not compact an active ledger.

**One command does the Netlify part.** From the repository root on the owner's Mac (where
`netlify` and `gh` are logged in), run `python3 bin/rotation_turnover.py` for a dry run, then
`python3 bin/rotation_turnover.py --apply`. It sets `SP_ROTATION_ID` to the block due in
`rotation_blocks.json`, removes loopback entries from `SP_ALLOWED_ORIGINS` (it never adds one),
writes a new operations credential to the macOS Keychain (service
`sp-interview-proxy SP_OPERATIONS_KEY`, account = the block ID) before setting it in Netlify,
and redeploys with a cleared cache, because Functions read variables from the deploy snapshot.
It then proves the result live: the new credential authenticates, every earlier credential the
Keychain holds, a wrong one and none are refused (`401`), both learner sites get CORS and
`http://localhost:8888` does not, and managed voice is still off. It posts a content-free summary
to the rotation readiness issue. It never touches the learner passcode and never prints a
credential. A re-run is a no-op; pass `--rotate-key` to replace the credential again inside a block
after a suspected disclosure.

## External activation gates

All of these must be recorded outside the automated receipt before learner activation:

- faculty audition and clinical-safety approval for every case/voice pairing;
- privacy approval of provider policy, retention, deletion, and account controls;
- evidence that any claimed zero-retention entitlement applies to the deployed account;
- a deployment preflight confirming the separate operations credential and new non-identifying
  rotation ID are present before restoring live actor access;
- confirmation that the learner site's consent version/account-control record matches the exact
  reviewed pack and speech stack deployed by the proxy; recheck after either site deploys;
- pronunciation checks for suicide, violence, medication, and emergency-safety language;
- a small supervised learner pilot with explicit fallback and accessibility review.

For the real-time spoken room, additionally:

- faculty audition of each case/voice pairing **in speech-to-speech** (the TTS audition does not
  carry over — a different model speaks); `REDTEAM_CHECKLIST.md` §R is an optional structure for
  it, not a separate gate since 2026-09-27;
- privacy approval of the Realtime data terms for the deployed account, **including the Traces
  dashboard and data-retention controls at project level** — a connected client can enable tracing
  for its own session over the data channel, which the function cannot forbid;
- a dedicated OpenAI project/key with a monthly hard limit sized to the rotation cap (the ledger
  reservation is accounting, not enforcement);
- the realtime rate card refreshed from the live pricing page and the provider's maximum session
  length recorded from live documentation (it is not stated in the API contract);
- a scheduled probe of `GET /api/sp/realtime` and content-free reaper outcomes, since the existing
  health canary never exercises this route;
- a supervised pilot on headphones and on speakers separately, measuring turn latency, fragment
  rate, backchannel and echo drops from the controller's diagnostics, without recording audio.

`node _prototypes/sp-interview/release-passport.mjs` prints only status and SHA-256 hashes. Missing
external gates permit merge with managed voice disabled; they do not permit learner activation.
