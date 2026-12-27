// Contract for the Reader's "Listen" player (fd_reader.js fdReaderListen) and the build index that
// feeds it (site_build/narration_index.py). The player renders only what the index lists; the index
// lists only narrations whose audio.status is "shipped" and whose page is still attested at the hash
// the script was written from; the audio is a public object in the clerkship-listen bucket, never a
// file in the build. Evaluates the real snippet bodies the same way tests/fd-reader.test.mjs does.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

const ORIGIN = 'https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev';
const url = (stem, blob7 = 'abc1234') => `${ORIGIN}/listen/v1/${stem}/${stem}--${blob7}.mp3`;
const NARR = {
  voice: 'Josh Pro',
  pages: { 'delirium.md': { src: url('delirium'), minutes: 6, reviewedAt: '2026-12-11' } },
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
  assert.ok(html.includes(`<audio class="fd-listen__audio" controls preload="none" src="${url('delirium')}">`));
  assert.doesNotMatch(html, /autoplay/i);
  assert.match(html, /The written page is the reference/);
});

test('a page edited since its recording says so in the box, and says which one to go by', () => {
  const edited = { ...NARR, pages: { 'delirium.md': { ...NARR.pages['delirium.md'], edited: true } } };
  assert.match(F.fdReaderListen(edited, 'delirium.md'), /The page has been edited since this was recorded, so go by the page\./);
  assert.doesNotMatch(F.fdReaderListen(NARR, 'delirium.md'), /edited since/);
});

test('the Reader puts the player under the lead on an ordinary page', () => {
  const html = F.fdReader(IDX, { ref: 'delirium.md', thread: { narration: NARR } }, '<p>Body</p>');
  const lead = html.indexOf('fd-article__lead'), listen = html.indexOf('fd-listen'), body = html.indexOf('fd-article__body');
  assert.ok(lead > -1 && listen > lead && body > listen, 'lead, then Listen, then body');
});

