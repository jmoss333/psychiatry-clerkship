#!/usr/bin/env python3
"""paper_words.py -- the words of each paper's narration, to read instead of hear.

WHY THIS EXISTS
A narration of a reading has its page. A paper's narration (12_Media/narration/papers/) had nothing
to read, so a learner who cannot hear it, or cannot play sound just now, was left out. fd_player.js
folds these words under its Play button: the script as Dr. Moss approved it, paragraph by paragraph,
then the paper's own sentences that each statement rests on. Only its look changes: initials that
the script spells out for the voice ("D B T") close up.

WHERE THE WORDS COME FROM
The script the recording was made from. narration_index.papers() has already stopped the build for a
script that has changed since, so what a learner reads is what the recording says.

WHAT FAILS THE BUILD
A script without its two sections, a source that is not one line starting with "- ", a link that is
not https, or a mark left in the text. Each would show a learner half of it, or a stray symbol.

WHAT IT WRITES
  index.html   var FD_PAPER_WORDS={"linehan_1991":{"said":["This is an AI narration ...", ...],
               "from":[[["The paper","https://doi.org/..."],", design: ..."], ...]}, ...}
               In a source a string is text, [words, address] a link, and [file] a page of this
               library, which fd_player.js calls by its title. A quiz's number is taken out: no
               learner sees one. Both sites play the same narrations, so they share one value.
"""
from __future__ import annotations

import re
from pathlib import Path

import narration_index
from narration_index import NarrationError
from paper_questions import VOICE_RE

NEEDLE = "var FD_PAPER_WORDS=null;"
SCRIPT_RE = re.compile(r"\n## Spoken script\n\n(?P<said>.+?)\n\n## Where it comes from\n\n(?P<source>.+)\Z", re.S)
INITIALS_RE = re.compile(r"\b[A-Z](?: [A-Z])+\b")
QUIZ_RE = re.compile(r" \((?:SP|AR)-\d+\)|, (?:SP|AR)-\d+(?=\))")
# A link, whose address may hold a pair of brackets as some DOIs do, or a page named by its file.
PART_RE = re.compile(r"\[(?P<words>[^\]]+)\]\((?P<link>https://(?:[^\s()]|\([^\s()]*\))+)\)"
                     r"|\s*\(`(?P<page>\w+\.md)`(?:, \d+)?\)")
MARK_RE = re.compile(r"`|\*\*|\]\(|\.md\b|\b(?:SP|AR)-\d")


def _source(line: str) -> list:
    line, parts, at = QUIZ_RE.sub("", line), [], 0
    for found in PART_RE.finditer(line):
        parts += [line[at:found.start()], [found["page"]] if found["page"] else [found["words"], found["link"]]]
        at = found.end()
    return [part for part in parts + [line[at:]] if part]


def words(key: str, text: str) -> dict:
    """{"said": [paragraph, ...], "from": [source, ...]} of one script. Pure."""
    found = SCRIPT_RE.search(text)
    lines = found["source"].rstrip("\n").split("\n") if found else []
    if not found or not all(line.startswith("- ") for line in lines):
        raise NarrationError('%s: its script needs "Spoken script", then "Where it comes from" with one source a line' % key)
    said = INITIALS_RE.sub(lambda spelled: spelled[0].replace(" ", ""), found["said"]).split("\n\n")
    source = [_source(line[2:]) for line in lines]
    for part in said + [part for parts in source for part in parts]:
        if isinstance(part, str) and MARK_RE.search(part):
            raise NarrationError("%s: a learner would see a mark in %r" % (key, part))
    return {"said": said, "from": source}


def build_or_abort(lib) -> dict:
    """{a narration's key: words()} for every paper's narration that plays."""
    try:
        keys = [VOICE_RE.search(row["src"])["key"] for row in narration_index.papers(str(lib)).values()]
        scripts = Path(lib) / narration_index.PAPER_SCRIPTS
        return {key: words(key, (scripts / (key + ".listen.md")).read_text(encoding="utf-8")) for key in keys}
    except (NarrationError, OSError, ValueError) as error:
        print("BUILD ABORTED — paper words: %s" % error)
        raise SystemExit(1)
