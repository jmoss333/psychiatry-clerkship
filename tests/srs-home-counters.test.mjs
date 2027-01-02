// Behavioural tests for the home SRS counters and the phantom-TOPIC# guard.
// Pattern follows tests/qbank-draft-visibility.test.mjs: slice the real functions
// out of the shipped single-file source and execute them — text-only assertions
// are exactly how "Due today counts cards nothing can serve" survived.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL(
  '../13_Faculty_Resources/_automation/site_build/spa_index.html',
  import.meta.url,
), 'utf8');

function slice(src, startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  const b = src.indexOf(endMarker, a);
  assert.ok(a !== -1 && b !== -1, `could not locate ${startMarker} .. ${endMarker}`);
  return src.slice(a, b);
}

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

const seedCode = slice(source, 'function topicHasQuiz(', '/* ---- end srs seed + phantom migration ----');
// The servability block carries the build-injected RELEASED_QB_IDS needles
// plus the cw_qb_drafts_v1 opt-in reader; dueBreakdown consults it so home counters only
// count QB# cards the practice tool would actually serve (WP-37 attested-only default).
const servCode = slice(source, '/* ---- qb servability (shell parity) ----', '/* ---- end qb servability ----');
const dueCode = slice(source, 'function srsState(', '/* ---- end due breakdown ----');

// RETIRED_IDS / DRAFT_IDS stand in for the build injection (the source literals stay
// empty lists; build_deploy.py verified-replaces them).
// eslint-disable-next-line no-new-func
const makeSrs = new Function('localStorage', 'TOPIC_META', 'document', 'RELEASED_IDS', 'Clock', `
  var Date = Clock || globalThis.Date;
  var window = {};
  var conceptDueState={status:"ready",releasedIds:new Set()};
  ${readFileSync(new URL('../13_Faculty_Resources/_automation/site_build/concept_recall.js',import.meta.url),'utf8')}
  ${seedCode}
  ${servCode}
  ${dueCode}
  RELEASED_QB_IDS = RELEASED_IDS || [];
  return { topicHasQuiz: topicHasQuiz, seedSRS: seedSRS,
    srsDropPhantomTopics: srsDropPhantomTopics, srsBucket: srsBucket,
    dueBreakdown: dueBreakdown, dueCount: dueCount };
`);

const docStub = { getElementById: () => null };
const QUIZ_META = { 'mse.md': { quiz: { q: 'Q?', o: [{ t: 'A', c: true }] } }, 'week1.md': {} };

test('seedSRS refuses to seed a TOPIC# card for a page with no servable quiz', () => {
  const ls = memStorage();
  const srs = makeSrs(ls, QUIZ_META, docStub);
  srs.seedSRS('week1.md');
  assert.equal(ls.getItem('cw_srs_v1'), null, 'quizless page must not create a card');
  srs.seedSRS('mse.md');
  const s = JSON.parse(ls.getItem('cw_srs_v1'));
  assert.ok(s.cards['TOPIC#mse.md'], 'quiz-backed page seeds normally');
});

test('srsDropPhantomTopics removes only never-graded quizless TOPIC# cards', () => {
  const ls = memStorage();
  const now = Date.now();
  ls.setItem('cw_srs_v1', JSON.stringify({ v: 1, cards: {
    'TOPIC#week1.md': { ease: 2.5, ivl: 0, reps: 0, lapses: 0, due: now, last: 0 },
    'TOPIC#mse.md': { ease: 2.5, ivl: 0, reps: 0, lapses: 0, due: now, last: 0 },
    'TOPIC#gone.md': { ease: 2.5, ivl: 3, reps: 2, lapses: 0, due: now, last: 0 },
    'QB#qb_moo_001': { ease: 2.5, ivl: 1, reps: 1, lapses: 0, due: now, last: 0 },
  } }));
  const srs = makeSrs(ls, QUIZ_META, docStub);
  srs.srsDropPhantomTopics();
  const s = JSON.parse(ls.getItem('cw_srs_v1'));
  assert.equal(s.cards['TOPIC#week1.md'], undefined, 'phantom (reps 0, no quiz) dropped');
  assert.ok(s.cards['TOPIC#mse.md'], 'quiz-backed card kept');
  assert.ok(s.cards['TOPIC#gone.md'], 'graded card kept even without a quiz');
  assert.ok(s.cards['QB#qb_moo_001'], 'non-TOPIC cards untouched');
});

