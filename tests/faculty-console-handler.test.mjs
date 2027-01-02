import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import nodeFs, { readFileSync } from 'node:fs';
import nodeOs from 'node:os';
import nodePath from 'node:path';

import {
  config,
  createHandler,
} from '../faculty-console/netlify/functions/attest.mjs';
import { clinicalMarkdown } from '../faculty-console/attestation-hash.mjs';
import { itemRevision } from '../faculty-console/netlify/functions/qbank-actions.mjs';
import { fixtureContentPreviewBody, fixtureContentPreviewSites } from './_faculty-console-preview.mjs';

const API_URL = 'https://faculty.example/api/attest';
const API_ORIGIN = new URL(API_URL).origin;
const FACULTY_KEY = 'synthetic-faculty-key';
const TOKEN = 'synthetic-github-token';
const TOKEN_USER = { name: 'Synthetic Token User', email: 'token-user@example.invalid' };
const MAX_BANK_BYTES = 4 * 1024 * 1024;
const REVIEWED_SHA = 'a'.repeat(40);
const MANIFEST_SHA = 'b'.repeat(40);
const QBANK_SHA = 'c'.repeat(40);
const SHIPPED_SHA = '7'.repeat(40);
const FIRST_WRITE_SHA = 'd'.repeat(40);
const SECOND_WRITE_SHA = 'e'.repeat(40);
const UNRELATED_RACE_SHA = 'f'.repeat(40);
const MANIFEST_RACE_SHA = '4'.repeat(40);
const SAME_ITEM_RACE_SHA = '1'.repeat(40);
const RETIREMENT_RACE_SHA = '2'.repeat(40);
const DELETION_RACE_SHA = '3'.repeat(40);
const BRANCH_HEAD_SHA = '6'.repeat(40);
const PARENT_TREE_SHA = '7'.repeat(40);
const FIRST_TREE_SHA = '8'.repeat(40);
const SECOND_TREE_SHA = '9'.repeat(40);
const FIRST_COMMIT_SHA = '0'.repeat(40);
const SECOND_COMMIT_SHA = '5'.repeat(40);
const MANIFEST_RACE_HEAD_SHA = 'a'.repeat(64);
const UNRELATED_RACE_HEAD_SHA = 'b'.repeat(64);
const SAME_ITEM_RACE_HEAD_SHA = 'c'.repeat(64);
const RETIREMENT_RACE_HEAD_SHA = 'd'.repeat(64);
const DELETION_RACE_HEAD_SHA = 'e'.repeat(64);
const MANIFEST_RACE_TREE_SHA = '1'.repeat(64);
const UNRELATED_RACE_TREE_SHA = '2'.repeat(64);
const SAME_ITEM_RACE_TREE_SHA = '3'.repeat(64);
const RETIREMENT_RACE_TREE_SHA = '4'.repeat(64);
const DELETION_RACE_TREE_SHA = '5'.repeat(64);
const UNRELATED_REVIEWED_SHA = '6'.repeat(64);

const TOPIC_META_SHA = 'ab'.repeat(20);

const REVIEWED_PATH = '13_Faculty_Resources/reviewed.json';
const MANIFEST_PATH = '13_Faculty_Resources/_automation/site_build/site_manifest.json';
const SHIPPED_PAGES_PATH = '13_Faculty_Resources/_automation/site_build/shipped_pages.json';
const TOPIC_META_PATH = 'topic_meta.json';
const QBANK_PATH = 'question_bank.json';
const COTW_REGISTRY_PATH = '08_Cases_and_Simulation/case-of-the-week/cotw_registry.json';

/* The content hash, re-derived here rather than imported from
   faculty-console/attestation-hash.mjs: a handler test that computed its expectation with
   the same function the handler uses would pass on any self-consistent rule, including a
   wrong one. tests/attestation-hash-parity.test.mjs is what pins that rule against the
   Python implementation and against git itself. */
function blobShaOf(bytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8');
  return createHash('sha1')
    .update(Buffer.from(`blob ${buffer.length}\0`, 'utf8'))
    .update(buffer)
    .digest('hex');
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function expectedCotwRegistryValue(week, slug) {
  const match = /^cotw_([0-9]{8})_(.+)_(ms3|res)\.md$/.exec(slug);
  if (!match) return null;
  const [, date, topic, audience] = match;
  assert.equal(week?.date?.replaceAll('-', ''), date);
  assert.equal(week?.topic, topic);
  const tldr = typeof week[`tldr_${audience}`] === 'string' && week[`tldr_${audience}`].trim()
    ? week[`tldr_${audience}`]
    : week.tldr;
  const projection = {
    fingerprint: 'cotw-registry/1', audience, date: week.date, topic: week.topic,
    label: week.label || week.topic, source: week[`${audience}_src`],
    read: Number.isInteger(week.read) ? week.read : (audience === 'ms3' ? 8 : 10),
    tldr,
    blueprint: Array.isArray(week.blueprint) ? week.blueprint : [],
    epa: Array.isArray(week.epa) ? week.epa : [],
    stages: ['diagnosis', 'treatment', 'team', 'exam'],
    workflow: {},
  };
  return blobShaOf(canonicalJson(projection));
}

function expectedDigest(files, sources, slug) {
  const page = files[SHIPPED_PAGES_PATH].json.pages.find(entry => entry.slug === slug);
  const lines = [page.source, ...(page.extraSources || [])]
    .sort()
    .map(source => `${source} ${blobShaOf(sources[source])}`);
  const record = files[TOPIC_META_PATH]?.json?.[slug];
  if (record !== null && typeof record === 'object' && !Array.isArray(record)) {
    const body = { ...record };
    delete body.facultyReview;
    lines.push(`topic_meta ${blobShaOf(canonicalJson(body))}`);
  }
  const cotwValue = page.cotwRegistryHash;
  if (cotwValue) lines.push(`cotw_registry ${cotwValue}`);
  return blobShaOf(`${lines.join('\n')}\n`);
}

// Fingerprint v2, computed here the long way round: the manifest shape is written out rather
// than taken from the console, and only the TEXT rule comes from attestation-hash.mjs —
// whose byte parity with the Python rule tests/attestation-hash-parity.test.mjs pins.
function expectedClinicalDigest(files, sources, slug) {
  const page = files[SHIPPED_PAGES_PATH].json.pages.find(entry => entry.slug === slug);
  const lines = ['fingerprint clinical/1', ...[page.source, ...(page.extraSources || [])]
    .sort()
    .map(source => `${source} ${source.endsWith('.md')
      ? blobShaOf(clinicalMarkdown(sources[source].toString('utf8')))
      : blobShaOf(sources[source])}`)];
  const record = files[TOPIC_META_PATH]?.json?.[slug];
  if (record !== null && typeof record === 'object' && !Array.isArray(record)) {
    const body = { ...record };
    delete body.facultyReview;
    delete body.evidenceIds;
    lines.push(`topic_meta ${blobShaOf(canonicalJson(body))}`);
  }
  if (page.cotwRegistryHash) lines.push(`cotw_registry ${page.cotwRegistryHash}`);
  return blobShaOf(`${lines.join('\n')}\n`);
}

// The working-tree bytes behind the two fixture slugs. The handler never fetches these:
// it reads one recursive git tree and takes each path's blob sha from it, which is what
// the mock below builds out of this store.
function defaultSources() {
  return {
    '01_Core/t_mood.md': Buffer.from('# Mood Disorders\n\nSynthetic page source.\n', 'utf8'),
    '04_Assessment/mse.html': Buffer.from('<!doctype html>\n<title>MSE</title>\n', 'utf8'),
  };
}

const confirmed = {
  clinical: true,
  evidence: true,
  originalityAndNoPhi: true,
};

const stems = [
  'A fictional inpatient reports persistent sadness, anhedonia, and guilt. What diagnosis best explains this syndrome?',
  'A fictional older adult develops fluctuating inattention after surgery. What syndrome is most likely?',
  'A fictional outpatient has elevated mood, little need for sleep, and pressured speech. What diagnosis best fits?',
];

function validItem({
  id = 'qb_moo_900',
  status = 'draft',
  correctKey = 'A',
  stem = stems[0],
} = {}) {
  const options = [
    { key: 'A', t: 'Major depressive disorder' },
    { key: 'B', t: 'Delirium' },
    { key: 'C', t: 'Mania' },
    { key: 'D', t: 'Adjustment disorder' },
  ].map(option => option.key === correctKey
    ? { ...option, c: true }
    : {
      ...option,
      trap: {
        name: `${option.key} discriminator`,
        note: `${option.t} does not match the defining fictional pattern.`,
      },
    });

  return {
    id,
    status,
    type: 'sba',
    category: 'mood',
    competency: ['dx'],
    difficulty: 2,
    hy: true,
    pages: ['t_mood.md'],
    link: { label: 'Open Mood Disorders', href: '?page=t_mood.md' },
    stem,
    options,
    why: 'The sustained fictional syndrome supports the keyed diagnosis.',
    pearl: 'Name the syndrome before choosing an answer.',
    evidence: 't_mood.md — fictional syndrome discriminator.',
    v2: { reserved: { keep: true } },
  };
}

function makeBank(items = [validItem()]) {
  return {
    _note: 'Synthetic handler fixture.',
    version: 1,
    items,
  };
}

// Task 1 (reviewed.schema.json) requires every ledger record to carry a valid `risk`,
// and Task 5's content-mutation handler now refuses to act on a slug whose current
// record lacks one — so every fixture record needs one, not only the ones exercised
// by Task 5's own new assertions. Kind/level are deliberately varied across the two
// slugs (clinical/high vs. general/low) so tests can tell them apart at a glance.
function defaultFiles(bank = makeBank([
  validItem(),
  validItem({ id: 'qb_moo_901', status: 'attested', correctKey: 'B', stem: stems[1] }),
  { ...validItem({ id: 'qb_moo_902', stem: stems[2] }), retired: true, retiredReason: 'Synthetic retirement.' },
])) {
  return {
    [REVIEWED_PATH]: {
      json: {
        't_mood.md': {
          status: 'reviewed',
          at: '2026-07-01',
          by: 'Synthetic Reviewer',
          risk: { kind: 'clinical', level: 'high' },
        },
        'mse-tool': {
          status: 'pending',
          at: '2026-07-02',
          by: 'Pending faculty review',
          risk: { kind: 'general', level: 'low' },
          reason: 'Synthetic review is pending',
        },
      },
      sha: REVIEWED_SHA,
    },
    [MANIFEST_PATH]: {
      json: {
        md: [['01_Core/t_mood.md', 't_mood.md', 'Mood Disorders']],
        tools: [['04_Assessment/mse.html', 'mse-tool', 'Mental Status Examination']],
      },
      sha: MANIFEST_SHA,
    },
    // The review queue comes from here now (ADR-002), not from the manifest. It mirrors
    // the manifest above so every pre-existing assertion sees the universe it was written
    // against; the Case-of-the-Week tests below add their own entries. The file must
    // always be readable — buildState fails closed on a missing listing rather than
    // silently shipping a short queue.
    [SHIPPED_PAGES_PATH]: {
      json: {
        version: 1,
        generated_from: {},
        pages: [
          {
            slug: 't_mood.md',
            kind: 'page',
            sites: ['ms3', 'res'],
            title: 'Mood Disorders',
            source: '01_Core/t_mood.md',
            producer: 'site_manifest',
          },
          {
            slug: 'mse-tool',
            kind: 'tool',
            sites: ['ms3', 'res'],
            title: 'Mental Status Examination',
            source: '04_Assessment/mse.html',
            producer: 'site_manifest',
          },
        ],
      },
      sha: SHIPPED_SHA,
    },
    // The second half of a content hash: the slug's topic_meta record, canonicalised with
    // `facultyReview` removed. `_note` is here because topic_meta.json really carries one —
    // a value that is not a record must count as no record rather than as a hashable one.
    [TOPIC_META_PATH]: {
      json: {
        _note: 'Synthetic topic metadata fixture.',
        't_mood.md': {
          title: 'Mood Disorders',
          shelfBlueprint: ['mood-disorders'],
          facultyReview: {
            status: 'reviewed',
            reviewer: 'Synthetic Reviewer',
            lastReviewed: '2026-07-01',
          },
        },
      },
      sha: TOPIC_META_SHA,
    },
    [QBANK_PATH]: {
      json: bank,
      sha: QBANK_SHA,
    },
  };
}

// A richer variant of defaultFiles() for the assertions that specifically exercise
// preservation of internal ledger fields the browser must never see: `note` and the
// three reserved future content-hash fields (Task 1 schema; not consumed by any
// behavior yet, but must round-trip through attest/reopen untouched all the same).
function governedFiles() {
  const files = defaultFiles();
  files[REVIEWED_PATH].json['t_mood.md'] = {
    ...files[REVIEWED_PATH].json['t_mood.md'],
    note: 'Internal reviewer note — never exposed to the browser.',
    // A reviewed record is BOUND: its hash is the digest of the text it was reviewed
    // against, so these fixtures exercise the clean path rather than reading as drifted.
    contentHash: expectedDigest(files, defaultSources(), 't_mood.md'),
    claimsHash: 'b'.repeat(64),
    evidenceHash: 'c'.repeat(64),
    evidenceThrough: '2026-06-01',
  };
  files[REVIEWED_PATH].json['mse-tool'] = {
    ...files[REVIEWED_PATH].json['mse-tool'],
    note: 'Internal reviewer note for the pending tool.',
    contentHash: 'd'.repeat(40),
    claimsHash: 'e'.repeat(64),
    evidenceHash: 'f'.repeat(64),
    evidenceThrough: '2026-06-02',
  };
  return files;
}

function clone(value) {
  return structuredClone(value);
}

function atomicBank(mock, index = 0) {
  return JSON.parse(Buffer.from(mock.blobBodies[index].content, 'base64').toString('utf8'));
}

function assertNoQbankWrite(mock) {
  assert.equal(mock.putBodies.length, 0);
  assert.equal(mock.blobBodies.length, 0);
  assert.equal(mock.treeBodies.length, 0);
  assert.equal(mock.commitBodies.length, 0);
  assert.equal(mock.refBodies.length, 0);
  assert.equal(mock.effectiveWrites.length, 0);
}

function fileSnapshot(files) {
  return Object.fromEntries(Object.entries(files).map(([path, file]) => [path, {
    json: clone(file.json),
    sha: file.sha,
  }]));
}

function jsonResponse(status, value, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

function repositoryPath(url) {
  const marker = '/contents/';
  const pathname = new URL(url).pathname;
  const index = pathname.indexOf(marker);
  return index === -1 ? '' : decodeURIComponent(pathname.slice(index + marker.length));
}

function gitPath(url) {
  const marker = '/git/';
  const pathname = new URL(url).pathname;
  const index = pathname.indexOf(marker);
  return index === -1 ? '' : decodeURIComponent(pathname.slice(index + marker.length));
}

function createGithubMock({
  files = defaultFiles(),
  sources = defaultSources(),
  treeFailure = false,
  treeTruncated = false,
  beforeRequest,
  onPut,
  onRefUpdate,
  afterRefUpdate,
} = {}) {
  const calls = [];
  const putBodies = [];
  const blobBodies = [];
  const treeBodies = [];
  const commitBodies = [];
  const refBodies = [];
  const effectiveWrites = [];
  const blobs = new Map();
  const trees = new Map();
  const commits = new Map();
  const fileTemplates = Object.fromEntries(
    Object.entries(files).map(([path, file]) => [path, { ...file }]),
  );
  const snapshots = new Map([[BRANCH_HEAD_SHA, fileSnapshot(files)]]);
  const commitTrees = new Map([[BRANCH_HEAD_SHA, PARENT_TREE_SHA]]);
  let putAttempt = 0;
  let branchHead = BRANCH_HEAD_SHA;
  let refAttempt = 0;

  function advanceBranch(
    mutate,
    sha = MANIFEST_RACE_HEAD_SHA,
    treeSha = MANIFEST_RACE_TREE_SHA,
  ) {
    mutate?.(files);
    branchHead = sha;
    commitTrees.set(sha, treeSha);
    snapshots.set(sha, fileSnapshot(files));
  }

  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    const method = (init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers || {});
    const path = repositoryPath(url);
    const git = gitPath(url);
    const call = { url, method, headers, body: init.body, path, git };
    calls.push(call);

    const intercepted = await beforeRequest?.(call, {
      files,
      calls,
      putBodies,
      blobBodies,
      treeBodies,
      commitBodies,
      refBodies,
      effectiveWrites,
      advanceBranch,
    });
    if (intercepted) return intercepted;

    if (method === 'GET' && git === 'ref/heads/main') {
      return jsonResponse(200, { object: { type: 'commit', sha: branchHead } });
    }

    // GitHub's answer for a commit no merged pull request brought. A fixture that has one says so.
    if (method === 'GET' && /\/commits\/[a-f0-9]{40}\/pulls$/.test(url)) return jsonResponse(200, []);

    // ONE recursive tree per load is the whole read path for content hashes: every source
    // file's blob sha comes from here, so the console fetches no page content at all.
    if (method === 'GET' && git.startsWith('trees/')) {
      if (treeFailure) return jsonResponse(500, { message: 'Synthetic tree failure.' });
      return jsonResponse(200, {
        sha: git.slice('trees/'.length),
        truncated: treeTruncated,
        tree: Object.entries(sources).map(([sourcePath, bytes]) => ({
          path: sourcePath,
          mode: '100644',
          type: 'blob',
          sha: blobShaOf(bytes),
          size: bytes.byteLength,
        })),
      });
    }

    if (method === 'GET' && git.startsWith('commits/')) {
      const sha = git.slice('commits/'.length);
      const treeSha = commitTrees.get(sha);
      return treeSha
        ? jsonResponse(200, { sha, tree: { sha: treeSha } })
        : jsonResponse(404, { message: 'Synthetic commit not found.' });
    }

    if (method === 'POST' && git === 'blobs') {
      const body = JSON.parse(String(init.body));
      blobBodies.push(body);
      const sha = blobBodies.length === 1 ? FIRST_WRITE_SHA : SECOND_WRITE_SHA;
      blobs.set(sha, { content: body.content, json: JSON.parse(Buffer.from(body.content, 'base64').toString('utf8')) });
      return jsonResponse(201, { sha });
    }

    if (method === 'POST' && git === 'trees') {
      const body = JSON.parse(String(init.body));
      treeBodies.push(body);
      const sha = treeBodies.length === 1 ? FIRST_TREE_SHA : SECOND_TREE_SHA;
      trees.set(sha, {
        baseTree: body.base_tree,
        blob: body.tree?.[0]?.sha,
        path: body.tree?.[0]?.path,
      });
      return jsonResponse(201, { sha });
    }

    if (method === 'POST' && git === 'commits') {
      const body = JSON.parse(String(init.body));
      commitBodies.push(body);
      const sha = commitBodies.length === 1 ? FIRST_COMMIT_SHA : SECOND_COMMIT_SHA;
      const tree = trees.get(body.tree);
      commits.set(sha, {
        parent: body.parents?.[0],
        blob: tree?.blob,
        tree: body.tree,
        path: tree?.path,
        message: body.message,
        // As GitHub does: a commit POSTed without an author is authored by the token's user.
        author: body.author ?? TOKEN_USER,
        committer: body.committer,
      });
      commitTrees.set(sha, body.tree);
      return jsonResponse(201, {
        sha,
        html_url: `https://github.example/commit/${tree?.path === REVIEWED_PATH ? commitBodies.length : sha}`,
      });
    }

    if (method === 'PATCH' && git === 'refs/heads/main') {
      refAttempt += 1;
      const body = JSON.parse(String(init.body));
      refBodies.push(body);
      const interceptedRef = await onRefUpdate?.({
        attempt: refAttempt,
        call,
        body,
        files,
        advanceBranch,
        branchHead,
      });
      if (interceptedRef) return interceptedRef;

      const proposed = commits.get(body.sha);
      if (!proposed || body.force !== false || proposed.parent !== branchHead) {
        return jsonResponse(422, { message: 'Synthetic non-fast-forward ref update.' });
      }
      const written = blobs.get(proposed.blob);
      const target = files[proposed.path];
      if (proposed.path === REVIEWED_PATH) {
        putBodies.push({ path: proposed.path, body: {
          content: written.content,
          message: proposed.message, author: proposed.author, committer: proposed.committer, sha: target.sha, branch: 'main',
        } });
      }
      target.json = clone(written.json);
      target.sha = proposed.blob;
      branchHead = body.sha;
      snapshots.set(branchHead, fileSnapshot(files));
      effectiveWrites.push({ path: proposed.path, sha: proposed.blob, head: branchHead });
      const overriddenResponse = await afterRefUpdate?.({
        attempt: refAttempt,
        call,
        body,
        files,
        branchHead,
      });
      if (overriddenResponse) return overriddenResponse;
      return jsonResponse(200, { object: { type: 'commit', sha: branchHead } });
    }

    const requestedRef = new URL(url).searchParams.get('ref');
    const snapshot = requestedRef ? snapshots.get(requestedRef) : null;
    const snapshotFile = snapshot?.[path];
    const currentFile = files[path];
    const template = currentFile || fileTemplates[path];
    const file = snapshot
      ? (snapshotFile && template
        ? { ...template, json: clone(snapshotFile.json), sha: snapshotFile.sha }
        : undefined)
      : currentFile;
    if (!file) return jsonResponse(404, { message: 'Synthetic file not found.' });

    if (method === 'GET') {
      if (headers.get('Accept') === 'application/vnd.github.raw+json') {
        const rawBody = file.rawBody ?? `${JSON.stringify(file.json, null, 2)}\n`;
        return new Response(rawBody, {
          status: file.rawStatus || 200,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(Buffer.byteLength(rawBody)),
          },
        });
      }

      if (file.objectResponse) return file.objectResponse();
      const rawBody = file.rawBody ?? `${JSON.stringify(file.json, null, 2)}\n`;
      const bytes = Buffer.from(rawBody, 'utf8');
      return jsonResponse(file.objectStatus || 200, {
        sha: file.sha,
        size: file.size ?? bytes.byteLength,
        encoding: file.encoding ?? (file.inline === false ? 'none' : 'base64'),
        content: file.inline === false ? '' : bytes.toString('base64'),
      });
    }

    if (method === 'PUT') {
      putAttempt += 1;
      const body = JSON.parse(String(init.body));
      putBodies.push({ path, body });
      const interceptedPut = await onPut?.({
        attempt: putAttempt,
        call,
        body,
        files,
        putBodies,
      });
      if (interceptedPut) return interceptedPut;

      const savedText = Buffer.from(body.content, 'base64').toString('utf8');
      file.json = JSON.parse(savedText);
      file.sha = putAttempt === 1 ? FIRST_WRITE_SHA : SECOND_WRITE_SHA;
      return jsonResponse(200, {
        content: { sha: file.sha },
        commit: { html_url: `https://github.example/commit/${putAttempt}` },
      });
    }

    return jsonResponse(405, { message: 'Synthetic method not allowed.' });
  };

  return {
    fetchImpl,
    calls,
    putBodies,
    blobBodies,
    treeBodies,
    commitBodies,
    refBodies,
    effectiveWrites,
    files,
    sources,
    // Editing a tracked file means a new commit, so a fixture that edits one must move the
    // branch head too — otherwise the per-commit tree memo is asked to believe that the same
    // commit has two different trees, which git never does.
    advanceBranch,
  };
}

function handlerWith(mock, envOverrides = {}, options = {}) {
  return createHandler({
    fetchImpl: mock.fetchImpl,
    getContentPreviewSites: async () => fixtureContentPreviewSites(BRANCH_HEAD_SHA),
    ...options,
    env: {
      GITHUB_TOKEN: TOKEN,
      FACULTY_ATTEST_PASSWORD: FACULTY_KEY,
      GITHUB_REPO: 'synthetic/faculty-console',
      GIT_BRANCH: 'main',
      STUDENT_SITE_URL: 'https://students.example/',
      ATTESTER_NAME: 'Synthetic Reviewer',
      ...envOverrides,
    },
  });
}

function apiRequest(method, {
  body,
  key = FACULTY_KEY,
  origin = API_ORIGIN,
  url = API_URL,
  headers = {},
} = {}) {
  const requestHeaders = new Headers(headers);
  if (key !== null) requestHeaders.set('x-faculty-key', key);
  if (origin !== null) requestHeaders.set('Origin', origin);
  let requestBody;
  if (body !== undefined) {
    requestHeaders.set('Content-Type', 'application/json');
    requestBody = typeof body === 'string' ? body : JSON.stringify(fixtureContentPreviewBody(body, BRANCH_HEAD_SHA));
  }
  return new Request(url, { method, headers: requestHeaders, body: requestBody });
}

async function expectError(response, {
  status,
  code,
  message,
}) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Vary'), 'Origin');
  const payload = await response.json();
  assert.equal(payload.error.code, code);
  assert.equal(typeof payload.error.message, 'string');
  if (message) assert.equal(payload.error.message, message);
  assert.equal(Object.hasOwn(payload.error, 'stack'), false);
  return payload;
}

/* Case-of-the-Week visibility (2026-09). cotw_registry.json became a second source of
   truth for what ships in July 2026; until this change the handler read only
   site_manifest.json, so the 22 built Case-of-the-Week pages never reached the console
   even though reviewed.json called every one of them pending. */

const COTW_WEEK = {
  date: '2026-08-31',
  topic: 'catatonia',
  label: 'Catatonia (Aug 31)',
  ms3_src: '2026-08-31_catatonia_MS3.md',
  res_src: '2026-08-31_catatonia_Resident.md',
};

// The two rows shipped_pages.py derives from one registry week.
function cotwPages(week = COTW_WEEK) {
  const stamp = week.date.replace(/-/g, '');
  return [['ms3', 'MS3', 'ms3_src'], ['res', 'Resident', 'res_src']].map(([level, label, key]) => {
    const slug = `cotw_${stamp}_${week.topic}_${level}.md`;
    return {
    slug,
    kind: 'page',
    sites: [level],
    title: `${week.label} — ${label}`,
    source: `08_Cases_and_Simulation/case-of-the-week/${week[key]}`,
    producer: 'cotw_registry',
    cotwRegistryHash: expectedCotwRegistryValue(week, slug),
  };
  });
}

// Every source a Case-of-the-Week week ships from, so its slugs can be bound to page text
// the same way a manifest page is.
function cotwSources(weeks = [COTW_WEEK]) {
  const sources = defaultSources();
  for (const week of weeks) {
    for (const page of cotwPages(week)) {
      sources[page.source] = Buffer.from(`# ${page.title}\n\nSynthetic case source.\n`, 'utf8');
    }
  }
  sources[COTW_REGISTRY_PATH] = Buffer.from(`${JSON.stringify({ weeks }, null, 2)}\n`, 'utf8');
  return sources;
}

function cotwFiles(weeks = [COTW_WEEK]) {
  const files = defaultFiles();
  const registry = { weeks };
  const registryBytes = Buffer.from(`${JSON.stringify(registry, null, 2)}\n`, 'utf8');
  files[COTW_REGISTRY_PATH] = {
    json: registry,
    rawBody: registryBytes.toString('utf8'),
    sha: blobShaOf(registryBytes),
  };
  files[SHIPPED_PAGES_PATH].json.pages = [
    ...files[SHIPPED_PAGES_PATH].json.pages,
    ...weeks.flatMap(week => cotwPages(week)),
  ];
  files[REVIEWED_PATH].json['cotw_20260831_catatonia_ms3.md'] = {
    status: 'pending',
    at: '2026-08-31',
    by: 'Pending faculty review',
    risk: { kind: 'clinical', level: 'moderate' },
    reason: 'New content awaiting faculty review.',
    note: 'Internal note that must never reach the browser.',
  };
  files[REVIEWED_PATH].json['cotw_20260831_catatonia_res.md'] = {
    status: 'reviewed',
    at: '2026-09-01',
    by: 'Synthetic Reviewer',
    risk: { kind: 'clinical', level: 'moderate' },
  };
  return files;
}

test('GET surfaces both Case-of-the-Week twins with the site that serves each', async () => {
  const mock = createGithubMock({ files: cotwFiles(), sources: cotwSources() });
  const response = await handlerWith(mock)(apiRequest('GET'));
  assert.equal(response.status, 200);
  const payload = await response.json();

  // Manifest items first, unchanged, then the registry-derived twins.
  assert.deepEqual(payload.items.map(item => item.slug), [
    't_mood.md',
    'mse-tool',
    'cotw_20260831_catatonia_ms3.md',
    'cotw_20260831_catatonia_res.md',
  ]);
  const ms3 = payload.items.find(item => item.slug === 'cotw_20260831_catatonia_ms3.md');
  const res = payload.items.find(item => item.slug === 'cotw_20260831_catatonia_res.md');
  assert.deepEqual(ms3, {
    slug: 'cotw_20260831_catatonia_ms3.md',
    title: 'Catatonia (Aug 31) — MS3',
    kind: 'page',
    // Queue order only: which deployments list the page in The Essentials. Empty here
    // because this fixture carries no curriculum.json (essentialsSource 'unavailable').
    essentialSites: [],
    site: 'ms3',
    // Audience, sent separately from the preview site — they disagree for every page
    // that ships to both deployments (2026-09-14 attestation review).
    sites: ['ms3'],
    status: 'unreviewed',
    at: '2026-08-31',
    by: 'Pending faculty review',
    risk: { kind: 'clinical', level: 'moderate' },
    reason: 'New content awaiting faculty review.',
  });
  assert.equal(res.title, 'Catatonia (Aug 31) — Resident');
  assert.equal(res.site, 'res');
  assert.deepEqual(res.sites, ['res']);
  assert.equal(res.status, 'reviewed');
  // Internal ledger fields still never cross the boundary.
  assert.equal(Object.hasOwn(ms3, 'note'), false);

  // Every manifest item keeps the MS3 site, and the counts include the new pages.
  assert.equal(payload.items.filter(item => item.site === 'ms3').length, 3);
  assert.equal(payload.counts.pagesTotal, 4);
  assert.equal(payload.counts.pagesReviewed, 2);
  // The revision of the listing the queue was built from, alongside the manifest's own.
  assert.equal(payload.shippedPagesRevision, SHIPPED_SHA);
  // manifestPages stays the manifest's own list: it gates question page anchors, which
  // Case-of-the-Week pages are not part of.
  assert.deepEqual(payload.manifestPages, ['t_mood.md']);
});

test('the resident base is defaulted in code and overridable by RESIDENT_SITE_URL', async () => {
  const mock = createGithubMock({ files: cotwFiles(), sources: cotwSources() });
  const payload = await (await handlerWith(mock)(apiRequest('GET'))).json();
  assert.equal(payload.student, 'https://students.example');
  assert.equal(payload.resident, 'https://mmc-psychiatry-residents-sanford.netlify.app');

  const overridden = createGithubMock({ files: cotwFiles(), sources: cotwSources() });
  const custom = await (await handlerWith(overridden, {
    RESIDENT_SITE_URL: 'https://residents.example/',
  })(apiRequest('GET'))).json();
  assert.equal(custom.resident, 'https://residents.example');

  const broken = createGithubMock({ files: cotwFiles(), sources: cotwSources() });
  await expectError(
    await handlerWith(broken, { RESIDENT_SITE_URL: 'javascript:alert(1)' })(apiRequest('GET')),
    { status: 500, code: 'server_configuration' },
  );
});

test('ATTEST_LEDGER is no longer read: the console serves the git-row queue (decision attestation-ledger-removed)', async () => {
  // Until 2026-10-18, ATTEST_LEDGER=on without a signing key refused to start (500
  // server_configuration), and with one it read and signed onto an orphan ledger branch.
  const mock = createGithubMock({ files: cotwFiles(), sources: cotwSources() });
  const response = await handlerWith(mock, { ATTEST_LEDGER: 'on' })(apiRequest('GET'));
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(Object.hasOwn(payload, 'ledger'), false);
  assert.equal(payload.items.length, 4);
});

