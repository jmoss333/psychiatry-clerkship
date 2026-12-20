#!/usr/bin/env node
// Builds the tutor's page set: the signed library text the Socratic tutor may teach from.
// DECISION: practice-tutor-attested-pages
//
//   node sp-proxy/scripts/tutor-pages.mjs --write    regenerate sp-proxy/practice/tutor-pages.json
//   node sp-proxy/scripts/tutor-pages.mjs --check    exit 1 if the committed file is out of date
//
// Input: sp-proxy/practice/tutor-pageset.json, the list of pages chosen for the tutor (gate G4:
// the owner attests this list). A chosen page goes in only when its faculty review is BOUND to
// the text as it stands now, by the same rule the faculty console and both site builds use
// (faculty-console/attestation-hash.mjs: contentHash, or the v2 clinicalHash). A page that was
// reviewed and then edited is left out, with its reason, until it is signed again (X2). The
// tutor is never handed a pending page, so the prompt's rule "never teach from a page whose
// status is not signed" is a second check, not the first.
//
// Output: each page cut into anchored chunks (Markdown headings and the library's
// "**Label** — text" paragraphs), plain text with HTML and link targets removed, so a citation
// [p:PAGE#ANCHOR] always names a real section of a signed page.
//
// --check is deliberately NOT in CI. Drift of a signed page is the normal state of a content
// PR, and a content PR must not fail because the tutor file is behind. Until the file is
// regenerated, the tutor keeps teaching the text that WAS signed, never unsigned text.
//
// Markdown sources only for now: a tool (HTML page) is skipped with its reason.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  clinicalManifestForSlug,
  clinicalSourceSha,
  cotwRegistryHashForSlug,
  digestFromManifest,
  manifestForSlug,
  sourceBlobSha,
  sourcesForSlug,
} from '../../faculty-console/attestation-hash.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');
export const SELECTION_PATH = path.join(REPO_ROOT, 'sp-proxy', 'practice', 'tutor-pageset.json');
export const OUTPUT_PATH = path.join(REPO_ROOT, 'sp-proxy', 'practice', 'tutor-pages.json');
const SHIPPED_PATH = path.join(REPO_ROOT, '13_Faculty_Resources', '_automation', 'site_build', 'shipped_pages.json');
const LEDGER_PATH = path.join(REPO_ROOT, '13_Faculty_Resources', 'reviewed.json');
const TOPIC_META_PATH = path.join(REPO_ROOT, 'topic_meta.json');

export const PAGE_SET_VERSION = 1;
export const MAX_CHUNK_CHARS = 2400;

// ---------------------------------------------------------------------------------------------
// Text

export function anchorFor(heading) {
  const slug = String(heading)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .trim()
    .replace(/[\s-]+/g, '-');
  return slug.slice(0, 60).replace(/-+$/, '') || 'section';
}

