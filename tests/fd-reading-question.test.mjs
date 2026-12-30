// "Check yourself": one attested question inside a reading, after the section it tests.
// Pins the pure parts of frontdoor/fd_reading_question.js, the storage rule it shares with the
// placement check, and the failures reading_questions.py must stop a build for. Clicking through
// the card in a real page is covered in tests/smoke/front-door.spec.js.
// Placements are checked for shape and bank agreement only: whether a placed question is attested
// today is live governance state, and an un-attested one is simply left off the page.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const SITE = new URL('../13_Faculty_Resources/_automation/site_build/', import.meta.url);
const source = readFileSync(new URL('frontdoor/fd_reading_question.js', SITE), 'utf8');
const replaySource = readFileSync(new URL('reading_replay.js', SITE), 'utf8');
// eslint-disable-next-line no-new-func
const F = new Function(`${source}
return {fdReadingQuestionHostHtml,fdReadingQuestionHtml,fdReadingQuestionResult,fdReadingQuestionTag,fdReadingQuestionRecord};`)();

const ITEM = {
  pages: ['example.md'], category: 'safety', stem: 'Which <b>one</b>?', why: 'Because.', pearl: 'Remember.',
  options: [
    { key: 'A', t: 'First', c: false, trap: { name: 'The trap', note: 'Tempting & wrong.' } },
    { key: 'B', t: 'Second', c: true },
    { key: 'C', t: 'Third', c: false },
    { key: 'D', t: 'Fourth', c: false },
  ],
};
const NOON = Date.UTC(2026, 11, 25, 12);

function replayHarness(){
  const records = new Map();
  const storage = {
    getItem: (key) => records.get(key) ?? null,
    setItem: (key, value) => records.set(key, value),
  };
  const replay = new Function('localStorage', `${replaySource}\n${source}
    return { cwReadingReplaySchedule, cwReadingReplayDue, cwReadingReplayComplete,
      cwReadingReplayQuestion, fdReadingQuestionReplaySave };`)(storage);
  return { ...replay, storage, records };
}

// ---------- the card ----------

test('the closed card names no question text, so nothing is spoiled before it is opened', () => {
  const html = F.fdReadingQuestionHostHtml('qb_saf_000');
  assert.match(html, /^<details class="fd-rq" data-reading-question="qb_saf_000">/);
  assert.doesNotMatch(html, /<details[^>]*\sopen/);
  assert.match(html, /<div class="fd-rq__body"><\/div>/);
});

test('the open card shows every choice, escapes bank text and does not mark the answer', () => {
  const html = F.fdReadingQuestionHtml(ITEM);
  assert.equal(html.match(/class="fd-rq__option"/g).length, 4);
  assert.match(html, /Which &lt;b&gt;one&lt;\/b&gt;\?/);
  assert.doesNotMatch(html, /is-right|is-missed|data-c=|Because\.|Remember\./);
  assert.match(html, /role="status"/);
});

test('a right answer gives the explanation and pearl with no trap note', () => {
  const result = F.fdReadingQuestionResult(ITEM, 'B');
  assert.equal(result.correct, true);
  assert.match(result.html, /Correct\./);
  assert.match(result.html, /Because\./);
  assert.match(result.html, /Remember\./);
  assert.doesNotMatch(result.html, /The trap/);
});

test('a missed answer names the right key and explains the choice that was made', () => {
  const missed = F.fdReadingQuestionResult(ITEM, 'A');
  assert.equal(missed.correct, false);
  assert.equal(missed.right, 'B');
  assert.match(missed.html, /The answer is B\./);
  assert.match(missed.html, /A: The trap\.<\/strong> Tempting &amp; wrong\./);
  assert.doesNotMatch(F.fdReadingQuestionResult(ITEM, 'C').html, /trap/i);
  assert.equal(F.fdReadingQuestionResult(ITEM, 'Z'), null);
});

