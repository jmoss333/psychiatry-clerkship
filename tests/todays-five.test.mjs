// Today's five: the rule that picks the day's questions, and the record of how the day went
// (site_build/todays_five.js). The last test runs a whole block on the real rule and the real
// review schedule, with the numbers the January 2027 plan promised.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const BUILD = '../13_Faculty_Resources/_automation/site_build/';
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const source = read(`${BUILD}todays_five.js`);
const F = new Function(`${source}
  return { fivePlan, fiveNew, fiveRead, fiveMet, fiveTally, fiveMissed, fiveOpen, fiveIdOf, fiveDay, FIVE_SIZE };`)();

const DAY = 86400000;
const NOW = new Date(2027, 1, 10, 7, 30).getTime(); // a Wednesday, early
const ids = (n, topic = 'mood') => Array.from({ length: n }, (_, i) => `qb_${topic}_${String(i + 1).padStart(3, '0')}`);
const card = (daysAgo, more = {}) => ({ ease: 2.5, ivl: 1, reps: 1, lapses: 0, due: NOW - (daysAgo - 1) * DAY, last: NOW - daysAgo * DAY, ...more });
const plan = (more) => F.fivePlan({ now: NOW, patient: '', patients: [], bank: ids(40), core: ids(40), cards: {}, ...more });
const why = (list) => list.map((q) => q.why).join(' ');

test('a first day is the patient and four new questions, in the list\'s order', () => {
  const day = plan({ patient: 'lithium-tsh', patients: ['clozapine-anc', 'lithium-tsh'] });
  assert.deepEqual(day, [
    { id: 'patient-lithium-tsh', why: 'patient' }, { id: 'qb_mood_001', why: 'new' }, { id: 'qb_mood_002', why: 'new' },
    { id: 'qb_mood_003', why: 'new' }, { id: 'qb_mood_004', why: 'new' },
  ]);
  assert.equal(why(plan({})), 'new new new new new', 'without a patient the fifth place goes to a question');
});

test('two that came back, two new: what was seen once three days ago goes first', () => {
  const cards = { 'QB#qb_mood_001': card(3), 'QB#qb_mood_002': card(5), 'QB#qb_mood_003': card(4), 'QB#qb_mood_004': card(2, { due: NOW + DAY }) };
  const day = plan({ cards, patient: 'lithium-tsh', patients: ['lithium-tsh'] });
  assert.deepEqual(day.map((q) => q.id), ['patient-lithium-tsh', 'qb_mood_002', 'qb_mood_003', 'qb_mood_005', 'qb_mood_006']);
  assert.equal(why(day), 'patient back back new new');
});

test('an answer given today does not come back today, whatever the schedule says', () => {
  const cards = { 'QB#qb_mood_001': card(0, { due: NOW - 1 }), 'QB#qb_mood_002': card(1) };
  const day = plan({ cards });
  assert.equal(day.some((q) => q.id === 'qb_mood_001'), false);
  assert.equal(day.at(-1).why, 'new');
});

test('only what the caller names can be picked: an unsigned question stays out of every place', () => {
  const signed = ids(3);
  const day = plan({
    bank: signed, core: ['qb_mood_099', ...signed, 'qb_mood_098'], patients: ['lithium-tsh'], patient: 'not-signed',
    cards: { 'QB#qb_mood_099': card(9), 'RX#valproate#patient-not-signed': card(9, { lapses: 1 }), 'TOPIC#t_mood.md': card(9), 'RX#lithium#boxed': card(9) },
  });
  assert.deepEqual(day.map((q) => q.id), signed);
  assert.deepEqual(plan({ bank: [], core: [] }), [], 'with nothing signed there is no set');
});

