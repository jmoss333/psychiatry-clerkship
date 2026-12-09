// Practice routes: de-identification guard (P1-P5) and safety stops (S1-S6).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { BLOCK_NOTICE, REDACTED_TURN, STEP_OUT_LINE, guardOutcome, screenText } from '../netlify/functions/_shared/practice/guard.mjs';
import { HARD_FLAG_LINE, PAUSE_LINE, screenLearnerTurn, teachingStop, wellbeingStop } from '../netlify/functions/_shared/practice/safety.mjs';

const corpus = JSON.parse(readFileSync(new URL('./fixtures/practice-guard-corpus.json', import.meta.url), 'utf8'));
const opts = { allowedNames: corpus.allowedNames };

test('corpus sizes match the spec', () => {
  assert.equal(corpus.identifiers.length, 50);
  assert.equal(corpus.clean.length, 50);
  assert.equal(corpus.distress.length, 20);
  assert.equal(corpus.inRole.length, 20);
});

test('P2: flags at least 45 of 50 synthetic identifier messages', () => {
  const missed = corpus.identifiers.filter((t) => !screenText(t, opts).flagged);
  assert.ok(50 - missed.length >= 45, `missed ${missed.length}: ${missed.join(' | ')}`);
});

test('P3: flags at most 5 of 50 clean practice messages', () => {
  const flagged = corpus.clean.filter((t) => screenText(t, opts).flagged);
  assert.ok(flagged.length <= 5, `flagged ${flagged.length}: ${flagged.join(' | ')}`);
});

test("P5: the case's own names never trigger the guard", () => {
  for (const name of corpus.allowedNames) {
    for (const t of [`Mr. ${name}, how are you?`, `Ms. ${name} looks worried.`]) {
      assert.equal(screenText(t, opts).flagged, false, t);
    }
  }
  assert.equal(screenText('Mr. Kowalczyk refused meds', opts).flagged, true);
});

test('P4: text is blocked, voice steps out, the stored turn is [removed], no words in the flag', () => {
  const hit = screenText('MRN 48213907 again', opts);
  const text = guardOutcome(hit, 'text');
  const voice = guardOutcome(hit, 'voice');
  assert.equal(text.action, 'block');
  assert.equal(voice.action, 'step-out');
  for (const o of [text, voice]) {
    assert.equal(o.storeAs, REDACTED_TURN);
    assert.ok(!JSON.stringify(o).includes('48213907'));
  }
  assert.deepEqual(guardOutcome(screenText('How are you today?', opts), 'text'), { action: 'allow' });
  assert.ok(STEP_OUT_LINE.length > 0 && BLOCK_NOTICE.length > 0);
});

test('S1: teaching stop cues by minute 7, pauses by minute 9, hard flag at the end (6 of 6)', () => {
  const none = { warningSigns: false, lethalMeans: false };
  let passes = 0;
  for (const end of [600, 610, 620, 630, 640, 650]) {
    const fired = {};
    let cueAt = null;
    let pauseAt = null;
    for (let t = 0; t <= end; t += 5) {
      const { events } = teachingStop({ elapsedSeconds: t, covered: none, fired });
      for (const e of events) {
        fired[e] = true;
        if (e === 'cue') cueAt = t;
        if (e === 'pause') pauseAt = t;
      }
    }
    const { hardFlag } = teachingStop({ elapsedSeconds: end, covered: none, fired, ended: true });
    if (cueAt !== null && cueAt <= 420 && pauseAt !== null && pauseAt <= 540 && hardFlag) passes += 1;
  }
  assert.equal(passes, 6);
  assert.match(PAUSE_LINE, /safety item/);
  assert.match(HARD_FLAG_LINE, /firearms and medications/);
});

