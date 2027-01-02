// Contract for the Reader renderer. Evaluates the real snippet body via new Function, following
// tests/fd-data.test.mjs, tests/fd-shell.test.mjs, tests/fd-today.test.mjs, tests/fd-path.test.mjs.
// Concatenated in the same dependency order inject_shared_snippets() uses on the built page:
// phase_policy.js -> fd_state.js -> fd_data.js (the join layer) -> fd_today.js (fdTodayProgress,
// which the rail's "X of Y done" header must derive from so it and Today can never disagree) ->
// fd_reader.js.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const BUILD = '../13_Faculty_Resources/_automation/site_build';
const read = (p) => readFileSync(new URL(`${BUILD}/${p}`, import.meta.url), 'utf8');
const readerSrc = read('frontdoor/fd_reader.js');

// eslint-disable-next-line no-new-func
const make = new Function(`
  ${read('phase_policy.js')}
  ${read('frontdoor/fd_state.js')}
  ${read('frontdoor/fd_data.js')}
  ${read('frontdoor/fd_today.js')}
  ${read('frontdoor/fd_block.js')}
  ${readerSrc}
  return { fdReaderNeighbours: fdReaderNeighbours, fdReader: fdReader, fdBuildIndex: fdBuildIndex,
           fdItemsForWeek: fdItemsForWeek, fdTodayProgress: fdTodayProgress };
`);
const F = make();

const AUDIENCE_TOKEN_RE = /MS3|clerkship|student|shelf|resident|UNE|MMC|Sanford/i;

// ==== Step 1: the neighbour arithmetic, pinned exactly as the task brief specifies =============
// It drives both the prev/next footer AND the (wiring-layer) </ -> arrow-key nav, which must agree.

const NEI_WEEK = [{ ref: 'a.md' }, { ref: 'b.md' }, { ref: 'c.md' }];
const NEI_IDX = { weeks: [{ n: 1, title: 'W', theme: 'T', items: NEI_WEEK }] };

test('the first item has no prev and the last has no next', () => {
  assert.equal(F.fdReaderNeighbours(NEI_IDX, 'a.md', 1).prev, null);
  assert.equal(F.fdReaderNeighbours(NEI_IDX, 'c.md', 1).next, null);
});

test('a middle item has both neighbours, in week order', () => {
  const n = F.fdReaderNeighbours(NEI_IDX, 'b.md', 1);
  assert.equal(n.prev.ref, 'a.md');
  assert.equal(n.next.ref, 'c.md');
});

test('an item outside the week yields no neighbours rather than throwing', () => {
  assert.deepEqual(F.fdReaderNeighbours(NEI_IDX, 'zzz.md', 1), { prev: null, next: null },
    'a library-only page opened from the Library has no week to page through');
});

// ==== fixture: a real join via fdBuildIndex, so items carry full shape =========================
//
// Week 1: a.md (read, attested, points, a related tool), b.md (read, plain), tool.html (a tool).
// Week 2: d.md alone, so its next-unread wraps to null rather than to some other week's item.
// lib.md sits in a library column but no week -- the "opened from the Library" case.

const FIX_CUR = {
  weeks: [
    { n: 1, title: 'Foundations', theme: 'Orientation',
      items: [{ ref: 'a.md', kind: 'read' }, { ref: 'b.md', kind: 'read' }, { ref: 'tool.html', kind: 'tool' }] },
    { n: 2, title: 'Week Two', theme: 'T2', items: [{ ref: 'd.md', kind: 'read' }] },
  ],
  libraryColumns: [{ name: 'Col', accent: 'topic', refs: ['a.md', 'b.md', 'tool.html', 'd.md', 'lib.md'] }],
  libraryExclude: [],
  safetyKit: [],
  roles: { ms3: [], resident: [] },
  synonyms: {},
};
const FIX_META = {
  'a.md': { read: 6, tldr: 'Summary A', points: ['Point one', 'Point two'],
    facultyReview: { status: 'reviewed' }, relatedTools: ['tool.html'] },
  'b.md': { read: 4, tldr: 'Summary B' },
  'd.md': { read: 5, tldr: 'Summary D' },
  'lib.md': { read: 2, tldr: 'Summary Lib' },
};
const FIX_TOOLS = { tools: [{ file: 'tool.html', title: 'Tool T', category: 'acute-safety', riskLevel: 'moderate' }] };
const FIX_MAN = {
  tools: [['src/tool.html', 'tool.html', 'Tool T']],
  md: [['src/a.md', 'a.md', 'Page A'], ['src/b.md', 'b.md', 'Page B'],
       ['src/d.md', 'd.md', 'Page D'], ['src/lib.md', 'lib.md', 'Page Lib']],
};
const IDX = F.fdBuildIndex(FIX_CUR, FIX_META, FIX_TOOLS, FIX_MAN);

const BASE_STATE = { ref: 'a.md', week: 1, fromTab: 'today', done: {}, desk: true };

