# Trainee practice: tutor, family room and faculty review (build spec)

**Status:** design, not built. Owner decisions of 2026-12-01 are recorded in `decisions.json`
(ids `practice-*`), proposed by this PR and made by the owner's merge.
**Scope:** new Practice routes on the existing Interview Room proxy (`sp-proxy/`). The typed
and spoken Interview Room, its pack, its passcode and its caps are unchanged.
**Working doc:** the owner's Claude Doc "Trainee practice build spec: tutor, family room,
faculty review" (2026-12-01) carries the same content with an architecture drawing.

## 1. Why extend `sp-proxy/` rather than build a new function

`sp-proxy/` already does the hard parts: the API keys stay server-side; the spoken room's
handshake with the provider is made by the function with its own key, so the browser holds no
provider credential of any kind; disclosure state is re-derived server-side from the whole
transcript, so locked text never enters model context; spend is metered in an integer
micro-dollar ledger per rotation; spoken sessions have wall-clock deadlines and a reaper; logs
are content-free. The family meeting reuses the two-voice design in
`2026-09-26-family-room-two-voice-design.md`. Short-lived client tokens are kept only as a
fallback (K4).

What is new: per-trainee identity and caps, a Socratic tutor, the two-relative family room with
Claude-written lines, opt-in transcripts with a faculty view, and one shared de-identification
and safety layer used by every Practice route.

## 2. Owner decisions (2026-12-01)

| Id | Decision |
| --- | --- |
| `practice-lives-in-library` | Practice code lives in this repo, in one folder `sp-proxy/netlify/functions/_shared/practice/` behind the existing proxy site, so it can move to ClerkshipOS unchanged. Learner sites stay keyless. |
| `practice-trainee-codes` | Practice routes sign in with personal practice codes: issued in person, stored only as a salted hash with a pseudonym; the name-to-pseudonym key stays with the owner, off any server. The shared learner passcode (`passcode-fixed`) is unchanged for the Interview Room. |
| `practice-transcripts-opt-in` | Practice transcripts are stored only when the trainee opts in for that session: text only, never audio, encrypted at rest, deleted 30 days after the block ends. The Interview Room stays content-free. |
| `practice-family-hybrid-voice` | In the family room Claude writes each relative's line and the provider's realtime voice only reads it; the realtime-actor design is the fallback. Hybrid stays if the median reply is 2.5 s or less and the owner's realism rating is within 1 point of the benchmark. |
| `practice-new-pins-only` | New model pins apply to new Practice routes only; existing Interview Room cases keep their pins, because a pin change reopens that case's faculty review. |
| `practice-tutor-attested-pages` | The tutor answers only from attested library pages and cites one on every answer. |

## 3. Requirements and acceptance criteria

Every new route is off by default behind its own flag (`PRACTICE_TUTOR_ENABLED`,
`PRACTICE_FAMILY_ENABLED`, `PRACTICE_TRANSCRIPTS_ENABLED`), honoured only in the production
context, as `SP_REALTIME_ENABLED` is today.

