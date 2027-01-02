// Contract for the side-sheet renderer -- the safety kit list, a protocol view, an item preview,
// and the post-protocol nudge toast. Evaluates the real snippet body via new Function, following
// tests/fd-search.test.mjs, tests/fd-reader.test.mjs. Concatenated in the same dependency order
// inject_shared_snippets() uses on the built page: phase_policy.js -> fd_state.js -> fd_data.js
// (the join layer fdBuildIndex/fdEsc come from) -> fd_sheet.js.
//
// This is the 2am surface, so two of the assertions below are load-bearing beyond ordinary markup
// coverage:
//
//   1. "every real kit protocol renders >= 3 steps" runs against the SOURCE topic_meta.json, not
//      a fixture, so a safetySteps array emptied by an unrelated edit fails here rather than on
//      the ward. (Source, not built: the built copy may demote a drifted page's facultyReview to
//      pending -- see attestation_hash.project_topic_meta_faculty_review -- which changes only
//      governance state, never safetySteps.)
//   2. "no protocol step or doc line is a literal in fd_sheet.js" pins the single most important
//      rule of the module: protocol content is faculty-attested content owned by topic_meta.json,
//      and a hardcoded copy in the renderer would be unreviewed clinical text on the one surface
//      whose whole purpose is being correct under time pressure.
//
// The attested affordance is tested in BOTH directions for the same reason -- a pill asserting a
// review that did not happen is worse than no pill at all.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const BUILD = '../13_Faculty_Resources/_automation/site_build';
const read = (p) => readFileSync(new URL(`${BUILD}/${p}`, import.meta.url), 'utf8');
const sheetSrc = read('frontdoor/fd_sheet.js');
const shellSrc = read('spa_index.html');

// fdThemeMode is spliced in (the real function, via themeModeSource() below -- a hoisted
// declaration) because the settings variant normalises through it, and the safety-modifier test
// renders that variant to prove it stays unmarked.
// eslint-disable-next-line no-new-func
const make = new Function(`
  ${read('phase_policy.js')}
  ${read('frontdoor/fd_state.js')}
  ${read('frontdoor/fd_data.js')}
  ${read('frontdoor/fd_tree.js')}
  ${themeModeSource()}
  ${sheetSrc}
  return { fdSheet: fdSheet, fdNudge: fdNudge, fdBuildIndex: fdBuildIndex, fdEsc: fdEsc,
    fdSheetIsSafety: fdSheetIsSafety, fdTreeValid: fdTreeValid };
`);
const F = make();

const AUDIENCE_TOKEN_RE = /MS3|clerkship|student|shelf|resident|UNE|MMC|Sanford/i;

const readJson = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));
const REAL_CUR = readJson('../curriculum.json');
// The SOURCE topic_meta.json -- the faculty's own record, which this suite asserts against. The
// BUILT copy may demote a drifted page's facultyReview to `pending` (see
// attestation_hash.project_topic_meta_faculty_review), so a `reviewed` premise below is a fact
// about the source, not about what either site serves today.
const REAL_META = readJson('../topic_meta.json');
const REAL_TOOLS = readJson('../tool_registry.json');
const REAL_MAN = readJson(`${BUILD}/site_manifest.json`);
const REAL_MS3_CUR = {
  ...REAL_CUR,
  path: { id: 'ms3-six-week', weekCount: 6 },
  weeks: REAL_CUR.learningPaths.ms3.weeks,
};
const REAL_INDEX = F.fdBuildIndex(REAL_MS3_CUR, REAL_META, REAL_TOOLS, REAL_MAN);
const KIT_REFS = REAL_CUR.safetyKit.map((k) => k.ref);
// The reviewed branch, pinned with a CONTROLLED review state over real content. CLAUDE.md: "a
// test may not depend on live governance state". delirium.md keeps its real text and only its
// facultyReview is fixed here, so a content edit that honestly demotes the page's source block
// cannot turn the renderer's reviewed-branch tests red. tests/live-governance-state.test.mjs
// rehearses exactly that demotion against this file.
const ATTESTED_REF = 'delirium.md';
const ATTESTED_META = {
  ...REAL_META,
  [ATTESTED_REF]: {
    ...REAL_META[ATTESTED_REF],
    facultyReview: { lastReviewed: '2026-01-01', reviewer: 'Fixture reviewer', status: 'reviewed' },
  },
};
const ATTESTED_INDEX = F.fdBuildIndex(REAL_MS3_CUR, ATTESTED_META, REAL_TOOLS, REAL_MAN);

// Safety trees, pinned with CONTROLLED review state (live-governance-state.test.mjs re-runs this
// file with the faculty's queue drained and refilled). TREE_REFS are the kit pages carrying a
// safetyTree in the real source; the checklist tests use NO_TREE_META so they keep covering all
// five protocols whatever the faculty have signed.
const TREE_REFS = KIT_REFS.filter((ref) => REAL_META[ref] && REAL_META[ref].safetyTree);
const withReview = (status) => Object.fromEntries(Object.entries(REAL_META).map(([k, v]) => [k,
  TREE_REFS.includes(k) ? { ...v, facultyReview: { lastReviewed: '2026-01-01', reviewer: 'Fixture reviewer', status } } : v]));