test('a Case-of-the-Week page attests through the ordinary single-slug write path', async () => {
  const mock = createGithubMock({ files: cotwFiles(), sources: cotwSources() });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 'cotw_20260831_catatonia_ms3.md': true } },
  }));
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.updated, 1);

  const saved = mock.files[REVIEWED_PATH].json;
  assert.equal(saved['cotw_20260831_catatonia_ms3.md'].status, 'reviewed');
  assert.equal(saved['cotw_20260831_catatonia_ms3.md'].by, 'Synthetic Reviewer');
  // The risk classification and the internal note are preserved; the pending reason goes.
  assert.deepEqual(saved['cotw_20260831_catatonia_ms3.md'].risk, { kind: 'clinical', level: 'moderate' });
  assert.equal(saved['cotw_20260831_catatonia_ms3.md'].note, 'Internal note that must never reach the browser.');
  assert.equal(Object.hasOwn(saved['cotw_20260831_catatonia_ms3.md'], 'reason'), false);
  // Its twin is untouched: one press attests exactly one slug, unchanged rule.
  assert.equal(saved['cotw_20260831_catatonia_res.md'].status, 'reviewed');
  assert.equal(saved['cotw_20260831_catatonia_res.md'].by, 'Synthetic Reviewer');
  assert.equal(saved['cotw_20260831_catatonia_res.md'].at, '2026-09-01');
});

test('a bound content sign-off is authored AND committed by the console identity (gate L4)', async () => {
  // 2026-12-02 to the fix: the bound path wrote through the Git Data API with a committer
  // only, GitHub filled the author in as the token's user, and L4 failed every content
  // sign-off on attest/pending (#1375) — so the rolling PR's armed auto-merge never fired.
  const consoleIdentity = { name: 'Faculty Attestation Console', email: 'configured-console@example.invalid' };
  const mock = createGithubMock({ files: cotwFiles(), sources: cotwSources() });
  const response = await handlerWith(mock, { ATTESTER_EMAIL: consoleIdentity.email })(apiRequest('POST', {
    body: { target: 'content', changes: { 'cotw_20260831_catatonia_ms3.md': true } },
  }));
  assert.equal(response.status, 200);
  assert.equal(mock.commitBodies.length, 1, 'the sign-off makes exactly one Git Data commit');
  assert.deepEqual(mock.commitBodies[0].author, consoleIdentity);
  assert.deepEqual(mock.commitBodies[0].committer, consoleIdentity);
  assert.equal(mock.calls.filter(call => call.method === 'PUT' && call.path === REVIEWED_PATH).length, 0);
});

test('a malformed or missing shipped_pages.json fails closed, never a short queue', async () => {
  const rows = () => defaultFiles()[SHIPPED_PAGES_PATH].json.pages;
  for (const mutate of [
    document => { document.version = 2; },
    document => { delete document.pages; },
    document => { document.pages = 'not-a-list'; },
    document => { document.pages = []; },
    document => { document.pages = [{ ...rows()[0], slug: '  ' }]; },
    document => { document.pages = [{ ...rows()[0], title: '' }]; },
    document => { document.pages = [{ ...rows()[0], kind: 'media' }]; },
    document => { document.pages = [{ ...rows()[0], sites: [] }]; },
    document => { document.pages = [{ ...rows()[0], sites: ['att'] }]; },
    document => { document.pages = [rows()[0], { ...rows()[0], title: 'Duplicate' }]; },
  ]) {
    const files = defaultFiles();
    mutate(files[SHIPPED_PAGES_PATH].json);
    const mock = createGithubMock({ files });
    await expectError(await handlerWith(mock)(apiRequest('GET')), {
      status: 502,
      code: 'repository_file_invalid',
    });
  }

  const missing = defaultFiles();
  delete missing[SHIPPED_PAGES_PATH];
  const mock = createGithubMock({ files: missing });
  const response = await handlerWith(mock)(apiRequest('GET'));
  assert.equal(response.ok, false);
  await expectError(response, { status: 502, code: 'repository_file_missing' });
});

/* Branch lag (2026-09-04 → 2026-09-07). shipped_pages.json landed on `main` while
   `attest/pending` sat five attestations ahead, so every console GET 404'd reading the
   derived listing from the attestation branch, GitHub's 404 became "The repository
   request failed. Try again later.", and the console was dark for three days. The
   listing is derived and never written here, so GET reads it from the base branch when
   the attestation branch does not carry it and says which branch it used. The ledger
   (reviewed.json) and the bank stay pinned to the attestation branch: reading those
   from anywhere else is how a merge silently reverts an attestation. */

const ATTEST_BRANCH = 'attest/pending';
const BASE_BRANCH = 'main';
const ISOLATED_ENV = Object.freeze({
  GIT_BRANCH: ATTEST_BRANCH,
  GIT_BASE_BRANCH: BASE_BRANCH,
});

// The harness above is hardcoded to `main` — exactly the configuration these tests do
// not use — so this answers the branch-sync traffic it does not know about and decides
// which refs carry which file. Everything else falls through to the shared mock.
function isolatedBranch({ shippedOn = [BASE_BRANCH], reviewedOn = null } = {}) {
  return async ({ url, method, git, path }) => {
    if (method === 'GET' && git === `ref/heads/${ATTEST_BRANCH}`) {
      return jsonResponse(200, { object: { type: 'commit', sha: BRANCH_HEAD_SHA } });
    }
    if (method === 'GET' && url.includes('/compare/')) {
      return jsonResponse(200, { ahead_by: 0, behind_by: 0 });
    }
    if (url.includes('/pulls')) {
      return method === 'GET'
        ? jsonResponse(200, [])
        : jsonResponse(201, { html_url: 'https://github.example/pull/1' });
    }
    const ref = method === 'GET' && path ? new URL(url).searchParams.get('ref') : null;
    if (path === SHIPPED_PAGES_PATH && ref && !shippedOn.includes(ref)) {
      return jsonResponse(404, { message: 'Synthetic file not found.' });
    }
    if (path === REVIEWED_PATH && reviewedOn && ref && !reviewedOn.includes(ref)) {
      return jsonResponse(404, { message: 'Synthetic file not found.' });
    }
    return null;
  };
}

function refsFor(mock, path) {
  return [...new Set(mock.calls
    .filter(call => call.method === 'GET' && call.path === path)
    .map(call => new URL(call.url).searchParams.get('ref')))];
}

test('GET derives the queue from the base branch when the attestation branch lacks the listing', async () => {
  const mock = createGithubMock({ beforeRequest: isolatedBranch({ shippedOn: [BASE_BRANCH] }) });
  const response = await handlerWith(mock, ISOLATED_ENV)(apiRequest('GET'));
  assert.equal(response.status, 200, 'a lagging branch costs a notice, not the console');
  const payload = await response.json();
  assert.equal(payload.shippedPagesSource, 'base');
  assert.equal(payload.shippedPagesBranch, BASE_BRANCH);
  assert.deepEqual(payload.items.map(item => item.slug).sort(), ['mse-tool', 't_mood.md']);
  assert.equal(payload.counts.pagesTotal, 2, 'the queue is populated, not short');
  // The ledger must never follow the listing off the attestation branch.
  assert.deepEqual(refsFor(mock, REVIEWED_PATH), [ATTEST_BRANCH]);
  assert.deepEqual(refsFor(mock, QBANK_PATH), [ATTEST_BRANCH]);
  assert.deepEqual(refsFor(mock, SHIPPED_PAGES_PATH), [ATTEST_BRANCH, BASE_BRANCH],
    'the branch is tried first; the base is the fallback');
});

/* The Essentials ordering (2026-09-20). curriculum.json's essentials selection is read for
   queue ORDER only — advisory in every direction. The item field is essentialSites (which
   deployments list the slug), the payload says where it came from, and nothing about a
   load or an attestation depends on it. */
const CURRICULUM_PATH = 'curriculum.json';
const CURRICULUM_SHA = 'cd'.repeat(20);

function curriculumWith(essentials) {
  const json = { learningPaths: {}, libraryColumns: [] };
  if (essentials) json.essentials = essentials;
  return { json, sha: CURRICULUM_SHA };
}

function contentsResponse(file) {
  const bytes = Buffer.from(`${JSON.stringify(file.json, null, 2)}\n`, 'utf8');
  return jsonResponse(200, {
    sha: file.sha, size: bytes.byteLength, encoding: 'base64', content: bytes.toString('base64'),
  });
}

test('GET flags the items either site lists in The Essentials, and says the branch supplied it', async () => {
  const files = defaultFiles();
  files[CURRICULUM_PATH] = curriculumWith({
    ms3: [{ name: 'Core diagnoses', accent: 'topic', refs: ['t_mood.md'] }],
    resident: [{ name: 'Tools', accent: 'tool', refs: ['t_mood.md', 'ghost.html'] }],
  });
  const mock = createGithubMock({ files });
  const payload = await (await handlerWith(mock)(apiRequest('GET'))).json();
  assert.equal(payload.essentialsSource, 'branch');
  const bySlug = Object.fromEntries(payload.items.map(item => [item.slug, item.essentialSites]));
  assert.deepEqual(bySlug['t_mood.md'], ['ms3', 'res']);
  assert.deepEqual(bySlug['mse-tool'], [], 'an item outside the selection is simply unflagged');
  assert.equal(payload.items.some(item => item.slug === 'ghost.html'), false,
    'a selection ref that does not ship never enters the universe');
});

test('GET with no readable Essentials selection still loads, orders as before, and says so', async () => {
  const mock = createGithubMock({ files: defaultFiles() });
  const response = await handlerWith(mock)(apiRequest('GET'));
  assert.equal(response.status, 200, 'the ordering is advisory; a missing file is not a failed load');
  const payload = await response.json();
  assert.equal(payload.essentialsSource, 'unavailable');
  assert.ok(payload.items.every(item => Array.isArray(item.essentialSites) && !item.essentialSites.length));
  assert.equal(payload.counts.pagesTotal, 2, 'the queue is populated, not short');
});

test('a malformed Essentials selection is ignored rather than failing the load', async () => {
  const files = defaultFiles();
  files[CURRICULUM_PATH] = curriculumWith({ ms3: 'not-a-list', resident: [{ refs: 'nope' }] });
  const payload = await (await handlerWith(createGithubMock({ files }))(apiRequest('GET'))).json();
  assert.equal(payload.essentialsSource, 'unavailable');
  assert.ok(payload.items.every(item => !item.essentialSites.length));
});

test('an attestation branch whose curriculum.json predates the key falls through to the base selection', async () => {
  const baseFile = curriculumWith({
    ms3: [{ name: 'Tools', accent: 'tool', refs: ['mse-tool'] }],
    resident: [],
  });
  const files = defaultFiles();
  files[CURRICULUM_PATH] = curriculumWith(null); // the branch copy: present, keyless
  const mock = createGithubMock({
    files,
    beforeRequest: async call => {
      const routed = await isolatedBranch({ shippedOn: [ATTEST_BRANCH, BASE_BRANCH] })(call);
      if (routed) return routed;
      const ref = call.method === 'GET' && call.path ? new URL(call.url).searchParams.get('ref') : null;
      if (call.path === CURRICULUM_PATH && ref === BASE_BRANCH) return contentsResponse(baseFile);
      return null;
    },
  });
  const payload = await (await handlerWith(mock, ISOLATED_ENV)(apiRequest('GET'))).json();
  assert.equal(payload.essentialsSource, 'base');
  const bySlug = Object.fromEntries(payload.items.map(item => [item.slug, item.essentialSites]));
  assert.deepEqual(bySlug['mse-tool'], ['ms3']);
  assert.deepEqual(bySlug['t_mood.md'], []);
  assert.deepEqual(refsFor(mock, CURRICULUM_PATH), [ATTEST_BRANCH, BASE_BRANCH],
    'the branch is tried first; the base is the fallback');
  // The ledger never follows the selection off the attestation branch.
  assert.deepEqual(refsFor(mock, REVIEWED_PATH), [ATTEST_BRANCH]);
});

test('GET reports the ordinary case as branch-sourced with the branch revision', async () => {
  const mock = createGithubMock({
    beforeRequest: isolatedBranch({ shippedOn: [ATTEST_BRANCH, BASE_BRANCH] }),
  });
  const payload = await (await handlerWith(mock, ISOLATED_ENV)(apiRequest('GET'))).json();
  assert.equal(payload.shippedPagesSource, 'branch');
  assert.equal(payload.shippedPagesBranch, ATTEST_BRANCH);
  assert.equal(payload.shippedPagesRevision, SHIPPED_SHA);
  assert.deepEqual(refsFor(mock, SHIPPED_PAGES_PATH), [ATTEST_BRANCH], 'no needless fallback read');
});

test('a listing on neither branch names the file, the branch, and the fix', async () => {
  const mock = createGithubMock({ beforeRequest: isolatedBranch({ shippedOn: [] }) });
  const payload = await expectError(await handlerWith(mock, ISOLATED_ENV)(apiRequest('GET')), {
    status: 502,
    code: 'repository_file_missing',
  });
  assert.match(payload.error.message, /shipped_pages\.json/);
  assert.match(payload.error.message, new RegExp(ATTEST_BRANCH.replace('/', '\\/')));
  assert.match(payload.error.message, /merge the rolling review request/i);
  assert.doesNotMatch(payload.error.message, /try again later/i,
    'a missing file is not a transport failure faculty should wait out');
});

test('a missing ledger is actionable too, and never falls back to another branch', async () => {
  const mock = createGithubMock({
    beforeRequest: isolatedBranch({ shippedOn: [ATTEST_BRANCH], reviewedOn: [BASE_BRANCH] }),
  });
  const payload = await expectError(await handlerWith(mock, ISOLATED_ENV)(apiRequest('GET')), {
    status: 502,
    code: 'repository_file_missing',
  });
  assert.match(payload.error.message, /reviewed\.json/);
  assert.deepEqual(refsFor(mock, REVIEWED_PATH), [ATTEST_BRANCH],
    'the ledger is read from the attestation branch or not at all');
});

test('exports the Netlify v2 route and per-IP/domain rate limit', () => {
  assert.deepEqual(config, {
    path: '/api/attest',
    rateLimit: {
      windowLimit: 60,
      windowSize: 60,
      aggregateBy: ['ip', 'domain'],
    },
  });
});

test('deployment configuration selects Node 24 and CI runs on pushes to main', () => {
  const netlify = readFileSync(new URL('../faculty-console/netlify.toml', import.meta.url), 'utf8');
  const ci = readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.match(netlify, /\[build\.environment\][\s\S]*?NODE_VERSION\s*=\s*"24"/);
  assert.match(ci, /on:\s*\n\s+pull_request:\s*\n\s+push:\s*\n\s+branches:\s*\[main\]\s*\n\s+workflow_dispatch:/);
});

test('static console deployment denies framing with CSP and a legacy fallback', () => {
  const netlify = readFileSync(new URL('../faculty-console/netlify.toml', import.meta.url), 'utf8');
  const headerValues = netlify.match(/\[headers\.values\]([\s\S]*?)(?=\n\[|$)/)?.[1] || '';
  assert.match(
    headerValues,
    /^\s*Content-Security-Policy\s*=\s*"frame-ancestors 'none'"\s*$/m,
  );
  assert.match(headerValues, /^\s*X-Frame-Options\s*=\s*"DENY"\s*$/m);
});

test('learner deployment allows framing only by the exact faculty console origin', () => {
  const buildScript = readFileSync(
    new URL('../13_Faculty_Resources/_automation/site_build/build_deploy.py', import.meta.url),
    'utf8',
  );
  const literal = buildScript.match(
    /open\(OUT\+"\/_headers","w",encoding="utf-8"\)\.write\(("(?:\\.|[^"\\])*")\)/,
  )?.[1];
  assert.ok(literal, 'the learner _headers payload should remain statically inspectable');

  const learnerHeaders = JSON.parse(literal);
  const expectedLearnerHeaders = `/*
  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: geolocation=(), camera=(), microphone=(self)
  Content-Security-Policy: default-src 'self'; img-src 'self' data:; media-src 'self' blob: https://sp-interview-proxy.netlify.app https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self' https://sp-interview-proxy.netlify.app https://clerkship-metrics.netlify.app https://clerkship-faculty-attest.netlify.app; frame-src 'self'; frame-ancestors 'self' https://clerkship-faculty-attest.netlify.app
/*.html
  Cache-Control: public, max-age=0, must-revalidate
/content/*
  Cache-Control: public, max-age=0, must-revalidate
/audio/*
  Cache-Control: public, max-age=604800
/audio_oe/*
  Cache-Control: public, max-age=604800
/media/*
  Cache-Control: public, max-age=604800
/tools/quizzes.json
  Cache-Control: public, max-age=86400
/search-index.json
  Cache-Control: public, max-age=86400
/evidence_registry.json
  Cache-Control: public, max-age=0, must-revalidate
/tool_registry.json
  Cache-Control: public, max-age=0, must-revalidate
/tool-governance.json
  Cache-Control: public, max-age=0, must-revalidate
/communication_cases.json
  Cache-Control: public, max-age=0, must-revalidate
/reasoning_cases.json
  Cache-Control: public, max-age=0, must-revalidate
/family_systems_scenarios.json
  Cache-Control: public, max-age=0, must-revalidate
/governance.json
  Cache-Control: public, max-age=0, must-revalidate
/favicon.svg
  Cache-Control: public, max-age=604800
/sw.js
  Cache-Control: public, max-age=0, must-revalidate
/patient-of-the-day.ics
  Content-Type: text/calendar; charset=utf-8
  Cache-Control: public, max-age=3600
`;
  assert.equal(learnerHeaders, expectedLearnerHeaders);

  const rootHeaders = learnerHeaders.match(/^\/\*\n([\s\S]*?)(?=^\/)/m)?.[1] || '';
  assert.match(rootHeaders, /^\s*X-Content-Type-Options: nosniff\s*$/m);
  assert.match(rootHeaders, /^\s*Referrer-Policy: strict-origin-when-cross-origin\s*$/m);
  assert.match(rootHeaders, /^\s*Permissions-Policy: geolocation=\(\), camera=\(\), microphone=\(self\)\s*$/m);
  assert.match(rootHeaders, /^\s*Strict-Transport-Security: max-age=63072000; includeSubDomains; preload\s*$/m);
  assert.doesNotMatch(rootHeaders, /^\s*X-Frame-Options:/mi);

  const csp = rootHeaders.match(/^\s*Content-Security-Policy: (.+)$/m)?.[1];
  assert.equal(
    csp,
    "default-src 'self'; img-src 'self' data:; media-src 'self' blob: https://sp-interview-proxy.netlify.app https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self' https://sp-interview-proxy.netlify.app https://clerkship-metrics.netlify.app https://clerkship-faculty-attest.netlify.app; frame-src 'self'; frame-ancestors 'self' https://clerkship-faculty-attest.netlify.app",
  );
  assert.doesNotMatch(csp, /frame-ancestors[^;]*\*/);
});

test('rejects header auth before reading a POST body and never accepts a body key', async () => {
  const mock = createGithubMock();
  const handler = handlerWith(mock);
  const request = apiRequest('POST', {
    key: null,
    body: { key: FACULTY_KEY, target: 'content', changes: {} },
  });

  const response = await handler(request);

  await expectError(response, { status: 401, code: 'unauthorized' });
  assert.equal(request.bodyUsed, false);
  assert.equal(mock.calls.length, 0);
});

test('accepts exact same-origin requests and rejects a foreign origin before auth', async () => {
  const acceptedMock = createGithubMock();
  const accepted = await handlerWith(acceptedMock)(apiRequest('GET'));
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get('Access-Control-Allow-Origin'), API_ORIGIN);
  assert.equal(accepted.headers.get('Cache-Control'), 'no-store');

  const rejectedMock = createGithubMock();
  const rejected = await handlerWith(rejectedMock)(apiRequest('POST', {
    key: null,
    origin: 'https://foreign.example',
    body: '{ definitely not json',
  }));
  await expectError(rejected, { status: 403, code: 'origin_not_allowed' });
  assert.equal(rejectedMock.calls.length, 0);
});

test('uses an exact ALLOWED_ORIGIN override without reflecting request origins', async () => {
  const allowedOrigin = 'https://console.example';
  const acceptedMock = createGithubMock();
  const accepted = await handlerWith(acceptedMock, { ALLOWED_ORIGIN: allowedOrigin })(apiRequest('GET', {
    origin: allowedOrigin,
    url: 'https://functions.example/api/attest',
  }));
  assert.equal(accepted.status, 200);
  assert.equal(accepted.headers.get('Access-Control-Allow-Origin'), allowedOrigin);

  const rejectedMock = createGithubMock();
  const rejected = await handlerWith(rejectedMock, { ALLOWED_ORIGIN: allowedOrigin })(apiRequest('GET', {
    origin: API_ORIGIN,
  }));
  await expectError(rejected, { status: 403, code: 'origin_not_allowed' });
  assert.equal(rejected.headers.get('Access-Control-Allow-Origin'), allowedOrigin);
  assert.equal(rejectedMock.calls.length, 0);
});

test('malformed ALLOWED_ORIGIN rejects a foreign origin before auth or body access', async () => {
  const mock = createGithubMock();
  const handler = handlerWith(mock, { ALLOWED_ORIGIN: 'not an origin' });
  const request = apiRequest('POST', {
    key: null,
    origin: 'https://foreign.example',
    body: '{ invalid json that must remain unread',
  });

  const response = await handler(request);

  await expectError(response, { status: 403, code: 'origin_not_allowed' });
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), API_ORIGIN);
  assert.equal(request.bodyUsed, false);
  assert.equal(mock.calls.length, 0);
});

test('malformed ALLOWED_ORIGIN returns generic unauthorized for a wrong key before body access', async () => {
  const mock = createGithubMock();
  const handler = handlerWith(mock, { ALLOWED_ORIGIN: 'not an origin' });
  const request = apiRequest('POST', {
    key: 'wrong-key',
    body: '{ invalid json that must remain unread',
  });

  const response = await handler(request);

  await expectError(response, { status: 401, code: 'unauthorized' });
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), API_ORIGIN);
  assert.equal(request.bodyUsed, false);
  assert.equal(mock.calls.length, 0);
});

test('malformed ALLOWED_ORIGIN surfaces configuration error only after successful auth', async () => {
  const mock = createGithubMock();
  const handler = handlerWith(mock, { ALLOWED_ORIGIN: 'not an origin' });
  const request = apiRequest('POST', {
    body: '{ invalid json that must remain unread',
  });

  const response = await handler(request);

  await expectError(response, { status: 500, code: 'server_configuration' });
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), API_ORIGIN);
  assert.equal(request.bodyUsed, false);
  assert.equal(mock.calls.length, 0);
});

test('returns no-store CORS headers for preflight and rejects foreign preflight origins', async () => {
  const mock = createGithubMock();
  const handler = handlerWith(mock);
  const accepted = await handler(apiRequest('OPTIONS', { key: null }));
  assert.equal(accepted.status, 204);
  assert.equal(accepted.headers.get('Cache-Control'), 'no-store');
  assert.equal(accepted.headers.get('Vary'), 'Origin');
  assert.equal(accepted.headers.get('Access-Control-Allow-Origin'), API_ORIGIN);

  const rejected = await handler(apiRequest('OPTIONS', {
    key: null,
    origin: 'https://foreign.example',
  }));
  await expectError(rejected, { status: 403, code: 'origin_not_allowed' });
  assert.equal(mock.calls.length, 0);
});

test('measures the 128 KiB POST limit in UTF-8 bytes before parsing', async () => {
  const mock = createGithubMock();
  const requestText = JSON.stringify({ padding: 'é'.repeat(65_536) });
  assert.ok(requestText.length < 128 * 1024);
  assert.ok(Buffer.byteLength(requestText) > 128 * 1024);

  const response = await handlerWith(mock)(apiRequest('POST', { body: requestText }));

  await expectError(response, { status: 413, code: 'payload_too_large' });
  assert.equal(mock.calls.length, 0);
});

test('returns complete active qbank items, stable revisions, assessments, manifest pages, and derived counts', async () => {
  const mock = createGithubMock();
  const response = await handlerWith(mock)(apiRequest('GET'));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const payload = await response.json();

  assert.equal(payload.student, 'https://students.example');
  assert.equal(payload.manifestRevision, MANIFEST_SHA);
  assert.deepEqual(payload.manifestPages, ['t_mood.md']);
  assert.equal(payload.items.length, 2);
  assert.equal(payload.items.find(item => item.slug === 't_mood.md')?.status, 'reviewed');
  assert.equal(payload.items.find(item => item.slug === 'mse-tool')?.status, 'unreviewed');
  assert.equal(mock.files[REVIEWED_PATH].json['mse-tool'].status, 'pending');
  assert.equal(payload.qbank.length, 2);
  assert.deepEqual(payload.qbank.map(item => item.id), ['qb_moo_900', 'qb_moo_901']);
  assert.equal(payload.qbank[0].stem, stems[0]);
  assert.equal(payload.qbank[0].options.length, 4);
  assert.equal(payload.qbank[0].why, 'The sustained fictional syndrome supports the keyed diagnosis.');
  assert.deepEqual(payload.qbank[0].v2, { reserved: { keep: true } });
  assert.equal(payload.qbank[0].revision, itemRevision(mock.files[QBANK_PATH].json.items[0]));
  assert.equal(payload.qbank[0].assessment.gate, 'ready');
  assert.deepEqual(payload.qbankSummary.counts, {
    total: 2,
    draft: 1,
    attested: 1,
    ready: 2,
    warning: 0,
    blocked: 0,
  });
  assert.deepEqual(payload.qbankSummary.answerKeys, { A: 1, B: 0, C: 0, D: 0 });
  assert.deepEqual(payload.qbankSummary.categoryAnswerKeys.mood, { A: 1, B: 0, C: 0, D: 0 });
  assert.equal(payload.counts.qbankTotal, 2);
  assert.equal(payload.counts.qbankAttested, 1);
  assert.equal(payload.qbankRevision, QBANK_SHA);
});

test('GET preserves unknown nonempty content status so the browser fails closed', async () => {
  const files = defaultFiles();
  files[REVIEWED_PATH].json['mse-tool'].status = 'legacy-reviewing';
  const mock = createGithubMock({ files });

  const response = await handlerWith(mock)(apiRequest('GET'));
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(
    payload.items.find(item => item.slug === 'mse-tool')?.status,
    'legacy-reviewing',
  );
  assert.equal(mock.files[REVIEWED_PATH].json['mse-tool'].status, 'legacy-reviewing');
});

test('falls back from the Contents object response to raw media without losing the blob SHA', async () => {
  const files = defaultFiles();
  files[QBANK_PATH].inline = false;
  const mock = createGithubMock({ files });

  const response = await handlerWith(mock)(apiRequest('GET'));
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.qbankRevision, QBANK_SHA);
  assert.equal(payload.qbank.length, 2);
  const qbankGets = mock.calls.filter(call => call.method === 'GET' && call.path === QBANK_PATH);
  assert.equal(qbankGets.length, 2);
  assert.equal(qbankGets[0].headers.get('Accept'), 'application/vnd.github+json');
  assert.equal(qbankGets[1].headers.get('Accept'), 'application/vnd.github.raw+json');
});

test('uses raw media whenever GitHub reports encoding none even if object content is populated', async () => {
  const files = defaultFiles();
  files[QBANK_PATH].encoding = 'none';
  const mock = createGithubMock({ files });

  const response = await handlerWith(mock)(apiRequest('GET'));
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.qbank.length, 2);
  const qbankGets = mock.calls.filter(call => call.method === 'GET' && call.path === QBANK_PATH);
  assert.equal(qbankGets.length, 2);
  assert.equal(qbankGets[1].headers.get('Accept'), 'application/vnd.github.raw+json');
});

for (const [name, sha] of [
  ['whitespace', ' '.repeat(40)],
  ['non-hex', 'g'.repeat(40)],
  ['39-character', 'a'.repeat(39)],
  ['65-character', 'a'.repeat(65)],
]) {
  test(`rejects a GitHub Contents object with a ${name} SHA`, async () => {
    const files = defaultFiles();
    files[QBANK_PATH].sha = sha;
    const mock = createGithubMock({ files });

    const response = await handlerWith(mock)(apiRequest('GET'));

    await expectError(response, { status: 502, code: 'github_response_invalid' });
    assertNoQbankWrite(mock);
  });
}

for (const [name, sha] of [
  ['whitespace', ' '.repeat(40)],
  ['non-hex', 'g'.repeat(40)],
  ['39-character', 'a'.repeat(39)],
  ['65-character', 'a'.repeat(65)],
]) {
  test(`rejects a manifest Contents object with a ${name} SHA`, async () => {
    const files = defaultFiles();
    files[MANIFEST_PATH].sha = sha;
    const mock = createGithubMock({ files });

    const response = await handlerWith(mock)(apiRequest('GET'));

    await expectError(response, { status: 502, code: 'github_response_invalid' });
    assertNoQbankWrite(mock);
  });
}

for (const [name, sha, expected] of [
  ['uppercase SHA-1', 'A'.repeat(40), 'a'.repeat(40)],
  ['uppercase SHA-256', 'B'.repeat(64), 'b'.repeat(64)],
]) {
  test(`accepts and normalizes a valid ${name} Contents object ID`, async () => {
    const files = defaultFiles();
    files[QBANK_PATH].sha = sha;
    const mock = createGithubMock({ files });

    const response = await handlerWith(mock)(apiRequest('GET'));
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.qbankRevision, expected);
  });
}

for (const [name, sha, expected] of [
  ['uppercase SHA-1', 'C'.repeat(40), 'c'.repeat(40)],
  ['uppercase SHA-256', 'D'.repeat(64), 'd'.repeat(64)],
]) {
  test(`returns a normalized manifest revision for a valid ${name}`, async () => {
    const files = defaultFiles();
    files[MANIFEST_PATH].sha = sha;
    const mock = createGithubMock({ files });

    const response = await handlerWith(mock)(apiRequest('GET'));
    const payload = await response.json();

    assert.equal(response.status, 200);
    assert.equal(payload.manifestRevision, expected);
  });
}

test('rejects a raw source bank over 4 MiB before attempting JSON parsing', async () => {
  const files = defaultFiles();
  files[QBANK_PATH].inline = false;
  files[QBANK_PATH].size = 0;
  files[QBANK_PATH].rawBody = 'x'.repeat(MAX_BANK_BYTES + 1);
  const mock = createGithubMock({ files });

  const response = await handlerWith(mock)(apiRequest('GET'));

  await expectError(response, { status: 413, code: 'qbank_too_large' });
  assert.equal(mock.calls.filter(call => call.path === QBANK_PATH).length, 2);
});

test('sets GitHub REST API version 2026-03-10 and common safety headers on every request', async () => {
  const item = validItem({ status: 'attested' });
  const files = defaultFiles(makeBank([item]));
  files[QBANK_PATH].inline = false;
  const mock = createGithubMock({ files });
  const edited = clone(item);
  edited.stem = 'A revised fictional inpatient has sustained sadness and anhedonia. What diagnosis best fits?';

  const getResponse = await handlerWith(mock)(apiRequest('GET'));
  assert.equal(getResponse.status, 200);
  const saveResponse = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: item.id,
      baseRevision: itemRevision(item),
      item: edited,
      attester: 'Synthetic Reviewer',
    },
  }));
  assert.equal(saveResponse.status, 200);

  assert.ok(mock.calls.length >= 7);
  for (const call of mock.calls) {
    assert.equal(call.headers.get('X-GitHub-Api-Version'), '2026-03-10');
    assert.equal(call.headers.get('Authorization'), `Bearer ${TOKEN}`);
    assert.equal(call.headers.get('User-Agent'), 'faculty-attest');
  }
});

