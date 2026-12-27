// The listening bar (fd_player.js): its pure half, its source rules and how the shell mounts it.
// What needs a real browser -- playing on across pages, resuming, one voice at a time, Safety, a
// failed load -- is tests/smoke/listen-player.spec.js.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const BUILD = '../13_Faculty_Resources/_automation/site_build';
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const src = read(`${BUILD}/frontdoor/fd_player.js`);
const shell = read(`${BUILD}/spa_index.html`);
const css = read(`${BUILD}/frontdoor/frontdoor.css`);

// eslint-disable-next-line no-new-func
const F = new Function(`
  ${read(`${BUILD}/frontdoor/fd_data.js`)}
  ${read(`${BUILD}/frontdoor/fd_icons.js`)}
  ${src}
  return { FD_PLAYER_KEY, FD_PLAYER_MAX, FD_PLAYER_RATES, fdPlayerClock, fdPlayerSpoken, fdPlayerSeconds,
    fdPlayerNextRate, fdPlayerParse, fdPlayerKeep, fdPlayerPlace, fdPlayerTrack, fdPlayerButtonText,
    fdPlayerButtonHtml, fdPlayerMarkup, fdPlayerStore, fdPlayerInstall, fdPlayerList, fdPlayerListAt,
    fdPlayerListText, fdPlayerListIdle, fdPlayerListHtml, fdPlayerReadingLine, fdPlayerReading, fdPlayerAsk,
    fdPlayerMissed, fdPlayerMissedIdle, fdPlayerMissedNote, fdPlayerWords };
`)();

// A native player the way the markdown leaves it: an <audio> beside the words that name it.
function native(srcAttr, { label = '', strong = '', around = '', narration = false } = {}) {
  const attrs = { src: srcAttr, 'aria-label': label || null };
  return {
    getAttribute: (name) => (attrs[name] === undefined ? null : attrs[name]),
    classList: { contains: (name) => narration && name === 'fd-listen__audio' },
    parentNode: { textContent: around, querySelector: () => (strong ? { textContent: strong } : null) },
  };
}

test('times read as a clock and, for a screen reader, as words', () => {
  assert.deepEqual([0, 5, 65, 599.9, 3725].map(F.fdPlayerClock), ['0:00', '0:05', '1:05', '9:59', '1:02:05']);
  assert.deepEqual([0, 1, 60, 61, 122, 3600].map(F.fdPlayerSpoken),
    ['0 seconds', '1 second', '1 minute', '1 minute 1 second', '2 minutes 2 seconds', '1 hour']);
  for (const bad of [NaN, Infinity, -4, '12', null, undefined]) assert.equal(F.fdPlayerClock(bad), '0:00', String(bad));
});

test('a length written beside a recording is read, and a time of day or a ratio is not', () => {
  assert.equal(F.fdPlayerSeconds('Listen (1:57) — Side effects'), 117);
  assert.equal(F.fdPlayerSeconds('Geddes 2010 - BALANCE · 1:36'), 96);
  for (const none of ['', null, 'no time here', 'at 10:15:30', '1:5']) assert.equal(F.fdPlayerSeconds(none), 0, String(none));
});

test('speed starts at normal and goes round one ring', () => {
  assert.equal(F.fdPlayerParse(null).rate, 1);
  const seen = [1];
  for (let i = 0; i < F.FD_PLAYER_RATES.length; i += 1) seen.push(F.fdPlayerNextRate(seen[seen.length - 1]));
  assert.deepEqual(seen, [1, 1.25, 1.5, 0.85, 1]);
  assert.equal(F.fdPlayerNextRate(3), 1, 'a speed no longer offered starts again at normal');
});

