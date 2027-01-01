#!/usr/bin/env node
/**
 * check-static-site.mjs — Sprint-0 static QA harness
 * Satisfies audit Issue 1 (static deploy integrity) + feature-spec Definition of Done.
 * No dependencies. Node 18+.
 *
 * Usage:
 *   node check-static-site.mjs <siteDir>
 *   node check-static-site.mjs _build/ms3       # after build_deploy.py
 *   node check-static-site.mjs _build/res       # after resident_section.py
 *   STRICT=1 node check-static-site.mjs <dir>   # metadata/review coverage gaps also fail
 *   UPDATE_BASELINE=1 node check-static-site.mjs <dir>   # rewrite qa-baseline.json from
 *                                                          this run's soft-finding counts
 *
 * CI: invoked by build_and_check.sh (both Netlify site build commands) after the build;
 * a non-zero exit fails the Netlify build, so HARD findings block the deploy.
 *
 * Exit codes: 0 = pass, 1 = hard failures (see HARD FAILURES section).
 *
 * HARD failures (always non-zero):
 *   - invalid JSON in any *.json
 *   - nav.json references a missing content/tool file
 *   - search-index references a missing file
 *   - a dose literal in any tools/*.html or *.pack.json   (e.g. "5 mg")
 *   - a non-cw_-prefixed localStorage key in any tools/*.html
 *   - a tool HTML with a malformed, conflicting, or multiple recognized metadata marker
 *   - a *.pack.json whose choiceBank tokenId is not defined in localPolicies
 *   - a content-convention source page not wired into the build's source map
 *     (<siteDir>.source-map.json, emitted by build_deploy.py / resident_section.py)
 *   - a shipped file that is a Git-LFS pointer stub instead of real bytes
 *   - a duplicate (or missing) item id in question_bank.json
 *   - a relative/root-local <script src> whose shipped target is absent
 *   - rotation-curator.html loads a remote script/image or exposes a browser network
 *     transport path
 *   - the vendored QR signature appears outside the curator and approved learner shell,
 *     or appears more than once in either approved page
 *   - a live shell (index.html) literal tool map (PRACTICE_LABEL_NEUTRAL/
 *     PRACTICE_PAGE_TOOLS) referencing a tool file the build doesn't ship
 *   - a `?page=`/`?tool=` reference in shipped content/*.md that doesn't resolve
 *   - a soft-finding class (see qa-baseline.json) whose count exceeds its baseline
 *   - reviewed.json (the raw internal review ledger) shipped to the learner output
 *     — only governance.json (the sanitized public projection) may ship
 *   - for a build that claims surface governance (governance.json present, or any
 *     nav item carries a `.governance` triplet): governance.json absent/invalid, an
 *     invalid `site` value, a nav or search-index item missing/disagreeing with its
 *     governance.json record, a direct tool without exactly one injected
 *     SURFACE-GOVERNANCE status block, or a "reviewed" tool whose block still
 *     carries pending-review copy — see §10
 * SOFT findings (warn; fail only under STRICT=1):
 *   - a tool HTML missing both recognized metadata markers ([CLERKSHIP-META v1] / [RC-META])
 *   - near-duplicate question stems in question_bank.json (≥85% token overlap)
 *   - nav markdown files missing from topic_meta.json
 *   - orphan tools/content not referenced by nav
 *   - LOCAL_POLICY tokens still unfilled (value:null)  [reported, never fails]
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { evaluateInstrumentRights } from './instrument-rights-gate.mjs';
import { checkBuiltSearch } from './frontdoor-search-gate.mjs';

const SITE = process.argv[2];
if (!SITE) { console.error('usage: node check-static-site.mjs <siteDir>'); process.exit(1); }
const STRICT = process.env.STRICT === '1';
const hard = [], soft = [], info = [];
const legacyMetadataPaths = [];
const H = (m) => hard.push(m);
const S = (m) => soft.push(m);
const I = (m) => info.push(m);

const p = (...a) => join(SITE, ...a);
const readJSON = (f) => JSON.parse(readFileSync(f, 'utf8'));
const listHtml = (dir) => existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith('.html')) : [];
const DOSE = /\b\d+(?:\.\d+)?\s?(?:mg|mcg|mL|mg\/kg)\b/i;
const CDN_HOST = /\b(?:cdnjs\.cloudflare\.com|unpkg\.com|jsdelivr\.net)\b/i;
const DOSE_WAIVER_PREFIX = 'QA-ALLOW-DOSE';
const QR_VENDOR_SIGNATURE = 'var qrcode = function()';
const QR_VENDOR_ALLOWED_HTML = new Set(['index.html', 'tools/rotation-curator.html']);

function tagAttributes(tag) {
  const values = [];
  for (const attribute of tag.matchAll(/([^\s"'<>\/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g)) {
    values.push({ name: attribute[1].toLowerCase(), value: attribute[2] ?? attribute[3] ?? attribute[4] ?? '' });
  }
  return values;
}

/* Return the zero-based line numbers that are allowed to bypass dose scanning.
 * Waivers are deliberately fail-closed: an annotation is accepted only when its
 * exact sentinel pair encloses one expected line in one approved file. Any stray,
 * duplicated, nested, malformed, or relocated sentinel is a hard failure and
 * waives nothing. The canonical-topic-meta context additionally parses the exact
 * FD_TOPIC_META JSON assignment so a future editor default can never hide here. */
function doseWaiverLines(filename, lines) {
  const waived = new Set();
  const contexts = [
    {
      name: 'canonical-topic-meta',
      filename: 'rotation-curator.html',
      validate(line) {
        const match = line.match(/^\s*var FD_TOPIC_META=(\{.*\});\s*$/);
        if (!match) return false;
        try {
          const value = JSON.parse(match[1]);
          return value !== null && typeof value === 'object' && !Array.isArray(value);
        } catch {
          return false;
        }
      },
    },
    // The 'validated-instrument-line' context (bfcrs.html) was retired 2026-08-27: the BFCRS
    // reproduction it waived was removed in #400, so the context waived nothing — but a
    // re-added dose line wrapped in its sentinels would still have validated. Its sentinels
    // now hard-fail as unrecognized annotations, which is the intended behavior.
  ];
  const knownSentinels = new Set();

  for (const context of contexts) {
    const startText = `/* ${DOSE_WAIVER_PREFIX}-START: ${context.name} */`;
    const endText = `/* ${DOSE_WAIVER_PREFIX}-END: ${context.name} */`;
    knownSentinels.add(startText);
    knownSentinels.add(endText);
    const starts = [], ends = [];
    lines.forEach((line, index) => {
      if (line.trim() === startText) starts.push(index);
      if (line.trim() === endText) ends.push(index);
    });
    if (!starts.length && !ends.length) continue;
    const valid = filename === context.filename
      && starts.length === 1
      && ends.length === 1
      && ends[0] === starts[0] + 2
      && context.validate(lines[starts[0] + 1]);
    if (valid) waived.add(starts[0] + 1);
    else H(`invalid dose-waiver sentinel in ${filename}: ${context.name} must bound one approved line`);
  }

  lines.forEach((line) => {
    if (!line.includes(DOSE_WAIVER_PREFIX)) return;
    if (!knownSentinels.has(line.trim())) {
      H(`invalid dose-waiver sentinel in ${filename}: unrecognized or legacy annotation`);
    }
  });
  return waived;
}

/* classify(msg): map a soft-finding message to a stable class for the ratchet (section 9).
 * Regexes are ordered most-specific first and matched against the literal S() message
 * text — keep this in sync with the file's S() call sites (grep `S(\``). A soft message
 * that matches nothing here still counts, just under "other", which has its own baseline
 * key rather than silently going unratcheted. */
function classify(msg) {
  if (/^computed localStorage key\(s\) in /.test(msg)) return 'computed-key';
  if (/^dose literal in /.test(msg)) return 'dose-soft';
  if (/^near-duplicate question stems: /.test(msg)) return 'near-dup';
  if (/^blueprint gap: /.test(msg)) return 'blueprint-gap';
  if (/^pretest pool /.test(msg)) return 'pretest-gap';
  if (/^metadata missing \(topic_meta\): /.test(msg)) return 'metadata';
  if (/^tool missing recognized metadata marker: /.test(msg)) return 'metadata';
  if (/^legacy metadata warning: /.test(msg)) return 'legacy-metadata';
  if (/^Git-LFS pointer stub shipped /.test(msg)) return 'lfs-stub-soft';
  return 'other';
}

if (!existsSync(SITE)) { console.error(`Site dir not found: ${SITE}`); process.exit(1); }

/* ---------- 1. JSON validity ---------- */
const jsonFiles = [], allFiles = [];
(function walk(d) {
  for (const f of readdirSync(d)) {
    const fp = join(d, f);
    const st = statSync(fp);
    if (st.isDirectory()) { if (!/node_modules|\.netlify|\.git/.test(fp)) walk(fp); }
    else { allFiles.push({ fp, size: st.size }); if (f.endsWith('.json')) jsonFiles.push(fp); }
  }
})(SITE);
for (const rawCatalogSource of ['rotation_edition_catalog.json', 'rotation_edition_catalog_governance.json']) {
  if (existsSync(p(rawCatalogSource))) H(`${rawCatalogSource} must not be published to the learner output`);
}

/* The QR implementation is intentionally restricted to two reviewed local consumers: the
 * faculty rotation curator and the learner shell's patient resource pack. A duplicate or a
 * copy anywhere else increases the unreviewed executable surface. Scan all shipped HTML
 * (not only tools/) so future nested pages cannot bypass the allowlist. Fixtures without the
 * QR engine remain valid: this is a placement and per-page uniqueness invariant, while
 * common.py's marker contracts verify real-build presence. */
