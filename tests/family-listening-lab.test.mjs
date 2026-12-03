import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = new URL('../08_Cases_and_Simulation/family-listening-lab.html', import.meta.url);
const load = () => readFileSync(source, 'utf8');
// Scope text assertions to the leaf exercise markup, not the head or replay script.
const exercise = (html) => {
  const main = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1];
  assert.ok(main, 'the lesson should have a main landmark');
  return main;
};
const words = (html) => html
  .replace(/<[^>]+>/g, ' ')
  .replace(/&(?:rsquo|apos|#39|#8217);/gi, '’')
  .replace(/&nbsp;/gi, ' ')
  .replace(/\s+/g, ' ')
  .trim();

test('three native, initially closed choices each reveal a distinct exchange', () => {
  const html = exercise(load());
  const details = [...html.matchAll(/<details\b([^>]*)>([\s\S]*?)<\/details\s*>/gi)];
  const branches = details.flatMap(([, attrs, inner]) => {
    const id = attrs.match(/(?:^|\s)id\s*=\s*["'](offer|follow|repair)["']/i)?.[1];
    return id ? [{ id, attrs, inner }] : [];
  });
  assert.deepEqual(branches.map(({id}) => id), ['offer', 'follow', 'repair']);
  for (const {id, attrs, inner} of branches) {
    assert.doesNotMatch(attrs, /\sopen\b/i, `${id} would reveal its outcome before selection`);
    const summary = /^\s*<summary\b[^>]*>([\s\S]*?)<\/summary\s*>/i.exec(inner);
    assert.ok(summary && words(summary[1]).length > 10, `${id} needs a native, named trigger`);
    const exchange = words(inner.slice(summary[0].length));
    assert.match(exchange, /\bInez\b/i, `${id} should show the patient’s reply`);
    assert.ok(exchange.length > 80, `${id} needs both the reply and feedback`);
  }
  assert.equal(new Set(branches.map(({inner}) => words(inner))).size, 3);
});

test('the patient’s correction comes before the first choice, with example and faculty guidance', () => {
  const html = exercise(load());
  const firstBranch = html.search(/<details\b[^>]*\bid\s*=\s*["']offer["']/i);
  assert.ok(firstBranch >= 0);
  const setup = words(html.slice(0, firstBranch));
  assert.match(setup, /\bfictional\b/i);
  assert.match(setup, /\bInez\b[\s\S]*\bLuz\b/i);
  assert.match(setup, /You can ask[.!][\s\S]*That['’]s not what I said[.!]/i);
  assert.match(words(html), /\bexample\b/i);
  assert.match(words(html), /\bfaculty\b/i);
});

test('text rehearsal has no media, external dependency, data entry or telemetry', () => {
  const html = load();
  assert.doesNotMatch(html, /<(?:audio|video|source|track|iframe|embed|object|img|picture|form|input|textarea|select)\b/i);
  assert.doesNotMatch(html, /\b(?:src|srcset|href|action|poster)\s*=\s*(?:["']\s*)?(?:https?:|\/\/|data:|javascript:)/i);
  assert.doesNotMatch(html, /(?:@import|url\s*\(\s*["']?\s*(?:https?:|\/\/))/i);
  assert.doesNotMatch(html, /\b(?:localStorage|sessionStorage|indexedDB|sendBeacon|XMLHttpRequest|WebSocket|getUserMedia|MediaRecorder|SpeechRecognition|speechSynthesis)\b|\bfetch\s*\(/i);
});


test('replay closes the three choices and returns focus to the exchange', () => {
  const html = load();
  const script = html.match(/<script>([\s\S]*?)<\/script>/i)?.[1];
  assert.ok(script, 'the native lesson should have the optional replay enhancement');
  assert.match(html, /<h2\b(?=[^>]*\bid=["']scene["'])(?=[^>]*\btabindex=["']-1["'])[^>]*>/i);
  const replies = [{open: true}, {open: false}, {open: true}];
  let click;
  let focusCount = 0;
  const replay = {
    hidden: true,
    addEventListener: (type, listener) => {
      assert.equal(type, 'click');
      click = listener;
    }
  };
  runInNewContext(script, { document: {
    getElementById: (id) => {
      assert.ok(['replay', 'scene'].includes(id));
      return id === 'replay' ? replay : { focus: () => { focusCount += 1; } };
    },
    querySelectorAll: (selector) => {
      assert.deepEqual(selector.split(',').map(part => part.trim()), ['#offer', '#follow', '#repair']);
      return replies;
    }
  } });
  assert.equal(replay.hidden, false);
  assert.equal(typeof click, 'function');
  click();
  assert.deepEqual(replies.map(({open}) => open), [false, false, false]);
  assert.equal(focusCount, 1);
});
