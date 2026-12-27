#!/usr/bin/env python3
"""week_listening.py -- "This week's listening": one Play button for a week's recordings.

WHY THIS EXISTS
A week's page names the papers to read, and for some of them the library already holds a short
recording; the week's path names readings, and some of those have a narration. A learner had to
find each one on a different page and start it by hand. This puts them behind one button, in
order: the week's papers, then one or two readings.

WHAT DECIDES THE LIST
Nothing here is a new curricular choice.
  - Which papers, and in what order: the "Suggested reading" line of the week's own page. A paper
    is playable when week_listening.json gives its recording, or when it has a shipped one in
    12_Media/narration/paper_manifest.json. The resident path's weeks have no page, so they name no
    papers. A row there that says "weekPage": false is for a paper no week page names: it plays on
    the Listen & Test page only, and stays off every list here.
  - Which reading: the one the week page's pairing says to listen to (pairings.json), when that is
    a reading and not a paper's brief; then, unless it is the same one, the first on that week of
    the site's own path (curriculum.json), the welcome page aside. Only one whose narration is live
    on this site and as new as its page counts.

WHAT IT NEVER DOES
It does not touch a page's Markdown, so no attestation is reopened and search is unchanged. It
grants no review: a recording held in media_manifest.json is not in the build, and a narration
that is not shipped, or older than its page, is not in narration_index, so both drop off the list
on the next build and are named in the log.

WHAT FAILS THE BUILD
A week's page without exactly one "Suggested reading" line; a listed paper that no such line names,
that has no file in this repo or whose length is unknown; a paper with two recordings; a line that
names a paper whose row says "weekPage": false. Each would otherwise lose a recording, or play the
wrong one, with nothing red anywhere (docs/SILENT_SHRINK_CHECKLIST.md).

WHAT IT WRITES
  index.html   var FD_WEEK_LISTENING={week: {"page"?, "items": [paper or reading, ...]}}
               "page" where the week has one; a paper is {"name","src","secs"}, a reading
               {"ref","src","secs"}, because the app already knows what it calls its own page.
               fd_player.js draws the button, on the week's page and on the This week screen
               (there, only while the standard path sets the week, not a rotation edition).

Usage:
  python3 week_listening.py --check     # validate the list against the week pages (no build)
"""
from __future__ import annotations

import argparse
import csv
import json
import re
import sys
from pathlib import Path

import narration_index
import pairings_block
import shipped_pages

HERE = Path(__file__).resolve().parent
LIB = HERE.parents[2]
REGISTRY = HERE / "week_listening.json"
NEEDLE = "var FD_WEEK_LISTENING=null;"
LEAD = "**Suggested reading:**"
PATHS = {"ms3": "ms3", "res": "resident"}
SOURCES = {
    "audio_oe": "12_Media/audio_oe",
    "audio": "07_Evidence_and_Reading/Landmark_Trials/audio",
}
# The recordings in this repo that the listening bar may take over (FD_PLAYER_PAPER_RE in
# frontdoor/fd_player.js, which also takes a paper's narration on the audio host).
PAPER_RE = re.compile(r"^(?:audio/\d+_LM_[^/?#]+|audio_oe/OE-\d+_[^/?#]+)\.m4a$")
# A landmark recording's length is the end of its file name: ..._1_38.m4a is 1:38.
NAMED_LENGTH_RE = re.compile(r"_(\d{1,2})_([0-5]\d)\.m4a$")
CLOCK_RE = re.compile(r"^(\d{1,3}):([0-5]\d)$")
# The page that greets a learner opens the first week's path. It is narrated too, but it is an
# introduction, not the week's reading.
INTRODUCTIONS = {"welcome.md"}


