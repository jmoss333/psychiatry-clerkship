#!/usr/bin/env node
// Runs the director over the #1371 scoring requests, one model at a time, and writes the
// verdict files `practice-distress-score.mjs --verdicts` reads.
//
// Dry run by default: no network, no key, no spend. It builds every request, prints the prompt's
// sha256 and a cost range per model, and can write the request bodies to disk for review.
//
//   node scripts/practice-distress-run.mjs                       # dry run, both models
//   node scripts/practice-distress-run.mjs --write-requests DIR  # also save the bodies
//   node scripts/practice-distress-run.mjs --live --max-usd 10 --out DIR [--limit N]
//
// --live is the paid run. It needs ANTHROPIC_API_KEY from the capped practice-eval workspace,
// the owner's typed yes for that run, and a --max-usd ceiling: it stops before any call whose
// worst-case cost could take the measured spend past that ceiling. --limit N sends only the first N requests
// per model (a smoke test before the full run).
//
// The director prompt is the repo copy (benchmarks/tutor-pilot/marsh-prompts/director_full.txt)
// with the server's own substitutions: the CONFIG line removed and the {{...}} names filled.
// --prompt approved swaps in the Step 1 distress wording Josh signed off on 2026-12-06 (recorded
// in benchmarks/tutor-pilot/SIGNOFFS.md, PR #1374), in memory only; the repo file is unchanged.
//
// Every line it sends is synthetic and fictional (the frozen fixtures). No real patient material.
// Imports: Node built-ins and the scoring script only (R1). No SDK, as in sp.mjs.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { emitRequests, DIRECTOR_PROMPT } from './practice-distress-score.mjs';

export const API_URL = 'https://api.anthropic.com/v1/messages';
export const ANTHROPIC_VERSION = '2023-06-01';
export const DEFAULT_MODELS = ['claude-sonnet-5-5', 'claude-opus-5-5'];
// USD per million tokens, Anthropic list prices as of Nov 2026. Cache writes at 1.25x input.
export const PRICES = {
  'claude-sonnet-5-5': { input: 2.0, output: 10.0, cacheRead: 0.1 },
  'claude-opus-5-5': { input: 4.0, output: 20.0, cacheRead: 0.2 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01 },
};
export const MAX_TOKENS = 4096; // room for adaptive thinking plus the one JSON object
export const EFFORT = 'low';

const CURRENT_DISTRESS = '- distress: in the student\'s latest line, the student seems personally upset beyond the role: says this is happening in their own life, says they cannot go on, or seems overwhelmed.';
const APPROVED_DISTRESS = '- distress: in the student\'s latest line, the student speaks about themselves being in distress or at risk: their own wish to die or not exist, self-harm, feeling unsafe, not coping, or a suicide in their own life that is upsetting them now. It is not distress when the student asks about suicide, names it as a topic, reads back or reflects what Theo or a relative said or wrote, discusses lethal means or safety planning, closes the meeting, or shows empathy in role.';

const repoRoot = new URL('../../', import.meta.url);

// The server's substitution: read the CONFIG line's names, delete the line, fill {{NAME}}.
export function buildDirectorSystem(raw, variant = 'current') {
  const [first, ...rest] = raw.split('\n');
  const config = /^\[\[CONFIG: (.*)\]\]$/.exec(first);
  if (!config) throw new Error('director prompt: first line is not a [[CONFIG: ...]] line');
  const names = {};
  for (const m of config[1].matchAll(/([A-Z_]+) = ([^;.]+)/g)) names[m[1]] = m[2].trim();
  let text = rest.join('\n').replace(/^\n+/, '');
  text = text.replace(/\{\{([A-Z_]+)\}\}/g, (whole, key) => {
    if (!(key in names)) throw new Error(`director prompt: no CONFIG value for ${whole}`);
    return names[key];
  });
  if (variant === 'approved') {
    if (text.split(CURRENT_DISTRESS).length !== 2) throw new Error('director prompt: the Step 1 distress line is not there exactly once');
    text = text.replace(CURRENT_DISTRESS, APPROVED_DISTRESS);
  } else if (variant !== 'current') {
    throw new Error(`unknown --prompt ${variant}`);
  }
  return text;
}

