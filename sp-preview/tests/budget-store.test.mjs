import assert from 'node:assert/strict';
import test from 'node:test';
import { createPreviewBudget } from '../lib/budget.mjs';
import { createPreviewBudgetStore } from '../lib/budget-store.mjs';
import dana, { runtimeBudget, runtimeEnvironment } from '../netlify/functions/dana-preview.mjs';
import moment from '../netlify/functions/practice-moment.mjs';

const namespace = 'original-production-ledger';
const path = `/fixture/site:dana-preview-attempts/${namespace}/paid-operations-v1`;
const claim = operationId => ({ operationId, bindingHash: 'a'.repeat(64), units: 1 });
const env = { DANA_PREVIEW_BUDGET_NAMESPACE: namespace, DEPLOY_ID: 'stale-build-id' };
const refused = (promise, code = 'preview_budget_unavailable') => assert.rejects(promise, { code });

// Use the real pinned SDK and its Fetch interface. Every response is local,
// including the inert speech success used to check where provider work starts.
function fixture(t, { signed = false } = {}) {
  const origin = 'https://preview.invalid';
  const edge = { edgeURL: 'https://cached.invalid', uncachedEdgeURL: 'https://strong.invalid' };
  const blobContext = { siteID: 'fixture', token: 'not-a-secret',
    ...(signed ? { apiURL: 'https://blob-api.invalid' } : edge) };
  const environment = { ...env, DANA_PREVIEW_ENABLED: 'true',
    DANA_PREVIEW_PASSCODE: 'fixture-access-phrase', DANA_PREVIEW_STATE_KEY: Buffer.alloc(32, 7).toString('base64url'),
    OPENAI_API_KEY: 'fixture-placeholder' };
  const variables = { ...environment, NETLIFY_BLOBS_CONTEXT: Buffer.from(JSON.stringify(blobContext)).toString('base64') };
  const previous = Object.fromEntries(Object.keys(variables).map(key => [key, process.env[key]]));
  Object.assign(process.env, variables);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const state = { row: null, etag: null, reads: 0, writes: [], signingWrites: 0, providerCalls: 0 };
  let revision = 0;
  const storageResponse = (status, etag) => new Response(null, { status, headers: etag ? { etag } : undefined });
  state.write = ({ headers, body }) => {
    const matched = state.row === null ? headers.get('if-none-match') === '*' : headers.get('if-match') === state.etag;
    if (!matched) return storageResponse(412);
    state.row = JSON.parse(body);
    state.etag = `fixture-${++revision}`;
    return storageResponse(200, state.etag);
  };
  t.mock.method(globalThis, 'fetch', async (input, { method, headers, body }) => {
    const url = new URL(input);
    if (url.hostname === 'api.openai.com') {
      assert.equal(url.pathname, '/v1/audio/speech');
      state.providerCalls += 1;
      return new Response(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(197)]), { headers: { 'content-type': 'audio/mpeg' } });
    }
    headers = new Headers(headers);
    if (url.hostname === 'blob-api.invalid') {
      assert.equal(url.pathname, `/api/v1/blobs${path}`);
      assert.equal(headers.has('if-match') || headers.has('if-none-match'), false);
      if (method === 'put') state.signingWrites += 1;
      return Response.json({ url: `https://signed.invalid${path}` });
    }
    assert.equal(url.hostname, signed ? 'signed.invalid' : 'strong.invalid');
    assert.equal(url.pathname, path);
    if (method === 'get') {
      state.reads += 1;
      return state.row ? Response.json(state.row, { headers: { etag: state.etag } }) : storageResponse(404);
    }
    assert.equal(method, 'put');
    const write = { headers, body };
    state.writes.push(write);
    return state.write(write);
  });

  const context = deploy => ({ deploy: { id: deploy }, site: { url: origin } });
  const budget = deploy => runtimeBudget(runtimeEnvironment(environment, context(deploy)));
  const start = (handler, deploy) => {
    const full = handler === dana;
    const selection = full ? { caseId: 'sp_depression_gated_si_001' } : { scenarioId: 'moment_elena_rupture_001' };
    const request = new Request(`${origin}/api/${full ? 'dana-preview' : 'practice-moment'}`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', 'x-preview-key': environment.DANA_PREVIEW_PASSCODE },
      body: JSON.stringify({ action: 'start', requestId: crypto.randomUUID(), ...selection }),
    });
    return handler(request, context(deploy));
  };
  return { state, storageResponse, budget, start };
}

