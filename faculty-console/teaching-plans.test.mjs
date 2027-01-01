import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { teachingPlan } from './teaching-plans.mjs';

const root = new URL('../', import.meta.url);
const readJson = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const { pages } = readJson('13_Faculty_Resources/_automation/site_build/shipped_pages.json');
const { competencies, tags } = readJson('competency_map.json');
const bySlug = new Map(pages.map(page => [page.slug, page]));
const learnerOrigins = {
  ms3: 'https://une-ms3-psychiatry.netlify.app',
  res: 'https://mmc-psychiatry-residents-sanford.netlify.app',
};

test('the eight teaching plans fit the time and point to the selected audience’s shipped material', () => {
  for (const [topic, competency] of [['capacity', 'C28'], ['handoff', 'C34']]) {
    assert.ok(competencies.some(row => row.id === competency && row.level === 'both'));
    for (const audience of ['ms3', 'res']) {
      for (const minutes of [10, 20]) {
        const plan = teachingPlan({ topic, audience, minutes });
        const label = [topic, audience, minutes].join('/');
        assert.equal(plan.competency, competency, label);
        assert.equal(plan.steps.reduce((total, step) => total + step.minutes, 0), minutes, label);
        assert.equal(plan.rolePickerPath,
          topic === 'handoff' && audience === 'res' && minutes === 20 ? '/handoff-roles.html' : null, label);

        for (const { href } of [plan.reading, plan.practice, ...plan.roles]) {
          const url = new URL(href);
          const page = bySlug.get(url.searchParams.get('page'));
          assert.equal(url.origin, learnerOrigins[audience], label);
          assert.ok(page?.sites.includes(audience), href);
        }
        const reading = new URL(plan.reading.href);
        const source = bySlug.get(reading.searchParams.get('page')).source;
        const tag = tags.pages[source];
        assert.ok(tag?.roles.includes('teach') && tag.competencies.includes(competency), label);

        const facilitator = new URL(plan.practice.href);
        const expectedStation = topic === 'capacity' ? 'capacity' :
          minutes === 10 ? 'admission-presentation' : 'communication-handoff-20';
        assert.equal(facilitator.searchParams.get('station'), expectedStation, label);
        const expectedRoles = topic === 'capacity' ? ['interviewer', 'patient', 'observer'] :
          minutes === 10 ? ['presenter', 'resident', 'observer'] : ['a', 'b', 'c'];
        assert.deepEqual(plan.roles.map(({ href }) => new URL(href).searchParams.get('role')), expectedRoles, label);
        for (const { href } of plan.roles) {
          assert.equal(new URL(href).searchParams.get('station'), expectedStation, label);
        }
      }
    }
  }
});

test('invalid query parameters fall back to the default plan', () => {
  assert.deepEqual(
    teachingPlan({ topic: 'toString', audience: 'https://example.org', minutes: '60' }),
    teachingPlan({ topic: 'capacity', audience: 'ms3', minutes: 10 }),
  );
});

test('the Faculty Console can render a QR code with the learner site’s vendored encoder', () => {
  const name = 'qrcode-generator-1.4.4.js';
  const vendor = readFileSync(new URL(`vendor/${name}`, import.meta.url), 'utf8');
  const learnerCopy = new URL(`13_Faculty_Resources/_automation/site_build/vendor/${name}`, root);
  assert.equal(vendor, readFileSync(learnerCopy, 'utf8'));
  const browser = {};
  runInNewContext(vendor, browser);
  const qr = browser.qrcode(0, 'M');
  qr.addData('https://deploy-preview-1535--clerkship-faculty-attest.netlify.app/handoff-roles.html');
  qr.make();
  assert.match(qr.createDataURL(4, 16), /^data:image\/gif;base64,R0lGOD/);
});
