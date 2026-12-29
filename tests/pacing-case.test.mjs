import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const html = read('08_Cases_and_Simulation/pacing-case.html');
const source = read('03_Core_Topics/Anxiety/anxiety_trauma_ocd_inpatient_teaching.md');
const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
assert.equal(blocks.length, 1, 'expected one inline script');

// Small DOM stand-in: enough to press the real controls and read the page back.
function open() {
  class Element {
    children = [];
    own = '';
    set textContent(value) { this.own = value; this.children.length = 0; }
    get textContent() { return this.own; }
    append(child) { this.children.push(child); }
    replaceChildren() { this.children.length = 0; }
    focus() { ctx.focused = this; }
    text() { return [this.own, ...this.children.map((c) => c.text())].join(' '); }
  }
  const ids = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element()]));
  const get = (id) => ids.get(id);
  const ctx = { document: { getElementById: get, createElement: () => new Element() } };
  const inner = runInNewContext(blocks[0][1] + '\n;({clues, causes, checks})', ctx);
  const press = (label) => {
    const b = get('actions').children.find((c) => c.textContent === label);
    assert.ok(b, `no "${label}" button`);
    b.onclick();
  };
  const page = () => ['count', 'title', 'story', 'work', 'note', 'actions'].map((id) => get(id).text()).join(' ');
  return { ...inner, get, press, page, ctx };
}
function toChoices() {
  const r = open();
  for (const row of [...r.get('work').children]) row.onclick();
  r.press('I have both clues');
  return r;
}

test('the case keeps the teaching page’s own facts', () => {
  const { clues, causes, checks } = open();
  assert.ok(source.includes('Pacing in the hallway. Appears anxious.') && html.includes('Pacing in the hallway. Appears anxious.'));
  for (const c of clues) assert.ok(source.includes(c.text.replace(/[“”]/g, '')), c.text);
  const teaching = 'An urge to keep moving that starts the day after an antipsychotic increase moves akathisia up the';
  assert.ok(source.includes(teaching));
  assert.ok(causes.find((c) => c.best).note.includes(teaching));
  assert.match(source, /[Ee]scalating the antipsychotic is the cardinal error/);
  assert.match(causes.at(-1).note, /raising the antipsychotic again is the cardinal error/);
  assert.equal(checks.length, 3);
});

test('both clues are needed before the question, in either order', () => {
  for (const order of [[0, 1], [1, 0]]) {
    const r = open();
    const rows = [...r.get('work').children];
    for (const c of r.clues) assert.ok(!r.page().includes(c.text), 'clue shown too soon');
    rows[order[0]].onclick();
    assert.equal(r.get('actions').children.length, 0);
    rows[order[1]].onclick();
    for (const c of r.clues) assert.ok(r.page().includes(c.text));
    r.press('I have both clues');
    assert.equal(r.get('title').textContent, 'What moves up your list?');
  }
});

test('every answer gets its own feedback and marks the best one in words', () => {
  const { causes } = open();
  assert.equal(causes.length, 3);
  assert.equal(causes.filter((c) => c.best).length, 1);
  for (const [i, c] of causes.entries()) {
    const r = toChoices();
    for (const other of r.causes) assert.ok(!r.page().includes(other.note), 'feedback shown too soon');
    const rows = [...r.get('work').children];
    rows[i].onclick();
    assert.ok(r.page().includes(c.note));
    assert.ok(rows.every((row) => row.disabled && row.onclick === null));
    assert.ok(rows[i].text().includes('Your choice'));
    assert.ok(rows[causes.findIndex((x) => x.best)].text().includes(c.best ? 'the best one' : 'Moves up the list'));
  }
});

test('the ending lists the checks, opens the library and starts a clean second try', () => {
  const r = toChoices();
  r.get('work').children[0].onclick();
  r.press('What would I check first?');
  for (const c of r.checks) assert.ok(r.page().includes(c));
  const home = r.get('actions').children.find((c) => c.textContent === 'Open the library');
  assert.equal(home.href, '/');
  assert.equal(home.target, '_top');
  r.press('Try the case again');
  assert.equal(r.get('work').children.length, 2);
  assert.equal(r.get('note').children.length, 0);
  for (const c of r.clues) assert.ok(!r.page().includes(c.text));
  assert.equal(r.ctx.focused, r.get('title'));
});

test('nothing on the first screen gives the answer away', () => {
  assert.doesNotMatch(open().page(), /akathisia/i);
  const outside = html.replace(/<script>[\s\S]*?<\/script>/, '').replace(/<style>[\s\S]*?<\/style>/, '');
  assert.doesNotMatch(outside, /akathisia/i);
  // The review banner prints this reason above the case until faculty sign it.
  const { reason = '' } = JSON.parse(read('13_Faculty_Resources/reviewed.json'))['pacing-case.html'];
  assert.doesNotMatch(reason, /akathisia/i);
});

test('it stores nothing, sends nothing and gives no doses', () => {
  assert.doesNotMatch(html, /localStorage|sessionStorage|indexedDB|fetch\(|XMLHttpRequest|sendBeacon/);
  assert.doesNotMatch(html, /\d\s*(?:mg|mcg|g|mL)\b/i);
  assert.match(html, /Fictional practice with a made-up patient/);
});
