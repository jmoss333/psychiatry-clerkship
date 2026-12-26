# OpenEvidence NotebookLM Brief Audio Handoff

Generated: 2026-06-30
Notebook: OpenEvidence Landmark Psychiatry Studies - MS3 - NotebookLM

This folder contains 50 NotebookLM brief audio summaries, one per OpenEvidence landmark psychiatry source. Each audio file is labeled as:

`OE-##_source-title__audio-card-title.m4a`

Use `MANIFEST.csv` as the source-of-truth mapping from source title to audio card title, duration, filename, byte size, and SHA-256 checksum.

Notes for Claude Cowork:
- These are the brief one-source audio summaries intended for third-year medical students.
- The accidental non-brief 20:07 family-focused audio artifact was intentionally excluded.
- Quiz and flashcard artifacts in NotebookLM were not downloaded here.
- Source numbering follows the 50-source OpenEvidence NotebookLM source list order used during creation.

## Holding a recording back

To keep a recording off the learner sites without deleting it, set `served` to `false` on its record in `media_manifest.json` and say why in `heldBack`. The next site build leaves out the file and its player; the quiz keeps its questions. If a weekly page also plays the recording, take it out of `pairings.json` too; the build stops and names the page if you forget. Set `served` back to `true` to restore it.

The landmark recordings on the Listen & Test page (`07_Evidence_and_Reading/Landmark_Trials/audio/`) can be held back the same way. They have no record until one is held: add a record whose `file` is `audio/` plus the file name, with `served` set to `false` and the reason in `heldBack`. The page keeps the entry's title and paper link and shows a short note where the player was. Delete the record to restore the recording.
