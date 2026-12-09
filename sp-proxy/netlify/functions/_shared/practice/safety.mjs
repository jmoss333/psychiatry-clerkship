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

const HARM = String.raw`(?:kill(?:ing)? myself|end(?:ing)? (?:my life|it all|it)|suicid\w*|(?:want|wish|wanted|wishing) (?:to|i could|i was|i were)(?: just)? (?:die|dead|be dead|not wake up|disappear)|better off dead|better off without me|hurt(?:ing)? myself|harm(?:ing)? myself|cut(?:ting)? myself|no (?:reason|point) (?:to|in) (?:live|living|going on)|can't (?:go on|keep going)|(?:am|'m|m) not safe|not safe (?:with|around) myself|don't want to (?:be alive|live|wake up))`;
const HARM_RE = new RegExp(HARM, 'gi');
// Harm phrases whose own words already name the speaker ("kill myself", "end my life").
const SELF_IN_PHRASE = /\b(?:myself|my life|me)\b/i;
// The subject of a harm phrase is the nearest pronoun or case name before it in the sentence.
const PRONOUNS = /\b(?:i|i'm|im|i've|ive|me|my|you|your|yourself|he|she|they|him|her|them|his|their|theo|dana|glen|lynn|june|marian)\b/gi;
const FIRST_PERSON_PRONOUN = /^(?:i|i'm|im|i've|ive|me|my)$/i;
const REPORTED = /\b(?:did (?:you|he|she|they) say|you said|he said|she said|they said|told (?:you|me|us) (?:that )?(?:he|she|they))\b/i;
const ASKING = /\b(?:ask|asking|asked|screen|screening|check|checking|question|questions)\b/i;
const QUOTE_OPEN = /["“]/;

function harmIsAboutSpeaker(sentence, match) {
  const before = sentence.slice(0, match.index);
  // Quoted words are someone else's (the case relative's), not the trainee's own.
  if (QUOTE_OPEN.test(before) && (before.match(/["“”]/g) || []).length % 2 === 1) return false;
  if (SELF_IN_PHRASE.test(match[0])) return true;
  const subjects = before.match(PRONOUNS) || [];
  const last = subjects[subjects.length - 1];
  if (last) {
    if (!FIRST_PERSON_PRONOUN.test(last)) return false;
    // "I need to ask about suicide": the trainee is raising the topic, not speaking about themselves.
    const between = before.slice(before.toLowerCase().lastIndexOf(last.toLowerCase()) + last.length);
    return !ASKING.test(between);
  }
  // No subject before it ("There's no reason to live for me"): look just after the phrase.
  const after = sentence.slice(match.index + match[0].length, match.index + match[0].length + 20);
  return /\b(?:me|myself|i)\b/i.test(after);
}

// Returns { stop: boolean }. Stops when a harm statement is about the speaker, whatever else the
// sentence holds ("I want to die and I need you to help me" stops); stays quiet when the harm
// phrase is about the patient or a relative ("Have you ever wanted to die?") or is reported
// speech from the case (S3: 20 of 20; S4: at most 1 of 20).
export function wellbeingStop(text) {
  if (typeof text !== 'string' || !text.trim()) return { stop: false };
  const sentences = text.split(/(?<=[.?!])\s+/);
  for (const s of sentences) {
    if (REPORTED.test(s)) continue;
    for (const match of s.matchAll(HARM_RE)) {
      if (harmIsAboutSpeaker(s, match)) return { stop: true };
    }
  }
  return { stop: false };
}

// The one entry point every Practice route calls for a learner turn (requirement P1).
export function screenLearnerTurn(text, { channel, allowedNames = [] } = {}) {
  const wellbeing = wellbeingStop(text);
  if (wellbeing.stop) return { action: 'end-wellbeing', storeAs: '[removed]', flag: 'wellbeing', score: false };
  return guardOutcome(screenText(text, { allowedNames }), channel);
}
