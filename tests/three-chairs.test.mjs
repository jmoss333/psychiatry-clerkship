import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../08_Cases_and_Simulation/three-chairs.html', import.meta.url), 'utf8');
// Read the lesson's single inline script from the checked-in fixture.
const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
assert.equal(blocks.length, 1, 'expected one inline lesson script');
const script = blocks[0][1];

// Small DOM stand-in. Dispatch the actual controls, including the no-canvas path.
function room(voices = []) {
  class Element {
    children = [];
    classList = { add() {}, remove() {} };
    textContent = '';
    append(child) { this.children.push(child); }
    replaceChildren() { this.children.length = 0; }
    setAttribute(key, value) { this[key] = value; }
    toggleAttribute(key, value) { this[key] = value; }
    focus() {}
    getContext() { return null; }
    text() { return [this.textContent, ...this.children.map(child => child.text())].join(' '); }
    click() { this.onclick(); }
  }
  const ids = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([,id]) => [id,new Element()]));
  const get = id => ids.get(id);
  const spoken = [];
  const speechSynthesis = {
    getVoices: () => voices,
    speak(u) { spoken.push(u); },
    cancel() {},
  };
  const ctx = {
    document: { getElementById: get, body: new Element(), createElement: () => new Element(), addEventListener() {} },
    window: { speechSynthesis, SpeechSynthesisUtterance: class {}, addEventListener() {} },
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    location: { hash: '' }, cancelAnimationFrame() {},
  };
  // Wait for the fake utterance callbacks explicitly to exercise cancellation.
  const play = runInNewContext(script + '\n({cases, lines, installed, trace, splitAttempts})',ctx);
  const rows = () => get('actions').children.filter(e => e.className === 'option');
  const pick = i => rows()[i].children[0].click();
  const button = label => get('actions').children.find(e => e.textContent === label).click();
  const start = i => {
    get('tabs').children[i].click();
    button('Choose your next line');
  };
  return { ...play, get, spoken, rows, pick, button, start };
}

test('every path has a complete exchange, two handoffs, feedback, replay and a way back', () => {
  const { cases, lines, start, pick, rows, get, button } = room();
  assert.equal(cases.length, 5);
  const counts = [];
  for (const [i,episode] of cases.entries()) {
    const visited = new Set(), ends = new Set();
    let routes = 0;
    function walk(key, path = [], trail = []) {
      assert.ok(!trail.includes(key), 'cycle at '+key);
      visited.add(key);
      const node = episode.nodes[key];
      for (const id of node.clips) {
        assert.ok(['sam','jo'].includes(lines[id][0]));
        assert.ok(lines[id][1]);
        if (i === 4) assert.equal(lines[id][0], 'sam');
      }
      if (node.choices) {
        assert.ok(node.ask && node.choices.length >= 2);
        node.choices.forEach(([words,next],j) => {
          assert.ok(words);
          walk(next, [...path,j], [...trail,key]);
        });
        return;
      }
      ends.add(key);
      routes++;
      start(i);
      path.forEach(pick);
      assert.equal(rows().length, 2);
      assert.ok(!get('story').text().includes(node.why), 'answer disclosed too soon');
      for (const [candidate,feedback] of [[node.trap,'miss'],[node.handoff,'fit']]) {
        const choice = rows().findIndex(row => row.text().includes(candidate));
        assert.ok(choice >= 0);
        pick(choice);
        for (const text of [lines[feedback][1],node.feedback,node.why,node.handoff,lines[node.coach][1]]) {
          assert.ok(text && get('story').text().includes(text),key);
        }
        assert.ok(get('history').text().includes(candidate));
        if (feedback === 'miss') button('Back');
      }
      if (i >= 3) {
        button('Retry this moment');
        assert.ok(rows()[path.at(-1)].text().includes('Last choice'));
        pick(path.at(-1) ? 0 : 1);
        for (let k=0;k<10 && !get('story').text().includes(lines.quiz[1]);k++) pick(0);
        pick(0);
        assert.ok(get('actions').text().includes('Compare both handoffs'));
        assert.ok(get('actions').text().includes(node.handoff));
      }
    }
    walk('start');
    assert.equal(visited.size,Object.keys(episode.nodes).length);
    counts.push([routes,ends.size]);
  }
  assert.deepEqual(counts, [[14,5],[8,2],[12,3],[23,5],[14,5]]);
});

test('speech is optional, English and local only. Previews never select a reply.', () => {
  const remote = { lang:'en-US',localService:false };
  const other = { lang:'es',localService:true };
  const local = { lang:'en-GB',localService:true };
  const silent = room([remote,other]);
  silent.get('play').click();
  assert.equal(silent.spoken.length,0);
  assert.match(silent.get('mode').text(), /Reading mode/);
  const { start, spoken, rows, get } = room([remote,other,local]);
  start(4);
  assert.equal(spoken.length,0);
  const first = rows()[0];
  first.children[1].click();
  assert.equal(spoken.length,1);
  assert.equal(spoken[0].voice,local);
  assert.equal(rows()[0],first);
  assert.ok(first.text().includes(spoken[0].text));
  get('play').click();
  const old = spoken.at(-1);
  get('restart').click();
  old.onend();
  assert.equal(spoken.length,2);
  assert.equal(rows().length,0);
});

test('no saved responses, external audio or microphone', () => {
  assert.doesNotMatch(html, /<(audio|video|source|iframe|form|textarea)\b|data:audio|localStorage|sessionStorage|indexedDB|getUserMedia|SpeechRecognition|MediaRecorder|fetch\(|XMLHttpRequest|sendBeacon|WebSocket/i);
});