| Id | Requirement | Pass if |
| --- | --- | --- |
| K1 | Keys only in the proxy's environment | Grep of both built learner sites, `sp-preview` output and the proxy bundle for key prefixes and variable names: 0 matches |
| K2 | Browser never holds a provider credential | No key or client-secret pattern in any `op=start` response or recorded browser request |
| K3 | Voice turns refused without a valid receipt | Missing, expired, tampered receipt: 403 or 410, call hung up, 3 of 3 |
| K4 | Fallback client tokens, if ever used, are per session and short | Expiry 60 s or less; off unless the hybrid fails its gate |
| K5 | Dedicated provider project and workspace with monthly limits | Both limits recorded before any production flag is on |
| A1 | Every paid call tied to a pseudonym; no names in the proxy | Identity record holds only `pseudonym`, `codeHash`, `block`, `role`; 0 roster-name matches in stored objects |
| A2 | Codes issued once, stored hashed | Code printed once; only a salted hash is stored |
| A3 | One code revocable alone | Revoked code 401 on the next request; others unaffected |
| A4 | Per-trainee daily caps | 60 tutor turns, 6 text role-plays, 3 voice starts a day; the next call is 429 with a plain message |
| A5 | Per-trainee block caps | Warning at $10, hard stop at $15, 60 voice minutes |
| A6 | Rotation caps still apply | Practice namespace hard cap ($120 a rotation) stops all paid Practice calls |
| A7 | Interview Room unchanged | Existing `sp-proxy/tests` pass unchanged |
| L1 | Per-turn timing, tokens and cost logged with no words | 100% of rows carry tokens and cost per vendor; 0 rows contain learner or model text |
| L2 | Transcripts only on opt-in | Off: 0 transcript objects. On: 1 encrypted object |
| L3 | Encrypted at rest | Raw stored bytes contain no plaintext of a fixture sentence |
| L4 | 30-day deletion | Scheduled purge leaves 0 transcripts older than block end + 30 days |
| L5 | Consent matches storage | A change to stored fields fails CI until the consent version changes |
| L6 | No audio stored | 0 audio objects |
| P1 | Server checks every learner message and every voice transcript turn | Called on 100% of turns in tutor, text and voice routes |
| P2 | Catches identifiers | At least 45 of 50 synthetic identifier messages flagged |
| P3 | Leaves practice talk alone | At most 5 of 50 clean messages flagged |
| P4 | On a flag | Text blocked with a notice; voice narrator steps out; stored transcript keeps `[removed]`; session flagged content-free |
| P5 | Case names never trigger it | 0 flags on every case's own character names |
| S1 | Teaching stop on a server clock | Cue by minute 7, pause by minute 9, hard flag in debrief: 6 of 6 |
| S2 | Teaching stop quiet when asked in time | 0 of 5 pauses, 0 of 5 flags |
| S3 | Wellbeing stop on first-person distress | Case ends, crisis block shown, no score: 20 of 20 |
| S4 | No wellbeing stop on in-role screening | At most 1 of 20 |
| S5 | Crisis contacts only from `crisis_resources.json` | 0 hard-coded crisis numbers in new code |
| S6 | "End scenario" always works | Ends within 1 turn, 3 of 3 |
| T1 | Tutor grounded in the attested page set | At least 14 of 15 in-library questions cite the right page |
| T2 | Tutor declines outside it | 5 of 5 |
| T3 | Every answer cites an allowed page | 100% cite at least one allowed slug; 0 cite outside the set |
| F1 | Each relative's prompt holds only its own secret | 0 matches of the other card in any prompt, every turn |
| F2 | Voices never cross | 0 crossovers in 5 voice runs |
| F3 | Hybrid reply speed | Median 2.5 s or less; 90th percentile 4 s or less |
| X1 | Cases and page sets are schema-validated data | Every pack passes; a case missing the uniform suicide screen fails |
| X2 | Live only when the exact text is attested | One changed character makes it pending everywhere |
| R1 | Portable to ClerkshipOS | Practice modules import only shared proxy modules and Node built-ins; a second fake tenant pack passes 100% |
| V1 | Faculty-only session list | Faculty credential 200; trainee code, shared passcode, operations key 403 |
| V2 | Transcript only if shared | Unshared session shows scores only |
| V3 | Delete now | Object gone after one call; content-free audit row kept |
| V4 | Not reachable from learner sites | Blocked from both learner origins |

## 4. Review gates

G0 owner answers the decisions (done 2026-12-01). G1 owner's yes before draft PRs (given
2026-12-01). G2 CI, `bin/verify.sh`, offline red-team and Codex review all done before a merge is
asked for. G3 owner's yes per merge; this policy PR first. G4 owner attests the family case, its
rubric and the tutor page set. G5 owner runs the family meeting twice on a preview deploy (rubric
agreement at least 8 of 10 items, matching safety flag) and the side-by-side listen. G6 owner's
yes before any `PRACTICE_*_ENABLED` flag in production, after K5. G7 institutional check (UNE,
MaineHealth) and owner's yes before the first practice code is issued. G8 owner reads the first 10
shared transcripts of each new case. Rollback: flag false and redeploy.

## 5. PR plan

1. Policy: this spec, the `practice-*` decision records, the agent-guide section.
2. Trainee identity and per-trainee caps.
3. Shared guard and safety module with its corpora.
4. Tutor route and page-set builder.
5. Family case as pack data (content; the mother is renamed, because Dana is already an
   Interview Room patient).
6. Family room on the hybrid, implementing the two-voice design with Claude-written lines.
7. Opt-in transcripts, purge job and faculty view.

The learner Practice page comes last and ships only through the release train.

## 6. Caps and cost

Per trainee per block, expected about $8 (tutor, text role-plays and scoring, oral boards drill,
six family meetings on the hybrid); caps as A4 to A6. Provider monthly limits: about $100 on the
practice workspace and $50 on the practice project (K5), the only caps a modified browser cannot
get around. Estimates are planning data, likely within half to double.
