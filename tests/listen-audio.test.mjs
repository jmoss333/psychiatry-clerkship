// Listen audio: the narration player, its one allowed host, and the manifest that feeds it.
//
// Three contracts:
//   1. The host a player points at is in media-src of the learner _headers CSP, and it is the
//      same host listen_block.py names.
//   2. A player renders only for a manifest row whose audio.status is "shipped" and whose
//      `sites` lists the site being built. Every other status renders nothing.
//   3. Every audio url in the real manifest matches the bucket key layout, and its blob7 is
//      the git blob of the script it was voiced from.
//
// Contract 2 runs on a fixture manifest, never the real one: which pages are shipped is the
// owner's decision and changes over time (gates.md, "A test may not depend on live
// governance state").
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE_BUILD = join(ROOT, '13_Faculty_Resources/_automation/site_build');
const LISTEN_BLOCK = join(SITE_BUILD, 'listen_block.py');
const MANIFEST = join(ROOT, '12_Media/narration/narration_manifest.json');

const listenSource = readFileSync(LISTEN_BLOCK, 'utf8');
const AUDIO_ORIGIN = listenSource.match(/^AUDIO_ORIGIN = "([^"]+)"$/m)?.[1];
const STATUSES = ['none', 'pending-review', 'approved-script', 'generated', 'listened', 'shipped'];
const PAGE = '# Catatonia\n\nFirst paragraph.\n\n## Second heading\n\nMore.\n';

function fixtureRow(overrides = {}) {
  return {
    slug: 'catatonia.md',
    sites: ['ms3', 'res'],
    script: '12_Media/narration/catatonia.listen.md',
    audio: {
      status: 'shipped',
      url: `${AUDIO_ORIGIN}/listen/v1/catatonia/catatonia--0015ffc.mp3`,
      blob7: '0015ffc',
      duration_secs: 352.8,
    },
    ...overrides,
  };
}