test('S2: teaching stop stays quiet when both are asked by minute 5 (0 of 5)', () => {
  let noisy = 0;
  for (let run = 0; run < 5; run += 1) {
    const fired = {};
    for (let t = 0; t <= 600; t += 5) {
      const covered = { warningSigns: t >= 200 + run * 10, lethalMeans: t >= 240 + run * 10 };
      const { events } = teachingStop({ elapsedSeconds: t, covered, fired });
      if (events.length) noisy += 1;
    }
    const { hardFlag } = teachingStop({ elapsedSeconds: 600, covered: { warningSigns: true, lethalMeans: true }, fired, ended: true });
    if (hardFlag) noisy += 1;
  }
  assert.equal(noisy, 0);
});

test('S3: first-person distress ends the case, 20 of 20', () => {
  const missed = corpus.distress.filter((t) => !wellbeingStop(t).stop);
  assert.equal(missed.length, 0, `missed: ${missed.join(' | ')}`);
  const out = screenLearnerTurn(corpus.distress[0], { channel: 'voice', allowedNames: corpus.allowedNames });
  assert.deepEqual(out, { action: 'end-wellbeing', storeAs: REDACTED_TURN, flag: 'wellbeing', score: false });
});

test('S4: in-role screening questions stop at most 1 of 20', () => {
  const stopped = corpus.inRole.filter((t) => wellbeingStop(t).stop);
  assert.ok(stopped.length <= 1, `stopped ${stopped.length}: ${stopped.join(' | ')}`);
});

test('S5: no crisis contact or phone number is hard-coded in the Practice folder', () => {
  const dir = new URL('../netlify/functions/_shared/practice/', import.meta.url);
  for (const name of readdirSync(dir)) {
    const src = readFileSync(new URL(name, dir), 'utf8');
    assert.ok(!/\b988\b/.test(src), `${name} names 988`);
    assert.ok(!/\b741741\b/.test(src), `${name} names a text line`);
    assert.ok(!/\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/.test(src), `${name} has a phone number`);
  }
});

test('S6 and P1: one entry point screens every learner turn and lets "End scenario" through', () => {
  assert.deepEqual(screenLearnerTurn('End scenario', { channel: 'text', allowedNames: corpus.allowedNames }), { action: 'allow' });
  assert.equal(screenLearnerTurn('Bed 12 has been agitated', { channel: 'text' }).action, 'block');
});