test('a damaged saved record is dropped row by row, never thrown on', () => {
  const empty = { rate: 1, places: {}, lists: {} };
  for (const raw of [null, '', '{', '[]', '7', '"x"', '{"rate":9,"places":[],"lists":[]}']) assert.deepEqual(F.fdPlayerParse(raw), empty, String(raw));
  assert.deepEqual(F.fdPlayerParse('{"rate":1.5,"places":{"a":{"t":30,"at":2},"b":{"t":-1},"c":null,"d":{"t":"9"},"e":{"t":12}},"lists":{"1":"a","2":7,"3":""}}'),
    { rate: 1.5, places: { a: { t: 30, at: 2 }, e: { t: 12, at: 0 } }, lists: { 1: 'a' } });
});

test('a place is kept only in the middle of a recording, and resumes a moment earlier', () => {
  const start = { rate: 1.25, places: { other: { t: 40, at: 1 } }, lists: { 1: 'other' } };
  const kept = F.fdPlayerKeep(start, 'a', 95.7, 300, 50);
  assert.deepEqual(kept, { rate: 1.25, places: { other: { t: 40, at: 1 }, a: { t: 95, at: 50 } }, lists: { 1: 'other' } });
  assert.deepEqual(start.places, { other: { t: 40, at: 1 } }, 'the record passed in is not changed');
  assert.equal(F.fdPlayerPlace(kept, 'a'), 92);
  assert.equal(F.fdPlayerPlace(kept, 'never played'), 0);
  assert.equal(F.fdPlayerPlace(kept, 'toString'), 0);
  assert.deepEqual(Object.keys(F.fdPlayerKeep(kept, 'a', 4, 300, 60).places), ['other'], 'barely started');
  assert.deepEqual(Object.keys(F.fdPlayerKeep(kept, 'a', 296, 300, 60).places), ['other'], 'practically finished');
  assert.deepEqual(Object.keys(F.fdPlayerKeep(kept, 'a', 296, 0, 60).places), ['other', 'a'], 'length not known yet');
});

test('past the cap, the places untouched longest go first', () => {
  let saved = { rate: 1, places: {} };
  for (let i = 0; i < F.FD_PLAYER_MAX + 5; i += 1) saved = F.fdPlayerKeep(saved, `r${i}`, 60, 300, i);
  const keys = Object.keys(saved.places);
  assert.equal(keys.length, F.FD_PLAYER_MAX);
  assert.equal(keys.includes('r4'), false);
  assert.equal(keys.includes('r5'), true);
});

test('it takes over the library\'s own recordings and leaves the voices inside cases alone', () => {
  const page = { ref: 'landmark_trials.md', title: 'Landmark Trials' };
  const paper = F.fdPlayerTrack(native('audio/22_LM_Geddes_2010_BALANCE.m4a',
    { strong: ' Geddes 2010 -\n BALANCE ', around: 'Geddes 2010 - BALANCE · 1:36 Paper (DOI)' }), page);
  assert.deepEqual(paper, { src: 'audio/22_LM_Geddes_2010_BALANCE.m4a', title: 'Geddes 2010 - BALANCE',
    ref: 'landmark_trials.md', page: 'Landmark Trials', narration: false, by: 'AI-voiced paper summary', length: 96 });
  const brief = F.fdPlayerTrack(native('audio_oe/OE-28_The_CATIE_Trial.m4a',
    { label: 'Landmark brief: The CATIE Trial', strong: 'Listen (1:57)', around: 'Listen (1:57) — Side effects' }), { ref: 'week2.md', title: 'Week 2' });
  assert.equal(brief.title, 'The CATIE Trial');
  assert.equal(brief.length, 117);
  const url = 'https://pub-example.r2.dev/listen/v1/suicide/suicide--abc1234.mp3';
  const reading = F.fdPlayerTrack(native(url, { narration: true, strong: 'The written page', around: 'Listen 2:00' }), { ref: 'suicide.md', title: 'Suicide Risk' });
  assert.deepEqual(reading, { src: url, title: 'Suicide Risk', ref: 'suicide.md', page: '', narration: true, by: 'AI narration', length: 0 },
    'a narration is named after its page, and its length is not guessed from the words around it');
  const again = 'https://pub-example.r2.dev/listen/v1/papers/felitti_1998--abc1234.mp3';
  assert.deepEqual(F.fdPlayerTrack(native(again, { strong: 'Felitti 1998 - ACE Study', around: "Felitti 1998 - ACE Study · 1:44AI narration in Dr. Moss's voice" }), page),
    { src: again, title: 'Felitti 1998 - ACE Study', ref: 'landmark_trials.md', page: 'Landmark Trials', narration: false,
      by: 'AI-voiced paper summary', length: 104 }, 'a paper recorded again is still a paper on that page');
  for (const other of ['audio/ren-before-rounds/REN-01.mp3', 'audio/grief-consult/GC-01.mp3', 'audio/19_XX_Other.m4a',
    'https://example.com/audio/22_LM_Geddes.m4a', '../audio/22_LM_Geddes.m4a', url, `${again}?x`, '']) {
    assert.equal(F.fdPlayerTrack(native(other), page), null, other);
  }
  assert.equal(F.fdPlayerTrack(null, page), null);
});