test('both production routes require acknowledged writes to the shared ledger', async t => {
  const { state, storageResponse, start } = fixture(t);
  const persist = state.write;
  for (const route of [dana, moment]) {
    state.write = () => storageResponse(403, 'unrelated-etag');
    const denied = await start(route, 'first-deploy');
    assert.equal(denied.status, 503);
    assert.deepEqual(await denied.json(), { error: 'preview_budget_unavailable' });
    assert.equal(state.providerCalls, route === dana ? 0 : 1);

    state.write = persist;
    const accepted = await start(route, 'second-deploy');
    assert.equal(accepted.status, 200);
    assert.equal(JSON.parse((await accepted.text()).trim().split('\n').at(-1)).type, 'complete');
  }
  assert.equal(state.row.schemaVersion, 2);
  assert.equal(Object.keys(state.row.operations).length, 2);
  assert.equal(state.providerCalls, 2);
  assert.equal(state.reads, 4);
  assert.equal(state.writes.length, 4);
  assert.equal(state.writes[0].headers.get('if-none-match'), '*');
  assert.equal(state.writes[2].headers.get('if-match'), 'fixture-1');
});

test('signed URL lookup success does not acknowledge a failed conditional PUT', async t => {
  const { state, storageResponse, budget } = fixture(t, { signed: true });
  state.write = () => storageResponse(404, 'unrelated-etag');
  await refused(budget('one').reserve(claim('signed')));
  assert.equal(state.signingWrites, 1);
  assert.equal(state.writes.length, 1);
  assert.equal(state.row, null);
});

test('only 412 permits another ledger attempt, and only 200 with an ETag authorizes', async t => {
  const { state, storageResponse, budget } = fixture(t);
  t.mock.method(globalThis, 'setTimeout', callback => queueMicrotask(callback));
  for (const status of [401, 409, 429, 500, 204, 200, 'redirected', 'network-error']) {
    state.write = () => {
      if (status === 'network-error') throw new TypeError('mock transport unavailable');
      if (status === 'redirected') {
        const response = storageResponse(200, 'unrelated-etag');
        Object.defineProperty(response, 'redirected', { value: true });
        return response;
      }
      return storageResponse(status, status === 200 ? undefined : 'unrelated-etag');
    };
    const reads = state.reads;
    await refused(budget('one').reserve(claim('state-check')));
    assert.equal(state.reads - reads, 1);
  }
  const reads = state.reads;
  state.write = () => storageResponse(412);
  await refused(budget('one').reserve(claim('state-check')), 'preview_budget_contention');
  assert.equal(state.reads - reads, 5);
  assert.equal(state.writes.slice(-5).every(({ headers }) => headers.get('if-none-match') === '*'), true);
  assert.equal(state.row, null);
});

test('a later acknowledged SDK response persists and charges across deploys', async t => {
  const { state, storageResponse, budget } = fixture(t);
  t.mock.method(globalThis, 'setTimeout', callback => queueMicrotask(callback));
  const persist = state.write;
  state.write = write => state.writes.length === 1 ? storageResponse(500) : persist(write);
  assert.equal((await budget('one').reserve(claim('existing-operation'))).authorized, true);
  assert.equal(state.reads, 1);
  assert.equal(state.writes.length, 2);
  await refused(budget('two').reserve(claim('existing-operation')), 'preview_operation_duplicate');
  assert.equal(state.writes.length, 2);
  assert.throws(() => runtimeBudget({ DEPLOY_ID: 'not-a-budget-namespace' }), { code: 'invalid_preview_budget_configuration' });
});

test('simultaneous writes through a single adapter each require their own acknowledgement', async t => {
  const { state, storageResponse } = fixture(t);
  const persist = state.write;
  let release;
  const firstPending = new Promise(resolve => { release = resolve; });
  state.write = async write => {
    if (state.writes.length === 1) {
      await firstPending;
      return storageResponse(404, 'unrelated-etag');
    }
    release();
    return persist(write);
  };
  const shared = createPreviewBudget({ store: createPreviewBudgetStore(), namespace });
  const [failed, accepted] = await Promise.allSettled([
    shared.reserve(claim('first-fixture')),
    shared.reserve(claim('second-fixture')),
  ]);
  assert.equal(failed.status, 'rejected');
  assert.equal(failed.reason.code, 'preview_budget_unavailable');
  assert.equal(accepted.value.authorized, true);
  assert.equal(Object.keys(state.row.operations).length, 1);
});
