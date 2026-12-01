// J5 guard: benzodiazepines in delirium are never taught as "withdrawal only".
//
// Decision by Joshua Moss, MD (2026-11-10): alcohol or sedative withdrawal is the MAIN exception;
// seizures, catatonia and some toxidromes are separate indications. Batch 2 changed the Delirium
// page; on 2026-11-30 he chose the "bedside and tested" scope for the rest: the two page summaries,
// Decision Aids, Shelf Mode, the Inpatient Evidence page, the C-L reference and the questions that
// teach from the Delirium page. Case narratives and the rapid-review line are outside that scope
// and are deliberately not read here.
//
// The rule, per sentence, in a delirium context: a sentence that names a benzodiazepine, names
// withdrawal, and carves the exception with except / unless / only / outside must also say that
// withdrawal is the main exception or name another indication. "usually" is accepted: it does not
// claim a single exception.
//
// This file asserts wording only. It does not read or depend on any sign-off state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = p => readFileSync(join(ROOT, p), 'utf8');

const FILES = [
  '04_Acute_and_Safety/Delirium/delirium_inpatient_teaching.md',
  '04_Acute_and_Safety/Decision_Aids/decision-aids.html',
  '07_Evidence_and_Reading/Landmark_Trials/shelf-mode.html',
  '07_Evidence_and_Reading/Inpatient_Evidence/evidence_inpatient.md',
  '14_Tracks/Resident/cl_reference.md',
];
const SUMMARY_PAGES = ['delirium.md', 'agitation.md'];
const QUESTION_PAGE = 'delirium.md';

const sentences = text => text.split(/(?<=[.!?])\s+/);
const NAMES_BENZO = /\bbenzo(?:diazepine)?s?\b/i;
const NAMES_WITHDRAWAL = /withdrawal/i;
const CARVES_EXCEPTION = /\b(?:except|unless|only|outside|single exception)\b/i;
const KEEPS_IT_OPEN = /main exception|another specific indication|separate indications?|seizure|catatonia|toxidrome|usually/i;
const DELIRIUM_CONTEXT = /deliri/i;

const isSubject = s => NAMES_BENZO.test(s) && NAMES_WITHDRAWAL.test(s);
const saysWithdrawalOnly = s => isSubject(s) && CARVES_EXCEPTION.test(s) && !KEEPS_IT_OPEN.test(s);

function strings(node, out = []) {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) node.forEach(v => strings(v, out));
  else if (node && typeof node === 'object') Object.values(node).forEach(v => strings(v, out));
  return out;
}

// Every sentence on the chosen surfaces that sits in a delirium context.
function units() {
  const out = [];
  for (const file of FILES) {
    for (const line of read(file).split('\n')) {
      if (!DELIRIUM_CONTEXT.test(line)) continue;
      for (const s of sentences(line)) out.push({ where: file, s });
    }
  }
  const summaries = JSON.parse(read('topic_meta.json'));
  for (const page of SUMMARY_PAGES) {
    assert.ok(summaries[page], `topic_meta.json has no ${page} entry`);
    for (const text of strings(summaries[page])) {
      if (page !== 'delirium.md' && !DELIRIUM_CONTEXT.test(text)) continue;
      for (const s of sentences(text)) out.push({ where: `topic_meta.json › ${page}`, s });
    }
  }
  const bank = JSON.parse(read('question_bank.json'));
  for (const item of bank.items) {
    if (!(item.pages || []).includes(QUESTION_PAGE)) continue;
    for (const text of strings([item.stem, item.options, item.why, item.pearl, item.evidence])) {
      for (const s of sentences(text)) out.push({ where: `question_bank.json › ${item.id}`, s });
    }
  }
  return out;
}

