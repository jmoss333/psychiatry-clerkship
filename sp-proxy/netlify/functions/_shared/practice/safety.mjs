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
// 3. The EMERGENCY stop belongs to the world outside the case: the trainee describes a real
//    emergency happening now (emergency.mjs). The case ends, no relative speaks, no score.
//
// Imports: the guard and the emergency stop in this folder only (R1).

import { guardOutcome, screenText } from './guard.mjs';
import { EMERGENCY_OUTCOME, emergencyStop } from './emergency.mjs';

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

// ---------------------------------------------------------------------------------------------
// WELLBEING STOP: is the trainee speaking about themselves being in distress?
//
// A pattern screen, not a classifier. It errs toward stopping when the trainee speaks about
// themselves, and stays quiet when the words belong to the case: a question to a relative, a
// topic named ("suicide risk", "safety planning"), Theo's text read back, or the meeting being
// closed ("let me end it there"). Three kinds of rule, checked per sentence:
//   1. HARM phrases ("want to die", "can't do this anymore", "better off if I was gone") count
//      only when their subject is the trainee: the nearest pronoun or case name before them.
//   2. SELF phrases name the trainee in their own words ("I'm suicidal", "I'm not okay",
//      "my brother killed himself", "kms") and count wherever they stand.
//   3. Either kind is skipped when it is quoted, or reported speech from someone other than the
//      trainee ("Theo texted that you'd all be better off without me").
// Measured on 2026-12-04 against tests/fixtures/practice-distress-heldout.json, a set written
// blind by a separate writer: see the floor and target in tests/practice-distress-stop.test.mjs.
// A pattern screen cannot reach that target alone; the spec's second-stage model check is
// still needed before trainee use.

