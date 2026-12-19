// Opt-in Practice transcripts and the content-free session list.
// DECISION: practice-transcripts-opt-in
//
// Every Practice session leaves one content-free session row (who by pseudonym, which case,
// when, how long, score, flags). Its words are stored ONLY when the trainee ticked "share with
// faculty" for that session: text only, never audio, encrypted with AES-256-GCM, deleted 30 days
// after the block ends (requirements L2 to L6, V2). Turns arrive already screened by the guard,
// so a flagged turn is "[removed]" before it gets here.
//
// Imports: Node built-ins only (R1).

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

// What a trainee is told is stored. Changing STORED_FIELDS without changing CONSENT.version fails
// the consent test (requirement L5).
export const CONSENT = Object.freeze({
  version: 'practice-consent-v1',
  text: 'Practice sessions are fictional. We always keep a record of when you practiced, which case, how long, your score and any safety flags, under a code name, not your name. If you tick "Share with faculty", we also keep the typed words of this session (never audio), encrypted, so your attending can read them. Shared words are deleted 30 days after your block ends. Please never use real patient details.',
  storedFields: Object.freeze({
    session: Object.freeze(['sessionId', 'pseudonym', 'block', 'caseId', 'startedAt', 'durationSeconds', 'score', 'flags', 'shared', 'consentVersion', 'deleteAfter']),
    transcript: Object.freeze(['turns: speaker and text, encrypted']),
  }),
});

export function consentFingerprint(consent = CONSENT) {
  return createHash('sha256').update(JSON.stringify(consent.storedFields)).digest('hex').slice(0, 16);
}

export const RETENTION_DAYS_AFTER_BLOCK = 30;
const SPEAKERS = new Set(['trainee', 'tutor', 'narrator', 'relative-1', 'relative-2', 'patient']);
const MAX_TURNS = 400;
const MAX_TURN_CHARS = 4_000;
const READ = { type: 'json', consistency: 'strong' };

export function deleteAfterFor(blockEndsOn) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(blockEndsOn ?? '')) throw new Error('blockEndsOn must be YYYY-MM-DD');
  const end = Date.parse(`${blockEndsOn}T23:59:59.999Z`);
  return new Date(end + RETENTION_DAYS_AFTER_BLOCK * 86_400_000).toISOString();
}

// Turns are text only. Anything shaped like audio or a file is refused (requirement L6).
export function validateTurns(turns) {
  if (!Array.isArray(turns) || turns.length === 0 || turns.length > MAX_TURNS) throw new Error('turns must be a non-empty list');
  for (const turn of turns) {
    if (!turn || typeof turn !== 'object' || Array.isArray(turn)) throw new Error('each turn must be an object');
    const keys = Object.keys(turn).sort().join(',');
    if (keys !== 'speaker,text') throw new Error('a turn holds only speaker and text');
    if (!SPEAKERS.has(turn.speaker)) throw new Error('unknown speaker');
    if (typeof turn.text !== 'string' || turn.text.length > MAX_TURN_CHARS) throw new Error('turn text must be a short string');
    if (/^data:|^[A-Za-z0-9+/]{400,}={0,2}$/.test(turn.text)) throw new Error('turn text looks like encoded media');
  }
}

function readKey(rawKey) {
  const key = Buffer.from(String(rawKey ?? ''), 'base64');
  if (key.length !== 32) throw new Error('PRACTICE_TRANSCRIPT_KEY must be 32 bytes, base64');
  return key;
}

export function encryptTurns(turns, rawKey, aad) {
  const key = readKey(rawKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(JSON.stringify(turns), 'utf8'), cipher.final()]);
  return { v: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), body: body.toString('base64') };
}

export function decryptTurns(sealed, rawKey, aad) {
  const key = readKey(rawKey);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  const text = Buffer.concat([decipher.update(Buffer.from(sealed.body, 'base64')), decipher.final()]).toString('utf8');
  return JSON.parse(text);
}

const sessionKey = (block, sessionId) => `practice/sessions/${block}/${sessionId}`;
const transcriptKey = (block, sessionId) => `practice/transcripts/${block}/${sessionId}`;
const auditKey = (at) => `practice/audit/${at}-${randomBytes(6).toString('hex')}`;
const SESSION_ID = /^[A-Za-z0-9_-]{16,64}$/;
const SAFE_TOKEN = /^[A-Z0-9][A-Z0-9-]{0,15}$/;

