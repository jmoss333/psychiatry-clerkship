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
# The landmark reading is the one exception, for recordings held back on purpose: its entries name
# their papers, so note_held_audio() puts a line of text where the player was, or
# play_voiced_papers() the recording that takes its place.
import json, os, re

from narration_index import AUDIO_ORIGIN

# Media referenced by a <video>/<source> src; poster/img are intentionally out of scope
# (a missing poster still plays; a missing video is the broken-player case we strip).
_VIDEO_EXT = re.compile(r'\.(mp4|webm|mov|m4v|ogg|ogv)$', re.I)
_SRC = re.compile(r'\bsrc\s*=\s*"([^"]+)"', re.I)
_SPOTLIGHT = re.compile(r'<details\b[^>]*\btl-spotlight\b[^>]*>.*?</details>', re.S | re.I)
_VIDEO = re.compile(r'<video\b[^>]*>.*?</video>', re.S | re.I)
_VIDEO_SELFCLOSE = re.compile(r'<video\b[^>]*/>', re.I)
_AUDIO_EXT = re.compile(r'\.(m4a|mp3|wav)$', re.I)
_AUDIO = re.compile(r'<audio\b[^>]*>.*?</audio>', re.S | re.I)
_LENGTH_AND_AUDIO = re.compile(r'(?:_\d{1,2}:[0-5]\d_\n)?' + _AUDIO.pattern, re.S | re.I)

# Where a built site keeps its paper recordings: the quiz and weekly-page set, then the landmark set.
_OE_AUDIO = 'audio_oe/'
_LANDMARK_AUDIO = 'audio/'
LANDMARK_PAGE = 'landmark_trials.md'
# Stands where a held entry had its length and its player: "**Title**  ·  _1:48_", then the player.
HELD_NOTE = '_recording\u00a0off_<br>'
PLAYING_NOW = '**%d of these %d papers have a recording you can play now.** The rest are off while they are corrected.'
# A landmark entry's player with the line above it: "**Title**  ·  _1:48_", then the player.
_LANDMARK_ENTRY = r'_\d{1,2}:[0-5]\d_\n<audio\b[^>]*\bsrc="%s"[^>]*></audio>'
VOICED_ENTRY = "_%d:%02d_<br>_AI narration in Dr. Moss's voice_\n<audio controls preload=\"none\" src=\"%s\"></audio>"


def _resolve(out_dir, built_file, src):
    # content/*.md is injected by the SPA at the SITE ROOT, so "media/x" resolves against
    # out_dir; tools/*.html is served at its own path, so "../media/x" resolves against its dir.
    base = out_dir if built_file.endswith('.md') else os.path.dirname(built_file)
    return os.path.normpath(os.path.join(base, src))


def _block_is_broken(out_dir, built_file, block, ext=_VIDEO_EXT):
    # Narrations live on the audio host and are never files of the build (narration_index.py).
    srcs = [s for s in _SRC.findall(block) if ext.search(s) and not s.startswith(AUDIO_ORIGIN + '/')]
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
    held file the build does not contain (it was probably renamed). Pages are copied later:
    note_held_audio() covers the landmark reading, and strip_missing_media() stops the build if
    any other page still plays a held recording. Returns the held file names.
    """
    with open(media_manifest_path, encoding='utf-8') as fh:
        records = [r for r in json.load(fh)['audio']
                   if r['file'].startswith((_OE_AUDIO, _LANDMARK_AUDIO))]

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
        print('paper recordings: held back %d%s'
              % (len(held), ': ' + ', '.join(held) if held else ''))
    return held


def play_voiced_papers(out_dir, papers, held, verbose=True):
    """Give the built landmark reading the recordings in Dr. Moss's voice that take an older one's place.

    `papers` is narration_index.papers(); `held` is what strip_held_audio() returned. Runs before
    note_held_audio(), which would otherwise say that the recording is off. Only the length and the
    player change, so the entry keeps its title and its link to the paper, and the page's source
    and its sign-off are untouched.

    Stops the build when the older recording is still served, because one paper would then have two,
    and when the reading has no such player to replace. Returns how many players were replaced.
    """
    voiced = [(name, row) for name, row in papers.items() if row['replaces']]
    page = os.path.join(out_dir, 'content', LANDMARK_PAGE)
    if voiced:
        with open(page, encoding='utf-8') as fh:
            text = fh.read()
        for name, row in voiced:
            old = row['replaces']
            if old not in held:
                raise SystemExit('%s now plays in Dr. Moss\'s voice, so media_manifest.json must hold '
                                 'back the recording it replaces: "served": false for %s%s'
                                 % (name, _LANDMARK_AUDIO, old))
            entry = VOICED_ENTRY % (row['secs'] // 60, row['secs'] % 60, row['src'])
            text, found = re.subn(_LANDMARK_ENTRY % re.escape(_LANDMARK_AUDIO + old), lambda _m: entry, text)
            if found != 1:
                raise SystemExit('%s: expected one player for %s%s on %s, found %d'
                                 % (name, _LANDMARK_AUDIO, old, LANDMARK_PAGE, found))
        with open(page, 'w', encoding='utf-8') as fh:
            fh.write(text)

    if verbose:
        print("paper recordings: %d on the landmark reading in Dr. Moss's voice" % len(voiced))
    return len(voiced)


def note_held_audio(out_dir, held, verbose=True):
    """Put a line of text where the built landmark reading would play a held-back recording.

    `held` is what strip_held_audio() returned. Only landmark players become text, because each
    entry still has its title and paper to read. A weekly page's Listen line has nothing else in it,
    so a held recording there still stops the build in strip_missing_media(). While any landmark
    recording is off, the reading also says how many play, above its first theme. Returns how many
    players were replaced.
    """
    noted = 0

    def _note(match):
        nonlocal noted
        srcs = _SRC.findall(match.group(0))
        if not srcs or not all(s.startswith(_LANDMARK_AUDIO) and os.path.basename(s) in held
                               for s in srcs):
            return match.group(0)
        noted += 1
        return HELD_NOTE

    content = os.path.join(out_dir, 'content')
    for name in sorted(os.listdir(content)):
        if not name.endswith('.md'):
            continue
        path = os.path.join(content, name)
        with open(path, encoding='utf-8') as fh:
            before = fh.read()
        off_before = noted
        after = _LENGTH_AND_AUDIO.sub(_note, before)
        if name == LANDMARK_PAGE and noted > off_before:
            playing = len(_AUDIO.findall(after))
            count = PLAYING_NOW % (playing, playing + noted - off_before)
            after = re.sub(r'^## ', lambda _m: count + '\n\n## ', after, count=1, flags=re.M)
        if after != before:
            with open(path, 'w', encoding='utf-8') as fh:
                fh.write(after)

    if verbose:
        print('paper recordings: %d player(s) on the landmark reading replaced by a note' % noted)
    return noted
