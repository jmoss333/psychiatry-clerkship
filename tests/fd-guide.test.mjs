import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// The field guide's bold-lead detector (Next Ten #10). 38 teaching pages have no H2; their
// sections open with a paragraph led by a bold label. The browser suite proves the promoted
// sections on real pages; this pins the rule itself, including the sentences it must refuse.
const guide = readFileSync(new URL('../13_Faculty_Resources/_automation/site_build/frontdoor/fd_guide.js',
  import.meta.url), 'utf8');
// eslint-disable-next-line no-new-func
const G = new Function(`${guide}\nreturn { fdGuideSearchTarget, fdGuideReadable, fdGuideOtherName, fdGuideClosest, fdGuideLeadLabel, fdGuideLeads, FD_GUIDE_LEAD_MIN, FD_GUIDE_LEAD_MIN_WORDS };`)();

// Minimal DOM: element children, text nodes, sibling links, textContent, and matches /
// querySelector over selector lists of bare tags and single classes (all the detector uses).
function text(value) { return { nodeType: 3, nodeValue: value, get textContent() { return value; } }; }
function el(tag, ...kids) {
  const [tagName, className = ''] = tag.split('.');
  const childNodes = kids.map((k) => (typeof k === 'string' ? text(k) : k));
  childNodes.forEach((node, i) => { node.nextSibling = childNodes[i + 1] || null; });
  const node = {
    nodeType: 1, tagName: tagName.toUpperCase(), className, childNodes,
    get firstChild() { return childNodes[0] || null; },
    get children() { return childNodes.filter((c) => c.nodeType === 1); },
    get textContent() { return childNodes.map((c) => c.textContent).join(''); },
    matches(selector) {
      return selector.split(',').some((s) => (s.startsWith('.') ? className === s.slice(1)
        : this.tagName === s.toUpperCase()));
    },
    querySelector(selector) {
      for (const child of this.children) {
        if (child.matches(selector)) return child;
        const found = child.querySelector(selector);
        if (found) return found;
      }
      return null;
    },
  };
  return node;
}
const p = (...kids) => el('p', ...kids);
const b = (label) => el('strong', label);
const prose = (n) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

test('a bold label with a separator, a closing stop, or standing alone is a section lead', () => {
  assert.equal(G.fdGuideLeadLabel(p(b('Initial workup'), ' — Keep it focused.')), 'Initial workup');
  assert.equal(G.fdGuideLeadLabel(p(b('Management.'), ' Non-pharmacologic measures first.')), 'Management');
  assert.equal(G.fdGuideLeadLabel(p(b('Pair with:'), ' the MSE tool.')), 'Pair with');
  assert.equal(G.fdGuideLeadLabel(p(b('Pair with'), ': the MSE tool.')), 'Pair with');
  assert.equal(G.fdGuideLeadLabel(p(b('What the student does'), ' —')), 'What the student does');
  assert.equal(G.fdGuideLeadLabel(p(b('High-yield pearls.'))), 'High-yield pearls');
  assert.equal(G.fdGuideLeadLabel(p('\n  ', b('Grief vs depression anchor'), ' – Normal bereavement…')),
    'Grief vs depression anchor', 'leading whitespace and an en dash are allowed');
  assert.equal(G.fdGuideLeadLabel(p(el('b', 'Legacy bold'), ' — text')), 'Legacy bold');
});

test('a bold word that opens a sentence, or bold that is not first, is not a section', () => {
  assert.equal(G.fdGuideLeadLabel(p(b('Never'), ' leave a patient on 1:1 without a plan.')), '',
    'no separator: emphasis, not a label');
  assert.equal(G.fdGuideLeadLabel(p(b('Pair with'), ' the Differential Diagnosis scaffolds.')), '');
  assert.equal(G.fdGuideLeadLabel(p('Check ', b('vitals'), ' — every shift.')), '', 'bold must lead');
  assert.equal(G.fdGuideLeadLabel(p(el('em', 'Note'), ' — italic is not a label.')), '');
  assert.equal(G.fdGuideLeadLabel(el('li', b('List item'), ' — not a paragraph.')), '');
  assert.equal(G.fdGuideLeadLabel(p(b('X'), ' — too short.')), '');
  assert.equal(G.fdGuideLeadLabel(p(b('y'.repeat(81)), ' — too long for a label.')), '');
});