test('after an answer every trap is named, because the explanation refers to traps by name', () => {
  const tags = (picked) => ITEM.options.map((option) => F.fdReadingQuestionTag(option, picked));
  assert.deepEqual(tags('B'), ['Trap: The trap', 'Your answer, correct', '', '']);
  assert.deepEqual(tags('A'), ['Your answer. Trap: The trap', 'Correct answer', '', '']);
  assert.deepEqual(tags('C'), ['Trap: The trap', 'Correct answer', 'Your answer', '']);
});

// ---------- what is remembered ----------

test('an answer is saved without confidence and marked as coming from a reading', () => {
  const saved = F.fdReadingQuestionRecord({}, 'qb_saf_000', ITEM, false, NOON);
  assert.deepEqual(saved.qb_saf_000, {
    correct: false, pages: ['example.md'], cat: 'safety', confidence: null, source: 'reading', at: '2026-12-25',
  });
});

test('it may replace a placement or earlier reading answer, never real practice', () => {
  for (const prior of ['pretest', 'reading']) {
    const saved = F.fdReadingQuestionRecord({ q: { correct: false, source: prior } }, 'q', ITEM, true, NOON);
    assert.equal(saved.q.correct, true, prior);
  }
  assert.equal(F.fdReadingQuestionRecord({ q: { correct: false, confidence: 'high', ts: 1 } }, 'q', ITEM, true, NOON), null);
});

test('other questions keep their records and a damaged store is started over', () => {
  const other = { correct: true, ts: 5 };
  assert.deepEqual(F.fdReadingQuestionRecord({ other }, 'q', ITEM, true, NOON).other, other);
  assert.deepEqual(Object.keys(F.fdReadingQuestionRecord([], 'q', ITEM, true, NOON)), ['q']);
  assert.deepEqual(Object.keys(F.fdReadingQuestionRecord(null, 'q', ITEM, true, NOON)), ['q']);
});

// ---------- the build ----------

const BANK = { items: [
  { id: 'qb_saf_001', type: 'sba', pages: ['example.md'] },
  { id: 'qb_saf_002', type: 'two-tier', pages: ['example.md'] },
  { id: 'qb_saf_003', type: 'sba', pages: ['other.md'] },
] };
const row = (over = {}) => ({ page: 'example.md', question: 'qb_saf_001', after: 'Second', ...over });

function python(body, input) {
  return spawnSync('python3', ['-c', `import json,sys
import reading_questions as rq
data=json.load(sys.stdin)
try:
${body.split('\n').map((line) => `    ${line}`).join('\n')}
except ValueError as error:
    print(error); sys.exit(3)`], { cwd: SITE.pathname, input: JSON.stringify(input), encoding: 'utf8' });
}
const checkPlacements = (placements) => python('rq.check_placements(data["rows"], data["bank"])', { rows: placements, bank: BANK });

test('a placement the bank does not support stops the build', () => {
  assert.equal(checkPlacements([row()]).status, 0);
  const refused = [
    [[row({ question: 'qb_saf_999' })], /not in the question bank/],
    [[row({ question: 'qb_saf_003' })], /does not list example\.md/],
    [[row({ question: 'qb_saf_002' })], /type two-tier/],
    [[row({ replayFrom: 'qb_saf_001' })], /distinct bank item/],
    [[row({ replayFrom: 'qb_saf_003' })], /distinct bank item for example\.md/],
    [[row({ replayFrom: 'qb_saf_999' })], /distinct bank item/],
    [[row(), row({ after: 'Third' })], /placed twice/],
    [[row({ after: ' ' })], /exactly page, question and after/],
    [[{ ...row(), stem: 'copied text' }], /exactly page, question and after/],
  ];
  for (const [placements, reason] of refused) {
    const run = checkPlacements(placements);
    assert.equal(run.status, 3, run.stderr);
    assert.match(run.stdout, reason);
  }
});

