#!/usr/bin/env python3
"""paper_questions.py -- which quiz goes with which paper recording.

WHY THIS EXISTS
The library has a short quiz for nearly every paper it has a recording of, and nothing led from one
to the other: a learner heard a paper, the sound ended, and its questions waited somewhere else.
fd_player.js puts "5 questions" beside a paper's Play button and offers them again when its
recording ends. The link opens Spaced Review on that paper's questions, on both sites, so an
answer joins the schedule the learner already has. This module says which quiz belongs to which
recording.

WHERE THE PAIRS COME FROM
  - The landmark recordings (audio/NN_LM_...): paper_questions.json, by the name the Listen & Test
    page gives the paper. A person adds a row after comparing the recording with the questions.
    Where a narration has taken an older recording's place (12_Media/narration/paper_manifest.json),
    the row is the narration's, so compare that one.
  - The weekly briefs (audio_oe/OE-...): build_deploy.py has already joined these to their quizzes
    by title and written the result into the built tools/quizzes.json.
Both are read from the BUILT site, after the files of held recordings came out of it, so nothing here
can point to a recording that is off: it drops out and is named in the log. So is a landmark
recording that is on and has no row.

WHAT FAILS THE BUILD
A listed paper the page does not name, or a quiz id that does not exist. Either would otherwise
lose a link, or point to nothing, with no red anywhere (docs/SILENT_SHRINK_CHECKLIST.md).

WHAT IT WRITES
  index.html   var FD_PAPER_QUESTIONS={"LM_27":["SP-27",5], "OE-34":["AR-17",6], ...}
               the recording's number, as its file name carries it (for a narration its key, such as
               "linehan_1991"), to its quiz's id and size. Both sites have the same recordings and
               quizzes, so they share one value. No question text is written: Spaced Review reads
               its own.

Usage:
  python3 paper_questions.py --check     # validate the list against its sources (no build)
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import narration_index

HERE = Path(__file__).resolve().parent
LIB = HERE.parents[2]
REGISTRY = HERE / "paper_questions.json"
SOURCE = LIB / "07_Evidence_and_Reading" / "Landmark_Trials"
NEEDLE = "var FD_PAPER_QUESTIONS=null;"
# One paper on the Listen & Test page: its name and, on the next line, its recording.
ENTRY_RE = re.compile(r'^\*\*(?P<name>.+)\*\*\s+·[^\n]*\n<audio [^>]*src="(?P<src>audio/\d+_(?P<number>LM_\d+)_[^"]*)"', re.M)
# A paper's narration, by the address narration_index.paper_url() gives it.
VOICE_RE = re.compile(r"/papers/(?P<key>[a-z]+_\d{4})--[0-9a-f]{7}\.mp3$")


def load_papers(path=REGISTRY) -> dict:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    papers = data.get("papers")
    if data.get("version") != 1 or not isinstance(papers, dict) or not papers:
        raise ValueError("paper questions: expected version 1 and a papers map")
    if len(set(papers.values())) != len(papers):
        raise ValueError("paper questions: two papers share one quiz")
    return papers


def voiced(rows: dict) -> dict:
    """{an older recording, as the page plays it: the key of the narration in its place}, from
    narration_index.papers()."""
    return {"audio/" + row["replaces"]: VOICE_RE.search(row["src"])["key"] for row in rows.values() if row["replaces"]}


def derive(papers: dict, page: str, decks: list, is_on, voices=None) -> tuple[dict, list, list]:
    """(index, off, unlisted) from the listed pairs, the page's text and the quizzes: the pairs, the
    listed papers whose recording is off, and the landmark recordings that are on and in no row.
    is_on(src) says whether the site has a recording's file; voices is voiced(), for the ones a
    narration has replaced: the page still names the older file while the build reads it here. Pure."""
    sizes = {deck["id"]: len(deck["questions"]) for deck in decks}
    numbers = {entry["name"]: (voices or {}).get(entry["src"]) or (entry["number"] if is_on(entry["src"]) else "")
               for entry in ENTRY_RE.finditer(page)}
    index, off = {}, []
    for name, quiz in papers.items():
        if name not in numbers:
            raise ValueError("paper questions: the Listen & Test page has no paper called %r" % name)
        if quiz not in sizes:
            raise ValueError("paper questions: %s has no quiz %r" % (name, quiz))
        if numbers[name]:
            index[numbers[name]] = [quiz, sizes[quiz]]
        else:
            off.append(name)
    for deck in decks:
        if deck.get("audio"):
            index[deck["audio"].split("_")[0]] = [deck["id"], sizes[deck["id"]]]
    return index, off, [name for name, number in numbers.items() if number and name not in papers]


def build_or_abort(lib, out) -> tuple[dict, list, list]:
    """derive() for a built site."""
    try:
        page = (Path(out) / "content" / "landmark_trials.md").read_text(encoding="utf-8")
        quizzes = json.loads((Path(out) / "tools" / "quizzes.json").read_text(encoding="utf-8"))
        return derive(load_papers(), page, quizzes["decks"], lambda src: (Path(out) / src).is_file(),
                      voiced(narration_index.papers(str(lib))))
    except (narration_index.NarrationError, OSError, ValueError) as error:
        print("BUILD ABORTED — %s" % error)
        raise SystemExit(1)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", required=True)
    parser.parse_args(argv)
    try:
        page = (SOURCE / "landmark_trials_page.md").read_text(encoding="utf-8")
        quizzes = json.loads((SOURCE / "quizzes.json").read_text(encoding="utf-8"))
        index, _off, _unlisted = derive(load_papers(), page, quizzes["decks"], lambda src: True)
    except (OSError, ValueError) as error:
        print("paper-questions:", error, file=sys.stderr)
        return 1
    print("paper-questions: %d landmark recordings have a quiz" % len(index))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
