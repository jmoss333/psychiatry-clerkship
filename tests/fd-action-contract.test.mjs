import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const BUILD = new URL('../13_Faculty_Resources/_automation/site_build/', import.meta.url);
const frontdoor = new URL('frontdoor/', BUILD);
const wire = readFileSync(new URL('fd_wire.js', frontdoor), 'utf8');
const shell = readFileSync(new URL('spa_index.html', BUILD), 'utf8');
const common = readFileSync(new URL('common.py', BUILD), 'utf8');

// eslint-disable-next-line no-new-func
const make = new Function(`${wire}\nreturn {
  handled: FD_HANDLED_ATTRS,
  semantic: fdActionSemantic,
};`);
const F = make();
// data-fd-mark / data-fd-count (2026-10-04): the status mark on an "Also today" row wrapper
// (fd_today.js fdAlsoRow) -- CSS reads them (::before content / conic share); no controller meaning.
// data-fd-care-packet* (2026-10-12): the aftercare packet's add / bulk / tray / review-gate controls.
// They are handled inside the directory controller (fd_care_search.js delegating to fd_care_packet.js),
// like the data-care-directory-* controls beside them -- never through fd_wire's dispatcher, which would
// turn every keystroke-free tray click into a route/history action. Behind FD_CARE_PACKET_ENABLED.
const CARE_PACKET_ATTRS = ['data-fd-care-packet-addon', 'data-fd-care-packet-callback', 'data-fd-care-packet-callback-panel', 'data-fd-care-packet', 'data-fd-care-packet-all', 'data-fd-care-packet-card-note', 'data-fd-care-packet-card-print', 'data-fd-care-packet-clear', 'data-fd-care-packet-controls', 'data-fd-care-packet-copy', 'data-fd-care-packet-down', 'data-fd-care-packet-fallback', 'data-fd-care-packet-hint', 'data-fd-care-packet-ineligible', 'data-fd-care-packet-ineligible-count', 'data-fd-care-packet-insert', 'data-fd-care-packet-item', 'data-fd-care-packet-mode', 'data-fd-care-packet-modenote', 'data-fd-care-packet-page', 'data-fd-care-packet-pages', 'data-fd-care-packet-preview', 'data-fd-care-packet-preview-toggle', 'data-fd-care-packet-print', 'data-fd-care-packet-profile', 'data-fd-care-packet-profile-load', 'data-fd-care-packet-profile-forget', 'data-fd-care-packet-profile-memory', 'data-fd-care-packet-profile-none', 'data-fd-care-packet-profile-select', 'data-fd-care-packet-profile-status', 'data-fd-care-packet-profile-unlink', 'data-fd-care-packet-readback', 'data-fd-care-packet-reminder', 'data-fd-care-packet-remove', 'data-fd-care-packet-stale', 'data-fd-care-packet-starter', 'data-fd-care-packet-starter-note', 'data-fd-care-packet-starter-panel', 'data-fd-care-packet-summary', 'data-fd-care-packet-tray', 'data-fd-care-packet-unit-field', 'data-fd-care-packet-up'];
// The printable sheet's own structure markers (fd_care_packet_sheet.js). They label units, pages and crisis lines for the
// measurer, the tests and assistive technology; none is clicked, so none belongs to the controller.
const PACKET_SHEET_ATTRS = ['data-fd-packet-card', 'data-fd-packet-crisis', 'data-fd-packet-draft', 'data-fd-packet-insert', 'data-fd-packet-page', 'data-fd-packet-res', 'data-fd-packet-unit'];
const NON_ACTION_ATTRS = new Set(['data-fd-care-builder', 'data-fd-fallback', 'data-fd-dock-source', 'data-fd-dock-label', 'data-fd-reader-size', 'data-fd-reader-spacing', 'data-fd-reading-resume', 'data-fd-reading-status', 'data-fd-care-copy-status', 'data-fd-care-pack-origin', 'data-fd-offline-entry', 'data-fd-offline-card', 'data-fd-offline-label', 'data-fd-offline-refresh-status', 'data-fd-mark', 'data-fd-count', ...CARE_PACKET_ATTRS, ...PACKET_SHEET_ATTRS]);
const AUX_ACTION_ATTRS = new Set(['data-fd-local-toggle']);

function emittedAttributes() {
  const found = new Set();
  for (const name of readdirSync(frontdoor)) {
    if (!/^fd_.*\.js$/.test(name) || name === 'fd_wire.js') continue;
    // Comments describe the same contract but are not emitted markup. Removing them keeps this
    // inventory mechanical while ensuring only attributes in renderer string literals count.
    const src = readFileSync(new URL(name, frontdoor), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of src.matchAll(/data-fd-[a-z-]+/g)) found.add(match[0]);
  }
  return [...found].filter((attr) => !NON_ACTION_ATTRS.has(attr)).sort();
}