def _load(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def load_papers(path=REGISTRY) -> dict:
    data = _load(path)
    papers = data.get("papers")
    if data.get("version") != 1 or not isinstance(papers, dict) or not papers:
        raise ValueError("week listening: expected version 1 and a papers map")
    for name, src in papers.items():
        if not name.strip() or not isinstance(src, str) or not PAPER_RE.match(src):
            raise ValueError("week listening: %r is not a paper recording: %r" % (name, src))
    return papers


def load_weeks(lib, site: str) -> list:
    """[(number, its page or None, its readings in path order)] for this site's own path."""
    return [(str(week["n"]), week.get("landingRef"),
             [item["ref"] for item in week["items"] if item["kind"] == "read" and item["ref"] not in INTRODUCTIONS])
            for week in _load(Path(lib) / "curriculum.json")["learningPaths"][PATHS[site]]["weeks"]]


def load_asked(lib, site: str, weeks: list) -> dict:
    """{week: the readings its page's pairing says to listen to}. Papers' briefs are not readings."""
    pairings = pairings_block.load(str(lib))
    asked = {}
    for number, page, _readings in weeks:
        pairing = pairings_block.pairing_for(pairings, int(number), site) if page else None
        items = pairing["items"] if pairing else []
        asked[number] = [item["ref"] for item in items if item["role"] == "listen" and item["kind"] == "page"]
    return asked


def seconds(lib, papers: dict) -> dict:
    """How long each listed recording runs, from the record the repo already keeps of it."""
    with open(Path(lib) / SOURCES["audio_oe"] / "MANIFEST.csv", encoding="utf-8") as handle:
        clocks = {"audio_oe/" + row["filename"]: row["duration"] for row in csv.DictReader(handle)}
    lengths = {}
    for name, src in papers.items():
        folder, filename = src.split("/")
        if not (Path(lib) / SOURCES[folder] / filename).is_file():
            raise ValueError("week listening: %s has no recording at %s/%s" % (name, SOURCES[folder], filename))
        found = CLOCK_RE.match(clocks.get(src, "")) if folder == "audio_oe" else NAMED_LENGTH_RE.search(filename)
        if not found:
            raise ValueError("week listening: how long is %s?" % src)
        lengths[src] = int(found.group(1)) * 60 + int(found.group(2))
    return lengths


def recordings(lib) -> tuple[dict, dict, frozenset, list]:
    """(papers, lengths, hosted, apart): each listed paper's recording, how long it runs, and which of
    them are narrations on the audio host, so are not files of the build; and the narrated papers whose
    rows say that no week page names them."""
    papers = load_papers()
    lengths = seconds(lib, papers)
    voiced = narration_index.papers(str(lib))
    twice = [name for name in voiced if name in papers]
    if twice:
        raise ValueError("week listening: %s now has a narration, so take its older recording out of %s"
                         % (", ".join(twice), REGISTRY.name))
    weekly = {name: voice for name, voice in voiced.items() if voice["weekPage"]}
    papers.update((name, voice["src"]) for name, voice in weekly.items())
    lengths.update((voice["src"], voice["secs"]) for voice in weekly.values())
    hosted = frozenset(voice["src"] for voice in weekly.values())
    return papers, lengths, hosted, [name for name in voiced if name not in weekly]


def reading_line(text: str, page: str) -> str:
    lines = [line for line in text.splitlines() if line.startswith(LEAD)]
    if len(lines) != 1:
        raise ValueError("week listening: %s has %d '%s' lines, expected one" % (page, len(lines), LEAD))
    return lines[0]


def named(papers, line: str) -> list:
    """The listed papers this line names, in the order it names them."""
    found = []
    for name in papers:
        match = re.search(r"(?<!\w)%s(?!\w)" % re.escape(name), line)
        if match:
            found.append((match.start(), name))
    return [name for _at, name in sorted(found)]


def narrations(lib, site: str) -> dict:
    """{reading: {src, secs}} for the narrations live on this site and as new as their page."""
    live = narration_index.build_or_abort(str(lib), site)["pages"]
    edited = narration_index.edited_since(str(lib))
    lengths = {(row.get("audio") or {}).get("url"): (row.get("audio") or {}).get("duration_secs")
               for row in _load(Path(lib) / narration_index.MANIFEST)["scripts"]}
    return {ref: {"src": entry["src"], "secs": int(round(lengths[entry["src"]]))}
            for ref, entry in live.items() if ref not in edited}


def derive(papers: dict, lengths: dict, weeks: list, lines: dict, shipped, voices: dict, asked: dict, apart=()):
    """(index, left out) from already-loaded facts. Pure.

    lines: {week's page: its reading line}. shipped(src): is this recording in the build?
    asked: load_asked(). apart: the narrated papers no week page is meant to name.
    """
    for page, line in lines.items():
        for name in named(apart, line):
            raise ValueError('week listening: %s names %s, so take "weekPage": false out of its row in %s'
                             % (page, name, narration_index.PAPERS))
    index, left_out, used = {}, [], set()
    for number, page, readings in weeks:
        items = []
        for name in named(papers, lines[page]) if page else []:
            used.add(name)
            if shipped(papers[name]):
                items.append({"name": name, "src": papers[name], "secs": lengths[papers[name]]})
            else:
                left_out.append("%s (%s)" % (name, page))
        wanted, own = asked.get(number, []), next((ref for ref in readings if ref in voices), None)
        left_out += ["%s (%s)" % (ref, page) for ref in wanted if ref not in voices]
        heard = [ref for ref in wanted if ref in voices]
        if own and own not in heard:
            heard.append(own)
        items += [{"ref": ref, **voices[ref]} for ref in heard]
        if items:
            index[number] = {"page": page, "items": items} if page else {"items": items}
    unused = [name for name in papers if name not in used]
    if lines and unused:
        raise ValueError("week listening: no week page's reading line names %s" % ", ".join(unused))
    return index, left_out


def build(lib, out, site: str) -> tuple[dict, list]:
    """The lists for one built site, and what they had to leave out."""
    (papers, lengths, hosted, apart), weeks = recordings(lib), load_weeks(lib, site)
    content = Path(out) / "content"
    lines = {page: reading_line((content / page).read_text(encoding="utf-8"), page) for _n, page, _refs in weeks if page}
    voices = {ref: voice for ref, voice in narrations(lib, site).items() if (content / ref).is_file()}
    return derive(papers, lengths, weeks, lines, lambda src: src in hosted or (Path(out) / src).is_file(), voices,
                  load_asked(lib, site, weeks), apart)


def build_or_abort(lib, out, site: str) -> tuple[dict, list]:
    try:
        return build(lib, out, site)
    except (narration_index.NarrationError, OSError, ValueError) as error:
        print("BUILD ABORTED — %s" % error)
        raise SystemExit(1)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--check", action="store_true", required=True)
    parser.parse_args(argv)
    try:
        (papers, lengths, _hosted, apart), weeks = recordings(LIB), load_weeks(LIB, "ms3")
        sources = {page["slug"]: page["source"] for page in shipped_pages.load_shipped_pages(str(LIB))["pages"]}
        lines = {page: reading_line((LIB / sources[page]).read_text(encoding="utf-8"), page) for _n, page, _refs in weeks}
        index, _left_out = derive(papers, lengths, weeks, lines, lambda _src: True, {}, {}, apart)
    except (shipped_pages.ShippedPagesError, narration_index.NarrationError, OSError, ValueError) as error:
        print("week-listening:", error, file=sys.stderr)
        return 1
    print("week-listening: %d papers on %d week pages" % (len(papers), len(index)))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