const TREE_META = withReview('reviewed');
const TREE_INDEX = F.fdBuildIndex(REAL_MS3_CUR, TREE_META, REAL_TOOLS, REAL_MAN);
const TREE_PENDING_META = withReview('pending');
const TREE_PENDING_INDEX = F.fdBuildIndex(REAL_MS3_CUR, TREE_PENDING_META, REAL_TOOLS, REAL_MAN);
const NO_TREE_META = Object.fromEntries(Object.entries(REAL_META).map(([k, v]) => {
  if (!v || typeof v !== 'object' || !('safetyTree' in v)) return [k, v];
  const { safetyTree, ...rest } = v;
  return [k, rest];
}));
const NO_TREE_INDEX = F.fdBuildIndex(REAL_MS3_CUR, NO_TREE_META, REAL_TOOLS, REAL_MAN);
// One answer path to every action node, derived from the data, so every action variant
// (is-danger, see links, trail, nav) gets class-checked whatever ids the owner gives the nodes.
const actionPaths = (tree) => {
  const byId = Object.fromEntries(tree.nodes.map((n) => [n.id, n]));
  const out = [];
  const walk = (id, path) => {
    const n = byId[id];
    if (!n.options) { out.push(path); return; }
    n.options.forEach((o, i) => walk(o.next, path.concat(`${n.id}.${i}`)));
  };
  walk(tree.start, []);
  return out;
};

// A fixture whose every string is hostile, for the escaping pass, plus the degraded cases the real
// data cannot produce (a kit page with no safetySteps; a protocol that is not faculty-reviewed).
const FIX_CUR = {
  weeks: [{ n: 2, title: 'W2', theme: 'T', items: [{ ref: 'evil.md', kind: 'read' }] }],
  libraryColumns: [],
  safetyKit: [
    { ref: 'evil.md', sub: '<b>sub & more</b>' },
    { ref: 'bare.md', sub: 'no steps at all' },
  ],
};
const FIX_META = {
  'evil.md': {
    read: 3,
    tldr: '<script>alert(1)</script>',
    safetySteps: ['<img src=x onerror=1>', 'second "step"', 'third & step'],
    safetyDoc: '<img src=y onerror=2>',
    facultyReview: { status: 'draft' },
  },
  'bare.md': { read: 2, tldr: 'nothing here', facultyReview: { status: 'reviewed' } },
};
const FIX_MAN = { tools: [], md: [['a/b', 'evil.md', '<b>Evil</b>'], ['a/c', 'bare.md', 'Bare']] };
const FIX_INDEX = F.fdBuildIndex(FIX_CUR, FIX_META, { tools: [] }, FIX_MAN);
const SYNTHETIC_CRISIS_HTML = '<section data-test-crisis>Canonical crisis fixture</section>';
const SYNTHETIC_OWNER_FAILURE_COPY = 'Owner-approved failure-copy fixture';
const APPROVED_FAILURE_COPY_SHA256 = '9c8d049d94f9a3b4671efd143b7cc60eed0010c3a2fcf7f939c0649a87bf2e76';

function canonicalCrisisHtml() {
  const repo = fileURLToPath(new URL('../', import.meta.url));
  const helper = fileURLToPath(new URL(`${BUILD}/`, import.meta.url));
  const program = [
    'import sys',
    'sys.path.insert(0, sys.argv[1])',
    'import crisis_block',
    'print(crisis_block.render_html(crisis_block.load(sys.argv[2])))',
  ].join('\n');
  const result = spawnSync('python3', ['-c', program, helper, repo], {
    cwd: repo, encoding: 'utf8',
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return result.stdout.trim();
}

function liveStateSource() {
  const start = shellSrc.indexOf('function fdLiveState(state)');
  const end = shellSrc.indexOf('function fdCaptureRows()', start);
  assert.ok(start > -1 && end > start, 'live shell state boundary must remain extractable');
  return shellSrc.slice(start, end);
}

function failureCopyGlobalSource() {
  const assignments = shellSrc.match(
    /(?:^|[;\n])\s*(?:var\s+)?FD_PROTOCOL_FAILURE_COPY\s*=(?!=)/g,
  ) || [];
  assert.equal(assignments.length, 1,
    'failure-copy global must have exactly one production assignment');
  const start = shellSrc.indexOf('var FD_PROTOCOL_FAILURE_COPY=');
  const end = shellSrc.indexOf('\n', start);
  assert.ok(start > -1 && end > start, 'failure-copy global must remain executable');
  return shellSrc.slice(start, end + 1);
}

function crisisTemplateInitSource() {
  const start = shellSrc.indexOf('var fdCrisisTemplate=document.getElementById');
  const end = shellSrc.indexOf('var fdNudgeMount=', start);
  assert.ok(start > -1 && end > start, 'crisis-template initialization must remain executable');
  return shellSrc.slice(start, end);
}

// fdLiveState now resolves the stored theme through fd_shell.js's fdThemeMode -- the render half
// of the settings panel's Appearance section. The REAL function is spliced into the boundary
// rather than stubbed: a stub returning a constant would keep this green if live state ever
// stopped normalising, which is the exact defect (everyone shows System) the panel would hide.
function themeModeSource() {
  const m = read('frontdoor/fd_shell.js').match(/function fdThemeMode\(stored\)\{[\s\S]*?\n\}/);
  assert.ok(m, 'fdThemeMode must remain extractable from fd_shell.js');
  return m[0];
}

function minimalTemplateDocument(templateHtml) {
  const template = { innerHTML: templateHtml };
  return {
    getElementById(id) {
      return id === 'fdCrisisTemplate' ? template : null;
    },
  };
}

function liveShellBoundary(index, topicMeta, templateHtml) {
  const boundary = new Function('fdSheet', 'index', 'topicMeta', 'document', `
    ${failureCopyGlobalSource()}
    var FD_INDEX=index;
    // fdLiveState reads the build-injected role list for the settings panel's You section.
    // A realistic one rather than [] so nothing in the boundary is degenerate; this file's
    // subject is protocol failure copy, and no assertion here depends on its contents.
    var FD_ROLES=[{id:'student',name:'Core rotation'}];
    var facultyPreviewRequest=null, location={search:''};
    // No question list: Settings then has no "Today" choice, as on a page built without Today's five.
    var FD_CORE_QUESTIONS=null;
    // The browser globals fdLiveState reads, stubbed the same way location is. An empty window
    // is the shipped case rather than a degenerate one: analytics.js is injected only where
    // CLERKSHIP_ANALYTICS named the site, so on today's builds there is no cwAnalytics and the
    // settings panel's Usage section renders nothing. Omit these and the boundary throws on a
    // global that always exists in the page this source is extracted from.
    var window={}, navigator={};
    ${crisisTemplateInitSource()}
    function fdClone(value){var out={};for(var key in value){out[key]=value[key];}return out;}
    function progLoad(){return {};}
    function srsState(){return {stats:{streak:0}};}
    function safeLS(){return null;}
    function capRead(){return {v:1,items:[]};}
    function fdActivityDays(){return [false,false,false,false,false,false,false];}
    function fdProgressDoneMap(){return {};}
    function fdProgressWeek(state){return state.week;}
    function LS(){return '';}
    function fdFindWeek(index,n){for(var i=0;i<index.weeks.length;i++){if(index.weeks[i].n===n)return index.weeks[i];}return null;}
    function fdRotationWeek(){return null;}
    function fdRoleName(id){return id||'';}
    function fdItemsForWeek(){return [];}
    function fdTodayProgress(){return {pct:0};}
    ${themeModeSource()}
    ${liveStateSource()}
    return function(state){
      var live=fdLiveState(state);
      return {
        copy:FD_PROTOCOL_FAILURE_COPY,
        live:live,
        html:fdSheet(index,topicMeta,live)
      };
    };
  `)(F.fdSheet, index, topicMeta, minimalTemplateDocument(templateHtml));
  return boundary;
}

// ---- the kit list ---------------------------------------------------------------------------

test('the kit variant renders every kit row, in curriculum order, with its subtitle', () => {
  const html = F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'kit' });
  assert.match(html, /<span class="fd-sheet__title">Safety kit<\/span>/);
  assert.equal(html.split('class="fd-kitrow"').length - 1, KIT_REFS.length);
  let cursor = -1;
  for (const k of REAL_CUR.safetyKit) {
    const at = html.indexOf(`data-fd-safety="${k.ref}"`);
    assert.ok(at > cursor, `${k.ref} must appear, after the previous kit row`);
    cursor = at;
    assert.match(html, new RegExp(`<span class="fd-kitrow__sub">${F.fdEsc(k.sub)}</span>`));
  }
});

