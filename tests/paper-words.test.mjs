// "Read the words" under a paper's narration: the approved script and the paper's own sentences, for
// a learner who cannot play sound. site_build/paper_words.py writes them into the page and
// fd_player.js shows them. What needs a real browser is tests/smoke/listen-player.spec.js.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, '13_Faculty_Resources/_automation/site_build');
const SCRIPTS = join(ROOT, '12_Media/narration/papers');
const read = (path) => readFileSync(join(SITE, path), 'utf8');

/* paper_words.words() over each text given: its answer, or the message it stopped with. */
function words(texts) {
  const run = spawnSync('python3', ['-c', `
import json, sys
sys.path.insert(0, sys.argv[1])
import paper_words
from narration_index import NarrationError
out = []
for text in json.load(sys.stdin):
    try:
        out.append(paper_words.words("a_paper_1999", text))
    except NarrationError as error:
        out.append(str(error))
print(json.dumps(out))`, SITE], { input: JSON.stringify(texts), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}
const script = (said, from) => `# Paper recording: X 1999, y\n\n## Spoken script\n\n${said}\n\n## Where it comes from\n\n${from}\n`;

test('every script is shown whole: the recorded paragraphs, in order, and every source', () => {
  const unspaced = (text) => text.replaceAll(' ', ''); // initials close up: "D B T"
  const files = readdirSync(SCRIPTS).map((name) => readFileSync(join(SCRIPTS, name), 'utf8'));
  assert.ok(files.length);
  words(files).forEach((shown, i) => {
    const [, said, from] = /\n## Spoken script\n\n([\s\S]+?)\n\n## Where it comes from\n\n([\s\S]+)$/.exec(files[i]);
    assert.deepEqual(shown.said.map(unspaced), said.split('\n\n').map(unspaced));
    assert.equal(shown.from.length, from.split('\n').filter((line) => line.startsWith('- ')).length);
    for (const text of shown.from.flat().map((part) => (Array.isArray(part) ? part[0].replace(/\.md$/, '') : part))) {
      assert.doesNotMatch(text, /`|\]\(|\.md|\b(SP|AR)-\d/, text);
    }
  });
});

test('initials spelled out for the voice close up, a source keeps its links, and a quiz number goes', () => {
  const [shown] = words([script('On D B T.\n\nA B is two.', [
    '- [The paper](https://doi.org/10.1016/s0749-3797(98)00017-8), who answered: "9,508 (70.5%) responded"',
    '- Already in the library: how to ask (the ACE quiz, SP-44); the contacts (`suicide.md`)',
    '- A pearl (`canon_200.md`, 37) and a count (AR-27)',
    '- STAR*D: "[most] got better"',
  ].join('\n'))]);
  assert.deepEqual(shown, { said: ['On DBT.', 'AB is two.'], from: [
    [['The paper', 'https://doi.org/10.1016/s0749-3797(98)00017-8'], ', who answered: "9,508 (70.5%) responded"'],
    ['Already in the library: how to ask (the ACE quiz); the contacts', ['suicide.md']],
    ['A pearl', ['canon_200.md'], ' and a count'],
    ['STAR*D: "[most] got better"'],
  ] });
});

test('a script it cannot show whole stops the build', () => {
  const stopped = words([
    '# Paper recording\n\n## Spoken script\n\nOne.\n',
    script('One.', 'No list here.'),
    script('One.', '- A stray `code` word'),
    script('One.', '- A [plain link](http://example.org)'),
    script('One.', '- One\n  and its second line'),
  ]);
  for (const message of stopped) assert.match(String(message), /^a_paper_1999: /);
});

test('only a recording that plays brings its words, and the build puts them in the page once', () => {
  const shell = read('spa_index.html'), build = read('build_deploy.py');
  assert.match(read('paper_words.py'), /narration_index\.papers\(/);
  assert.equal(shell.split('var FD_PAPER_WORDS=null;').length, 2, 'the needle the build replaces');
  assert.match(shell, /fdPlayerInstall\(\{[^}]*words:FD_PAPER_WORDS,/);
  assert.match(build, /_spa_t\.count\(_paper_words\.NEEDLE\)!=1:[\s\S]{0,120}raise SystemExit\(1\)/);
  assert.match(build, /_paper_words\.build_or_abort\(LIB\)/);
});
