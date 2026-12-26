// The library's one typeface (the Clear look, 2026-12-25): Hanken Grotesk, self-hosted, latin subset,
// variable weight 100-900, a roman and a true italic. The failures pinned here are the quiet ones: a
// face declared but not shipped (or shipped without its licence) falls back to the system font with no
// error, and a rule that names a font instead of the token is a page that stops following the look.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';

const BUILD = new URL('../13_Faculty_Resources/_automation/site_build/', import.meta.url);
const read = (name) => readFileSync(new URL(name, BUILD), 'utf8');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const warm = strip(read('clinical-warm.css'));
const frontdoor = strip(read('frontdoor/frontdoor.css'));
const deploy = read('build_deploy.py');
const ROMAN = 'hanken-grotesk-latin-wght-normal.woff2';
const ITALIC = 'hanken-grotesk-latin-wght-italic.woff2';
const LICENCE = 'hanken-grotesk-OFL.txt';

const faces = [...warm.matchAll(/@font-face\{([^}]*)\}/g)].map((m) => m[1]);
const named = (family) => faces.filter((f) => f.includes(`font-family:'${family}'`));

test('Hanken Grotesk is declared once per style in the shared stylesheet, self-hosted and swap', () => {
  const hanken = named('Hanken Grotesk');
  assert.equal(hanken.length, 2, 'one roman, one italic');
  for (const [style, file] of [['normal', ROMAN], ['italic', ITALIC]]) {
    const face = hanken.find((f) => f.includes(`font-style:${style}`));
    assert.ok(face, `${style} is declared`);
    assert.match(face, /font-weight:100 900/);
    assert.match(face, /font-display:swap/);
    assert.ok(face.includes(`src:url('fonts/${file}') format('woff2')`));
  }
  assert.doesNotMatch(frontdoor, /@font-face/, 'the shell declares no face of its own');
  for (const css of [warm, frontdoor]) {
    assert.doesNotMatch(css, /fonts\.(googleapis|gstatic)\.com/, 'never a third-party font host');
  }
});

test('every face in the shared stylesheet loads a file the build copies', () => {
  for (const face of faces) {
    const file = face.match(/url\('fonts\/([^']+)'\)/);
    assert.ok(file, `a face with no self-hosted file: ${face}`);
    assert.ok(deploy.includes(file[1]), `build_deploy.py copies ${file[1]}`);
  }
});

test('the family tokens lead with the face, and body, headings and tools read the tokens', () => {
  for (const token of ['--fd-font-face', '--fd-font-face-head']) {
    assert.match(warm, new RegExp(`${token}:'Hanken Grotesk',system-ui,`), token);
  }
  assert.match(warm, /--font-body:var\(--fd-font-face\);--font-head:var\(--fd-font-face-head\)/);
  assert.match(warm, /(^|\n)body\{font-family:var\(--fd-font-face\)\}/);
  assert.match(warm, /(^|\n)h1,h2,h3,h4\{font-family:var\(--fd-font-face-head\)\}/);
});

test('the shell names a font by token, except the wordmark and the printed care packet', () => {
  const literal = [...frontdoor.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, , body]) => /font(-family)?:[^;]*(serif|system-ui|Hanken|Inter\b|Georgia)/.test(body))
    .map(([, selector]) => selector.trim());
  assert.ok(literal.length > 0, 'the wordmark is still a literal, so an empty list means the scan broke');
  for (const selector of literal) {
    assert.match(selector, /\.fd-logo\b|\.fd-setup__logo\b|\.fd-packet/, `${selector} should use var(--fd-font-face)`);
  }
});

test('the fonts and their OFL licence are committed and the build copies all three', () => {
  for (const name of [ROMAN, ITALIC, LICENCE]) {
    const file = new URL(`fonts/${name}`, BUILD);
    assert.ok(existsSync(file), `${name} is committed`);
    assert.ok(statSync(file).size > 1000, `${name} is real content, not a stub`);
    assert.ok(deploy.includes(name), `build_deploy.py copies ${name}`);
  }
  assert.match(read(`fonts/${LICENCE}`), /SIL Open Font License, Version 1\.1/);
  for (const name of [ROMAN, ITALIC]) {
    assert.equal(readFileSync(new URL(`fonts/${name}`, BUILD)).subarray(0, 4).toString('latin1'), 'wOF2');
  }
});