test('kit rows carry the established data-fd-safety payload, and are direct siblings', () => {
  const html = F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'kit' });
  // .fd-kitrow + .fd-kitrow supplies the 9px gap, so no wrapper may sit between two rows.
  assert.match(html, /<\/button><button type="button" class="fd-kitrow"/);
  assert.doesNotMatch(html, /class="fd-kitrow"[^>]*data-fd-open/);
});

test('the kit variant has no back affordance -- it is the root of the sheet', () => {
  const html = F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'kit', sheetFrom: 'kit' });
  assert.doesNotMatch(html, /fd-sheet__back/);
});

// ---- the protocol view ----------------------------------------------------------------------

test('every real kit protocol renders at least 3 steps from the source topic_meta.json', () => {
  for (const ref of KIT_REFS) {
    const html = F.fdSheet(NO_TREE_INDEX, NO_TREE_META, { sheet: ref });
    const n = html.split('class="fd-step"').length - 1;
    assert.ok(n >= 3, `${ref} rendered ${n} protocol steps; a safety protocol needs at least 3`);
    assert.equal(n, NO_TREE_META[ref].safetySteps.length, `${ref} must render every step it has`);
  }
});

test('protocol steps render in topic_meta order, verbatim', () => {
  for (const ref of KIT_REFS) {
    const html = F.fdSheet(NO_TREE_INDEX, NO_TREE_META, { sheet: ref });
    let cursor = -1;
    for (const step of NO_TREE_META[ref].safetySteps) {
      const at = html.indexOf(`<span class="fd-step__text">${F.fdEsc(step)}</span>`);
      assert.ok(at > cursor, `${ref}: "${step}" must appear, after the previous step`);
      cursor = at;
    }
  }
});

test('the Document callout carries topic_meta.safetyDoc', () => {
  for (const ref of KIT_REFS) {
    const html = F.fdSheet(NO_TREE_INDEX, NO_TREE_META, { sheet: ref });
    assert.match(
      html,
      new RegExp(`<div class="fd-doccallout"><b>Document:</b> ${F.fdEsc(NO_TREE_META[ref].safetyDoc).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</div>`),
    );
  }
});

test('the protocol title and the open-page button come from the page the ref names', () => {
  const html = F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'pg_suicide.md' });
  assert.match(html, /<span class="fd-sheet__title">Suicide Risk &amp; Safety Card<\/span>/);
  assert.match(html, /class="fd-btn fd-btn--ghost"[^>]*data-fd-open="pg_suicide\.md"/);
});

test('a sheet ref that names no kit protocol renders nothing rather than an empty protocol', () => {
  assert.equal(F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'welcome.md' }), '');
});

// ---- step checks: session-only, driven by stepsDone -------------------------------------------

test('step checks reflect state.stepsDone by index', () => {
  const ref = KIT_REFS[0];
  const off = F.fdSheet(NO_TREE_INDEX, NO_TREE_META, { sheet: ref });
  assert.doesNotMatch(off, /fd-check is-done/);
  const on = F.fdSheet(NO_TREE_INDEX, NO_TREE_META, { sheet: ref, stepsDone: { 0: true, 2: true } });
  assert.equal(on.split('fd-check is-done').length - 1, 2);
  assert.match(on, /data-fd-step="0" aria-pressed="true"><span class="fd-check is-done"/);
  assert.match(on, /data-fd-step="1" aria-pressed="false"><span class="fd-check"/);
});