for (const [name, manifestRevision] of [
  ['missing', undefined],
  ['blank', ' '.repeat(40)],
  ['non-hex', 'g'.repeat(40)],
  ['39-character', 'a'.repeat(39)],
  ['65-character', 'a'.repeat(65)],
  ['non-string', 7],
]) {
  test(`qbank.save-draft rejects a ${name} manifest revision before repository access`, async () => {
    const item = validItem({ status: 'attested' });
    const edited = clone(item);
    edited.stem = 'A revised fictional inpatient has sustained sadness. What diagnosis best fits?';
    const mock = createGithubMock({ files: defaultFiles(makeBank([item])) });

    const response = await handlerWith(mock)(apiRequest('POST', {
      body: {
        action: 'qbank.save-draft',
        manifestRevision,
        id: item.id,
        baseRevision: itemRevision(item),
        item: edited,
      },
    }));

    await expectError(response, { status: 400, code: 'qbank.invalid_input' });
    assert.equal(mock.calls.length, 0);
    assertNoQbankWrite(mock);
  });
}

test('qbank.save-draft compares manifest revisions case-insensitively after normalization', async () => {
  const item = validItem({ status: 'attested' });
  const edited = clone(item);
  edited.stem = 'A revised fictional inpatient has sustained sadness. What diagnosis best fits?';
  const mock = createGithubMock({ files: defaultFiles(makeBank([item])) });

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA.toUpperCase(),
      id: item.id,
      baseRevision: itemRevision(item),
      item: edited,
    },
  }));

  assert.equal(response.status, 200);
  assert.equal(mock.blobBodies.length, 1);
  assert.equal(mock.refBodies.length, 1);
  assert.equal(mock.effectiveWrites.length, 1);
});

test('qbank.save-draft rejects a first-attempt manifest mismatch without creating Git objects', async () => {
  const item = validItem({ status: 'attested' });
  const edited = clone(item);
  edited.stem = 'A revised fictional inpatient has sustained sadness. What diagnosis best fits?';
  const mock = createGithubMock({ files: defaultFiles(makeBank([item])) });

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: '4'.repeat(40),
      id: item.id,
      baseRevision: itemRevision(item),
      item: edited,
    },
  }));

  await expectError(response, { status: 409, code: 'qbank.conflict' });
  assert.equal(mock.calls.filter(call => call.path === QBANK_PATH).length, 1);
  assert.equal(mock.calls.filter(call => call.path === MANIFEST_PATH).length, 1);
  assertNoQbankWrite(mock);
});

test('qbank.save-draft rejects a manifest-only branch race without an effective write', async () => {
  const item = validItem({ status: 'attested' });
  const originalBank = makeBank([item]);
  const files = defaultFiles(originalBank);
  let raced = false;
  const mock = createGithubMock({
    files,
    onRefUpdate: ({ advanceBranch }) => {
      if (raced) return undefined;
      raced = true;
      advanceBranch(mutableFiles => {
        mutableFiles[MANIFEST_PATH].json.md[0][2] = 'Mood Disorders Updated Elsewhere';
        mutableFiles[MANIFEST_PATH].sha = MANIFEST_RACE_SHA;
      });
      return undefined;
    },
  });
  const edited = clone(item);
  edited.stem = 'A revised fictional inpatient has sustained sadness. What diagnosis best fits?';

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: item.id,
      baseRevision: itemRevision(item),
      item: edited,
    },
  }));

  await expectError(response, { status: 409, code: 'qbank.conflict' });
  assert.equal(raced, true);
  assert.deepEqual(mock.files[QBANK_PATH].json, originalBank);
  assert.equal(mock.files[QBANK_PATH].sha, QBANK_SHA);
  assert.equal(mock.putBodies.length, 0);
  assert.equal(mock.commitBodies.length, 1);
  assert.equal(mock.refBodies.length, 1);
  assert.equal(mock.effectiveWrites.length, 0);
});

test('qbank.save-draft preserves a stable-head ref validation failure without retrying', async () => {
  const item = validItem({ status: 'attested' });
  const edited = clone(item);
  edited.stem = 'A revised fictional inpatient has sustained sadness. What diagnosis best fits?';
  const mock = createGithubMock({
    files: defaultFiles(makeBank([item])),
    onRefUpdate: () => jsonResponse(422, { message: 'Synthetic branch rule rejection.' }),
  });

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: item.id,
      baseRevision: itemRevision(item),
      item: edited,
    },
  }));

  await expectError(response, { status: 422, code: 'github_validation_failed' });
  assert.equal(mock.refBodies.length, 1);
  assert.equal(mock.effectiveWrites.length, 0);
});

test('qbank.save-draft maps a missing current manifest to a safe conflict without leaking internals', async () => {
  const item = validItem({ status: 'attested' });
  const edited = clone(item);
  edited.stem = 'A revised fictional inpatient has sustained sadness. What diagnosis best fits?';
  const files = defaultFiles(makeBank([item]));
  delete files[MANIFEST_PATH];
  const mock = createGithubMock({ files });

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: item.id,
      baseRevision: itemRevision(item),
      item: edited,
    },
  }));
  const payload = await expectError(response, { status: 409, code: 'qbank.conflict' });

  assert.equal(JSON.stringify(payload).includes('notFound'), false);
  assert.equal(mock.calls.filter(call => call.path === QBANK_PATH).length, 1);
  assert.equal(mock.calls.filter(call => call.path === MANIFEST_PATH).length, 1);
  assertNoQbankWrite(mock);
});

test('qbank.save-draft preserves a non-404 manifest read failure', async () => {
  const item = validItem({ status: 'attested' });
  const edited = clone(item);
  edited.stem = 'A revised fictional inpatient has sustained sadness. What diagnosis best fits?';
  const mock = createGithubMock({
    files: defaultFiles(makeBank([item])),
    beforeRequest: call => (
      call.method === 'GET' && call.path === MANIFEST_PATH
        ? jsonResponse(403, { message: 'Synthetic upstream details must not escape.' })
        : undefined
    ),
  });

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: item.id,
      baseRevision: itemRevision(item),
      item: edited,
    },
  }));

  await expectError(response, { status: 403, code: 'github_forbidden' });
  assertNoQbankWrite(mock);
});

test('qbank.save-draft performs one atomic Git commit and returns the saved item revision and assessment', async () => {
  const item = validItem({ status: 'attested' });
  const mock = createGithubMock({ files: defaultFiles(makeBank([item])) });
  const edited = clone(item);
  edited.stem = 'A revised fictional inpatient has sustained sadness and anhedonia. What diagnosis best fits?';

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: item.id,
      baseRevision: itemRevision(item),
      item: edited,
      attester: 'Synthetic Reviewer',
    },
  }));
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.action, 'qbank.save-draft');
  assert.equal(payload.updated, 1);
  assert.match(payload.commit, /^https:\/\/github\.example\/commit\//);
  assert.match(payload.revision, /^[a-f0-9]{64}$/);
  assert.equal(payload.assessment.gate, 'ready');
  assert.equal(mock.putBodies.length, 0);
  assert.equal(mock.blobBodies.length, 1);
  assert.equal(mock.treeBodies.length, 1);
  assert.equal(mock.commitBodies.length, 1);
  assert.equal(mock.refBodies.length, 1);
  assert.equal(mock.effectiveWrites.length, 1);
  const saved = atomicBank(mock);
  assert.equal(saved.items[0].stem, edited.stem);
  assert.equal(saved.items[0].status, 'draft');
  assert.equal(payload.revision, itemRevision(saved.items[0]));
  // The written item as it now stands (spec §5): id, status and new revision.
  assert.deepEqual(payload.written, [{ id: item.id, status: 'draft', revision: itemRevision(saved.items[0]) }]);
  assert.equal(mock.calls.filter(call => call.method === 'GET' && call.path === QBANK_PATH).length, 1);
  assert.equal(mock.calls.filter(call => call.method === 'GET' && call.path === MANIFEST_PATH).length, 1);
  assert.equal(new URL(mock.calls.find(call => call.path === QBANK_PATH).url).searchParams.get('ref'), BRANCH_HEAD_SHA);
  assert.equal(new URL(mock.calls.find(call => call.path === MANIFEST_PATH).url).searchParams.get('ref'), BRANCH_HEAD_SHA);
  assert.deepEqual(mock.blobBodies[0], {
    content: mock.blobBodies[0].content,
    encoding: 'base64',
  });
  assert.deepEqual(mock.treeBodies[0], {
    base_tree: PARENT_TREE_SHA,
    tree: [{ path: QBANK_PATH, mode: '100644', type: 'blob', sha: FIRST_WRITE_SHA }],
  });
  assert.equal(mock.commitBodies[0].tree, FIRST_TREE_SHA);
  assert.deepEqual(mock.commitBodies[0].parents, [BRANCH_HEAD_SHA]);
  assert.match(mock.commitBodies[0].message, /^qbank: save draft qb_moo_900 by Synthetic Reviewer/);
  assert.deepEqual(mock.refBodies[0], { sha: FIRST_COMMIT_SHA, force: false });
});

test('qbank.attest performs one atomic Git commit and returns stable target revisions and assessments', async () => {
  const first = validItem({ id: 'qb_moo_900', stem: stems[0] });
  const second = validItem({ id: 'qb_moo_901', correctKey: 'B', stem: stems[1] });
  const firstRevision = itemRevision(first);
  const secondRevision = itemRevision(second);
  const mock = createGithubMock({ files: defaultFiles(makeBank([first, second])) });

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.attest',
      manifestRevision: MANIFEST_SHA,
      items: [
        { id: first.id, revision: firstRevision, reviewedRevision: firstRevision },
        { id: second.id, revision: secondRevision, reviewedRevision: secondRevision },
      ],
      confirmations: confirmed,
      attester: 'Synthetic Reviewer',
    },
  }));
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.ok, true);
  assert.equal(payload.action, 'qbank.attest');
  assert.equal(payload.updated, 2);
  assert.equal(mock.putBodies.length, 0);
  assert.equal(mock.refBodies.length, 1);
  assert.equal(mock.effectiveWrites.length, 1);
  const saved = atomicBank(mock);
  assert.equal(saved.items[0].status, 'attested');
  assert.equal(saved.items[1].status, 'attested');
  assert.equal(payload.revision[first.id], itemRevision(saved.items[0]));
  assert.equal(payload.revision[second.id], itemRevision(saved.items[1]));
  assert.deepEqual(Object.keys(payload.revision), [first.id, second.id]);
  assert.equal(payload.assessment[first.id].gate, 'ready');
  assert.equal(payload.assessment[second.id].gate, 'ready');
  // One entry per written item (spec §5), beside the unchanged revision/assessment maps.
  assert.deepEqual(payload.written, [
    { id: first.id, status: 'attested', revision: itemRevision(saved.items[0]) },
    { id: second.id, status: 'attested', revision: itemRevision(saved.items[1]) },
  ]);
});

test('qbank.attest rejects a legacy green request without reviewed-revision evidence', async () => {
  const item = validItem();
  const mock = createGithubMock({ files: defaultFiles(makeBank([item])) });

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.attest',
      manifestRevision: MANIFEST_SHA,
      items: [{ id: item.id, revision: itemRevision(item) }],
      confirmations: confirmed,
      attester: 'Synthetic Reviewer',
    },
  }));

  await expectError(response, { status: 422, code: 'attest.review_required' });
  assertNoQbankWrite(mock);
});

test('qbank.attest rejects a legacy warning request without reviewed-revision evidence', async () => {
  const item = validItem({
    stem: 'A fictional patient has sustained low mood. Which diagnosis is NOT most likely?',
  });
  const mock = createGithubMock({ files: defaultFiles(makeBank([item])) });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.attest', manifestRevision: MANIFEST_SHA,
      items: [{
        id: item.id, revision: itemRevision(item),
        acknowledgedWarnings: ['stem.negative_lead_in'],
      }],
      confirmations: confirmed, attester: 'Synthetic Reviewer',
    },
  }));
  await expectError(response, { status: 422, code: 'attest.review_required' });
  assertNoQbankWrite(mock);
});

test('qbank.attest requires the loaded manifest revision before repository access', async () => {
  const item = validItem();
  const revision = itemRevision(item);
  const mock = createGithubMock({ files: defaultFiles(makeBank([item])) });

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.attest',
      items: [{ id: item.id, revision, reviewedRevision: revision }],
      confirmations: confirmed,
    },
  }));

  await expectError(response, { status: 400, code: 'qbank.invalid_input' });
  assert.equal(mock.calls.length, 0);
  assertNoQbankWrite(mock);
});

test('retries one atomic ref conflict after an unrelated-item race and preserves the unrelated update', async () => {
  const target = validItem({ status: 'attested' });
  const unrelated = validItem({ id: 'qb_moo_901', stem: stems[1] });
  const files = defaultFiles(makeBank([target, unrelated]));
  const mock = createGithubMock({
    files,
    onRefUpdate: ({ attempt, advanceBranch }) => {
      if (attempt !== 1) return undefined;
      advanceBranch(mutableFiles => {
        mutableFiles[QBANK_PATH].json.items[1].pearl = 'An unrelated faculty edit won the first race.';
        mutableFiles[QBANK_PATH].sha = UNRELATED_RACE_SHA;
        mutableFiles[REVIEWED_PATH].json['t_mood.md'].by = 'Concurrent Content Reviewer';
        mutableFiles[REVIEWED_PATH].sha = UNRELATED_REVIEWED_SHA;
      }, UNRELATED_RACE_HEAD_SHA, UNRELATED_RACE_TREE_SHA);
      return undefined;
    },
  });
  const edited = clone(target);
  edited.stem = 'A revised fictional patient has persistent sadness. What diagnosis best fits?';

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: target.id,
      baseRevision: itemRevision(target),
      item: edited,
      attester: 'Synthetic Reviewer',
    },
  }));
  assert.equal(response.status, 200);
  assert.equal(mock.blobBodies.length, 2);
  assert.equal(mock.refBodies.length, 2);
  assert.equal(mock.effectiveWrites.length, 1);
  assert.deepEqual(mock.commitBodies[1].parents, [UNRELATED_RACE_HEAD_SHA]);
  assert.equal(mock.treeBodies[1].base_tree, UNRELATED_RACE_TREE_SHA);
  const retriedBank = atomicBank(mock, 1);
  assert.equal(retriedBank.items[0].stem, edited.stem);
  assert.equal(retriedBank.items[1].pearl, 'An unrelated faculty edit won the first race.');
  assert.equal(mock.files[REVIEWED_PATH].json['t_mood.md'].by, 'Concurrent Content Reviewer');
  assert.equal(mock.files[REVIEWED_PATH].sha, UNRELATED_REVIEWED_SHA);
  assert.equal(mock.calls.filter(call => call.method === 'GET' && call.path === QBANK_PATH).length, 2);
  assert.equal(mock.calls.filter(call => call.method === 'GET' && call.path === MANIFEST_PATH).length, 2);
});

test('returns a conflict with no second ref update when the manifest drifts during a qbank retry', async () => {
  const target = validItem({ status: 'attested' });
  const unrelated = validItem({ id: 'qb_moo_901', stem: stems[1] });
  const files = defaultFiles(makeBank([target, unrelated]));
  const mock = createGithubMock({
    files,
    onRefUpdate: ({ attempt, advanceBranch }) => {
      if (attempt !== 1) return undefined;
      advanceBranch(mutableFiles => {
        mutableFiles[QBANK_PATH].json.items[1].pearl = 'An unrelated edit caused the retry.';
        mutableFiles[QBANK_PATH].sha = UNRELATED_RACE_SHA;
        mutableFiles[MANIFEST_PATH].sha = '5'.repeat(40);
      }, UNRELATED_RACE_HEAD_SHA, UNRELATED_RACE_TREE_SHA);
      return undefined;
    },
  });
  const edited = clone(target);
  edited.stem = 'A revised fictional patient has persistent sadness. What diagnosis best fits?';

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: target.id,
      baseRevision: itemRevision(target),
      item: edited,
    },
  }));

  await expectError(response, { status: 409, code: 'qbank.conflict' });
  assert.equal(mock.refBodies.length, 1);
  assert.equal(mock.effectiveWrites.length, 0);
  assert.equal(mock.calls.filter(call => call.method === 'GET' && call.path === QBANK_PATH).length, 2);
  assert.equal(mock.calls.filter(call => call.method === 'GET' && call.path === MANIFEST_PATH).length, 2);
});

test('returns a conflict with no second ref update when the manifest is removed during a qbank retry', async () => {
  const target = validItem({ status: 'attested' });
  const unrelated = validItem({ id: 'qb_moo_901', stem: stems[1] });
  const files = defaultFiles(makeBank([target, unrelated]));
  const mock = createGithubMock({
    files,
    onRefUpdate: ({ attempt, advanceBranch }) => {
      if (attempt !== 1) return undefined;
      advanceBranch(mutableFiles => {
        mutableFiles[QBANK_PATH].json.items[1].pearl = 'An unrelated edit caused the retry.';
        mutableFiles[QBANK_PATH].sha = UNRELATED_RACE_SHA;
        delete mutableFiles[MANIFEST_PATH];
      }, UNRELATED_RACE_HEAD_SHA, UNRELATED_RACE_TREE_SHA);
      return undefined;
    },
  });
  const edited = clone(target);
  edited.stem = 'A revised fictional patient has persistent sadness. What diagnosis best fits?';

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: target.id,
      baseRevision: itemRevision(target),
      item: edited,
    },
  }));

  await expectError(response, { status: 409, code: 'qbank.conflict' });
  assert.equal(mock.refBodies.length, 1);
  assert.equal(mock.effectiveWrites.length, 0);
  assert.equal(mock.calls.filter(call => call.method === 'GET' && call.path === QBANK_PATH).length, 2);
  assert.equal(mock.calls.filter(call => call.method === 'GET' && call.path === MANIFEST_PATH).length, 2);
});

test('validates the retry manifest before a second atomic write', async () => {
  const target = validItem({ status: 'attested' });
  const unrelated = validItem({ id: 'qb_moo_901', stem: stems[1] });
  const files = defaultFiles(makeBank([target, unrelated]));
  const mock = createGithubMock({
    files,
    onRefUpdate: ({ attempt, advanceBranch }) => {
      if (attempt !== 1) return undefined;
      advanceBranch(mutableFiles => {
        mutableFiles[QBANK_PATH].json.items[1].pearl = 'An unrelated edit caused the retry.';
        mutableFiles[QBANK_PATH].sha = UNRELATED_RACE_SHA;
        mutableFiles[MANIFEST_PATH].json = { md: 'not-an-array', tools: [] };
      }, UNRELATED_RACE_HEAD_SHA, UNRELATED_RACE_TREE_SHA);
      return undefined;
    },
  });
  const edited = clone(target);
  edited.stem = 'A revised fictional patient has persistent sadness. What diagnosis best fits?';

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: target.id,
      baseRevision: itemRevision(target),
      item: edited,
    },
  }));

  await expectError(response, { status: 502, code: 'repository_file_invalid' });
  assert.equal(mock.refBodies.length, 1);
  assert.equal(mock.effectiveWrites.length, 0);
  assert.equal(mock.calls.filter(call => call.method === 'GET' && call.path === MANIFEST_PATH).length, 2);
});

test('preserves a non-404 manifest failure during a qbank retry', async () => {
  const target = validItem({ status: 'attested' });
  const unrelated = validItem({ id: 'qb_moo_901', stem: stems[1] });
  const files = defaultFiles(makeBank([target, unrelated]));
  let firstRefFailed = false;
  const mock = createGithubMock({
    files,
    beforeRequest: call => (
      firstRefFailed && call.method === 'GET' && call.path === MANIFEST_PATH
        ? jsonResponse(403, { message: 'Synthetic upstream details must not escape.' })
        : undefined
    ),
    onRefUpdate: ({ attempt, advanceBranch }) => {
      if (attempt !== 1) return undefined;
      firstRefFailed = true;
      advanceBranch(mutableFiles => {
        mutableFiles[QBANK_PATH].json.items[1].pearl = 'An unrelated edit caused the retry.';
        mutableFiles[QBANK_PATH].sha = UNRELATED_RACE_SHA;
      }, UNRELATED_RACE_HEAD_SHA, UNRELATED_RACE_TREE_SHA);
      return undefined;
    },
  });
  const edited = clone(target);
  edited.stem = 'A revised fictional patient has persistent sadness. What diagnosis best fits?';

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: target.id,
      baseRevision: itemRevision(target),
      item: edited,
    },
  }));

  await expectError(response, { status: 403, code: 'github_forbidden' });
  assert.equal(mock.refBodies.length, 1);
  assert.equal(mock.effectiveWrites.length, 0);
  assert.equal(mock.calls.filter(call => call.method === 'GET' && call.path === MANIFEST_PATH).length, 2);
});

test('returns a same-item conflict with no second ref update when the target changes during a race', async () => {
  const target = validItem({ status: 'attested' });
  const files = defaultFiles(makeBank([target]));
  const mock = createGithubMock({
    files,
    onRefUpdate: ({ attempt, advanceBranch }) => {
      if (attempt !== 1) return undefined;
      advanceBranch(mutableFiles => {
        mutableFiles[QBANK_PATH].json.items[0].pearl = 'A competing edit changed this same item.';
        mutableFiles[QBANK_PATH].sha = SAME_ITEM_RACE_SHA;
      }, SAME_ITEM_RACE_HEAD_SHA, SAME_ITEM_RACE_TREE_SHA);
      return undefined;
    },
  });
  const edited = clone(target);
  edited.stem = 'A revised fictional patient has persistent sadness. What diagnosis best fits?';

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: target.id,
      baseRevision: itemRevision(target),
      item: edited,
    },
  }));

  await expectError(response, { status: 409, code: 'qbank.conflict' });
  assert.equal(mock.refBodies.length, 1);
  assert.equal(mock.effectiveWrites.length, 0);
  assert.equal(mock.calls.filter(call => call.method === 'GET' && call.path === QBANK_PATH).length, 2);
  assert.equal(mock.calls.filter(call => call.method === 'GET' && call.path === MANIFEST_PATH).length, 2);
});

test('normalizes target retirement during a save retry to a conflict with no second ref update', async () => {
  const target = validItem({ status: 'attested' });
  const files = defaultFiles(makeBank([target]));
  const mock = createGithubMock({
    files,
    onRefUpdate: ({ attempt, advanceBranch }) => {
      if (attempt !== 1) return undefined;
      advanceBranch(mutableFiles => {
        mutableFiles[QBANK_PATH].json.items[0].retired = true;
        mutableFiles[QBANK_PATH].json.items[0].retiredReason = 'Retired during the synthetic race.';
        mutableFiles[QBANK_PATH].sha = RETIREMENT_RACE_SHA;
      }, RETIREMENT_RACE_HEAD_SHA, RETIREMENT_RACE_TREE_SHA);
      return undefined;
    },
  });
  const edited = clone(target);
  edited.stem = 'A revised fictional patient has persistent sadness. What diagnosis best fits?';

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: target.id,
      baseRevision: itemRevision(target),
      item: edited,
    },
  }));

  await expectError(response, { status: 409, code: 'qbank.conflict' });
  assert.equal(mock.refBodies.length, 1);
  assert.equal(mock.effectiveWrites.length, 0);
});

test('normalizes deletion of any attestation target during retry to one atomic conflict', async () => {
  const first = validItem();
  const second = validItem({ id: 'qb_moo_901', correctKey: 'B', stem: stems[1] });
  const files = defaultFiles(makeBank([first, second]));
  const mock = createGithubMock({
    files,
    onRefUpdate: ({ attempt, advanceBranch }) => {
      if (attempt !== 1) return undefined;
      advanceBranch(mutableFiles => {
        mutableFiles[QBANK_PATH].json.items = [mutableFiles[QBANK_PATH].json.items[0]];
        mutableFiles[QBANK_PATH].sha = DELETION_RACE_SHA;
      }, DELETION_RACE_HEAD_SHA, DELETION_RACE_TREE_SHA);
      return undefined;
    },
  });

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      action: 'qbank.attest',
      manifestRevision: MANIFEST_SHA,
      items: [
        { id: first.id, revision: itemRevision(first), reviewedRevision: itemRevision(first) },
        { id: second.id, revision: itemRevision(second), reviewedRevision: itemRevision(second) },
      ],
      confirmations: confirmed,
    },
  }));

  await expectError(response, { status: 409, code: 'qbank.conflict' });
  assert.equal(mock.refBodies.length, 1);
  assert.equal(mock.effectiveWrites.length, 0);
});

for (const [name, intercept] of [
  [
    'head response missing its object',
    call => call.method === 'GET' && call.git === 'ref/heads/main'
      ? jsonResponse(200, {})
      : undefined,
  ],
  [
    'head response with a non-commit object',
    call => call.method === 'GET' && call.git === 'ref/heads/main'
      ? jsonResponse(200, { object: { type: 'blob', sha: BRANCH_HEAD_SHA } })
      : undefined,
  ],
  [
    'head response with an invalid SHA',
    call => call.method === 'GET' && call.git === 'ref/heads/main'
      ? jsonResponse(200, { object: { type: 'commit', sha: 'g'.repeat(40) } })
      : undefined,
  ],
  [
    'parent commit response with a mismatched SHA',
    call => call.method === 'GET' && call.git === `commits/${BRANCH_HEAD_SHA}`
      ? jsonResponse(200, { sha: SECOND_COMMIT_SHA, tree: { sha: PARENT_TREE_SHA } })
      : undefined,
  ],
  [
    'parent commit response missing its tree',
    call => call.method === 'GET' && call.git === `commits/${BRANCH_HEAD_SHA}`
      ? jsonResponse(200, { sha: BRANCH_HEAD_SHA })
      : undefined,
  ],
  [
    'parent commit response with an invalid tree SHA',
    call => call.method === 'GET' && call.git === `commits/${BRANCH_HEAD_SHA}`
      ? jsonResponse(200, { sha: BRANCH_HEAD_SHA, tree: { sha: 'g'.repeat(40) } })
      : undefined,
  ],
  [
    'created tree response missing its SHA',
    call => call.method === 'POST' && call.git === 'trees'
      ? jsonResponse(201, {})
      : undefined,
  ],
  [
    'created tree response with an invalid SHA',
    call => call.method === 'POST' && call.git === 'trees'
      ? jsonResponse(201, { sha: 'g'.repeat(40) })
      : undefined,
  ],
]) {
  test(`rejects a malformed Git ${name}`, async () => {
    const item = validItem({ status: 'attested' });
    const edited = clone(item);
    edited.stem = 'A revised fictional patient has persistent sadness. What diagnosis best fits?';
    const mock = createGithubMock({
      files: defaultFiles(makeBank([item])),
      beforeRequest: intercept,
    });

    const response = await handlerWith(mock)(apiRequest('POST', {
      body: {
        action: 'qbank.save-draft',
        manifestRevision: MANIFEST_SHA,
        id: item.id,
        baseRevision: itemRevision(item),
        item: edited,
      },
    }));

    await expectError(response, { status: 502, code: 'github_response_invalid' });
    assert.equal(mock.refBodies.length, 0);
    assert.equal(mock.effectiveWrites.length, 0);
  });
}

for (const [name, githubPayload] of [
  ['missing commit SHA and URL', {}],
  ['missing commit URL', { sha: FIRST_COMMIT_SHA }],
  ['missing commit SHA', { html_url: 'https://github.example/commit/written' }],
  ['invalid commit SHA', { sha: 'g'.repeat(40), html_url: 'https://github.example/commit/written' }],
  ['commit SHA equal to its parent', { sha: BRANCH_HEAD_SHA, html_url: 'https://github.example/commit/written' }],
  ['non-HTTPS commit URL', { sha: FIRST_COMMIT_SHA, html_url: 'http://github.example/commit/written' }],
  ['malformed commit URL', { sha: FIRST_COMMIT_SHA, html_url: 'not a URL' }],
]) {
  test(`rejects a successful Git commit response with ${name}`, async () => {
    const item = validItem({ status: 'attested' });
    const edited = clone(item);
    edited.stem = 'A revised fictional patient has persistent sadness. What diagnosis best fits?';
    const mock = createGithubMock({
      files: defaultFiles(makeBank([item])),
      beforeRequest: call => (
        call.method === 'POST' && call.git === 'commits'
          ? jsonResponse(201, githubPayload)
          : undefined
      ),
    });

    const response = await handlerWith(mock)(apiRequest('POST', {
      body: {
        action: 'qbank.save-draft',
        manifestRevision: MANIFEST_SHA,
        id: item.id,
        baseRevision: itemRevision(item),
        item: edited,
      },
    }));

    await expectError(response, { status: 502, code: 'github_response_invalid' });
    assert.equal(mock.calls.filter(call => call.method === 'POST' && call.git === 'commits').length, 1);
    assert.equal(mock.refBodies.length, 0);
    assert.equal(mock.effectiveWrites.length, 0);
  });
}

for (const [name, receiptSha] of [
  ['unchanged', QBANK_SHA],
  ['case-only unchanged', QBANK_SHA.toUpperCase()],
  ['whitespace', ' '.repeat(40)],
  ['non-hex', 'g'.repeat(40)],
  ['wrong-length', 'a'.repeat(39)],
]) {
  test(`rejects a successful Git blob response with a ${name} SHA`, async () => {
    const item = validItem({ status: 'attested' });
    const edited = clone(item);
    edited.stem = 'A revised fictional patient has persistent sadness. What diagnosis best fits?';
    const mock = createGithubMock({
      files: defaultFiles(makeBank([item])),
      beforeRequest: call => (
        call.method === 'POST' && call.git === 'blobs'
          ? jsonResponse(201, { sha: receiptSha })
          : undefined
      ),
    });

    const response = await handlerWith(mock)(apiRequest('POST', {
      body: {
        action: 'qbank.save-draft',
        manifestRevision: MANIFEST_SHA,
        id: item.id,
        baseRevision: itemRevision(item),
        item: edited,
      },
    }));

    await expectError(response, { status: 502, code: 'github_response_invalid' });
    const blobCall = mock.calls.find(call => call.method === 'POST' && call.git === 'blobs');
    const blobRequest = JSON.parse(blobCall.body);
    assert.equal(blobRequest.encoding, 'base64');
    assert.equal(JSON.parse(Buffer.from(blobRequest.content, 'base64').toString('utf8')).items[0].stem, edited.stem);
    assert.equal(mock.refBodies.length, 0);
    assert.equal(mock.effectiveWrites.length, 0);
  });
}

for (const [name, refPayload] of [
  ['missing object', {}],
  ['wrong object type', { object: { type: 'blob', sha: FIRST_COMMIT_SHA } }],
  ['wrong commit SHA', { object: { type: 'commit', sha: SECOND_COMMIT_SHA } }],
]) {
  test(`rejects a successful Git ref response with ${name}`, async () => {
    const item = validItem({ status: 'attested' });
    const edited = clone(item);
    edited.stem = 'A revised fictional patient has persistent sadness. What diagnosis best fits?';
    const mock = createGithubMock({
      files: defaultFiles(makeBank([item])),
      afterRefUpdate: () => jsonResponse(200, refPayload),
    });

    const response = await handlerWith(mock)(apiRequest('POST', {
      body: {
        action: 'qbank.save-draft',
        manifestRevision: MANIFEST_SHA,
        id: item.id,
        baseRevision: itemRevision(item),
        item: edited,
      },
    }));

    await expectError(response, { status: 502, code: 'github_response_invalid' });
    assert.equal(mock.refBodies.length, 1);
    assert.equal(mock.effectiveWrites.length, 1);
    assert.equal(mock.files[QBANK_PATH].json.items[0].stem, edited.stem);
  });
}

test('rejects the legacy qbank status-toggle target without reading repository data', async () => {
  const mock = createGithubMock();
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'qbank', changes: { qb_moo_900: true } },
  }));

  await expectError(response, { status: 400, code: 'legacy_qbank_action' });
  assert.equal(mock.calls.length, 0);
});