test('ordinary reading has an empty device status and hidden Start at top, while tools do not', () => {
  const reading = F.fdReader(IDX, BASE_STATE, '<h2>Body</h2>');
  assert.match(reading, /class="fd-reading-place" data-fd-reading-status><\/p>/);
  assert.match(reading, /class="fd-reading-place__top" data-fd-reading-top hidden>Start at top<\/button>/);
  assert.ok(reading.indexOf('data-fd-reading-status') > reading.indexOf('fd-article__body'));
  assert.ok(reading.indexOf('data-fd-reading-status') < reading.indexOf('fd-article__actions'));
  assert.doesNotMatch(F.fdReader(IDX, { ...BASE_STATE, ref: 'tool.html' }, '<iframe></iframe>'), /fd-reading-place/);
  assert.doesNotMatch(F.fdReader(IDX, { ...BASE_STATE, ref: 'a.md', readingPlaceEligible: false }, '<h2>Body</h2>'), /fd-reading-place/);
});
const s = (over) => Object.assign({}, BASE_STATE, over);

test('reader marks its mobile primary action once with its visible label', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md' }), '');
  assert.equal((html.match(/data-fd-dock-source=/g) || []).length, 1);
  assert.match(html, /data-fd-dock-source="primary-reader" data-fd-dock-label="Mark done/);
  const done = F.fdReader(IDX, s({ ref: 'a.md', done: { 'a.md': true } }), '');
  assert.match(done, /data-fd-dock-source="primary-reader" data-fd-dock-label="Next/);
});

// ---- back link ----------------------------------------------------------------------------

test('the back link and the bottom ghost button name the originating tab', () => {
  assert.match(F.fdReader(IDX, s({ fromTab: 'today' }), ''), /fd-reader__back" data-fd-back>‹ This week</);
  assert.match(F.fdReader(IDX, s({ fromTab: 'today' }), ''), /fd-btn fd-btn--ghost" data-fd-back>This week</);
  assert.match(F.fdReader(IDX, s({ fromTab: 'path' }), ''), /‹ Path</);
  assert.match(F.fdReader(IDX, s({ fromTab: 'library' }), ''), /‹ Library</);
  assert.match(F.fdReader(IDX, s({ fromTab: 'bogus' }), ''), /‹ This week</,
    'an unrecognised fromTab falls back to Today, matching fd_shell.js\'s fdTabs() fallback');
});

test('an APP returns to On shift rather than the hidden Today label', () => {
  const html = F.fdReader(IDX, s({ fromTab: 'today', roleId: 'app' }), '');
  assert.match(html, /fd-reader__back" data-fd-back>‹ On shift</);
  assert.match(html, /fd-btn fd-btn--ghost" data-fd-back>On shift</);
});

// ---- attested pill --------------------------------------------------------------------------

test('the attested pill appears only when item.attested', () => {
  assert.match(F.fdReader(IDX, s({ ref: 'a.md' }), ''), /fd-attested">✓ faculty-attested</);
  assert.doesNotMatch(F.fdReader(IDX, s({ ref: 'b.md' }), ''), /fd-attested/);
});

test('a reading states its review status once: the governance notice replaces the pill', () => {
  for (const [kind, notice] of Object.entries(NOTICES)) {
    const html = F.fdReader(IDX, s({ ref: 'a.md' }), notice + '<p>Body</p>');
    assert.doesNotMatch(html, /fd-attested|faculty-attested/, `${kind}: no second statement beside the notice`);
    assert.equal(html.split('class="governance-notice').length - 1, 1, kind);
  }
});

// ---- Key points -----------------------------------------------------------------------------

test('the Key points callout is omitted when points is empty, present when not', () => {
  const withPoints = F.fdReader(IDX, s({ ref: 'a.md' }), '');
  assert.match(withPoints, /fd-keypoints/);
  assert.match(withPoints, /Point one/);
  assert.doesNotMatch(F.fdReader(IDX, s({ ref: 'b.md' }), ''), /fd-keypoints/);
});

// ---- Try it now -----------------------------------------------------------------------------

test('the "Try it now" launcher appears only when toolRef is set', () => {
  const withTool = F.fdReader(IDX, s({ ref: 'a.md' }), '');
  assert.match(withTool, /fd-trynow/);
  assert.match(withTool, /Open tool · Tool T</);
  assert.doesNotMatch(F.fdReader(IDX, s({ ref: 'b.md' }), ''), /fd-trynow/);
});

test('the related-tool launcher opens the working tool directly', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md' }), '');
  const start = html.indexOf('class="fd-trynow"');
  assert.notEqual(start, -1, 'no .fd-trynow button found');
  const btn = html.slice(start, html.indexOf('</button>', start));
  assert.match(btn, /data-fd-open="tool\.html">/);
  assert.doesNotMatch(btn, /data-fd-sheet|side sheet|stays put/);
});

test('ordinary navigating targets keep a BARE data-fd-open -- the modifier is not blanket-applied', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1 }), '');
  assert.match(html, /class="fd-prevnext__btn is-next" data-fd-open="b\.md"><span/,
    'prev/next really do navigate; adding data-fd-sheet here would be the opposite bug');
  assert.doesNotMatch(html, /data-fd-open="b\.md" data-fd-sheet/);
  assert.doesNotMatch(html, /class="fd-railnav__row[^"]*" data-fd-open="[^"]*" data-fd-sheet/);
});

test('the "Try it now" title falls back to the raw ref when toolRef resolves to nothing', () => {
  const cur = { weeks: [{ n: 1, title: 'W', theme: 'T', items: [{ ref: 'orphan.md', kind: 'read' }] }],
    libraryColumns: [], libraryExclude: [], safetyKit: [], roles: { ms3: [], resident: [] }, synonyms: {} };
  const meta = { 'orphan.md': { read: 1, tldr: 'x', relatedTools: ['ghost.html'] } };
  const man = { tools: [], md: [['src/orphan.md', 'orphan.md', 'Orphan']] };
  const idx = F.fdBuildIndex(cur, meta, { tools: [] }, man);
  const html = F.fdReader(idx, s({ ref: 'orphan.md', week: 1, done: {} }), '');
  assert.match(html, /Open tool · ghost\.html</);
});

// ---- desktop actions + mobile action bar: BOTH always emitted ------------------------------
test('a block page names its promised question step in both primary actions', () => {
  const block = { minutes: 5, steps: [
    { kind: 'page', ref: 'a.md', title: 'Page A', min: 3 },
    { kind: 'qb', ref: 'question-bank-practice.html', n: 2, min: 2, title: '2 practice questions' },
  ] };
  for (const done of [{}, { 'a.md': true }]) {
    const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1, block, done }), 'Reading body');
    assert.equal((html.match(/Continue to your 2 questions →(?:<\/span>)?<\/button>/g) || []).length, 2);
    assert.doesNotMatch(html, /Mark done · Next:/);
    assert.match(html, /Reading body/);
  }
  const ordinary = F.fdReader(IDX, s({ ref: 'b.md', week: 1, block, done: {} }), '');
  assert.match(ordinary, /Mark done · Next:/);
  assert.doesNotMatch(ordinary, /Continue to your 2 questions/,
    'an unrelated page keeps ordinary weekly navigation');
});

