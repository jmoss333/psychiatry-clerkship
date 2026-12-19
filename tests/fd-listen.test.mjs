// Contract for the Reader's "Listen" player (fd_reader.js fdReaderListen) and the build index that
// feeds it (site_build/narration_index.py). The player renders only what the index lists; the index
// lists only Clinical-Review-approved narrations whose page is still attested at the hash the script
// was written from. Evaluates the real snippet bodies the same way tests/fd-reader.test.mjs does.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';

const BUILD = '../13_Faculty_Resources/_automation/site_build';
const read = (p) => readFileSync(new URL(`${BUILD}/${p}`, import.meta.url), 'utf8');

// eslint-disable-next-line no-new-func
const make = new Function(`
  ${read('phase_policy.js')}
  ${read('frontdoor/fd_state.js')}
  ${read('frontdoor/fd_data.js')}
  ${read('frontdoor/fd_today.js')}
  ${read('frontdoor/fd_block.js')}
  ${read('frontdoor/fd_reader.js')}
  return { fdReader: fdReader, fdReaderListen: fdReaderListen };
`);
const F = make();

const NARR = {
  voice: 'Josh Pro',
  pages: { 'delirium.md': { src: 'audio/narration/delirium.mp3', minutes: 6, reviewedAt: '2026-12-11' } },
};
const IDX = { byRef: { 'delirium.md': { ref: 'delirium.md', kind: 'read', title: 'Delirium', summary: 'Lead.', points: [] },
  'suicide.md': { ref: 'suicide.md', kind: 'read', title: 'Suicide', summary: 'Lead.', points: [] } }, weeks: [] };

test('no entry, no player', () => {
  assert.equal(F.fdReaderListen(null, 'delirium.md'), '');
  assert.equal(F.fdReaderListen({ pages: {} }, 'delirium.md'), '');
  assert.equal(F.fdReaderListen(NARR, 'catatonia.md'), '');
  assert.equal(F.fdReaderListen({ pages: { 'x.md': { src: '' } } }, 'x.md'), '');
});