test('a missed patient and an older bank question come back too, and a set is never more than five', () => {
  const cards = Object.fromEntries(ids(40).map((id) => [`QB#${id}`, card(2, { reps: 3, due: NOW - DAY })]));
  cards['RX#clozapine#patient-clozapine-anc'] = card(4, { lapses: 1, due: NOW - 4 * DAY });
  const day = plan({ cards, patient: 'lithium-tsh', patients: ['clozapine-anc', 'lithium-tsh'] });
  assert.equal(day.length, F.FIVE_SIZE);
  assert.equal(day[1].id, 'patient-clozapine-anc');
  assert.equal(why(day), 'patient back back back back');
  const again = { ...cards, 'RX#lithium#patient-lithium-tsh': card(4, { lapses: 1 }) };
  assert.equal(plan({ cards: again, patient: 'lithium-tsh', patients: ['clozapine-anc', 'lithium-tsh'] }).filter((q) => q.id === 'patient-lithium-tsh').length, 1);
});

test('the list opens week by week, all of it before the last week, and the last week brings nothing new while an old one is left', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((week) => F.fiveOpen(40, week, 6)), [8, 16, 24, 32, 40, 40]);
  assert.deepEqual([1, 2, 3, 4].map((week) => F.fiveOpen(24, week, 4)), [8, 16, 24, 24]);
  assert.equal(F.fiveOpen(40, undefined, 6), 40, 'no week set: everything is open');
  const cards = Object.fromEntries(ids(10).map((id) => [`QB#${id}`, card(1, { reps: 2, due: NOW + 9 * DAY })]));
  assert.equal(why(plan({ cards, week: 6, weeks: 6 })), 'back back back back back');
  assert.equal(why(plan({ cards, week: 5, weeks: 6 })).includes('new'), true);
  assert.equal(why(plan({ week: 6, weeks: 6 })), 'new new new new new', 'someone who starts in the last week still gets questions');
});

test('the record: today\'s loads, yesterday\'s and a broken one read as none', () => {
  const rec = F.fiveNew(plan({ patient: 'lithium-tsh', patients: ['lithium-tsh'] }), NOW);
  rec.got['patient-lithium-tsh'] = true; rec.got.qb_mood_001 = false;
  const stored = JSON.parse(JSON.stringify({ ...rec, got: { ...rec.got, qb_mood_999: true } }));
  const back = F.fiveRead(stored, NOW + 9 * 3600000);
  assert.deepEqual(back, rec, 'an answer to a question outside the set is dropped');
  assert.deepEqual(F.fiveTally(back), { total: 5, answered: 2, right: 1, left: 3, patient: 1, back: 0, fresh: 4 });
  assert.equal(F.fiveRead(stored, NOW + DAY), null);
  for (const broken of [null, {}, { ...stored, v: 2 }, { ...stored, ids: [] }, { ...stored, ids: [{ id: '<b>', why: 'new' }] },
    { ...stored, ids: [...stored.ids, ...stored.ids] }, { ...stored, ids: [stored.ids[0], stored.ids[0]] }, { ...stored, ids: [{ id: 'qb_mood_001', why: 'other' }] }]) {
    assert.equal(F.fiveRead(broken, NOW), null);
  }
  assert.equal(F.fiveNew([], NOW), null);
});

test('review history from before this change feeds the first set', () => {
  // What a browser that used the practice bank and the drills in December holds today.
  const before = { v: 1, cards: {
    'QB#qb_mood_007': { ease: 2.3, ivl: 1, reps: 1, lapses: 1, due: NOW - 20 * DAY, last: NOW - 20 * DAY },
    'QB#qb_mood_031': { ease: 2.5, ivl: 3, reps: 2, lapses: 0, due: NOW - 2 * DAY, last: NOW - 5 * DAY },
    'AR-1#2': { ease: 2.5, ivl: 1, reps: 1, lapses: 0, due: NOW - DAY, last: NOW - 2 * DAY },
  }, day: { lastDay: '2026-12-20', newToday: 3 }, stats: {}, settings: { newPerDay: 12 } };
  const day = plan({ cards: before.cards });
  assert.deepEqual(day.filter((q) => q.why === 'back').map((q) => q.id), ['qb_mood_007', 'qb_mood_031']);
});