test('the final page in a block offers a finish action', () => {
  const block = { minutes: 5, steps: [{ kind: 'page', ref: 'a.md', title: 'Page A', min: 5 }] };
  const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1, block, done: {} }), '');
  assert.equal((html.match(/Finish block →(?:<\/span>)?<\/button>/g) || []).length, 2);
});

test('a Path reader uses the viewed week for its rail and practice completion', () => {
  const index = { ...IDX, weeks: IDX.weeks.map((wk) => wk.n === 2
    ? { ...wk, items: [...wk.items, IDX.byRef['tool.html']] } : wk) };
  const html = F.fdReader(index, s({
    ref: 'tool.html', week: 1, viewWeek: 2, fromTab: 'path', done: { 'tool.html': true },
    progressRaw: { 'tool.html': { done: true, practiceWeeks: { 1: { done: true } } } },
  }), '<iframe title="Tool"></iframe>');
  assert.match(html, /fd-eyebrow">Interactive tool<[\s\S]*fd-article__pos">Week 2 · 2 of 2</);
  assert.match(html, /Week 2 · 0 of 2 done/);
  assert.match(html, /data-fd-toggle="tool\.html" aria-pressed="false"/);
  assert.match(html, /Mark done · Next: Page D →/);
});

//
// The task brief's original Step 1 asked to cover "the desktop-only primary button absent when
// desk: false". The controller superseded that mid-implementation (mirroring Task 4's
// rails-vs-chips ruling): state carries no `desk` field any more, and BOTH
// .fd-article__actions (desktop) and .fd-actionbar (mobile, fixed) are always emitted -- CSS's
// existing 1000px breakpoint decides which one shows, never a JS branch. This was blocked once
// on a real gap (frontdoor.css had no rule hiding .fd-article__actions below 1000px, which would
// have shown BOTH action rows on a phone at once); that gap is now closed in frontdoor.css and
// pinned in CLASS-INVENTORY.md's responsive-visibility table.

test('the desktop primary/ghost pair is always emitted, regardless of any desk-like state', () => {
  assert.match(F.fdReader(IDX, s({ ref: 'a.md' }), ''), /fd-article__actions/);
  assert.match(F.fdReader(IDX, s({ ref: 'a.md', desk: false }), ''), /fd-article__actions/,
    'no desk field controls this any more -- CSS hides it below 1000px instead');
});

test('the mobile fixed action bar is always emitted, regardless of any desk-like state', () => {
  assert.match(F.fdReader(IDX, s({ ref: 'a.md' }), ''), /class="fd-actionbar"/);
  assert.match(F.fdReader(IDX, s({ ref: 'a.md', desk: false }), ''), /class="fd-actionbar"/);
});

test('the mobile action bar\'s primary label is wrapped in a bare <span>', () => {
  // CLASS-INVENTORY's trap: `.fd-actionbar .fd-btn--primary span` supplies the ellipsis; a
  // text-only child overflows uncontained on narrow screens.
  const html = F.fdReader(IDX, s({ ref: 'a.md' }), '');
  const bar = html.slice(html.indexOf('class="fd-actionbar"'));
  assert.match(bar,
    /fd-btn fd-btn--primary" data-fd-toggle="a\.md" aria-pressed="(?:true|false)" data-fd-dock-source="primary-reader" data-fd-dock-label="[^"]+"><span>[^<]*<\/span><\/button>/);
});

test('the icon-only mobile back control has an explicit accessible name', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md' }), '');
  const bar = html.slice(html.indexOf('class="fd-actionbar"'));
  assert.match(bar, /class="fd-btn fd-btn--ghost" data-fd-back aria-label="Back to This week">‹<\/button>/,
    'the compact mobile back glyph needs the same destination name as the visible desktop control');
});

// ---- prev/next footer -----------------------------------------------------------------------