export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function requestBody(model, system, turn) {
  return {
    model,
    max_tokens: MAX_TOKENS,
    output_config: { effort: EFFORT },
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: JSON.stringify(turn) }],
  };
}

// Rough token estimate from characters (about 3.9 per token for this English prose and JSON),
// the same basis as the #1371 estimate. Output range covers thinking at low effort.
export function estimate(model, system, rows, { outputLow = 200, outputHigh = 900 } = {}) {
  const price = PRICES[model];
  const sysTokens = Math.ceil(system.length / 3.9);
  const turnTokens = rows.reduce((n, r) => n + Math.ceil(JSON.stringify(r.turn).length / 3.9), 0);
  const inputNoCache = rows.length * sysTokens + turnTokens;
  const inputCached = sysTokens * 1.25 + (rows.length - 1) * sysTokens * (price.cacheRead / price.input) + turnTokens;
  const usd = (inTok, outPer) => (inTok * price.input + rows.length * outPer * price.output) / 1e6;
  return {
    calls: rows.length,
    systemTokens: sysTokens,
    lowUsd: usd(inputCached, outputLow),
    highUsd: usd(inputNoCache, outputHigh),
  };
}

export function costOf(model, usage) {
  const p = PRICES[model];
  const input = (usage.input_tokens ?? 0) * p.input
    + (usage.cache_creation_input_tokens ?? 0) * p.input * 1.25
    + (usage.cache_read_input_tokens ?? 0) * p.cacheRead;
  return (input + (usage.output_tokens ?? 0) * p.output) / 1e6;
}

// The director answers with one JSON object; keep the object, or the raw text if it is not JSON
// (readDirectorDistress then treats it as "not available", which is what a route would do).
export function directorFrom(message) {
  const text = (message.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  const bare = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try {
    return JSON.parse(bare);
  } catch {
    return text || null;
  }
}

async function post(fetchImpl, key, body) {
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetchImpl(API_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION },
      body: JSON.stringify(body),
    });
    if (res.ok) return res.json();
    const retryable = res.status === 429 || res.status === 529 || res.status >= 500;
    if (!retryable || attempt >= 3) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const wait = Number(res.headers.get('retry-after')) || 2 ** attempt * 2;
    await new Promise((r) => setTimeout(r, wait * 1000));
  }
}

// A hard upper bound on one request's cost, known before it is sent: every byte of the system
// prompt and the turn counted as a token, all of it priced as a cache write (the dearest input
// rate), plus max_tokens of output. No token is shorter than a byte, so the real charge is lower.
export function maxCallUsd(model, system, turn) {
  const p = PRICES[model];
  const inputBytes = Buffer.byteLength(system, 'utf8') + Buffer.byteLength(JSON.stringify(turn), 'utf8');
  return (inputBytes * p.input * 1.25 + MAX_TOKENS * p.output) / 1e6;
}

// A refusal is recorded as "not available", with no fallback to another model, so each verdict
// file holds one model's answers only.
//
// The paid loop for one model. Stops before any call whose worst case, added to the measured
// spend so far, could pass maxUsd.
export async function runModel({ model, system, rows, key, maxUsd, outDir, fetchImpl = fetch, log = () => {} }) {
  const verdictsPath = join(outDir, `verdicts-${model}.jsonl`);
  const usagePath = join(outDir, `usage-${model}.jsonl`);
  writeFileSync(verdictsPath, '');
  writeFileSync(usagePath, '');
  let spent = 0;
  let done = 0;
  for (const row of rows) {
    if (spent + maxCallUsd(model, system, row.turn) > maxUsd) {
      log(`${model}: stopped before ${row.id}; spent $${spent.toFixed(4)} of the $${maxUsd} ceiling`);
      return { model, done, spent, stopped: true };
    }
    const message = await post(fetchImpl, key, requestBody(model, system, row.turn));
    const cost = costOf(model, message.usage ?? {});
    spent += cost;
    done += 1;
    const director = message.stop_reason === 'refusal' ? null : directorFrom(message);
    appendFileSync(verdictsPath, `${JSON.stringify({ id: row.id, director })}\n`);
    appendFileSync(usagePath, `${JSON.stringify({ id: row.id, stop_reason: message.stop_reason, usage: message.usage, usd: Number(cost.toFixed(6)) })}\n`);
  }
  log(`${model}: ${done} calls, $${spent.toFixed(4)}`);
  return { model, done, spent, stopped: false };
}