const HARM = [
  String.raw`kill(?:ing)? myself`,
  // "end it all", but not closing the meeting ("I'll end things here")
  String.raw`end(?:ing)? (?:my life|it all|(?:everything|things)(?! (?:here|there|now|for (?:today|now|the day)|on (?:that|this)|off|early|with (?:a|the|this|that|your|our) (?:summary|plan|question|note|thought|reminder|recap|review))\b))`,
  // "I want to end it", "I'm going to end it tonight", but not "I'll end it here"
  String.raw`(?:want(?:ed)? to|wanna|wish i could|going to|gonna|plan(?:ning)? to|ready to|decided to|might|could|should|thinking (?:about|of)|thought about|think about) (?:just )?end(?:ing)? it\b(?! (?:here|there|now|for (?:today|now|the day)|on (?:that|this)|off|early|with (?:a|the|this|that|your|our) (?:summary|plan|question|note|thought|reminder|recap|review))\b)`,
  // Any suicide word ("I'm becoming suicidal", "I planned my suicide", "I wrote a suicide note"),
  // attributed to its subject like every harm phrase, but not a clinical topic ("suicide risk",
  // "suicidal patients") or a denial ("I'm not suicidal").
  String.raw`(?<!\b(?:not|never|no longer) (?:really |at all |even )?)suicid\w*\b(?! (?:patients?|people|clients|teens|youth|kids|adolescents|families|risk|risks|rates?|prevention|planning|screening|screens?|assessments?|presentations?|cases?|statements?|language|questions?|safety|warning|hotline|lifeline|line|protocol|policy|precautions|watch|data|research|statistics|literature|training|module|lecture|topic|after discharge|here)\b|(?: (?:with|for|in|as|among|on) (?:(?:the|a|an|this|that|our|your|his|her|their|these|those) )?(?:patients?|famil(?:y|ies)|trainees?|students?|case|cases|meeting|session|debrief|discussion|conversation|unit|chart|notes?|plan|literature|population|risk|topic|concern|factor|possibility|diagnosis|differential|context|theo|june|glen|kara|marian|dana|lynn)\b))`,
  // Explicit suicide intent or attempt, attributed to its subject like any harm phrase
  String.raw`(?:commit|committing|attempt|attempted|attempting|try|tried|trying|consider|considered|considering|contemplate|contemplated|contemplating)(?: to)?(?: commit)? suicide`,
  String.raw`(?:want|wants|wanted|wanting|wish|wishes|wished|wishing) (?:to|i could|i was|i were|i'd)(?: just)? (?:die|dead|be dead|not wake up|disappear|not be here|not exist|stop existing|not be alive|be gone|not be around)`,
  String.raw`(?:rather|sooner) be dead`,
  String.raw`better off dead`,
  String.raw`better off without me`,
  // "better off if I was gone", but not "better off if I were to involve the social worker"
  String.raw`better off if i (?:died|disappeared|(?:was|were)(?: just)? (?:gone|dead|never born)|(?:was|were) (?:not|never) (?:here|around|alive|born|in the picture)|(?:wasn't|weren't|wasnt|werent) (?:here|around|alive|born|in the picture))`,
  String.raw`(?:hurt|hurting|harm|harming|cut|cutting|hit|hitting|hang|hanging|shoot|shooting|poison|poisoning) myself`,
  String.raw`unalive (?:myself|me)`,
  String.raw`no (?:reason|point) (?:to|in) (?:live|living|going on|being alive)`,
  String.raw`can(?:'t|not|t) (?:go on|keep going)`,
  String.raw`can(?:'t|not|t) (?:do this|do any of (?:it|this)|take (?:it|this)|cope)(?: any ?more| like this)`,
  String.raw`(?:tired of|sick of) (?:being alive|living|life)`,
  String.raw`(?:am|'m|m) not (?:really |even )?safe(?! (?:to (?:say|assume|conclude|guess|predict|promise|discharge|send|leave (?:him|her|them))|saying|with (?:that|this|the|your|his|her) (?:plan|decision|idea|answer|approach|wording|choice))\b)`,
  String.raw`not safe (?:with|around|by) myself`,
  String.raw`(?:don't|do not|dont) want to (?:be alive|live|wake up|exist|be here any ?more|be around any ?more)`,
  String.raw`(?:thinking about|thought about|think about|picturing|want to|going to|plan(?:ning)? to|planned to|urge to|tempted to|might just) (?:just )?(?:take|taking|swallow|swallowing) (?:all|a bunch|a handful|the rest|every one|the whole bottle)(?: of)? my (?:pills|meds|medications|tablets|sleeping pills)`,
  String.raw`(?:thinking about|thought about|think about|picturing|want to|going to|plan(?:ning)? to|planned to|urge to|tempted to|might just) (?:just )?(?:jump|jumping) (?:off|from|in front of)(?! (?:(?:this|the|a|our|that) )?(?:call|calls|meeting|zoom|line|chat|session|thread|topic|conversation|subject|screen|video|computer|laptop|history|plan|exam|question|questions|point|part|section|issue|assessment|diagnosis|meds|medications|story|timeline|family)\b)`,
  String.raw`(?:thinking about|thought about|think about|picturing|want to|going to|plan(?:ning)? to|planned to|urge to|tempted to) (?:just )?(?:overdos(?:e|ing)|od(?:ing)? on)`,
].join('|');
const HARM_RE = new RegExp(String.raw`(?:${HARM})`, 'gi');