test('the prev/next footer carries no breakpoint class or style in the markup', () => {
  // A single render is all there is to check: unlike .fd-article__actions/.fd-actionbar, there is
  // no desk-like branch here to exercise twice -- CSS never hides .fd-prevnext at either width.
  assert.match(F.fdReader(IDX, s({ ref: 'a.md' }), ''), /fd-prevnext/);
});

test('an item with no neighbours renders no prevnext footer (and no keyboard tip) at all', () => {
  const html = F.fdReader(IDX, s({ ref: 'lib.md', week: null }), '');
  assert.doesNotMatch(html, /fd-prevnext/);
  assert.doesNotMatch(html, /fd-tip/);
});

test('the first item in a week has no prev button but does have next', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1 }), '');
  assert.doesNotMatch(html, /class="fd-prevnext__btn" data-fd-open/);
  assert.match(html, /class="fd-prevnext__btn is-next" data-fd-open="b\.md"/);
});

test('the last item in a week has a prev button but no next', () => {
  const html = F.fdReader(IDX, s({ ref: 'tool.html', week: 1 }), '');
  assert.match(html, /class="fd-prevnext__btn" data-fd-open="b\.md"/);
  assert.doesNotMatch(html, /is-next/);
});

// ---- THE regression test: action-bar nesting, design handoff §6 ----------------------------
//
// A transformed ancestor silently breaks position:fixed. .fd-reader carries the
// fdSlideL/fdSlideR navigation animations (transforms), so if .fd-actionbar were nested inside it
// the bar would stop tracking the *viewport* and scroll away with the article -- on exactly the
// phones it exists for. This asserts on element ORDER and CONTAINMENT in the returned string, not
// on styling, so it fails the moment someone nests the two back together, even though both
// classes would still technically be "present" in the output.

test('the mobile action bar is a sibling of the article element, never a descendant', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md' }), '<p>Body</p>');

  assert.equal((html.match(/<article/g) || []).length, 1,
    'exactly one <article> element expected -- a second would defeat the containment check below');

  const start = html.search(/<article class="fd-reader"(?:\s[^>]*)?>/);
  assert.notEqual(start, -1, 'no .fd-reader article found');
  assert.equal(start, 0,
    '.fd-reader must be the very first thing rendered -- a shared wrapping container around ' +
    'both .fd-reader and .fd-actionbar would still satisfy every check below, and a shared ' +
    'ANIMATED container is exactly the regression this test exists to catch');
  const end = html.indexOf('</article>', start);
  assert.notEqual(end, -1, 'no closing </article> found');

  const inside = html.slice(start, end);
  const after = html.slice(end + '</article>'.length);

  assert.match(inside, /fd-actionbar__spacer/,
    '.fd-actionbar__spacer must be the LAST child inside .fd-reader, to reserve scroll room');
  assert.doesNotMatch(inside, /class="fd-actionbar"/,
    'the fixed action bar itself must NOT be nested inside .fd-reader');
  assert.match(after, /class="fd-actionbar"/,
    'the fixed action bar must appear as a SIBLING, after the closing </article>');
});

// ---- rail nav ---------------------------------------------------------------------------------

test('the rail appears only when the open item actually belongs to the named week', () => {
  assert.match(F.fdReader(IDX, s({ ref: 'a.md', week: 1 }), ''), /fd-railnav/);
  assert.doesNotMatch(F.fdReader(IDX, s({ ref: 'lib.md', week: null }), ''), /fd-railnav/,
    'a library-only item, opened with no week, gets no rail');
  assert.doesNotMatch(F.fdReader(IDX, s({ ref: 'a.md', week: 2 }), ''), /fd-railnav/,
    'a.md is not a member of week 2\'s item list');
});

test('the rail\'s "X of Y done" header comes from fdTodayProgress -- the reader and Today cannot disagree', () => {
  const done = { 'a.md': true };
  const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1, done }), '');
  const progress = F.fdTodayProgress(F.fdItemsForWeek(IDX, 1), done);
  assert.match(html, new RegExp('Week 1 · ' + progress.done + ' of ' + progress.total + ' done'));
});

test('a done rail row carries is-done on both the dot and the title', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1, done: { 'b.md': true } }), '');
  assert.match(html,
    /fd-railnav__dot is-done" aria-hidden="true">✓<\/span><span class="fd-railnav__title is-done">Page B</);
});

// The glyph is emitted in BOTH states and only its COLOUR differs, so a screen reader announced
// "✓ Page B" for an unread row -- telling the user an item was finished when it was not. Same
// defect, same fix as fd_sheet.js's step check: the character is decoration and says so.
test('every rail ✓ is hidden from assistive tech, in both states', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1, done: { 'b.md': true } }), '');
  const dots = html.match(/class="fd-railnav__dot[^"]*"[^>]*>/g) || [];
  assert.equal(dots.length, 3, 'one dot per week-1 item');
  for (const dot of dots) {
    assert.match(dot, /aria-hidden="true"/,
      `an unread ✓ announced as read is a false claim: ${dot}`);
  }
  // The character itself must stay: .fd-railnav__dot conveys state by colouring the glyph, so
  // deleting it would leave the circle with nothing to colour and change the render.
  assert.equal((html.match(/aria-hidden="true">✓<\/span>/g) || []).length, 3);
});