test('a page qualifies only with no H2 anywhere, enough leads, and enough words', () => {
  assert.equal(G.FD_GUIDE_LEAD_MIN, 4);
  assert.equal(G.FD_GUIDE_LEAD_MIN_WORDS, 500);
  const sections = (n, words) => Array.from({ length: n }, (_, i) =>
    [p(b(`Section ${i + 1}`), ` — ${prose(words)}`), el('ul', el('li', 'detail'))]).flat();

  const long = el('div', p('Intro paragraph.'), ...sections(5, 120));
  const leads = G.fdGuideLeads(long);
  assert.equal(leads.length, 5);
  assert.deepEqual(leads.map((node) => G.fdGuideLeadLabel(node)),
    ['Section 1', 'Section 2', 'Section 3', 'Section 4', 'Section 5']);

  assert.deepEqual(G.fdGuideLeads(el('div', ...sections(3, 250))), [], 'three leads are not enough');
  assert.deepEqual(G.fdGuideLeads(el('div', ...sections(6, 40))), [],
    'a short week page with many leads stays plain');
  assert.deepEqual(G.fdGuideLeads(el('div', el('section', el('h2', 'Six-Week Compass')), ...sections(5, 120))), [],
    'an embedded component heading keeps the page out of lead mode');
  // The reader's chrome rides on every page and is not authored length: a week page with a
  // governance receipt, a practice panel, its listening and its papers' words, a crisis block and
  // a feedback link stays plain.
  const chrome = (n) => p(prose(n));
  const week = el('div', el('div.governance-notice', chrome(40)), el('div.topic-tpl', chrome(120)),
    ...sections(6, 60), el('section.fd-weekly', chrome(700)),
    el('blockquote', el('div.crisis-block-hook'), chrome(80)), el('div.pgfb', chrome(10)));
  assert.deepEqual(G.fdGuideLeads(week), [], 'about 420 authored words stay under the floor');
  const notice = el('div', el('div.governance-notice', el('h2', 'Notice')), ...sections(5, 120));
  assert.equal(G.fdGuideLeads(notice).length, 5, 'a heading inside chrome does not disqualify the page');
  const nested = el('div', el('blockquote', ...sections(5, 120)));
  assert.deepEqual(G.fdGuideLeads(nested), [], 'only direct children of the body can open a section');
  assert.deepEqual(G.fdGuideLeads(null), []);
});

test('a search landing belongs to a unique rendered excerpt or, before hydration, a unique authored label', () => {
  const intro = p('Grief vs depression is mentioned here first.');
  const anchor = p(b('Grief vs depression anchor'), ' — A distinct example. A later sentence.');
  const duplicate = p('A later sentence.');
  const hidden = p('A later sentence.');
  for (const node of [intro, anchor, duplicate, hidden]) node.closest = () => node === hidden ? hidden : null;
  const candidates = [intro, anchor, hidden];
  const find = (sentence, nodes = candidates) => G.fdGuideSearchTarget(nodes, 'grief vs depression', sentence);
  assert.equal(find('A later sentence.'), anchor);
  assert.equal(find(''), anchor);
  assert.equal(find('A sentence that changed.'), null);
  assert.equal(find('A later sentence.', [...candidates, duplicate]), null);
  assert.equal(G.fdGuideSearchTarget(candidates, 'grief vs dep', ''), null);
});

// A guide with no passage for every typed word looks again (2026-12-31). `inside` names what
// closest() would find: a closed disclosure, a reference list, or hidden markup.
const passages = (...texts) => texts.map((value) => {
  const [content, inside] = [].concat(value);
  const node = p(content);
  node.closest = (selector) => (inside && selector.includes(inside) ? node : null);
  return node;
});

test('a second look never opens a closed answer and never stops at a reference', () => {
  const nodes = passages('Haloperidol is on the page.', ['The answer is haloperidol.', 'details:not([open])'],
    ['Haloperidol, a journal title.', '.fd-guide-references'], ['Hidden haloperidol.', '[hidden]']);
  assert.deepEqual(G.fdGuideReadable(nodes).map((r) => r.node), [nodes[0]]);
});

test('another name for the same thing finds its passages, by whole words, under the name the page uses most', () => {
  const nodes = passages('QTc is checked at baseline.', 'Repeat the QTc after a dose change.', 'A long QT needs a call.', 'Swim timing is not relevant.');
  const readable = G.fdGuideReadable(nodes);
  const found = G.fdGuideOtherName(readable, ['long qt', 'qtc']);
  assert.equal(found.name, 'qtc');
  assert.deepEqual(found.nodes, nodes.slice(0, 2));
  assert.deepEqual(G.fdGuideOtherName(readable, ['haloperidol im']).nodes, []);
  assert.deepEqual(G.fdGuideOtherName(passages('Haloperidol comes up sometimes.').map((node) => ({ node, text: ' haloperidol comes up sometimes ' })), ['haloperidol im']).nodes, [],
    'a short word is not found inside a longer one');
  assert.deepEqual(G.fdGuideOtherName(readable, []).nodes, []);
});

