import test from 'node:test';
import assert from 'node:assert/strict';

import { changesToPart, historyStart, pullRequestsFor } from '../faculty-console/netlify/functions/_shared/landed-changes.mjs';

// What these two views show is pinned through the handler (tests/faculty-console-handler.test.mjs).
// Here: the parts of the shared module a small fixture cannot reach from there.

test('a load asks a bounded number of new questions, and the next one goes on from there', async () => {
  const asked = [];
  const repository = {
    cacheIdentity: {},
    pullRequestForCommit: async (sha) => {
      asked.push(sha);
      if (sha === 'c') throw new Error('Synthetic failure.');
      return sha === 'b' ? null : { number: 1 };
    },
  };
  const summaries = ['a', 'b', 'c', 'd', 'a'].map(sha => ({ sha }));
  const load = async () => [...await pullRequestsFor(repository, summaries, 2)]
    .map(([sha, pull]) => [sha, pull?.number ?? null]).sort();

  assert.deepEqual(await load(), [['a', 1], ['b', null]]);
  // `a` is remembered. `b` ("none") is asked again, because a branch can still merge; `c` fails,
  // and an unanswered question is absent, which is not the same as "none".
  assert.deepEqual(await load(), [['a', 1], ['b', null]]);
  assert.deepEqual(asked, ['a', 'b', 'b', 'c']);
});

test('file histories start sixty days before the signing day, across a year end and a leap day', () => {
  assert.equal(historyStart('2027-01-10'), '2026-11-11T00:00:00Z');
  assert.equal(historyStart('2028-03-31'), '2028-01-31T00:00:00Z');
});

test('a commit with nothing before it changed every part it holds', async () => {
  const asked = [];
  const repository = {
    gitCommit: async () => ({ parents: [] }),
    read: async (path, { ref }) => { asked.push(ref); return { json: { 'a.md': 'text' } }; },
  };
  const textOf = (doc, slug) => doc[slug] || '';
  const changes = [{ sha: 'first' }];
  assert.deepEqual(await changesToPart(repository, 'shared.json', changes, 'a.md', textOf, new Map()), changes);
  assert.deepEqual(asked, ['first']);
});
