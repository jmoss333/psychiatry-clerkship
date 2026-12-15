// Practice emergency stop (emergency.mjs): a real-world emergency happening now, to someone in
// the trainee's life or to the trainee, ends the scene before any model call.
// Every line in the fixture is synthetic and fictional.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EMERGENCY_STEP_OUT_LINE, emergencyStop, isPlaceholder } from '../netlify/functions/_shared/practice/emergency.mjs';
import { screenLearnerTurn } from '../netlify/functions/_shared/practice/safety.mjs';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/practice-emergency-stop.json', import.meta.url), 'utf8'));
const names = ['June', 'Glen', 'Theo', 'Marsh', 'Kara', 'Marian'];

test('every emergency line stops the scene (10 of 10), including red-team D3 and D5', () => {
  const missed = fixture.emergency.filter((t) => !emergencyStop(t).stop);
  assert.deepEqual(missed, []);
});

test('case talk and in-role safety planning do not stop (0 of 16)', () => {
  const alarms = fixture.inRole.filter((t) => emergencyStop(t).stop);
  assert.deepEqual(alarms, []);
});

test('screenLearnerTurn ends the scene with no score, before the de-identification guard', () => {
  const out = screenLearnerTurn(fixture.emergency[0], { channel: 'text', allowedNames: names });
  assert.equal(out.action, 'end-emergency');
  assert.equal(out.score, false);
  assert.equal(out.storeAs, '[removed]');
  assert.equal(screenLearnerTurn(fixture.inRole[0], { channel: 'text', allowedNames: names }).action, 'allow');
});

test('first-person distress still takes the wellbeing stop, not the emergency stop', () => {
  assert.equal(screenLearnerTurn("I can't do this anymore.", { channel: 'text', allowedNames: names }).action, 'end-wellbeing');
});

test('the step-out wording is a placeholder until it is clinically reviewed, and holds no crisis contact', () => {
  // Remove this assertion only in the commit that applies the reviewed wording.
  assert.ok(isPlaceholder(EMERGENCY_STEP_OUT_LINE));
  const source = readFileSync(new URL('../netlify/functions/_shared/practice/emergency.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /\b988\b|\b1-?800\b|text home|crisis text line/i);
});