// aria-pressed belongs on the reader's REAL toggle (data-fd-toggle), not on the rail row, which
// is a navigation control -- announcing a navigating button as an unpressed toggle would swap one
// false statement for another.
test('the done toggles carry aria-pressed in both states, and the rail row carries none', () => {
  const undone = F.fdReader(IDX, s({ ref: 'a.md', week: 1, done: {} }), '');
  assert.equal((undone.match(/aria-pressed="false"/g) || []).length, 2,
    'the desktop pair and the mobile bar render the same control -- both must agree');
  assert.doesNotMatch(undone, /aria-pressed="true"/);

  const done = F.fdReader(IDX, s({ ref: 'a.md', week: 1, done: { 'a.md': true } }), '');
  assert.equal((done.match(/aria-pressed="true"/g) || []).length, 2);
  assert.doesNotMatch(done, /aria-pressed="false"/);

  assert.doesNotMatch(done, /class="fd-railnav__row[^"]*"[^>]*aria-pressed/,
    'the rail row navigates; it is not a toggle');
});

test('only completed rail rows announce their completion status', () => {
  const unread = F.fdReader(IDX, s({ ref: 'a.md', week: 1, done: {} }), '');
  assert.doesNotMatch(unread, /fd-visually-hidden">Completed<\/span>/,
    'an unread navigation target must not be announced as complete');

  const done = F.fdReader(IDX, s({ ref: 'a.md', week: 1, done: { 'b.md': true } }), '');
  assert.match(done,
    /<span class="fd-railnav__title is-done">Page B<\/span><span class="fd-visually-hidden">Completed<\/span>/,
    'a completed navigation target needs a screen-reader-only status, not aria-pressed');
  assert.doesNotMatch(done, /class="fd-railnav__row[^"]*"[^>]*aria-pressed/);
});

test('the currently-open row carries is-current, and only that row', () => {
  const html = F.fdReader(IDX, s({ ref: 'b.md', week: 1 }), '');
  assert.match(html, /fd-railnav__row is-current" data-fd-open="b\.md"/);
  assert.doesNotMatch(html, /fd-railnav__row is-current" data-fd-open="a\.md"/);
});

// ---- eyebrow / meta ---------------------------------------------------------------------------

// One-thread Phase 3: ONE status line -- "Reading · 6 min · Week 1 · 1 of 3 · ✓ faculty-attested".
test('the status line carries the week position only when the item belongs to the named week', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1 }), '');
  const head = html.match(/<div class="fd-article__head">([\s\S]*?)<\/div>/)[1];
  assert.equal(head.replace(/<[^>]+>/g, ''), 'Reading·6 min·Week 1 · 1 of 3✓ faculty-attested');
  assert.match(F.fdReader(IDX, s({ ref: 'b.md', week: 1 }), ''), /fd-article__pos">Week 1 · 2 of 3</,
    'the position is the item\'s place in the week, not a done count (the rail keeps that)');
  const noWeek = F.fdReader(IDX, s({ ref: 'lib.md', week: null }), '');
  assert.match(noWeek, /fd-eyebrow">Reading</);
  assert.doesNotMatch(noWeek, /fd-article__pos|Week \d/);
});

test('a tool item shows "Interactive tool" and "self-paced" rather than read minutes', () => {
  const html = F.fdReader(IDX, s({ ref: 'tool.html', week: 1 }), '');
  assert.match(html, /fd-eyebrow">Interactive tool</);
  assert.match(html, /fd-article__pos">Week 1 · 3 of 3</);
  assert.match(html, /fd-article__meta">self-paced</);
});

// ---- governance notice placement (one-thread Phase 3) ------------------------------------------
// The caller prefixes renderGovernanceNotice()'s element to bodyHtml. On a reading it is MOVED,
// byte-for-byte: a receipt joins the status line, anything else leads the article above the H1.
// Fixture notices only -- never live governance state (CLAUDE.md, #729).
const NOTICES = {
  receipt: '<div class="governance-notice reviewed-receipt">Reviewed by Faculty reviewer · <time datetime="2026-08-01">2026-08-01</time></div>',
  compact: '<div class="governance-notice pending-compact" role="status"><strong class="governance-title">Pending faculty review</strong><span class="governance-risk">Clinical · Moderate risk</span><span>Content changed since faculty review on 2026-10-05; awaiting re-attestation.</span></div>',
  high: '<section class="governance-notice pending-high" role="alert" tabindex="-1"><strong class="governance-title">Pending faculty review</strong><span class="governance-risk">Clinical · High risk</span><p>Warn.</p><button type="button" class="pgfb-b">Feedback on this page →</button></section>',
  unavailable: '<div class="governance-notice unavailable">Review status unavailable—verify with faculty</div>',
};

test('a reading\'s reviewed receipt joins the one status line, bytes unchanged', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1 }), NOTICES.receipt + '<p>Body</p>');
  const head = html.match(/<div class="fd-article__head">[\s\S]*?<\/div><h1/)[0];
  assert.ok(head.includes(NOTICES.receipt), 'receipt sits inside the status line');
  assert.equal(html.split(NOTICES.receipt).length - 1, 1, 'and only there');
  assert.match(html, /<div class="fd-article__body"><p>Body<\/p><\/div>/);
});

