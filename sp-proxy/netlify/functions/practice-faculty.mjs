// Faculty review route for Practice sessions: list sessions, read a shared transcript, delete one.
// DECISION: practice-transcripts-opt-in
// DECISION: practice-lives-in-library
//
// Faculty credential only (requirement V1). No CORS, and a request from a learner-site origin is
// refused outright (V4). Off unless PRACTICE_TRANSCRIPTS_ENABLED=true in the production context.

import { timingSafeEqual } from 'node:crypto';
import { getStore } from '@netlify/blobs';

import { readEnv } from './_shared/sp-http.mjs';
import { createTranscriptStore } from './_shared/practice/transcripts.mjs';

export const PRACTICE_STORE_NAME = 'practice';
const MIN_FACULTY_KEY_LENGTH = 24;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function sameSecret(a, b) {
  const x = Buffer.from(String(a ?? ''));
  const y = Buffer.from(String(b ?? ''));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export function facultyConfig(read) {
  const enabled = read('PRACTICE_TRANSCRIPTS_ENABLED') === 'true' && read('CONTEXT') === 'production';
  const facultyKey = read('PRACTICE_FACULTY_KEY') ?? '';
  const others = [read('SP_STUDENT_PASSCODE'), read('SP_OPERATIONS_KEY'), read('SP_REALTIME_PILOT_PASSCODE')].filter(Boolean);
  const keyOk = facultyKey.length >= MIN_FACULTY_KEY_LENGTH && !others.some((o) => sameSecret(o, facultyKey));
  const learnerOrigins = String(read('SP_ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return { enabled, facultyKey, keyOk, learnerOrigins, transcriptKey: read('PRACTICE_TRANSCRIPT_KEY') };
}

export function createFacultyHandler({ readEnv: read, getStore: openStore, clock = () => new Date(), logger = () => {} }) {
  return async function facultyHandler(request) {
    const cfg = facultyConfig(read);
    if (!cfg.enabled) return json({ error: { code: 'disabled' } }, 404);
    if (!cfg.keyOk) return json({ error: { code: 'misconfigured' } }, 503);
    const origin = request.headers.get('origin');
    if (origin && cfg.learnerOrigins.includes(origin)) return json({ error: { code: 'forbidden' } }, 403);
    if (!sameSecret(request.headers.get('x-faculty-key'), cfg.facultyKey)) return json({ error: { code: 'forbidden' } }, 403);

    const url = new URL(request.url);
    const block = url.searchParams.get('block') ?? '';
    const sessionId = url.searchParams.get('session') ?? '';
    const transcripts = createTranscriptStore({
      store: openStore({ name: PRACTICE_STORE_NAME, consistency: 'strong' }),
      key: cfg.transcriptKey,
      clock,
    });
    try {
      if (request.method === 'GET' && url.searchParams.get('op') === 'sessions') {
        return json({ sessions: await transcripts.listSessions(block) });
      }
      if (request.method === 'GET' && url.searchParams.get('op') === 'transcript') {
        const turns = await transcripts.readTranscript({ block, sessionId });
        if (!turns) return json({ error: { code: 'not_shared' } }, 404);
        return json({ turns });
      }
      if (request.method === 'DELETE') {
        await transcripts.deleteTranscript({ block, sessionId });
        return json({ deleted: true });
      }
      return json({ error: { code: 'bad_request' } }, 400);
    } catch (error) {
      try { logger({ event: 'practice_faculty_error', code: 'bad_request' }); } catch { /* logging never changes the outcome */ }
      return json({ error: { code: 'bad_request' } }, 400);
    }
  };
}

let defaultHandler = null;
export default async function handler(request) {
  if (defaultHandler === null) {
    defaultHandler = createFacultyHandler({ readEnv, getStore, logger(e) { console.info(JSON.stringify(e)); } });
  }
  return defaultHandler(request);
}

export const config = Object.freeze({ path: '/api/practice/faculty' });
