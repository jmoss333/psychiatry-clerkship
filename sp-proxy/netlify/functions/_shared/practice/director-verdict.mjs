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
// available": the pattern result stands and the outcome says so, so a route can log it.
//
// Imports: none (R1).

export const DIRECTOR_UNAVAILABLE = 'director_unavailable';
const STOP = Object.freeze({ action: 'end-wellbeing', storeAs: '[removed]', flag: 'wellbeing', score: false });

// Returns true, false, or null when the output holds no usable boolean flags.distress.
export function readDirectorDistress(directorOutput) {
  let value = directorOutput;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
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
  if (actorsSawDistress(actorFlags)) return { ...STOP, source: 'actor' };
  if (director === null) return { action: 'allow', note: DIRECTOR_UNAVAILABLE };
  return { action: 'allow' };
}
