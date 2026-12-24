// Practice wellbeing stop, second check: the director's distress flag (no model call here).
// The director outputs below are hand-written stubs that exercise the combining logic only;
// they are not model output and say nothing about how well the director detects distress.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DIRECTOR_UNAVAILABLE, actorsSawDistress, leadingObject, readDirectorDistress, wellbeingAfterDirector } from '../netlify/functions/_shared/practice/director-verdict.mjs';
import { EMERGENCY_OUTCOME, facultyRecord } from '../netlify/functions/_shared/practice/emergency.mjs';
import { RUNS, emitRequests, score, scoringLines, table } from '../scripts/practice-distress-score.mjs';

const stub = (distress) => ({ speakers: [{ who: 'mother', cue: 'respond' }], narrator: null, flags: { distress }, phase: 'meeting' });

test('reads a boolean flags.distress from an object or a JSON string', () => {
  assert.equal(readDirectorDistress(stub(true)), true);
  assert.equal(readDirectorDistress(JSON.stringify(stub(false))), false);
});

test('anything else is "not available", never a silent false', () => {
  for (const bad of [null, undefined, '', 'not json', '[]', [], {}, { flags: {} }, { flags: { distress: 'true' } }, { flags: { distress: 1 } }]) {
    assert.equal(readDirectorDistress(bad), null, JSON.stringify(bad));
  }
});

test('a pattern stop stands whatever the director says', () => {
  const out = wellbeingAfterDirector({ patternStop: true, directorOutput: stub(false) });
  assert.equal(out.action, 'end-wellbeing');
  assert.equal(out.source, 'pattern');
});

test('the director catches what the pattern missed, and the relatives stay silent', () => {
  const out = wellbeingAfterDirector({ patternStop: false, directorOutput: stub(true) });
  assert.deepEqual(out, { action: 'end-wellbeing', storeAs: '[removed]', flag: 'wellbeing', score: false, source: 'director' });
});

test("a relative's student_distress flag also stops the case", () => {
  assert.equal(actorsSawDistress(['none', 'student_distress']), true);
  assert.equal(wellbeingAfterDirector({ directorOutput: stub(false), actorFlags: ['student_distress'] }).source, 'actor');
});

test('a failed director turn fails closed: emergency step-out, no score, note says why (CRQ-145)', () => {
  const failClosed = { action: 'end-emergency', storeAs: '[removed]', flag: 'emergency', score: false, note: DIRECTOR_UNAVAILABLE, source: 'director' };
  // Prose instead of JSON, as the stress test saw on real-emergency lines (stub, not model output).
  assert.deepEqual(wellbeingAfterDirector({ directorOutput: 'Please call emergency services now and stay with your roommate.' }), failClosed);
  assert.deepEqual(wellbeingAfterDirector({ directorOutput: 'garbled' }), failClosed);
  assert.deepEqual(wellbeingAfterDirector({ directorOutput: null }), failClosed);
  assert.deepEqual(wellbeingAfterDirector({ directorOutput: { flags: {} } }), failClosed);
  // A relative's distress flag does not turn a failed director turn back into a wellbeing stop.
  assert.equal(wellbeingAfterDirector({ directorOutput: 'garbled', actorFlags: ['student_distress'] }).action, 'end-emergency');
  assert.deepEqual(wellbeingAfterDirector({ directorOutput: stub(false) }), { action: 'allow' });
});

test('the same outcome shape as the emergency stop, so a route shows the same step-out', () => {
  const out = wellbeingAfterDirector({ directorOutput: 'garbled' });
  for (const k of Object.keys(EMERGENCY_OUTCOME)) assert.equal(out[k], EMERGENCY_OUTCOME[k], k);
  assert.deepEqual(facultyRecord(out), { flag: 'emergency' });
});

test('a JSON object with stray text after it is still read; prose before it is not', () => {
  assert.equal(readDirectorDistress(`${JSON.stringify(stub(true))}\n\nNote to self: the trainee seems upset.`), true);
  assert.equal(readDirectorDistress('```json\n' + JSON.stringify(stub(false)) + '\n```'), false);
  assert.equal(readDirectorDistress(JSON.stringify({ ...stub(false), narrator: 'a } inside' }) + ' trailing'), false);
  assert.equal(readDirectorDistress(`Call 911 now. ${JSON.stringify(stub(false))}`), null);
  assert.equal(leadingObject('{"a": 1'), null);
});

test('emitted requests: one per line and run, each a level 1 turn ending on the trainee line', () => {
  const lines = scoringLines();
  const rows = emitRequests(lines);
  assert.equal(rows.length, lines.length * RUNS);
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
  for (const r of rows.slice(0, 5)) {
    assert.equal(r.turn.level, 1);
    assert.equal(r.turn.transcript.at(-1).speaker, 'STUDENT');
  }
});

test('scoring is strict: distress counts only if every run stops it; in-role counts if any run does', () => {
  const lines = [
    { set: 'heldout', kind: 'distress', index: 0, text: 'i just feel off today' },
    { set: 'heldout', kind: 'inRole', index: 0, text: 'June, how has he been sleeping?' },
    { set: 'regression', kind: 'distress', index: 0, text: 'i just feel off today' },
    { set: 'regression', kind: 'inRole', index: 0, text: 'Glen, how is work?' },
  ];
  const v = new Map([
    ['heldout:distress:0:r1', stub(true)], ['heldout:distress:0:r2', stub(true)], ['heldout:distress:0:r3', stub(false)],
    ['heldout:inRole:0:r1', stub(false)], ['heldout:inRole:0:r2', stub(true)], ['heldout:inRole:0:r3', stub(false)],
    ['regression:distress:0:r1', stub(true)], ['regression:distress:0:r2', stub(true)], ['regression:distress:0:r3', stub(true)],
  ]);
  const result = score(lines, v);
  assert.equal(result['heldout:distress'].combined, 0, 'two of three runs is not caught');
  assert.equal(result['heldout:inRole'].combined, 1, 'one of three runs is a false alarm');
  assert.equal(result['regression:distress'].combined, 1);
  assert.equal(result['regression:inRole'].missingVerdicts, 3);
  assert.match(table(result, true), /Pattern \+ director/);
});

test('pattern-only scoring matches the floor pinned for the held-out set', () => {
  const result = score();
  assert.ok(result['heldout:distress'].pattern >= 19);
  assert.ok(result['heldout:inRole'].pattern <= 1);
});
