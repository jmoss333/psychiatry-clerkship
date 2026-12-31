// Per-trainee caps for the Practice routes.
// DECISION: practice-trainee-codes
//
// Sits UNDER the rotation ledger, never in place of it: a call must pass both (requirement A6).
// Like the rotation ledger, this counts cooperating clients; the provider-side monthly limits are
// the hard wall (requirement K5). Amounts are integer micro-dollars. No text is ever stored here.
//
// Imports: Node built-ins only (R1).

export const DEFAULT_CAPS = Object.freeze({
  daily: Object.freeze({ tutorTurns: 60, textRoleplays: 6, voiceStarts: 3 }),
  block: Object.freeze({ warnMicros: 10_000_000, hardMicros: 15_000_000, voiceSeconds: 3_600 }),
  timeZone: 'America/New_York',
});

export const KINDS = Object.freeze({
  tutorTurn: 'tutorTurns',
  textRoleplay: 'textRoleplays',
  voiceStart: 'voiceStarts',
});

const READ = { type: 'json', consistency: 'strong' };
const MAX_ATTEMPTS = 6;

export function localDay(date, timeZone) {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}

function emptyRecord(day) {
  return { day, daily: { tutorTurns: 0, textRoleplays: 0, voiceStarts: 0 }, blockMicros: 0, voiceSeconds: 0 };
}

const ledgerKey = (block, pseudonym) => `practice/trainee/ledger/${block}/${pseudonym}`;

export const CAP_MESSAGES = Object.freeze({
  trainee_daily_cap: "You've reached today's practice limit for this activity. It resets tomorrow.",
  trainee_block_cap: "You've reached this block's practice limit. Ask your attending if you need more.",
  trainee_voice_cap: "You've used this block's voice practice time. Typed practice is still open.",
});

export class TraineeCapError extends Error {
  constructor(code) {
    super(CAP_MESSAGES[code]);
    this.code = code;
    this.status = 429;
  }
}

export function createTraineeLedger({ store, clock = () => new Date(), caps = DEFAULT_CAPS }) {
  if (!store) throw new Error('store is required');

  async function readRecord(key, day) {
    const hit = await store.getWithMetadata(key, READ);
    if (!hit?.data) return { record: emptyRecord(day), etag: null };
    const record = hit.data;
    // A new local day resets the daily counters; block totals carry on.
    if (record.day !== day) return { record: { ...record, day, daily: emptyRecord(day).daily }, etag: hit.etag };
    return { record, etag: hit.etag };
  }

  async function write(key, record, etag) {
    const options = etag ? { onlyIfMatch: etag } : { onlyIfNew: true };
    const result = await store.set(key, JSON.stringify(record), options);
    return Boolean(result?.modified);
  }

  // Checks every cap first, then books the use in one conditional write. Throws TraineeCapError
  // (status 429) without booking anything when a cap would be passed.
  //   kind: one of KINDS (or null for a cost-only charge)
  //   micros: estimated cost to book now (settle() corrects it later)
  //   voiceSeconds: planned voice time to book (a start books its deadline)
  async function charge({ block, pseudonym, kind = null, micros = 0, voiceSeconds = 0 }) {
    if (!Number.isSafeInteger(micros) || micros < 0) throw new Error('micros must be a non-negative integer');
    if (!Number.isSafeInteger(voiceSeconds) || voiceSeconds < 0) throw new Error('voiceSeconds must be a non-negative integer');
    const field = kind ? KINDS[kind] : null;
    if (kind && !field) throw new Error(`unknown kind ${kind}`);
    const key = ledgerKey(block, pseudonym);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const day = localDay(clock(), caps.timeZone);
      const { record, etag } = await readRecord(key, day);
      if (field && record.daily[field] + 1 > caps.daily[field]) throw new TraineeCapError('trainee_daily_cap');
      if (record.blockMicros + micros > caps.block.hardMicros) throw new TraineeCapError('trainee_block_cap');
      if (record.voiceSeconds + voiceSeconds > caps.block.voiceSeconds) throw new TraineeCapError('trainee_voice_cap');
      const next = {
        ...record,
        daily: field ? { ...record.daily, [field]: record.daily[field] + 1 } : record.daily,
        blockMicros: record.blockMicros + micros,
        voiceSeconds: record.voiceSeconds + voiceSeconds,
      };
      if (await write(key, next, etag)) {
        return { warning: next.blockMicros >= caps.block.warnMicros, blockMicros: next.blockMicros };
      }
    }
    throw new Error('trainee ledger busy; no use was booked');
  }

  // Corrects an earlier estimate once the real cost or voice time is known. Never refuses:
  // the work already happened. Negative deltas give back what was over-booked.
  async function settle({ block, pseudonym, microsDelta = 0, voiceSecondsDelta = 0 }) {
    const key = ledgerKey(block, pseudonym);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const day = localDay(clock(), caps.timeZone);
      const { record, etag } = await readRecord(key, day);
      const next = {
        ...record,
        blockMicros: Math.max(0, record.blockMicros + microsDelta),
        voiceSeconds: Math.max(0, record.voiceSeconds + voiceSecondsDelta),
      };
      if (await write(key, next, etag)) return { blockMicros: next.blockMicros };
    }
    throw new Error('trainee ledger busy; settle not recorded');
  }

  async function usage({ block, pseudonym }) {
    const day = localDay(clock(), caps.timeZone);
    const { record } = await readRecord(ledgerKey(block, pseudonym), day);
    return record;
  }

  return { charge, settle, usage };
}