for (const [status, code] of [
  [403, 'github_forbidden'],
  [409, 'github_conflict'],
  [422, 'github_validation_failed'],
  [429, 'github_rate_limited'],
]) {
  test(`maps GitHub ${status} to stable ${code} JSON without upstream details`, async () => {
    const mock = createGithubMock({
      beforeRequest: () => new Response(`upstream secret for ${status}`, { status }),
    });
    const response = await handlerWith(mock)(apiRequest('GET'));
    const payload = await expectError(response, { status, code });
    assert.equal(JSON.stringify(payload).includes('upstream secret'), false);
    assert.equal(JSON.stringify(payload).includes(TOKEN), false);
  });
}

test('maps network exceptions to a generic stable JSON error without secrets or stacks', async () => {
  const mock = createGithubMock({
    beforeRequest: () => {
      throw new Error(`socket failed with ${TOKEN}`);
    },
  });
  const response = await handlerWith(mock)(apiRequest('GET'));
  const payload = await expectError(response, { status: 502, code: 'github_unavailable' });
  const serialized = JSON.stringify(payload);
  assert.equal(serialized.includes(TOKEN), false);
  assert.equal(serialized.includes('socket failed'), false);
});

test('qbank and content no-op requests perform no commit', async () => {
  const item = validItem();
  const qbankMock = createGithubMock({ files: defaultFiles(makeBank([item])) });
  const qbankResponse = await handlerWith(qbankMock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: item.id,
      baseRevision: itemRevision(item),
      item: clone(item),
    },
  }));
  await expectError(qbankResponse, { status: 422, code: 'qbank.no_changes' });
  assertNoQbankWrite(qbankMock);

  const contentMock = createGithubMock();
  const contentResponse = await handlerWith(contentMock)(apiRequest('POST', {
    body: { target: 'content', changes: {}, attester: 'Synthetic Reviewer' },
  }));
  assert.equal(contentResponse.status, 200);
  assert.deepEqual(await contentResponse.json(), {
    ok: true,
    target: 'content',
    updated: 0,
    commit: null,
  });
  assert.equal(contentMock.calls.length, 0);

  // A reviewed row is a semantic no-op only while it is still BOUND to the page text —
  // hence boundFiles() rather than defaultFiles(), whose t_mood.md carries no hash and is
  // therefore real work (it rebinds). The drifted and unbound cases are pinned below.
  const semanticMock = createGithubMock({ files: boundFiles() });
  const semanticResponse = await handlerWith(semanticMock)(apiRequest('POST', {
    body: {
      target: 'content',
      changes: { 't_mood.md': true, 'mse-tool': false },
      attester: 'Different Synthetic Reviewer',
    },
  }));
  assert.equal(semanticResponse.status, 200);
  assert.deepEqual(await semanticResponse.json(), {
    ok: true,
    target: 'content',
    updated: 0,
    commit: null,
  });
  assert.equal(semanticMock.putBodies.length, 0);
  // A no-op attest now costs the digest inputs, and cannot not: whether an already-reviewed
  // row is a no-op is a question about its hash, which the ledger alone cannot answer.
  assert.deepEqual(
    semanticMock.calls
      .filter(call => call.method === 'GET')
      .map(call => call.path || call.git),
    [
      'ref/heads/main',
      REVIEWED_PATH,
      SHIPPED_PAGES_PATH,
      TOPIC_META_PATH,
      `trees/${BRANCH_HEAD_SHA}`,
    ],
  );
});

test('reopen preserves legacy pending storage and returns canonical unreviewed state', async () => {
  const mock = createGithubMock();
  const handler = handlerWith(mock);
  const response = await handler(apiRequest('POST', {
    body: {
      target: 'content',
      changes: { 't_mood.md': false, 'mse-tool': true },
      reasons: { 't_mood.md': 'Routine periodic re-review.' },
      attester: 'Synthetic Reviewer',
    },
  }));
  const payload = await response.json();

  assert.equal(response.status, 200);
  const today = new Date().toISOString().slice(0, 10);
  assert.deepEqual(payload, {
    ok: true,
    target: 'content',
    updated: 2,
    commit: 'https://github.example/commit/1',
    rows: {
      't_mood.md': {
        status: 'unreviewed', at: today, by: 'Pending faculty review',
        risk: { kind: 'clinical', level: 'high' }, reason: 'Routine periodic re-review.',
      },
      'mse-tool': {
        status: 'reviewed', at: today, by: 'Synthetic Reviewer',
        risk: { kind: 'general', level: 'low' }, reason: '',
      },
    },
  });
  assert.equal(mock.putBodies.length, 1);
  assert.equal(mock.putBodies[0].path, REVIEWED_PATH);
  const saved = JSON.parse(Buffer.from(mock.putBodies[0].body.content, 'base64').toString('utf8'));
  assert.equal(saved['t_mood.md'].status, 'pending');
  assert.equal(saved['t_mood.md'].reason, 'Routine periodic re-review.');
  assert.deepEqual(saved['t_mood.md'].risk, { kind: 'clinical', level: 'high' });
  assert.equal(saved['mse-tool'].status, 'reviewed');
  assert.equal(saved['mse-tool'].by, 'Synthetic Reviewer');
  assert.deepEqual(saved['mse-tool'].risk, { kind: 'general', level: 'low' });
  assert.equal(Object.hasOwn(saved['mse-tool'], 'reason'), false);
  assert.equal(mock.files[REVIEWED_PATH].json['t_mood.md'].status, 'pending');

  const refreshed = await handler(apiRequest('GET'));
  const refreshedPayload = await refreshed.json();
  assert.equal(refreshed.status, 200);
  assert.equal(
    refreshedPayload.items.find(item => item.slug === 't_mood.md')?.status,
    'unreviewed',
  );
  assert.equal(mock.files[REVIEWED_PATH].json['t_mood.md'].status, 'pending');
});

test('rows in the attest response carry only the projected fields, never the hash or note', async () => {
  const mock = createGithubMock();   // defaultFiles(): mse-tool is pending, t_mood.md already reviewed (a no-op)
  const handler = handlerWith(mock);
  const response = await handler(apiRequest('POST', {
    body: { target: 'content', changes: { 'mse-tool': true }, reasons: {} },
  }));
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.updated, 1);
  assert.deepEqual(Object.keys(payload.rows), ['mse-tool']);
  assert.deepEqual(Object.keys(payload.rows['mse-tool']).sort(), ['at', 'by', 'reason', 'risk', 'status']);
  assert.equal(payload.rows['mse-tool'].status, 'reviewed');
  assert.equal(JSON.stringify(payload).includes('contentHash'), false);
  assert.equal(JSON.stringify(payload).includes('claimsHash'), false);
});

test('a no-op attest response carries no rows field', async () => {
  // The FILTERED semantic no-op, not the earlier unconditional empty-changes guard (that one
  // is already pinned by "qbank and content no-op requests perform no commit" above, via
  // `changes: {}`). t_mood.md here is already `reviewed` AND bound — boundFiles() sets its
  // contentHash to match today's sources — so re-attesting it must fall out of the
  // effectiveChanges filter (attest.mjs ~1871-1882, the `current.contentHash !== digestOf(slug)`
  // branch) as a no-op, the same case the semanticMock assertions above exercise.
  const mock = createGithubMock({ files: boundFiles() });
  const handler = handlerWith(mock);
  const response = await handler(apiRequest('POST', {
    body: { target: 'content', changes: { 't_mood.md': true }, reasons: {} },
  }));
  const payload = await response.json();
  assert.equal(payload.updated, 0);
  assert.equal('rows' in payload, false);
});

test('GET returns risk and pending reason but never internal note or hash fields', async () => {
  const mock = createGithubMock({ files: governedFiles() });
  const response = await handlerWith(mock)(apiRequest('GET'));
  const payload = await response.json();

  assert.equal(response.status, 200);
  const page = payload.items.find(item => item.slug === 't_mood.md');
  const tool = payload.items.find(item => item.slug === 'mse-tool');
  assert.deepEqual(page.risk, { kind: 'clinical', level: 'high' });
  assert.equal(page.reason, '', 'a reviewed record carries no pending reason');
  assert.deepEqual(tool.risk, { kind: 'general', level: 'low' });
  assert.equal(tool.reason, 'Synthetic review is pending');
  for (const item of [page, tool]) {
    assert.equal(Object.hasOwn(item, 'note'), false);
    assert.equal(Object.hasOwn(item, 'contentHash'), false);
    assert.equal(Object.hasOwn(item, 'claimsHash'), false);
    assert.equal(Object.hasOwn(item, 'evidenceHash'), false);
    assert.equal(Object.hasOwn(item, 'evidenceThrough'), false);
    assert.equal(JSON.stringify(item).includes('Internal reviewer note'), false);
  }
});

test('GET treats a malformed risk value as absent rather than failing the whole response', async () => {
  const files = defaultFiles();
  files[REVIEWED_PATH].json['mse-tool'].risk = { kind: 'not-a-real-kind', level: 'high' };
  const mock = createGithubMock({ files });

  const response = await handlerWith(mock)(apiRequest('GET'));
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.items.find(item => item.slug === 'mse-tool')?.risk, null);
});

/* The preserve contract, narrowed by the content-hash change: attesting still spreads the
   current record forward, but `contentHash` is the one field the act of attesting OWNS. It
   is rewritten to the digest of the text being attested, because a preserved hash would
   record a review of whatever the page said when it was last bound — which is the defect
   the hash exists to end. Everything else still round-trips untouched. */
test('attesting a pending item preserves risk, note, and hash fields exactly and removes its reason', async () => {
  const files = governedFiles();
  const mock = createGithubMock({ files });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 'mse-tool': true } },
  }));

  assert.equal(response.status, 200);
  assert.equal(mock.putBodies.length, 1);
  const saved = JSON.parse(Buffer.from(mock.putBodies[0].body.content, 'base64').toString('utf8'));
  const record = saved['mse-tool'];
  assert.equal(record.status, 'reviewed');
  assert.equal(record.by, 'Synthetic Reviewer');
  assert.match(record.at, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(record.risk, { kind: 'general', level: 'low' });
  assert.equal(record.note, 'Internal reviewer note for the pending tool.');
  assert.equal(record.contentHash, expectedDigest(files, mock.sources, 'mse-tool'));
  assert.notEqual(record.contentHash, 'd'.repeat(40), 'attesting rebinds the hash');
  assert.equal(record.claimsHash, 'e'.repeat(64));
  assert.equal(record.evidenceHash, 'f'.repeat(64));
  assert.equal(record.evidenceThrough, '2026-06-02');
  assert.equal(Object.hasOwn(record, 'reason'), false, 'attesting removes the pending reason');
  // Fingerprint v2: a tool page ships from HTML, whose clinical value IS its v1 value, so its
  // clinical hash needs no page read and is always recorded.
  assert.equal(record.clinicalHash, expectedClinicalDigest(files, mock.sources, 'mse-tool'));
  // {...current, status:'reviewed', at, by, contentHash, clinicalHash} exactly — nothing
  // invented, nothing lost.
  assert.deepEqual(
    Object.keys(record).sort(),
    ['at', 'by', 'claimsHash', 'clinicalHash', 'contentHash', 'evidenceHash', 'evidenceThrough', 'note',
      'risk', 'status'],
  );
});

test('content attestation reads and writes against the same parent and rejects a source change during a branch race', async () => {
  const sources = defaultSources();
  const mock = createGithubMock({ sources, onRefUpdate({ advanceBranch }) {
    sources['04_Assessment/mse.html'] = Buffer.from('<p>Updated fixture text.</p>');
    advanceBranch();
  } });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 'mse-tool': true } },
  }));

  await expectError(response, { status: 409, code: 'content.review_changed' });
  assert.deepEqual(mock.commitBodies.map(({ parents }) => parents), [[BRANCH_HEAD_SHA]]);
  for (const path of [REVIEWED_PATH, SHIPPED_PAGES_PATH, TOPIC_META_PATH]) {
    assert.deepEqual(mock.calls.filter(call => call.path === path).map(call => new URL(call.url).searchParams.get('ref')),
      [BRANCH_HEAD_SHA, MANIFEST_RACE_HEAD_SHA]);
  }
  assert.deepEqual(mock.effectiveWrites, []);
  assert.deepEqual(mock.putBodies, []);
});

test('content attestation can retry an unrelated branch change without replacing a newer ledger row', async () => {
  const mock = createGithubMock({ onRefUpdate({ attempt, advanceBranch }) {
    if (attempt !== 1) return;
    advanceBranch(files => {
      files[REVIEWED_PATH].json['t_mood.md'].note = 'Concurrent fixture note.';
      files[REVIEWED_PATH].sha = UNRELATED_REVIEWED_SHA;
    });
  } });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 'mse-tool': true } },
  }));

  assert.equal(response.status, 200);
  assert.deepEqual(mock.commitBodies.map(({ parents }) => parents), [[BRANCH_HEAD_SHA], [MANIFEST_RACE_HEAD_SHA]]);
  assert.equal(mock.effectiveWrites.length, 1);
  assert.equal(mock.files[REVIEWED_PATH].json['mse-tool'].status, 'reviewed');
  assert.equal(mock.files[REVIEWED_PATH].json['t_mood.md'].note, 'Concurrent fixture note.');
});

test('reopening a reviewed item preserves risk, note, and hash fields, sets the pending reviewer, and stores the supplied reason', async () => {
  const mock = createGithubMock({ files: governedFiles() });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      target: 'content',
      changes: { 't_mood.md': false },
      reasons: { 't_mood.md': 'New evidence changes the recommendation.' },
    },
  }));

  assert.equal(response.status, 200);
  assert.equal(mock.putBodies.length, 1);
  const saved = JSON.parse(Buffer.from(mock.putBodies[0].body.content, 'base64').toString('utf8'));
  const record = saved['t_mood.md'];
  assert.equal(record.status, 'pending');
  assert.equal(record.by, 'Pending faculty review');
  assert.match(record.at, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(record.risk, { kind: 'clinical', level: 'high' });
  assert.equal(record.note, 'Internal reviewer note — never exposed to the browser.');
  assert.equal(record.contentHash, expectedDigest(governedFiles(), defaultSources(), 't_mood.md'));
  assert.equal(record.claimsHash, 'b'.repeat(64));
  assert.equal(record.evidenceHash, 'c'.repeat(64));
  assert.equal(record.evidenceThrough, '2026-06-01');
  assert.equal(record.reason, 'New evidence changes the recommendation.');
  assert.deepEqual(
    Object.keys(record).sort(),
    ['at', 'by', 'claimsHash', 'contentHash', 'evidenceHash', 'evidenceThrough', 'note', 'reason', 'risk', 'status'],
  );
});

test('reopening without a reason returns content.reason_required and writes nothing', async () => {
  const mock = createGithubMock({ files: governedFiles() });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 't_mood.md': false } },
  }));
  await expectError(response, { status: 400, code: 'content.reason_required' });
  assert.equal(mock.putBodies.length, 0);
});

test('reopening with a blank or whitespace-only reason returns content.reason_required and writes nothing', async () => {
  for (const reason of ['', '   ', '\n\t']) {
    const mock = createGithubMock({ files: governedFiles() });
    const response = await handlerWith(mock)(apiRequest('POST', {
      body: {
        target: 'content',
        changes: { 't_mood.md': false },
        reasons: { 't_mood.md': reason },
      },
    }));
    await expectError(response, { status: 400, code: 'content.reason_required' });
    assert.equal(mock.putBodies.length, 0, JSON.stringify(reason));
  }
});

test('a malformed or oversized reopen reason returns content.invalid_reason and writes nothing', async () => {
  const cases = [
    ['a number', 42],
    ['an array', ['not a string']],
    ['an object', { text: 'not a string' }],
    ['241 characters', 'x'.repeat(241)],
  ];
  for (const [label, reason] of cases) {
    const mock = createGithubMock({ files: governedFiles() });
    const response = await handlerWith(mock)(apiRequest('POST', {
      body: {
        target: 'content',
        changes: { 't_mood.md': false },
        reasons: { 't_mood.md': reason },
      },
    }));
    await expectError(response, { status: 400, code: 'content.invalid_reason' });
    assert.equal(mock.putBodies.length, 0, label);
  }
});

test('a reopen reason at exactly the 240-character limit is accepted and stored verbatim', async () => {
  const reason = `${'x'.repeat(239)}!`;
  const mock = createGithubMock({ files: governedFiles() });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      target: 'content',
      changes: { 't_mood.md': false },
      reasons: { 't_mood.md': reason },
    },
  }));
  assert.equal(response.status, 200);
  const writes = mock.calls.filter(call => call.method === 'PUT' && call.path === REVIEWED_PATH);
  assert.equal(writes.length, 1, 'a reopen makes exactly one Contents API PUT');
  assert.equal(mock.commitBodies.length, 0);
  const { author, committer, content } = mock.putBodies[0].body;
  const consoleIdentity = { name: 'Faculty Attestation Console', email: 'faculty@clerkship.local' };
  assert.deepEqual(author, consoleIdentity);
  assert.deepEqual(committer, consoleIdentity);
  const saved = JSON.parse(Buffer.from(content, 'base64').toString('utf8'));
  assert.equal(saved['t_mood.md'].reason, reason);
  assert.equal(reason.length, 240);
});

test('a reopen reason is trimmed before the 1-240 character reason is validated and stored', async () => {
  const mock = createGithubMock({ files: governedFiles() });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      target: 'content',
      changes: { 't_mood.md': false },
      reasons: { 't_mood.md': '  Needs another look.  ' },
    },
  }));
  assert.equal(response.status, 200);
  const saved = JSON.parse(Buffer.from(mock.putBodies[0].body.content, 'base64').toString('utf8'));
  assert.equal(saved['t_mood.md'].reason, 'Needs another look.');
});

test('a conflict retry re-reads the ledger and retains the exact requested reason and preserved fields', async () => {
  let putAttempts = 0;
  const mock = createGithubMock({
    files: governedFiles(),
    beforeRequest: call => {
      if (call.method !== 'PUT' || call.path !== REVIEWED_PATH) return undefined;
      putAttempts += 1;
      return putAttempts === 1
        ? jsonResponse(409, { message: 'Synthetic conflict for retry test.' })
        : undefined;
    },
  });

  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      target: 'content',
      changes: { 't_mood.md': false },
      reasons: { 't_mood.md': 'Retry must keep this exact reason.' },
    },
  }));

  assert.equal(response.status, 200);
  assert.equal(putAttempts, 2, 'the write must have been retried exactly once');
  assert.equal(
    mock.calls.filter(call => call.method === 'GET' && call.path === REVIEWED_PATH).length,
    2,
    'the retry must re-read the ledger rather than reuse the stale copy',
  );
  assert.equal(mock.putBodies.length, 1, 'only the successful attempt reaches the default handler');
  const saved = JSON.parse(Buffer.from(mock.putBodies[0].body.content, 'base64').toString('utf8'));
  const record = saved['t_mood.md'];
  assert.equal(record.status, 'pending');
  assert.equal(record.reason, 'Retry must keep this exact reason.');
  assert.deepEqual(record.risk, { kind: 'clinical', level: 'high' });
  assert.equal(record.note, 'Internal reviewer note — never exposed to the browser.');
  assert.equal(record.contentHash, expectedDigest(governedFiles(), defaultSources(), 't_mood.md'));
});

test('content mutation rejects a slug whose current ledger record lacks valid risk, without inventing one', async () => {
  const files = defaultFiles();
  delete files[REVIEWED_PATH].json['t_mood.md'].risk;
  const mock = createGithubMock({ files });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      target: 'content',
      changes: { 't_mood.md': false },
      reasons: { 't_mood.md': 'Needs another look.' },
    },
  }));
  await expectError(response, { status: 400, code: 'content.missing_risk' });
  assert.equal(mock.putBodies.length, 0);
});

for (const [label, badRisk] of [
  ['an unknown kind', { kind: 'not-a-real-kind', level: 'high' }],
  ['an unknown level', { kind: 'clinical', level: 'severe' }],
  ['a missing level', { kind: 'clinical' }],
  ['a non-object risk', 'clinical'],
  ['a null risk', null],
]) {
  test(`content mutation rejects a slug with ${label} in its current risk`, async () => {
    const files = defaultFiles();
    files[REVIEWED_PATH].json['mse-tool'].risk = badRisk;
    const mock = createGithubMock({ files });
    const response = await handlerWith(mock)(apiRequest('POST', {
      body: { target: 'content', changes: { 'mse-tool': true } },
    }));
    await expectError(response, { status: 400, code: 'content.missing_risk' });
    assert.equal(mock.putBodies.length, 0);
  });
}

test('content mutation rejects a slug entirely absent from the ledger rather than inventing a default risk', async () => {
  const files = defaultFiles();
  files[MANIFEST_PATH].json.md.push(['01_Core/brand-new.md', 'brand-new.md', 'Brand New Page']);
  const mock = createGithubMock({ files });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 'brand-new.md': true } },
  }));
  await expectError(response, { status: 502, code: 'repository_file_invalid' });
  assert.equal(mock.putBodies.length, 0);
});

test('a slug with a __proto__-shaped key is stored as an own property, never as a prototype mutation', async () => {
  const files = defaultFiles();
  // Object.defineProperty (not `json.__proto__ = ...`) so this line creates a genuine
  // own data property literally named "__proto__" instead of tripping the accessor
  // Object.prototype already defines under that name.
  Object.defineProperty(files[REVIEWED_PATH].json, '__proto__', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: { status: 'pending', at: '2026-07-03', by: 'Pending faculty review', risk: { kind: 'general', level: 'low' }, reason: 'Synthetic' },
  });
  files[MANIFEST_PATH].json.md.push(['01_Core/__proto__', '__proto__', 'Synthetic proto-named page']);
  // Shipped as well as listed: attesting binds the row to page text, so a slug no site
  // ships cannot be attested at all — which is a different refusal than this test is about.
  files[SHIPPED_PAGES_PATH].json.pages.push({
    slug: '__proto__',
    kind: 'page',
    sites: ['ms3'],
    title: 'Synthetic proto-named page',
    source: '01_Core/__proto__',
    producer: 'site_manifest',
  });
  const sources = defaultSources();
  sources['01_Core/__proto__'] = Buffer.from('# Proto\n', 'utf8');
  const mock = createGithubMock({ files, sources });
  const response = await handlerWith(mock)(apiRequest('POST', {
    // Computed key, not a `{ __proto__: true }` literal: the literal form is
    // special-cased by the language to set an object's [[Prototype]] instead of
    // creating an own property, which would silently make `changes` empty.
    body: { target: 'content', changes: { ['__proto__']: true } },
  }));

  assert.equal(response.status, 200);
  const saved = JSON.parse(Buffer.from(mock.putBodies[0].body.content, 'base64').toString('utf8'));
  assert.equal(Object.hasOwn(saved, '__proto__'), true);
  assert.equal(saved.__proto__.status, 'reviewed');
  assert.equal(Object.getPrototypeOf(saved), Object.prototype);
});

test('malformed JSON and missing server configuration fail with stable non-secret responses', async () => {
  const mock = createGithubMock();
  const malformed = await handlerWith(mock)(apiRequest('POST', { body: '{ nope' }));
  await expectError(malformed, { status: 400, code: 'invalid_json' });
  assert.equal(mock.calls.length, 0);

  const unconfigured = createHandler({
    fetchImpl: mock.fetchImpl,
    env: { FACULTY_ATTEST_PASSWORD: FACULTY_KEY },
  });
  const response = await unconfigured(apiRequest('GET'));
  const payload = await expectError(response, { status: 500, code: 'server_configuration' });
  assert.equal(JSON.stringify(payload).includes('GITHUB_TOKEN'), false);
  assert.equal(mock.calls.length, 0);
});

test('returns generic unauthorized before exposing a missing GitHub configuration or reading POST data', async () => {
  const mock = createGithubMock();
  const handler = createHandler({
    fetchImpl: mock.fetchImpl,
    env: { FACULTY_ATTEST_PASSWORD: FACULTY_KEY },
  });
  const request = apiRequest('POST', {
    key: 'wrong-key',
    body: { target: 'content', changes: { 't_mood.md': true } },
  });

  const response = await handler(request);

  await expectError(response, { status: 401, code: 'unauthorized' });
  assert.equal(request.bodyUsed, false);
  assert.equal(mock.calls.length, 0);
});

test('attribution is server-derived: GET exposes it, body.attester is ignored, default applies', async () => {
  // (a) GET state carries the server-configured attribution label for display.
  const stateMock = createGithubMock();
  const stateResponse = await handlerWith(stateMock)(apiRequest('GET'));
  assert.equal(stateResponse.status, 200);
  const statePayload = await stateResponse.json();
  assert.equal(statePayload.attester, 'Synthetic Reviewer');

  // (b) A client-supplied attester never overrides the server label.
  const spoofMock = createGithubMock();
  const spoofResponse = await handlerWith(spoofMock)(apiRequest('POST', {
    body: {
      target: 'content',
      changes: { 'mse-tool': true },
      attester: 'Spoofed Reviewer',
    },
  }));
  assert.equal(spoofResponse.status, 200);
  assert.equal(spoofMock.putBodies.length, 1);
  const spoofSaved = JSON.parse(
    Buffer.from(spoofMock.putBodies[0].body.content, 'base64').toString('utf8'),
  );
  assert.equal(spoofSaved['mse-tool'].by, 'Synthetic Reviewer');
  assert.match(spoofMock.putBodies[0].body.message, /by Synthetic Reviewer/);
  assert.doesNotMatch(spoofMock.putBodies[0].body.message, /Spoofed Reviewer/);

  // (c) With no ATTESTER_NAME configured, the label falls back to the default.
  const defaultMock = createGithubMock();
  const defaultResponse = await handlerWith(defaultMock, { ATTESTER_NAME: '' })(
    apiRequest('POST', {
      body: { target: 'content', changes: { 'mse-tool': true } },
    }),
  );
  assert.equal(defaultResponse.status, 200);
  const defaultSaved = JSON.parse(
    Buffer.from(defaultMock.putBodies[0].body.content, 'base64').toString('utf8'),
  );
  assert.equal(defaultSaved['mse-tool'].by, 'Joshua Moss, MD');
});

test('both repository writes re-emit 2-space JSON so a one-field change is a one-field diff', async () => {
  // reviewed.json was written with an indent of 1 until 2026-08-20 while the file on
  // disk is 2-space indented, so every content attestation rewrote all ~1,170 lines.
  // That is what made each attestation commit unreviewable and conflict-prone. These
  // assertions are on the raw serialized bytes, not the parsed object, because parsing
  // is exactly what hid the defect from every other test in this file.
  const contentMock = createGithubMock();
  const contentResponse = await handlerWith(contentMock)(apiRequest('POST', {
    body: { target: 'content', changes: { 'mse-tool': true } },
  }));
  assert.equal(contentResponse.status, 200);
  const contentText = Buffer.from(contentMock.putBodies[0].body.content, 'base64')
    .toString('utf8');
  assert.equal(contentText, `${JSON.stringify(JSON.parse(contentText), null, 2)}\n`);

  // Teeth: the round-trip above re-serializes whatever it just parsed, so it passes for
  // ANY indent the writer happens to use. Pin the real leading whitespace at two depths
  // to fix the unit at 2 — a slug key is depth 1, its "status" is depth 2.
  const indentOf = predicate => {
    const line = contentText.split('\n').find(predicate);
    assert.ok(line, 'expected line not found in serialized ledger');
    return line.match(/^ */)[0].length;
  };
  assert.equal(indentOf(line => line.startsWith(' ') && line.includes('"mse-tool":')), 2);
  assert.equal(indentOf(line => line.includes('"status":')), 4);

  // The qbank path already used 2 and must stay there — both now read one constant.
  const item = validItem({ status: 'attested' });
  const edited = clone(item);
  edited.stem = 'A revised fictional patient has persistent sadness. What diagnosis best fits?';
  const bankMock = createGithubMock({ files: defaultFiles(makeBank([item])) });
  const bankResponse = await handlerWith(bankMock)(apiRequest('POST', {
    body: {
      action: 'qbank.save-draft',
      manifestRevision: MANIFEST_SHA,
      id: item.id,
      baseRevision: itemRevision(item),
      item: edited,
    },
  }));
  assert.equal(bankResponse.status, 200);
  const blobCall = bankMock.calls.find(call => call.method === 'POST' && call.git === 'blobs');
  const bankText = Buffer.from(JSON.parse(blobCall.body).content, 'base64').toString('utf8');
  assert.equal(bankText, `${JSON.stringify(JSON.parse(bankText), null, 2)}\n`);
});

/* Content hashes: writing one on attest, and reading staleness back from one tree call.

   The defect this closes: from July to September 2026 a ledger row said `reviewed`, by a
   named clinician, on a date — and said nothing about WHAT was reviewed, so two agent PRs
   could add 85 citations to attested pages and every badge stayed green. A row now carries
   the git blob sha of a manifest of its sources' blob shas plus its topic_meta record, so
   the console can tell a reviewed page from a page that was reviewed and then edited, and
   can do it from ONE recursive-tree read with no page fetches. */

const DRIFTED_MOOD_SOURCE = Buffer.from(
  '# Mood Disorders\n\nEdited after the faculty review.\n',
  'utf8',
);

function boundFiles(slug = 't_mood.md', sources = defaultSources()) {
  const files = defaultFiles();
  files[REVIEWED_PATH].json[slug].contentHash = expectedDigest(files, sources, slug);
  return files;
}

test('attesting binds the row to the page text it was reviewed against', async () => {
  const files = defaultFiles();
  const mock = createGithubMock({ files });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 'mse-tool': true } },
  }));

  assert.equal(response.status, 200);
  const saved = JSON.parse(Buffer.from(mock.putBodies[0].body.content, 'base64').toString('utf8'));
  const stored = saved['mse-tool'].contentHash;
  assert.match(stored, /^[a-f0-9]{40}$/);
  assert.equal(stored, expectedDigest(files, mock.sources, 'mse-tool'));

  // The whole read path is one tree call; no source file is ever fetched.
  const treeReads = mock.calls
    .filter(call => call.method === 'GET' && call.git.startsWith('trees/'));
  assert.equal(treeReads.length, 1);
  assert.equal(treeReads[0].url.includes('recursive=1'), true);
  assert.equal(
    mock.calls.some(call => call.path === '04_Assessment/mse.html'),
    false,
    'the digest is computed from blob shas, never from fetched page content',
  );
});

test('a two-source slug hashes both of its sources', async () => {
  const files = defaultFiles();
  files[SHIPPED_PAGES_PATH].json.pages.push({
    slug: 'welcome.md',
    kind: 'page',
    sites: ['ms3', 'res'],
    title: 'Welcome',
    source: '13_Faculty_Resources/Outreach/one-pager.md',
    extraSources: ['14_Tracks/Resident/resident_welcome.md'],
    producer: 'site_extras',
  });
  files[REVIEWED_PATH].json['welcome.md'] = {
    status: 'pending',
    at: '2026-07-03',
    by: 'Pending faculty review',
    risk: { kind: 'general', level: 'low' },
    reason: 'Synthetic review is pending',
  };
  const sources = {
    ...defaultSources(),
    '13_Faculty_Resources/Outreach/one-pager.md': Buffer.from('MS3 welcome.\n', 'utf8'),
    '14_Tracks/Resident/resident_welcome.md': Buffer.from('Resident welcome.\n', 'utf8'),
  };
  const mock = createGithubMock({ files, sources });
  // The resident half is an extraSource, so the slug is bank-bearing (2026-10-05): a single-slug
  // signature carries the revision of the Review bank contents it was opened at — a sha1 over
  // `path <blob sha>` per bank file, re-derived here rather than taken from the console.
  const bankPath = '14_Tracks/Resident/resident_welcome.md';
  const bankRevision = createHash('sha1')
    .update(`${bankPath} ${blobShaOf(sources[bankPath])}\n`, 'utf8').digest('hex');
  const refused = await handlerWith(createGithubMock({ files: clone(files), sources }))(apiRequest('POST', {
    body: { target: 'content', changes: { 'welcome.md': true } },
  }));
  assert.equal(refused.status, 400, 'no bank receipt, no signature');
  assert.equal((await refused.json()).error.code, 'content.bank_review_required');
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 'welcome.md': true }, bankReviews: { 'welcome.md': bankRevision } },
  }));

  assert.equal(response.status, 200);
  const saved = JSON.parse(Buffer.from(mock.putBodies[0].body.content, 'base64').toString('utf8'));
  assert.equal(saved['welcome.md'].contentHash, expectedDigest(files, sources, 'welcome.md'));

  // Teeth: editing EITHER half must move the hash. A digest that covered only `source`
  // would leave the resident half of a two-source page unattested and look identical.
  const other = { ...sources };
  other['14_Tracks/Resident/resident_welcome.md'] = Buffer
    .from('Resident welcome, revised.\n', 'utf8');
  assert.notEqual(expectedDigest(files, other, 'welcome.md'), saved['welcome.md'].contentHash);
});

