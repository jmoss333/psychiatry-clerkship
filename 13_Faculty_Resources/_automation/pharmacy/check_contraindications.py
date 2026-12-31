#!/usr/bin/env python3
"""Does every medication card say what its own label says about who must not get the drug?

On 2026-12-31 the 51 cards were read against their labels. Two cards learners could see, and
19 waiting for review, left out something their label calls a contraindication or a key
warning. check_label_drift.py could not catch that: it notices when a label CHANGES, not when
a card never repeated it. This gate closes that gap, offline, on every pull request.

`label_contraindications.json` holds, for each card, the statements in the contraindications
section of the exact label the card is pinned to, in the label's own words. Each statement
names either the phrases that carry it onto the card (`card`) or why it is left off
(`notOnCard`). The gate then holds the card's `contraindications` list ("Do not use") to it.

    C1  every card has the list, or none does (all or nothing: there is no off switch to flip);
    C2  the statements were read from the section text the label pin holds (section hashes);
        a label with no such section says so, and the pin agrees;
    C3  every `card` phrase appears on the card;
    C4  every statement has `card` phrases or a `notOnCard` reason, never neither or both;
    C5  every line on the card carries at least one statement's phrase, and the card's lines are
        exactly the `lines` recorded beside the statements. A phrase cannot vouch for words
        added next to it, so any new wording has to be put beside the label's own text. Only a
        card whose every label statement is about hypersensitivity carries the one line
        NONE_LISTED; a label that lists more must have at least one statement carried over;
    C7  a statement left off as hypersensitivity is about hypersensitivity in the label's words;
    C6  the list is a label fact (class L), like the boxed warning summary: this gate holds it
        to the label, so adding it does not reopen a signed card. A new wording still needs
        Josh's approval of the pull request that carries it.

    python3 13_Faculty_Resources/_automation/pharmacy/check_contraindications.py
    python3 13_Faculty_Resources/_automation/pharmacy/check_contraindications.py --live [--only ID ...]

--live (network, by hand): fetches each label and checks that its section text is the pinned
one (L3; a label that moved on is reported, never read in its place), that every quoted
statement is in it word for word (L1), and that no word of it is missing from the file (L2).
Run it after changing a statement or re-pinning a label.

Exit 0 clean, 1 a finding, 2 could not check.
"""

import argparse
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import check_label_drift as drift  # noqa: E402  (one label reader, one section hash)
import validate_pharmacy as vp  # noqa: E402

STATEMENTS = HERE / "label_contraindications.json"
CONTRAINDICATIONS_CODE = "34070-3"
NONE_LISTED = "The label lists none beyond hypersensitivity."
HYPERSENSITIVITY = "Hypersensitivity to the drug itself. The page says this once for every card."
_ALLERGIC = re.compile(r"sensitiv|allerg|anaphyla|angioedema|urticaria", re.I)
NO_SECTION = "The linked label has no contraindications section."
FIELD = "contraindications"


def fold(text):
    """Case, whitespace and apostrophe style never decide whether a phrase is present."""
    return " ".join(str(text).replace("\u2019", "'").lower().split())


def section_hashes(pin):
    """{section key: hash} for every pinned contraindications section (4, 4.1, or by code)."""
    codes = pin.get("codes", {})
    return {key: value for key, value in pin.get("sections", {}).items()
            if key == "4" or key.startswith("4.") or codes.get(key) == CONTRAINDICATIONS_CODE}