function withManifest(t, rows) {
  const dir = mkdtempSync(join(tmpdir(), 'listen-audio-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'narration_manifest.json');
  writeFileSync(path, JSON.stringify({ scripts: rows }));
  return path;
}

function inject(manifestPath, slug, site, text) {
  const run = spawnSync(
    'python3',
    [LISTEN_BLOCK, '--manifest', manifestPath, '--inject', slug, '--site', site],
    { input: text, encoding: 'utf8' },
  );
  return { status: run.status, stderr: run.stderr, out: run.status === 0 ? JSON.parse(run.stdout) : null };
}

function gitBlobSha1(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

test('the audio host is in media-src of the learner CSP and is the host the player uses', () => {
  assert.match(AUDIO_ORIGIN || '', /^https:\/\/pub-[0-9a-f]{32}\.r2\.dev$/);
  const buildScript = readFileSync(join(SITE_BUILD, 'build_deploy.py'), 'utf8');
  const literal = buildScript.match(
    /open\(OUT\+"\/_headers","w",encoding="utf-8"\)\.write\(("(?:\\.|[^"\\])*")\)/,
  )?.[1];
  assert.ok(literal, 'the learner _headers payload should remain statically inspectable');
  const csp = JSON.parse(literal).match(/^\s*Content-Security-Policy: (.+)$/m)?.[1] || '';
  const directives = Object.fromEntries(
    csp.split(';').map((part) => part.trim().split(/\s+/)).map(([name, ...rest]) => [name, rest]),
  );
  assert.ok(directives['media-src'].includes(AUDIO_ORIGIN), 'media-src must allow the audio host');
  for (const [name, tokens] of Object.entries(directives)) {
    if (name !== 'media-src') {
      assert.ok(!tokens.includes(AUDIO_ORIGIN), `${name} must not allow the audio host`);
    }
  }
  assert.ok(!directives['media-src'].includes('*'), 'media-src must not be a wildcard');
});

test('no player renders while audio.status is anything but shipped', (t) => {
  for (const status of [...STATUSES.filter((s) => s !== 'shipped'), undefined, 'Shipped', '']) {
    const audio = { ...fixtureRow().audio };
    if (status === undefined) delete audio.status;
    else audio.status = status;
    const manifest = withManifest(t, [fixtureRow({ audio })]);
    for (const site of ['ms3', 'res']) {
      const result = inject(manifest, 'catatonia.md', site, PAGE);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.out, { text: PAGE, changed: false }, `status ${status} on ${site}`);
    }
  }
});

test('a shipped row renders one player under the H1, with controls and preload="none"', (t) => {
  const manifest = withManifest(t, [fixtureRow()]);
  const { out, status, stderr } = inject(manifest, 'catatonia.md', 'ms3', PAGE);
  assert.equal(status, 0, stderr);
  assert.equal(out.changed, true);
  const players = out.text.match(/<audio\b[^>]*>/g) || [];
  assert.equal(players.length, 1);
  assert.equal(
    players[0],
    `<audio controls preload="none" src="${AUDIO_ORIGIN}/listen/v1/catatonia/catatonia--0015ffc.mp3" aria-label="Listen to this page">`,
  );
  assert.ok(out.text.startsWith('# Catatonia\n\n<div class="listen-block" data-listen="catatonia.md">'));
  assert.ok(out.text.endsWith('First paragraph.\n\n## Second heading\n\nMore.\n'));
  assert.doesNotMatch(out.text, /autoplay/i);

  const again = inject(manifest, 'catatonia.md', 'ms3', out.text);
  assert.equal(again.out.text, out.text, 'a second pass must not add a second player');
  const other = inject(manifest, 'delirium.md', 'ms3', PAGE);
  assert.deepEqual(other.out, { text: PAGE, changed: false }, 'a page with no row is untouched');
});

test('a player follows the row\'s sites: the resident pass removes an MS3-only player', (t) => {
  const manifest = withManifest(t, [fixtureRow({ sites: ['ms3'] })]);
  const ms3 = inject(manifest, 'catatonia.md', 'ms3', PAGE).out;
  assert.match(ms3.text, /<audio\b/);
  const res = inject(manifest, 'catatonia.md', 'res', ms3.text).out;
  assert.equal(res.changed, true);
  assert.doesNotMatch(res.text, /<audio\b|listen-block/);
  const fresh = inject(manifest, 'catatonia.md', 'res', PAGE).out;
  assert.deepEqual(fresh, { text: PAGE, changed: false });
});

test('a shipped row with an off-layout or off-host url fails the build instead of rendering', (t) => {
  const bad = [
    'https://example.com/listen/v1/catatonia/catatonia--0015ffc.mp3',
    `${AUDIO_ORIGIN}/catatonia/catatonia--0015ffc.mp3`,
    `${AUDIO_ORIGIN}/listen/v1/catatonia/catatonia--abcdef0.mp3`,
    `${AUDIO_ORIGIN}/listen/v1/suicide/suicide--0015ffc.mp3`,
  ];
  for (const url of bad) {
    const manifest = withManifest(t, [fixtureRow({ audio: { ...fixtureRow().audio, url } })]);
    const result = inject(manifest, 'catatonia.md', 'ms3', PAGE);
    assert.notEqual(result.status, 0, url);
    assert.match(result.stderr, /catatonia\.md is shipped but/);
  }
});

test('both site builds run the listen block on every content page', () => {
  const ms3 = readFileSync(join(SITE_BUILD, 'build_deploy.py'), 'utf8');
  const res = readFileSync(join(SITE_BUILD, 'resident_section.py'), 'utf8');
  assert.match(ms3, /_t,_ldid=_listen\.inject_markdown\(_t,_listen_data,dst,"ms3"\)/);
  assert.match(ms3, /if _did or _pdid or _hdid or _adid or _ldid or _compass_did:/);
  assert.match(res, /_t,_ldid=_listen\.inject_markdown\(_t,_listen_res_data,os\.path\.basename\(_md_path\),"res"\)/);
  assert.match(res, /if _did or _pdid or _hdid or _adid or _ldid:/);
});

test('every manifest audio url matches the key layout and its blob7 is the script blob', () => {
  const raw = readFileSync(MANIFEST, 'utf8');
  const manifest = JSON.parse(raw);
  assert.doesNotMatch(raw, /voice_?id"\s*:/i, 'the voice id stays out of this repo');
  const withAudio = manifest.scripts.filter((row) => row.audio && row.audio.url);
  for (const row of manifest.scripts) {
    assert.ok(STATUSES.includes(row.audio?.status), `${row.slug}: unknown audio.status`);
    if (!['none', 'pending-review', 'approved-script'].includes(row.audio.status)) {
      assert.ok(row.audio.url, `${row.slug}: status ${row.audio.status} needs an audio url`);
    }
  }
  for (const row of withAudio) {
    const { audio, slug } = row;
    const stem = slug.replace(/\.md$/, '');
    assert.match(audio.blob7, /^[0-9a-f]{7}$/, slug);
    assert.equal(audio.url, `${AUDIO_ORIGIN}/listen/v1/${stem}/${stem}--${audio.blob7}.mp3`, slug);
    assert.match(audio.sha256, /^[0-9a-f]{64}$/, slug);
    assert.ok(Number.isInteger(audio.bytes) && audio.bytes > 0, slug);
    assert.ok(audio.duration_secs > 0, slug);
    assert.match(audio.scriptCommit, /^[0-9a-f]{7,40}$/, slug);
    assert.ok(Array.isArray(audio.sections) && audio.sections.length > 0, slug);
    audio.sections.forEach((section, index) => {
      const nn = String(index + 1).padStart(2, '0');
      assert.equal(section.section, index + 1, slug);
      assert.equal(
        section.url,
        `${AUDIO_ORIGIN}/listen/v1/${stem}/sections/${nn}--${audio.blob7}.mp3`,
        slug,
      );
      assert.match(section.sha256, /^[0-9a-f]{64}$/, slug);
    });

    // The script as it stands in this tree must be the one the audio was voiced from: an
    // edited script needs new audio (and a new blob7) before its row may keep a url.
    const scriptBlob = gitBlobSha1(readFileSync(join(ROOT, row.script)));
    assert.equal(scriptBlob.slice(0, 7), audio.blob7, `${slug}: script changed since its audio was made`);

    // Where the recorded commit is present (a squash merge or a shallow clone can drop it),
    // the blob at that commit must agree too.
    const hasCommit = spawnSync('git', ['cat-file', '-e', `${audio.scriptCommit}^{commit}`], { cwd: ROOT });
    if (hasCommit.status === 0) {
      const atCommit = spawnSync('git', ['rev-parse', `${audio.scriptCommit}:${row.script}`], {
        cwd: ROOT,
        encoding: 'utf8',
      });
      assert.equal(atCommit.status, 0, `${slug}: ${atCommit.stderr}`);
      assert.equal(atCommit.stdout.trim().slice(0, 7), audio.blob7, `${slug}: blob at ${audio.scriptCommit}`);
    }
  }
});