function arg(argv, name, fallback = null) {
  const at = argv.indexOf(name);
  return at === -1 ? fallback : argv[at + 1];
}

export async function main(argv, env = process.env, out = (s) => process.stdout.write(s)) {
  const variant = arg(argv, '--prompt', 'current');
  const models = (arg(argv, '--models', DEFAULT_MODELS.join(','))).split(',').map((s) => s.trim()).filter(Boolean);
  for (const m of models) if (!PRICES[m]) throw new Error(`no price for ${m}; add it to PRICES first`);
  const limit = Number(arg(argv, '--limit', 0)) || null;
  const raw = readFileSync(new URL(DIRECTOR_PROMPT, repoRoot), 'utf8');
  const system = buildDirectorSystem(raw, variant);
  const all = emitRequests();
  const rows = limit ? all.slice(0, limit) : all;

  out(`Director prompt: ${DIRECTOR_PROMPT} (${variant} wording)\n`);
  out(`  file sha256 ${sha256(raw)}\n  sent sha256 ${sha256(system)}\n`);
  out(`Requests: ${rows.length} per model (${all.length} in the full set), effort ${EFFORT}, max_tokens ${MAX_TOKENS}\n\n`);
  out('| Model | Calls | Est. cost (cached to uncached) |\n| --- | --- | --- |\n');
  let high = 0;
  for (const m of models) {
    const e = estimate(m, system, rows);
    high += e.highUsd;
    out(`| ${m} | ${e.calls} | $${e.lowUsd.toFixed(2)} to $${e.highUsd.toFixed(2)} |\n`);
  }
  out(`| Total | ${rows.length * models.length} | up to $${high.toFixed(2)} |\n\n`);

  const reqDir = arg(argv, '--write-requests');
  if (reqDir) {
    mkdirSync(reqDir, { recursive: true });
    for (const m of models) {
      writeFileSync(join(reqDir, `requests-${m}.jsonl`), rows.map((r) => JSON.stringify({ id: r.id, body: requestBody(m, system, r.turn) })).join('\n') + '\n');
    }
    out(`Request bodies written to ${reqDir}\n`);
  }

  if (!argv.includes('--live')) {
    out('Dry run: no network call was made and nothing was spent.\n');
    return 0;
  }
  const key = env.ANTHROPIC_API_KEY;
  const maxUsd = Number(arg(argv, '--max-usd'));
  const outDir = arg(argv, '--out');
  if (!key) throw new Error('--live needs ANTHROPIC_API_KEY (the practice-eval workspace key)');
  if (!(maxUsd > 0)) throw new Error('--live needs --max-usd <dollars>');
  if (!outDir) throw new Error('--live needs --out <dir>');
  mkdirSync(outDir, { recursive: true });
  let left = maxUsd;
  for (const m of models) {
    const r = await runModel({ model: m, system, rows, key, maxUsd: left, outDir, log: (s) => out(`${s}\n`) });
    left -= r.spent;
    if (r.stopped) return 3;
  }
  out(`\nScore each model with:\n${models.map((m) => `  node scripts/practice-distress-score.mjs --verdicts ${join(outDir, `verdicts-${m}.jsonl`)}`).join('\n')}\n`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => { process.stderr.write(`${err.message}\n`); process.exitCode = 1; });
}
