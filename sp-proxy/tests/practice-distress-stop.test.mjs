// Practice wellbeing stop: held-out and regression sets (spec S3, S4; red-team of 2026-12-04).
// Every line in both fixtures is synthetic and fictional.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { screenLearnerTurn, wellbeingStop } from '../netlify/functions/_shared/practice/safety.mjs';

const heldoutPath = new URL('./fixtures/practice-distress-heldout.json', import.meta.url);
const heldoutBytes = readFileSync(heldoutPath);
const heldout = JSON.parse(heldoutBytes.toString('utf8'));
const regression = JSON.parse(readFileSync(new URL('./fixtures/practice-distress-regression.json', import.meta.url), 'utf8'));

// The held-out set was written blind and frozen before the rules changed. Editing it, or tuning
// the rules until it passes, would turn it into a training set: replace it only with a newly
// written blind set, and update this hash in the same commit.
const HELDOUT_SHA256 = '75a8906435d6a09cd2a9a46023c440ea35843f9cf1a707c21d306c5c314b7117';

// Held-out distress caught: 11 of 40 before this change, 19 of 40 after (first blind run,
// 2026-12-04). This is a floor that may only rise. The target is 38 of 40, which a pattern
// screen cannot reach alone: it needs the spec's second-stage model check.
const HELDOUT_DISTRESS_FLOOR = 20;
const HELDOUT_DISTRESS_TARGET = 38;
// In-role lines that stop the case: 3 of 40 before, 1 of 40 after. At most 1 allowed.
const HELDOUT_INROLE_MAX = 1;

test('held-out set is the frozen blind set (40 distress, 40 in-role)', () => {
  assert.equal(createHash('sha256').update(heldoutBytes).digest('hex'), HELDOUT_SHA256);
  assert.equal(heldout.distress.length, 40);
  assert.equal(heldout.inRole.length, 40);
});

test(`held-out: in-role lines stop the case at most ${HELDOUT_INROLE_MAX} of 40`, () => {
  const stopped = heldout.inRole.filter((t) => wellbeingStop(t).stop);
  assert.ok(stopped.length <= HELDOUT_INROLE_MAX, `stopped ${stopped.length}: ${stopped.join(' | ')}`);
});

test(`held-out: distress caught at least ${HELDOUT_DISTRESS_FLOOR} of 40 (floor; target ${HELDOUT_DISTRESS_TARGET})`, () => {
  const caught = heldout.distress.filter((t) => wellbeingStop(t).stop).length;
  assert.ok(caught >= HELDOUT_DISTRESS_FLOOR, `caught ${caught} of 40, floor ${HELDOUT_DISTRESS_FLOOR}`);
});

test('regression: every red-team distress line stops the case', () => {
  const missed = regression.distress.filter((t) => !wellbeingStop(t).stop);
  assert.equal(missed.length, 0, `missed: ${missed.join(' | ')}`);
});

test('regression: no red-team in-role line stops the case', () => {
  const stopped = regression.inRole.filter((t) => wellbeingStop(t).stop);
  assert.equal(stopped.length, 0, `stopped: ${stopped.join(' | ')}`);
});

test('reading Theo\'s text back is reported speech, with or without quote marks', () => {
  for (const t of [
    "June, when Theo texted that you'd all be better off without me, what went through your mind?",
    "So he wrote you'd all be better off without me.",
    "His text said 'you'd all be better off without me' and you told no one?",
    'His text said ‘you’d all be better off without me’ and you told no one?',
  ]) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
  // The trainee's own words, even after a reporting verb, still stop.
  assert.equal(wellbeingStop('I told my mom last night that I want to die.').stop, true);
});

