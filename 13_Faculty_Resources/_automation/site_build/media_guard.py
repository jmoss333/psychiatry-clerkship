# media_guard.py — strip <video> embeds whose asset never shipped, so no broken
# players reach a built site. Shared by build_deploy.py (ms3) and resident_section.py (res);
# each calls strip_missing_media(OUT) at the END of its build, after all content + media are
# in place. Non-destructive to SOURCE — it only edits files already copied into the build dir,
# so a source embed auto-reactivates the moment its real .mp4 is exported and copied.
#
# Why this exists: content authored during the 2026-07 video handoff embeds per-week
# (week-intro-N.mp4) and per-tool (tool-spotlight-X.mp4) clips that were never exported —
# only the two combined reels were. Those 12 embeds otherwise ship pointing at 404s.
# The QA gate (check-static-site.mjs) independently HARD-fails on any surviving broken ref.
#
# Audio gets the same test but is never stripped: a page that plays a recording the site does not
# have stops the build. Taking out only the player would leave its title with nothing to press.
import json, os, re

# Media referenced by a <video>/<source> src; poster/img are intentionally out of scope
# (a missing poster still plays; a missing video is the broken-player case we strip).
_VIDEO_EXT = re.compile(r'\.(mp4|webm|mov|m4v|ogg|ogv)$', re.I)
_SRC = re.compile(r'\bsrc\s*=\s*"([^"]+)"', re.I)
_SPOTLIGHT = re.compile(r'<details\b[^>]*\btl-spotlight\b[^>]*>.*?</details>', re.S | re.I)
_VIDEO = re.compile(r'<video\b[^>]*>.*?</video>', re.S | re.I)
_VIDEO_SELFCLOSE = re.compile(r'<video\b[^>]*/>', re.I)
_AUDIO_EXT = re.compile(r'\.(m4a|mp3|wav)$', re.I)
_AUDIO = re.compile(r'<audio\b[^>]*>.*?</audio>', re.S | re.I)


def _resolve(out_dir, built_file, src):
    # content/*.md is injected by the SPA at the SITE ROOT, so "media/x" resolves against
    # out_dir; tools/*.html is served at its own path, so "../media/x" resolves against its dir.
    base = out_dir if built_file.endswith('.md') else os.path.dirname(built_file)
    return os.path.normpath(os.path.join(base, src))


def _block_is_broken(out_dir, built_file, block, ext=_VIDEO_EXT):
    srcs = [s for s in _SRC.findall(block) if ext.search(s)]
    if not srcs:
        return False  # no media source of this kind in this block — leave it alone
    # broken only if EVERY source is missing (one surviving <source> is a valid fallback)
    return all(not os.path.isfile(_resolve(out_dir, built_file, s)) for s in srcs)


def strip_missing_media(out_dir, verbose=True):
    """Remove video embeds with no on-disk asset from a built site. Returns (files_changed, blocks_removed).

    Stops the build if a page plays a recording the site does not have, naming both. A player whose
    src is filled in later by a script (the voice clips on a few pages) has no address to check.
    """
    targets = []
    for sub, ext in (('content', '.md'), ('tools', '.html')):
        d = os.path.join(out_dir, sub)
        if os.path.isdir(d):
            targets += [os.path.join(d, f) for f in os.listdir(d) if f.endswith(ext)]

    files_changed = 0
    blocks_removed = 0
    removed_srcs = []
    silent = []

    for fp in targets:
        with open(fp, encoding='utf-8') as fh:
            txt = orig = fh.read()

        def _drop(m):
            nonlocal blocks_removed
            if _block_is_broken(out_dir, fp, m.group(0)):
                blocks_removed += 1
                removed_srcs.extend(s for s in _SRC.findall(m.group(0)) if _VIDEO_EXT.search(s))
                return ''
            return m.group(0)

        txt = _SPOTLIGHT.sub(_drop, txt)        # whole "See it in action" wrapper (tool pages)
        txt = _VIDEO.sub(_drop, txt)            # bare <video>...</video> (week pages)
        txt = _VIDEO_SELFCLOSE.sub(_drop, txt)  # <video ... /> defensive

        if txt != orig:
            with open(fp, 'w', encoding='utf-8') as fh:
                fh.write(txt)
            files_changed += 1

        silent += ['%s plays %s' % (os.path.basename(fp), ', '.join(_SRC.findall(block)))
                   for block in _AUDIO.findall(txt)
                   if _block_is_broken(out_dir, fp, block, _AUDIO_EXT)]

    if silent:
        raise SystemExit('This site has no such recording: %s. If media_manifest.json holds it '
                         'back, take it off that page too (weekly pages list theirs in '
                         'pairings.json).' % '; '.join(silent))

    if verbose:
        if blocks_removed:
            print("media guard: stripped %d broken video embed(s) across %d file(s): %s"
                  % (blocks_removed, files_changed, ", ".join(sorted(set(removed_srcs)))))
        else:
            print("media guard: no broken video embeds found")
    return files_changed, blocks_removed


def strip_held_audio(out_dir, media_manifest_path, verbose=True):
    """Take paper-overview recordings marked "served": false back out of a built site.

    media_manifest.json already says, per recording, whether learners are served it. This makes
    the build obey that flag: the audio file is removed (its direct link would still play) and
    the matching quiz deck loses its player but keeps its questions. SOURCE is untouched, so
    setting the flag back to true puts the recording back on the next build.

    Stops the build when a hold could not take effect: a flag that is not true or false, or a
    held file the build does not contain (it was probably renamed). strip_missing_media() stops it
    later if a page still plays a held recording. Returns the held file names.
    """
    with open(media_manifest_path, encoding='utf-8') as fh:
        records = [r for r in json.load(fh)['audio'] if r['file'].startswith('audio_oe/')]

    held = []
    for record in records:
        if not isinstance(record.get('served'), bool):
            raise SystemExit('media_manifest.json: "served" must be true or false for %s, not %r'
                             % (record['file'], record.get('served')))
        if not record['served']:
            path = os.path.join(out_dir, record['file'])
            if not os.path.isfile(path):
                raise SystemExit('media_manifest.json holds back %s, but the build has no such '
                                 'recording. If it was renamed, update its record too.'
                                 % record['file'])
            os.remove(path)
            held.append(os.path.basename(path))

    if held:
        quizzes_path = os.path.join(out_dir, 'tools', 'quizzes.json')
        with open(quizzes_path, encoding='utf-8') as fh:
            quizzes = json.load(fh)
        for deck in quizzes['decks']:
            if deck.get('audio') in held:
                for key in ('audio', 'audioDur', 'oe'):
                    deck.pop(key, None)
        with open(quizzes_path, 'w', encoding='utf-8') as fh:
            json.dump(quizzes, fh)

    if verbose:
        print('OE audio: held back %d recording(s)%s'
              % (len(held), ': ' + ', '.join(held) if held else ''))
    return held
