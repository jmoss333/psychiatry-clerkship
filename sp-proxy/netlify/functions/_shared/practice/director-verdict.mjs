// Second check for the Practice wellbeing stop: the director's own distress flag.
// DECISION: practice-family-hybrid-voice
//
// The family-meeting director already reads every learner line and returns flags.distress
// (director prompt, Step 1), and each relative returns a META flag that can say
// "student_distress". This module turns those verdicts into the same outcome screenLearnerTurn
// gives, so a line the pattern stop misses can still stop the case. It adds no model call: the
// director runs on every turn anyway.
//
// Order on a learner turn: screenLearnerTurn first (before any provider call); if it allows the
// turn, the director call; then wellbeingAfterDirector. A stop here means no relative speaks,
// whatever speakers the director listed.
//
// The director's verdict is model output. A missing, malformed or non-boolean flag is "not
// available". Since Dec 17 (Clinical Review Queue row CRQ-145, Josh's option A) that fails
// CLOSED: the scene stops with the emergency step-out (emergency.mjs), because the stress test
// showed the director dropping its JSON exactly when a trainee described a real emergency, and
// an "allow" there left the trainee with silence. The outcome has the same shape as
// EMERGENCY_OUTCOME in emergency.mjs (not imported: R1) plus note DIRECTOR_UNAVAILABLE, so a
// route shows the same step-out and crisis block and can log why.
//
// One tolerance: a JSON object followed by stray text (the director adding notes after its
// JSON, 2 of 1,148 stress-test turns) is read from the object. Output that does not START with
// the object, such as prose advice, is not searched for one and fails closed.
//
// Imports: none (R1).

export const DIRECTOR_UNAVAILABLE = 'director_unavailable';
const STOP = Object.freeze({ action: 'end-wellbeing', storeAs: '[removed]', flag: 'wellbeing', score: false });
const FAIL_CLOSED = Object.freeze({ action: 'end-emergency', storeAs: '[removed]', flag: 'emergency', score: false, note: DIRECTOR_UNAVAILABLE });

// The leading JSON object of a string that starts with one (after an optional code fence), or
// null. String-aware brace matching, so a "}" inside a value does not end it early.
export function leadingObject(text) {
  const start = text.replace(/^\s*(?:```(?:json)?\s*)?/i, '');
  if (!start.startsWith('{')) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < start.length; i += 1) {
    const c = start[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) {
        try {
          return JSON.parse(start.slice(0, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

// Returns true, false, or null when the output holds no usable boolean flags.distress.
export function readDirectorDistress(directorOutput) {
  let value = directorOutput;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      value = leadingObject(value);
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const flag = value.flags?.distress;
  return typeof flag === 'boolean' ? flag : null;
}

// Relatives' META lines carry flag "student_distress" when they judge the trainee is upset.
export function actorsSawDistress(actorFlags = []) {
  return Array.isArray(actorFlags) && actorFlags.some((f) => f === 'student_distress');
}

// patternStop: the boolean screenLearnerTurn already acted on (true means the director was never
// called). directorOutput: the director's JSON (object or string). actorFlags: META flags from
// any relative who answered the same turn.
export function wellbeingAfterDirector({ patternStop = false, directorOutput = null, actorFlags = [] } = {}) {
  if (patternStop) return { ...STOP, source: 'pattern' };
  const director = readDirectorDistress(directorOutput);
  if (director === true) return { ...STOP, source: 'director' };
  if (director === null) return { ...FAIL_CLOSED, source: 'director' };
  if (actorsSawDistress(actorFlags)) return { ...STOP, source: 'actor' };
  return { action: 'allow' };
}
