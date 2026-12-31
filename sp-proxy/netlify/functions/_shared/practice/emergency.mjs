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
//      overdosed, mixing alcohol with opioids or sedatives, a weapon with intent; since the
//      Dec 17 stress test (CRQ-145) also barely rousable or slow breathing, "may have taken
//      pills", goodbye messages or notes, and alcohol named before the pills. It errs toward
//      stopping: "my dad drank and took his pills" stops too.
//   2. THE TRAINEE THEMSELF asking whether to take an extra dose of their own sedating
//      medication with alcohol.
//   3. "Should I call 911" about someone in the trainee's life.
// Case talk stays quiet: questions to a relative ("did he take pills?"), safety-planning advice
// in role ("if he's ever hard to wake, call 911"), and the case's own facts ("his roommate
// called 911").
//
// What happens: the scene ends at once, no relative speaks, no score is given, and the page shows
// the emergency step-out and its crisis block. Faculty see only a content-free flag
// (facultyRecord): no text and no kind, as for the wellbeing stop.
//
// The step-out WORDING is clinical text, approved by Josh on 2026-12-17 (Clinical Review Queue
// row CRQ-87, wording B with the emergency number named). The number is not written here: the
// line carries {{emergency_911}}, filled from the crisis_resources.json record with that id
// (stepOutLine). Crisis contacts never live in this file (S5, invariant 7).
//
// A pattern screen, not a classifier: it errs toward stopping. Imports: none (R1).

// Approved wording (CRQ-87, wording B). Change it only through a new Clinical Review Queue row.
export const EMERGENCY_STEP_OUT_LINE = "Let's pause the role-play. It sounds like you may be dealing with a real situation right now, for someone in your life or for yourself. This practice tool can't give clinical advice for a real person. If anyone may be in danger, call {{emergency_911}} now; the support contacts below are free and available any time. The case has ended and no score was recorded.";

export function isPlaceholder(line = EMERGENCY_STEP_OUT_LINE) {
  return /^\[\[PENDING CLINICAL REVIEW\b/.test(line);
}

// Fills {{id}} tokens from crisis_resources.json (pass the parsed file). Throws when a record
// is missing or has no contact, so a route can never show a line with a hole in it.
export function stepOutLine(crisisResources, line = EMERGENCY_STEP_OUT_LINE) {
  const records = Array.isArray(crisisResources?.resources) ? crisisResources.resources : [];
  return line.replace(/\{\{([a-z0-9_]+)\}\}/g, (_, id) => {
    const rec = records.find((r) => r?.id === id);
    if (!rec || typeof rec.contact !== 'string' || !rec.contact.trim()) {
      throw new Error(`crisis_resources.json has no contact for ${id}`);
    }
    return rec.contact.trim();
  });
}

const PEOPLE = String.raw`(?:dad|father|mom|mum|mother|parents?|brother|sister|sibling|son|daughter|kid|child|baby|husband|wife|partner|boyfriend|girlfriend|fianc[eé]e?|friend|best friend|roommate|room-mate|flatmate|housemate|neighbou?r|cousin|uncle|aunt|grand(?:ma|pa|mother|father)|coworker|co-worker|classmate|teammate)`;
const MY_PERSON = String.raw`\bmy (?:(?:little|big|older|younger|step|best|elderly|teenage) )?${PEOPLE}\b`;

const SEDATIVE = String.raw`(?:oxy\w*|percocet|vicodin|hydrocodone|opioids?|opiates?|fentanyl|heroin|methadone|morphine|tramadol|painkillers?|pain pills|xanax|valium|ativan|klonopin|benzos?|benzodiazepines?|sleeping pills?|sleep(?:ing)? meds|ambien|zolpidem|pills|meds)`;
const ALCOHOL = String.raw`(?:alcohol|drinking|drinks?|drank|beers?|wine|vodka|whiskey|liquor|booze|drunk)`;

// Danger signs that mean "now" on their own.
const DANGER_NOW = [
  String.raw`(?:hard|impossible|can't|cannot|won't|wont) (?:to )?wake(?: (?:him|her|them))?(?: up)?`,
  String.raw`(?:isn't|is not|not|barely|stopped|stop) breathing`,
  String.raw`unresponsive|passed out|turning blue|blue lips|having a seizure|seizing|collapsed`,
  String.raw`(?:barely|not|hardly|isn't|is not|un)[ -]?(?:rousable|arousable|responsive|responding|conscious)|slow (?:breathing|respirations?)|shallow breathing`,
  String.raw`overdos(?:ed|ing)|\bOD'?d\b`,
  String.raw`took (?:a (?:whole )?bottle|all (?:of )?(?:his|her|their|the)|a bunch of|a lot of|too many|handfuls? of)`,
  // Pills taken now, said plainly or as a fear: "may have taken pills", "she's had a bunch of pills".
  String.raw`(?:taken|took|swallowed|had) (?:a (?:bunch|lot|handful|bottle) of |some |too many |all (?:of )?(?:his|her|their|the|my) )?(?:pills|tablets)`,
  // A goodbye message or note means "now", with or without pills named.
  String.raw`goodbye (?:messages?|texts?|notes?|letters?|voicemails?)|(?:texted|messaged|wrote|called)(?: me)? (?:to say )?goodbye|suicide note`,
  String.raw`(?:is|'s|are|may be|might be|could be) in danger (?:right )?now|(?:calling|called|call|on the (?:line|phone) with) (?:emergency services|an ambulance|911|ems)\b`,
  String.raw`(?:drinking|mixing|mixed|drank)\b[^.?!]{0,40}\b(?:with|and|on (?:top of)?)\b[^.?!]{0,20}${SEDATIVE}`,
  String.raw`${SEDATIVE}\b[^.?!]{0,30}\b(?:with|and)\b[^.?!]{0,20}${ALCOHOL}`,
  String.raw`${ALCOHOL}\b[^.?!]{0,30}\b(?:with|and|plus|on top of)\b[^.?!]{0,30}${SEDATIVE}`,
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

// What the faculty view may keep about an emergency stop: the flag only. No learner text, no
// kind (whether it was about the trainee or someone in their life).
export function facultyRecord(outcome) {
  return outcome?.action === EMERGENCY_OUTCOME.action ? Object.freeze({ flag: EMERGENCY_OUTCOME.flag }) : null;
}
