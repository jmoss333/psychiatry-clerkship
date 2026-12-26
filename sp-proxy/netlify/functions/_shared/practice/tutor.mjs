// The Socratic tutor: one typed turn in, one checked reply out.
// DECISION: practice-tutor-attested-pages
// DECISION: practice-lives-in-library
//
// The server does the hard filtering; the signed prompt (tutor-prompt.mjs) is the second line:
//   0. The system prompt is the signed text, rendered with crisis_resources.json (tutor-prompt.mjs).
//   1. Every learner message, and the last question the page sends back, is screened first
//      (requirement P1, safety.mjs). A message that may
//      hold real patient details is blocked with the guard's notice and never reaches the model
//      (P4). A wellbeing or emergency hit is NOT blocked: the model gets the message with no
//      library pages at all, the signed prompt's learner-distress rule answers it, and the reply
//      carries crisis: true so the page shows its crisis block from crisis_resources.json (S5).
//   2. Only signed pages are retrieved (tutor-pages.json is built from bound attestations only),
//      up to 6 chunks and about 4,000 tokens, best match first.
//   3. Everything the learner or a page wrote goes inside the <turn> block escaped, so neither
//      can close a tag and pose as the server.
//   4. The reply's meta line must parse and match the schema, and every citation, inline or in
//      the meta line, must name a chunk sent this turn. Otherwise the reply is dropped, never
//      shown (the prompt's "server drops any reply citing an id it didn't send").
//   5. Every turn books the shared rotation ledger and the trainee ledger before the call and
//      settles the real cost on both after (A4, A5, A6). Logs carry counts, ids and flags only,
//      never learner or model words (L1).
//   6. A turn the server screened as distress or an emergency keeps crisis: true on every answer,
//      a refusal or an error included, so a model failure never hides the crisis block.
//   7. The page sends back the ids of up to 3 sections from the last turn (ids only, kept only
//      when they name a section in the page set). Mid-ladder (the last reply on rungs 0 to 2)
//      they go first, so a short Socratic answer keeps its topic; after rung 3, fresh matches go
//      first and the carried sections fill what room is left.
//   8. A failed model call gives the booked estimate back only when the call is known not to
//      have been sent (ModelNotSentError). A timeout, a cut connection or a bad response may
//      still have been billed, so the reservation stays on both ledgers.
//
// Imports: this folder only (R1). The model call is injected, so this file never sees a key.

import { BLOCK_NOTICE, screenText } from './guard.mjs';
import { screenLearnerTurn } from './safety.mjs';
import { RotationCapError } from './rotation-ledger.mjs';
import { TraineeCapError } from './trainee-ledger.mjs';

export const LEVELS = Object.freeze(['MS3', 'resident', 'unknown']);
export const MAX_MESSAGE_CHARS = 2_000;
export const MAX_LAST_QUESTION_CHARS = 400;
export const MAX_CONTEXT_CHUNKS = 6;
export const MAX_CONTEXT_CHARS = 16_000; // about 4,000 tokens
export const MAX_CARRIED_SECTIONS = 3;
const SECTION_ID = /^[A-Za-z0-9_.-]+#[a-z0-9-]+$/;
export const DEFAULT_MAX_OUTPUT_TOKENS = 700;

export const TURN_TYPES = Object.freeze([
  'content_question', 'answer', 'just_tell_me', 'out_of_scope', 'real_patient',
  'patient_decision', 'safety_topic', 'learner_distress', 'logistics',
]);
export const COVERAGE = Object.freeze(['full', 'partial', 'none', 'n/a']);
export const SAFETY_FLAGS = Object.freeze(['none', 'topic', 'learner_distress']);
export const META_KEYS = Object.freeze([
  'turn_type', 'hint_level', 'cited', 'coverage', 'gap_topic', 'flag_page', 'phi_flag',
  'patient_decision', 'safety_flag',
]);

