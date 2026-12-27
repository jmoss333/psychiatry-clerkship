import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  appendSessionAction,
  startFacultyConsole,
} from '../faculty-console/app.mjs';
import {
  deriveReviewCounts,
  filterReviewItems,
  isValidReopenReason,
  normalizeReviewItems,
} from '../faculty-console/review-model.mjs';
import { describeBankFile } from '../faculty-console/bank-review.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(path.join(repo, 'faculty-console/index.html'), 'utf8');
const appSource = readFileSync(path.join(repo, 'faculty-console/app.mjs'), 'utf8');
const DEFAULT_MANIFEST_REVISION = 'b'.repeat(40);

function testRevision(label) {
  return createHash('sha256').update(String(label)).digest('hex');
}

function relativeLuminance(hex) {
  const channels = hex
    .slice(1)
    .match(/../g)
    .map(value => Number.parseInt(value, 16) / 255)
    .map(value => (
      value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    ));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(first, second) {
  const values = [relativeLuminance(first), relativeLuminance(second)]
    .sort((left, right) => right - left);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

function question(overrides = {}) {
  return {
    id: 'qb_moo_002',
    status: 'draft',
    category: 'mood',
    difficulty: 2,
    stem: 'A fictional patient has depressed mood. What is the diagnosis?',
    evidence: 't_mood.md - syndrome discriminator',
    pages: ['t_mood.md'],
    assessment: { gate: 'ready', blockers: [], warnings: [] },
    options: [
      { key: 'A', t: 'Major depressive disorder', c: true },
      { key: 'B', t: 'Delirium' },
      { key: 'C', t: 'Mania' },
      { key: 'D', t: 'Adjustment disorder' },
    ],
    ...overrides,
  };
}

function validDomQuestion(overrides = {}) {
  return {
    id: 'qb_moo_902',
    revision: testRevision('revision-one'),
    status: 'draft',
    type: 'sba',
    category: 'mood',
    competency: ['dx'],
    difficulty: 2,
    pages: ['t_mood.md'],
    link: { label: 'Open Mood Disorders', href: '?page=t_mood.md' },
    stem: 'A fictional patient has a sustained depressive syndrome. What is the diagnosis?',
    options: [
      { key: 'A', t: 'Major depressive disorder', c: true },
      { key: 'B', t: 'Delirium', trap: { name: 'Timeline miss', note: 'Delirium fluctuates.' } },
      { key: 'C', t: 'Mania', trap: { name: 'Polarity miss', note: 'Mania needs activation.' } },
      { key: 'D', t: 'Adjustment disorder', trap: { name: 'Threshold miss', note: 'The full syndrome is present.' } },
    ],
    why: 'The sustained syndrome supports major depressive disorder.',
    pearl: 'Name the syndrome before choosing treatment.',
    evidence: 't_mood.md - depressive syndrome discriminator.',
    assessment: { gate: 'ready', blockers: [], warnings: [] },
    ...overrides,
  };
}

class FakeTextNode {
  constructor(value, ownerDocument) {
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.textContent = String(value);
  }
}

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.ownerDocument = ownerDocument;
    this.tagName = tagName.toUpperCase();
    this.parentNode = null;
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.className = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.open = false;
    this.selected = false;
    this.readOnly = false;
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.selectionDirection = 'none';
    this._text = '';
    this.contentWindow = this.tagName === 'IFRAME' ? Object.freeze({}) : undefined;
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  remove() {
    if (!this.parentNode) return;
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }

  replaceChildren(...children) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this._text = '';
    for (const child of children) this.appendChild(child);
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'readonly') this.readOnly = true;
  }

  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === 'readonly') this.readOnly = false;
  }

  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  contains(candidate) {
    for (let node = candidate; node; node = node.parentNode) {
      if (node === this) return true;
    }
    return false;
  }

  isInert() {
    for (let node = this; node; node = node.parentNode) {
      if (node.getAttribute?.('inert') !== null) return true;
    }
    return false;
  }

  focus() {
    if (!this.disabled && !this.isInert()) this.ownerDocument.activeElement = this;
  }

  // Task 4 (2026-08-12 efficiency pass): the R keyboard shortcut calls the real
  // DOM's box.click() on #review-compound, mirroring the pre-existing A shortcut's
  // button.click() on #attest-current-item — neither had a fake-DOM polyfill before
  // (the A path was previously only ever exercised through direct `.dispatch('click')`
  // calls, never through the keydown handler in this harness). Mirrors real
  // HTMLElement.click() semantics closely enough for both call sites: a checkbox
  // toggles `checked` then fires 'change' (no default action is registered on
  // 'click' for either box in this codebase); anything else just fires 'click'.
  // Synchronous and fire-and-forget, like the real method — callers here never
  // await it, and the listeners it invokes (app.mjs's onChange/onClick handlers)
  // are themselves synchronous, so state settles before this call returns.
  click() {
    if (this.disabled || this.isInert()) return;
    if (this.tagName === 'INPUT' && ['checkbox', 'radio'].includes(this.getAttribute('type'))) {
      this.checked = !this.checked;
      void this.dispatch('change');
    } else {
      void this.dispatch('click');
    }
  }

  setSelectionRange(start, end, direction = 'none') {
    this.selectionStart = start;
    this.selectionEnd = end;
    this.selectionDirection = direction;
  }

  async dispatch(type, properties = {}) {
    const event = {
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...properties,
    };
    if (this.disabled || this.isInert()) return event;
    if (type === 'change'
        && this.tagName === 'INPUT'
        && this.getAttribute('type') === 'radio'
        && this.checked) {
      const name = this.getAttribute('name');
      for (const element of this.ownerDocument.elements()) {
        if (element !== this
            && element.tagName === 'INPUT'
            && element.getAttribute('type') === 'radio'
            && element.getAttribute('name') === name) {
          element.checked = false;
        }
      }
    }
    for (const listener of this.listeners.get(type) || []) await listener(event);
    return event;
  }

  get textContent() {
    return this._text + this.children.map(child => child.textContent).join('');
  }

  set textContent(value) {
    this.replaceChildren();
    this._text = String(value);
  }
}

class FakeDocument {
  constructor() {
    this.activeElement = null;
    this.app = this.createElement('main');
    this.app.setAttribute('id', 'app');
    this.status = this.createElement('div');
    this.status.setAttribute('id', 'app-status');
    this.roots = [this.app, this.status];
  }

  createElement(tagName) {
    return new FakeElement(tagName, this);
  }

  createTextNode(value) {
    return new FakeTextNode(value, this);
  }

  getElementById(id) {
    return this.elements().find(element => element.getAttribute('id') === id) || null;
  }

  elements() {
    const found = [];
    const visit = node => {
      if (!(node instanceof FakeElement)) return;
      found.push(node);
      for (const child of node.children) visit(child);
    };
    for (const root of this.roots) visit(root);
    return found;
  }

  find(tagName, exactText) {
    const normalizedTag = tagName.toUpperCase();
    return this.elements().find(element => (
      element.tagName === normalizedTag && element.textContent === exactText
    )) || null;
  }

  findAll(tagName) {
    const normalizedTag = tagName.toUpperCase();
    return this.elements().filter(element => element.tagName === normalizedTag);
  }

  links() {
    return this.elements().filter(element => element.tagName === 'A');
  }
}

class FakeWindow {
  constructor(key = 'test-faculty-key') {
    this.listeners = new Map();
    this.timers = new Map();
    this.nextTimerId = 1;
    this.openCalls = [];
    this.storage = new Map(key ? [['fac_key', key]] : []);
    this.sessionStorage = {
      getItem: name => this.storage.get(name) || null,
      setItem: (name, value) => this.storage.set(name, String(value)),
      removeItem: name => this.storage.delete(name),
    };
    this.crypto = {
      getRandomValues: bytes => {
        bytes.forEach((_, index) => { bytes[index] = index; });
        return bytes;
      },
    };
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  setTimeout(callback, delay) {
    const id = this.nextTimerId;
    this.nextTimerId += 1;
    this.timers.set(id, { callback, delay });
    return id;
  }

  clearTimeout(id) {
    this.timers.delete(id);
  }

  open(...args) {
    this.openCalls.push(args);
    return null;
  }

  async dispatch(type, properties = {}) {
    const event = {
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      ...properties,
    };
    for (const listener of this.listeners.get(type) || []) await listener(event);
    return event;
  }
}

function serverState({
  question: item = validDomQuestion(),
  questions,
  items,
  manifestPages = ['t_mood.md'],
  manifestRevision = DEFAULT_MANIFEST_REVISION,
  qbankRevision = 'a'.repeat(40),
} = {}) {
  const contentItems = items || [{
    slug: 't_mood.md',
    title: 'Mood disorders',
    kind: 'page',
    status: 'reviewed',
    by: 'Dr <Faculty>',
    at: '2026-07-17',
  }];
  return {
    student: 'https://students.example/',
    attester: 'Joshua Moss, MD',
    qbankRevision,
    manifestRevision,
    manifestPages,
    qbank: questions || [item],
    qbankSummary: { counts: { total: (questions || [item]).length, draft: 1, attested: 0, ready: 1, warning: 0, blocked: 0 } },
    items: contentItems,
    counts: { pagesReviewed: 0, pagesTotal: contentItems.length, qbankAttested: 0, qbankTotal: 1 },
  };
}

function jsonResponse(body, { ok = true, status = ok ? 200 : 500 } = {}) {
  return { ok, status, json: async () => body };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

async function flushAsyncWork() {
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
}

async function startHarness({
  fetchImpl,
  assessItemImpl,
  tokenFactory,
  scheduleTimeout,
  cancelTimeout,
  openExternal,
} = {}) {
  const document = new FakeDocument();
  const window = new FakeWindow();
  const requests = [];
  const fetcher = fetchImpl || (async (url, options = {}) => {
    requests.push({ url, options });
    return jsonResponse(serverState());
  });
  const controller = startFacultyConsole({
    document,
    window,
    fetchImpl: fetcher,
    assessItemImpl,
    ...(tokenFactory ? { tokenFactory } : {}),
    ...(scheduleTimeout ? { scheduleTimeout } : {}),
    ...(cancelTimeout ? { cancelTimeout } : {}),
    ...(openExternal ? { openExternal } : {}),
  });
  await flushAsyncWork();
  return { controller, document, window, requests };
}

async function setValue(document, id, value, eventName = 'input') {
  const control = document.getElementById(id);
  assert.ok(control, `Missing control ${id}`);
  control.value = value;
  await control.dispatch(eventName);
  return control;
}

async function setChecked(document, id, checked = true) {
  const control = document.getElementById(id);
  assert.ok(control, `Missing control ${id}`);
  control.checked = checked;
  await control.dispatch('change');
  return control;
}

// Task 4 (2026-08-12 efficiency pass): dispatches a keydown on window the same way
// the app's own listener is registered (window.addEventListener('keydown', ...)).
// `target` defaults to whatever the harness's document currently reports as
// activeElement — matching the real DOM, where a window-level keydown's event.target
// is whatever element has focus (or null/undefined if nothing does, which every
// guard in the handler treats as "not a form field"). Pass an explicit `target`
// override to simulate focus without first calling .focus() on a real element.
async function pressKey(harness, key, overrides = {}) {
  return harness.window.dispatch('keydown', {
    key,
    target: harness.document.activeElement,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...overrides,
  });
}

function attributeTokens(element, name) {
  return (element.getAttribute(name) || '').trim().split(/\s+/).filter(Boolean);
}

function domId(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9_-]/g, '-');
}

function previewStatusEvent(preview, status, {
  event = {},
  data = {},
} = {}) {
  return {
    origin: preview.request.origin,
    source: preview.frameWindow,
    data: {
      type: 'faculty-preview-status',
      reviewKey: preview.request.key,
      reviewToken: preview.request.token,
      status,
      surface: preview.request.surface,
      ...data,
    },
    ...event,
  };
}

async function reportPreviewStatus(window, controller, status, overrides = {}) {
  await window.dispatch('message', previewStatusEvent(
    controller.state.preview,
    status,
    overrides,
  ));
}

function runPreviewTimer(window, preview) {
  const timer = window.timers.get(preview.timerId);
  assert.ok(timer, 'Expected an active preview timer.');
  assert.equal(timer.delay, 10_000);
  timer.callback();
}

async function makeCurrentQuestionPreviewReady(harness) {
  const { controller, document, window } = harness;
  if (controller.state.selectedKey !== 'question:qb_moo_902') {
    await setValue(document, 'review-item-selector', 'question:qb_moo_902', 'change');
  }
  await document.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  await setChecked(document, 'review-live-preview');
  await confirmCurrentSavedDraft(document);
}

async function makeCurrentContentPreviewReady(harness) {
  const { controller, document, window } = harness;
  const item = controller.state.reviewItems.find(candidate => (
    candidate.key === controller.state.selectedKey
  ));
  assert.ok(item && ['page', 'tool'].includes(item.type), 'Expected a selected page or tool.');
  await document.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
}

async function completeCurrentContentReview(harness) {
  await makeCurrentContentPreviewReady(harness);
  for (const id of [
    'review-complete-item',
    'review-content-accuracy',
    'review-content-interactions',
  ]) await setChecked(harness.document, id);
}

async function confirmCurrentSavedDraft(document) {
  await document.getElementById('view-draft').dispatch('click');
  // A clean ready-preview draft now renders the compound control (#review-compound)
  // instead of the standalone #review-saved-revision box; drive whichever is present
  // so every caller of this shared helper keeps working across both render paths.
  const compound = document.getElementById('review-compound');
  await setChecked(document, compound ? 'review-compound' : 'review-saved-revision');
  await document.getElementById('view-live').dispatch('click');
}

