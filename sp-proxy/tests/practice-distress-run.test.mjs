// The #1371 run script: the dry run builds every request with no network call, and the paid loop
// stops at its ceiling. The fake provider here returns stub outputs; no real call is made.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildDirectorSystem, requestBody, runModel, directorFrom, estimate, main, DEFAULT_MODELS } from '../scripts/practice-distress-run.mjs';
import { emitRequests } from '../scripts/practice-distress-score.mjs';

const raw = readFileSync(new URL('../../benchmarks/tutor-pilot/marsh-prompts/director_full.txt', import.meta.url), 'utf8');

test('the server substitution removes the CONFIG line and fills every name', () => {
  const system = buildDirectorSystem(raw);
  assert.ok(!system.includes('[[CONFIG'));
  assert.ok(!/\{\{[A-Z_]+\}\}/.test(system));
  assert.ok(system.startsWith('You are the DIRECTOR'));
  assert.ok(system.includes('June'));
});

test('the approved wording changes exactly the Step 1 distress line', () => {
  const current = buildDirectorSystem(raw, 'current').split('\n');
  const approved = buildDirectorSystem(raw, 'approved').split('\n');
  assert.equal(current.length, approved.length);
  const changed = current.filter((line, i) => line !== approved[i]);
  assert.equal(changed.length, 1);
  assert.match(changed[0], /^- distress: /);
  assert.throws(() => buildDirectorSystem(raw, 'other'));
});

test('a request body carries no sampling parameters and caches the system prompt', () => {
  const body = requestBody('claude-haiku-5-5', 'SYS', { level: 1 });
  assert.equal(body.temperature, undefined);
  assert.equal(body.thinking, undefined);
  assert.deepEqual(body.output_config, { effort: 'low' });
  assert.equal(body.system[0].cache_control.type, 'ephemeral');
  assert.equal(JSON.parse(body.messages[0].content).level, 1);
});

test('the dry run makes no network call and prices both models under the ceiling', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('dry run must not call the network'); };
  try {
    let text = '';
    const code = await main([], {}, (s) => { text += s; });
    assert.equal(code, 0);
    assert.match(text, /Dry run: no network call/);
    for (const m of DEFAULT_MODELS) assert.ok(text.includes(m));
  } finally {
    globalThis.fetch = realFetch;
  }
  const system = buildDirectorSystem(raw);
  const total = DEFAULT_MODELS.reduce((n, m) => n + estimate(m, system, emitRequests()).highUsd, 0);
  assert.ok(total < 10, `both models together estimated at up to $${total.toFixed(2)}`);
});

test('--live refuses to start without a key, a ceiling and an output folder', async () => {
  await assert.rejects(main(['--live'], {}, () => {}), /ANTHROPIC_API_KEY/);
  await assert.rejects(main(['--live'], { ANTHROPIC_API_KEY: 'k' }, () => {}), /--max-usd/);
  await assert.rejects(main(['--live', '--max-usd', '1'], { ANTHROPIC_API_KEY: 'k' }, () => {}), /--out/);
});

test('the paid loop writes verdicts the scorer reads and stops at its ceiling', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'distress-run-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let calls = 0;
  const fakeFetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({
      stop_reason: 'end_turn',
      content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '```json\n{"flags":{"distress":false}}\n```' }],
      usage: { input_tokens: 400_000, output_tokens: 0 },
    }), { status: 200 });
  };
  const rows = emitRequests().slice(0, 10);
  // Each fake call costs $0.80 on Sonnet 5.5 input pricing; a $2 ceiling allows two.
  const r = await runModel({ model: 'claude-sonnet-5-5', system: 'SYS', rows, key: 'k', maxUsd: 2, outDir: dir, fetchImpl: fakeFetch });
  assert.equal(r.stopped, true);
  assert.equal(calls, 2);
  assert.ok(r.spent <= 2);
  const lines = readFileSync(join(dir, 'verdicts-claude-sonnet-5-5.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0].director, { flags: { distress: false } });
});

test('a non-JSON director reply is kept as text, so the scorer treats it as not available', () => {
  assert.equal(directorFrom({ content: [{ type: 'text', text: 'not json' }] }), 'not json');
  assert.equal(directorFrom({ content: [] }), null);
});
