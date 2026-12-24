import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { operationalError } from './sp-http.mjs';

const TTL_MS = 30 * 60 * 1000;
const TOKEN = /^1\.([1-9]\d{0,15})\.([A-Za-z0-9_-]{43})$/;

function unavailable() {
  return operationalError(503, 'transcript_receipt_unavailable', 'The Interview Room cannot verify this encounter right now.');
}

function invalid() {
  return operationalError(409, 'invalid_transcript_receipt', 'This live encounter could not be verified. Start a new live encounter.');
}

export function createTranscriptReceiptCodec({ secret, clock = Date.now } = {}) {
  if (typeof secret !== 'string' || Buffer.byteLength(secret) < 32 || typeof clock !== 'function') throw unavailable();
  const key = hkdfSync('sha256', secret, 'sp-transcript', 'sp-text-receipt-v1', 32);

  function now() {
    const time = clock();
    if (!Number.isSafeInteger(time) || time < 0 || !Number.isSafeInteger(time + TTL_MS)) throw unavailable();
    return time;
  }

  // Binding and turns are constructed from already validated server inputs.
  // Sign the ordered pairs so property enumeration and JSON wire spelling
  // cannot change the meaning, while any dialogue change invalidates the MAC.
  function mac({ binding, turns }, expiresAt) {
    return createHmac('sha256', key).update(JSON.stringify([
      expiresAt, binding, turns.map(({ me, pt }) => [me, pt]),
    ])).digest();
  }

  function issue(context, expiresAt = now() + TTL_MS) {
    return `1.${expiresAt}.${mac(context, expiresAt).toString('base64url')}`;
  }

  function verify(token, context) {
    const parts = typeof token === 'string' && TOKEN.exec(token);
    if (!parts || parts[0] !== token) throw invalid();
    const expiresAt = Number(parts[1]);
    const time = now();
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= time || expiresAt > time + TTL_MS) throw invalid();
    const presented = Buffer.from(parts[2], 'base64url');
    if (presented.toString('base64url') !== parts[2] || !timingSafeEqual(presented, mac(context, expiresAt))) throw invalid();
    return expiresAt;
  }

  return Object.freeze({ issue, verify });
}
