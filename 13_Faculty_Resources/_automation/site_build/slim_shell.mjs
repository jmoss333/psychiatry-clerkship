#!/usr/bin/env node
/*
 * slim_shell.mjs: leave the comments out of the copy learners download.
 *
 *   node slim_shell.mjs _build/ms3 [_build/res ...]
 *
 * The shell is one page with its scripts inline, and its source is heavily commented on purpose.
 * Every visitor was downloading those comments: measured 2026-12-25, they were about a quarter of
 * what a phone fetches before the first screen works. The source keeps every word. Only
 * index.html, frontdoor.css and clinical-warm.css in _build/ are rewritten.
 *
 * DELIBERATELY NOT A MINIFIER. It renames nothing, joins no lines and changes no expression, so a
 * stack trace still names the real function and the checks that read the built page still find
 * what they look for. It removes:
 *   - JavaScript comments that begin a line, and the blank lines they leave;
 *   - every CSS comment, and the blank lines they leave.
 * It keeps:
 *   - a JavaScript comment that follows code on its line. The saving is small, and leaving them
 *     alone means a slash in the middle of an expression never has to be told apart from one;
 *   - the section markers other tools slice the built page by (KEEP below), and `/*!` notices.
 *
 * Both builds call it through common.slim_shell() as their last change to the shell, so the QA gate,
 * the panel snapshots and the browser tests all read what ships.
 *
 * Safety: anything it cannot read with certainty (an unterminated string, comment or template)
 * throws and stops the build, and each script must still compile afterwards.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';

// Section markers such as `/* ---- practice panel ---- */` and `/* QA-ALLOW-DOSE-START: name */`:
// tests/_panel_render.mjs and check-static-site.mjs slice the built page by them.
const KEEP = /^\/\*(?:!| ?-{2,}| ?[A-Z][A-Z0-9_-]*-(?:START|END)\b)/;

const REGEX_AFTER = new Set('(,=:[!&|?{};+-*%~^<>'.split(''));
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'in', 'of', 'delete', 'void',
  'throw', 'new', 'else', 'do', 'await', 'yield', 'instanceof']);
const WORD = /[\p{L}\p{N}_$]/u;

function fail(what, text, at) {
  const line = text.slice(0, at).split('\n').length;
  throw new Error(`${what} at line ${line}: ${JSON.stringify(text.slice(at, at + 60))}`);
}

function endOfString(text, at) {
  const quote = text[at];
  let i = at + 1;
  while (i < text.length && text[i] !== quote) {
    if (text[i] === '\n') fail('unterminated string', text, at);
    i += text[i] === '\\' ? 2 : 1;
  }
  if (i >= text.length) fail('unterminated string', text, at);
  return i + 1;
}

function endOfRegex(text, at) {
  let i = at + 1;
  let inClass = false;
  while (i < text.length && (inClass || text[i] !== '/')) {
    if (text[i] === '\n') fail('unterminated regular expression', text, at);
    if (text[i] === '[') inClass = true;
    else if (text[i] === ']') inClass = false;
    i += text[i] === '\\' ? 2 : 1;
  }
  if (i >= text.length) fail('unterminated regular expression', text, at);
  return i + 1;
}

/** From inside a template literal: the index after its closing backtick, or after a `${`. */
function endOfTemplateChunk(text, from, openedAt) {
  let i = from;
  while (i < text.length) {
    if (text[i] === '\\') i += 2;
    else if (text[i] === '`') return { at: i + 1, open: false };
    else if (text.startsWith('${', i)) return { at: i + 2, open: true };
    else i += 1;
  }
  return fail('unterminated template literal', text, openedAt);
}