for (const { fp } of allFiles) {
  if (!fp.endsWith('.html')) continue;
  const rel = relative(SITE, fp).split('\\').join('/');
  const html = readFileSync(fp, 'utf8');
  const copies = html.split(QR_VENDOR_SIGNATURE).length - 1;
  if (!copies) continue;
  if (!QR_VENDOR_ALLOWED_HTML.has(rel)) {
    H(`QR vendor signature outside approved pages: ${rel}`);
  } else if (copies !== 1) {
    H(`QR vendor signature must appear exactly once in ${rel} (found ${copies})`);
  }
}
const parsed = {};
for (const f of jsonFiles) {
  try { parsed[f] = readJSON(f); }
  catch (e) { H(`Invalid JSON: ${f.replace(SITE, '.')} — ${e.message}`); }
}

/* ---------- 2. nav.json target existence + collect nav sets ---------- */
let navMd = new Set(), navTools = new Set(), navItems = 0;
const navPath = p('nav.json');
if (existsSync(navPath) && parsed[navPath]) {
  for (const sec of parsed[navPath]) {
    for (const it of (sec.items || [])) {
      navItems++;
      if (it.k === 'md') { navMd.add(it.f); if (!existsSync(p('content', it.f))) H(`nav → missing content file: ${it.f}`); }
      else if (it.k === 'tool') { navTools.add(it.f); if (!existsSync(p('tools', it.f))) H(`nav → missing tool file: ${it.f}`); }
    }
  }
} else S('nav.json not found or unparsable (skipping nav checks)');

/* ---------- 3. search-index targets ---------- */
const siPath = p('search-index.json');
if (existsSync(siPath) && parsed[siPath]) {
  const docs = Array.isArray(parsed[siPath]) ? parsed[siPath] : (parsed[siPath].docs || []);
  for (const d of docs) {
    const f = d.f || d.file || d.path;
    if (!f) continue;
    const target = f.endsWith('.html') ? p('tools', f) : p('content', f);
    if (!existsSync(target) && !existsSync(p(f))) H(`search-index → missing target: ${f}`);
  }
}

/* ---------- 4. orphans, metadata coverage, review coverage ---------- */
const contentFiles = existsSync(p('content')) ? readdirSync(p('content')).filter(f => f.endsWith('.md')) : [];
const toolFiles = listHtml(p('tools'));
for (const f of contentFiles) if (navMd.size && !navMd.has(f)) H(`orphan content (not in nav): ${f} — add to nav in build_deploy.py or resident_section.py`);
for (const f of toolFiles) if (navTools.size && !navTools.has(f)) H(`orphan tool (not in nav): ${f} — add to nav in build_deploy.py or resident_section.py`);

const tmPath = p('topic_meta.json');
if (existsSync(tmPath) && parsed[tmPath]) {
  const meta = parsed[tmPath];
  for (const f of navMd) if (f && !(f in meta)) S(`metadata missing (topic_meta): ${f}`);
  const missingWorkflow = [...navMd]
    .filter(f => f && meta[f])
    .filter(f => {
      const m = meta[f] || {};
      const stages = Array.isArray(m.workflowStages) && m.workflowStages.length;
      const workflow = m.clinicalWorkflow && typeof m.clinicalWorkflow === 'object';
      return !stages || !workflow;
    })
    .sort();
  const withWorkflow = [...navMd].filter(f => {
    const m = meta[f] || {};
    return Array.isArray(m.workflowStages) && m.workflowStages.length && m.clinicalWorkflow && typeof m.clinicalWorkflow === 'object';
  }).length;
  if (navMd.size) {
    I(`workflow metadata coverage: ${withWorkflow}/${navMd.size} nav markdown pages` +
      (missingWorkflow.length ? ` (missing: ${missingWorkflow.join(', ')})` : ''));
  }
}
/* ---------- 4a2. curriculum crosswalk coverage gaps (SOFT) ----------
 * For each shelfBlueprint code, warn if no ATTESTED nav page is tagged with it, or no
 * ATTESTED question-bank item is in that category. Soft on purpose: the epa/shelf mapping
 * ships as a proposed teaching default (CROSSWALK_TAXONOMY.md); promote to hard once faculty
 * attests the crosswalk. Blueprint codes == question_bank categories, so the two join directly.
 *
 * "Attested" is read from governance.json (the public projection of reviewed.json — see
 * §10). reviewed.json itself never ships (§10 hard-fails if it does), so there is no raw
 * ledger left to read here; a build with no governance.json at all (predates the feature,
 * or governance genuinely absent) just leaves every page uncounted, same as the old
 * reviewed.json fallback did when that file was absent. */
{
  const SHELF_VOCAB = ['mood','psychosis','anxiety','substance','neurocog','pharm',
    'safety','personality','childdev','otherdx','ethics','relational'];
  const meta = (existsSync(tmPath) && parsed[tmPath]) ? parsed[tmPath] : null;
  const govPath4a2 = p('governance.json');
  const gov4a2 = (existsSync(govPath4a2) && parsed[govPath4a2]) ? parsed[govPath4a2] : null;
  const govItems4a2 = (gov4a2 && gov4a2.items && typeof gov4a2.items === 'object') ? gov4a2.items : {};
  const qbP = p('question_bank.json');
  const qb = (existsSync(qbP) && parsed[qbP]) ? (parsed[qbP].items || []) : null;
  const isAttestedPage = (slug) => !!(govItems4a2[slug] && govItems4a2[slug].status === 'reviewed');
  if (meta && navMd.size) {
    const pageCov = Object.create(null), itemCov = Object.create(null);
    for (const c of SHELF_VOCAB) { pageCov[c] = 0; itemCov[c] = 0; }
    for (const slug of navMd) {
      const m = meta[slug]; if (!m || !Array.isArray(m.shelfBlueprint)) continue;
      if (!isAttestedPage(slug)) continue;
      for (const c of m.shelfBlueprint) if (c in pageCov) pageCov[c]++;
    }
    if (qb) for (const it of qb) if (it && it.status === 'attested' && it.category in itemCov) itemCov[it.category]++;
    let tagged = 0; for (const slug of navMd) { const m = meta[slug]; if (m && Array.isArray(m.shelfBlueprint) && m.shelfBlueprint.length) tagged++; }
    I(`crosswalk coverage: ${tagged} nav pages carry shelfBlueprint tags across ${SHELF_VOCAB.length} blueprint codes`);
    for (const c of SHELF_VOCAB) {
      if (pageCov[c] === 0) S(`blueprint gap: no attested page tagged shelfBlueprint "${c}"`);
      if (qb && itemCov[c] === 0) S(`blueprint gap: no attested question-bank item in category "${c}"`);
    }
  }
}

/* ---------- 4a3. diagnostic pretest pool (SOFT) ----------
 * Build emits pretest_pool.json (1 attested, scoreable item per blueprint category).
 * Warn if it doesn't cover all 12 codes or an item isn't scoreable. Soft: the SPA
 * degrades gracefully (a missing category is just not probed). */
{
  const ppP = p('pretest_pool.json');
  if (existsSync(ppP) && parsed[ppP]) {
    const items = parsed[ppP].items || [];
    const SHELF_VOCAB = ['mood','psychosis','anxiety','substance','neurocog','pharm',
      'safety','personality','childdev','otherdx','ethics','relational'];
    const seen = new Set(items.map(it => it && it.cat));
    const missing = SHELF_VOCAB.filter(c => !seen.has(c));
    if (missing.length) S(`pretest pool missing categories: ${missing.join(', ')}`);
    for (const it of items) {
      const nc = (it.options || []).filter(o => o && o.c === true).length;
      if (nc !== 1) S(`pretest pool item "${it && it.id}" (${it && it.cat}) not scoreable (${nc} correct options)`);
    }
  }
}

/* ---------- 4b. topic_meta.json tool/page targets must resolve to a shipped file ----------
 * Covers all three places the practice panel turns topic_meta into a link: `cta`,
 * `relatedTools`, and `clinicalWorkflow.actions`. relatedTools and actions were added when the
 * shell's literal tool maps were deleted (see 7b) — the panel now derives its links from those
 * fields via FD_INDEX, so an unshipped slug there is exactly the dead end the old map scan
 * existed to catch. Note relatedTools is deliberately NOT validated against tool_registry.json,
 * which is partial by design; the question here is only "does the build ship this file". */