// The sixteen sentences as they read before the change. Each must be caught.
const STALE = [
  "Don't sedate your way past it — benzodiazepines worsen delirium except in alcohol or benzodiazepine withdrawal.",
  'Treat as medical emergency: remove deliriogenic medications, correct causes, prevent falls, and avoid benzodiazepines except withdrawal.',
  'Offer PO before any IM — not a benzodiazepine in delirium or an older adult unless alcohol/benzo withdrawal',
  'Flag that benzodiazepines can worsen delirium, unless this is alcohol or sedative withdrawal.',
  'Avoid benzodiazepines unless withdrawal-related.',
  'Benzodiazepines worsen delirium (except in alcohol/benzo withdrawal) and increase fall risk.',
  'Delirium is a medical emergency: treat the cause and stop deliriogenic drugs; avoid benzodiazepines unless withdrawal-related.',
  'Use benzodiazepines only for alcohol/benzodiazepine withdrawal delirium',
  '**Benzodiazepines worsen delirium** — except when the delirium is withdrawal-related.',
  'Benzodiazepines worsen delirium except when the cause is alcohol or sedative withdrawal, where they are the treatment.',
  'The reflexive benzodiazepine deepens delirium unless the cause is alcohol or sedative withdrawal.',
  'Benzodiazepines worsen delirium and increase fall risk in older patients; they are appropriate only when the cause is alcohol or sedative withdrawal.',
  'If pharmacotherapy is needed, use the lowest effective antipsychotic dose; avoid benzodiazepines unless the cause is alcohol or sedative withdrawal.',
  'Benzodiazepines are appropriate only for alcohol and sedative withdrawal — in other delirium they worsen confusion and increase aspiration and fall risk.',
  'Benzodiazepines worsen delirium — reserve them for alcohol and sedative withdrawal only; antipsychotics at the lowest effective dose.',
  'Avoid benzodiazepines, with the single exception of alcohol or sedative withdrawal, where they are the treatment.',
];

// The same sentences as they read now, plus the one left alone because it says "usually".
const CURRENT = [
  "Don't sedate your way past it — benzodiazepines worsen delirium; the main exception is alcohol or sedative withdrawal, and seizures, catatonia and some toxidromes are separate indications.",
  'Treat as medical emergency: remove deliriogenic medications, correct causes, prevent falls, and avoid benzodiazepines outside withdrawal or another specific indication (seizure, catatonia, some toxidromes).',
  'Offer PO before any IM — not a benzodiazepine in delirium or an older adult unless alcohol/sedative withdrawal or another specific indication (seizure, catatonia, toxidrome)',
  'Flag that benzodiazepines can worsen delirium; withdrawal is the main exception, and seizures, catatonia and some toxidromes are separate indications.',
  'Avoid benzodiazepines unless withdrawal-related or the team is treating a seizure, catatonia or a specific toxidrome.',
  'Benzodiazepines worsen delirium (alcohol or sedative withdrawal is the main exception) and increase fall risk.',
  'In delirium, reserve benzodiazepines for alcohol or sedative withdrawal (the main exception) or another specific indication: seizure, catatonia, some toxidromes',
  '**Benzodiazepines worsen delirium** — the main exception is withdrawal-related delirium; seizures, catatonia and some toxidromes are separate indications.',
  'The reflexive benzodiazepine deepens delirium; alcohol or sedative withdrawal is the main exception.',
  'avoid benzodiazepines unless the cause is alcohol or sedative withdrawal or there is another specific indication.',
  'Benzodiazepines belong mainly to alcohol and sedative withdrawal; seizures, catatonia and some toxidromes are separate indications.',
  'Avoid benzodiazepines, with the main exception of alcohol or sedative withdrawal, where they are the treatment; seizures, catatonia and some toxidromes are separate indications the team decides.',
  'Delirium is acute/fluctuating inattention; benzodiazepines usually worsen it unless withdrawal is the cause.',
  'Benzodiazepines worsen non-withdrawal delirium.',
];

test('J5 fixtures: every earlier wording is caught', () => {
  const missed = STALE.filter(s => !saysWithdrawalOnly(s));
  assert.deepEqual(missed, [], 'the rule no longer recognises a wording it was written to catch');
});

test('J5 fixtures: the approved wording, and the "usually" sentence, pass', () => {
  const flagged = CURRENT.filter(saysWithdrawalOnly);
  assert.deepEqual(flagged, [], 'the rule flags wording that names the main exception or another indication');
});

test('J5 the guard is reading real text on every chosen surface', () => {
  const subjects = units().filter(u => isSubject(u.s));
  const surfaces = new Set(subjects.map(u => u.where.split(' › ')[0]));
  assert.ok(subjects.length >= 10, `only ${subjects.length} benzodiazepine-and-withdrawal sentences found; the surfaces moved or the splitter broke`);
  for (const expected of [...FILES, 'topic_meta.json', 'question_bank.json']) {
    assert.ok(surfaces.has(expected), `no benzodiazepine-and-withdrawal sentence found in ${expected}; the guard would pass vacuously there`);
  }
});

test('J5 no bedside or tested surface teaches benzodiazepines in delirium as withdrawal-only', () => {
  const bad = units().filter(u => saysWithdrawalOnly(u.s)).map(u => `${u.where}: ${u.s.slice(0, 200)}`);
  assert.deepEqual(bad, [], 'withdrawal is the main exception; seizures, catatonia and some toxidromes are separate indications (J5)');
});
