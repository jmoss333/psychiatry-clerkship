#!/usr/bin/env python3
"""Listen block: an audio player for a page's narration, on the BUILT copy only.

Registry: 12_Media/narration/narration_manifest.json, one row per listen-version script.
The audio itself is not in this repo: each row's audio.url is a public object in the
clerkship-listen bucket (see 12_Media/narration/README.md, "Audio files").

A player renders for a page on a site only when ALL of these hold:
  * the row's audio.status is exactly "shipped" (set only after the script's Clinical
    Review Queue row is Approved and the owner says yes);
  * the site is listed in the row's `sites`;
  * audio.url is on the one allowed host and matches the key layout for that page.
Anything else renders nothing, and removes a block an earlier pass left behind: the
resident site starts as a copy of the MS3 build, so a page that speaks on MS3 only must
lose the inherited player there. Same replace-in-place contract as topic_hub_block.py.

The source page is never edited, so attestation hashes do not move. No marker: the block
goes directly under the page's first H1, or at the top when the page has none.
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
MANIFEST = "12_Media/narration/narration_manifest.json"
SITES = ("ms3", "res")
SHIPPED = "shipped"

# The only host a player may point at. The same origin is in media-src in the _headers CSP
# that build_deploy.py writes; tests/listen-audio.test.mjs pins the two together.
AUDIO_ORIGIN = "https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev"
KEY_PREFIX = "listen/v1"
BLOB7_RE = re.compile(r"^[0-9a-f]{7}$")

LABEL = "Listen to this page"
DISCLOSURE = "AI narration in Dr. Moss's voice."

BLOCK_RE = re.compile(
    r'\n*<div class="listen-block" data-listen="[^"]*">.*?</div>\n*', re.S
)
H1_RE = re.compile(r"^# .*$", re.M)


def load(lib_root, manifest_path=MANIFEST):
    """Rows of the narration manifest keyed by page slug."""
    with open(os.path.join(lib_root, manifest_path), encoding="utf-8") as fh:
        manifest = json.load(fh)
    return {"rows": {row["slug"]: row for row in manifest.get("scripts", [])}}


def page_url(slug, blob7):
    """The one url a page's joined audio file may have."""
    stem = slug[:-3] if slug.endswith(".md") else slug
    return "%s/%s/%s/%s--%s.mp3" % (AUDIO_ORIGIN, KEY_PREFIX, stem, stem, blob7)


def url_problem(row):
    """Why this row's audio.url cannot be played, or None when it is well-formed."""
    audio = row.get("audio") or {}
    blob7 = audio.get("blob7") or ""
    if not BLOB7_RE.match(blob7):
        return "audio.blob7 %r is not seven hex characters" % blob7
    want = page_url(row["slug"], blob7)
    if audio.get("url") != want:
        return "audio.url %r is not %r" % (audio.get("url"), want)
    return None


def shipped_on(data, slug, site):
    """True when the page has a shipped narration that speaks on this site."""
    row = data["rows"].get(slug)
    if not row or site not in row.get("sites", []):
        return False
    return (row.get("audio") or {}).get("status") == SHIPPED


def _esc(text):
    return str(text).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _attr(text):
    return _esc(text).replace('"', "&quot;")


def _minutes(seconds):
    """Whole minutes, rounded, never below one: '6 min'."""
    return "%d min" % max(1, int(round(float(seconds) / 60.0)))


def render(data, slug, site):
    """The player block for (page, site), or '' when nothing should show."""
    if not shipped_on(data, slug, site):
        return ""
    row = data["rows"][slug]
    problem = url_problem(row)
    if problem:
        # A shipped row the player cannot honour is a registry mistake, not a reason to
        # ship a page with a dead or off-host player. Fail the build and name the row.
        raise SystemExit("narration_manifest.json: %s is shipped but %s" % (slug, problem))
    audio = row["audio"]
    length = (" (%s)" % _minutes(audio["duration_secs"])) if audio.get("duration_secs") else ""
    return "\n".join(
        [
            '<div class="listen-block" data-listen="%s">' % _attr(slug),
            '<p class="listen-label"><strong>%s</strong>%s — %s</p>'
            % (_esc(LABEL), _esc(length), _esc(DISCLOSURE)),
            '<audio controls preload="none" src="%s" aria-label="%s"></audio>'
            % (_attr(audio["url"]), _attr(LABEL)),
            "</div>",
        ]
    )


def inject_markdown(text, data, dst, site):
    """Place, replace or remove the block on a built page. Returns (text, changed)."""
    slug = os.path.basename(dst)
    block = render(data, slug, site)
    if BLOCK_RE.search(text):
        if not block:
            return BLOCK_RE.sub("\n\n", text, count=1), True
        return BLOCK_RE.sub(lambda _m: "\n\n" + block + "\n\n", text, count=1), True
    if not block:
        return text, False
    match = H1_RE.search(text)
    if match:
        head, tail = text[: match.end()], text[match.end():]
        return head + "\n\n" + block + "\n\n" + tail.lstrip("\n"), True
    return block + "\n\n" + text, True


def _lib_root():
    return os.path.abspath(os.path.join(HERE, "..", "..", ".."))


def main(argv):
    import argparse

    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--manifest", help="read this manifest instead of the repo's")
    parser.add_argument("--inject", metavar="SLUG", help="inject into markdown read from stdin")
    parser.add_argument("--site", choices=SITES, default="ms3")
    args = parser.parse_args(argv)
    lib = _lib_root()
    data = load(lib, args.manifest) if args.manifest else load(lib)
    if args.inject:
        out, changed = inject_markdown(sys.stdin.read(), data, args.inject, args.site)
        json.dump({"text": out, "changed": changed}, sys.stdout)
        return 0
    for site in SITES:
        slugs = sorted(s for s in data["rows"] if shipped_on(data, s, site))
        print("%s: %d page(s) with a shipped narration" % (site, len(slugs)))
        for slug in slugs:
            print("  " + slug)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