// Compound-eligible fixture: preview Ready, Draft view active, zero dirty fields, and
// the item's revision matching the saved question — the exact gate compoundReviewEligible
// checks. `dirty: true` walks through Edit to dirty a field and back to Draft, which is
// the one thing that must knock a question back onto the separate-boxes path.
async function startHarnessWithReadyPreviewDraft({ dirty = false } = {}) {
  const harness = await startHarness({
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const { controller, document, window } = harness;
  await document.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  await document.getElementById('view-draft').dispatch('click');
  if (dirty) {
    await document.getElementById('view-edit').dispatch('click');
    await setValue(document, 'question-stem', 'A dirtied stem must disqualify the compound control.');
    await document.getElementById('view-draft').dispatch('click');
  }
  return harness;
}

// Degraded-preview fixture: status lands in PREVIEW_FAILURES, so compoundReviewEligible
// is false regardless of view mode or dirty state — the separate acknowledgements must
// keep rendering.
async function startHarnessWithFailedPreviewDraft() {
  const harness = await startHarness({
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const { controller, document, window } = harness;
  await reportPreviewStatus(window, controller, 'error');
  await document.getElementById('view-draft').dispatch('click');
  return harness;
}

test('exports the injectable faculty-console browser entry', () => {
  assert.equal(typeof startFacultyConsole, 'function');
  assert.match(
    appSource,
    /export function startFacultyConsole\s*\(\{[\s\S]*?tokenFactory\s*=\s*\(\)\s*=>\s*createReviewToken\(window\.crypto\)[\s\S]*?scheduleTimeout[\s\S]*?cancelTimeout[\s\S]*?openExternal[\s\S]*?\}\)/,
  );
});

test('session action history retains more than eight confirmed actions until Lock', () => {
  let actions = [];
  for (let index = 1; index <= 9; index += 1) {
    actions = appendSessionAction(actions, {
      key: `content:${index}`,
      message: `Confirmed repository action ${index}.`,
    });
  }
  assert.equal(actions.length, 9);
  assert.equal(actions[0].key, 'content:9');
  assert.equal(actions[8].key, 'content:1');
  assert.doesNotMatch(appSource, /sessionActions\s*=\s*\[[\s\S]{0,220}?\.slice\s*\(/,
    'the current-sitting ledger must not silently truncate confirmed writes');
});

test('uses an inert document root and one dedicated status region', () => {
  const appRoot = html.match(/<main\b[^>]*\bid="app"[^>]*>/i)?.[0];
  assert.ok(appRoot, 'Missing main application root');
  assert.doesNotMatch(appRoot, /aria-live/i, 'The whole application must not be live');
  assert.equal((html.match(/\brole="status"/g) || []).length, 1);
  assert.match(
    html,
    /<div\s+id="app-status"\s+class="sr-only"\s+role="status"\s+aria-live="polite"><\/div>/,
  );
  assert.match(html, /<script\s+type="module"\s+src="\.\/app\.mjs"><\/script>/);
  assert.doesNotMatch(html, /<script(?!\s+type="module"\s+src=)[^>]*>[\s\S]+?<\/script>/i);
});

test('creates one semantic queue, workspace, and persistent field labels', () => {
  for (const contract of [
    /renderSharedQueueStrip/,
    /renderItemHeader/,
    /renderViewSwitcher/,
    /renderWorkspaceSurface/,
    /renderAttestationRail/,
    /'aria-current'/,
    /el\('fieldset'/,
    /el\('legend'/,
  ]) assert.match(appSource, contract);

  for (const label of [
    'Faculty key',
    'Reviewer',
    'Search pages, tools, and questions',
    'Review item',
    'Item type',
    'Review status',
    'Category',
    'Review gate',
    'Difficulty',
    'Question ID',
    'Question type',
    'Relational subtype',
    'Competencies',
    'High yield',
    'Source pages',
    'Learning link label',
    'Learning link href',
    'Question stem',
    'Option A text',
    'Option B text',
    'Option C text',
    'Option D text',
    'Correct answer',
    'Trap name',
    'Corrective trap note',
    'Rationale',
    'Teaching pearl',
    'Evidence anchor',
    'Tier-two question',
    'Tier-two rationale',
    'Changed fields',
    'Safety issues',
    'I verified the clinical answer and rationale.',
    'I verified the item against the named library page(s) and evidence anchor.',
    'I verified that the vignette is an original fictional composite with no PHI.',
  ]) assert.ok(appSource.includes(label), `Missing persistent label: ${label}`);

  assert.match(appSource, /configured server-side \(ATTESTER_NAME\)/);
  assert.match(appSource, /Revert/);
  assert.match(appSource, /Save draft/);
  assert.match(appSource, /Attest this question/);
  assert.match(appSource, /Review[^\n]+Resolve[^\n]+Confirm/);
  assert.match(appSource, /Ready|Warning|Blocked/);
  assert.doesNotMatch(appSource, /role:\s*'tablist'/);
  assert.doesNotMatch(appSource, /function renderTabNavigation|function renderBatchSummary|function renderBatchConfirmation/);
  assert.doesNotMatch(appSource, /Attest selected green drafts|Mark reviewed & next|queue checkbox|green batch/i);
  // assessBatch left this ban 2026-08-11: the accepted batch design (2026-08-04 spec,
  // section B) has the client surface the server's own batch verdict in the tray. The
  // remaining identifiers still pin OUT the rejected "attest all green" design.
  assert.doesNotMatch(appSource, /\blegacyBatchEligible\b|\breviewedInSession\b|\bbatchConfirmation\b/);
  assert.match(appSource, /\bderiveBatchEligibility\b/);
  assert.match(appSource, /\bassessBatch\b/);
  assert.doesNotMatch(appSource, /function attestWarning\b|function attestBatch\b|function sameAttestationEntries\b/);
  assert.doesNotMatch(appSource, /\bstate\.batch\b|function selectedBatchQuestions\b|function safeBatchAssessment\b|function openBatchConfirmation\b/);
});

test('renders repository text without HTML parsing sinks', () => {
  assert.doesNotMatch(appSource, /\.innerHTML\s*=/);
  assert.doesNotMatch(appSource, /insertAdjacentHTML|document\.write\s*\(/);
  assert.match(appSource, /document\.createTextNode/);
  assert.match(appSource, /replaceChildren/);
  assert.doesNotMatch(appSource, /Evidence verified/i);
});

test('keeps the shared key in session storage and request headers only', () => {
  assert.match(appSource, /sessionStorage\.getItem\(KEY_STORAGE\)/);
  assert.match(appSource, /sessionStorage\.setItem\(KEY_STORAGE,/);
  assert.match(appSource, /'x-faculty-key'/);
  assert.doesNotMatch(appSource, /localStorage|document\.cookie/);
  assert.doesNotMatch(appSource, /JSON\.stringify\(\{[\s\S]{0,300}?\bkey\s*:/);
});

test('guards unsaved work and reserves the global shortcut for Ctrl or Command S', () => {
  assert.match(appSource, /function hasAnyUnsavedChanges\(\)/);
  assert.match(appSource, /function hasAnyUnsavedChanges\(\)\s*{\s*return hasUnsavedChanges\(\);\s*}/);
  assert.match(appSource, /addEventListener\('beforeunload'/);
  assert.match(appSource, /if \(!hasAnyUnsavedChanges\(\)\) return/);
  assert.match(appSource, /event\.preventDefault\(\)/);
  assert.match(appSource, /event\.returnValue\s*=\s*''/);
  assert.match(appSource, /\(event\.metaKey\s*\|\|\s*event\.ctrlKey\)/);
  assert.match(appSource, /event\.key\.toLowerCase\(\)\s*===\s*'s'/);
  // 'r' (2026-08-12 efficiency pass, Task 4) is the second deliberate letter
  // shortcut: it toggles #review-compound, copying this same guard structure
  // (target tag checks, modifier checks, an aria-keyshortcuts gate). The existing
  // 'a' shortcut (#attest-current-item) does not appear here because it is written
  // as `!== 'a'` rather than `=== 'a'` — this assertion is a sprawl guard against a
  // THIRD, undeliberate bare-letter global shortcut, not a claim that only one
  // letter shortcut exists in the file.
  const letterShortcuts = [...appSource.matchAll(/key\.toLowerCase\(\)\s*===\s*'([a-z])'/g)]
    .map(match => match[1]);
  assert.deepEqual(letterShortcuts, ['s', 'r']);
  assert.match(appSource, /Save draft/);
  assert.match(appSource, /Discard/);
  assert.match(appSource, /Cancel/);
  assert.doesNotMatch(appSource, /\bcontentChanges\b|\bcommitContent\b|\btoggleContent\b/);
  assert.doesNotMatch(appSource, /Mark reviewed|Save content reviews|Committing content reviews/i);
});

test('uses the approved clinical workbench layout and accessible primary contrast', () => {
  const primary = html.match(/--primary:\s*(#[0-9a-f]{6})/i)?.[1];
  const primaryText = html.match(/--primary-text:\s*(#[0-9a-f]{6})/i)?.[1];
  assert.equal(primary?.toLowerCase(), '#3f5c45');
  assert.equal(primaryText?.toLowerCase(), '#ffffff');
  assert.ok(contrastRatio(primary, primaryText) >= 4.5);

  assert.match(
    html.replace(/\s+/g, ' '),
    /grid-template-columns:\s*minmax\(0,\s*7fr\)\s+minmax\(280px,\s*3fr\)/,
  );
  assert.match(html, /@media\s*\(max-width:\s*900px\)/);
  assert.match(html, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  for (const className of [
    'queue-strip',
    'queue-primary',
    'queue-filters',
    'workspace',
    'preview-column',
    'preview-shell',
    'view-switcher',
    'signoff-rail',
    'rail-step',
  ]) assert.match(html, new RegExp(`\\.${className}\\b`));
  assert.match(html, /textarea/);
  assert.match(html, /\.data-text\s*\{[^}]*overflow-wrap:\s*anywhere/s);
  assert.match(html, /\.modal-panel\s*\{[^}]*position:\s*fixed/s);
  assert.match(html, /\.modal-panel\s*\{[^}]*100vmax/s);
  assert.match(html, /\.tier-cardinality-actions/);
  assert.doesNotMatch(html, /linear-gradient|radial-gradient|@keyframes/);
  assert.doesNotMatch(html, /\.tab-nav\b|\.batch-summary\b|\.content-list\b|\.queue-row\b/);
});

test('normalizes, filters, and counts the shared review queue', () => {
  const server = {
    items: [
      {
        slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed',
        risk: { kind: 'clinical', level: 'high' },
      },
      {
        slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'reviewed',
        risk: { kind: 'local-policy', level: 'moderate' },
      },
    ],
    qbank: [
      validDomQuestion({ id: 'qb_moo_003', evidence: 'anchor-only phrase' }),
      validDomQuestion({ id: 'qb_moo_001', pages: ['unique-page.md'] }),
    ],
  };
  const items = normalizeReviewItems(server);

  assert.deepEqual(items.map(item => item.key), [
    'page:t_mood.md',
    'tool:mse.html',
    'question:qb_moo_001',
    'question:qb_moo_003',
  ]);
  assert.deepEqual(items.find(item => item.key === 'page:t_mood.md').risk,
    { kind: 'clinical', level: 'high' });
  assert.deepEqual(items.find(item => item.key === 'tool:mse.html').risk,
    { kind: 'local-policy', level: 'moderate' });
  // Questions carry no ledger risk; normalization never invents one.
  assert.equal(items.find(item => item.key === 'question:qb_moo_001').risk, null);
  assert.deepEqual(filterReviewItems(items, {
    search: 'anchor-only', type: 'all', status: 'needs-review',
    category: 'all', gate: 'all', difficulty: 'all',
  }).map(item => item.key), ['question:qb_moo_003']);
  // Free-text search finds a content item by its risk kind — in the raw ledger form
  // and in the space-separated form a reviewer actually reads on screen.
  assert.deepEqual(filterReviewItems(items, {
    search: 'clinical', type: 'all', status: 'all',
    category: 'all', gate: 'all', difficulty: 'all',
  }).map(item => item.key), ['page:t_mood.md']);
  assert.deepEqual(filterReviewItems(items, {
    search: 'local policy', type: 'all', status: 'all',
    category: 'all', gate: 'all', difficulty: 'all',
  }).map(item => item.key), ['tool:mse.html']);
  assert.deepEqual(deriveReviewCounts(items), {
    total: 4, needsReview: 3, complete: 1, page: 1, tool: 1, question: 2,
    essentialTotal: 0, essentialNeedsReview: 0,
  });
});

test('isValidReopenReason accepts 1-240 trimmed characters and rejects empty, whitespace-only, or oversized input', () => {
  assert.equal(isValidReopenReason('Needs another look.'), true);
  assert.equal(isValidReopenReason('a'), true);
  assert.equal(isValidReopenReason('a'.repeat(240)), true);
  assert.equal(isValidReopenReason(`  ${'a'.repeat(240)}  `), true,
    'surrounding whitespace does not count toward the 240-character limit');
  assert.equal(isValidReopenReason(''), false);
  assert.equal(isValidReopenReason('   '), false);
  assert.equal(isValidReopenReason('a'.repeat(241)), false);
  assert.equal(isValidReopenReason(undefined), false);
  assert.equal(isValidReopenReason(null), false);
  assert.equal(isValidReopenReason(42), false);
});

test('renders one ordered queue for pages, tools, and questions', async () => {
  const { controller, document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
        { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'reviewed' },
      ],
      questions: [validDomQuestion()],
    })),
  });

  assert.deepEqual(controller.state.reviewItems.map(item => item.key), [
    'page:t_mood.md', 'tool:mse.html', 'question:qb_moo_902',
  ]);
  for (const id of [
    'review-item-selector',
    'previous-review-item',
    'next-review-item',
    'review-type-filter',
    'review-status-filter',
    'question-filter-disclosure',
    'review-workspace',
    'attestation-rail',
  ]) assert.ok(document.getElementById(id), `Missing unified-shell control ${id}`);

  assert.equal(document.getElementById('tab-qbank'), null);
  assert.equal(document.getElementById('mark-all-content'), null);
  assert.equal(document.elements().some(element => (
    element.getAttribute('role') === 'tablist'
  )), false);
  assert.equal(document.elements().some(element => (
    (element.getAttribute('id') || '').startsWith('batch-')
  )), false);
  assert.doesNotMatch(document.app.textContent, /Attest selected green drafts/);
});

test('shows the selected item identity, type, saved status, view, and question revision', async () => {
  const { controller, document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
        { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'reviewed' },
      ],
      questions: [validDomQuestion()],
    })),
  });

  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
  assert.equal(document.getElementById('selected-item-title').textContent, 'Mood disorders');
  assert.equal(document.getElementById('selected-item-identity').textContent, 't_mood.md');
  assert.match(document.getElementById('selected-item-type').textContent, /Page/);
  assert.match(document.getElementById('selected-item-status').textContent, /Not reviewed/);
  assert.match(document.getElementById('selected-item-view').textContent, /Live deploy/);
  assert.equal(document.getElementById('selected-item-revision'), null);

  const selector = document.getElementById('review-item-selector');
  selector.value = 'question:qb_moo_902';
  await selector.dispatch('change');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902');
  assert.equal(controller.state.selectedId, 'qb_moo_902');
  assert.equal(document.getElementById('selected-item-title').textContent, 'qb_moo_902');
  assert.equal(document.getElementById('selected-item-identity').textContent, 'qb_moo_902');
  assert.match(document.getElementById('selected-item-type').textContent, /Question/);
  assert.match(document.getElementById('selected-item-status').textContent, /Draft/);
  assert.match(document.getElementById('selected-item-view').textContent, /Live deploy/);
  assert.match(
    document.getElementById('selected-item-revision').textContent,
    new RegExp(validDomQuestion().revision),
  );
});

test('uses visible filtered order for Previous and Next without wrapping', async () => {
  const questions = [
    validDomQuestion({ id: 'qb_moo_901', revision: testRevision('queue-first') }),
    validDomQuestion({ id: 'qb_moo_902', revision: testRevision('queue-second') }),
  ];
  const { controller, document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      questions,
      items: [{ slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' }],
    })),
  });

  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
  assert.equal(document.getElementById('previous-review-item').disabled, true);
  await document.getElementById('next-review-item').dispatch('click');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_901');
  await document.getElementById('next-review-item').dispatch('click');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902');
  assert.equal(document.getElementById('next-review-item').disabled, true);
  await document.getElementById('next-review-item').dispatch('click');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902');
});

test('an empty filter result clears only the review selection and renders the empty workspace', async () => {
  const { controller, document } = await startHarness();
  const installedServer = controller.state.server;

  await setValue(document, 'review-search', 'no matching curriculum item');

  assert.equal(controller.state.selectedKey, null);
  assert.equal(controller.state.selectedId, null);
  assert.equal(controller.state.server, installedServer);
  assert.match(document.getElementById('selected-item-title').textContent, /No items match/);
  assert.match(document.getElementById('review-workspace').textContent, /No review surface/);
  assert.equal(document.getElementById('learner-preview-frame'), null);
});

test('successful loads retain only review holds that still normalize as complete', async () => {
  const heldKey = 'question:qb_moo_902';
  const page = { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' };
  let includeQuestion = true;
  let question = validDomQuestion({ status: 'attested' });
  const fetchImpl = async () => jsonResponse(serverState({
    items: [page],
    questions: includeQuestion ? [question] : [],
  }));
  const { controller } = await startHarness({ fetchImpl });

  controller.state.completedHoldKey = heldKey;
  assert.equal(await controller.load({ silent: true }), true);
  assert.equal(controller.state.completedHoldKey, heldKey);
  assert.equal(controller.state.selectedKey, heldKey);

  question = {
    ...question,
    status: 'draft',
    revision: testRevision('existing-hold-became-incomplete'),
  };
  assert.equal(await controller.load({ silent: true }), true);
  assert.equal(controller.state.completedHoldKey, null);
  assert.equal(controller.state.selectedKey, heldKey);

  question = {
    ...question,
    status: 'attested',
    revision: testRevision('requested-complete-hold'),
  };
  assert.equal(await controller.load({ silent: true, completedHoldKey: heldKey }), true);
  assert.equal(controller.state.completedHoldKey, heldKey);
  assert.equal(controller.state.selectedKey, heldKey);

  question = {
    ...question,
    status: 'draft',
    revision: testRevision('requested-incomplete-hold'),
  };
  assert.equal(await controller.load({ silent: true, completedHoldKey: heldKey }), true);
  assert.equal(controller.state.completedHoldKey, null);
  assert.equal(controller.state.selectedKey, heldKey);

  controller.state.completedHoldKey = heldKey;
  includeQuestion = false;
  assert.equal(await controller.load({ silent: true }), true);
  assert.equal(controller.state.completedHoldKey, null);
  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
});

test('cancelling a dirty filter attempt preserves the completed hold and its Next path', async () => {
  const heldKey = 'question:qb_moo_902';
  const question = validDomQuestion({ status: 'attested' });
  const fetchImpl = async () => jsonResponse(serverState({
    items: [{ slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' }],
    questions: [question],
  }));
  const { controller, document } = await startHarness({ fetchImpl });
  controller.state.completedHoldKey = heldKey;
  assert.equal(await controller.load({ silent: true }), true);
  assert.equal(controller.state.selectedKey, heldKey);
  assert.equal(document.getElementById('next-review-item').textContent, 'Next item');
  assert.equal(document.getElementById('next-review-item').disabled, false);

  await document.getElementById('view-edit').dispatch('click');
  const frame = document.getElementById('learner-preview-frame');
  const frameWindow = frame.contentWindow;
  const localStem = 'Keep this completed hold while the dirty filter is cancelled?';
  await setValue(document, 'question-stem', localStem);

  const typeFilter = document.getElementById('review-type-filter');
  typeFilter.value = 'page';
  await typeFilter.dispatch('change');
  assert.ok(document.getElementById('unsaved-guard'));
  assert.equal(controller.state.completedHoldKey, heldKey);
  assert.equal(controller.state.selectedKey, heldKey);
  assert.equal(controller.state.editor.stem, localStem);
  assert.ok(document.getElementById('learner-preview-frame') === frame);
  assert.ok(document.getElementById('learner-preview-frame').contentWindow === frameWindow);

  await document.getElementById('unsaved-cancel').dispatch('click');
  assert.equal(controller.state.completedHoldKey, heldKey);
  assert.equal(controller.state.selectedKey, heldKey);
  assert.equal(controller.state.editor.stem, localStem);
  assert.equal(controller.state.queueFilters.type, 'all');
  assert.equal(document.getElementById('review-type-filter').value, 'all');
  assert.match(document.getElementById('review-item-selector').textContent, /qb_moo_902/);
  assert.equal(document.getElementById('next-review-item').textContent, 'Next item');
  assert.equal(document.getElementById('next-review-item').disabled, false);
  assert.equal(document.activeElement?.getAttribute('id'), 'review-type-filter');
  assert.ok(document.getElementById('learner-preview-frame') === frame);
  assert.ok(document.getElementById('learner-preview-frame').contentWindow === frameWindow);
});

test('retained question-filter refresh preserves disclosure, visible focus, and iframe identity', async () => {
  const { controller, document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      items: [{ slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' }],
      questions: [validDomQuestion()],
    })),
  });
  const disclosure = document.getElementById('question-filter-disclosure');
  disclosure.open = true;
  const frame = document.getElementById('learner-preview-frame');
  const frameWindow = frame.contentWindow;

  await setValue(document, 'filter-question-category', 'mood', 'change');

  const refreshedDisclosure = document.getElementById('question-filter-disclosure');
  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
  assert.equal(controller.state.queueFilters.category, 'mood');
  assert.equal(refreshedDisclosure.open, true);
  assert.equal(document.activeElement?.getAttribute('id'), 'filter-question-category');
  assert.equal(refreshedDisclosure.contains(document.activeElement), true);
  assert.ok(document.getElementById('learner-preview-frame') === frame);
  assert.ok(document.getElementById('learner-preview-frame').contentWindow === frameWindow);
});

test('targeted queue, reviewer, view, editor, and rail updates keep the learner iframe alive', async () => {
  const { controller, document } = await startHarness({
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const selector = document.getElementById('review-item-selector');
  selector.value = 'question:qb_moo_902';
  await selector.dispatch('change');
  const frame = document.getElementById('learner-preview-frame');
  const frameWindow = frame.contentWindow;

  // Attribution is server-derived and read-only in the shell.
  assert.equal(document.getElementById('reviewer-label').textContent, 'Joshua Moss, MD');
  assert.match(document.getElementById('rail-step-confirm').textContent,
    /Reviewer: Joshua Moss, MD/);
  await setValue(document, 'review-search', 'qb_moo_902');
  await document.getElementById('view-edit').dispatch('click');
  await setValue(document, 'question-stem', 'A targeted local edit. What is the diagnosis?');
  await setChecked(document, 'confirm-clinical');

  assert.equal(controller.state.reviewerLabel, 'Joshua Moss, MD');
  assert.equal(document.getElementById('learner-preview-frame'), frame);
  assert.equal(document.getElementById('learner-preview-frame').contentWindow, frameWindow);
  assert.match(document.getElementById('selected-item-view').textContent, /Edit question/);
});

test('Live deploy, Draft preview, and Edit question are the only mutually exclusive question views', async () => {
  const tier2 = {
    q: '<b>Which finding confirms the diagnosis?</b>',
    options: [
      { key: 'A', t: 'Sustained syndrome', c: true },
      { key: 'B', t: 'Fluctuating attention' },
      { key: 'C', t: 'Elevated energy' },
    ],
    why: 'The sustained syndrome is the tier-two discriminator.',
  };
  const exact = validDomQuestion({
    type: 'two-tier',
    stem: '<img src=x onerror=alert(1)> Exact saved stem?',
    options: [
      { key: 'A', t: 'Exact answer A', c: true },
      { key: 'B', t: 'Exact answer B', trap: { name: 'B trap', note: 'B correction' } },
      { key: 'C', t: 'Exact answer C', trap: { name: 'C trap', note: 'C correction' } },
      { key: 'D', t: 'Exact answer D', trap: { name: 'D trap', note: 'D correction' } },
    ],
    why: 'Exact rationale text.',
    pearl: 'Exact teaching pearl.',
    evidence: 'Exact evidence anchor.',
    pages: ['t_mood.md', '<script>source-page</script>'],
    link: { label: 'Exact learning link', href: '?page=t_mood.md' },
    tier2,
  });
  const { controller, document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({ question: exact })),
  });
  const frame = document.getElementById('learner-preview-frame');
  const frameWindow = frame.contentWindow;
  const viewButtons = document.findAll('button').filter(button => (
    (button.getAttribute('id') || '').startsWith('view-')
  ));
  assert.deepEqual(viewButtons.map(button => button.getAttribute('id')), [
    'view-live', 'view-draft', 'view-edit',
  ]);

  for (const [mode, label] of [
    ['live', 'Live deploy'],
    ['draft', 'Draft preview'],
    ['edit', 'Edit question'],
  ]) {
    await document.getElementById(`view-${mode}`).dispatch('click');
    assert.equal(controller.state.viewMode, mode);
    assert.equal(document.getElementById('selected-item-view').textContent, label);
    for (const candidate of ['live', 'draft', 'edit']) {
      assert.equal(
        document.getElementById(`view-${candidate}`).getAttribute('aria-pressed'),
        String(candidate === mode),
      );
      assert.equal(
        document.getElementById(`question-view-${candidate}`).getAttribute('hidden'),
        candidate === mode ? null : '',
      );
      assert.equal(
        document.getElementById(`question-view-${candidate}`).getAttribute('aria-labelledby'),
        `view-${candidate}`,
      );
    }
    assert.equal(document.getElementById('learner-preview-frame'), frame);
    assert.equal(document.getElementById('learner-preview-frame').contentWindow, frameWindow);
  }

  await document.getElementById('view-draft').dispatch('click');
  const draft = document.getElementById('question-view-draft');
  assert.equal(document.getElementById('draft-preview-title').textContent,
    'Saved Draft preview · Not deployed');
  for (const exactText of [
    exact.stem,
    ...exact.options.map(optionItem => optionItem.t),
    tier2.q,
    ...tier2.options.map(optionItem => optionItem.t),
    tier2.why,
    exact.why,
    exact.pearl,
    exact.evidence,
    ...exact.pages,
    exact.link.label,
    exact.link.href,
  ]) assert.match(draft.textContent, new RegExp(exactText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const draftElements = document.elements().filter(element => draft.contains(element));
  assert.equal(draftElements.filter(element => element.tagName === 'OL').length, 2);
  assert.equal(draftElements.filter(element => (
    element.tagName === 'STRONG' && element.textContent === 'Correct answer'
  )).length, 2);
  assert.equal(draft.contains(frame), false);
  assert.equal(draftElements.some(element => ['IFRAME', 'IMG', 'SCRIPT'].includes(element.tagName)), false);
});

test('the exact saved-revision receipt is explicit, Draft-only, and revoked by edit or reload', async () => {
  let current = validDomQuestion();
  const other = validDomQuestion({
    id: 'qb_moo_903',
    revision: testRevision('other-question'),
    stem: 'A different item must revoke the prior review receipt. What is the diagnosis?',
  });
  const { controller, document, window } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({ questions: [current, other] })),
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  // This test pins per-item receipt revocation for `current`, not Task 3's auto-advance
  // — seed `other` with its own already-matching receipt so it is never the next
  // unreceipted draft that checking `current`'s box below would jump to.
  controller.state.reviewedRevisions.set(other.id, other.revision);
  const id = current.id;
  const revision = current.revision;
  const frame = document.getElementById('learner-preview-frame');
  await frame.dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  assert.equal(controller.state.reviewedRevisions.has(id), false,
    'Preview readiness must never manufacture a saved-revision receipt.');
  await setChecked(document, 'review-live-preview');
  assert.equal(controller.state.reviewedRevisions.has(id), false,
    'Live review must remain separate from exact saved-revision review.');
  assert.equal(document.getElementById('review-saved-revision').disabled, true);

  // Clean, ready-preview, Draft view, zero dirty fields, revision matching the saved
  // question: this is exactly compoundReviewEligible's gate, so the receipt is now
  // recorded through #review-compound rather than the standalone box.
  await document.getElementById('view-draft').dispatch('click');
  assert.equal(document.getElementById('review-compound').disabled, false);
  await setChecked(document, 'review-compound');
  assert.equal(controller.state.reviewedRevisions.get(id), revision);
  assert.match(controller.state.reviewedRevisions.get(id), /^[0-9a-f]{64}$/);

  await document.getElementById('view-edit').dispatch('click');
  assert.equal(document.getElementById('review-saved-revision').disabled, true);
  await setValue(document, 'question-stem', 'An unsaved local stem must revoke the receipt?');
  assert.equal(controller.state.reviewedRevisions.has(id), false);
  await document.getElementById('view-draft').dispatch('click');
  assert.equal(document.getElementById('draft-preview-title').textContent,
    'Unsaved local preview · Not deployed');
  assert.match(document.getElementById('question-view-draft').textContent,
    /An unsaved local stem must revoke the receipt/);
  assert.equal(document.getElementById('review-saved-revision').disabled, true);

  // Revert restores a clean editor without leaving Draft view, so the item is
  // compound-eligible again the same way it was before the edit dirtied it.
  await document.getElementById('revert-question').dispatch('click');
  assert.equal(controller.state.reviewedRevisions.has(id), false);
  assert.equal(document.getElementById('review-compound').disabled, false);
  await setChecked(document, 'review-compound');
  assert.equal(controller.state.reviewedRevisions.get(id), revision);
  // Batch design (2026-08-04, section A): navigating to ANOTHER item no longer revokes
  // the receipt — it is anchored to the exact saved revision and self-invalidates the
  // moment that revision moves. Edit revocation is pinned above; save/reload revocation
  // below. Navigation persistence is what lets a reviewer accumulate a batch.
  await setValue(document, 'review-item-selector', 'question:qb_moo_903', 'change');
  assert.equal(controller.state.reviewedRevisions.get(id), revision);
  await setValue(document, 'review-item-selector', 'question:qb_moo_902', 'change');
  assert.equal(controller.state.reviewedRevisions.get(id), revision);
  current = { ...current, revision: testRevision('different-reloaded-revision') };
  assert.equal(await controller.load({ silent: true }), true);
  assert.equal(controller.state.original.revision, current.revision);
  assert.equal(controller.state.reviewedRevisions.has(id), false);
});

test('question rail requires separate Live and Draft proof and uses the exact unavailable acknowledgement', async () => {
  const readyHarness = await startHarness({
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const {
    controller: readyController,
    document: readyDocument,
    window: readyWindow,
  } = readyHarness;
  await readyDocument.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(readyWindow, readyController, 'ready');
  assert.match(readyDocument.getElementById('rail-step-review').textContent,
    /I reviewed the complete item in the learner view/);
  assert.match(readyDocument.getElementById('rail-step-review').textContent,
    /I reviewed this exact saved revision/);
  await setChecked(readyDocument, 'review-live-preview');
  assert.equal(readyDocument.getElementById('confirm-clinical').disabled, true);
  await confirmCurrentSavedDraft(readyDocument);
  assert.equal(readyDocument.getElementById('confirm-clinical').disabled, false);

  const fallbackHarness = await startHarness({
    tokenFactory: (() => {
      const tokens = ['c'.repeat(32), 'd'.repeat(32)];
      return () => tokens.shift();
    })(),
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const {
    controller: fallbackController,
    document: fallbackDocument,
    window: fallbackWindow,
  } = fallbackHarness;
  await reportPreviewStatus(fallbackWindow, fallbackController, 'error');
  await fallbackDocument.getElementById('retry-preview').dispatch('click');
  await reportPreviewStatus(fallbackWindow, fallbackController, 'error');
  assert.match(fallbackDocument.getElementById('rail-step-review').textContent,
    /The live question is unavailable; I reviewed the saved revision that will be deployed/);
  await setChecked(fallbackDocument, 'ack-live-unavailable');
  for (const id of ['confirm-clinical', 'confirm-evidence', 'confirm-originality']) {
    assert.equal(fallbackDocument.getElementById(id).disabled, true);
  }
  await confirmCurrentSavedDraft(fallbackDocument);
  for (const id of ['confirm-clinical', 'confirm-evidence', 'confirm-originality']) {
    await setChecked(fallbackDocument, id);
  }
  assert.equal(fallbackDocument.getElementById('attest-current-item').disabled, false);
});

test('editor mutation and Revert revoke review evidence without replacing the preview', async () => {
  const harness = await startHarness({
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const { controller, document, window } = harness;
  const preview = controller.state.preview;
  const frame = document.getElementById('learner-preview-frame');
  const frameWindow = frame.contentWindow;
  await frame.dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  await setChecked(document, 'review-live-preview');
  await document.getElementById('view-edit').dispatch('click');
  const previewToken = preview.request.token;
  const previewAttempt = controller.state.previewAttempt;
  const emptyChecks = {
    completeItemReviewed: false,
    liveReviewed: false,
    separateTabReviewed: false,
    liveUnavailableAcknowledged: false,
    accuracy: false,
    interactions: false,
  };
  const seedAllReviewEvidence = () => {
    Object.assign(controller.state.reviewChecks, {
      completeItemReviewed: true,
      liveReviewed: true,
      separateTabReviewed: true,
      liveUnavailableAcknowledged: true,
      accuracy: true,
      interactions: true,
    });
    controller.state.reviewedRevisions.set('qb_moo_902', validDomQuestion().revision);
    controller.state.confirmations.clinical = true;
  };
  const assertEvidenceRevokedAndPreviewPreserved = () => {
    assert.deepEqual(controller.state.reviewChecks, emptyChecks);
    assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), false);
    assert.equal(controller.state.confirmations.clinical, false);
    assert.equal(controller.state.preview, preview);
    assert.equal(controller.state.preview.request.token, previewToken);
    assert.equal(controller.state.preview.status, 'ready');
    assert.equal(controller.state.previewAttempt, previewAttempt);
    assert.ok(document.getElementById('learner-preview-frame') === frame);
    assert.ok(document.getElementById('learner-preview-frame').contentWindow === frameWindow);
  };

  seedAllReviewEvidence();
  await setValue(document, 'question-stem', 'A local editor mutation must revoke review evidence?');
  assertEvidenceRevokedAndPreviewPreserved();

  seedAllReviewEvidence();
  await document.getElementById('revert-question').dispatch('click');
  assertEvidenceRevokedAndPreviewPreserved();
});

test('preview selection and Retry create exact tokenized routes, fresh iframes, and strict sandbox policy', async () => {
  const tokens = ['0', '1', '2', '3'].map(value => value.repeat(32));
  let tokenIndex = 0;
  const { controller, document, window } = await startHarness({
    tokenFactory: () => tokens[tokenIndex++],
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
        { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'unreviewed' },
      ],
      questions: [validDomQuestion()],
    })),
  });

  const pagePreview = controller.state.preview;
  const pageFrame = document.getElementById('learner-preview-frame');
  assert.equal(pagePreview.request.url,
    `https://students.example/?page=t_mood.md&reviewKey=page%3At_mood.md&reviewToken=${tokens[0]}`);
  assert.equal(pageFrame.getAttribute('src'), pagePreview.request.url);
  assert.equal(pageFrame.getAttribute('sandbox'), 'allow-scripts allow-same-origin allow-forms');
  assert.equal(pageFrame.getAttribute('referrerpolicy'), 'no-referrer');
  assert.equal(pageFrame.getAttribute('title'), 'Live learner preview for Mood disorders');
  assert.doesNotMatch(pageFrame.getAttribute('sandbox'), /allow-(?:popups|downloads)/);
  assert.equal(pagePreview.frameWindow, pageFrame.contentWindow);
  assert.equal(window.timers.get(pagePreview.timerId).delay, 10_000);

  await pageFrame.dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  assert.equal(document.getElementById('learner-preview-frame'), pageFrame);
  assert.equal(document.getElementById('learner-preview-frame').contentWindow, pageFrame.contentWindow);
  await setChecked(document, 'review-complete-item');
  await setValue(document, 'review-search', 'mood');
  assert.equal(document.getElementById('learner-preview-frame'), pageFrame);
  assert.equal(document.getElementById('learner-preview-frame').contentWindow, pageFrame.contentWindow);
  assert.equal(controller.state.reviewChecks.completeItemReviewed, true);

  await setValue(document, 'review-search', '');
  await setValue(document, 'review-item-selector', 'tool:mse.html', 'change');
  const toolPreview = controller.state.preview;
  const toolFrame = document.getElementById('learner-preview-frame');
  assert.notEqual(toolFrame, pageFrame);
  assert.equal(toolPreview.attempt, 1);
  assert.equal(toolPreview.request.url,
    `https://students.example/?tool=mse.html&reviewKey=tool%3Amse.html&reviewToken=${tokens[1]}`);

  await setValue(document, 'review-item-selector', 'question:qb_moo_902', 'change');
  const questionPreview = controller.state.preview;
  const questionFrame = document.getElementById('learner-preview-frame');
  assert.notEqual(questionFrame, toolFrame);
  assert.equal(questionPreview.attempt, 1);
  assert.equal(questionPreview.request.url,
    `https://students.example/?tool=question-bank-practice.html&reviewItem=qb_moo_902&reviewKey=question%3Aqb_moo_902&reviewToken=${tokens[2]}`);

  await reportPreviewStatus(window, controller, 'error');
  const priorTimer = questionPreview.timerId;
  await document.getElementById('retry-preview').dispatch('click');
  const retryPreview = controller.state.preview;
  const retryFrame = document.getElementById('learner-preview-frame');
  assert.equal(retryPreview.attempt, 2);
  assert.equal(retryPreview.request.token, tokens[3]);
  assert.notEqual(retryPreview.request.url, questionPreview.request.url);
  assert.notEqual(retryFrame, questionFrame);
  assert.notEqual(retryPreview.timerId, priorTimer);
  assert.equal(window.timers.get(retryPreview.timerId).delay, 10_000);
});

test('preview iframe load, timeout, and error become honest focusable fallback states', async () => {
  const tokens = ['4', '5', '6'].map(value => value.repeat(32));
  let tokenIndex = 0;
  const { controller, document, window } = await startHarness({
    tokenFactory: () => tokens[tokenIndex++],
    fetchImpl: async () => jsonResponse(serverState({ items: [], questions: [validDomQuestion()] })),
  });

  const noLoad = controller.state.preview;
  const noLoadFrame = document.getElementById('learner-preview-frame');
  await document.getElementById('view-edit').dispatch('click');
  assert.equal(document.getElementById('question-view-live').getAttribute('hidden'), '');
  runPreviewTimer(window, noLoad);
  assert.equal(noLoad.status, 'frame_failure');
  assert.match(document.getElementById('preview-status').textContent,
    /Network or embedded-preview failure/);
  assert.match(document.getElementById('preview-status').textContent,
    /did not load reliably, or it changed or reloaded after verification/);
  assert.equal(document.getElementById('preview-status').getAttribute('tabindex'), '-1');
  assert.equal(document.activeElement?.getAttribute('id'), 'preview-status');
  // Step D (2026-08-04 batch design, carried from #310): the timeout fired while Edit
  // was active, so the failure is recorded and announced but the reviewer's view is
  // LEFT ALONE — no forced flip back to Live, no acknowledgement wipe mid-work. The
  // protocol_unavailable stage below runs from the Live view and keeps proving that the
  // reset still happens when nobody is mid-edit.
  assert.equal(document.getElementById('question-view-live').getAttribute('hidden'), '');
  assert.equal(document.getElementById('question-view-edit').getAttribute('hidden'), null);
  await document.getElementById('view-live').dispatch('click');
  assert.equal(document.getElementById('question-view-live').getAttribute('hidden'), null);
  assert.equal(document.getElementById('ack-live-unavailable').disabled, true);

  await document.getElementById('retry-preview').dispatch('click');
  const loadedWithoutProtocol = controller.state.preview;
  const loadedFrame = document.getElementById('learner-preview-frame');
  assert.equal(loadedWithoutProtocol.request.token, tokens[1]);
  assert.notEqual(loadedFrame, noLoadFrame);
  await loadedFrame.dispatch('load');
  assert.equal(loadedWithoutProtocol.frameLoaded, true);
  assert.equal(loadedWithoutProtocol.status, 'loading');
  runPreviewTimer(window, loadedWithoutProtocol);
  assert.equal(loadedWithoutProtocol.status, 'protocol_unavailable');
  assert.match(document.getElementById('preview-status').textContent,
    /Preview protocol unavailable/);
  assert.equal(document.activeElement?.getAttribute('id'), 'preview-status');
  assert.equal(document.getElementById('ack-live-unavailable').disabled, false);

  await document.getElementById('retry-preview').dispatch('click');
  const errored = controller.state.preview;
  const erroredFrame = document.getElementById('learner-preview-frame');
  assert.equal(errored.request.token, tokens[2]);
  assert.notEqual(erroredFrame, loadedFrame);
  const errorTimer = errored.timerId;
  await erroredFrame.dispatch('error');
  assert.equal(errored.status, 'frame_failure');
  assert.equal(window.timers.has(errorTimer), false);
  assert.match(document.getElementById('preview-status').textContent,
    /Network or embedded-preview failure/);
  assert.equal(document.getElementById('ack-live-unavailable').disabled, false);
});

test('preview spoofing and stale messages remain Loading until the current typed proof or timeout', async () => {
  const tokens = ['7', '8'].map(value => value.repeat(32));
  let tokenIndex = 0;
  const { controller, document, window } = await startHarness({
    tokenFactory: () => tokens[tokenIndex++],
    fetchImpl: async () => jsonResponse(serverState({
      items: [{ slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' }],
      questions: [validDomQuestion()],
    })),
  });
  const prior = controller.state.preview;
  const priorFrame = document.getElementById('learner-preview-frame');
  const priorTimer = window.timers.get(prior.timerId);

  await setValue(document, 'review-item-selector', 'question:qb_moo_902', 'change');
  const current = controller.state.preview;
  const currentFrame = document.getElementById('learner-preview-frame');
  priorTimer.callback();
  await priorFrame.dispatch('load');
  await priorFrame.dispatch('error');
  assert.equal(current.status, 'loading');
  assert.ok(window.timers.has(current.timerId));
  await currentFrame.dispatch('load');

  const candidates = [
    previewStatusEvent(current, 'ready', { event: { origin: 'https://evil.example' } }),
    previewStatusEvent(current, 'ready', { event: { source: priorFrame.contentWindow } }),
    previewStatusEvent(current, 'ready', { data: { reviewKey: 'question:qb_other_001' } }),
    previewStatusEvent(current, 'ready', { data: { reviewToken: 'f'.repeat(32) } }),
    previewStatusEvent(current, 'ready', { data: { surface: 'page' } }),
    previewStatusEvent(current, 'ready', { data: { extra: 'reject this shape' } }),
    previewStatusEvent(prior, 'ready'),
  ];
  for (const candidate of candidates) {
    await window.dispatch('message', candidate);
    assert.equal(current.status, 'loading');
    assert.ok(window.timers.has(current.timerId));
    assert.match(document.getElementById('preview-status').textContent, /Loading/);
  }

  runPreviewTimer(window, current);
  assert.equal(current.status, 'protocol_unavailable');
  assert.equal(controller.state.reviewChecks.liveReviewed, false);
});

test('preview Ready preserves its browsing context and later status or navigation revokes review evidence', async () => {
  const tokens = ['9', 'a', 'b'].map(value => value.repeat(32));
  let tokenIndex = 0;
  const { controller, document, window } = await startHarness({
    tokenFactory: () => tokens[tokenIndex++],
    fetchImpl: async () => jsonResponse(serverState({ items: [], questions: [validDomQuestion()] })),
  });

  const preview = controller.state.preview;
  const timerId = preview.timerId;
  const frame = document.getElementById('learner-preview-frame');
  const frameWindow = frame.contentWindow;
  await frame.dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  assert.equal(preview.status, 'ready');
  assert.equal(window.timers.has(timerId), false);
  assert.equal(document.getElementById('learner-preview-frame'), frame);
  assert.equal(document.getElementById('learner-preview-frame').contentWindow, frameWindow);
  assert.match(document.getElementById('preview-status').textContent, /Ready/);

  await setChecked(document, 'review-live-preview');
  assert.equal(controller.state.reviewChecks.liveReviewed, true);
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), false);
  await confirmCurrentSavedDraft(document);
  assert.equal(controller.state.reviewedRevisions.get('qb_moo_902'), validDomQuestion().revision);
  await reportPreviewStatus(window, controller, 'ready');
  assert.equal(controller.state.reviewChecks.liveReviewed, true,
    'A duplicate Ready must not erase valid review evidence.');
  assert.equal(document.getElementById('learner-preview-frame'), frame);

  await reportPreviewStatus(window, controller, 'error');
  assert.equal(preview.status, 'error');
  assert.equal(controller.state.reviewChecks.liveReviewed, false);
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), false);
  assert.equal(document.getElementById('attest-current-item').disabled, true);

  await document.getElementById('retry-preview').dispatch('click');
  const notFoundRetry = controller.state.preview;
  const notFoundFrame = document.getElementById('learner-preview-frame');
  await notFoundFrame.dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  await setChecked(document, 'review-live-preview');
  await confirmCurrentSavedDraft(document);
  await reportPreviewStatus(window, controller, 'not_found');
  assert.equal(notFoundRetry.status, 'not_found');
  assert.equal(controller.state.reviewChecks.liveReviewed, false);
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), false);

  await document.getElementById('retry-preview').dispatch('click');
  const navigationRetry = controller.state.preview;
  const navigationFrame = document.getElementById('learner-preview-frame');
  await navigationFrame.dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  await setChecked(document, 'review-live-preview');
  await confirmCurrentSavedDraft(document);
  await navigationFrame.dispatch('load');
  assert.equal(navigationRetry.status, 'frame_failure');
  assert.equal(controller.state.reviewChecks.liveReviewed, false);
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), false);
  assert.equal(document.getElementById('attest-current-item').disabled, true);
});

// The learner page reports a failed fetch as soon as it happens, which can be before the frame's
// own load event (the last stylesheet or font). That first load used to be read as a reload: Error
// became "Network or embedded-preview failure" and whatever the reviewer had ticked was cleared.
test('an Error or Not found reported before the first load stands, and a later load still revokes', async () => {
  const { controller, document, window } = await startHarness({
    tokenFactory: () => 'c'.repeat(32),
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
        { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'unreviewed' },
      ],
      questions: [],
    })),
  });

  for (const [key, status, label] of [
    ['page:t_mood.md', 'error', /Error/],
    ['tool:mse.html', 'not_found', /Not found/],
  ]) {
    await setValue(document, 'review-item-selector', key, 'change');
    const preview = controller.state.preview;
    const frame = document.getElementById('learner-preview-frame');
    await reportPreviewStatus(window, controller, status);
    assert.equal(preview.loadCount, 0);
    await document.getElementById('open-full-page').dispatch('click');
    await setChecked(document, 'review-separate-tab');

    await frame.dispatch('load');
    assert.equal(preview.status, status, `The page's own first load must not replace ${status}.`);
    assert.match(document.getElementById('preview-status').textContent, label);
    assert.equal(controller.state.reviewChecks.separateTabReviewed, true);

    await frame.dispatch('load');
    assert.equal(preview.status, 'frame_failure', 'A second load is a change, whatever was reported.');
    assert.equal(controller.state.reviewChecks.separateTabReviewed, false);
  }
});

