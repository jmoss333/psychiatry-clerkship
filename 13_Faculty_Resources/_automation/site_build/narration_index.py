#!/usr/bin/env python3
"""Resolve 12_Media/narration/narration_manifest.json into the Reader's "Listen" index.

Each row of the manifest is one listen-version script: an AI narration of one reading page in
Dr. Moss's cloned voice (12_Media/narration/README.md). A row renders a player on its page only
when ALL of these hold, and is otherwise left out silently:

  - audio.status is exactly "shipped" -- the last step of the manifest's ladder (none ->
    pending-review -> approved-script -> generated -> listened -> shipped), set by a content PR
    only after the script's Clinical Review Queue row is Approved and the owner has listened and
    said yes. Every other status is a draft and never reaches a learner;
  - the page is attested in 13_Faculty_Resources/reviewed.json -- status exactly "reviewed" (a
    page reopened for review keeps its hash but goes "pending", and loses its player) -- with a
    nonempty contentHash EQUAL to the row's pageContentHash. A narration speaks for the page text it was written from; once the
    page is re-attested at a new hash the old audio is stale and drops off until it is redone.
    (A page whose text drifts without re-attestation keeps its hash here and shows the Reader's
    own pending notice above the player, as every other surface does. edited_since() names those
    pages, and the player then says the recording is older than the page.)

Rows are scoped to a site by `sites` (["ms3"], ["res"] or both). The two learner sites share page
names but not always page text -- the resident welcome.md is a different page from the MS3 one --
so a row speaks only on the sites it lists, and a shipped row with no `sites` aborts the build.

The audio is NOT in this repo and nothing is copied into the build. Each page's joined file is a
public object in the clerkship-listen bucket (12_Media/narration/README.md, "Audio files"), and
the player's src is the row's audio.url. A shipped row is VALIDATED and a broken one aborts the
build: audio.blob7 must be seven hex characters, audio.url must be exactly
<AUDIO_ORIGIN>/listen/v1/<page>/<page>--<blob7>.mp3 (so a player can never point at another host
or another page's file), and audio.duration_secs must be a positive number. AUDIO_ORIGIN must
be allowed by media-src in the _headers CSP that build_deploy.py writes before any row is set
to shipped; tests/listen-audio.test.mjs (with the audio data, #1435) pins the two together.

papers() is the same for 12_Media/narration/paper_manifest.json: short recordings of the papers that
the week pages or the landmark reading name. One speaks for a paper and not for a page, so no
attestation decides whether it plays, only its row's status. What the owner approved is its script,
so a shipped row whose script has changed since it was recorded aborts the build.

Pure and offline: no network, no clock. Same inputs, byte-identical output.
"""

import hashlib
import json
import os
import re
import sys
from pathlib import Path

SITES = ("ms3", "res")
MANIFEST = "12_Media/narration/narration_manifest.json"
PAPERS = "12_Media/narration/paper_manifest.json"
PAPER_SCRIPTS = "12_Media/narration/papers"
REVIEWED = "13_Faculty_Resources/reviewed.json"
SHIPPED = "shipped"
AUDIO_ORIGIN = "https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev"
KEY_PREFIX = "listen/v1"
BLOB7_RE = re.compile(r"^[0-9a-f]{7}$")
PAPER_KEY_RE = re.compile(r"^[a-z]+_\d{4}$")


class NarrationError(Exception):
    pass


def _load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def page_url(slug, blob7):
    """The one url a page's joined audio file may have."""
    stem = slug[:-3] if slug.endswith(".md") else slug
    return "%s/%s/%s/%s--%s.mp3" % (AUDIO_ORIGIN, KEY_PREFIX, stem, stem, blob7)


def paper_url(key, blob7):
    """The one url a paper's recording may have."""
    return "%s/%s/papers/%s--%s.mp3" % (AUDIO_ORIGIN, KEY_PREFIX, key, blob7)


def script_blob(lib, key):
    """The git blob of a paper's script as it stands in this tree."""
    with open(os.path.join(lib, PAPER_SCRIPTS, key + ".listen.md"), "rb") as fh:
        text = fh.read()
    return hashlib.sha1(b"blob %d\0" % len(text) + text).hexdigest()


def _shipped_audio(label, audio, url_of):
    """(url, seconds) of a shipped row's file, once the row says all it must about it."""
    blob7 = audio.get("blob7")
    seconds = audio.get("duration_secs")
    if not isinstance(blob7, str) or not BLOB7_RE.match(blob7):
        raise NarrationError("%s: shipped narration needs audio.blob7, seven hex characters" % label)
    if audio.get("url") != url_of(blob7):
        raise NarrationError("%s: shipped narration needs audio.url to be %s" % (label, url_of(blob7)))
    if not isinstance(seconds, (int, float)) or isinstance(seconds, bool) or seconds <= 0:
        raise NarrationError("%s: shipped narration needs audio.duration_secs, a positive number" % label)
    return audio["url"], seconds


