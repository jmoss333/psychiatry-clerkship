#!/usr/bin/env node
// Issue personal practice codes for one block.
// DECISION: practice-trainee-codes
//
// Run by faculty on their own computer, never in CI:
//   PRACTICE_CODE_PEPPER=... node sp-proxy/scripts/practice-roster.mjs --block B27 --count 11 --out roster-B27.json
//
// Prints each pseudonym with its code ONCE, to the terminal only. Writes a file holding only the
// keyed hashes and pseudonyms, for loading into the proxy's store. Names never go in: write the
// name next to each pseudonym on paper, or in your own private notes, as you hand codes out.

import { writeFileSync, existsSync } from 'node:fs';
import { issueCode } from '../netlify/functions/_shared/practice/trainee-codes.mjs';

export function parseArgs(argv) {
  const args = { block: '', count: 0, out: '', role: 'trainee', start: 1 };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--block') { args.block = value; i += 1; }
    else if (flag === '--count') { args.count = Number(value); i += 1; }
    else if (flag === '--out') { args.out = value; i += 1; }
    else if (flag === '--role') { args.role = value; i += 1; }
    else if (flag === '--start') { args.start = Number(value); i += 1; }
    else throw new Error(`unknown argument ${flag}`);
  }
  if (!args.block) throw new Error('--block is required');
  if (!Number.isInteger(args.count) || args.count < 1 || args.count > 99) throw new Error('--count must be 1 to 99');
  if (!Number.isInteger(args.start) || args.start < 1 || args.start + args.count - 1 > 99) throw new Error('--start out of range');
  if (!args.out) throw new Error('--out is required');
  return args;
}

export function buildRoster({ block, count, role = 'trainee', start = 1, pepper, now = new Date(), randomBytes }) {
  const printed = [];
  const records = [];
  for (let n = start; n < start + count; n += 1) {
    const pseudonym = `${block}-${String(n).padStart(2, '0')}`;
    const { code, record } = issueCode({ pseudonym, block, role, pepper, now, randomBytes });
    printed.push({ pseudonym, code });
    records.push(record);
  }
  return { printed, records };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const pepper = process.env.PRACTICE_CODE_PEPPER;
  if (!pepper) throw new Error('set PRACTICE_CODE_PEPPER (the same secret the proxy holds)');
  if (existsSync(args.out)) throw new Error(`${args.out} exists; refusing to overwrite`);
  const { printed, records } = buildRoster({ ...args, pepper });
  writeFileSync(args.out, `${JSON.stringify({ schemaVersion: 1, records }, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`Codes for block ${args.block}. Shown once; they are not saved anywhere.\n\n`);
  for (const row of printed) process.stdout.write(`${row.pseudonym}  ${row.code}\n`);
  process.stdout.write(`\nHashes only (no codes, no names) written to ${args.out}.\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { process.stderr.write(`${err.message}\n`); process.exit(1); });
}