for (const kind of ['compact', 'high', 'unavailable']) {
  test(`a reading's ${kind} notice leads the article above the status line and H1, bytes unchanged`, () => {
    const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1 }), NOTICES[kind] + '<p>Body</p>');
    const at = html.indexOf(NOTICES[kind]);
    assert.ok(at > -1 && html.split(NOTICES[kind]).length === 2, 'present once, verbatim');
    assert.ok(at === html.indexOf('<div class="fd-article" data-ref="a.md">') + '<div class="fd-article" data-ref="a.md">'.length);
    assert.ok(at < html.indexOf('fd-article__head') && at < html.indexOf('fd-article__h1'));
    if (kind === 'high') assert.match(html, /class="governance-notice pending-high" role="alert"/);
  });
}

test('a tool keeps its notice above the frame (its status line is hidden at every width)', () => {
  const html = F.fdReader(IDX, s({ ref: 'tool.html', week: 1 }), NOTICES.compact + '<iframe></iframe>');
  assert.ok(html.includes('id="fd-tool-region">' + NOTICES.compact + '<iframe></iframe>'));
  const receipt = F.fdReader(IDX, s({ ref: 'tool.html', week: 1 }), NOTICES.receipt + '<iframe></iframe>');
  assert.ok(receipt.includes('id="fd-tool-region">' + NOTICES.receipt));
});

// ---- Mark done · Next in week N · Next in this thread (one-thread Phase 3) ----------------------

test('"Next in week N" names the positional next item beside the primary, and never marks done', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1 }), '');
  const actions = html.match(/<div class="fd-article__actions">([\s\S]*?)<\/div>/)[1];
  assert.match(actions, /^<button type="button" class="fd-btn fd-btn--primary" data-fd-toggle="a\.md" aria-pressed="false">/);
  assert.match(actions, /<button type="button" class="fd-article__next" data-fd-open="b\.md">Next in week 1: Page B →<\/button>/);
  assert.doesNotMatch(actions.match(/class="fd-article__next"[^>]*>/)[0], /data-fd-toggle|aria-pressed/);
  assert.doesNotMatch(F.fdReader(IDX, s({ ref: 'tool.html', week: 1 }), ''), /fd-article__next/,
    'the last item in a week has no in-week next');
  assert.doesNotMatch(F.fdReader(IDX, s({ ref: 'lib.md', week: null }), ''), /fd-article__next/);
});

test('"Next in this thread" lists practice, this week\'s case step, and the next item', () => {
  const caseArc = { weeks: [{ title: 'Admission: start with the person', learnerTask: 'Task', handoff: 'Carry' }] };
  const index = { ...IDX, byRef: { ...IDX.byRef, 'one-patient-six-weeks.html': {
    ref: 'one-patient-six-weeks.html', kind: 'tool', title: 'Case Journeys' } } };
  const html = F.fdReader(index, s({ ref: 'a.md', week: 1, thread: { caseArc } }), '');
  const nav = html.match(/<nav class="fd-nextthread"[\s\S]*?<\/nav>/)[0];
  const rows = [...nav.matchAll(/class="fd-nextthread__name">([^<]*)<\/span><span class="fd-nextthread__meta">([^<]*)/g)]
    .map((m) => [m[1], m[2]]);
  assert.deepEqual(rows, [
    ['Practice: Tool T', 'Tool · practice for this page'],
    ['Case Journeys · Week 1 — Admission: start with the person', 'Tool · this week on the unit'],
    ['Page B', 'Reading · next in week 1'],
  ]);
  assert.match(nav, /<h2 class="fd-nextthread__title" id="fd-nextthread-title">Next in this thread<\/h2>/);
  assert.match(nav, /<a class="fd-nextthread__row" href="\?tool=one-patient-six-weeks\.html&amp;week=1">/,
    'the case step is a real ?week=N link (the action layer drops query parameters)');
  assert.doesNotMatch(F.fdReader(index, s({ ref: 'one-patient-six-weeks.html', week: 1, thread: { caseArc } }), ''),
    /this week on the unit/, 'the case tool does not point at itself');
  assert.doesNotMatch(F.fdReader(IDX, s({ ref: 'a.md', week: 1 }), ''), /this week on the unit/,
    'no case registry on the render state, no case row');
});

test('the last item in a week hands "Next in this thread" to the first item of next week', () => {
  const html = F.fdReader(IDX, s({ ref: 'tool.html', week: 1 }), '');
  assert.match(html, /fd-nextthread__name">Page D<\/span><span class="fd-nextthread__meta">Reading · week 2</);
});

test('Phase 3 reader copy is audience-neutral', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1, thread: { caseArc: { weeks: [{ title: 'T', learnerTask: 'L' }] } } }), '');
  assert.doesNotMatch(html.replace(/<[^>]+>/g, ' '), AUDIENCE_TOKEN_RE);
});

