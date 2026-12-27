/* A page that says in its own text that it is waiting for review cannot be signed.

   validate_attestation_consistency.py fails a signed page whose first eight lines still announce
   it as unreviewed, and all sign-offs share one pull request, so signing one such page holds back
   every signature in it. The line is not needed: both sites put their own notice on a page until
   it is signed. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = file => fs.readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('no shipped page announces itself as unreviewed in its first eight lines', () => {
  const pages = JSON.parse(read('13_Faculty_Resources/_automation/site_build/site_manifest.json')).md;
  assert.ok(pages.length > 50, 'the manifest lists the pages');
  const unsignable = pages.map(([source]) => source)
    .filter(source => /pending.*review|pending.*attestation|AI-drafted/i.test(read(source).split('\n', 8).join('\n')));
  assert.deepEqual(unsignable, [], 'take the pending line out: these pages cannot be signed while they carry it');
});
