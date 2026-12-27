# Run: python3 test_media_guard.py   (no framework; plain asserts, exits non-zero on failure)
import ast, json, os, tempfile, shutil
import media_guard
from media_guard import strip_missing_media

def _w(path, txt):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(txt)

def main():
    out = tempfile.mkdtemp(prefix="mediaguard_test_")
    try:
        os.makedirs(os.path.join(out, "media"), exist_ok=True)
        # only the hero clip exists on disk
        _w(os.path.join(out, "media", "hero.mp4"), "x")

        # content page: one PRESENT hero video + one MISSING week clip
        _w(os.path.join(out, "content", "week1.md"),
           "# Week 1\n\n"
           '<video src="media/hero.mp4" controls></video>\n\n'
           '<video src="media/week-intro-1.mp4" autoplay muted loop playsinline\n'
           '  aria-label="week 1 preview"></video>\n\n'
           "Body text stays.\n")

        # tool page: spotlight <details> wrapping a MISSING clip (resolves via ../media)
        _w(os.path.join(out, "tools", "bfcrs.html"),
           "<body>\n"
           '<details class="tl-spotlight"><summary>See it in action</summary>\n'
           '  <video src="../media/tool-spotlight-bfcrs.mp4" muted loop></video>\n'
           "</details>\n"
           "<div id=root></div>\n</body>\n")

        files_changed, blocks_removed = strip_missing_media(out, verbose=False)

        wk = open(os.path.join(out, "content", "week1.md"), encoding="utf-8").read()
        tl = open(os.path.join(out, "tools", "bfcrs.html"), encoding="utf-8").read()

        assert "media/hero.mp4" in wk, "present hero video must be kept"
        assert "week-intro-1.mp4" not in wk, "missing week clip must be stripped"
        assert "Body text stays." in wk, "surrounding prose must be preserved"
        assert "tool-spotlight-bfcrs.mp4" not in tl, "missing tool clip must be stripped"
        assert "tl-spotlight" not in tl, "orphan spotlight <details> wrapper must be removed"
        assert "See it in action" not in tl, "orphan caption must be removed with the wrapper"
        assert "<div id=root>" in tl, "tool body must be preserved"
        assert blocks_removed == 2, "expected exactly 2 broken embeds removed, got %d" % blocks_removed

        # idempotent: a second pass removes nothing
        _, again = strip_missing_media(out, verbose=False)
        assert again == 0, "guard must be idempotent"

        print("test_media_guard: OK (%d files changed, %d blocks removed, idempotent)"
              % (files_changed, blocks_removed))
    finally:
        shutil.rmtree(out, ignore_errors=True)



def _built_site(out, records, decks):
    """A tiny built site: one audio file per record, a quiz file, and the media list."""
    for rec in records:
        _w(os.path.join(out, rec["file"]), "sound")
    _w(os.path.join(out, "tools", "quizzes.json"), json.dumps({"decks": decks}))
    listing = os.path.join(out, "media_manifest.json")
    _w(listing, json.dumps({"_note": "n", "audio": records, "video": []}))
    return listing


def _decks(out):
    with open(os.path.join(out, "tools", "quizzes.json"), encoding="utf-8") as fh:
        return json.load(fh)["decks"]


def _stops(call):
    """The message a build-stopping call exits with, or None if it did not stop."""
    try:
        call()
    except SystemExit as stop:
        return str(stop)
    return None


def test_held_recording_is_neither_downloadable_nor_playable():
    out = tempfile.mkdtemp(prefix="mediaguard_test_")
    try:
        kept = {"id": 2, "title": "Kept", "audio": "OE-02_kept.m4a", "audioDur": "2:00", "oe": "02"}
        silent = {"id": 3, "title": "Never had one"}
        listing = _built_site(
            out,
            [{"file": "audio_oe/OE-01_held.m4a", "served": False},
             {"file": "audio_oe/OE-02_kept.m4a", "served": True}],
            [{"id": 1, "title": "Held", "audio": "OE-01_held.m4a", "audioDur": "1:00", "oe": "01"},
             kept, silent])

        held = media_guard.strip_held_audio(out, listing, verbose=False)

        assert held == ["OE-01_held.m4a"], "must report what it held back, got %r" % (held,)
        assert not os.path.exists(os.path.join(out, "audio_oe", "OE-01_held.m4a")), \
            "a held recording must not stay on the site, where its direct link still plays"
        assert os.path.exists(os.path.join(out, "audio_oe", "OE-02_kept.m4a")), \
            "a served recording must stay"
        assert _decks(out) == [{"id": 1, "title": "Held"}, kept, silent], \
            "only the held deck may lose its player, and it must keep its questions"
    finally:
        shutil.rmtree(out, ignore_errors=True)