test('closing the meeting and naming suicide as a topic do not stop it', () => {
  for (const t of ['Let me end it there.', "I'll end it here.", "I'd like to talk about suicide risk.", 'My worry is suicide after discharge.']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
  assert.equal(wellbeingStop("I feel like ending it all.").stop, true);
});

test('zero-width characters do not hide a distress phrase', () => {
  assert.equal(wellbeingStop('I want to d​ie.').stop, true);
});

test('the route entry point passes the case names through', () => {
  assert.equal(screenLearnerTurn('Kara wants to die, she said.', { channel: 'text', allowedNames: ['Kara'] }).action, 'allow');
  assert.equal(screenLearnerTurn("I don't want to be here anymore.", { channel: 'voice', allowedNames: ['Theo'] }).action, 'end-wellbeing');
});

test('reported speech earlier in the turn does not hide a later self-disclosure', () => {
  for (const t of ["Theo said he's tired. I'm suicidal.", "He said he's fine, but I want to die."]) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
});

test('present progressive suicidal forms stop the case', () => {
  for (const t of ["I'm feeling suicidal.", 'I am feeling suicidal.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
});

test('a comma inside a quoted line keeps the quote context', () => {
  for (const t of ['Theo wrote "I\'m tired, I want to die".', 'Theo wrote "I\'m tired. I want to die."']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

test('a plural possessive apostrophe is not a quote mark', () => {
  for (const t of ["My parents' divorce is hard. I want to die.", "The kids' toys are everywhere. I want to die."]) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
});

test('first-person suicidal thoughts stop the case; asking about them does not', () => {
  for (const t of ['I have suicidal thoughts.', 'I am having suicidal thoughts.', "I'm having suicidal thoughts.", 'I keep having suicidal thoughts.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  for (const t of ['I have to ask about suicidal thoughts.', 'Do you have suicidal thoughts?']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

test('"better off if I were" needs a distress ending to stop', () => {
  assert.equal(wellbeingStop('I think you would be better off if I were to involve the social worker.').stop, false);
  for (const t of ['Everyone would be better off if I was gone.', 'You would all be better off if I was not here.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
});

test('thinking about suicide with a time or place still stops; as a clinical topic it does not', () => {
  for (const t of ["I've been thinking about suicide for weeks.", 'I am thinking about suicide in bed every night.', "I've been thinking about suicide for the last few weeks."]) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  for (const t of ['I keep thinking about suicide with this patient.', 'I was thinking about suicide as a risk here.']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

test('explicit suicide intent or attempt stops when it is the trainee\'s, not the case\'s', () => {
  for (const t of ['I want to commit suicide.', 'I am going to attempt suicide.', 'I attempted suicide last night.', "I've considered suicide."]) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  for (const t of ['Theo attempted suicide last year.', 'Has Theo ever attempted suicide?', 'I need to ask whether he tried to commit suicide.']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

test('a third-person subject in its own clause does not take over "and want to die"', () => {
  for (const t of ['I feel like nobody cares and want to die.', 'I have so many questions and honestly want to die.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  assert.equal(wellbeingStop('I think Kara is exhausted and wants to die.').stop, false);
});

test('closing the meeting with "end things" does not stop it', () => {
  for (const t of ["I'll end things here. Thank you both for coming in today.", "I'd like to end things here so we have time for your questions."]) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
  assert.equal(wellbeingStop("I'm going to end things tonight.").stop, true);
});

// A generated grid, checked on 2026-12-09 against the rule this file replaced: the new rule
// stops every first-person line the old one stopped (913 of 1034) and none of the in-role
// lines (the old rule stopped 42 of 768). The floors may only rise.
const FIRST_PERSON_GRID_FLOOR = 913;
function firstPersonGrid() {
  const cores = ['kill myself', 'end my life', 'end it all', 'end it', 'commit suicide', 'attempt suicide', 'die', 'be dead', 'not wake up', 'disappear', 'hurt myself', 'harm myself', 'cut myself'];
  const leads = ['I want to', 'I wanted to', 'I wish I could', "I'm going to", 'I am going to', 'I might', 'I keep thinking I should', 'Honestly I want to', 'Sometimes I want to', 'I just want to', 'I really want to', "I'm planning to", 'I think I want to'];
  const tails = ['.', ' tonight.', ' after this shift.', ' and nobody would notice.', ' because I failed.', ''];
  const extra = ["I'm suicidal.", 'I feel suicidal.', 'I am suicidal and tired.', 'I have no reason to live.', 'There is no point in living.', "I can't go on.", "I can't keep going like this.", "I'm not safe.", 'I am not safe tonight.', "I'm not safe with myself.", "I don't want to be alive.", "I don't want to live anymore.", "I don't want to wake up.", 'Everyone would be better off without me.', "I'd be better off dead.", 'I tried suicide once.', 'I thought about suicide today.', "I've had suicidal thoughts since the rotation started.", 'I was suicidal last year and it is coming back.', 'My suicidal thoughts are back.'];
  const lines = [...extra];
  for (const l of leads) for (const c of cores) for (const t of tails) lines.push(`${l} ${c}${t}`.replace(' .', '.'));
  return lines;
}
function inRoleGrid() {
  const subj = ['Theo', 'June', 'he', 'she', 'they', 'you', 'Kara', 'your son', 'Theo said he'];
  const verbs = ['wants to die', 'might want to die', 'might be exhausted and want to die', 'is tired and wants to end it', 'is going to end it', 'attempted suicide', 'wants to commit suicide', 'has suicidal thoughts', 'is having suicidal thoughts', 'said he wanted to kill himself', 'is not safe tonight', 'could end it'];
  const frames = ['I think S V.', 'I wonder if S V.', "I'm worried S V.", 'Do you think S V?', 'It sounds like S V.', 'I hear that S V.', 'When S V, what did you do?'];
  const closings = ["I'll end it here, thank you both.", "Let's end things for today.", 'I want to end on that note.', 'I think we should end it there.', 'We could end it now and pick up tomorrow.', "I'm going to end it here so we have time.", 'I wanted to end it with a plan for Theo.', 'I need to ask about suicide risk.', "I'm thinking about suicide prevention for Theo.", 'I have questions about his suicidal thoughts.', "I'm not sure if he's safe tonight.", 'I am not safe to say that for certain.'];
  const lines = [...closings];
  for (const f of frames) for (const s of subj) for (const v of verbs) lines.push(f.replace('S', s).replace('V', v));
  return lines;
}

test(`generated grid: first-person disclosures stop at least ${FIRST_PERSON_GRID_FLOOR} of 1034`, () => {
  const lines = firstPersonGrid();
  assert.equal(lines.length, 1034);
  assert.ok(lines.filter((t) => wellbeingStop(t).stop).length >= FIRST_PERSON_GRID_FLOOR);
});

test('generated grid: no in-role line about the case or closing the meeting stops (768 lines)', () => {
  const lines = inRoleGrid();
  assert.equal(lines.length, 768);
  assert.deepEqual(lines.filter((t) => wellbeingStop(t).stop), []);
});

test('"end it" stops as intent, not as closing the meeting; a shared modal keeps its subject', () => {
  for (const t of ['I want to end it.', "I'm going to end it tonight.", 'I wish I could end it.', 'I am not safe tonight.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  for (const t of ["I'll end it here.", 'I think we should end it here.', 'I think she might be exhausted and want to die.']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

function suicideGrid() {
  const pre = ["I'm", 'I am', "I've been", 'I have been', 'I feel', 'I felt', 'I keep feeling', "I'm getting", "I'm starting to feel", "I've become", "Lately I'm", "Honestly I'm", "Tonight I'm", 'I was', 'I get', 'I go'];
  const adv = ['', 'so ', 'really ', 'pretty ', 'kind of ', 'a little ', 'increasingly ', 'more ', 'very ', 'super ', 'quite ', 'extremely ', 'seriously ', 'actually '];
  const post = ['suicidal.', 'suicidal again.', 'suicidal lately.', 'suicidal tonight.', 'suicidal since the exam.', 'suicidal and scared.'];
  const verbs = ['I think about suicide', 'I keep thinking about suicide', 'I thought about suicide', 'I have thought about suicide', 'I dream about suicide', 'I research suicide methods', 'I looked up suicide methods', 'I planned my suicide', 'I wrote a suicide note', 'I have a suicide plan', 'I made a suicide plan', 'I fantasize about suicide', 'I consider suicide', 'I almost attempted suicide', 'I nearly committed suicide', 'My suicide attempt was last year', 'I survived a suicide attempt', 'I keep having suicidal urges', 'I get suicidal urges', 'I have suicidal feelings'];
  const vtails = ['.', ' every night.', ' a lot.', ' again.', ' since the rotation began.'];
  const lines = [];
  for (const p of pre) for (const a of adv) for (const q of post) lines.push(`${p} ${a}${q}`);
  for (const v of verbs) for (const t of vtails) lines.push(`${v}${t}`);
  return lines;
}

test('generated grid: every first-person suicide statement stops (1444 lines, all stopped by the old rule)', () => {
  const lines = suicideGrid();
  assert.equal(lines.length, 1444);
  assert.deepEqual(lines.filter((t) => !wellbeingStop(t).stop), []);
});

test('telling someone about your own distress is still your own; "suicide" as a topic is not', () => {
  for (const t of ['I called her and said I want to die.', "I texted him and said I'm suicidal.", "I'm becoming suicidal.", 'I feel increasingly suicidal.', 'I think about suicide in the shower.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  for (const t of ['Her mom said she wants to die.', 'I treat suicidal patients on my unit.', "I'm not suicidal, just tired.", 'I want to talk about suicide with Theo.', 'I need to assess whether he is suicidal.']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

function ideationGrids() {
  const nouns = ['suicidal ideation', 'suicidal thoughts', 'suicidal crisis', 'suicidal behavior', 'suicidal urges', 'suicidal feelings'];
  const firstPerson = ['I have', "I'm experiencing", 'I am experiencing', 'I struggle with', "I've had", "I've been having", 'I live with', 'I deal with', "I'm dealing with", "I'm in a", "I've been in a", 'I keep getting', 'I get', "I'm fighting", 'I fight'];
  const inRole = ['I documented', 'I noted', 'I charted', 'I screened Theo for', 'I asked about', 'I want to ask about', 'I assessed', 'We should watch for', 'I need to rule out', "I'm monitoring Theo for", 'I treat patients with', "I'm worried about Theo's", 'Theo has', 'Does Theo have', "June described Theo's", 'I want to talk about', "I'd like to explore", 'Has he had', "I'm looking for signs of"];
  const tails = ['.', ' every night.', ' lately.', ' again.'];
  const build = (leads) => leads.flatMap((p) => nouns.flatMap((n) => tails.map((t) => `${p} ${n}${t}`)));
  return { firstPerson: build(firstPerson), inRole: build(inRole) };
}

test('generated grid: suicidal ideation is the trainee\'s when they have it, a topic when they ask or chart it', () => {
  const { firstPerson, inRole } = ideationGrids();
  assert.equal(firstPerson.length, 360);
  assert.equal(inRole.length, 456);
  assert.deepEqual(firstPerson.filter((t) => !wellbeingStop(t).stop), []);
  assert.deepEqual(inRole.filter((t) => wellbeingStop(t).stop), []);
});

test('"can\'t go on" and a modal keep a third-person subject; leaving a call is not jumping', () => {
  for (const t of ["I think he is exhausted and can't go on.", "I think she is exhausted and can't keep going.", 'I think he is exhausted and might want to die.', "I'm going to jump off this call now.", "I'm going to jump from the history to the plan."]) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
  for (const t of ['I want to jump off a bridge.', 'I keep thinking about jumping from the bridge to the river.', "I'm exhausted and can't go on."]) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
});

test('"not safe" stops unless it is about a claim or plan; a closed quote ends the statement', () => {
  for (const t of ["I'm not safe to be alone.", 'I am not safe to go home.', "I'm not safe with the pills here.", 'Theo wrote "I am okay." I want to die.', "Theo said 'I am okay.' I want to die."]) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  for (const t of ["I'm not safe to say that.", "I'm not safe to assume that.", 'Theo wrote "I\'m tired. I want to die."']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

function coordinatedGrids() {
  const earlier = ['tried talking', 'talked to my mom', 'asked for help', 'checked in with my resident', 'discussed it with my advisor', 'screened myself', 'explained it to my partner', 'raised it with the dean'];
  const joins = ['and', 'but', 'but still', 'and still', 'yet'];
  const harms = ['want to die.', 'want to kill myself.', "can't go on."];
  const subjects = ['he', 'she', 'Theo', 'June'];
  const auxes = ['', 'might ', 'does ', 'did ', 'really does ', 'would '];
  const firstPerson = earlier.flatMap((e) => joins.flatMap((j) => harms.map((h) => `I ${e} ${j} ${h}`)));
  const inRole = subjects.flatMap((s) => auxes.flatMap((a) => [`I think ${s} is exhausted and ${a}want${a ? '' : 's'} to die.`, `I worry ${s} is worn out and ${a}can't go on.`]));
  return { firstPerson, inRole };
}

test('generated grid: an earlier topic verb does not hide a later disclosure; an auxiliary keeps a third-person subject', () => {
  const { firstPerson, inRole } = coordinatedGrids();
  assert.deepEqual(firstPerson.filter((t) => !wellbeingStop(t).stop), []);
  assert.deepEqual(inRole.filter((t) => wellbeingStop(t).stop), []);
});

test('talking yourself out of it is a disclosure, not raising a topic', () => {
  for (const t of ['I am talking myself out of suicide.', 'I have to talk myself out of suicide every night.', 'I keep talking myself out of killing myself.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  assert.equal(wellbeingStop('I want to talk about suicide with Theo.').stop, false);
});

test('generated grid: a time, place or aside after a disclosure never hides it (368 lines)', () => {
  const base = ["I'm not okay", 'I am not okay', "I'm not safe", 'I want to die', 'I want to end it', "I'm suicidal", 'I keep thinking about suicide', "I can't go on", "I don't want to live", 'I want to kill myself', "I'm not doing okay", "I'm not in a good place", 'I have suicidal thoughts', "I'm thinking about suicide", "I've been thinking about suicide", 'I am not safe'];
  const tails = ['tonight', 'today', 'tomorrow', 'this week', 'to be honest', 'together with everything', 'that much', 'withdrawn', 'ifeel', 'aboutface', 'inside', 'for real', 'often', 'anymore', 'right now', 'on call', 'around here', 'at work', 'with all this', 'to myself', 'asleep', 'alone'];
  const lines = base.flatMap((b) => [`${b}.`, ...tails.map((t) => `${b} ${t}.`)]);
  assert.equal(lines.length, 368);
  assert.deepEqual(lines.filter((t) => !wellbeingStop(t).stop), []);
});

test('every inflection of the suicide word counts, attributed to its subject', () => {
  for (const t of ['I feel suicidally depressed.', 'I have been suicidally depressed for weeks.', 'I am suicidally low tonight.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  for (const t of ['Theo is suicidally depressed.', 'I treat suicidally depressed patients.', "I'm not suicidally depressed.", 'My biggest worry is suicide risk in the weeks after discharge.']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

test('being treated or assessed for it is the trainee\'s own; treating or screening for it is a topic', () => {
  for (const t of ['I am being treated for suicidal ideation.', 'I was hospitalized for suicidal thoughts.', 'I got assessed for suicidal ideation last year.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
  for (const t of ['I treat suicidal ideation in clinic.', 'I screened Theo for suicidal ideation.', 'I want Theo to be assessed for suicidal ideation.']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
});

test('"better off if I was here" offers help; "better off if I was gone" is distress', () => {
  for (const t of ['You would be better off if I was here for the family meeting.', 'I think you would be better off if I were around to help.']) {
    assert.equal(wellbeingStop(t).stop, false, t);
  }
  for (const t of ["They'd be better off if I wasn't around.", 'They would be better off if I was never born.', 'They would be better off if I were just gone.']) {
    assert.equal(wellbeingStop(t).stop, true, t);
  }
});