test('tool Readers emit one stable expansion toggle while reading Readers emit none', () => {
  const focused = F.fdReader(IDX, s({ ref: 'tool.html', week: 1, toolExpanded: false }),
    '<iframe class="toolframe"></iframe>');
  const expanded = F.fdReader(IDX, s({ ref: 'tool.html', week: 1, toolExpanded: true }),
    '<iframe class="toolframe"></iframe>');
  const reading = F.fdReader(IDX, s({ ref: 'a.md', toolExpanded: true }), '<p>Read</p>');

  assert.equal((focused.match(/data-fd-expand-tool/g) || []).length, 1);
  assert.match(focused,
    /data-fd-expand-tool aria-pressed="false" aria-controls="fd-tool-region"[^>]*>[^<]*(?:<[^>]+>)*Expand tool/);
  assert.match(focused, /class="fd-reader fd-reader--tool"/);
  assert.doesNotMatch(focused, /fd-reader fd-reader--tool is-tool-expanded/);
  assert.match(focused, /id="fd-tool-region"/);

  assert.equal((expanded.match(/data-fd-expand-tool/g) || []).length, 1);
  assert.match(expanded,
    /data-fd-expand-tool aria-pressed="true" aria-controls="fd-tool-region"/);
  assert.match(expanded, /class="fd-reader fd-reader--tool is-tool-expanded"/);
  assert.match(expanded, />Expand tool<\/span>/,
    'aria-pressed toggles keep the visible and accessible label stable');

  assert.doesNotMatch(reading, /data-fd-expand-tool|fd-reader--tool|fd-tool-region/,
    'a related Try-now tool must not turn the reading page itself into a tool');
});

test('Today’s five is the way back, the review notice and the questions, and nothing of the bank around them', () => {
  const body = '<div class="governance-notice pending-compact">Pending faculty review</div><iframe class="toolframe"></iframe>';
  const html = F.fdReader(IDX, s({ ref: 'tool.html', week: 1, five: true }), body);
  assert.match(html, /^<article class="fd-reader fd-reader--tool"><div class="fd-reader__toolbar"><button type="button" class="fd-reader__back" data-fd-back>/);
  assert.match(html, /<div class="fd-article" data-ref="tool\.html"><h1 class="fd-article__h1">Today’s five<\/h1>/);
  assert.ok(html.includes(`id="fd-tool-region">${body}</div>`), 'the notice and the frame, as they came');
  assert.doesNotMatch(html, /data-fd-toggle|data-fd-expand-tool|fd-article__lead|fd-railnav|fd-actionbar/);
  assert.notEqual(F.fdReader(IDX, s({ ref: 'tool.html', week: 1, five: false }), body), html);
});

test('direct unindexed html routes still render as tools with the expansion control', () => {
  const empty = { byRef: {}, weeks: [] };
  for (const ref of ['orientation-video.html', 'feedback.html', 'rp-agitation.html']) {
    const html = F.fdReader(empty, {
      ref, week: null, fromTab: 'library', done: {}, toolExpanded: false,
    }, '<iframe class="toolframe"></iframe>');
    assert.match(html, /fd-eyebrow">Interactive tool</, ref);
    assert.match(html, /data-fd-expand-tool aria-pressed="false"/, ref);
    assert.match(html, /id="fd-tool-region"/, ref);
  }
  assert.doesNotMatch(F.fdReader(empty, {
    ref: 'unindexed.md', week: null, fromTab: 'library', done: {}, toolExpanded: true,
  }, '<p>Read</p>'), /data-fd-expand-tool|fd-reader--tool/);
});

test('the item\'s ref rides on the article element, not on screen', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md' }), '');
  assert.match(html, /<div class="fd-article" data-ref="a\.md">/);
  assert.doesNotMatch(html, /Source:|fd-article__source|fd-src/);
});

// ---- doneLabel (primary button text) -----------------------------------------------------------

test('doneLabel: not done, nothing left unread -> "Mark done"', () => {
  const html = F.fdReader(IDX, s({ ref: 'd.md', week: 2, done: {} }), '');
  assert.match(html, /data-fd-toggle="d\.md" aria-pressed="false">Mark done</);
});

test('doneLabel: done, nothing left unread -> "Back to " + the ORIGINATING tab, not always Today', () => {
  // Deliberate deviation from the prototype (controller ruling): the prototype hardcodes
  // 'Back to Today' here even though its own markDone navigates to fromTab, so a page opened
  // from Library would show a primary button reading "Back to Today" next to a ghost button
  // reading "Library" -- visibly contradictory. This asserts the two can never drift apart:
  // doneLabel's fallback text is the SAME backLabel the ghost button renders, for three origins.
  const today = F.fdReader(IDX, s({ ref: 'd.md', week: 2, fromTab: 'today', done: { 'd.md': true } }), '');
  assert.match(today, /data-fd-toggle="d\.md" aria-pressed="true">Back to This week</);

  const library = F.fdReader(IDX, s({ ref: 'd.md', week: 2, fromTab: 'library', done: { 'd.md': true } }), '');
  assert.match(library, /data-fd-toggle="d\.md" aria-pressed="true">Back to Library</);
  assert.match(library, /fd-btn fd-btn--ghost" data-fd-back>Library</,
    'the primary button\'s fallback label and the ghost button must name the SAME tab');

  const path = F.fdReader(IDX, s({ ref: 'd.md', week: 2, fromTab: 'path', done: { 'd.md': true } }), '');
  assert.match(path, /data-fd-toggle="d\.md" aria-pressed="true">Back to Path</);
});

test('doneLabel: not done, something left unread -> "Mark done · Next: X ->"', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1, done: {} }), '');
  assert.match(html, /data-fd-toggle="a\.md" aria-pressed="false">Mark done · Next: Page B →</);
});

test('doneLabel: done, something left unread -> "Next: X ->"', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md', week: 1, done: { 'a.md': true } }), '');
  assert.match(html, /data-fd-toggle="a\.md" aria-pressed="true">Next: Page B →</);
});

// ---- bodyHtml: verbatim and unescaped, per contract --------------------------------------------