def test_hold_that_matches_no_recording_stops_the_build():
    # Known miss it exists to stop: the recording is renamed, the hold still names the old file,
    # and the recording quietly goes back on the site.
    out = tempfile.mkdtemp(prefix="mediaguard_test_")
    try:
        listing = _built_site(out, [{"file": "audio_oe/OE-01_old-name.m4a", "served": False}], [])
        os.rename(os.path.join(out, "audio_oe", "OE-01_old-name.m4a"),
                  os.path.join(out, "audio_oe", "OE-01_new-name.m4a"))
        message = _stops(lambda: media_guard.strip_held_audio(out, listing, verbose=False))
        assert message and "OE-01_old-name.m4a" in message, \
            "a hold that matches nothing must stop the build and name the file, got %r" % (message,)
    finally:
        shutil.rmtree(out, ignore_errors=True)


def test_mistyped_flag_stops_the_build():
    # Known miss: "false" in quotes is not false, so the hold would silently not apply.
    for typo in ("false", None, 0):
        out = tempfile.mkdtemp(prefix="mediaguard_test_")
        try:
            listing = _built_site(out, [{"file": "audio_oe/OE-01_x.m4a", "served": typo}], [])
            message = _stops(lambda: media_guard.strip_held_audio(out, listing, verbose=False))
            assert message and "OE-01_x.m4a" in message, \
                "served=%r must stop the build and name the file, got %r" % (typo, message)
        finally:
            shutil.rmtree(out, ignore_errors=True)


def test_page_that_still_plays_a_held_recording_stops_the_build():
    # Known miss: six paper recordings also play on weekly pages, which the hold does not edit.
    # The file came off the site, the page kept its player, and pressing play did nothing.
    out = tempfile.mkdtemp(prefix="mediaguard_test_")
    try:
        listing = _built_site(out, [{"file": "audio_oe/OE-01_held.m4a", "served": False},
                                    {"file": "audio_oe/OE-02_kept.m4a", "served": True}], [])
        media_guard.strip_held_audio(out, listing, verbose=False)
        page = os.path.join(out, "content", "week5.md")
        player = '<li>Listen<br><audio controls preload="none" src="audio_oe/%s"></audio></li>\n'

        _w(page, player % "OE-02_kept.m4a")
        assert _stops(lambda: strip_missing_media(out, verbose=False)) is None, \
            "a page whose recording is on the site must build"

        _w(page, player % "OE-01_held.m4a")
        message = _stops(lambda: strip_missing_media(out, verbose=False))
        assert message and "week5.md" in message and "OE-01_held.m4a" in message, \
            "a page playing a held recording must stop the build and name both, got %r" % (message,)
    finally:
        shutil.rmtree(out, ignore_errors=True)