def build(lib, site="ms3"):
    """Return {"voice": str, "pages": {ref: {...}}} for the shipped, current rows of one site."""
    if site not in SITES:
        raise NarrationError("unknown site %r" % (site,))
    manifest_path = os.path.join(lib, MANIFEST)
    if not os.path.exists(manifest_path):
        return {"voice": "", "pages": {}}
    manifest = _load(manifest_path)
    reviewed = _load(os.path.join(lib, REVIEWED))
    voice = ((manifest.get("voice") or {}).get("name")) or ""
    pages = {}
    for row in manifest.get("scripts") or []:
        audio = row.get("audio") or {}
        if audio.get("status") != SHIPPED:
            continue
        slug = row.get("slug")
        if not isinstance(slug, str) or not slug.endswith(".md"):
            raise NarrationError("shipped row has no page slug: %r" % (slug,))
        sites = row.get("sites")
        if not isinstance(sites, list) or not sites or any(s not in SITES for s in sites):
            raise NarrationError("%s: shipped narration needs sites, a list from %s" % (slug, list(SITES)))
        if site not in sites:
            continue
        attested = reviewed.get(slug) or {}
        if attested.get("status") != "reviewed":
            continue  # the page's attestation was withdrawn (reopened as pending): no player
        page_hash = attested.get("contentHash")
        if not isinstance(page_hash, str) or not page_hash or page_hash != row.get("pageContentHash"):
            continue  # stale: the page was re-attested since this narration was written
        url, seconds = _shipped_audio(slug, audio, lambda blob7: page_url(slug, blob7))
        pages[slug] = {
            "src": url,
            "minutes": max(1, int(round(seconds / 60.0))),
            "reviewedAt": row.get("pageReviewedAt") or "",
        }
    return {"voice": voice, "pages": dict(sorted(pages.items()))}


def papers(lib):
    """{paper: {"src", "secs", "replaces", "weekPage"}} for the shipped rows of paper_manifest.json, in its order.

    replaces is the landmark recording whose place it takes on that page (media_guard.py), or None.
    weekPage is False when the row says that no week page names the paper. Only the landmark reading
    can play that one, so it must replace a recording there.
    """
    path = os.path.join(lib, PAPERS)
    if not os.path.exists(path):
        return {}
    live = {}
    for row in _load(path)["papers"]:
        audio = row.get("audio") or {}
        if audio.get("status") != SHIPPED:
            continue
        name, key = row.get("name"), row.get("key")
        if not isinstance(key, str) or not PAPER_KEY_RE.match(key):
            raise NarrationError("%s: a paper's recording needs a key like felitti_1998, not %r" % (name, key))
        if name in live:
            raise NarrationError("%s has two shipped recordings" % name)
        url, seconds = _shipped_audio(name, audio, lambda blob7: paper_url(key, blob7))
        if script_blob(lib, key)[:7] != audio["blob7"]:
            raise NarrationError("%s: %s/%s.listen.md has changed since it was recorded" % (name, PAPER_SCRIPTS, key))
        replaces, week_page = row.get("replaces"), row.get("weekPage", True)
        if not week_page and not replaces:
            raise NarrationError("%s: no week page names it and it replaces no recording, so nothing would play it" % name)
        live[name] = {"src": url, "secs": int(round(seconds)), "replaces": replaces, "weekPage": week_page}
    return live


def build_or_abort(lib, site="ms3"):
    try:
        return build(lib, site)
    except (NarrationError, OSError, ValueError) as err:
        print("BUILD ABORTED — narration: %s" % err)
        raise SystemExit(1)


def edited_since(lib):
    """Refs whose text has changed since it was attested, and so since its narration was written."""
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
    from surface_governance import load_effective_ledger

    return frozenset(load_effective_ledger(Path(lib))[1]["stale"])


def inline(index, shipped_refs=None, edited=()):
    """The value inlined into the page: src/minutes/reviewedAt per ref, scoped to shipped refs.

    A ref in `edited` (edited_since) also carries edited:true, and the player says so.
    """
    pages = {}
    for ref, entry in (index.get("pages") or {}).items():
        if shipped_refs is not None and ref not in shipped_refs:
            continue
        pages[ref] = {"src": entry["src"], "minutes": entry["minutes"], "reviewedAt": entry["reviewedAt"]}
        if ref in edited:
            pages[ref]["edited"] = True
    return {"voice": index.get("voice") or "", "pages": pages}


if __name__ == "__main__":
    root = sys.argv[1] if len(sys.argv) > 1 else os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
    site = sys.argv[2] if len(sys.argv) > 2 else "ms3"
    print(json.dumps(build_or_abort(root, site), indent=2, sort_keys=True))