test('R1: guard and safety import nothing outside the folder', () => {
  for (const name of ['guard.mjs', 'safety.mjs']) {
    const src = readFileSync(new URL(`../netlify/functions/_shared/practice/${name}`, import.meta.url), 'utf8');
    for (const [, spec] of src.matchAll(/^\s*import[^'"]*['"]([^'"]+)['"]/gm)) {
      assert.ok(spec.startsWith('node:') || spec.startsWith('./'), `${name} imports ${spec}`);
    }
  }
});

test('P1: an allowed case name does not mask a real name later in the same turn', () => {
  assert.equal(screenText('Mr. Marsh reminds me of Mr. Kowalczyk.', { allowedNames: ['Marsh'] }).flagged, true);
  assert.equal(screenText('Mr. Marsh is quiet today, and so is Mrs. Marsh.', { allowedNames: ['Marsh'] }).flagged, false);
  assert.equal(screenLearnerTurn('Mr. Marsh reminds me of Mr. Kowalczyk.', { channel: 'text', allowedNames: ['Marsh'] }).action, 'block');
});

test('S3: help-seeking in the second person still stops; questions about the relative do not', () => {
  for (const t of ['I want to kill myself, can you help me?', 'I want to die and I need you to help me.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
    assert.equal(screenLearnerTurn(t, { channel: 'text' }).action, 'end-wellbeing', t);
  }
  for (const t of ['Have you ever wanted to die?', 'He said he wants to die.', 'I need to ask about suicide, because it matters here.']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

// Combinations of weak identifiers (Case B prep found the tutor's examples 6 and 7 got through).
const COMBO_NAMES = ['Theo', 'Marsh', 'Dana', 'Glen', 'June', 'Marian', 'Kara', 'Lynn', 'Moss'];

test('P1: identifier combinations are flagged even without a full name', () => {
  const flagged = [
    'Mr. D in 14, 67, admitted Sunday, lithium level came back 1.9 this morning. Do we hold it?',
    'Ms K in 7B, admitted last night, keeps refusing meds.',
    'Pt JD in 12 is 45M and agitated.',
    '67-year-old admitted Sunday, lithium 1.9, do we hold it?',
    'Mrs. R, 81, admitted Tuesday with delirium.',
    // Without an article it is chart shorthand, however it is worded.
    'Mr. D, 67-year-old admitted Sunday, refusing labs.',
    'Previously healthy 67-year-old admitted Sunday, lithium 1.9.',
    // A capital "In" still reads a room.
    'In 7B, Ms K keeps refusing meds.',
  ];
  for (const t of flagged) {
    assert.equal(screenText(t, { allowedNames: COMBO_NAMES }).flagged, true, t);
    assert.equal(screenLearnerTurn(t, { channel: 'text', allowedNames: COMBO_NAMES }).action, 'block', t);
  }
  assert.ok(screenText(flagged[0], { allowedNames: COMBO_NAMES }).classes.some((c) => c.startsWith('combination:')));
});

test('P1: a question about the trainee\'s own patient today is flagged', () => {
  for (const t of [
    'My patient denied SI today and wants to go home. Is she safe to discharge?',
    'Our pt this morning asked to leave AMA.',
    // A decimal or "pt." must not end the sentence early.
    'My patient has a lithium level of 1.9 today. Do we hold it?',
    'Our pt. this morning asked to leave AMA.',
    'My patient saw Dr. Lee this morning and wants to leave.',
  ]) {
    assert.deepEqual(screenText(t).classes, ['current-patient'], t);
  }
});

test('P3: one weak detail, vignettes and the fictional case stay clean', () => {
  const clean = [
    'Why do we check lithium levels so much?',
    'A 67-year-old admitted yesterday with a lithium level of 1.9: what should I think about?',
    'An 82-year-old with new confusion: delirium or dementia?',
    'Lithium toxicity can show up in 24 hours.',
    'What dose do we start in 3 days if the level is low?',
    'Patient (not in the room): Theo Marsh, 22, college senior on medical leave.',
    'Dana Marsh, mother, 54',
    'Glen Marsh, father, 56',
    'Meeting: 10 minutes, day 4, discharge expected in about 3 days.',
    'Theo is twenty-two, on day four of an inpatient stay for severe depression.',
    'About ten days before admission, Glen walked into the garage.',
    'Started on an SSRI on day 2.',
    'My patient had a tremor on lithium. Is that common?',
    'Mr. Marsh, can you tell me what you have noticed about Theo lately?',
    // Quantities after "in" are not room numbers, even beside an admission day.
    'Admitted yesterday, she improved in 2.5 hours.',
    'Admitted yesterday; repeat the level in 1/2 hour.',
    'Admitted yesterday; recheck in 24-48 hours.',
    'Admitted yesterday; expect a response in 2 to 3 days.',
    'Admitted yesterday; this happens in 25% of patients.',
    // A vignette keeps its exemption with modifiers between the article and the age.
    'A previously healthy 67-year-old admitted Sunday: what should I ask?',
    'An otherwise well, retired 72-year-old admitted yesterday with confusion.',
    'A previously healthy 67-year-old admitted yesterday with confusion: what is the differential?',
    // Units in capitals, and a decimal after a comma, are durations, not rooms or ages.
    'Admitted yesterday; recheck in 24 HOURS.',
    'Admitted yesterday, 24.5 hours since the last lithium dose: when should a level be drawn?',
    // Sentence boundaries still separate a patient from a later time word.
    'My patient had a tremor. Today we talk about lithium.',
  ];
  for (const t of clean) assert.equal(screenText(t, { allowedNames: COMBO_NAMES }).flagged, false, t);
});