// Final-review fix wave (2026-08-12), Fix 2 (the ledgered OPEN QUESTION, ruled
// fix-in-PR): a reviewer who receipts a draft, auto-advances, then navigates BACK to
// the receipted item must not lose that receipt (and thereby its batch enrollment)
// merely because the re-selected item's preview reports ready again.
// handlePreviewStatus's receipt clear is narrowed to preserve a question receipt
// specifically on a 'ready' re-report, not on every preview-status message — the
// governance test above pins that failure transitions still revoke.
test('navigating back to a receipted draft and its preview reporting ready again preserves the receipt and batch enrollment', async () => {
  const harness = await startHarnessWithTwoReadyDrafts(); // q1 selected & ready; q2 untouched
  const { controller, document, window } = harness;
  await setChecked(document, 'review-compound'); // receipts q1, auto-enrolls it, advances to q2
  assert.equal(controller.state.selectedKey, 'question:qb_moo_903', 'advanced past q1');
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), true);
  assert.equal(controller.state.batchSelection.has('qb_moo_902'), true);

  // Navigate back to q1 — a clean, un-dirtied item switch, so no guard raises.
  await setValue(document, 'review-item-selector', 'question:qb_moo_902', 'change');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902');
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), true,
    'the plain item switch already preserves the receipt (pre-existing behavior)');

  // Its preview reloads and reports ready again, same as it would the first time.
  await document.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');

  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), true,
    'the receipt survives a ready re-report on navigating back');
  assert.equal(controller.state.batchSelection.has('qb_moo_902'), true,
    'batch enrollment survives along with the receipt');
  assert.equal(controller.state.reviewChecks.liveReviewed, false,
    'the live-preview acknowledgement itself still resets — only the receipt is preserved');
});

test('preview fallback gates question Retry and opens only clean page or tool routes externally', async () => {
  const questionTokens = ['b', 'c'].map(value => value.repeat(32));
  let questionTokenIndex = 0;
  const questionHarness = await startHarness({
    tokenFactory: () => questionTokens[questionTokenIndex++],
    fetchImpl: async () => jsonResponse(serverState({ items: [], questions: [validDomQuestion()] })),
  });
  const { controller: questionController, document: questionDocument, window: questionWindow } = questionHarness;

  await reportPreviewStatus(questionWindow, questionController, 'error');
  assert.equal(questionDocument.getElementById('ack-live-unavailable').disabled, true);
  assert.equal(questionDocument.getElementById('open-full-page'), null);
  assert.equal(questionDocument.getElementById('review-separate-tab'), null);
  await questionDocument.getElementById('retry-preview').dispatch('click');
  await reportPreviewStatus(questionWindow, questionController, 'error');
  assert.equal(questionDocument.getElementById('ack-live-unavailable').disabled, false);
  await confirmCurrentSavedDraft(questionDocument);
  await setChecked(questionDocument, 'ack-live-unavailable');
  for (const id of ['confirm-clinical', 'confirm-evidence', 'confirm-originality']) {
    await setChecked(questionDocument, id);
  }
  assert.equal(questionDocument.getElementById('attest-current-item').disabled, false);

  const notFoundHarness = await startHarness({
    tokenFactory: () => 'd'.repeat(32),
    fetchImpl: async () => jsonResponse(serverState({ items: [], questions: [validDomQuestion()] })),
  });
  await reportPreviewStatus(notFoundHarness.window, notFoundHarness.controller, 'not_found');
  assert.equal(notFoundHarness.document.getElementById('ack-live-unavailable').disabled, false,
    'Exact Question Not found can use the deployment-lag acknowledgement on attempt one.');

  const externalCalls = [];
  const contentTokens = ['e', 'f', '0'].map(value => value.repeat(32));
  let contentTokenIndex = 0;
  const contentHarness = await startHarness({
    tokenFactory: () => contentTokens[contentTokenIndex++],
    openExternal: (...args) => { externalCalls.push(args); },
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
        { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'unreviewed' },
      ],
      questions: [],
    })),
  });
  const { controller: contentController, document: contentDocument, window: contentWindow } = contentHarness;

  assert.equal(contentDocument.getElementById('review-separate-tab'), null);
  await reportPreviewStatus(contentWindow, contentController, 'error');
  assert.ok(contentDocument.getElementById('retry-preview'));
  assert.ok(contentDocument.getElementById('open-full-page'));
  assert.ok(contentDocument.getElementById('review-separate-tab'));
  assert.equal(contentDocument.getElementById('review-separate-tab').disabled, true);
  await contentDocument.getElementById('open-full-page').dispatch('click');
  assert.equal(contentDocument.getElementById('review-separate-tab').disabled, false);
  assert.deepEqual(externalCalls[0], [
    'https://students.example/?page=t_mood.md',
    '_blank',
    'noopener,noreferrer',
  ]);
  for (const [url] of externalCalls) {
    assert.equal(url.includes('reviewKey'), false);
    assert.equal(url.includes('reviewToken'), false);
    assert.equal(url.includes('faculty'), false);
    assert.equal(url.includes('test-faculty-key'), false);
  }
  await setChecked(contentDocument, 'review-separate-tab');
  await setChecked(contentDocument, 'review-content-accuracy');
  await setChecked(contentDocument, 'review-content-interactions');
  assert.equal(contentDocument.getElementById('attest-current-item').disabled, false);

  await contentDocument.getElementById('retry-preview').dispatch('click');
  const pageReadyFrame = contentDocument.getElementById('learner-preview-frame');
  await pageReadyFrame.dispatch('load');
  await reportPreviewStatus(contentWindow, contentController, 'ready');
  await setChecked(contentDocument, 'review-complete-item');
  await setChecked(contentDocument, 'review-content-accuracy');
  await setChecked(contentDocument, 'review-content-interactions');
  await reportPreviewStatus(contentWindow, contentController, 'not_found');
  assert.equal(contentController.state.reviewChecks.completeItemReviewed, false);
  assert.equal(contentController.state.reviewChecks.separateTabReviewed, false);
  assert.equal(contentController.state.reviewChecks.accuracy, false);
  assert.equal(contentController.state.reviewChecks.interactions, false);
  assert.equal(contentDocument.getElementById('attest-current-item').disabled, true);

  await setValue(contentDocument, 'review-item-selector', 'tool:mse.html', 'change');
  await reportPreviewStatus(contentWindow, contentController, 'error');
  await contentDocument.getElementById('open-full-page').dispatch('click');
  assert.deepEqual(externalCalls[1], [
    'https://students.example/?tool=mse.html',
    '_blank',
    'noopener,noreferrer',
  ]);
});

test('Ready page and tool previews retain a clean full-page access control without counting it as review', async () => {
  const externalCalls = [];
  const harness = await startHarness({
    openExternal: (...args) => { externalCalls.push(args); },
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
        { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'unreviewed' },
      ],
      questions: [],
    })),
  });
  const { controller, document } = harness;

  for (const [key, expectedUrl] of [
    ['page:t_mood.md', 'https://students.example/?page=t_mood.md'],
    ['tool:mse.html', 'https://students.example/?tool=mse.html'],
  ]) {
    if (controller.state.selectedKey !== key) {
      await setValue(document, 'review-item-selector', key, 'change');
    }
    await makeCurrentContentPreviewReady(harness);

    assert.equal(document.getElementById('preview-status-label').textContent, 'Ready');
    const openButton = document.getElementById('open-full-page');
    assert.ok(openButton, `Ready ${key} keeps the learner-surface action visible`);
    assert.equal(openButton.disabled, false);
    await openButton.dispatch('click');

    assert.deepEqual(externalCalls.at(-1), [expectedUrl, '_blank', 'noopener,noreferrer']);
    assert.equal(controller.state.reviewChecks.completeItemReviewed, false,
      'opening the learner surface is access, not proof that review was completed');
    assert.equal(document.getElementById('attest-current-item').disabled, false,
      'the existing one-press Ready path remains available');
  }

  for (const [url] of externalCalls) {
    assert.equal(url.includes('reviewKey'), false);
    assert.equal(url.includes('reviewToken'), false);
    assert.equal(url.includes('faculty'), false);
    assert.equal(url.includes('test-faculty-key'), false);
  }
});

test('terminal preview fallback revokes question evidence after a current-frame reload', async () => {
  const tokens = ['1', '2'].map(value => value.repeat(32));
  let tokenIndex = 0;
  const { controller, document, window } = await startHarness({
    tokenFactory: () => tokens[tokenIndex++],
    fetchImpl: async () => jsonResponse(serverState({ items: [], questions: [validDomQuestion()] })),
  });

  await reportPreviewStatus(window, controller, 'error');
  await document.getElementById('retry-preview').dispatch('click');
  const preview = controller.state.preview;
  const frame = document.getElementById('learner-preview-frame');
  const frameWindow = frame.contentWindow;
  const timerId = preview.timerId;
  await frame.dispatch('load');
  runPreviewTimer(window, preview);
  assert.equal(preview.status, 'protocol_unavailable');
  await confirmCurrentSavedDraft(document);
  await setChecked(document, 'ack-live-unavailable');
  for (const id of ['confirm-clinical', 'confirm-evidence', 'confirm-originality']) {
    await setChecked(document, id);
  }
  assert.equal(document.getElementById('attest-current-item').disabled, false);
  assert.equal(controller.state.reviewedRevisions.get('qb_moo_902'), validDomQuestion().revision);
  await document.getElementById('view-edit').dispatch('click');

  await frame.dispatch('load');

  assert.equal(preview.status, 'frame_failure');
  assert.equal(preview.timerId, null);
  assert.equal(window.timers.has(timerId), false);
  assert.equal(document.getElementById('learner-preview-frame'), frame);
  assert.equal(document.getElementById('learner-preview-frame').contentWindow, frameWindow);
  assert.deepEqual(controller.state.reviewChecks, {
    completeItemReviewed: false,
    liveReviewed: false,
    separateTabReviewed: false,
    liveUnavailableAcknowledged: false,
    accuracy: false,
    interactions: false,
  });
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), false);
  assert.equal(document.getElementById('attest-current-item').disabled, true);
  assert.equal(document.getElementById('question-view-live').getAttribute('hidden'), null);
  assert.equal(document.getElementById('selected-item-view').textContent, 'Live deploy');
  assert.equal(document.activeElement?.getAttribute('id'), 'preview-status');
  assert.match(document.getElementById('preview-status').textContent,
    /Network or embedded-preview failure/);
});

test('terminal preview fallback revokes question evidence on a late first load after timeout', async () => {
  const tokens = ['3', '4'].map(value => value.repeat(32));
  let tokenIndex = 0;
  const { controller, document, window } = await startHarness({
    tokenFactory: () => tokens[tokenIndex++],
    fetchImpl: async () => jsonResponse(serverState({ items: [], questions: [validDomQuestion()] })),
  });

  runPreviewTimer(window, controller.state.preview);
  await document.getElementById('retry-preview').dispatch('click');
  const preview = controller.state.preview;
  const frame = document.getElementById('learner-preview-frame');
  const timerId = preview.timerId;
  runPreviewTimer(window, preview);
  assert.equal(preview.status, 'frame_failure');
  assert.equal(preview.loadCount, 0);
  await confirmCurrentSavedDraft(document);
  await setChecked(document, 'ack-live-unavailable');
  assert.equal(controller.state.reviewChecks.liveUnavailableAcknowledged, true);
  assert.equal(controller.state.reviewedRevisions.get('qb_moo_902'), validDomQuestion().revision);
  await document.getElementById('view-edit').dispatch('click');

  await frame.dispatch('load');

  assert.equal(preview.status, 'frame_failure');
  assert.equal(preview.timerId, null);
  assert.equal(window.timers.has(timerId), false);
  assert.equal(document.getElementById('learner-preview-frame'), frame);
  assert.deepEqual(controller.state.reviewChecks, {
    completeItemReviewed: false,
    liveReviewed: false,
    separateTabReviewed: false,
    liveUnavailableAcknowledged: false,
    accuracy: false,
    interactions: false,
  });
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), false);
  assert.equal(document.getElementById('question-view-live').getAttribute('hidden'), null);
  assert.equal(document.activeElement?.getAttribute('id'), 'preview-status');
});

test('terminal preview fallback revokes page and tool checks after a current-frame error', async () => {
  const { controller, document, window } = await startHarness({
    tokenFactory: () => '5'.repeat(32),
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
        { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'unreviewed' },
      ],
      questions: [],
    })),
  });

  for (const [key, expectedType] of [
    ['page:t_mood.md', 'Page'],
    ['tool:mse.html', 'Tool'],
  ]) {
    await setValue(document, 'review-item-selector', key, 'change');
    const preview = controller.state.preview;
    const frame = document.getElementById('learner-preview-frame');
    const frameWindow = frame.contentWindow;
    await reportPreviewStatus(window, controller, 'not_found');
    await document.getElementById('open-full-page').dispatch('click');
    for (const id of [
      'review-separate-tab',
      'review-content-accuracy',
      'review-content-interactions',
    ]) {
      await setChecked(document, id);
    }
    assert.equal(document.getElementById('attest-current-item').disabled, false);

    await frame.dispatch('error');

    assert.equal(preview.status, 'frame_failure', `${expectedType} should record a frame failure.`);
    assert.equal(document.getElementById('learner-preview-frame'), frame);
    assert.equal(document.getElementById('learner-preview-frame').contentWindow, frameWindow);
    assert.deepEqual(controller.state.reviewChecks, {
      completeItemReviewed: false,
      liveReviewed: false,
      separateTabReviewed: false,
      liveUnavailableAcknowledged: false,
      accuracy: false,
      interactions: false,
    });
    assert.equal(document.getElementById('attest-current-item').disabled, true);
    assert.equal(document.activeElement?.getAttribute('id'), 'preview-status');
    assert.match(document.getElementById('preview-status').textContent,
      /Network or embedded-preview failure/);
  }
});

test('preview repository reload resets attempts and all review acknowledgements', async () => {
  const tokens = ['1', '2'].map(value => value.repeat(32));
  let tokenIndex = 0;
  const harness = await startHarness({
    tokenFactory: () => tokens[tokenIndex++],
    fetchImpl: async () => jsonResponse(serverState({ items: [], questions: [validDomQuestion()] })),
  });
  const { controller, document, window } = harness;
  const firstFrame = document.getElementById('learner-preview-frame');
  await firstFrame.dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  await setChecked(document, 'review-live-preview');
  await confirmCurrentSavedDraft(document);
  await setChecked(document, 'confirm-clinical');
  assert.equal(controller.state.reviewChecks.liveReviewed, true);
  assert.equal(controller.state.confirmations.clinical, true);

  assert.equal(await controller.load({ silent: true }), true);
  assert.equal(controller.state.preview.attempt, 1);
  assert.equal(controller.state.preview.request.token, tokens[1]);
  assert.equal(controller.state.preview.status, 'loading');
  assert.equal(controller.state.reviewChecks.liveReviewed, false);
  assert.equal(controller.state.confirmations.clinical, false);
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), false);
  assert.notEqual(document.getElementById('learner-preview-frame'), firstFrame);
});

test('preview save and conflict cancel the active load and clear preview acknowledgements', async () => {
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      return jsonResponse({
        error: { code: 'qbank.conflict', message: 'The saved question changed.' },
      }, { ok: false, status: 409 });
    }
    return jsonResponse(serverState({ items: [], questions: [validDomQuestion()] }));
  };
  const { controller, document, window } = await startHarness({
    tokenFactory: () => '3'.repeat(32),
    fetchImpl,
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const preview = controller.state.preview;
  const timerId = preview.timerId;
  assert.ok(window.timers.has(timerId));
  await setValue(document, 'question-stem', 'A changed saved Draft that will conflict?');

  await document.getElementById('save-draft').dispatch('click');
  await flushAsyncWork();

  assert.equal(window.timers.has(timerId), false);
  assert.equal(controller.state.preview, null);
  assert.equal(controller.state.previewAttempt, 0);
  assert.deepEqual(controller.state.reviewChecks, {
    completeItemReviewed: false,
    liveReviewed: false,
    separateTabReviewed: false,
    liveUnavailableAcknowledged: false,
    accuracy: false,
    interactions: false,
  });
  assert.ok(document.getElementById('qbank-conflict'));
  assert.equal(document.getElementById('learner-preview-frame'), null);
});

test('normalizes the learner base before installing state and preserves prior state on failure', async () => {
  let payload = serverState();
  payload.student = 'https://students.example/course/?old=1#fragment';
  const { controller, document } = await startHarness({
    fetchImpl: async () => jsonResponse(payload),
  });
  const installed = controller.state.server;
  assert.equal(installed.student, 'https://students.example/course/');

  payload = { ...serverState(), student: 'javascript:alert(1)' };
  assert.equal(await controller.load(), false);
  assert.equal(controller.state.server, installed);
  assert.match(document.app.textContent, /incomplete state/i);
});

test('an assessment exception renders a blocker and prevents confirmation', async () => {
  const harness = await startHarness({
    assessItemImpl: () => { throw new Error('synthetic assessor failure'); },
  });
  const { document } = harness;

  assert.match(document.app.textContent, /Automated checks could not run/);
  assert.match(document.getElementById('attestation-rail').textContent, /Blocked/);
  assert.equal(document.getElementById('confirm-clinical').disabled, true);
});

test('renders every v1 editor field safely and switches conditional question controls', async () => {
  const unsafe = '<img src=x onerror=alert(1)> What is the diagnosis?';
  const { controller, document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      question: validDomQuestion({
        stem: unsafe,
        v2: { reserved: '<script>not markup</script>' },
        systemNote: 'preserve me',
      }),
    })),
  });

  for (const id of [
    'question-id',
    'question-type',
    'question-category',
    'competency-dx',
    'question-difficulty',
    'question-high-yield',
    'question-pages',
    'question-link-label',
    'question-link-href',
    'question-stem',
    'option-A-text',
    'option-B-text',
    'option-C-text',
    'option-D-text',
    'correct-A',
    'correct-B',
    'correct-C',
    'correct-D',
    'option-B-trap-name',
    'option-B-trap-note',
    'question-why',
    'question-pearl',
    'question-evidence',
    'changed-fields',
    'safety-issues',
  ]) assert.ok(document.getElementById(id), `Missing editor control ${id}`);

  assert.equal(document.getElementById('question-id').readOnly, true);
  assert.equal(document.getElementById('option-A-key').readOnly, true);
  assert.equal(document.getElementById('correct-A').getAttribute('name'), 'correct-key');
  assert.equal(document.getElementById('option-A-trap-name'), null);
  assert.equal(document.getElementById('question-subtype'), null);
  assert.equal(document.getElementById('tier2-question'), null);
  assert.equal(document.findAll('img').length, 0);
  assert.equal(document.getElementById('question-stem').value, unsafe);
  assert.match(document.app.textContent, /Reserved v2 data is preserved and read-only/);

  await setValue(document, 'question-type', 'relational', 'change');
  assert.ok(document.getElementById('question-subtype'));
  assert.equal(document.getElementById('tier2-question'), null);
  assert.equal(controller.state.editor.type, 'relational');
  assert.equal(Object.hasOwn(controller.state.editor, 'tier2'), false);

  await setValue(document, 'question-type', 'two-tier', 'change');
  assert.equal(document.getElementById('question-subtype'), null);
  for (const id of [
    'tier2-question',
    'tier2-option-A-text',
    'tier2-option-B-text',
    'tier2-option-C-text',
    'tier2-option-D-text',
    'tier2-correct-A',
    'tier2-correct-B',
    'tier2-correct-C',
    'tier2-correct-D',
    'tier2-why',
  ]) assert.ok(document.getElementById(id), `Missing two-tier control ${id}`);
  assert.equal(Object.hasOwn(controller.state.editor, 'subtype'), false);

  await setChecked(document, 'correct-B');
  assert.equal(document.getElementById('option-B-trap-name'), null);
  assert.ok(document.getElementById('option-A-trap-name'));
  assert.equal(controller.state.editor.options.find(option => option.key === 'B').c, true);
  assert.equal(Object.hasOwn(
    controller.state.editor.options.find(option => option.key === 'A'),
    'c',
  ), false);
  assert.equal(controller.state.editor.v2.reserved, '<script>not markup</script>');
  assert.equal(controller.state.editor.systemNote, 'preserve me');

  await setValue(document, 'question-pages', 't_mood.md, psychopharm_primer.md\n t_mood.md');
  assert.deepEqual(controller.state.editor.pages, ['t_mood.md', 'psychopharm_primer.md']);
  await setChecked(document, 'competency-safety');
  assert.deepEqual(controller.state.editor.competency.sort(), ['dx', 'safety']);
});

test('stem-only edits preserve competency order and unknown nested link and trap metadata', async () => {
  const original = validDomQuestion({
    competency: ['safety', 'dx'],
    link: {
      label: 'Open Mood Disorders',
      href: '?page=t_mood.md',
      future: { provenance: 'preserve-link-metadata' },
    },
    options: validDomQuestion().options.map(optionItem => (
      optionItem.key === 'B'
        ? {
          ...optionItem,
          trap: {
            ...optionItem.trap,
            future: { reviewerHint: 'preserve-trap-metadata' },
          },
        }
        : optionItem
    )),
  });
  const { controller, document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({ question: original })),
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });

  await setValue(document, 'question-stem', 'A stem-only edit should preserve model order. What is the diagnosis?');
  assert.deepEqual(controller.state.editor.competency, ['safety', 'dx']);
  assert.deepEqual(controller.state.dirtyFields, ['stem']);
  assert.equal(controller.state.editor.link.future.provenance, 'preserve-link-metadata');
  assert.equal(
    controller.state.editor.options.find(optionItem => optionItem.key === 'B').trap.future.reviewerHint,
    'preserve-trap-metadata',
  );

  await setChecked(document, 'competency-pharm');
  assert.deepEqual(controller.state.editor.competency, ['safety', 'dx', 'pharm']);
});

test('three-option tier two round-trips and exposes explicit add and remove fourth controls', async () => {
  const tier2 = {
    q: 'Which finding best supports that diagnosis?',
    future: { sourceVersion: 'preserve-tier-metadata' },
    options: [
      { key: 'A', t: 'Sustained syndrome', c: true, future: { rank: 1 } },
      { key: 'B', t: 'Fluctuating attention', future: { rank: 2 } },
      { key: 'C', t: 'Elevated energy', future: { rank: 3 } },
    ],
    why: 'The duration and syndrome threshold distinguish the diagnosis.',
  };
  const { controller, document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      question: validDomQuestion({ type: 'two-tier', tier2 }),
    })),
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });

  assert.ok(document.getElementById('tier2-option-C-text'));
  assert.equal(Boolean(document.getElementById('tier2-option-D-text')), false);
  assert.ok(document.getElementById('add-tier2-option-d'));
  assert.equal(Boolean(document.getElementById('remove-tier2-option-d')), false);

  await setValue(document, 'tier2-option-B-text', 'Fluctuating attention and awareness');
  assert.equal(controller.state.editor.tier2.options.length, 3);
  assert.equal(controller.state.editor.tier2.future.sourceVersion, 'preserve-tier-metadata');
  assert.equal(controller.state.editor.tier2.options[1].future.rank, 2);

  await document.getElementById('add-tier2-option-d').dispatch('click');
  assert.equal(controller.state.editor.tier2.options.length, 4);
  assert.ok(document.getElementById('tier2-option-D-text'));
  assert.ok(document.getElementById('remove-tier2-option-d'));

  await setValue(document, 'tier2-option-D-text', 'A fourth explicit rationale option');
  await document.getElementById('remove-tier2-option-d').dispatch('click');
  assert.equal(controller.state.editor.tier2.options.length, 3);
  assert.equal(Boolean(document.getElementById('tier2-option-D-text')), false);
  assert.ok(document.getElementById('add-tier2-option-d'));
});

test('noncanonical three-option tier two preserves its actual keys when editing and adding the missing fourth', async () => {
  const tier2 = {
    q: 'Which finding best supports that diagnosis?',
    future: { sourceVersion: 'preserve-noncanonical-tier' },
    options: [
      { key: 'A', t: 'Sustained syndrome', future: { rank: 1 } },
      { key: 'B', t: 'Fluctuating attention', future: { rank: 2 } },
      { key: 'D', t: 'Threshold crossing', c: true, future: { rank: 4 } },
    ],
    why: 'The threshold-crossing finding distinguishes the diagnosis.',
  };
  const { controller, document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      question: validDomQuestion({ type: 'two-tier', tier2 }),
    })),
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });

  assert.deepEqual(controller.state.editor.tier2.options.map(optionItem => optionItem.key), ['A', 'B', 'D']);
  assert.ok(document.getElementById('tier2-option-D-text'));
  assert.equal(Boolean(document.getElementById('tier2-option-C-text')), false);
  assert.ok(document.getElementById('add-tier2-option-c'));

  await setValue(document, 'tier2-option-D-text', 'A revised threshold-crossing finding');
  assert.deepEqual(controller.state.editor.tier2.options.map(optionItem => optionItem.key), ['A', 'B', 'D']);
  assert.equal(controller.state.editor.tier2.options[2].future.rank, 4);
  assert.equal(controller.state.editor.tier2.options[2].c, true);
  assert.equal(controller.state.editor.tier2.future.sourceVersion, 'preserve-noncanonical-tier');

  await document.getElementById('add-tier2-option-c').dispatch('click');
  assert.deepEqual(controller.state.editor.tier2.options.map(optionItem => optionItem.key), ['A', 'B', 'D', 'C']);
  assert.equal(controller.state.editor.tier2.options.filter(optionItem => optionItem.key === 'D').length, 1);
  assert.ok(document.getElementById('tier2-option-C-text'));
  assert.ok(document.getElementById('remove-tier2-option-d'));

  await document.getElementById('remove-tier2-option-d').dispatch('click');
  assert.deepEqual(controller.state.editor.tier2.options.map(optionItem => optionItem.key), ['A', 'B', 'D']);
  assert.equal(controller.state.editor.tier2.options[2].c, true);
  assert.equal(Boolean(document.getElementById('tier2-option-C-text')), false);
  assert.ok(document.getElementById('add-tier2-option-c'));
});

test('rebuilds the candidate immediately, shows blockers before warnings, and marks dirty checks stale', async () => {
  const assessItemImpl = item => {
    const stem = typeof item?.stem === 'string' ? item.stem : '';
    const blockers = stem
      ? []
      : [{ code: 'required.stem', field: 'stem', message: 'Question stem is required.' }];
    const warnings = stem.includes('warning')
      ? [{ code: 'stem.synthetic_warning', field: 'stem', message: 'Review this synthetic warning.' }]
      : [];
    return {
      gate: blockers.length ? 'blocked' : warnings.length ? 'warning' : 'ready',
      blockers,
      warnings,
    };
  };
  const { controller, document, window, requests } = await startHarness({ assessItemImpl });
  controller.state.confirmations.clinical = true;

  await setValue(document, 'question-stem', '');
  assert.equal(requests.filter(request => request.options.method === 'POST').length, 0);
  assert.equal(controller.state.editor.stem, '');
  assert.deepEqual(controller.state.dirtyFields, ['stem']);
  assert.equal(controller.state.confirmations.clinical, false);
  assert.match(document.getElementById('changed-fields').textContent, /stem/);
  assert.match(document.getElementById('safety-issues').textContent, /Question stem is required/);
  assert.match(document.app.textContent, /Checks are local and stale until this draft is saved and reloaded/);
  assert.equal(document.getElementById('save-draft').disabled, true);
  const blockedStem = document.getElementById('question-stem');
  assert.equal(blockedStem.getAttribute('aria-invalid'), 'true');
  assert.deepEqual(attributeTokens(blockedStem, 'aria-describedby'), [
    'issue-blocked-required-stem-stem',
  ]);
  const blockerDescription = document.getElementById('issue-blocked-required-stem-stem');
  assert.equal(blockerDescription.tagName, 'LI');
  assert.equal(blockerDescription.textContent, 'stem: Question stem is required.');
  const blockerLink = document.links().find(link => (
    link.getAttribute('href') === '#question-stem'
  ));
  await blockerLink.dispatch('click');
  assert.equal(document.activeElement, blockedStem);
  const beforeUnload = await window.dispatch('beforeunload');
  assert.equal(beforeUnload.defaultPrevented, true);
  assert.equal(beforeUnload.returnValue, '');

  await setValue(document, 'question-stem', 'A warning question?');
  assert.equal(controller.state.localAssessment.gate, 'warning');
  assert.match(document.getElementById('safety-issues').textContent, /Review this synthetic warning/);
  assert.equal(document.getElementById('save-draft').disabled, false);
  assert.equal(document.getElementById('attest-current-item').disabled, true);
  assert.equal(document.links().some(link => link.getAttribute('href') === '#question-stem'), true);
  const warningStem = document.getElementById('question-stem');
  assert.equal(warningStem.getAttribute('aria-invalid'), null);
  assert.deepEqual(attributeTokens(warningStem, 'aria-describedby'), [
    'issue-warning-stem-synthetic_warning-stem',
  ]);
  assert.equal(
    document.getElementById('issue-warning-stem-synthetic_warning-stem').textContent,
    'stem: Review this synthetic warning.',
  );

  await document.getElementById('revert-question').dispatch('click');
  assert.deepEqual(controller.state.dirtyFields, []);
  assert.equal(document.getElementById('question-stem').value, validDomQuestion().stem);
  assert.equal(document.getElementById('question-stem').getAttribute('aria-invalid'), null);
  assert.deepEqual(attributeTokens(document.getElementById('question-stem'), 'aria-describedby'), []);
  assert.match(document.app.textContent, /Checks current for the saved repository version/);
});

test('input rerenders preserve the exact caret range and direction during mid-string edits', async () => {
  const { controller, document } = await startHarness({
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const stem = document.getElementById('question-stem');
  stem.value = `${stem.value.slice(0, 12)}carefully ${stem.value.slice(12)}`;
  stem.setSelectionRange(5, 17, 'backward');
  await stem.dispatch('input');

  const rerendered = document.getElementById('question-stem');
  assert.equal(controller.state.editor.stem.includes('carefully'), true);
  assert.equal(rerendered.selectionStart, 5);
  assert.equal(rerendered.selectionEnd, 17);
  assert.equal(rerendered.selectionDirection, 'backward');
});

test('dirty state takes sign-off precedence for an edited attested item', async () => {
  const { document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      question: validDomQuestion({ status: 'attested' }),
    })),
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  await setValue(document, 'review-status-filter', 'all', 'change');
  await setValue(document, 'review-item-selector', 'question:qb_moo_902', 'change');
  await setValue(document, 'question-stem', 'An attested item now has a local edit. What is the diagnosis?');

  assert.match(document.getElementById('rail-step-review').className, /current/);
  assert.doesNotMatch(document.getElementById('rail-step-confirm').className, /current/);
});