// The ✓ glyph is emitted in BOTH states (frontdoor.css colours it transparent when unchecked), so
// a screen reader would announce an UNCHECKED step as "✓ <step>" -- on a safety checklist that
// inverts the item's meaning. The glyph must therefore be decorative and the state must live on
// the button that actually toggles.
test('the checkmark is hidden from assistive tech and the state is carried by aria-pressed', () => {
  const html = F.fdSheet(NO_TREE_INDEX, NO_TREE_META, { sheet: KIT_REFS[0], stepsDone: { 0: true } });
  assert.equal(html.split('aria-hidden="true">✓</span>').length - 1,
    NO_TREE_META[KIT_REFS[0]].safetySteps.length, 'every check glyph is decorative');
  assert.doesNotMatch(html, /class="fd-check[^"]*"(?! aria-hidden)/,
    'no check glyph may reach the a11y tree');
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /aria-pressed="false"/);
  const off = F.fdSheet(NO_TREE_INDEX, NO_TREE_META, { sheet: KIT_REFS[0] });
  assert.doesNotMatch(off, /aria-pressed="true"/, 'nothing checked means nothing announced pressed');
});

test('the check lives INSIDE .fd-step so the 20px ancestor-keyed size rule applies', () => {
  const html = F.fdSheet(NO_TREE_INDEX, NO_TREE_META, { sheet: KIT_REFS[0] });
  assert.match(html, /class="fd-step"[^>]*><span class="fd-check"/,
    '.fd-step .fd-check is the only size variant and it is keyed on the ancestor, not a modifier');
  assert.doesNotMatch(html, /fd-check--/, 'no invented size modifier');
});

test('step state is session-only: nothing in the module reads or writes storage', () => {
  assert.doesNotMatch(sheetSrc, /localStorage|sessionStorage|cw_|rp_/,
    'step checks reset per open -- they are never persisted');
});

// ---- the back affordance ---------------------------------------------------------------------

test('the ‹ kit back affordance appears only when the protocol was reached from the kit', () => {
  const withBack = F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'agitation.md', sheetFrom: 'kit' });
  assert.match(withBack, /<button type="button" class="fd-sheet__back" data-fd-safety aria-label="Back to safety kit"><span aria-hidden="true">‹<\/span> kit<\/button>/);
  const noBack = F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'agitation.md' });
  assert.doesNotMatch(noBack, /fd-sheet__back/,
    'a protocol opened straight from a kit card or a search hit has no kit to go back to');
});

// ---- the attested affordance: only when the review actually happened ---------------------------

test('the live shell boundary renders a valid reviewed protocol without failure copy', () => {
  const crisisHtml = canonicalCrisisHtml();
  const rendered = liveShellBoundary(ATTESTED_INDEX, ATTESTED_META, crisisHtml)({
    sheet: 'delirium.md', week: 1, done: {},
  });
  const html = rendered.html;
  // Fixture premise: this pins the renderer's reviewed branch, not what either site serves
  // today (the built topic_meta.json reads `pending` for a drifted page, and PR 1b's Front Door
  // follows it). Until 2026-09-30 the premise was read from the live source record, so a content
  // edit that honestly demoted delirium.md would have turned this renderer test red; the review
  // state is now fixed by ATTESTED_META above.
  assert.equal(ATTESTED_INDEX.byRef[ATTESTED_REF].attested, true, 'fixture premise');
  assert.equal(html.includes(rendered.copy), false,
    'valid reviewed data must not render the owner-approved failure copy');
  assert.doesNotMatch(html, /class="fd-sheet__failure"/);
  // "From:" names the page a learner would recognise, never the file; the ref rides on data-ref.
  const deliriumTitle = F.fdEsc(REAL_INDEX.byRef['delirium.md'].title).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(html, new RegExp(`<div class="fd-sheet__attribution" data-ref="delirium\\.md">✓ From: ${deliriumTitle} · faculty-attested</div>`));
  assert.doesNotMatch(html, /From: delirium\.md/, 'the slug is not learner-facing copy');
  assert.doesNotMatch(html, /fd-sheet__pending|Not yet faculty-reviewed/);
  assert.equal(html.split(crisisHtml).length - 1, 1,
    'the template-derived canonical crisis block appears once in a protocol sheet');
});

test('the live shell boundary renders a valid pending protocol without failure copy', () => {
  const crisisHtml = canonicalCrisisHtml();
  const rendered = liveShellBoundary(FIX_INDEX, FIX_META, crisisHtml)({
    sheet: 'evil.md', week: 1, done: {},
  });
  const html = rendered.html;
  assert.equal(html.includes(rendered.copy), false,
    'valid pending data must not render the owner-approved failure copy');
  assert.doesNotMatch(html, /class="fd-sheet__failure"/);
  assert.doesNotMatch(html, /faculty-attested/,
    'facultyReview.status is not "reviewed"; asserting review that did not happen is worse than no pill');
  assert.doesNotMatch(html, /fd-sheet__attribution/);
  assert.doesNotMatch(html, /✓ From:/);
  assert.match(html,
    /<p class="fd-sheet__pending" data-ref="evil\.md">Not yet faculty-reviewed · From: &lt;b&gt;Evil&lt;\/b&gt;<\/p>/,
    'absence of the attested treatment is not an observable pending-review state; the page title is named and escaped');
  assert.doesNotMatch(html, /From: <b>|From: evil\.md/);
  assert.equal(html.split(crisisHtml).length - 1, 1,
    'the template-derived canonical crisis block appears once in a protocol sheet');
});