test('a Case-of-the-Week summary edit reopens only the audience that renders it', async () => {
  const files = defaultFiles();
  const ms3 = 'cotw_20260105_demo_ms3.md';
  const res = 'cotw_20260105_demo_res.md';
  const initialRegistry = {
    weeks: [{
      date: '2026-01-05', topic: 'demo', label: 'Demo', ms3_src: 'demo-ms3.md', res_src: 'demo-res.md',
      tldr_ms3: 'MS3 summary.', tldr_res: 'Resident summary.',
    }],
  };
  const initialBytes = Buffer.from(`${JSON.stringify(initialRegistry, null, 2)}\n`, 'utf8');
  files[COTW_REGISTRY_PATH] = {
    json: initialRegistry,
    rawBody: initialBytes.toString('utf8'),
    sha: blobShaOf(initialBytes),
  };
  files[SHIPPED_PAGES_PATH].json.pages.push(
    { slug: ms3, kind: 'page', sites: ['ms3'], title: 'Demo — MS3', source: 'case-ms3.md', producer: 'cotw_registry', cotwRegistryHash: expectedCotwRegistryValue(initialRegistry.weeks[0], ms3) },
    { slug: res, kind: 'page', sites: ['res'], title: 'Demo — Resident', source: 'case-res.md', producer: 'cotw_registry', cotwRegistryHash: expectedCotwRegistryValue(initialRegistry.weeks[0], res) },
  );
  const signedAgainst = {
    ...defaultSources(),
    'case-ms3.md': Buffer.from('Synthetic MS3 case.\n', 'utf8'),
    'case-res.md': Buffer.from('Synthetic resident case.\n', 'utf8'),
    [COTW_REGISTRY_PATH]: initialBytes,
  };
  files[REVIEWED_PATH].json[ms3] = {
    ...files[REVIEWED_PATH].json['t_mood.md'], contentHash: expectedDigest(files, signedAgainst, ms3),
  };
  files[REVIEWED_PATH].json[res] = {
    ...files[REVIEWED_PATH].json['t_mood.md'], contentHash: expectedDigest(files, signedAgainst, res),
  };

  const revisedRegistry = structuredClone(initialRegistry);
  revisedRegistry.weeks[0].tldr_ms3 = 'MS3 summary, revised.';
  const revisedBytes = Buffer.from(`${JSON.stringify(revisedRegistry, null, 2)}\n`, 'utf8');
  files[COTW_REGISTRY_PATH] = {
    json: revisedRegistry,
    rawBody: revisedBytes.toString('utf8'),
    sha: blobShaOf(revisedBytes),
  };
  for (const page of files[SHIPPED_PAGES_PATH].json.pages) {
    if (page.slug === ms3 || page.slug === res) {
      page.cotwRegistryHash = expectedCotwRegistryValue(revisedRegistry.weeks[0], page.slug);
    }
  }
  const mock = createGithubMock({
    files,
    sources: { ...signedAgainst, [COTW_REGISTRY_PATH]: revisedBytes },
  });

  const payload = await (await handlerWith(mock)(apiRequest('GET'))).json();
  const bySlug = Object.fromEntries(payload.items.map(item => [item.slug, item]));
  assert.equal(payload.freshness, 'verified');
  assert.equal(bySlug[ms3].status, 'unreviewed');
  assert.equal(bySlug[ms3].stale, true);
  assert.equal(bySlug[res].status, 'reviewed');
  assert.equal(Object.hasOwn(bySlug[res], 'stale'), false);
  assert.equal(mock.calls.some(call => call.path === COTW_REGISTRY_PATH), false,
    'the console reads the derived shipped projection, never a shipping producer');
});

test('reopening preserves the stored hash rather than rebinding it', async () => {
  const files = boundFiles();
  const sources = { ...defaultSources(), '01_Core/t_mood.md': DRIFTED_MOOD_SOURCE };
  const mock = createGithubMock({ files, sources });
  const before = files[REVIEWED_PATH].json['t_mood.md'].contentHash;
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: {
      target: 'content',
      changes: { 't_mood.md': false },
      reasons: { 't_mood.md': 'Needs another look.' },
    },
  }));

  assert.equal(response.status, 200);
  const saved = JSON.parse(Buffer.from(mock.putBodies[0].body.content, 'base64').toString('utf8'));
  // Reopening records that a review is owed; it is not a statement about page text, so the
  // evidence of what the last review covered stays exactly as it was.
  assert.equal(saved['t_mood.md'].contentHash, before);
});

test('attesting a slug with no source in the tree is refused rather than bound to nothing', async () => {
  const files = defaultFiles();
  const sources = defaultSources();
  delete sources['04_Assessment/mse.html'];
  const mock = createGithubMock({ files, sources });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 'mse-tool': true } },
  }));

  await expectError(response, { status: 400, code: 'content.no_source' });
  assert.equal(mock.putBodies.length, 0, 'no row is written when its digest cannot be computed');
});

test('GET reports a reviewed item whose source changed as needing review again', async () => {
  const files = boundFiles();
  const mock = createGithubMock({
    files,
    sources: { ...defaultSources(), '01_Core/t_mood.md': DRIFTED_MOOD_SOURCE },
  });
  const response = await handlerWith(mock)(apiRequest('GET'));
  const payload = await response.json();

  assert.equal(response.status, 200);
  assert.equal(payload.freshness, 'verified');
  const item = payload.items.find(entry => entry.slug === 't_mood.md');
  assert.equal(item.status, 'unreviewed');
  assert.equal(item.stale, true);
  assert.equal(
    item.reason,
    'Content changed since faculty review on 2026-07-01; awaiting re-attestation.',
  );
  // The ledger is not rewritten by a read: drift is a projection, and only the console's
  // own write path changes what reviewed.json says.
  assert.equal(mock.putBodies.length, 0);
  assert.equal(files[REVIEWED_PATH].json['t_mood.md'].status, 'reviewed');
});

test('GET reports a reviewed item whose topic_meta record changed as needing review again', async () => {
  const files = boundFiles();
  files[TOPIC_META_PATH].json['t_mood.md'].shelfBlueprint = ['mood-disorders', 'psychosis'];
  const mock = createGithubMock({ files });
  const response = await handlerWith(mock)(apiRequest('GET'));
  const payload = await response.json();

  const item = payload.items.find(entry => entry.slug === 't_mood.md');
  assert.equal(item.status, 'unreviewed');
  assert.equal(item.stale, true);
});

test('a facultyReview edit alone never drifts an attestation', async () => {
  const files = boundFiles();
  files[TOPIC_META_PATH].json['t_mood.md'].facultyReview = {
    status: 'pending',
    reviewer: 'Someone Else',
    lastReviewed: '2026-09-18',
  };
  const mock = createGithubMock({ files });
  const payload = await (await handlerWith(mock)(apiRequest('GET'))).json();

  const item = payload.items.find(entry => entry.slug === 't_mood.md');
  assert.equal(item.status, 'reviewed');
  assert.equal(Object.hasOwn(item, 'stale'), false,
    'governance state is not content: attesting must not invalidate its own hash');
});

test('GET reports a matching reviewed item as reviewed, and sends no hash to the browser', async () => {
  const files = boundFiles();
  const mock = createGithubMock({ files });
  const response = await handlerWith(mock)(apiRequest('GET'));
  const payload = await response.json();
  const body = JSON.stringify(payload);

  assert.equal(payload.freshness, 'verified');
  const item = payload.items.find(entry => entry.slug === 't_mood.md');
  assert.equal(item.status, 'reviewed');
  assert.equal(Object.hasOwn(item, 'stale'), false);
  assert.equal(item.reason, '');
  assert.equal(Object.hasOwn(item, 'contentHash'), false);
  assert.equal(
    body.includes(files[REVIEWED_PATH].json['t_mood.md'].contentHash),
    false,
    'hashes are an internal ledger field and never reach the browser',
  );
});

test('a reviewed item with no hash at all says so instead of reading as clean', async () => {
  const mock = createGithubMock();
  const payload = await (await handlerWith(mock)(apiRequest('GET'))).json();

  const item = payload.items.find(entry => entry.slug === 't_mood.md');
  assert.equal(item.stale, true);
  assert.equal(
    item.reason,
    'No content hash recorded; re-attest to bind this review to the page text.',
  );
});

test('a pending item is never described as stale: it claims nothing about page text', async () => {
  const mock = createGithubMock({
    files: boundFiles(),
    sources: { ...defaultSources(), '04_Assessment/mse.html': Buffer.from('edited\n', 'utf8') },
  });
  const payload = await (await handlerWith(mock)(apiRequest('GET'))).json();

  const tool = payload.items.find(entry => entry.slug === 'mse-tool');
  assert.equal(tool.status, 'unreviewed');
  assert.equal(Object.hasOwn(tool, 'stale'), false);
  assert.equal(tool.reason, 'Synthetic review is pending');
});

for (const [label, options] of [
  ['the tree call fails', { treeFailure: true }],
  ['the tree comes back truncated', { treeTruncated: true }],
]) {
  test(`when ${label}, nothing is reported clean and the load says so`, async () => {
    const files = boundFiles();
    const mock = createGithubMock({ files, ...options });
    const response = await handlerWith(mock)(apiRequest('GET'));
    const payload = await response.json();

    assert.equal(response.status, 200, 'a freshness failure is advisory, not a dark console');
    assert.equal(payload.freshness, 'unknown');
    const clean = payload.items.filter(item => item.status === 'reviewed' && item.stale !== true);
    assert.deepEqual(clean, [], 'a check that cannot run reports nothing, never "clean"');
    const item = payload.items.find(entry => entry.slug === 't_mood.md');
    assert.equal(item.stale, true);
    assert.equal(typeof item.reason, 'string');
    assert.notEqual(item.reason, '');
  });
}

test('a missing topic_meta.json leaves freshness unknown rather than hashing without it', async () => {
  const files = boundFiles();
  delete files[TOPIC_META_PATH];
  const mock = createGithubMock({ files });
  const payload = await (await handlerWith(mock)(apiRequest('GET'))).json();

  assert.equal(payload.freshness, 'unknown');
  assert.deepEqual(
    payload.items.filter(item => item.status === 'reviewed' && item.stale !== true),
    [],
  );
});

function treeReads(mock) {
  return mock.calls.filter(call => call.method === 'GET' && call.git.startsWith('trees/'));
}

// Four reviewed, bound pages, so "once per load" and "once per item" are different numbers.
function manyBoundFiles() {
  const files = defaultFiles();
  const sources = defaultSources();
  for (const name of ['anxiety', 'psychosis', 'delirium']) {
    const source = `01_Core/t_${name}.md`;
    sources[source] = Buffer.from(`# ${name}\n\nSynthetic page source.\n`, 'utf8');
    files[SHIPPED_PAGES_PATH].json.pages.push({
      slug: `t_${name}.md`,
      kind: 'page',
      sites: ['ms3'],
      title: name,
      source,
      producer: 'site_manifest',
    });
    files[REVIEWED_PATH].json[`t_${name}.md`] = {
      status: 'reviewed',
      at: '2026-07-01',
      by: 'Synthetic Reviewer',
      risk: { kind: 'general', level: 'low' },
    };
  }
  for (const slug of ['t_mood.md', 't_anxiety.md', 't_psychosis.md', 't_delirium.md']) {
    files[REVIEWED_PATH].json[slug].contentHash = expectedDigest(files, sources, slug);
  }
  return { files, sources };
}

test('the whole queue is hashed from ONE tree read', async () => {
  // The memo is OFF here, and that is the point. With it on this assertion cannot fail:
  // readTree memoizes per commit, so an implementation that read the tree once PER ITEM
  // would still make exactly one network call. Off, the network count IS the invocation
  // count, and four reviewed items make "once per load" and "once per item" tell apart.
  const { files, sources } = manyBoundFiles();
  const mock = createGithubMock({ files, sources });
  const handler = handlerWith(mock, {}, { treeCache: null });
  const payload = await (await handler(apiRequest('GET'))).json();

  assert.equal(payload.items.filter(item => item.status === 'reviewed').length, 4);
  assert.equal(treeReads(mock).length, 1);
  // topic_meta.json is never memoized, so this is a second, independent witness that the
  // digest inputs are assembled once per load rather than once per item.
  assert.equal(mock.calls.filter(call => call.path === TOPIC_META_PATH).length, 1);
});

test('the tree memo spares a second load at the same head, and is dropped when it moves', async () => {
  const mock = createGithubMock({ files: boundFiles() });
  const handler = handlerWith(mock);
  await handler(apiRequest('GET'));
  await handler(apiRequest('GET'));
  assert.equal(treeReads(mock).length, 1, 'a commit sha names an immutable tree');

  mock.advanceBranch();
  await handler(apiRequest('GET'));
  assert.equal(treeReads(mock).length, 2, 'a new head is a new tree and must be re-read');
});

test('a branch in sync reports no lag', async () => {
  const mock = createGithubMock({ files: boundFiles() });
  const payload = await (await handlerWith(mock)(apiRequest('GET'))).json();
  assert.equal(payload.branchLag, 0);
});

/* Re-attestation, the whole point of the hash.

   The remediation loop has to close: a page is reviewed, someone edits it, the console says
   so, and the reviewer's next press REBINDS the row. It nearly did not — the no-op filter
   compared the request against the ledger's stored `status`, and a drifted row's stored
   status is still `reviewed` (a read projects, it never writes). The press would have been
   dropped as "nothing to do": `updated: 0`, no commit, and the browser reporting "This
   content review was not saved." over an item it was showing as needing review. */

test('a drifted row re-attests only after the matching learner deployment is reviewed', async () => {
  const files = boundFiles();
  const boundAt = files[REVIEWED_PATH].json['t_mood.md'].contentHash;
  const mock = createGithubMock({ files });
  let learnerRevision = BRANCH_HEAD_SHA;
  const handler = handlerWith(mock, {}, { getContentPreviewSites: async () => fixtureContentPreviewSites(learnerRevision) });

  const before = await (await handler(apiRequest('GET'))).json();
  assert.equal(before.items.find(item => item.slug === 't_mood.md').status, 'reviewed');

  // Editing a page is a new commit, so the head moves with the bytes.
  mock.sources['01_Core/t_mood.md'] = DRIFTED_MOOD_SOURCE;
  const nextRelease = 'ab'.repeat(20);
  mock.advanceBranch(undefined, nextRelease);

  const drifted = (await (await handler(apiRequest('GET'))).json())
    .items.find(item => item.slug === 't_mood.md');
  assert.equal(drifted.status, 'unreviewed');
  assert.equal(drifted.stale, true);

  const stale = await handler(apiRequest('POST', { body: { target: 'content', changes: { 't_mood.md': true } } }));
  await expectError(stale, { status: 409, code: 'content.preview_changed' });
  assert.deepEqual(mock.effectiveWrites, []);

  learnerRevision = nextRelease;

  const response = await handler(apiRequest('POST', {
    body: fixtureContentPreviewBody({ target: 'content', changes: { 't_mood.md': true } }, learnerRevision),
  }));
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.updated, 1, 'the remediation press must reach the ledger');
  assert.equal(mock.putBodies.length, 1);

  const saved = JSON.parse(Buffer.from(mock.putBodies[0].body.content, 'base64').toString('utf8'));
  const record = saved['t_mood.md'];
  assert.equal(record.status, 'reviewed');
  assert.equal(record.contentHash, expectedDigest(files, mock.sources, 't_mood.md'));
  assert.notEqual(record.contentHash, boundAt, 'the row is bound to the NEW text');
  assert.match(record.at, /^\d{4}-\d{2}-\d{2}$/);
  assert.notEqual(record.at, '2026-07-01', 'the review date is the date of this review');

  const after = (await (await handler(apiRequest('GET'))).json())
    .items.find(item => item.slug === 't_mood.md');
  assert.equal(after.status, 'reviewed');
  assert.equal(Object.hasOwn(after, 'stale'), false, 'the loop closes: clean again');
  assert.equal(after.reason, '');
});

test('an unbound reviewed row rebinds on the next attest rather than reading as settled', async () => {
  // defaultFiles()'s t_mood.md is reviewed with no contentHash at all — the state every row
  // was in before the backfill, and the one the console reports as "No content hash recorded".
  const files = defaultFiles();
  const mock = createGithubMock({ files });
  const handler = handlerWith(mock);

  const unbound = (await (await handler(apiRequest('GET'))).json())
    .items.find(item => item.slug === 't_mood.md');
  assert.equal(unbound.stale, true);

  const payload = await (await handler(apiRequest('POST', {
    body: { target: 'content', changes: { 't_mood.md': true } },
  }))).json();
  assert.equal(payload.updated, 1);
  const saved = JSON.parse(Buffer.from(mock.putBodies[0].body.content, 'base64').toString('utf8'));
  assert.equal(saved['t_mood.md'].contentHash, expectedDigest(files, mock.sources, 't_mood.md'));

  const after = (await (await handler(apiRequest('GET'))).json())
    .items.find(item => item.slug === 't_mood.md');
  assert.equal(Object.hasOwn(after, 'stale'), false);
});

test('a bound, clean, reviewed row is still a no-op and writes nothing', async () => {
  const mock = createGithubMock({ files: boundFiles() });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 't_mood.md': true } },
  }));
  assert.deepEqual(await response.json(), {
    ok: true, target: 'content', updated: 0, commit: null,
  });
  assert.equal(mock.putBodies.length, 0);
});

test('re-attesting a row whose source left the tree is refused, never reported as settled', async () => {
  const files = boundFiles();
  const sources = defaultSources();
  delete sources['01_Core/t_mood.md'];
  const mock = createGithubMock({ files, sources });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 't_mood.md': true } },
  }));

  // Not `updated: 0`: the digest cannot be computed, so the row's binding cannot be
  // confirmed either — silently answering "nothing to do" would call that settled.
  await expectError(response, { status: 400, code: 'content.no_source' });
  assert.equal(mock.putBodies.length, 0);
});

/* Re-sign by change (2026-09-25): two read-only GET views. `?view=changes` groups every
   drifted page by the correction (PR) that changed its source files on or after the day it
   was signed; `?view=diff` shows what one correction — or everything since signing — did to
   one page. The rules pinned here: they never write and never freshen a branch, they only
   ever show what git actually holds, and a hostile parameter is refused before any read. */

const CHANGE_BASE_SHA = 'c1'.repeat(20);
const CHANGE_PARENT_SHA = 'e3'.repeat(20);
const CHANGE_773_SHA = 'd2'.repeat(20);
const CHANGE_700_SHA = 'f4'.repeat(20);
const ORIGINAL_MOOD_SOURCE = defaultSources()['01_Core/t_mood.md'];
const UNANSWERED = Symbol('GitHub does not answer');

function commitRecord(sha, message, date) {
  return {
    sha,
    html_url: `https://github.com/synthetic/faculty-console/commit/${sha}`,
    commit: { message, committer: { date } },
  };
}

function contentsObject(bytes) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8');
  return { sha: blobShaOf(buffer), size: buffer.byteLength, encoding: 'base64', content: buffer.toString('base64') };
}

/* t_mood.md was signed on 2026-07-01 against ORIGINAL_MOOD_SOURCE. Two corrections touched
   its source since: #700 on the signing day itself, and #773 on 2026-09-24, which is what
   drifted it. `history` overrides what the commit list returns per source path. */
function changeHistoryMock({
  history, files = boundFiles(), attestBranch = false, pulls = {}, landings = {}, before = [
    commitRecord(CHANGE_BASE_SHA, 'older', '2026-06-30T09:00:00Z'),
  ],
} = {}) {
  const commitsFor = history || {
    '01_Core/t_mood.md': [
      commitRecord(CHANGE_773_SHA, 'fix(content): Major/Moderate peer-review findings (#773)', '2026-09-24T12:00:00Z'),
      commitRecord(CHANGE_700_SHA, 'fix(content): lithium range wording (#700)', '2026-07-01T15:00:00Z'),
    ],
  };
  const mock = createGithubMock({
    files,
    sources: { ...defaultSources(), '01_Core/t_mood.md': DRIFTED_MOOD_SOURCE },
    beforeRequest: (call) => {
      const url = new URL(call.url);
      if (call.method !== 'GET') return undefined;
      // The attestation branch sits one commit behind main, so an ordinary GET has a
      // freshness question to ask (see the control half of the never-freshen test).
      if (attestBranch && call.git === 'ref/heads/attest/pending') {
        return jsonResponse(200, { object: { type: 'commit', sha: FIRST_COMMIT_SHA } });
      }
      if (url.pathname === '/repos/synthetic/faculty-console/commits') {
        if (url.searchParams.get('until')) return jsonResponse(200, before.slice(0, Number(url.searchParams.get('per_page'))));
        const since = url.searchParams.get('since') || '';
        return jsonResponse(200, (commitsFor[url.searchParams.get('path')] || [])
          .filter(record => record.commit.committer.date >= since));
      }
      // The merged pull requests that hold a commit, or UNANSWERED when the question fails.
      const asked = url.pathname.match(/\/commits\/([a-f0-9]{40})\/pulls$/)?.[1];
      if (asked && pulls[asked] === UNANSWERED) return jsonResponse(502, { message: 'Synthetic failure.' });
      if (asked && Object.hasOwn(pulls, asked)) return jsonResponse(200, [pulls[asked]].flat());
      const landing = call.git.startsWith('commits/') && call.git.slice('commits/'.length);
      if (landing && landings[landing] === UNANSWERED) return jsonResponse(502, { message: 'Synthetic failure.' });
      if (landing && Object.hasOwn(landings, landing)) {
        return jsonResponse(200, {
          sha: landing, message: 'Merge pull request', committer: { date: '2026-09-25T12:00:00Z' },
          parents: landings[landing].map(sha => ({ sha })),
        });
      }
      if (call.git === `commits/${CHANGE_773_SHA}`) {
        return jsonResponse(200, {
          sha: CHANGE_773_SHA,
          message: 'fix(content): Major/Moderate peer-review findings (#773)',
          committer: { date: '2026-09-24T12:00:00Z' },
          parents: [{ sha: CHANGE_PARENT_SHA }],
          html_url: `https://github.com/synthetic/faculty-console/commit/${CHANGE_773_SHA}`,
        });
      }
      const ref = url.searchParams.get('ref');
      if (call.path === '01_Core/t_mood.md') {
        const old = [CHANGE_PARENT_SHA, CHANGE_BASE_SHA].includes(ref);
        return jsonResponse(200, contentsObject(old ? ORIGINAL_MOOD_SOURCE : DRIFTED_MOOD_SOURCE));
      }
      // The page's record as it stood before the signing day: one shelf entry fewer.
      if (call.path === TOPIC_META_PATH && ref === CHANGE_BASE_SHA) {
        const older = clone(files[TOPIC_META_PATH].json);
        older['t_mood.md'].shelfBlueprint = [];
        return jsonResponse(200, contentsObject(`${JSON.stringify(older, null, 2)}\n`));
      }
      return undefined;
    },
  });
  return mock;
}

function viewRequest(query, options = {}) {
  return apiRequest('GET', { url: `${API_URL}?${new URLSearchParams(query)}`, ...options });
}

function assertReadOnly(mock) {
  assert.deepEqual(
    mock.calls.filter(call => call.method !== 'GET').map(call => `${call.method} ${call.url}`),
    [],
    'a change view never writes',
  );
  assertNoQbankWrite(mock);
}

test('?view=changes groups each drifted page by the correction that changed it', async () => {
  const mock = changeHistoryMock();
  const response = await handlerWith(mock)(viewRequest({ view: 'changes' }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const payload = await response.json();

  assert.equal(payload.view, 'changes');
  assert.equal(payload.branch, 'main');
  assert.equal(payload.drifted, 1, 'only t_mood.md drifted; the pending tool is not a re-sign');
  assert.equal(payload.partial, false);
  assert.deepEqual(payload.unchecked, []);
  assert.deepEqual(payload.unexplained, []);
  assert.deepEqual(payload.groups.map(group => [group.id, group.pr, group.slugs]), [
    ['pr:773', 773, ['t_mood.md']],
    ['pr:700', 700, ['t_mood.md']],
  ]);
  assert.equal(payload.groups[0].title, 'fix(content): Major/Moderate peer-review findings');
  assert.equal(payload.groups[0].sha, CHANGE_773_SHA);
  // #700 landed on the day the page was signed, so it may already have been read: the view
  // says so rather than guessing either way. #773 came later and certainly was not.
  // The fixture's record gained a shelf entry after the signing day (see changeHistoryMock),
  // so topic_meta.json's history joins the page's: here it names no further correction.
  assert.deepEqual(payload.pages['t_mood.md'], {
    title: 'Mood Disorders',
    kind: 'page',
    at: '2026-07-01',
    recordChanged: true,
    changes: [{ id: 'pr:773', sameDay: false }, { id: 'pr:700', sameDay: true }],
  });
  assert.equal(payload.statement, 'I have reviewed these corrections and attest to every page '
    + 'they changed, as each page reads today.');

  // The history asked for is the signed page's own source and — because its record changed —
  // topic_meta.json's, both from sixty days before the signing day: a change written earlier
  // than the signature can land after it.
  const histories = mock.calls
    .filter(call => new URL(call.url).pathname.endsWith('/commits'))
    .map(call => new URL(call.url).searchParams)
    .filter(query => query.get('path'));
  assert.deepEqual(histories.map(query => query.get('path')).sort(), ['01_Core/t_mood.md', TOPIC_META_PATH]);
  for (const query of histories) {
    assert.equal(query.get('since'), '2026-05-02T00:00:00Z');
    assert.equal(query.get('sha'), 'main');
  }
  assertReadOnly(mock);
});

test('a page whose record did not change is traced through its source files alone', async () => {
  const files = boundFiles();
  const mock = changeHistoryMock({ files });
  // The record as it stood before the signing day is today's record: nothing changed there.
  const before = mock.fetchImpl;
  mock.fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith(`/contents/${TOPIC_META_PATH}`) && url.searchParams.get('ref') === CHANGE_BASE_SHA) {
      return jsonResponse(200, contentsObject(`${JSON.stringify(files[TOPIC_META_PATH].json, null, 2)}\n`));
    }
    return before(input, init);
  };
  const payload = await (await handlerWith(mock)(viewRequest({ view: 'changes' }))).json();
  assert.equal(payload.pages['t_mood.md'].recordChanged, false);
  assert.equal(mock.calls.some(call => new URL(call.url).searchParams.get('path') === TOPIC_META_PATH), false);
});

test('a record that cannot be compared leaves the page unchecked, never clean', async () => {
  const mock = changeHistoryMock();
  const before = mock.fetchImpl;
  mock.fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith(`/contents/${TOPIC_META_PATH}`) && url.searchParams.get('ref') === CHANGE_BASE_SHA) {
      return jsonResponse(500, { message: 'Synthetic failure.' });
    }
    return before(input, init);
  };
  const payload = await (await handlerWith(mock)(viewRequest({ view: 'changes' }))).json();
  assert.deepEqual(payload.unchecked, ['t_mood.md']);
  assert.equal(payload.partial, true);
  assert.deepEqual(payload.groups, []);
});

test('a drifted page no correction touched is reported as unexplained, not dropped', async () => {
  const mock = changeHistoryMock({ history: {} });
  const payload = await (await handlerWith(mock)(viewRequest({ view: 'changes' }))).json();
  assert.deepEqual(payload.groups, []);
  assert.deepEqual(payload.unexplained, ['t_mood.md']);
  assert.deepEqual(payload.pages['t_mood.md'].changes, []);
});

test('the change views never freshen or write the attestation branch', async () => {
  const env = { GIT_BRANCH: 'attest/pending', GIT_BASE_BRANCH: 'main' };
  const viewMock = changeHistoryMock({ attestBranch: true });
  const viewHandler = handlerWith(viewMock, env);
  assert.equal((await viewHandler(viewRequest({ view: 'changes' }))).status, 200);
  assert.equal((await viewHandler(viewRequest({ view: 'diff', slug: 't_mood.md', sha: CHANGE_773_SHA }))).status, 200);
  assertReadOnly(viewMock);
  assert.equal(viewMock.calls.some(call => call.url.includes('/compare/')), false,
    'a view does not even ask how far the branch trails');

  // Teeth: the ordinary GET on the same branch DOES run the freshness check, so the
  // assertion above is about the view, not about a mock that cannot see the check.
  const plainMock = changeHistoryMock({ attestBranch: true });
  await handlerWith(plainMock, env)(apiRequest('GET'));
  assert.equal(plainMock.calls.some(call => call.url.includes('/compare/')), true);
});

test('?view=diff&sha= shows what one correction changed on one page, word by word', async () => {
  const mock = changeHistoryMock();
  const handler = handlerWith(mock);
  const response = await handler(viewRequest({ view: 'diff', slug: 't_mood.md', sha: CHANGE_773_SHA }));
  assert.equal(response.status, 200);
  const payload = await response.json();

  assert.equal(payload.view, 'diff');
  assert.equal(payload.base, CHANGE_PARENT_SHA);
  assert.equal(payload.head, CHANGE_773_SHA);
  assert.equal(payload.since, null);
  assert.equal(payload.commit.pr, 773);
  assert.equal(payload.compareUrl,
    `https://github.com/synthetic/faculty-console/compare/${CHANGE_PARENT_SHA}...${CHANGE_773_SHA}`);
  assert.equal(payload.files.length, 1);
  const [file] = payload.files;
  assert.equal(file.path, '01_Core/t_mood.md');
  assert.equal(file.status, 'modified');
  const rows = file.hunks.flatMap(hunk => hunk.rows);
  const changed = rows.find(row => row.kind === 'change');
  assert.deepEqual(changed.segments, [
    { t: 'del', s: 'Synthetic page source' },
    { t: 'add', s: 'Edited after the faculty review' },
    { t: 'eq', s: '.' },
  ]);
  assert.deepEqual(payload.record, [], 'this correction did not touch the record');

  // A second look at the same change is served from memory: no page is fetched twice.
  const reads = () => mock.calls.filter(call => call.path === '01_Core/t_mood.md').length;
  const before = reads();
  assert.equal((await handler(viewRequest({ view: 'diff', slug: 't_mood.md', sha: CHANGE_773_SHA }))).status, 200);
  assert.equal(reads(), before);
  assertReadOnly(mock);
});