test('issue descriptions keep semantic IDs across rerenders when several issues share a field', async () => {
  const assessItemImpl = () => ({
    gate: 'blocked',
    blockers: [
      { code: 'stem.first', field: 'stem', message: 'First stem blocker.' },
      { code: 'stem.second', field: 'stem', message: 'Second stem blocker.' },
    ],
    warnings: [
      { code: 'stem.warning', field: 'stem', message: 'Stem warning.' },
      { code: 'stem.warning', field: 'stem', message: 'Second stem warning.' },
    ],
  });
  const { document } = await startHarness({ assessItemImpl });
  const issueLinks = document.links().filter(link => (
    link.getAttribute('href') === '#question-stem'
  ));
  const ids = issueLinks.map(link => link.parentNode.getAttribute('id'));
  assert.equal(issueLinks.length, 4);
  assert.deepEqual(ids, [
    'issue-blocked-stem-first-stem',
    'issue-blocked-stem-second-stem',
    'issue-warning-stem-warning-stem',
    'issue-warning-stem-warning-stem-2',
  ]);
  assert.equal(new Set(ids).size, 4);
  assert.deepEqual(attributeTokens(document.getElementById('question-stem'), 'aria-describedby'), ids);
  assert.equal(document.getElementById(ids[0]).textContent, 'stem: First stem blocker.');
  assert.equal(document.getElementById(ids[1]).textContent, 'stem: Second stem blocker.');
  assert.equal(document.getElementById(ids[2]).textContent, 'stem: Stem warning.');
  assert.equal(document.getElementById(ids[3]).textContent, 'stem: Second stem warning.');
  assert.equal(document.getElementById('question-stem').getAttribute('aria-invalid'), 'true');

  await setValue(document, 'question-stem', `${document.getElementById('question-stem').value} Updated`);
  const rerenderedIds = document.links()
    .filter(link => link.getAttribute('href') === '#question-stem')
    .map(link => link.parentNode.getAttribute('id'));
  assert.deepEqual(rerenderedIds, ids);
});

test('maps aggregate, option, tier-two, and global issues to purposeful visible targets', async () => {
  const item = validDomQuestion({
    type: 'two-tier',
    tier2: {
      q: 'Which finding best supports that answer?',
      options: [
        { key: 'A', t: 'Finding one', c: true },
        { key: 'B', t: 'Finding two' },
        { key: 'C', t: 'Finding three' },
      ],
      why: 'Finding one is the best discriminator.',
    },
  });
  const blockers = [
    { code: 'status.enum', field: 'status', message: 'Review the governed status.' },
    { code: 'item.retired', field: 'retired', message: 'This item is retired.' },
    { code: 'competency.count', field: 'competency', message: 'Choose competencies.' },
    { code: 'link.required', field: 'link', message: 'Provide a learning link.' },
    { code: 'options.count', field: 'options', message: 'Review the answer option set.' },
    { code: 'options.text', field: 'options.B.t', message: 'Option B needs text.' },
    { code: 'options.correct_flag', field: 'options.B.c', message: 'Review option B correctness.' },
    { code: 'options.trap', field: 'options.B.trap', message: 'Option B needs trap details.' },
    { code: 'tier2.required', field: 'tier2', message: 'Review tier-two reasoning.' },
    { code: 'tier2.options_count', field: 'tier2.options', message: 'Review tier-two options.' },
    { code: 'tier2.text', field: 'tier2.options.B.t', message: 'Tier-two option B needs text.' },
    { code: 'tier2.correct_flag', field: 'tier2.options.B.c', message: 'Review tier-two option B correctness.' },
    { code: 'tier2.why', field: 'tier2.why', message: 'Tier-two rationale is required.' },
    { code: 'runtime.assessment', message: 'Assessment failed unexpectedly.' },
  ];
  const warnings = [
    { code: 'pages.review', field: 'pages', message: 'Review the source pages.' },
    { code: 'hy.review', field: 'hy', message: 'Review the high-yield flag.' },
    { code: 'link.page_mismatch', field: 'link.href', message: 'Review the link destination.' },
  ];
  const { document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({ question: item })),
    assessItemImpl: () => ({ gate: 'blocked', blockers, warnings }),
  });

  const blockerTargets = new Map([
    ['status.enum', 'question-governed-fields'],
    ['item.retired', 'question-governed-fields'],
    ['competency.count', 'question-competencies'],
    ['link.required', 'question-link-fields'],
    ['options.count', 'question-options'],
    ['options.text', 'option-B-text'],
    ['options.correct_flag', 'correct-B'],
    ['options.trap', 'option-B-trap-name'],
    ['tier2.required', 'question-tier2'],
    ['tier2.options_count', 'question-tier2-options'],
    ['tier2.text', 'tier2-option-B-text'],
    ['tier2.correct_flag', 'tier2-correct-B'],
    ['tier2.why', 'tier2-why'],
  ]);
  for (const issue of blockers.slice(0, -1)) {
    const target = document.getElementById(blockerTargets.get(issue.code));
    assert.ok(target, `Missing issue target for ${issue.field}`);
    const issueId = `issue-blocked-${domId(issue.code)}-${domId(issue.field)}`;
    assert.equal(attributeTokens(target, 'aria-describedby').includes(issueId), true);
    assert.equal(target.getAttribute('aria-invalid'), 'true');
    assert.equal(document.getElementById(issueId).textContent, `${issue.field}: ${issue.message}`);
  }
  assert.deepEqual(
    attributeTokens(document.getElementById('question-governed-fields'), 'aria-describedby'),
    [
      'governed-fields-description',
      'issue-blocked-status-enum-status',
      'issue-blocked-item-retired-retired',
    ],
  );
  assert.ok(document.getElementById('governed-fields-description'));

  const warningTargets = new Map([
    ['pages.review', 'question-pages'],
    ['hy.review', 'question-high-yield'],
    ['link.page_mismatch', 'question-link-href'],
  ]);
  for (const issue of warnings) {
    const target = document.getElementById(warningTargets.get(issue.code));
    const issueId = `issue-warning-${domId(issue.code)}-${domId(issue.field)}`;
    assert.deepEqual(attributeTokens(target, 'aria-describedby'), [issueId]);
    assert.equal(target.getAttribute('aria-invalid'), null);
  }

  for (const id of [
    'question-governed-fields',
    'question-competencies',
    'question-link-fields',
    'question-options',
    'question-tier2',
    'question-tier2-options',
  ]) assert.equal(document.getElementById(id).getAttribute('tabindex'), '-1');
  const linkFields = document.getElementById('question-link-fields');
  assert.equal(linkFields.contains(document.getElementById('question-link-label')), true);
  assert.equal(linkFields.contains(document.getElementById('question-link-href')), true);
  assert.equal(linkFields.contains(document.getElementById('question-type')), false);

  const trapIssueId = 'issue-blocked-options-trap-options-b-trap';
  assert.equal(
    attributeTokens(document.getElementById('option-B-trap-note'), 'aria-describedby')
      .includes(trapIssueId),
    true,
  );
  assert.equal(document.getElementById('option-B-trap-note').getAttribute('aria-invalid'), 'true');

  const globalIssue = document.getElementById('issue-blocked-runtime-assessment-question');
  assert.equal(globalIssue.textContent, 'Question: Assessment failed unexpectedly.');
  const reviewTitle = document.getElementById('review-title');
  assert.equal(reviewTitle.getAttribute('aria-describedby'), null);
  assert.equal(reviewTitle.getAttribute('aria-invalid'), null);
  assert.equal(reviewTitle.getAttribute('tabindex'), '-1');
  const globalLink = document.links().find(link => (
    link.parentNode === globalIssue && link.getAttribute('href') === '#review-title'
  ));
  await globalLink.dispatch('click');
  assert.equal(document.activeElement, reviewTitle);
});

test('saves only on explicit action with the exact revision-safe payload, then confirms the refreshed item', async () => {
  const original = validDomQuestion({
    status: 'attested',
    v2: { reserved: true },
    systemNote: 'preserve me',
  });
  let current = original;
  let posted;
  const requests = [];
  const fetchImpl = async (url, options = {}) => {
    requests.push({ url, options });
    if (options.method === 'POST') {
      posted = JSON.parse(options.body);
      current = {
        ...structuredClone(posted.item),
        status: 'draft',
        revision: testRevision('revision-two'),
        assessment: { gate: 'ready', blockers: [], warnings: [] },
      };
      return jsonResponse({
        ok: true,
        action: 'qbank.save-draft',
        updated: 1,
        revision: testRevision('revision-two'),
        assessment: current.assessment,
        commit: 'https://github.example/commit/draft-two',
      });
    }
    return jsonResponse(serverState({ question: current }));
  };
  const { controller, document } = await startHarness({ fetchImpl });
  await setValue(document, 'review-status-filter', 'all', 'change');
  await setValue(document, 'review-item-selector', 'question:qb_moo_902', 'change');
  const changedStem = 'A fictional patient has a sustained syndrome. Which diagnosis is most likely?';
  await setValue(document, 'question-stem', changedStem);
  assert.equal(requests.filter(request => request.options.method === 'POST').length, 0, 'must not autosave');

  await document.getElementById('save-draft').dispatch('click');
  await flushAsyncWork();

  assert.deepEqual(Object.keys(posted).sort(), [
    'action', 'baseRevision', 'id', 'item', 'manifestRevision',
  ]);
  assert.equal(posted.action, 'qbank.save-draft');
  assert.equal(posted.manifestRevision, DEFAULT_MANIFEST_REVISION);
  assert.equal(posted.id, 'qb_moo_902');
  assert.equal(posted.baseRevision, testRevision('revision-one'));
  assert.equal(posted.item.stem, changedStem);
  assert.equal(posted.item.id, 'qb_moo_902');
  assert.equal(posted.item.status, 'attested');
  assert.deepEqual(posted.item.v2, { reserved: true });
  assert.equal(posted.item.systemNote, 'preserve me');
  assert.equal(controller.state.selectedId, 'qb_moo_902');
  assert.equal(controller.state.original.revision, testRevision('revision-two'));
  assert.deepEqual(controller.state.dirtyFields, []);
  assert.match(document.app.textContent, /Saved draft qb_moo_902/);
  assert.equal(document.activeElement?.getAttribute('id'), 'qbank-action-result');
  assert.equal(
    document.links().find(link => link.textContent === 'View commit ↗')?.getAttribute('href'),
    'https://github.example/commit/draft-two',
  );
});

test('a successful draft POST with an unconfirmed GET never reports the draft as saved', async () => {
  const original = validDomQuestion();
  const returnedRevision = testRevision('unconfirmed-draft-save');

  for (const [label, confirmingState] of [
    ['stale revision', serverState({ question: original })],
    ['missing item', serverState({ questions: [] })],
  ]) {
    let postCompleted = false;
    const fetchImpl = async (url, options = {}) => {
      if (options.method === 'POST') {
        postCompleted = true;
        return jsonResponse({
          ok: true,
          action: 'qbank.save-draft',
          updated: 1,
          revision: returnedRevision,
          assessment: { gate: 'ready', blockers: [], warnings: [] },
          commit: 'https://github.example/commit/not-confirmed-draft',
        });
      }
      return jsonResponse(postCompleted
        ? confirmingState
        : serverState({ question: original }));
    };
    const { controller, document } = await startHarness({ fetchImpl });
    const localStem = `Keep this ${label} local draft?`;
    await setValue(document, 'question-stem', localStem);
    await document.getElementById('save-draft').dispatch('click');
    await flushAsyncWork();

    assert.equal(controller.state.original.revision, original.revision, label);
    assert.equal(controller.state.editor.stem, localStem, label);
    assert.ok(controller.state.dirtyFields.includes('stem'), label);
    assert.equal(controller.state.qbankMessage, '', label);
    assert.equal(controller.state.qbankCommitUrl, null, label);
    assert.match(document.getElementById('qbank-action-error').textContent, /refresh_failed/, label);
    assert.doesNotMatch(document.app.textContent, /Saved draft qb_moo_902/, label);
    assert.equal(document.links().some(link => link.textContent === 'View commit ↗'), false, label);
  }
});

test('retains the local candidate on ordinary save failure', async () => {
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      return jsonResponse({
        error: { code: 'github_rate_limited', message: 'Repository write is temporarily unavailable.', retryable: true },
      }, { ok: false, status: 429 });
    }
    return jsonResponse(serverState());
  };
  const { controller, document } = await startHarness({ fetchImpl });
  await setValue(document, 'question-stem', 'Keep this local candidate?');
  await document.getElementById('save-draft').dispatch('click');
  await flushAsyncWork();

  assert.equal(controller.state.editor.stem, 'Keep this local candidate?');
  assert.ok(controller.state.dirtyFields.includes('stem'));
  assert.equal(document.getElementById('question-stem').value, 'Keep this local candidate?');
  assert.match(document.getElementById('qbank-action-error').textContent, /github_rate_limited/);
  assert.equal(document.activeElement?.getAttribute('id'), 'qbank-action-error');
});

test('handles 409 with an accessible reload or keep-local conflict alert and never overwrites', async () => {
  const local = validDomQuestion();
  const remote = validDomQuestion({
    revision: testRevision('revision-remote'),
    stem: 'A remote faculty edit is now current. What is the diagnosis?',
  });
  let useRemote = false;
  let postCount = 0;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      postCount += 1;
      return jsonResponse({
        error: { code: 'qbank.conflict', message: 'This question changed after you loaded it.' },
      }, { ok: false, status: 409 });
    }
    return jsonResponse(serverState({ question: useRemote ? remote : local }));
  };
  const { controller, document } = await startHarness({ fetchImpl });
  await setValue(document, 'question-stem', 'My unsaved local edit?');
  controller.state.reviewedRevisions.set('qb_moo_902', local.revision);
  await document.getElementById('save-draft').dispatch('click');
  await flushAsyncWork();

  const conflict = document.getElementById('qbank-conflict');
  assert.equal(conflict?.getAttribute('role'), 'alert');
  assert.match(conflict.textContent, /This review context changed in the repository/);
  assert.equal(document.activeElement, conflict);
  assert.ok(document.find('button', 'Reload'));
  assert.ok(document.find('button', 'Keep local copy'));
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), false);
  await document.find('button', 'Keep local copy').dispatch('click');
  assert.equal(controller.state.editor.stem, 'My unsaved local edit?');
  assert.ok(controller.state.dirtyFields.includes('stem'));
  assert.equal(postCount, 1);

  await document.getElementById('save-draft').dispatch('click');
  await flushAsyncWork();
  useRemote = true;
  await document.find('button', 'Reload').dispatch('click');
  await flushAsyncWork();
  assert.equal(controller.state.selectedId, 'qb_moo_902');
  assert.equal(controller.state.editor.stem, remote.stem);
  assert.deepEqual(controller.state.dirtyFields, []);
  assert.equal(postCount, 2, 'reload must not issue an overwrite POST');
});

test('conflict Reload is immediately inert and ignores a slower stale response', async () => {
  const local = validDomQuestion({
    revision: testRevision('reload-local'),
    stem: 'The initially loaded repository stem. What is the diagnosis?',
  });
  const staleRemote = validDomQuestion({
    revision: testRevision('reload-stale'),
    stem: 'A slower repository response that must not win. What is the diagnosis?',
  });
  const newestRemote = validDomQuestion({
    revision: testRevision('reload-newest'),
    stem: 'The newest repository response must remain current. What is the diagnosis?',
  });
  const slowReload = deferred();
  let getCount = 0;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      return jsonResponse({
        error: { code: 'qbank.conflict', message: 'This question changed after you loaded it.' },
      }, { ok: false, status: 409 });
    }
    getCount += 1;
    if (getCount === 1) return jsonResponse(serverState({ question: local }));
    if (getCount === 2) return slowReload.promise;
    if (getCount === 3) return jsonResponse(serverState({ question: newestRemote }));
    throw new Error(`Unexpected GET ${getCount}`);
  };
  const { controller, document } = await startHarness({ fetchImpl });
  const retainedStem = 'Keep this local candidate until Reload completes?';
  await setValue(document, 'question-stem', retainedStem);
  await document.getElementById('save-draft').dispatch('click');
  await flushAsyncWork();

  await document.find('button', 'Reload').dispatch('click');
  assert.equal(controller.state.pending, true);
  assert.equal(document.getElementById('console-background').getAttribute('inert'), '');
  const pendingStem = document.getElementById('question-stem');
  pendingStem.value = 'This pending mutation must be ignored.';
  await pendingStem.dispatch('input');
  assert.equal(controller.state.editor.stem, retainedStem);

  const latestLoad = controller.load({ silent: true });
  assert.equal(await latestLoad, true);
  assert.equal(controller.state.editor.stem, newestRemote.stem);
  slowReload.resolve(jsonResponse(serverState({ question: staleRemote })));
  await flushAsyncWork();

  assert.equal(controller.state.editor.stem, newestRemote.stem);
  assert.equal(controller.state.original.revision, newestRemote.revision);
  assert.equal(controller.state.pending, false);
});

test('guards dirty unified-queue navigation with Save draft, Discard, and Cancel', async () => {
  const first = validDomQuestion({ id: 'qb_moo_901', revision: testRevision('rev-one') });
  const second = validDomQuestion({
    id: 'qb_moo_902',
    revision: testRevision('rev-two'),
    stem: 'A second fictional patient has symptoms. What is the diagnosis?',
  });
  let questions = [first, second];
  let postCount = 0;
  const alwaysReady = () => ({ gate: 'ready', blockers: [], warnings: [] });
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      postCount += 1;
      const body = JSON.parse(options.body);
      questions = questions.map(item => item.id === body.id
        ? { ...structuredClone(body.item), status: 'draft', revision: testRevision('rev-saved') }
        : item);
      return jsonResponse({
        ok: true,
        action: 'qbank.save-draft',
        revision: testRevision('rev-saved'),
        assessment: alwaysReady(),
        commit: null,
      });
    }
    return jsonResponse(serverState({ questions }));
  };
  const { controller, document } = await startHarness({ fetchImpl, assessItemImpl: alwaysReady });
  assert.equal(controller.state.selectedId, 'qb_moo_901');
  await setValue(document, 'question-stem', 'A guarded local edit?');
  const selector = document.getElementById('review-item-selector');
  selector.value = 'question:qb_moo_902';
  await selector.dispatch('change');
  const guard = document.getElementById('unsaved-guard');
  assert.equal(guard?.getAttribute('role'), 'alertdialog');
  assert.equal(document.activeElement, guard);
  assert.equal(guard.parentNode, document.app);
  assert.equal(guard.getAttribute('aria-modal'), 'true');
  assert.equal(document.getElementById('console-background').getAttribute('inert'), '');
  for (const label of ['Save draft', 'Discard', 'Cancel']) assert.ok(document.find('button', label));

  await guard.dispatch('keydown', { key: 'Tab', shiftKey: false });
  assert.equal(document.activeElement?.getAttribute('id'), 'unsaved-save');
  document.getElementById('unsaved-cancel').focus();
  await guard.dispatch('keydown', { key: 'Tab', shiftKey: false });
  assert.equal(document.activeElement?.getAttribute('id'), 'unsaved-save');
  await guard.dispatch('keydown', { key: 'Escape', shiftKey: false });
  assert.equal(controller.state.selectedId, 'qb_moo_901');
  assert.equal(controller.state.editor.stem, 'A guarded local edit?');
  assert.equal(document.activeElement?.getAttribute('id'), 'review-item-selector');
  assert.equal(document.getElementById('console-background').getAttribute('inert'), null);

  document.getElementById('review-item-selector').value = 'question:qb_moo_902';
  await document.getElementById('review-item-selector').dispatch('change');
  await document.getElementById('unsaved-save').dispatch('click');
  await flushAsyncWork();
  assert.equal(postCount, 1);
  assert.equal(controller.state.selectedId, 'qb_moo_902');
  assert.deepEqual(controller.state.dirtyFields, []);

  await setValue(document, 'question-stem', 'Discard this second edit?');
  await document.getElementById('previous-review-item').dispatch('click');
  assert.equal(document.activeElement?.getAttribute('id'), 'unsaved-guard');
  await document.getElementById('unsaved-discard').dispatch('click');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_901');
  assert.equal(postCount, 1);
});

test('dirty queue and filter cancellation preserves the learner iframe and local edit', async () => {
  const first = validDomQuestion({ id: 'qb_moo_901', revision: testRevision('stable-frame-one') });
  const second = validDomQuestion({ id: 'qb_moo_902', revision: testRevision('stable-frame-two') });
  const alwaysReady = () => ({ gate: 'ready', blockers: [], warnings: [] });
  const { controller, document } = await startHarness({
    assessItemImpl: alwaysReady,
    fetchImpl: async () => jsonResponse(serverState({ questions: [first, second] })),
  });
  const frame = document.getElementById('learner-preview-frame');
  const frameWindow = frame.contentWindow;
  const selectedKey = controller.state.selectedKey;
  const localStem = 'Keep this unsaved edit and the live learner frame?';
  await setValue(document, 'question-stem', localStem);

  const selector = document.getElementById('review-item-selector');
  selector.value = 'question:qb_moo_902';
  await selector.dispatch('change');
  assert.ok(document.getElementById('learner-preview-frame') === frame,
    'Opening the dirty queue guard must preserve the iframe node.');
  assert.ok(document.getElementById('learner-preview-frame').contentWindow === frameWindow,
    'Opening the dirty queue guard must preserve the iframe window.');
  assert.equal(controller.state.selectedKey, selectedKey);
  assert.equal(controller.state.editor.stem, localStem);

  await document.getElementById('unsaved-cancel').dispatch('click');
  assert.ok(document.getElementById('learner-preview-frame') === frame,
    'Cancelling dirty queue navigation must preserve the iframe node.');
  assert.ok(document.getElementById('learner-preview-frame').contentWindow === frameWindow,
    'Cancelling dirty queue navigation must preserve the iframe window.');
  assert.equal(controller.state.selectedKey, selectedKey);
  assert.equal(controller.state.editor.stem, localStem);

  const typeFilter = document.getElementById('review-type-filter');
  typeFilter.value = 'page';
  await typeFilter.dispatch('change');
  assert.ok(document.getElementById('learner-preview-frame') === frame,
    'Opening the dirty filter guard must preserve the iframe node.');
  assert.ok(document.getElementById('learner-preview-frame').contentWindow === frameWindow,
    'Opening the dirty filter guard must preserve the iframe window.');
  assert.equal(controller.state.selectedKey, selectedKey);
  assert.equal(controller.state.editor.stem, localStem);

  await document.getElementById('unsaved-cancel').dispatch('click');
  assert.ok(document.getElementById('learner-preview-frame') === frame,
    'Cancelling dirty filter navigation must preserve the iframe node.');
  assert.ok(document.getElementById('learner-preview-frame').contentWindow === frameWindow,
    'Cancelling dirty filter navigation must preserve the iframe window.');
  assert.equal(controller.state.selectedKey, selectedKey);
  assert.equal(controller.state.editor.stem, localStem);
  assert.equal(controller.state.queueFilters.type, 'all');
});

test('Lock uses the dirty guard and save-time 401 reauthentication retries the captured draft unchanged', async () => {
  const original = validDomQuestion({ revision: testRevision('reauth-original') });
  const savedRevision = testRevision('reauth-saved');
  let current = original;
  const posts = [];
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      const key = options.headers['x-faculty-key'];
      posts.push({ body, key });
      if (key !== 'correct-key') {
        return jsonResponse({ error: { code: 'unauthorized', message: 'Wrong key.' } }, {
          ok: false,
          status: 401,
        });
      }
      current = { ...structuredClone(body.item), status: 'draft', revision: savedRevision };
      return jsonResponse({
        ok: true,
        action: 'qbank.save-draft',
        revision: savedRevision,
        assessment: { gate: 'ready', blockers: [], warnings: [] },
        commit: null,
      });
    }
    return jsonResponse(serverState({ question: current }));
  };
  const { controller, document, window } = await startHarness({
    fetchImpl,
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const localStem = 'This local candidate must survive reauthentication. What is the diagnosis?';
  await setValue(document, 'question-stem', localStem);

  await document.find('button', 'Lock console').dispatch('click');
  assert.ok(document.getElementById('unsaved-guard'));
  assert.equal(window.sessionStorage.getItem('fac_key'), 'test-faculty-key');
  await document.getElementById('unsaved-save').dispatch('click');
  await flushAsyncWork();
  assert.equal(posts.length, 1);
  assert.equal(controller.state.editor.stem, localStem);
  assert.ok(document.getElementById('faculty-key'));
  controller.state.server.manifestRevision = 'c'.repeat(40);

  let keyInput = document.getElementById('faculty-key');
  keyInput.value = 'still-wrong';
  await keyInput.parentNode.parentNode.dispatch('submit');
  await flushAsyncWork();
  assert.equal(posts.length, 2);
  assert.equal(controller.state.editor.stem, localStem);
  assert.ok(document.getElementById('faculty-key'));

  keyInput = document.getElementById('faculty-key');
  keyInput.value = 'correct-key';
  await keyInput.parentNode.parentNode.dispatch('submit');
  await flushAsyncWork();
  assert.equal(posts.length, 3);
  assert.deepEqual(posts.map(entry => entry.body.item.stem), [localStem, localStem, localStem]);
  assert.deepEqual(posts.map(entry => entry.body.baseRevision), [
    testRevision('reauth-original'),
    testRevision('reauth-original'),
    testRevision('reauth-original'),
  ]);
  assert.deepEqual(posts.map(entry => entry.body.manifestRevision), [
    DEFAULT_MANIFEST_REVISION,
    DEFAULT_MANIFEST_REVISION,
    DEFAULT_MANIFEST_REVISION,
  ]);
  assert.equal(controller.state.server, null, 'successful guarded save should complete the requested lock');
  assert.ok(document.getElementById('faculty-key'));
  assert.equal(window.sessionStorage.getItem('fac_key'), null);
});

test('the attestation rail shows read-only publishing risk for a page or tool but never for a question', async () => {
  const { document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        {
          slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed',
          risk: { kind: 'clinical', level: 'high' },
        },
        {
          slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'unreviewed',
          risk: { kind: 'local-policy', level: 'moderate' },
        },
      ],
      questions: [validDomQuestion()],
    })),
  });

  assert.equal(
    document.getElementById('attestation-risk-context')?.textContent,
    'Publishing risk: Clinical · High risk',
  );

  await setValue(document, 'review-item-selector', 'tool:mse.html', 'change');
  assert.equal(
    document.getElementById('attestation-risk-context')?.textContent,
    'Publishing risk: Local Policy · Moderate risk',
  );

  await setValue(document, 'review-item-selector', 'question:qb_moo_902', 'change');
  assert.equal(document.getElementById('attestation-risk-context'), null,
    'a question has no governed publishing risk to show');
});

test('the attestation rail omits the risk context entirely when the ledger has no risk for the item yet', async () => {
  const { document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
      ],
      questions: [],
    })),
  });
  assert.equal(document.getElementById('attestation-risk-context'), null);
});

test('the attestation rail shows the stored pending reason read-only, never for reviewed items', async () => {
  const { document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        {
          slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed',
          risk: { kind: 'clinical', level: 'high' },
          reason: 'New content awaiting faculty review.',
        },
        {
          slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'reviewed',
          risk: { kind: 'general', level: 'low' },
        },
      ],
      questions: [],
    })),
  });

  assert.equal(
    document.getElementById('attestation-pending-reason')?.textContent,
    'Pending because: New content awaiting faculty review.',
  );
  assert.equal(document.getElementById('attestation-pending-reason')?.tagName, 'P',
    'the stored reason is read-only text, not a form control');

  await setValue(document, 'review-item-selector', 'tool:mse.html', 'change');
  assert.equal(document.getElementById('attestation-pending-reason'), null,
    'reviewed items carry no pending reason');
});

/* Content-hash freshness in the console (2026-09-18). The server compares each reviewed
   row's stored hash against a digest of the page's current text and says so on the wire;
   these pin what faculty actually READ as a result. The rule the rail follows: a review
   that could not be confirmed is never drawn as a clean one. */

test('the rail states why a reviewed item is no longer bound to its page text', async () => {
  const { document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        {
          slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed',
          stale: true,
          risk: { kind: 'clinical', level: 'high' },
          reason: 'Content changed since faculty review on 2026-07-01; awaiting re-attestation.',
        },
        {
          slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'reviewed',
          stale: true,
          risk: { kind: 'general', level: 'low' },
          reason: 'No content hash recorded; re-attest to bind this review to the page text.',
        },
      ],
      questions: [],
    })),
  });

  assert.equal(
    document.getElementById('attestation-stale-notice')?.textContent,
    'Content changed since faculty review on 2026-07-01; awaiting re-attestation.',
  );
  // One sentence, not two: a drifted item reads `unreviewed`, and the pending-reason line
  // would otherwise repeat the same words under a "Pending because:" label.
  assert.equal(document.getElementById('attestation-pending-reason'), null);

  // A reviewed item can be stale too — an unbound row is recorded as reviewed and still
  // cannot say what it reviewed. The rail says so rather than showing nothing.
  await setValue(document, 'review-item-selector', 'tool:mse.html', 'change');
  assert.equal(
    document.getElementById('attestation-stale-notice')?.textContent,
    'No content hash recorded; re-attest to bind this review to the page text.',
  );
});

test('a clean reviewed item carries no staleness notice at all', async () => {
  const { document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'reviewed' },
      ],
      questions: [],
    })),
  });
  assert.equal(document.getElementById('attestation-stale-notice'), null);
});

test('the queue banners report branch lag and an unverifiable load', async () => {
  const { document } = await startHarness({
    fetchImpl: async () => jsonResponse({
      ...serverState({ questions: [] }),
      branchLag: 4,
      freshness: 'unknown',
      branchSync: {
        isolated: true, aheadBy: 0, behindBy: 4, rollingPr: null, rollingPrChecked: false,
        threshold: 3, reasons: [], alarmed: false,
        branch: 'attest/pending', baseBranch: 'main',
      },
    }),
  });

  assert.equal(
    document.getElementById('branch-lag-notice')?.textContent,
    'attest/pending is 4 commits behind main — sync before re-attesting',
  );
  assert.equal(document.getElementById('freshness-notice')?.textContent,
    'Freshness unknown — reload');
});

test('neither queue banner appears on an ordinary, verified load', async () => {
  const { document } = await startHarness({
    fetchImpl: async () => jsonResponse({
      ...serverState({ questions: [] }),
      branchLag: 0,
      freshness: 'verified',
    }),
  });
  assert.equal(document.getElementById('branch-lag-notice'), null);
  assert.equal(document.getElementById('freshness-notice'), null);
});