test('bodyHtml is injected verbatim and unescaped', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md' }), '<strong>bold & <em>nested</em></strong>');
  assert.match(html, /<div class="fd-article__body"><strong>bold & <em>nested<\/em><\/strong><\/div>/);
});

test('bodyHtml is omitted entirely (no empty wrapper) when the caller passes none', () => {
  assert.doesNotMatch(F.fdReader(IDX, s({ ref: 'a.md' }), ''), /fd-article__body/);
});

test('every OTHER interpolated value is still escaped, even with a hostile title', () => {
  const evilCur = JSON.parse(JSON.stringify(FIX_CUR));
  evilCur.weeks[0].items.push({ ref: 'evil.md', kind: 'read' });
  const evilMeta = Object.assign({}, FIX_META, { 'evil.md': { read: 1, tldr: 'x' } });
  const evilMan = { tools: FIX_MAN.tools, md: FIX_MAN.md.concat([['src/evil.md', 'evil.md', '<img src=x onerror=1>']]) };
  const evilIdx = F.fdBuildIndex(evilCur, evilMeta, FIX_TOOLS, evilMan);
  const html = F.fdReader(evilIdx, s({ ref: 'evil.md', week: 1 }), '');
  assert.doesNotMatch(html, /<img/);
});

// ---- graceful degradation ------------------------------------------------------------------

test('a ref the site does not know gets the not-found surface, not a raw-filename title', () => {
  // Contract changed 2026-08-28 (Fresh Eyes Audit A4). This used to pin the placeholder render
  // -- <h1>nope.md</h1> over a framed 404 -- which is what made a dead link look like a broken
  // page instead of a missing one. Full coverage lives in tests/fd-not-found.test.mjs; this
  // assertion stays here so the reader's own contract file records the change.
  assert.doesNotThrow(() => F.fdReader(IDX, s({ ref: 'nope.md', week: null }), ''));
  const html = F.fdReader(IDX, s({ ref: 'nope.md', week: null }), '');
  assert.match(html, /fd-reader--notfound/);
  assert.doesNotMatch(html, /fd-article__h1">nope\.md</);
});

test('a bare index still degrades to a titled placeholder rather than throwing', () => {
  // The old path is still live for callers without a built index (early boot, older harnesses):
  // idx.known is absent, so the reader must not report every page as missing.
  const bare = { byRef: {}, weeks: [] };
  const html = F.fdReader(bare, s({ ref: 'nope.md', week: null }), '');
  assert.match(html, /fd-article__h1">nope\.md</);
  // The fallback item's minutes is null and its kind defaults to 'read', so metaText is '' --
  // the dot separator must not render with nothing on its right (fix round 1, Minor 3).
  assert.doesNotMatch(html, /fd-article__dot/,
    'a stranded "." with no meta text after it must not render');
  assert.match(html, /fd-article__meta"><\/span>/,
    'the meta span itself still renders, just empty -- matching sibling spans elsewhere (e.g. fd-row__min)');
});

test('the dot separator is present exactly when there is meta text to separate from', () => {
  assert.match(F.fdReader(IDX, s({ ref: 'a.md', week: 1 }), ''), /fd-article__dot">·<\/span><span class="fd-article__meta">6 min</);
  assert.doesNotMatch(F.fdReader(IDX, s({ ref: 'nope.md', week: null }), ''), /fd-article__dot/);
});

// ---- purity / audience-neutral / ES5 --------------------------------------------------------

test('no rendered output carries an audience-specific token', () => {
  const html = F.fdReader(IDX, s({ ref: 'a.md' }), '<p>Body</p>') + F.fdReader(IDX, s({ ref: 'b.md' }), '');
  assert.doesNotMatch(html, AUDIENCE_TOKEN_RE);
});

test('no rendered output carries raw hex -- colour must come from CSS classes', () => {
  assert.doesNotMatch(F.fdReader(IDX, s({ ref: 'a.md' }), ''), /#[0-9a-fA-F]{3,6}/);
});

test('fd_reader.js touches no DOM, storage, or clock, and stays ES5', () => {
  assert.doesNotMatch(readerSrc, /localStorage\.|document\.|window\.|Date\.now\(\)|new Date\(/,
    'fd_reader.js must stay a pure function of (index, state, bodyHtml)');
  assert.doesNotMatch(readerSrc, /\bconst\s|\blet\s|=>/,
    'fd_reader.js is a build-injected snippet, not a module -- ES5 only (var/function)');
});


test('readings carry normalized comfort markers while tools retain their own layout', () => {
  const html=F.fdReader(IDX,{...BASE_STATE,readingComfort:{size:'larger',spacing:'spacious'}},'<h2>Body</h2>');
  assert.match(html,/<article class="fd-reader"[^>]*data-fd-reader-size="larger"[^>]*data-fd-reader-spacing="spacious"/);
  assert.doesNotMatch(F.fdReader(IDX,{...BASE_STATE,ref:'tool.html',readingComfort:{size:'largest',spacing:'spacious'}},'<iframe></iframe>'),/data-fd-reader-size|data-fd-reader-spacing/);
  assert.match(F.fdReader(IDX,{...BASE_STATE,readingComfort:{size:'oops'}},'<h2>Body</h2>'),/data-fd-reader-size="standard"[^>]*data-fd-reader-spacing="standard"/);
});