test('empty TOPIC_META (fetch failed) never triggers the migration', () => {
  const ls = memStorage();
  ls.setItem('cw_srs_v1', JSON.stringify({ v: 1, cards: {
    'TOPIC#week1.md': { ease: 2.5, ivl: 0, reps: 0, lapses: 0, due: 1, last: 0 },
  } }));
  const srs = makeSrs(ls, {}, docStub);
  srs.srsDropPhantomTopics();
  assert.ok(JSON.parse(ls.getItem('cw_srs_v1')).cards['TOPIC#week1.md'],
    'no metadata means no evidence a card is phantom — leave the store alone');
});

test('dueBreakdown buckets by prefix; dueCount reports Daily-Review-servable only', () => {
  const ls = memStorage();
  // "One minute ago" must remain today: a wall-clock run just after midnight
  // otherwise makes this card overdue and tests the fixture's timing, not routing.
  // Freeze the fixture and the extracted implementation to the same local noon.
  const now = new Date(2026, 8, 10, 12, 0, 0, 0).getTime();
  class FixtureDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  const past = now - 60000;
  const twoDaysAgo = now - 86400000 * 2;
  const future = now + 86400000;
  ls.setItem('cw_srs_v1', JSON.stringify({ v: 1, cards: {
    'AR-50#1': { due: past },
    'TOPIC#mse.md': { due: twoDaysAgo },
    'QB#qb_moo_001': { due: past },
    'QB#qb_moo_002': { due: future },
    'FAM#collateral_baseline_safety_001#opening': { due: past },
    'COMM#suicide_direct_question_001': { due: past },
    'REASON#mania_psychosis_substance_001#problem_representation': { due: twoDaysAgo },
    'REAS#case#step': { due: past },
  } }));
  const srs = makeSrs(ls, QUIZ_META, docStub, ['qb_moo_001', 'qb_moo_002'], FixtureDate);
  const b = srs.dueBreakdown();
  assert.equal(b.daily.due, 1);
  assert.equal(b.daily.overdue, 1);
  assert.equal(b.landmark.due, 1);
  assert.equal(b.landmark.overdue, 0);
  assert.equal(b.qb.due, 1);
  assert.equal(b.fam.due, 1);
  assert.equal(b.comm.due, 1);
  assert.equal(b.reason.due, 1);
  assert.equal(b.reason.overdue, 1);
  // 'REAS#' is a near-miss on the REASON# prefix and must NOT be swallowed by it: an id that
  // lands in `other` is an unrouted namespace, which this bucket exists to make visible.
  assert.equal(b.other.due, 1);
  assert.deepEqual(srs.dueCount(), { due: 2, overdue: 1 });
});

test('dueBreakdown counts only servable QB# cards: only released IDs, regardless of historical opt-in', () => {
  // "Due today counts cards nothing can serve" is the defect class this guards. A card
  // whose item the practice tool will not serve (retired, or draft while the learner has
  // not opted in via cw_qb_drafts_v1) must not inflate the home qb counter.
  const twoDaysAgo = Date.now() - 86400000 * 2; // before start-of-day => due AND overdue
  const cards = {
    'QB#qb_att': { due: twoDaysAgo },
    'QB#qb_draft': { due: twoDaysAgo },
    'QB#qb_retired': { due: twoDaysAgo },
  };
  const ls = memStorage();
  ls.setItem('cw_srs_v1', JSON.stringify({ v: 1, cards }));
  let srs = makeSrs(ls, QUIZ_META, docStub, ['qb_att']);
  assert.equal(srs.dueBreakdown().qb.due, 1, 'default: only the attested card counts');

  ls.setItem('cw_qb_drafts_v1', 'true');
  srs = makeSrs(ls, QUIZ_META, docStub, ['qb_att']);
  assert.equal(srs.dueBreakdown().qb.due, 1, 'opt-in cannot add an unpublished card');
  assert.equal(srs.dueBreakdown().qb.overdue, 1, 'overdue mirrors the same rule');

  ls.setItem('cw_qb_drafts_v1', 'nonsense');
  srs = makeSrs(ls, QUIZ_META, docStub, ['qb_att']);
  assert.equal(srs.dueBreakdown().qb.due, 1, 'anything but the exact opt-in value fails closed');
});