test('the section must be on the built page exactly once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reading-question-'));
  try {
    mkdirSync(join(dir, 'content'));
    const check = (text) => {
      writeFileSync(join(dir, 'content', 'example.md'), text);
      return python('rq.check_headings(data["rows"], data["dir"])', { rows: [row()], dir: join(dir, 'content') });
    };
    assert.equal(check('# T\n\n## First\n\nx\n\n## Second\n\ny\n').status, 0);
    assert.match(check('# T\n\n## First\n\n### Second\n').stdout, /0 times/);
    assert.match(check('## Second\n\n## Second\n').stdout, /2 times/);
    writeFileSync(join(dir, 'content', 'example.md'), '## Second\n\n## Second!\n');
    const collision = python('rq.check_headings(data["rows"], data["dir"])', {
      rows: [row({ replayFrom: 'qb_saf_002' })], dir: join(dir, 'content'),
    });
    assert.match(collision.stdout, /ambiguous replay section anchor/);
    const missing = python('rq.check_headings(data["rows"], data["dir"])', { rows: [row({ page: 'gone.md' })], dir: join(dir, 'content') });
    assert.match(missing.stdout, /not a built page/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('on a page with no ## heading, a bold label that opens a paragraph is the section, as in the reader', () => {
  const guide = readFileSync(new URL('frontdoor/fd_guide.js', SITE), 'utf8');
  // eslint-disable-next-line no-new-func
  const leadLabel = new Function(`${guide}\nreturn fdGuideLeadLabel;`)();
  // A <p> as the reader renders it: a <strong> label, then the rest of the paragraph as text.
  const reader = (label, rest) => leadLabel({ tagName: 'P', firstChild: {
    nodeType: 1, tagName: 'STRONG', textContent: label,
    nextSibling: rest ? { textContent: rest, nextSibling: null } : null,
  } });
  const cases = [
    ['Initial workup', ' — Focused and pragmatic.', 'Initial workup'],
    ['Differential & can\'t-miss mimics', ' – Start here.', 'Differential & can\'t-miss mimics'],
    ['Management.', ' Treat the cause.', 'Management'],
    ['Pearls:', ' Three of them.', 'Pearls'],
    ['What the student does', '', 'What the student does'],
    ['Never', ' leave a patient alone.', ''],
    ['A', ' — too short to name a section.', ''],
    ['x'.repeat(81), ' — too long to name one.', ''],
  ];
  for (const [label, rest, expected] of cases) {
    assert.equal(reader(label, rest), expected, `reader: ${label}`);
    const text = `# T\n\nOpening.\n\n**${label}**${rest}\n\nMore, with **bold** — inside.\n`;
    const run = python('print(json.dumps(rq.section_titles(data["text"])))', { text });
    assert.deepEqual(JSON.parse(run.stdout), expected ? [expected] : [], `build: ${label}`);
  }
  const mixed = python('print(json.dumps(rq.section_titles(data["text"])))', { text: '## Real\n\n**Not a section here** — text.\n' });
  assert.deepEqual(JSON.parse(mixed.stdout), ['Real'], 'a page with headings goes by its headings alone');
});

test('a question outside the released bank is left off the page and reported, with no text shipped', () => {
  const released = { items: [{ ...ITEM, id: 'qb_saf_001', status: 'attested', evidence: 'internal note' }] };
  const placements = [row(), row({ question: 'qb_saf_004', after: 'Third' })];
  const run = python('print(json.dumps(rq.derive(data["rows"], data["bank"])))', { rows: placements, bank: released });
  const [document, index, withheld] = JSON.parse(run.stdout);
  assert.deepEqual(withheld, ['qb_saf_004']);
  assert.deepEqual(index, { 'example.md': [{ id: 'qb_saf_001', after: 'Second' }] });
  assert.deepEqual(Object.keys(document.questions), ['qb_saf_001']);
  assert.deepEqual(Object.keys(document.questions.qb_saf_001).sort(), ['category', 'options', 'pages', 'pearl', 'stem', 'why']);
});

test('replay uses the guide anchor and requires both distinct items in the public projection', () => {
  const after = "Differential & can't-miss mimics";
  const rows = [row({ after, replayFrom: 'qb_saf_002' })];
  const source = { ...ITEM, id: 'qb_saf_002', status: 'attested' };
  const transfer = { ...ITEM, id: 'qb_saf_001', status: 'attested' };
  function projection(items) {
    const run = python('print(json.dumps(rq.derive(data["rows"], data["bank"])))', {
      rows, bank: { items },
    });
    assert.equal(run.status, 0, run.stderr);
    return JSON.parse(run.stdout);
  }
  const guide = readFileSync(new URL('frontdoor/fd_guide.js', SITE), 'utf8');
  const guideSlug = new Function(`${guide}\nreturn fdGuideSlug;`)();
  const [feed, index] = projection([source, transfer]);
  assert.deepEqual(feed.replays, {
    qb_saf_002: { page: 'example.md', section: guideSlug(after), title: after, question: 'qb_saf_001' },
  });
  assert.deepEqual(index, { 'example.md': [{ id: 'qb_saf_001', after, replayFrom: 'qb_saf_002' }] });
  const [transferOnly, transferIndex] = projection([transfer]);
  assert.deepEqual(transferOnly.replays, {});
  assert.deepEqual(transferIndex, { 'example.md': [{ id: 'qb_saf_001', after }] });
  const [sourceOnly, sourceIndex] = projection([source]);
  assert.deepEqual(sourceOnly.replays, {});
  assert.deepEqual(sourceIndex, {});
});

test('the follow-up is due after three days and a repeated attempt cannot postpone or rearm it', () => {
  const r = replayHarness();
  const dueAt = NOON + 3 * 24 * 60 * 60 * 1000, from = 'qb_saf_002', id = 'qb_saf_001';
  assert.equal(r.cwReadingReplaySchedule(from, id, NOON), 'scheduled');
  assert.equal(r.cwReadingReplaySchedule(from, id, NOON + 1000), 'pending');
  assert.equal(r.cwReadingReplayDue(dueAt - 1), null);
  const entry = r.cwReadingReplayDue(dueAt);
  assert.deepEqual(entry, { v: 1, source: from, question: id, dueAt, done: false });
  assert.equal(r.cwReadingReplayComplete({ ...entry, question: from }, dueAt), false);
  assert.equal(r.cwReadingReplayComplete(entry, dueAt), true);
  assert.equal(r.cwReadingReplayComplete(entry, dueAt), false);
  assert.equal(r.cwReadingReplaySchedule(from, id, dueAt + 1000), 'complete');
  assert.equal(r.cwReadingReplayDue(dueAt + 1000), null);
  assert.deepEqual([...r.records.keys()], ['cw_reading_replay_v1']);
});

test('only the matching replay entry can schedule, and unavailable storage is reported', () => {
  const r = replayHarness();
  const save = () => {};
  assert.equal(r.fdReadingQuestionReplaySave(null, 'qb_saf_002', 'qb_saf_002'), null);
  assert.equal(r.fdReadingQuestionReplaySave(save, 'qb_saf_002', null), save);
  assert.equal(r.fdReadingQuestionReplaySave(save, 'qb_saf_002', 'qb_saf_003'), save);
  assert.notEqual(r.fdReadingQuestionReplaySave(save, 'qb_saf_002', 'qb_saf_002'), save);
  r.storage.setItem = () => { throw new Error('Blocked'); };
  assert.equal(r.cwReadingReplaySchedule('qb_saf_002', 'qb_saf_001', NOON), 'unavailable');
});

test('a saved reminder only resolves to the same follow-up in the current released pair', () => {
  const r = replayHarness();
  const entry = { source: 'qb_saf_002', question: 'qb_saf_001' };
  const feed = { schemaVersion: 1, questions: { qb_saf_001: ITEM }, replays: {
    qb_saf_002: { question: 'qb_saf_001' },
  } };
  assert.equal(r.cwReadingReplayQuestion(feed, entry), ITEM);
  assert.equal(r.cwReadingReplayQuestion({ ...feed, replays: {} }, entry), null);
  assert.equal(r.cwReadingReplayQuestion({ ...feed, questions: {} }, entry), null);
  assert.equal(r.cwReadingReplayQuestion(feed, { ...entry, question: 'qb_saf_003' }), null);
});

test('the placements in the repo agree with the question bank', () => {
  assert.match(execFileSync('python3', ['reading_questions.py', '--check'], { cwd: SITE.pathname, encoding: 'utf8' }), /^reading-questions: \d+ placed/);
});