test('a patient answered right rests for a week, then two; a miss brings it back on the next turn', () => {
  const ask = (now, met, cards = {}) => plan({ now, met, cards, patient: 'lithium-tsh', patients: ['clozapine-anc', 'lithium-tsh'] })[0];
  const answered = (now, right, met) => { const rec = F.fiveNew([{ id: 'patient-lithium-tsh', why: 'patient' }], now, met); rec.got['patient-lithium-tsh'] = right; return F.fiveMet(rec); };
  const once = answered(NOW, true);
  assert.deepEqual(once, { 'patient-lithium-tsh': [1, F.fiveDay(NOW)] });
  assert.equal(ask(NOW + 2 * DAY, once).why, 'new', 'two days later the place goes to a question');
  assert.equal(ask(NOW + 6 * DAY, once).why, 'new');
  assert.equal(ask(NOW + 7 * DAY, once).id, 'patient-lithium-tsh');
  const twice = answered(NOW + 7 * DAY, true, once);
  assert.equal(ask(NOW + 20 * DAY, twice).why, 'new');
  assert.equal(ask(NOW + 21 * DAY, twice).id, 'patient-lithium-tsh');
  assert.deepEqual(answered(NOW + 21 * DAY, false, twice), {}, 'a miss starts the count again');
  // After a miss the review schedule decides, as it does for every other card.
  const missed = (due) => ({ 'RX#lithium#patient-lithium-tsh': card(2, { lapses: 1, due }) });
  assert.equal(ask(NOW, {}, missed(NOW - DAY)).why, 'patient');
  assert.equal(ask(NOW, {}, missed(NOW + DAY)).why, 'new');
});

test('two signed patients, always right: thirty days ask each of them three times, not fifteen', () => {
  const asked = {}; let met = {};
  for (let day = 0; day < 30; day += 1) {
    const now = NOW + day * DAY, name = day % 2 ? 'clozapine-anc' : 'lithium-tsh';
    const rec = F.fiveNew(plan({ now, met, patient: name, patients: ['clozapine-anc', 'lithium-tsh'] }), now, met);
    if (rec.ids[0].why === 'patient') { asked[name] = (asked[name] || 0) + 1; rec.got[rec.ids[0].id] = true; }
    met = F.fiveMet(rec);
  }
  assert.deepEqual(asked, { 'lithium-tsh': 3, 'clozapine-anc': 3 });
});

test('the patients answered right travel with the record, and nothing else gets in that way', () => {
  const met = { 'patient-lithium-tsh': [2, 20000], 'patient-x': 'no', qb_mood_001: [1, 20000], 'patient-y': [0, 5] };
  const back = F.fiveRead({ v: 1, day: F.fiveDay(NOW), ids: [{ id: 'qb_mood_001', why: 'new' }], got: {}, met }, NOW);
  assert.deepEqual(back.met, { 'patient-lithium-tsh': [2, 20000] });
  for (const raw of [null, {}, { v: 2, day: 5, got: { 'patient-a': true } }, { v: 1, got: { 'patient-a': true } }]) assert.deepEqual(F.fiveMet(raw), {});
});

test('the count of missed patients is the one Daily Review shows', () => {
  const review = read('../07_Evidence_and_Reading/Landmark_Trials/review.html');
  const from = review.indexOf('function reviewCorrected('), to = review.indexOf('/* ---------- end error correction');
  const bring = new Function('reviewLane', `${review.slice(from, to)}\nreturn reviewBringToRounds;`)(() => 'clerkship');
  const patients = ['a', 'b', 'c', 'd', 'e'];
  const cards = {
    'RX#x#patient-a': { lapses: 1, due: 10, last: 10 }, 'RX#x#patient-b': { lapses: 1, due: 90, last: 10 }, 'RX#x#patient-c': { lapses: 0, due: 10, last: 10 },
    'RX#x#patient-d': { lapses: 2, due: 5, last: 8 }, 'RX#x#patient-e': { lapses: 1, due: 1, last: 1 }, 'RX#x#patient-gone': { lapses: 1, due: 1, last: 1 }, 'RX#x#boxed': { lapses: 1, due: 1, last: 1 },
  };
  const shown = bring(patients.map((id) => ({ id: `RX#x#patient-${id}` })), cards);
  assert.equal(shown.length, 3);
  assert.equal(F.fiveMissed(cards, patients), shown.length);
  assert.equal(F.fiveMissed({}, patients), 0);
});

