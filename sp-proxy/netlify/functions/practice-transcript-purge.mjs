// Daily deletion of shared Practice transcripts 30 days after their block ends (requirement L4).
// DECISION: practice-transcripts-opt-in
// Runs whether or not the faculty route is enabled, so turning the feature off never strands
// words past their date. Session rows (content-free) are kept.

import { getStore } from '@netlify/blobs';

import { readEnv } from './_shared/sp-http.mjs';
import { createTranscriptStore } from './_shared/practice/transcripts.mjs';
import { PRACTICE_STORE_NAME } from './practice-faculty.mjs';

export function createPurgeHandler({ readEnv: read, getStore: openStore, clock = () => new Date(), logger = () => {} }) {
  return async function purgeHandler() {
    const transcripts = createTranscriptStore({
      store: openStore({ name: PRACTICE_STORE_NAME, consistency: 'strong' }),
      key: read('PRACTICE_TRANSCRIPT_KEY'),
      clock,
    });
    try {
      const { deleted } = await transcripts.purgeExpired();
      try { logger({ event: 'practice_transcript_purge', deleted }); } catch { /* ignore */ }
      return new Response(JSON.stringify({ deleted }), { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    } catch {
      try { logger({ event: 'practice_transcript_purge_failed' }); } catch { /* ignore */ }
      return new Response(JSON.stringify({ error: { code: 'purge_failed' } }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    }
  };
}

let defaultHandler = null;
export default async function handler(request) {
  if (defaultHandler === null) {
    defaultHandler = createPurgeHandler({ readEnv, getStore, logger(e) { console.info(JSON.stringify(e)); } });
  }
  return defaultHandler(request);
}

export const config = { schedule: '17 8 * * *' };