test('?view=diff without sha shows everything since the start of the signing day', async () => {
  const mock = changeHistoryMock();
  const payload = await (await handlerWith(mock)(viewRequest({ view: 'diff', slug: 't_mood.md' }))).json();

  assert.equal(payload.since, '2026-07-01');
  assert.equal(payload.commit, null);
  assert.equal(payload.base, CHANGE_BASE_SHA, 'the last commit before the signing day');
  assert.equal(payload.head, BRANCH_HEAD_SHA, 'the base branch as it stands');
  assert.equal(payload.files[0].status, 'modified');
  assert.deepEqual(payload.record.map(change => change.key), ['shelfBlueprint']);
  const recordText = payload.record[0].hunks.flatMap(hunk => hunk.rows)
    .flatMap(row => row.segments).filter(segment => segment.t === 'add').map(segment => segment.s).join('');
  assert.match(recordText, /mood-disorders/);
  // The base is asked for by date, from the branch the pages ship from.
  const baseLookup = mock.calls.find(call => new URL(call.url).searchParams.get('until'));
  assert.equal(new URL(baseLookup.url).searchParams.get('until'), '2026-07-01T00:00:00Z');
  assertReadOnly(mock);
});

test('the change views refuse hostile or unknown parameters before reading anything', async () => {
  const cases = [
    [{ view: 'diff', slug: '../../etc/passwd' }, 400, 'changes.invalid_slug'],
    [{ view: 'diff', slug: 't_mood.md', sha: 'not-a-sha' }, 400, 'changes.invalid_commit'],
    [{ view: 'diff', slug: 't_mood.md', sha: 'a'.repeat(39) }, 400, 'changes.invalid_commit'],
    [{ view: 'everything' }, 400, 'unknown_view'],
  ];
  for (const [query, status, code] of cases) {
    const mock = changeHistoryMock();
    await expectError(await handlerWith(mock)(viewRequest(query)), { status, code });
    assert.equal(mock.calls.some(call => call.path === '01_Core/t_mood.md'), false, code);
    assertReadOnly(mock);
  }
});

test('the diff view says plainly when a page, a change, or a signature is missing', async () => {
  let mock = changeHistoryMock();
  await expectError(await handlerWith(mock)(viewRequest({ view: 'diff', slug: 'not-shipped.md' })),
    { status: 404, code: 'changes.not_shipped' });

  mock = changeHistoryMock();
  await expectError(await handlerWith(mock)(viewRequest({ view: 'diff', slug: 't_mood.md', sha: 'ab'.repeat(20) })),
    { status: 404, code: 'changes.unknown_commit' });

  const files = boundFiles();
  delete files[REVIEWED_PATH].json['t_mood.md'];
  mock = changeHistoryMock({ files });
  await expectError(await handlerWith(mock)(viewRequest({ view: 'diff', slug: 't_mood.md' })),
    { status: 404, code: 'changes.no_signature' });
});

test('the change views need the faculty key like everything else', async () => {
  const mock = changeHistoryMock();
  const response = await handlerWith(mock)(viewRequest({ view: 'changes' }, { key: null }));
  await expectError(response, { status: 401, code: 'unauthorized' });
  assert.equal(mock.calls.length, 0, 'nothing is read for an unauthenticated view');
});

/* One entry per pull request (2026-12-29). Main takes merge commits, so a page's file history
   names the steps INSIDE a pull request, most of them without its number. On 2026-12-28 the 47
   pages changed since they were signed were listed as 45 corrections, eleven of them plain
   syncs with main; 27 pull requests explain them all. Pinned here: GitHub is asked which
   merged pull request brought each commit; a pull request is one entry, shown whole; what
   counts is when a change LANDED, not when it was written, so one written before the signing
   day and merged after it is listed (it was missed until now); a Case of the Week's library
   listing is part of its fingerprint, so a change there is named and shown; and a question
   GitHub does not answer leaves the page unchecked, never clean. */

const MERGE_SHA = '1a'.repeat(20); // the merge commit a pull request landed as
const STEP_1_SHA = '2b'.repeat(20);
const STEP_2_SHA = '3c'.repeat(20);
const SYNC_SHA = '4d'.repeat(20);

function landedPull(number, mergedAt, landing = MERGE_SHA) {
  return {
    number,
    title: `Synthetic pull request ${number}`,
    merged_at: mergedAt,
    merge_commit_sha: landing,
    html_url: `https://github.com/synthetic/faculty-console/pull/${number}`,
    base: { ref: 'main' },
  };
}

// #1274: two steps and a sync with main, landed as one merge commit on 2026-09-25.
function mergedPullMock() {
  const pull = landedPull(1274, '2026-09-25T12:00:00Z');
  return changeHistoryMock({
    history: {
      '01_Core/t_mood.md': [
        commitRecord(SYNC_SHA, 'Merge main into synthetic/bedside-audit', '2026-09-24T18:00:00Z'),
        commitRecord(STEP_2_SHA, 'Second wording pass', '2026-09-24T10:00:00Z'),
        commitRecord(STEP_1_SHA, 'First wording pass', '2026-09-20T10:00:00Z'),
      ],
    },
    pulls: { [SYNC_SHA]: pull, [STEP_2_SHA]: pull, [STEP_1_SHA]: pull },
    landings: { [MERGE_SHA]: [CHANGE_PARENT_SHA, SYNC_SHA] },
  });
}

async function changesOf(mock) {
  const response = await handlerWith(mock)(viewRequest({ view: 'changes' }));
  assert.equal(response.status, 200);
  return response.json();
}

test('?view=changes lists a pull request once, however many commits it holds, and shows all of it', async () => {
  const mock = mergedPullMock();
  const payload = await changesOf(mock);
  assert.deepEqual(payload.groups, [{
    id: 'pr:1274',
    pr: 1274,
    sha: MERGE_SHA,
    title: 'Synthetic pull request 1274',
    date: '2026-09-25T12:00:00Z',
    url: 'https://github.com/synthetic/faculty-console/pull/1274',
    slugs: ['t_mood.md'],
  }]);
  assert.deepEqual(payload.pages['t_mood.md'].changes, [{ id: 'pr:1274', sameDay: false }]);

  // "Show what #1274 changed on this page" asks for the entry's own commit: the landing one,
  // read against main as it was just before, so the steps are shown together.
  const diff = await (await handlerWith(mock)(viewRequest({
    view: 'diff', slug: 't_mood.md', sha: payload.groups[0].sha,
  }))).json();
  assert.equal(diff.base, CHANGE_PARENT_SHA);
  assert.equal(diff.files[0].status, 'modified');
  assertReadOnly(mock);
});

test('one press on a pull request re-signs a page all of its commits changed', async () => {
  const mock = mergedPullMock();
  const payload = await (await handlerWith(mock)(batchPress({
    mode: 'correction', statement: CORRECTION_STATEMENT, corrections: ['pr:1274'],
  }))).json();
  assert.deepEqual(payload.signed.map(item => item.slug), ['t_mood.md']);
  assert.deepEqual(payload.excluded, []);
});

test('a question GitHub does not answer leaves the page unchecked, and a press leaves it out', async () => {
  const pull = landedPull(1274, '2026-09-25T12:00:00Z');
  const steps = [
    commitRecord(STEP_2_SHA, 'Second wording pass', '2026-09-24T10:00:00Z'),
    commitRecord(STEP_1_SHA, 'First wording pass', '2026-09-20T10:00:00Z'),
  ];
  for (const [question, answers] of [
    ['which pull request brought one of its commits', {
      pulls: { [STEP_2_SHA]: pull, [STEP_1_SHA]: UNANSWERED }, landings: { [MERGE_SHA]: [CHANGE_PARENT_SHA, STEP_2_SHA] },
    }],
    ['what the pull request landed as', {
      pulls: { [STEP_2_SHA]: pull, [STEP_1_SHA]: pull }, landings: { [MERGE_SHA]: UNANSWERED },
    }],
  ]) {
    const mock = changeHistoryMock({ history: { '01_Core/t_mood.md': steps }, ...answers });
    const payload = await changesOf(mock);
    assert.deepEqual([payload.unchecked, payload.groups, payload.partial], [['t_mood.md'], [], true], question);

    const press = await (await handlerWith(mock)(batchPress({
      mode: 'correction', statement: CORRECTION_STATEMENT, corrections: ['pr:1274'],
    }))).json();
    assert.deepEqual(press.signed, [], question);
    assert.match(press.excluded.find(item => item.slug === 't_mood.md').reason, /could not be traced on this press/, question);
    assertReadOnly(mock);
  }
});

test('a change written before the signing day and merged after it is listed', async () => {
  const mock = changeHistoryMock({
    history: { '01_Core/t_mood.md': [commitRecord(STEP_1_SHA, 'Reword the lithium line', '2026-06-20T10:00:00Z')] },
    pulls: { [STEP_1_SHA]: landedPull(1272, '2026-07-05T12:00:00Z') },
    landings: { [MERGE_SHA]: [CHANGE_PARENT_SHA, STEP_1_SHA] },
  });
  const payload = await changesOf(mock);
  assert.deepEqual(payload.groups.map(group => [group.id, group.date]), [['pr:1272', '2026-07-05T12:00:00Z']]);
  assert.deepEqual(payload.pages['t_mood.md'].changes, [{ id: 'pr:1272', sameDay: false }]);
  assert.deepEqual(payload.unexplained, []);
});

test('a change that had already landed when the signing day began is not listed', async () => {
  const mock = changeHistoryMock({
    history: { '01_Core/t_mood.md': [
      commitRecord(CHANGE_773_SHA, 'fix(content): findings (#773)', '2026-09-24T12:00:00Z'),
      commitRecord(STEP_1_SHA, 'Part of what was signed', '2026-06-20T10:00:00Z'),
    ] },
    pulls: {
      [CHANGE_773_SHA]: landedPull(773, '2026-09-24T12:00:00Z', CHANGE_773_SHA),
      [STEP_1_SHA]: landedPull(690, '2026-06-30T23:59:59Z'),
    },
    landings: { [MERGE_SHA]: [CHANGE_PARENT_SHA, STEP_1_SHA] },
  });
  const payload = await changesOf(mock);
  // #773 is a squash: the commit in the page's history is the landing itself.
  assert.deepEqual(payload.groups.map(group => [group.id, group.sha]), [['pr:773', CHANGE_773_SHA]]);
  assert.equal(payload.partial, false);
});

test('a change merged on the signing day says so, whenever it was written', async () => {
  const mock = changeHistoryMock({
    history: { '01_Core/t_mood.md': [commitRecord(STEP_1_SHA, 'Reword the lithium line', '2026-06-20T10:00:00Z')] },
    pulls: { [STEP_1_SHA]: landedPull(1272, '2026-07-01T00:00:00Z') },
    landings: { [MERGE_SHA]: [CHANGE_PARENT_SHA, STEP_1_SHA] },
  });
  const payload = await changesOf(mock);
  assert.deepEqual(payload.pages['t_mood.md'].changes, [{ id: 'pr:1272', sameDay: true }]);
});

test('a commit no pull request brought keeps an entry of its own, when it is certain it came later', async () => {
  const history = date => ({ '01_Core/t_mood.md': [commitRecord(STEP_1_SHA, 'Reword the lithium line', date)] });
  const later = await changesOf(changeHistoryMock({ history: history('2026-09-20T10:00:00Z') }));
  assert.deepEqual(later.groups.map(group => [group.id, group.sha]), [[`sha:${STEP_1_SHA.slice(0, 12)}`, STEP_1_SHA]]);
  assert.deepEqual(later.unchecked, []);

  // Written before the signing day, and nobody can say when main got it.
  const earlier = await changesOf(changeHistoryMock({ history: history('2026-06-20T10:00:00Z') }));
  assert.deepEqual([earlier.unchecked, earlier.unexplained, earlier.partial], [['t_mood.md'], [], true]);
});

test('a commit two merged pull requests hold belongs to the one that merged first', async () => {
  const mock = changeHistoryMock({
    history: { '01_Core/t_mood.md': [commitRecord(STEP_1_SHA, 'Shared by a stacked branch', '2026-09-20T10:00:00Z')] },
    pulls: { [STEP_1_SHA]: [
      landedPull(1506, '2026-09-26T12:00:00Z', STEP_2_SHA), landedPull(1505, '2026-09-25T12:00:00Z'),
    ] },
    landings: { [MERGE_SHA]: [CHANGE_PARENT_SHA, STEP_1_SHA] },
  });
  assert.deepEqual((await changesOf(mock)).groups.map(group => group.id), ['pr:1505']);
});

test('a pull request rebased onto main is listed commit by commit: no one commit shows all of it', async () => {
  // GitHub names the LAST rebased commit as the landing, and it has one parent: the step before.
  const pull = landedPull(1173, '2026-09-24T12:00:00Z', STEP_2_SHA);
  const mock = changeHistoryMock({
    history: { '01_Core/t_mood.md': [
      commitRecord(STEP_2_SHA, 'Second step', '2026-09-24T12:00:00Z'),
      commitRecord(STEP_1_SHA, 'First step (#1173)', '2026-09-24T11:59:00Z'),
    ] },
    pulls: { [STEP_2_SHA]: pull, [STEP_1_SHA]: pull },
    landings: { [STEP_2_SHA]: [STEP_1_SHA] },
  });
  const payload = await changesOf(mock);
  assert.deepEqual(payload.groups.map(group => [group.id, group.sha, group.date]), [
    ['pr:1173', STEP_2_SHA, '2026-09-24T12:00:00Z'],
    [`sha:${STEP_1_SHA.slice(0, 12)}`, STEP_1_SHA, '2026-09-24T12:00:00Z'],
  ]);
});

test('a number in a commit title is not proof of the pull request it landed with', async () => {
  const mock = changeHistoryMock({
    history: { '01_Core/t_mood.md': [commitRecord(STEP_1_SHA, 'Squashed into a branch (#1401)', '2026-09-20T10:00:00Z')] },
    pulls: { [STEP_1_SHA]: [
      { ...landedPull(1401, '2026-09-20T10:00:00Z', STEP_1_SHA), base: { ref: 'synthetic/topic' } },
      landedPull(1400, '2026-09-25T12:00:00Z'),
    ] },
    landings: { [MERGE_SHA]: [CHANGE_PARENT_SHA, STEP_1_SHA] },
  });
  assert.deepEqual((await changesOf(mock)).groups.map(group => group.id), ['pr:1400']);
});

test('?view=changes reports a history GitHub may have cut short as unchecked, not complete', async () => {
  const mock = changeHistoryMock({
    history: { '01_Core/t_mood.md': Array.from({ length: 100 }, (_, index) => commitRecord(
      index.toString(16).padStart(2, '0').repeat(20), `edit ${index}`, '2026-09-20T10:00:00Z')) },
  });
  const payload = await changesOf(mock);
  assert.deepEqual(payload.unchecked, ['t_mood.md']);
  assert.deepEqual(payload.groups, []);
});

test('the version a page was signed at is one main had, not a step of a pull request still open that day', async () => {
  // Newest first, as GitHub lists them: a step of #1272, a squash into #1272's branch whose
  // title carries a number, then the newest version main itself had when the day began.
  const open = landedPull(1272, '2026-07-05T12:00:00Z');
  const mock = changeHistoryMock({
    before: [
      commitRecord(STEP_2_SHA, 'Second wording pass', '2026-06-30T22:00:00Z'),
      commitRecord(STEP_1_SHA, 'First wording pass (#1271)', '2026-06-30T20:00:00Z'),
      commitRecord(CHANGE_BASE_SHA, 'fix(content): older (#690)', '2026-06-30T09:00:00Z'),
    ],
    pulls: {
      [STEP_2_SHA]: open, [STEP_1_SHA]: open, [CHANGE_BASE_SHA]: landedPull(690, '2026-06-30T09:00:00Z', CHANGE_BASE_SHA),
    },
  });
  const diff = await (await handlerWith(mock)(viewRequest({ view: 'diff', slug: 't_mood.md' }))).json();
  assert.equal(diff.base, CHANGE_BASE_SHA);
  // The same version answers "did this page's record change": the fixture's record differs
  // there and nowhere else, so a wrong starting point would call it unchanged.
  assert.equal((await changesOf(mock)).pages['t_mood.md'].recordChanged, true);

  // Not known this time: no page of that day is called clean, and no diff starts at a guess.
  const silent = changeHistoryMock({
    before: [commitRecord(CHANGE_BASE_SHA, 'fix(content): older (#690)', '2026-06-30T09:00:00Z')],
    pulls: { [CHANGE_BASE_SHA]: UNANSWERED },
  });
  assert.deepEqual((await changesOf(silent)).unchecked, ['t_mood.md']);
  assert.equal((await handlerWith(silent)(viewRequest({ view: 'diff', slug: 't_mood.md' }))).status, 502);
});

test('GitHub is asked about a landed commit once per running console, not once per look', async () => {
  const mock = mergedPullMock();
  const questions = () => mock.calls.filter(call => call.url.endsWith('/pulls') || call.git === `commits/${MERGE_SHA}`).length;
  const first = await changesOf(mock);
  const asked = questions();
  assert.equal(asked, 4, 'three commits and the commit they landed as');
  assert.deepEqual((await changesOf(mock)).groups, first.groups);
  assert.equal(questions(), asked);
});

/* topic_meta.json holds every page's record, so most changes to that file are changes to some
   other page. On 2026-12-28 five signed pages each named up to five pull requests that had only
   added or edited another page's record, and could not be re-signed before those were signed too. */
const OTHER_RECORD_SHA = '80'.repeat(20); // #801: edits another page's record
const OWN_RECORD_SHA = '82'.repeat(20); // #802, landed on top of it: edits this page's record
const RECORD_PARENT_SHA = '7f'.repeat(20); // main just before #801

function sharedRecordMock({ history = [OWN_RECORD_SHA, OTHER_RECORD_SHA], unread = null } = {}) {
  const files = boundFiles();
  const now = files[TOPIC_META_PATH].json;
  const before = clone(now);
  before['t_mood.md'].shelfBlueprint = [];
  const otherOnly = clone(before);
  otherOnly['t_other.md'] = { title: 'Another page' };
  const versions = { [RECORD_PARENT_SHA]: before, [OTHER_RECORD_SHA]: otherOnly, [OWN_RECORD_SHA]: now };
  const records = {
    [OWN_RECORD_SHA]: commitRecord(OWN_RECORD_SHA, 'Mood quiz wording (#802)', '2026-09-26T12:00:00Z'),
    [OTHER_RECORD_SHA]: commitRecord(OTHER_RECORD_SHA, 'New page elsewhere (#801)', '2026-09-25T12:00:00Z'),
  };
  const mock = changeHistoryMock({
    files,
    history: {
      '01_Core/t_mood.md': [commitRecord(CHANGE_773_SHA, 'fix(content): findings (#773)', '2026-09-24T12:00:00Z')],
      [TOPIC_META_PATH]: history.map(sha => records[sha]),
    },
    landings: { [OTHER_RECORD_SHA]: [RECORD_PARENT_SHA], [OWN_RECORD_SHA]: [OTHER_RECORD_SHA] },
  });
  const rest = mock.fetchImpl;
  mock.fetchImpl = async (input, init) => {
    const url = new URL(String(input));
    const ref = url.searchParams.get('ref');
    const own = url.pathname.endsWith(`/contents/${TOPIC_META_PATH}`) && Object.hasOwn(versions, ref);
    if (!own) return rest(input, init);
    mock.versionsRead = [...(mock.versionsRead || []), ref];
    return ref === unread ? jsonResponse(500, { message: 'Synthetic failure.' })
      : jsonResponse(200, contentsObject(`${JSON.stringify(versions[ref], null, 2)}\n`));
  };
  return mock;
}

test('a change to the file every record lives in is listed only for a page whose own record it changed', async () => {
  const mock = sharedRecordMock();
  const payload = await changesOf(mock);
  assert.equal(payload.pages['t_mood.md'].recordChanged, true);
  assert.deepEqual(payload.groups.map(group => group.id), ['pr:802', 'pr:773']);
  assertReadOnly(mock);

  // The press agrees: naming the two that touched the page signs it.
  const press = await (await handlerWith(sharedRecordMock())(batchPress({
    mode: 'correction', statement: CORRECTION_STATEMENT, corrections: ['pr:773', 'pr:802'],
  }))).json();
  assert.equal(press.updated, 1);
});

test('a change to that file stays listed when GitHub does not show what it did', async () => {
  const mock = sharedRecordMock({ unread: RECORD_PARENT_SHA });
  assert.deepEqual((await changesOf(mock)).groups.map(group => group.id), ['pr:802', 'pr:801', 'pr:773']);
});

test('when no listed change accounts for a changed record, every one of them stays listed', async () => {
  const mock = sharedRecordMock({ history: [OTHER_RECORD_SHA] });
  assert.deepEqual((await changesOf(mock)).groups.map(group => group.id), ['pr:801', 'pr:773']);
});

test('what a landed change did to a record is looked up once per running console', async () => {
  const mock = sharedRecordMock();
  const first = await changesOf(mock);
  assert.deepEqual(mock.versionsRead.sort(), [RECORD_PARENT_SHA, OTHER_RECORD_SHA, OWN_RECORD_SHA].sort(),
    'each version is read once, though #801 is after one change and before the other');
  assert.deepEqual((await changesOf(mock)).groups, first.groups);
  assert.equal(mock.versionsRead.length, 3);
});

/* A Case of the Week's library listing (its one-line summary, date, topic and tags) is part of
   its fingerprint, but lives in cotw_registry.json, neither a source file nor a topic_meta
   record. #1475 changed that one line for two signed cases, and the list said "No text change". */
function caseListingMock({ registryStatus = 200 } = {}) {
  const slug = 'cotw_20260831_catatonia_ms3.md';
  const signedWeek = { ...COTW_WEEK, tldr_ms3: 'Thiamine goes before glucose.' };
  const changedWeek = { ...COTW_WEEK, tldr_ms3: 'Thiamine is given without delaying glucose.' };
  const signedFiles = cotwFiles([signedWeek]);
  const files = cotwFiles([changedWeek]);
  for (const page of cotwPages(changedWeek)) {
    files[REVIEWED_PATH].json[page.slug] = {
      status: 'reviewed', at: '2026-09-01', by: 'Synthetic Reviewer', risk: { kind: 'clinical', level: 'moderate' },
      contentHash: expectedDigest(signedFiles, cotwSources([signedWeek]), page.slug),
    };
  }
  const mock = createGithubMock({
    files,
    sources: cotwSources([changedWeek]),
    beforeRequest: (call) => {
      const url = new URL(call.url);
      const path = url.searchParams.get('path');
      if (url.pathname.endsWith('/commits')) {
        if (url.searchParams.get('until')) return jsonResponse(200, [commitRecord(CHANGE_BASE_SHA, 'older', '2026-08-30T09:00:00Z')]);
        return jsonResponse(200, path === COTW_REGISTRY_PATH
          ? [commitRecord(CHANGE_773_SHA, 'Thiamine wording (#773)', '2026-09-24T12:00:00Z')] : []);
      }
      if (call.git === `commits/${CHANGE_773_SHA}`) {
        return jsonResponse(200, { sha: CHANGE_773_SHA, message: 'Thiamine wording (#773)',
          committer: { date: '2026-09-24T12:00:00Z' }, parents: [{ sha: CHANGE_PARENT_SHA }] });
      }
      const old = [CHANGE_BASE_SHA, CHANGE_PARENT_SHA].includes(url.searchParams.get('ref'));
      if (call.path === COTW_REGISTRY_PATH && old) {
        return registryStatus === 200 ? jsonResponse(200, contentsObject(signedFiles[COTW_REGISTRY_PATH].rawBody))
          : jsonResponse(registryStatus, { message: 'Synthetic failure.' });
      }
      if (Object.hasOwn(mock.sources, call.path)) return jsonResponse(200, contentsObject(mock.sources[call.path]));
      return undefined;
    },
  });
  return { mock, slug };
}

test('a change to a case\'s library listing is named and shown, not called "no text change"', async () => {
  const { mock, slug } = caseListingMock();
  const payload = await changesOf(mock);
  assert.equal(payload.drifted, 1, 'the resident twin renders its own summary, which did not change');
  assert.deepEqual(payload.unexplained, []);
  assert.deepEqual(payload.groups.map(group => [group.id, group.slugs]), [['pr:773', [slug]]]);
  assert.deepEqual(payload.pages[slug].changes, [{ id: 'pr:773', sameDay: false }]);

  for (const query of [{ sha: CHANGE_773_SHA }, {}]) {
    const diff = await (await handlerWith(mock)(viewRequest({ view: 'diff', slug, ...query }))).json();
    assert.deepEqual(diff.record.map(change => change.key), ['case listing: tldr']);
    const words = kind => diff.record[0].hunks.flatMap(hunk => hunk.rows).flatMap(row => row.segments)
      .filter(segment => segment.t === kind).map(segment => segment.s).join(' ');
    assert.match(words('del'), /goes before/);
    assert.match(words('add'), /is given without delaying/);
  }
  assertReadOnly(mock);
});

test('a case first listed since the version it is compared with shows its whole listing', async () => {
  const { mock, slug } = caseListingMock({ registryStatus: 404 });
  assert.deepEqual((await changesOf(mock)).groups.map(group => [group.id, group.slugs]), [['pr:773', [slug]]]);
  const diff = await (await handlerWith(mock)(viewRequest({ view: 'diff', slug }))).json();
  assert.deepEqual(diff.record.map(change => change.key), [
    'audience', 'blueprint', 'date', 'epa', 'label', 'read', 'source', 'stages', 'tldr', 'topic', 'workflow',
  ].map(key => `case listing: ${key}`));
});

test('a case whose earlier listing cannot be read is unchecked, never clean', async () => {
  const { mock, slug } = caseListingMock({ registryStatus: 500 });
  const payload = await changesOf(mock);
  assert.deepEqual(payload.unchecked, [slug]);
  assert.deepEqual(payload.unexplained, []);
});

/* One press, many pages (2026-09-26). Two new press kinds: a BASELINE ("I attest this content
   as it reads today") over everything that needs a signature, and a CORRECTION press over named
   corrections. The rules pinned here: the statement must arrive verbatim; every row binds to
   today's text; one commit carries every row; what the learner-site build would refuse is left
   out WITH its reason, never signed and never silently dropped; a bound, current page is not
   touched; the question half and the faculty-review lines never undo the signed rows. */

const BASELINE_STATEMENT = 'I have reviewed this content and attest to it as it reads today: it is '
  + 'clinically accurate, supported by its cited evidence, original, and free of protected health '
  + 'information.';
const CORRECTION_STATEMENT = 'I have reviewed these corrections and attest to every page they '
  + 'changed, as each page reads today.';

// createGithubMock serves only the JSON governance files by path; a batch press also reads each
// page's source to apply the build's banner and label rules, so this serves those bytes too.
function batchMock({ files = defaultFiles(), sources = defaultSources(), ...options } = {}) {
  let mock = null;
  mock = createGithubMock({
    files,
    sources,
    ...options,
    beforeRequest: (call, context) => {
      if (call.method === 'GET' && mock && Object.hasOwn(mock.sources, call.path)) {
        return jsonResponse(200, contentsObject(mock.sources[call.path]));
      }
      return options.beforeRequest?.(call, context);
    },
  });
  return mock;
}

function batchPress(body) {
  return apiRequest('POST', { body: { target: 'content', contentHead: BRANCH_HEAD_SHA, ...body } });
}

function savedJson(mock, index) {
  return JSON.parse(Buffer.from(mock.putBodies[index].body.content, 'base64').toString('utf8'));
}

