import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../08_Cases_and_Simulation/deescalation-rehearsal.html', import.meta.url), 'utf8');
const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
assert.equal(blocks.length, 1, 'expected one inline script');

// Small DOM stand-in: enough to press the real controls and read the page back.
function room() {
  class Element {
    children = [];
    textContent = '';
    append(child) { this.children.push(child); }
    replaceChildren() { this.children.length = 0; }
    setAttribute(key, value) { this[key] = value; }
    focus() { ctx.focused = this; }
    text() { return [this.textContent, ...this.children.map((c) => c.text())].join(' '); }
  }
  const ids = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element()]));
  const get = (id) => ids.get(id);
  const ctx = { document: { getElementById: get, createElement: () => new Element() } };
  const inner = runInNewContext(blocks[0][1] + '\n({moments, observer, LOOKS})', ctx);
  const rows = () => get('work').children.find((c) => c.className === 'de-choices')?.children ?? [];
  const press = (label) => {
    const b = get('actions').children.find((c) => c.textContent === label);
    assert.ok(b, `no "${label}" button`);
    b.onclick();
  };
  const page = () => ['title', 'story', 'work', 'actions', 'look'].map((id) => get(id).text()).join(' ');
  return { ...inner, get, rows, press, page, ctx };
}
const strong = (m) => m.choices.findIndex((c) => !c.repair);

test('each moment has one steadying line, and every misstep carries its own repair', () => {
  const { moments, LOOKS } = room();
  assert.equal(moments.length, 7);
  for (const m of moments) {
    assert.equal(m.choices.length, 3, m.id);
    assert.equal(m.choices.filter((c) => !c.repair).length, 1, m.id);
    for (const c of m.choices) {
      assert.ok(c.say && c.reply && c.note, m.id);
      assert.ok(LOOKS[c.look], `${m.id}: unknown look ${c.look}`);
    }
  }
});

test('position and length do not give the answer away', () => {
  const { moments } = room();
  const positions = moments.map(strong);
  for (const i of [0, 1, 2]) assert.ok(positions.filter((p) => p === i).length <= 3, 'the steadying line sits in one place too often');
  const longest = moments.filter((m) => {
    const lengths = m.choices.map((c) => c.say.length);
    return lengths[strong(m)] === Math.max(...lengths);
  });
  assert.ok(longest.length <= 4, `steadying line is the longest in ${longest.length} of 7`);
});

test('every single choice shows its reply, its note and its repair, and can be tried again', () => {
  const r = room();
  for (const m of r.moments) {
    for (const [i, c] of m.choices.entries()) {
      assert.ok(!r.page().includes(c.note), 'feedback shown too soon');
      r.rows()[i].onclick();
      assert.equal(r.rows().length, 1);
      assert.equal(r.rows()[0]['aria-pressed'], 'true');
      assert.ok(r.rows()[0].text().includes('Chosen'));
      for (const text of [c.reply, c.note, c.repair ?? c.note, r.LOOKS[c.look]]) assert.ok(r.page().includes(text), m.id);
      assert.equal(r.get('actions').children.length, 2, 'at most two actions');
      r.press('Try another line');
      assert.equal(r.rows().length, 3);
    }
    r.rows()[strong(m)].onclick();
    r.press(m.id === 'pass' ? 'See the debrief' : 'Keep going');
  }
});

test('the ending claims only what this run did', () => {
  function run(pickFor) {
    const r = room();
    for (const m of r.moments) {
      const i = pickFor(m);
      const weak = m.choices[i].repair;
      r.rows()[i].onclick();
      r.press(m.id === 'pass' ? 'See the debrief' : weak ? 'I said it. Keep going' : 'Keep going');
    }
    return r;
  }
  const best = run(strong);
  assert.match(best.page(), /You didn’t crowd me/);
  assert.match(best.page(), /every time/);
  const touched = run((m) => (m.id === 'limit' ? m.choices.findIndex((c) => c.touched) : strong(m)));
  assert.match(touched.page(), /You grabbed my arm/);
  assert.match(touched.page(), /repair in 1 of 7/);
  const rough = run((m) => m.choices.findIndex((c) => c.repair && !c.touched));
  assert.match(rough.page(), /It started badly/);
  assert.match(rough.page(), /repair in 7 of 7/);
  const once = run((m) => (m.id === 'contact' ? 1 : strong(m)));
  assert.match(once.page(), /you said so/);
  for (const r of [best, touched, rough, once]) {
    assert.ok(r.observer.every((t) => r.page().includes(t)));
    r.press('Rehearse again');
    assert.match(r.get('count').text(), /Moment 1 of 7/);
  }
});

test('nothing is stored, sent or recorded, and no dose or raw color is written into the page', () => {
  assert.doesNotMatch(html, /localStorage|sessionStorage|fetch\(|XMLHttpRequest|getUserMedia|SpeechRecognition/);
  assert.doesNotMatch(html, /\b\d+(?:\.\d+)?\s?(?:mg|mcg|mL)\b/i);
  const css = html.match(/<style>([\s\S]*?)<\/style>/)[1];
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgba?\(/i, 'colors come from the shared tokens');
});