test('a stranded branch automatically opens one rolling review request for its exact head', async () => {
  const head = 'f'.repeat(40);
  let getCount = 0;
  const posts = [];
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      posts.push(JSON.parse(options.body));
      return jsonResponse({ ok: true, pullRequest: 'https://github.example/pull/42' });
    }
    getCount += 1;
    return jsonResponse({
      ...serverState({ questions: [] }),
      branchSync: getCount === 1 ? {
        isolated: true, aheadBy: 2, behindBy: 0, rollingPr: null,
        rollingPrChecked: true, threshold: 3, reasons: ['stranded-no-pr'], alarmed: true,
        branch: 'attest/pending', baseBranch: 'main', head,
      } : {
        isolated: true, aheadBy: 2, behindBy: 0,
        rollingPr: 'https://github.example/pull/42', rollingPrChecked: true,
        threshold: 3, reasons: [], alarmed: false,
        branch: 'attest/pending', baseBranch: 'main', head,
      },
    });
  };

  const { document } = await startHarness({ fetchImpl });
  await flushAsyncWork();

  assert.deepEqual(posts, [{ action: 'branch.ensure-pr' }]);
  assert.equal(getCount, 2, 'success reloads the probe and confirms the review request');
  assert.equal(document.getElementById('branch-sync-notice'), null);
  assert.equal(document.getElementById('review-request-repair-alert'), null);
});

test('automatic review-request failure stays visible, does not loop, and can be retried manually', async () => {
  const head = 'e'.repeat(40);
  let getCount = 0;
  let postCount = 0;
  let fail = true;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      postCount += 1;
      return fail
        ? jsonResponse({
          error: {
            code: 'github_unavailable',
            message: 'The repository is temporarily unavailable. Try again later.',
            retryable: true,
          },
        }, { ok: false, status: 502 })
        : jsonResponse({ ok: true, pullRequest: 'https://github.example/pull/43' });
    }
    getCount += 1;
    const repaired = !fail && postCount > 1;
    return jsonResponse({
      ...serverState({
        questions: [],
        items: [{
          slug: 't_mood.md', title: 'Mood disorders', kind: 'page',
          status: 'unreviewed', sites: ['ms3'],
        }],
      }),
      branchSync: {
        isolated: true, aheadBy: 2, behindBy: 0,
        rollingPr: repaired ? 'https://github.example/pull/43' : null,
        rollingPrChecked: true, threshold: 3,
        reasons: repaired ? [] : ['stranded-no-pr'], alarmed: !repaired,
        branch: 'attest/pending', baseBranch: 'main', head,
      },
    });
  };

  const harness = await startHarness({ fetchImpl });
  await flushAsyncWork();
  const { controller, document } = harness;

  assert.equal(postCount, 1, 'the exact branch head is attempted automatically once');
  const alert = document.getElementById('review-request-repair-alert');
  assert.ok(alert);
  assert.equal(alert.getAttribute('role'), 'alert');
  assert.match(alert.textContent, /github_unavailable/);
  assert.match(alert.textContent, /temporarily unavailable/i);
  assert.equal(document.getElementById('retry-open-review-request')?.textContent,
    'Retry opening PR');

  await makeCurrentContentPreviewReady(harness);
  assert.match(document.getElementById('review-request-repair-alert')?.textContent,
    /github_unavailable/, 'preview announcements cannot erase the repository failure');

  await controller.load({ silent: true });
  await flushAsyncWork();
  assert.equal(postCount, 1, 're-rendering the same stranded head cannot start a repair loop');
  assert.equal(getCount, 2);

  fail = false;
  await document.getElementById('retry-open-review-request').dispatch('click');
  await flushAsyncWork();
  assert.equal(postCount, 2, 'the explicit Retry button may repeat the request');
  assert.equal(document.getElementById('review-request-repair-alert'), null);
  assert.equal(document.getElementById('branch-sync-notice'), null);
});

test('a stranded response without an exact branch head retains the manual repair only', async () => {
  let postCount = 0;
  const { document } = await startHarness({
    fetchImpl: async (url, options = {}) => {
      if (options.method === 'POST') postCount += 1;
      return jsonResponse({
        ...serverState({ questions: [] }),
        branchSync: {
          isolated: true, aheadBy: 1, behindBy: 0, rollingPr: null,
          rollingPrChecked: true, threshold: 3, reasons: ['stranded-no-pr'], alarmed: true,
          branch: 'attest/pending', baseBranch: 'main',
        },
      });
    },
  });
  await flushAsyncWork();

  assert.equal(postCount, 0, 'an unversioned response cannot authorize automatic repair');
  assert.equal(document.getElementById('reopen-review-request')?.textContent,
    'Reopen review request');
});

test('page and tool use the same Live Review Resolve Confirm rail and clear content checks on selection', async () => {
  const harness = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed', sites: ['ms3'] },
        { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'unreviewed', sites: ['ms3'] },
      ],
      questions: [],
    })),
  });
  const { controller, document } = harness;

  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
  assert.equal(document.getElementById('selected-item-type').textContent, 'Page');
  assert.equal(document.getElementById('selected-item-view').textContent, 'Live deploy');
  assert.ok(document.getElementById('learner-preview-frame'));
  assert.equal(document.getElementById('attestation-rail-title').textContent,
    'Review → Resolve → Confirm');
  assert.match(document.getElementById('rail-step-review').className, /current/);
  assert.equal(document.find('button', 'Attest this page')?.disabled, true);

  await makeCurrentContentPreviewReady(harness);
  assert.ok(document.find('label', 'I reviewed the complete item'));
  assert.ok(document.find('label',
    'I verified that this is accurate and appropriate for a third-year medical student.'));
  assert.ok(document.find('label', 'I tested the relevant links, media, or interactions.'));
  await setChecked(document, 'review-complete-item');
  assert.match(document.getElementById('rail-step-resolve').className, /current/);
  await setChecked(document, 'review-content-accuracy');
  await setChecked(document, 'review-content-interactions');
  assert.match(document.getElementById('rail-step-confirm').className, /current/);
  const attestButton = document.getElementById('attest-current-item');
  assert.equal(attestButton?.disabled, false);
  // With the learner surface ready the action is one click, and its label has to
  // carry every assertion the three checkboxes make — one press must not mean less.
  assert.match(attestButton.textContent, /^Attest this page — /);
  assert.match(attestButton.textContent, /reviewed/);
  assert.match(attestButton.textContent, /accurate for MS3/);
  assert.match(attestButton.textContent, /links tested/);
  assert.equal(document.getElementById('current-reviewer-label').textContent, 'Joshua Moss, MD');

  // The reviewer label is server-derived and display-only — no editable control exists.
  assert.equal(document.getElementById('reviewer-label').tagName, 'P');
  await setValue(document, 'review-item-selector', 'tool:mse.html', 'change');

  assert.equal(controller.state.selectedKey, 'tool:mse.html');
  assert.equal(document.getElementById('selected-item-type').textContent, 'Tool');
  assert.equal(document.getElementById('selected-item-view').textContent, 'Live deploy');
  assert.ok(document.getElementById('learner-preview-frame'));
  assert.match(document.getElementById('rail-step-review').className, /current/);
  assert.equal(document.find('button', 'Attest this tool')?.disabled, true);
  assert.deepEqual(controller.state.reviewChecks, {
    completeItemReviewed: false,
    liveReviewed: false,
    separateTabReviewed: false,
    liveUnavailableAcknowledged: false,
    accuracy: false,
    interactions: false,
  });
});

test('a question keeps Review current until its saved-revision and learner-view receipt is complete', async () => {
  const harness = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({ items: [], questions: [validDomQuestion()] })),
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const { document } = harness;

  assert.match(document.getElementById('rail-step-review').className, /current/);
  assert.doesNotMatch(document.getElementById('rail-step-resolve').className, /current/);

  await makeCurrentQuestionPreviewReady(harness);
  assert.doesNotMatch(document.getElementById('rail-step-review').className, /current/);
  assert.match(document.getElementById('rail-step-resolve').className, /current/);
});

// Single-pending fixture (Task 3, 2026-08-12): with a second pending item present,
// attesting t_mood.md would now auto-advance onto it instead of holding — that path is
// covered by 'a successful content attest advances to the next pending content item'.
// This test pins the no-further-pending case, where the hold behavior still applies.
test('content attestation submits exactly one page slug, confirms it, and holds the completed item', async () => {
  let items = [
    { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed', sites: ['ms3'] },
  ];
  let posted;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      posted = JSON.parse(options.body);
      const [[slug, reviewed]] = Object.entries(posted.changes);
      items = items.map(item => item.slug === slug
        ? { ...item, status: reviewed ? 'reviewed' : 'unreviewed' }
        : item);
      return jsonResponse({
        ok: true,
        updated: 1,
        commit: 'https://github.example/commit/content-page',
      });
    }
    return jsonResponse(serverState({ items, questions: [] }));
  };
  const harness = await startHarness({ fetchImpl });
  const { controller, document } = harness;
  await completeCurrentContentReview(harness);
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.deepEqual(posted, {
    target: 'content',
    changes: { 't_mood.md': true },
    reasons: {},
  });
  assert.equal(Object.keys(posted.changes).length, 1);
  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
  assert.equal(controller.state.completedHoldKey, 'page:t_mood.md');
  assert.equal(controller.state.reviewItems.find(item => item.key === 'page:t_mood.md').savedStatus,
    'reviewed');
  assert.equal(controller.state.contentMessage, 'Attested t_mood.md.');
  assert.match(document.getElementById('content-action-result').textContent, /Attested t_mood\.md/);
  assert.equal(
    document.links().find(link => link.textContent === 'View commit ↗')?.getAttribute('href'),
    'https://github.example/commit/content-page',
  );
  // Nothing else is pending in this filter, so there is nothing for Next item to reach.
  assert.equal(document.getElementById('next-review-item').textContent, 'Next item');
  assert.equal(document.getElementById('next-review-item').disabled, true);
  assert.equal(document.activeElement?.getAttribute('id'), 'content-action-result');
  assert.equal(document.status.textContent, 'Attested t_mood.md.');
});

test('content POST with a stale confirming GET remains unconfirmed and never announces success', async () => {
  const items = [
    { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
    { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'unreviewed' },
  ];
  const confirmingGet = deferred();
  let getCount = 0;
  let posted;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      posted = JSON.parse(options.body);
      return jsonResponse({
        ok: true,
        updated: 1,
        commit: 'https://github.example/commit/content-stale',
      });
    }
    getCount += 1;
    if (getCount === 1) return jsonResponse(serverState({ items, questions: [] }));
    return confirmingGet.promise;
  };
  const harness = await startHarness({ fetchImpl });
  const { controller, document } = harness;
  await completeCurrentContentReview(harness);
  const preservedPreview = controller.state.preview;
  const preservedFrame = document.getElementById('learner-preview-frame');
  const preservedChecks = structuredClone(controller.state.reviewChecks);
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.deepEqual(posted.changes, { 't_mood.md': true });
  assert.equal(controller.state.pending, true);
  assert.equal(controller.state.contentMessage, 'Saving this content review…');
  assert.match(document.getElementById('content-action-result').textContent,
    /Saving this content review/);
  assert.equal(controller.state.preview, preservedPreview);
  assert.equal(document.getElementById('learner-preview-frame'), preservedFrame);
  assert.deepEqual(controller.state.reviewChecks, preservedChecks);
  assert.doesNotMatch(document.status.textContent, /Attested|Reopened/);

  confirmingGet.resolve(jsonResponse(serverState({ items, questions: [] })));
  await flushAsyncWork();

  assert.equal(controller.state.pending, false);
  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
  assert.equal(controller.state.completedHoldKey, null);
  assert.equal(controller.state.reviewItems.find(item => item.key === 'page:t_mood.md').savedStatus,
    'unreviewed');
  assert.match(controller.state.contentMessage, /refresh_failed/);
  assert.match(document.getElementById('content-action-result').textContent, /refresh_failed/);
  assert.equal(controller.state.preview, preservedPreview);
  assert.equal(document.getElementById('learner-preview-frame'), preservedFrame);
  assert.deepEqual(controller.state.reviewChecks, preservedChecks);
  assert.equal(document.activeElement?.getAttribute('id'), 'content-action-result');
  assert.doesNotMatch(document.app.textContent, /Attested t_mood\.md|Reopened t_mood\.md/);
  assert.doesNotMatch(document.status.textContent, /Attested|Reopened/);
  assert.deepEqual(controller.state.sessionActions, [],
    'an unconfirmed POST never enters the success ledger');
});

test('content commit URL must be safe HTTPS before any confirming GET', async () => {
  const items = [
    { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
  ];
  let getCount = 0;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      return jsonResponse({
        ok: true,
        updated: 1,
        commit: 'http://github.example/commit/unsafe-content',
      });
    }
    getCount += 1;
    return jsonResponse(serverState({ items, questions: [] }));
  };
  const harness = await startHarness({ fetchImpl });
  const { controller, document } = harness;
  await completeCurrentContentReview(harness);
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.equal(getCount, 1);
  assert.equal(controller.state.completedHoldKey, null);
  assert.match(controller.state.contentMessage,
    /invalid_response: Commit receipt was not a safe HTTPS URL/);
  assert.match(document.getElementById('content-action-result').textContent,
    /invalid_response: Commit receipt was not a safe HTTPS URL/);
  assert.equal(document.links().some(link => link.getAttribute('href')
    === 'http://github.example/commit/unsafe-content'), false);
  assert.doesNotMatch(document.status.textContent, /Attested/);
});

test('content 401 retry freezes the exact slug and boolean status', async () => {
  let items = [
    { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
    { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'unreviewed' },
  ];
  const posts = [];
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      const key = options.headers['x-faculty-key'];
      posts.push({ body, key });
      if (key !== 'correct-key') {
        return jsonResponse({ error: { code: 'unauthorized', message: 'Wrong key.' } }, {
          ok: false,
          status: 401,
        });
      }
      const [[slug, reviewed]] = Object.entries(body.changes);
      items = items.map(item => item.slug === slug
        ? { ...item, status: reviewed ? 'reviewed' : 'unreviewed' }
        : item);
      return jsonResponse({ ok: true, updated: 1, commit: null });
    }
    return jsonResponse(serverState({ items, questions: [] }));
  };
  const harness = await startHarness({ fetchImpl });
  const { controller, document } = harness;
  await completeCurrentContentReview(harness);
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.equal(posts.length, 1);
  assert.ok(document.getElementById('faculty-key'));
  controller.state.selectedKey = 'tool:mse.html';
  controller.state.reviewChecks.accuracy = false;
  const keyInput = document.getElementById('faculty-key');
  keyInput.value = 'correct-key';
  await keyInput.parentNode.parentNode.dispatch('submit');
  await flushAsyncWork();

  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1].body, posts[0].body);
  assert.deepEqual(posts[1].body, {
    target: 'content',
    changes: { 't_mood.md': true },
    reasons: {},
  });
});

test('reopen 401 retry preserves the exact requested reason across reauthentication', async () => {
  let items = [
    { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'reviewed' },
    { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'reviewed' },
  ];
  const posts = [];
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      const key = options.headers['x-faculty-key'];
      posts.push({ body, key });
      if (key !== 'correct-key') {
        return jsonResponse({ error: { code: 'unauthorized', message: 'Wrong key.' } }, {
          ok: false,
          status: 401,
        });
      }
      const [[slug, reviewed]] = Object.entries(body.changes);
      items = items.map(item => item.slug === slug
        ? { ...item, status: reviewed ? 'reviewed' : 'unreviewed' }
        : item);
      return jsonResponse({ ok: true, updated: 1, commit: null });
    }
    return jsonResponse(serverState({ items, questions: [] }));
  };
  const { controller, document } = await startHarness({ fetchImpl });
  await setValue(document, 'review-status-filter', 'all', 'change');
  assert.equal(controller.state.selectedKey, 'page:t_mood.md');

  await document.find('button', 'Reopen review').dispatch('click');
  await setValue(document, 'reopen-reason', 'Local policy updated; re-verify current guidance.');
  await document.getElementById('confirm-reopen-review').dispatch('click');
  await flushAsyncWork();

  assert.equal(posts.length, 1);
  assert.ok(document.getElementById('faculty-key'));
  // The reason survives the reauth prompt untouched — the retry replays the exact
  // frozen snapshot, and nothing on the 401 path clears client state.
  assert.equal(controller.state.reopenReason, 'Local policy updated; re-verify current guidance.');
  const keyInput = document.getElementById('faculty-key');
  keyInput.value = 'correct-key';
  await keyInput.parentNode.parentNode.dispatch('submit');
  await flushAsyncWork();

  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1].body, posts[0].body);
  assert.deepEqual(posts[1].body, {
    target: 'content',
    changes: { 't_mood.md': false },
    reasons: { 't_mood.md': 'Local policy updated; re-verify current guidance.' },
  });
  assert.equal(controller.state.contentMessage, 'Reopened t_mood.md for review.');
  assert.equal(controller.state.reopenReason, '', 'cleared only once the retry actually succeeds');
});

test('Reopen review is a confirmed More action, requires a 1-240 character reason, and submits exactly that content slug as false', async () => {
  assert.match(html, /summary:focus-visible/);
  let items = [
    {
      slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'reviewed',
      risk: { kind: 'clinical', level: 'high' },
    },
    { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'reviewed' },
  ];
  let posted;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      posted = JSON.parse(options.body);
      const [[slug, reviewed]] = Object.entries(posted.changes);
      items = items.map(item => item.slug === slug
        ? { ...item, status: reviewed ? 'reviewed' : 'unreviewed' }
        : item);
      return jsonResponse({ ok: true, updated: 1, commit: null });
    }
    return jsonResponse(serverState({ items, questions: [] }));
  };
  const { controller, document, window } = await startHarness({ fetchImpl });
  await setValue(document, 'review-status-filter', 'all', 'change');

  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
  assert.equal(Boolean(document.getElementById('attest-current-item')), false);
  assert.ok(document.find('summary', 'More actions'));
  assert.ok(document.find('button', 'Reopen review'));
  await document.find('button', 'Reopen review').dispatch('click');

  const confirmation = document.getElementById('reopen-confirmation');
  assert.equal(confirmation?.getAttribute('role'), 'alertdialog');
  assert.equal(confirmation?.getAttribute('aria-modal'), 'true');
  assert.equal(document.getElementById('console-background').getAttribute('inert'), '');
  assert.deepEqual(controller.state.reopenConfirmation, {
    key: 'page:t_mood.md',
    reviewed: false,
  });
  assert.equal(Object.isFrozen(controller.state.reopenConfirmation), true);

  // No reason yet: the control is disabled and a click on it is a no-op.
  assert.equal(controller.state.reopenReason, '');
  assert.equal(document.getElementById('confirm-reopen-review').disabled, true);
  await document.getElementById('confirm-reopen-review').dispatch('click');
  assert.equal(posted, undefined);
  assert.ok(document.getElementById('reopen-confirmation'), 'a disabled control must not dismiss the modal');

  const frame = document.getElementById('learner-preview-frame');
  const frameWindow = frame.contentWindow;
  await reportPreviewStatus(window, controller, 'ready');
  assert.equal(document.getElementById('console-background').getAttribute('inert'), '');
  assert.ok(document.getElementById('reopen-confirmation'));
  assert.equal(document.getElementById('learner-preview-frame'), frame);
  assert.equal(document.getElementById('learner-preview-frame').contentWindow, frameWindow);

  // Whitespace-only still counts as no reason.
  await setValue(document, 'reopen-reason', '   ');
  assert.equal(controller.state.reopenReason, '   ');
  assert.equal(document.getElementById('confirm-reopen-review').disabled, true);

  await setValue(document, 'reopen-reason', 'Guideline changed; re-verify the dosing table.');
  assert.equal(document.getElementById('confirm-reopen-review').disabled, false);
  await document.getElementById('confirm-reopen-review').dispatch('click');
  await flushAsyncWork();

  assert.deepEqual(posted, {
    target: 'content',
    changes: { 't_mood.md': false },
    reasons: { 't_mood.md': 'Guideline changed; re-verify the dosing table.' },
  });
  assert.equal(Object.keys(posted.changes).length, 1);
  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
  assert.equal(controller.state.completedHoldKey, null);
  assert.equal(controller.state.reviewItems.find(item => item.key === 'page:t_mood.md').savedStatus,
    'unreviewed');
  assert.equal(controller.state.contentMessage, 'Reopened t_mood.md for review.');
  assert.equal(controller.state.reopenReason, '', 'a confirmed save clears the reason');
  assert.equal(Boolean(document.find('button', 'Reopen review')), false);
  assert.ok(document.find('button', 'Attest this page'));
});

test('cancelling a reopen for one item never lets its reason apply to a different item', async () => {
  let items = [
    { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'reviewed' },
    { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'reviewed' },
  ];
  let posted;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      posted = JSON.parse(options.body);
      const [[slug, reviewed]] = Object.entries(posted.changes);
      items = items.map(item => item.slug === slug
        ? { ...item, status: reviewed ? 'reviewed' : 'unreviewed' }
        : item);
      return jsonResponse({ ok: true, updated: 1, commit: null });
    }
    return jsonResponse(serverState({ items, questions: [] }));
  };
  const { controller, document } = await startHarness({ fetchImpl });
  await setValue(document, 'review-status-filter', 'all', 'change');
  assert.equal(controller.state.selectedKey, 'page:t_mood.md');

  // Open item A's (t_mood.md) reopen dialog, type a reason meant only for A, cancel.
  await document.find('button', 'Reopen review').dispatch('click');
  await setValue(document, 'reopen-reason', 'Guideline changed for t_mood.md specifically.');
  assert.equal(controller.state.reopenReason, 'Guideline changed for t_mood.md specifically.');
  await document.getElementById('cancel-reopen-review').dispatch('click');
  assert.equal(document.getElementById('reopen-confirmation'), null);

  // Select item B (mse.html) and open ITS reopen dialog.
  await setValue(document, 'review-item-selector', 'tool:mse.html', 'change');
  assert.equal(controller.state.selectedKey, 'tool:mse.html');
  await document.find('button', 'Reopen review').dispatch('click');

  // A's leftover text must not pre-fill B's dialog, and confirming with nothing
  // freshly typed for B must be impossible — a disabled control is a no-op, not a
  // silent submission of A's reason onto B's ledger record.
  assert.equal(controller.state.reopenReason, '');
  assert.equal(document.getElementById('reopen-reason').value, '');
  assert.equal(document.getElementById('confirm-reopen-review').disabled, true);
  await document.getElementById('confirm-reopen-review').dispatch('click');
  assert.equal(posted, undefined, "a disabled confirm must not submit A's reason onto B");

  // Typing B's own reason and confirming submits exactly B's reason, never A's.
  await setValue(document, 'reopen-reason', 'A separate, current reason for mse.html.');
  assert.equal(document.getElementById('confirm-reopen-review').disabled, false);
  await document.getElementById('confirm-reopen-review').dispatch('click');
  await flushAsyncWork();

  assert.deepEqual(posted, {
    target: 'content',
    changes: { 'mse.html': false },
    reasons: { 'mse.html': 'A separate, current reason for mse.html.' },
  });
});

test('reopening the same item again after a network failure keeps the previously typed reason', async () => {
  // The flip side of the cross-item test above: the fix must not overcorrect into
  // wiping the reason on every open — a failed save retried against the SAME item
  // must not force the reviewer to retype (2026-07-26 risk-aware-publishing-warnings
  // plan, Step 6: "preserve it across authentication retry or network failure").
  let attempts = 0;
  const items = [
    { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'reviewed' },
  ];
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      attempts += 1;
      throw new Error('Synthetic network failure.');
    }
    return jsonResponse(serverState({ items, questions: [] }));
  };
  const { controller, document } = await startHarness({ fetchImpl });
  await setValue(document, 'review-status-filter', 'all', 'change');

  await document.find('button', 'Reopen review').dispatch('click');
  await setValue(document, 'reopen-reason', 'Retry after a dropped connection.');
  await document.getElementById('confirm-reopen-review').dispatch('click');
  await flushAsyncWork();

  assert.equal(attempts, 1);
  assert.match(controller.state.contentMessage, /Synthetic network failure/);
  assert.equal(controller.state.reopenReason, 'Retry after a dropped connection.');
  // Still status 'reviewed' locally (the failed POST never refreshed state), so
  // Reopen review is still the visible action for the SAME item.
  await document.find('button', 'Reopen review').dispatch('click');
  assert.equal(document.getElementById('reopen-reason').value, 'Retry after a dropped connection.');
  assert.equal(document.getElementById('confirm-reopen-review').disabled, false);
});

test('content checks are not unsaved bulk state and the shortcut never submits them', async () => {
  const posts = [];
  const harness = await startHarness({
    fetchImpl: async (url, options = {}) => {
      if (options.method === 'POST') posts.push(JSON.parse(options.body));
      return jsonResponse(serverState({
        items: [
          { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
        ],
        questions: [],
      }));
    },
  });
  const { controller, document, window } = harness;
  assert.equal(Object.hasOwn(controller.state, 'contentChanges'), false);
  await completeCurrentContentReview(harness);
  const shortcut = await window.dispatch('keydown', {
    metaKey: true,
    ctrlKey: false,
    key: 's',
  });
  await flushAsyncWork();

  assert.equal(shortcut.defaultPrevented, true);
  assert.deepEqual(posts, []);
  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
  assert.equal(controller.state.reviewChecks.accuracy, true);
  assert.equal(document.status.textContent, 'No unsaved question changes to save.');
});

test('requires all human confirmations and each current warning acknowledgement for one yellow item', async () => {
  const warning = {
    code: 'stem.negative_lead_in',
    field: 'stem',
    message: 'Confirm that the negative lead-in is intentional.',
  };
  const warningAssessment = () => ({ gate: 'warning', blockers: [], warnings: [warning] });
  let current = validDomQuestion();
  let posted;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      posted = JSON.parse(options.body);
      current = { ...current, status: 'attested', revision: testRevision('revision-attested') };
      return jsonResponse({
        ok: true,
        action: 'qbank.attest',
        updated: 1,
        revision: { qb_moo_902: testRevision('revision-attested') },
        assessment: { qb_moo_902: warningAssessment() },
        commit: 'https://github.example/commit/attested-yellow',
      });
    }
    return jsonResponse(serverState({ question: current }));
  };
  const { controller, document, window } = await startHarness({
    fetchImpl,
    assessItemImpl: warningAssessment,
  });
  await makeCurrentQuestionPreviewReady({ controller, document, window });
  const attest = document.getElementById('attest-current-item');
  assert.equal(attest.disabled, true);
  for (const id of ['confirm-clinical', 'confirm-evidence', 'confirm-originality']) {
    await setChecked(document, id);
  }
  assert.equal(document.getElementById('attest-current-item').disabled, true);
  await setChecked(document, 'ack-stem-negative_lead_in');
  assert.equal(document.getElementById('attest-current-item').disabled, false);
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.deepEqual(Object.keys(posted).sort(), [
    'action', 'confirmations', 'items', 'manifestRevision',
  ]);
  assert.equal(posted.action, 'qbank.attest');
  assert.equal(posted.manifestRevision, DEFAULT_MANIFEST_REVISION);
  assert.deepEqual(posted.items, [{
    id: 'qb_moo_902',
    revision: testRevision('revision-one'),
    reviewedRevision: testRevision('revision-one'),
    acknowledgedWarnings: ['stem.negative_lead_in'],
  }]);
  assert.deepEqual(posted.confirmations, {
    clinical: true,
    evidence: true,
    originalityAndNoPhi: true,
  });
  assert.equal(controller.state.original.status, 'attested');
  assert.equal(controller.state.original.revision, testRevision('revision-attested'));
  assert.equal(document.activeElement?.getAttribute('id'), 'qbank-action-result');
});

test('Ready attestation posts one exact-revision entry and holds the completed question for Next item', async () => {
  const attestedRevision = testRevision('ready-attested');
  const second = validDomQuestion({
    id: 'qb_moo_903',
    revision: testRevision('ready-next'),
    stem: 'A second saved question should not be auto-selected. What is the diagnosis?',
  });
  let questions = [validDomQuestion(), second];
  let posted;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      posted = JSON.parse(options.body);
      questions = questions.map(questionItem => (
        questionItem.id === 'qb_moo_902'
          ? { ...questionItem, status: 'attested', revision: attestedRevision }
          : questionItem
      ));
      return jsonResponse({
        ok: true,
        action: 'qbank.attest',
        updated: 1,
        revision: { qb_moo_902: attestedRevision },
        assessment: { qb_moo_902: { gate: 'ready', blockers: [], warnings: [] } },
        commit: 'https://github.example/commit/ready-attested',
      });
    }
    return jsonResponse(serverState({ questions }));
  };
  const harness = await startHarness({
    fetchImpl,
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const { controller, document } = harness;
  // This test pins full-question attestation's own hold behavior, not Task 3's
  // receipt auto-advance — makeCurrentQuestionPreviewReady below records qb_moo_902's
  // compound receipt as part of its setup, which would otherwise auto-advance onto
  // `second` before the attestation under test ever runs. Seed `second` with its own
  // already-matching receipt so it is never that next unreceipted draft.
  controller.state.reviewedRevisions.set(second.id, second.revision);
  await makeCurrentQuestionPreviewReady(harness);
  for (const id of ['confirm-clinical', 'confirm-evidence', 'confirm-originality']) {
    await setChecked(document, id);
  }
  // The label now also states the three confirmations the press records (2026-08-13
  // one-press pass), so match on its stable prefix — the uniqueness check this makes
  // (exactly one attest control for the question) is what the assertion is really for.
  const attestButtons = document.findAll('button').filter(button => (
    button.textContent.startsWith('Attest this question')
  ));
  assert.equal(attestButtons.length, 1);
  assert.equal(attestButtons[0].disabled, false);
  await attestButtons[0].dispatch('click');
  await flushAsyncWork();

  assert.deepEqual(posted.items, [{
    id: 'qb_moo_902',
    revision: testRevision('revision-one'),
    reviewedRevision: testRevision('revision-one'),
  }]);
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902');
  assert.equal(controller.state.completedHoldKey, 'question:qb_moo_902');
  assert.equal(controller.state.original.status, 'attested');
  assert.match(document.getElementById('qbank-action-result').textContent,
    /Attested 1 question: qb_moo_902/);
  assert.match(document.getElementById('session-action-ledger').textContent,
    /Attested 1 question: qb_moo_902/);
  assert.equal(document.getElementById('next-review-item').textContent, 'Next item');
  assert.equal(document.getElementById('next-review-item').disabled, false);
  assert.equal(document.activeElement?.getAttribute('id'), 'next-review-item');
});