def test_held_landmark_recording_leaves_a_note_beside_its_paper():
    # Known miss: the hold only knew the quiz recordings, so a landmark overview that got its own
    # paper's result backwards could not be taken off the reading that plays it.
    out = tempfile.mkdtemp(prefix="mediaguard_test_")
    try:
        listing = _built_site(out, [{"file": "audio/09_LM_held.m4a", "served": False}], [])
        _w(os.path.join(out, "audio", "01_LM_kept.m4a"), "sound")
        page = os.path.join(out, "content", "landmark_trials.md")
        entry = ('**%s**  \u00b7  _1:48_\n%s\n'
                 '<a href="https://doi.org/10.1/%s" target="_blank" rel="noopener">Paper (DOI)</a>\n\n')
        player = '<audio controls preload="none" src="audio/%s"></audio>'
        kept = entry % ("Kept 2005", player % "01_LM_kept.m4a", "kept")
        _w(page, "# Landmarks\n\n" + entry % ("Held 2006", player % "09_LM_held.m4a", "held") + kept)

        held = media_guard.strip_held_audio(out, listing, verbose=False)
        noted = media_guard.note_held_audio(out, held, verbose=False)

        assert not os.path.exists(os.path.join(out, "audio", "09_LM_held.m4a")), \
            "a held recording must not stay on the site, where its direct link still plays"
        assert os.path.exists(os.path.join(out, "audio", "01_LM_kept.m4a")), \
            "a recording with no hold must stay"
        with open(page, encoding="utf-8") as fh:
            assert fh.read() == ("# Landmarks\n\n"
                                 + (entry % ("Held 2006", "", "held")).replace(
                                     "_1:48_\n", media_guard.HELD_NOTE) + kept), \
                "the held entry gives up its player and its length, and keeps its title and paper link"
        assert noted == 1, "must count the players it replaced, got %r" % (noted,)
        assert _stops(lambda: strip_missing_media(out, verbose=False)) is None, \
            "a reading whose held players are all text must build"
    finally:
        shutil.rmtree(out, ignore_errors=True)


def test_landmark_reading_says_how_many_recordings_play():
    # Known miss: half of the entries said that their recording was off, under an opening line that
    # still promised fifty of them.
    out = tempfile.mkdtemp(prefix="mediaguard_test_")
    try:
        records = [{"file": "audio/%02d_LM.m4a" % n, "served": n > 1} for n in (1, 2, 3)]
        listing = _built_site(out, records, [])
        page = os.path.join(out, "content", "landmark_trials.md")
        opening = "# Landmarks\n\n> Three papers as audio overviews.\n\n"
        entries = "".join('## Theme %d\n**Paper %d**  \u00b7  _1:48_\n'
                          '<audio controls preload="none" src="audio/%02d_LM.m4a"></audio>\n\n' % (n, n, n)
                          for n in (1, 2, 3))
        _w(page, opening + entries)
        held = media_guard.strip_held_audio(out, listing, verbose=False)
        media_guard.note_held_audio(out, held, verbose=False)
        with open(page, encoding="utf-8") as fh:
            text = fh.read()
        assert text.startswith(opening + media_guard.PLAYING_NOW % (2, 3) + "\n\n## Theme 1\n"), \
            "the count belongs between the opening and the first theme, got %r" % (text[:220],)

        _w(page, opening + entries)
        media_guard.note_held_audio(out, [], verbose=False)
        with open(page, encoding="utf-8") as fh:
            assert fh.read() == opening + entries, "with nothing held back the page needs no count"
    finally:
        shutil.rmtree(out, ignore_errors=True)


def test_note_never_replaces_a_weekly_page_player():
    # A weekly page's Listen line holds only the recording, so its hold must keep stopping the build.
    out = tempfile.mkdtemp(prefix="mediaguard_test_")
    try:
        listing = _built_site(out, [{"file": "audio_oe/OE-01_held.m4a", "served": False}], [])
        page = os.path.join(out, "content", "week5.md")
        _w(page, '<li>Listen<br><audio controls src="audio_oe/OE-01_held.m4a"></audio></li>\n')
        held = media_guard.strip_held_audio(out, listing, verbose=False)
        assert media_guard.note_held_audio(out, held, verbose=False) == 0
        message = _stops(lambda: strip_missing_media(out, verbose=False))
        assert message and "week5.md" in message, \
            "a weekly page playing a held recording must still stop the build, got %r" % (message,)
    finally:
        shutil.rmtree(out, ignore_errors=True)


def _reading_with_one_landmark(out, served):
    """A built landmark reading with one older recording, and the paper's narration that replaces it."""
    listing = _built_site(out, [{"file": "audio/09_LM_old.m4a", "served": served}], [])
    entry = ('# Landmarks\n\n**Paper 1998**  \u00b7  _1:48_\n%s\n'
             '<a href="https://doi.org/10.1/paper" target="_blank" rel="noopener">Paper (DOI)</a>\n')
    page = os.path.join(out, "content", media_guard.LANDMARK_PAGE)
    _w(page, entry % '<audio controls preload="none" src="audio/09_LM_old.m4a"></audio>')
    src = media_guard.AUDIO_ORIGIN + "/listen/v1/papers/paper_1998--0a1b2c3.mp3"
    papers = {"Paper 1998": {"src": src, "secs": 92, "replaces": "09_LM_old.m4a"},
              "Elsewhere 1999": {"src": src, "secs": 60, "replaces": None}}
    return page, papers, media_guard.strip_held_audio(out, listing, verbose=False)


