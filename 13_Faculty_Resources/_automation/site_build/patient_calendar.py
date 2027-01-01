#!/usr/bin/env python3
"""patient_calendar.py -- the patient of the day as a calendar that people subscribe to.

Writes patient-of-the-day.ics into a built site. A phone, Outlook or Google Calendar fetches the file by
itself: no account, and nothing comes back to the site. Every weekday has one all-day entry with the
patient, the question, its options and a link to the medication page, and never the answer.

WHOSE WORDS: the `patientCards` of the pharmacy_public.json this build just wrote, so only patients whose
medication cards are signed today. With none signed, Settings shows no calendar, but the file stays and holds
one entry in the past. A calendar app that got an error instead would keep the patients it already had.

WHICH DAY: the home page's own rule (fd_today.js, fdDailyPatient): patients sorted by id, and the day
number modulo how many there are. For n patients a weekday sees the same one every n/gcd(n, 7) weeks, so
each weekday gets that many weekly-repeating entries from a fixed Monday. The build needs no clock, the
same patients always give the same bytes, and the calendar never runs out.

Usage:
  python3 patient_calendar.py --feed <site>/pharmacy_public.json --site ms3     # print the calendar
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import math
import sys
from pathlib import Path

import daily_patients
import share_assets

NAME = "patient-of-the-day.ics"
FIRST_MONDAY = datetime.date(2027, 1, 4)
EPOCH = datetime.date(1970, 1, 1)
TITLE = "Practice patient of the day"
ABOUT = ("One made-up patient each weekday, with a question and a link. "
         "Remove this calendar when your rotation ends.")


def _text(value: str) -> str:
    """RFC 5545 TEXT: backslash, semicolon, comma and line break are escaped."""
    return (value.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,")
            .replace("\r\n", "\n").replace("\n", "\\n"))


def _fold(line: str) -> bytes:
    """A content line is at most 75 octets; a longer one continues after CRLF and a space."""
    raw, parts, limit = line.encode("utf-8"), [], 75
    while len(raw) > limit:
        cut = limit
        while raw[cut] & 0xC0 == 0x80:   # never inside a character
            cut -= 1
        parts.append(raw[:cut])
        raw, limit = raw[cut:], 74
    return b"\r\n ".join(parts + [raw]) + b"\r\n"


def entries(feed_path) -> list[dict]:
    """One row per repeating entry: its first date, its interval in weeks, and the patient's card."""
    lists = daily_patients.run(feed_path)
    cards = {card["id"].split("#patient-", 1)[-1]: card for card in lists["review"]}
    patients = lists["today"]
    missing = [row["id"] for row in patients if row["id"] not in cards]
    if missing:
        raise ValueError("no question for the patient(s) " + ", ".join(missing))
    weeks = len(patients) // math.gcd(len(patients), 7) if patients else 0
    rows = []
    for week in range(weeks):
        for weekday in range(5):
            day = FIRST_MONDAY + datetime.timedelta(days=7 * week + weekday)
            patient = patients[(day - EPOCH).days % len(patients)]
            rows.append({"day": day, "weeks": weeks, "id": patient["id"], "card": cards[patient["id"]]})
    return rows


def _event(row: dict, origin: str) -> list[str]:
    card, day = row["card"], row["day"]
    link = "%s/?tool=pharmacy.html&patient=%s" % (origin, row["id"])
    about = "%s\n%s\n\nAnswer it here: %s\n\nA made-up patient from the inpatient psychiatry library." % (
        card["ask"], "\n".join("- " + option["name"] for option in card["options"]), link)
    lines = [
        "DTSTART;VALUE=DATE:%s" % day.strftime("%Y%m%d"),
        "DTEND;VALUE=DATE:%s" % (day + datetime.timedelta(days=1)).strftime("%Y%m%d"),
        "RRULE:FREQ=WEEKLY;INTERVAL=%d" % row["weeks"],
        "SUMMARY:" + _text("Practice patient: " + card["patient"]),
        "DESCRIPTION:" + _text(about),
        "URL:" + link,
        "TRANSP:TRANSPARENT",
        "X-MICROSOFT-CDO-BUSYSTATUS:FREE",
    ]
    # The id changes with the entry's own text, so a calendar app drops an entry that changed and takes the
    # new one; it can never keep the old words under a known id.
    uid = hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()[:24]
    return ["BEGIN:VEVENT", "UID:%s@%s" % (uid, origin.split("//", 1)[1]), "DTSTAMP:20270101T000000Z",
            *lines, "END:VEVENT"]


def _nobody(origin: str) -> list[str]:
    """What the file holds with no signed patient. A calendar needs one entry to be valid; this one is over."""
    day = FIRST_MONDAY - datetime.timedelta(days=1)
    return ["BEGIN:VEVENT", "UID:nobody@" + origin.split("//", 1)[1], "DTSTAMP:20270101T000000Z",
            "DTSTART;VALUE=DATE:" + day.strftime("%Y%m%d"), "DTEND;VALUE=DATE:" + FIRST_MONDAY.strftime("%Y%m%d"),
            "SUMMARY:No practice patient right now", "TRANSP:TRANSPARENT", "END:VEVENT"]


def calendar(site: str, feed_path) -> bytes:
    """The whole file."""
    rows, origin = entries(feed_path), share_assets.SITES[site]["origin"]
    lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Psychiatry Clerkship Library//Patient of the day//EN",
             "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:" + _text(TITLE), "X-WR-CALDESC:" + _text(ABOUT),
             "REFRESH-INTERVAL;VALUE=DURATION:P1D", "X-PUBLISHED-TTL:P1D"]
    for row in rows:
        lines += _event(row, origin)
    if not rows:
        lines += _nobody(origin)
    return b"".join(_fold(line) for line in lines + ["END:VCALENDAR"])


def install(out_dir, site: str) -> int:
    """Write the site's calendar and return how many patients it turns through.

    The resident build starts as a copy of the MS3 tree, so this also replaces the file it inherited."""
    feed = Path(out_dir) / "pharmacy_public.json"
    (Path(out_dir) / NAME).write_bytes(calendar(site, feed))
    return len({row["id"] for row in entries(feed)})


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--feed", required=True, help="a built site's pharmacy_public.json")
    parser.add_argument("--site", required=True, choices=sorted(share_assets.SITES))
    args = parser.parse_args(argv)
    sys.stdout.buffer.write(calendar(args.site, args.feed))
    return 0


if __name__ == "__main__":
    sys.exit(main())
