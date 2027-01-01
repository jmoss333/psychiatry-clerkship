// The home page with Today's five (fd_today.js, state.five): one card, one button, everything else folded.
// Which questions are asked is tests/todays-five.test.mjs; the real page on a phone is
// tests/smoke/todays-five.spec.js. Without state.five the page is the one tests/fd-today.test.mjs checks.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const BUILD = '../13_Faculty_Resources/_automation/site_build';
const read = (path) => readFileSync(new URL(`${BUILD}/${path}`, import.meta.url), 'utf8');
const F = new Function('governanceBadge', `
  ${read('phase_policy.js')}
  ${read('frontdoor/fd_state.js')}
  ${read('frontdoor/fd_data.js')}
  ${read('frontdoor/fd_tool_pins.js')}
  ${read('frontdoor/fd_edition_student.js')}
  ${read('frontdoor/fd_today.js')}
  return { fdToday, fdBuildIndex };`)(() => '');

const tool = (name) => ({ name, file: name, cat: 'practice', blurb: `${name} line` });
const index = (more = ['review.html', 'sp-interview.html']) => {
  const refs = ['a.md', 'b.md', 'question-bank-practice.html', ...more];
  const curriculum = {
    weeks: [
      { n: 1, title: 'Foundations', theme: 'Orientation', items: [{ ref: 'a.md', kind: 'read' }, { ref: 'b.md', kind: 'read' }] },
      { n: 2, title: 'Mood', theme: 'Two drugs', items: [] },
    ],
    libraryColumns: [{ name: 'All', accent: 'topic', refs }],
    libraryExclude: [], careResources: [], safetyKit: [{ ref: 'a.md', sub: 'Sub' }], roles: {}, synonyms: {},
  };
  const meta = { 'a.md': { read: 6, tldr: 'A' }, 'b.md': { read: 3, tldr: 'B' } };
  const tools = refs.filter((ref) => ref.endsWith('.html')).map(tool);
  return F.fdBuildIndex(curriculum, meta, tools, {});
};
const FRIDAY = new Date(2099, 0, 2, 8).getTime();
const tally = (more) => ({ total: 5, answered: 0, right: 0, left: 5, patient: 1, back: 2, fresh: 2, ...more });
const five = (more) => ({ state: 'ready', tally: tally(), more: false, missed: 0, ...more });
const page = (state, idx = index()) => F.fdToday(idx, {
  week: 1, nowMs: FRIDAY, done: {}, progressRaw: {}, primaryKind: 'five', alsoRows: [], folds: {}, five: five(), ...state,
});
const count = (html, part) => html.split(part).length - 1;
const leads = (html) => (html.match(/class="fd-continue[ "]/g) || []).length;
const card = (html) => html.slice(html.indexOf('<section class="fd-five'), html.indexOf('</section>', html.indexOf('<section class="fd-five')));

test('the page opens on one card with one filled button', () => {
  const html = page();
  assert.match(html, /<p class="fd-today__sub">Week 1 of 2 · Friday<\/p><section class="fd-five"/);
  assert.match(card(html), /<h1 class="fd-five__title" id="fd-five-title">Today’s five<\/h1>/);
  assert.match(card(html), /One patient, two that came back, two new\. About five minutes\./);
  assert.match(card(html), /<button type="button" class="fd-five__go" data-fd-open="question-bank-practice\.html" data-fd-five="1"[^>]*>Start<\/button>/);
  assert.match(card(html), /What you miss comes back another day\./);
  assert.equal(count(html, '<h1'), 1);
  assert.equal(count(html, 'fd-now'), 0, 'the Now card waits until the five are done');
});