export function createTranscriptStore({ store, key, clock = () => new Date() }) {
  if (!store) throw new Error('store is required');
  async function audit(event) {
    const at = clock().toISOString();
    // Content-free: an action, a block, a session id and a time. Never words, never a name.
    await store.set(auditKey(at), JSON.stringify({ at, ...event }), { onlyIfNew: true });
  }

  // Saves the content-free row always, and the encrypted words only when shared is true.
  async function saveSession({ sessionId, pseudonym, block, caseId, startedAt, durationSeconds, score = null, flags = [], shared = false, blockEndsOn, turns = null }) {
    if (!SESSION_ID.test(sessionId ?? '')) throw new Error('bad sessionId');
    if (!SAFE_TOKEN.test(block ?? '')) throw new Error('bad block');
    const deleteAfter = deleteAfterFor(blockEndsOn);
    const row = {
      sessionId, pseudonym, block, caseId, startedAt, durationSeconds, score,
      flags: [...flags], shared: Boolean(shared), consentVersion: CONSENT.version, deleteAfter,
    };
    if (row.shared) {
      validateTurns(turns);
      const sealed = encryptTurns(turns, key, `${block}/${sessionId}`);
      await store.set(transcriptKey(block, sessionId), JSON.stringify({ sealed, deleteAfter }));
    } else {
      // A re-save as unshared must not leave words from an earlier shared save behind.
      // Delete first, so a failure here leaves the row still saying shared, never the reverse.
      await store.delete(transcriptKey(block, sessionId));
    }
    await store.set(sessionKey(block, sessionId), JSON.stringify(row));
    return row;
  }

  async function listSessions(block) {
    if (!SAFE_TOKEN.test(block ?? '')) throw new Error('bad block');
    const { blobs = [] } = await store.list({ prefix: `practice/sessions/${block}/` });
    const rows = [];
    for (const { key: k } of blobs) {
      const hit = await store.getWithMetadata(k, READ);
      if (hit?.data) rows.push(hit.data);
    }
    return rows.sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
  }

  // Returns the words of a shared session, or null for an unshared or deleted one (V2).
  async function readTranscript({ block, sessionId }) {
    if (!SAFE_TOKEN.test(block ?? '') || !SESSION_ID.test(sessionId ?? '')) throw new Error('bad request');
    // The session row must also say shared: words never outlive an unshare (V2).
    const row = await store.getWithMetadata(sessionKey(block, sessionId), READ);
    if (row?.data?.shared !== true) return null;
    const hit = await store.getWithMetadata(transcriptKey(block, sessionId), READ);
    if (!hit?.data?.sealed) return null;
    await audit({ action: 'read', block, sessionId });
    return decryptTurns(hit.data.sealed, key, `${block}/${sessionId}`);
  }

  async function deleteTranscript({ block, sessionId, reason = 'faculty' }) {
    if (!SAFE_TOKEN.test(block ?? '') || !SESSION_ID.test(sessionId ?? '')) throw new Error('bad request');
    await store.delete(transcriptKey(block, sessionId));
    const row = await store.getWithMetadata(sessionKey(block, sessionId), READ);
    if (row?.data) await store.set(sessionKey(block, sessionId), JSON.stringify({ ...row.data, shared: false }));
    await audit({ action: 'delete', reason, block, sessionId });
    return true;
  }

  // Deletes every transcript past its deleteAfter (requirement L4). Session rows stay.
  async function purgeExpired() {
    const now = clock().getTime();
    const { blobs = [] } = await store.list({ prefix: 'practice/transcripts/' });
    let deleted = 0;
    for (const { key: k } of blobs) {
      const hit = await store.getWithMetadata(k, READ);
      const due = Date.parse(hit?.data?.deleteAfter ?? '');
      if (!Number.isNaN(due) && due <= now) {
        const [, , block, sessionId] = k.split('/');
        await deleteTranscript({ block, sessionId, reason: 'retention' });
        deleted += 1;
      }
    }
    return { deleted };
  }

  return { saveSession, listSessions, readTranscript, deleteTranscript, purgeExpired };
}
