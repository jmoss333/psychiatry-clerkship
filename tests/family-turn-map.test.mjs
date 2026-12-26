import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const json = path => JSON.parse(read(path));
const slug = 'family-turn-map.html';
const source = '08_Cases_and_Simulation/' + slug;

test('Family Turn Map is a separate two-edition tool with its own review record', () => {
  const page = json('13_Faculty_Resources/_automation/site_build/shipped_pages.json')
    .pages.find(item => item.slug === slug);
  assert.ok(page, 'the standalone map must be registered');
  assert.equal(page.source, source);
  assert.equal(page.kind, 'tool');
  assert.deepEqual(page.sites, ['ms3', 'res']);
  const receipt = json('13_Faculty_Resources/reviewed.json')[slug];
  // Registration only: whether faculty have signed it yet is not this test's business.
  assert.ok(receipt, 'the standalone map must have its own review record');
  assert.deepEqual(receipt.risk, { kind: 'clinical', level: 'moderate' });
});

test('three keyboard-native options are text-only and do not send or store responses', () => {
  const html = read(source);
  const choices = [...html.matchAll(/<button type="button" data-choice="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(choices, ['summary', 'detail', 'repair']);
  for (const [choice, speaker] of [['summary', 'Student'], ['detail', 'Eli'], ['repair', 'Maya']]) {
    assert.match(html, new RegExp(choice + ":\\{person:'" + speaker + "'"));
  }
  assert.match(html, /<noscript>/);
  assert.doesNotMatch(html, /<(?:audio|video|img|iframe|form)\b|\b(?:localStorage|sessionStorage|sendBeacon|XMLHttpRequest|WebSocket)\b|\bfetch\s*\(/i);
  assert.doesNotMatch(html, /\b(?:src|href)\s*=\s*["'](?:https?:|\/\/)/i);
});
