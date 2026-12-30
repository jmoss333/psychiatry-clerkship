// The podcast feed (site_build/podcast_feed.py). Which recordings are current is governance state, so
// this runs on made-up rows: a current one is an episode, one that went out of date keeps its guid but
// loses its audio, and a current one that podcast_feed.json does not list stops the build.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, '13_Faculty_Resources/_automation/site_build');
const HOST = 'https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev/listen/v1';
const PAPER = '# Paper recording: Doe & Roe 1999, a trial\n';
const PAPER_BLOB = createHash('sha1').update(`blob ${Buffer.byteLength(PAPER)}\0${PAPER}`).digest('hex').slice(0, 7);

const page = (stem, blob7, extra = {}) => ({
  slug: `${stem}.md`, sites: ['ms3', 'res'], script: `12_Media/narration/${stem}.listen.md`,
  pageContentHash: 'h1', pageReviewedAt: '2026-12-01', ...extra,
  audio: { status: 'shipped', blob7, url: `${HOST}/${stem}/${stem}--${blob7}.mp3`, duration_secs: 60.4, bytes: 1234 },
});

function render({ rows, published, site = 'ms3', edited = [], reviewed = {} }) {
  const lib = mkdtempSync(join(tmpdir(), 'podcast-feed-'));
  try {
    mkdirSync(join(lib, '12_Media/narration/papers'), { recursive: true });
    mkdirSync(join(lib, '13_Faculty_Resources'));
    for (const row of rows) writeFileSync(join(lib, row.script), `# Listen version: Page ${row.slug[0].toUpperCase()}\n`);
    writeFileSync(join(lib, '12_Media/narration/papers/doe_1999.listen.md'), PAPER);
    writeFileSync(join(lib, '12_Media/narration/narration_manifest.json'), JSON.stringify({ scripts: rows }));
    writeFileSync(join(lib, '12_Media/narration/paper_manifest.json'), JSON.stringify({ papers: [{
      name: 'Doe 1999', key: 'doe_1999',
      audio: { status: 'shipped', blob7: PAPER_BLOB, url: `${HOST}/papers/doe_1999--${PAPER_BLOB}.mp3`, duration_secs: 90, bytes: 99 },
    }] }));
    const ledger = Object.fromEntries(rows.map((row) => [row.slug, { status: 'reviewed', contentHash: 'h1' }]));
    writeFileSync(join(lib, '13_Faculty_Resources/reviewed.json'), JSON.stringify({ ...ledger, ...reviewed }));
    const input = { lib, site, edited, published: { [`doe_1999--${PAPER_BLOB}`]: '2026-12-02', ...published } };
    const run = spawnSync('python3', ['-c', [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(SITE)})`,
      'import podcast_feed as feed',
      'given = json.load(sys.stdin)',
      'print(feed.render(given["site"], feed.episodes(given["lib"], given["site"], given["published"], given["edited"])))',
    ].join('\n')], { input: JSON.stringify(input), encoding: 'utf8' });
    return { ...run, items: run.stdout.split('<item>').slice(1) };
  } finally {
    rmSync(lib, { recursive: true, force: true });
  }
}

test('a current reading and a paper are episodes, with their file, length and page', () => {
  const { items, stdout, stderr } = render({ rows: [page('alpha', 'aaaaaaa')], published: { 'alpha--aaaaaaa': '2026-12-01' } });
  assert.equal(items.length, 2, stderr);
  assert.match(items[0], /<title>Paper: Doe &amp; Roe 1999, a trial<\/title>/);
  assert.match(items[1], /<title>Page A<\/title>/);
  assert.ok(items[1].includes(`<enclosure url="${HOST}/alpha/alpha--aaaaaaa.mp3" length="1234" type="audio/mpeg"/>`));
  assert.match(items[1], /<itunes:duration>60</);
  assert.match(items[1], /AI narration in Dr\. Moss's voice.*reviewed on 2026-12-01/);
  assert.ok(items[1].includes('<link>https://une-ms3-psychiatry.netlify.app/?page=alpha.md</link>'));
  assert.match(stdout, /<itunes:block>Yes<\/itunes:block>/);
});

test('a recording that is out of date keeps its guid and offers no audio', () => {
  const rows = [page('alpha', 'aaaaaaa')];
  const published = { 'alpha--aaaaaaa': '2026-12-01' };
  const cases = {
    'signed again': { reviewed: { 'alpha.md': { status: 'reviewed', contentHash: 'h2' } } },
    'reopened': { reviewed: { 'alpha.md': { status: 'pending', contentHash: 'h1' } } },
    'edited since it was signed': { edited: ['alpha.md'] },
  };
  for (const [why, change] of Object.entries(cases)) {
    const { items } = render({ rows, published, ...change });
    const [item] = items.filter((text) => text.includes('clerkship-listen:alpha--aaaaaaa<'));
    assert.match(item, /<title>Out of date, read the page instead: Page A</, why);
    assert.doesNotMatch(item, /enclosure|\.mp3/, why);
  }
});

test('a new recording is a new episode, and the one it replaces says so', () => {
  const { items } = render({
    rows: [page('alpha', 'bbbbbbb')], published: { 'alpha--aaaaaaa': '2026-12-01', 'alpha--bbbbbbb': '2026-12-05' },
  });
  assert.equal(items.length, 3);
  assert.match(items[0], /alpha--bbbbbbb\.mp3/);
  assert.match(items[2], /Out of date.*\n.*A newer recording is in this feed/);
});

test('a page is only in the feed of a site that has it', () => {
  const only = { rows: [page('alpha', 'aaaaaaa', { sites: ['res'] })], published: { 'alpha--aaaaaaa': '2026-12-01' } };
  assert.equal(render(only).items.length, 1);
  assert.equal(render({ ...only, site: 'res' }).items.length, 2);
});

test('a current recording that podcast_feed.json does not list stops the build', () => {
  const { status, stderr } = render({ rows: [page('alpha', 'aaaaaaa')], published: {} });
  assert.notEqual(status, 0);
  assert.match(stderr, /podcast_feed\.json for: alpha--aaaaaaa/);
});

test('every recording that is turned on has its line in podcast_feed.json', () => {
  const read = (path) => JSON.parse(readFileSync(join(ROOT, path), 'utf8'));
  const { published } = read('13_Faculty_Resources/_automation/site_build/podcast_feed.json');
  const rows = [...read('12_Media/narration/narration_manifest.json').scripts, ...read('12_Media/narration/paper_manifest.json').papers];
  for (const { audio } of rows.filter((row) => row.audio.status === 'shipped')) {
    assert.ok(published[audio.url.split('/').pop().replace('.mp3', '')], audio.url);
  }
});