test('missing or malformed protocol data fails closed with only the supplied owner copy', () => {
  const cases = [
    undefined,
    {},
    { safetySteps: [], safetyDoc: 'doc' },
    { safetySteps: ['one'], safetyDoc: 'doc' },
    { safetySteps: ['one', 'two'], safetyDoc: 'doc' },
    { safetySteps: ['one', 'two', 'three', 'four', 'five', 'six'], safetyDoc: 'doc' },
    { safetySteps: ['step'], safetyDoc: '' },
    { safetySteps: ['   '], safetyDoc: 'doc' },
    { safetySteps: 'not-an-array', safetyDoc: 'doc' },
  ];
  for (const meta of cases) {
    const topicMeta = meta === undefined ? undefined : { 'bare.md': meta };
    const html = F.fdSheet(FIX_INDEX, topicMeta, {
      sheet: 'bare.md',
      crisisHtml: SYNTHETIC_CRISIS_HTML,
      protocolFailureCopy: SYNTHETIC_OWNER_FAILURE_COPY,
    });
    assert.match(html, /class="fd-sheet__failure" role="alert"/);
    assert.ok(html.includes(SYNTHETIC_OWNER_FAILURE_COPY));
    assert.doesNotMatch(html, /class="fd-step"|fd-doccallout|faculty-attested|fd-sheet__pending/,
      'missing data must never look like a normal protocol state');
    assert.equal(html.split(SYNTHETIC_CRISIS_HTML).length - 1, 1,
      'crisis resources remain available even when protocol data fails');
  }
});

test('wrong-length reviewed and pending protocols both take only the fail-closed path', () => {
  assert.equal(FIX_INDEX.byRef['bare.md'].attested, true, 'reviewed fixture premise');
  assert.equal(FIX_INDEX.byRef['evil.md'].attested, false, 'pending fixture premise');
  for (const [ref, steps] of [
    ['bare.md', ['one']],
    ['bare.md', ['one', 'two']],
    ['bare.md', ['one', 'two', 'three', 'four', 'five', 'six']],
    ['evil.md', ['one', 'two']],
    ['evil.md', ['one', 'two', 'three', 'four', 'five', 'six']],
  ]) {
    const html = F.fdSheet(FIX_INDEX, {
      [ref]: { safetySteps: steps, safetyDoc: 'doc' },
    }, {
      sheet: ref,
      crisisHtml: SYNTHETIC_CRISIS_HTML,
      protocolFailureCopy: SYNTHETIC_OWNER_FAILURE_COPY,
    });
    assert.match(html, /class="fd-sheet__failure" role="alert"/, `${ref}: ${steps.length} steps`);
    assert.doesNotMatch(html, /fd-sheet__attribution|faculty-attested|fd-sheet__pending/,
      `${ref}: invalid cardinality must not inherit reviewed or pending treatment`);
  }
});

test('missing protocol data cannot render until the owner-controlled sentence is supplied', () => {
  assert.throws(
    () => F.fdSheet(FIX_INDEX, undefined, {
      sheet: 'bare.md', crisisHtml: SYNTHETIC_CRISIS_HTML,
    }),
    /owner-approved protocol failure copy/i,
  );
});

test('the live shell template boundary limits failure copy to malformed data and retains canonical crisis resources', () => {
  const crisisHtml = canonicalCrisisHtml();
  const rendered = liveShellBoundary(FIX_INDEX, undefined, crisisHtml)({
    sheet: 'bare.md', week: 1, done: {},
  });
  assert.equal(rendered.live.protocolFailureCopy, rendered.copy,
    'the browser global must flow through fdLiveState into the renderer');
  assert.equal(
    createHash('sha256').update(rendered.copy, 'utf8').digest('hex'),
    APPROVED_FAILURE_COPY_SHA256,
    'the sole production copy must be byte-exact to the owner-approved sentence',
  );
  const alert = rendered.html.match(
    /<p class="fd-sheet__failure" role="alert">([^<]*)<\/p>/,
  );
  assert.ok(alert, 'missing protocol must render the fail-closed alert');
  assert.equal(alert[1], rendered.copy, 'rendered alert must carry the exact approved sentence');
  assert.ok(rendered.html.includes(crisisHtml),
    'the actual template-derived crisis block must remain in the failure surface');
  for (const resource of readJson('../crisis_resources.json').resources) {
    assert.ok(rendered.html.includes(resource.contact),
      `failure surface omitted canonical crisis resource "${resource.id}"`);
  }
  assert.doesNotMatch(rendered.html,
    /class="fd-step"|fd-doccallout|faculty-attested|fd-sheet__pending|data-fd-open=/,
    'missing protocol must not retain any normal protocol treatment');
});

test('an UNattested item preview omits the .fd-attested pill entirely', () => {
  const html = F.fdSheet(FIX_INDEX, FIX_META, { sheet: 'item:evil.md' });
  assert.doesNotMatch(html, /fd-attested/);
  assert.doesNotMatch(html, /faculty-attested/);
});

test('an attested item preview shows the .fd-attested pill', () => {
  const html = F.fdSheet(ATTESTED_INDEX, ATTESTED_META, { sheet: `item:${ATTESTED_REF}` });
  assert.match(html, /<span class="fd-attested">✓ faculty-attested<\/span>/);
});

// ---- the item preview -------------------------------------------------------------------------

