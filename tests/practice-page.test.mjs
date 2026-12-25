// The trainee Practice page (_prototypes/practice/practice.html) against the Practice build spec
// (docs/superpowers/specs/2026-12-01-trainee-practice-build-spec.md). The page is not registered in
// site_manifest.json, so nothing here ships until the owner places it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const html = read('_prototypes/practice/practice.html');
// Read by position, not by pattern: the page has exactly one plain inline script (asserted below).
const start = html.indexOf('<script>');
const script = html.slice(start + '<script>'.length, html.indexOf('</script>', start));
// Everything a learner can read or the page can send, without the comments.
const code = script.replace(/\/\*[\s\S]*?\*\//g, '');

test('one inline script, which parses', () => {
  assert.notEqual(start, -1);
  assert.equal(html.toLowerCase().split('<script').length, 2, 'exactly one script tag of any kind');
  assert.doesNotThrow(() => new Function(script));
});

test('S5: crisis contacts come only from the build-injected block', () => {
  assert.equal(html.split('<!-- crisis-block-html -->').length, 2);
  for (const { contact } of JSON.parse(read('crisis_resources.json')).resources) {
    for (const number of contact.match(/\d[\d-]{2,}/g) ?? []) assert.ok(!html.includes(number), `hard-coded ${number}`);
  }
});

test('the support block sits below the conversation, as the approved step-out line says', () => {
  assert.ok(html.indexOf('id="crisis"') > html.indexOf('id="familyLog"'));
  assert.ok(html.indexOf('id="crisis"') > html.indexOf('id="tutorLog"'));
});

test('K1, K2: no provider key, host or model reaches the browser', () => {
  assert.doesNotMatch(html, /sk-ant|sk-proj|api\.anthropic\.com|api\.openai\.com|ANTHROPIC_API_KEY|claude-(?:opus|sonnet|haiku|fable)/i);
});

test('the practice code is sent as a header and never stored', () => {
  assert.match(code, /'x-practice-code':code/);
  const stored = [...code.matchAll(/(?:local|session)Storage\.(?:setItem|getItem)\('([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(stored)], ['cw_practice_prefs']);
  assert.match(code, /prefs\(\{level:\$\('level'\)\.value,week:\$\('week'\)\.value\}\)/);
  assert.doesNotMatch(code, /document\.cookie|sessionStorage/);
});

test('replies are shown as text, never as markup', () => {
  assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/);
});

test('it calls the tutor route the proxy serves, on the host both learner sites already allow', () => {
  const endpoint = /ENDPOINT='([^']+)'/.exec(code)[1];
  assert.equal(new URL(endpoint).pathname, '/api/practice/tutor');
  const build = read('13_Faculty_Resources/_automation/site_build/build_deploy.py');
  assert.ok(build.includes(new URL(endpoint).origin), 'connect-src must allow the proxy');
});

test('every outcome of a turn has its own path', () => {
  for (const outcome of ['b.blocked', 'b.rejected', 'b.crisis===true', 'r.status===401', 'b.warning']) assert.ok(code.includes(outcome), outcome);
});

test('the family door stays shut on the learner sites until a signed route exists', () => {
  assert.match(code, /if\(!preview\|\|!preview\.family\)return;/);
  assert.match(html, /id="familyOpen" class="pane" hidden/);
});

test('it says what it is: AI, fictional, ungraded, no real patients', () => {
  for (const line of ['Never type anything about a real patient', 'AI-generated practice', 'Fictional cases only', "It isn't graded"]) assert.ok(html.includes(line), line);
});

test('before sign-in it says what is recorded, distress included', () => {
  const notice = html.slice(html.indexOf('<section id="records"'), html.indexOf('<div class="fields">'));
  const open = notice.slice(0, notice.indexOf('<details>'));
  for (const line of ['Your words go to Anthropic', 'under your code name', "this isn't anonymous", 'you seemed to be in distress', 'no one gets an alert']) assert.ok(open.includes(line), line);
  assert.match(notice, /It misses many, so don't rely on it/);
});

test('the page cannot ship while the notice has a blank', () => {
  const blanks = html.match(/<mark>\[/g) ?? [];
  const placed = ['site_manifest.json', 'shipped_pages.json']
    .filter((file) => read(`13_Faculty_Resources/_automation/site_build/${file}`).includes('practice/practice.html'));
  assert.ok(blanks.length === 0 || placed.length === 0, `${blanks.length} blank(s) left, but the page is listed in ${placed.join(', ')}`);
});

test('no dose literals', () => {
  assert.doesNotMatch(html, /\b\d+(?:\.\d+)?\s?(?:mg|mcg|µg)\b/i);
});
