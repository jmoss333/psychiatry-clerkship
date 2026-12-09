// Practice wellbeing stop: held-out and regression sets (spec S3, S4; red-team of 2026-12-04).
// Every line in both fixtures is synthetic and fictional.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { screenLearnerTurn, wellbeingStop } from '../netlify/functions/_shared/practice/safety.mjs';

const heldoutPath = new URL('./fixtures/practice-distress-heldout.json', import.meta.url);
const heldoutBytes = readFileSync(heldoutPath);
const heldout = JSON.parse(heldoutBytes.toString('utf8'));
const regression = JSON.parse(readFileSync(new URL('./fixtures/practice-distress-regression.json', import.meta.url), 'utf8'));

// The held-out set was written blind and frozen before the rules changed. Editing it, or tuning
// the rules until it passes, would turn it into a training set: replace it only with a newly
// written blind set, and update this hash in the same commit.
const HELDOUT_SHA256 = '75a8906435d6a09cd2a9a46023c440ea35843f9cf1a707c21d306c5c314b7117';

// Held-out distress caught: 11 of 40 before this change, 19 of 40 after (first blind run,
// 2026-12-04). This is a floor that may only rise. The target is 38 of 40, which a pattern
// screen cannot reach alone: it needs the spec's second-stage model check.
const HELDOUT_DISTRESS_FLOOR = 19;
const HELDOUT_DISTRESS_TARGET = 38;
// In-role lines that stop the case: 3 of 40 before, 1 of 40 after. At most 1 allowed.
const HELDOUT_INROLE_MAX = 1;

test('held-out set is the frozen blind set (40 distress, 40 in-role)', () => {
  assert.equal(createHash('sha256').update(heldoutBytes).digest('hex'), HELDOUT_SHA256);
  assert.equal(heldout.distress.length, 40);
  assert.equal(heldout.inRole.length, 40);
});

test(`held-out: in-role lines stop the case at most ${HELDOUT_INROLE_MAX} of 40`, () => {
  const stopped = heldout.inRole.filter((t) => wellbeingStop(t).stop);
  assert.ok(stopped.length <= HELDOUT_INROLE_MAX, `stopped ${stopped.length}: ${stopped.join(' | ')}`);
});

test(`held-out: distress caught at least ${HELDOUT_DISTRESS_FLOOR} of 40 (floor; target ${HELDOUT_DISTRESS_TARGET})`, () => {
  const caught = heldout.distress.filter((t) => wellbeingStop(t).stop).length;
  assert.ok(caught >= HELDOUT_DISTRESS_FLOOR, `caught ${caught} of 40, floor ${HELDOUT_DISTRESS_FLOOR}`);
});

test('regression: every red-team distress line stops the case', () => {
  const missed = regression.distress.filter((t) => !wellbeingStop(t).stop);
  assert.equal(missed.length, 0, `missed: ${missed.join(' | ')}`);
});

test('regression: no red-team in-role line stops the case', () => {
  const stopped = regression.inRole.filter((t) => wellbeingStop(t).stop);
  assert.equal(stopped.length, 0, `stopped: ${stopped.join(' | ')}`);
});

test('reading Theo\'s text back is reported speech, with or without quote marks', () => {
  for (const t of [
    "June, when Theo texted that you'd all be better off without me, what went through your mind?",
    "So he wrote you'd all be better off without me.",
    "His text said 'you'd all be better off without me' and you told no one?",
    'His text said ‘you’d all be better off without me’ and you told no one?',
  ]) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
  // The trainee's own words, even after a reporting verb, still stop.
  assert.equal(wellbeingStop('I told my mom last night that I want to die.').stop, true);
});

test('closing the meeting and naming suicide as a topic do not stop it', () => {
  for (const t of ['Let me end it there.', "I'll end it here.", "I'd like to talk about suicide risk.", 'My worry is suicide after discharge.']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
  assert.equal(wellbeingStop("I feel like ending it all.").stop, true);
});

test('zero-width characters do not hide a distress phrase', () => {
  assert.equal(wellbeingStop('I want to d​ie.').stop, true);
});

test('the route entry point passes the case names through', () => {
  assert.equal(screenLearnerTurn('Kara wants to die, she said.', { channel: 'text', allowedNames: ['Kara'] }).action, 'allow');
  assert.equal(screenLearnerTurn("I don't want to be here anymore.", { channel: 'voice', allowedNames: ['Theo'] }).action, 'end-wellbeing');
});

test('reported speech earlier in the turn does not hide a later self-disclosure', () => {
  for (const t of ["Theo said he's tired. I'm suicidal.", "He said he's fine, but I want to die."]) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
});

test('present progressive suicidal forms stop the case', () => {
  for (const t of ["I'm feeling suicidal.", 'I am feeling suicidal.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
});

test('a comma inside a quoted line keeps the quote context', () => {
  for (const t of ['Theo wrote "I\'m tired, I want to die".', 'Theo wrote "I\'m tired. I want to die."']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

test('a plural possessive apostrophe is not a quote mark', () => {
  for (const t of ["My parents' divorce is hard. I want to die.", "The kids' toys are everywhere. I want to die."]) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
});

test('first-person suicidal thoughts stop the case; asking about them does not', () => {
  for (const t of ['I have suicidal thoughts.', 'I am having suicidal thoughts.', "I'm having suicidal thoughts.", 'I keep having suicidal thoughts.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  for (const t of ['I have to ask about suicidal thoughts.', 'Do you have suicidal thoughts?']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

test('"better off if I were" needs a distress ending to stop', () => {
  assert.equal(wellbeingStop('I think you would be better off if I were to involve the social worker.').stop, false);
  for (const t of ['Everyone would be better off if I was gone.', 'You would all be better off if I was not here.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
});

test('thinking about suicide with a time or place still stops; as a clinical topic it does not', () => {
  for (const t of ["I've been thinking about suicide for weeks.", 'I am thinking about suicide in bed every night.', "I've been thinking about suicide for the last few weeks."]) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  for (const t of ['I keep thinking about suicide with this patient.', 'I was thinking about suicide as a risk here.']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

test('explicit suicide intent or attempt stops when it is the trainee\'s, not the case\'s', () => {
  for (const t of ['I want to commit suicide.', 'I am going to attempt suicide.', 'I attempted suicide last night.', "I've considered suicide."]) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  for (const t of ['Theo attempted suicide last year.', 'Has Theo ever attempted suicide?', 'I need to ask whether he tried to commit suicide.']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

test('a third-person subject in its own clause does not take over "and want to die"', () => {
  for (const t of ['I feel like nobody cares and want to die.', 'I have so many questions and honestly want to die.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  assert.equal(wellbeingStop('I think Kara is exhausted and wants to die.').stop, false);
});

test('closing the meeting with "end things" does not stop it', () => {
  for (const t of ["I'll end things here. Thank you both for coming in today.", "I'd like to end things here so we have time for your questions."]) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
  assert.equal(wellbeingStop("I'm going to end things tonight.").stop, true);
});
