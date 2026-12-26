// The shared Practice budget for one rotation block (requirement A6).
// DECISION: practice-trainee-codes
//
// Every paid Practice call books here before the provider is called, as well as on the trainee's
// own ledger (trainee-ledger.mjs): a call must pass both. One record per block holds the block's
// total in integer micro-dollars; the hard cap stops every paid Practice call in that block,
// whoever makes it. Like the other ledgers it counts cooperating calls; the provider-side monthly
// limits stay the hard wall (K5). No text is ever stored here.
//
// Imports: none (R1).

export const DEFAULT_ROTATION_CAP_MICROS = 120_000_000; // $120 a rotation (spec section 6)
export const ROTATION_CAP_MESSAGE = "Practice for this rotation has reached its limit. Ask your attending.";

const READ = { type: 'json', consistency: 'strong' };
const MAX_ATTEMPTS = 6;
const key = (block) => `practice/rotation/ledger/${block}`;

export class RotationCapError extends Error {
  constructor() {
    super(ROTATION_CAP_MESSAGE);
    this.code = 'rotation_cap';
    this.status = 429;
  }
}

export function createRotationLedger({ store, capMicros = DEFAULT_ROTATION_CAP_MICROS }) {
  if (!store) throw new Error('store is required');
  if (!Number.isSafeInteger(capMicros) || capMicros <= 0) throw new Error('capMicros must be a positive integer');

  async function read(block) {
    const hit = await store.getWithMetadata(key(block), READ);
    return { record: hit?.data ?? { micros: 0 }, etag: hit?.etag ?? null };
  }

  async function write(block, record, etag) {
    const result = await store.set(key(block), JSON.stringify(record), etag ? { onlyIfMatch: etag } : { onlyIfNew: true });
    return Boolean(result?.modified);
  }

  // Books an estimate. Throws RotationCapError (429) and books nothing when it would pass the cap.
  async function charge({ block, micros }) {
    if (!Number.isSafeInteger(micros) || micros < 0) throw new Error('micros must be a non-negative integer');
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const { record, etag } = await read(block);
      if (record.micros + micros > capMicros) throw new RotationCapError();
      if (await write(block, { micros: record.micros + micros }, etag)) return { micros: record.micros + micros };
    }
    throw new Error('rotation ledger busy; no use was booked');
  }

  // Corrects an estimate once the real cost is known. Never refuses: the work already happened.
  async function settle({ block, microsDelta = 0 }) {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const { record, etag } = await read(block);
      const next = { micros: Math.max(0, record.micros + microsDelta) };
      if (await write(block, next, etag)) return next;
    }
    throw new Error('rotation ledger busy; settle not recorded');
  }

  async function usage({ block }) {
    return (await read(block)).record;
  }

  return { charge, settle, usage };
}