/** JavaScript without the comments that begin a line. */
export function slimJs(text) {
  const out = [];
  const templates = [];   // open `${ }` expressions: brace depth inside each
  let pending = '';       // whitespace since the last newline, while nothing else has followed it
  let lineStart = true;
  let last = '';          // last code character, to tell a regular expression from a division
  let word = '';          // the word ending at `last`, when it is one
  let i = 0;

  const code = (end, tail, tailWord = '') => {
    if (lineStart) out.push(pending);
    pending = '';
    lineStart = false;
    out.push(text.slice(i, end));
    i = end;
    last = tail;
    word = tailWord;
  };

  while (i < text.length) {
    const c = text[i];
    if (c === '\n') {
      if (!lineStart) out.push('\n');
      lineStart = true;
      pending = '';
      i += 1;
    } else if (lineStart && (c === ' ' || c === '\t' || c === '\r')) {
      pending += c;
      i += 1;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      out.push(c);
      i += 1;
    } else if (text.startsWith('//', i)) {
      const nl = text.indexOf('\n', i);
      const end = nl === -1 ? text.length : nl;
      if (lineStart) i = end;
      else code(end, last, word);
    } else if (text.startsWith('/*', i)) {
      const close = text.indexOf('*/', i + 2);
      if (close === -1) fail('unterminated comment', text, i);
      // Code after the comment on the same line keeps its place at the start of that line.
      if (lineStart && !KEEP.test(text.slice(i, close + 2))) i = close + 2;
      else code(close + 2, last, word);
    } else if (c === '"' || c === "'") {
      code(endOfString(text, i), '"');
    } else if (c === '`' || (c === '}' && templates.length && templates[templates.length - 1] === 0)) {
      if (c === '}') templates.pop();
      const chunk = endOfTemplateChunk(text, i + 1, i);
      if (chunk.open) templates.push(0);
      code(chunk.at, chunk.open ? '{' : '"');
    } else if (c === '/' && (last === '' || REGEX_AFTER.has(last) || REGEX_AFTER_WORD.has(word))) {
      code(endOfRegex(text, i), '"');
    } else if (WORD.test(c)) {
      let end = i + 1;
      while (end < text.length && WORD.test(text[end])) end += 1;
      code(end, text[end - 1], text.slice(i, end));
    } else {
      if (templates.length && c === '{') templates[templates.length - 1] += 1;
      if (templates.length && c === '}') templates[templates.length - 1] -= 1;
      code(i + 1, c);
    }
  }
  if (templates.length) fail('unterminated template expression', text, text.length);
  return out.join('');
}

/** CSS without comments. Strings are copied untouched. */
export function slimCss(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === '"' || text[i] === "'") {
      const end = endOfString(text, i);
      out.push(text.slice(i, end));
      i = end;
    } else if (text.startsWith('/*', i) && !text.startsWith('/*!', i)) {
      const close = text.indexOf('*/', i + 2);
      if (close === -1) fail('unterminated CSS comment', text, i);
      // A comment separates two tokens, so where nothing else would, leave a space.
      const before = out.length ? out[out.length - 1].slice(-1) : '';
      if (/[^\s{};,]/.test(before) && /[^\s{};,]/.test(text[close + 2] || '')) out.push(' ');
      i = close + 2;
    } else {
      out.push(text[i]);
      i += 1;
    }
  }
  return out.join('').split('\n').map((line) => line.trimEnd()).filter(Boolean).join('\n') + '\n';
}

/** The built shell with its plain inline scripts and styles slimmed. The markup is not touched. */
export function slimHtml(html) {
  return html.replace(/(<(script|style)>)([\s\S]*?)(<\/\2>)/g, (_, open, tag, body, close) => {
    if (tag === 'style') return `${open}\n${slimCss(body)}${close}`;
    const slim = slimJs(body);
    new vm.Script(slim, { filename: 'slimmed shell script' });   // throws if it no longer compiles
    return open + slim + close;
  });
}

const TARGETS = [['index.html', slimHtml], ['frontdoor.css', slimCss], ['clinical-warm.css', slimCss]];

export function slimSite(dir) {
  return TARGETS.map(([name, slim]) => {
    const file = path.join(dir, name);
    const before = readFileSync(file, 'utf8');
    const after = slim(before);
    if (after !== before) writeFileSync(file, after);
    return { name, before: Buffer.byteLength(before), after: Buffer.byteLength(after) };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dirs = process.argv.slice(2);
  if (!dirs.length) {
    console.error('usage: slim_shell.mjs <build dir> [...]');
    process.exit(2);
  }
  for (const dir of dirs) {
    const kb = (n) => `${Math.round(n / 1024)} KB`;
    console.log(`slim shell: ${dir}: ${slimSite(dir)
      .map((f) => `${f.name} ${kb(f.before)} to ${kb(f.after)}`).join(', ')}`);
  }
}
