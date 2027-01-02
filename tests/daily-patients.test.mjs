// The home page's patient of the day is read from the pharmacy page, never copied: the builder runs
// that page's own model against the feed a build just wrote.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const path = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const read = (p) => readFileSync(path(p), 'utf8');
const SCRIPT = path('13_Faculty_Resources/_automation/site_build/daily_patients.py');
const PAGE = read('05_Psychopharmacology/Pharmacy/pharmacy.html');
const tmp = mkdtempSync(join(tmpdir(), 'daily-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const feedFile = join(tmp, 'feed.json');
const rows = (feed) => { writeFileSync(feedFile, JSON.stringify(feed)); return JSON.parse(execFileSync('python3', [SCRIPT, '--feed', feedFile], { encoding: 'utf8' })); };
const signed = (keep = () => true) => ({ schemaVersion: 1, cards: [], agents: JSON.parse(read('pharmacy.json')).records.filter(keep)
  .map((r) => ({ id: r.id, generic: r.generic, contraindications: r.contraindications, monitoring: r.monitoring, interactions: r.interactions,
    review: { reviewer: 'T', lastReviewed: '2026-12-31' } })) });

test('every signed card: every drill patient is offered once, with the words the page carries', () => {
  const all = rows(signed());
  const ids = [...PAGE.matchAll(/^  \{id:'([a-z0-9-]+)',patient:/gm)].map((m) => m[1]);
  assert.ok(ids.length > 30);
  assert.deepEqual(all.map((r) => r.id), [...ids].sort());
  assert.equal(new Set(all.map((r) => r.drill)).size, 2);
  for (const r of all) {
    assert.ok(PAGE.replaceAll("\\'", "'").includes(r.patient), r.id);
    assert.deepEqual(Object.keys(r), ['id', 'drill', 'patient'], 'the answer is never sent to the home page');
  }
});

test('only signed cards count, and none signed is an empty list', () => {
  assert.deepEqual(rows(signed((r) => r.id === 'lithium')).map((r) => r.id), ['lithium-tsh']);
  assert.deepEqual(rows(signed(() => false)), []);
});

test('a feed with an unsigned drug stops the build instead of showing something', () => {
  const feed = signed(); delete feed.agents[0].review;
  writeFileSync(feedFile, JSON.stringify(feed));
  const done = spawnSync('python3', [SCRIPT, '--feed', feedFile], { encoding: 'utf8' });
  assert.notEqual(done.status, 0);
  assert.match(done.stderr, /without a faculty review/);
});

// ---- the same patients in Daily Review, after a miss ----------------------------------------------
const RX = new Function(`${read('13_Faculty_Resources/_automation/site_build/rx_retrieval.js')}\nreturn { rxVerifiedPublic, rxRecallCards, rxIsCard };`)();
const shipped = (feed) => { writeFileSync(feedFile, JSON.stringify(feed)); return JSON.parse(execFileSync('python3', [SCRIPT, '--feed', feedFile, '--shipped'], { encoding: 'utf8' })); };

test('the shipped feed gains one review card per drill patient, and nothing else in it changes', () => {
  const feed = signed();
  const { patientCards, ...rest } = shipped(feed);
  assert.deepEqual(rest, feed);
  assert.equal(patientCards.length, rows(feed).length);
  for (const c of patientCards) {
    assert.ok(RX.rxIsCard(c.id), c.id);
    assert.equal(c.id.split('#')[1], c.drug);
    assert.equal(c.options.filter((o) => o.answer).length, 1, c.id);
  }
  const review = RX.rxRecallCards(RX.rxVerifiedPublic({ ...rest, patientCards }));
  assert.equal(review.length, patientCards.length);
  for (const c of review) {
    assert.equal(c.seededOnly, true, 'a patient reaches Daily Review only after it was missed');
    assert.equal(c.kind, 'choice');
    assert.ok(c.stem && c.q && c.o.length === 4 && c.o.filter((o) => o.c).length === 1 && c.o.every((o) => o.fb), c.id);
    const line = patientCards.find((p) => p.id === c.id).why;
    assert.ok(c.o.every((o) => o.fb === line), 'a wrong answer shows the card\'s line too');
  }
});

test('a patient leaves Daily Review with its card, and a broken one is refused', () => {
  const two = shipped(signed((r) => r.id === 'lithium' || r.id === 'clozapine'));
  assert.deepEqual(two.patientCards.map((c) => c.drug), ['clozapine', 'lithium']);
  assert.deepEqual(shipped(signed(() => false)).patientCards, []);
  const broken = (change) => { const copy = structuredClone(two); change(copy.patientCards[0], copy); return () => RX.rxVerifiedPublic(copy); };
  for (const change of [(c, f) => { f.agents = f.agents.filter((a) => a.id !== c.drug); }, (c) => { c.options[1].answer = true; },
    (c) => { c.options.pop(); }, (c) => { c.why = ''; }, (c) => { c.id = 'RX#lithium#patient-x'; }]) {
    assert.throws(broken(change), /patient incomplete|not backed/);
  }
  assert.doesNotThrow(broken((c, f) => { delete f.patientCards; }), 'a feed saved before this change still opens');
});