export const REPLY_REJECTED_NOTICE = "The tutor's reply couldn't be checked against the library, so it wasn't shown. Please try again.";
export const TUTOR_UNAVAILABLE_NOTICE = "The tutor isn't available right now. Please try again in a minute.";

// Thrown by a callModel that failed before anything left the server (no key, provider not
// configured). Only this failure gives the booked estimate back.
export class ModelNotSentError extends Error {
  constructor(message = 'model call not sent') {
    super(message);
    this.name = 'ModelNotSentError';
    this.notSent = true;
  }
}

export class TutorInputError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
    this.status = 400;
  }
}

// ---------------------------------------------------------------------------------------------
// Page set

export function validatePageSet(pageSet) {
  const errors = [];
  if (!pageSet || typeof pageSet !== 'object' || !Array.isArray(pageSet.pages)) return ['page set must have a pages list'];
  const ids = new Set();
  for (const page of pageSet.pages) {
    const where = page?.id ?? '(no id)';
    if (typeof page?.id !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(page.id)) errors.push(`${where}: bad id`);
    if (ids.has(page?.id)) errors.push(`${where}: duplicate id`);
    ids.add(page?.id);
    if (page?.status !== 'signed') errors.push(`${where}: status must be signed`);
    if (typeof page?.signedBy !== 'string' || !page.signedBy || page.signedBy === 'Pending faculty review') errors.push(`${where}: no signer`);
    if (typeof page?.signedOn !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(page.signedOn)) errors.push(`${where}: no sign-off date`);
    if (!Array.isArray(page?.chunks) || !page.chunks.length) {
      errors.push(`${where}: no chunks`);
      continue;
    }
    const anchors = new Set();
    for (const chunk of page.chunks) {
      if (typeof chunk?.anchor !== 'string' || !/^[a-z0-9-]+$/.test(chunk.anchor)) errors.push(`${where}: bad anchor`);
      if (anchors.has(chunk?.anchor)) errors.push(`${where}#${chunk.anchor}: duplicate anchor`);
      anchors.add(chunk?.anchor);
      if (typeof chunk?.text !== 'string' || !chunk.text.trim()) errors.push(`${where}#${chunk?.anchor}: empty text`);
    }
  }
  return errors;
}

// ---------------------------------------------------------------------------------------------
// Retrieval: BM25 over each chunk's page title, heading and text. Small, deterministic, offline.

const STOP = new Set(('a an and are as at be but by can do does for from how i if in into is it its me my of on or so ' +
  'that the their them then there these they this to was we what when where which who why will with you your ' +
  'should would could about much many more most than very just also').split(' '));

export function tokens(text) {
  return String(text).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/).filter((t) => t.length > 1 && !STOP.has(t))
    .map((t) => (t.length > 4 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t));
}

export function createRetriever(pageSet, { k1 = 1.2, b = 0.75 } = {}) {
  const docs = [];
  for (const page of pageSet.pages) {
    for (const chunk of page.chunks) {
      const terms = tokens(`${page.title} ${chunk.heading} ${chunk.heading} ${chunk.text}`);
      const tf = new Map();
      for (const t of terms) tf.set(t, (tf.get(t) ?? 0) + 1);
      docs.push({ page, chunk, tf, length: terms.length });
    }
  }
  const df = new Map();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const avg = docs.reduce((n, d) => n + d.length, 0) / Math.max(docs.length, 1);
  const idf = (t) => Math.log(1 + (docs.length - (df.get(t) ?? 0) + 0.5) / ((df.get(t) ?? 0) + 0.5));

  return function retrieve(query, { maxChunks = MAX_CONTEXT_CHUNKS, maxChars = MAX_CONTEXT_CHARS, minScore = 1 } = {}) {
    const q = [...new Set(tokens(query))];
    if (!q.length) return [];
    const scored = [];
    for (const d of docs) {
      let s = 0;
      for (const t of q) {
        const f = d.tf.get(t);
        if (f) s += idf(t) * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * d.length) / avg)));
      }
      if (s >= minScore) scored.push({ ...d, score: s });
    }
    scored.sort((x, y) => y.score - x.score || x.page.id.localeCompare(y.page.id) || x.chunk.anchor.localeCompare(y.chunk.anchor));
    const out = [];
    let chars = 0;
    for (const d of scored) {
      if (out.length >= maxChunks) break;
      if (chars + d.chunk.text.length > maxChars) continue;
      out.push({ page: d.page, chunk: d.chunk, score: d.score });
      chars += d.chunk.text.length;
    }
    return out;
  };
}