test('the player says it is an AI narration, loads nothing until played, and names the page as the reference', () => {
  const html = F.fdReaderListen(NARR, 'delirium.md');
  assert.match(html, /class="fd-listen"/);
  assert.match(html, /AI narration in Dr\. Moss&#39;s voice · 6 min/);
  assert.match(html, /<audio class="fd-listen__audio" controls preload="none" src="audio\/narration\/delirium\.mp3">/);
  assert.match(html, /The written page is the reference/);
});

test('the Reader puts the player under the lead on an ordinary page', () => {
  const html = F.fdReader(IDX, { ref: 'delirium.md', thread: { narration: NARR } }, '<p>Body</p>');
  const lead = html.indexOf('fd-article__lead'), listen = html.indexOf('fd-listen'), body = html.indexOf('fd-article__body');
  assert.ok(lead > -1 && listen > lead && body > listen, 'lead, then Listen, then body');
});

test('on a page with the crisis block the player follows the body', () => {
  const narr = { voice: 'Josh Pro', pages: { 'suicide.md': { src: 'audio/narration/suicide.mp3', minutes: 6 } } };
  const html = F.fdReader(IDX, { ref: 'suicide.md', thread: { narration: narr } },
    '<div class="crisis-block-hook">contacts</div><p>Body</p>');
  assert.ok(html.indexOf('crisis-block-hook') < html.indexOf('class="fd-listen"'), 'crisis block before Listen');
});

test('no narration index, no player, and the Reader is otherwise unchanged', () => {
  const withNone = F.fdReader(IDX, { ref: 'delirium.md', thread: {} }, '<p>Body</p>');
  assert.equal(withNone.indexOf('fd-listen'), -1);
});

// ---- narration_index.py over a fixture library -------------------------------------------------
const INDEX_PY = fileURLToPath(new URL(`${BUILD}/narration_index.py`, import.meta.url));

const made = [];
after(() => { for (const d of made) rmSync(d, { recursive: true, force: true }); });
function fixture(rows, reviewed, files) {
  const root = mkdtempSync(join(tmpdir(), 'narr-'));
  made.push(root);
  mkdirSync(join(root, '12_Media/narration/audio'), { recursive: true });
  mkdirSync(join(root, '13_Faculty_Resources'), { recursive: true });
  writeFileSync(join(root, '12_Media/narration/narration_manifest.json'),
    JSON.stringify({ voice: { name: 'Josh Pro' }, scripts: rows }));
  writeFileSync(join(root, '13_Faculty_Resources/reviewed.json'), JSON.stringify(reviewed));
  for (const f of files) writeFileSync(join(root, '12_Media/narration/audio', f), 'ID3 audio bytes');
  return root;
}
const run = (root, site = 'ms3') => {
  try {
    return { ok: true, out: JSON.parse(execFileSync('python3', [INDEX_PY, root, site], { encoding: 'utf8' })) };
  } catch (err) {
    return { ok: false, out: String(err.stdout || '') };
  }
};
const H = 'a'.repeat(40), H2 = 'b'.repeat(40);
const row = (slug, status, extra = {}, sites = ['ms3', 'res']) => ({ slug, sites, pageContentHash: H,
  pageReviewedAt: '2026-12-11', audio: { status, file: slug.replace('.md', '.mp3'), seconds: 384, ...extra } });

test('index: only approved rows at the attested hash are listed', () => {
  const root = fixture(
    [row('delirium.md', 'approved'), row('welcome.md', 'pending-review'), row('stale.md', 'approved')],
    { 'delirium.md': { status: 'reviewed', contentHash: H }, 'welcome.md': { status: 'reviewed', contentHash: H }, 'stale.md': { status: 'reviewed', contentHash: H2 } },
    ['delirium.mp3', 'welcome.mp3', 'stale.mp3']);
  const r = run(root);
  assert.ok(r.ok);
  assert.deepEqual(Object.keys(r.out.pages), ['delirium.md']);
  assert.equal(r.out.pages['delirium.md'].src, 'audio/narration/delirium.mp3');
  assert.equal(r.out.pages['delirium.md'].minutes, 6);
});

test('index: a page reopened for review (status pending, hash kept) loses its player', () => {
  const root = fixture(
    [row('delirium.md', 'approved'), row('nohash.md', 'approved')],
    { 'delirium.md': { status: 'pending', contentHash: H }, 'nohash.md': { status: 'reviewed', contentHash: '' } },
    ['delirium.mp3', 'nohash.mp3']);
  const r = run(root);
  assert.ok(r.ok);
  assert.deepEqual(Object.keys(r.out.pages), []);
});

test('index: an approved row whose file is missing aborts the build', () => {
  const root = fixture([row('delirium.md', 'approved')], { 'delirium.md': { status: 'reviewed', contentHash: H } }, []);
  const r = run(root);
  assert.equal(r.ok, false);
  assert.match(r.out, /BUILD ABORTED — narration: delirium\.md: approved narration file is missing/);
});

test('index: an approved row with no duration aborts the build', () => {
  const root = fixture([row('delirium.md', 'approved', { seconds: 0 })], { 'delirium.md': { status: 'reviewed', contentHash: H } }, ['delirium.mp3']);
  assert.equal(run(root).ok, false);
});

test('index: a row speaks only on the sites it lists (welcome.md differs per site)', () => {
  const root = fixture(
    [row('welcome.md', 'approved', {}, ['ms3']), row('cl_reference.md', 'approved', {}, ['res']), row('delirium.md', 'approved')],
    { 'welcome.md': { status: 'reviewed', contentHash: H }, 'cl_reference.md': { status: 'reviewed', contentHash: H }, 'delirium.md': { status: 'reviewed', contentHash: H } },
    ['welcome.mp3', 'cl_reference.mp3', 'delirium.mp3']);
  assert.deepEqual(Object.keys(run(root, 'ms3').out.pages), ['delirium.md', 'welcome.md']);
  assert.deepEqual(Object.keys(run(root, 'res').out.pages), ['cl_reference.md', 'delirium.md']);
});

test('index: an approved row without sites aborts the build', () => {
  const r0 = row('delirium.md', 'approved');
  delete r0.sites;
  const root = fixture([r0], { 'delirium.md': { status: 'reviewed', contentHash: H } }, ['delirium.mp3']);
  const r = run(root);
  assert.equal(r.ok, false);
  assert.match(r.out, /delirium\.md: approved narration needs sites/);
});

const R2 = 'https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev/listen/v1/';
const r2row = (slug, url, extra = {}) => ({ slug, sites: ['ms3', 'res'], pageContentHash: H,
  pageReviewedAt: '2026-12-11', audio: { status: 'approved', url, seconds: 336, ...extra } });

test('index: an approved R2 row streams from its URL and copies nothing', () => {
  const url = R2 + 'catatonia/catatonia--0015ffc.mp3';
  const root = fixture([r2row('catatonia.md', url)], { 'catatonia.md': { status: 'reviewed', contentHash: H } }, []);
  const r = run(root);
  assert.ok(r.ok, r.out);
  assert.equal(r.out.pages['catatonia.md'].src, url);
  assert.equal(r.out.pages['catatonia.md'].file, null);
});

test('index: an R2 URL off the allowed host or prefix aborts the build', () => {
  for (const url of ['https://evil.example/listen/v1/catatonia/c.mp3',
                     'https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev/catatonia/catatonia--0015ffc.mp3',
                     R2 + 'catatonia/c.mp3?x=1', R2 + 'catatonia/c.wav', R2 + '../c.mp3']) {
    const root = fixture([r2row('catatonia.md', url)], { 'catatonia.md': { status: 'reviewed', contentHash: H } }, []);
    const r = run(root);
    assert.equal(r.ok, false, url);
    assert.match(r.out, /audio\.url must be a plain \.mp3 URL/);
  }
});

test('index: an approved row with both file and url, or neither, aborts the build', () => {
  const both = r2row('catatonia.md', R2 + 'catatonia/catatonia--0015ffc.mp3', { file: 'catatonia.mp3' });
  const neither = r2row('catatonia.md', R2 + 'x.mp3');
  delete neither.audio.url;
  for (const rw of [both, neither]) {
    const root = fixture([rw], { 'catatonia.md': { status: 'reviewed', contentHash: H } }, ['catatonia.mp3']);
    assert.match(run(root).out, /exactly one of audio\.file or audio\.url/);
  }
});

test('index: a generated R2 row is a draft and renders no player', () => {
  const root = fixture([r2row('catatonia.md', R2 + 'catatonia/catatonia--0015ffc.mp3', { status: 'generated' })],
    { 'catatonia.md': { status: 'reviewed', contentHash: H } }, []);
  assert.deepEqual(Object.keys(run(root).out.pages), []);
});

test('the sites\' Content-Security-Policy lets the R2 host play audio, and only in media-src', () => {
  const src = readFileSync(fileURLToPath(new URL(`${BUILD}/build_deploy.py`, import.meta.url)), 'utf8');
  const csp = src.match(/Content-Security-Policy: ([^\\]+)\\n/)[1];
  const dirs = Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]));
  assert.deepEqual(dirs['media-src'].filter((t) => t.includes('r2.dev')), [R2.replace('/listen/v1/', '')]);
  for (const [k, v] of Object.entries(dirs)) if (k !== 'media-src') assert.ok(!v.some((t) => t.includes('r2.dev')), k);
});

test('index: the real manifest validates', () => {
  const repo = fileURLToPath(new URL('..', import.meta.url));
  assert.ok(run(repo, 'ms3').ok);
  assert.ok(run(repo, 'res').ok);
});
