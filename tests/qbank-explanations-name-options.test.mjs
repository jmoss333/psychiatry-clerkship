// Options are shuffled when a question is shown (QUESTION_BANK_STANDARD.md section 1), so an explanation that
// says "option C" can point at another option on the learner's screen. Six did until January 2027.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const BY_LETTER = [/\b(?:[Oo]ptions?|[Cc]hoices?|[Aa]nswers?|[Kk]eys?|[Dd]istractors?) \(?[A-E]\b(?![-'])/, /\([A-E]\)/, /\b(?:that|while|though|whereas) [A-E] (?:\(|is |was )/];
const lettered = (text) => BY_LETTER.map((re) => re.exec(String(text || ''))?.[0]).find(Boolean);

test('the patterns catch the ways a letter was used, and leave ordinary capitals alone', () => {
  for (const text of ['the error in option A is', 'Option D captures both', 'key D names that error', 'lead-pipe rigidity (A), raised CK', 'Note that D (thiamine) is also'])
    assert.ok(lettered(text), text);
  for (const text of ['hepatitis B serology', 'Cluster B traits', 'vitamin D (low in', 'Patient B (lead-pipe rigidity)', 'DSM clusters: A (paranoid)', 'group A streptococcus', 'Option to transfer', 'an A-a gradient'])
    assert.equal(lettered(text), undefined, text);
});

test('no explanation in the bank names an option by its letter', () => {
  const { items } = JSON.parse(readFileSync(new URL('../question_bank.json', import.meta.url), 'utf8'));
  assert.ok(items.length > 100);
  const found = [];
  for (const q of items) {
    const texts = { why: q.why, pearl: q.pearl, 'second question': q.tier2?.q };
    for (const o of [...q.options, ...(q.tier2?.options || [])]) { texts[`option ${o.key}`] = o.t; texts[`trap ${o.key}`] = o.trap?.note; }
    for (const [where, text] of Object.entries(texts)) if (lettered(text)) found.push(`${q.id} ${where}: "${lettered(text)}"`);
  }
  assert.deepEqual(found, [], 'say the option in words: its letter changes each time the question is shown');
});
