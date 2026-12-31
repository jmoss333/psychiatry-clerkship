// Practice routes: opt-in transcripts (L2-L6) and the faculty view (V1-V4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { CONSENT, consentFingerprint, createTranscriptStore, deleteAfterFor, validateTurns } from '../netlify/functions/_shared/practice/transcripts.mjs';
import { createFacultyHandler } from '../netlify/functions/practice-faculty.mjs';
import { createPurgeHandler } from '../netlify/functions/practice-transcript-purge.mjs';

// A small in-memory Blobs store with list and delete (the shared fake has neither).
function memoryStore() {
  const data = new Map();
  return {
    data,
    async getWithMetadata(key) { return data.has(key) ? { data: JSON.parse(data.get(key)), etag: 'e' } : null; },
    async set(key, value, options = {}) {
      if (options.onlyIfNew && data.has(key)) return { modified: false };
      data.set(key, value); return { modified: true, etag: 'e' };
    },
    async delete(key) { data.delete(key); },
    async list({ prefix = '' } = {}) { return { blobs: [...data.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }; },
  };
}

const KEY = randomBytes(32).toString('base64');
const FIXTURE = 'Glen, would a lock box at your brother\'s house work for now?';
const turns = [{ speaker: 'trainee', text: FIXTURE }, { speaker: 'relative-2', text: 'Maybe. I need to think about it.' }];
const base = { pseudonym: 'B27-03', block: 'B27', caseId: 'family_marsh_001', startedAt: '2026-12-10T15:00:00Z', durationSeconds: 600, score: 15, flags: [], blockEndsOn: '2026-12-31' };
const sid = (n) => `session-${String(n).padStart(12, '0')}`;

test('L5: the consent text and stored fields are pinned to the consent version', () => {
  // Changing what is stored must change CONSENT.version. Update BOTH lines below together.
  assert.equal(CONSENT.version, 'practice-consent-v1');
  assert.equal(consentFingerprint(), consentFingerprint(CONSENT));
  assert.equal(consentFingerprint(), '9873a81fa514fd14');
  assert.match(CONSENT.text, /never audio/);
  assert.match(CONSENT.text, /30 days after your block ends/);
});

test('L2: unshared sessions store a content-free row and no words; shared ones store one encrypted object', async () => {
  const mem = memoryStore();
  const t = createTranscriptStore({ store: mem, key: KEY });
  await t.saveSession({ ...base, sessionId: sid(1), shared: false, turns });
  assert.equal([...mem.data.keys()].filter((k) => k.startsWith('practice/transcripts/')).length, 0);
  assert.ok(![...mem.data.values()].join('\n').includes('lock box'));
  await t.saveSession({ ...base, sessionId: sid(2), shared: true, turns });
  assert.equal([...mem.data.keys()].filter((k) => k.startsWith('practice/transcripts/')).length, 1);
});

test('L3: stored bytes hold no plaintext; the key and the session id are both needed to read', async () => {
  const mem = memoryStore();
  const t = createTranscriptStore({ store: mem, key: KEY });
  await t.saveSession({ ...base, sessionId: sid(3), shared: true, turns });
  const raw = [...mem.data.values()].join('\n');
  assert.ok(!raw.includes('lock box') && !raw.includes('think about it'));
  assert.deepEqual(await t.readTranscript({ block: 'B27', sessionId: sid(3) }), turns);
  const other = createTranscriptStore({ store: mem, key: randomBytes(32).toString('base64') });
  await assert.rejects(other.readTranscript({ block: 'B27', sessionId: sid(3) }));
  // A ciphertext moved to another shared session id fails authentication.
  await t.saveSession({ ...base, sessionId: sid(4), shared: true, turns: [{ speaker: 'trainee', text: 'Hello.' }] });
  mem.data.set(`practice/transcripts/B27/${sid(4)}`, mem.data.get(`practice/transcripts/B27/${sid(3)}`));
  await assert.rejects(t.readTranscript({ block: 'B27', sessionId: sid(4) }));
});

test('L4: purge deletes words 30 days after the block ends and keeps the score rows', async () => {
  const mem = memoryStore();
  let now = new Date('2027-01-29T12:00:00Z');
  const t = createTranscriptStore({ store: mem, key: KEY, clock: () => now });
  await t.saveSession({ ...base, sessionId: sid(5), shared: true, turns });
  assert.equal(deleteAfterFor('2026-12-31'), '2027-01-30T23:59:59.999Z');
  assert.deepEqual(await t.purgeExpired(), { deleted: 0 });
  now = new Date('2027-01-31T00:00:00Z');
  const purge = createPurgeHandler({ readEnv: (n) => (n === 'PRACTICE_TRANSCRIPT_KEY' ? KEY : undefined), getStore: () => mem, clock: () => now });
  const res = await purge();
  assert.deepEqual(await res.json(), { deleted: 1 });
  assert.equal([...mem.data.keys()].filter((k) => k.startsWith('practice/transcripts/')).length, 0);
  const rows = await t.listSessions('B27');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].shared, false);
  assert.equal(rows[0].score, 15);
});

