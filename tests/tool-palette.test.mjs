// One palette for the single-file tools (the Clear look, 2026-12-25). clinical-warm.css is linked
// after each tool's own <style>, so its "Tools" :root block decides the light values and its dark
// block the dark ones. The pins: a light value never leaks into dark mode, red means safety only
// (2026-10-03), and every tool is linked, including those that ship a dark block of their own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const BUILD = new URL('../13_Faculty_Resources/_automation/site_build/', import.meta.url);
const read = (name) => readFileSync(new URL(name, BUILD), 'utf8');
const warm = read('clinical-warm.css').replace(/\/\*[\s\S]*?\*\//g, '');
const common = read('common.py');

// Every rule for one exact selector, in source order, with where it starts.
const rules = (selector) => [...warm.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter((m) => m[1].trim() === selector)
  .map((m) => ({ at: m.index, body: m[2] }));
const declared = (body) => Object.fromEntries(
  [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)].map((m) => [m[1], m[2].trim()]));

const toolsLight = rules(':root').find((r) => /--primary:/.test(r.body));
const dark = rules('[data-theme="dark"]').find((r) => /--primary:/.test(r.body));
const PRIMARY = ['--primary', '--primary-dark', '--primary-d', '--primary-light', '--primary-l', '--primary-ink'];

test('the tools light block exists above the dark block and carries the whole --primary family', () => {
  assert.ok(toolsLight, 'clinical-warm.css carries the tools :root block');
  assert.ok(dark, 'clinical-warm.css carries the dark block');
  assert.ok(toolsLight.at < dark.at, 'the light block must sit above the dark one: same specificity, source order decides');
  for (const k of PRIMARY) assert.ok(declared(toolsLight.body)[k], `${k} is set`);
});

test('every color the tools light block sets has a dark value', () => {
  const light = declared(toolsLight.body);
  const darkValues = declared(dark.body);
  const colors = Object.keys(light).filter((k) => !k.startsWith('--font-'));
  assert.ok(colors.length >= 30, `expected the tool palette, found ${colors.length} names`);
  for (const k of colors) {
    assert.ok(darkValues[k], `${k} has a light value and no dark one, so dark mode would render it light`);
  }
});

test('the Case Journeys neutrals are set for both themes, at a weight that beats the tool', () => {
  const light = rules('html:root');
  const darkHalf = rules('html:root[data-theme="dark"]');
  assert.equal(light.length, 1);
  assert.equal(darkHalf.length, 1);
  const names = Object.keys(declared(light[0].body));
  assert.ok(names.length >= 10 && names.every((k) => k.startsWith('--opf-')));
  assert.deepEqual(Object.keys(declared(darkHalf[0].body)).sort(), names.sort());
});

test('red is never the action color, and the safety colors stay with the tools in light', () => {
  const OLD_REDS = /#(bc573a|a84830|d4896e|dd9277|e6a98f)\b/i;
  for (const block of [toolsLight, dark]) {
    for (const k of PRIMARY) assert.doesNotMatch(declared(block.body)[k], OLD_REDS, k);
  }
  for (const k of ['--danger', '--warning', '--info']) {
    assert.equal(declared(toolsLight.body)[k], undefined, `${k} keeps each tool's own light value`);
  }
  assert.equal(declared(dark.body)['--danger'], '#da7c6e', 'safety red keeps its dark value');
});

// 2026-10-03: the crisis block's left rule is the safety red in every tool, in both themes. Two
// places carry it: clinical-warm.css (every shipped page links it) and crisis_block.py's literal
// fallback, for a page opened without its stylesheet.
test('the crisis rule is the safety red everywhere it is defined', () => {
  const lightTokens = declared(rules(':root').find((r) => /--cw-accent:/.test(r.body)).body);
  const darkTokens = declared(dark.body);
  assert.match(lightTokens['--fd-danger'], /^#[0-9a-f]{6}$/i);
  assert.equal(lightTokens['--cw-accent'], lightTokens['--fd-danger'], 'light crisis rule = --fd-danger');
  assert.equal(darkTokens['--cw-accent'], darkTokens['--fd-danger'], 'dark crisis rule = dark --fd-danger');
  assert.match(read('crisis_block.py'),
    new RegExp(`border-left:4px solid var\\(--cw-accent,${lightTokens['--fd-danger']}\\)`, 'i'), 'no-stylesheet fallback');
});

test('the build links the shared stylesheet into every page and treats a page without it as broken', () => {
  assert.match(common, /if not _links_clinical_css\(t\) and "<\/head>" in t:/, 'no exemption for a self-themed tool');
  assert.match(common, /if not _links_clinical_css\(t\):\s*\n\s*missing\.append/, 'the asset check has no exemption either');
});
