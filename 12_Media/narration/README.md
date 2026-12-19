# Narration: listen versions of library pages

Audio versions of library pages that trainees can play on the go, in Joshua Moss, MD's
professional voice clone. **Dec 2026: scripts for the Essentials reading pages, pending clinical review.**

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

## Where the audio lives (Cloudflare R2)

Joined page audio is served from the `clerkship-listen` Cloudflare R2 bucket, not from Git LFS,
so narration never counts against the LFS bandwidth cap or enters the site build. The public
address is `https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev` (r2.dev, a pilot address; a
custom domain is a decision for Dr. Moss before a wide release).

| Key | What it is |
|---|---|
| `listen/v1/<page>/<page>--<scriptblob7>.mp3` | One joined file per page; the address a manifest row's `audio.url` points at. |
| `listen/v1/<page>/sections/NN--<scriptblob7>.mp3` | The section clips, kept for re-joins; never linked. |

`<scriptblob7>` is the first 7 characters of the git blob hash of `<page>.listen.md` at the
commit that was voiced (`audio.scriptCommit`, `audio.scriptBlob`), so editing a script changes
the key and stale audio can never play under a new script. A row's audio reaches learners only
when its status is `approved`, its page is still attested at `pageContentHash`, and the URL sits
on the one R2 host that the sites' Content-Security-Policy allows in `media-src`
(`narration_index.py` aborts the build otherwise). Upload tokens never go in this repo.
