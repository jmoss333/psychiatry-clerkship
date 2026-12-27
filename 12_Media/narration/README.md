# Narration: listen versions of library pages

Audio versions of library pages that trainees can play on the go, in Joshua Moss, MD's
professional voice clone. **Dec 2026: 31 scripts. 19 are voiced and turned on. Eleven are voiced
and off: seven because their pages changed after they were signed (`case_formulation`, `catatonia`,
`med_monitoring`, `psychopharm_primer`, `t_anxiety`, `t_sud`, `toxidromes`), and four until edits
to their pages land (`ddx`, `exp_consult`, `t_personality`, `cl_reference`). `rapid_review` was
recorded on December 14, but its page's thiamine line changed on December 26, so it needs a new
script and recording of that part before it can go up.**

## What lives here

| File | What it is |
|---|---|
| `<slug>.listen.md` | The listen-version script for one shipped page: the words that will be spoken, split into sections. Not a learner page and not wired into the site build (the `.listen.md` name keeps it outside the orphaned-source convention). |
| `narration_manifest.json` | One row per script: the page it voices, the page's `contentHash` from `13_Faculty_Resources/reviewed.json` at the time the script was written, the voice, and the audio status. |
| `pronunciations.json` | Terms the voice must say the same way every time (drug names, acronyms). Loaded into an ElevenLabs pronunciation dictionary before any audio is generated. |

## Rules for a listen version

1. **No new clinical content.** Every clinical statement in a script traces to the page it
   voices. A script may reorder, join sentences, spell out abbreviations, turn a table into
   sentences and drop UI words ("click", "see the table"), reference lists and cross-link
   arrows. It may not add a claim, a number, a drug or a recommendation.
2. **Opening disclosure, always.** Each script starts with: "This is an AI narration of
   <page>, in Dr. Moss's voice, from the version reviewed on <date>." The date is the
   page's `at` in `reviewed.json`.
3. **No crisis numbers.** Crisis contacts live only in `crisis_resources.json`; a script on a
   page with a crisis block says the numbers are on the page.
4. **Length.** Five to eight minutes, hard cap ten (about 1,000 characters a minute). Longer
   pages split into parts.
5. **Bound to the page.** A script records the page's `contentHash`. If the page's hash moves,
   the script and its audio are stale until the script is re-checked against the new page.
6. **Clinical review before audio.** Every script goes through the Notion Clinical Review Queue.
   Audio is generated only from a script commit whose queue row is Approved, and ships only on
   Josh's yes.

7. **One site or both.** Each manifest row lists the learner sites it speaks on (`sites`:
   `ms3`, `res`). The two sites share page names but not always page text (the resident
   `welcome.md` is a different page), and the script header says which site it was written from.
8. **Pages that are already audio are not narrated.** `landmark_trials.md` is a page of audio
   overviews; it gets no listen version.

## Sections

Each `###` heading in the spoken script is one audio clip. Clips are voiced separately and
joined into one file per page, so a later edit to one section re-voices only that clip.

## Audio files

Generated audio is not in this repo. Each page's joined file and its section clips are public
objects in the `clerkship-listen` bucket, and the manifest row's `audio` block records where:

- page file: `listen/v1/<page>/<page>--<blob7>.mp3`
- section clip: `listen/v1/<page>/sections/NN--<blob7>.mp3`

`blob7` is the first seven characters of the script's git blob at `audio.scriptCommit`, so an
edited script gets a new file name and an old file is never overwritten. `audio.sha256` and
`audio.bytes` are the file's own. The site build shows a player on a page only when its row's
`audio.status` is `shipped`; `generated` means the file exists and nothing shows to learners.

A file is compared with its script by speech recognition before its row ships: every section, with
a second listen at each spot that differs. That catches a missing sentence or a wrong number. It
cannot judge pronunciation, so the row's queue entry also says what the owner listened to.

Before a row ships, run `python3 bin/check_attestation_hashes.py`. A page it calls STALE has
changed since it was signed, so its recording speaks the older text. The build does not catch
this, because it compares a recording with the signed hash and not with today's page. Keep that
row at `generated` until the script is checked against the new page and the page is signed again.
