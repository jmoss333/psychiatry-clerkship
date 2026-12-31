// Personal practice codes for the trainee Practice routes.
// DECISION: practice-trainee-codes
// DECISION: practice-lives-in-library
//
// A trainee signs in with a code handed out in person. The server keeps only a keyed hash of
// the code and a pseudonym (for example B27-03). It never sees a name: the name-to-pseudonym
// key is kept by faculty, off any server. The shared learner passcode of the Interview Room is
// untouched by this module (decision passcode-fixed).
//
// Imports: Node built-ins only, so the folder can move to ClerkshipOS unchanged (R1).

import { createHmac, randomBytes as nodeRandomBytes, timingSafeEqual } from 'node:crypto';

// Crockford base32 without I, L, O, U: easy to read aloud and to type.
export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const CODE_LENGTH = 12; // 60 bits
export const ROLES = Object.freeze(['trainee', 'faculty']);
// Pseudonyms are short uppercase tokens. Lowercase letters and spaces are refused so a real
// name cannot be stored as one by accident (requirement A1).
export const PSEUDONYM_PATTERN = /^[A-Z0-9]{1,6}(?:-[A-Z0-9]{1,6}){0,2}$/;
export const BLOCK_PATTERN = /^[A-Z0-9][A-Z0-9-]{0,15}$/;
export const RECORD_KEYS = Object.freeze(['pseudonym', 'codeHash', 'block', 'role', 'revoked', 'issuedAt']);
const MIN_PEPPER_LENGTH = 32;

export function normalizeCode(input) {
  if (typeof input !== 'string') return '';
  return input.toUpperCase().replace(/[\s-]/g, '');
}

export function isWellFormedCode(input) {
  const code = normalizeCode(input);
  if (code.length !== CODE_LENGTH) return false;
  for (const ch of code) if (!CODE_ALPHABET.includes(ch)) return false;
  return true;
}

export function formatCode(code) {
  const c = normalizeCode(code);
  return `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8, 12)}`;
}

export function generateCode(randomBytes = nodeRandomBytes) {
  // Rejection-free: 32 symbols, so each 5-bit slice maps to exactly one symbol.
  const bytes = randomBytes(CODE_LENGTH);
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) out += CODE_ALPHABET.charAt(bytes[i] & 31);
  return formatCode(out);
}

function requirePepper(pepper) {
  if (typeof pepper !== 'string' || pepper.length < MIN_PEPPER_LENGTH) {
    throw new Error(`practice code pepper must be a string of at least ${MIN_PEPPER_LENGTH} characters`);
  }
}

// Keyed hash (HMAC-SHA-256 with a server-only secret). A keyed hash lets the server find a
// record without storing the code, and a stolen store cannot be brute-forced without the key.
export function hashCode(code, pepper) {
  requirePepper(pepper);
  if (!isWellFormedCode(code)) throw new Error('malformed practice code');
  return createHmac('sha256', pepper).update(`practice-code:v1:${normalizeCode(code)}`).digest('hex');
}

export function validateRecord(record) {
  const errors = [];
  if (!record || typeof record !== 'object' || Array.isArray(record)) return ['record must be an object'];
  for (const key of Object.keys(record)) if (!RECORD_KEYS.includes(key)) errors.push(`unexpected field ${key}`);
  if (!PSEUDONYM_PATTERN.test(record.pseudonym ?? '')) errors.push('pseudonym must be a short uppercase token');
  if (!/^[0-9a-f]{64}$/.test(record.codeHash ?? '')) errors.push('codeHash must be 64 hex characters');
  if (!BLOCK_PATTERN.test(record.block ?? '')) errors.push('block must be a short uppercase token');
  if (!ROLES.includes(record.role)) errors.push(`role must be one of ${ROLES.join(', ')}`);
  if (typeof record.revoked !== 'boolean') errors.push('revoked must be a boolean');
  if (typeof record.issuedAt !== 'string' || Number.isNaN(Date.parse(record.issuedAt))) errors.push('issuedAt must be an ISO date');
  return errors;
}

export function issueCode({ pseudonym, block, role = 'trainee', pepper, now = new Date(), randomBytes } = {}) {
  const code = generateCode(randomBytes);
  const record = {
    pseudonym,
    codeHash: hashCode(code, pepper),
    block,
    role,
    revoked: false,
    issuedAt: now.toISOString(),
  };
  const errors = validateRecord(record);
  if (errors.length) throw new Error(`invalid practice code record: ${errors.join('; ')}`);
  return { code, record };
}

const hashKey = (hash) => `practice/trainee/by-hash/${hash}`;
const pseudonymKey = (block, pseudonym) => `practice/trainee/by-pseudonym/${block}/${pseudonym}`;
const READ = { type: 'json', consistency: 'strong' };

// store: the Netlify Blobs interface the proxy already uses (getWithMetadata / set with
// onlyIfNew / onlyIfMatch). Tests pass the fake store from tests/helpers.
export function createTraineeDirectory({ store, pepper }) {
  requirePepper(pepper);
  if (!store) throw new Error('store is required');

  // The pseudonym pointer is the commit record: it is claimed first, and lookup() accepts a
  // code only when the pointer names that code's hash. A registration that fails part way can
  // therefore never leave a code that authenticates but cannot be revoked.
  async function register(record) {
    const errors = validateRecord(record);
    if (errors.length) throw new Error(`invalid practice code record: ${errors.join('; ')}`);
    const existing = await store.getWithMetadata(hashKey(record.codeHash), READ);
    if (existing?.data) throw new Error('a record with this code already exists');
    const byName = await store.set(
      pseudonymKey(record.block, record.pseudonym),
      JSON.stringify({ codeHash: record.codeHash }),
      { onlyIfNew: true },
    );
    if (!byName?.modified) throw new Error(`pseudonym ${record.pseudonym} already has a code in block ${record.block}`);
    const byHash = await store.set(hashKey(record.codeHash), JSON.stringify(record), { onlyIfNew: true });
    if (!byHash?.modified) throw new Error('a record with this code already exists');
    return record;
  }

  // Returns the record for a live code, or null. Never says which part failed.
  async function lookup(rawCode) {
    if (!isWellFormedCode(rawCode)) return null;
    const hash = hashCode(rawCode, pepper);
    const hit = await store.getWithMetadata(hashKey(hash), READ);
    const record = hit?.data;
    if (!record || validateRecord(record).length) return null;
    const a = Buffer.from(record.codeHash, 'hex');
    const b = Buffer.from(hash, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    if (record.revoked) return null;
    const pointer = await store.getWithMetadata(pseudonymKey(record.block, record.pseudonym), READ);
    if (pointer?.data?.codeHash !== hash) return null; // not the committed code for this pseudonym
    return { pseudonym: record.pseudonym, block: record.block, role: record.role };
  }

  // Revokes one pseudonym's code in one block. Other codes are untouched (requirement A3).
  async function revoke({ block, pseudonym }) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const pointer = await store.getWithMetadata(pseudonymKey(block, pseudonym), READ);
      const hash = pointer?.data?.codeHash;
      if (!hash) return false;
      const current = await store.getWithMetadata(hashKey(hash), READ);
      if (!current?.data) return false;
      if (current.data.revoked) return true;
      const next = { ...current.data, revoked: true };
      const result = await store.set(hashKey(hash), JSON.stringify(next), { onlyIfMatch: current.etag });
      if (result?.modified) return true;
    }
    throw new Error('could not revoke after 5 attempts');
  }

  return { register, lookup, revoke };
}
