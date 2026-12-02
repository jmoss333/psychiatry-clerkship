import assert from 'node:assert/strict';
import test from 'node:test';
import { loadContentPreviewSites, requireContentPreviews } from './netlify/functions/_shared/content-preview.mjs';

const SITE = '11111111-1111-1111-1111-111111111111';
const RES_SITE = '22222222-2222-2222-2222-222222222222';
const PRIMARY_SITE = 'https://une-ms3-psychiatry.netlify.app';
const HEAD = 'a'.repeat(40);
const REVISION = 'b'.repeat(40);
const DEPLOY = 'c'.repeat(24);

test('loads only verified, immutable production deployments for the known learner sites', async () => {
  const requests = [];
  const repository = {
    async headOf(branch) { assert.equal(branch, 'main'); return HEAD; },
    async read(path, options) {
      assert.match(path, /maintenance_config\.json$/);
      assert.deepEqual(options, { ref: HEAD });
      return { json: { sites: [
        { name: 'ms3', baseUrl: PRIMARY_SITE, siteId: SITE },
        { name: 'res', baseUrl: 'https://other.netlify.app', siteId: RES_SITE },
      ] } };
    },
  };
  const deployments = await loadContentPreviewSites({ repository, settings: { baseBranch: 'main' }, async fetchImpl(url) {
    requests.push(url);
    if (url.includes(`/sites/${SITE}/deploys`)) return Response.json([{ id: DEPLOY }]);
    assert.equal(url, `https://api.netlify.com/api/v1/deploys/${DEPLOY}`);
    return Response.json({ id: DEPLOY, site_id: SITE, context: 'production', state: 'ready',
      commit_ref: REVISION, published_at: '2026-12-02T13:00:00Z' });
  } });
  assert.deepEqual(deployments, { ms3: { site: 'ms3', deployId: DEPLOY, revision: REVISION,
    url: `https://${DEPLOY}--une-ms3-psychiatry.netlify.app` }, res: null });
  assert.equal(requests.length, 2);
});

test('selected attestations require the exact current deploy proof and reopens need no evidence', async () => {
  const changes = [['fixture.md', true]];
  const proof = { site: 'ms3', deployId: DEPLOY, revision: REVISION };
  const submitted = { 'fixture.md': proof };
  const current = () => ({ ms3: proof });
  assert.equal((await requireContentPreviews(submitted, changes, current)).get('fixture.md'), proof);
  assert.equal((await requireContentPreviews(null, [['fixture.md', false]], () => assert.fail('reopen lookup'))).size, 0);
  await assert.rejects(requireContentPreviews(null, changes, current), { code: 'content.preview_required' });
  await assert.rejects(requireContentPreviews(submitted, changes, () => ({ ms3: null })), { code: 'content.preview_unavailable' });
  await assert.rejects(requireContentPreviews(submitted, changes, () => ({ ms3: { ...proof, revision: HEAD } })),
    { code: 'content.preview_changed' });
});
