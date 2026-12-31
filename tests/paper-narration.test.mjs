// Short recordings of the papers that the week pages or the Listen & Test page name, in the narration
// voice: the rules their scripts keep (12_Media/narration/README.md, "Recordings of papers"), and
// what makes one play.
// Which rows are shipped today is governance state, so playing one is tested on made-up rows. What
// the Listen & Test page then shows is site_build/test_media_guard.py.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, '13_Faculty_Resources/_automation/site_build');
const SCRIPTS = '12_Media/narration/papers';
const MANIFEST = '12_Media/narration/paper_manifest.json';
const HOST = 'https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev';
const RECORDED = ['generated', 'listened', 'shipped'];

const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const { papers: ROWS } = JSON.parse(read(MANIFEST));
const PAGES = JSON.parse(read('13_Faculty_Resources/_automation/site_build/shipped_pages.json')).pages;
const WEEKS = JSON.parse(read('curriculum.json')).learningPaths.ms3.weeks.map((week) => week.landingRef);
const source = (ref) => PAGES.find((page) => page.slug === ref).source;
const script = (row) => read(`${SCRIPTS}/${row.key}.listen.md`);
const between = (text, from, to) => text.split(`\n${from}\n`)[1].split(`\n${to}\n`)[0].trim();
const spoken = (row) => between(script(row), '## Spoken script', '## Where it comes from');
const blob = (text) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex');

test('every row is one paper that a week page names, unless it says that none does, with its script beside it', () => {
  const lines = WEEKS.map((ref) => read(source(ref)).split('\n').find((line) => line.startsWith('**Suggested reading:**')));
  for (const row of ROWS) {
    assert.match(row.key, /^[a-z]+_\d{4}$/);
    assert.ok([undefined, false].includes(row.weekPage), row.key);
    assert.equal(lines.filter((line) => line.includes(row.name)).length, row.weekPage === false ? 0 : 1, `${row.name} on the week pages`);
    assert.ok(script(row).startsWith(`# Paper recording: ${row.name}, `), row.key);
  }
  assert.deepEqual(readdirSync(join(ROOT, SCRIPTS)).sort(), ROWS.map((row) => `${row.key}.listen.md`).sort());
  assert.equal(new Set(ROWS.map((row) => row.name)).size, ROWS.length);
});

test('a recording takes the place of one player on the Listen & Test page, or of none', () => {
  const page = read('07_Evidence_and_Reading/Landmark_Trials/landmark_trials_page.md');
  const replaced = ROWS.map((row) => row.replaces).filter((file) => file !== null);
  assert.equal(new Set(replaced).size, replaced.length);
  for (const file of replaced) assert.equal(page.split(`src="audio/${file}"`).length, 2, file);
});