test('the line says what is in the set, whatever is in it', () => {
  const line = (more) => page({ five: five({ tally: tally(more) }) }).match(/fd-five__line">([^<]*)</)[1];
  assert.equal(line({ back: 0, fresh: 4 }), 'One patient, four new questions. About five minutes.');
  assert.equal(line({ patient: 0, back: 0, fresh: 5 }), 'Five new questions. About five minutes.');
  assert.equal(line({ total: 1, patient: 0, back: 0, fresh: 1 }), 'One new question. About one minute.');
  assert.equal(line({ patient: 0, back: 5, fresh: 0 }), 'Five that came back. About five minutes.');
});

test('part way it says how far, and the button continues', () => {
  const html = page({ five: five({ state: 'part', tally: tally({ answered: 2, left: 3 }) }) });
  assert.match(card(html), /Two of five answered\./);
  assert.match(card(html), /data-fd-five="1"[^>]*>Continue<\/button>/);
});

test('done, it goes quiet and the next thing takes the button', () => {
  const done = (more) => five({ state: 'done', tally: tally({ answered: 5, left: 0, right: 4 }), ...more });
  const html = page({ five: done({ more: true }), primaryKind: 'week' });
  assert.match(html, /<section class="fd-five is-done"/);
  assert.match(card(html), /✓ Done[\s\S]*Four of five right\.[\s\S]*data-five-more>Five more<\/button>/);
  assert.equal(count(html, 'data-fd-five'), 0);
  assert.equal(count(html, 'class="fd-now '), 1);
  assert.ok(html.indexOf('class="fd-now ') > html.indexOf('fd-five is-done'), 'the Now card follows');
  assert.equal(leads(html), 1, 'Continue is in the Now card, not a second time under This week');
  assert.doesNotMatch(page({ five: done(), primaryKind: 'week' }), /data-five-more/, 'nothing left to ask, no button');
  assert.match(page({ five: done({ tally: tally({ answered: 5, left: 0, right: 5 }) }), primaryKind: 'week' }), /Five of five right\.[\s\S]*They come back another day\./);
  const due = page({ five: done(), primaryKind: 'due', nowHtml: '<p>12 due</p>' });
  assert.match(due, /<div class="fd-primary fd-now fd-now--due"><p>12 due<\/p><\/div>/);
  assert.equal(leads(due), 1, 'the week keeps its own row under This week');
});

test('work that was broken off stays in sight; what is merely waiting goes under More', () => {
  const rows = [
    { kind: 'due', mark: 'due', count: 12, html: '<p>twelve cards</p>' },
    { kind: 'resume', mark: 'progress', share: 40, html: '<p>half a set</p>' },
    { kind: 'capture', mark: 'plus', count: 2, html: '<p>two questions</p>' },
  ];
  const html = page({ alsoRows: rows, pickUp: 'resume' });
  const more = html.indexOf('data-today-fold="more"');
  assert.ok(html.indexOf('half a set') < more && html.indexOf('half a set') > html.indexOf('fd-homerows'));
  assert.ok(html.indexOf('twelve cards') > more && html.indexOf('two questions') > more);
  assert.match(html, /More<\/span> <span class="fd-homerow__line">12 reviews due, 2 saved questions<\/span>/);
  assert.match(page(), /More<\/span> <span class="fd-homerow__line">Study block, tomorrow’s task, tools<\/span>/);
});

test('the rows name only what this site ships, and rounds only when a patient was missed', () => {
  const html = page({ five: five({ missed: 2 }) });
  assert.match(html, /data-fd-open="review\.html"><span class="fd-homerow__body"><span class="fd-homerow__title">Bring to rounds<\/span> <span class="fd-homerow__line">Two patients you missed/);
  assert.match(page({ five: five({ missed: 1 }) }), /A patient you missed/);
  assert.match(html, /data-fd-open="sp-interview\.html"[\s\S]{0,120}Practice an interview/);
  assert.doesNotMatch(page(), /Bring to rounds/);
  assert.doesNotMatch(page({ five: five({ missed: 2 }) }, index([])), /Bring to rounds|Practice an interview/);
});

test('the plan has one row here, in the words of its state, and no second card', () => {
  const row = (plan) => page({ plan }).match(/<button type="button" class="fd-homerow" data-fd-progress="plan">([\s\S]*?)<\/button>/);
  const text = (plan) => row(plan)[1].replace(/<[^>]*>/g, ' ').trim().split(/\s{2,}/);
  assert.deepEqual(text({ status: 'build', weekCount: 4 }), ['Build my plan', 'A short set of questions shows where to start', 'Open']);
  assert.deepEqual(text({ status: 'ready', start: ['Mood', 'Safety'], unknown: ['Ethics'] }), ['Your focus this week', 'Mood, Safety', 'Open']);
  assert.deepEqual(text({ status: 'ready', start: [], unknown: ['Ethics'] }), ['Your focus this week', 'Ethics: no answers yet', 'Open']);
  assert.deepEqual(text({ status: 'ready', start: [], unknown: [] }), ['Your focus this week', 'Nothing is flagged', 'Open']);
  assert.match(row({ status: 'ready', start: ['<b>'], unknown: [] })[1], /&lt;b&gt;/);
  for (const plan of [null, undefined, {}]) assert.equal(row(plan), null);
  assert.doesNotMatch(page({ plan: { status: 'build', weekCount: 4 } }), /fd-plancard/);
});

test('with no week set there is one row to set it, and the first-visit starters are under More', () => {
  const html = page({ week: undefined });
  assert.match(html, /<button type="button" class="fd-homerow" data-fd-change-week>[\s\S]{0,120}Set your rotation week/);
  assert.doesNotMatch(html, /data-today-fold="week"/);
  assert.equal(count(html, 'fd-setupcta'), 0, 'the row is the setup action; no second one');
  const plain = F.fdToday(index(), { week: undefined, nowMs: FRIDAY, done: {}, primaryKind: 'setup' });
  if (plain.includes('fd-starters')) assert.ok(html.indexOf('fd-starters') > html.indexOf('data-today-fold="more"'));
});

test('a fold is as open as the shell says', () => {
  assert.equal(count(page(), '<details class="fd-homefold">'), 2);
  assert.match(page({ folds: { week: true } }), /<details class="fd-homefold" open><summary class="fd-homerow" data-today-fold="week">/);
  assert.match(page({ folds: { more: true } }), /<details class="fd-homefold" open><summary class="fd-homerow" data-today-fold="more">/);
});

test('everything the earlier page offers is still on this one', () => {
  const state = {
    primaryKind: 'week', statusHtml: '<p data-status>checking</p>', purposeHtml: '<div data-purpose></div>', offlineHtml: '<div data-offline></div>',
    listeningHtml: '<div data-listening></div>', newCase: { slug: 'a.md', title: 'A case', date: '2099-01-01' },
    caseWeek: { n: 1, title: 'Case week', task: 'Do it', handoff: 'Say it', href: '?tool=x' },
    contentUpdates: [{ ref: 'b.md', updated: '2099-01-01' }], progressRaw: { 'b.md': { done: true, at: '2098-12-01' } }, pageSeen: {},
    alsoRows: [{ kind: 'due', mark: 'due', count: 3, html: '<button data-due></button>' }], plan: { status: 'build', weekCount: 2 },
  };
  const before = F.fdToday(index(), { week: 1, nowMs: FRIDAY, done: {}, ...state });
  const after = page({ ...state, primaryKind: 'five' });
  const actions = (html) => new Set(html.match(/data-[a-z-]+(?:="[^"]*")?/g));
  const have = actions(after), gone = [...actions(before)].filter((a) => !have.has(a));
  /* The lead card stops being the primary one, and the bar the dock used to read goes with it. */
  assert.deepEqual(gone.filter((a) => !/^data-fd-dock-/.test(a)), []);
  for (const part of ['data-status', 'data-purpose', 'data-offline', 'data-listening', 'data-due', 'Case week', 'A case', 'This learning site is in active testing'])
    assert.ok(before.includes(part) && after.includes(part), part);
});

test('without a set the page is the one before, and no wording names an audience', () => {
  const idx = index(), state = { week: 1, nowMs: FRIDAY, done: {}, primaryKind: 'week', alsoRows: [] };
  assert.equal(F.fdToday(idx, { ...state, five: null, folds: { more: true }, pickUp: 'read' }), F.fdToday(idx, state));
  const text = [page(), page({ week: undefined }), page({ five: five({ state: 'done', tally: tally({ answered: 5, left: 0, right: 3 }), more: true, missed: 1 }), primaryKind: 'week' })]
    .join(' ').replace(/<[^>]*>/g, ' ');
  assert.doesNotMatch(text, /MS3|clerkship|student|shelf|resident|UNE|MMC|Sanford/i);
});