test('a baseline press signs every item that needs a signature, in one commit, bound to today\'s text', async () => {
  const files = defaultFiles();
  const mock = batchMock({ files });
  const response = await handlerWith(mock)(batchPress({
    mode: 'baseline', statement: BASELINE_STATEMENT, questions: false,
  }));
  const payload = await response.json();

  assert.equal(response.status, 200, JSON.stringify(payload));
  assert.equal(payload.mode, 'baseline');
  assert.equal(payload.updated, 2);
  assert.deepEqual(payload.signed.map(item => [item.slug, item.was]).sort(), [
    ['mse-tool', 'pending'],
    ['t_mood.md', 'unbound'],
  ]);
  assert.deepEqual(payload.excluded, []);
  assert.equal(mock.putBodies.length, 1, 'one press, one commit');
  assert.equal(mock.putBodies[0].path, REVIEWED_PATH);
  assert.match(mock.putBodies[0].body.message,
    /^attest: baseline sign-off, 2 content item\(s\) by Synthetic Reviewer \(\d{4}-\d{2}-\d{2}\)\n\nStatement: "I have reviewed this content/);

  const saved = savedJson(mock, 0);
  for (const slug of ['t_mood.md', 'mse-tool']) {
    assert.equal(saved[slug].status, 'reviewed');
    assert.equal(saved[slug].by, 'Synthetic Reviewer', 'the server-configured identity, never the browser');
    assert.equal(saved[slug].contentHash, expectedDigest(files, mock.sources, slug));
    assert.match(saved[slug].at, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(Object.hasOwn(saved[slug], 'reason'), false);
  }
  assert.deepEqual(saved['mse-tool'].risk, { kind: 'general', level: 'low' }, 'everything else on the row is kept');
  assert.equal(Object.hasOwn(payload, 'questions'), false, 'questions: false leaves the bank alone');
  assert.deepEqual(mock.effectiveWrites.map(write => write.path), [REVIEWED_PATH]);
});

test('a baseline press refuses a content edit made after the faculty preview', async () => {
  const mock = batchMock();
  const handler = handlerWith(mock);
  const preview = await (await handler(viewRequest({ view: 'batch', mode: 'baseline' }))).json();
  assert.equal(preview.contentHead, BRANCH_HEAD_SHA);
  mock.advanceBranch(files => {
    files[TOPIC_META_PATH].json['t_mood.md'] = { tldr: 'Updated synthetic teaching text.' };
  });
  await expectError(await handler(batchPress({
    mode: 'baseline', statement: BASELINE_STATEMENT, questions: false, contentHead: preview.contentHead,
  })), { status: 409, code: 'content.preview_changed' });
  assertNoQbankWrite(mock);
});

test('a many-page press needs its statement verbatim, and a malformed one reads and writes nothing', async () => {
  const cases = [
    [{ mode: 'baseline' }, 'batch.statement_required'],
    [{ mode: 'baseline', statement: `${BASELINE_STATEMENT} ` }, 'batch.statement_required'],
    [{ mode: 'baseline', statement: CORRECTION_STATEMENT }, 'batch.statement_required'],
    [{ mode: 'everything', statement: BASELINE_STATEMENT }, 'batch.invalid_mode'],
    [{ mode: 'baseline', statement: BASELINE_STATEMENT, changes: { 't_mood.md': true } }, 'batch.ambiguous'],
    [{ mode: 'baseline', statement: BASELINE_STATEMENT, exclude: ['../x'] }, 'batch.invalid_exclude'],
    [{ mode: 'baseline', statement: BASELINE_STATEMENT, questions: 'yes' }, 'batch.invalid_questions'],
    [{ mode: 'correction', statement: CORRECTION_STATEMENT }, 'batch.invalid_corrections'],
    [{ mode: 'correction', statement: CORRECTION_STATEMENT, corrections: [] }, 'batch.invalid_corrections'],
    [{ mode: 'correction', statement: CORRECTION_STATEMENT, corrections: ['773'] }, 'batch.invalid_corrections'],
  ];
  for (const [body, code] of cases) {
    const mock = batchMock();
    await expectError(await handlerWith(mock)(batchPress(body)), { status: 400, code });
    assert.equal(mock.putBodies.length, 0, code);
    assertNoQbankWrite(mock);
  }
});

test('a baseline leaves out what the build would refuse, and what the reviewer excluded, with the reason', async () => {
  const files = defaultFiles();
  files[SHIPPED_PAGES_PATH].json.pages.push({
    slug: 't_anxiety.md', kind: 'page', sites: ['ms3'], title: 'Anxiety', source: '01_Core/t_anxiety.md', producer: 'site_manifest',
  }, {
    slug: 't_sleep.md', kind: 'page', sites: ['ms3'], title: 'Sleep', source: '01_Core/t_sleep.md', producer: 'site_manifest',
  });
  files[MANIFEST_PATH].json.md.push(['01_Core/t_anxiety.md', 't_anxiety.md', 'Anxiety'], ['01_Core/t_sleep.md', 't_sleep.md', 'Sleep']);
  files[REVIEWED_PATH].json['t_anxiety.md'] = {
    status: 'pending', at: '2026-07-02', by: 'Pending faculty review', risk: { kind: 'clinical', level: 'moderate' }, reason: 'New page.',
  };
  files[REVIEWED_PATH].json['t_sleep.md'] = {
    status: 'pending', at: '2026-07-02', by: 'Pending faculty review', reason: 'No risk yet.',
  };
  const sources = {
    ...defaultSources(),
    '01_Core/t_mood.md': Buffer.from('> AI-drafted — pending faculty review\n\n# Mood Disorders\n', 'utf8'),
    '04_Assessment/mse.html': Buffer.from('<!doctype html>\n<!-- [CLERKSHIP-META v1] tool="MSE" status="draft-pending-attestation" -->\n', 'utf8'),
    '01_Core/t_anxiety.md': Buffer.from('# Anxiety\n', 'utf8'),
    '01_Core/t_sleep.md': Buffer.from('# Sleep\n', 'utf8'),
  };
  const mock = batchMock({ files, sources });
  const payload = await (await handlerWith(mock)(batchPress({
    mode: 'baseline', statement: BASELINE_STATEMENT, questions: false, exclude: ['t_anxiety.md'],
  }))).json();

  assert.equal(payload.updated, 0);
  assert.equal(payload.commit, null);
  assert.deepEqual(payload.signed, []);
  const reasons = Object.fromEntries(payload.excluded.map(item => [item.slug, item.reason]));
  assert.deepEqual(Object.keys(reasons).sort(), ['mse-tool', 't_anxiety.md', 't_mood.md', 't_sleep.md']);
  assert.match(reasons['t_mood.md'], /first lines still say it is unreviewed/);
  assert.match(reasons['mse-tool'], /own review label says "draft-pending-attestation"/);
  assert.match(reasons['t_anxiety.md'], /You left it out/);
  assert.match(reasons['t_sleep.md'], /no risk classification/);
  assert.equal(mock.putBodies.length, 0, 'nothing signable, nothing written');
});

test('a bound, current page is neither signed again nor listed', async () => {
  const mock = batchMock({ files: boundFiles() });
  const payload = await (await handlerWith(mock)(batchPress({
    mode: 'baseline', statement: BASELINE_STATEMENT, questions: false,
  }))).json();
  assert.deepEqual(payload.signed.map(item => item.slug), ['mse-tool']);
  assert.deepEqual(payload.excluded, []);
  const saved = savedJson(mock, 0);
  assert.equal(saved['t_mood.md'].at, '2026-07-01', 'the bound row is untouched');
});

test('a signed page\'s topic_meta faculty-review line follows its row, and a later press repairs a missed one', async () => {
  // The #781 withdrawal demoted t_mood.md's facultyReview block along with its row.
  const files = defaultFiles();
  files[TOPIC_META_PATH].json['t_mood.md'].facultyReview.status = 'pending';
  const digestBefore = expectedDigest(files, defaultSources(), 't_mood.md');
  const mock = batchMock({ files });
  const payload = await (await handlerWith(mock)(batchPress({
    mode: 'baseline', statement: BASELINE_STATEMENT, questions: false,
  }))).json();

  assert.equal(payload.updated, 2);
  assert.deepEqual(payload.facultyReview.aligned, ['t_mood.md']);
  assert.deepEqual(mock.putBodies.map(put => put.path), [REVIEWED_PATH, TOPIC_META_PATH]);
  const meta = savedJson(mock, 1);
  assert.equal(meta['t_mood.md'].facultyReview.status, 'reviewed');
  assert.equal(meta['t_mood.md'].facultyReview.reviewer, 'Synthetic Reviewer');
  assert.equal(meta['t_mood.md'].facultyReview.lastReviewed, savedJson(mock, 0)['t_mood.md'].at);
  assert.deepEqual(meta['t_mood.md'].shelfBlueprint, ['mood-disorders'], 'nothing but facultyReview moves');
  assert.equal(meta._note, files[TOPIC_META_PATH].json._note);
  assert.equal(expectedDigest({ ...files, [TOPIC_META_PATH]: { json: meta } }, defaultSources(), 't_mood.md'), digestBefore,
    'facultyReview is outside the fingerprint: following the row drifts nothing');

  // A press that stopped after its rows: the next one signs nothing and finishes the line.
  const stopped = boundFiles();
  stopped[TOPIC_META_PATH].json['t_mood.md'].facultyReview.status = 'pending';
  stopped[REVIEWED_PATH].json['mse-tool'] = { ...stopped[REVIEWED_PATH].json['mse-tool'], status: 'reviewed', by: 'Synthetic Reviewer' };
  stopped[REVIEWED_PATH].json['mse-tool'].contentHash = expectedDigest(stopped, defaultSources(), 'mse-tool');
  delete stopped[REVIEWED_PATH].json['mse-tool'].reason;
  const retry = batchMock({ files: stopped });
  const again = await (await handlerWith(retry)(batchPress({
    mode: 'baseline', statement: BASELINE_STATEMENT, questions: false,
  }))).json();
  assert.equal(again.updated, 0);
  assert.deepEqual(again.facultyReview.aligned, ['t_mood.md']);
  assert.deepEqual(retry.putBodies.map(put => put.path), [TOPIC_META_PATH]);
});

// validItem() keys option A, "Major depressive disorder" — the longest of its four options, so
// it carries the WP-7 length cue. Keying D ("Adjustment disorder") gives a ready draft without it.
function uncuedDraft(overrides = {}) {
  return validItem({ correctKey: 'D', ...overrides });
}

function uncuedBank() {
  return makeBank([
    uncuedDraft(),
    validItem({ id: 'qb_moo_901', status: 'attested', correctKey: 'B', stem: stems[1] }),
  ]);
}

async function baselineQuestionSnapshot(mock) {
  const response = await handlerWith(mock)(viewRequest({ view: 'batch', mode: 'baseline' }));
  assert.equal(response.status, 200);
  const preview = await response.json();
  return {
    manifestRevision: preview.questions.manifestRevision,
    items: preview.questions.sign.map(({ id, revision }) => ({ id, revision })),
  };
}

test('baseline preview binds its question selection to exact item and manifest revisions', async () => {
  const mock = batchMock({ files: defaultFiles(uncuedBank()) });
  const snapshot = await baselineQuestionSnapshot(mock);
  assert.equal(snapshot.manifestRevision, MANIFEST_SHA);
  assert.deepEqual(snapshot.items, [{ id: 'qb_moo_900', revision: itemRevision(uncuedDraft()) }]);
  assertReadOnly(mock);
});

test('a baseline rejects an edited, removed, retired, or already attested preview question before any write', async () => {
  for (const mutate of [
    bank => { bank.items[0].pearl = 'Changed after the faculty preview.'; },
    bank => { bank.items.shift(); },
    bank => { bank.items[0].retired = true; },
    bank => { bank.items[0].status = 'attested'; },
  ]) {
    const mock = batchMock({ files: defaultFiles(uncuedBank()) });
    const questionSnapshot = await baselineQuestionSnapshot(mock);
    mock.advanceBranch(files => mutate(files[QBANK_PATH].json));
    const response = await handlerWith(mock)(batchPress({
      mode: 'baseline', statement: BASELINE_STATEMENT, questionSnapshot,
    }));
    await expectError(response, { status: 409, code: 'qbank.conflict' });
    assertNoQbankWrite(mock);
  }
});

test('baseline approves only the previewed questions, never a draft added after preview', async () => {
  const mock = batchMock({ files: defaultFiles(uncuedBank()) });
  const questionSnapshot = await baselineQuestionSnapshot(mock);
  mock.advanceBranch(files => files[QBANK_PATH].json.items.push(uncuedDraft({
    id: 'qb_moo_902', stem: stems[2], correctKey: 'B',
  })));
  const response = await handlerWith(mock)(batchPress({
    mode: 'baseline', statement: BASELINE_STATEMENT, questionSnapshot,
  }));
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload));
  assert.deepEqual(payload.questions.signed, ['qb_moo_900']);
  assert.equal(mock.files[QBANK_PATH].json.items.find(item => item.id === 'qb_moo_902').status, 'draft');
});

test('baseline rejects a changed source manifest instead of replacing the preview revision', async () => {
  const mock = batchMock({ files: defaultFiles(uncuedBank()) });
  const questionSnapshot = await baselineQuestionSnapshot(mock);
  mock.advanceBranch(files => { files[MANIFEST_PATH].sha = MANIFEST_RACE_SHA; });
  await expectError(await handlerWith(mock)(batchPress({
    mode: 'baseline', statement: BASELINE_STATEMENT, questionSnapshot,
  })), { status: 409, code: 'qbank.conflict' });
  assertNoQbankWrite(mock);
});

test('baseline requires a well-formed question snapshot before signing any content', async () => {
  const entry = { id: 'qb_moo_900', revision: itemRevision(uncuedDraft()) };
  for (const snapshot of [undefined, null, {}, { manifestRevision: MANIFEST_SHA },
    { manifestRevision: 'bad', items: [entry] },
    { manifestRevision: MANIFEST_SHA, items: [{ id: entry.id }] },
    { manifestRevision: MANIFEST_SHA, items: [{ ...entry, revision: 'old' }] },
    { manifestRevision: MANIFEST_SHA, items: [{ ...entry, id: 'wrong' }] },
    { manifestRevision: MANIFEST_SHA, items: [entry, entry] },
  ]) {
    const mock = batchMock({ files: defaultFiles(uncuedBank()) });
    const response = await handlerWith(mock)(batchPress({
      mode: 'baseline', statement: BASELINE_STATEMENT,
      ...(snapshot === undefined ? {} : { questionSnapshot: snapshot }),
    }));
    assert.ok(response.status === 400 || response.status === 409, `${JSON.stringify(snapshot)}: ${response.status}`);
    assert.match((await response.json()).error.message, /reload/i);
    assertNoQbankWrite(mock);
  }
});

test('an explicitly empty baseline question snapshot never sweeps in current drafts', async () => {
  const mock = batchMock({ files: defaultFiles(uncuedBank()) });
  const response = await handlerWith(mock)(batchPress({
    mode: 'baseline', statement: BASELINE_STATEMENT,
    questionSnapshot: { manifestRevision: MANIFEST_SHA, items: [] },
  }));
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload));
  assert.equal(payload.questions.updated, 0);
  assert.deepEqual(payload.questions.signed, []);
  assert.deepEqual(mock.effectiveWrites.map(write => write.path), [REVIEWED_PATH]);
  assert.equal(mock.files[QBANK_PATH].json.items[0].status, 'draft');
});

test('a baseline question retry never renews approval after the selected draft changes', async () => {
  const mock = batchMock({
    files: defaultFiles(uncuedBank()),
    onRefUpdate: ({ attempt, advanceBranch }) => {
      if (attempt !== 2) return;
      advanceBranch(files => { files[QBANK_PATH].json.items[0].pearl = 'A concurrent edit.'; });
      return jsonResponse(422, { message: 'Synthetic non-fast-forward ref update.' });
    },
  });
  const questionSnapshot = await baselineQuestionSnapshot(mock);
  const response = await handlerWith(mock)(batchPress({
    mode: 'baseline', statement: BASELINE_STATEMENT, questionSnapshot,
  }));
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload));
  assert.equal(payload.questions.updated, 0);
  assert.equal(payload.questions.error.code, 'qbank.conflict');
  assert.deepEqual(mock.effectiveWrites.map(write => write.path), [REVIEWED_PATH]);
  assert.equal(mock.files[QBANK_PATH].json.items[0].status, 'draft');
});

test('a baseline attests the structurally ready draft questions in the same press and lists the rest', async () => {
  const warned = validItem({
    id: 'qb_moo_903',
    correctKey: 'D',
    stem: 'A fictional adolescent reports restricted eating and new bradycardia. Which finding is NOT expected?',
  });
  // Ready by every structural rule, but its keyed option is the uniquely longest (WP-7): the
  // ratchet in every push's pre-push gate counts it, so a baseline must never sweep it in.
  const cued = validItem({
    id: 'qb_moo_904',
    stem: 'A fictional outpatient describes two weeks of low mood, early waking, and poor appetite. Which diagnosis fits best?',
  });
  const files = defaultFiles(makeBank([
    uncuedDraft(),
    validItem({ id: 'qb_moo_901', status: 'attested', correctKey: 'B', stem: stems[1] }),
    warned,
    cued,
  ]));
  const mock = batchMock({ files });
  const questionSnapshot = await baselineQuestionSnapshot(mock);
  const payload = await (await handlerWith(mock)(batchPress({
    mode: 'baseline', statement: BASELINE_STATEMENT, questionSnapshot,
  }))).json();

  assert.equal(payload.updated, 2, 'the pages are signed first');
  assert.equal(payload.questions.updated, 1);
  assert.deepEqual(payload.questions.signed, ['qb_moo_900']);
  assert.deepEqual(payload.questions.excluded.map(item => item.id), ['qb_moo_903', 'qb_moo_904']);
  assert.match(payload.questions.excluded[0].reason, /quality warning: Review the negative wording/);
  assert.match(payload.questions.excluded[1].reason, /correct answer is the longest option/);
  const bank = atomicBank(mock, 1);
  assert.equal(bank.items.find(item => item.id === 'qb_moo_900').status, 'attested');
  assert.equal(bank.items.find(item => item.id === 'qb_moo_903').status, 'draft', 'a warned question is never swept in');
  assert.equal(bank.items.find(item => item.id === 'qb_moo_904').status, 'draft', 'a length-cued question is never swept in');
});

test('a tie for longest is not a length cue (the ratchet counts only a UNIQUELY longest key)', async () => {
  const tied = uncuedDraft();
  // Keyed D padded to exactly the length of the longest distractor, A.
  const longest = tied.options.find(option => option.key === 'A').t.length;
  tied.options.find(option => option.key === 'D').t = 'Adjustment disorder'.padEnd(longest, '!');
  const mock = batchMock({ files: defaultFiles(makeBank([tied])) });
  const payload = await (await handlerWith(mock)(viewRequest({ view: 'batch', mode: 'baseline' }))).json();
  assert.deepEqual(payload.questions.sign.map(item => item.id), ['qb_moo_900']);
});

test('a question half that fails is reported beside the signed pages, never as a failed press', async () => {
  const mock = batchMock({
    files: defaultFiles(uncuedBank()),
    onRefUpdate: ({ attempt }) => attempt === 2 ? jsonResponse(500, { message: 'Synthetic ref failure.' }) : undefined,
  });
  const questionSnapshot = await baselineQuestionSnapshot(mock);
  const response = await handlerWith(mock)(batchPress({ mode: 'baseline', statement: BASELINE_STATEMENT, questionSnapshot }));
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.equal(payload.updated, 2);
  assert.equal(mock.putBodies[0].path, REVIEWED_PATH, 'the signed rows stand');
  assert.equal(payload.questions.updated, 0);
  assert.equal(typeof payload.questions.error.message, 'string');
});

test('a correction press re-signs a drifted page only when every change since its signature is named', async () => {
  // t_mood.md drifted; #773 changed it after signing and #700 on the signing day.
  let mock = changeHistoryMock();
  let payload = await (await handlerWith(mock)(batchPress({
    mode: 'correction', statement: CORRECTION_STATEMENT, corrections: ['pr:773'],
  }))).json();
  assert.equal(payload.updated, 0);
  assert.deepEqual(payload.excluded.map(item => item.slug), ['t_mood.md']);
  assert.match(payload.excluded[0].reason, /also changed by #700/);
  assert.equal(mock.putBodies.length, 0);

  mock = changeHistoryMock();
  payload = await (await handlerWith(mock)(batchPress({
    mode: 'correction', statement: CORRECTION_STATEMENT, corrections: ['pr:773', 'pr:700'],
  }))).json();
  assert.equal(payload.updated, 1);
  assert.deepEqual(payload.signed.map(item => [item.slug, item.was]), [['t_mood.md', 'drifted']]);
  assert.deepEqual(payload.excluded, [], 'the pending tool is not this press\'s business');
  assert.equal(Object.hasOwn(payload, 'questions'), false, 'a correction press never attests questions');
  const saved = savedJson(mock, 0);
  assert.equal(saved['t_mood.md'].contentHash, expectedDigest(mock.files, mock.sources, 't_mood.md'));
  assert.equal(saved['mse-tool'].status, 'pending');
  assert.match(mock.putBodies[0].body.message, /^attest: correction sign-off \(#773, #700\), 1 content item\(s\)/);
});

test('a correction press counts a change to the page\'s record, not only to its source files', async () => {
  // The record changed after signing (see changeHistoryMock), and topic_meta.json's history
  // since then names #801 — a correction the reviewer has not named.
  const mock = changeHistoryMock({
    history: {
      '01_Core/t_mood.md': [commitRecord(CHANGE_773_SHA, 'fix(content): findings (#773)', '2026-09-24T12:00:00Z')],
      [TOPIC_META_PATH]: [commitRecord('ab'.repeat(20), 'content: retire the videos (#801)', '2026-09-25T12:00:00Z')],
    },
  });
  const payload = await (await handlerWith(mock)(batchPress({
    mode: 'correction', statement: CORRECTION_STATEMENT, corrections: ['pr:773'],
  }))).json();
  assert.equal(payload.updated, 0);
  assert.match(payload.excluded[0].reason, /also changed by #801/);
});

test('?view=batch previews either press without reading a branch forward or writing', async () => {
  const mock = batchMock({ files: defaultFiles(uncuedBank()) });
  const response = await handlerWith(mock)(viewRequest({ view: 'batch', mode: 'baseline', exclude: 'mse-tool' }));
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.view, 'batch');
  assert.equal(payload.statement, BASELINE_STATEMENT);
  assert.deepEqual(payload.sign.map(item => item.slug), ['t_mood.md']);
  assert.deepEqual(payload.excluded.map(item => [item.slug, item.reason]), [['mse-tool', 'You left it out of this press.']]);
  assert.deepEqual(payload.questions.sign.map(item => item.id), ['qb_moo_900']);
  assert.equal(JSON.stringify(payload).includes('contentHash'), false, 'no hash reaches the browser');
  assert.equal(JSON.stringify(payload).includes(expectedDigest(mock.files, mock.sources, 't_mood.md')), false);
  assertReadOnly(mock);

  const correction = changeHistoryMock();
  const preview = await (await handlerWith(correction)(viewRequest({
    view: 'batch', mode: 'correction', corrections: 'pr:773,pr:700',
  }))).json();
  assert.equal(preview.statement, CORRECTION_STATEMENT);
  assert.deepEqual(preview.sign.map(item => item.slug), ['t_mood.md']);
  assert.equal(Object.hasOwn(preview, 'questions'), false);
  assertReadOnly(correction);

  await expectError(await handlerWith(batchMock())(viewRequest({ view: 'batch', mode: 'correction' })),
    { status: 400, code: 'batch.invalid_corrections' });
});

/* Fingerprint v2 — `clinicalHash` (ruling 2026-09-26: a change to a page's citations that
   leaves its clinical claims unchanged keeps the signature). What is pinned: a citation-only
   edit keeps a clinically signed row reviewed AND flags it; a clinical edit still voids it; a
   source that cannot be read is "could not check", never either verdict; every signature
   records a clinicalHash from today's text or none at all (never an older one); a baseline
   gives already-signed, unchanged pages a clinicalHash without re-signing them. */

const MOOD_WITH_CITATIONS = Buffer.from(
  '# Mood Disorders\n\nSynthetic page source [1] (Smith et al., 2020).\n\n'
    + '## References\n1. Smith J. Mood. J Synth. 2020;1:1. doi:10.1000/synthetic\n',
  'utf8',
);
const MOOD_CLAIM_EDIT = Buffer.from('# Mood Disorders\n\nSynthetic page source, revised.\n', 'utf8');

function clinicallySignedFiles() {
  const files = boundFiles();
  files[REVIEWED_PATH].json['t_mood.md'].clinicalHash = expectedClinicalDigest(
    files, defaultSources(), 't_mood.md');
  return files;
}

test('a citation-only edit keeps a clinically signed page reviewed, and says its citations changed', async () => {
  const files = clinicallySignedFiles();
  const mock = batchMock({ files, sources: { ...defaultSources(), '01_Core/t_mood.md': MOOD_WITH_CITATIONS } });
  const payload = await (await handlerWith(mock)(apiRequest('GET'))).json();
  const item = payload.items.find(entry => entry.slug === 't_mood.md');
  assert.equal(item.status, 'reviewed', 'the signature stands');
  assert.equal(Object.hasOwn(item, 'stale'), false);
  assert.equal(item.citationsChanged, true, 'and the change is shown, not hidden');
  assert.equal(item.reason, '');
  assert.equal(JSON.stringify(payload).includes('clinicalHash'), false, 'no hash reaches the browser');
  assert.equal(mock.putBodies.length, 0, 'a read never writes');
});

test('a clinical edit voids a clinically signed page exactly as before', async () => {
  const files = clinicallySignedFiles();
  const mock = batchMock({ files, sources: { ...defaultSources(), '01_Core/t_mood.md': MOOD_CLAIM_EDIT } });
  const item = (await (await handlerWith(mock)(apiRequest('GET'))).json())
    .items.find(entry => entry.slug === 't_mood.md');
  assert.equal(item.status, 'unreviewed');
  assert.equal(item.stale, true);
  assert.equal(Object.hasOwn(item, 'citationsChanged'), false);
  assert.match(item.reason, /^Content changed since faculty review on 2026-07-01/);
});

test('a page whose source cannot be read for the clinical check is "could not check", never clean or drifted', async () => {
  const files = clinicallySignedFiles();
  // createGithubMock serves no page bytes, so the clinical read fails. Bytes no other test
  // uses: the clinical cache is keyed by blob sha, and a hit would need no read at all.
  const unseen = Buffer.from('# Mood Disorders\n\nSynthetic page source [9].\n', 'utf8');
  const mock = createGithubMock({ files, sources: { ...defaultSources(), '01_Core/t_mood.md': unseen } });
  const item = (await (await handlerWith(mock)(apiRequest('GET'))).json())
    .items.find(entry => entry.slug === 't_mood.md');
  assert.equal(item.stale, true, 'not reported clean');
  assert.equal(item.status, 'reviewed', 'not reported drifted either');
  assert.doesNotMatch(item.reason, /^Content changed/);
  assert.equal(Object.hasOwn(item, 'citationsChanged'), false);
});

test('a row without a clinicalHash is v1-only: a citation-only edit still voids it', async () => {
  const files = boundFiles();
  const mock = batchMock({ files, sources: { ...defaultSources(), '01_Core/t_mood.md': MOOD_WITH_CITATIONS } });
  const item = (await (await handlerWith(mock)(apiRequest('GET'))).json())
    .items.find(entry => entry.slug === 't_mood.md');
  assert.equal(item.status, 'unreviewed');
  assert.equal(item.stale, true);
  const pageReads = mock.calls.filter(call => call.path === '01_Core/t_mood.md');
  assert.equal(pageReads.length, 0, 'no clinicalHash, no page read: the v1 path stays one tree call');
});

test('signing a page records its clinical fingerprint from today\'s text', async () => {
  const files = boundFiles();
  files[REVIEWED_PATH].json['t_mood.md'].clinicalHash = 'e'.repeat(40);
  const sources = { ...defaultSources(), '01_Core/t_mood.md': MOOD_CLAIM_EDIT };
  const mock = batchMock({ files, sources });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 't_mood.md': true } },
  }));
  assert.equal(response.status, 200);
  const record = savedJson(mock, 0)['t_mood.md'];
  assert.equal(record.contentHash, expectedDigest(files, sources, 't_mood.md'));
  assert.equal(record.clinicalHash, expectedClinicalDigest(files, sources, 't_mood.md'));
});

test('a signature whose page cannot be read is recorded v1-only, never with an older clinicalHash', async () => {
  const files = boundFiles();
  files[REVIEWED_PATH].json['t_mood.md'].clinicalHash = 'e'.repeat(40);
  // Bytes no other test uses, so the blob-sha cache cannot answer for the unreadable page.
  const unseen = Buffer.from('# Mood Disorders\n\nAnother synthetic revision.\n', 'utf8');
  const mock = createGithubMock({ files, sources: { ...defaultSources(), '01_Core/t_mood.md': unseen } });
  const response = await handlerWith(mock)(apiRequest('POST', {
    body: { target: 'content', changes: { 't_mood.md': true } },
  }));
  assert.equal(response.status, 200, 'the press still succeeds');
  const saved = JSON.parse(Buffer.from(mock.putBodies[0].body.content, 'base64').toString('utf8'));
  assert.equal(Object.hasOwn(saved['t_mood.md'], 'clinicalHash'), false,
    'a clinicalHash describing the previous signature\'s text must not survive a new one');
});

test('a baseline gives already-signed unchanged pages a clinicalHash without re-signing them', async () => {
  const files = boundFiles();
  const signedAt = files[REVIEWED_PATH].json['t_mood.md'].at;
  const mock = batchMock({ files });
  const response = await handlerWith(mock)(batchPress({
    mode: 'baseline', statement: BASELINE_STATEMENT, questions: false,
  }));
  const payload = await response.json();
  assert.equal(response.status, 200, JSON.stringify(payload));
  assert.deepEqual(payload.signed.map(item => item.slug), ['mse-tool'], 't_mood.md is bound: not re-signed');
  const saved = savedJson(mock, 0);
  assert.equal(saved['t_mood.md'].at, signedAt, 'its signature date is untouched');
  assert.equal(saved['t_mood.md'].by, 'Synthetic Reviewer');
  assert.equal(saved['t_mood.md'].contentHash, files[REVIEWED_PATH].json['t_mood.md'].contentHash);
  assert.equal(saved['t_mood.md'].clinicalHash, expectedClinicalDigest(files, mock.sources, 't_mood.md'));
  assert.match(mock.putBodies[0].body.message, /Clinical fingerprint recorded for 1 already-signed page/);
  assert.equal(payload.fingerprinted, 1, 'the receipt can say so');
});

test('a baseline does not offer a clinically bound page for signing again', async () => {
  const files = clinicallySignedFiles();
  const mock = batchMock({ files, sources: { ...defaultSources(), '01_Core/t_mood.md': MOOD_WITH_CITATIONS } });
  const preview = await (await handlerWith(mock)(viewRequest({ view: 'batch', mode: 'baseline' }))).json();
  assert.deepEqual(preview.sign.map(item => item.slug), ['mse-tool']);
  assert.equal(preview.excluded.some(item => item.slug === 't_mood.md'), false);
});

/* Coming from main (2026-09-29): `?view=incoming` names signed pages the base branch changed
   since the attestation branch split off. The queue reads the branch, so while it carries
   unmerged sign-offs those pages look current here although main already counts them pending,
   and a signature waiting in the review request can land outdated (#895 re-signed review.html
   at its text from before #892). Pinned here: the view is read-only; it compares the branch
   AGAINST main (not the reverse), reads history on main and sources from main's listing; only
   commits the branch lacks count; a merge-commit PR is named by the PR GitHub says merged it; a
   changed page is never dropped; and anything GitHub could not fully answer is reported partial. */

const INCOMING_A_SHA = 'a1'.repeat(20); // content commit of a merge-commit PR: no PR in its message
const INCOMING_B_SHA = 'b2'.repeat(20); // squash commit naming its PR, touching topic_meta.json
const PRE_SPLIT_SHA = 'c3'.repeat(20); // older history of the same file, already on the branch
const SPLIT_SHA = 'd4'.repeat(20);
const INCOMING_COMPARE_PATH = `/repos/synthetic/faculty-console/compare/${encodeURIComponent(ATTEST_BRANCH)}...${BASE_BRANCH}`;
const OLDEST_INCOMING = '2026-09-28T16:00:00Z';

function incomingMock({ splitRow, splitUnreadable = false, comparison, history } = {}) {
  const files = defaultFiles();
  const changedMeta = clone(files[TOPIC_META_PATH].json);
  changedMeta['t_mood.md'].shelfBlueprint = ['mood-disorders', 'bipolar'];
  const splitReviewed = clone(files[REVIEWED_PATH].json);
  if (splitRow) splitReviewed['t_mood.md'] = splitRow;
  // A listing read from anywhere but main maps t_mood.md to a file nothing changed.
  const staleShipped = clone(files[SHIPPED_PAGES_PATH].json);
  staleShipped.pages = staleShipped.pages.map(page => (page.slug === 't_mood.md' ? { ...page, source: 'elsewhere/t_mood.md' } : page));
  const since = [];
  const mock = createGithubMock({
    files,
    beforeRequest: (call) => {
      if (call.method !== 'GET') return undefined;
      const url = new URL(call.url);
      if (url.pathname.includes('/compare/')) {
        if (url.pathname !== INCOMING_COMPARE_PATH) return jsonResponse(404, { message: 'Wrong comparison.' });
        return jsonResponse(200, comparison || {
          ahead_by: 2,
          behind_by: 1,
          merge_base_commit: { sha: SPLIT_SHA },
          commits: [
            { sha: INCOMING_A_SHA, commit: { committer: { date: OLDEST_INCOMING } } },
            { sha: INCOMING_B_SHA, commit: { committer: { date: '2026-09-29T15:00:00Z' } } },
          ],
          files: [{ filename: '01_Core/t_mood.md' }, { filename: TOPIC_META_PATH }, { filename: 'README.md' }],
        });
      }
      if (url.pathname === `/repos/synthetic/faculty-console/commits/${INCOMING_A_SHA}/pulls`) {
        return jsonResponse(200, [
          { number: 17, title: 'Unmerged draft', merged_at: null, base: { ref: BASE_BRANCH } },
          { number: 892, title: 'Four communication cases', merged_at: '2026-09-29T23:53:23Z',
            html_url: 'https://github.com/synthetic/faculty-console/pull/892', base: { ref: BASE_BRANCH } },
        ]);
      }
      if (url.pathname.endsWith('/pulls') && url.pathname.includes('/commits/')) return jsonResponse(200, []);
      if (url.pathname === '/repos/synthetic/faculty-console/commits') {
        if (url.searchParams.get('sha') !== BASE_BRANCH) return jsonResponse(200, []);
        since.push(url.searchParams.get('since'));
        const path = url.searchParams.get('path');
        const table = history || {
          '01_Core/t_mood.md': [
            commitRecord(INCOMING_A_SHA, 'content(WP-I): four approved communication cases', OLDEST_INCOMING),
            commitRecord(PRE_SPLIT_SHA, 'older wording', '2026-07-01T09:00:00Z'),
          ],
          [TOPIC_META_PATH]: [commitRecord(INCOMING_B_SHA, 'qbank: five warnings (#891)', '2026-09-29T15:00:00Z')],
        };
        return jsonResponse(200, table[path] || []);
      }
      const ref = url.searchParams.get('ref');
      if (call.path === REVIEWED_PATH && ref === SPLIT_SHA) {
        if (splitUnreadable) return jsonResponse(404, { message: 'Synthetic file not found.' });
        return jsonResponse(200, contentsObject(`${JSON.stringify(splitReviewed, null, 2)}\n`));
      }
      if (call.path === SHIPPED_PAGES_PATH && ref !== BASE_BRANCH) {
        return jsonResponse(200, contentsObject(`${JSON.stringify(staleShipped, null, 2)}\n`));
      }
      // main AND the branch head carry the changed record; only the split carries the old one,
      // so comparing the branch head with main would miss the change.
      if (call.path === TOPIC_META_PATH && ref !== SPLIT_SHA) {
        return jsonResponse(200, contentsObject(`${JSON.stringify(changedMeta, null, 2)}\n`));
      }
      return undefined;
    },
  });
  mock.since = since;
  return mock;
}

