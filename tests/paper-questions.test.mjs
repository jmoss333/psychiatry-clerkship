// A paper's questions beside its recording: how paper_questions.py pairs the two, the failures it
// must stop a build for, and that the number on the link is the number of questions Spaced Review
// then asks. The link itself is tests/fd-player.test.mjs (words, markup) and
// tests/smoke/listen-player.spec.js (following it in a real page).
// Which recordings are live today is governance state, so what a real build pairs is not asserted
// here; `--check` reads the list, the page and the quizzes only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const SITE = new URL('../13_Faculty_Resources/_automation/site_build/', import.meta.url);
const read = (name) => readFileSync(new URL(name, SITE), 'utf8');
const landmark = (name) => readFileSync(new URL(`../07_Evidence_and_Reading/Landmark_Trials/${name}`, import.meta.url), 'utf8');

function python(body, input) {
  const run = spawnSync('python3', ['-c', `import json,sys
import paper_questions as pq
data=json.load(sys.stdin)
try:
    print(json.dumps(${body}))
except ValueError as error:
    print(error); sys.exit(3)`], { cwd: SITE.pathname, input: JSON.stringify(input), encoding: 'utf8' });
  assert.ok([0, 3].includes(run.status), run.stderr);
  return run.status === 0 ? JSON.parse(run.stdout) : run.stdout.trim();
}

const entry = (name, number) => `**${name}**  ·  _1:52_
<audio controls preload="none" src="audio/01_LM_${number}_Some_Name_1_52.m4a"></audio>
[Paper (DOI)](https://doi.org/10.1000/x)
`;
const FACTS = {
  papers: { 'Early 1950 - A Trial': 'SP-01', 'Held 1960': 'SP-02' },
  page: `# Listen & Test\n\n${entry('Early 1950 - A Trial', '07')}\n${entry('Held 1960', '08')}\n${entry('Unlisted 1970', '09')}`,
  decks: [
    { id: 'SP-01', questions: [1, 2, 3, 4, 5] },
    { id: 'SP-02', questions: [1] },
    { id: 'AR-05', questions: [1, 2, 3, 4, 5, 6], audio: 'OE-05_The_Brief__A_Name.m4a' },
    { id: 'AR-06', questions: [1], audio: null },
  ],
  on: ['audio/01_LM_07_Some_Name_1_52.m4a', 'audio/01_LM_09_Some_Name_1_52.m4a'],
};
const derive = (over = {}) => python('pq.derive(data["papers"],data["page"],data["decks"],lambda src: src in data["on"])', { ...FACTS, ...over });

test('a landmark recording goes with the quiz its paper is listed under, and a brief with the one that carries it', () => {
  const [index, off, unlisted] = derive();
  assert.deepEqual(index, { LM_07: ['SP-01', 5], 'OE-05': ['AR-05', 6] });
  assert.deepEqual(off, ['Held 1960'], 'a recording that is off is named in the log, never linked');
  assert.deepEqual(unlisted, ['Unlisted 1970'], 'and so is one that is on with no quiz listed');
});

test('a paper now narrated goes with its quiz by the key in the narration\'s address, though its older recording is off', () => {
  const rows = {
    'Held 1960': { src: 'https://host.example/listen/v1/papers/held_1960--0a1b2c3.mp3', secs: 90, replaces: '01_LM_08_Some_Name_1_52.m4a' },
    'Elsewhere 1996': { src: 'https://host.example/listen/v1/papers/elsewhere_1996--0a1b2c3.mp3', secs: 90, replaces: null },
  };
  const voices = python('pq.voiced(data)', rows);
  assert.deepEqual(voices, { 'audio/01_LM_08_Some_Name_1_52.m4a': 'held_1960' });
  const [index, off] = python('pq.derive(data["papers"],data["page"],data["decks"],lambda src: src in data["on"],data["voices"])', { ...FACTS, voices });
  assert.deepEqual(index, { LM_07: ['SP-01', 5], held_1960: ['SP-02', 1], 'OE-05': ['AR-05', 6] });
  assert.deepEqual(off, []);
});