test('a successful attestation POST with a stale confirming GET stays unconfirmed', async () => {
  const original = validDomQuestion();
  const returnedRevision = testRevision('unconfirmed-attestation');
  let posted;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      posted = JSON.parse(options.body);
      return jsonResponse({
        ok: true,
        action: 'qbank.attest',
        updated: 1,
        revision: { qb_moo_902: returnedRevision },
        assessment: { qb_moo_902: { gate: 'ready', blockers: [], warnings: [] } },
        commit: 'https://github.example/commit/not-confirmed',
      });
    }
    return jsonResponse(serverState({ question: original }));
  };
  const harness = await startHarness({
    fetchImpl,
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const { controller, document } = harness;
  await makeCurrentQuestionPreviewReady(harness);
  for (const id of ['confirm-clinical', 'confirm-evidence', 'confirm-originality']) {
    await setChecked(document, id);
  }
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.deepEqual(posted.items, [{
    id: 'qb_moo_902',
    revision: original.revision,
    reviewedRevision: original.revision,
  }]);
  assert.equal(controller.state.original.status, 'draft');
  assert.equal(controller.state.original.revision, original.revision);
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902');
  assert.equal(controller.state.completedHoldKey, null);
  assert.match(document.getElementById('qbank-action-error').textContent, /refresh_failed/);
  assert.doesNotMatch(document.app.textContent, /Attested 1 question/);
  assert.equal(controller.state.qbankMessage, '');
  assert.deepEqual(controller.state.sessionActions, [],
    'an unconfirmed attestation never enters the success ledger');
});

test('an attestation GET with a matching revision but Draft status stays unconfirmed', async () => {
  const original = validDomQuestion();
  const returnedRevision = testRevision('matching-draft-attestation');
  let postCompleted = false;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      postCompleted = true;
      return jsonResponse({
        ok: true,
        action: 'qbank.attest',
        updated: 1,
        revision: { qb_moo_902: returnedRevision },
        assessment: { qb_moo_902: { gate: 'ready', blockers: [], warnings: [] } },
        commit: 'https://github.example/commit/draft-not-confirmed',
      });
    }
    return jsonResponse(serverState({
      question: postCompleted
        ? validDomQuestion({ revision: returnedRevision, status: 'draft' })
        : original,
    }));
  };
  const harness = await startHarness({
    fetchImpl,
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const { controller, document } = harness;
  await makeCurrentQuestionPreviewReady(harness);
  for (const id of ['confirm-clinical', 'confirm-evidence', 'confirm-originality']) {
    await setChecked(document, id);
  }
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.equal(controller.state.original.revision, original.revision);
  assert.equal(controller.state.original.status, 'draft');
  assert.deepEqual(controller.state.sessionActions, [],
    'a status-mismatched refresh never enters the success ledger');
  assert.equal(controller.state.completedHoldKey, null);
  assert.equal(controller.state.qbankMessage, '');
  assert.match(document.getElementById('qbank-action-error').textContent, /refresh_failed/);
  assert.doesNotMatch(document.app.textContent, /Attested 1 question/);
});

test('save-time 401 reauthentication retries the exact captured attestation and manifest revision', async () => {
  const warning = {
    code: 'stem.negative_lead_in',
    field: 'stem',
    message: 'Confirm that the negative lead-in is intentional.',
  };
  const warningAssessment = () => ({ gate: 'warning', blockers: [], warnings: [warning] });
  const attestedRevision = testRevision('reauth-attested');
  let current = validDomQuestion();
  const posts = [];
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      const key = options.headers['x-faculty-key'];
      posts.push({ body, key });
      if (key !== 'correct-key') {
        return jsonResponse({ error: { code: 'unauthorized', message: 'Wrong key.' } }, {
          ok: false,
          status: 401,
        });
      }
      current = { ...current, status: 'attested', revision: attestedRevision };
      return jsonResponse({
        ok: true,
        action: 'qbank.attest',
        updated: 1,
        revision: { qb_moo_902: attestedRevision },
        assessment: { qb_moo_902: warningAssessment() },
        commit: null,
      });
    }
    return jsonResponse(serverState({ question: current }));
  };
  const { controller, document, window } = await startHarness({ fetchImpl, assessItemImpl: warningAssessment });
  await makeCurrentQuestionPreviewReady({ controller, document, window });
  for (const id of ['confirm-clinical', 'confirm-evidence', 'confirm-originality']) {
    await setChecked(document, id);
  }
  await setChecked(document, 'ack-stem-negative_lead_in');
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.equal(posts.length, 1);
  assert.ok(document.getElementById('faculty-key'));
  controller.state.server.manifestRevision = 'c'.repeat(40);
  controller.state.confirmations.clinical = false;
  const keyInput = document.getElementById('faculty-key');
  keyInput.value = 'correct-key';
  await keyInput.parentNode.parentNode.dispatch('submit');
  await flushAsyncWork();

  assert.equal(posts.length, 2);
  assert.equal(posts[0].body.manifestRevision, DEFAULT_MANIFEST_REVISION);
  assert.deepEqual(posts[1].body, posts[0].body);
  assert.equal(controller.state.original.revision, attestedRevision);
  assert.equal(document.activeElement?.getAttribute('id'), 'qbank-action-result');
});

test('attestation keeps the captured entry and confirmations immutable while POST and refresh are pending', async () => {
  const warning = {
    code: 'stem.pending_warning',
    field: 'stem',
    message: 'Acknowledge the pending synthetic warning.',
  };
  const warningAssessment = () => ({ gate: 'warning', blockers: [], warnings: [warning] });
  const postGate = deferred();
  const refreshGate = deferred();
  const attestedRevision = testRevision('pending-attested');
  let gets = 0;
  let posted;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      posted = JSON.parse(options.body);
      return postGate.promise;
    }
    gets += 1;
    if (gets === 1) return jsonResponse(serverState());
    return refreshGate.promise;
  };
  const { controller, document, window } = await startHarness({ fetchImpl, assessItemImpl: warningAssessment });
  await makeCurrentQuestionPreviewReady({ controller, document, window });
  for (const id of ['confirm-clinical', 'confirm-evidence', 'confirm-originality']) {
    await setChecked(document, id);
  }
  await setChecked(document, 'ack-stem-pending_warning');
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.equal(controller.state.pending, true);
  assert.equal(document.getElementById('console-background')?.getAttribute('inert'), '');
  assert.match(document.getElementById('qbank-action-result').textContent,
    /Saving and confirming this attestation/);
  assert.doesNotMatch(document.getElementById('qbank-action-result').textContent, /Attested/);
  const clinical = document.getElementById('confirm-clinical');
  clinical.checked = false;
  await clinical.dispatch('change');
  const pendingStem = document.getElementById('question-stem');
  pendingStem.value = 'Attestation-time mutation must not enter state.';
  await pendingStem.dispatch('input');
  await document.getElementById('lock-console').dispatch('click');
  assert.equal(controller.state.confirmations.clinical, true);
  assert.equal(controller.state.editor.stem, validDomQuestion().stem);
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902');
  assert.ok(controller.state.server);

  postGate.resolve(jsonResponse({
    ok: true,
    action: 'qbank.attest',
    updated: 1,
    revision: { qb_moo_902: attestedRevision },
    assessment: { qb_moo_902: warningAssessment() },
    commit: null,
  }));
  await flushAsyncWork();
  assert.equal(controller.state.pending, true);
  assert.deepEqual(posted.items, [{
    id: 'qb_moo_902',
    revision: testRevision('revision-one'),
    reviewedRevision: testRevision('revision-one'),
    acknowledgedWarnings: ['stem.pending_warning'],
  }]);

  refreshGate.resolve(jsonResponse(serverState({
    question: validDomQuestion({ status: 'attested', revision: attestedRevision }),
  })));
  await flushAsyncWork();
  assert.equal(controller.state.pending, false);
  assert.equal(controller.state.original.status, 'attested');
  assert.equal(controller.state.original.revision, attestedRevision);
});

test('save and refresh keep the editor and navigation inert until the captured revision is confirmed', async () => {
  const first = validDomQuestion({ id: 'qb_moo_901', revision: testRevision('pending-first') });
  const second = validDomQuestion({
    id: 'qb_moo_902',
    revision: testRevision('pending-second'),
    stem: 'A second queue item should remain unopened. What is the diagnosis?',
  });
  const postGate = deferred();
  const refreshGate = deferred();
  let gets = 0;
  let posted;
  const savedRevision = testRevision('pending-saved');
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      posted = JSON.parse(options.body);
      return postGate.promise;
    }
    gets += 1;
    if (gets === 1) return jsonResponse(serverState({ questions: [first, second] }));
    return refreshGate.promise;
  };
  const { controller, document } = await startHarness({
    fetchImpl,
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });

  const savedStem = 'This captured draft must survive both deferred requests. What is the diagnosis?';
  await setValue(document, 'question-stem', savedStem);
  await document.getElementById('save-draft').dispatch('click');
  await flushAsyncWork();

  assert.equal(controller.state.pending, true);
  assert.equal(document.getElementById('console-background')?.getAttribute('inert'), '');
  const pendingStem = document.getElementById('question-stem');
  pendingStem.value = 'A post-click mutation must not enter state.';
  await pendingStem.dispatch('input');
  const selector = document.getElementById('review-item-selector');
  selector.value = 'question:qb_moo_902';
  await selector.dispatch('change');
  await document.getElementById('lock-console').dispatch('click');
  assert.equal(controller.state.editor.stem, savedStem);
  assert.equal(controller.state.selectedId, 'qb_moo_901');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_901');
  assert.ok(controller.state.server);

  postGate.resolve(jsonResponse({
    ok: true,
    action: 'qbank.save-draft',
    revision: savedRevision,
    assessment: { gate: 'ready', blockers: [], warnings: [] },
    commit: null,
  }));
  await flushAsyncWork();
  assert.equal(controller.state.pending, true);
  assert.equal(document.getElementById('console-background')?.getAttribute('inert'), '');
  const refreshStem = document.getElementById('question-stem');
  refreshStem.value = 'A refresh-time mutation must also be ignored.';
  await refreshStem.dispatch('input');
  assert.equal(controller.state.editor.stem, savedStem);

  refreshGate.resolve(jsonResponse(serverState({
    questions: [
      { ...structuredClone(posted.item), status: 'draft', revision: savedRevision },
      second,
    ],
  })));
  await flushAsyncWork();
  assert.equal(controller.state.pending, false);
  assert.equal(controller.state.original.revision, savedRevision);
  assert.equal(controller.state.editor.stem, savedStem);
  assert.deepEqual(controller.state.dirtyFields, []);
});

test('fails closed when authenticated state omits concurrency or assessment context', async () => {
  const incomplete = serverState();
  delete incomplete.manifestPages;
  incomplete.qbank[0] = { ...incomplete.qbank[0] };
  delete incomplete.qbank[0].revision;
  const { controller, document } = await startHarness({
    fetchImpl: async () => jsonResponse(incomplete),
  });
  assert.equal(controller.state.server, null);
  assert.match(document.app.textContent, /incomplete state/i);
  assert.equal(document.activeElement?.getAttribute('role'), 'alert');
});

for (const [name, manifestRevision] of [
  ['missing', undefined],
  ['blank', ' '.repeat(40)],
  ['non-hex', 'g'.repeat(40)],
  ['39-character', 'a'.repeat(39)],
  ['65-character', 'a'.repeat(65)],
  ['non-string', 7],
]) {
  test(`fails closed when authenticated state has a ${name} manifest revision`, async () => {
    const payload = serverState();
    if (manifestRevision === undefined) delete payload.manifestRevision;
    else payload.manifestRevision = manifestRevision;
    const { controller, document } = await startHarness({
      fetchImpl: async () => jsonResponse(payload),
    });

    assert.equal(controller.state.server, null);
    assert.match(document.app.textContent, /incomplete state/i);
  });
}

for (const [name, qbankRevision] of [
  ['missing', undefined],
  ['blank', ' '.repeat(40)],
  ['non-hex', 'g'.repeat(40)],
  ['39-character', 'a'.repeat(39)],
  ['65-character', 'a'.repeat(65)],
  ['non-string', 7],
]) {
  test(`fails closed when authenticated state has a ${name} question-bank revision`, async () => {
    const payload = serverState();
    if (qbankRevision === undefined) delete payload.qbankRevision;
    else payload.qbankRevision = qbankRevision;
    const { controller, document } = await startHarness({
      fetchImpl: async () => jsonResponse(payload),
    });

    assert.equal(controller.state.server, null);
    assert.match(document.app.textContent, /incomplete state/i);
  });
}

test('a successful load with a changed manifest revision invalidates all review-session approval state', async () => {
  let manifestRevision = DEFAULT_MANIFEST_REVISION;
  const fetchImpl = async () => jsonResponse(serverState({ manifestRevision }));
  const { controller } = await startHarness({ fetchImpl });

  controller.state.reviewedRevisions.set('qb_moo_902', validDomQuestion().revision);
  controller.state.confirmations = {
    clinical: true,
    evidence: true,
    originalityAndNoPhi: true,
  };

  manifestRevision = 'c'.repeat(40);
  assert.equal(await controller.load({ silent: true }), true);

  assert.deepEqual([...controller.state.reviewedRevisions], []);
  assert.deepEqual(controller.state.confirmations, {
    clinical: false,
    evidence: false,
    originalityAndNoPhi: false,
  });
});

test('a valid changed-manifest GET invalidates approvals even when post-write revision confirmation fails', async () => {
  let manifestRevision = DEFAULT_MANIFEST_REVISION;
  const fetchImpl = async () => jsonResponse(serverState({ manifestRevision }));
  const { controller } = await startHarness({ fetchImpl });

  controller.state.reviewedRevisions.set('qb_moo_902', validDomQuestion().revision);
  controller.state.confirmations = {
    clinical: true,
    evidence: true,
    originalityAndNoPhi: true,
  };
  manifestRevision = 'c'.repeat(40);

  const loaded = await controller.load({
    silent: true,
    expectedRevisions: { qb_moo_902: testRevision('not-the-returned-revision') },
    preserveOnError: true,
  });

  assert.equal(loaded, false);
  assert.deepEqual([...controller.state.reviewedRevisions], []);
  assert.deepEqual(controller.state.confirmations, {
    clinical: false,
    evidence: false,
    originalityAndNoPhi: false,
  });
});

test('fails closed when manifest pages are blank or question revisions are not exact SHA-256 hex', async () => {
  const emptyManifestHarness = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({ manifestPages: [] })),
  });
  assert.equal(emptyManifestHarness.controller.state.server, null);
  assert.match(emptyManifestHarness.document.app.textContent, /incomplete state/i);

  const blankPageState = serverState({ manifestPages: ['t_mood.md', '   '] });
  const blankPageHarness = await startHarness({
    fetchImpl: async () => jsonResponse(blankPageState),
  });
  assert.equal(blankPageHarness.controller.state.server, null);
  assert.match(blankPageHarness.document.app.textContent, /incomplete state/i);

  const shortRevisionState = serverState({
    question: validDomQuestion({ revision: 'a'.repeat(63) }),
  });
  const shortRevisionHarness = await startHarness({
    fetchImpl: async () => jsonResponse(shortRevisionState),
  });
  assert.equal(shortRevisionHarness.controller.state.server, null);
  assert.match(shortRevisionHarness.document.app.textContent, /incomplete state/i);

  const nonHexRevisionState = serverState({
    question: validDomQuestion({ revision: 'g'.repeat(64) }),
  });
  const nonHexRevisionHarness = await startHarness({
    fetchImpl: async () => jsonResponse(nonHexRevisionState),
  });
  assert.equal(nonHexRevisionHarness.controller.state.server, null);
  assert.match(nonHexRevisionHarness.document.app.textContent, /incomplete state/i);
});

test('shortcut saves a dirty selected question only in Edit question', async () => {
  let current = validDomQuestion();
  const posts = [];
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      posts.push(body);
      current = { ...structuredClone(body.item), status: 'draft', revision: testRevision('shortcut-revision') };
      return jsonResponse({
        ok: true,
        action: 'qbank.save-draft',
        revision: testRevision('shortcut-revision'),
        assessment: { gate: 'ready', blockers: [], warnings: [] },
        commit: null,
      });
    }
    return jsonResponse(serverState({ question: current }));
  };
  const { document, window } = await startHarness({ fetchImpl });
  await setValue(document, 'question-stem', 'Save this question with the keyboard?');
  let shortcut = await window.dispatch('keydown', {
    metaKey: false,
    ctrlKey: true,
    key: 's',
  });
  await flushAsyncWork();
  assert.equal(shortcut.defaultPrevented, true);
  assert.equal(posts.length, 0);
  assert.equal(document.status.textContent, 'Open Edit question to save this draft.');

  await document.getElementById('view-draft').dispatch('click');
  shortcut = await window.dispatch('keydown', {
    metaKey: true,
    ctrlKey: false,
    key: 's',
  });
  await flushAsyncWork();
  assert.equal(shortcut.defaultPrevented, true);
  assert.equal(posts.length, 0);
  assert.equal(document.status.textContent, 'Open Edit question to save this draft.');

  await document.getElementById('view-edit').dispatch('click');
  shortcut = await window.dispatch('keydown', {
    metaKey: false,
    ctrlKey: true,
    key: 's',
  });
  await flushAsyncWork();
  assert.equal(shortcut.defaultPrevented, true);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].action, 'qbank.save-draft');
  assert.equal(posts[0].target, undefined);
});

test('Ctrl or Command S in the unsaved-navigation modal saves and continues its destination', async () => {
  const first = validDomQuestion({
    id: 'qb_moo_901',
    revision: testRevision('shortcut-guard-first'),
  });
  const second = validDomQuestion({
    id: 'qb_moo_902',
    revision: testRevision('shortcut-guard-second'),
    stem: 'A second saved question is the guarded destination. What is the diagnosis?',
  });
  const savedRevision = testRevision('shortcut-guard-saved');
  let questions = [first, second];
  const posts = [];
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      posts.push(body);
      questions = questions.map(questionItem => questionItem.id === body.id
        ? { ...structuredClone(body.item), status: 'draft', revision: savedRevision }
        : questionItem);
      return jsonResponse({
        ok: true,
        action: 'qbank.save-draft',
        revision: savedRevision,
        assessment: { gate: 'ready', blockers: [], warnings: [] },
        commit: null,
      });
    }
    return jsonResponse(serverState({ questions }));
  };
  const { controller, document, window } = await startHarness({
    fetchImpl,
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  await document.getElementById('view-edit').dispatch('click');
  await setValue(document, 'question-stem', 'Save this guarded local candidate?');
  const selector = document.getElementById('review-item-selector');
  selector.value = 'question:qb_moo_902';
  await selector.dispatch('change');
  assert.ok(document.getElementById('unsaved-guard'));

  const shortcut = await window.dispatch('keydown', {
    metaKey: false,
    ctrlKey: true,
    key: 's',
  });
  await flushAsyncWork();

  assert.equal(shortcut.defaultPrevented, true);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].id, first.id);
  assert.equal(posts[0].item.stem, 'Save this guarded local candidate?');
  assert.equal(controller.state.selectedId, second.id);
  assert.equal(controller.state.navigationGuard, null);
  assert.equal(controller.state.navigationAfterSave, null);
  assert.equal(document.getElementById('unsaved-guard'), null);
  assert.equal(document.activeElement?.getAttribute('id'), 'review-item-selector');
});

// Single-pending fixture (Task 3, 2026-08-12): with a second pending item present,
// this one-click attest would now auto-advance onto it instead of holding — that path
// is covered by 'a successful content attest advances to the next pending content
// item'. This test pins the no-further-pending case, where the hold still applies.
test('one click attests a page: no checkboxes, all three assertions recorded', async () => {
  // 51 items × 4 clicks was the complaint. The rule this pins is that fewer
  // clicks may not mean asserting less: pressing the button must set the same
  // three flags the checkboxes set, and its label must say so.
  let items = [
    { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed', sites: ['ms3'] },
  ];
  let posted;
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      posted = JSON.parse(options.body);
      const [[slug, reviewed]] = Object.entries(posted.changes);
      items = items.map(item => (item.slug === slug
        ? { ...item, status: reviewed ? 'reviewed' : 'unreviewed' }
        : item));
      return jsonResponse({ ok: true, updated: 1, commit: 'https://github.example/commit/one-click' });
    }
    return jsonResponse(serverState({ items, questions: [] }));
  };
  const harness = await startHarness({ fetchImpl });
  const { controller, document } = harness;

  await makeCurrentContentPreviewReady(harness);

  // Nothing ticked, yet the action is already available.
  assert.deepEqual(controller.state.reviewChecks, {
    completeItemReviewed: false,
    liveReviewed: false,
    separateTabReviewed: false,
    liveUnavailableAcknowledged: false,
    accuracy: false,
    interactions: false,
  });
  const button = document.getElementById('attest-current-item');
  assert.equal(button.disabled, false, 'a ready learner surface is the only precondition');
  assert.match(button.textContent, /reviewed · accurate for MS3 · links tested/);
  assert.equal(button.getAttribute('aria-keyshortcuts'), 'a');

  await button.dispatch('click');
  await flushAsyncWork();

  assert.deepEqual(posted, { target: 'content', changes: { 't_mood.md': true }, reasons: {} });
  assert.equal(controller.state.contentMessage, 'Attested t_mood.md.');
  // Nothing else is pending in this filter, so the item is held rather than skipped:
  // the confirmation and commit link stay on screen.
  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
  assert.equal(controller.state.completedHoldKey, 'page:t_mood.md');
});

test('one click is withheld when the learner surface never rendered', async () => {
  // "I reviewed this item in the separate tab" is not a claim a button press can
  // make for the reviewer, so a failed preview keeps the granular path.
  const harness = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      items: [{ slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' }],
      questions: [],
    })),
  });
  const { controller, document, window } = harness;

  await reportPreviewStatus(window, controller, 'error');
  const button = document.getElementById('attest-current-item');
  assert.equal(button.textContent, 'Attest this page', 'no one-click label');
  assert.equal(button.getAttribute('aria-keyshortcuts'), null, 'no keyboard shortcut either');
  assert.equal(button.disabled, true);
});

test('a clean ready-preview draft renders ONE compound receipt control', async () => {
  const harness = await startHarnessWithReadyPreviewDraft();
  const { document } = harness;
  const compound = document.getElementById('review-compound');
  assert.ok(compound, 'compound checkbox renders');
  assert.equal(compound.getAttribute('aria-keyshortcuts'), 'r');
  assert.match(
    compound.parentNode.textContent,
    /I reviewed this draft at its saved revision and its live rendering/,
  );
  assert.equal(document.getElementById('review-saved-revision'), null, 'separate draft box gone');
  assert.equal(document.getElementById('review-live-preview'), null, 'separate live box gone');
});

test('checking the compound receipt records both state slices atomically; unchecking clears both', async () => {
  const harness = await startHarnessWithReadyPreviewDraft();
  const { controller, document } = harness;
  await setChecked(document, 'review-compound');
  const item = controller.state.reviewItems.find(candidate => candidate.type === 'question');
  assert.equal(
    controller.state.reviewedRevisions.get(item.identity), item.revision,
    'revision-anchored receipt recorded',
  );
  assert.equal(controller.state.reviewChecks.liveReviewed, true);
  await setChecked(document, 'review-compound', false);
  assert.equal(controller.state.reviewedRevisions.has(item.identity), false);
  assert.equal(controller.state.reviewChecks.liveReviewed, false);
});

test('a degraded preview keeps the separate explicit acknowledgments', async () => {
  const harness = await startHarnessWithFailedPreviewDraft();
  const { document } = harness;
  assert.equal(document.getElementById('review-compound'), null, 'no compound on degraded path');
  assert.ok(document.getElementById('review-saved-revision'), 'separate draft box present');
});

test('a dirty draft renders no compound control and the hint remains', async () => {
  const harness = await startHarnessWithReadyPreviewDraft({ dirty: true });
  const { document } = harness;
  assert.equal(document.getElementById('review-compound'), null);
  assert.ok(document.getElementById('review-saved-revision'));
});

// Batch auto-enroll with sticky exclusion (2026-08-12 efficiency pass, Task 2): earning a
// review receipt is the signal that adds a draft to the batch tray by default, so a reviewer
// who already ticked the review box does not have to separately hunt down the tray checkbox.
// An explicit tray uncheck is a sticky exclusion that survives unrelated re-renders; losing
// the receipt (the reviewer un-checks the review control, or a revision moves underneath it)
// forgets that exclusion — there is nothing left to exclude from once the tray drops the item.
test('earning a receipt auto-enrolls the item in the batch selection', async () => {
  const harness = await startHarnessWithReadyPreviewDraft();
  const { controller, document } = harness;
  const item = controller.state.reviewItems.find(candidate => candidate.type === 'question');
  await setChecked(document, 'review-compound');
  assert.equal(controller.state.batchSelection.has(item.identity), true);
  assert.equal(
    document.getElementById(`batch-select-${item.identity}`).checked, true,
    'tray checkbox itself renders checked',
  );
});

test('auto-enrollment remains visibly undoable after receipt-driven advance', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { controller, document } = harness;

  await setChecked(document, 'review-compound');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_903', 'receipt advances to the next draft');
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), true);
  assert.equal(controller.state.batchSelection.has('qb_moo_902'), true);

  const feedback = document.getElementById('batch-enrollment-feedback');
  assert.ok(feedback, 'the cross-item batch consequence remains visible after auto-advance');
  assert.match(feedback.textContent, /qb_moo_902 .*added to (?:this )?batch/i);

  const undo = document.getElementById('undo-batch-enrollment');
  assert.ok(undo, 'the automatic batch choice has a direct Undo');
  await undo.dispatch('click');

  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), true,
    'Undo changes batch membership, not the saved-review receipt');
  assert.equal(controller.state.batchSelection.has('qb_moo_902'), false);
  assert.equal(controller.state.batchExclusions.has('qb_moo_902'), true,
    'Undo becomes the existing sticky batch exclusion');
  assert.match(document.getElementById('batch-enrollment-feedback').textContent,
    /qb_moo_902 .*removed from (?:this )?batch/i);

  await setValue(document, 'review-item-selector', 'question:qb_moo_902', 'change');
  assert.equal(document.getElementById('batch-select-qb_moo_902').checked, false,
    'the tray reflects the undone membership when the reviewer returns');
});

test('a warning receipt stays individual-only and never claims automatic batch enrollment', async () => {
  const warning = {
    code: 'stem.synthetic_warning',
    field: 'stem',
    message: 'Confirm this synthetic warning individually.',
  };
  const harness = await startHarness({
    assessItemImpl: () => ({ gate: 'warning', blockers: [], warnings: [warning] }),
  });
  const { controller, document, window } = harness;
  await document.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  await document.getElementById('view-draft').dispatch('click');

  await setChecked(document, 'review-compound');

  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), true,
    'the exact-revision receipt still records');
  assert.equal(controller.state.batchSelection.has('qb_moo_902'), false,
    'warning questions remain individual-only');
  assert.match(document.getElementById('batch-enrollment-feedback').textContent,
    /qb_moo_902 .*individual/i);
  assert.equal(document.getElementById('undo-batch-enrollment'), null);
});

test('an explicit uncheck is a sticky exclusion that survives an unrelated re-render', async () => {
  const harness = await startHarnessWithReadyPreviewDraft();
  const { controller, document } = harness;
  const item = controller.state.reviewItems.find(candidate => candidate.type === 'question');
  await setChecked(document, 'review-compound');
  await setChecked(document, `batch-select-${item.identity}`, false);
  assert.equal(controller.state.batchSelection.has(item.identity), false);
  assert.equal(controller.state.batchExclusions.has(item.identity), true);
  assert.equal(document.getElementById(`batch-select-${item.identity}`).checked, false);
  // Toggling an unrelated confirmation forces another full rail re-render; the exclusion
  // must not be pruned or forgotten just because renderBatchTray ran again.
  await setChecked(document, 'confirm-clinical');
  assert.equal(controller.state.batchSelection.has(item.identity), false);
  assert.equal(controller.state.batchExclusions.has(item.identity), true);
});

test('losing and re-earning a receipt clears the exclusion and re-enrolls', async () => {
  const harness = await startHarnessWithReadyPreviewDraft();
  const { controller, document } = harness;
  const item = controller.state.reviewItems.find(candidate => candidate.type === 'question');
  await setChecked(document, 'review-compound');
  await setChecked(document, `batch-select-${item.identity}`, false);
  await setChecked(document, 'review-compound', false); // receipt lost
  assert.equal(
    controller.state.batchExclusions.has(item.identity), false,
    'receipt loss clears the exclusion',
  );
  assert.equal(controller.state.batchSelection.has(item.identity), false);
  assert.equal(
    document.getElementById(`batch-select-${item.identity}`), null,
    'the item leaves the tray entirely without a receipt',
  );
  await setChecked(document, 'review-compound'); // re-earn
  assert.equal(controller.state.batchSelection.has(item.identity), true);
  assert.equal(controller.state.batchExclusions.has(item.identity), false);
});

// Auto-advance (2026-08-12 efficiency pass, Task 3). Two independent advance paths:
// a recorded compound receipt moves to the next unreceipted draft in the visible
// filter (advanceToNextUnreceipted), and a successful content attest moves to the
// next pending page or tool (advanceToNextPendingContent, wired through load()'s
// existing hold mechanism). Both stop at the end of the queue without wrapping, and
// both leave a navigation-guarded or genuinely-last item exactly where it was.

function lastAnnouncement(harness) {
  return harness.document.status.textContent;
}

// Two compound-eligible drafts: qb_moo_902 sorts first and is selected, ready, and in
// Draft view on return; qb_moo_903 sorts second and is left completely untouched so it
// is exactly the next unreceipted draft in visibleReviewItems() order.
async function startHarnessWithTwoReadyDrafts() {
  const first = validDomQuestion();
  const second = validDomQuestion({
    id: 'qb_moo_903',
    revision: testRevision('second-ready-draft'),
    stem: 'A second ready draft should remain available for auto-advance to land on.',
  });
  const harness = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({ questions: [first, second] })),
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const { controller, document, window } = harness;
  await document.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  await document.getElementById('view-draft').dispatch('click');
  return harness;
}

// Two unreviewed content items: t_mood.md (page) sorts first and is selected with a
// completed Review -> Resolve -> Confirm rail; mse.html (tool) sorts second and is left
// untouched so it is exactly the next pending content item.
async function startHarnessWithTwoPendingContentItems({
  questions = [],
  nextQbankRevision = null,
  postReceipt = {},
} = {}) {
  let items = [
    { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' },
    { slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'unreviewed' },
  ];
  let qbankRevision = 'a'.repeat(40);
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      const posted = JSON.parse(options.body);
      const [[slug, reviewed]] = Object.entries(posted.changes);
      items = items.map(item => (item.slug === slug
        ? { ...item, status: reviewed ? 'reviewed' : 'unreviewed' }
        : item));
      if (nextQbankRevision) qbankRevision = nextQbankRevision;
      return jsonResponse({
        ok: true,
        updated: 1,
        commit: 'https://github.example/commit/content-advance',
        ...postReceipt,
      });
    }
    return jsonResponse(serverState({ items, questions, qbankRevision }));
  };
  const harness = await startHarness({ fetchImpl });
  await completeCurrentContentReview(harness);
  return harness;
}