test('the item preview renders chip, lead, primary open button and the close note — no file name', () => {
  const html = F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'item:pg_suicide.md' });
  const item = REAL_INDEX.byRef['pg_suicide.md'];
  assert.match(html, /<span class="fd-sheet__title">Suicide Risk &amp; Safety Card<\/span>/);
  assert.match(html, /<span class="fd-chip">read<\/span>/);
  assert.match(html, new RegExp(`<p class="fd-sheet__lead">${F.fdEsc(item.summary).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</p>`));
  assert.doesNotMatch(html, /Source:|fd-src/);
  assert.match(html, /class="fd-btn fd-btn--primary"[^>]*data-fd-open="pg_suicide\.md"/);
  assert.match(html, /<p class="fd-sheet__note">Or ✕ to close/);
});

test('a tool item preview carries the teal chip and self-paced meta, not a minute count', () => {
  const html = F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'item:mse.html' });
  assert.match(html, /<span class="fd-chip is-tool">tool<\/span>/);
  assert.match(html, /self-paced/);
});

test('the item preview names the week the item belongs to, and omits it when there is none', () => {
  const inWeek = F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'item:pg_suicide.md' });
  assert.match(inWeek, /Week 1/);
  const html = F.fdSheet(FIX_INDEX, FIX_META, { sheet: 'item:bare.md' });
  assert.doesNotMatch(html, /Week /, 'bare.md belongs to no week in the fixture curriculum');
});

test('an item preview for a ref the index does not carry degrades to a titled shell, not a throw', () => {
  const html = F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'item:not_a_page.md' });
  assert.match(html, /<span class="fd-sheet__title">not_a_page\.md<\/span>/);
  assert.match(html, /data-fd-open="not_a_page\.md"/);
});

// ---- sheet chrome ------------------------------------------------------------------------------

test('the backdrop is a separate sibling element emitted BEFORE the sheet', () => {
  const html = F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'kit' });
  assert.match(html, /^<div class="fd-sheetbackdrop" data-fd-close-sheet><\/div><aside class="fd-sheet(?: fd-sheet--safety)?"(?:\s|>)/,
    'the sheet uses two elements (backdrop + panel); only the search overlay merges them');
});

test('the head carries a close control on every variant', () => {
  for (const s of ['kit', 'agitation.md', 'item:mse.html']) {
    const html = F.fdSheet(REAL_INDEX, REAL_META, { sheet: s });
    assert.match(html, /class="fd-sheet__close" data-fd-close-sheet/, `variant ${s}`);
    assert.match(html, /<div class="fd-sheet__body">/, `variant ${s}`);
  }
});

test('no sheet in state renders nothing, so the caller can concatenate unconditionally', () => {
  assert.equal(F.fdSheet(REAL_INDEX, REAL_META, {}), '');
  assert.equal(F.fdSheet(REAL_INDEX, REAL_META, { sheet: null }), '');
  assert.equal(F.fdSheet(undefined, undefined, undefined), '');
});

// ---- fdNudge -----------------------------------------------------------------------------------

test('the nudge names the item and its minutes, and offers open + dismiss', () => {
  const html = F.fdNudge(REAL_INDEX.byRef['delirium.md']);
  assert.match(html, /<div class="fd-nudge">/);
  assert.match(html, /<span class="fd-nudge__text">“Delirium” is the full read — 4 min\.<\/span>/);
  assert.match(html, /<button type="button" class="fd-nudge__go" data-fd-open="delirium\.md">Read it<\/button>/);
  assert.match(html, /class="fd-nudge__dismiss" data-fd-close-nudge/);
});

test('the nudge omits the minute clause when the page carries no read time', () => {
  const html = F.fdNudge({ ref: 'x.md', title: 'X', minutes: null });
  assert.match(html, /“X” is the full read\.</);
  assert.doesNotMatch(html, /min/);
});

test('the sheet and its icon-only controls expose modal and action semantics', () => {
  const sheet = F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'kit' });
  assert.match(sheet,
    /^<div class="fd-sheetbackdrop" data-fd-close-sheet><\/div><aside class="fd-sheet fd-sheet--safety" role="dialog" aria-modal="true" aria-label="Safety kit">/,
    'the mount-ready sheet panel is itself the labelled modal dialog');
  assert.match(sheet,
    /class="fd-sheet__close" data-fd-close-sheet aria-label="Close side sheet"/,
    'the close glyph needs an explicit accessible name');

  const nudge = F.fdNudge(REAL_INDEX.byRef['delirium.md']);
  assert.match(nudge,
    /class="fd-nudge__dismiss" data-fd-close-nudge aria-label="Dismiss alert">✕<\/button>/,
    'the nudge dismiss glyph needs an explicit accessible name');
});

test('the nudge escapes the item title and renders nothing without an item', () => {
  assert.doesNotMatch(F.fdNudge({ ref: 'e.md', title: '<img src=x>' }), /<img/);
  assert.equal(F.fdNudge(null), '');
});

// ---- escaping ----------------------------------------------------------------------------------

// Every fixture string is hostile, so nothing the fixture supplies may survive into the output as
// live markup. `<b>Document:</b>` is NOT in this list: it is the callout's own literal label from
// the prototype, authored here, not interpolated from data.
test('every interpolated value is escaped -- clinical step text included', () => {
  const HOSTILE = ['<img src=x onerror=1>', '<img src=y onerror=2>', '<script>alert(1)</script>',
    '<b>Evil</b>', '<b>sub & more</b>'];
  for (const s of ['kit', 'evil.md', 'item:evil.md']) {
    const html = F.fdSheet(FIX_INDEX, FIX_META, { sheet: s });
    assert.doesNotMatch(html, /<img|<script/, `variant ${s}: unescaped markup reached the output`);
    for (const h of HOSTILE) {
      assert.ok(!html.includes(h), `variant ${s}: "${h}" reached the output unescaped`);
    }
    assert.doesNotMatch(html, /&amp;amp;/, `variant ${s}: values must be escaped once, not twice`);
  }
  // The step text specifically -- the clinical string, escaped at its own interpolation site.
  const proto = F.fdSheet(FIX_INDEX, FIX_META, { sheet: 'evil.md' });
  assert.match(proto, /<span class="fd-step__text">&lt;img src=x onerror=1&gt;<\/span>/);
});

