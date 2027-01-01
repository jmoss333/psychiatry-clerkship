#!/usr/bin/env python3
"""Write each learner site's podcast feed: /podcast/feed.xml and its cover.

Every recording in Dr. Moss's narration voice that a site plays today is one episode:
narration_index.build() decides the readings and narration_index.papers() the papers, so the feed
and the players cannot disagree about what is current. It is stricter in one place. A reading whose
page was edited after it was signed keeps its player, with a notice above it. A podcast app has
nowhere to show that notice, so the feed leaves the reading out.

RECORDINGS THAT GO OUT OF DATE. A feed cannot reach into a phone. An app may keep an episode it
downloaded, and AntennaPod also keeps listing an episode that has left the feed. So a recording that
is no longer current is not just dropped. Its entry stays under the same guid with the title "Out of
date", a line that says to read the page, and no audio file. An app that keeps old episodes then
retitles its copy, and a new listener is never offered the old audio.

podcast_feed.json is what makes that possible: the day each recording first went into the feed, under
its file name (<page or paper>--<blob7>). It is ADD-ONLY. A current recording with no line there aborts
the build, and a line whose recording is no longer current becomes the notice above.

Nothing on the sites links here, and <itunes:block> asks directories not to list the show. That is
unlisted, not private: anyone who has the address can listen. Pure and offline, like narration_index.
"""

import json
import os
import re
import shutil
import sys
from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
from xml.sax.saxutils import escape, quoteattr

import narration_index
import share_assets

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLISHED = os.path.join(HERE, "podcast_feed.json")
COVER_SIZE = (1400, 1400)
ENTRY_RE = re.compile(r"^([a-z0-9_]+)--[0-9a-f]{7}$")
PAPER_PAGE = "landmark_trials.md"
SHOWS = {
    "ms3": {"title": "Inpatient Psychiatry Readings: Students", "cover": "podcast-ms3.png"},
    "res": {"title": "Inpatient Psychiatry Readings: Residents", "cover": "podcast-res.png"},
}
ABOUT = (
    "The clerkship library's readings and paper summaries, to listen to on the way in. "
    "AI narration in Dr. Joshua Moss's voice. For teaching only. The written page is always the "
    "current version: if a recording and its page differ, go by the page."
)


class FeedError(narration_index.NarrationError):
    pass


def _title(path, prefix):
    with open(path, encoding="utf-8") as fh:
        first = fh.readline().strip()
    if not first.startswith(prefix):
        raise FeedError("%s: the first line must start with %r" % (path, prefix))
    return first[len(prefix):]


def _recordings(lib, site):
    """{page or paper key: {title, page, row}} for every recording this site could play, in manifest order."""
    known = {}
    for row in narration_index._load(os.path.join(lib, narration_index.MANIFEST))["scripts"]:
        if site in (row.get("sites") or []):
            title = _title(os.path.join(lib, row["script"]), "# Listen version: ")
            known[row["slug"][:-3]] = {"title": title, "page": row["slug"], "audio": row["audio"],
                                       "reviewed": row.get("pageReviewedAt")}
    for row in narration_index._load(os.path.join(lib, narration_index.PAPERS))["papers"]:
        path = os.path.join(lib, narration_index.PAPER_SCRIPTS, row["key"] + ".listen.md")
        known[row["key"]] = {"title": "Paper: " + _title(path, "# Paper recording: "), "page": PAPER_PAGE,
                             "audio": row["audio"], "reviewed": None}
    return known


def _file_name(url):
    return url.rsplit("/", 1)[1][:-len(".mp3")]


def episodes(lib, site, published, edited=()):
    """The feed's entries, newest first: {id, title, page, day, audio or None, newer}."""
    known = _recordings(lib, site)
    live = [_file_name(entry["src"]) for ref, entry in narration_index.build(lib, site)["pages"].items()
            if ref not in edited]
    live += [_file_name(entry["src"]) for entry in narration_index.papers(lib).values()]
    missing = sorted(set(live) - set(published))
    if missing:
        raise FeedError("add the day it goes live to podcast_feed.json for: %s" % ", ".join(missing))
    order = {key: at for at, key in enumerate(known)}
    out = []
    for name, day in published.items():
        match = ENTRY_RE.match(name)
        if not match:
            raise FeedError("podcast_feed.json: %r is not <page or paper>--<blob7>" % name)
        key = match.group(1)
        if key not in known:
            continue  # the other site's page
        rec = known[key]
        out.append({
            "id": name, "title": rec["title"], "page": rec["page"], "reviewed": rec["reviewed"],
            "day": datetime.strptime(day, "%Y-%m-%d").replace(hour=12, tzinfo=timezone.utc)
            - timedelta(minutes=order[key]),
            "audio": rec["audio"] if name in live else None,
            "newer": any(other.startswith(key + "--") for other in live),
        })
    return sorted(out, key=lambda episode: (episode["day"], episode["id"]), reverse=True)


