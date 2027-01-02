// The order in which Today's five brings in the question bank (site_build/core_questions.py): signed
// questions only, high-yield ones first, topics taking turns.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCRIPT = join(ROOT, '13_Faculty_Resources/_automation/site_build/core_questions.py');
const order = (items, site = 'ms3') => {
  const dir = mkdtempSync(join(tmpdir(), 'core-questions-'));
  try {
    writeFileSync(join(dir, 'bank.json'), JSON.stringify({ items }));
    return JSON.parse(execFileSync('python3', [SCRIPT, '--bank', join(dir, 'bank.json'), '--site', site], { encoding: 'utf8' }));
  } finally { rmSync(dir, { recursive: true }); }
};
const q = (id, category, more) => ({ id, category, status: 'attested', ...more });

test('an unsigned or retired question is never in the list', () => {
  const list = order([
    q('qb_mood_001', 'mood'), q('qb_mood_002', 'mood', { status: 'draft', hy: true }), q('qb_mood_003', 'mood', { retired: true }),
    q('qb_mood_004', 'mood', { status: 'Attested' }), { id: 'qb_mood_005', category: 'mood', hy: true },
  ]);
  assert.deepEqual(list, { n: 1, ids: ['qb_mood_001'] });
});

test('high-yield questions come first and topics take turns, safety leading; an unknown topic is last in its turn', () => {
  const list = order([
    q('qb_art_001', 'art', { hy: true }), q('qb_mood_002', 'mood', { hy: true }), q('qb_mood_001', 'mood', { hy: true }),
    q('qb_saf_001', 'safety'), q('qb_saf_002', 'safety', { hy: true }), q('qb_psy_001', 'psychosis'), q('qb_mood_003', 'mood'),
  ]);
  assert.deepEqual(list.ids, ['qb_saf_002', 'qb_mood_001', 'qb_art_001', 'qb_mood_002', 'qb_saf_001', 'qb_psy_001', 'qb_mood_003']);
});

test('the core list is 40 questions on one site and 24 on the other, and the rest follow it', () => {
  const items = Array.from({ length: 50 }, (_, i) => q(`qb_mood_${String(i + 1).padStart(3, '0')}`, 'mood'));
  assert.equal(order(items).n, 40);
  assert.equal(order(items, 'res').n, 24);
  assert.deepEqual(order(items, 'res').ids, order(items).ids);
  assert.equal(order(items).ids.length, 50);
});

test('every question and topic in the bank fits the list and the day\'s record', () => {
  const bank = JSON.parse(readFileSync(join(ROOT, 'question_bank.json'), 'utf8')).items;
  const five = readFileSync(join(ROOT, '13_Faculty_Resources/_automation/site_build/todays_five.js'), 'utf8');
  const fits = new Function(`${five} return FIVE_ID;`)();
  const topics = readFileSync(SCRIPT, 'utf8').match(/TOPICS = \(([\s\S]*?)\)/)[1];
  assert.deepEqual(bank.filter((item) => !fits.test(item.id)).map((item) => item.id), []);
  assert.deepEqual([...new Set(bank.map((item) => item.category))].filter((topic) => !topics.includes(`"${topic}"`)), []);
});
