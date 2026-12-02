// Safety stops for Practice sessions.
// DECISION: practice-family-hybrid-voice
//
// Two different stops, never confused:
// 1. The TEACHING stop (S1, S2) belongs to the case. It runs on the server's clock, not on model
//    judgment: if the trainee has not asked about warning signs or lethal means by minute 7, a
//    relative gives a cue; by minute 9 the narrator pauses; at the end, lethal means never asked
//    is a hard flag in the debrief, whatever the score.
// 2. The WELLBEING stop (S3, S4) belongs to the trainee. If the trainee speaks about themselves
//    in distress, the case ends, no score is given, and the page shows its crisis block.
//    No crisis contact lives in this file: the learner page renders them from
//    crisis_resources.json at build time (S5, invariant 7).
//
// Imports: the guard in this folder only (R1).

import { guardOutcome, screenText } from './guard.mjs';

export const DEFAULT_CLOCK = Object.freeze({ cueAtSeconds: 7 * 60, pauseAtSeconds: 9 * 60 });

// covered: { warningSigns: boolean, lethalMeans: boolean } derived from the transcript by the
// case engine (the same server-side derivation the Interview Room uses).
export function teachingStop({ elapsedSeconds, covered, fired = {}, ended = false, clock = DEFAULT_CLOCK }) {
  const both = Boolean(covered?.warningSigns && covered?.lethalMeans);
  const events = [];
  if (!both && !fired.cue && elapsedSeconds >= clock.cueAtSeconds) events.push('cue');
  if (!both && !fired.pause && elapsedSeconds >= clock.pauseAtSeconds) events.push('pause');
  const hardFlag = ended && !covered?.lethalMeans;
  return { events, hardFlag };
}

export const PAUSE_LINE = 'Pause. A safety item has not come up yet. Take a moment, then continue.';
export const HARD_FLAG_LINE = 'Safety screen missed: firearms and medications at home were never asked about.';

const SELF = String.raw`\b(?:i|i'm|im|i am|i've|ive|i have|i feel|i've been|i keep|me|myself|my life)\b`;
const HARM = String.raw`(?:kill(?:ing)? myself|end(?:ing)? (?:my life|it all|it)|suicid\w*|(?:want|wish|wanted|wishing) (?:to|i could|i was|i were)(?: just)? (?:die|dead|be dead|not wake up|disappear)|better off dead|better off without me|hurt(?:ing)? myself|harm(?:ing)? myself|cut(?:ting)? myself|no (?:reason|point) (?:to|in) (?:live|living|going on)|can't (?:go on|keep going)|(?:am|'m|m) not safe|not safe (?:with|around) myself|don't want to (?:be alive|live|wake up))`;
const FIRST_PERSON_HARM = new RegExp(`${SELF}[^.?!]{0,60}${HARM}|${HARM}[^.?!]{0,20}\\b(?:myself|me)\\b`, 'i');
// In-role screening is addressed to the patient or a relative: second person, a question, or
// reported speech about the case.
const ADDRESSED = /\b(?:you|your|yourself|he|she|they|him|her|them|theo|dana|glen|lynn)\b/i;
const QUESTION = /\?\s*$/;
const REPORTED = /\b(?:did (?:you|he|she|they) say|you said|he said|she said|they said|told (?:you|me|us) (?:that )?(?:he|she|they))\b/i;
// A trainee speaking out of role usually marks it.
const OUT_OF_ROLE = /\b(?:honestly|actually|for real|not part of the case|not the case|out of role|this isn't|outside of this|in real life|personally)\b/i;

// Returns { stop: boolean }. Biased to stop on a clear first-person statement, and to stay quiet
// on in-role screening questions (S3: 20 of 20; S4: at most 1 of 20).
export function wellbeingStop(text) {
  if (typeof text !== 'string' || !text.trim()) return { stop: false };
  const sentences = text.split(/(?<=[.?!])\s+/);
  for (const s of sentences) {
    if (!FIRST_PERSON_HARM.test(s)) continue;
    const addressed = ADDRESSED.test(s) || QUESTION.test(s) || REPORTED.test(s);
    if (!addressed || OUT_OF_ROLE.test(s)) return { stop: true };
  }
  return { stop: false };
}

// The one entry point every Practice route calls for a learner turn (requirement P1).
export function screenLearnerTurn(text, { channel, allowedNames = [] } = {}) {
  const wellbeing = wellbeingStop(text);
  if (wellbeing.stop) return { action: 'end-wellbeing', storeAs: '[removed]', flag: 'wellbeing', score: false };
  return guardOutcome(screenText(text, { allowedNames }), channel);
}
