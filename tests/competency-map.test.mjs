/* competency_map.json labels every shipped page, practice case, assessment form and quiz
   item with the competency codes it serves. The labels live in that one file so that
   tagging never edits a page or a question and so can never move an attestation hash.

   What this pins:
     1. the real map is internally consistent and points at nothing that no longer exists
        (a renamed page or a removed case must be renamed or removed in the map too);
     2. the integrity check really does catch a dangling reference and an unknown code;
     3. completeness is REPORT-ONLY: a shipped page the map does not mention passes
        --check and fails only --strict. New pages land untagged and show up in the
        report's "Not yet tagged" list; they do not turn anyone's PR red.

   Nothing here reads review state: the integrity check looks at ids and paths only, so
   faculty sign-offs cannot change its result.

   Report: python3 13_Faculty_Resources/_automation/competency_coverage.py */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import test, { after } from 'node:test';

const repo = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(repo, '13_Faculty_Resources', '_automation', 'competency_coverage.py');
const SHIPPED = '13_Faculty_Resources/_automation/site_build/shipped_pages.json';
const REGISTRIES = [
  'competency_map.json',
  'question_bank.json',
  'communication_cases.json',
  'reasoning_cases.json',
  'reasoning_cases_resident.json',
  'family_systems_scenarios.json',
  SHIPPED,
];

const run = (args, root = repo) =>
  spawnSync('python3', [SCRIPT, '--root', root, ...args], { encoding: 'utf8' });

/* A throwaway copy of exactly what the script reads, so a test can break the map without
   touching the real one. */
const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

function fixture(mutate) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'competency-map-'));
  made.push(root);
  const map = JSON.parse(fs.readFileSync(path.join(repo, 'competency_map.json'), 'utf8'));
  const files = [
    ...REGISTRIES,
    ...Object.keys(map.tags.caseJourneys),
    ...Object.keys(map.tags.assessmentForms),
  ];
  for (const rel of files) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.copyFileSync(path.join(repo, rel), path.join(root, rel));
  }
  mutate(map);
  fs.writeFileSync(path.join(root, 'competency_map.json'), JSON.stringify(map));
  return root;
}

test('the competency map is consistent and points only at things that exist', () => {
  const result = run(['--check']);
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('an unmodified fixture passes, so the failures below are caused by the mutation', () => {
  const result = run(['--check'], fixture(() => {}));
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('a tag on a page that no longer ships is caught', () => {
  const root = fixture(map => {
    map.tags.pages['03_Core_Topics/renamed_away.md'] = { roles: ['teach'], competencies: ['C01'] };
  });
  const result = run(['--check'], root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /renamed_away\.md.*not a shipped page source/);
});

test('an unknown competency code and an unknown quiz item are caught', () => {
  const root = fixture(map => {
    const first = Object.keys(map.tags.questions)[0];
    map.tags.questions[first] = ['C99'];
    map.tags.questions.qb_no_such_item = ['C01'];
  });
  const result = run(['--check'], root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unknown competency code 'C99'/);
  assert.match(result.stderr, /qb_no_such_item.*no such question/);
});

test('a page cannot be both tagged and listed as untagged', () => {
  const root = fixture(map => {
    const tagged = Object.keys(map.tags.pages)[0];
    map.untagged.pages[tagged] = 'Listed twice.';
  });
  const result = run(['--check'], root);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /also listed under untagged\.pages/);
});

test('a shipped page the map does not mention is reported, and fails only --strict', () => {
  // Count from what is untagged today: a new page may land untagged (point 3 above), and
  // that must not turn this test red.
  const before = run([], fixture(() => {})).stdout.match(/^## Not yet tagged \((\d+)\)/m);
  const expected = Number(before?.[1] ?? 0) + 1;

  let dropped;
  const root = fixture(map => {
    dropped = Object.keys(map.tags.pages)[0];
    delete map.tags.pages[dropped];
  });
  const check = run(['--check'], root);
  assert.equal(check.status, 0, check.stderr);
  assert.ok(check.stdout.includes(`${expected} shipped item(s) not yet tagged`), check.stdout);

  const report = run([], root);
  assert.equal(report.status, 0, report.stderr);
  assert.ok(report.stdout.includes(`## Not yet tagged (${expected})`));
  assert.ok(report.stdout.includes(dropped));

  const strict = run(['--strict'], root);
  assert.equal(strict.status, 1);
  assert.ok(strict.stderr.includes(dropped));
});

test('the report marks a row whose computed verdict moved since its review', () => {
  const root = fixture(map => {
    // Remove every assessment form: rows that leaned on one drop a leg.
    map.tags.assessmentForms = {};
  });
  const report = run([], root);
  assert.equal(report.status, 0, report.stderr);
  assert.ok(report.stdout.includes('| changed since review |'));
});

test('a map that cannot be read exits 2 (could not check), not 0', () => {
  const root = fixture(() => {});
  fs.writeFileSync(path.join(root, 'competency_map.json'), '{ not json');
  assert.equal(run(['--check'], root).status, 2);
});