test('every data-fd attribute emitted after Task 3 has one controller meaning', () => {
  const emitted = emittedAttributes();
  // This array is the EMITTED inventory -- what renderer string literals actually contain -- not
  // the controller registry. An attribute fd_wire.js handles but no renderer draws does not belong
  // here (data-fd-try-now is the standing precedent, pinned by the next test instead).
  // 'data-fd-theme' left this list when the header glyph became the settings gear and returned
  // with the settings panel's Appearance segmented control (fd_sheet.js's fdSettingsSeg), which is
  // now its only emitter. 'data-fd-dock-forward' and 'data-fd-dock-browse-go' left this list on
  // 2026-10-04 (one-thread redesign, Phase 1) with the dock's context slot and Browse disclosure;
  // the controller retired both actions in the same change, and the test below pins that.
  assert.deepEqual(emitted, [
    'data-fd-analytics', 'data-fd-app-bridge', 'data-fd-app-practice-classify',
    'data-fd-app-practice-close', 'data-fd-app-practice-open', 'data-fd-app-practice-question', 'data-fd-app-practice-reset',
    'data-fd-app-practice-reveal', 'data-fd-app-reflect', 'data-fd-app-reset',
    'data-fd-app-shift', 'data-fd-app-start', 'data-fd-back', 'data-fd-care-clear',
    'data-fd-care-copy', 'data-fd-care-copy-selected', 'data-fd-care-intent',
    'data-fd-care-pack', 'data-fd-care-pack-clear', 'data-fd-care-pack-print',
    'data-fd-care-share', 'data-fd-care-share-close', 'data-fd-change-week',
    'data-fd-clear-ask', 'data-fd-clear-cancel', 'data-fd-clear-confirm', 'data-fd-close-nudge',
    'data-fd-close-search', 'data-fd-close-sheet', 'data-fd-continuity-show', 'data-fd-escalate', 'data-fd-escalate-close',
    'data-fd-exam-date', 'data-fd-expand-tool',
    'data-fd-feedback-cancel', 'data-fd-feedback-confirm', 'data-fd-feedback-delete', 'data-fd-feedback-edit',
    'data-fd-feedback-open', 'data-fd-feedback-save',
    // 'data-fd-library-filter' (the filter input, committed on input events), 'data-fd-library-filter-clear'
    // and 'data-fd-search-query' (rides on a data-fd-search control to seed the dialog) joined on
    // 2026-10-04 with the Library's filter field (one-thread redesign, Phase 2).
    'data-fd-five', 'data-fd-home', 'data-fd-homepage', 'data-fd-kit-section', 'data-fd-kit-tool', 'data-fd-library-details', 'data-fd-library-filter', 'data-fd-library-filter-clear',
    'data-fd-library-task', 'data-fd-library-view', 'data-fd-local-toggle', 'data-fd-offline-close', 'data-fd-offline-open', 'data-fd-offline-refresh', 'data-fd-open',
    'data-fd-patient', 'data-fd-pharmacy-back', 'data-fd-pharmacy-card', 'data-fd-progress', 'data-fd-reading-pharmacy', 'data-fd-reading-place-remove', 'data-fd-reading-places-clear', 'data-fd-reading-reset', 'data-fd-reading-size', 'data-fd-reading-spacing', 'data-fd-reading-top', 'data-fd-role', 'data-fd-safety', 'data-fd-search', 'data-fd-search-expand', 'data-fd-search-query', 'data-fd-search-return', 'data-fd-search-task', 'data-fd-settings',
    'data-fd-setweek', 'data-fd-step', 'data-fd-tab', 'data-fd-theme', 'data-fd-toggle', 'data-fd-tool-pin', 'data-fd-tool-pins-clear',
    'data-fd-tree-answer', 'data-fd-tree-back', 'data-fd-tree-restart',
    'data-fd-view-week', 'data-fd-week',
  ]);
  for (const attr of emitted) {
    if (AUX_ACTION_ATTRS.has(attr)) {
      assert.match(shell, /closest\('\[data-fd-local-toggle\]'\)/,
        `${attr} must be owned by the auxiliary click handler`);
      assert.match(shell, /fdEditionToggleLocalProgress\(/,
        `${attr} must call the edition-local progress toggle`);
      continue;
    }
    assert.ok(F.handled.includes(attr), `${attr} is emitted but unhandled`);
    assert.equal(typeof F.semantic(attr), 'string', `${attr} has no pinned semantic`);
    assert.notEqual(F.semantic(attr), '', `${attr} has an empty semantic`);
  }
  const controllerActions = emitted.filter((attr) => !AUX_ACTION_ATTRS.has(attr));
  assert.equal(new Set(controllerActions.map(F.semantic)).size, controllerActions.length,
    'two emitted attributes accidentally share an action meaning');
});

test('the dock no longer forwards or browses: both retired actions are gone from the controller too', () => {
  // A handled-but-unemitted action is allowed in general (data-fd-try-now), but THESE two were the
  // dock's own and the dock no longer renders anything that could fire them. Leaving them handled
  // would let a later renderer silently reactivate primary-forwarding from the dock.
  for (const attr of ['data-fd-dock-forward', 'data-fd-dock-browse-go']) {
    assert.equal(F.handled.includes(attr), false, `${attr} must not be handled`);
    assert.equal(F.semantic(attr), null, `${attr} must have no semantic`);
    assert.doesNotMatch(wire, new RegExp(`\\[${attr}\\]`), `${attr} must be out of the click selector`);
  }
  assert.doesNotMatch(wire, /function fdDockSource\(|function fdForwardDockAction\(/);
  // The source attributes themselves still ride on the surfaces that own a primary, as metadata.
  assert.ok(NON_ACTION_ATTRS.has('data-fd-dock-source') && NON_ACTION_ATTRS.has('data-fd-dock-label'));
});

test('reading resume is metadata on a normal open, while Start at top is its own action', () => {
  assert.equal(F.semantic('data-fd-reading-resume'), null);
  assert.equal(F.handled.includes('data-fd-reading-resume'), false);
  assert.equal(F.semantic('data-fd-reading-top'), 'clear this reading place and focus the article heading');
});

test('the complete controller vocabulary includes planned Progress and Try-now actions', () => {
  for (const attr of ['data-fd-progress', 'data-fd-try-now']) {
    assert.ok(F.handled.includes(attr), `${attr} must be ready before the atomic shell swap`);
    assert.equal(typeof F.semantic(attr), 'string');
  }
});

test('Care navigator actions are distinct visit-only controller semantics', () => {
  assert.equal(F.semantic('data-fd-care-intent'), 'choose a transient Care navigator task');
  assert.equal(F.semantic('data-fd-care-clear'), 'clear the transient Care navigator task');
  assert.notEqual(F.semantic('data-fd-care-intent'), F.semantic('data-fd-care-clear'));
});

test('Care pack actions have distinct transient controller semantics', () => {
  assert.equal(F.semantic('data-fd-care-pack'), 'toggle a transient patient resource pack item');
  assert.equal(F.semantic('data-fd-care-pack-clear'), 'clear the transient patient resource pack');
  assert.equal(F.semantic('data-fd-care-pack-print'), 'print the transient patient resource pack');
  assert.equal(F.semantic('data-fd-care-share'), 'open a transient patient resource QR drawer');
  assert.equal(F.semantic('data-fd-care-share-close'), 'close the transient patient resource QR drawer');
  assert.equal(F.semantic('data-fd-care-copy'), 'copy one canonical patient resource link');
  assert.equal(F.semantic('data-fd-care-copy-selected'), 'copy selected canonical patient resource links');
  assert.equal(new Set([
    F.semantic('data-fd-care-pack'),
    F.semantic('data-fd-care-pack-clear'),
    F.semantic('data-fd-care-pack-print'),
    F.semantic('data-fd-care-share'),
    F.semantic('data-fd-care-share-close'),
    F.semantic('data-fd-care-copy'),
    F.semantic('data-fd-care-copy-selected'),
  ]).size, 7);
});

test('supervisor feedback note actions are distinct, handled, and reachable by click', () => {
  const actions = [
    'data-fd-feedback-open', 'data-fd-feedback-cancel', 'data-fd-feedback-save',
    'data-fd-feedback-edit', 'data-fd-feedback-confirm', 'data-fd-feedback-delete',
  ];
  for (const attr of actions) {
    assert.ok(F.handled.includes(attr), `${attr} must be handled`);
    assert.match(wire, new RegExp(`\\[${attr}\\]`), `${attr} must be in the click selector`);
  }
  assert.equal(new Set(actions.map(F.semantic)).size, actions.length);
  // The note's text is read from the field, never an attribute the renderer emits.
  assert.doesNotMatch(readFileSync(new URL('fd_path.js', frontdoor), 'utf8'), /data-fd-feedback-text/);
});

test('setup week and browse-only week preview are distinct semantics', () => {
  assert.equal(F.semantic('data-fd-week'), 'select setup week');
  assert.equal(F.semantic('data-fd-view-week'), 'preview path week');
  assert.notEqual(F.semantic('data-fd-week'), F.semantic('data-fd-view-week'));
});

test('fd_wire stays ES5, audience-neutral, and introduces no unnamespaced storage key', () => {
  assert.doesNotMatch(wire, /\b(?:const|let)\s|=>|`/);
  assert.doesNotMatch(wire, /MS3|clerkship|student|shelf|resident|UNE|MMC|Sanford/i);
  const storageKeys = [...wire.matchAll(/localStorage\.(?:getItem|setItem|removeItem)\(['"]([^'"]+)/g)]
    .map((m) => m[1]);
  for (const key of storageKeys) assert.match(key, /^(?:cw_|rp_)/, key);
});

test('FD_WIRE is registered, injected last, and activated as the sole shell controller', () => {
  assert.equal(shell.split('/*__FD_WIRE__*/').length - 1, 1);
  assert.ok(shell.indexOf('/*__FD_WIRE__*/') > shell.indexOf('/*__FD_SHEET__*/'));
  assert.match(common, /"\/\*__FD_WIRE__\*\/"\s*:\s*"frontdoor\/fd_wire\.js"/);
  assert.doesNotMatch(shell, /fetch\('nav\.json'\)|<aside id="side">/);
  assert.equal((shell.match(/=fdWire\(/g) || []).length, 1);
  assert.match(shell, /renderTransient:fdRenderTransient/);
});

test('Library view has a distinct registered semantic', () => {
  assert.equal(F.semantic('data-fd-library-view'), 'choose Library view');
  assert.match(wire, /\[data-fd-library-view\]/);
});

test('Library task has a distinct registered semantic and delegated click action', () => {
  assert.ok(F.handled.includes('data-fd-library-task'));
  assert.equal(F.semantic('data-fd-library-task'), 'choose Library task');
  assert.notEqual(F.semantic('data-fd-library-task'), F.semantic('data-fd-library-view'));
  assert.notEqual(F.semantic('data-fd-library-task'), F.semantic('data-fd-kit-section'));
  assert.match(wire, /\[data-fd-library-task\]/);
});

test('APP actions are distinct, registered, and injected before the controller', () => {
  const actions = [
    'data-fd-app-bridge', 'data-fd-app-shift', 'data-fd-app-start',
    'data-fd-app-reflect', 'data-fd-app-reset',
  ];
  for (const attr of actions) {
    assert.ok(F.handled.includes(attr), `${attr} must be handled`);
    assert.equal(typeof F.semantic(attr), 'string', `${attr} needs a semantic`);
  }
  assert.equal(new Set(actions.map(F.semantic)).size, actions.length);
  assert.equal(shell.split('/*__FD_APP__*/').length - 1, 1);
  assert.ok(shell.indexOf('/*__FD_APP__*/') < shell.indexOf('/*__FD_WIRE__*/'));
  assert.match(common, /"\/\*__FD_APP__\*\/"\s*:\s*"frontdoor\/fd_app\.js"/);
});

test('APP practice engine is injected before APP and the controller', () => {
  const marker = '/*__FD_APP_PRACTICE__*/';
  assert.equal(shell.split(marker).length - 1, 1);
  assert.ok(shell.indexOf(marker) < shell.indexOf('/*__FD_APP__*/'));
  assert.ok(shell.indexOf(marker) < shell.indexOf('/*__FD_WIRE__*/'));
  assert.match(common, /"\/\*__FD_APP_PRACTICE__\*\/"\s*:\s*"frontdoor\/fd_app_practice\.js"/);
});

test('all six emitted APP practice actions have distinct controller meanings', () => {
  const practiceActions = [
    'data-fd-app-practice-open', 'data-fd-app-practice-reveal',
    'data-fd-app-practice-classify', 'data-fd-app-practice-question',
    'data-fd-app-practice-reset', 'data-fd-app-practice-close',
  ];
  for (const attr of practiceActions) {
    assert.ok(emittedAttributes().includes(attr), `${attr} must be emitted by the APP renderer`);
    assert.ok(F.handled.includes(attr), `${attr} must be handled`);
    assert.equal(typeof F.semantic(attr), 'string');
  }
  assert.equal(new Set(practiceActions.map(F.semantic)).size, practiceActions.length);
});
