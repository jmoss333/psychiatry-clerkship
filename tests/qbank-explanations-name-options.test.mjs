// Options are shuffled when a question is shown (QUESTION_BANK_STANDARD.md section 1), so an explanation that
// says "option C" can point at another option on the learner's screen. Six did until January 2027.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const WORD = "(?:[Oo]ptions?|[Cc]hoices?|[Aa]nswers?|[Kk]eys?|[Dd]istractors?|[Ll]etters?)";
const BY_LETTER = [
  new RegExp(`\\b${WORD} ["'“‘(]?[A-E](?:['’]s)?\\b(?![-'’]\\w)`), // option C, option C's, choice "C", key D, letter D
  new RegExp(`\\b${WORD} (?:is|was|are|were) ["'“‘(]?[A-E]["'”’)]?(?=[.,;:]|$| (?:and|or|because|since)\\b)`), // the answer is A
  new RegExp(`\\b[A-E] ${WORD}\\b`), // the A option
  /\([A-E]\)/, // lead-pipe rigidity (A)
  /(?:^|[.;!?] )["'“‘]?[A-E]["'”’]? (?:is|was) (?:also |not )?(?:correct|incorrect|right|wrong|the )/, // C is correct
  /\b(?:that|while|though|whereas|but|because|so) ["'“‘]?[A-E]["'”’]? (?:\(|is |was |names |captures |misses )/, // note that D (thiamine) is
];
const lettered = (text) => BY_LETTER.map((re) => re.exec(String(text || ''))?.[0]).find(Boolean);

/* Every text the practice page shows for one question, both tiers, each under its own name. */
function textsOf(q) {
  const out = [['stem', q.stem], ['why', q.why], ['pearl', q.pearl], ['source', q.evidence]];
  for (const [tier, part] of [['', q], ['second question ', q.tier2]]) {
    if (!part) continue;
    if (tier) out.push([`${tier}text`, part.q], [`${tier}why`, part.why]);
    for (const o of part.options) out.push([`${tier}option ${o.key}`, o.t], [`${tier}trap name ${o.key}`, o.trap?.name], [`${tier}trap ${o.key}`, o.trap?.note]);
  }
  return out;
}

test('the patterns catch the ways a letter was used, and leave ordinary capitals alone', () => {
  for (const text of ['the error in option A is', 'Option D captures both', 'key D names that error', 'lead-pipe rigidity (A), raised CK',
    'Note that D (thiamine) is also', 'the correct answer is A', 'The answer is B because', 'the A option', 'letter D is the key', 'C is correct.',
    'Too early. C is incorrect', 'choice "C" is incorrect', 'the option C\'s explanation', 'option D’s trap'])
    assert.ok(lettered(text), text);
  for (const text of ['hepatitis B serology', 'Cluster B traits', 'vitamin D (low in', 'Patient B (lead-pipe rigidity)', 'DSM clusters: A (paranoid)',
    'group A streptococcus', 'Option to transfer', 'an A-a gradient', 'The answer is a benzodiazepine', 'The key: A low threshold', 'A patient is right to ask',
    'hepatitis B is common', 'vitamin D is low', 'Cluster B is dramatic'])
    assert.equal(lettered(text), undefined, text);
});

test('every shown field is read in both tiers, and the second never hides the first', () => {
  const q = { stem: 's', why: 'w', pearl: 'p', evidence: 'guideline; option D is off label', options: [{ key: 'A', t: 'first', trap: { name: 'the B option', note: 'see option B' } }],
    tier2: { q: 'q', why: 'option C again', options: [{ key: 'A', t: 'second' }] } };
  assert.deepEqual(textsOf(q).filter(([, text]) => lettered(text)).map(([where]) => where), ['source', 'trap name A', 'trap A', 'second question why']);
});

test('no explanation in the bank names an option by its letter', () => {
  const { items } = JSON.parse(readFileSync(new URL('../question_bank.json', import.meta.url), 'utf8'));
  assert.ok(items.length > 100);
  const found = items.flatMap((q) => textsOf(q).filter(([, text]) => lettered(text)).map(([where, text]) => `${q.id} ${where}: "${lettered(text)}"`));
  assert.deepEqual(found, [], 'say the option in words: its letter changes each time the question is shown');
});