// ---- the module owns no clinical content -------------------------------------------------------

test('no protocol step or doc line appears as a literal in fd_sheet.js', () => {
  for (const ref of KIT_REFS) {
    for (const step of REAL_META[ref].safetySteps) {
      assert.ok(!sheetSrc.includes(step), `${ref}: step text must live in topic_meta.json only`);
    }
    assert.ok(!sheetSrc.includes(REAL_META[ref].safetyDoc), `${ref}: safetyDoc must not be copied here`);
  }
});

test('no distinctive clinical token is spelled anywhere in fd_sheet.js, comments included', () => {
  const NEEDLES = ['CIWA', 'COWS', 'C-SSRS', 'thiamine', 'buprenorphine', 'fingerstick',
    'benzodiazepine', 'anticholinergic', 'de-escalation', 'lethal means', 'CAM screen',
    'hypoglycemia', 'ideation', 'akathisia'];
  for (const n of NEEDLES) {
    assert.ok(!sheetSrc.toLowerCase().includes(n.toLowerCase()),
      `"${n}" is clinical content; it belongs in topic_meta.json, not in a renderer`);
  }
});

// ---- purity / audience-neutral / no raw hex ------------------------------------------------------

test('fd_sheet.js touches no DOM, storage, or clock, and stays ES5', () => {
  assert.doesNotMatch(sheetSrc, /localStorage\.|document\.|window\.|Date\.now\(\)/,
    'fd_sheet.js must stay a pure function of (index, topicMeta, state)');
  assert.doesNotMatch(sheetSrc, /\bconst\s|\blet\s|=>/,
    'fd_sheet.js is a build-injected snippet, not a module -- ES5 only (var/function)');
});

// The sheet variants the markup guards below cover. agitation.md is rendered BOTH ways, from
// fixtures that pin its review state -- as its checklist (NO_TREE) and as its tree (TREE). Read
// from REAL_META, which surface these guards checked would depend on whether the faculty had
// signed the page: a reviewed record renders the tree and the checklist markup silently drops out
// of every guard, and the rehearsal cannot see it because both states pass. The premise asserts
// make a render that stops being the surface it is named for fail here, not shrink the guard.
const guardRenders = (extra = {}) => {
  const ref = 'agitation.md';
  const checklist = F.fdSheet(NO_TREE_INDEX, NO_TREE_META, { sheet: ref, ...extra });
  const tree = F.fdSheet(TREE_INDEX, TREE_META, { sheet: ref, ...extra });
  assert.match(checklist, /class="fd-step"/, `premise: ${ref} without a tree renders its checklist`);
  assert.match(tree, /<div class="fd-tree">/, `premise: ${ref} reviewed with its tree renders the tree`);
  return [
    ['kit', F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'kit', ...extra })],
    [`${ref} (checklist)`, checklist],
    [`${ref} (tree)`, tree],
    ['item:mse.html', F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'item:mse.html', ...extra })],
  ];
};

test('no rendered output carries an audience-specific token', () => {
  for (const [s, html] of guardRenders()) {
    assert.doesNotMatch(html, AUDIENCE_TOKEN_RE, `variant ${s}`);
  }
  assert.doesNotMatch(F.fdNudge(REAL_INDEX.byRef['delirium.md']), AUDIENCE_TOKEN_RE);
});

test('no raw hex in emitted markup', () => {
  for (const [s, html] of guardRenders()) {
    assert.doesNotMatch(html, /#[0-9a-fA-F]{3,6}/, `variant ${s}`);
  }
});

test('only classes that exist in frontdoor.css are emitted', () => {
  const css = read('frontdoor/frontdoor.css');
  const seen = new Set();
  const renders = guardRenders({ sheetFrom: 'kit', stepsDone: { 0: true } })
    .concat([['item:evil.md', F.fdSheet(FIX_INDEX, FIX_META, { sheet: 'item:evil.md' })]]);
  for (const [, html] of renders) {
    for (const m of html.matchAll(/class="([^"]+)"/g)) m[1].split(/\s+/).forEach((c) => seen.add(c));
  }
  for (const m of F.fdNudge(REAL_INDEX.byRef['delirium.md']).matchAll(/class="([^"]+)"/g)) {
    m[1].split(/\s+/).forEach((c) => seen.add(c));
  }
  for (const ref of TREE_REFS) {
    const states = [{}, { escalate: 'now' }, { escalate: 'soon' }]
      .concat(actionPaths(TREE_META[ref].safetyTree).map((treePath) => ({ treePath })));
    for (const st of states) {
      const html = F.fdSheet(TREE_PENDING_INDEX, TREE_PENDING_META, { sheet: ref, draftTrees: true, ...st });
      for (const m of html.matchAll(/class="([^"]+)"/g)) m[1].split(/\s+/).forEach((c) => seen.add(c));
    }
  }
  // Coverage, not only correctness: the checklist and the tree markup must both have been seen,
  // whatever the faculty have signed, or this guard passes over a surface it claims to check.
  for (const c of ['fd-step', 'fd-step__text', 'fd-check', 'is-done', 'fd-tree', 'fd-tree__verdict']) {
    assert.ok(seen.has(c), `class check never rendered "${c}" -- a surface dropped out of the guard`);
  }
  // Word-boundary match, not a substring one: `css.includes('.' + c)` would let an invented short
  // name pass on the strength of a longer real class it happens to prefix (".fd-step" would
  // "prove" ".fd-ste"). Class names may contain [A-Za-z0-9_-], so the selector must not continue
  // into one of those.
  for (const c of seen) {
    const re = new RegExp(`\\.${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`);
    assert.match(css, re, `class "${c}" has no rule in frontdoor.css -- an invented class gets no styling`);
  }
});

