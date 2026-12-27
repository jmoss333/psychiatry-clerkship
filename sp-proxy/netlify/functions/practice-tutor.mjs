// Socratic tutor route: POST /api/practice/tutor.
// DECISION: practice-tutor-attested-pages
// DECISION: practice-trainee-codes
// DECISION: practice-lives-in-library
//
// Off unless PRACTICE_TUTOR_ENABLED=true in the production context (spec section 3), and then
// still refused (503) until every setting below is present. A learner page calls it from an
// allowed origin with a personal practice code in x-practice-code; the shared learner passcode
// does not open it. The key stays in this site's environment (K1, K2); the browser gets text.
//
// Settings: PRACTICE_CODE_PEPPER (as for the codes), PRACTICE_TUTOR_MODEL (the pinned model id;
// no default, decision practice-new-pins-only), PRACTICE_TUTOR_PRICE_IN and
// PRACTICE_TUTOR_PRICE_OUT (integer micro-dollars per million tokens, so the trainee ledger can
// count spend), ANTHROPIC_API_KEY and SP_ALLOWED_ORIGINS.

import { getStore } from '@netlify/blobs';

import { readEnv } from './_shared/sp-http.mjs';
import { createTraineeDirectory } from './_shared/practice/trainee-codes.mjs';
import { createRotationLedger } from './_shared/practice/rotation-ledger.mjs';
import { createTraineeLedger } from './_shared/practice/trainee-ledger.mjs';
import { ModelNotSentError, TutorInputError, createTutor } from './_shared/practice/tutor.mjs';
import { renderTutorPrompt } from './_shared/practice/tutor-prompt.mjs';
import { createAnthropicProvider } from './sp.mjs';
import pageSet from '../../practice/tutor-pages.json' with { type: 'json' };
import crisisResources from '../../../crisis_resources.json' with { type: 'json' };

export const PRACTICE_STORE_NAME = 'practice';
const MAX_BODY_BYTES = 8_192;
const MODEL_ID = /^[a-z0-9][a-z0-9.-]{2,80}$/;

export function tutorConfig(read) {
  const enabled = read('PRACTICE_TUTOR_ENABLED') === 'true' && read('CONTEXT') === 'production';
  const origins = String(read('SP_ALLOWED_ORIGINS') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const priceIn = Number(read('PRACTICE_TUTOR_PRICE_IN'));
  const priceOut = Number(read('PRACTICE_TUTOR_PRICE_OUT'));
  const model = String(read('PRACTICE_TUTOR_MODEL') ?? '');
  const pepper = read('PRACTICE_CODE_PEPPER') ?? '';
  const configured = MODEL_ID.test(model)
    && Number.isSafeInteger(priceIn) && priceIn > 0
    && Number.isSafeInteger(priceOut) && priceOut > 0
    && pepper.length >= 32
    && origins.length > 0 && !origins.includes('*');
  return { enabled, configured, origins, model, pepper, price: { inputMicrosPerMTok: priceIn, outputMicrosPerMTok: priceOut } };
}

function respond(body, status, origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };
  if (origin) {
    Object.assign(headers, {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, x-practice-code',
      Vary: 'Origin',
    });
  }
  return new Response(body === null ? null : JSON.stringify(body), { status, headers });
}

export function anthropicModelCall({ provider, model }) {
  return async function callModel({ system, user, maxTokens }) {
    const body = JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] });
    let client;
    try {
      client = await provider.prepare();
    } catch {
      // No key or no provider: nothing was sent, so the turn gives its booking back.
      throw new ModelNotSentError('provider not ready');
    }
    return client.call({ bodyBytes: new TextEncoder().encode(body) });
  };
}

// deps: readEnv, getStore, callModel (optional: built from the provider when absent), logger.
export function createTutorHandler({ readEnv: read, getStore: openStore, callModel = null, provider = null, clock = () => new Date(), logger = () => {}, pages = pageSet, crisis = crisisResources }) {
  let tutor = null;
  return async function tutorHandler(request) {
    const cfg = tutorConfig(read);
    if (!cfg.enabled) return respond({ error: { code: 'disabled' } }, 404, null);
    const origin = request.headers.get('origin') ?? '';
    if (!origin || !cfg.origins.includes(origin)) return respond({ error: { code: 'origin_not_allowed' } }, 403, null);
    if (request.method === 'OPTIONS') return respond(null, 204, origin);
    if (request.method !== 'POST') return respond({ error: { code: 'method_not_allowed' } }, 405, origin);
    if (!cfg.configured) return respond({ error: { code: 'misconfigured' } }, 503, origin);

    const store = openStore({ name: PRACTICE_STORE_NAME, consistency: 'strong' });
    const identity = await createTraineeDirectory({ store, pepper: cfg.pepper }).lookup(request.headers.get('x-practice-code') ?? '');
    if (!identity) return respond({ error: { code: 'unauthorized' } }, 401, origin);

    let body;
    try {
      const text = await request.text();
      if (Buffer.byteLength(text) > MAX_BODY_BYTES) return respond({ error: { code: 'too_large' } }, 413, origin);
      body = JSON.parse(text);
    } catch {
      return respond({ error: { code: 'bad_request' } }, 400, origin);
    }

    if (tutor === null) {
      let systemPrompt;
      try {
        systemPrompt = renderTutorPrompt(crisis);
      } catch {
        // A crisis number changed since the sign-off: closed until the prompt is signed again.
        try { logger({ event: 'practice_tutor_error', code: 'prompt_not_signed' }); } catch { /* never changes the outcome */ }
        return respond({ error: { code: 'misconfigured' } }, 503, origin);
      }
      tutor = createTutor({
        systemPrompt,
        callModel: callModel ?? anthropicModelCall({ provider, model: cfg.model }),
        pageSet: pages,
        ledger: createTraineeLedger({ store, clock }),
        rotation: createRotationLedger({ store }),
        price: cfg.price,
        logger,
      });
    }
    try {
      const out = await tutor.turn({ identity, body });
      return respond(out.body, out.status, origin);
    } catch (error) {
      if (error instanceof TutorInputError) return respond({ error: { code: error.code } }, 400, origin);
      try { logger({ event: 'practice_tutor_error', code: 'internal' }); } catch { /* logging never changes the outcome */ }
      return respond({ error: { code: 'internal_error' } }, 500, origin);
    }
  };
}

let defaultHandler = null;
export default async function handler(request) {
  if (defaultHandler === null) {
    defaultHandler = createTutorHandler({
      readEnv,
      getStore,
      provider: createAnthropicProvider({ fetchImpl: globalThis.fetch, readApiKey: () => readEnv('ANTHROPIC_API_KEY') }),
      logger(e) { console.info(JSON.stringify(e)); },
    });
  }
  return defaultHandler(request);
}

export const config = Object.freeze({
  path: '/api/practice/tutor',
  rateLimit: Object.freeze({ windowLimit: 20, windowSize: 60, aggregateBy: Object.freeze(['ip', 'domain']) }),
});
