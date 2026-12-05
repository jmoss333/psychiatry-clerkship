// Contract for the list behind Today's "Updated since you read it" rows: content_updates.py derives
// [{ref, updated}] from a built site's content/*.md, reading the author's content-updated marker with
// the same rule as the reader's notice (frontdoor/fd_page_changed.js); build_deploy.py inlines it as
// FD_CONTENT_UPDATES and resident_section.py swaps in its own; the shell hands it to fdToday with the
// device's progress and page-seen stores. The renderer itself is pinned in tests/fd-today.test.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const SITE = new URL('../13_Faculty_Resources/_automation/site_build/', import.meta.url);
const read = (p) => readFileSync(new URL(p, SITE), 'utf8');
const PY = new URL('content_updates.py', SITE).pathname;
// eslint-disable-next-line no-new-func
const { fdPageContentVersion } = new Function(`${read('frontdoor/fd_page_changed.js')}\nreturn {fdPageContentVersion};`)();

function derive(files) {
  const dir = mkdtempSync(join(tmpdir(), 'content-updates-'));
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    return JSON.parse(execFileSync('python3', [PY, '--content', dir], { encoding: 'utf8' }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('derive lists every marked reading, newest first, ties by ref, refs and dates only', () => {
  const got = derive({
    'b.md': '# B\n<!-- content-updated: 2026-11-24 -->\ntext\n',
    'a.md': '# A\n\n<!--content-updated:2026-11-24-->\n',
    'c.md': '# C\n<!-- CONTENT-UPDATED: 2026-12-01 -->\n',
    'old.md': '# Old\n<!-- content-updated: 2026-10-02 -->\n',
    'none.md': '# None\nA plain page.\n',
    'notes.txt': '<!-- content-updated: 2026-12-03 -->',
  });
  assert.deepEqual(got, [
    { ref: 'c.md', updated: '2026-12-01' },
    { ref: 'a.md', updated: '2026-11-24' },
    { ref: 'b.md', updated: '2026-11-24' },
    { ref: 'old.md', updated: '2026-10-02' },
  ]);
});

test('a marker the reader would ignore is not announced either', () => {
  assert.deepEqual(derive({
    'bad-day.md': '<!-- content-updated: 2026-02-30 -->',
    'short.md': '<!-- content-updated: 26-11-24 -->',
    'bare.md': 'content-updated: 2026-11-24',
    'word.md': '<!-- content-updated: soon -->',
    'misspelt.md': '<!-- content_updated: 2026-11-24 -->',
  }), []);
});

test('the build reads the marker exactly as the reader does', () => {
  const samples = [
    '# T\n<!-- content-updated: 2026-11-24 -->\n', '<!--content-updated:2026-11-24-->',
    '<!-- Content-Updated: 2026-11-24 -->', '<!-- content-updated: 2026-02-29 -->',
    '<!-- content-updated: 2028-02-29 -->', '<!-- content-updated: 2026-13-01 -->',
    '<!-- content-updated: 2026-11-01 -->\n<!-- content-updated: 2026-11-24 -->', 'none', '',
  ];
  const files = Object.fromEntries(samples.map((t, i) => [`p${i}.md`, t]));
  const byRef = Object.fromEntries(derive(files).map((r) => [r.ref, r.updated]));
  samples.forEach((t, i) => assert.equal(byRef[`p${i}.md`] || '', fdPageContentVersion(t), JSON.stringify(t)));
});

test('the shell carries the needle once and hands the list to Today with the device stores', () => {
  const shell = read('spa_index.html');
  assert.equal(shell.split('var FD_CONTENT_UPDATES=null;').length - 1, 1);
  assert.match(shell, /live\.contentUpdates=facultyPreviewRequest\?null:FD_CONTENT_UPDATES;/, 'a faculty preview has no learner to remind');
  assert.match(shell, /live\.pageSeen=facultyPreviewRequest\?\{\}:fdPageSeenLoad\(fdPageSeenStore\(\)\);/, 'the reader\'s own store, read through its own guarded loader');
  assert.ok(shell.indexOf('/*__FD_PAGE_CHANGED__*/') > -1 && shell.indexOf('/*__FD_TODAY__*/') > -1);
  assert.doesNotMatch(shell, /fetch\(['"]content_updates/, 'inlined, never fetched: Today renders it at first paint');
});

test('the MS3 build inlines the list from its built pages; the resident build swaps in its own', () => {
  const build = read('build_deploy.py');
  const resident = read('resident_section.py');
  const pyModule = read('content_updates.py');
  assert.match(pyModule, /NEEDLE = "var FD_CONTENT_UPDATES=null;"/);
  assert.match(build, /_spa_t\.count\(_content_updates\.NEEDLE\)!=1/, 'a missing needle aborts the build');
  assert.match(build, /_content_updates\.inline\(OUT\+"\/content"\)/, 'from the built pages, not the source tree');
  assert.ok(build.indexOf('_content_updates.NEEDLE') < build.indexOf('open(_spa_out,"w",encoding="utf-8").write(_spa_t)'), 'before the index is written');
  assert.match(resident, /_updates_ms3_inline=_content_updates\.inline\(MS3\+"\/content"\)/, 'matches the exact MS3 value...');
  assert.match(resident, /ix\.replace\(_updates_ms3_inline,_content_updates\.inline\(OUT\+"\/content"\)\)/, '...and swaps in its own');
  assert.ok(resident.indexOf('_updates_ms3_inline') < resident.indexOf('open(OUT+"/index.html","w",encoding="utf-8").write(ix)'), 'before the resident index is written');
});