if (existsSync(tmPath) && parsed[tmPath]) {
  const resolves = (href) => {
    const routeMatch = href.match(/^\.?\/?\?(page|tool)=([^&#]+)(?:[&#].*)?$/);
    if (routeMatch) {
      const target = decodeURIComponent(routeMatch[2]);
      return existsSync(p(routeMatch[1] === 'tool' ? 'tools' : 'content', target));
    }
    return existsSync(p(href.replace(/^\.?\//, '')));
  };
  for (const [key, m] of Object.entries(parsed[tmPath])) {
    if (navMd.size && !navMd.has(key)) continue; // topic_meta.json is shared across sites; only validate pages this build actually ships
    if (!m || typeof m !== 'object') continue;
    const ctas = m.cta ? (Array.isArray(m.cta) ? m.cta : [m.cta]) : [];
    const actions = (m.clinicalWorkflow && Array.isArray(m.clinicalWorkflow.actions)) ? m.clinicalWorkflow.actions : [];
    for (const [field, entries] of [['cta', ctas], ['clinicalWorkflow.actions', actions]]) {
      for (const c of entries) {
        if (!c || !c.href) continue;
        if (!resolves(c.href)) H(`topic_meta ${field} for ${key} → missing target: ${c.href}`);
      }
    }
    for (const slug of (Array.isArray(m.relatedTools) ? m.relatedTools : [])) {
      if (typeof slug !== 'string' || !slug) continue;
      if (!existsSync(p('tools', slug))) H(`topic_meta relatedTools for ${key} → missing tool: ${slug}`);
    }
  }
}

/* ---------- 5a. shipped JS assets (toolAssets) must vendor locally, no CDN ---------- */
// toolAssets (e.g. sp-interview.voice.js) ship verbatim to tools/ but were never
// scanned — only tools/*.html was read. A CDN dependency inside a shipped script
// blanks the tool on offline/ward networks just as one in the HTML would.
const jsAssets = existsSync(p('tools'))
  ? readdirSync(p('tools')).filter(f => f.endsWith('.js'))
  : [];
for (const f of jsAssets) {
  const js = readFileSync(p('tools', f), 'utf8');
  if (CDN_HOST.test(js)) H(`external CDN dependency in tools/${f} — vendor the script locally so bedside/offline use does not blank the tool`);
}

/* ---------- 5. per-tool HTML checks (metadata, title, viewport, dose, storage) ---------- */
for (const f of toolFiles) {
  const html = readFileSync(p('tools', f), 'utf8');
  if (CDN_HOST.test(html)) H(`external CDN dependency in tools/${f} — vendor the script locally so bedside/offline use does not blank the tool`);
  for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
    const sourceAttribute = tagAttributes(match[0]).find((attribute) => attribute.name === 'src');
    const source = sourceAttribute ? sourceAttribute.value.trim() : '';
    if (!source) continue;
    if (/^(?:https?:)?\/\//i.test(source)) {
      if (f === 'rotation-curator.html') H(`remote script source in rotation-curator.html: ${source}`);
      continue;
    }
    if (/^(?:data|blob):/i.test(source)) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(source)) {
      H(`unsupported script source in ${f}: ${source}`);
      continue;
    }
    const clean = source.split(/[?#]/, 1)[0];
    const target = clean.startsWith('/')
      ? resolve(SITE, clean.slice(1))
      : resolve(dirname(p('tools', f)), clean);
    const targetRelative = relative(resolve(SITE), target);
    if (targetRelative.startsWith('..') || targetRelative === '') {
      H(`relative script source escapes the built site in ${f}: ${source}`);
    } else if (!existsSync(target)) {
      H(`missing relative script source in ${f}: ${source}`);
    }
  }
  if (f === 'rotation-curator.html') {
    for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
      const tag = match[0];
      const attributes = tagAttributes(tag);
      const rel = attributes.find((attribute) => attribute.name === 'rel');
      const href = attributes.find((attribute) => attribute.name === 'href');
      const rels = rel ? rel.value.trim().toLowerCase().split(/\s+/) : [];
      const source = href ? href.value.trim() : '';
      if (rels.includes('stylesheet') && /^(?:https?:)?\/\//i.test(source)) H(`remote stylesheet source in rotation-curator.html: ${source}`);
    }

    // Remote raster and SVG image elements could silently turn the QR/share screen into
    // a tracking beacon. Inline SVG is allowed; only network-addressed destinations fail.
    for (const match of html.matchAll(/<(?:img|image|source|use|feimage)\b[^>]*>/gi)) {
      for (const attribute of tagAttributes(match[0])) {
        if (!['src', 'srcset', 'href', 'xlink:href'].includes(attribute.name)) continue;
        const source = attribute.value.trim();
        if (/(?:^|[\s,])(?:https?:)?\/\//i.test(source)) H(`remote image source in rotation-curator.html: ${source}`);
      }
    }
    if (/(?:@import\s+(?:url\(\s*)?|url\(\s*)["']?\s*(?:https?:)?\/\//i.test(html)) H('remote CSS destination in rotation-curator.html');

    // The vetted curator/vendor sources contain none of these tokens, including comments,
    // so scan raw bytes. Regex comment stripping is unsafe here: comment-like delimiters in
    // string literals can otherwise erase a real request expression between them.
    const networkTransport = /(?:\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|importScripts|sendBeacon)\b|\bimport\s*\(|\bnew\s+Image\s*\(|\b[A-Za-z_$][\w$]*\s*\.\s*(?:src|srcset)\s*=|\bcreateElement\s*\(\s*["'](?:script|img|image|source|link)["']|\bsetAttribute\s*\(\s*["'](?:src|srcset|href|xlink:href)["'])/i;
    if (networkTransport.test(html)) H('network transport API in rotation-curator.html');
  }
  const preferredStarts = html.match(/<!--\s*\[CLERKSHIP-META v1\]/g) || [];
  const legacyStarts = html.match(/<!--\s*\[RC-META\]/g) || [];
  const preferredMarkers = html.match(/<!--\s*\[CLERKSHIP-META v1\]\s*[^]*?-->/g) || [];
  const legacyMarkers = html.match(/<!--\s*\[RC-META\]\s*[^]*?-->/g) || [];
  if (
    preferredStarts.length !== preferredMarkers.length
    || legacyStarts.length !== legacyMarkers.length
  ) {
    H(`malformed metadata marker: ${f}`);
  } else if (preferredMarkers.length === 0 && legacyMarkers.length === 0) {
    S(`tool missing recognized metadata marker: ${f}`);
  } else if (preferredMarkers.length > 0 && legacyMarkers.length > 0) {
    H(`conflicting metadata markers: ${f}`);
  } else if (preferredMarkers.length + legacyMarkers.length !== 1) {
    H(`multiple metadata markers: ${f}`);
  } else if (legacyMarkers.length === 1) {
    legacyMetadataPaths.push(`tools/${f}`);
  }
  if (!/<title>/i.test(html)) H(`tool missing <title>: ${f}`);
  if (!/name=["']viewport["']/i.test(html)) H(`tool missing viewport meta: ${f}`);
  // Dose-literal rule scope: HARD for the new education/trainer layer (rp-*, *-trainer)
  // that must never read like an order set; SOFT elsewhere. Only an exact, approved,
  // line-bounded sentinel may waive scanning; malformed annotations waive nothing.
  const doseHard = /^rp-/.test(f) || /-trainer\.html$/.test(f);
  const htmlLines = html.split('\n');
  const doseWaivers = doseWaiverLines(f, htmlLines);
  htmlLines.forEach((line, i) => {
    if (doseWaivers.has(i)) return;
    if (!DOSE.test(line)) return;
    const msg = `dose literal in ${f}:${i + 1} → "${line.trim().slice(0, 70)}"`;
    if (doseHard) H(msg); else S(msg + ' (validated instrument? use an approved line sentinel or route to LOCAL_POLICY)');
  });
  // DECISION: storage-namespaces  (decisions.json; bin/check_decision_drift.py)
  // Sanctioned localStorage namespaces: cw_* (shared hub) and rp_* (resident platform).
  const keys = [...html.matchAll(/localStorage\.(?:getItem|setItem|removeItem)\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
  for (const k of keys) if (!k.startsWith('cw_') && !k.startsWith('rp_')) H(`non-namespaced storage key in ${f}: "${k}" (use cw_* or rp_*)`);
  // WP-03 remainder: bare accent text (--primary #bc573a, ~4.2:1 light) fails AA for
  // normal-size text. The build polish pass repoints every bare usage to
  // var(--primary-dark,#a84830); a bare occurrence in shipped output means the rewrite
  // regressed or a new pattern slipped past it.
  if (/color:\s*var\(--primary\)/.test(html)) {
    H(`bare color:var(--primary) in tools/${f} — AA contrast: polish pass must rewrite to var(--primary-dark,#a84830)`);
  }
  // Computed keys bypass the literal-only namespace regex above; surface the
  // indirection so it gets a human look (SOFT: build_and_check.sh runs non-STRICT).
  const computedKeys = [...html.matchAll(/localStorage\.(?:getItem|setItem|removeItem)\(\s*(?!['"])/g)];
  if (computedKeys.length) S(`computed localStorage key(s) in ${f} (${computedKeys.length}) — namespace rule cannot verify indirection; prefer literal cw_*/rp_* keys`);
  // Dark-mode regression gate (audit WS4): a hard-coded light background in a page
  // that takes its dark tokens from clinical-warm.css renders light-on-light in dark
  // mode (WCAG 1.4.3 — measured 2.05-2.43:1). Pages shipping their own
  // [data-theme="dark"] block manage their own backgrounds and are exempt.
  if (html.includes('clinical-warm.css') && !html.includes('[data-theme="dark"]')) {
    for (const m of html.matchAll(/background(?:-color)?\s*:\s*(#[ef][0-9a-fA-F]{2}(?:[0-9a-fA-F]{3})?)\b/g)) {
      H(`light background literal ${m[1]} in ${f} — renders light-on-light in dark mode; use a token (var(--surface)/var(--*-light)) with a light fallback`);
    }
  }
}
if (legacyMetadataPaths.length) {
  S(`legacy metadata warning: ${legacyMetadataPaths.sort().join(', ')}`);
}

/* ---------- 5c. SPA shell (index.html) — CDN + storage-namespace scans ---------- */
// The shell is the single largest JS surface shipped (all quiz/SRS/pretest logic,
// 38 localStorage references) but was exempt from every per-page check: an
// un-namespaced key or a CDN script added to spa_index.html shipped ungated.
// Tool-specific checks (metadata markers, dose literals, viewport) stay tools-only.
const shellPath = p('index.html');
if (existsSync(shellPath)) {
  const shell = readFileSync(shellPath, 'utf8');
  if (CDN_HOST.test(shell)) H('external CDN dependency in index.html — vendor the script locally so bedside/offline use does not blank the shell');
  const shellKeys = [...shell.matchAll(/localStorage\.(?:getItem|setItem|removeItem)\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]);
  for (const k of shellKeys) if (!k.startsWith('cw_') && !k.startsWith('rp_')) H(`non-namespaced storage key in index.html: "${k}" (use cw_* or rp_*)`);
  const shellComputed = [...shell.matchAll(/localStorage\.(?:getItem|setItem|removeItem)\(\s*(?!['"])/g)];
  if (shellComputed.length) S(`computed localStorage key(s) in index.html (${shellComputed.length}) — namespace rule cannot verify indirection; prefer literal cw_*/rp_* keys`);
} else {
  H('index.html missing from built site');
}

/* ---------- 5b. <video> embeds must resolve to a shipped asset (no broken players) ---------- */
// content/*.md is rendered by the SPA at the site ROOT; tools/*.html is served at its own path.
const VIDEO_SRC = /<video\b[^>]*\bsrc=["']([^"']+)["'][^>]*>|<source\b[^>]*\bsrc=["']([^"']+)["']/gi;
const VIDEO_EXT = /\.(mp4|webm|mov|m4v|ogg|ogv)$/i;
// md is rendered by the SPA at the site ROOT (media/x → SITE/media/x); tools are served from
// tools/ (../media/x → SITE/media/x — join() normalizes the ..). Query/hash stripped first.
const resolveMedia = (isMd, src) => {
  const clean = src.replace(/[?#].*$/, '');
  return isMd ? p(clean.replace(/^\.?\//, '')) : p('tools', clean);
};
for (const [dir, files] of [['content', contentFiles], ['tools', toolFiles]]) {
  const isMd = dir === 'content';
  for (const f of files) {
    for (const m of readFileSync(p(dir, f), 'utf8').matchAll(VIDEO_SRC)) {
      const src = m[1] || m[2];
      if (!src || !VIDEO_EXT.test(src.replace(/[?#].*$/, ''))) continue;
      if (!existsSync(resolveMedia(isMd, src)))
        H(`broken <video> in ${dir}/${f} → missing asset: ${src}  (export it or let the media guard strip the embed)`);
    }
  }
}

/* ---------- 6. *.pack.json checks (dose literals + token integrity + localization) ---------- */
for (const f of jsonFiles.filter(x => x.endsWith('.pack.json'))) {
  const raw = readFileSync(f, 'utf8');
  const rel = f.replace(SITE, '.');
  raw.split('\n').forEach((line, i) => { if (DOSE.test(line)) H(`dose literal in ${rel}:${i + 1}`); });
  const pack = parsed[f]; if (!pack) continue;
  const tokIds = new Set((pack.localPolicies || []).map(t => t.id));
  const banks = pack.choiceBanks || {};
  for (const g of Object.keys(banks)) for (const c of banks[g]) if (c.tokenId && !tokIds.has(c.tokenId)) H(`${rel}: choice "${c.id}" references unknown tokenId "${c.tokenId}"`);
  const unfilled = (pack.localPolicies || []).filter(t => t.value === null).map(t => t.id);
  if (unfilled.length) I(`${rel}: ${unfilled.length} LOCAL_POLICY token(s) awaiting faculty fill → ${unfilled.join(', ')}`);
  if (pack.status && pack.status !== 'reviewed') I(`${rel}: status="${pack.status}" (ships watermarked until attested)`);
}

/* ---------- 6b. question_bank.json integrity (dup ids HARD, near-dup stems SOFT) ---------- */
// Item ids key attestation (cw_qbank_attest_v1) and SRS state — a collision silently
// merges two items' records. Near-duplicate stems flag the copy-drift pattern (an item
// duplicated from a _build copy or re-angled without retiring the original) for review.
const qbPath = p('question_bank.json');
if (existsSync(qbPath) && parsed[qbPath]) {
  const qItems = parsed[qbPath].items || [];
  const qSeen = new Map();
  // Learner links: link.href "?page=X.md" must resolve to a built content/ page, or the
  // student clicks into a 404. The bank stores the BUILT slug (e.g. t_anxiety.md), not the
  // source filename — build_deploy.py renames pages on copy, so a source-style name here is
  // a silent dead link. HARD (same class as a broken nav target). Guards regressions of the
  // 2026-07 fix that corrected ~44 items pointing at source filenames.
  const contentSet = new Set(contentFiles);
  qItems.forEach((it, i) => {
    if (!it.id) { H(`question_bank item[${i}] missing id`); return; }
    if (qSeen.has(it.id)) H(`duplicate question_bank id "${it.id}" (items ${qSeen.get(it.id)} and ${i})`);
    else qSeen.set(it.id, i);
    const href = it.link && it.link.href;
    if (href) {
      const m = /[?&]page=([^&#]+\.md)/.exec(href);
      if (m && !contentSet.has(m[1]))
        H(`question_bank "${it.id}" link.href points to missing content page "${m[1]}" (use the built slug, not the source filename)`);
    }
  });
  const stemToks = qItems.map(it =>
    new Set((it.stem || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 2)));
  for (let a = 0; a < qItems.length; a++) {
    for (let b = a + 1; b < qItems.length; b++) {
      const A = stemToks[a], B = stemToks[b];
      if (!A.size || !B.size) continue;
      let inter = 0; for (const w of A) if (B.has(w)) inter++;
      const jac = inter / (A.size + B.size - inter);
      if (jac >= 0.85) S(`near-duplicate question stems: ${qItems[a].id} vs ${qItems[b].id} (${Math.round(jac * 100)}% token overlap)`);
    }
  }
}

/* ---------- 6c. approved-only question-bank publication (HARD) ---------- */
// Check the completed learner artifacts against canonical eligibility. The Python
// boundary verifies the entire public bank, placement subset, shell allowlist,
// Daily Review restore inventory and accidental raw copies anywhere in the site.
// Small QA fixtures that publish no bank surface need no canonical bank fixture.
if (existsSync(qbPath) || existsSync(p('pretest_pool.json')) ||
    existsSync(p('tools', 'question-bank-practice.html'))) {
  const check = spawnSync('python3', [
    join(dirname(fileURLToPath(import.meta.url)), 'qbank_public.py'), SITE,
  ], { encoding: 'utf8', env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  if (check.error || check.status !== 0) {
    H(`question bank publication failed: ${check.error?.message || check.stderr || check.stdout || 'checker did not complete'}`);
  } else I(check.stdout.trim());
}

/* ---------- 7. orphaned source pages (HARD) ---------- */
// The build emits its wired source list to <siteDir>.source-map.json (a SIBLING of the
// publish dir — never shipped). Any source-tree markdown that follows the learner-content
// naming conventions but is absent from that map is a page the build silently drops —
// the "10 pages dropped at git cutover" failure class. Fails CLOSED: a missing map is
// itself a hard failure (old build_deploy.py, or checker run against a stale build).
const LIBROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const srcMapPath = SITE.replace(/[\/\\]+$/, '') + '.source-map.json';
if (!existsSync(srcMapPath)) {
  H(`source map not found: ${srcMapPath} — rebuild with current build_deploy.py (orphaned-source check cannot run)`);
} else {
  const wired = new Set(JSON.parse(readFileSync(srcMapPath, 'utf8')).sources || []);
  // Content conventions: teaching pages, pocket guides/cards, and week READMEs. Scoped to
  // the NN_Category/ tree; _-prefixed segments (_source/, _automation/, …) and archive/meta
  // dirs are working material, not site content.
  const CONTENT_PAGE = [/_inpatient(?:_teaching)?\.md$/, /_pocket_(?:guide|card)\.md$/];
  const isWeekReadme = (rel) => /^01_Six_Week_Curriculum\/Week_[^/]+\/README\.md$/.test(rel);
  const orphanSources = [];
  (function scan(d) {
    for (const f of readdirSync(d)) {
      const fp = join(d, f);
      const rel = relative(LIBROOT, fp).split('\\').join('/');
      const seg = basename(fp);
      if (seg.startsWith('_') || seg.startsWith('.')) continue;
      if (statSync(fp).isDirectory()) {
        const top = rel.split('/')[0];
        if (rel === top && !(/^\d{2}_/.test(top)) ) continue;          // only NN_Category/ roots
        if (top === '00_START_HERE' || top === '99_Archive') continue; // meta/archive, not content
        scan(fp);
      } else if (f.endsWith('.md') && (CONTENT_PAGE.some(rx => rx.test(f)) || isWeekReadme(rel))) {
        if (!wired.has(rel)) orphanSources.push(rel);
      }
    }
  })(LIBROOT);
  for (const o of orphanSources.sort())
    H(`orphaned source page (not wired into build): ${o} — register it in build_deploy.py or rename it out of the content convention`);
}

/* ---------- 7b. shell-reference integrity scan (HARD) ----------
 * A `?page=`/`?tool=` reference the build ships but doesn't back with a real file is a dead
 * end a student can click into. This section catches those in shipped content/*.md.
 *
 * It used to also scan the SPA shell's hand-maintained literal tool maps (PRACTICE_LABELS,
 * PRACTICE_PAGE_TOOLS, PRACTICE_LABEL_NEUTRAL) by isolating each `var NAME={...};` with a
 * quote-aware brace counter and regexing `'*.html'` literals out of it — fragile by
 * construction, and flagged as such. Those maps are gone: the practice panel now derives every
 * tool link and title from FD_INDEX (site_manifest + tool_registry via fd_data.js), so a link
 * to an unshipped tool is no longer expressible there. What replaced the scan is section 4b,
 * which resolves topic_meta's cta, relatedTools and clinicalWorkflow.actions targets against
 * the shipped tree — strictly wider coverage than the map scan had, and against the registry
 * the panel actually reads.
 *
 * Escape hatch: a specific reference that's a genuine, reviewed exception (not a bug) can
 * be listed here instead of fixed, with a comment explaining why. Empty today.
 */
const SHELL_REF_ALLOWLIST = new Set([
  // 'tool-name.html',   // example shape — reason it's allowlisted instead of fixed
]);
{
  // `?page=`/`?tool=` references in shipped content/*.md must resolve to a shipped content
  // slug / tool file. Target is read up to the next &, quote, close-paren, or whitespace, so
  // both markdown `(...)` links and raw `href="..."` attributes match. A trailing `#fragment`
  // (e.g. `?page=shelf.md#section`) is stripped after decoding — without it, a future in-page
  // anchor link would false-positive as a missing file. decodeURIComponent throws on a
  // malformed `%` escape; caught below and reported as a finding, not an uncaught crash.
  const contentSetC = new Set(contentFiles);
  const toolSetC = new Set(toolFiles);
  const ROUTE_REF = /\?(page|tool)=([^&"')\s]+)/g;
  for (const f of contentFiles) {
    const text = readFileSync(p('content', f), 'utf8');
    for (const m of text.matchAll(ROUTE_REF)) {
      const kind = m[1];
      let target;
      try { target = decodeURIComponent(m[2]); }
      catch (e) { H(`content/${f} → ?${kind}= reference has an undecodable target "${m[2]}" (${e.message})`); continue; }
      target = target.replace(/#.*$/, '');
      if (SHELL_REF_ALLOWLIST.has(target)) continue;
      const ok = kind === 'page' ? contentSetC.has(target) : toolSetC.has(target);
      if (!ok) H(`content/${f} → ?${kind}= references missing ${kind === 'page' ? 'content page' : 'tool'}: ${target}`);
    }
  }
}

/* ---------- 7c. service-worker integrity scan (tri-state) ----------
 * Tasks 5-7 (this branch) added a per-site sw.js (common.py emit_service_worker(),
 * embedding a PRECACHE manifest between /*__PRECACHE_START__*\/ ... /*__PRECACHE_END__*\/
 * markers) and a shell-injected registration call — `function registerClerkshipSW(){`,
 * expanded into index.html from sw_register.js via the /*__SW_REGISTER__*\/ marker. The
 * two halves are only useful together: a shell that calls registerClerkshipSW() with no
 * sw.js on disk registers nothing (silent no-op — .catch(function(){}) swallows the 404);
 * an sw.js shipped with nothing calling navigator.serviceWorker.register() is dead code
 * that never installs. This section HARD-fails a half-shipped pair, then — only once both
 * halves are confirmed present — validates the precache manifest and sw.js's own contents.
 *
 * Tri-state presence gate (same shape as 7b's all-or-nothing marker check, for the same
 * reason: the SP-interview contract suite's synthetic fixture sites
 * (_prototypes/sp-interview/tests/ci-build-contract.test.mjs, FIXTURE_INDEX_HTML) ship a
 * bare stub index.html with neither sw.js nor a registration call — a valid pre-SW/fixture
 * site, not a broken one):
 *   - neither sw.js NOR `registerClerkshipSW(` in index.html → I() skip, no HARD.
 *   - exactly one of the two present → HARD (partial wiring).
 *   - both present → validate below.
 *
 * This section produces HARD findings only (I() for the skip case) — no new S() class,
 * so it never touches the section-9 soft-finding ratchet or qa-baseline.json.
 */
{
  const swPath = p('sw.js');
  const swExists = existsSync(swPath);
  // Re-read index.html independently (mirrors 7b's own shellHtml read) rather than
  // reaching into section 5c's block-scoped `shell` const, keeping this section
  // standalone-runnable if 5c is ever reordered or removed.
  const shellHtmlForSw = existsSync(shellPath) ? readFileSync(shellPath, 'utf8') : null;
  const shellRegistersSw = shellHtmlForSw !== null && shellHtmlForSw.includes('registerClerkshipSW(');

  if (!swExists && !shellRegistersSw) {
    I('sw: not present — section skipped (fixture or pre-SW site)');
  } else if (swExists !== shellRegistersSw) {
    H('sw: partial wiring — sw.js and shell registration must ship together' +
      (swExists ? ' (sw.js shipped, but index.html never calls registerClerkshipSW())'
                : ' (index.html calls registerClerkshipSW(), but sw.js was not shipped)'));
  } else {
    const sw = readFileSync(swPath, 'utf8');

    // PRECACHE manifest: a JSON array embedded between build-time markers. Unparsable
    // means the template substitution in emit_service_worker() failed or the shipped
    // file was hand-edited into invalid JSON — either way, the browser can't consume it.
    const START = '/*__PRECACHE_START__*/', END = '/*__PRECACHE_END__*/';
    const startAt = sw.indexOf(START), endAt = sw.indexOf(END);
    let precache = null;
    if (startAt === -1 || endAt === -1 || endAt < startAt) {
      H(`sw: PRECACHE markers not found in sw.js (expected ${START}[...]${END})`);
    } else {
      try { precache = JSON.parse(sw.slice(startAt + START.length, endAt)); }
      catch (e) { H(`sw: PRECACHE array between markers is not valid JSON — ${e.message}`); }
    }

    if (Array.isArray(precache)) {
      // Mirrors common.py's own build-time exclusion contract (SW_EXCLUDE_PREFIXES /
      // SW_EXCLUDE_EXTS in emit_service_worker()) — the FIVE prefixes the build deliberately
      // never precaches (Range-request/streamed by the browser, or too large/inert to be
      // worth it — see that function's module docstring), not sw_template.js's runtime
      // isMedia() (which only special-cases three of the four at fetch time; anki/ decks
      // are excluded from PRECACHE at build time but not given special fetch handling,
      // since nothing in the shell ever issues a range-style request for them). Keep these
      // two constants in sync with SW_EXCLUDE_PREFIXES / SW_EXCLUDE_EXTS in common.py — a
      // manifest entry that slipped past that exclusion means the generator regressed, not
      // that a browser can safely precache it.
      const MEDIA_PREFIX = ['/audio/', '/audio_oe/', '/media/', '/anki/', '/podcast/'];
      const MEDIA_EXT = /\.(mp4|vtt|m4a|mp3|wav)$/i;
      let totalBytes = 0;
      for (const entry of precache) {
        if (typeof entry !== 'string' || !entry.startsWith('/')) {
          H(`sw: PRECACHE entry is not a root-relative path: ${JSON.stringify(entry)}`);
          continue;
        }
        if (MEDIA_PREFIX.some(prefix => entry.startsWith(prefix)) || MEDIA_EXT.test(entry)) {
          H(`sw: PRECACHE entry is media (must never be precached — Range semantics belong to the network): ${entry}`);
          continue;
        }
        // Netlify consumes these at the publish root and answers 404 for them; one 404 in
        // PRECACHE makes cache.addAll() reject and the worker never installs (2026-10-16
        // P0: /_headers). Keep in sync with SW_NETLIFY_RESERVED_ROOT_NAMES in common.py.
        if (['/_headers', '/_redirects', '/netlify.toml'].includes(entry) ||
            entry.split('/').some(seg => seg.startsWith('.'))) {
          H(`sw: PRECACHE entry is not servable on Netlify (control file or dot-path — install would fail): ${entry}`);
          continue;
        }
        // "/" is the precache key for the shell (_sw_precache_url() in common.py never
        // keys "/index.html" — a navigate request for "/" must hit this entry offline).
        const target = entry === '/' ? p('index.html') : p(entry.slice(1));
        if (!existsSync(target)) {
          H(`sw: PRECACHE entry does not exist on disk: ${entry}`);
          continue;
        }
        totalBytes += statSync(target).size;
      }
      // Same number as SW_PRECACHE_BUDGET_BYTES in common.py (test_common.py pins the two).
      const SW_PRECACHE_BUDGET_BYTES = 12 * 1024 * 1024;
      if (totalBytes > SW_PRECACHE_BUDGET_BYTES) {
        H(`sw: precache budget exceeded — ${totalBytes} bytes precached > ${SW_PRECACHE_BUDGET_BYTES} byte (12 MiB) budget`);
      }
    }

    // sw.js's own contents: no importScripts() (pulls in code this dependency-free audit
    // never sees) and no bare http(s):// URL outside the leading generated-by comment
    // block. sw.js lives at the site root, not under tools/, so neither the 5a toolAssets
    // CDN scan nor the 5c shell CDN scan ever reads it. This check is also stricter than
    // those two: 5a/5c only flag a narrow CDN_HOST allowlist (cdnjs/unpkg/jsdelivr), while
    // this bans any absolute http(s):// URL in sw.js, full stop — a service worker has no
    // legitimate reason to reference any external origin. The leading comment (sw_template.js's
    // own "/* Generated per-site by common.py ... */" header, which documents the __VERSION__/
    // __KILL__ token mechanism in prose) is exempted so the scan doesn't flag its own docs.
    if (/importScripts\s*\(/.test(sw)) {
      H('sw: importScripts() call in sw.js — the shipped service worker must be self-contained');
    }
    const leadingComment = sw.match(/^\s*\/\*[\s\S]*?\*\//);
    const swAfterLeadingComment = leadingComment ? sw.slice(leadingComment[0].length) : sw;
    if (/https?:\/\//.test(swAfterLeadingComment)) {
      H('sw: bare http(s):// URL in sw.js outside the leading comment block — vendor/precache the target locally so offline/ward use never silently fetches cross-origin');
    }
  }
}

/* ---------- 8. Git-LFS pointer stubs ---------- */
// A pointer stub means the deploy fetched the LFS *pointer* (~130 bytes of
// "version https://git-lfs…") instead of the real media bytes — the orientation-video
// bug. Any shipped file this small that opens with the LFS header is a broken asset.
// HARD on the real Netlify production deploy (LFS is fetched there — a stub is a
// genuine broken deploy, e.g. the MS3 site's stale-cache incident found 2026-07-06).
// SOFT under GitHub Actions (ci.yml checks out with `lfs: false` on purpose — bandwidth
// cost, see NETLIFY_LFS_RUNBOOK.md) and SOFT on Netlify deploy-preview builds (this repo's
// PR previews don't fetch real LFS bytes either — confirmed 2026-07-06 investigating
// PR #122). Hard-failing either would permanently red every future PR.
const lfsIsExpectedStub = process.env.GITHUB_ACTIONS === 'true' || process.env.CONTEXT === 'deploy-preview';
for (const { fp, size } of allFiles) {
  if (size > 512) continue;
  if (readFileSync(fp, 'latin1').startsWith('version https://git-lfs')) {
    const msg = `Git-LFS pointer stub shipped (not real bytes): ${fp.replace(SITE, '.')} — re-fetch LFS objects (deploy without cache) before building`;
    if (lfsIsExpectedStub) S(msg); else H(msg);
  }
}

/* ---------- 9. soft-finding ratchet ----------
 * SOFT findings warn but never fail build_and_check.sh (STRICT is off there — see the
 * usage header). Left alone, a soft class can grow silently forever. This gives soft
 * findings a one-way floor: qa-baseline.json records the max count ever accepted per
 * class per site (classify(), defined near the top of the file, buckets each soft
 * message). A run whose class count exceeds its baseline is promoted to a HARD failure
 * naming the class/count/baseline — the class grew and nobody looked at it. A run that
 * comes in under baseline gets an I() nudge to lower the baseline — the class shrank,
 * lock the improvement in so it can't silently regress back up.
 *
 * Keyed per-site (`{"ms3":{...},"res":{...}}`), not a single shared baseline: generating
 * it (2026-08-04) showed computed-key alone differs by 3 between builds — res ships 3 more
 * rp-*.html tools using the LS.flags/FLAGS_KEY indirection than ms3 does, a structural
 * difference, not drift. A shared ceiling would just mask ms3 regressions inside res's
 * slack. Site key = basename(SITE) when it's "ms3" or "res"; any other build dir (a local
 * experiment, a future third site, a renamed/copied checkout of one of the two) has no
 * committed history under that name, so it gets treated exactly like a missing baseline
 * file below — ratchet skipped with an I() note, never a spurious HARD failure.
 *
 * Missing qa-baseline.json, OR a baseline file with no entry for this run's site key =
 * skip the ratchet with an I() note, not a HARD failure. A run against an unrecognized or
 * not-yet-seeded site key must not manufacture "grew past baseline 0" failures for every
 * soft finding — that would both violate the standalone-runnable contract (a copied/
 * renamed build dir must still just report, not fabricate failures) and misrepresent what
 * happened (nothing grew; there's simply no history yet). UPDATE_BASELINE=1 rewrites the
 * current site's counts into the file (merging into, not clobbering, any other site's
 * key) — for deliberate adoption after a real, reviewed change to a soft-finding count,
 * not something to run reflexively on failure; it's also how a new site key gets seeded
 * the first time.
 *
 * RATCHET_EXEMPT_CLASSES: "lfs-stub-soft" is excluded from ratchet counting entirely.
 * Section 8 already deliberately downgrades LFS pointer stubs from HARD to SOFT only in
 * environments that never fetch real LFS bytes on purpose (GITHUB_ACTIONS==='true' —
 * ci.yml checks out with lfs:false for bandwidth — and Netlify deploy previews). That
 * SOFT count is a function of how many media files the site ships in those environments
 * (105 today), not a quality signal to ratchet: it would swing with every media file
 * added regardless of whether anything is broken, and — critically — CI's first run of
 * any PR that ships more media than the committed baseline would hard-fail on a
 * downgrade that section 8 intentionally made non-blocking, defeating that contract (see
 * PR #122). The real "is this actually a broken deploy" check already has its own direct
 * HARD path in section 8 (`lfsIsExpectedStub` false — real Netlify production). Seeding
 * the baseline with the current stub count instead of exempting the class was considered
 * and rejected: it would mute the signal in the one place it's environment-driven noise
 * and still break the moment a media file is added.
 */
const RATCHET_EXEMPT_CLASSES = new Set(['lfs-stub-soft']);
{
  const baselinePath = join(dirname(fileURLToPath(import.meta.url)), 'qa-baseline.json');
  const siteBase = basename(resolve(SITE));
  const siteKey = (siteBase === 'ms3' || siteBase === 'res') ? siteBase : 'default';
  const counts = Object.create(null);
  for (const m of soft) {
    const c = classify(m);
    if (RATCHET_EXEMPT_CLASSES.has(c)) continue;
    counts[c] = (counts[c] || 0) + 1;
  }

  if (process.env.UPDATE_BASELINE === '1') {
    let all = {};
    if (existsSync(baselinePath)) { try { all = JSON.parse(readFileSync(baselinePath, 'utf8')); } catch { all = {}; } }
    all[siteKey] = counts;
    writeFileSync(baselinePath, JSON.stringify(all, null, 2) + '\n');
    I(`qa-baseline.json updated for "${siteKey}" → ${JSON.stringify(counts)}`);
  } else if (!existsSync(baselinePath)) {
    I('qa-baseline.json not found — soft-finding ratchet skipped (run UPDATE_BASELINE=1 to create it)');
  } else {
    let all = null;
    try { all = JSON.parse(readFileSync(baselinePath, 'utf8')); }
    catch (e) { I(`qa-baseline.json unparsable (${e.message}) — soft-finding ratchet skipped`); }
    if (all && !(siteKey in all)) {
      I(`soft-finding ratchet: no baseline entry for site "${siteKey}" — ratchet skipped (run UPDATE_BASELINE=1 against this build to seed one)`);
    } else if (all) {
      const baseline = all[siteKey];
      const classes = new Set([...Object.keys(counts), ...Object.keys(baseline)]
        .filter(c => !RATCHET_EXEMPT_CLASSES.has(c)));
      for (const c of [...classes].sort()) {
        const n = counts[c] || 0, max = baseline[c] || 0;
        if (n > max) H(`soft-finding ratchet: class "${c}" grew to ${n} (baseline ${max}) — review the new soft findings, then rerun with UPDATE_BASELINE=1 once accepted`);
        else if (n < max) I(`soft-finding ratchet: class "${c}" is ${n}, below baseline ${max} — consider UPDATE_BASELINE=1 to lock in the improvement`);
      }
    }
  }
}

/* ---------- 10. surface governance parity (HARD) ----------
 * Tasks 1-3 (risk-aware-publishing-warnings) replace the raw reviewed.json ledger
 * with a sanitized public projection: governance.json (site-scoped, emitted by
 * surface_governance.build_site_document()/write_site_document()), a compact
 * {status,riskKind,riskLevel} triplet copied onto every nav.json item
 * (annotate_navigation()) and every search-index.json doc
 * (common.build_search_index()), and a standardized
 * <!-- SURFACE-GOVERNANCE:START/END --> status block injected into every shipped
 * direct tool (apply_tool_status()). This section enforces that the four
 * artifacts agree, and that the raw ledger never ships.
 *
 * "reviewed.json must not ship" is checked UNCONDITIONALLY — no legitimate build,
 * governed or not, has a reason to publish the internal ledger. Everything else
 * here is gated on the build actually CLAIMING governance (governance.json
 * exists, or some nav item already carries a `.governance` key): a fixture site
 * written by an unrelated test (no governance.json, plain nav items) predates
 * this feature and must not be dragged into it — same tri-state-gate idiom as
 * §6c/§7b/§7c.
 */
{
  const rvPath = p('reviewed.json');
  if (existsSync(rvPath)) {
    H('reviewed.json must not be published to the learner output (only governance.json is public)');
  }

  const govPath = p('governance.json');
  const navHasGovernance = existsSync(navPath) && parsed[navPath]
    ? parsed[navPath].some((sec) => (sec.items || []).some((it) => it && it.governance))
    : false;
  const claimsGovernance = existsSync(govPath) || navHasGovernance;

  if (!claimsGovernance) {
    I('surface governance: no governance.json and no governed nav items — §10 skipped (fixture or pre-governance site)');
  } else if (!existsSync(govPath)) {
    H('governance.json missing from built site');
  } else if (parsed[govPath] === undefined) {
    // Unparsable JSON is already a HARD failure from §1 — avoid a duplicate,
    // less-specific finding for the same root cause.
  } else {
    const gov = parsed[govPath];
    const items = (gov && typeof gov === 'object' && gov.items && typeof gov.items === 'object')
      ? gov.items : null;
    if (!items) {
      H('governance.json invalid: missing "items" object');
    } else {
      if (gov.site !== 'ms3' && gov.site !== 'resident') {
        H(`governance.json has an invalid site value: ${JSON.stringify(gov.site)}`);
      }

      const triplet = (entry) => ({ status: entry.status, riskKind: entry.riskKind, riskLevel: entry.riskLevel });
      const sameTriplet = (a, b) => !!a && !!b
        && a.status === b.status && a.riskKind === b.riskKind && a.riskLevel === b.riskLevel;

      if (existsSync(navPath) && parsed[navPath]) {
        for (const sec of parsed[navPath]) {
          for (const it of (sec.items || [])) {
            if (!it) continue;
            if (!it.governance) { H(`nav governance missing: ${it.f}`); continue; }
            const entry = items[it.f];
            if (!entry) { H(`nav governance mismatch: ${it.f} (no governance.json record)`); continue; }
            if (!sameTriplet(it.governance, triplet(entry))) H(`nav governance mismatch: ${it.f}`);
          }
        }
      }

      if (existsSync(siPath) && parsed[siPath]) {
        const docs = Array.isArray(parsed[siPath]) ? parsed[siPath] : (parsed[siPath].docs || []);
        for (const d of docs) {
          const f = d.f || d.file || d.path;
          if (!f) continue;
          if (!d.governance) { H(`search governance missing: ${f}`); continue; }
          const entry = items[f];
          if (!entry) { H(`search governance mismatch: ${f} (no governance.json record)`); continue; }
          if (!sameTriplet(d.governance, triplet(entry))) H(`search governance mismatch: ${f}`);
        }
      }

      // Direct-tool marker parity: every "tool" kind item's built HTML must carry
      // exactly one injected block (never zero, never duplicated — apply_tool_status()
      // always strips a prior block before injecting), and a "reviewed" tool's block
      // must never still show the pending-review copy. Scoped to the block itself
      // (not the whole page) — a tool's OWN content is free to mention "Pending
      // faculty review" in an unrelated context (e.g. describing draft question-bank
      // items) without tripping this check.
      const MARKER_BLOCK = /<!-- SURFACE-GOVERNANCE:START -->[\s\S]*?<!-- SURFACE-GOVERNANCE:END -->/g;
      for (const slug of Object.keys(items).sort()) {
        const entry = items[slug];
        if (!entry || entry.kind !== 'tool') continue;
        const toolPath = p('tools', slug);
        if (!existsSync(toolPath)) { H(`governance tool missing from built output: ${slug}`); continue; }
        const html = readFileSync(toolPath, 'utf8');
        const blocks = html.match(MARKER_BLOCK) || [];
        if (blocks.length !== 1) {
          H(`direct status marker count: ${slug} (found ${blocks.length}, expected 1)`);
          continue;
        }
        if (entry.status === 'reviewed' && blocks[0].includes('Pending faculty review')) {
          H(`reviewed tool carries pending-review copy: ${slug}`);
        }
        // Converse: a pending tool's block must actually present as pending — a
        // receipt block inside a pending tool would render unreviewed content as
        // attested at the direct address.
        if (entry.status === 'pending'
          && !blocks[0].includes('surface-governance-pending')) {
          H(`pending tool's status block does not present as pending: ${slug}`);
        }
      }
    }
  }
}

/* ---------- 11. instrument rights — the publication contract (INV-IR1) ---------- */
/* A build may publish a page naming a listed instrument only in the state its recorded
 * disposition allows. Dispositions live in instrument_rights.json (root registry,
 * schema-paired, decisionRef-disciplined); gate logic in instrument-rights-gate.mjs.
 * Enforcement per the 2026-08-20 instrument-reproduction audit ("Recommended enforcement,
 * once scope is decided" — scope resolved 2026-08-23, Option A; ships HARD, not warn-only).
 * The signature scan runs for EVERY build, fixtures included (fixture pages carry no
 * signatures unless a test plants one to prove teeth); the governed-page pins reuse §10's
 * claims-governance tri-state gate so unrelated fixture sites are never dragged in. */
{
  let rights = null;
  try {
    rights = JSON.parse(readFileSync(join(LIBROOT, 'instrument_rights.json'), 'utf8'));
  } catch {
    H('instrument-rights: instrument_rights.json missing or unparsable at the repo root — the publication contract is a required build input');
  }
  if (rights) {
    let toolRegistry = null;
    try {
      toolRegistry = JSON.parse(readFileSync(join(LIBROOT, 'tool_registry.json'), 'utf8'));
    } catch { /* absence surfaces through the disclaimerType pins below */ }
    const pageList = [];
    const collect = (dir, relPrefix) => {
      if (!existsSync(dir)) return;
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.html')) continue;
        const fp = join(dir, name);
        if (!statSync(fp).isFile()) continue;
        pageList.push({
          file: name,
          rel: relPrefix ? `${relPrefix}/${name}` : name,
          text: readFileSync(fp, 'utf8'),
        });
      }
    };
    collect(SITE, '');
    collect(p('tools'), 'tools');
    collect(p('content'), 'content');
    const navDoc = (existsSync(navPath) && parsed[navPath]) ? parsed[navPath] : null;
    const navHasGov = Array.isArray(navDoc)
      ? navDoc.some((sec) => (sec.items || []).some((it) => it && it.governance))
      : false;
    const claimsGovernance = existsSync(p('governance.json')) || navHasGov;
    const result = evaluateInstrumentRights({
      rights, pages: pageList, nav: navDoc, toolRegistry, claimsGovernance,
    });
    result.hard.forEach(H);
    result.info.forEach(I);
  }
}

/* ---------- 12. usage analytics build integration (HARD) ----------
 * usage-analytics-collection Task 6, gating the gap its own review found
 * (task-6-report.md finding #1): tests/analytics-build.test.mjs asserts the
 * emitter tag, the CW_PAGE injection, and the allowlist match, but that file
 * runs via `node --test tests/*.test.mjs` in ci.yml and bin/verify.sh
 * BEFORE either site is built -- every assertion there hits its own
 * `t.skip('no _build/...')` guard on a clean runner and gates nothing. This
 * section re-asserts the same postconditions HARD, in the one place that
 * actually runs after the build for both sites: this QA gate, invoked by
 * build_and_check.sh right after build_deploy.py / resident_section.py.
 * tests/analytics-build.test.mjs stays as-is -- still useful for a quick
 * local check after a manual build -- it just must not be the only gate.
 *
 * Scoped to a real ms3/res build the same way §9's soft-finding ratchet is:
 * an unrecognized site dir (a fixture written by an unrelated test, a
 * mkdtemp scratch dir with no analytics build step) has never had analytics
 * built into it, so gating it here unconditionally would turn every
 * non-analytics fixture test in this repo into a false HARD failure. Site
 * key derived from `basename(resolve(SITE))` -- the same call §9 already
 * makes, which normalizes a trailing slash on the CLI argument for free
 * (`resolve()` strips it before `basename()` ever sees it).
 *
 * The CW_SITE mislabel check (task-6-report.md finding #2, resident_section.py's
 * own fail-closed postcondition) is generalized here to both sites and to
 * every shipped .html file, not just the tools/*.html + index.html glob the
 * Python relabel sweep hardcodes -- a future HTML surface outside that glob
 * would otherwise keep an inherited/mislabelled CW_SITE with this QA gate
 * none the wiser.
 *
 * Final whole-branch review finding #1: the emitter ships behind CLERKSHIP_
 * ANALYTICS (common.py's analytics_enabled_for()), default off. A build made
 * with the flag off is legitimate and must PASS this gate with nothing
 * asserted about the emitter's presence -- it ships neither analytics.js nor
 * any CW_SITE literal, by design. Detected from the build itself (this gate
 * has no reliable view of the env var the build ran with): a single walk
 * collects every CW_SITE literal in the site once, and that walk plus
 * analytics.js's presence sort the build into disabled (info note, emitter-
 * presence assertions skipped), enabled (every assertion below runs exactly
 * as before), or inconsistent (exactly one of the two present -- always a
 * hard failure, flag or no flag, because that state cannot be a clean build
 * in either direction).
 */
{
  const siteBase = basename(resolve(SITE));
  const analyticsSite = (siteBase === 'ms3' || siteBase === 'res') ? siteBase : null;
  if (!analyticsSite) {
    I('usage analytics: unrecognized site dir — §12 skipped (fixture or scratch build)');
  } else {
    const ANALYTICS_TAG = '<script src="/analytics.js" defer></script>';

    let allowlist = null;
    try {
      allowlist = JSON.parse(readFileSync(join(LIBROOT, 'metrics', 'allowlist.json'), 'utf8'));
    } catch (e) {
      H(`usage analytics: metrics/allowlist.json missing or unparsable — ${e.message}`);
    }
    const allowedKeys = new Set((allowlist && allowlist.keys && allowlist.keys[analyticsSite]) || []);

    // Walk every shipped .html file once, collecting every CW_SITE literal
    // found — glob-agnostic on purpose (a future HTML surface outside
    // tools/*.html + index.html must still be seen). This single walk answers
    // two questions: is the emitter present AT ALL in this build (below), and
    // for the enabled case, is any CW_SITE mislabelled (finding #2, further
    // down).
    const cwSiteHits = [];
    const scanForCwSite = (dir) => {
      if (!existsSync(dir)) return;
      for (const name of readdirSync(dir)) {
        const fp = join(dir, name);
        if (statSync(fp).isDirectory()) { scanForCwSite(fp); continue; }
        if (!name.endsWith('.html')) continue;
        const html = readFileSync(fp, 'utf8');
        for (const m of html.matchAll(/window\.CW_SITE='([^']+)'/g)) {
          cwSiteHits.push({ rel: relative(SITE, fp), value: m[1] });
        }
      }
    };
    scanForCwSite(SITE);
    const hasAnalyticsFile = existsSync(p('analytics.js'));
    const anyCwSite = cwSiteHits.length > 0;

    // CLERKSHIP_ANALYTICS defaults off (common.py's analytics_enabled_for()):
    // a legitimately-disabled build ships this site with NEITHER analytics.js
    // NOR any CW_SITE literal. Detect that state from the build itself (not
    // the env var, which this post-build gate may not even see) and skip the
    // emitter-presence assertions below cleanly rather than hard-failing a
    // build that correctly shipped nothing. A build with exactly ONE of the
    // two present is inconsistent regardless of the flag, and stays a hard
    // failure — that is a real defect, not a legitimate disabled state.
    if (hasAnalyticsFile && !anyCwSite) {
      H('usage analytics: analytics.js present at site root but no page references CW_SITE — inconsistent build');
    } else if (!hasAnalyticsFile && anyCwSite) {
      H(`usage analytics: page(s) reference CW_SITE but analytics.js is missing from the built site root: ${cwSiteHits.map((h) => h.rel).join(', ')}`);
    } else if (!hasAnalyticsFile && !anyCwSite) {
      I(`usage analytics: emitter disabled for this "${analyticsSite}" build (CLERKSHIP_ANALYTICS) — §12 emitter-presence assertions skipped`);
    } else {
      // Enabled: full teeth, unchanged from before the build flag existed.

      // The complete set of files apply_full_page_pass() (common.py) ever hands
      // a <head> to inject the emitter tag into: tools/*.html + index.html. The
      // SPA shell serves every content/*.md page via client-side routing and
      // carries no per-page CW_PAGE by design (see common.py's analytics_head()).
      const analyticsPages = listHtml(p('tools')).map((f) => join('tools', f));
      if (existsSync(p('index.html'))) analyticsPages.push('index.html');

      let pagesWithCwPage = 0;
      for (const rel of analyticsPages) {
        const fp = p(rel);
        if (!existsSync(fp)) continue;
        const html = readFileSync(fp, 'utf8');
        if (!html.includes(ANALYTICS_TAG)) {
          H(`usage analytics: emitter tag missing from a page that should carry it: ${rel}`);
        }
        const m = /window\.CW_PAGE='([^']+)'/.exec(html);
        if (m) {
          pagesWithCwPage += 1;
          const key = `page:${m[1]}`;
          if (allowlist && !allowedKeys.has(key)) {
            H(`usage analytics: injected CW_PAGE not on the "${analyticsSite}" allowlist: ${rel} -> ${key}`);
          }
        }
      }
      if (analyticsPages.length && pagesWithCwPage === 0) {
        H(`usage analytics: no built ${analyticsSite} page carries CW_PAGE`);
      }

      // Fail-closed CW_SITE check (finding #2), site-agnostic and glob-agnostic:
      // flag any CW_SITE literal (from the single walk above) that disagrees
      // with this build's own site key.
      const mislabelled = cwSiteHits
        .filter((h) => h.value !== analyticsSite)
        .map((h) => `${h.rel} (CW_SITE='${h.value}')`);
      if (mislabelled.length) {
        H(`usage analytics: CW_SITE mislabelled for a "${analyticsSite}" build: ${mislabelled.join(', ')}`);
      }
    }

    // DECISION: analytics-allowlist  (decisions.json; bin/check_decision_drift.py)
    // Every cwAnalytics.record() call in shipped HTML must pass EXACTLY ONE
    // string-literal argument on this build's allowlist. A computed argument,
    // an unlisted literal, or ANY additional argument is how free text -- and
    // therefore PHI -- would reach the counter store, which the design forbids
    // structurally rather than by policy. No tool calls record() yet (this plan
    // ships only the emitter and the registry), so this rule currently guards
    // future per-tool instrumentation rather than anything shipped today.
    //
    // A simple "first char after ( isn't a quote" regex is not enough here:
    // `\s*` in a class-negated lookahead can itself satisfy `[^'")]` by
    // backtracking to zero width, so a *padded* literal like
    // `record( 'page:x' )` false-positives as computed. And a regex anchored
    // on "starts with a quote" can't see a second argument trailing after the
    // closing quote (`record('page:x', foo)`), because nothing in that shape
    // requires the argument list to end where the string does. So instead we
    // find each call's matching closing paren by hand (paren/quote aware, so
    // a literal may itself contain "()" ) and require the *entire*, trimmed
    // argument-list text to be exactly one quoted string literal -- nothing
    // before it, nothing after it, no second argument.
    const STRING_LITERAL_ONLY = /^(['"])(?:\\.|(?!\1)[^\\])*\1$/;
    const findMatchingParen = (html, openIdx) => {
      let depth = 1;
      let inString = null;
      for (let i = openIdx; i < html.length; i++) {
        const ch = html[i];
        if (inString) {
          if (ch === '\\') { i += 1; continue; }
          if (ch === inString) inString = null;
          continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') { inString = ch; continue; }
        if (ch === '(') depth += 1;
        else if (ch === ')') { depth -= 1; if (depth === 0) return i; }
      }
      return -1;
    };

    const recordedKeys = [];
    const scanForAnalyticsRecords = (dir) => {
      if (!existsSync(dir)) return;
      for (const name of readdirSync(dir)) {
        const fp = join(dir, name);
        if (statSync(fp).isDirectory()) { scanForAnalyticsRecords(fp); continue; }
        if (!name.endsWith('.html')) continue;
        const html = readFileSync(fp, 'utf8');
        const rel = relative(SITE, fp);
        let invalidCalls = 0;
        const CALL_RE = /cwAnalytics\.record\(/g;
        let m;
        while ((m = CALL_RE.exec(html))) {
          const openIdx = m.index + m[0].length;
          const closeIdx = findMatchingParen(html, openIdx);
          if (closeIdx === -1) { invalidCalls += 1; break; } // unterminated call
          const argsText = html.slice(openIdx, closeIdx).trim();
          if (STRING_LITERAL_ONLY.test(argsText)) {
            recordedKeys.push({ rel, key: argsText.slice(1, -1) });
          } else {
            invalidCalls += 1;
          }
          CALL_RE.lastIndex = closeIdx + 1;
        }
        if (invalidCalls) {
          H(`usage analytics: invalid cwAnalytics.record() argument in ${rel} (${invalidCalls}) — record() takes exactly one string-literal argument, no computed value and no second argument`);
        }
      }
    };
    scanForAnalyticsRecords(SITE);
    for (const { rel, key } of recordedKeys) {
      if (allowlist && !allowedKeys.has(key)) {
        H(`usage analytics: unlisted analytics key in ${rel}: "${key}" (add it to analytics_events.json and regenerate)`);
      }
    }
  }
}

/* ---------- 13. no proprietary "ReConnect" naming in learner-facing output (HARD) ----------
 * Owner rule: external-facing material never names ReConnect. The Care tab shipped
 * "ReConnect collection" to learners (2026-10-16 review, P1). Every shipped text file is
 * scanned for the brand casing "ReConnect"; lowercase URL hosts/paths
 * (reconnect-tools.netlify.app/...) and the English verb "reconnect" are not matched.
 *
 * Allowlist = occurrences inside FACULTY-ATTESTED sources only, where rewording would
 * reopen the page's signature (attestation_hash.py) and so needs the owner's decision.
 * Each entry is an exact snippet; a snippet that no longer appears is itself HARD, so the
 * list cannot outlive the text it excuses. Never add an entry for an unattested source:
 * fix the wording instead.
 */
{
  const BRAND = /ReConnect/g;
  const ATTESTED_ALLOW = {
    'content/t_sud.md': [
      '### Related ReConnect directories',
      'Open the ReConnect Resource Finder',
    ],
    'content/exp_family.md': [
      '## Related ReConnect directory',
      'Open the ReConnect Resource Finder',
    ],
    'tools/pharmacy.html': [
      'the ReConnect handout it cites',
      "'ReConnect family handout: '",
    ],
  };
  const TEXT_EXT = /\.(html?|md|js|mjs|css|json|txt|xml|svg|webmanifest|vtt)$/i;
  const walkText = (dir) => {
    const out = [];
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      const st = statSync(abs);
      if (st.isDirectory()) out.push(...walkText(abs));
      else if (TEXT_EXT.test(name)) out.push(abs);
    }
    return out;
  };
  let scanned = 0;
  for (const abs of walkText(SITE)) {
    const rel = relative(SITE, abs).split('\\').join('/');
    let text = readFileSync(abs, 'utf8');
    scanned += 1;
    for (const snippet of ATTESTED_ALLOW[rel] || []) {
      if (!text.includes(snippet)) {
        H(`learner naming: stale allowlist entry for ${rel} (snippet no longer shipped — remove it): ${snippet}`);
      }
      text = text.split(snippet).join('');
    }
    const lines = text.split('\n');
    lines.forEach((ln, i) => {
      if (BRAND.test(ln)) {
        const at = ln.search(BRAND);
        H(`learner naming: "ReConnect" in learner-facing output ${rel}:${i + 1} — use neutral wording: ${ln.slice(Math.max(0, at - 50), at + 60).trim()}`);
      }
      BRAND.lastIndex = 0;
    });
  }
  for (const rel of Object.keys(ATTESTED_ALLOW)) {
    if (!existsSync(p(rel))) I(`learner naming: allowlisted ${rel} not shipped on this site`);
  }
  I(`learner naming: scanned ${scanned} shipped text file(s) for "ReConnect"`);
}

/* ---------- report ---------- */
for (const error of checkBuiltSearch(SITE, dirname(fileURLToPath(import.meta.url)))) H(error);
const line = '─'.repeat(64);
console.log(`\n${line}\nStatic QA — ${SITE}\n${line}`);
console.log(`nav items: ${navItems} · content md: ${contentFiles.length} · tools: ${toolFiles.length} · json files: ${jsonFiles.length}`);
if (info.length) { console.log(`\nℹ INFO (${info.length}):`); info.forEach(m => console.log('  · ' + m)); }
if (soft.length) { console.log(`\n△ SOFT ${STRICT ? '(fail: STRICT)' : '(warn)'} (${soft.length}):`); soft.forEach(m => console.log('  △ ' + m)); }
if (hard.length) { console.log(`\n✗ HARD FAILURES (${hard.length}):`); hard.forEach(m => console.log('  ✗ ' + m)); }
else console.log('\n✓ No hard failures.');

const failed = hard.length > 0 || (STRICT && soft.length > 0);
console.log(`\n${line}\n${failed ? '✗ FAIL' : '✓ PASS'} (hard:${hard.length} soft:${soft.length} info:${info.length})\n${line}\n`);
process.exit(failed ? 1 : 0);