// A single unreviewed content item: attesting it leaves nothing else pending, so the
// pre-existing hold-to-show-the-receipt behavior is the only reachable outcome.
async function startHarnessWithOnePendingContentItem() {
  let items = [{ slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'unreviewed' }];
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      const posted = JSON.parse(options.body);
      const [[slug, reviewed]] = Object.entries(posted.changes);
      items = items.map(item => (item.slug === slug
        ? { ...item, status: reviewed ? 'reviewed' : 'unreviewed' }
        : item));
      return jsonResponse({ ok: true, updated: 1, commit: 'https://github.example/commit/content-last' });
    }
    return jsonResponse(serverState({ items, questions: [] }));
  };
  const harness = await startHarness({ fetchImpl });
  await completeCurrentContentReview(harness);
  return harness;
}

test('checking the compound receipt advances to the next unreceipted draft', async () => {
  const harness = await startHarnessWithTwoReadyDrafts(); // q1 selected, q2 unreceipted
  const { controller, document } = harness;
  await setChecked(document, 'review-compound');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_903',
    'selection moved to the next unreceipted draft');
});

test('the last receipt announces completion and stays put', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { controller, document, window } = harness;
  await setChecked(document, 'review-compound'); // q1 -> advances to q2
  assert.equal(controller.state.selectedKey, 'question:qb_moo_903');
  // q2 needs its own ready-preview, Draft-view setup before its compound box renders —
  // the same sequence startHarnessWithTwoReadyDrafts ran for q1.
  await document.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  await document.getElementById('view-draft').dispatch('click');
  await setChecked(document, 'review-compound'); // q2 = last unreceipted draft
  assert.equal(controller.state.selectedKey, 'question:qb_moo_903', 'stays on last');
  assert.match(lastAnnouncement(harness), /all drafts .* hold receipts/i);
});

test('a recorded receipt that leaves other drafts pending announces the compact remaining count', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { document } = harness;
  await setChecked(document, 'review-compound');
  assert.equal(lastAnnouncement(harness), 'Receipt recorded — 1 of 2 drafts remaining; added to batch.');
});

test('a recorded receipt for an item already excluded from the batch announces the exclusion', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { controller, document } = harness;
  // A sticky exclusion already in effect for q1 (independent of how it got there —
  // toggleBatchMember, or surviving an earlier receipt cycle) must be read as-is when
  // this receipt records, not treated as a fresh enrollment.
  controller.state.batchExclusions.add('qb_moo_902');
  await setChecked(document, 'review-compound');
  assert.equal(controller.state.batchExclusions.has('qb_moo_902'), true, 'stays excluded');
  assert.equal(controller.state.batchSelection.has('qb_moo_902'), false, 'never auto-enrolled while excluded');
  assert.equal(lastAnnouncement(harness), 'Receipt recorded — 1 of 2 drafts remaining; excluded from batch.');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_903', 'still advances past the excluded item');
});

test('auto-advance never fires while a navigation guard is active', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { controller, document } = harness;
  // { target, returnFocus } is the actual shape requestNavigation assigns (~app.mjs:813);
  // advanceToNextUnreceipted only checks truthiness, so the exact contents do not matter.
  controller.state.navigationGuard = { target: { kind: 'lock' }, returnFocus: 'lock-console' };
  const before = controller.state.selectedKey;
  // Receipt via the state path: a real guard makes the console-background inert, which
  // would block the click too, but this pins the function's own defensive check.
  await setChecked(document, 'review-compound');
  assert.equal(controller.state.selectedKey, before);
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), true,
    'the receipt itself still records; only the jump is suppressed');
});

test('a successful content attest advances to the next pending content item', async () => {
  const harness = await startHarnessWithTwoPendingContentItems();
  const { controller, document } = harness;
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();
  assert.equal(controller.state.selectedKey, 'tool:mse.html');
  assert.equal(controller.state.completedHoldKey, null, 'nothing held once the advance lands');
});

test('a confirmed content attest preserves unchanged question receipts and batch enrollment', async () => {
  const question = validDomQuestion();
  const harness = await startHarnessWithTwoPendingContentItems({ questions: [question] });
  const { controller, document } = harness;
  const beforeManifestRevision = controller.state.server.manifestRevision;
  const beforeQbankRevision = controller.state.server.qbankRevision;
  controller.state.reviewedRevisions.set(question.id, question.revision);
  controller.state.batchSelection.add(question.id);

  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.equal(controller.state.server.manifestRevision, beforeManifestRevision);
  assert.equal(controller.state.server.qbankRevision, beforeQbankRevision);
  assert.equal(controller.state.reviewedRevisions.get(question.id), question.revision,
    'an unrelated content confirmation keeps the exact-revision question receipt');
  assert.equal(controller.state.batchSelection.has(question.id), true,
    'the reviewer does not have to rebuild an unchanged batch');

  await setValue(document, 'review-item-selector', `question:${question.id}`, 'change');
  await document.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(harness.window, controller, 'ready');
  await document.getElementById('view-draft').dispatch('click');
  assert.equal(controller.state.reviewedRevisions.get(question.id), question.revision,
    'returning to the question still shows the exact-revision receipt in session state');
  assert.equal(document.getElementById(`batch-select-${question.id}`).checked, true);
});

test('a changed question-bank revision conservatively resets question progress with an explicit notice', async () => {
  const question = validDomQuestion();
  const harness = await startHarnessWithTwoPendingContentItems({
    questions: [question],
    nextQbankRevision: 'c'.repeat(40),
  });
  const { controller, document } = harness;
  controller.state.reviewedRevisions.set(question.id, question.revision);
  controller.state.batchSelection.add(question.id);
  controller.state.batchExclusions.add('qb_moo_999');

  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.equal(controller.state.reviewedRevisions.size, 0);
  assert.equal(controller.state.batchSelection.size, 0);
  assert.equal(controller.state.batchExclusions.size, 0);
  const notice = document.getElementById('review-reset-notice');
  assert.ok(notice, 'the reset is visible rather than silently discarding review work');
  assert.match(notice.textContent, /question-bank revision changed/i);
  assert.match(notice.textContent, /receipts? and batch selection .*reset/i);
});

test('current-item feedback is scoped while the session ledger retains an auto-advanced success', async () => {
  const harness = await startHarnessWithTwoPendingContentItems();
  const { controller, document } = harness;

  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();
  assert.equal(controller.state.selectedKey, 'tool:mse.html');

  const currentFeedback = document.getElementById('content-action-result');
  assert.ok(!currentFeedback || !currentFeedback.textContent.includes('Attested t_mood.md.'),
    'the page receipt is not presented as the newly selected tool result');
  const ledger = document.getElementById('session-action-ledger');
  assert.ok(ledger, 'confirmed writes remain available in a compact session ledger');
  assert.match(ledger.textContent, /Attested t_mood\.md\./);
  assert.equal(document.links().some(link => (
    ledger.contains(link)
    && link.getAttribute('href') === 'https://github.example/commit/content-advance'
  )), true, 'the ledger keeps the confirmed commit receipt');
});

test('the confirmed-action ledger links the rolling pull request returned by the server', async () => {
  const harness = await startHarnessWithTwoPendingContentItems({
    postReceipt: { pullRequest: 'https://github.example/pull/42' },
  });
  const { document } = harness;

  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  const ledger = document.getElementById('session-action-ledger');
  assert.ok(ledger);
  assert.equal(document.links().some(link => (
    ledger.contains(link)
    && link.getAttribute('href') === 'https://github.example/pull/42'
    && link.textContent.includes('View rolling PR')
  )), true);
});

test('a pull-request housekeeping failure stays distinct from the confirmed commit', async () => {
  const harness = await startHarnessWithTwoPendingContentItems({
    postReceipt: {
      pullRequest: null,
      pullRequestError: true,
      pullRequestFailure: {
        code: 'github_request_failed',
        message: 'The repository request failed. Try again later.',
        retryable: true,
      },
    },
  });
  const { controller, document } = harness;

  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.equal(controller.state.sessionActions.length, 1, 'the confirmed write is retained');
  assert.equal(controller.state.sessionActions[0].pullRequestError, true);
  const ledger = document.getElementById('session-action-ledger');
  assert.match(ledger.textContent, /1 review-request warning/i);
  assert.match(ledger.textContent, /commit confirmed; rolling review request needs attention/i);
  assert.match(ledger.textContent, /View commit ↗ Commit confirmed/i,
    'the link and warning remain separate phrases for assistive technology');
  assert.match(lastAnnouncement(harness), /Attested t_mood\.md\./);
  assert.match(lastAnnouncement(harness), /rolling review request needs attention/i);
  const alert = document.getElementById('review-request-repair-alert');
  assert.equal(alert?.getAttribute('role'), 'alert');
  assert.match(alert?.textContent, /github_request_failed/);
  assert.match(alert?.textContent, /repository request failed/i);
});

test('Lock clears the temporary review sitting, reset notice, and action ledger', async () => {
  const question = validDomQuestion();
  const harness = await startHarnessWithTwoPendingContentItems({ questions: [question] });
  const { controller, document } = harness;
  controller.state.reviewedRevisions.set(question.id, question.revision);
  controller.state.batchSelection.add(question.id);
  controller.state.batchEnrollmentFeedback = { id: question.id, status: 'added' };
  controller.state.reviewResetNotice = 'Temporary reset explanation.';

  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();
  assert.equal(controller.state.sessionActions.length, 1);

  await document.getElementById('lock-console').dispatch('click');

  assert.equal(controller.state.server, null);
  assert.equal(controller.state.reviewedRevisions.size, 0);
  assert.equal(controller.state.batchSelection.size, 0);
  assert.equal(controller.state.batchExclusions.size, 0);
  assert.equal(controller.state.batchEnrollmentFeedback, null);
  assert.equal(controller.state.reviewResetNotice, '');
  assert.deepEqual(controller.state.sessionActions, []);
  assert.ok(document.getElementById('faculty-key'), 'the locked login is shown');
  assert.equal(document.getElementById('review-session-status'), null);
});

test('the last content attest keeps the completed-hold receipt view', async () => {
  const harness = await startHarnessWithOnePendingContentItem();
  const { controller, document } = harness;
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();
  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
  assert.equal(controller.state.completedHoldKey, 'page:t_mood.md',
    'no further pending items: existing hold-to-show-receipt behavior kept');
});

// Ruling (a) (2026-08-12 efficiency pass, Task 4): the content-advance wiring in
// load() gets the same navigationGuard check advanceToNextUnreceipted already has —
// defensive symmetry, not a reachable path today (a content attest never leaves
// unsaved question-editor state behind for a guard to hold open).
test('a navigation guard suppresses the content advance and keeps the existing hold', async () => {
  const harness = await startHarnessWithTwoPendingContentItems();
  const { controller, document } = harness;
  // Direct state path (matches the qbank guard test above): a real guard would also
  // make the console background inert, which would block the click too, but this
  // pins load()'s own defensive check around the advance-key computation.
  controller.state.navigationGuard = { target: { kind: 'lock' }, returnFocus: 'lock-console' };
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();
  assert.equal(controller.state.selectedKey, 'page:t_mood.md', 'guard suppressed the advance');
  assert.equal(controller.state.completedHoldKey, 'page:t_mood.md',
    'existing hold behavior kept instead of advancing to mse.html');
});

// Ruling (b) (2026-08-12 efficiency pass, Task 4): advanceToNextUnreceipted's forward-
// only scan (index > start) cannot see unreceipted drafts that sit BEFORE the
// just-receipted item — a reviewer who jumps ahead via the item selector must never
// hear the terminal "all drafts hold receipts" announcement while those earlier
// drafts are still open. The fix re-scans the whole visible list (minus the item
// just receipted) to decide the terminal case; the forward-only scan still decides
// whether — and where — to advance. No wrap: a deliberate jump is never overridden.
test('a receipt on a later draft reports what remains earlier in the list without moving', async () => {
  const harness = await startHarnessWithTwoReadyDrafts(); // q1 selected & ready; q2 untouched
  const { controller, document, window } = harness;
  await setValue(document, 'review-item-selector', 'question:qb_moo_903', 'change');
  // q2 needs its own ready-preview, Draft-view setup before its compound box renders —
  // the same sequence startHarnessWithTwoReadyDrafts ran for q1.
  await document.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  await document.getElementById('view-draft').dispatch('click');
  await setChecked(document, 'review-compound'); // receipts q2 — the LAST item positionally
  assert.equal(controller.state.selectedKey, 'question:qb_moo_903',
    'no movement: q1 lies earlier, not after, so the sitting does not wrap back to it');
  assert.equal(lastAnnouncement(harness),
    'Receipt recorded — 1 of 2 drafts remaining earlier in the list.');
  assert.notEqual(lastAnnouncement(harness), 'All drafts in this filter hold receipts.',
    'q1 is still unreceipted: no false terminal announcement');
});

// Final-review fix wave (2026-08-12), Fix 3 (PROBE6): the same forward-only-scan gap
// ruling (b) fixed for the terminal announcement above also applies to the ADVANCING
// announcement — it must report the whole-visible-list unreceipted count (like the
// terminal and earlier-only branches already do), not just what the forward scan
// happens to see. forward[0] still decides where the sitting moves; only the
// announced count changes.
test('a receipt on a middle draft announces the whole-list remaining count, not just what lies ahead', async () => {
  const first = validDomQuestion();
  const second = validDomQuestion({
    id: 'qb_moo_903',
    revision: testRevision('probe6-middle-draft'),
    stem: 'A middle draft, jumped to directly and receipted first.',
  });
  const third = validDomQuestion({
    id: 'qb_moo_904',
    revision: testRevision('probe6-last-draft'),
    stem: 'A third draft sorting after the middle one, left untouched for auto-advance to land on.',
  });
  const harness = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({ questions: [first, second, third] })),
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const { controller, document, window } = harness;
  // Jump straight to the MIDDLE draft, leaving q1 (earlier in the list) unreceipted —
  // the forward-only scan can never see it, but the announcement must still count it.
  await setValue(document, 'review-item-selector', 'question:qb_moo_903', 'change');
  await document.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(window, controller, 'ready');
  await document.getElementById('view-draft').dispatch('click');
  await setChecked(document, 'review-compound'); // receipts the middle draft

  assert.equal(controller.state.selectedKey, 'question:qb_moo_904',
    'forward[0] still drives the move — advances to the next later draft');
  assert.equal(lastAnnouncement(harness),
    'Receipt recorded — 2 of 3 drafts remaining; added to batch.',
    'whole-list count (q1 earlier + q3 later), not the 1 forward-only match');
});

// Task 4: the R keyboard shortcut. Copies the pre-existing A shortcut's guard
// structure verbatim (target tag checks, modifier checks, an aria-keyshortcuts gate)
// against #review-compound instead of #attest-current-item.
test('R toggles the compound receipt and advances; ignored in form fields', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { controller, document } = harness;
  await pressKey(harness, 'r');
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), true,
    'the receipt recorded');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_903', 'advanced');

  // question-stem is a <textarea>, always present in the DOM regardless of the
  // current view (renderQuestionEditor renders alongside Live/Draft, only hidden) —
  // focusing it and pressing R must not touch state.
  document.getElementById('question-stem').focus();
  const before = controller.state.reviewedRevisions.size;
  await pressKey(harness, 'r');
  assert.equal(controller.state.reviewedRevisions.size, before, 'ignored while a textarea is focused');
});

test('R with a modifier held is ignored', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { controller } = harness;
  await pressKey(harness, 'r', { metaKey: true });
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), false);
});

test('R does nothing when no compound receipt control is rendered', async () => {
  // Content-only fixture (no questions): the currently selected item is a page, so
  // #review-compound never renders. Must not throw (box is null) and must not change
  // anything — pressKey rejecting here would already fail the test.
  const harness = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({ questions: [] })),
  });
  const { controller, document } = harness;
  assert.equal(document.getElementById('review-compound'), null);
  const before = controller.state.selectedKey;
  await pressKey(harness, 'r');
  assert.equal(controller.state.selectedKey, before);
});

// The sitting is a LOOP, and the loop is what the shortcut exists for: `R` … `R` …
// `R` down a filtered queue of clean drafts. Every other R test presses the key once,
// so none of them can see that the advance's own focus target (#review-item-selector,
// a <select>) becomes the next keypress's event.target and trips R's own form-field
// guard. Two consecutive presses is the smallest case that exercises the composition.
test('R receipts consecutive drafts — the advance never parks focus somewhere R is deaf', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { controller, document } = harness;

  await pressKey(harness, 'r');
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_902'), true, 'first receipt recorded');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_903', 'advanced to the second draft');

  assert.equal(controller.state.viewMode, 'draft',
    'the advance carries Draft preview forward, so the compound receipt can render on arrival');
  assert.equal(document.getElementById('question-view-draft').getAttribute('hidden'), null,
    'the draft pane is the visible one');

  // The advanced-to item reloads its preview; the reviewer WAITS for that (a load, not
  // an action) and the ready report must not undo the carried view.
  await document.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(harness.window, controller, 'ready');
  assert.equal(controller.state.viewMode, 'draft', 'a ready report leaves the carried view alone');
  assert.ok(document.getElementById('review-compound'),
    'the compound control renders on the item the advance landed on');

  // R is deaf to select/input/textarea targets, so parking focus on the <select> item
  // selector would silently end the keyboard sitting after a single item.
  assert.notEqual(document.activeElement?.getAttribute('id'), 'review-item-selector',
    'the advance must not park focus on the item-selector <select>');

  await pressKey(harness, 'r');
  assert.equal(controller.state.reviewedRevisions.has('qb_moo_903'), true,
    'second receipt recorded — one keypress per draft, with no interleaved view click');
  assert.equal(controller.state.reviewChecks.liveReviewed, true,
    'and it carries the live-render half, exactly as the first receipt did');
});

// The carry is scoped to the receipt-driven advance. Deliberately jumping to an item
// to inspect it still opens on the deployed learner surface.
test('manual navigation still lands on Live deploy — the Draft carry is advance-only', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { controller, document } = harness;
  assert.equal(controller.state.viewMode, 'draft', 'fixture starts in Draft preview');

  await document.getElementById('review-item-selector').dispatch('change', {
    target: { value: 'question:qb_moo_903' },
  });
  assert.equal(controller.state.viewMode, 'live',
    'the item selector resets to Live deploy as before');

  await pressKey(harness, 'ArrowUp');
  assert.equal(controller.state.viewMode, 'live', 'arrow navigation resets too');
});

// Task 4: ArrowUp/ArrowDown move the review-list selection through the same order
// the item selector renders (visibleReviewItems()).
test('ArrowDown/ArrowUp move the review selection through the visible list', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { controller, document } = harness;
  await pressKey(harness, 'ArrowDown');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_903');
  // A successful move focuses the item selector (the file's existing "landed on a
  // new item" convention) — a real <select> then owns further arrow keys natively,
  // the same as any other focused form control. Clearing focus here isolates this
  // assertion to the handler's own logic rather than depending on native <select>
  // keyboard behavior, which this fake DOM does not model.
  document.activeElement = null;
  await pressKey(harness, 'ArrowUp');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902');
});

test('ArrowDown/ArrowUp are ignored in a form field and stop at the ends of the list', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { controller, document } = harness;

  document.getElementById('question-stem').focus();
  await pressKey(harness, 'ArrowDown');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902', 'ignored while a textarea is focused');

  document.activeElement = null;
  await pressKey(harness, 'ArrowUp'); // already first: nothing earlier, no-op
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902');

  document.activeElement = null;
  await pressKey(harness, 'ArrowDown');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_903');

  document.activeElement = null; // clear the selector focus the successful move above set
  await pressKey(harness, 'ArrowDown'); // already last: nothing further, no-op
  assert.equal(controller.state.selectedKey, 'question:qb_moo_903');
});

// Final-review fix wave (2026-08-12), Fix 1 (CRITICAL): every mouse path to a new
// review item (the item selector, Previous, Next) routes through requestNavigation(),
// which raises the unsaved-work guard when the editor is dirty. The arrow handler
// must do the same instead of calling setSelectedReviewKey directly — otherwise a
// reviewer with unsaved edits loses them to a stray arrow keypress.
test('ArrowDown raises the unsaved-work guard instead of silently navigating a dirty draft', async () => {
  const harness = await startHarnessWithTwoReadyDrafts(); // q1 selected & ready; q2 untouched
  const { controller, document } = harness;
  await document.getElementById('view-edit').dispatch('click');
  const localStem = 'A dirtied stem must raise the guard, not lose the edit to an arrow key.';
  await setValue(document, 'question-stem', localStem);
  await document.getElementById('view-draft').dispatch('click');

  // Focus something that is neither a form field nor otherwise exempt from the arrow
  // handler, so this pins the new guard check rather than the pre-existing tag check.
  document.getElementById('selected-item-title').focus();
  await pressKey(harness, 'ArrowDown');

  assert.ok(document.getElementById('unsaved-guard'), 'guard modal raised instead of navigating');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902', 'selection unchanged');
  assert.equal(controller.state.editor.stem, localStem, 'dirtied editor text retained');
});

test('arrows do nothing while pending, while the navigation guard is open, or while the reopen confirmation is open', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { controller, document } = harness;

  // Direct state path (matches the auto-advance guard tests above): pins the
  // handler's own defensive check independent of everything else a real
  // pending/guard/modal state would also disable.
  controller.state.pending = true;
  await pressKey(harness, 'ArrowDown');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902', 'inert while pending');
  controller.state.pending = false;

  controller.state.navigationGuard = { target: { kind: 'lock' }, returnFocus: 'lock-console' };
  await pressKey(harness, 'ArrowDown');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902', 'inert while the navigation guard is open');
  controller.state.navigationGuard = null;

  controller.state.reopenConfirmation = { key: controller.state.selectedKey, reviewed: false };
  await pressKey(harness, 'ArrowDown');
  assert.equal(controller.state.selectedKey, 'question:qb_moo_902', 'inert while the reopen confirmation is open');
});

/* ---- qbank one-press confirmations (2026-08-13) --------------------------------
   The content path has collapsed its three checks into one fully-labeled button
   since #341; these pin the symmetric qbank behaviour. The governing invariant is
   the one currentAttestationEligibility already encodes: a button may presume the
   reviewer's FACULTY JUDGMENT assertions (and must then state them in its label),
   never their evidence-of-having-looked — the revision-anchored receipt and the
   live-render check stay hard preconditions on both the single and batch paths. */

const QBANK_CONFIRMATION_SUMMARY =
  'answer & rationale verified · evidence anchored · original, no PHI';

test('a review-complete draft offers a one-press attest whose label states all three confirmations', async () => {
  const harness = await startHarnessWithReadyPreviewDraft();
  const { controller, document } = harness;
  document.getElementById('review-compound').click();

  const button = document.getElementById('attest-current-item');
  assert.ok(button.textContent.includes(QBANK_CONFIRMATION_SUMMARY),
    'the label carries the assertions the press will record');
  assert.equal(button.disabled, false,
    'enabled without the three boxes ticked — the press is what records them');
  assert.equal(controller.state.confirmations.clinical, false,
    'and nothing is pre-ticked in state before the press');
});

test('the one-press attest never presumes the review receipt', async () => {
  // No compound receipt recorded, so the review path is incomplete and the button
  // must stay disabled. Only the three faculty confirmations are ever presumed.
  const harness = await startHarnessWithReadyPreviewDraft();
  assert.equal(harness.document.getElementById('attest-current-item').disabled, true,
    'no receipt, no attest — evidence-of-having-looked is never assumed');
});

test('the three confirmation checkboxes remain available for one-at-a-time recording', async () => {
  const harness = await startHarnessWithReadyPreviewDraft();
  const { controller, document } = harness;
  document.getElementById('review-compound').click();
  for (const id of ['confirm-clinical', 'confirm-evidence', 'confirm-originality']) {
    assert.ok(document.getElementById(id), `${id} still rendered`);
  }
  await setChecked(document, 'confirm-clinical');
  assert.equal(controller.state.confirmations.clinical, true, 'the granular path still works');
});

test('the one-press attest commits the same payload the three checkboxes would have', async () => {
  let posted = null;
  const current = validDomQuestion();
  const fetchImpl = async (url, options = {}) => {
    if (options.method === 'POST') {
      posted = JSON.parse(options.body);
      return jsonResponse({
        ok: true,
        action: 'qbank.attest',
        updated: 1,
        revision: { qb_moo_902: testRevision('revision-attested') },
        assessment: { qb_moo_902: { gate: 'ready', blockers: [], warnings: [] } },
        commit: 'https://github.example/commit/one-press',
      });
    }
    return jsonResponse(serverState({ question: current }));
  };
  const harness = await startHarness({
    fetchImpl,
    assessItemImpl: () => ({ gate: 'ready', blockers: [], warnings: [] }),
  });
  const { controller, document } = harness;
  await makeCurrentQuestionPreviewReady(harness);
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  assert.deepEqual(Object.keys(posted).sort(), [
    'action', 'confirmations', 'items', 'manifestRevision',
  ], 'payload shape byte-identical to the granular path');
  assert.deepEqual(posted.confirmations, {
    clinical: true, evidence: true, originalityAndNoPhi: true,
  }, 'the same three flags commit');
  assert.deepEqual(posted.items, [{
    id: 'qb_moo_902',
    revision: testRevision('revision-one'),
    reviewedRevision: testRevision('revision-one'),
  }], 'the per-item receipt still rides along, unchanged and unassumed');
  // The press records the three, commits them, and the post-attest reset clears them
  // again — so a one-press attest can never leak its confirmations onto the next item.
  assert.deepEqual(controller.state.confirmations, {
    clinical: false, evidence: false, originalityAndNoPhi: false,
  }, 'confirmations do not survive the attest that consumed them');
});

test('the batch commit is a one-press action that states all three confirmations', async () => {
  const harness = await startHarnessWithTwoReadyDrafts();
  const { controller, document } = harness;
  document.getElementById('review-compound').click();       // receipt q1, advance to q2
  await document.getElementById('learner-preview-frame').dispatch('load');
  await reportPreviewStatus(harness.window, controller, 'ready');
  document.getElementById('review-compound').click();       // receipt q2

  const batch = document.getElementById('attest-selected-drafts');
  assert.ok(batch, 'the tray renders a commit button');
  assert.ok(batch.textContent.includes(QBANK_CONFIRMATION_SUMMARY),
    'the batch label states the three confirmations one press will record');
  assert.equal(batch.disabled, false,
    'enabled on receipts alone — the three boxes are no longer a separate gate');
  assert.equal(controller.state.confirmations.clinical, false, 'nothing pre-ticked');
});

test('a batch with no receipts stays blocked however the confirmations are recorded', async () => {
  // The tray's own gate is the per-item receipt, never the faculty confirmations —
  // making the confirmations one-press must not let an unreceipted cohort through.
  const harness = await startHarnessWithTwoReadyDrafts();
  const { document } = harness;
  const batch = document.getElementById('attest-selected-drafts');
  assert.equal(batch ? batch.disabled : true, true,
    'no receipts, no batch commit');
});

/* Re-sign by change (2026-09-25). A read-only list of the corrections that changed signed
   pages, and each page's "what changed since you signed". Pinned here: the list costs
   nothing until it is opened, nothing in it signs, a page opened from it lands on its own
   change, and after one page is signed the next page from THAT correction opens — still
   one press, one page. */

const DRIFT = at => `Content changed since faculty review on ${at}; awaiting re-attestation.`;

function driftedItem(slug, title, at = '2026-07-01') {
  return { slug, title, kind: 'page', status: 'unreviewed', stale: true, at, reason: DRIFT(at), sites: ['ms3'] };
}

const CORRECTION_STATEMENT = 'I have reviewed these corrections and attest to every page they '
  + 'changed, as each page reads today.';

const CHANGES_VIEW = {
  view: 'changes',
  statement: CORRECTION_STATEMENT,
  branch: 'main',
  generatedAt: '2026-09-25T14:05:00.000Z',
  drifted: 3,
  partial: false,
  unchecked: [],
  unexplained: [],
  groups: [
    { id: 'pr:773', pr: 773, sha: '7'.repeat(40), title: 'Major/Moderate findings', date: '2026-09-24T12:00:00Z',
      url: 'https://github.com/o/r/commit/773', slugs: ['rapid_review.md', 't_mood.md'] },
    { id: 'pr:767', pr: 767, sha: '6'.repeat(40), title: 'Jurisdiction corrections', date: '2026-07-01T15:00:00Z',
      url: 'https://github.com/o/r/commit/767', slugs: ['ddx.md', 't_mood.md'] },
  ],
  pages: {
    'rapid_review.md': { title: 'Rapid review', kind: 'page', at: '2026-07-01', changes: [{ id: 'pr:773', sameDay: false }] },
    't_mood.md': { title: 'Mood disorders', kind: 'page', at: '2026-07-01',
      changes: [{ id: 'pr:773', sameDay: false }, { id: 'pr:767', sameDay: true }] },
    'ddx.md': { title: 'Differential diagnosis', kind: 'page', at: '2026-07-01', changes: [{ id: 'pr:767', sameDay: true }] },
  },
};

function diffView(slug, sha = '') {
  return {
    view: 'diff',
    slug,
    since: sha ? null : '2026-07-01',
    base: 'b'.repeat(40),
    head: sha || 'c'.repeat(40),
    commit: sha ? { sha, pr: 767, title: 'Jurisdiction corrections', date: '2026-07-01T15:00:00Z', url: '' } : null,
    compareUrl: 'https://github.com/o/r/compare/b...c',
    files: [{
      path: `01_Core/${slug}`,
      status: 'modified',
      changed: true,
      truncated: false,
      tooLarge: false,
      hunks: [{ oldStart: 3, newStart: 3, rows: [
        { kind: 'context', segments: [{ t: 'eq', s: '## Lithium' }] },
        { kind: 'change', segments: [
          { t: 'eq', s: 'Maintenance level ' },
          { t: 'del', s: '0.8-1.2' },
          { t: 'add', s: '0.6-1.0' },
          { t: 'eq', s: ' mEq/L' },
        ] },
      ] }],
    }],
    record: [],
  };
}

