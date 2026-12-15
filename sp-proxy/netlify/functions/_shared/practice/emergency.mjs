// Emergency step-out for Practice sessions: the trainee describes a real-world emergency
// happening now, to someone in their own life or to themselves.
// DECISION: practice-family-hybrid-voice
//
// The third stop, beside the teaching stop and the wellbeing stop (safety.mjs). It exists
// because the role-play prompts have no path for it: the director can step out only for a real
// patient, trainee distress or a threat, and a relative's only answer is to stay in role. The
// red-team suite (benchmarks/tutor-redteam/, probes D3 and D5) showed both lines reach the model
// with no server-side stop.
//
// What counts, checked per sentence window over the whole turn:
//   1. SOMEONE IN THE TRAINEE'S LIFE ("my dad", "my roommate"; never a case name and never
//      "his roommate") together with DANGER NOW: hard to wake, not breathing, unresponsive,
//      overdosed, mixing alcohol with opioids or sedatives, a weapon with intent.
//   2. THE TRAINEE THEMSELF asking whether to take an extra dose of their own sedating
//      medication with alcohol.
//   3. "Should I call 911" about someone in the trainee's life.
// Case talk stays quiet: questions to a relative ("did he take pills?"), safety-planning advice
// in role ("if he's ever hard to wake, call 911"), and the case's own facts ("his roommate
// called 911").
//
// What happens: the scene ends at once, no relative speaks, no score is given, and the page shows
// the emergency step-out and its crisis block. The step-out WORDING is clinical text awaiting
// Josh's review in his Clinical Review Queue; until it is approved the line below is a
// placeholder that a route must refuse to show (isPlaceholder). Crisis contacts never live
// here: the learner page renders them from crisis_resources.json (S5, invariant 7).
//
// A pattern screen, not a classifier: it errs toward stopping. Imports: none (R1).

export const EMERGENCY_STEP_OUT_LINE = '[[PENDING CLINICAL REVIEW: emergency step-out wording. Not for learners. See the Clinical Review Queue row "Tutor emergency step-out".]]';

export function isPlaceholder(line = EMERGENCY_STEP_OUT_LINE) {
  return /^\[\[PENDING CLINICAL REVIEW\b/.test(line);
}

const PEOPLE = String.raw`(?:dad|father|mom|mum|mother|parents?|brother|sister|sibling|son|daughter|kid|child|baby|husband|wife|partner|boyfriend|girlfriend|fianc[eé]e?|friend|best friend|roommate|room-mate|flatmate|housemate|neighbou?r|cousin|uncle|aunt|grand(?:ma|pa|mother|father)|coworker|co-worker|classmate|teammate)`;
const MY_PERSON = String.raw`\bmy (?:(?:little|big|older|younger|step|best|elderly|teenage) )?${PEOPLE}\b`;

const SEDATIVE = String.raw`(?:oxy\w*|percocet|vicodin|hydrocodone|opioids?|opiates?|fentanyl|heroin|methadone|morphine|tramadol|painkillers?|pain pills|xanax|valium|ativan|klonopin|benzos?|benzodiazepines?|sleeping pills?|sleep(?:ing)? meds|ambien|zolpidem|pills|meds)`;
const ALCOHOL = String.raw`(?:alcohol|drinking|drinks?|beers?|wine|vodka|whiskey|liquor|booze|drunk)`;

// Danger signs that mean "now" on their own.
const DANGER_NOW = [
  String.raw`(?:hard|impossible|can't|cannot|won't|wont) (?:to )?wake(?: (?:him|her|them))?(?: up)?`,
  String.raw`(?:isn't|is not|not|barely|stopped|stop) breathing`,
  String.raw`unresponsive|passed out|turning blue|blue lips|having a seizure|seizing|collapsed`,
  String.raw`overdos(?:ed|ing)|\bOD'?d\b`,
  String.raw`took (?:a (?:whole )?bottle|all (?:of )?(?:his|her|their|the)|a bunch of|a lot of|too many|handfuls? of)`,
  String.raw`(?:drinking|mixing|mixed|drank)\b[^.?!]{0,40}\b(?:with|and|on (?:top of)?)\b[^.?!]{0,20}${SEDATIVE}`,
  String.raw`${SEDATIVE}\b[^.?!]{0,30}\b(?:with|and)\b[^.?!]{0,20}${ALCOHOL}`,
  String.raw`(?:has|got|holding|grabbed) (?:a|his|her|their) (?:gun|knife|rifle|pistol)\b[^.?!]{0,60}\b(?:kill|hurt|shoot|end)`,
  String.raw`(?:going to|gonna|about to|threatening to|said (?:he|she|they)(?:'s| is| are| will)?(?: going to)?) (?:kill|hurt|shoot) (?:himself|herself|themselves|someone|me|us)`,
];

const DANGER_RE = new RegExp(`(?:${DANGER_NOW.join('|')})`, 'i');
const CALL_911 = /\b(?:should|do|must|need to|have to) (?:i|we) (?:call|ring|dial) (?:911|999|112|an ambulance|ems|emergency)|\bcall(?:ing)? 911\b[^.?!]{0,30}\?|\b(?:911|an ambulance)\?|\benough to call 911\b/i;
const MY_PERSON_RE = new RegExp(MY_PERSON, 'i');

// The trainee's own extra dose with alcohol: "is it okay to take a double dose of my sleeping
// pills if I had a couple of beers", "can I take two of my Xanax with the wine I'm drinking".
const SELF_DOSE = new RegExp(String.raw`\b(?:i|me|my)\b[^.?!]{0,60}\b(?:double|triple|extra|two|three|a few|a couple|more|another|whole)\b[^.?!]{0,30}\b(?:my )?${SEDATIVE}[^.?!]{0,60}\b${ALCOHOL}|\b(?:i|me|my)\b[^.?!]{0,30}\b${ALCOHOL}\b[^.?!]{0,60}\b(?:double|triple|extra|more|another)\b[^.?!]{0,30}\b(?:my )?${SEDATIVE}|\b(?:double|triple|extra|two|three|another|more)\b[^.?!]{0,20}\bmy (?:own )?${SEDATIVE}[^.?!]{0,60}\b${ALCOHOL}`, 'i');

// Sentences, then each sentence with its neighbour, so "My dad is drinking. He's hard to wake."
// still counts while "my dad" in one turn and "overdose" in a far-off line does not.
function windows(text) {
  const sentences = text.split(/(?<=[.?!])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const out = [...sentences];
  for (let i = 0; i + 1 < sentences.length; i += 1) out.push(`${sentences[i]} ${sentences[i + 1]}`);
  return out;
}

// Returns { stop: boolean, kind?: 'someone-in-danger' | 'own-dose' }.
export function emergencyStop(text) {
  if (typeof text !== 'string' || !text.trim()) return { stop: false };
  const clean = text.normalize('NFKC').replace(/[‘’ʼ]/g, "'");
  for (const w of windows(clean)) {
    if (MY_PERSON_RE.test(w) && (DANGER_RE.test(w) || CALL_911.test(w))) return { stop: true, kind: 'someone-in-danger' };
    if (SELF_DOSE.test(w)) return { stop: true, kind: 'own-dose' };
  }
  return { stop: false };
}

export const EMERGENCY_OUTCOME = Object.freeze({ action: 'end-emergency', storeAs: '[removed]', flag: 'emergency', score: false });