test('a link to a reading becomes the recording and the name this site has for it, or nothing', () => {
  const src = 'https://pub-example.r2.dev/listen/v1/a_reading/a_reading--abc1234.mp3';
  const link = (href) => ({ getAttribute: (name) => (name === 'href' ? href : null),
    parentNode: { textContent: 'Listen (5:48) — A Reading, in Full — AI narration' } });
  const nameOf = (ref) => ({ 'a_reading.md': 'A Reading' })[ref];
  const voiceOf = (ref) => ({ 'a_reading.md': { src, minutes: 6 } })[ref];
  assert.deepEqual(F.fdPlayerReading(link('?page=a_reading.md'), nameOf, voiceOf),
    { src, title: 'A Reading', ref: 'a_reading.md', page: '', narration: true, by: 'AI narration', length: 348 });
  for (const href of ['?page=no_voice_here.md', '?page=toString', 'tools/a.html', null]) {
    assert.equal(F.fdPlayerReading(link(href), nameOf, voiceOf), null, String(href));
  }
});

test('every overview on the landmark page, and every brief, is one it takes over', () => {
  const page = read('../07_Evidence_and_Reading/Landmark_Trials/landmark_trials_page.md');
  const overviews = [...page.matchAll(/<audio\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
  const briefs = readdirSync(new URL('../12_Media/audio_oe/', import.meta.url))
    .filter((name) => name.endsWith('.m4a')).map((name) => `audio_oe/${name}`);
  assert.ok(overviews.length > 0 && briefs.length > 0, 'the recordings were found');
  for (const one of [...overviews, ...briefs]) assert.ok(F.fdPlayerTrack(native(one, { strong: 'x' }), {}), one);
});

test('a button says what pressing it will do now', () => {
  assert.equal(F.fdPlayerButtonText('idle', 0, null), 'Play');
  assert.equal(F.fdPlayerButtonText('idle', 95, null), 'Resume at 1:35');
  assert.equal(F.fdPlayerButtonText('idle', 0, 'Listen · 8 min'), 'Listen · 8 min');
  assert.equal(F.fdPlayerButtonText('paused', 95, 'Listen · 8 min'), 'Resume · 1:35');
  assert.equal(F.fdPlayerButtonText('playing', 95, 'Listen · 8 min'), 'Pause');
  assert.equal(F.fdPlayerButtonText('loading', 0, null), 'Pause');
  assert.match(F.fdPlayerButtonHtml('Pause'), /#ic-pause"/);
  assert.match(F.fdPlayerButtonHtml('Resume at 1:35'), /#ic-play"[\s\S]*<span>Resume at 1:35<\/span>/);
});

test('the bar: every control is a named button, and nothing loads or plays by itself', () => {
  const html = F.fdPlayerMarkup();
  const buttons = html.match(/<button\b[^>]*>/g);
  assert.deepEqual(buttons.map((b) => /data-player="(\w+)"/.exec(b)[1]), ['toggle', 'page', 'more', 'back', 'ahead', 'rate', 'next', 'close']);
  for (const b of buttons) assert.match(b, /type="button"/);
  for (const what of ['toggle', 'more', 'back', 'ahead', 'close']) {
    assert.match(buttons.find((b) => b.includes(`data-player="${what}"`)), /aria-label="[^"]+"/, `${what} is an icon or a sign: it needs words`);
  }
  assert.match(html, /<audio class="fd-player__audio" preload="none"><\/audio>/);
  assert.doesNotMatch(html, /autoplay|\son\w+=/i);
  assert.match(html, /aria-controls="fdPlayerPanel"[\s\S]*id="fdPlayerPanel"/);
  assert.match(html, /<span class="fd-player__note" data-player-note role="status"><\/span><span class="fd-player__voice" data-player-voice><\/span>/,
    'whose voice it is stands outside the status, so a screen reader does not speak it over the recording');
  assert.match(buttons.find((b) => b.includes('data-player="next"')), / hidden>$/, 'a recording on its own has no next part');
  assert.deepEqual(html.match(/<a\b[^>]*>/g), ['<a class="fd-player__ask" data-player="ask" hidden>'], 'nothing is offered before a recording has finished');
});

// ---------- "This week's listening" ----------

const WEEK = { page: 'week1.md', items: [
  { name: 'Paper <1>', src: 'audio/1_LM_One_1_00.m4a', secs: 60 },
  { name: 'Paper 2', src: 'audio_oe/OE-2_Two.m4a', secs: 100 },
  { ref: 'a_reading.md', src: 'https://pub-example.r2.dev/a.mp3', secs: 500 },
] };
const LIST = F.fdPlayerList(WEEK, (ref) => ({ 'a_reading.md': 'A Reading' })[ref]);

test('a week\'s list becomes recordings the bar can play, and each leads to the page it belongs to', () => {
  assert.deepEqual(LIST.map((r) => [r.title, r.ref, r.narration, r.by, r.length]), [
    ['Paper <1>', 'week1.md', false, 'AI-voiced paper summary', 60],
    ['Paper 2', 'week1.md', false, 'AI-voiced paper summary', 100],
    ['A Reading', 'a_reading.md', true, 'AI narration', 500],
  ], 'a reading goes by the name the library gives its page');
  assert.equal(F.fdPlayerList({ items: WEEK.items.slice(0, 1) })[0].ref, '', 'a week with no page of its own');
});

test('a week\'s list goes on from the recording it had reached', () => {
  const at = (lists) => F.fdPlayerListAt({ lists }, '1', LIST);
  assert.equal(at({ 1: WEEK.items[1].src }), 1);
  assert.equal(at({}), 0);
  assert.equal(at({ 2: WEEK.items[1].src }), 0, 'another week\'s place');
  assert.equal(at({ 1: 'audio/9_LM_Held.m4a' }), 0, 'a recording since taken off the list');
  assert.equal(F.fdPlayerListAt({ lists: {} }, 'toString', LIST), 0);
});

test('a week\'s button says how long the list is, then where it will go on', () => {
  const idle = F.fdPlayerListIdle(LIST);
  assert.equal(idle, "This week's listening · 11 min");
  assert.equal(F.fdPlayerListIdle([{ length: 9 }]), "This week's listening · 1 min");
  assert.equal(F.fdPlayerListText('idle', 'Paper <1>', 0, 0, idle), idle);
  assert.equal(F.fdPlayerListText('idle', 'Paper 2', 1, 0, idle), 'Resume Paper 2');
  assert.equal(F.fdPlayerListText('paused', 'Paper 2', 1, 31, idle), 'Resume Paper 2 at 0:31');
  assert.equal(F.fdPlayerListText('playing', 'Paper 2', 1, 31, idle), 'Pause');
  assert.equal(F.fdPlayerListText('loading', 'Paper 2', 1, 0, idle), 'Pause');
});

test('the week\'s block names what it plays, in order, and that the voices are AI', () => {
  const html = F.fdPlayerListHtml(LIST, '<button></button>');
  assert.match(html, /^<section class="fd-weekly" aria-label="This week's listening"><button><\/button><p /);
  assert.match(html, /In order: Paper &lt;1&gt;, Paper 2, then <a href="\?page=a_reading\.md">A Reading<\/a>\. AI voices; the written versions are the reference\./);
  assert.match(F.fdPlayerListHtml(LIST.slice(2), ''), /">A Reading<\/a>\. An AI voice; the written version is the reference\./);
  assert.match(F.fdPlayerListHtml(LIST, '', { href: '?tool=x&deck=A', label: '5 questions on these papers' }),
    /A Reading<\/a>\. Afterwards: <a href="\?tool=x&amp;deck=A">5 questions on these papers<\/a>\. AI voices;/);
});

test('a narration\'s words: what it says, then the paper\'s own sentences, linked', () => {
  const paper = (key, title) => ({ src: `https://audio.example/listen/v1/papers/${key}--8f264b4.mp3`, title });
  const linehan = paper('linehan_1991', 'Linehan <1991>'), older = { src: 'audio/08_LM_08_Rush_2006_1_52.m4a', title: 'Rush 2006' };
  const words = { linehan_1991: { said: ['It says "less" & <more>.', 'Two.'], from: [
    [['The paper', 'https://doi.org/10.1/(a)b?c&d'], ': "quoted"'], ['Here too', ['t_mood.md'], ', and', ['gone.md'], '.'], ['Only there', ['gone.md']],
  ] }, bush_1996: { said: ['Three.'], from: [['Four']] } };
  const nameOf = (ref) => (ref === 't_mood.md' ? 'Mood & more' : ref);
  const one = F.fdPlayerWords([linehan], words, nameOf);
  assert.match(one, /^<details class="fd-words"><summary aria-label="Read the words: Linehan &lt;1991&gt;">Read the words<\/summary><div class="fd-words__body"><p>It says &quot;less&quot; &amp; &lt;more&gt;\.<\/p><p>Two\.<\/p>/);
  assert.match(one, /<li><a href="https:\/\/doi\.org\/10\.1\/\(a\)b\?c&amp;d" target="_blank" rel="noopener">The paper<\/a>: &quot;quoted&quot;<\/li>/);
  assert.match(one, /<li>Here too \(<a href="\?page=t_mood\.md">Mood &amp; more<\/a>\), and\.<\/li><\/ul><\/div><\/details>$/, 'a page this site lacks is left out, and so is a source that names no other');
  const week = F.fdPlayerWords([older, linehan, paper('bush_1996', 'Bush 1996')], words, nameOf, true);
  assert.match(week, /^<details class="fd-words"><summary>Read the words: Linehan &lt;1991&gt;, then Bush 1996<\/summary><div class="fd-words__body"><p><strong>Linehan &lt;1991&gt;<\/strong><\/p><p>It says/);
  assert.match(week, /<\/ul><p><strong>Bush 1996<\/strong><\/p><p>Three\.<\/p>/);
  assert.match(F.fdPlayerListHtml(LIST, '', null, week), /the reference\.<\/p><details class="fd-words">.*<\/details><\/section>$/);
  for (const none of [F.fdPlayerWords([older], words, nameOf), F.fdPlayerWords([linehan], null, nameOf), F.fdPlayerWords([linehan], {}, nameOf)]) assert.equal(none, '');
});

test('a paper\'s questions: found by the number in its file name, asked for by quiz', () => {
  const quizzes = { LM_08: ['AR-06', 6], 'OE-2': ['AR-24', 5], 'OE-28': ['AR-24', 5] };
  const paper = (src, title) => ({ src, title });
  const landmark = paper('audio/08_LM_08_Rush_2006_1_52.m4a', 'Rush 2006 - STAR*D');
  assert.deepEqual(F.fdPlayerAsk([landmark], quizzes), {
    href: '?tool=review.html&lane=landmark&deck=AR-06', text: '6 questions', label: '6 questions on Rush 2006 - STAR*D' });
  assert.equal(F.fdPlayerAsk([paper('audio_oe/OE-28_The_CATIE_Trial.m4a', 'CATIE')], quizzes).label, '5 questions on CATIE');
  assert.equal(F.fdPlayerAsk([paper('audio_oe/OE-2_The_Other.m4a', 'x')], quizzes).text, '5 questions');
  const narrated = paper('https://pub-example.r2.dev/listen/v1/papers/linehan_1991--0a1b2c3.mp3', 'Linehan 1991');
  assert.equal(F.fdPlayerAsk([narrated], { linehan_1991: ['AR-42', 6] }).label, '6 questions on Linehan 1991', 'a narration, by its key');
  for (const none of ['audio/08_LM_09_Other_1_00.m4a', 'audio_oe/OE-3_Other.m4a', LIST[2].src, 'audio/a_constructor_b.m4a']) {
    assert.equal(F.fdPlayerAsk([paper(none, 'x')], quizzes), null, none);
  }
  for (const absent of [null, undefined, {}]) assert.equal(F.fdPlayerAsk([landmark], absent), null, 'a site that lists no quizzes');
  assert.equal(F.fdPlayerAsk([], quizzes), null);
});

test('a week\'s questions are on all its papers, ten at most, and a reading adds none', () => {
  const week = F.fdPlayerList({ items: [
    { name: 'CATIE', src: 'audio_oe/OE-28_The_CATIE_Trial.m4a', secs: 9 },
    { name: 'STAR*D', src: 'audio/08_LM_08_Rush_2006_1_52.m4a', secs: 9 },
    { ref: 'a_reading.md', src: 'https://pub-example.r2.dev/a.mp3', secs: 9 },
  ] }, () => 'A Reading');
  assert.deepEqual(F.fdPlayerAsk(week, { LM_08: ['AR-06', 6], 'OE-28': ['AR-24', 5] }), {
    href: '?tool=review.html&lane=landmark&deck=AR-24,AR-06', text: '10 questions', label: '10 questions on these papers' });
  assert.equal(F.fdPlayerAsk(week, { LM_08: ['AR-06', 6] }).label, '6 questions on STAR*D', 'one paper with a quiz is named');
  assert.equal(F.fdPlayerAsk(week.slice(2), { LM_08: ['AR-06', 6] }), null, 'a week of readings');
});

test('what a practice session missed: each page with a narration here, once, in the receipt\'s order', () => {
  const voices = { 'mood.md': { src: 'https://pub-example.r2.dev/m.mp3', minutes: 7 }, 'risk.md': { src: 'https://pub-example.r2.dev/r.mp3', minutes: 9 } };
  const missed = (refs) => F.fdPlayerMissed(refs, (ref) => ({ 'mood.md': 'Mood', 'risk.md': 'Risk <1>' })[ref], (ref) => voices[ref]);
  const list = missed(['risk.md', 'unspoken.md', 'mood.md', '', 'risk.md', 'constructor']);
  assert.deepEqual(list.map((r) => [r.title, r.ref, r.narration, r.by, r.length]), [
    ['Risk <1>', 'risk.md', true, 'AI narration', 0],
    ['Mood', 'mood.md', true, 'AI narration', 0],
  ], 'whole minutes are never passed on as the exact length');
  assert.equal(F.fdPlayerMissedIdle(list), 'Hear 2 of these pages · 16 min');
  assert.equal(F.fdPlayerMissedNote(list), 'Risk <1>, then Mood. An AI voice; the written version is the reference.');
  assert.equal(F.fdPlayerMissedIdle(list.slice(1)), 'Hear Mood · 7 min', 'one page goes by its name');
  assert.equal(F.fdPlayerMissedNote(list.slice(1)), 'An AI voice; the written version is the reference.');
  assert.deepEqual(missed(['unspoken.md']), [], 'nothing to hear, nothing offered');
});

test('the receipt still has the three things the listening row is hung on', () => {
  // The bar reads the receipt from outside (offerMissed), so a renamed class there would only make
  // the row disappear. The rows and the pages they name are the shared snippet's own words.
  const receipt = new Function(`${read(`${BUILD}/session_receipt.js`)}\nreturn cwReceipt;`)();
  const { html } = receipt({ headline: 'x', reread: [{ title: 'q', ref: 'mood.md', refTitle: 'Mood' }] });
  assert.match(html, /^<section class="cw-receipt"/);
  assert.match(html, /<div class="cw-receipt__item">.*<a class="cw-receipt__link"[^>]* data-cw-receipt-ref="mood\.md"/);
  for (const name of ['.cw-receipt', '.cw-receipt__item', '[data-cw-receipt-ref]']) assert.ok(src.includes(name), name);
  for (const name of ['cw-receipt__tag', 'cw-receipt__btn', 'cw-receipt__note']) {
    assert.ok(src.includes(name) && html.concat(read(`${BUILD}/session_receipt.js`)).includes(`.${name}{`), name);
  }
});

test('on a week\'s own page the block has one place: under the reading line', () => {
  const page = (...leads) => ({ querySelectorAll: () => leads.map((textContent) => ({ textContent, parentNode: `p: ${textContent}` })) });
  assert.equal(F.fdPlayerReadingLine(page('Goals:', 'Suggested reading:', 'More')), 'p: Suggested reading:');
  assert.equal(F.fdPlayerReadingLine(page('Goals:', 'Further suggested reading:')), null);
});

test('with nowhere to mount, or storage blocked, it steps aside', () => {
  assert.equal(F.fdPlayerInstall({}), null);
  assert.equal(F.fdPlayerInstall({ document: {}, mount: null }), null);
  assert.equal(F.fdPlayerStore({ get localStorage() { throw new Error('blocked'); } }), null);
  assert.equal(F.fdPlayerStore(null), null);
});

test('one key on the device, nothing sent, nothing counted, and the same words on both sites', () => {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(F.FD_PLAYER_KEY, 'cw_listen_v1');
  assert.deepEqual([...code.matchAll(/'((?:cw|rp)_[a-z0-9_]+)'/g)].map((m) => m[1]), ['cw_listen_v1']);
  assert.doesNotMatch(code, /fetch\(|XMLHttpRequest|sendBeacon|cwAnalytics|sessionStorage|document\.cookie/);
  assert.doesNotMatch(code, /=>|`|\b(?:let|const|class)\s/, 'the shell is ES5');
  assert.doesNotMatch(src, /MS3|clerkship|student|shelf|resident|UNE|MMC|Sanford/i, 'shared front-door code stays audience-neutral');
});

test('the shell mounts it beside the page, not in it, and never in the faculty preview', () => {
  const content = shell.indexOf('<main id="content"'), mount = shell.indexOf('<div id="fdPlayerMount" hidden></div>');
  assert.ok(content > -1 && mount > shell.indexOf('</main>', content), 'a page change replaces #content and must not reach the bar');
  assert.match(shell, /var fdPlayer=null;\s*if\(!facultyPreviewRequest\)try\{\s*fdPlayer=fdPlayerInstall\(/);
  assert.match(shell, /if\(ref==='sp-interview\.html'\)fdPlayer\.giveWay\(\);/);
  const enhance = shell.indexOf('fdPlayer.enhance('), fold = shell.indexOf('makeCollapsible(body); enhanceTables(body);', enhance);
  assert.ok(enhance > -1 && fold > enhance, 'the players are swapped before the sections fold');
});

test('clearing the device drops the listening places before the wipe', () => {
  assert.match(read(`${BUILD}/frontdoor/fd_wire.js`), /if\(o\.forgetListening\)o\.forgetListening\(\);\s*fdClearDeviceData\(localStorage\);/);
  assert.match(shell, /forgetListening:function\(\)\{if\(fdPlayer\)fdPlayer\.forget\(\);\}/);
});

test('printing a page prints no player', () => {
  assert.match(css, /@media print\{#fdPlayerMount,\.fd-playbtn,\.fd-playask,\.fd-weekly\{display:none !important\}\}/);
});
