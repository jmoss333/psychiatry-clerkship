export function fixtureContentPreviewSites(revision) {
  return Object.fromEntries(['ms3', 'res'].map((site, index) => {
    const deployId = String(index + 1).repeat(24);
    return [site, { site, deployId, revision, url: `https://${deployId}--${site}.netlify.app` }];
  }));
}

export function fixtureContentPreviewBody(body, revision) {
  if (body?.target !== 'content' || body.mode !== undefined || Object.hasOwn(body, 'contentPreviews')
      || !body.changes || typeof body.changes !== 'object') return body;
  const sites = fixtureContentPreviewSites(revision);
  const entries = Object.entries(body.changes).filter(([, selected]) => selected === true).map(([slug]) => {
    const { site, deployId } = sites[slug.endsWith('_res.md') ? 'res' : 'ms3'];
    return [slug, { site, deployId, revision }];
  });
  return entries.length ? { ...body, contentPreviews: Object.fromEntries(entries) } : body;
}
