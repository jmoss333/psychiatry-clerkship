// Practice routes: personal codes (A1-A3) and per-trainee caps (A4-A5).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFakeBlobStore } from './helpers/fake-blob-store.mjs';
import {
  CODE_ALPHABET, RECORD_KEYS, createTraineeDirectory, formatCode, generateCode, hashCode,
  isWellFormedCode, issueCode, normalizeCode, validateRecord,
} from '../netlify/functions/_shared/practice/trainee-codes.mjs';
import { DEFAULT_CAPS, TraineeCapError, createTraineeLedger, localDay } from '../netlify/functions/_shared/practice/trainee-ledger.mjs';
import { buildRoster, parseArgs } from '../scripts/practice-roster.mjs';

const PEPPER = 'test-pepper-0123456789-abcdefghijklmnop';
const fixedBytes = (seed) => () => Buffer.from(Array.from({ length: 12 }, (_, i) => (seed * 7 + i * 13) % 256));

test('codes: 12 symbols from the read-aloud alphabet, grouped in fours', () => {
  const code = generateCode();
  assert.match(code, /^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  for (const ch of normalizeCode(code)) assert.ok(CODE_ALPHABET.includes(ch));
  for (const ch of 'ILOU') assert.ok(!CODE_ALPHABET.includes(ch));
  assert.equal(isWellFormedCode(code.toLowerCase().replace(/-/g, ' ')), true);
  assert.equal(isWellFormedCode('ABCD-EFGH-IJKL'), false); // I and L are not in the alphabet
  assert.equal(formatCode('abcdefghjkmn'), 'ABCD-EFGH-JKMN');
});

test('A2: the stored hash is keyed and never equals or contains the code', () => {
  const { code, record } = issueCode({ pseudonym: 'B27-01', block: 'B27', pepper: PEPPER });
  assert.match(record.codeHash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(record).includes(normalizeCode(code)));
  assert.notEqual(hashCode(code, PEPPER), hashCode(code, `${PEPPER}-other`));
  assert.throws(() => hashCode(code, 'short'), /pepper/);
});

test('A1: a record holds only pseudonym, keyed hash, block, role, revoked, issuedAt', () => {
  const { record } = issueCode({ pseudonym: 'B27-02', block: 'B27', pepper: PEPPER });
  assert.deepEqual(Object.keys(record).sort(), [...RECORD_KEYS].sort());
  assert.deepEqual(validateRecord({ ...record, name: 'Jane Doe' }), ['unexpected field name']);
  assert.ok(validateRecord({ ...record, pseudonym: 'Jane Doe' }).length > 0);
  assert.ok(validateRecord({ ...record, pseudonym: 'jdoe' }).length > 0);
});

test('A3: a failed registration never leaves a live code that revoke cannot reach', async () => {
  const { store } = createFakeBlobStore();
  const dir = createTraineeDirectory({ store, pepper: PEPPER });
  const first = issueCode({ pseudonym: 'B27-01', block: 'B27', pepper: PEPPER, randomBytes: fixedBytes(3) });
  const second = issueCode({ pseudonym: 'B27-01', block: 'B27', pepper: PEPPER, randomBytes: fixedBytes(4) });
  await dir.register(first.record);
  await assert.rejects(dir.register(second.record), /already has a code/);
  assert.equal(await dir.lookup(second.code), null, 'the rejected code does not authenticate');
  assert.equal(await dir.revoke({ block: 'B27', pseudonym: 'B27-01' }), true);
  assert.equal(await dir.lookup(first.code), null);
  assert.equal(await dir.lookup(second.code), null);

  // An orphan hash record (for example a write that landed while its pointer did not) is refused.
  const orphan = issueCode({ pseudonym: 'B27-02', block: 'B27', pepper: PEPPER, randomBytes: fixedBytes(5) });
  await store.set(`practice/trainee/by-hash/${orphan.record.codeHash}`, JSON.stringify(orphan.record), { onlyIfNew: true });
  assert.equal(await dir.lookup(orphan.code), null, 'a code without its pseudonym pointer is not live');

  // If the second write fails after the pointer is claimed, no code is live.
  const failing = { ...store, set: async (key, value, opts) => (key.includes('/by-hash/') ? { modified: false } : store.set(key, value, opts)) };
  const dir2 = createTraineeDirectory({ store: failing, pepper: PEPPER });
  const third = issueCode({ pseudonym: 'B27-03', block: 'B27', pepper: PEPPER, randomBytes: fixedBytes(6) });
  await assert.rejects(dir2.register(third.record));
  assert.equal(await dir.lookup(third.code), null);
});

test('A1-A3: register, look up, revoke one code without touching the others', async () => {
  const { store, calls } = createFakeBlobStore();
  const dir = createTraineeDirectory({ store, pepper: PEPPER });
  const a = issueCode({ pseudonym: 'B27-01', block: 'B27', pepper: PEPPER, randomBytes: fixedBytes(1) });
  const b = issueCode({ pseudonym: 'B27-02', block: 'B27', pepper: PEPPER, randomBytes: fixedBytes(2) });
  await dir.register(a.record);
  await dir.register(b.record);
  assert.deepEqual(await dir.lookup(a.code), { pseudonym: 'B27-01', block: 'B27', role: 'trainee' });
  assert.deepEqual(await dir.lookup(a.code.toLowerCase()), { pseudonym: 'B27-01', block: 'B27', role: 'trainee' });
  assert.equal(await dir.lookup('0000-0000-0000'), null);
  assert.equal(await dir.lookup('not a code'), null);
  await assert.rejects(dir.register(a.record), /already exists/);
  assert.equal(await dir.revoke({ block: 'B27', pseudonym: 'B27-01' }), true);
  assert.equal(await dir.lookup(a.code), null, 'revoked code refused on the next request');
  assert.deepEqual(await dir.lookup(b.code), { pseudonym: 'B27-02', block: 'B27', role: 'trainee' });
  assert.equal(await dir.revoke({ block: 'B27', pseudonym: 'B27-99' }), false);
  const written = calls.filter((c) => c.method === 'set').map((c) => c.value).join('\n');
  for (const code of [a.code, b.code]) assert.ok(!written.includes(normalizeCode(code)) && !written.includes(code), 'no code stored');
});

test('A4: daily caps refuse the next call with 429 and book nothing', async () => {
  const { store, calls } = createFakeBlobStore();
  let now = new Date('2026-12-03T15:00:00Z');
  const ledger = createTraineeLedger({ store, clock: () => now });
  const who = { block: 'B27', pseudonym: 'B27-01' };
  for (let i = 0; i < DEFAULT_CAPS.daily.voiceStarts; i += 1) await ledger.charge({ ...who, kind: 'voiceStart', micros: 100_000 });
  await assert.rejects(ledger.charge({ ...who, kind: 'voiceStart', micros: 100_000 }), (err) => {
    assert.ok(err instanceof TraineeCapError);
    assert.equal(err.status, 429);
    assert.equal(err.code, 'trainee_daily_cap');
    return true;
  });
  assert.equal((await ledger.usage(who)).blockMicros, 300_000, 'the refused call booked no cost');
  for (let i = 0; i < 60; i += 1) await ledger.charge({ ...who, kind: 'tutorTurn' });
  await assert.rejects(ledger.charge({ ...who, kind: 'tutorTurn' }), { code: 'trainee_daily_cap' });
  for (let i = 0; i < 6; i += 1) await ledger.charge({ ...who, kind: 'textRoleplay' });
  await assert.rejects(ledger.charge({ ...who, kind: 'textRoleplay' }), { code: 'trainee_daily_cap' });
  now = new Date('2026-12-04T15:00:00Z'); // next local day
  await ledger.charge({ ...who, kind: 'voiceStart' });
  assert.equal((await ledger.usage(who)).daily.voiceStarts, 1);
});

test('A4: the day turns over at local midnight in Maine, not UTC', () => {
  assert.equal(localDay(new Date('2026-12-04T03:30:00Z'), 'America/New_York'), '2026-12-03');
  assert.equal(localDay(new Date('2026-12-04T05:30:00Z'), 'America/New_York'), '2026-12-04');
});

test('A5: block cost warns at $10, stops at $15; voice stops at 60 minutes', async () => {
  const { store, calls } = createFakeBlobStore();
  const ledger = createTraineeLedger({ store });
  const who = { block: 'B27', pseudonym: 'B27-03' };
  assert.equal((await ledger.charge({ ...who, micros: 9_999_999 })).warning, false);
  assert.equal((await ledger.charge({ ...who, micros: 1 })).warning, true);
  await ledger.charge({ ...who, micros: 5_000_000 });
  await assert.rejects(ledger.charge({ ...who, micros: 1 }), { code: 'trainee_block_cap' });
  await ledger.settle({ ...who, microsDelta: -2_000_000 });
  await ledger.charge({ ...who, micros: 1_000_000 });
  await ledger.charge({ ...who, voiceSeconds: 3_000 });
  await assert.rejects(ledger.charge({ ...who, voiceSeconds: 601 }), { code: 'trainee_voice_cap' });
  await ledger.settle({ ...who, voiceSecondsDelta: -100_000 });
  assert.equal((await ledger.usage(who)).voiceSeconds, 0);
});

test('A4: concurrent charges never pass a cap', async () => {
  const { store, calls } = createFakeBlobStore();
  const ledger = createTraineeLedger({ store });
  const who = { block: 'B27', pseudonym: 'B27-04' };
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => ledger.charge({ ...who, kind: 'voiceStart' })));
  const ok = results.filter((r) => r.status === 'fulfilled').length;
  assert.ok(ok <= DEFAULT_CAPS.daily.voiceStarts);
  assert.equal((await ledger.usage(who)).daily.voiceStarts, ok);
});

test('roster: pseudonyms only, codes printed once, file holds hashes and no codes', () => {
  const { printed, records } = buildRoster({ block: 'B27', count: 3, pepper: PEPPER });
  assert.deepEqual(printed.map((p) => p.pseudonym), ['B27-01', 'B27-02', 'B27-03']);
  const file = JSON.stringify({ records });
  for (const p of printed) assert.ok(!file.includes(normalizeCode(p.code)) && !file.includes(p.code));
  for (const r of records) assert.deepEqual(validateRecord(r), []);
  assert.throws(() => parseArgs(['--block', 'B27', '--count', '0', '--out', 'x.json']), /count/);
  assert.throws(() => parseArgs(['--block', 'B27', '--count', '3']), /--out/);
});

test('R1: practice modules import only Node built-ins and each other', () => {
  for (const name of ['trainee-codes.mjs', 'trainee-ledger.mjs']) {
    const src = readFileSync(new URL(`../netlify/functions/_shared/practice/${name}`, import.meta.url), 'utf8');
    for (const [, spec] of src.matchAll(/^\s*import[^'"]*['"]([^'"]+)['"]/gm)) {
      assert.ok(spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../'), `${name} imports ${spec}`);
    }
  }
});
