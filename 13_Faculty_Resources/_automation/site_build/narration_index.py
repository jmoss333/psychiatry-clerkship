#!/usr/bin/env python3
"""Resolve 12_Media/narration/narration_manifest.json into the Reader's "Listen" index.

Each row of the manifest is one listen-version script: an AI narration of one reading page in
Dr. Moss's cloned voice (12_Media/narration/README.md). A row renders a player on its page only
when ALL of these hold, and is otherwise left out silently:

  - audio.status is exactly "approved" -- the Clinical Review Queue's decision on the script,
    recorded here by a content PR. Every other status (pending-review, generated, ...) is a draft
    and never reaches a learner;
  - the page is attested in 13_Faculty_Resources/reviewed.json -- status exactly "reviewed" (a
    page reopened for review keeps its hash but goes "pending", and loses its player) -- with a
    nonempty contentHash EQUAL to the row's pageContentHash. A narration speaks for the page text it was written from; once the
    page is re-attested at a new hash the old audio is stale and drops off until it is redone.
    (A page whose text drifts without re-attestation keeps its hash here and shows the Reader's
    own pending notice above the player, as every other surface does.)

Rows are scoped to a site by `sites` (["ms3"], ["res"] or both). The two learner sites share page
names but not always page text -- the resident welcome.md is a different page from the MS3 one --
so a row speaks only on the sites it lists, and an approved row with no `sites` aborts the build.

An approved row is then VALIDATED and a broken one aborts the build: its audio file must exist
under 12_Media/narration/audio/, be an .mp3, and carry a positive integer `seconds`. The file is
copied to /audio/narration/<file> in the built site. Git-LFS pointer stubs are caught by the
existing deploy gate (check_lfs_media.py), which scans every shipped .mp3.

Pure and offline: no network, no clock. Same inputs, byte-identical output.
"""

import json
import os
import shutil
import sys

SITES = ("ms3", "res")
MANIFEST = "12_Media/narration/narration_manifest.json"
AUDIO_DIR = "12_Media/narration/audio"
REVIEWED = "13_Faculty_Resources/reviewed.json"
URL_PREFIX = "audio/narration/"


class NarrationError(Exception):
    pass


def _load(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def build(lib, site="ms3"):
    """Return {"voice": str, "pages": {ref: {...}}} for the approved, current rows of one site."""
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
        if audio.get("status") != "approved":
            continue
        slug = row.get("slug")
        if not isinstance(slug, str) or not slug.endswith(".md"):
            raise NarrationError("approved row has no page slug: %r" % (slug,))
        sites = row.get("sites")
        if not isinstance(sites, list) or not sites or any(s not in SITES for s in sites):
            raise NarrationError("%s: approved narration needs sites, a list from %s" % (slug, list(SITES)))
        if site not in sites:
            continue
        attested = reviewed.get(slug) or {}
        if attested.get("status") != "reviewed":
            continue  # the page's attestation was withdrawn (reopened as pending): no player
        page_hash = attested.get("contentHash")
        if not isinstance(page_hash, str) or not page_hash or page_hash != row.get("pageContentHash"):
            continue  # stale: the page was re-attested since this narration was written
        fname = audio.get("file")
        seconds = audio.get("seconds")
        if not isinstance(fname, str) or not fname.endswith(".mp3") or "/" in fname:
            raise NarrationError("%s: approved narration needs audio.file, a bare .mp3 name" % slug)
        if not os.path.isfile(os.path.join(lib, AUDIO_DIR, fname)):
            raise NarrationError("%s: approved narration file is missing: %s/%s" % (slug, AUDIO_DIR, fname))
        if not isinstance(seconds, int) or isinstance(seconds, bool) or seconds <= 0:
            raise NarrationError("%s: approved narration needs audio.seconds, a positive integer" % slug)
        pages[slug] = {
            "src": URL_PREFIX + fname,
            "file": fname,
            "minutes": max(1, int(round(seconds / 60.0))),
            "reviewedAt": row.get("pageReviewedAt") or "",
        }
    return {"voice": voice, "pages": dict(sorted(pages.items()))}


def build_or_abort(lib, site="ms3"):
    try:
        return build(lib, site)
    except (NarrationError, OSError, ValueError) as err:
        print("BUILD ABORTED — narration: %s" % err)
        raise SystemExit(1)


def inline(index, shipped_refs=None):
    """The value inlined into the page: src/minutes/reviewedAt per ref, scoped to shipped refs."""
    pages = {}
    for ref, entry in (index.get("pages") or {}).items():
        if shipped_refs is not None and ref not in shipped_refs:
            continue
        pages[ref] = {"src": entry["src"], "minutes": entry["minutes"], "reviewedAt": entry["reviewedAt"]}
    return {"voice": index.get("voice") or "", "pages": pages}


def copy_audio(lib, out, index, shipped_refs=None):
    """Copy each approved file into <out>/audio/narration/. Returns the copied names."""
    copied = []
    for ref, entry in (index.get("pages") or {}).items():
        if shipped_refs is not None and ref not in shipped_refs:
            continue
        dest_dir = os.path.join(out, "audio", "narration")
        os.makedirs(dest_dir, exist_ok=True)
        shutil.copy2(os.path.join(lib, AUDIO_DIR, entry["file"]), os.path.join(dest_dir, entry["file"]))
        copied.append(entry["file"])
    return copied


if __name__ == "__main__":
    root = sys.argv[1] if len(sys.argv) > 1 else os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
    site = sys.argv[2] if len(sys.argv) > 2 else "ms3"
    print(json.dumps(build_or_abort(root, site), indent=2, sort_keys=True))
