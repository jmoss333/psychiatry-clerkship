import { latestDeploy } from '../red-team-revisions.mjs';

const CONFIG_PATH = '13_Faculty_Resources/_automation/maintenance/maintenance_config.json';
const HOSTS = Object.freeze({
  ms3: 'https://une-ms3-psychiatry.netlify.app',
  res: 'https://mmc-psychiatry-residents-sanford.netlify.app',
});
const DEPLOY_ID = /^[a-f0-9]{24}$/;
const REVISION = /^[a-f0-9]{40}$/;
const SITE_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const record = value => value && typeof value === 'object' && !Array.isArray(value);

export class ContentPreviewError extends Error {
  constructor(code, status, message) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const previewChanged = () => new ContentPreviewError('content.preview_changed', 409,
  'The review text or learner deployment changed. Reload and review the current preview before attesting.');

const unavailable = () => new ContentPreviewError('content.preview_unavailable', 503,
  'The immutable learner preview could not be verified. Try again when the learner deployment can be verified.');

export async function loadContentPreviewSites({ repository, settings, fetchImpl }) {
  const result = { ms3: null, res: null };
  try {
    const ref = await repository.headOf(settings.baseBranch);
    const { json } = await repository.read(CONFIG_PATH, { ref });
    if (!Array.isArray(json?.sites)) return result;
    await Promise.all(Object.entries(HOSTS).map(async ([site, baseUrl]) => {
      const entries = json.sites.filter(value => value?.name === site);
      const [entry] = entries;
      if (entries.length !== 1 || entry.baseUrl !== baseUrl || !SITE_ID.test(entry.siteId || '')) return;
      try {
        const { deployId, commitRef: revision, deployUrl: url } = await latestDeploy(fetchImpl, entry);
        result[site] = { site, deployId, revision, url };
      } catch {
        // Offer the other edition independently when its deployment can be verified.
      }
    }));
  } catch {
    // The queue and reopens remain available when deployment evidence is unavailable.
  }
  return result;
}

export async function requireContentPreviews(submitted, changes, readSites) {
  const slugs = changes.filter(([, selected]) => selected).map(([slug]) => slug);
  if (!slugs.length) return new Map();
  if (!record(submitted) || Object.keys(submitted).length !== slugs.length || slugs.some(slug => {
    const proof = submitted[slug];
    return !Object.hasOwn(submitted, slug) || !record(proof) || Object.keys(proof).length !== 3
      || typeof proof.site !== 'string' || !Object.hasOwn(HOSTS, proof.site)
      || typeof proof.deployId !== 'string' || !DEPLOY_ID.test(proof.deployId)
      || typeof proof.revision !== 'string' || !REVISION.test(proof.revision);
  })) {
    throw new ContentPreviewError('content.preview_required', 400,
      'Open the immutable learner preview for each selected item before attesting.');
  }
  const sites = await readSites();
  const verified = new Map();
  for (const slug of slugs) {
    const proof = submitted[slug];
    const deploy = sites[proof.site];
    if (!deploy) throw unavailable();
    if (deploy.deployId !== proof.deployId || deploy.revision !== proof.revision) throw previewChanged();
    verified.set(slug, deploy);
  }
  return verified;
}

export function previewServes(shipped, slug, site) {
  return Array.isArray(shipped?.pages) && shipped.pages.some(page => (
    page?.slug === slug && Array.isArray(page.sites) && page.sites.includes(site)
  ));
}
