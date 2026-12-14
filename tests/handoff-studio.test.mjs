import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { staleBuildReason } from './_build_freshness.mjs';

const root = path.resolve(import.meta.dirname, '..');
const section = '08_Cases_and_Simulation';
const slug = 'handoff-studio.html';
const source = `${section}/_source/handoff-studio/${slug}`;
const build = '13_Faculty_Resources/_automation/site_build';
const catalog = `${build}/shipped_pages.json`;
const read = name => readFileSync(path.join(root, name), 'utf8');
const html = read(source);
// Read the two known blocks of the checked-in fixture by their own tag lines.
// A structural change must fail this test before any script is run.
function inlineBlock(opening) {
  const lines = html.split(/\r?\n/);
  const tags = lines.map(line => line.trim().toLowerCase());
  const start = tags.indexOf(opening);
  assert.ok(start >= 0, opening);
  assert.equal(tags.lastIndexOf(opening), start);
  const end = tags.indexOf('</script>', start + 1);
  assert.ok(end > start + 1, opening);
  return lines.slice(start + 1, end).join('\n');
}
const caseText = inlineBlock('<script type="application/json" id="cases">');

test('Handoff Studio exposes only the teaching fields for 12 distinct pairs', () => {
  assert.equal(html.match(/<script\b/gi).length, 2);
  const pairs = JSON.parse(caseText);
  assert.equal(pairs.length, 12);
  assert.equal(new Set(pairs.map(p => p.title)).size, pairs.length);
  for (const pair of pairs) {
    assert.deepEqual(Object.keys(pair).sort(), ['left', 'reflect', 'right', 'scene', 'title']);
    for (const value of Object.values(pair)) {
      assert.ok(typeof value === 'string' && value.trim(), pair.title);
    }
    assert.notEqual(pair.left.trim(), pair.right.trim(), pair.title);
  }
});

test('the standalone draft uses no remote assets, submissions or persistent responses', () => {
  assert.doesNotMatch(html, /<(?:iframe|form|link|object)\b|\bsrc\s*=|@import\b|url\(\s*["']?https?:/i);
  assert.doesNotMatch(html, /\b(?:fetch|sendBeacon|WebSocket|XMLHttpRequest|EventSource)\s*\(/);
  assert.doesNotMatch(html, /\b(?:localStorage|sessionStorage|indexedDB|document\.cookie)\b/);
  assert.match(html, /default-src 'none'/);
});

// Exercise the actual inline script. Only supply the DOM methods used by the lesson.
test('both versions retain separate drafts, reveal the prompt at comparison and clear together', () => {
  class Element {
    constructor(tag) { this.tag = tag; }
    textContent = '';
    children = [];
    classList = { toggle() {} };
    addEventListener(event, handler) { this[event] = handler; }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    add() {}
    focus() {}
    setAttribute() {}
    text() { return this.textContent + this.children.map(child => child.text()).join(' '); }
  }
  const ids = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element()]));
  const get = id => ids.get(id);
  get('cases').textContent = caseText;
  let confirm = false;
  runInNewContext(inlineBlock('<script>'), {
    window: { confirm: () => confirm }, Option: class {},
    document: { getElementById: get, createElement: tag => new Element(tag), querySelectorAll: () => [] },
  });
  const field = () => get('panels').children[0].children.find(e => e.tag === 'textarea');
  const pairs = JSON.parse(caseText);
  for (const [i, pair] of pairs.entries()) {
    assert.equal(get('title').textContent, pair.title);
    for (const side of ['left', 'right']) {
      assert.equal(get('debrief').hidden, true);
      assert.ok(get('panels').text().includes(pair[side]));
      assert.equal(field().value, '');
      field().value = `draft-${i}-${side}`;
      field().input();
      get('next').click();
    }
    assert.equal(get('debrief').hidden, false);
    assert.equal(get('prompt').textContent, pair.reflect);
    assert.ok(get('panels').text().includes(`draft-${i}-left`));
    assert.ok(get('panels').text().includes(`draft-${i}-right`));
    get('next').click();
  }
  get('choose').change({ target: { value: '2' } });
  get('reset').click();
  assert.equal(field().value, 'draft-2-left');
  confirm = true;
  get('reset').click();
  assert.equal(field().value, '');
  get('choose').change({ target: { value: '2' } });
  get('next').click();
  assert.equal(field().value, '');
  get('back').click();
  assert.equal(field().value, '');
});

test('the chapter indexes the faculty draft outside the learner catalog', () => {
  assert.ok(read(`${section}/README.md`).includes(`](${source.slice(section.length + 1)})`));
  const { pages } = JSON.parse(read(catalog));
  for (const page of pages) {
    assert.notEqual(page.slug, slug);
    const files = [page.source, ...(page.extraSources || [])];
    assert.ok(!files.includes(source) && !files.includes(`${section}/README.md`), page.slug);
  }
  assert.ok(!JSON.parse(read('tool_registry.json')).tools.some(tool =>
    tool.file === slug || tool.sourcePath === source));
});

for (const site of ['ms3', 'res']) {
  test(`${site} build excludes the draft from tools, navigation, search and offline cache`, t => {
    const inputs = [source, catalog, 'tool_registry.json', `${build}/build_deploy.py`];
    if (site === 'res') inputs.push(`${build}/resident_section.py`);
    const stale = staleBuildReason(root, site, inputs.map(name => path.join(root, name)));
    if (stale) return t.skip(stale);
    const out = `_build/${site}`;
    assert.equal(existsSync(path.join(root, out, 'tools', slug)), false);
    for (const file of ['index.html', 'nav.json', 'search-index.json', 'sw.js']) {
      assert.ok(!read(`${out}/${file}`).includes(slug), file);
    }
  });
}