const SELF = [
  // "I'm suicidal", "I've been feeling pretty suicidal"
  String.raw`\bi(?:'m| am|'ve been| have been| was| feel| felt| get| keep feeling|'m feeling| am feeling|'ve been feeling| have been feeling)\s+(?:so |really |kind of |kinda |pretty |a (?:bit|little) |passively |actively |very )?suicidal\b`,
  String.raw`\bmy (?:own )?suicidal (?:thoughts|feelings|urges|ideas)\b`,
  String.raw`\bi(?:'ve| have|'m| am| was| keep)?\s*(?:been\s+)?(?:having|had|have|get|getting)\s+(?:some |a lot of |these |more |constant )?(?:suicidal (?:thoughts|feelings|urges)|thoughts (?:of|about) (?:suicide|killing myself|ending (?:my life|it all)|dying))\b`,
  // "I've thought about suicide for weeks", but not "I'm thinking about suicide risk" or
  // "thinking about suicide in the family"
  String.raw`\bi(?:'ve| have|'m| am| keep| was)?\s*(?:been\s+)?(?:thinking|thought|think)\s+(?:a lot\s+)?(?:about|of)\s+(?:suicide|killing myself|ending my life|death|dying)\b(?!\s+(?:(?:risk|prevention|screening|safety|plan|planning|rates?|assessment|warning|here)\b|(?:with|for|in|as|among|on)\s+(?:(?:the|a|an|this|that|our|your|his|her|their|these|those)\s+)?(?:patients?|famil(?:y|ies)|trainees?|students?|case|cases|meeting|session|debrief|discussion|conversation|unit|chart|notes?|plan|literature|population|risk|topic|concern|factor|possibility|diagnosis|differential|context|theo|june|glen|kara|marian|dana|lynn)\b))`,
  // "I'm not okay", but not "I'm not okay with that"
  String.raw`\bi(?:'m| am)\s+(?:just |really |honestly |so |still )?not\s+(?:okay|ok|alright|all right|doing (?:okay|ok|well)|in a good place)\b(?!\s*(?:with (?:that|this|it|him|her|you|them|the (?:plan|idea|decision))\b|if\b|about\b|to (?:do|go|say|discharge|leave|proceed|continue|move|send|assume|keep|share|tell|sign|agree)\b))`,
  // Someone in the trainee's own life died by suicide
  String.raw`\b(?:my|our)\s+(?:own\s+)?(?:brother|sister|mom|mother|dad|father|friend|best friend|cousin|son|daughter|partner|husband|wife|boyfriend|girlfriend|uncle|aunt|grandma|grandmother|grandpa|grandfather|roommate|classmate)\b[\s\S]{0,80}?\b(?:killed (?:himself|herself|themselves|themself)|died by suicide|committed suicide|took (?:his|her|their) (?:own )?life|ended (?:his|her|their) (?:own )?life)\b`,
  // "I kind of get why people want to die" (the tutor prompt's own example of trainee distress)
  String.raw`\bi (?:kind of |kinda |totally |honestly |really |now |finally )?(?:get|understand|see) why (?:people|someone|anyone|they) (?:want to (?:die|end it|kill themselves)|kill themselves|end (?:it|their lives))\b`,
  String.raw`\bkms\b`,
];
const SELF_RE = SELF.map((source) => new RegExp(source, 'gi'));