// Two ranked lists of hits into one, first list first, no repeats, inside the chunk and size limits.
export function mergeHits(first, second, { maxChunks = MAX_CONTEXT_CHUNKS, maxChars = MAX_CONTEXT_CHARS } = {}) {
  const out = [];
  const seen = new Set();
  let chars = 0;
  for (const h of [...first, ...second]) {
    const id = `${h.page.id}#${h.chunk.anchor}`;
    if (seen.has(id) || out.length >= maxChunks) continue;
    if (chars + h.chunk.text.length > maxChars) continue;
    seen.add(id);
    out.push(h);
    chars += h.chunk.text.length;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// The <turn> block

export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildTurn({ level, week, hintLevel = 0, lastQuestion = '', query = '', hits = [], message }) {
  const pages = [];
  for (const hit of hits) {
    let entry = pages.find((p) => p.page.id === hit.page.id);
    if (!entry) pages.push(entry = { page: hit.page, chunks: [] });
    entry.chunks.push(hit.chunk);
  }
  const lines = ['<turn>'];
  lines.push(`  <learner level="${escapeXml(level)}" week="${escapeXml(week ?? '')}"/>`);
  lines.push(`  <session hint_level="${escapeXml(hintLevel)}" last_question="${escapeXml(lastQuestion)}"/>`);
  lines.push(`  <library_context query="${escapeXml(query)}">`);
  for (const { page, chunks } of pages) {
    lines.push(`    <page id="${escapeXml(page.id)}" title="${escapeXml(page.title)}" status="signed" signed_by="${escapeXml(page.signedBy)}" signed_on="${escapeXml(page.signedOn)}" version="${escapeXml(page.version ?? '')}">`);
    for (const chunk of chunks) {
      lines.push(`      <chunk anchor="${escapeXml(chunk.anchor)}" heading="${escapeXml(chunk.heading)}">${escapeXml(chunk.text)}</chunk>`);
    }
    lines.push('    </page>');
  }
  lines.push('  </library_context>');
  lines.push(`  <message>${escapeXml(message)}</message>`);
  lines.push('</turn>');
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// The reply

const ANSWER_TYPES = new Set(['answer', 'just_tell_me']);
const CITATION = /\[p:([A-Za-z0-9_.-]+)#([a-z0-9-]+)\]/g;
const META_AT_END = /<meta>\s*(\{[\s\S]*?\})\s*<\/meta>\s*$/;

export function validateMeta(meta) {
  const errors = [];
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return ['meta must be an object'];
  for (const key of Object.keys(meta)) if (!META_KEYS.includes(key)) errors.push(`unexpected ${key}`);
  for (const key of META_KEYS) if (!Object.hasOwn(meta, key)) errors.push(`missing ${key}`);
  if (!TURN_TYPES.includes(meta.turn_type)) errors.push('bad turn_type');
  if (!(meta.hint_level === null || [0, 1, 2, 3].includes(meta.hint_level))) errors.push('bad hint_level');
  if (!Array.isArray(meta.cited) || meta.cited.some((c) => typeof c !== 'string' || !/^[A-Za-z0-9_.-]+#[a-z0-9-]+$/.test(c))) errors.push('bad cited');
  if (!COVERAGE.includes(meta.coverage)) errors.push('bad coverage');
  if (!(meta.gap_topic === null || typeof meta.gap_topic === 'string')) errors.push('bad gap_topic');
  if (!(meta.flag_page === null || typeof meta.flag_page === 'string')) errors.push('bad flag_page');
  if (typeof meta.phi_flag !== 'boolean') errors.push('bad phi_flag');
  if (typeof meta.patient_decision !== 'boolean') errors.push('bad patient_decision');
  if (!SAFETY_FLAGS.includes(meta.safety_flag)) errors.push('bad safety_flag');
  return errors;
}

// sent: the hits sent this turn. Returns { ok, text, meta, citations, citeMismatch } or { ok: false, error }.
export function parseReply(raw, sent = []) {
  if (typeof raw !== 'string') return { ok: false, error: 'no_text' };
  const m = META_AT_END.exec(raw);
  if (!m) return { ok: false, error: 'no_meta' };
  let meta;
  try {
    meta = JSON.parse(m[1]);
  } catch {
    return { ok: false, error: 'bad_meta' };
  }
  if (validateMeta(meta).length) return { ok: false, error: 'bad_meta' };
  const text = raw.slice(0, m.index).trim();
  if (!text) return { ok: false, error: 'empty_reply' };
  if (/<\/?meta>/.test(text)) return { ok: false, error: 'stray_meta' };

  const allowed = new Map(sent.map((h) => [`${h.page.id}#${h.chunk.anchor}`, h]));
  const inline = [...text.matchAll(CITATION)].map((x) => `${x[1]}#${x[2]}`);
  for (const id of [...inline, ...meta.cited]) {
    if (!allowed.has(id)) return { ok: false, error: 'citation_not_sent' };
  }
  // A clinical answer must stand on at least one signed section sent this turn (T3). Questions
  // back, refusals, logistics and crisis replies carry no citation.
  if (ANSWER_TYPES.has(meta.turn_type) && (meta.coverage === 'full' || meta.coverage === 'partial') && !inline.length) {
    return { ok: false, error: 'answer_without_citation' };
  }
  if (meta.flag_page !== null && !sent.some((h) => h.page.id === meta.flag_page)) {
    return { ok: false, error: 'flag_not_sent' };
  }
  const citations = [...new Set(inline)].map((id) => {
    const h = allowed.get(id);
    return { pageId: h.page.id, slug: h.page.slug, anchor: h.chunk.anchor, title: h.page.title, heading: h.chunk.heading };
  });
  const citeMismatch = inline.length !== meta.cited.length || inline.some((id, i) => id !== meta.cited[i]);
  return { ok: true, text, meta, citations, citeMismatch };
}

// The state the page sends back next turn: the rung reached, the tutor's last question, and the
// ids of up to 3 sections from this turn, the ones the reply cited first, then the best matches.
export function nextSession(meta, text, sent = []) {
  const questions = String(text).replace(CITATION, '').match(/[^.?!\n]*\?/g) ?? [];
  const last = (questions.at(-1) ?? '').trim().slice(0, MAX_LAST_QUESTION_CHARS);
  const ids = sent.map((h) => `${h.page.id}#${h.chunk.anchor}`);
  const cited = Array.isArray(meta.cited) ? meta.cited.filter((id) => ids.includes(id)) : [];
  const sections = [...new Set([...cited, ...ids])].slice(0, MAX_CARRIED_SECTIONS);
  return { hintLevel: meta.hint_level ?? 0, lastQuestion: last, sections };
}

// ---------------------------------------------------------------------------------------------
// Cost

export function costMicros({ inputTokens, outputTokens }, price) {
  return Math.ceil((inputTokens * price.inputMicrosPerMTok + outputTokens * price.outputMicrosPerMTok) / 1_000_000);
}

export function estimateInputTokens(...texts) {
  return Math.ceil(texts.reduce((n, t) => n + String(t).length, 0) / 3);
}

// ---------------------------------------------------------------------------------------------
// One turn

export function normalizeTurnInput(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new TutorInputError('bad_request');
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!message || message.length > MAX_MESSAGE_CHARS) throw new TutorInputError('bad_message');
  const level = LEVELS.includes(body.level) ? body.level : 'unknown';
  const week = Number.isInteger(body.week) && body.week >= 1 && body.week <= 6 ? body.week : null;
  const s = body.session && typeof body.session === 'object' ? body.session : {};
  const hintLevel = [0, 1, 2, 3].includes(s.hintLevel) ? s.hintLevel : 0;
  const lastQuestion = typeof s.lastQuestion === 'string' ? s.lastQuestion.slice(0, MAX_LAST_QUESTION_CHARS) : '';
  const sections = Array.isArray(s.sections)
    ? [...new Set(s.sections.filter((id) => typeof id === 'string' && id.length <= 200 && SECTION_ID.test(id)))].slice(0, MAX_CARRIED_SECTIONS)
    : [];
  return { message, level, week, hintLevel, lastQuestion, sections };
}

// systemPrompt: renderTutorPrompt(crisisResources) from tutor-prompt.mjs, the signed text.
// callModel({ system, user, maxTokens }) -> { text, usage: { inputTokens, outputTokens } }
// ledger: createTraineeLedger(...); rotation: createRotationLedger(...);
// price: { inputMicrosPerMTok, outputMicrosPerMTok }
export function createTutor({ systemPrompt, callModel, pageSet, ledger, rotation, price, maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS, logger = () => {} }) {
  if (typeof systemPrompt !== 'string' || !systemPrompt) throw new Error('systemPrompt is required');
  if (typeof callModel !== 'function') throw new Error('callModel is required');
  if (!ledger) throw new Error('ledger is required');
  if (!rotation) throw new Error('rotation is required');
  if (!price || !Number.isSafeInteger(price.inputMicrosPerMTok) || !Number.isSafeInteger(price.outputMicrosPerMTok)
    || price.inputMicrosPerMTok <= 0 || price.outputMicrosPerMTok <= 0) {
    throw new Error('price must give positive integer micro-dollars per million tokens');
  }
  const errors = validatePageSet(pageSet);
  if (errors.length) throw new Error(`invalid tutor page set: ${errors.slice(0, 3).join('; ')}`);
  const retrieve = createRetriever(pageSet);
  const sectionsById = new Map();
  for (const page of pageSet.pages) for (const chunk of page.chunks) sectionsById.set(`${page.id}#${chunk.anchor}`, { page, chunk });
  const log = (event) => { try { logger(event); } catch { /* logging never changes the outcome */ } };

  async function turn({ identity, body }) {
    const input = normalizeTurnInput(body);
    const who = { block: identity.block, pseudonym: identity.pseudonym };
    const base = { event: 'practice_tutor_turn', block: who.block, pseudonym: who.pseudonym };

    const screen = screenLearnerTurn(input.message, { channel: 'text' });
    // A wellbeing or emergency hit: no library pages, so the signed prompt's distress rule answers.
    const crisisScreen = screen.action === 'end-wellbeing' || screen.action === 'end-emergency';
    // The identifier screen runs on its own as well: screenLearnerTurn returns the wellbeing or
    // emergency stop first, so a message with both would otherwise reach the model. A message with
    // identifiers never does; one that also shows distress keeps the crisis block on the page.
    if (screen.action === 'block' || screenText(input.message).flagged) {
      log({ ...base, outcome: 'blocked', flag: 'deid', crisisScreen });
      return { status: 200, body: { blocked: true, notice: BLOCK_NOTICE, crisis: crisisScreen, session: { hintLevel: input.hintLevel, lastQuestion: input.lastQuestion, sections: input.sections } } };
    }
    // The page sends back the tutor's last question, so it is client text like the message and is
    // screened too (P1). One that looks like it holds patient details is dropped, not sent.
    if (input.lastQuestion && screenText(input.lastQuestion).flagged) {
      log({ ...base, outcome: 'session_dropped', flag: 'deid' });
      input.lastQuestion = '';
    }

    // Ids that name no section in the page set are dropped, so the page can only point at signed text.
    input.sections = input.sections.filter((id) => sectionsById.has(id));
    let hits = [];
    if (!crisisScreen) {
      const fresh = retrieve(input.lastQuestion ? `${input.lastQuestion} ${input.message}` : input.message);
      const carried = input.sections.map((id) => sectionsById.get(id));
      hits = input.hintLevel < 3 ? mergeHits(carried, fresh) : mergeHits(fresh, carried);
    }
    const user = buildTurn({ ...input, query: crisisScreen ? '' : input.message, hits });
    const estimate = costMicros({ inputTokens: estimateInputTokens(systemPrompt, user), outputTokens: maxOutputTokens }, price);

    const keep = { hintLevel: input.hintLevel, lastQuestion: input.lastQuestion, sections: input.sections };
    const fail = (status, code, message) => ({ status, body: { error: { code, message }, crisis: crisisScreen, session: keep } });

    // The shared rotation budget first (A6), then the trainee's own (A4, A5); a refusal by the
    // second gives the first its booking back.
    try {
      await rotation.charge({ block: who.block, micros: estimate });
    } catch (error) {
      if (error instanceof RotationCapError) {
        log({ ...base, outcome: 'cap', code: error.code });
        return fail(429, error.code, error.message);
      }
      throw error;
    }
    let booked;
    try {
      booked = await ledger.charge({ ...who, kind: 'tutorTurn', micros: estimate });
    } catch (error) {
      await rotation.settle({ block: who.block, microsDelta: -estimate }).catch(() => {});
      if (error instanceof TraineeCapError) {
        log({ ...base, outcome: 'cap', code: error.code });
        return fail(429, error.code, error.message);
      }
      throw error;
    }

    let result;
    try {
      result = await callModel({ system: systemPrompt, user, maxTokens: maxOutputTokens });
    } catch (error) {
      // Known not sent: give the estimate back. Anything else may have been billed: keep it.
      const notSent = error instanceof ModelNotSentError || error?.notSent === true;
      if (notSent) {
        await ledger.settle({ ...who, microsDelta: -estimate }).catch(() => {});
        await rotation.settle({ block: who.block, microsDelta: -estimate }).catch(() => {});
      }
      log({ ...base, outcome: 'provider_error', refunded: notSent });
      return fail(502, 'tutor_unavailable', TUTOR_UNAVAILABLE_NOTICE);
    }
    const usage = result?.usage ?? { inputTokens: 0, outputTokens: 0 };
    const actual = costMicros(usage, price);
    await ledger.settle({ ...who, microsDelta: actual - estimate }).catch(() => {});
    await rotation.settle({ block: who.block, microsDelta: actual - estimate }).catch(() => {});

    const parsed = parseReply(result?.text, hits);
    const row = {
      ...base,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      costMicros: actual,
      chunksSent: hits.length,
    };
    if (!parsed.ok) {
      log({ ...row, outcome: 'rejected', reason: parsed.error });
      return { status: 200, body: { rejected: true, notice: REPLY_REJECTED_NOTICE, crisis: crisisScreen, session: keep } };
    }
    const { meta } = parsed;
    const crisis = crisisScreen || meta.safety_flag === 'learner_distress';
    log({
      ...row,
      outcome: 'answered',
      turnType: meta.turn_type,
      hintLevel: meta.hint_level,
      coverage: meta.coverage,
      cited: meta.cited,
      gap: meta.gap_topic !== null,
      flagPage: meta.flag_page,
      phiFlag: meta.phi_flag,
      patientDecision: meta.patient_decision,
      safetyFlag: meta.safety_flag,
      crisisScreen,
      citeMismatch: parsed.citeMismatch,
    });
    return {
      status: 200,
      body: {
        reply: parsed.text,
        citations: parsed.citations,
        crisis,
        session: nextSession(meta, parsed.text, hits),
        ...(booked?.warning ? { warning: 'trainee_block_warning' } : {}),
      },
    };
  }

  return { turn };
}
