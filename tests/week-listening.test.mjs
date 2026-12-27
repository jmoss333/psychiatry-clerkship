// "This week's listening": how week_listening.py decides what each week's one button plays, and the
// failures it must stop a build for. The button itself is tests/fd-player.test.mjs (words, markup)
// and tests/smoke/listen-player.spec.js (playing it in a real page).
// Which recordings are live today is governance state, so what a real build puts on each week is
// not asserted here; `--check` reads the registry and the week pages only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const SITE = new URL('../13_Faculty_Resources/_automation/site_build/', import.meta.url);
const read = (name) => readFileSync(new URL(name, SITE), 'utf8');

function python(body, input) {
  return spawnSync('python3', ['-c', `import json,sys
import week_listening as wl
data=json.load(sys.stdin)
try:
    print(json.dumps(${body}))
except ValueError as error:
    print(error); sys.exit(3)`], { cwd: SITE.pathname, input: JSON.stringify(input), encoding: 'utf8' });
}

const PAPERS = { 'Later 2001': 'audio_oe/OE-01_Later.m4a', 'Early 1950': 'audio/02_LM_Early_1_30.m4a' };
const FACTS = {
  papers: PAPERS,
  lengths: { 'audio_oe/OE-01_Later.m4a': 100, 'audio/02_LM_Early_1_30.m4a': 90 },
  weeks: [['1', 'week1.md', ['welcome.md', 'first.md', 'second.md']], ['2', 'week2.md', ['welcome.md']]],
  lines: {
    'week1.md': '**Suggested reading:** Early 1950 on wards; Later 2001 (a trial); Never Recorded 1999.',
    'week2.md': '**Suggested reading:** nothing recorded.',
  },
  built: Object.values(PAPERS),
  voices: { 'second.md': { src: 'https://x/second.mp3', secs: 400 }, 'first.md': { src: 'https://x/first.mp3', secs: 300 } },
  asked: {},
};
function derive(over = {}) {
  const run = python('wl.derive(data["papers"],data["lengths"],data["weeks"],data["lines"],lambda src: src in data["built"],data["voices"],data["asked"])',
    { ...FACTS, ...over });
  return run.status === 0 ? JSON.parse(run.stdout) : run.stdout.trim();
}

test('a week plays the papers its page names, in that order, then the first reading on its path that has a voice', () => {
  const [index, leftOut] = derive();
  assert.deepEqual(index, { 1: { page: 'week1.md', items: [
    { name: 'Early 1950', src: 'audio/02_LM_Early_1_30.m4a', secs: 90 },
    { name: 'Later 2001', src: 'audio_oe/OE-01_Later.m4a', secs: 100 },
    { ref: 'first.md', src: 'https://x/first.mp3', secs: 300 },
  ] } }, 'and a week with nothing recorded has no button');
  assert.deepEqual(leftOut, []);
});

test('a held recording is not in the build, so it comes off the list and is named in the log', () => {
  const [index, leftOut] = derive({ built: ['audio_oe/OE-01_Later.m4a'] });
  assert.deepEqual(index['1'].items.map((item) => item.name || item.ref), ['Later 2001', 'first.md']);
  assert.deepEqual(leftOut, ['Early 1950 (week1.md)']);
});

test('a reading whose narration is not live gives way to the next one', () => {
  const [index] = derive({ voices: { 'second.md': FACTS.voices['second.md'] } });
  assert.equal(index['1'].items.at(-1).ref, 'second.md');
});

test('the page that welcomes a learner is not the first week\'s reading, though it has a narration', () => {
  const run = python('wl.load_weeks(wl.LIB, "ms3")', {});
  assert.equal(run.status, 0, run.stderr);
  const [number, page, readings] = JSON.parse(run.stdout)[0];
  assert.equal(number, '1');
  assert.ok(readings.length > 0 && !readings.includes('welcome.md'), `${page} plays ${readings[0]}`);
});

test('the reading a week\'s pairing says to listen to comes before the path\'s own, and never twice', () => {
  const readings = (asked, over) => {
    const [index, leftOut] = derive({ asked: { 1: asked }, ...over });
    return [index['1'].items.filter((item) => item.ref).map((item) => item.ref), leftOut];
  };
  assert.deepEqual(readings(['second.md']), [['second.md', 'first.md'], []]);
  assert.deepEqual(readings(['first.md']), [['first.md'], []]);
  assert.deepEqual(readings(['silent.md']), [['first.md'], ['silent.md (week1.md)']], 'one with no live narration is named in the log');
});