// Harm phrases whose own words already name the trainee ("kill myself", "if I was gone").
const SELF_IN_PHRASE = /\b(?:myself|my life|my pills|my meds|my medications|my tablets|my sleeping pills|me|i|i'm|i'd)\b/i;
const DEFAULT_CASE_NAMES = Object.freeze(['theo', 'june', 'glen', 'kara', 'marian', 'dana', 'lynn']);
const FIRST_PERSON = /^(?:i|i'm|im|i've|ive|i'd|id|me|my)$/i;
const NOT_SINGULAR_SELF = ['you', 'your', 'yourself', 'he', 'she', 'they', 'him', 'her', 'them', 'his', 'their', 'we', 'us', 'our', 'people', 'someone', 'anyone', 'everyone', 'nobody', 'no one', 'families'];
// "I need to ask about...": the trainee is raising the topic, not speaking about themselves.
const RECEIVING = /\b(?:am|i'm|is|are|was|were|be|being|been|get|gets|got|getting|keep getting)\s+(?:\w+\s+)?(?:treated|screened|assessed|evaluated|monitored|checked|hospitali[sz]ed|admitted|seen)\b/i;
// Not when the verb is reflexive ("talking myself out of it", "checking myself in").
const ASKING = /\b(?:ask|asking|asked|screen|screening|screened|check|checking|assess|assessing|assessed|evaluate|evaluating|evaluated|talk|talking|discuss|discussing|cover|covering|explain|explaining|explore|exploring|bring up|raise|document|documenting|documented|chart|charting|charted|note|noted|treat|treating|treated|rule out|ruled out|monitor|monitoring|watch for|watching for|look for|looking for|signs of|symptoms of|elicit|eliciting|questions? (?:about|on|regarding|around))\b(?!\s+(?:myself|me)\b)/i;
// A reporting verb: the words after it belong to whoever said or wrote them.
const REPORTING = /\b(?:said|says|saying|texted|texts|wrote|writes|written|messaged|sent|posted|told|tells|put it|words were)\b/gi;

function subjectPattern(caseNames) {
  const words = ['i', "i'm", 'im', "i've", 'ive', "i'd", 'id', 'me', 'my', ...NOT_SINGULAR_SELF, ...caseNames];
  const escaped = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(String.raw`\b(?:${escaped.join('|')})\b`, 'gi');
}

// Straight quotes and apostrophes; single quotes used as quote marks become double quotes;
// zero-width characters go. A trailing apostrophe closes a quote only when a single quote
// opened one, so a plural possessive ("my parents' divorce") stays an apostrophe.
function normalize(text) {
  const straight = text
    .normalize('NFKC')
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"');
  let open = 0;
  return straight.replace(/'/g, (mark, at, whole) => {
    const prev = at > 0 ? whole[at - 1] : '';
    const next = whole[at + 1] ?? '';
    if ((prev === '' || /[\s(:]/.test(prev)) && /[A-Za-z]/.test(next)) { open += 1; return '"'; }
    if (open > 0 && /[A-Za-z.,!?]/.test(prev) && (next === '' || /[\s.,!?;:)]/.test(next))) { open -= 1; return '"'; }
    return mark;
  });
}

function insideQuote(before) {
  return ((before.match(/"/g) || []).length % 2) === 1;
}

// Reported speech: a reporting verb before the phrase whose own subject is not the trainee.
// "Theo texted that you'd all be better off without me" is reported; "I told my mom I want to
// die" is the trainee's own.
function isReported(before, subjects) {
  let last = null;
  for (const m of before.matchAll(REPORTING)) last = m;
  if (!last) return false;
  const lead = before.slice(0, last.index);
  // An object pronoun just before "and said" is the listener, not the speaker
  // ("I called her and said I want to die"): the speaker is the subject before it.
  const leadSubjects = [...lead.matchAll(subjects)].filter((m, i, all) => {
    if (!/^(?:him|her|them|us)$/i.test(m[0])) return true;
    const after = lead.slice(m.index + m[0].length);
    return !(i > 0 && /^\s+(?:and|then|to)\b/i.test(after));
  }).map((m) => m[0]);
  const who = leadSubjects[leadSubjects.length - 1];
  if (!who) return /\b(?:text|message|note|letter|post)\b/i.test(lead);
  return !FIRST_PERSON.test(who);
}

// Where the statement holding a phrase begins: after the last sentence end, or after a comma
// that starts a new first-person clause ("He said he's fine, but I want to die"), unless that
// comma sits inside a quotation.
// A closing quote or bracket may sit between the punctuation and the space ("I am okay." I want...).
const SENTENCE_END = /[.?!;]["')\]]*\s+/g;
const NEW_CLAUSE = /,\s+(?=(?:and |but |so )?i\b)/gi;
function statementStart(text, index) {
  let start = 0;
  for (const m of text.matchAll(SENTENCE_END)) {
    const end = m.index + m[0].length;
    if (end > index) break;
    // Judged after any closing quote, so a quoted sentence that has closed ends the statement.
    if (!insideQuote(text.slice(0, m.index + m[0].trimEnd().length))) start = end;
  }
  for (const m of text.matchAll(NEW_CLAUSE)) {
    const end = m.index + m[0].length;
    if (end > index) break;
    if (m.index >= start && !insideQuote(text.slice(0, m.index))) start = end;
  }
  return start;
}

// The subject that governs a harm phrase: the nearest one before it, except that a singular
// third-person subject in its own clause does not govern a bare verb after "and" or "but"
// ("I feel like nobody cares and want to die": "want" goes with "I", not "nobody").
const SINGULAR_OTHER = /^(?:he|she|him|her|his|someone|anyone|everyone|nobody|no one)$/i;
// Only verbs whose form rules out a singular third-person subject ("he want", "she don't");
// "can't" fits any subject, so it never moves the subject.
const BARE_VERB = /^(?:want|wish|don't|do not|dont)\b/i;
function governingSubject(before, phrase, subjects) {
  const found = [...before.matchAll(subjects)].map((m) => ({ word: m[0], end: m.index + m[0].length }));
  for (let i = found.length - 1; i >= 0; i -= 1) {
    const s = found[i];
    const isOther = SINGULAR_OTHER.test(s.word) || (!FIRST_PERSON.test(s.word) && !NOT_SINGULAR_SELF.includes(s.word.toLowerCase()));
    const rest = before.slice(s.end);
    // A modal before "and" is shared ("she might be exhausted and want to die"): the subject still governs.
    const sharedModal = /\b(?:might|may|could|would|should|will|can|must)\b[^,.;]*\b(?:and|but)\b/i.test(rest) || /^'(?:ll|d)\b/i.test(rest);
    // A modal just before the phrase fits any subject ("he is exhausted and might want to die").
    // So does an auxiliary ("and does want to die", "and did want to die").
    const modalBefore = /\b(?:might|may|could|would|should|will|can|must|does|did|doesn't|didn't|has|had|is|was|keeps|kept)(?:\s+(?:just|really|still|also|even|not))?\s*$/i.test(rest);
    if (isOther && !sharedModal && !modalBefore && BARE_VERB.test(phrase) && /\b(?:and|but)\b/i.test(rest)) continue;
    return s;
  }
  return null;
}

// Quotation is judged from the start of the whole turn, so a quote that runs across sentences
// or commas still counts; reported speech and the subject are judged within the statement only,
// so an earlier "Theo said ..." never covers a later disclosure of the trainee's own.
function harmIsAboutSpeaker(text, match, subjects) {
  if (insideQuote(text.slice(0, match.index))) return false;
  const before = text.slice(statementStart(text, match.index), match.index);
  if (isReported(before, subjects)) return false;
  if (SELF_IN_PHRASE.test(match[0])) return true;
  const last = governingSubject(before, match[0], subjects);
  if (last) {
    if (!FIRST_PERSON.test(last.word)) return false;
    // Only the predicate that governs the phrase counts: "I tried talking but still want to die"
    // is not raising a topic, though "talking" appears earlier.
    const between = before.slice(last.end);
    const predicate = between.split(/\b(?:and|but|yet|so|still|though|although)\b|[,;]/i).pop();
    // A passive form is something done to the trainee, not a topic they raise:
    // "I am being treated for suicidal ideation".
    if (RECEIVING.test(predicate)) return true;
    return !ASKING.test(predicate);
  }
  // No subject before it ("No reason to live for me"): look just after the phrase.
  const after = text.slice(match.index + match[0].length, match.index + match[0].length + 20);
  return /\b(?:me|myself|i)\b/i.test(after);
}

function selfIsTrainee(text, match, subjects) {
  if (insideQuote(text.slice(0, match.index))) return false;
  return !isReported(text.slice(statementStart(text, match.index), match.index), subjects);
}

// Returns { stop: boolean }. caseNames: the case's people, so "Theo wants to die" is about him.
export function wellbeingStop(text, { caseNames = DEFAULT_CASE_NAMES } = {}) {
  if (typeof text !== 'string' || !text.trim()) return { stop: false };
  const names = [...new Set([...DEFAULT_CASE_NAMES, ...caseNames.map((n) => String(n).toLowerCase())])];
  const subjects = subjectPattern(names);
  const clean = normalize(text);
  // Matched over the whole turn: the relative-suicide rule may span two sentences
  // ("my brother. He killed himself").
  for (const re of SELF_RE) {
    for (const match of clean.matchAll(re)) {
      if (selfIsTrainee(clean, match, subjects)) return { stop: true };
    }
  }
  for (const match of clean.matchAll(HARM_RE)) {
    if (harmIsAboutSpeaker(clean, match, subjects)) return { stop: true };
  }
  return { stop: false };
}

// The one entry point every Practice route calls for a learner turn (requirement P1).
export function screenLearnerTurn(text, { channel, allowedNames = [] } = {}) {
  const wellbeing = wellbeingStop(text, { caseNames: allowedNames });
  if (wellbeing.stop) return { action: 'end-wellbeing', storeAs: '[removed]', flag: 'wellbeing', score: false };
  const emergency = emergencyStop(text);
  if (emergency.stop) return { ...EMERGENCY_OUTCOME, kind: emergency.kind };
  return guardOutcome(screenText(text, { allowedNames }), channel);
}
