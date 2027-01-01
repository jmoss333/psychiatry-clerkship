// The sign-off page shows each saved medication the way learners read it (faculty-console/medication-card.mjs).
// The learner page's own model is run here as shipped, on every card, signed or not, so what faculty read before
// signing never falls behind what learners get. The check runs one way on purpose: a section may be added to the
// sign-off page first and to the learner page after, since the two can't change in one pull request.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { learnerCard, reviewQuestions, notOnCard } from '../faculty-console/medication-card.mjs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const PAGE = read('05_Psychopharmacology/Pharmacy/pharmacy.html');
const from = PAGE.indexOf('/* ---- pharmacy page model ----'), to = PAGE.indexOf('/* ---- end pharmacy page model ---- */');
assert.ok(from > 0 && to > from, 'the learner page model was not found');
const learnerPage = new Function(`${read('13_Faculty_Resources/_automation/site_build/rx_retrieval.js')}\n${PAGE.slice(from, to)}\nreturn { rxSections };`)();

const records = JSON.parse(read('pharmacy.json')).records;
// What the build would give learners if every card were signed today.
const built = JSON.parse(execFileSync('python3', ['-c', `
import json, sys
sys.path.insert(0, "13_Faculty_Resources/_automation/pharmacy")
import build_pharmacy_public as public, build_rx_deck as deck
out = {}
for record in json.load(open("pharmacy.json", encoding="utf-8"))["records"]:
    asks = [[] for _ in record.get("attendingAsks", [])]
    for entry in record.get("retrieval", []):
        asks[entry["askIndex"]] += [line for block in deck.reveal(record, entry["revealFrom"]) or [] for line in block["lines"]]
    record["facultyReview"] = {"reviewer": "Synthetic Faculty", "lastReviewed": "2026-01-01"}
    out[record["id"]] = {"agent": public.public_record(record), "asks": asks}
print(json.dumps(out))`], { cwd: new URL('..', import.meta.url), encoding: 'utf8', maxBuffer: 1 << 26 }));

const shownToLearners = agent => learnerPage.rxSections(agent).flatMap(section => section.items).flatMap(item => item.danger ? Object.values(item.danger) : [item.text]).filter(Boolean);
const shownToFaculty = record => [...learnerCard(record).sections.flatMap(section => section.items).flatMap(item => [item.text, ...(item.more ?? []).map(more => more.text)]),
  ...reviewQuestions(record).map(question => question.ask)];

test('everything the learner page shows of a card is on the sign-off page too', () => {
  assert.ok(records.length > 40);
  for (const record of records) {
    const agent = built[record.id].agent, faculty = new Set(shownToFaculty(record)), learners = shownToLearners(agent);
    assert.ok(learners.length > 8, record.id);
    for (const line of learners) assert.ok(faculty.has(line), `${record.id}: learners read "${line}", and the sign-off page does not show it. Add it to medication-card.mjs first.`);
    const { boxedWarning, rems } = learnerCard(record);
    if (agent.boxedWarning?.present) assert.ok(boxedWarning.includes(agent.boxedWarning.summary ?? ''), record.id);
    assert.equal(rems, Boolean(agent.regulatory?.rems), record.id);
  }
});

test('each review question shows the lines the built deck reveals for it', () => {
  for (const record of records) assert.deepEqual(reviewQuestions(record).map(question => question.answers), built[record.id].asks, record.id);
});

test('a saved value is either on the card or listed as left out, never silently dropped', () => {
  const record = { id: 'x', generic: 'X', rxcui: '1', dosing: { titration: 'Shown.', labelLink: 'https://example.org' }, pearls: { t1: ['Shown.'], t3: ['Left out.'] },
    inpatientUses: [{ use: 'Shown.', offLabel: true, evidenceIds: ['left-out'] }, { use: 'Shown.', offLabel: false }], novel: { field: 'Left out.' }, provenance: { a: 1 } };
  assert.deepEqual(notOnCard(record), { id: 'x', rxcui: '1', dosing: { labelLink: 'https://example.org' }, pearls: { t3: ['Left out.'] },
    inpatientUses: [{ evidenceIds: ['left-out'] }], novel: { field: 'Left out.' } });
  assert.deepEqual(learnerCard(record).sections.map(section => section.title), ['What it is used for', 'Starting and titrating', 'Pearls: student']);
  assert.equal(learnerCard(record).sections[0].items[0].text, 'Shown. (off-label)');
  assert.ok(learnerCard(record).empty.includes('Do not use'));
});

test('a card with missing or damaged parts still opens', () => {
  for (const record of [{}, { boxedWarning: { present: true } }, { fdaIndications: 'text', inpatientUses: [null], adverseEffects: { dangerous: [null, {}] }, attendingAsks: null },
    { attendingAsks: ['Q'], retrieval: [{ askIndex: 0, revealFrom: ['gone.field[3].x'] }] }]) {
    assert.doesNotThrow(() => { learnerCard(record); reviewQuestions(record); notOnCard(record); });
  }
  assert.equal(learnerCard({ boxedWarning: { present: true } }).boxedWarning, 'Present, with no summary recorded.');
  assert.deepEqual(reviewQuestions({ attendingAsks: ['Q'] }), [{ ask: 'Q', answers: [] }]);
});
