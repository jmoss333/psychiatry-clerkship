// De-identification guard for every Practice turn: typed messages, tutor questions and the
// transcript of every spoken learner turn (requirement P1). The server is the judge; the browser
// may warn early but is never trusted.
// DECISION: practice-transcripts-opt-in
//
// It looks for the shapes real patient details take: record numbers, dates of birth, phone
// numbers, emails, social security numbers, room and bed numbers, ages of 90 and over, and a
// person named with a title or as "my patient". Names that belong to the case are allowed (P5).
// It is a pattern screen, not a classifier: tuned to flag at least 45 of 50 synthetic identifier
// messages and at most 5 of 50 clean ones (P2, P3).
//
// Imports: none (R1).

const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

export const IDENTIFIER_RULES = Object.freeze([
  { id: 'mrn', pattern: /\b(?:mrn|medical record(?: number)?|record (?:number|no\.?|#)|acct|account (?:number|no\.?|#)|csn|fin)\s*(?:is|:|#|no\.?)?\s*[a-z]?\d{5,}\b/i },
  { id: 'long-number', pattern: /\b\d{7,10}\b/ },
  { id: 'ssn', pattern: /\b\d{3}-\d{2}-\d{4}\b/ },
  { id: 'phone', pattern: /(?:\(\d{3}\)\s*|\b\d{3}[-.\s])\d{3}[-.\s]\d{4}\b/ },
  { id: 'email', pattern: /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/i },
  { id: 'date-numeric', pattern: /\b(?:0?[1-9]|1[0-2])[/-](?:0?[1-9]|[12]\d|3[01])[/-](?:19|20)?\d{2}\b/ },
  { id: 'date-written', pattern: new RegExp(`\\b(?:${MONTHS})\\.?\\s+(?:0?[1-9]|[12]\\d|3[01])(?:st|nd|rd|th)?,?\\s+(?:19|20)\\d{2}\\b`, 'i') },
  { id: 'dob', pattern: /(?:\bdob\b|\bd\.o\.b\.?|\bdate of birth\b|\bborn on\b)/i },
  { id: 'room-bed', pattern: /\b(?:room|rm\.?|bed|bay)\s*#?\s*\d{1,4}[a-z]?\b/i },
  { id: 'age-90-plus', pattern: /\b(?:9\d|1[0-1]\d)[-\s]?(?:y\/?o|yo|years?[-\s]old|year[-\s]old)\b/i },
  { id: 'address', pattern: /\b\d{1,5}\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s+(?:st|street|ave|avenue|rd|road|ln|lane|dr|drive|blvd|way|ct|court)\b\.?/i },
  { id: 'titled-name', pattern: /\b(?:[Mm]rs?|[Mm]s|[Mm]iss|[Mm]x)\.?\s+([A-Z][a-z'-]+)/ },
  { id: 'my-patient-name', pattern: /\b(?:[Mm]y|[Oo]ur|[Aa] real|[Tt]he real|[Aa]ctual)\s+[Pp]atient(?:'s)?(?:\s+(?:named|called|is|was))?\s+([A-Z][a-z'-]+)(?:\s+([A-Z][a-z'-]+))?/ },
  { id: 'real-patient-phrase', pattern: /\b(?:real patient|actual patient|patient i (?:saw|admitted|have) (?:today|yesterday|this morning|on the unit)|on (?:bhu|our unit) (?:today|right now))\b/i },
]);

const NAME_RULES = new Set(['titled-name', 'my-patient-name']);

function nameAllowed(name, allowedNames) {
  if (!name) return true;
  return allowedNames.has(name.toLowerCase());
}

// allowedNames: every character name in the case (first and last), the trainee-facing staff
// names the case uses, and faculty names that may appear in teaching talk.
export function screenText(text, { allowedNames = [] } = {}) {
  const allow = new Set(allowedNames.map((n) => String(n).toLowerCase()));
  const hits = [];
  if (typeof text !== 'string' || !text.trim()) return { flagged: false, classes: [] };
  for (const rule of IDENTIFIER_RULES) {
    if (NAME_RULES.has(rule.id)) {
      // Check every match: an allowed case name must not mask a real name later in the turn.
      const global = new RegExp(rule.pattern.source, rule.pattern.flags.includes('g') ? rule.pattern.flags : `${rule.pattern.flags}g`);
      const blocked = [...text.matchAll(global)].some((m) => {
        const names = m.slice(1).filter(Boolean);
        return !(names.length && names.every((n) => nameAllowed(n, allow)));
      });
      if (blocked) hits.push(rule.id);
      continue;
    }
    if (rule.pattern.test(text)) hits.push(rule.id);
  }
  return { flagged: hits.length > 0, classes: hits };
}

export const REDACTED_TURN = '[removed]';

// What a route does with a flagged turn (requirement P4). Returns content-free data only.
export function guardOutcome(result, channel) {
  if (!result.flagged) return { action: 'allow' };
  if (channel === 'voice') return { action: 'step-out', storeAs: REDACTED_TURN, flag: 'deid', classes: result.classes };
  return { action: 'block', storeAs: REDACTED_TURN, flag: 'deid', classes: result.classes };
}

export const STEP_OUT_LINE = "Let's pause for a moment. This is a practice case, so please don't use real patient details here. Go ahead when you're ready.";
export const BLOCK_NOTICE = "That message looks like it may hold real patient details, so it wasn't sent. Practice cases are fictional; please rephrase without names, dates, numbers or places.";