test('a paper the page does not name, or a quiz that does not exist, stops the build', () => {
  assert.equal(derive({ papers: { 'Early 1950': 'SP-01' } }), "paper questions: the Listen & Test page has no paper called 'Early 1950'");
  assert.equal(derive({ papers: { 'Held 1960': 'SP-99' } }), "paper questions: Held 1960 has no quiz 'SP-99'", 'even while its recording is off');
});

test('the list must be a version 1 map in which no two papers share a quiz', () => {
  const dir = mkdtempSync(join(tmpdir(), 'paper-questions-'));
  const load = (text) => {
    const path = join(dir, 'list.json');
    writeFileSync(path, text);
    return python('pq.load_papers(data["path"])', { path });
  };
  try {
    assert.deepEqual(load('{"version":1,"papers":{"A":"SP-01"}}'), { A: 'SP-01' });
    for (const bad of ['{"version":2,"papers":{"A":"SP-01"}}', '{"version":1,"papers":{}}', '{"version":1}', '{"version":1,"papers":["A"]}']) {
      assert.equal(load(bad), 'paper questions: expected version 1 and a papers map', bad);
    }
    assert.equal(load('{"version":1,"papers":{"A":"SP-01","B":"SP-01"}}'), 'paper questions: two papers share one quiz');
  } finally { rmSync(dir, { recursive: true }); }
});

test('the list in this repo matches the page and the quizzes', () => {
  const run = spawnSync('python3', ['paper_questions.py', '--check'], { cwd: SITE.pathname, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

test('the number on the link is the number of questions Spaced Review then asks', () => {
  const review = landmark('review.html'), player = read('frontdoor/fd_player.js');
  const lanes = review.slice(review.indexOf('/* ---------- review lanes ---------- */'), review.indexOf('/* ---------- end review lanes ---------- */'));
  const tool = new Function(`${lanes};return {reviewPaperCards,reviewVerifiedArticles,REVIEW_PAPER_CARDS};`)();
  const bar = new Function(`${read('frontdoor/fd_data.js')}\n${read('frontdoor/fd_icons.js')}\n${player}\nreturn {fdPlayerAsk,FD_PLAYER_ASK_MAX};`)();
  assert.equal(bar.FD_PLAYER_ASK_MAX, tool.REVIEW_PAPER_CARDS);
  assert.match(review, /out\.push\(\{id:d\.id\+"#"\+i,deck:d\.id,/, 'the ids and decks the cards below stand for');
  const { decks } = tool.reviewVerifiedArticles(JSON.parse(landmark('quizzes.json')));
  const cards = decks.flatMap((deck) => deck.questions.flatMap((q, i) => (q && q.q && q.o ? [{ id: `${deck.id}#${i}`, deck: deck.id }] : [])));
  const sizes = Object.fromEntries(decks.map((deck, i) => [`LM_${i}`, [deck.id, deck.questions.length]]));
  const recording = (i) => ({ src: `audio/1_LM_${i}_x_1_00.m4a`, title: 'x' });
  const asks = (...papers) => {
    const ask = bar.fdPlayerAsk(papers.map(recording), sizes);
    assert.equal(ask.text, `${tool.reviewPaperCards(cards, {}, ask.href, 0).length} questions`, ask.href);
  };
  decks.forEach((_, i) => asks(i));
  asks(0, 1);
  asks(0, 1, 2);
});

test('the build writes the pairs into the shell, once, and the shell hands them to the player', () => {
  const shell = read('spa_index.html'), build = read('build_deploy.py');
  assert.equal(shell.split('var FD_PAPER_QUESTIONS=null;').length, 2, 'the needle the build replaces');
  assert.match(shell, /fdPlayerInstall\(\{[^}]*quizzes:FD_PAPER_QUESTIONS,/);
  assert.match(build, /_spa_t\.count\(_paper_questions\.NEEDLE\)!=1:[\s\S]{0,120}raise SystemExit\(1\)/);
  assert.match(build, /_paper_questions\.build_or_abort\(LIB,OUT\)/);
});