def _item(episode, origin):
    link = "%s/?page=%s" % (origin, episode["page"])
    audio = episode["audio"]
    if audio:
        title = episode["title"]
        checked = " It speaks for the page as reviewed on %s." % episode["reviewed"] if episode["reviewed"] else ""
        about = ("AI narration in Dr. Moss's voice.%s If the page now says something different, go by the page: %s"
                 % (checked, link))
    else:
        title = "Out of date, read the page instead: " + episode["title"]
        about = ("This recording no longer matches the library. Please delete any copy on your phone and read the page: %s%s"
                 % (link, " A newer recording is in this feed." if episode["newer"] else ""))
    lines = [
        "<title>%s</title>" % escape(title),
        "<description>%s</description>" % escape(about),
        "<link>%s</link>" % escape(link),
        '<guid isPermaLink="false">clerkship-listen:%s</guid>' % episode["id"],
        "<pubDate>%s</pubDate>" % format_datetime(episode["day"]),
        "<itunes:explicit>false</itunes:explicit>",
    ]
    if audio:
        lines += [
            '<enclosure url=%s length="%d" type="audio/mpeg"/>' % (quoteattr(audio["url"]), audio["bytes"]),
            "<itunes:duration>%d</itunes:duration>" % round(audio["duration_secs"]),
        ]
    return "    <item>\n%s\n    </item>" % "\n".join("      " + line for line in lines)


def render(site, entries, cover_url=None):
    origin = share_assets.SITES[site]["origin"]
    show = SHOWS[site]
    head = [
        "<title>%s</title>" % escape(show["title"]),
        "<link>%s/</link>" % origin,
        "<description>%s</description>" % escape(ABOUT),
        "<language>en-us</language>",
        "<itunes:author>Joshua Moss, MD</itunes:author>",
        "<itunes:image href=%s/>" % quoteattr(cover_url or origin + "/podcast/cover.png"),
        '<itunes:category text="Education"/>',
        "<itunes:explicit>false</itunes:explicit>",
        "<itunes:type>episodic</itunes:type>",
        "<itunes:block>Yes</itunes:block>",
    ]
    return ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd">\n  <channel>\n'
            + "\n".join("    " + line for line in head) + "\n"
            + "\n".join(_item(episode, origin) for episode in entries)
            + "\n  </channel>\n</rss>\n")


def install(lib, out, site):
    """Write out/podcast/ for one site, replacing the copy the resident build inherits. Returns a summary."""
    cover = os.path.join(share_assets.BRAND, SHOWS[site]["cover"])
    if share_assets.png_size(cover) != COVER_SIZE:
        raise FeedError("%s must be %dx%d" % ((cover,) + COVER_SIZE))
    entries = episodes(lib, site, narration_index._load(PUBLISHED)["published"], narration_index.edited_since(lib))
    # A preview serves its own copy of the cover, because production has none until the feed ships.
    preview = os.environ.get("DEPLOY_PRIME_URL") if os.environ.get("CONTEXT") == "deploy-preview" else None
    folder = os.path.join(out, "podcast")
    shutil.rmtree(folder, ignore_errors=True)
    os.makedirs(folder)
    shutil.copyfile(cover, os.path.join(folder, "cover.png"))
    with open(os.path.join(folder, "feed.xml"), "w", encoding="utf-8") as fh:
        fh.write(render(site, entries, preview + "/podcast/cover.png" if preview else None))
    playable = sum(1 for episode in entries if episode["audio"])
    return "%d episode(s), %d out-of-date notice(s)" % (playable, len(entries) - playable)


def install_or_abort(lib, out, site):
    try:
        return install(lib, out, site)
    except (narration_index.NarrationError, OSError, ValueError, KeyError) as err:
        print("BUILD ABORTED — podcast feed: %s" % err)
        raise SystemExit(1)


if __name__ == "__main__":
    print(install_or_abort(sys.argv[1], sys.argv[2], sys.argv[3]))
