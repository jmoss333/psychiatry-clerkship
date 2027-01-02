import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const pilot = read('../faculty-console/deescalation-pilot.html');

const sites = {
  ms3: 'https://une-ms3-psychiatry.netlify.app',
  res: 'https://mmc-psychiatry-residents-sanford.netlify.app',
};

test('pilot points to the two scenes shipped to each selected audience', () => {
  const { pages } = JSON.parse(read('../13_Faculty_Resources/_automation/site_build/shipped_pages.json'));
  const links = Array.from(pilot.matchAll(/data-site="([^"]+)" data-slug="([^"]+)" href="([^"]+)"/g));
  assert.equal(links.length, 4);
  for (const [site, origin] of Object.entries(sites)) {
    const caseSlug = `cotw_20270104_deescalation_${site}.md`;
    const expected = [
      ['deescalation-rehearsal.html', `${origin}/tools/deescalation-rehearsal.html`],
      [caseSlug, `${origin}/?page=${caseSlug}`],
    ];
    assert.deepEqual(
      links.filter(([, audience]) => audience === site).map(([, , slug, href]) => [slug, href]),
      expected,
    );
    for (const [slug] of expected) {
      assert.ok(pages.some((page) => page.slug === slug && page.sites.includes(site)), `${slug} ships for ${site}`);
    }
  }
});

test('each observation choice uses the existing rehearsal checklist wording', () => {
  const tool = read('../08_Cases_and_Simulation/deescalation-rehearsal.html');
  const checklist = tool.match(/const observer=\[([^\n]+)\];/)?.[1];
  assert.ok(checklist, 'rehearsal observer checklist exists');
  const labels = Array.from(pilot.matchAll(/name="focus"[^>]+> ([^<]+)<\/label>/g), ([, label]) => label);
  assert.equal(labels.length, 3);
  for (const label of labels) {
    assert.ok(checklist.includes(`'${label}'`), `${label} is worded as in the rehearsal`);
  }
});
