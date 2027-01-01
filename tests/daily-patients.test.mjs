// The home page's patient of the day is read from the pharmacy page, never copied: the builder runs
// that page's own model against the feed a build just wrote.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const path = (p) => new URL(`../${p}`, import.meta.url).pathname;
const read = (p) => readFileSync(path(p), 'utf8');
const SCRIPT = path('13_Faculty_Resources/_automation/site_build/daily_patients.py');
const PAGE = read('05_Psychopharmacology/Pharmacy/pharmacy.html');
const tmp = mkdtempSync(join(tmpdir(), 'daily-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const feedFile = join(tmp, 'feed.json');
const rows = (feed) => { writeFileSync(feedFile, JSON.stringify(feed)); return JSON.parse(execFileSync('python3', [SCRIPT, '--feed', feedFile], { encoding: 'utf8' })); };
const signed = (keep = () => true) => ({ schemaVersion: 1, cards: [], agents: JSON.parse(read('pharmacy.json')).records.filter(keep)
  .map((r) => ({ id: r.id, generic: r.generic, contraindications: r.contraindications, monitoring: r.monitoring,
    review: { reviewer: 'T', lastReviewed: '2026-12-31' } })) });

test('every signed card: every drill patient is offered once, with the words the page carries', () => {
  const all = rows(signed());
  const ids = [...PAGE.matchAll(/^  \{id:'([a-z0-9-]+)',patient:/gm)].map((m) => m[1]);
  assert.ok(ids.length > 30);
  assert.deepEqual(all.map((r) => r.id), [...ids].sort());
  assert.equal(new Set(all.map((r) => r.drill)).size, 2);
  for (const r of all) {
    assert.ok(PAGE.replaceAll("\\'", "'").includes(r.patient), r.id);
    assert.deepEqual(Object.keys(r), ['id', 'drill', 'patient'], 'the answer is never sent to the home page');
  }
});

test('only signed cards count, and none signed is an empty list', () => {
  assert.deepEqual(rows(signed((r) => r.id === 'lithium')).map((r) => r.id), ['lithium-tsh']);
  assert.deepEqual(rows(signed(() => false)), []);
});

test('a feed with an unsigned drug stops the build instead of showing something', () => {
  const feed = signed(); delete feed.agents[0].review;
  writeFileSync(feedFile, JSON.stringify(feed));
  const done = spawnSync('python3', [SCRIPT, '--feed', feedFile], { encoding: 'utf8' });
  assert.notEqual(done.status, 0);
  assert.match(done.stderr, /without a faculty review/);
});