def check(pharmacy, pins, statements):
    findings, notes = [], []
    records = {r["id"]: r for r in pharmacy.get("records", [])}
    agents = statements.get("agents", {})
    carrying = sorted(rid for rid, r in records.items() if r.get(FIELD))
    if not carrying:
        if agents:
            findings.append("C1: label statements exist but no card carries the list")
        notes.append("no card carries a \"Do not use\" list yet; %d card(s)" % len(records))
        return findings, notes
    for rid in sorted(set(records) - set(carrying)):
        findings.append("C1 %s: the card has no \"Do not use\" list" % rid)
    for rid in sorted(set(agents) - set(records)):
        findings.append("C1 %s: label statements for a card that does not exist" % rid)

    for rid in carrying:
        record, entry = records[rid], agents.get(rid)
        if record.get("provenance", {}).get("fieldClasses", {}).get(FIELD) != "L":
            findings.append("C6 %s: %s is not recorded as a label fact" % (rid, FIELD))
        if entry is None:
            findings.append("C1 %s: no label statements recorded" % rid)
            continue
        pin = pins.get("agents", {}).get(record.get("provenance", {}).get("labelReceipt", rid))
        if pin is None:
            findings.append("C2 %s: no label pin" % rid)
            continue
        want = section_hashes(pin)
        if entry.get("sections", {}) != want:
            findings.append("C2 %s: the pinned contraindications text changed; read it again" % rid)
        lines = record[FIELD]
        card = fold(" | ".join(lines))
        phrases = []
        listed = entry.get("statements", [])
        if want and not listed:
            findings.append("C4 %s: the label has a contraindications section but no statement is recorded" % rid)
        for index, item in enumerate(listed):
            has, why = item.get("card") or [], (item.get("notOnCard") or "").strip()
            if bool(has) == bool(why):
                findings.append("C4 %s statement %d: needs `card` phrases or a `notOnCard` reason, not both"
                                % (rid, index + 1))
            if why == HYPERSENSITIVITY and not _ALLERGIC.search(item.get("quote", "")):
                findings.append("C7 %s statement %d: left off as hypersensitivity, but the label's words "
                                "are not about it: %r" % (rid, index + 1, item.get("quote", "")[:90]))
            for phrase in has:
                phrases.append(fold(phrase))
                if fold(phrase) not in card:
                    findings.append("C3 %s: the label says %r; the card does not" % (rid, phrase))
        fixed = NONE_LISTED if want else NO_SECTION
        if not phrases:
            if any(item.get("notOnCard") != HYPERSENSITIVITY for item in listed):
                findings.append("C5 %s: the label lists more than hypersensitivity and the card carries "
                                "none of it" % rid)
            if lines != [fixed]:
                findings.append("C5 %s: nothing to carry over, so the list must read only %r" % (rid, fixed))
            continue
        if entry.get("lines") != lines:
            findings.append("C5 %s: the card's wording is not the wording recorded beside its label "
                            "statements (`lines`); check it against the label, then record it" % rid)
        for line in lines:
            if not any(phrase in fold(line) for phrase in phrases):
                findings.append("C5 %s: no label statement stands behind %r" % (rid, line))
    notes.append("%d card(s), %d label statement(s), %d left off with a reason" % (
        len(carrying), sum(len(a.get("statements", [])) for a in agents.values()),
        sum(1 for a in agents.values() for s in a.get("statements", []) if s.get("notOnCard"))))
    return findings, notes


# --- live ------------------------------------------------------------------------------------
_REFERENCE = re.compile(r"\s*\[\s*see[^\]]*\]|\(\s*see[^)]*\)", re.I)


def plain(text):
    """Label prose without its cross-references, bullets or spacing quirks, doses masked."""
    text = drift.quote_form(_REFERENCE.sub("", text).replace("\u2022", " "))
    return re.sub(r"\s+([.,;:)])", r"\1", fold(text))


def body(section):
    """A section's text without its own heading."""
    text, title = drift.norm(section["text"]), drift.norm(section["title"])
    return text[len(title):].strip() if title and text.startswith(title) else text


def uncovered(section_text, quotes):
    """What is left of a section once every recorded statement is taken out of it.

    Any word left counts, however short: "Coma." can be a whole contraindication.
    """
    rest = plain(section_text)
    for quote in sorted((plain(q) for q in quotes), key=len, reverse=True):
        rest = rest.replace(quote, " ")
    return [part for part in re.split(r"[.;:]", rest) if re.search(r"[a-z0-9]", part)]


def check_live(pharmacy, pins, statements, only=(), fetch=drift.fetch):
    findings = []
    for record in pharmacy.get("records", []):
        rid = record["id"]
        entry = statements.get("agents", {}).get(rid)
        if entry is None or (only and rid not in only):
            continue
        pin = pins["agents"][record.get("provenance", {}).get("labelReceipt", rid)]
        xml = fetch(drift.SPL_XML % pin["setId"])
        if xml is None:
            raise drift.CouldNotCheck("%s: DailyMed has no file for %s" % (rid, pin["setId"]))
        label = drift.parse_spl(xml)
        pinned, live = section_hashes(pin), section_hashes(drift.pin_entry(label, [], "")[0])
        if live != pinned:
            findings.append("L3 %s: DailyMed's contraindications text is not the pinned one (pinned "
                            "version %s, now %s); re-pin the label and read it again"
                            % (rid, pin.get("version"), label["version"]))
            continue
        texts = [body(label["sections"][key]) for key in pinned]
        whole = plain(" ".join(texts))
        quotes = [s["quote"] for s in entry.get("statements", [])]
        for quote in quotes:
            if plain(quote) not in whole:
                findings.append("L1 %s: not in the label word for word: %r" % (rid, quote[:90]))
        for text in texts:
            for part in uncovered(text, quotes):
                findings.append("L2 %s: label text with no statement: %r" % (rid, part.strip()[:120]))
    return findings


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--live", action="store_true", help="also read each label from DailyMed")
    parser.add_argument("--only", nargs="*", default=[], help="with --live: these cards")
    args = parser.parse_args(argv)
    loaded = []
    for path in (vp.PHARMACY, drift.PINS, STATEMENTS):
        value, problem = vp.load(path)
        if problem:
            print("could not check: %s" % problem)
            return 2
        loaded.append(value)
    findings, notes = check(*loaded)
    if args.live:
        try:
            findings += check_live(*loaded, only=args.only)
        except drift.CouldNotCheck as error:
            print("could not check: %s" % error)
            return 2
    for line in findings:
        print("  FAIL %s" % line)
    for line in notes:
        print("  %s" % line)
    print("contraindications: %s" % ("%d finding(s)" % len(findings) if findings else "OK"))
    return 1 if findings else 0


if __name__ == "__main__":
    sys.exit(main())