test('what was answered today can be left out of the count, and a withdrawn question never lowers it', () => {
  const now = Date.now(), ls = memStorage();
  const cards = { 'QB#qb_att': { due: now - 86400000 * 2, last: now - 86400000 * 5 }, 'QB#qb_gone': { due: now - 1000, last: now - 1000 } };
  ls.setItem('cw_srs_v1', JSON.stringify({ v: 1, cards }));
  const today = (_id, card) => now - card.last < 3600000;
  const withdrawn = makeSrs(ls, QUIZ_META, docStub, ['qb_att']);
  assert.equal(withdrawn.dueBreakdown(undefined, today).qb.due, 1, 'the withdrawn one was not in the count, so it takes nothing off');
  const both = makeSrs(ls, QUIZ_META, docStub, ['qb_att', 'qb_gone']);
  assert.equal(both.dueBreakdown().qb.due, 2);
  assert.equal(both.dueBreakdown(undefined, today).qb.due, 1);
  assert.equal(both.dueBreakdown(undefined, null).qb.due, 2);
});

// The landmark decks are where most Daily Review cards come from, and until 2026-09-24 not one
// of them reached the daily bucket: srsBucket matched a `deck#` prefix that nothing writes, while
// review.html builds `<deck id>#<question index>` from quizzes.json. They landed in `other`,
// which fd_block.js deliberately leaves out of a timed block, so a learner with only landmark
// cards due was told nothing was due in the block. The fixture above used the invented prefix,
// which is how the test stayed green over the defect. This reads the REAL decks, so a new deck
// family (a prefix other than AR-/SP-) turns it red instead of silently falling into `other`.
test('every card id Daily Review builds from quizzes.json buckets as landmark', () => {
  const quizzes = JSON.parse(readFileSync(new URL(
    '../07_Evidence_and_Reading/Landmark_Trials/quizzes.json', import.meta.url,
  ), 'utf8'));
  const srs = makeSrs(memStorage(), QUIZ_META, docStub);
  const ids = [];
  for (const deck of quizzes.decks) {
    (deck.questions || []).forEach((q, i) => { if (q && q.q && q.o) ids.push(`${deck.id}#${i}`); });
  }
  assert.ok(ids.length > 400, `expected the full landmark set, found ${ids.length} cards`);
  const misrouted = ids.filter((id) => srs.srsBucket(id) !== 'landmark');
  assert.deepEqual(misrouted.slice(0, 5), [], `${misrouted.length} deck cards are not in the daily bucket`);
  // And the shape is exact, not a loose prefix: near-misses stay visible in `other`.
  for (const id of ['AR-50', 'AR-50#', 'AR-x#1', 'ARX-1#0', 'SP-3#1#2', 'deck#0#1']) {
    assert.equal(srs.srsBucket(id), 'other', id);
  }
  for (const id of ['CONCEPT#ethics-capacity:1@2', 'TOPIC#mse.md', 'FAM#case#step']) {
    assert.notEqual(srs.srsBucket(id), 'landmark', `${id} must remain outside the article lane`);
  }
});


test('Concepts count only released IDs and retain withdrawn history; null means unknown', () => {
  const ls = memStorage();
  const cards = {'CONCEPT#ethics-capacity:1@2':{due:1},'CONCEPT#ethics-capacity:1@1':{due:1},'CONCEPT#withdrawn:1@1':{due:1},'FAM#case#step':{due:1}};
  ls.setItem('cw_srs_v1', JSON.stringify({cards}));
  const srs = makeSrs(ls, QUIZ_META, docStub);
  assert.equal(srs.srsBucket('CONCEPT#ethics-capacity:1@2'), 'daily');
  const ready = srs.dueBreakdown(new Set(['CONCEPT#ethics-capacity:1@2']));
  assert.equal(ready.daily.due, 1);
  assert.equal(ready.fam.due, 1);
  assert.equal(ready.conceptStatus, 'ready');
  assert.equal(srs.dueBreakdown(null).conceptStatus, 'checking', 'explicit null stays unknown even when global feed state is ready');
  assert.equal(srs.dueBreakdown().conceptStatus, 'ready', 'omitted argument uses verified production state');
  assert.deepEqual(JSON.parse(ls.getItem('cw_srs_v1')).cards, cards);
});