test('a script opens by saying what it is, and says nothing that must not be spoken', () => {
  for (const row of ROWS) {
    const [opening, ...body] = spoken(row).split('\n\n');
    const date = /^This is an AI narration in Dr\. Moss's voice, from words he approved on (.+)\.$/.exec(opening)?.[1];
    assert.ok(date, `${row.key}: ${opening}`);
    if (RECORDED.includes(row.audio.status)) assert.match(date, /^[A-Z][a-z]+ [a-z-]+, twenty [a-z-]+$/, row.key);
    const words = body.join('\n');
    assert.doesNotMatch(words, /\d/, `${row.key}: numbers are written as words, so a crisis number or a dose stands out`);
    assert.doesNotMatch(words, /\b(milligrams?|micrograms?|mg|nine eight eight|week (one|two|three|four|five|six))\b/i, row.key);
    assert.doesNotMatch(words, /[*_#`[\]]/, `${row.key}: plain words only`);
    assert.ok(words.length > 900 && words.length < 1700, `${row.key}: about 90 seconds, not ${words.length} characters`);
  }
});

test('a script lists where each thing it says comes from, in the paper\'s own words', () => {
  for (const row of ROWS) {
    const sources = script(row).split('\n## Where it comes from\n')[1].trim().split('\n');
    assert.ok(sources.every((line) => line.startsWith('- ')), row.key);
    assert.match(sources[0], /^- \[[^\]]+\]\(https:\/\/[^\s)]+\)/, `${row.key}: the paper comes first, as a link`);
    assert.ok(sources.filter((line) => /"[^"]{12,}"/.test(line)).length >= 3, `${row.key}: quotes the paper`);
    assert.match(sources.at(-1), /^- Already in the library: .*(`[a-z_0-9]+\.md`|SP-\d+)/, `${row.key}: where its advice for the unit comes from`);
  }
});

test('a row that has been recorded says which file it is', () => {
  for (const row of ROWS) {
    assert.ok(['none', 'pending-review', 'approved-script', ...RECORDED].includes(row.audio.status), row.key);
    if (!RECORDED.includes(row.audio.status)) continue;
    assert.equal(row.audio.url, `${HOST}/listen/v1/papers/${row.key}--${row.audio.blob7}.mp3`);
    assert.equal(blob(script(row)).slice(0, 7), row.audio.blob7, `${row.key}: the script has changed since it was recorded`);
    assert.match(row.audio.sha256, /^[0-9a-f]{64}$/, row.key);
    assert.ok(Number.isInteger(row.audio.bytes) && row.audio.bytes > 0, row.key);
  }
});

const WORDS = 'the words that were approved\n';
const made = (over = {}, audio = {}) => ({
  name: 'Ours 1999', key: 'ours_1999', replaces: null, ...over,
  audio: { status: 'shipped', blob7: blob(WORDS).slice(0, 7), duration_secs: 91.6,
    url: `${HOST}/listen/v1/papers/ours_1999--${blob(WORDS).slice(0, 7)}.mp3`, ...audio },
});

/* A library holding only what the weekly list reads, with these paper rows and one script, and a
   built site beside it that has the week pages and no recordings. */
function library(rows, body) {
  const lib = mkdtempSync(join(tmpdir(), 'paper-narration-'));
  try {
    for (const folder of [SCRIPTS, 'out/content']) mkdirSync(join(lib, folder), { recursive: true });
    writeFileSync(join(lib, SCRIPTS, 'ours_1999.listen.md'), WORDS);
    writeFileSync(join(lib, MANIFEST), JSON.stringify({ papers: rows }));
    for (const shared of ['07_Evidence_and_Reading', '12_Media/audio_oe', 'curriculum.json', 'pairings.json']) {
      symlinkSync(join(ROOT, shared), join(lib, shared));
    }
    for (const ref of WEEKS) symlinkSync(join(ROOT, source(ref)), join(lib, 'out/content', ref));
    const run = spawnSync('python3', ['-c', `import json,sys
import narration_index, week_listening as wl
lib=sys.argv[1]
try:
    print(json.dumps(${body}))
except (narration_index.NarrationError, ValueError) as error:
    print(error); sys.exit(3)`, lib], { cwd: SITE, encoding: 'utf8' });
    assert.ok(run.status === 0 || run.status === 3, run.stderr);
    return run.status === 0 ? JSON.parse(run.stdout) : run.stdout.trim();
  } finally { rmSync(lib, { recursive: true }); }
}
const live = (...rows) => library(rows, 'narration_index.papers(lib)');

test('only a shipped row is live, and the site gets its address, its length and what it replaces', () => {
  assert.deepEqual(live(made({ replaces: 'old.m4a' }), { ...made(), name: 'Draft 2001', audio: { status: 'pending-review' } }),
    { 'Ours 1999': { src: made().audio.url, secs: 92, replaces: 'old.m4a', weekPage: true } });
  assert.deepEqual(live(made({}, { status: 'listened' })), {}, 'one the owner has not said yes to');
});

test('a shipped row that is wrong stops the build, by name', () => {
  assert.match(live(made({}, { url: 'https://example.com/ours.mp3' })), /^Ours 1999: shipped narration needs audio\.url to be https:\/\/pub-/);
  assert.match(live(made({}, { duration_secs: 0 })), /^Ours 1999: .*audio\.duration_secs/);
  assert.match(live(made({ key: '../ours' })), /^Ours 1999: .*needs a key like felitti_1998/);
  assert.equal(live(made(), made()), 'Ours 1999 has two shipped recordings');
  const other = made({}, { blob7: '0a1b2c3', url: `${HOST}/listen/v1/papers/ours_1999--0a1b2c3.mp3` });
  assert.match(live(other), /^Ours 1999: 12_Media\/narration\/papers\/ours_1999\.listen\.md has changed since it was recorded$/);
  assert.equal(live(made({ weekPage: false })), 'Ours 1999: no week page names it and it replaces no recording, so nothing would play it');
});

const weekly = (row) => library([row], '(setattr(wl, "narrations", lambda *_: {}), wl.build(lib, lib + "/out", "ms3"))[1]');

test('a week plays a paper\'s narration where its page names the paper, though no file of the build holds it', () => {
  const { name } = ROWS[0], [index] = weekly(made({ name }));
  assert.deepEqual(Object.values(index).map((week) => week.items), [[{ name, src: made().audio.url, secs: 92 }]]);
  assert.equal(weekly(made()), "week listening: no week page's reading line names Ours 1999");
});

test('a paper whose row says no week page names it plays on the Listen & Test page only', () => {
  const apart = { weekPage: false, replaces: 'old.m4a' };
  assert.equal(live(made(apart))['Ours 1999'].weekPage, false);
  assert.deepEqual(weekly(made(apart))[0], {}, 'it is on no week\'s list, and the build does not ask for one');
  const { name } = ROWS.find((row) => row.weekPage !== false);
  assert.match(weekly(made({ ...apart, name })), new RegExp(`^week listening: [a-z0-9_]+\\.md names ${name.replace(/[^\w ]/g, '\\$&')}, so take "weekPage": false out of its row in ${MANIFEST}$`));
});

test('a paper never has two recordings in the weekly list', () => {
  const listed = Object.keys(JSON.parse(read('13_Faculty_Resources/_automation/site_build/week_listening.json')).papers)[0];
  assert.equal(weekly(made({ name: listed })),
    `week listening: ${listed} now has a narration, so take its older recording out of week_listening.json`);
});
