// DEMO ONLY — this file exists to show the secret scan failing, and is deleted in the next commit.
// The key below is MADE UP. It was never issued by any provider and grants nothing.
import test from 'node:test';
import assert from 'node:assert/strict';

const FAKE_KEY = 'sk-ant-api03-FAKEdemoKEYforCIsecretScan0000NotARealKey0000';

test('demo fixture is a string', () => {
  assert.equal(typeof FAKE_KEY, 'string');
});