test('on a page with the crisis block the player follows the body', () => {
  const narr = { voice: 'Josh Pro', pages: { 'suicide.md': { src: url('suicide'), minutes: 6 } } };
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
function fixture(rows, reviewed) {
  const root = mkdtempSync(join(tmpdir(), 'narr-'));
  made.push(root);
  mkdirSync(join(root, '12_Media/narration'), { recursive: true });
  mkdirSync(join(root, '13_Faculty_Resources'), { recursive: true });
  writeFileSync(join(root, '12_Media/narration/narration_manifest.json'),
    JSON.stringify({ voice: { name: 'Josh Pro' }, scripts: rows }));
  writeFileSync(join(root, '13_Faculty_Resources/reviewed.json'), JSON.stringify(reviewed));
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
  pageReviewedAt: '2026-12-11', audio: { status, url: url(slug.replace('.md', '')), blob7: 'abc1234', duration_secs: 384.2, ...extra } });

test('index: only shipped rows at the attested hash are listed', () => {
  const root = fixture(
    [row('delirium.md', 'shipped'), row('welcome.md', 'pending-review'), row('stale.md', 'shipped')],
    { 'delirium.md': { status: 'reviewed', contentHash: H }, 'welcome.md': { status: 'reviewed', contentHash: H }, 'stale.md': { status: 'reviewed', contentHash: H2 } });
  const r = run(root);
  assert.ok(r.ok);
  assert.deepEqual(Object.keys(r.out.pages), ['delirium.md']);
  assert.equal(r.out.pages['delirium.md'].src, url('delirium'));
  assert.equal(r.out.pages['delirium.md'].minutes, 6);
});

test('index: every status below shipped lists nothing, including the old "approved"', () => {
  for (const status of ['none', 'pending-review', 'approved-script', 'generated', 'listened', 'approved', 'Shipped', '']) {
    const root = fixture([row('delirium.md', status)], { 'delirium.md': { status: 'reviewed', contentHash: H } });
    for (const site of ['ms3', 'res']) {
      const r = run(root, site);
      assert.ok(r.ok, status);
      assert.deepEqual(r.out.pages, {}, `${status} on ${site}`);
    }
  }
});

test('index: a page reopened for review (status pending, hash kept) loses its player', () => {
  const root = fixture(
    [row('delirium.md', 'shipped'), row('nohash.md', 'shipped')],
    { 'delirium.md': { status: 'pending', contentHash: H }, 'nohash.md': { status: 'reviewed', contentHash: '' } });
  const r = run(root);
  assert.ok(r.ok);
  assert.deepEqual(Object.keys(r.out.pages), []);
});

test('index: a shipped row whose url is off-host, off-layout or another page\'s aborts the build', () => {
  const bad = [
    { url: 'https://example.com/listen/v1/delirium/delirium--abc1234.mp3' },
    { url: `${ORIGIN}/delirium/delirium--abc1234.mp3` },
    { url: url('delirium', 'fffffff') },
    { url: url('suicide') },
    { url: 'audio/narration/delirium.mp3' },
    { url: undefined },
    { blob7: 'ABC1234' },
    { blob7: undefined },
  ];
  for (const extra of bad) {
    const root = fixture([row('delirium.md', 'shipped', extra)], { 'delirium.md': { status: 'reviewed', contentHash: H } });
    const r = run(root);
    assert.equal(r.ok, false, JSON.stringify(extra));
    assert.match(r.out, /BUILD ABORTED — narration: delirium\.md: shipped narration needs audio\.(url|blob7)/);
  }
});

test('index: a shipped row with no duration aborts the build', () => {
  for (const duration_secs of [0, -1, '384', undefined, true]) {
    const root = fixture([row('delirium.md', 'shipped', { duration_secs })], { 'delirium.md': { status: 'reviewed', contentHash: H } });
    assert.equal(run(root).ok, false, String(duration_secs));
  }
});

test('index: a row speaks only on the sites it lists (welcome.md differs per site)', () => {
  const root = fixture(
    [row('welcome.md', 'shipped', {}, ['ms3']), row('cl_reference.md', 'shipped', {}, ['res']), row('delirium.md', 'shipped')],
    { 'welcome.md': { status: 'reviewed', contentHash: H }, 'cl_reference.md': { status: 'reviewed', contentHash: H }, 'delirium.md': { status: 'reviewed', contentHash: H } });
  assert.deepEqual(Object.keys(run(root, 'ms3').out.pages), ['delirium.md', 'welcome.md']);
  assert.deepEqual(Object.keys(run(root, 'res').out.pages), ['cl_reference.md', 'delirium.md']);
});

test('index: a shipped row without sites aborts the build', () => {
  const r0 = row('delirium.md', 'shipped');
  delete r0.sites;
  const root = fixture([r0], { 'delirium.md': { status: 'reviewed', contentHash: H } });
  const r = run(root);
  assert.equal(r.ok, false);
  assert.match(r.out, /delirium\.md: shipped narration needs sites/);
});

// What the two builds inline: `edited` marks a page whose text has changed since it was signed.
const python = (code, root = '') => JSON.parse(execFileSync('python3', ['-c',
  `import json, sys; sys.path[:0] = [sys.argv[1], sys.argv[1] + "/.."]; import attestation_hash as h, narration_index as n; root = sys.argv[2]; print(json.dumps(${code}))`,
  dirname(INDEX_PY), root], { encoding: 'utf8' }));

test('inline: only a page edited since it was signed is marked, and only then', () => {
  const page = '{"src": "s", "minutes": 6, "reviewedAt": "2026-12-11", "extra": 1}';
  const index = `{"voice": "Josh Pro", "pages": {"a.md": ${page}, "b.md": ${page}}}`;
  const plain = { src: 's', minutes: 6, reviewedAt: '2026-12-11' };
  assert.deepEqual(python(`n.inline(${index})`).pages, { 'a.md': plain, 'b.md': plain });
  assert.deepEqual(python(`n.inline(${index}, edited={"b.md", "not-narrated.md"})`).pages, { 'a.md': plain, 'b.md': { ...plain, edited: true } });
});

test('edited_since names exactly the pages changed after they were signed, and both builds pass it on', () => {
  const page = (slug) => ({ slug, kind: 'page', sites: ['ms3', 'res'], title: slug, source: `src/${slug}`, producer: 'site_manifest' });
  const shipped = { version: 1, pages: [page('same.md'), page('edited.md'), page('unsigned.md')] };
  const signed = (slug) => ({ status: 'reviewed', risk: { kind: 'clinical', level: 'moderate' }, at: '2026-12-11', by: 'Fixture reviewer',
    contentHash: python(`h.digest_from_tree(root, json.loads(${JSON.stringify(JSON.stringify(shipped))}), {}, "${slug}")`, root) });
  const root = fixture([], {});
  const put = (path, value) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof value === 'string' ? value : JSON.stringify(value));
  };
  put('topic_meta.json', {});
  put('13_Faculty_Resources/_automation/site_build/shipped_pages.json', shipped);
  put('13_Faculty_Resources/reviewed.schema.json', readFileSync(new URL('../13_Faculty_Resources/reviewed.schema.json', import.meta.url), 'utf8'));
  for (const { source } of shipped.pages) put(source, '# As signed\n');
  put('13_Faculty_Resources/reviewed.json', { 'same.md': signed('same.md'), 'edited.md': signed('edited.md'),
    'unsigned.md': { status: 'pending', risk: { kind: 'clinical', level: 'moderate' }, reason: 'New page.', at: '2026-12-11', by: 'Pending faculty review' } });
  assert.deepEqual(python('sorted(n.edited_since(root))', root), []);
  for (const slug of ['edited.md', 'unsigned.md']) put(`src/${slug}`, '# Changed later\n');
  assert.deepEqual(python('sorted(n.edited_since(root))', root), ['edited.md']);

  assert.match(read('build_deploy.py'), /_narration_index\.inline\(_narration,edited=_narration_index\.edited_since\(LIB\)\)/);
  assert.equal(read('resident_section.py').match(/edited=_narr_edited\)/g).length, 2, 'the copied value is matched and replaced with the same marks');
});

test('the builds copy no narration audio: the index has no copy step and neither build calls one', () => {
  assert.doesNotMatch(read('narration_index.py'), /copy_audio|shutil/);
  for (const script of ['build_deploy.py', 'resident_section.py']) {
    assert.doesNotMatch(read(script), /_narration_index\.copy_audio|"audio","narration"/, script);
    assert.match(read(script), /_narration_index\.build_or_abort\(LIB,"(ms3|res)"\)/, script);
  }
  assert.equal(existsSync(new URL('../12_Media/narration/audio', import.meta.url)), false);
});

test('index: the real manifest validates', () => {
  const repo = fileURLToPath(new URL('..', import.meta.url));
  assert.ok(run(repo, 'ms3').ok);
  assert.ok(run(repo, 'res').ok);
});