test('the closest passage needs two of the words that matter and half of them, or one named thing', () => {
  const nodes = passages('Restlessness has many causes.', 'The patient cannot sit still and describes an urge to move.',
    'Aripiprazole can cause this.', 'Sit with the patient.');
  const at = (words, sentence = '') => G.fdGuideClosest(G.fdGuideReadable(nodes), { words, sentence });
  assert.equal(at([['sit'], ['still'], ['abilify', 'aripiprazole']]), nodes[1], 'two ordinary words beat the medicine alone');
  assert.equal(at([['legs'], ['moving'], ['abilify', 'aripiprazole']]), nodes[2], 'a medicine is enough on its own');
  assert.equal(at([['sit'], ['chair'], ['window']]), null, 'one ordinary word is only a mention');
  assert.equal(at([['sit'], ['still'], ['chair'], ['window'], ['door']]), null, 'two of five is not the question');
  assert.equal(at([]), null, 'a page found by its name opens at its top');
  assert.equal(G.fdGuideClosest(G.fdGuideReadable(nodes), null), null, 'the finder in a guide and a copied link carry no tap');
  const twins = passages('Clozapine and a missed dose.', 'After a missed dose of clozapine, ask how long.');
  const pick = (sentence) => G.fdGuideClosest(G.fdGuideReadable(twins), { words: [['missed'], ['clozapine', 'clozaril']], sentence });
  assert.equal(pick(''), twins[0], 'page order settles an even score');
  assert.equal(pick('After a missed dose of clozapine, ask how long.'), twins[1], 'unless the learner tapped the later sentence');
});

test('reading names keep the longest literal formulation and original spelling', () => {
  const search = readFileSync(new URL('../13_Faculty_Resources/_automation/site_build/frontdoor/fd_search.js',
    import.meta.url), 'utf8');
  const match = new Function(`${guide}\n${search}\nreturn function(agents, text) {
    var names = fdSearchPharmacyNames(agents);
    return fdReadingNameMatches(text, names, fdReadingNamePattern(names))
      .map(function(hit){ return [hit.id, text.slice(hit.start, hit.end)]; });
  };`)();
  const agents = [
    { id: 'alpha', generic: 'Alpha', brands: ['A+ (long)', 'Shared XR'] },
    { id: 'beta', generic: 'Beta', brands: ['Alpha XR', 'Shared', 'Shared XR'] },
  ];
  assert.deepEqual(match(agents, 'ALPHA\nXR, a+ (long), (aLpHa).'), [
    ['beta', 'ALPHA\nXR'], ['alpha', 'a+ (long)'], ['alpha', 'aLpHa'],
  ]);
  assert.deepEqual(match(agents, 'Shared XR, then Shared.'), [['beta', 'Shared']]);
  for (const text of ['preAlpha βAlpha Alphaβ 𐐀Alpha Alpha𐐀', 'Alpha_2 Alpha-XR X‑Alpha',
    'Alpha/Beta Alpha+Beta', 'alphas aX (long) Alpha XR-related']) {
    assert.deepEqual(match(agents, text), [], text);
  }
});

// Reading first (2026-12-25). Before the teaching, a narrow guide shows one row: "On this page" and
// the practice shortcut. Anything added to the margin joins the opened disclosure or fails here.
test('the narrow guide keeps the finder and Print inside the opened disclosure', () => {
  const css = readFileSync(new URL('../13_Faculty_Resources/_automation/site_build/frontdoor/frontdoor.css',
    import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = '.fd-reader--guide .fd-guide-contents:not([open])~:is(.fd-guide-find,.fd-guide-print){display:none}';
  assert.equal(css.split(rule).length - 1, 1, 'one rule closes them');
  const media = css.lastIndexOf('@media', css.indexOf(rule));
  assert.match(css.slice(media, media + 40), /^@media \(max-width:999px\)\{/, 'the desktop margin keeps both in view');
  assert.match(guide, /button\('Print guide','fd-guide-print /);
  const added = [...guide.matchAll(/margin\.(?:appendChild|insertBefore)\((\w+)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(added)].sort(), ['contents', 'form', 'print', 'results', 'shortcut'],
    'a new margin control must decide where it sits on a phone');
});