test('L6: turns are text only; audio-shaped or extra fields are refused', () => {
  assert.throws(() => validateTurns([{ speaker: 'trainee', text: 'hi', audio: 'x' }]), /only speaker and text/);
  assert.throws(() => validateTurns([{ speaker: 'trainee', text: 'data:audio/wav;base64,AAAA' }]), /media/);
  assert.throws(() => validateTurns([{ speaker: 'trainee', text: 'A'.repeat(500) }]), /media/);
  assert.throws(() => validateTurns([{ speaker: 'stranger', text: 'hi' }]), /speaker/);
  assert.throws(() => validateTurns([]), /non-empty/);
});

function env(overrides = {}) {
  const values = {
    PRACTICE_TRANSCRIPTS_ENABLED: 'true', CONTEXT: 'production',
    PRACTICE_FACULTY_KEY: 'faculty-key-0123456789-abcdef', PRACTICE_TRANSCRIPT_KEY: KEY,
    SP_STUDENT_PASSCODE: 'learner-passcode', SP_OPERATIONS_KEY: 'operations-key-0123456789',
    SP_ALLOWED_ORIGINS: 'https://une-ms3-psychiatry.netlify.app,https://mmc-psychiatry-residents-sanford.netlify.app',
    ...overrides,
  };
  return (name) => values[name];
}
const req = (path, headers = {}, method = 'GET') => new Request(`https://proxy.example${path}`, { method, headers });

test('V1, V4: faculty key only; trainee, learner passcode, operations key and learner origins refused', async () => {
  const mem = memoryStore();
  await createTranscriptStore({ store: mem, key: KEY }).saveSession({ ...base, sessionId: sid(6), shared: false });
  const h = createFacultyHandler({ readEnv: env(), getStore: () => mem });
  const ok = await h(req('/api/practice/faculty?op=sessions&block=B27', { 'x-faculty-key': 'faculty-key-0123456789-abcdef' }));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('access-control-allow-origin'), null);
  assert.equal((await ok.json()).sessions.length, 1);
  for (const key of ['learner-passcode', 'operations-key-0123456789', 'ABCD-EFGH-JKMN', '']) {
    assert.equal((await h(req('/api/practice/faculty?op=sessions&block=B27', { 'x-faculty-key': key }))).status, 403);
  }
  for (const origin of ['https://une-ms3-psychiatry.netlify.app', 'https://mmc-psychiatry-residents-sanford.netlify.app']) {
    const r = await h(req('/api/practice/faculty?op=sessions&block=B27', { 'x-faculty-key': 'faculty-key-0123456789-abcdef', origin }));
    assert.equal(r.status, 403);
  }
});

