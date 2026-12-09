import { createHash } from 'node:crypto';
import { canonicalJson, sourcesForSlug } from '../../../attestation-hash.mjs';

/** The files a slug's signature covers beyond its own source(s). */
export function bankFilesForSlug(shipped, slug) {
  const pages = Array.isArray(shipped?.pages) ? shipped.pages : [];
  const primary = new Set(pages
    .filter(page => typeof page?.source === 'string' && page.slug === slug)
    .map(page => page.source));
  return sourcesForSlug(shipped, slug).filter(path => !primary.has(path));
}

/**
 * The bank review receipt hashes the sorted bank path and fingerprint pairs at one commit.
 * Use the content hash's per-file value, including the question bank's canonical hash, so
 * changing a question's review status leaves both fingerprints alone.
 */
export function bankRevisionFor(slug, inputs) {
  const files = bankFilesForSlug(inputs.shipped, slug);
  if (!files.length) return null;
  const lines = [];
  for (const path of files.sort()) {
    const value = inputs.tree.get(path);
    if (!value) return null;
    lines.push(`${path} ${value}`);
  }
  return createHash('sha1').update(`${lines.join('\n')}\n`, 'utf8').digest('hex');
}

export function sectionKey(path, section) {
  const content = typeof section.text === 'string'
    ? section.text
    : canonicalJson(Object.hasOwn(section, 'record') ? section.record
      : Object.hasOwn(section, 'records') ? section.records : section.value);
  // Identity is visible review content too; a renamed section must be opened again.
  return createHash('sha1').update(canonicalJson([path, section.id, section.title, section.unit, content]), 'utf8').digest('hex');
}