test('the class check itself rejects a name that merely prefixes a real class', () => {
  const css = read('frontdoor/frontdoor.css');
  const re = (c) => new RegExp(`\\.${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_-])`);
  assert.match(css, re('fd-step'), 'control: the real class still matches');
  assert.doesNotMatch(css, re('fd-ste'), 'a substring check would have passed this');
});

// ---- safety trees -------------------------------------------------------------------------------

test('a reviewed page with a valid tree renders the tree instead of the checklist', () => {
  assert.ok(TREE_REFS.length >= 1, 'the real source carries at least one safetyTree');
  for (const ref of TREE_REFS) {
    const html = F.fdSheet(TREE_INDEX, TREE_META, { sheet: ref, crisisHtml: '<div class="crisis-block">C</div>' });
    assert.match(html, /<div class="fd-tree">/, ref);
    assert.doesNotMatch(html, /class="fd-step"|fd-tree__draft/, ref);
    assert.match(html, /fd-doccallout/, ref);
    assert.match(html, /fd-sheet__attribution/, ref);
    assert.match(html, /class="crisis-block"/, ref);
  }
});

test('an unreviewed page keeps its checklist and never shows a tree in production', () => {
  for (const ref of TREE_REFS) {
    const html = F.fdSheet(TREE_PENDING_INDEX, TREE_PENDING_META, { sheet: ref });
    assert.doesNotMatch(html, /fd-tree/, ref);
    assert.ok(html.split('class="fd-step"').length - 1 >= 3, ref);
    assert.match(html, /fd-sheet__pending/, ref);
  }
});

test('a deploy preview shows the unreviewed tree under the DRAFT banner', () => {
  for (const ref of TREE_REFS) {
    const html = F.fdSheet(TREE_PENDING_INDEX, TREE_PENDING_META, { sheet: ref, draftTrees: true });
    assert.match(html, /fd-tree__draft/, ref);
    assert.match(html, /fd-sheet__pending/, ref);
  }
});

test('the draft banner never appears on a reviewed page', () => {
  for (const ref of TREE_REFS) {
    assert.doesNotMatch(F.fdSheet(TREE_INDEX, TREE_META, { sheet: ref, draftTrees: true }), /fd-tree__draft/, ref);
  }
});

test('a malformed tree falls back to the checklist', () => {
  const ref = TREE_REFS[0];
  const meta = { ...TREE_META, [ref]: { ...TREE_META[ref], safetyTree: { ...TREE_META[ref].safetyTree, start: 'nope' } } };
  const html = F.fdSheet(F.fdBuildIndex(REAL_MS3_CUR, meta, REAL_TOOLS, REAL_MAN), meta, { sheet: ref });
  assert.doesNotMatch(html, /fd-tree/);
  assert.ok(html.split('class="fd-step"').length - 1 >= 3);
});

test('missing steps still fail closed even when the tree is valid', () => {
  const ref = TREE_REFS[0];
  const meta = { ...TREE_META, [ref]: { ...TREE_META[ref], safetySteps: [] } };
  const html = F.fdSheet(F.fdBuildIndex(REAL_MS3_CUR, meta, REAL_TOOLS, REAL_MAN), meta,
    { sheet: ref, protocolFailureCopy: 'Unavailable.' });
  assert.match(html, /fd-sheet__failure" role="alert">Unavailable\./);
  assert.doesNotMatch(html, /fd-tree/);
});

test('only kit sheets are safety sheets and take the modifier', () => {
  assert.equal(F.fdSheetIsSafety(REAL_INDEX, 'kit'), true);
  for (const ref of KIT_REFS) assert.equal(F.fdSheetIsSafety(REAL_INDEX, ref), true, ref);
  for (const s of ['settings', 'item:mse.html', 'welcome.md', '', null]) {
    assert.equal(F.fdSheetIsSafety(REAL_INDEX, s), false, String(s));
  }
  assert.match(F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'kit' }), /class="fd-sheet fd-sheet--safety"/);
  assert.doesNotMatch(F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'settings' }), /fd-sheet--safety/);
  assert.doesNotMatch(F.fdSheet(REAL_INDEX, REAL_META, { sheet: 'item:mse.html' }), /fd-sheet--safety/);
});

test('every real safetyTree passes the runtime check the sheet relies on', () => {
  for (const ref of TREE_REFS) assert.equal(F.fdTreeValid(REAL_META[ref].safetyTree), true, ref);
});


test('reading comfort presents named button groups, the saved choice and an explicit reset', () => {
  const html=F.fdSheet(REAL_INDEX,REAL_META,{sheet:'settings',readingComfort:{size:'largest',spacing:'spacious'},readingComfortNotice:'Saved on this device.'});
  assert.match(html,/role="group" aria-label="Reading text size"/);
  assert.match(html,/data-fd-reading-size="largest" aria-pressed="true"/);
  assert.match(html,/data-fd-reading-size="standard" aria-pressed="false"/);
  assert.match(html,/role="group" aria-label="Reading line spacing"/);
  assert.match(html,/data-fd-reading-spacing="spacious" aria-pressed="true"/);
  assert.match(html,/data-fd-reading-reset[^>]*>Reset reading comfort<\/button>/);
  assert.match(html,/role="status"[^>]*>Saved on this device\./);
  assert.doesNotMatch(html,/role="radio/);
});