def test_paper_recorded_again_plays_where_its_held_recording_was():
    out = tempfile.mkdtemp(prefix="mediaguard_test_")
    try:
        page, papers, held = _reading_with_one_landmark(out, served=False)
        assert media_guard.play_voiced_papers(out, papers, held, verbose=False) == 1
        assert media_guard.note_held_audio(out, held, verbose=False) == 0, \
            "a paper that has been recorded again must not also say that its recording is off"
        with open(page, encoding="utf-8") as fh:
            assert fh.read() == (
                "# Landmarks\n\n**Paper 1998**  \u00b7  _1:32_<br>_AI narration in Dr. Moss's voice_\n"
                '<audio controls preload="none" src="%s"></audio>\n'
                '<a href="https://doi.org/10.1/paper" target="_blank" rel="noopener">Paper (DOI)</a>\n'
                % papers["Paper 1998"]["src"]), "only the length and the player may change"
        assert _stops(lambda: strip_missing_media(out, verbose=False)) is None, \
            "a narration is on the audio host, so the build must not look for its file"
    finally:
        shutil.rmtree(out, ignore_errors=True)


def test_paper_recorded_again_stops_the_build_when_it_has_no_place():
    # Two recordings of one paper, or a new one that never appears, would both pass in silence.
    out = tempfile.mkdtemp(prefix="mediaguard_test_")
    try:
        page, papers, held = _reading_with_one_landmark(out, served=True)
        message = _stops(lambda: media_guard.play_voiced_papers(out, papers, held, verbose=False))
        assert message and "Paper 1998" in message and '"served": false for audio/09_LM_old.m4a' in message, \
            "the older recording must be held back first, got %r" % (message,)
        _w(page, "# Landmarks\n\nNothing plays here.\n")
        message = _stops(lambda: media_guard.play_voiced_papers(out, papers, ["09_LM_old.m4a"], verbose=False))
        assert message and "expected one player for audio/09_LM_old.m4a" in message, "got %r" % (message,)
    finally:
        shutil.rmtree(out, ignore_errors=True)


def test_site_build_puts_the_new_recording_in_before_noting_the_held_one():
    here = os.path.dirname(os.path.abspath(__file__))
    with open(os.path.join(here, "build_deploy.py"), encoding="utf-8") as fh:
        build = fh.read()
    assert ("play_voiced_papers(OUT, _narration_index.papers(LIB), _held_audio)\n"
            "note_held_audio(OUT, _held_audio)\nstrip_missing_media(OUT)\n") in build


def test_site_build_applies_the_hold_between_linking_and_fingerprinting():
    # Too early and the player is added back afterwards; too late and the quiz file changes
    # after its cache key was taken.
    here = os.path.dirname(os.path.abspath(__file__))
    with open(os.path.join(here, "build_deploy.py"), encoding="utf-8") as fh:
        tree = ast.parse(fh.read())
    calls = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            name = getattr(node.func, "attr", getattr(node.func, "id", ""))
            calls.setdefault(name, []).append(node.lineno)
    linked = max(node.lineno for node in ast.walk(tree)
                 if isinstance(node, ast.Assign)
                 and any(ast.unparse(target) == "_d['audio']" for target in node.targets))
    applied = calls.get("strip_held_audio", [])
    assert len(applied) == 1, "build_deploy.py must apply the hold exactly once, found %r" % (applied,)
    assert linked < applied[0] < min(calls["quiz_cache_bust"]), \
        "the hold must run after recordings are linked and before the quiz file is fingerprinted"


if __name__ == "__main__":
    main()
    held_tests = [value for name, value in sorted(globals().items()) if name.startswith("test_")]
    for held_test in held_tests:
        held_test()
    print("test_media_guard: held recordings OK (%d tests)" % len(held_tests))