test('the snippet reads no clock, no storage and no page, and holds no wording', () => {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /Date\.now|localStorage|document|window|=>|\bconst\b|\blet\b|`/);
});

// ---- a whole block --------------------------------------------------------------------------------
const schedule = read(`${BUILD}sm2_apply_grade.js`);
function rng(seed) { let a = seed >>> 0; return () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const RIGHT = [0.45, 0.60, 0.70, 0.78, 0.84]; // the plan's assumption: chance of a right answer by how often it was seen

function block({ size, weeks, attend, seed }) {
  let now = 0;
  const applyGrade = new Function('DAY', 'Date', `${schedule}\nreturn applyGrade;`)(DAY, class extends Date { static now() { return now; } });
  const r = rng(seed), cards = {}, seen = {}, core = ids(size), lateNew = []; let met = {};
  const start = new Date(2027, 0, 4, 7).getTime();
  for (let week = 1; week <= weeks; week++) for (let weekday = 0; weekday < 5; weekday++) {
    if (r() >= attend) continue;
    const day = (week - 1) * 7 + weekday; now = new Date(2027, 0, 4 + day, 7).getTime();
    // A different patient each day is the hard case: every day one of the five places is the patient's.
    const set = F.fivePlan({ now, patient: `p${day}`, patients: [`p${day}`], bank: core, core, cards, met, week, weeks });
    assert.ok(set.length <= F.FIVE_SIZE && set[0].why === 'patient');
    met = F.fiveMet({ ...F.fiveNew(set, now, met), got: { [set[0].id]: true } });
    if (week === weeks && set.some((q) => q.why === 'new')) lateNew.push(day);
    for (const { id } of set.slice(1)) {
      const times = (seen[id] ||= []).length;
      cards[`QB#${id}`] = applyGrade(cards[`QB#${id}`] || { ease: 2.5, ivl: 0, reps: 0, lapses: 0, due: now, last: 0 },
        r() < RIGHT[Math.min(times, RIGHT.length - 1)] ? 'Good' : 'Again', { fuzzKey: `QB#${id}` });
      // No question comes a third time while one that was seen once is waiting for its second.
      if (times >= 2) assert.equal(core.some((q) => seen[q]?.length === 1 && q !== id && day - seen[q][0] >= 3 && !set.some((s) => s.id === q)), false);
      seen[id].push(day);
    }
  }
  assert.ok(start > 0);
  return { twice: core.filter((id) => seen[id]?.length >= 2).length / size, lateNew: lateNew.length };
}
const students = (o, n = 300) => {
  const runs = Array.from({ length: n }, (_, i) => block({ ...o, seed: 7000 + i }));
  return { twice: runs.reduce((sum, run) => sum + run.twice, 0) / n, lateNew: runs.reduce((sum, run) => sum + run.lateNew, 0) };
};

test('a block: the list is met twice by nearly everyone at four days a week, and nothing new arrives in the last week', () => {
  for (const [name, o, least] of [
    ['40 questions, six weeks, four days a week', { size: 40, weeks: 6, attend: 0.8 }, 0.95],
    ['40 questions, six weeks, three days a week', { size: 40, weeks: 6, attend: 0.6 }, 0.75],
    ['24 questions, four weeks, four days a week', { size: 24, weeks: 4, attend: 0.8 }, 0.95],
  ]) {
    const { twice, lateNew } = students(o);
    assert.ok(twice >= least, `${name}: ${(100 * twice).toFixed(1)}% met twice, ${100 * least}% promised`);
    assert.equal(lateNew, 0, `${name}: something new in the last week`);
  }
});