test('V1: off by default, off outside production, and refuses a faculty key that reuses another credential', async () => {
  const mem = memoryStore();
  const call = (read) => createFacultyHandler({ readEnv: read, getStore: () => mem })(req('/api/practice/faculty?op=sessions&block=B27', { 'x-faculty-key': 'faculty-key-0123456789-abcdef' }));
  assert.equal((await call(env({ PRACTICE_TRANSCRIPTS_ENABLED: undefined }))).status, 404);
  assert.equal((await call(env({ CONTEXT: 'deploy-preview' }))).status, 404);
  assert.equal((await call(env({ SP_OPERATIONS_KEY: 'faculty-key-0123456789-abcdef' }))).status, 503);
  assert.equal((await call(env({ PRACTICE_FACULTY_KEY: 'short' }))).status, 503);
});

test('V2, V3: words only for shared sessions; delete now keeps the score row and an audit row without words', async () => {
  const mem = memoryStore();
  const t = createTranscriptStore({ store: mem, key: KEY });
  await t.saveSession({ ...base, sessionId: sid(7), shared: false });
  await t.saveSession({ ...base, sessionId: sid(8), shared: true, turns });
  const h = createFacultyHandler({ readEnv: env(), getStore: () => mem });
  const auth = { 'x-faculty-key': 'faculty-key-0123456789-abcdef' };
  assert.equal((await h(req(`/api/practice/faculty?op=transcript&block=B27&session=${sid(7)}`, auth))).status, 404);
  const read = await h(req(`/api/practice/faculty?op=transcript&block=B27&session=${sid(8)}`, auth));
  assert.deepEqual((await read.json()).turns, turns);
  assert.equal((await h(req(`/api/practice/faculty?block=B27&session=${sid(8)}`, auth, 'DELETE'))).status, 200);
  assert.equal(mem.data.has(`practice/transcripts/B27/${sid(8)}`), false);
  const audit = [...mem.data.entries()].filter(([k]) => k.startsWith('practice/audit/')).map(([, v]) => v).join('\n');
  assert.match(audit, /"action":"delete"/);
  assert.ok(!audit.includes('lock box'));
  assert.equal((await t.listSessions('B27')).length, 2);
});

test('V2: re-saving a shared session as unshared deletes its words and reads return nothing', async () => {
  const mem = memoryStore();
  const t = createTranscriptStore({ store: mem, key: KEY });
  await t.saveSession({ ...base, sessionId: sid(9), shared: true, turns });
  assert.deepEqual(await t.readTranscript({ block: 'B27', sessionId: sid(9) }), turns);
  await t.saveSession({ ...base, sessionId: sid(9), shared: false });
  assert.equal(mem.data.has(`practice/transcripts/B27/${sid(9)}`), false);
  assert.equal((await t.listSessions('B27')).find((r) => r.sessionId === sid(9)).shared, false);
  assert.equal(await t.readTranscript({ block: 'B27', sessionId: sid(9) }), null);
});

test('V2: a stray transcript under an unshared row is never returned', async () => {
  const mem = memoryStore();
  const t = createTranscriptStore({ store: mem, key: KEY });
  await t.saveSession({ ...base, sessionId: sid(10), shared: true, turns });
  const sealed = mem.data.get(`practice/transcripts/B27/${sid(10)}`);
  await t.saveSession({ ...base, sessionId: sid(10), shared: false });
  mem.data.set(`practice/transcripts/B27/${sid(10)}`, sealed);
  assert.equal(await t.readTranscript({ block: 'B27', sessionId: sid(10) }), null);
});

test('V4: the faculty page stores nothing in the browser and sends the key only to its own origin', () => {
  const html = readFileSync(new URL('../practice/faculty.html', import.meta.url), 'utf8');
  assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie/.test(html));
  assert.ok(!/https?:\/\//.test(html.replace(/<!doctype[^>]*>/i, '')), 'no absolute URLs in the page');
});