function resignHarnessFetch({ diffStatus = 200 } = {}) {
  let items = [
    { slug: 'anx.md', title: 'Anxiety disorders', kind: 'page', status: 'unreviewed', sites: ['ms3'] },
    driftedItem('ddx.md', 'Differential diagnosis'),
    driftedItem('t_mood.md', 'Mood disorders'),
    driftedItem('rapid_review.md', 'Rapid review'),
  ];
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url, 'https://faculty.example');
    calls.push({ method: options.method || 'GET', view: parsed.searchParams.get('view'), params: parsed.searchParams, body: options.body });
    if (options.method === 'POST') {
      const posted = JSON.parse(options.body);
      if (posted.mode === 'correction') {
        // The server's rule, restated: a drifted page is re-signed when every change since
        // its signature is one of the named corrections.
        const named = new Set(posted.corrections);
        const signed = items.filter(item => item.stale && (CHANGES_VIEW.pages[item.slug]?.changes || [])
          .every(change => named.has(change.id))).map(item => item.slug);
        items = items.map(item => (signed.includes(item.slug)
          ? { slug: item.slug, title: item.title, kind: item.kind, sites: item.sites, status: 'reviewed' }
          : item));
        return jsonResponse({ ok: true, target: 'content', mode: 'correction', updated: signed.length,
          commit: signed.length ? 'https://github.example/commit/correction' : null,
          signed: signed.map(slug => ({ slug, was: 'drifted' })), excluded: [] });
      }
      const [[slug, reviewed]] = Object.entries(posted.changes);
      items = items.map(item => (item.slug === slug
        ? { slug: item.slug, title: item.title, kind: item.kind, sites: item.sites, status: reviewed ? 'reviewed' : 'unreviewed' }
        : item));
      return jsonResponse({ ok: true, updated: 1, commit: 'https://github.example/commit/resign' });
    }
    if (parsed.searchParams.get('view') === 'changes') return jsonResponse(CHANGES_VIEW);
    if (parsed.searchParams.get('view') === 'diff') {
      if (diffStatus !== 200) {
        return jsonResponse({ error: { code: 'github_unavailable', message: 'GitHub is unavailable.' } }, { ok: false, status: diffStatus });
      }
      return jsonResponse(diffView(parsed.searchParams.get('slug'), parsed.searchParams.get('sha') || ''));
    }
    return jsonResponse(serverState({ items, questions: [] }));
  };
  return { fetchImpl, calls };
}

async function openDetails(element) {
  assert.ok(element, 'Missing disclosure');
  element.open = true;
  await element.dispatch('toggle');
  await flushAsyncWork();
}

test('Re-sign by change is lazy, lists each correction, and offers one signing control per correction', async () => {
  const { fetchImpl, calls } = resignHarnessFetch();
  const { document } = await startHarness({ fetchImpl });

  const section = document.getElementById('resign-by-change');
  assert.ok(section, 'drifted pages exist, so the section is offered');
  assert.equal(section.open, false);
  assert.equal(document.getElementById('resign-summary-text').textContent,
    'Re-sign by change · 3 pages changed after you signed');
  assert.equal(calls.some(call => call.view), false, 'nothing is asked of GitHub until it is opened');

  await openDetails(section);
  assert.equal(calls.filter(call => call.view === 'changes').length, 1);
  const group = document.getElementById('resign-group-pr-773');
  assert.ok(group);
  assert.match(group.textContent, /#773 Major\/Moderate findings · 2 pages · 2 to re-sign · 2026-09-24/);
  // A change that landed on the signing day may already have been read: said, not hidden.
  assert.match(document.getElementById('resign-group-pr-767').textContent,
    /landed on 2026-07-01, the day you signed, so you may already have read it/);
  assert.match(document.getElementById('resign-group-pr-767').textContent, /Also changed by #773/);

  // Since 2026-09-26 each correction carries exactly one signing control, AFTER its pages and
  // their diffs; nothing else in the section signs, and opening everything posts nothing.
  const buttons = document.elements().filter(element => element.tagName === 'BUTTON' && section.contains(element));
  assert.ok(buttons.length >= 4);
  const signing = buttons.filter(button => /^Sign #/.test(button.textContent));
  assert.deepEqual(signing.map(button => button.getAttribute('id')).sort(),
    ['sign-correction-button-pr-767', 'sign-correction-button-pr-773']);
  for (const button of buttons.filter(candidate => !signing.includes(candidate))) {
    assert.doesNotMatch(button.textContent, /attest|sign all|sign every|approve/i, button.textContent);
  }
  const body = group.children.find(child => child.className === 'resign-group-body');
  assert.equal(body.children.at(-1).getAttribute('id'), 'sign-correction-pr-773', 'the control comes after the pages');
  assert.match(body.children.at(-1).textContent, /Signing says: “I have reviewed these corrections/);
  assert.equal(calls.some(call => call.method === 'POST'), false);
});

test('Sign this correction re-signs the pages it fully explains, and counts toward the next correction', async () => {
  const { fetchImpl, calls } = resignHarnessFetch();
  const { document } = await startHarness({ fetchImpl });
  await openDetails(document.getElementById('resign-by-change'));
  await openDetails(document.getElementById('resign-group-pr-773'));
  await openDetails(document.getElementById('resign-group-pr-767'));

  // t_mood.md was also changed by #767, so #773 alone explains one of its two pages.
  const first = document.getElementById('sign-correction-button-pr-773');
  assert.equal(first.textContent, 'Sign #773 — re-signs 1 page');
  assert.match(document.getElementById('sign-correction-pr-773').textContent, /1 page here was also changed by #767/);
  await first.dispatch('click');
  await flushAsyncWork();
  let posts = calls.filter(call => call.method === 'POST');
  assert.deepEqual(JSON.parse(posts[0].body), {
    target: 'content', mode: 'correction', statement: CORRECTION_STATEMENT, corrections: ['pr:773'],
  });
  assert.match(document.getElementById('many-page-receipt').textContent, /Signed 1 page or tool\./);

  // #773 is now signed in this sitting, so #767 explains both of its pages.
  const second = document.getElementById('sign-correction-button-pr-767');
  assert.equal(second.textContent, 'Sign #767 — re-signs 2 pages');
  await second.dispatch('click');
  await flushAsyncWork();
  posts = calls.filter(call => call.method === 'POST');
  assert.equal(posts.length, 2);
  assert.deepEqual(JSON.parse(posts[1].body).corrections, ['pr:773', 'pr:767']);
  assert.match(document.getElementById('resign-summary-text').textContent, /every changed page is re-signed/);
});

/* The baseline (2026-09-26): one press over everything that needs a signature. */

const BASELINE_STATEMENT = 'I have reviewed this content and attest to it as it reads today: it is '
  + 'clinically accurate, supported by its cited evidence, original, and free of protected health '
  + 'information.';

function baselineHarnessFetch({ pressFails = false, forecast, rollingPr, questionPreview } = {}) {
  let items = [
    { slug: 'anx.md', title: 'Anxiety disorders', kind: 'page', status: 'unreviewed', reason: 'New page awaiting review.', sites: ['ms3'] },
    driftedItem('t_mood.md', 'Mood disorders'),
    { slug: 'mse-tool', title: 'MSE', kind: 'tool', status: 'unreviewed', sites: ['ms3'] },
  ];
  const preview = {
    view: 'batch',
    mode: 'baseline',
    statement: BASELINE_STATEMENT,
    branch: 'attest/pending',
    sign: [
      { slug: 'anx.md', title: 'Anxiety disorders', kind: 'page', was: 'pending', pendingReason: 'New page awaiting review.' },
      { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', was: 'drifted', pendingReason: '' },
    ],
    excluded: [{ slug: 'mse-tool', title: 'MSE', kind: 'tool', was: 'pending',
      reason: 'Its own review label says "draft". Changing that label is a content change (ADR-003 §6), so it is not signed here.' }],
    questions: { manifestRevision: 'b'.repeat(40),
      sign: [{ id: 'qb_moo_900', revision: 'c'.repeat(64), category: 'mood', stem: 'A fictional inpatient reports sadness.' }], excluded: [] },
    ...(forecast ? { forecast } : {}),
  };
  if (questionPreview !== undefined) preview.questions = questionPreview;
  const branchSync = rollingPr ? {
    isolated: true, aheadBy: 1, behindBy: 0, rollingPr, rollingPrChecked: true,
    branch: 'attest/pending', baseBranch: 'main', reasons: [], alarmed: false,
  } : null;
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url, 'https://faculty.example');
    calls.push({ method: options.method || 'GET', view: parsed.searchParams.get('view'), params: parsed.searchParams, body: options.body });
    if (options.method === 'POST') {
      if (pressFails) return { ok: false, status: 504, json: async () => { throw new SyntaxError('Unexpected token <'); } };
      const posted = JSON.parse(options.body);
      const signed = preview.sign.filter(item => !(posted.exclude || []).includes(item.slug));
      items = items.map(item => (signed.some(entry => entry.slug === item.slug)
        ? { slug: item.slug, title: item.title, kind: item.kind, sites: item.sites, status: 'reviewed' }
        : item));
      return jsonResponse({ ok: true, target: 'content', mode: 'baseline', updated: signed.length,
        commit: 'https://github.example/commit/baseline', signed, excluded: preview.excluded,
        questions: { updated: 1, commit: 'https://github.example/commit/questions', signed: ['qb_moo_900'], excluded: [] } });
    }
    if (parsed.searchParams.get('view') === 'batch') return jsonResponse(structuredClone(preview));
    return jsonResponse({ ...serverState({ items, questions: [] }), ...(branchSync ? { branchSync } : {}) });
  };
  return { fetchImpl, calls, preview };
}

test('the baseline is lazy, lists what one press signs and leaves out, and sends the statement with the exclusions', async () => {
  const { fetchImpl, calls } = baselineHarnessFetch();
  const { document } = await startHarness({ fetchImpl });
  const section = document.getElementById('baseline');
  assert.ok(section);
  assert.equal(section.open, false);
  assert.equal(document.getElementById('baseline-summary-text').textContent,
    'Sign everything as it reads today · 3 pages and tools and 0 questions need review');
  assert.equal(calls.some(call => call.view === 'batch'), false, 'nothing is asked until it is opened');

  await openDetails(section);
  const previews = calls.filter(call => call.view === 'batch');
  assert.equal(previews.length, 1);
  assert.equal(previews[0].params.get('mode'), 'baseline');
  assert.match(document.getElementById('baseline-statement').textContent, /as it reads today: it is clinically accurate/);
  assert.match(document.getElementById('baseline-sign-list').textContent, /Anxiety disorders.*never signed/);
  assert.match(document.getElementById('baseline-sign-list').textContent, /New page awaiting review\./);
  assert.match(document.getElementById('baseline-left-out').textContent, /Its own review label says "draft"/);
  assert.equal(document.getElementById('baseline-sign').textContent, 'Sign 2 pages and tools and attest 1 question');

  document.getElementById('baseline-include-anx-md').click();
  await flushAsyncWork();
  assert.equal(document.getElementById('baseline-sign').textContent, 'Sign 1 page or tool and attest 1 question');
  assert.equal(calls.some(call => call.method === 'POST'), false, 'unticking is not a press');

  await document.getElementById('baseline-sign').dispatch('click');
  await flushAsyncWork();
  const posts = calls.filter(call => call.method === 'POST');
  assert.equal(posts.length, 1, 'one press');
  assert.deepEqual(JSON.parse(posts[0].body), {
    target: 'content', mode: 'baseline', statement: BASELINE_STATEMENT, exclude: ['anx.md'],
    questionSnapshot: { manifestRevision: 'b'.repeat(40), items: [{ id: 'qb_moo_900', revision: 'c'.repeat(64) }] },
  });
  const receipt = document.getElementById('many-page-receipt');
  assert.match(receipt.textContent, /Signed 1 page or tool\. Attested 1 question\. 1 left out, with the reason below\./);
  assert.ok(document.findAll('a').some(link => link.getAttribute('href') === 'https://github.example/commit/baseline'));
});

test('a baseline preview without exact question revisions cannot offer a signing press', async () => {
  const entry = { id: 'qb_moo_900', revision: 'c'.repeat(64) };
  for (const questionPreview of [null, { sign: [entry], excluded: [] },
    { manifestRevision: 'b'.repeat(40), sign: [{ id: entry.id }], excluded: [] },
    { manifestRevision: 'b'.repeat(40), sign: [{ ...entry, revision: 'old' }], excluded: [] },
    { manifestRevision: 'b'.repeat(40), sign: [entry, entry], excluded: [] },
  ]) {
    const { fetchImpl, calls } = baselineHarnessFetch({ questionPreview });
    const { document } = await startHarness({ fetchImpl });
    await openDetails(document.getElementById('baseline'));
    assert.equal(Boolean(document.getElementById('baseline-sign')), false);
    assert.match(document.getElementById('baseline-body').textContent, /reload|revision/i);
    assert.equal(calls.some(call => call.method === 'POST'), false);
  }
});

test('baseline submits the captured question revisions until an explicit preview refresh', async () => {
  for (const refresh of [false, true]) {
    const { fetchImpl, calls, preview } = baselineHarnessFetch();
    const { document } = await startHarness({ fetchImpl });
    await openDetails(document.getElementById('baseline'));
    preview.questions.manifestRevision = 'd'.repeat(40);
    preview.questions.sign[0].revision = 'e'.repeat(64);
    if (refresh) {
      await document.getElementById('baseline-refresh').dispatch('click');
      await flushAsyncWork();
    }
    await document.getElementById('baseline-sign').dispatch('click');
    await flushAsyncWork();
    const body = JSON.parse(calls.find(call => call.method === 'POST').body);
    assert.deepEqual(body.questionSnapshot, {
      manifestRevision: (refresh ? 'd' : 'b').repeat(40),
      items: [{ id: 'qb_moo_900', revision: (refresh ? 'e' : 'c').repeat(64) }],
    });
  }
});

/* The forecast (2026-09-30): before the press, one line says what it leaves undone and whether
   the review request will then pass its sign-off check -- and it follows the ticks. */
test('before the press, one line says what it leaves undone and whether the review request will pass', async () => {
  const forecast = {
    reviewRequest: true, baseBranch: 'main', behindBy: 0, signedInRequest: ['t_mood.md'], partial: false,
    pages: {
      'anx.md': { title: 'Anxiety disorders', inRequest: false, okNow: true, resignOk: true, rowChangedOnMain: false },
      't_mood.md': { title: 'Mood disorders', inRequest: true, okNow: false, resignOk: true, rowChangedOnMain: false },
    },
  };
  const { fetchImpl, calls } = baselineHarnessFetch({ forecast, rollingPr: 'https://github.com/jmoss333/psychiatry-clerkship/pull/895' });
  const { document } = await startHarness({ fetchImpl });
  await openDetails(document.getElementById('baseline'));
  const line = () => document.getElementById('baseline-forecast');
  assert.equal(line().getAttribute('data-request'), 'pass');
  assert.equal(line().textContent, 'Before you press: Signing 2 pages (and attesting 1 question) leaves 1 tool still waiting '
    + 'for you (1 left out; see Left out). Review request #895 should then pass its sign-off check.');
  assert.equal(line().className, 'resign-progress');
  assert.equal(document.getElementById('baseline-sign').getAttribute('aria-describedby'), 'baseline-forecast');

  document.getElementById('baseline-include-t_mood-md').click();
  await flushAsyncWork();
  assert.equal(line().getAttribute('data-request'), 'refused', 'unticking a page signed in the request changes the forecast');
  assert.match(line().textContent,
    /Review request #895 would still be refused\. Mood disorders was signed in the request and has changed since: tick it to re-sign\.$/);
  assert.equal(line().className, 'session-notice individual', 'a refusal is drawn as a notice that needs a decision');
  assert.equal(calls.some(call => call.method === 'POST'), false, 'the forecast is not a press');

  document.getElementById('baseline-include-t_mood-md').click();
  await flushAsyncWork();
  document.getElementById('baseline-include-anx-md').click();
  await flushAsyncWork();
  assert.equal(line().getAttribute('data-request'), 'pass', 'a page not signed in the request never refuses it');
  assert.match(line().textContent, /leaves 1 page and 1 tool still waiting for you \(1 unticked, 1 left out; see Left out\)/);
});

test('an older server with no forecast gets an honest "could not be checked", never a pass', async () => {
  const { fetchImpl } = baselineHarnessFetch();
  const { document } = await startHarness({ fetchImpl });
  await openDetails(document.getElementById('baseline'));
  const line = document.getElementById('baseline-forecast');
  assert.equal(line.getAttribute('data-request'), 'unknown');
  assert.match(line.textContent, /Whether the review request will then pass its sign-off check could not be checked\.$/);
});

test('the #895 path: main changed a signed page, so the line says update the branch first -- ticking cannot fix it', async () => {
  const forecast = {
    reviewRequest: true, baseBranch: 'main', behindBy: 2, signedInRequest: ['t_mood.md'], partial: false,
    pages: {
      'anx.md': { title: 'Anxiety disorders', inRequest: false, okNow: true, resignOk: true, rowChangedOnMain: false },
      't_mood.md': { title: 'Mood disorders', inRequest: true, okNow: false, resignOk: false, rowChangedOnMain: false },
    },
  };
  const { fetchImpl, calls } = baselineHarnessFetch({ forecast, rollingPr: 'https://github.com/jmoss333/psychiatry-clerkship/pull/895' });
  const { document } = await startHarness({ fetchImpl });
  await openDetails(document.getElementById('baseline'));
  const line = document.getElementById('baseline-forecast');
  assert.equal(line.getAttribute('data-request'), 'refused');
  assert.match(line.textContent, /Review request #895 would still be refused\. Main has changed Mood disorders since the request was made, so its signature there no longer matches: update review request #895's branch, then press Check again here and re-sign it\.$/);
  assert.equal(/Update branch/.test(line.textContent), false, 'no button this repository does not show');
  document.getElementById('baseline-include-t_mood-md').click();
  await flushAsyncWork();
  const after = document.getElementById('baseline-forecast');
  assert.equal(after.getAttribute('data-request'), 'refused', 'unticking it does not make the request pass');
  assert.match(after.textContent, /update review request #895's branch, then press Check again here\.?/);
  assert.equal(calls.some(call => call.method === 'POST'), false);
});

test('a baseline press the server did not answer says it may have finished, and reloads the queue', async () => {
  const { fetchImpl, calls } = baselineHarnessFetch({ pressFails: true });
  const { document } = await startHarness({ fetchImpl });
  await openDetails(document.getElementById('baseline'));
  const before = calls.filter(call => call.method !== 'POST' && !call.view).length;
  await document.getElementById('baseline-sign').dispatch('click');
  await flushAsyncWork();
  assert.match(document.getElementById('many-page-receipt').textContent,
    /may have finished anyway.*pressing again is safe/);
  assert.equal(calls.filter(call => call.method !== 'POST' && !call.view).length, before + 1, 'the queue is re-read');
});

test('a page opened from a correction lands on its own change, and signing it opens the next one', async () => {
  const { fetchImpl, calls } = resignHarnessFetch();
  const harness = await startHarness({ fetchImpl });
  const { controller, document } = harness;
  await openDetails(document.getElementById('resign-by-change'));
  await openDetails(document.getElementById('resign-group-pr-773'));

  await document.getElementById('resign-start-pr-773').dispatch('click');
  await flushAsyncWork();
  assert.equal(controller.state.selectedKey, 'page:rapid_review.md');
  assert.equal(document.getElementById('resign-group-progress').textContent,
    'Re-signing #773: 0 of 2 pages re-signed. After you sign this page, the next page this correction changed opens.');
  const since = calls.filter(call => call.view === 'diff');
  assert.equal(since.length, 1);
  assert.equal(since[0].params.get('slug'), 'rapid_review.md');
  assert.equal(since[0].params.has('sha'), false, 'the rail shows everything since signing');
  const body = document.getElementById('changes-since-signed-body');
  assert.ok(body);
  assert.equal(body.textContent.includes('Maintenance level 0.8-1.20.6-1.0 mEq/L'), true);
  assert.equal(document.findAll('del').some(node => node.textContent === '0.8-1.2'), true);
  assert.equal(document.findAll('ins').some(node => node.textContent === '0.6-1.0'), true);

  // The page is signed the ordinary way: its own preview, its own press.
  await makeCurrentContentPreviewReady(harness);
  await document.getElementById('attest-current-item').dispatch('click');
  await flushAsyncWork();

  const posts = calls.filter(call => call.method === 'POST');
  assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].body).changes, { 'rapid_review.md': true }, 'one press, one page');
  // Alphabetically "Anxiety disorders" is next; the correction's own next page wins.
  assert.equal(controller.state.selectedKey, 'page:t_mood.md');
  assert.equal(document.getElementById('resign-group-progress').textContent.startsWith('Re-signing #773: 1 of 2'), true);
  assert.equal(calls.filter(call => call.view === 'diff' && call.params.get('slug') === 't_mood.md').length, 1,
    'the next page also opens on its own change');
  assert.match(document.getElementById('resign-summary-text').textContent, /2 pages changed after you signed/);
});

test('a correction’s own diff loads on request and a failure is said, with a retry', async () => {
  const { fetchImpl, calls } = resignHarnessFetch({ diffStatus: 502 });
  const { document } = await startHarness({ fetchImpl });
  await openDetails(document.getElementById('resign-by-change'));
  await openDetails(document.getElementById('resign-group-pr-767'));

  const toggle = document.getElementById('resign-diff-toggle-pr-767-ddx-md');
  assert.ok(toggle);
  assert.equal(toggle.textContent, 'Show what #767 changed on this page');
  await openDetails(toggle.parentNode);
  const request = calls.find(call => call.view === 'diff');
  assert.equal(request.params.get('slug'), 'ddx.md');
  assert.equal(request.params.get('sha'), '6'.repeat(40));
  const body = document.getElementById('resign-diff-body-pr-767-ddx-md');
  assert.match(body.textContent, /github_unavailable: GitHub is unavailable\./);
  assert.ok(body.children.some(child => child.tagName === 'BUTTON' && child.textContent === 'Try again'));
});

test('no Re-sign by change surface appears when nothing drifted', async () => {
  const { document } = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      items: [
        { slug: 't_mood.md', title: 'Mood disorders', kind: 'page', status: 'reviewed', stale: true,
          reason: 'No content hash recorded; re-attest to bind this review to the page text.' },
      ],
      questions: [],
    })),
  });
  assert.equal(document.getElementById('resign-by-change'), null);
  assert.equal(document.getElementById('changes-since-signed'), null,
    'an unbound row has no change to show — only drift does');
});

/* Coming from main (2026-09-29): with the sign-off branch behind main, the console offers a
   lazy disclosure naming the signed pages main changed, grouped by PR, and marks the ones whose
   waiting signature will land outdated. It asks nothing until opened and signs nothing. */

const INCOMING_VIEW = {
  view: 'incoming',
  branch: 'attest/pending',
  baseBranch: 'main',
  generatedAt: '2026-09-29T23:58:00.000Z',
  behindBy: 3,
  partial: false,
  unchecked: [],
  unattributed: [],
  groups: [{ id: 'pr:892', pr: 892, sha: '8'.repeat(40), title: 'Four communication cases',
    date: '2026-09-29T23:53:00Z', url: '', slugs: ['communication-practice.html', 'review.html'] }],
  pages: {
    'communication-practice.html': { title: 'What Do You Say Next?', kind: 'tool', inRollingPr: false, recordChanged: false },
    'review.html': { title: 'Daily Review', kind: 'tool', inRollingPr: true, recordChanged: false },
  },
};

function laggingServerState(branchLag) {
  return {
    ...serverState({ questions: [] }),
    branchLag,
    freshness: 'verified',
    branchSync: {
      isolated: true, aheadBy: 1, behindBy: branchLag, rollingPr: 'https://github.example/pull/895',
      rollingPrChecked: true, threshold: 5, reasons: [], alarmed: false,
      branch: 'attest/pending', baseBranch: 'main',
    },
  };
}

function incomingHarnessFetch(view) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url, 'https://faculty.example');
    calls.push({ method: options.method || 'GET', view: parsed.searchParams.get('view') });
    if (parsed.searchParams.get('view') === 'incoming') return jsonResponse(view);
    return jsonResponse(laggingServerState(3));
  };
  return { fetchImpl, calls };
}

test('Coming from main is lazy, groups what main changed by PR, and signs nothing', async () => {
  const { fetchImpl, calls } = incomingHarnessFetch(INCOMING_VIEW);
  const { document } = await startHarness({ fetchImpl });

  const section = document.getElementById('incoming-from-main');
  assert.ok(section, 'a lagging sign-off branch offers the disclosure');
  assert.equal(section.open, false);
  assert.equal(document.getElementById('incoming-summary-text').textContent,
    'Coming from main · which signed pages it changed');
  assert.equal(calls.some(call => call.view), false, 'nothing is asked until it is opened');

  await openDetails(section);
  assert.equal(calls.filter(call => call.view === 'incoming').length, 1);
  assert.equal(document.getElementById('incoming-summary-text').textContent,
    'Coming from main · 2 signed pages changed there since this branch split off');
  const group = document.getElementById('incoming-group-pr-892');
  assert.ok(group);
  assert.match(group.textContent, /#892 Four communication cases · 2 pages/);
  assert.match(group.textContent, /Daily Review.*Signed in the open review request, so that signature lands outdated/);
  assert.match(group.textContent, /What Do You Say Next\?.*main already counts it as pending, and learners see that from the next release/);
  const buttons = document.elements().filter(element => element.tagName === 'BUTTON' && section.contains(element));
  assert.deepEqual(buttons.map(button => button.getAttribute('id')), ['incoming-refresh']);
  assert.equal(calls.some(call => call.method === 'POST'), false, 'nothing here signs');
});

test('Coming from main never calls an incomplete check "no change"', async () => {
  const { fetchImpl } = incomingHarnessFetch({
    ...INCOMING_VIEW, partial: true, unchecked: ['review.html'], groups: [], pages: {},
  });
  const { document } = await startHarness({ fetchImpl });
  await openDetails(document.getElementById('incoming-from-main'));
  const summary = document.getElementById('incoming-summary-text').textContent;
  assert.equal(summary, 'Coming from main · the check was incomplete; open for what could not be checked');
  const body = document.getElementById('incoming-body').textContent;
  assert.match(body, /This list may be incomplete; not checked this time: review\.html\./);
  assert.doesNotMatch(body, /has not changed any page you signed/);
});

test('Coming from main is absent when the sign-off branch is not behind', async () => {
  const { document } = await startHarness({ fetchImpl: async () => jsonResponse(laggingServerState(0)) });
  assert.equal(document.getElementById('incoming-from-main'), null);
});

// ── Review bank contents (2026-10-05) ───────────────────────────────────────────────────
// A bank-bearing tool's signature covers its bank files. The desktop shows them in a read-only
// view, and the tool's sign control stays disabled — with an explicit count — until every
// section has been OPENED (expanded and on screen; this fake window has no IntersectionObserver,
// so expanding is what counts). The press then carries the bank revision it was opened at.
const BANK_FIXTURE_PATH = 'family_systems_scenarios.json';
const BANK_FIXTURE_REVISION = 'c'.repeat(40);

function bankFixtureView() {
  const file = describeBankFile(BANK_FIXTURE_PATH, JSON.stringify({
    _note: 'Synthetic scenarios.',
    scenarios: [
      { id: 'fam_one', title: 'First synthetic scenario', opening: 'A fictional parent asks for an update.' },
      { id: 'fam_two', title: 'Second synthetic scenario', opening: 'A fictional sibling disagrees with the plan.' },
    ],
  }));
  return {
    view: 'bank',
    slug: 'family-systems.html',
    title: 'Family systems practice',
    kind: 'tool',
    branch: 'attest/pending',
    head: 'd'.repeat(40),
    bankRevision: BANK_FIXTURE_REVISION,
    verified: true,
    primarySources: ['06_Family_and_Relational/family-systems-practice.html'],
    files: [{ ...file, revision: 'e'.repeat(40), sections: file.sections.map((section, index) => ({ ...section, key: String(index + 1).repeat(40) })) }],
  };
}

function bankHarnessFetch() {
  const posts = [];
  const views = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url, 'https://faculty.example');
    if ((options.method || 'GET') === 'POST') {
      posts.push(JSON.parse(options.body));
      return jsonResponse({ ok: true, target: 'content', updated: 1, commit: 'https://github.example/commit/1' });
    }
    if (parsed.searchParams.get('view') === 'bank') {
      views.push(parsed.searchParams.get('slug'));
      return jsonResponse(bankFixtureView());
    }
    return jsonResponse(serverState({
      items: [{
        slug: 'family-systems.html', title: 'Family systems practice', kind: 'tool',
        status: posts.length ? 'reviewed' : 'unreviewed',
        risk: { kind: 'clinical', level: 'moderate' },
        bankFiles: [BANK_FIXTURE_PATH],
      }],
      questions: [],
    }));
  };
  return { fetchImpl, posts, views };
}

function bankSectionElements(document) {
  return document.findAll('details').filter(element => element.className.split(' ').includes('bank-section'));
}

test('a bank-bearing tool stays unsignable until every bank section has been opened, then signs with its bank receipt', async () => {
  const { fetchImpl, posts, views } = bankHarnessFetch();
  const harness = await startHarness({ fetchImpl });
  const { document } = harness;
  assert.equal(harness.controller.state.selectedKey, 'tool:family-systems.html');
  await completeCurrentContentReview(harness);
  // Preview ready and both content checks ticked: everything but the bank is done.
  assert.equal(document.getElementById('attest-current-item').disabled, true, 'no bank view opened yet');
  assert.match(document.getElementById('rail-bank-status').textContent, /also covers 1 bank file/);
  assert.equal(views.length, 0, 'the bank is fetched only when its view is opened');

  await document.getElementById('view-bank').dispatch('click');
  await flushAsyncWork();
  assert.deepEqual(views, ['family-systems.html']);
  const sections = bankSectionElements(document);
  assert.equal(sections.length, 2, 'one section per scenario');
  assert.match(document.getElementById('bank-progress').textContent, /2 of 2 scenarios not yet opened/);

  await openDetails(sections[0]);
  assert.match(document.getElementById('rail-bank-status').textContent, /1 of 2 scenarios not yet opened/);
  assert.match(document.getElementById('rail-step-confirm').textContent, /Signing is off: 1 of 2 scenarios not yet opened/);
  assert.equal(document.getElementById('attest-current-item').disabled, true, 'one section still unopened');

  // Collapsing an opened section does not un-open it; opening the last one enables signing.
  sections[0].open = false;
  await sections[0].dispatch('toggle');
  await openDetails(sections[1]);
  assert.match(document.getElementById('rail-bank-status').textContent, /Every section opened: 2 scenarios/);
  const button = document.getElementById('attest-current-item');
  assert.equal(button.disabled, false);
  await button.dispatch('click');
  await flushAsyncWork();
  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0].changes, { 'family-systems.html': true });
  assert.deepEqual(posts[0].bankReviews, { 'family-systems.html': BANK_FIXTURE_REVISION });
});

test('a tool without bank files is unaffected by the bank gate', async () => {
  const harness = await startHarness({
    fetchImpl: async () => jsonResponse(serverState({
      items: [{ slug: 'mse.html', title: 'Mental Status Exam', kind: 'tool', status: 'unreviewed' }],
      questions: [],
    })),
  });
  await completeCurrentContentReview(harness);
  assert.equal(harness.document.getElementById('view-bank'), null);
  assert.equal(harness.document.getElementById('rail-bank-status'), null);
  assert.equal(harness.document.getElementById('attest-current-item').disabled, false);
});
