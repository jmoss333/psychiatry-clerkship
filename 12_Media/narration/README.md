# Narration: listen versions of library pages

Audio versions of library pages that trainees can play on the go, in Joshua Moss, MD's
professional voice clone. **Dec 2026: 31 scripts. 20 are voiced and turned on. Ten are voiced
and off, because their pages were edited after the recordings were made (and signed again on December
29), so the recordings still speak the older words: `case_formulation`, `catatonia`, `cl_reference`, `ddx`, `exp_consult`,
`med_monitoring`, `psychopharm_primer`, `t_personality`, `t_psychosis` and `t_sud`. Each needs a
script edit and a new recording of the sections that changed. `rapid_review` was recorded on
December 14, but its page's thiamine line changed on December 26, so it needs the same. Two pages
that changed, `t_anxiety` and `toxidromes`, were checked against their scripts on December 29 and
the recordings still say what the pages say, so those rows carry the new page hash. Their openings
speak the earlier review dates, December 10 and December 9.** Eight more scripts, in `papers/`, are for
papers. All eight are voiced and turned on.

## What lives here

| File | What it is |
|---|---|
| `<slug>.listen.md` | The listen-version script for one shipped page: the words that will be spoken, split into sections. Not a learner page and not wired into the site build (the `.listen.md` name keeps it outside the orphaned-source convention). |
| `narration_manifest.json` | One row per script: the page it voices, the page's `contentHash` from `13_Faculty_Resources/reviewed.json` at the time the script was written, the voice, and the audio status. |
| `papers/<key>.listen.md` | The script for a short recording of one paper. See "Recordings of papers". |
| `paper_manifest.json` | One row per paper script: the paper, the older recording it takes the place of, and the audio status. |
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

## Recordings of papers

A paper script speaks for a paper that a week page names, not for a page. Once its row ships, "This
week's listening" plays it, and so does the Listen & Test page (`landmark_trials.md`) where the row
names a recording there to replace. No page's text changes, so no signature reopens. A paper that no
week page names can have one too: its row says `"weekPage": false` and must name the recording it
replaces, because only the Listen & Test page plays it.

1. **Only what the paper says, or what the library already says.** Every statement about the study
   traces to the paper's own words, quoted in the script's "Where it comes from" list. Anything about
   practice traces to a library page or quiz named there. Write from the paper itself, not from
   `Landmark_Library/_source/50-Paper-Briefs.md`, which has some figures wrong.
2. **Opening disclosure, always.** "This is an AI narration in Dr. Moss's voice, from words he
   approved on <date>." The date replaces `[date]` when he approves the words, before anything is
   recorded.
3. **About 90 seconds, in one clip.** Numbers are written as words. No dose, no crisis number, and no
   week number, because the two sites number their weeks differently.
4. **Review before audio, and a yes before it ships,** as in rule 6 above.
5. **One recording per paper.** The build stops if a shipped script has changed since it was recorded,
   or if the recording it replaces is still `"served": true` in `media_manifest.json`.
6. **Its questions agree with it.** Where the Listen & Test page names the paper and the library has a
   quiz on it, read the two together, then add the pair to `site_build/paper_questions.json`: a learner
   can answer those questions straight after listening.

## Audio files

Generated audio is not in this repo. Each page's joined file and its section clips are public
objects in the `clerkship-listen` bucket, and the manifest row's `audio` block records where:

- page file: `listen/v1/<page>/<page>--<blob7>.mp3`
- section clip: `listen/v1/<page>/sections/NN--<blob7>.mp3`
- paper: `listen/v1/papers/<key>--<blob7>.mp3`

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

## Podcast feed

Each site also publishes `/podcast/feed.xml`, for a podcast app. It is made at build time by
`site_build/podcast_feed.py` from the same rows that decide the players, so a reading leaves the feed
in the same release that turns its player off. No page links to it, and it asks podcast directories not
to list it. That is unlisted, not private.

- **Turning a recording on:** add its file name and the day to `site_build/podcast_feed.json`. The
  build stops without it.
- **Never delete a line from that file.** A recording that is no longer current stays in the feed as an
  "Out of date" entry with no audio, because some podcast apps keep an episode that has left the feed.
- **What this cannot do:** delete a file someone has already downloaded. For a recording with a safety
  error, also remove its file from the bucket (the owner's decision), so that nobody can stream it.