const ENTITIES = Object.freeze({ nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", rsquo: "'" });
const INLINE = new Set(['em', 'strong', 'b', 'i', 'u', 'span', 'a', 'abbr', 'code', 'sup', 'sub', 'small', 'mark', 'kbd', 'time']);
const BLOCK_END = new Set(['p', 'div', 'section', 'figure', 'figcaption', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'summary', 'details', 'tr']);
// A comment, a script/style/template element with its contents, or one tag. A "<" that does not
// start one of these ("CrCl <30") is text.
const MARKUP = /<!--[\s\S]*?-->|<(script|style|template)\b[\s\S]*?<\/\1\s*>|<(\/?)([A-Za-z][A-Za-z0-9-]*)(?:\s[^<>]*)?\/?>/gi;

// One scan over the text: markup is dropped in place (inline tags join their words, block ends
// break the line, anything else leaves a space), so a removal can never splice a new tag.
function stripMarkup(text) {
  let out = '';
  let at = 0;
  for (const m of text.matchAll(MARKUP)) {
    out += text.slice(at, m.index);
    const name = (m[3] ?? '').toLowerCase();
    if (name === 'br') out += '\n';
    else if (m[2] === '/' && BLOCK_END.has(name)) out += '\n';
    else if (!INLINE.has(name) || m[1]) out += ' ';
    at = m.index + m[0].length;
  }
  return out + text.slice(at);
}

// Strips markup to plain text. The result is never HTML: the tutor sends it to the model
// escaped (tutor.mjs escapeXml). Still, entities are decoded first and in ONE pass (so "&amp;lt;"
// stays the text "&lt;"), markup is cut in one scan, and a "<" still followed by a letter is
// spaced apart, so no tag survives. A comparator such as "CrCl <30" or ">4.0" is clinical text
// and is kept as it is.
export function plainText(markdown) {
  const decoded = String(markdown)
    .replace(/^---\n[\s\S]*?\n---\n/, '') // front matter
    .replace(/^ {0,3}> ?/gm, '') // blockquote markers
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ') // images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // links keep their words
    .replace(/&(nbsp|amp|lt|gt|quot|#39|rsquo);/g, (_, name) => ENTITIES[name]);
  return stripMarkup(decoded)
    .replace(/<(?=[A-Za-z!\/?])/g, '< ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const HEADING = /^(#{1,4})\s+(.+?)\s*#*\s*$/;
// The library's section styles: a paragraph that opens with a bold label and a dash
// ("**Initial workup** — ...") or with a bold label that ends in a full stop or colon
// ("**In one line.** ...").
const LABEL = /^\*\*([^*\n]{2,80}?)(?:[.:]\*\*|\*\*\s*[—–:-])/;

// Splits one page into sections, then splits a long section on paragraph boundaries.
export function chunkMarkdown(markdown, { title = '', maxChars = MAX_CHUNK_CHARS } = {}) {
  const sections = [];
  let current = { heading: 'Overview', lines: [] };
  for (const line of String(markdown).replace(/\r\n?/g, '\n').split('\n')) {
    const h = HEADING.exec(line);
    const l = h ? null : LABEL.exec(line);
    if (h && h[1].length === 1 && !sections.length && !current.lines.some((x) => x.trim())) {
      // the page title is not a section: text before the first section is the overview
      continue;
    }
    if (h || l) {
      sections.push(current);
      current = { heading: plainText(h ? h[2] : l[1]).replace(/[*_`]/g, ''), lines: h ? [] : [line] };
      continue;
    }
    current.lines.push(line);
  }
  sections.push(current);

  const used = new Map();
  const uniqueAnchor = (base) => {
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  };
  const chunks = [];
  for (const section of sections) {
    const text = plainText(section.lines.join('\n').replace(/[*_`]{1,2}([^*_`\n]+)[*_`]{1,2}/g, '$1'));
    if (!text) continue;
    const base = uniqueAnchor(anchorFor(section.heading));
    const parts = [];
    let part = '';
    for (const para of text.split(/\n\n+/)) {
      if (part && part.length + para.length + 2 > maxChars) {
        parts.push(part);
        part = '';
      }
      part = part ? `${part}\n\n${para}` : para;
      while (part.length > maxChars) {
        const cut = part.lastIndexOf(' ', maxChars);
        const at = cut > maxChars / 2 ? cut : maxChars;
        parts.push(part.slice(0, at).trim());
        part = part.slice(at).trim();
      }
    }
    if (part) parts.push(part);
    parts.forEach((p, i) => {
      chunks.push({ anchor: i === 0 ? base : `${base}-part-${i + 1}`, heading: section.heading, text: p });
    });
  }
  return chunks;
}

// ---------------------------------------------------------------------------------------------
// Binding: is this page's review bound to the text as it stands now?

export function bindingFor(slug, { shipped, ledger, topicMeta, readSource }) {
  const row = ledger[slug];
  if (!row || typeof row !== 'object') return { ok: false, reason: 'no faculty review on record' };
  if (row.status !== 'reviewed') return { ok: false, reason: 'faculty review is pending' };
  const paths = sourcesForSlug(shipped, slug);
  if (!paths.length) return { ok: false, reason: 'not shipped on either site' };
  if (!paths.every((p) => p.endsWith('.md'))) return { ok: false, reason: 'not a Markdown page (tools are not in the tutor yet)' };
  const content = {};
  const clinical = {};
  const texts = {};
  for (const source of paths) {
    const bytes = readSource(source);
    content[source] = sourceBlobSha(source, bytes);
    clinical[source] = clinicalSourceSha(source, bytes);
    texts[source] = Buffer.from(bytes).toString('utf8');
  }
  const record = Object.hasOwn(topicMeta, slug) ? topicMeta[slug] : undefined;
  const cotw = cotwRegistryHashForSlug(shipped, slug);
  const contentHash = digestFromManifest(manifestForSlug(slug, content, record, cotw));
  const clinicalHash = digestFromManifest(clinicalManifestForSlug(slug, clinical, record, cotw));
  if (row.contentHash === contentHash) return { ok: true, row, boundBy: 'contentHash', hash: contentHash, paths, texts };
  if (row.clinicalHash && row.clinicalHash === clinicalHash) {
    return { ok: true, row, boundBy: 'clinicalHash', hash: clinicalHash, paths, texts };
  }
  return { ok: false, reason: 'text changed since faculty review; awaiting re-attestation' };
}

const pageIdFor = (slug) => slug.replace(/\.md$/, '');

export function buildPageSet({ selection, shipped, ledger, topicMeta, readSource }) {
  const slugs = Array.isArray(selection?.slugs) ? selection.slugs : [];
  const pages = [];
  const excluded = [];
  const seen = new Set();
  for (const slug of slugs) {
    if (typeof slug !== 'string' || seen.has(slug)) continue;
    seen.add(slug);
    const binding = bindingFor(slug, { shipped, ledger, topicMeta, readSource });
    if (!binding.ok) {
      excluded.push({ slug, reason: binding.reason });
      continue;
    }
    const title = (shipped.pages ?? []).find((p) => p?.slug === slug)?.title ?? pageIdFor(slug);
    const chunks = binding.paths.flatMap((p) => chunkMarkdown(binding.texts[p], { title }));
    if (!chunks.length) {
      excluded.push({ slug, reason: 'no text after cleaning' });
      continue;
    }
    pages.push({
      id: pageIdFor(slug),
      slug,
      title,
      status: 'signed',
      signedBy: binding.row.by,
      signedOn: binding.row.at,
      version: binding.hash.slice(0, 12),
      chunks,
    });
  }
  return { version: PAGE_SET_VERSION, pages, excluded };
}

export function serialize(pageSet) {
  return `${JSON.stringify(pageSet, null, 1)}\n`;
}

export function buildFromRepo(root = REPO_ROOT) {
  const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
  return buildPageSet({
    selection: readJson(path.join(root, path.relative(REPO_ROOT, SELECTION_PATH))),
    shipped: readJson(path.join(root, path.relative(REPO_ROOT, SHIPPED_PATH))),
    ledger: readJson(path.join(root, path.relative(REPO_ROOT, LEDGER_PATH))),
    topicMeta: readJson(path.join(root, path.relative(REPO_ROOT, TOPIC_META_PATH))),
    readSource: (source) => fs.readFileSync(path.join(root, source)),
  });
}

function main(argv) {
  const mode = argv[2];
  if (mode !== '--write' && mode !== '--check') {
    process.stderr.write('usage: tutor-pages.mjs --write | --check\n');
    return 2;
  }
  const pageSet = buildFromRepo();
  const text = serialize(pageSet);
  const chunks = pageSet.pages.reduce((n, p) => n + p.chunks.length, 0);
  const summary = `${pageSet.pages.length} signed pages, ${chunks} chunks; ${pageSet.excluded.length} chosen pages left out`;
  if (mode === '--write') {
    fs.writeFileSync(OUTPUT_PATH, text);
    process.stdout.write(`wrote ${path.relative(REPO_ROOT, OUTPUT_PATH)}: ${summary}\n`);
    for (const e of pageSet.excluded) process.stdout.write(`  left out ${e.slug}: ${e.reason}\n`);
    return 0;
  }
  const committed = fs.existsSync(OUTPUT_PATH) ? fs.readFileSync(OUTPUT_PATH, 'utf8') : '';
  if (committed === text) {
    process.stdout.write(`tutor page set is current: ${summary}\n`);
    return 0;
  }
  process.stdout.write('tutor page set is out of date: run node sp-proxy/scripts/tutor-pages.mjs --write\n');
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv);
}
