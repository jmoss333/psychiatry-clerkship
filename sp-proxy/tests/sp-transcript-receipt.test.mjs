import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranscriptReceiptCodec } from '../netlify/functions/_shared/sp-transcript-receipt.mjs';

test('transcript receipts preserve an absolute expiry when a turn advances', () => {
  const secret = 'transcript-receipt-standalone-fixture';
  const context = { binding: ['encounter-fixture'], turns: [] };
  let currentTime = 1_800_000_000_000;
  const codec = createTranscriptReceiptCodec({ secret, clock: () => currentTime });
  const token = codec.issue(context);
  const expiry = codec.verify(token, context);
  assert.equal(expiry, currentTime + 30 * 60 * 1000);

  currentTime = expiry - 1;
  const continued = { ...context, turns: [{ me: 'Question fixture', pt: 'Reply fixture' }] };
  const next = codec.issue(continued, codec.verify(token, context));
  assert.equal(codec.verify(next, continued), expiry);
  assert.throws(() => codec.verify(next, { ...continued, binding: ['other-encounter'] }), { code: 'invalid_transcript_receipt' });

  currentTime = expiry;
  assert.throws(() => codec.verify(next, continued), { code: 'invalid_transcript_receipt' });
});