test('?view=incoming groups signed pages main changed since the split by the PR that changed them', async () => {
  const mock = incomingMock();
  const response = await handlerWith(mock, ISOLATED_ENV)(viewRequest({ view: 'incoming' }));
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.view, 'incoming');
  assert.equal(payload.branch, ATTEST_BRANCH);
  assert.equal(payload.baseBranch, BASE_BRANCH);
  assert.equal(payload.behindBy, 2);
  assert.equal(payload.partial, false);
  assert.deepEqual(payload.unchecked, []);
  assert.deepEqual(payload.unattributed, []);
  // The PR's merge time orders the groups (newest first), not its commits' authoring time.
  assert.deepEqual(payload.groups.map(group => [group.id, group.slugs]), [
    ['pr:892', ['t_mood.md']],
    ['pr:891', ['t_mood.md']],
  ]);
  assert.equal(payload.groups[0].title, 'Four communication cases',
    'a merge-commit PR is named by the PR GitHub says merged it, not by an unmerged one');
  assert.deepEqual(payload.pages['t_mood.md'],
    { title: 'Mood Disorders', kind: 'page', inRollingPr: false, recordChanged: true });
  assert.equal(payload.pages['mse-tool'], undefined, 'a page awaiting review is not a signed page');
  assert.equal(JSON.stringify(payload).includes(PRE_SPLIT_SHA), false,
    'history the branch already has never counts as coming');
  assert.ok(mock.since.length > 0 && mock.since.every(value => value === OLDEST_INCOMING),
    'every history read is bounded by the oldest compared commit');
  assertReadOnly(mock);
});

test('?view=incoming says when a signature waiting in the review request is already outdated', async () => {
  const mock = incomingMock({
    splitRow: { status: 'pending', at: '2026-06-01', by: 'Pending faculty review',
      risk: { kind: 'clinical', level: 'high' }, reason: 'Synthetic review is pending' },
  });
  const payload = await (await handlerWith(mock, ISOLATED_ENV)(viewRequest({ view: 'incoming' }))).json();
  assert.equal(payload.pages['t_mood.md'].inRollingPr, true);
  assertReadOnly(mock);
});

test('?view=incoming says it cannot tell, rather than guessing, when the split row is unreadable', async () => {
  const mock = incomingMock({ splitUnreadable: true });
  const payload = await (await handlerWith(mock, ISOLATED_ENV)(viewRequest({ view: 'incoming' }))).json();
  assert.equal(payload.pages['t_mood.md'].inRollingPr, null);
});

test('?view=incoming lists a changed page even when no commit can be named for it', async () => {
  const mock = incomingMock({
    comparison: {
      ahead_by: 1,
      merge_base_commit: { sha: SPLIT_SHA },
      commits: [{ sha: INCOMING_A_SHA, commit: { committer: { date: OLDEST_INCOMING } } }],
      files: [{ filename: '01_Core/t_mood.md' }],
    },
    history: {},
  });
  const payload = await (await handlerWith(mock, ISOLATED_ENV)(viewRequest({ view: 'incoming' }))).json();
  assert.deepEqual(payload.groups, []);
  assert.deepEqual(payload.unattributed, ['t_mood.md'], 'changed on main, so listed, never dropped');
  assert.ok(payload.pages['t_mood.md']);
});

test('?view=incoming reports a history GitHub may have cut short as unchecked, not clean', async () => {
  const full = Array.from({ length: 100 }, (_, index) => commitRecord(
    index.toString(16).padStart(2, '0').repeat(20), `edit ${index}`, '2026-09-29T00:00:00Z'));
  const mock = incomingMock({ history: { '01_Core/t_mood.md': full } });
  const payload = await (await handlerWith(mock, ISOLATED_ENV)(viewRequest({ view: 'incoming' }))).json();
  assert.equal(payload.partial, true);
  assert.deepEqual(payload.unchecked, ['t_mood.md']);
  assert.equal(payload.pages['t_mood.md'], undefined);
});

test('?view=incoming asks GitHub nothing when the console reads the base branch itself', async () => {
  const mock = incomingMock();
  const payload = await (await handlerWith(mock)(viewRequest({ view: 'incoming' }))).json();
  assert.equal(payload.behindBy, 0);
  assert.deepEqual(payload.groups, []);
  assert.deepEqual(payload.pages, {});
  assert.equal(mock.calls.some(call => call.url.includes('/compare/')), false);
});

test('?view=incoming is empty, not an error, when the branch is not behind', async () => {
  const mock = incomingMock({ comparison: { ahead_by: 0, behind_by: 1, commits: [], files: [] } });
  const payload = await (await handlerWith(mock, ISOLATED_ENV)(viewRequest({ view: 'incoming' }))).json();
  assert.equal(payload.behindBy, 0);
  assert.deepEqual(payload.groups, []);
  assert.equal(mock.calls.some(call => new URL(call.url).pathname.endsWith('/commits')), false,
    'no file history is read when nothing is coming');
});

test('?view=incoming reports a comparison GitHub truncated as partial, never as complete', async () => {
  const mock = incomingMock({
    comparison: {
      ahead_by: 400,
      merge_base_commit: { sha: SPLIT_SHA },
      commits: [{ sha: INCOMING_A_SHA, commit: { committer: { date: OLDEST_INCOMING } } }],
      files: [{ filename: '01_Core/t_mood.md' }],
    },
  });
  const payload = await (await handlerWith(mock, ISOLATED_ENV)(viewRequest({ view: 'incoming' }))).json();
  assert.equal(payload.partial, true);
  assert.deepEqual(payload.groups.map(group => group.id), ['pr:892']);
});

test('?view=incoming needs the faculty key like every other view', async () => {
  const mock = incomingMock();
  const response = await handlerWith(mock, ISOLATED_ENV)(viewRequest({ view: 'incoming' }, { key: null }));
  assert.equal(response.status, 401);
  assert.equal(mock.calls.length, 0, 'nothing is read for an unauthenticated request');
});

/* The pre-press forecast (2026-09-30): `?view=batch` also returns, per page, the facts the
   console needs to say before the click whether the review request will pass
   `check_attestation_hashes.py --strict`. The server RUNS that rule: the rows the request changes
   are touched_slugs as the merge sees them (the parity test below runs the Python original), and
   each signature is checked against the page's fingerprint at main's head -- where the merge's
   text comes from -- with the same functions a press signs with, the clinical fingerprint
   included. Pinned here: a signature drifted on the branch (tick to fix); a page main changed
   after the request was made (no tick fixes it -- the #895 path); a citation-only change on main
   (no false alarm); a ticked page main has a newer version of; a row main also changed (a merge
   conflict); a branch with nothing of its own; every failed read `unknown`, never clean;
   read-only, and no hash in the payload. */

const MAIN_HEAD_SHA = 'f5'.repeat(20);
const OWN_COMPARE_PATH = `/repos/synthetic/faculty-console/compare/${BASE_BRANCH}...${encodeURIComponent(ATTEST_BRANCH)}`;
const MOOD_V2 = Buffer.from('# Mood Disorders\n\nSynthetic page source, corrected.\n', 'utf8');
const MOOD_V2_CITED = Buffer.from('# Mood Disorders\n\nSynthetic page source, corrected (Smith et al., 2020).\n', 'utf8');
const MSE_V2 = Buffer.from('<!doctype html>\n<title>MSE, revised</title>\n', 'utf8');

function forecastRow(status, extra = {}) {
  return status === 'reviewed'
    ? { status, at: '2026-09-29', by: 'Synthetic Reviewer', risk: { kind: 'clinical', level: 'high' }, ...extra }
    : { status, at: '2026-07-02', by: 'Pending faculty review', risk: { kind: 'clinical', level: 'high' }, reason: 'Synthetic.', ...extra };
}

/* The branch at BRANCH_HEAD_SHA carries `branchSources`; main at MAIN_HEAD_SHA carries
   `mainSources`. t_mood.md is signed in the request (main's row is pending) with `signedAgainst`'s
   fingerprint. Everything else falls through to the shared mock. */
function forecastMock({
  comparison, baseRows, splitRows, splitUnreadable = false, compareFails = false, mainTreeFails = false,
  branchSources = { ...defaultSources(), '01_Core/t_mood.md': MOOD_V2 },
  mainSources = branchSources,
  signedAgainst = defaultSources(),
  clinicalAgainst = null,
  mainMeta = null,
  mainRawFails = false,
  mainShipped = null,
  ownFiles = [REVIEWED_PATH],
  branchMeta = null,
  shipBank = false,
  splitSources = null,
} = {}) {
  const files = defaultFiles();
  if (branchMeta) files[TOPIC_META_PATH].json = branchMeta;
  if (shipBank) {
    files[SHIPPED_PAGES_PATH].json.pages.push({ slug: 'qbank-tool', kind: 'tool', sites: ['ms3'], title: 'Question Bank',
      source: '04_Assessment/qbank.html', extraSources: [QBANK_PATH], producer: 'site_manifest' });
    // Signed in the open request (pending on main). A bank-bearing tool is never in a baseline
    // press (2026-10-05, bank review), so it reaches the forecast as a row the request carries.
    files[REVIEWED_PATH].json['qbank-tool'] = forecastRow('reviewed', { contentHash: 'e'.repeat(40) });
  }
  files[REVIEWED_PATH].json['t_mood.md'] = forecastRow('reviewed', {
    contentHash: expectedDigest(files, signedAgainst, 't_mood.md'),
    ...(clinicalAgainst ? { clinicalHash: expectedClinicalDigest(files, clinicalAgainst, 't_mood.md') } : {}),
  });
  const branchRows = files[REVIEWED_PATH].json;
  const base = baseRows || {
    ...clone(branchRows),
    't_mood.md': forecastRow('pending'),
    ...(shipBank ? { 'qbank-tool': forecastRow('pending') } : {}),
  };
  const split = splitRows || base;
  const serve = value => jsonResponse(200, contentsObject(`${JSON.stringify(value, null, 2)}\n`));
  const mock = createGithubMock({
    files,
    sources: branchSources,
    beforeRequest: (call) => {
      if (call.method !== 'GET') return undefined;
      if (call.git === `ref/heads/${ATTEST_BRANCH}`) return jsonResponse(200, { object: { type: 'commit', sha: BRANCH_HEAD_SHA } });
      if (call.git === `ref/heads/${BASE_BRANCH}`) return jsonResponse(200, { object: { type: 'commit', sha: MAIN_HEAD_SHA } });
      if (call.git === `trees/${MAIN_HEAD_SHA}`) {
        if (mainTreeFails) return jsonResponse(500, { message: 'Synthetic tree failure.' });
        return jsonResponse(200, {
          sha: MAIN_HEAD_SHA,
          truncated: false,
          tree: Object.entries(mainSources).map(([path, bytes]) => ({ path, mode: '100644', type: 'blob', sha: blobShaOf(bytes), size: bytes.byteLength })),
        });
      }
      const url = new URL(call.url);
      if (url.pathname.includes('/compare/')) {
        if (compareFails) return jsonResponse(500, { message: 'Synthetic outage.' });
        if (url.pathname === OWN_COMPARE_PATH) return jsonResponse(200, { files: ownFiles.map(filename => ({ filename })) });
        if (url.pathname !== INCOMING_COMPARE_PATH) return jsonResponse(404, { message: 'Wrong comparison.' });
        return jsonResponse(200, comparison || {
          ahead_by: 0, behind_by: 1, merge_base_commit: { sha: SPLIT_SHA }, commits: [], files: [],
        });
      }
      const ref = url.searchParams.get('ref');
      const main = ref === MAIN_HEAD_SHA;
      if (splitSources && ref === SPLIT_SHA && Object.hasOwn(splitSources, call.path)) {
        return jsonResponse(200, contentsObject(splitSources[call.path]));
      }
      if (Object.hasOwn(branchSources, call.path) || Object.hasOwn(mainSources, call.path)) {
        if (main && mainRawFails) return jsonResponse(500, { message: 'Synthetic read failure.' });
        const bytes = main ? mainSources[call.path] : branchSources[call.path];
        return bytes ? jsonResponse(200, contentsObject(bytes)) : jsonResponse(404, { message: 'Synthetic file not found.' });
      }
      if (call.path === REVIEWED_PATH && (ref === BASE_BRANCH || main)) return serve(base);
      if (call.path === REVIEWED_PATH && ref === SPLIT_SHA) {
        return splitUnreadable ? jsonResponse(404, { message: 'Synthetic file not found.' }) : serve(split);
      }
      if (call.path === TOPIC_META_PATH && main && mainMeta) return serve(mainMeta);
      // `branchMeta` is the branch's own edit: the split and main still carry the original record.
      if (call.path === TOPIC_META_PATH && branchMeta && (main || ref === SPLIT_SHA)) return serve(defaultFiles()[TOPIC_META_PATH].json);
      if (call.path === SHIPPED_PAGES_PATH && main && mainShipped) return serve(mainShipped);
      return undefined;
    },
  });
  return mock;
}

const BEHIND = {
  ahead_by: 1,
  behind_by: 2,
  merge_base_commit: { sha: SPLIT_SHA },
  commits: [{ sha: INCOMING_A_SHA, commit: { committer: { date: OLDEST_INCOMING } } }],
  files: [{ filename: '01_Core/t_mood.md' }],
};

async function forecastOf(mock, env = ISOLATED_ENV) {
  const response = await handlerWith(mock, env)(viewRequest({ view: 'batch', mode: 'baseline' }));
  assert.equal(response.status, 200);
  return response.json();
}

test('?view=batch: a signature drifted on the branch is refused as it stands, and re-signing it fixes it', async () => {
  const mock = forecastMock();
  const { forecast, sign } = await forecastOf(mock);
  assert.deepEqual(forecast.signedInRequest, ['t_mood.md']);
  assert.equal(forecast.partial, false);
  assert.deepEqual(forecast.pages['t_mood.md'], { title: 'Mood Disorders', inRequest: true, okNow: false, resignOk: true, rowChangedOnMain: false });
  assert.deepEqual(forecast.pages['mse-tool'], { title: 'Mental Status Examination', inRequest: false, okNow: true, resignOk: true, rowChangedOnMain: false });
  assert.deepEqual(sign.map(item => item.slug).sort(), ['mse-tool', 't_mood.md'], 'the forecast changes no plan');
  assertReadOnly(mock);
});

test('THE #895 PATH: main changed a page after the request signed it -- no re-sign on the branch can fix it', async () => {
  // Signed in the request against the branch's text, which is still current on the branch.
  const mock = forecastMock({ comparison: BEHIND, signedAgainst: { ...defaultSources(), '01_Core/t_mood.md': MOOD_V2 },
    mainSources: { ...defaultSources(), '01_Core/t_mood.md': Buffer.from('# Mood Disorders\n\nMain rewrote this.\n') } });
  const { forecast } = await forecastOf(mock);
  assert.deepEqual(forecast.pages['t_mood.md'], { title: 'Mood Disorders', inRequest: true, okNow: false, resignOk: false, rowChangedOnMain: false });
});

test('a citation-only change on main keeps a signature that carries the clinical fingerprint (no false alarm)', async () => {
  const branchSources = { ...defaultSources(), '01_Core/t_mood.md': MOOD_V2 };
  const mock = forecastMock({ comparison: BEHIND, branchSources, signedAgainst: branchSources, clinicalAgainst: branchSources,
    mainSources: { ...defaultSources(), '01_Core/t_mood.md': MOOD_V2_CITED } });
  const { forecast } = await forecastOf(mock);
  assert.equal(forecast.pages['t_mood.md'].okNow, true, 'bound by its clinical fingerprint at main');
  assert.equal(forecast.pages['t_mood.md'].resignOk, true, 're-signing the branch copy binds main\'s clinical text too');
});

test('a page never signed that main has a newer version of: signing the branch copy would be refused', async () => {
  const mock = forecastMock({ comparison: BEHIND, mainSources: { ...defaultSources(), '01_Core/t_mood.md': MOOD_V2, '04_Assessment/mse.html': MSE_V2 } });
  const { forecast } = await forecastOf(mock);
  assert.deepEqual(forecast.pages['mse-tool'], { title: 'Mental Status Examination', inRequest: false, okNow: true, resignOk: false, rowChangedOnMain: false });
});

test('a row main also changed since the split is a merge conflict; a row only main changed is not the request\'s', async () => {
  const files = defaultFiles();
  const split = { ...clone(files[REVIEWED_PATH].json), 't_mood.md': forecastRow('pending') };
  // shelf.md was signed before the split; main demoted it since (an honest content edit); the
  // branch never touched it, so the merge takes main's row and the request does not sign it.
  split['shelf.md'] = forecastRow('reviewed', { contentHash: 'a'.repeat(40) });
  const base = { ...clone(split), 't_mood.md': forecastRow('pending', { reason: 'Main reworded the reason.' }),
    'mse-tool': forecastRow('pending', { reason: 'Only main changed this.' }), 'shelf.md': forecastRow('pending') };
  const mock = forecastMock({ comparison: BEHIND, baseRows: base, splitRows: split });
  mock.files[REVIEWED_PATH].json['shelf.md'] = clone(split['shelf.md']);
  const { forecast } = await forecastOf(mock);
  assert.deepEqual(forecast.signedInRequest, ['t_mood.md'], 'mse-tool and shelf.md: the merge takes main\'s row');
  // Whole rows, as git sees lines: main reworded t_mood.md's reason while the branch signed it,
  // and main changed mse-tool's row, which this press would rewrite if ticked.
  assert.equal(forecast.pages['t_mood.md'].rowChangedOnMain, true);
  assert.equal(forecast.pages['mse-tool'].rowChangedOnMain, true);
  const quiet = await forecastOf(forecastMock({ comparison: BEHIND, baseRows: split, splitRows: split }));
  assert.equal(quiet.forecast.pages['t_mood.md'].rowChangedOnMain, false);
});

test('a branch identical to main is forecast normally (the press signs main\'s text)', async () => {
  const { forecast } = await forecastOf(forecastMock({ comparison: { ahead_by: 0, behind_by: 0, merge_base_commit: { sha: SPLIT_SHA }, commits: [], files: [] } }));
  assert.equal(forecast.catchesUp, undefined);
  assert.equal(forecast.pages['mse-tool'].resignOk, true);
});

test('a page whose inputs the branch itself changed is unknown: the merge text is not main\'s', async () => {
  const own = await forecastOf(forecastMock({ comparison: BEHIND, ownFiles: [REVIEWED_PATH, '01_Core/t_mood.md'] }));
  assert.equal(own.forecast.pages['t_mood.md'].okNow, null);
  assert.equal(own.forecast.pages['t_mood.md'].resignOk, null);
  assert.equal(own.forecast.pages['mse-tool'].resignOk, true, 'a page the branch did not touch is still forecast');
  const meta = clone(defaultFiles()[TOPIC_META_PATH].json);
  meta['t_mood.md'].shelfBlueprint = ['branch-only-edit'];
  const record = await forecastOf(forecastMock({ comparison: BEHIND, ownFiles: [REVIEWED_PATH, TOPIC_META_PATH], branchMeta: meta }));
  assert.equal(record.forecast.pages['t_mood.md'].okNow, null, 'a record the branch rewrote beyond its sign-off');
  const signOnly = clone(defaultFiles()[TOPIC_META_PATH].json);
  signOnly['t_mood.md'].facultyReview = { status: 'reviewed', reviewer: 'Joshua Moss, MD', lastReviewed: '2026-09-30' };
  const fine = await forecastOf(forecastMock({ comparison: BEHIND, ownFiles: [REVIEWED_PATH, TOPIC_META_PATH], branchMeta: signOnly }));
  assert.equal(fine.forecast.pages['t_mood.md'].resignOk, true, 'a facultyReview line is a sign-off write, not content');
});

test('a branch with nothing of its own says the press will catch up first, and reads nothing more', async () => {
  const mock = forecastMock({ comparison: { ...BEHIND, behind_by: 0 } });
  const { forecast } = await forecastOf(mock);
  assert.equal(forecast.catchesUp, true);
  assert.equal(forecast.behindBy, 1);
  assert.deepEqual(forecast.pages, {});
  assert.equal(mock.calls.some(call => call.git === `trees/${MAIN_HEAD_SHA}`), false);
});

test('every read the forecast could not finish makes it unknown or partial, never clean', async () => {
  const lost = await forecastOf(forecastMock({ compareFails: true }));
  assert.deepEqual(lost.forecast, { reviewRequest: true, baseBranch: BASE_BRANCH, unknown: true });
  assert.ok(lost.sign.length > 0, 'a failed forecast never costs the preview');
  const noTree = await forecastOf(forecastMock({ mainTreeFails: true }));
  assert.equal(noTree.forecast.unknown, true, 'no fingerprint at main, no forecast');
  const noSplit = await forecastOf(forecastMock({ comparison: BEHIND, splitUnreadable: true }));
  assert.equal(noSplit.forecast.partial, true);
  assert.deepEqual(noSplit.forecast.signedInRequest, ['t_mood.md'], 'falls back to the difference from main');
  const gone = await forecastOf(forecastMock({ comparison: BEHIND, mainSources: { '04_Assessment/mse.html': defaultSources()['04_Assessment/mse.html'] } }));
  assert.equal(gone.forecast.pages['t_mood.md'].okNow, null, 'a page main no longer has a source for cannot be checked');
  assert.equal(gone.forecast.pages['t_mood.md'].resignOk, null);
});

test('the question bank: statuses the request attested are not content; a bank the branch rewrote is unknown', async () => {
  const bankBytes = bank => Buffer.from(`${JSON.stringify(bank, null, 2)}\n`, 'utf8');
  const original = makeBank([validItem(), validItem({ id: 'qb_moo_901', stem: stems[1] })]);
  const attested = clone(original);
  attested.items[0].status = 'attested';
  const mainAdded = makeBank([...clone(original).items, validItem({ id: 'qb_moo_903', stem: stems[2] })]);
  const withBank = bank => ({ ...defaultSources(), '01_Core/t_mood.md': MOOD_V2,
    '04_Assessment/qbank.html': Buffer.from('<!doctype html>\n<title>Question bank</title>\n', 'utf8'), [QBANK_PATH]: bankBytes(bank) });
  const run = branchBank => forecastOf(forecastMock({ comparison: BEHIND, shipBank: true, ownFiles: [REVIEWED_PATH, QBANK_PATH],
    branchSources: withBank(branchBank), mainSources: withBank(mainAdded), splitSources: withBank(original) }));
  // The request only attested a question (a status: governance, not content); main added one.
  const statusOnly = await run(attested);
  assert.ok(statusOnly.forecast.pages['qbank-tool'], 'the bank page is forecast');
  assert.equal(statusOnly.forecast.pages['qbank-tool'].resignOk, false, 'main has a newer bank: said, not unknown');
  // The branch itself rewrote a stem: the merge's bank is neither main's nor the branch's.
  const rewritten = clone(attested);
  rewritten.items[1].stem = stems[0];
  const own = await run(rewritten);
  assert.equal(own.forecast.pages['qbank-tool'].resignOk, null);
  assert.equal(own.forecast.pages['qbank-tool'].okNow, null);
  assert.equal(own.forecast.pages['mse-tool'].resignOk, true, 'pages without the bank are still forecast');
});

test("a cut-off list of the branch's own files makes the whole forecast unknown", async () => {
  const many = [REVIEWED_PATH, ...Array.from({ length: 299 }, (_, index) => `zz/generated-${index}.txt`)];
  const { forecast, sign } = await forecastOf(forecastMock({ comparison: BEHIND, ownFiles: many }));
  assert.deepEqual(forecast, { reviewRequest: true, baseBranch: BASE_BRANCH, unknown: true });
  assert.ok(sign.length > 0);
});

test('with no isolated attestation branch there is no review request to forecast', async () => {
  const mock = batchMock();
  const payload = await (await handlerWith(mock)(viewRequest({ view: 'batch', mode: 'baseline' }))).json();
  assert.deepEqual(payload.forecast, { reviewRequest: false });
  assert.equal(mock.calls.some(call => new URL(call.url).pathname.includes('/compare/')), false);
});

test('the forecast sends page names and yes/no only: no hash reaches the browser', async () => {
  const mock = forecastMock({ comparison: BEHIND });
  const payload = await forecastOf(mock);
  const stored = mock.files[REVIEWED_PATH].json['t_mood.md'].contentHash;
  assert.equal(JSON.stringify(payload).includes(stored), false);
  assert.equal(/[0-9a-f]{40}/.test(JSON.stringify(payload.forecast)), false);
  assertReadOnly(mock);
});

test('the rows the forecast counts as the request\'s are exactly check_attestation_hashes.touched_slugs', async () => {
  const mock = forecastMock();
  const head = mock.files[REVIEWED_PATH].json;
  head['a.md'] = forecastRow('reviewed', { contentHash: '1'.repeat(40) });
  head['b.md'] = forecastRow('reviewed', { contentHash: '2'.repeat(40), clinicalHash: '3'.repeat(40) });
  head['c.md'] = forecastRow('reviewed', { contentHash: '4'.repeat(40) });
  head['d.md'] = forecastRow('pending');
  const base = clone(head);
  base['t_mood.md'] = forecastRow('pending');                          // status differs
  base['a.md'] = { ...head['a.md'], contentHash: '9'.repeat(40) };     // hash differs
  base['b.md'] = { ...head['b.md'], clinicalHash: '8'.repeat(40), at: '2026-01-01', by: 'Someone' }; // other fields only
  delete base['c.md'];                                                  // new at head
  base['d.md'] = forecastRow('pending', { reason: 'Different words.' }); // pending, reason only
  const parity = forecastMock({ baseRows: base });
  Object.assign(parity.files[REVIEWED_PATH].json, head);
  const result = await forecastOf(parity);
  const repoRoot = new URL('..', import.meta.url).pathname;
  const fixturePayload = JSON.stringify({ base, head: parity.files[REVIEWED_PATH].json });
  const python = spawnSync('python3', ['-c', [
    'import json, sys',
    "sys.path.insert(0, 'bin')",
    'import check_attestation_hashes as check',
    'd = json.load(sys.stdin)',
    "print(json.dumps(check.touched_slugs(d['base'], d['head'])))",
  ].join('\n')], { cwd: repoRoot, input: fixturePayload, encoding: 'utf8' });
  assert.equal(python.status, 0, python.stderr);
  const touched = JSON.parse(python.stdout);
  assert.deepEqual(result.forecast.signedInRequest, touched, 'the console and the CI check agree on which rows the request changes');
  assert.deepEqual(touched, ['a.md', 'c.md', 't_mood.md'], 'the fixture exercises every rule');
});

test('a signature whose clinical fingerprint cannot be read at main is unknown, not stale', async () => {
  const branchSources = { ...defaultSources(), '01_Core/t_mood.md': MOOD_V2 };
  const mock = forecastMock({ comparison: BEHIND, branchSources, signedAgainst: branchSources, clinicalAgainst: branchSources,
    // Bytes no earlier test has read: the clinical sha cache is per blob, across tests.
    mainSources: { ...defaultSources(), '01_Core/t_mood.md': Buffer.from('# Mood Disorders\n\nSynthetic page source, corrected (Jones 2019).\n') },
    mainRawFails: true });
  const { forecast } = await forecastOf(mock);
  assert.equal(forecast.pages['t_mood.md'].okNow, null, 'its citations may be all that moved: it cannot be called stale');
  assert.equal(forecast.pages['t_mood.md'].resignOk, null);
});

test('a signed page main no longer lists is unknown, never fine', async () => {
  const files = defaultFiles();
  const shipped = clone(files[SHIPPED_PAGES_PATH].json);
  shipped.pages = shipped.pages.filter(page => page.slug !== 't_mood.md');
  const { forecast } = await forecastOf(forecastMock({ comparison: BEHIND, mainShipped: shipped }));
  assert.equal(forecast.pages['t_mood.md'].okNow, null);
});

test('okNow and resignOk agree with attestation_hash.ledger_hash_report, the rule --strict applies', async (t) => {
  const files = defaultFiles();
  const REWRITTEN = Buffer.from('# Mood Disorders\n\nMain rewrote this.\n', 'utf8');
  const withMood = bytes => ({ ...defaultSources(), '01_Core/t_mood.md': bytes });
  const cases = [
    { name: 'drifted on the branch (tick fixes)', branch: withMood(MOOD_V2), main: withMood(MOOD_V2), signedAgainst: defaultSources() },
    { name: 'the #895 path (main changed it)', branch: withMood(MOOD_V2), main: withMood(REWRITTEN), signedAgainst: withMood(MOOD_V2) },
    { name: 'citation-only change on main', branch: withMood(MOOD_V2), main: withMood(MOOD_V2_CITED), signedAgainst: withMood(MOOD_V2), clinical: true },
    { name: 'unbound: a clinical fingerprint but no content hash', branch: withMood(MOOD_V2), main: withMood(MOOD_V2), signedAgainst: withMood(MOOD_V2), clinical: true, unbound: true },
  ];
  const repoRoot = new URL('..', import.meta.url).pathname;
  const temp = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 'forecast-parity-'));
  t.after(() => nodeFs.rmSync(temp, { recursive: true, force: true }));
  const pythonCases = [];
  const jsFacts = [];
  for (const [index, entry] of cases.entries()) {
    const mock = forecastMock({ comparison: BEHIND, branchSources: entry.branch, mainSources: entry.main,
      signedAgainst: entry.signedAgainst, clinicalAgainst: entry.clinical ? entry.signedAgainst : null });
    const row = clone(mock.files[REVIEWED_PATH].json['t_mood.md']);
    if (entry.unbound) {
      delete row.contentHash;
      mock.files[REVIEWED_PATH].json['t_mood.md'] = clone(row);
    }
    const { forecast } = await forecastOf(mock);
    jsFacts.push(forecast.pages['t_mood.md']);
    const root = nodePath.join(temp, `case${index}`);
    for (const [source, bytes] of Object.entries(entry.main)) {
      nodeFs.mkdirSync(nodePath.dirname(nodePath.join(root, source)), { recursive: true });
      nodeFs.writeFileSync(nodePath.join(root, source), bytes);
    }
    // What a press on the branch would store: the branch copy's content and clinical hashes.
    const resign = { ...row, contentHash: expectedDigest(files, entry.branch, 't_mood.md'),
      clinicalHash: expectedClinicalDigest(files, entry.branch, 't_mood.md') };
    pythonCases.push({ root, row, resign });
  }
  const python = spawnSync('python3', ['-c', [
    'import json, sys',
    "sys.path.insert(0, 'bin')",
    'import check_attestation_hashes as check',
    'd = json.load(sys.stdin)',
    'out = []',
    "for c in d['cases']:",
    "    def cls(entry):",
    "        r = check.ledger_hash_report(c['root'], {'t_mood.md': entry}, d['shipped'], d['meta'])",
    "        if 't_mood.md' in r['bound']: return True",
    "        if 't_mood.md' in r['stale'] or 't_mood.md' in r['unbound'] or 't_mood.md' in r['malformed']: return False",
    '        return None',
    "    out.append([cls(c['row']), cls(c['resign'])])",
    'print(json.dumps(out))',
  ].join('\n')], {
    cwd: repoRoot,
    input: JSON.stringify({ cases: pythonCases, shipped: files[SHIPPED_PAGES_PATH].json, meta: files[TOPIC_META_PATH].json }),
    encoding: 'utf8',
  });
  assert.equal(python.status, 0, python.stderr);
  const verdicts = JSON.parse(python.stdout);
  cases.forEach((entry, index) => {
    assert.deepEqual([jsFacts[index].okNow, jsFacts[index].resignOk], verdicts[index], `${entry.name}: the console and the CI rule disagree`);
  });
  assert.deepEqual(verdicts, [[false, true], [false, false], [true, true], [false, true]], 'the fixtures exercise every outcome');
});
