import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const base = new URL('../13_Faculty_Resources/_automation/site_build/frontdoor/', import.meta.url);
const src = ['fd_data.js', 'fd_search.js'].map(file => readFileSync(new URL(file, base), 'utf8')).join('\n');
const F = new Function('governanceBadge', `${src}\nreturn {fdSearchWithExcerpts,fdSearchPlaceWords,fdSearchResultRow,fdSearchMatches};`)(() => '');
const item = { ref: 'notes.md', title: 'Study notes', kind: 'page' };
const makeIndex = passages => ({ docs: [{ f: item.ref, passages }], postings: {}, n: 1 });
const row = { item, kind: 'item', body: true };
const explain = (query, passages) => F.fdSearchWithExcerpts([{ ...row }], query, { bodyIndex: makeIndex(passages) })[0];

test('excerpt finds a complete late sentence and preserves negation and punctuation', () => {
  const text = 'Do not confuse akathisia with agitation; ask about inner restlessness.';
  const result = explain('akathisia', ['An introductory paragraph without the target.', `A different opening sentence. ${text} Follow-up comes later.`]);
  assert.equal(result.excerpt.text, text);
  assert.match(F.fdSearchResultRow(result), /Do not confuse <mark>akathisia<\/mark> with agitation;/);
});

test('excerpt covers multiple query words and highlights case-insensitive whole words', () => {
  const result = explain('QTc monitoring', ['QTc may be discussed in a later section.', 'QTc monitoring is part of the review; reconsider monitoring at follow-up.']);
  assert.equal(result.excerpt.text, 'QTc monitoring is part of the review; reconsider monitoring at follow-up.');
  const html = F.fdSearchResultRow(result);
  assert.match(html, /<mark>QTc<\/mark> <mark>monitoring<\/mark>/);
  assert.equal((html.match(/<mark>/g) || []).length, 3);
  assert.equal(explain('cat', ['Education about catatonia is available in the guide.']).excerpt, undefined);
  assert.match(F.fdSearchResultRow(explain('catatoni', ['Education about catatonia is available in the guide.'])), /<mark>catatonia<\/mark>/);
});

test('source markup and query punctuation cannot become executable markup or a regex', () => {
  const result = explain('QTc [.*]', ['QTc <script>alert("test")</script> & other text stays literal.']);
  const html = F.fdSearchResultRow(result);
  assert.match(html, /<mark>QTc<\/mark> &lt;script&gt;/);
  assert.match(html, /&amp; other text/);
  assert.doesNotMatch(html, /<script>/);
});

test('long sentences are omitted rather than losing their qualifying beginning', () => {
  const long = `Do not ${'use this disconnected phrase '.repeat(12)}as a description of akathisia.`;
  assert.equal(explain('akathisia', [long]).excerpt, undefined);
  assert.equal(explain('akathisia', ['Short unrelated source passage.']).excerpt, undefined);
  assert.equal(explain('', ['Akathisia can be discussed with the team.']).excerpt, undefined);
});

test('old indexes work and adding excerpts does not alter result identities or order', () => {
  const rows = [{ ...row }, { item: { ref: 'next.md', title: 'Next' }, kind: 'protocol' }];
  assert.equal(F.fdSearchWithExcerpts(rows, 'akathisia', {}), rows);
  const si = makeIndex(undefined);
  assert.equal(F.fdSearchWithExcerpts(rows, 'akathisia', { bodyIndex: si }), rows);
  si.docs[0].passages = ['Akathisia can be discussed with the team.'];
  const result = F.fdSearchWithExcerpts(rows, 'akathisia', { bodyIndex: si });
  assert.deepEqual(result.map(r => [r.kind, r.item.ref]), [['item', 'notes.md'], ['protocol', 'next.md']]);
  assert.ok(result[0].excerpt);
});

test('restored search keeps its exact excerpts when the live text index changes', () => {
  const matches = [explain('akathisia', ['Akathisia can be discussed with the team.'])];
  const state = { searchRestored: true, searchReturn: { query: 'akathisia', matches }, bodyIndex: makeIndex(['A replacement akathisia sentence must not move the saved list.']) };
  const restored = F.fdSearchMatches({}, 'akathisia', {}, state);
  assert.equal(restored.length, 1);
  assert.equal(restored[0], matches[0]);
  assert.equal(matches[0].excerpt.text, 'Akathisia can be discussed with the team.');
});

// 2026-12-31: sixteen ward questions typed into the built resident site on a phone. Fifteen opened
// their first reading at the top of a long page with "No matching passage in this guide", because a
// question never has all of its words in one paragraph and a brand name is rarely what a page says.
// These tests pin what the search list decides; fd-guide.test.mjs pins what the guide does with it.
const NAMES = [['haloperidol', 'haldol'], ['clozapine', 'clozaril'], ['qtc', 'qt prolongation']];
const quote = (query, passages) => F.fdSearchWithExcerpts([{ ...row }], query, { bodyIndex: makeIndex(passages) }, NAMES)[0];

test('question words never choose the quoted sentence', () => {
  const filler = 'What happens after discharge, and who will make the call?';
  const topic = 'Dystonia can pull the neck to one side within hours.';
  assert.equal(explain('neck twisting after haldol', [filler, topic]).excerpt.text, topic);
  assert.equal(explain('what do i do after this', [filler, topic]).excerpt, undefined, 'nothing to quote for');
  assert.equal(explain('can i give lithium with ibuprofen', ['Can the team give one clear answer?', 'Ibuprofen can raise a lithium level.']).excerpt.text,
    'Ibuprofen can raise a lithium level.', 'two topic words beat two question words');
});

test('a brand name quotes and highlights the sentence that uses the generic name', () => {
  const text = 'Haloperidol can lengthen the QT interval.';
  const result = quote('haldol', ['An unrelated opening sentence.', text]);
  assert.equal(result.excerpt.text, text);
  assert.match(F.fdSearchResultRow(result), /<mark>Haloperidol<\/mark> can lengthen/);
  assert.equal(quote('haldol', ['An unrelated opening sentence.']).excerpt, undefined);
});

test('the words that find a place in a page exclude question words and the page name', () => {
  const words = (query, title) => F.fdSearchPlaceWords(query, { title }, NAMES);
  assert.deepEqual(words('qtc 510 can i give haldol', 'Psychopharmacology Primer'),
    [['qtc', 'qt prolongation'], ['510'], ['haldol', 'haloperidol']]);
  assert.deepEqual(words('ask family for collateral', 'Collateral Workflow'), [['family']]);
  assert.deepEqual(words('First-Episode Psychosis [Sep 7] — Resident?', 'First-Episode Psychosis (Sep 7) — Resident'), []);
  assert.deepEqual(words('missed clozaril doses', 'Clozapine Monitoring'), [['missed'], ['doses']],
    'a page is also named by the other name');
  assert.deepEqual(F.fdSearchPlaceWords('missed missed doses', undefined, undefined), [['missed'], ['doses']]);
});
