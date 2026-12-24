// Listen audio: the one host narration audio is served from, and the manifest that names each
// page's audio. This file carries no player: the Reader's Listen box and its index are
// site_build/narration_index.py (tests/fd-listen.test.mjs).
//
//   1. The host is in media-src of the learner _headers CSP and in no other directive. When
//      narration_index.py is present and names an AUDIO_ORIGIN, it must be this same host.
//   2. Every audio url in the real manifest matches the bucket key layout, and its blob7 is the
//      git blob of the script it was voiced from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE_BUILD = join(ROOT, '13_Faculty_Resources/_automation/site_build');
const NARRATION_INDEX = join(SITE_BUILD, 'narration_index.py');
const MANIFEST = join(ROOT, '12_Media/narration/narration_manifest.json');

const AUDIO_ORIGIN = 'https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev';
const STATUSES = ['none', 'pending-review', 'approved-script', 'generated', 'listened', 'shipped'];
function gitBlobSha1(bytes) {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

test('the audio host is in media-src of the learner CSP and in no other directive', () => {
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
  assert.ok(directives['media-src'].some((token) => token === AUDIO_ORIGIN), 'media-src must allow the audio host');
  for (const [name, tokens] of Object.entries(directives)) {
    if (name !== 'media-src') {
      assert.ok(!tokens.some((token) => token === AUDIO_ORIGIN), `${name} must not allow the audio host`);
    }
  }
  assert.ok(!directives['media-src'].includes('*'), 'media-src must not be a wildcard');
});

test('when the Reader\'s narration index is present, it builds urls on this same host', (t) => {
  if (!existsSync(NARRATION_INDEX)) return t.skip('narration_index.py is not on this branch');
  const origin = readFileSync(NARRATION_INDEX, 'utf8').match(/^AUDIO_ORIGIN = "([^"]+)"$/m)?.[1];
  if (!origin) return t.skip('narration_index.py does not serve from a bucket yet');
  assert.equal(origin, AUDIO_ORIGIN);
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