test('a pairing asks for the page it says to listen to: not a paper\'s brief, a page to read, or another site\'s pairing', () => {
  const lib = mkdtempSync(join(tmpdir(), 'week-listening-'));
  const pairing = (week, audience, items) => ({ id: `pair_${week}`, topic: 'A topic', weeks: [week], audiences: [audience], items });
  const page = (role, ref) => ({ role, kind: 'page', ref });
  try {
    writeFileSync(join(lib, 'pairings.json'), JSON.stringify({ renderMode: 'collapsible', pairings: [
      pairing(1, 'ms3', [page('read', 'read.md'), page('listen', 'heard.md')]),
      pairing(2, 'ms3', [page('read', 'read.md'), { role: 'listen', kind: 'audio_oe', ref: '1' }]),
      pairing(3, 'res', [page('listen', 'theirs.md')]),
      pairing(4, 'ms3', [page('listen', 'pageless.md')]),
    ] }));
    const run = python('wl.load_asked(data["lib"],"ms3",data["weeks"])',
      { lib, weeks: [['1', 'week1.md', []], ['2', 'week2.md', []], ['3', 'week3.md', []], ['4', null, []]] });
    assert.deepEqual(JSON.parse(run.stdout), { 1: ['heard.md'], 2: [], 3: [], 4: [] });
  } finally { rmSync(lib, { recursive: true }); }
});

test('a path whose weeks have no page plays its readings and names no papers', () => {
  const [index, leftOut] = derive({ weeks: [['1', null, ['second.md']]], lines: {} });
  assert.deepEqual(index, { 1: { items: [{ ref: 'second.md', src: 'https://x/second.mp3', secs: 400 }] } });
  assert.deepEqual(leftOut, []);
});

test('a listed paper that no week\'s page names stops the build', () => {
  assert.equal(derive({ lines: { 'week1.md': '**Suggested reading:** Early 1950.', 'week2.md': '**Suggested reading:** none.' } }),
    "week listening: no week page's reading line names Later 2001");
});

test('a name counts only as whole words', () => {
  const named = (line) => JSON.parse(python('wl.named(data["papers"],data["line"])', { papers: { CATIE: 'a', 'STAR*D': 'b' }, line }).stdout);
  assert.deepEqual(named('STAR*D and CATIE (side effects)'), ['STAR*D', 'CATIE']);
  assert.deepEqual(named('CATIE-like; STAR*DUST; INDICATIE'), ['CATIE']);
});

test('a week\'s page must have exactly one reading line', () => {
  const line = (text) => python('wl.reading_line(data["text"],"week1.md")', { text });
  assert.equal(JSON.parse(line('# Week\n**Suggested reading:** Early 1950.\nMore').stdout), '**Suggested reading:** Early 1950.');
  for (const text of ['# Week', '**Suggested reading:** a\n**Suggested reading:** b']) {
    const run = line(text);
    assert.equal(run.status, 3);
    assert.match(run.stdout, /week1\.md has [02] '\*\*Suggested reading:\*\*' lines, expected one/);
  }
});

test('the list in this repo matches its week pages', () => {
  const run = spawnSync('python3', ['week_listening.py', '--check'], { cwd: SITE.pathname, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

test('each site gets the lists for its own path, and the shell hands them to the player', () => {
  assert.match(read('build_deploy.py'), /build_or_abort\(LIB,OUT,"ms3"\)/);
  assert.match(read('resident_section.py'), /build_or_abort\(LIB,OUT,"res"\)/);
  assert.match(read('build_deploy.py'), /_pairings\.resolve\(_pairings\.load\(LIB\), LIB, _week_listening\.narrations\(LIB,"ms3"\)\)/);
  assert.match(read('resident_section.py'), /_pairings\.resolve\(_pairings\.load\(LIB\), LIB, _week_listening\.narrations\(LIB,"res"\)\)/);
  const shell = read('spa_index.html');
  assert.equal(shell.split('var FD_WEEK_LISTENING=null;').length, 2, 'the needle both builds replace');
  assert.match(shell, /fdPlayerInstall\(\{[^}]*weeks:FD_WEEK_LISTENING,/);
  assert.match(shell, /live\.listeningHtml=fdPlayer&&hasWeek&&!FD_INDEX\.edition\?fdPlayer\.weekHtml\(weekN\):'';/);
});

test("a week's button is heard by the shell's own click handler, which a refused rotation edition undoes", () => {
  assert.match(read('spa_index.html'), /closest\('\[data-player-week\]'\);\s*if\(el\)\{event\.preventDefault\(\);if\(fdPlayer\)fdPlayer\.playWeek\(el\.getAttribute\('data-player-week'\)\);return;\}/);
  assert.doesNotMatch(read('frontdoor/fd_player.js'), /doc\.addEventListener\('click'/);
});
