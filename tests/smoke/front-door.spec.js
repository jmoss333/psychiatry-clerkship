import { enablePatientSharing } from './care-patient-sharing-fixture.js';
import { pinCareDirectory } from './care-directory-fixture.js';
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestGetWithRetry, routeFetchWithRetry } from './net-resilience.js';
import { audienceOf, isResidentProject } from './audience.js';
import { auditEverything, essentialsResourceRefs, essentialsResources, everythingResourceRefs } from './essentials-inventory.js';
import { LANDING, TODAY_TAB, openFold } from './landing.js';

const FROZEN_NOW = new Date('2026-08-17T12:00:00-04:00');
const PHONE = { width: 390, height: 844 };
const DOCK_PHONE = { width: 375, height: 812 };

// Below 1000px the guide's finder and Print belong to the closed "On this page" disclosure, so the
// teaching starts on the first screen (2026-12-25). Opening a passage closes it again.
async function openGuideFinder(page) {
  const contents = page.locator('.fd-guide-contents');
  if (!await contents.evaluate(node => node.open)) await contents.locator(':scope > summary').click();
  return page.locator('.fd-guide-find');
}
const DESKTOP = { width: 1280, height: 800 };
const FAILURE_COPY = 'This safety protocol is unavailable right now—do not rely on this page for clinical guidance; use the crisis resources below and contact your supervising clinician.';
const runtimeErrors = new WeakMap();
const READING_PLACEMENTS = JSON.parse(readFileSync(new URL(
  '../../13_Faculty_Resources/_automation/site_build/reading_questions.json', import.meta.url), 'utf8')).placements;
const READING_REF = 't_mood.md';
const READING_SUCCESS = 'Reading place saved on this device only';
const READING_FAILURE = 'Reading place could not be saved on this device';

// The med-pass patient clips are Git-LFS media, and CI checks out with lfs:false on purpose, so
// the built site in CI ships each one as a ~130-byte pointer stub. A test that plays them through
// can then never see "Pause reply" (red on #1297 since 2026-11-24). Serve silence of each
// recording's exact measured length instead: the transcript cues, the gap between sentences and
// every assertion below are unchanged; only the audio bytes are stand-ins. Whether the real bytes
// reach a learner is the lfs project's question (check_lfs_media.py), not this behaviour test's.
const QUOTE_MED_PASS_SECONDS = { opening: 6.6, experience: 10.848, decision: 7.488 };
function silentWav(seconds, rate = 8000) {
  const samples = Math.round(seconds * rate);
  const wav = Buffer.alloc(44 + samples, 0x80); // 8-bit unsigned PCM: 0x80 is silence
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + samples, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // mono
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate, 28); // byte rate
  wav.writeUInt16LE(1, 32); // block align
  wav.writeUInt16LE(8, 34); // bits per sample
  wav.write('data', 36);
  wav.writeUInt32LE(samples, 40);
  return wav;
}
async function serveQuoteMedPassAudio(page) {
  await page.route('**/audio/quote-med-pass/*.mp3', route => {
    const clip = new URL(route.request().url()).pathname.split('/').pop().replace(/\.mp3$/, '');
    const seconds = QUOTE_MED_PASS_SECONDS[clip];
    if (!seconds) return route.continue();
    return route.fulfill({ status: 200, contentType: 'audio/wav', body: silentWav(seconds) });
  });
}

// Three synthetic sections keep this an ordinary reading (the field-guide enhancer owns H2s).
// Long neutral paragraphs make the second and third anchors reachable at phone height.
// The page's governance is pinned too, not read from the live ledger. A high-risk page that is
// pending (or has drifted since its attestation) renders a pending-high notice whose deferred
// focus -- taken when the startup gate opens or governance.json settles -- scrolls the notice
// into view. That can land after the reading-place restore and reads as the learner scrolling
// to the top. t_mood.md drifted on 2026-09-24 (#763) and this suite went intermittently red for
// it: a test of the reading place, failing on the faculty's queue (CLAUDE.md: never depend on
// live governance state). Pinning it reviewed/low keeps these tests about the reading place.
async function controlledReading(page, ref = READING_REF, sectionTwoText = '') {
  await pinGovernance(page, ref, { status: 'reviewed', riskLevel: 'low' });
  const filler = 'A short note about organizing study time. '.repeat(28);
  const markdown = '# Study notes\n\n' + [1, 2, 3].map(n =>
    `### Section ${n}\n\n${n === 2 && sectionTwoText ? sectionTwoText + '\n\n' : ''}${filler}\n\n${filler}\n`).join('\n');
  await page.route(`**/content/${ref}`, route => route.fulfill({
    contentType: 'text/markdown', body: markdown,
  }));
}

async function readingReady(page, ref = READING_REF) {
  const reader = page.locator('.fd-reader:visible');
  await expect(reader.locator('.fd-article')).toHaveAttribute('data-ref', ref);
  await expect(reader.locator('.fd-article__body h3')).toHaveCount(3);
  await expect(reader.locator('[data-fd-reading-status]')).toHaveCount(1);
  await expect(reader).not.toHaveClass(/fd-reader--guide/);
  // Settle fonts and entrance effects before measuring a reading place.
  await reader.evaluate(async el => {
    await document.fonts.ready;
    const animations = [];
    for (let node = el; node; node = node.parentElement) animations.push(...node.getAnimations());
    await Promise.all(animations.filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished.catch(() => null)));
  });
  return reader;
}

async function readingPlaces(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('cw_frontdoor_v1') || '{}').readingPlaces || {});
}

async function scrollReadingTo(page, index, offset = 85) {
  await page.locator('.fd-article__body h3').nth(index).evaluate((heading, delta) => {
    window.scrollTo(0, heading.getBoundingClientRect().top + window.scrollY + delta);
    window.dispatchEvent(new Event('scroll'));
  }, offset);
}

// Search on a phone is the sticky header's own search pill (one-thread redesign, 2026-10-04: the
// dock's Browse disclosure that used to carry Search is gone). .fd-header is position:sticky, so
// the pill is on screen at every scroll position; reaching it mid-page must not scroll the reader
// to the top or re-save the reading place there -- the assertions that follow each call pin that.
async function openHeaderSearch(page) {
  const before = await page.evaluate(() => window.scrollY);
  const pill = page.locator('.fd-header .fd-searchbtn:visible');
  await expect(pill).toBeInViewport();
  await pill.click();
  expect(await page.evaluate(() => window.scrollY)).toBe(before);
}

test.describe('matching search excerpts on a touch phone', () => {
  test.use({ hasTouch: true });

  for (const scenario of ['reviewed', 'another matching paragraph', 'pending high', 'pending high without excerpts']) {
    test('grief vs depression opens the authored Mood passage and returns to the same result · ' + scenario, async ({ page }, testInfo) => {
      const query = 'grief vs depression';
      await page.setViewportSize(PHONE);
      await seedApp(page, testInfo);
      const pending = scenario.startsWith('pending high');
      await pinGovernance(page, READING_REF, pending ? { status: 'pending', riskLevel: 'high' } : { status: 'reviewed', riskLevel: 'low' });
      if (scenario === 'another matching paragraph') {
        // The index points at the authored sentence, even if the reader has another keyword hit first.
        await page.route('**/content/t_mood.md', async route => {
          const response = await routeFetchWithRetry(route);
          const text = (await response.text()).replace('**Grief vs depression anchor**',
            'Grief vs depression also appears in the sample discussion.\n\n**Grief vs depression anchor**');
          await route.fulfill({ response, body: text });
        });
      }
      const hasExcerpts = scenario !== 'pending high without excerpts';
      if (!hasExcerpts) await page.route('**/search-passages-*.json', route => route.fulfill({ json: { version: 1, docs: {} } }));
      await page.goto('/?tab=library');
      await openHeaderSearch(page);
      const search = page.getByRole('dialog', { name: 'Search', exact: true });
      const input = search.getByRole('textbox', { name: 'Search resources', exact: true });
      await input.fill(query);
      const mood = search.getByRole('button', { name: /^Mood\b/i }).and(search.locator('[data-fd-open="t_mood.md"]'));
      if (hasExcerpts) await expect(mood.locator('.fd-result__excerpt')).toContainText('Grief vs depression anchor');

      const reader = page.locator('.fd-reader:visible .fd-article[data-ref="t_mood.md"]');
      const passage = reader.locator('.fd-article__body p').filter({ hasText: /^Grief vs depression anchor\b/ });
      const focusTarget = pending ? page.locator('.fd-reader .governance-notice.pending-high') : passage;
      async function expectPassageArrival() {
        await expect(focusTarget).toBeFocused();
        await passage.evaluate(async el => {
          await document.fonts.ready;
          const animations = [];
          for (let node = el; node; node = node.parentElement) animations.push(...node.getAnimations());
          await Promise.all(animations.filter(a => Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a => a.finished.catch(() => null)));
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });
        await expect(focusTarget).toBeFocused();
        if (pending) await expect(focusTarget).toBeInViewport({ ratio: 1 });
        const lead = passage.getByText('Grief vs depression anchor', { exact: true });
        expect(await lead.evaluate(el => {
          const firstLine = el.getClientRects()[0];
          const x = firstLine.left + 1;
          return [firstLine.top + 1, firstLine.bottom - 1].every(y => el.contains(document.elementFromPoint(x, y)));
        }), 'the first line of the passage is on screen and clear of the sticky header and dock').toBe(true);
      }

      await mood.tap();
      await expectPassageArrival();
      await page.getByRole('button', { name: 'Back to search results', exact: true }).tap();
      await expect(input).toHaveValue(query);
      await expect(mood).toBeFocused();
      await expect(mood).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Enter');
      await expectPassageArrival();
      if (pending) {
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        await expect(page.locator('.fd-guide-passage-review')).toHaveCount(0);
        await expect(focusTarget).toHaveCount(1);
        const heading = reader.locator('.fd-article__h1').or(page.locator('.fd-guide-header .fd-article__h1'));
        expect(await focusTarget.evaluate((notice, title) =>
          Boolean(notice.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING), await heading.elementHandle())).toBe(true);
      }
      await expectHealthy(page);
    });
  }

  for (const { query, words, notice, button } of [
    // No passage in this guide has all of these words, so until 2026-12-31 the tap landed at the
    // top of a very long page.
    { query: 'cant sit still since abilify', words: /cannot sit still/i, button: 'Go to the closest passage',
      notice: 'No passage here has every word you typed. This is the closest.' },
    // The guide says haloperidol, never Haldol. A brand name has to find it.
    { query: 'haldol', words: /haloperidol/i, button: 'Go to matching passage',
      notice: '“haloperidol”, another name for the same thing' },
  ]) {
    test('a guide opens at the passage a ward search is about and says how it was found · ' + query, async ({ page }, testInfo) => {
      const ref = 'psychopharm_primer.md';
      await page.setViewportSize(PHONE);
      await seedApp(page, testInfo);
      await pinGovernance(page, ref, { status: 'reviewed', riskLevel: 'low' });
      await page.goto('/?tab=library');
      await page.evaluate(() => window.cwSearchIndexPromise);
      await openHeaderSearch(page);
      const search = page.getByRole('dialog', { name: 'Search', exact: true });
      await search.getByRole('textbox', { name: 'Search resources', exact: true }).fill(query);
      const row = search.locator(`.fd-result[data-fd-open="${ref}"]`);
      await row.tap();

      const passage = page.locator(`.fd-article[data-ref="${ref}"] .fd-guide-match`);
      await expect(passage).toHaveCount(1);
      await expect(passage).toContainText(words);
      await expect(passage).toBeFocused();
      await expect(passage).toBeInViewport();
      const arrival = page.locator('.fd-guide-arrival');
      await expect(arrival).toContainText(notice);
      await expect(arrival.getByRole('button')).toHaveText(button);
      await page.getByRole('button', { name: 'Back to search results', exact: true }).tap();
      await expect(row).toBeFocused();
      await expectHealthy(page);
    });
  }

  test('a copied link to a ward question carries no tap, so the guide opens at its top and says so', async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo);
    await page.goto('/?page=psychopharm_primer.md&guideFind=cant%20sit%20still%20since%20abilify');
    await expect(page.locator('.fd-guide-arrival')).toContainText('No matching passage in this guide.');
    await expect(page.locator('.fd-guide-match')).toHaveCount(0);
    await expectHealthy(page);
  });

  test('landscape keeps the focused review warning beside the passage until both leave view', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await seedApp(page, testInfo);
    await pinGovernance(page, READING_REF, {
      status: 'pending', riskLevel: 'high', riskKind: 'clinical',
      warning: 'This teaching page is awaiting faculty review. Verify clinical decisions with your supervising clinician.',
      reason: 'The teaching content has changed since the previous review and requires a new faculty attestation.',
    });
    await page.goto('/?tab=library');
    await openHeaderSearch(page);
    await page.getByRole('textbox', { name: 'Search resources' }).fill('grief vs depression');
    const mood = page.locator('.fd-result[data-fd-open="t_mood.md"]');
    await expect(mood.locator('.fd-result__excerpt')).toContainText('Grief vs depression anchor');
    await mood.tap();

    const warning = page.locator('.fd-guide-passage-review .governance-notice.pending-high');
    const passage = page.locator('.fd-article[data-ref="t_mood.md"] p.fd-guide-match');
    await expect(passage).toContainText('Grief vs depression anchor');
    await passage.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    await expect(warning).toBeFocused();
    await expect(warning).toBeInViewport();
    expect(await warning.locator('.governance-title').evaluate(title => {
      const box = title.getBoundingClientRect();
      return title.contains(document.elementFromPoint(box.left + 3, box.top + box.height / 2));
    })).toBe(true);

    await passage.evaluate(node => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
    await expect(passage).toBeInViewport();
    await expect(warning).toHaveCount(1);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await expect(warning).toHaveCount(0);
    await expect(page.locator('.fd-reader .governance-notice.pending-high')).toBeInViewport();
  });

  test('search excerpts keep the hidden Anxiety case clue behind its reveal control', async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo);
    await page.goto('/?tab=library');
    await page.evaluate(() => window.cwSearchIndexPromise);
    await openHeaderSearch(page);
    const search = page.getByRole('dialog', { name: 'Search', exact: true });
    await search.getByRole('textbox', { name: 'Search resources' }).fill('antipsychotic dose increased yesterday');
    const more = search.getByRole('button', { name: 'Show all matches' });
    if (await more.count()) await more.tap();
    const anxiety = search.locator('.fd-result[data-fd-open="t_anxiety.md"]');
    const clue = 'The antipsychotic dose was increased yesterday.';
    await expect(search.locator('.fd-result__excerpt').first()).toBeVisible();
    await expect(anxiety).toBeVisible();
    await expect(anxiety).not.toContainText(clue);
    await anxiety.tap();
    const details = page.locator('.fd-bedside-case details').filter({ hasText: clue });
    await expect(details.getByText(clue, { exact: true })).toBeHidden();
    await details.locator(':scope > summary').tap();
    await expect(details.getByText(clue, { exact: true })).toBeVisible();
  });

  for (const status of ['reviewed', 'pending']) {
    test('late ' + status + ' review status preserves the search passage landing', async ({ page }, testInfo) => {
      const ledger = await (await requestGetWithRetry(page.request, '/governance.json')).json();
      Object.assign(ledger.items[READING_REF], { status, riskLevel: 'high' });
      let release;
      const held = new Promise(resolve => { release = resolve; });
      await page.route('**/governance.json', async route => {
        await held;
        await route.fulfill({ json: ledger });
      });
      try {
        await page.setViewportSize(PHONE);
        await seedApp(page, testInfo);
        await page.goto('/?tab=library', { waitUntil: 'domcontentloaded' });
        await openHeaderSearch(page);
        await page.getByRole('textbox', { name: 'Search resources' }).fill('grief vs depression');
        const row = page.locator('.fd-result[data-fd-open="t_mood.md"]');
        await expect(row.locator('.fd-result__excerpt')).toContainText('Grief vs depression anchor');
        await row.tap();
        const passage = page.locator('.fd-guide-match').filter({ hasText: /^Grief vs depression anchor/ });
        await expect(passage).toBeFocused();
        release();
        const receipt = page.locator('.fd-reader .governance-notice.' + (status === 'pending' ? 'pending-high' : 'reviewed-receipt'));
        await expect(receipt).toBeVisible();
        if (status === 'pending') await expect(receipt).toBeFocused();
        else await expect(passage).toBeFocused();
        await expect(passage.locator('strong').first()).toBeInViewport();
      } finally {
        release();
      }
    });
  }

  test('late excerpts keep the keyboard-selected row visible and Enter opens it', async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    let release, requests = 0;
    const held = new Promise(resolve => { release = resolve; });
    await page.route('**/search-passages-*.json', async route => {
      requests++;
      await held;
      await route.continue();
    });
    try {
      await seedApp(page, testInfo);
      await page.goto('/?tab=library');
      await page.evaluate(async () => { await window.cwSearchIndexPromise; });
      expect(requests).toBe(0);
      await openHeaderSearch(page);
      const search = page.getByRole('dialog', { name: 'Search', exact: true });
      await search.getByRole('textbox', { name: 'Search resources', exact: true }).fill('treatment');
      await search.getByRole('button', { name: 'Show all matches', exact: true }).tap();
      const selected = search.locator('.fd-result[data-fd-open$=".md"]').last();
      const ref = await selected.getAttribute('data-fd-open');
      await selected.scrollIntoViewIfNeeded();
      await selected.focus();
      await expect(search.locator('.fd-result__excerpt')).toHaveCount(0);
      release();
      await expect.poll(() => search.locator('.fd-result__excerpt').count()).toBeGreaterThan(0);
      await expect(selected).toBeFocused();
      await expect(selected).toBeInViewport({ ratio: 1 });
      expect(requests).toBe(1);
      await page.keyboard.press('Enter');
      await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', ref);
      await expectHealthy(page);
    } finally {
      release();
    }
  });

  test('unavailable optional excerpts leave ordinary results usable', async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    let requests = 0;
    await page.route('**/search-passages-*.json', route => {
      requests++;
      return route.fulfill({ status: 503, contentType: 'application/json', body: '{}' });
    });
    await seedApp(page, testInfo);
    await page.goto('/?tab=library');
    await page.evaluate(async () => { await window.cwSearchIndexPromise; });
    await openHeaderSearch(page);
    const search = page.getByRole('dialog', { name: 'Search', exact: true });
    const input = search.getByRole('textbox', { name: 'Search resources', exact: true });
    await input.fill('QTc');
    await expect.poll(() => requests).toBe(1);
    await input.fill('mood');
    await expect(input).toBeFocused();
    await expect(search.locator('.fd-result__excerpt')).toHaveCount(0);
    const row = search.locator('.fd-result[data-fd-open="t_mood.md"]');
    await row.tap();
    await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', 't_mood.md');
    expect(requests).toBe(1);
    // Chromium reports the intentionally injected HTTP error; no application errors are allowed.
    await expect.poll(() => runtimeErrors.get(page)).toEqual([
      'console: Failed to load resource: the server responded with a status of 503 (Service Unavailable)',
    ]);
    runtimeErrors.get(page).splice(0);
    await expectHealthy(page);
  });

  for (const width of [320, 390]) {
    test(`${width}px: source excerpt survives return and another result opens with Enter`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      await seedApp(page, testInfo);
      await page.goto('/?tab=library');
      await page.evaluate(async () => { await window.cwSearchIndexPromise; });
      await openHeaderSearch(page);
      const search = page.getByRole('dialog', { name: 'Search', exact: true });
      const input = search.getByRole('textbox', { name: 'Search resources', exact: true });
      await input.fill('QTc');
      const expand = search.getByRole('button', { name: 'Show all matches', exact: true });
      if (await expand.count()) await expand.tap();
      const readings = search.locator('.fd-result[data-fd-open$=".md"]').filter({ has: page.locator('.fd-result__excerpt') });
      await expect.poll(() => readings.count()).toBeGreaterThan(1);
      const first = readings.first();
      const ref = await first.getAttribute('data-fd-open');
      const excerpt = first.locator('.fd-result__excerpt');
      const text = await excerpt.innerText();
      expect(text.length).toBeLessThanOrEqual(240);
      await expect(excerpt.locator('mark').first()).toHaveText(/^QTc$/i);
      const source = await page.evaluate(async ref => {
        const index = await window.cwSearchIndexPromise;
        return index.docs.find(doc => doc.f === ref).passages;
      }, ref);
      expect(source.some(passage => passage.includes(text)), 'the excerpt is an unchanged source sentence').toBe(true);
      const before = await search.locator('.fd-result__excerpt').allTextContents();
      await first.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
      await expect(first).toBeInViewport({ ratio: 1 });
      expect(await excerpt.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await testInfo.attach('matching-excerpt-phone', { body: await page.screenshot(), contentType: 'image/png' });
      const body = search.locator('.fd-searchpanel__body');
      const scrollTop = await body.evaluate(el => el.scrollTop);
      await first.tap();
      await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', ref);
      await page.getByRole('button', { name: 'Back to search results', exact: true }).tap();
      await expect(input).toHaveValue('QTc');
      expect(await search.locator('.fd-result__excerpt').allTextContents()).toEqual(before);
      await expect(first).toBeFocused();
      await expect(first).toBeInViewport({ ratio: 1 });
      await expect.poll(async () => Math.abs(await body.evaluate(el => el.scrollTop) - scrollTop)).toBeLessThanOrEqual(2);
      const second = readings.nth(1);
      const secondRef = await second.getAttribute('data-fd-open');
      expect(secondRef).not.toBe(ref);
      await second.focus();
      await second.press('Enter');
      await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', secondRef);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await expectHealthy(page);
    });
  }
});

test.describe('reviewed Pharmacy card lookup', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  const agent = { id: 'study-med', generic: 'Study medication', brands: ['Studybrand'],
    monitoring: { sourcePage: 'med_monitoring.md' }, qbankIds: ['study-question'],
    review: { reviewer: 'Fixture reviewer', lastReviewed: '2026-11-01' } };
  const publicFeedUrl = /\/pharmacy_public\.json(?:\?lookup=1)?$/;
  const feed = agents => ({
    schemaVersion: 1, agents, pendingCount: 0,
    cards: agents.map(a => ({ id: 'RX#' + a.id + '#study', drug: a.id, prompt: 'Study prompt',
      reveal: [{ label: 'Study answer', lines: ['Example'] }] })),
  });

  for (const name of ['Study medication', 'Studybrand']) {
    test(`opens by ${name} and resumes the same paragraph`, async ({ page }, testInfo) => {
      await page.route(publicFeedUrl, route => route.fulfill({ json: feed([agent]) }));
      await seedApp(page, testInfo);
      await controlledReading(page);
      await page.goto('/?page=t_mood.md');
      await readingReady(page);
      await scrollReadingTo(page, 1);
      const paragraph = page.locator('.fd-article__body h3').nth(1);
      const original = await paragraph.elementHandle();
      const position = await paragraph.evaluate(el => el.getBoundingClientRect().top);
      const initialRoute = page.url();
      await openHeaderSearch(page);
      const search = page.getByRole('dialog', { name: 'Search', exact: true });
      const input = search.getByRole('textbox', { name: 'Search resources' });
      await input.fill(name);
      const row = search.locator('.fd-result').first();
      await expect(row).toHaveAttribute('data-fd-pharmacy-card', agent.id);
      await row.tap();
      const lookup = page.getByRole('dialog', { name: 'Study medication · Pharmacy card' });
      const frame = lookup.frameLocator('iframe');
      await expect(frame.getByRole('heading', { name: agent.generic, exact: true })).toBeInViewport();
      await expect(frame.locator('.stamp')).toContainText('Fixture reviewer');
      await expect(frame.getByRole('searchbox')).toHaveCount(0);
      if (name === 'Studybrand') {
        await frame.getByRole('button', { name: /^Quiz me on/ }).tap();
        await frame.getByRole('button', { name: 'Show answer' }).tap();
        await frame.getByRole('button', { name: 'Good', exact: true }).tap();
        await expect(frame.getByRole('link', { name: /Open Daily Review/ })).toHaveAttribute('target', '_blank');
        await frame.getByRole('button', { name: 'Close', exact: true }).tap();
        await expect(frame.locator('button.drug')).toHaveCount(0);
        await expect(frame.locator('#status')).toBeEmpty();
        await expect(frame.getByRole('link', { name: /practice question/ })).toHaveAttribute('target', '_blank');
        const opened = page.waitForEvent('popup');
        await frame.getByRole('link', { name: /Monitoring & Labs/ }).tap();
        const related = await opened;
        await expect(related).toHaveURL(/\?page=med_monitoring\.md/);
        await related.close();
        await expect(frame.locator('#dname')).toHaveText(agent.generic);
        expect(page.url()).toBe(initialRoute);
      }
      await frame.locator('#depth-toggle').focus();
      await page.keyboard.press('Escape');
      await expect(input).toHaveValue(name);
      await expect(row).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(frame.locator('#dname')).toHaveText(agent.generic);
      const back = lookup.getByRole('button', { name: 'Return to reading' });
      await back.hover();
      await page.mouse.wheel(0, 520);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(Math.abs(await paragraph.evaluate(el => el.getBoundingClientRect().top) - position)).toBeLessThanOrEqual(2);
      await back.tap();
      await expect(lookup).toHaveCount(0);
      await expect(search).toHaveCount(0);
      expect(page.url()).toBe(initialRoute);
      expect(await original.evaluate(el => el.isConnected)).toBe(true);
      await expect.poll(async () => Math.abs(await paragraph.evaluate(el => el.getBoundingClientRect().top) - position)).toBeLessThanOrEqual(2);
      await expectHealthy(page);
    });
  }

  test('tapping a medication in a reading returns to the same word after the card list arrives', async ({ page }, testInfo) => {
    let release;
    const ready = new Promise(resolve => { release = resolve; });
    await page.route('**/pharmacy_public.json', async route => {
      await ready;
      await route.fulfill({ json: feed([agent]) });
    });
    await seedApp(page, testInfo);
    await controlledReading(page, READING_REF, 'Compare **Studybrand** with the notes from yesterday.');
    await page.goto('/?page=' + READING_REF);
    await readingReady(page);
    const paragraph = page.locator('.fd-article__body p').filter({ hasText: 'Compare Studybrand' });
    await paragraph.evaluate(el => window.scrollTo(0, scrollY + el.getBoundingClientRect().top - 160));
    const original = await paragraph.elementHandle();
    const position = () => original.evaluate(el => ({ y: scrollY, top: el.getBoundingClientRect().top }));
    const before = await position();
    const url = page.url();
    const word = paragraph.locator('[data-fd-reading-pharmacy="study-med"]');
    await expect(word).toHaveCount(0);
    release();
    await expect(word).toHaveText('Studybrand');
    await expect(word).toBeInViewport();
    await word.tap();
    const lookup = page.getByRole('dialog', { name: 'Study medication · Pharmacy card' });
    const frame = lookup.frameLocator('iframe');
    await expect(frame.locator('#dname')).toHaveText(agent.generic);
    await expect(lookup.getByRole('button', { name: 'Back to search results' })).toHaveCount(0);
    await lookup.getByRole('button', { name: 'Return to reading' }).tap();
    await expect(word).toBeFocused();
    expect(await position()).toEqual(before);
    await page.keyboard.press('Enter');
    await expect(frame.locator('#dname')).toHaveText(agent.generic);
    await page.keyboard.press('Tab');
    await expect(frame.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(frame.locator('#depth-toggle')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(word).toBeFocused();
    expect(await original.evaluate(el => el.isConnected)).toBe(true);
    expect(await position()).toEqual(before);
    expect(page.url()).toBe(url);
    await expectHealthy(page);
  });

  async function findStudybrand(page, testInfo) {
    await seedApp(page, testInfo);
    await page.goto('/?tab=library');
    await openHeaderSearch(page);
    await page.getByRole('textbox', { name: 'Search resources' }).fill('Studybrand');
    const row = page.locator('[data-fd-pharmacy-card="study-med"]');
    await expect(row).toBeVisible();
    return row;
  }

  const renamed = { ...agent, brands: ['Newbrand'] };
  const other = { ...agent, id: 'other-med', generic: 'Other medication' };
  for (const [change, freshAgents] of [
    ['a card withdrawn', []],
    ['a brand removed from a reviewed card', [renamed]],
    ['a brand reassigned to another reviewed card', [renamed, other]],
    ['a brand shared by two reviewed cards', [agent, other]],
  ]) {
    test(`${change} between search and opening is unavailable in the lookup`, async ({ page }, testInfo) => {
      let agents = [agent];
      await page.route(publicFeedUrl, route => route.fulfill({ json: feed(agents) }));
      const row = await findStudybrand(page, testInfo);
      agents = freshAgents;
      await row.tap();
      const frame = page.frameLocator('[data-pharmacy-lookup] iframe');
      await expect(frame.locator('#status')).toHaveText('This medication card is unavailable.');
      await expect(frame.locator('#detail')).toBeEmpty();
      await expect(frame.locator('button.drug')).toHaveCount(0);
      await page.getByRole('button', { name: 'Close lookup' }).tap();
      await expect(page.locator('.fd-library')).toBeVisible();
      await expectHealthy(page);
    });
  }

  test('each tap reads the current card and the first read overlaps the frame load', async ({ page }, testInfo) => {
    let freshReviewer = '';
    let feedStarted = false, frameStarted = false;
    let releaseFeed, releaseFrame;
    const heldFeed = new Promise(resolve => { releaseFeed = resolve; });
    const heldFrame = new Promise(resolve => { releaseFrame = resolve; });
    await page.route(publicFeedUrl, async route => {
      if (!freshReviewer) return route.fulfill({ json: feed([agent]) });
      feedStarted = true;
      await heldFeed;
      const reviewed = { ...agent, review: { ...agent.review, reviewer: freshReviewer } };
      await route.fulfill({ json: feed([reviewed]) });
    });
    await page.route('**/tools/pharmacy.html?*', async route => {
      frameStarted = true;
      await heldFrame;
      await route.continue();
    });
    const row = await findStudybrand(page, testInfo);
    freshReviewer = 'First tap reviewer';
    const frame = page.frameLocator('[data-pharmacy-lookup] iframe');
    try {
      await row.tap();
      // Neither route can finish until both have started, independently of network timing.
      await expect.poll(() => ({ feedStarted, frameStarted })).toEqual({ feedStarted: true, frameStarted: true });
      releaseFrame();
      await expect(frame.locator('#detail')).toBeEmpty();
      releaseFeed();
      await expect(frame.locator('#dname')).toHaveText(agent.generic);
      await expect(frame.locator('.stamp')).toContainText(freshReviewer);
      await page.getByRole('button', { name: 'Back to search results' }).tap();
      freshReviewer = 'Second tap reviewer';
      await row.tap();
      await expect(frame.locator('#dname')).toHaveText(agent.generic);
      await expect(frame.locator('.stamp')).toContainText(freshReviewer);
      await expectHealthy(page);
    } finally {
      releaseFrame();
      releaseFeed();
    }
  });

  test('a failed fresh request leaves the card empty and reopening retries', async ({ page }, testInfo) => {
    let unavailable = true;
    const updated = { ...agent, review: { ...agent.review, reviewer: 'Reviewer after recovery' } };
    await page.route(publicFeedUrl, route => {
      const fresh = new URL(route.request().url()).searchParams.get('lookup') === '1';
      if (fresh && unavailable) return route.fulfill({ status: 503, body: 'Temporarily unavailable' });
      return route.fulfill({ json: feed([fresh ? updated : agent]) });
    });
    const row = await findStudybrand(page, testInfo);
    const frame = page.frameLocator('[data-pharmacy-lookup] iframe');
    await row.tap();
    await expect(frame.locator('#status')).toHaveText(/unavailable|could not be loaded/i);
    await expect(frame.locator('#detail')).toBeEmpty();
    await page.getByRole('button', { name: 'Back to search results' }).tap();
    unavailable = false;
    await row.tap();
    await expect(frame.locator('#dname')).toHaveText(agent.generic);
    await expect(frame.locator('.stamp')).toContainText(updated.review.reviewer);
  });
});

test.describe('Back to search results on a touch phone', () => {
  test.use({ viewport: PHONE, hasTouch: true });

  test('60-second update opens the timed rounds rehearsal and Back restores the selected result', async ({ page }, testInfo) => {
    await seedApp(page, testInfo);
    await page.goto('/?tab=library');
    await page.evaluate(() => {
      sessionStorage.setItem('cw_oral_session_v1', JSON.stringify({ v: 1, format: 'collateral', paused: true }));
    });
    await openHeaderSearch(page);
    const search = page.getByRole('dialog', { name: 'Search', exact: true });
    const input = search.getByRole('textbox', { name: 'Search resources' });
    await input.fill('60-second update');
    const first = search.locator('.fd-result').first();
    await expect(first).toHaveAccessibleName(/^Rehearse a 60-second rounds update/i);
    await first.tap();

    const frame = page.frameLocator('iframe.toolframe');
    const heading = frame.getByRole('heading', { name: 'Your 60-second update', exact: true });
    const start = frame.getByRole('button', { name: 'Start 60-sec practice', exact: true });
    await expect(heading).toBeInViewport();
    await expect(frame.locator('[data-oral-clock]')).toHaveText('1:00');
    await expect(start).toBeInViewport({ ratio: 1 });
    await start.tap();
    await expect(frame.getByRole('button', { name: 'Pause timer', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Back to search results', exact: true }).tap();
    await expect(input).toHaveValue('60-second update');
    const restored = search.getByRole('button', { name: /^Rehearse a 60-second rounds update/i });
    await expect(restored).toBeFocused();
    await expect(restored).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Enter');
    await expect(heading).toBeInViewport();
    await expectHealthy(page);
  });

  test('collateral task choices open the exact rehearsal and the family call workflow', async ({ page }, testInfo) => {
    await seedApp(page, testInfo);
    await page.goto('/?tab=library');
    await page.evaluate(async () => { await window.cwSearchIndexPromise; });
    await openHeaderSearch(page);
    const search = page.getByRole('dialog', { name: 'Search', exact: true });
    const input = search.getByRole('textbox', { name: 'Search resources' });
    const call = search.getByRole('button', { name: /^Make a family call/i });
    const practice = search.getByRole('button', { name: /^Practice the conversation/i });
    const back = page.getByRole('button', { name: 'Back to search results', exact: true });

    await input.fill('collateral');
    await expect(call).toBeInViewport();
    await expect(practice).toBeInViewport();
    await practice.tap();
    const frame = page.frameLocator('iframe.toolframe');
    await expect(frame.getByRole('heading', { name: 'Ask Better Collateral Questions', exact: true })).toBeVisible();
    await expect(frame.getByText(/You call a patient's sister for collateral/)).toBeVisible();
    await expect(frame.getByRole('button', { name: 'Start 20-second response' })).toBeVisible();
    const practiceRoute = new URL(page.url()).searchParams;
    expect(practiceRoute.get('tool')).toBe('communication-practice.html');
    expect(practiceRoute.get('case')).toBe('collateral_questions_001');
    await back.tap();
    await expect(input).toHaveValue('collateral');
    await expect(practice).toBeFocused();

    await call.tap();
    const reader = page.locator('.fd-reader .fd-article');
    await expect(reader).toHaveAttribute('data-ref', 'collateral_workflow.md');
    await expect(page.locator('.fd-guide-contents > summary')).toHaveText('On this page');
    await expect(page.locator('.fd-reader .fd-article__h1')).toBeInViewport();
    const workflowRoute = new URL(page.url()).searchParams;
    expect(workflowRoute.get('page')).toBe('collateral_workflow.md');
    expect(workflowRoute.has('guideFind')).toBe(false);
    expect(workflowRoute.has('guideSection')).toBe(false);
    expect(workflowRoute.has('case')).toBe(false);
    await back.tap();
    await expect(input).toHaveValue('collateral');
    await expect(call).toBeFocused();
    await expect(practice).toBeVisible();

    await input.fill('collateral call');
    await expect(call).toHaveCount(0);
    await expect(practice).toHaveCount(0);
    await expectHealthy(page);
  });

  test('collateral task choices leave the first tap and Enter on a mixed safety query with the safety card', async ({ page }, testInfo) => {
    await seedApp(page, testInfo);
    await page.goto('/?tab=library');
    await page.evaluate(async () => { await window.cwSearchIndexPromise; });
    await openHeaderSearch(page);
    const search = page.getByRole('dialog', { name: 'Search', exact: true });
    const input = search.getByRole('textbox', { name: 'Search resources' });
    const query = 'call family about suicidal thoughts';
    await input.fill(query);
    const first = search.locator('.fd-result').first();
    await expect(first).toHaveAttribute('data-fd-safety', 'pg_suicide.md');
    await expect(search.getByRole('button', { name: /^Make a family call/i })).toHaveCount(0);
    await expect(search.getByRole('button', { name: /^Practice the conversation/i })).toHaveCount(0);
    await first.tap();
    const safety = page.getByRole('dialog', { name: 'Suicide Risk & Safety', exact: true });
    await expect(safety).toBeVisible();
    await safety.getByRole('button', { name: 'Back to search results', exact: true }).tap();
    await expect(input).toHaveValue(query);
    await expect(first).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(safety).toBeVisible();
    await expectHealthy(page);
  });

  async function expandedSearch(page, testInfo) {
    await seedApp(page, testInfo);
    await page.goto('/?tab=library');
    // Settle the real index before taking a result-list snapshot; delayed hydration has its
    // own regression below and must not make this navigation assertion depend on timing.
    await page.evaluate(async () => { await window.cwSearchIndexPromise; });
    await openHeaderSearch(page);
    const search = page.getByRole('dialog', { name: 'Search', exact: true });
    await search.getByRole('textbox', { name: 'Search resources', exact: true }).fill('treatment');
    await search.getByRole('button', { name: 'Show all matches', exact: true }).tap();
    await expect(search.getByRole('button', { name: 'Show top 8', exact: true })).toHaveAttribute('aria-expanded', 'true');
    expect(await search.locator('.fd-result').count()).toBeGreaterThan(8);
    return search;
  }

  async function resultIdentity(search) {
    return search.locator('.fd-result').evaluateAll(rows => rows.map(row => ({
      action: row.hasAttribute('data-fd-safety') ? 'safety' : 'open',
      ref: row.getAttribute('data-fd-safety') || row.getAttribute('data-fd-open') || row.getAttribute('href'),
    })));
  }

  async function expectResultDestination(page, ref) {
    const urlKey = ref.endsWith('.md') ? 'page' : 'tool';
    await expect.poll(() => new URL(page.url()).searchParams.get(urlKey)).toBe(ref);
    if (urlKey === 'page') {
      await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', ref);
      await expect(page.locator('.fd-reader .fd-article__body')).toBeVisible();
    } else {
      const frame = page.locator('iframe.toolframe');
      await expect(frame).toBeVisible();
      expect(new URL(await frame.getAttribute('src'), page.url()).pathname).toBe(`/tools/${ref}`);
      await expect(page.frameLocator('iframe.toolframe').getByRole('heading', { name: 'Your 60-second update' })).toBeVisible();
    }
  }

  for (const firstKind of ['reading', 'tool']) {
    test(`${firstKind}: keeps query, expanded rows, selected action and scroll before opening another result`, async ({ page }, testInfo) => {
      const search = await expandedSearch(page, testInfo);
      const body = search.locator('.fd-searchpanel__body');
      const reading = search.locator('.fd-result[data-fd-open$=".md"]').last();
      const tool = search.locator('.fd-result[data-fd-open="oral.html"]');
      const first = firstKind === 'reading' ? reading : tool;
      const second = firstKind === 'reading' ? tool : reading;
      const firstRef = await first.getAttribute('data-fd-open');
      const secondRef = await second.getAttribute('data-fd-open');
      expect(firstRef).not.toBe(secondRef);
      const rows = await resultIdentity(search);
      await first.scrollIntoViewIfNeeded();
      await expect(first).toBeInViewport({ ratio: 1 });
      const scrollTop = await body.evaluate(el => el.scrollTop);
      expect(scrollTop, 'the first result is reached by scrolling the expanded list').toBeGreaterThan(100);
      await first.tap();
      await expect(search).toHaveCount(0);
      await expectResultDestination(page, firstRef);

      const back = page.getByRole('button', { name: 'Back to search results', exact: true });
      await expect(back).toBeVisible();
      await back.tap();
      await expect(search).toBeVisible();
      await expect(search.getByRole('textbox', { name: 'Search resources', exact: true })).toHaveValue('treatment');
      await expect(search.getByRole('button', { name: 'Show top 8', exact: true })).toHaveAttribute('aria-expanded', 'true');
      expect(await resultIdentity(search)).toEqual(rows);
      await expect(first).toBeFocused();
      await expect(first).toBeInViewport({ ratio: 1 });
      await expect.poll(async () => Math.abs(await body.evaluate(el => el.scrollTop) - scrollTop)).toBeLessThanOrEqual(2);
      await second.tap();
      await expect(search).toHaveCount(0);
      await expectResultDestination(page, secondRef);
      await expectHealthy(page);
    });
  }

  test('a delayed text index preserves the collapsed return list until the query is edited', async ({ page }, testInfo) => {
    const releaseIndex = await delaySearchIndex(page);
    try {
      await seedApp(page, testInfo);
      await page.goto('/?tab=library');
      await openHeaderSearch(page);
      const search = page.getByRole('dialog', { name: 'Search', exact: true });
      const input = search.getByRole('textbox', { name: 'Search resources', exact: true });
      const body = search.locator('.fd-searchpanel__body');
      await input.fill('treatment');
      await expect(search.locator('.fd-result')).toHaveCount(8);
      await expect(search.getByRole('button', { name: 'Show all matches', exact: true })).toHaveAttribute('aria-expanded', 'false');
      const rows = await resultIdentity(search);
      const summary = await body.getAttribute('aria-label');
      const selected = search.locator('.fd-result[data-fd-open$=".md"]').last();
      const ref = await selected.getAttribute('data-fd-open');
      await selected.scrollIntoViewIfNeeded();
      const scrollTop = await body.evaluate(el => el.scrollTop);
      await selected.tap();
      await expect(search).toHaveCount(0);
      await expectResultDestination(page, ref);

      releaseIndex();
      await page.evaluate(async () => { await window.cwSearchIndexPromise; });
      await page.getByRole('button', { name: 'Back to search results', exact: true }).tap();
      await expect(input).toHaveValue('treatment');
      await expect(search.getByRole('button', { name: 'Show all matches', exact: true })).toHaveAttribute('aria-expanded', 'false');
      await expect(body).toHaveAttribute('aria-label', summary);
      expect(await resultIdentity(search)).toEqual(rows);
      await expect(selected).toBeFocused();
      await expect(selected).toBeInViewport({ ratio: 1 });
      await expect.poll(async () => Math.abs(await body.evaluate(el => el.scrollTop) - scrollTop)).toBeLessThanOrEqual(2);

      // Editing the same term releases the snapshot. The now-loaded real index contributes
      // page-text matches, which could not appear while its response was held above.
      await input.fill('treatment ');
      await search.getByRole('button', { name: 'Show all matches', exact: true }).tap();
      await expect(search.locator('.fd-result__meta').filter({ hasText: 'mentioned in the text' }).first()).toBeVisible();
      await expectHealthy(page);
    } finally {
      releaseIndex();
    }
  });

  test('safety result and its full page return to the search row before opening another reading', async ({ page }, testInfo) => {
    await seedApp(page, testInfo);
    await page.goto('/?tab=library');
    await page.evaluate(async () => { await window.cwSearchIndexPromise; });
    await openHeaderSearch(page);
    const search = page.getByRole('dialog', { name: 'Search', exact: true });
    const input = search.getByRole('textbox', { name: 'Search resources', exact: true });
    await input.fill('suicide');
    const row = search.locator('.fd-result[data-fd-safety="pg_suicide.md"]');
    await expect(row).toBeVisible();
    await row.tap();
    await expect(search).toHaveCount(0);
    const safety = page.locator('.fd-sheet[role="dialog"]');
    await expect(safety).toBeVisible();
    await safety.getByRole('button', { name: 'Back to search results', exact: true }).tap();
    await expect(safety).toHaveCount(0);
    await expect(input).toHaveValue('suicide');
    await expect(row).toBeFocused();
    await row.tap();
    await safety.getByRole('button', { name: 'Open the full page →', exact: true }).tap();
    await expect(safety).toHaveCount(0);
    await expectResultDestination(page, 'pg_suicide.md');
    await page.getByRole('button', { name: 'Back to search results', exact: true }).tap();
    await expect(input).toHaveValue('suicide');
    await expect(row).toBeFocused();
    const reading = search.locator('.fd-result[data-fd-open$=".md"]').first();
    const ref = await reading.getAttribute('data-fd-open');
    await reading.tap();
    await expect(search).toHaveCount(0);
    await expectResultDestination(page, ref);
    await expectHealthy(page);
  });

  test('a reader opened directly keeps its ordinary return control', async ({ page }, testInfo) => {
    await seedApp(page, testInfo, { state: { tab: 'library', fromTab: 'library' } });
    await page.goto('/?page=t_mood.md');
    await expectResultDestination(page, 't_mood.md');
    await expect(page.getByRole('button', { name: 'Back to search results', exact: true })).toHaveCount(0);
    const back = page.locator('.fd-reader__back[data-fd-back]');
    await expect(back).toBeVisible();
    await back.tap();
    await expect(page.locator('.fd-library')).toBeVisible();
    await expectHealthy(page);
  });
});

test('search recovery edits and browses with usable targets at phone and desktop widths', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/?tab=today');
  const unbrokenQuery = 'z'.repeat(256);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await openHeaderSearch(page);
    const search = page.getByRole('dialog', { name: 'Search', exact: true });
    const input = search.getByRole('textbox', { name: 'Search resources', exact: true });
    await input.fill(unbrokenQuery);
    const recovery = search.getByRole('group', { name: 'Search recovery', exact: true });
    await expect(recovery).toBeVisible();
    await expect(search.locator('.fd-searchpanel__empty')).toContainText(unbrokenQuery);
    expect(await search.locator('.fd-searchpanel__body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    for (const button of await recovery.getByRole('button').all()) {
      const box = await button.boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await recovery.getByRole('button', { name: 'Edit search', exact: true }).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(unbrokenQuery);
    await input.fill('suicide');
    await expect(recovery).toHaveCount(0);
    await expect(search.locator('.fd-result').first()).toHaveAttribute('data-fd-safety', 'pg_suicide.md');
    await input.fill('zzzzqqq');
    await recovery.getByRole('button', { name: 'Browse the Library', exact: true }).click();
    await expect(search).toHaveCount(0);
    await expect(page.locator('.fd-library')).toBeVisible();
  }
});

test.describe('phone search spelling suggestions', () => {
  test.use({ viewport: PHONE, hasTouch: true });

  for (const [typo, correction, result] of [
    ['delerium', 'delirium', '[data-fd-safety="delirium.md"]'],
    ['akathesia', 'akathisia', '[data-fd-open="med_monitoring.md"]'],
  ]) {
    test(`tapping the correction for ${typo} reruns the search`, async ({ page }, testInfo) => {
      await seedApp(page, testInfo);
      await page.goto('/?tab=today');
      await openHeaderSearch(page);
      const search = page.getByRole('dialog', { name: 'Search', exact: true });
      const input = search.getByRole('textbox', { name: 'Search resources', exact: true });
      await input.fill(typo);
      const suggestion = search.getByRole('button', { name: `Did you mean ${correction}?`, exact: true });
      await expect(suggestion).toBeVisible();
      await expect(input).toHaveValue(typo);
      await expect(search.locator('#fd-search-results')).toHaveAccessibleName('0 results');
      await suggestion.tap();
      await expect(input).toHaveValue(correction);
      await expect(search.locator(result)).toBeVisible();
      await expect(search.getByRole('button', { name: /^Did you mean / })).toHaveCount(0);
      await expectHealthy(page);
    });
  }

  test('a late page-text match for the original spelling suppresses the correction', async ({ page }, testInfo) => {
    const typo = 'akathesia';
    const releaseIndex = await delaySearchIndex(page, typo);
    await seedApp(page, testInfo);
    await page.goto('/?tab=today');
    await openHeaderSearch(page);
    const search = page.getByRole('dialog', { name: 'Search', exact: true });
    const input = search.getByRole('textbox', { name: 'Search resources', exact: true });
    try {
      await input.fill(typo);
      await expect(search.locator('#fd-search-results')).toHaveAccessibleName('0 results');
      await expect(search.getByRole('button', { name: 'Did you mean akathisia?', exact: true })).toBeVisible();
    } finally {
      releaseIndex();
    }
    await expect(search.locator('[data-fd-open="t_mood.md"]')).toBeVisible();
    await expect(input).toHaveValue(typo);
    await expect(search.getByRole('button', { name: /^Did you mean / })).toHaveCount(0);
    await expectHealthy(page);
  });
});

test('related search terms update the transient query with safety first on phone and desktop', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/?tab=today');
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await openHeaderSearch(page);
    const search = page.getByRole('dialog', { name: 'Search', exact: true });
    const input = search.getByRole('textbox', { name: 'Search resources', exact: true });
    await input.fill('suicide qtc');
    const related = search.getByRole('group', { name: 'Related search terms', exact: true });
    await expect(related.getByRole('button')).toHaveCount(3);
    await expect(search.locator('.fd-result').first()).toHaveAttribute('data-fd-safety', 'pg_suicide.md');
    const expand = search.getByRole('button', { name: 'Show all matches', exact: true });
    if (await expand.count()) await expand.click();
    const term = related.getByRole('button', { name: 'suicide qt prolongation', exact: true });
    await term.scrollIntoViewIfNeeded();
    const box = await term.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await term.focus();
    await term.press('Enter');
    await expect(input).toHaveValue('suicide qt prolongation');
    await expect(input).toBeFocused();
    await expect(search.locator('.fd-result').first()).toHaveAttribute('data-fd-safety', 'pg_suicide.md');
    await expect(search.getByRole('button', { name: 'Show top 8', exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => Object.values(localStorage).join('\n'))).not.toContain('suicide qt prolongation');
    await input.fill('zzzzqqq');
    await expect(related).toHaveCount(0);
    await input.press('Escape');
  }
  await expectHealthy(page);
});

test('search recovery Capture starts blank, returns to the query and saves only an explicit question', async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  await seedApp(page, testInfo);
  await page.goto('/?tab=today');
  const questions = () => page.evaluate(() => localStorage.getItem('cw_capture_v1'));
  const before = await questions();
  await openHeaderSearch(page);
  const search = page.getByRole('dialog', { name: 'Search', exact: true });
  const input = search.getByRole('textbox', { name: 'Search resources', exact: true });
  await input.fill('zzzzqqq');
  const ask = search.getByRole('button', { name: 'Save a question for supervision', exact: true });
  await ask.click();
  const capture = page.getByRole('dialog', { name: 'Capture a question', exact: true });
  const editor = capture.getByRole('textbox', { name: 'Your question, no patient identifiers', exact: true });
  await expect(search).toHaveCount(0);
  await expect(page.locator('[role="dialog"][aria-modal="true"]:visible')).toHaveCount(1);
  await expect(editor).toHaveValue('');
  await expect(editor).toBeFocused();
  expect(await questions()).toBe(before);
  expect(await page.evaluate(() => Object.values(localStorage).join('\n'))).not.toContain('zzzzqqq');
  await editor.press('Escape');
  await expect(capture).toHaveCount(0);
  await expect(input).toHaveValue('zzzzqqq');
  await expect(input).toBeFocused();
  expect(await questions()).toBe(before);
  await input.press('Escape');
  await expect(search).toHaveCount(0);
  await expect(page.locator('.fd-header .fd-searchbtn:visible')).toBeFocused();
  await openHeaderSearch(page);
  await expect(input).toHaveValue('');
  await input.fill('zzzzqqq');
  await ask.click();
  await expect(editor).toHaveValue('');
  await editor.fill('How do I describe the mental status exam?');
  await capture.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(capture.getByText('Saved on this device', { exact: true })).toBeVisible();
  const saved = JSON.parse(await questions());
  expect(saved.items.map(item => item.text)).toEqual(['How do I describe the mental status exam?']);
  expect(await questions()).not.toContain('zzzzqqq');
  await capture.getByRole('button', { name: 'Open now', exact: true }).click();
  await expect(capture).toHaveCount(0);
  await expect(search).toHaveCount(0);
  await expect(page.locator('.fd-reader')).toBeVisible();
  await expectHealthy(page);
});

for (const scenario of [
  { name: 'safety result', query: 'Ativan alcohol-withdrawal', ref: 't_sud.md', safety: true },
  { name: 'reading result', query: 'Medication Monitoring & Labs', ref: 'med_monitoring.md' },
  { name: 'pending-high reading', query: 'Ativan alcohol-withdrawal', ref: 't_sud.md', safety: true, pending: true },
  { name: 'guide passage arrival', query: 'Ativan alcohol-withdrawal', ref: 't_sud.md', safety: true, guide: true },
]) {
  test(`phone search: Enter survives late reading completion — ${scenario.name}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 844 });
    await seedApp(page, testInfo);
    await pinGovernance(page, READING_REF, scenario.pending
      ? { status: 'pending', riskLevel: 'high' }
      : { status: 'reviewed', riskLevel: 'low' });
    let releaseReading, requested = false;
    const held = new Promise(resolve => { releaseReading = resolve; });
    await page.route(`**/content/${READING_REF}`, async route => {
      requested = true;
      await held;
      await route.fulfill({ contentType: 'text/markdown', body: scenario.guide
        ? '# Study notes\n\n## Mood\n\nMood passage for testing navigation.\n\n## Next section\n\nMore study notes.'
        : '# Study notes\n\n### Delayed reading\n\nA synthetic passage for testing navigation.' });
    });
    try {
      await page.goto('/?tab=today');
      await openHeaderSearch(page);
      const search = page.getByRole('dialog', { name: 'Search', exact: true });
      const input = search.getByRole('textbox', { name: 'Search resources', exact: true });
      await input.fill('mood');
      const reading = search.locator(`[data-fd-open="${READING_REF}"]`);
      await reading.click();
      await expect.poll(() => requested).toBe(true);
      await openHeaderSearch(page);
      await input.fill(scenario.query);
      await expect(search.locator('.fd-result').first()).toHaveAttribute(
        scenario.safety ? 'data-fd-safety' : 'data-fd-open', scenario.ref);
      await expect(input).toBeFocused();

      releaseReading();
      await expect(page.locator('#routeStatus')).toHaveText('Mood loaded');
      // The guide/reading-place arrival runs on the next frame, after the load announcement.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (scenario.pending) await expect(page.locator('.governance-notice.pending-high')).toBeVisible();
      if (scenario.guide) {
        await expect(page.getByLabel('Find in this guide', { exact: true })).toHaveValue('mood');
        await expect(page.locator('.fd-guide-arrival')).toContainText('1 matching passage in this guide.');
      }
      await expect(input).toBeFocused();
      // locator.press() would refocus the field and conceal a stolen-focus regression.
      await page.keyboard.press('Enter');
      // C2 (2026-10-17): Enter in the field shows the list -- focus lands on the first row and
      // nothing opens; a second Enter opens the row the learner can now see.
      await expect(search).toHaveCount(1);
      await expect(search.locator('.fd-result').first()).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(search).toHaveCount(0);
      if (scenario.safety) await expect(page.getByRole('dialog', { name: 'Substance Use', exact: true })).toBeVisible();
      else await expect(page.locator('.fd-article')).toHaveAttribute('data-ref', scenario.ref);
      await expectHealthy(page);
    } finally {
      releaseReading();
    }
  });
}

async function expectReadingAnchor(page, index, ref = READING_REF) {
  const id = await page.locator('.fd-article__body h3').nth(index).getAttribute('id');
  await expect.poll(async () => (await readingPlaces(page))[ref]?.heading).toBe(id);
  const expectedOffset = (await readingPlaces(page))[ref].offset;
  expect(expectedOffset).toBeGreaterThanOrEqual(79);
  expect(expectedOffset).toBeLessThanOrEqual(91);
  await expect.poll(() => page.locator(`#${id}`).evaluate(heading =>
    window.scrollY - (heading.getBoundingClientRect().top + window.scrollY))).toBeGreaterThan(expectedOffset - 12);
  await expect.poll(() => page.locator(`#${id}`).evaluate(heading =>
    window.scrollY - (heading.getBoundingClientRect().top + window.scrollY))).toBeLessThan(expectedOffset + 12);
}

test('reading place: reload and phone reflow restore the second heading; Start at top stays cleared', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 650 });
  await seedApp(page, testInfo);
  await controlledReading(page);
  await page.goto(`/?page=${READING_REF}`);
  const reader = await readingReady(page);
  await expect(reader.locator('[data-fd-reading-status]')).toHaveText(READING_SUCCESS);
  expect((await readingPlaces(page))[READING_REF]).toBeUndefined();
  await scrollReadingTo(page, 1);
  await expect.poll(async () => (await readingPlaces(page))[READING_REF]?.heading).toBe(
    await reader.locator('.fd-article__body h3').nth(1).getAttribute('id'));
  const saved = (await readingPlaces(page))[READING_REF];
  expect(saved.offset).toBeGreaterThanOrEqual(79);
  expect(saved.offset).toBeLessThanOrEqual(91);
  await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
  await page.reload();
  await readingReady(page);
  await expectReadingAnchor(page, 1);
  await page.screenshot({ path: join(tmpdir(), `device-reading-place-${audience(testInfo).role}-desktop.png`) });
  await page.setViewportSize(PHONE);
  await expectReadingAnchor(page, 1);
  await page.reload();
  await readingReady(page);
  await expectReadingAnchor(page, 1);
  await page.screenshot({ path: join(tmpdir(), `device-reading-place-${audience(testInfo).role}-phone.png`) });
  await expect(reader.locator('[data-fd-reading-top]')).toBeVisible();
  await reader.locator('[data-fd-reading-top]').click();
  await expect.poll(async () => (await readingPlaces(page))[READING_REF]).toBeUndefined();
  const clearedY = await page.evaluate(() => window.scrollY);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect((await readingPlaces(page))[READING_REF]).toBeUndefined();
  await page.reload();
  await readingReady(page);
  // Native restoration may preserve the position, or startup may reset to document top.
  // Neither route may drift downward or create a new bookmark.
  const firstReloadY = await page.evaluate(() => window.scrollY);
  expect(firstReloadY).toBeLessThanOrEqual(clearedY + 0.5);
  expect((await readingPlaces(page))[READING_REF]).toBeUndefined();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await page.reload();
  await readingReady(page);
  expect(await page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(firstReloadY + 0.5);
  expect((await readingPlaces(page))[READING_REF]).toBeUndefined();
  await scrollReadingTo(page, 2);
  await expect.poll(async () => (await readingPlaces(page))[READING_REF]?.heading).toBe(
    await reader.locator('.fd-article__body h3').nth(2).getAttribute('id'));
  await expectHealthy(page);
});

test('reading place: a font-delayed native reload cannot recreate a cleared bookmark', async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  await seedApp(page, testInfo);
  await controlledReading(page);
  await page.goto(`/?page=${READING_REF}`);
  await readingReady(page);
  await scrollReadingTo(page, 1);
  await expectReadingAnchor(page, 1);
  await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
  await page.reload();
  await readingReady(page);
  await page.locator('[data-fd-reading-top]').click();
  await expect.poll(async () => (await readingPlaces(page))[READING_REF]).toBeUndefined();
  const clearedY = await page.evaluate(() => window.scrollY);
  let releaseFont, fontRequested = false;
  const heldFont = new Promise(resolve => { releaseFont = resolve; });
  await page.route('**/fonts/*.woff2', async route => {
    const response = await routeFetchWithRetry(route);
    fontRequested = true;
    await heldFont;
    await route.fulfill({ response });
  });
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('.fd-article__body h3')).toHaveCount(3);
    await expect(page.locator('#fdApp')).not.toHaveAttribute('inert');
    await expect.poll(() => fontRequested).toBe(true);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await page.evaluate(() => document.readyState)).toBe('interactive');
    expect((await readingPlaces(page))[READING_REF]).toBeUndefined();
    releaseFont();
    await page.waitForLoadState('load');
    await readingReady(page);
    // Let native restoration and the reader's arrival frame complete, then flush any pending
    // save synchronously. No arbitrary debounce sleep and no change to native restoration.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
      window.dispatchEvent(new Event('pagehide')); resolve();
    }))));
    expect(await page.evaluate(() => history.scrollRestoration)).toBe('auto');
    expect(await page.evaluate(() => window.scrollY)).toBeLessThanOrEqual(clearedY + 0.5);
    expect((await readingPlaces(page))[READING_REF]).toBeUndefined();
    await expectHealthy(page);
  } finally {
    releaseFont();
  }
});

test('reading place: a removed heading opens at top and deletes only that reading', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await controlledReading(page);
  await page.goto(`/?page=${READING_REF}`);
  await readingReady(page);
  await page.locator('.fd-reader__back:visible').evaluate(button => button.click());
  await expect(page.locator('.fd-today')).toBeVisible();
  await page.evaluate(ref => {
    sessionStorage.setItem('__fd_test_preserve_seed', '1');
    const state = JSON.parse(localStorage.getItem('cw_frontdoor_v1'));
    state.readingPlaces = {
      [ref]: { heading: 'fd-reading-removed-heading', offset: 120, updatedAt: 100 },
      'other.md': { heading: 'fd-reading-other', offset: 42, updatedAt: 101 },
    };
    localStorage.setItem('cw_frontdoor_v1', JSON.stringify(state));
  }, READING_REF);
  await page.goto(`/?page=${READING_REF}`);
  const reader = await readingReady(page);
  await expect.poll(async () => (await readingPlaces(page))[READING_REF]).toBeUndefined();
  expect((await readingPlaces(page))['other.md']).toEqual({ heading: 'fd-reading-other', offset: 42, updatedAt: 101 });
  expect(await page.evaluate(() => window.scrollY)).toBeLessThan(20);
  await expect(reader.locator('[data-fd-reading-top]')).toBeHidden();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect((await readingPlaces(page))[READING_REF]).toBeUndefined();
  await expectHealthy(page);
});

// "Before the debounce" is arranged inside ONE page task, not across Playwright round trips.
// The controller binds the page's own setTimeout when the reader mounts, so a page.clock
// installed afterwards does not hold its 150 ms debounce: it runs on real time. These tests
// used to install the clock and fast-forward it; on a loaded runner the real debounce fired
// between two round trips and the test either failed (the abandoned section was saved first,
// then the top anchor) or passed without reaching the path it names (resize found nothing
// pending to flush). The debounce logic itself is pinned with injected timers in
// tests/fd-wire.test.mjs; these pin the same behaviour in a real browser.
async function scrollThen(page, index, after) {
  await page.locator('.fd-article__body h3').nth(index).evaluate((heading, then) => {
    window.scrollTo(0, heading.getBoundingClientRect().top + window.scrollY + 85);
    window.dispatchEvent(new Event('scroll'));
    if (then === 'resize') window.dispatchEvent(new Event('resize'));
    if (then === 'top') { window.scrollTo(0, 0); window.dispatchEvent(new Event('scroll')); }
  }, after);
}

test('reading place: pending scroll survives resize before the debounce', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 650 });
  await seedApp(page, testInfo);
  await controlledReading(page);
  await page.goto(`/?page=${READING_REF}`);
  await readingReady(page);
  await scrollReadingTo(page, 1);
  await expectReadingAnchor(page, 1);
  // Section 3 is still pending when the resize lands, so only the resize's flush can save it:
  // were the flush lost, the reflow would restore the saved section 2 over it.
  await scrollThen(page, 2, 'resize');
  await page.setViewportSize(PHONE);
  await expectReadingAnchor(page, 2);
  await expectHealthy(page);
});

test('reading place: returning to the fresh position cancels an abandoned pending section', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 650 });
  await seedApp(page, testInfo);
  await controlledReading(page);
  await page.goto(`/?page=${READING_REF}`);
  const reader = await readingReady(page);
  await expect(reader.locator('[data-fd-reading-status]')).toHaveText(READING_SUCCESS);
  await scrollThen(page, 2, 'top');
  // Real time, well past the 150 ms debounce: a cancelled section must stay unsaved.
  await page.waitForTimeout(400);
  expect((await readingPlaces(page))[READING_REF]).toBeUndefined();
  await page.setViewportSize(PHONE);
  // This next move is after resize, not during its one-frame restore window.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect((await readingPlaces(page))[READING_REF]).toBeUndefined();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await scrollReadingTo(page, 1);
  await expectReadingAnchor(page, 1);
  await expectHealthy(page);
});

test('reading place: Today Continue focuses once; Library and Search restore scroll without focus theft', async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  await seedClassic(page, testInfo);
  const ref = isResidentProject(testInfo.project.name) ? 'pg_interview.md' : 'welcome.md';
  await pinGovernance(page, ref, { status: 'reviewed', riskLevel: 'low' });
  await page.goto('/?tab=today');
  const continueButton = page.locator(`[data-fd-reading-resume="1"][data-fd-open="${ref}"]:visible`).first();
  await expect(continueButton).toBeVisible();
  const searchTitle = (await continueButton.locator('.fd-continue__title,.fd-lastread__title').textContent())
    .replace(/^You were reading:\s*/, '').trim();
  await controlledReading(page, ref);
  await continueButton.click();
  await readingReady(page, ref);
  await scrollReadingTo(page, 1);
  await expect.poll(async () => (await readingPlaces(page))[ref]?.heading).toBe(
    await page.locator('.fd-article__body h3').nth(1).getAttribute('id'));
  const resumeId = (await readingPlaces(page))[ref].heading;
  await page.locator('.fd-reader__back:visible').evaluate(button => button.click());
  await expect(page.locator('.fd-today')).toBeVisible();
  await page.evaluate(id => {
    window.__readingFocusCalls = 0;
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function(...args) {
      if (this.id === id) window.__readingFocusCalls++;
      return focus.apply(this, args);
    };
  }, resumeId);
  await page.locator(`[data-fd-reading-resume="1"][data-fd-open="${ref}"]:visible`).first().click();
  await readingReady(page, ref);
  await expectReadingAnchor(page, 1, ref);
  await expect(page.locator('.fd-article__body h3').nth(1)).toBeFocused();
  expect(await page.evaluate(() => window.__readingFocusCalls)).toBe(1);
  await page.locator('.fd-reader__back:visible').evaluate(button => button.click());
  await openHeaderSearch(page);
  await page.getByRole('dialog', { name: 'Search' }).getByRole('button', { name: 'Browse the Library' }).click();
  const full = page.locator('[data-fd-library-view="full"]:visible');
  if (await full.count()) await full.click();
  const libraryLink = page.locator(`[data-fd-open="${ref}"]:visible`).first();
  await expect(libraryLink).toBeVisible();
  await libraryLink.click();
  await readingReady(page, ref);
  await expectReadingAnchor(page, 1, ref);
  await expect(page.locator('.fd-reader:visible .fd-article__h1')).toBeFocused();
  expect(await page.evaluate(() => window.__readingFocusCalls)).toBe(1);
  await openHeaderSearch(page);
  const dialog = page.getByRole('dialog', { name: 'Search' });
  await expect(dialog.getByRole('textbox', { name: 'Search resources' })).toBeFocused();
  await expect(page.locator('.fd-article__body h3').nth(1)).not.toBeFocused();
  await dialog.getByRole('textbox', { name: 'Search resources' }).fill(searchTitle);
  await dialog.locator(`[data-fd-open="${ref}"]:visible`).first().click();
  await readingReady(page, ref);
  await expectReadingAnchor(page, 1, ref);
  await expect(page.locator('.fd-reader:visible .fd-article__h1')).toBeFocused();
  expect(await page.evaluate(() => window.__readingFocusCalls)).toBe(1);
  await expectHealthy(page);
});

test('reading place: Back flushes pending scroll and failed device write shows failure copy', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await controlledReading(page);
  await page.goto(`/?page=${READING_REF}`);
  const reader = await readingReady(page);
  const thirdId = await reader.locator('.fd-article__body h3').nth(2).getAttribute('id');
  await scrollReadingTo(page, 2);
  await page.evaluate(() => document.querySelector('.fd-reader__back').click());
  await expect.poll(async () => (await readingPlaces(page))[READING_REF]?.heading).toBe(thirdId);
  await page.goto(`/?page=${READING_REF}`);
  await readingReady(page);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === 'cw_frontdoor_v1') throw new Error('simulated quota error');
      return original.call(this, key, value);
    };
  });
  await scrollReadingTo(page, 1);
  await expect(reader.locator('[data-fd-reading-status]')).toHaveText(READING_FAILURE);
  await expect(reader.locator('[data-fd-reading-status]')).not.toHaveText(READING_SUCCESS);
  await expectHealthy(page);
});

test('reading place: fresh storage failure is shown immediately without a bookmark', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await controlledReading(page);
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === 'cw_frontdoor_v1') throw new Error('simulated quota error');
      return original.call(this, key, value);
    };
  });
  await page.goto(`/?page=${READING_REF}`);
  const reader = await readingReady(page);
  await expect(reader.locator('[data-fd-reading-status]')).toHaveText(READING_FAILURE);
  expect((await readingPlaces(page))[READING_REF]).toBeUndefined();
  await expectHealthy(page);
});

test('reading place: Settings erase survives reload and pagehide', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await controlledReading(page);
  await page.goto(`/?page=${READING_REF}`);
  await readingReady(page);
  await scrollReadingTo(page, 1);
  await expect.poll(async () => Boolean((await readingPlaces(page))[READING_REF])).toBe(true);
  await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
  await page.locator('.fd-settingsbtn:visible').click();
  await page.locator('[data-fd-clear-ask]:visible').click();
  await Promise.all([
    page.waitForEvent('load'),
    page.locator('[data-fd-clear-confirm]:visible').click(),
  ]);
  expect(await page.evaluate(() => localStorage.getItem('cw_frontdoor_v1'))).toBeNull();
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  expect(await page.evaluate(() => localStorage.getItem('cw_frontdoor_v1'))).toBeNull();
  await expectHealthy(page);
});

test('reading place: learner guides save positions; guest, tool, and faculty preview stay excluded', async ({ page }, testInfo) => {
  await controlledReading(page);
  await page.goto(`/?page=${READING_REF}`);
  const guest = await readingReady(page);
  await expect(guest.locator('[data-fd-reading-status]')).toHaveText(READING_FAILURE);
  await scrollReadingTo(page, 1);
  expect((await readingPlaces(page))[READING_REF]).toBeUndefined();
  await page.evaluate(role => {
    localStorage.setItem('cw_rotation_start', '2026-08-17');
    localStorage.setItem('cw_frontdoor_v1', JSON.stringify({ role, tab: 'today', viewWeek: 1 }));
  }, audience(testInfo).role);
  await page.goto('/?page=orientation.md');
  await expect(page.locator('.fd-reader--guide')).toBeVisible();
  await expect(page.locator('[data-fd-reading-status]')).toHaveText(READING_SUCCESS);
  await page.goto('/?tool=question-bank-practice.html');
  await expect(page.locator('.fd-reader--tool')).toBeVisible();
  await expect(page.locator('[data-fd-reading-status]')).toHaveCount(0);
  const beforePreview = await page.evaluate(() => localStorage.getItem('cw_frontdoor_v1'));
  await page.goto(`/?page=${READING_REF}&reviewKey=page:${READING_REF}&reviewToken=${'a'.repeat(32)}`);
  await expect(page.locator('#content h3')).toHaveCount(3);
  await expect(page.locator('[data-fd-reading-status]')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('cw_frontdoor_v1'))).toBe(beforePreview);
  await expectHealthy(page);
});

test('reading place: APP practice choices never enter the Front Door store', async ({ page }, testInfo) => {
  test.skip(!isResidentProject(testInfo.project.name), 'APP practice exists only on the resident build');
  await page.goto('/');
  await page.locator('[data-fd-role="app"]:visible').click();
  // Setup ends on the landing (FD_LANDING_VIEW); On shift is APP's Today tab.
  await expect(page.locator(LANDING.surface)).toBeVisible();
  await page.locator(TODAY_TAB).click();
  await expect(page.locator('.fd-app')).toBeVisible();
  await page.locator('[data-fd-app-practice-open="training-briefing"]:visible').click();
  await expect(page.locator('.fd-app-practice')).toBeVisible();
  await page.locator('[data-fd-app-practice-reveal]:visible').click();
  for (const choice of ['review-time:still-known', 'source-status:changed', 'verification-owner:clarify']) {
    await page.locator(`[data-fd-app-practice-classify="${choice}"]:visible`).click();
  }
  await page.locator('[data-fd-app-practice-question="confirm-owner"]:visible').click();
  const stored = await page.evaluate(() => localStorage.getItem('cw_frontdoor_v1') || '');
  expect(stored).not.toMatch(/training-briefing|source-status|changed|confirm-owner/);
  await expect(page.locator('[data-fd-reading-status]')).toHaveCount(0);
  await expectHealthy(page);
});

const librarySource = JSON.parse(readFileSync(new URL('../../curriculum.json', import.meta.url), 'utf8'));

// The authored placement is independent of the served curriculum and DOM. Keep the count
// exact without making every intentional Library addition update a second count table.
function expectedLibraryRefs(testInfo) {
  const edition = isResidentProject(testInfo.project.name) ? 'resident' : 'ms3';
  const { additions, exclusions } = librarySource.siteLibrary[edition];
  const excluded = new Set(exclusions);
  return [
    ...librarySource.libraryColumns.flatMap(column => column.refs),
    ...additions.flatMap(addition => addition.refs),
  ].filter(ref => !excluded.has(ref));
}

function audience(testInfo) {
  const resident = isResidentProject(testInfo.project.name);
  return {
    role: resident ? 'pgy1' : 'student',
    libraryCount: expectedLibraryRefs(testInfo).length,
    residentRef: resident ? 'rp-agitation.html' : null,
    weekCount: resident ? 4 : 6,
    pathHeading: resident ? 'Your 4-week path' : 'Suggested learning plan',
    pathId: resident ? 'resident-four-week' : 'ms3-six-week',
  };
}

async function freezeTime(page) {
  await page.clock.setFixedTime(FROZEN_NOW);
}

// Today's "One patient today" row lists only patients whose drug cards are signed, so whether it
// shows is up to the faculty's queue. Every test here pins it to none; pharmacy.spec.js tests it.
async function seedApp(page, testInfo, extra = {}) {
  const site = audience(testInfo);
  await freezeTime(page);
  await page.addInitScript(() => Object.defineProperty(window, 'FD_DAILY_PATIENTS', { configurable: true, get: () => [], set() {} }));
  await page.addInitScript(({ role, state, storage }) => {
    if (sessionStorage.getItem('__fd_test_preserve_seed') === '1') return;
    localStorage.setItem('cw_rotation_start', '2026-08-17');
    localStorage.setItem('cw_frontdoor_v1', JSON.stringify({
      role, tab: 'today', viewWeek: 1, ...state,
    }));
    for (const [key, value] of Object.entries(storage)) {
      localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
    }
  }, { role: site.role, state: extra.state || {}, storage: extra.storage || {} });
}

// The Today page from before January 2027, which one setting brings back (Settings, Today, "The week first").
// A test about that page's parts asks for it by name. Every other test opens the page learners get; that
// page's own checks are in todays-five.spec.js.
const seedClassic = (page, testInfo, extra = {}) => seedApp(page, testInfo, { ...extra, storage: { cw_home_v1: 'classic', ...extra.storage } });

async function pinGovernance(page, ref, status) {
  const response = await requestGetWithRetry(page.request, '/governance.json');
  const ledger = await response.json();
  if (!ledger.items[ref]) throw new Error(`Missing governance fixture row: ${ref}`);
  ledger.items[ref] = { ...ledger.items[ref], ...status };
  await page.route('**/governance.json', route => route.fulfill({ json: ledger }));
}

// A served shell whose embedded review state shows nothing pending. A layout assertion about the
// ordinary Library must not depend on the faculty's queue: while any Essentials reading has
// drifted, the "Faculty re-review in progress" banner (fd_library.js) sits above the first reading,
// and that banner's own test pins it with the opposite fixture.
async function serveNothingPending(page) {
  await page.route('**/*', async route => {
    if (route.request().resourceType() !== 'document' || new URL(route.request().url()).pathname !== '/') return route.continue();
    const response = await routeFetchWithRetry(route);
    const body = await response.text();
    const prefix = 'var FD_SITE_MANIFEST=';
    const at = body.indexOf(prefix);
    expect(at, 'the served shell embeds FD_SITE_MANIFEST').toBeGreaterThan(-1);
    const start = at + prefix.length;
    const end = body.indexOf(';\n', start);
    const manifest = JSON.parse(body.slice(start, end));
    for (const list of [manifest.md || [], manifest.tools || []]) {
      for (const entry of list) {
        if (entry[3] && entry[3].status === 'pending') entry[3] = { ...entry[3], status: 'reviewed' };
      }
    }
    await route.fulfill({ response, body: body.slice(0, start) + JSON.stringify(manifest) + body.slice(end) });
  });
}

async function expectHealthy(page) {
  await expect(page.locator('.fd-fallback[role="alert"]')).toHaveCount(0);
  expect(runtimeErrors.get(page)).toEqual([]);
}

test('route: Today shows only the oldest unrouted question while View all opens the complete inbox', async ({ page }, testInfo) => {
  const capture = { v: 2, items: [
    { id: 'routed', text: 'Question already set for rounds?', at: 1, ctx: null, route: 'rounds', state: 'open' },
    { id: 'oldest', text: 'Oldest unrouted question?', at: 2, ctx: null, route: null, state: 'open' },
    { id: 'newer', text: 'Newer unrouted question?', at: 3, ctx: null, route: null, state: 'open' },
  ] };
  await seedClassic(page, testInfo, { storage: { cw_capture_v1: capture } });
  await page.goto('/');
  const card = page.locator('.fd-capture:visible');
  await expect(card.locator('.fd-capture__question')).toHaveText('Oldest unrouted question?');
  await expect(card).not.toContainText('Question already set for rounds?');
  await expect(card.locator('.fd-capture__new')).toHaveText('View all 3');
  await card.locator('.fd-capture__new').click();
  await expect(page.locator('.cap-list li')).toHaveCount(3);
  await expect(page.locator('.cap-list')).toContainText('Question already set for rounds?');
  await expect(page.locator('.cap-list')).toContainText('Newer unrouted question?');
  await expect(page.locator('.cap-email-select:checked')).toHaveCount(0);
  await expectHealthy(page);
});

test('capture persistence failure keeps questions and reports the failed Delete, Erase all, and Done actions', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/');
  await page.locator('.fd-askbtn[data-capture-open]:visible').click();
  for (const question of ['First learning question?', 'Second learning question?']) {
    await page.locator('#capText').fill(question);
    await page.locator('#capSave').click();
  }
  await expect(page.locator('.cap-list li')).toHaveCount(2);
  await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.__captureOriginalSetItem = original;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'cw_capture_v1') throw new Error('Storage blocked');
      return original.call(this, key, value);
    };
  });
  const deleteButton = page.locator('[data-cap-del]').first();
  await deleteButton.click();
  await expect(page.locator('#capStatus')).toContainText('Could not delete');
  await expect(page.locator('.cap-list li')).toHaveCount(2);
  await page.evaluate(() => { Storage.prototype.setItem = window.__captureOriginalSetItem; });
  await page.evaluate(() => {
    window.confirm = () => true;
    const original = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key) {
      if (key === 'cw_capture_v1') throw new Error('Storage blocked');
      return original.call(this, key);
    };
  });
  await page.locator('#capEraseAll').click();
  await expect(page.locator('#capStatus')).toContainText('Could not erase');
  await expect(page.locator('.cap-list li')).toHaveCount(2);
  await page.locator('[data-cap-del]').first().click();
  await expect(page.locator('.cap-list li')).toHaveCount(1);
  const done = page.locator('#capHold [data-cap-drop]');
  await done.click();
  await expect(page.locator('#capStatus')).toContainText('Could not finish');
  await expect(done).toBeVisible();
  await expect(page.locator('.cap-list li')).toHaveCount(1);
  await expectHealthy(page);
});

test('capture Schedule review and Done move focus to the stable editor after the saved card repaints', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/');
  const launcher = page.locator('.fd-askbtn[data-capture-open]:visible');
  await launcher.click();
  await page.locator('#capText').fill('How should I distinguish delirium from psychosis?');
  await page.locator('#capSave').click();
  await page.locator('#capHold [data-cap-review]').click();
  await expect(page.locator('#capText')).toBeFocused();
  await expect(page.locator('.cap-list__status')).toHaveText('Look up later');
  await page.locator('#capText').fill('Another learning question?');
  await page.locator('#capSave').click();
  await page.locator('#capHold [data-cap-drop]').click();
  await expect(page.locator('#capText')).toBeFocused();
  await page.locator('#capCancel').click();
  await expect(launcher).toBeFocused();
  await expectHealthy(page);
});

test.beforeEach(async ({ page }) => {
  await pinCareDirectory(page);
  // Netlify's deploy-preview review drawer overlaps the mobile dock; it is not learner UI.
  await page.route('**/.netlify/scripts/cdp', route => route.fulfill({ contentType: 'application/javascript', body: '' }));
  const errors = [];
  runtimeErrors.set(page, errors);
  page.on('pageerror', error => errors.push(`pageerror: ${error.message}`));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });
});

// The phone dock's FIXED slots (one-thread redesign, 2026-10-04): the same four destinations as the
// tab row -- Today · Path · Library · Care -- then "＋ Ask". APP has no Path. `current` names the
// one slot that must carry aria-current="page" (the origin tab, even while a resource is open).
// A missing dock, a second fixed phone bar, a slot that mirrors the page, or a covered final
// reading row must fail here.
const DOCK_STANDARD = ['Library', 'This week', 'Path', 'Care', '＋ Ask'];
const DOCK_APP = ['Library', 'On shift', 'Care', '＋ Ask'];
async function expectFixedDock(page, expectedLabels, current) {
  const dock = page.locator('.fd-dock:visible');
  await expect(dock).toHaveCount(1);
  await expect(dock).toHaveAttribute('aria-label', 'Learning actions');
  const items = dock.locator('button:visible');
  await expect(items).toHaveCount(expectedLabels.length);
  const labels = (await items.allTextContents()).map(label => label.trim());
  expect(labels).toEqual(expectedLabels);
  await expect(dock.locator('details, [data-fd-dock-forward], [data-fd-dock-browse-go], .fd-dock__item--context')).toHaveCount(0);
  await expect(dock.locator('[data-capture-open]')).toHaveAttribute('aria-haspopup', 'dialog');
  await expect(dock.locator('[data-fd-tab="care"]')).toHaveAttribute('aria-label', 'Patient care resources');
  if (current) {
    await expect(dock.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(dock.locator(`[data-fd-tab="${current}"]`)).toHaveAttribute('aria-current', 'page');
  }
  const geometry = await page.evaluate(() => {
    const dock = document.querySelector('.fd-dock');
    const bar = dock.getBoundingClientRect();
    const fixedBottomNavs = [...document.querySelectorAll('nav')].filter(nav => {
      const box = nav.getBoundingClientRect();
      const style = getComputedStyle(nav);
      return style.position === 'fixed' && style.visibility !== 'hidden' &&
        style.display !== 'none' && box.width > 0 && box.height > 0 &&
        box.bottom >= innerHeight - 1;
    });
    return {
      count: fixedBottomNavs.length,
      position: getComputedStyle(dock).position,
      bottom: bar.bottom,
      targets: [...dock.querySelectorAll('button')]
        .map(button => {
          const box = button.getBoundingClientRect();
          return { left: box.left, right: box.right, width: box.width, height: box.height };
        }),
      pageWidth: document.documentElement.scrollWidth,
      viewportWidth: document.documentElement.clientWidth,
    };
  });
  expect(geometry.count).toBe(1);
  expect(geometry.position).toBe('fixed');
  expect(geometry.bottom).toBeCloseTo(DOCK_PHONE.height, 0);
  expect(geometry.pageWidth).toBeLessThanOrEqual(geometry.viewportWidth);
  for (const target of geometry.targets) {
    expect(target.left).toBeGreaterThanOrEqual(0);
    expect(target.right).toBeLessThanOrEqual(geometry.viewportWidth);
    expect(target.width).toBeGreaterThanOrEqual(44);
    expect(target.height).toBeGreaterThanOrEqual(44);
  }
  await expect(page.locator('.fd-tabs:visible,.fd-actionbar:visible,#fdCaptureMount:visible')).toHaveCount(0);
  return dock;
}

async function expectDockDialogs(page, dock) {
  // Search is one activation away on every screen: the sticky header's .fd-searchbtn is the one
  // search entry point at every width (the dock's Browse disclosure is gone, 2026-10-04); the
  // dialog/focus-trap behavior it opens is exercised here from the phone.
  const search = page.locator('.fd-searchbtn[data-fd-search]:visible');
  await expect(search).toBeInViewport();
  await search.click();
  const searchDialog = page.getByRole('dialog', { name: 'Search' });
  await expect(searchDialog).toBeVisible();
  const searchInput = searchDialog.getByRole('textbox', { name: 'Search resources' });
  await expect(searchInput).toBeFocused();
  const lastSearchControl = searchDialog.locator('button:visible').last();
  await searchInput.press('Shift+Tab');
  await expect(lastSearchControl).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(searchInput).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(searchDialog).toHaveCount(0);
  await expect(search).toBeFocused();

  const capture = dock.locator('[data-capture-open]:visible');
  await capture.click();
  const captureDialog = page.locator('.cap-sheet[role="dialog"]');
  await expect(captureDialog).toBeVisible();
  const question = captureDialog.locator('#capText');
  await expect(question).toBeFocused();
  await question.press('Shift+Tab');
  await expect(captureDialog.locator('#capCancel')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(question).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(captureDialog).toHaveCount(0);
  await expect(capture).toBeFocused();
}

test('fixed mobile dock: standard audience routes, dialogs, origin-tab current state, and final-row clearance', async ({ page }, testInfo) => {
  await page.setViewportSize(DOCK_PHONE);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seedClassic(page, testInfo);
  await page.goto('/?tab=today');
  // The empty device stores leave the current week's next item as Today's primary -- and the dock
  // must not care: its slots are the same whatever the page's primary is.
  await expect(page.locator('[data-fd-dock-source="primary-week"]')).toHaveCount(1);
  let dock = await expectFixedDock(page, DOCK_STANDARD, 'today');
  await dock.locator('[data-fd-tab="path"]:is(.fd-tab,.fd-dock__item):visible').click();
  await expect(page.locator('.fd-path')).toBeVisible();
  dock = await expectFixedDock(page, DOCK_STANDARD, 'path');
  await expectDockDialogs(page, dock);
  await dock.locator('[data-fd-tab="care"]:visible').click();
  await expect(page.locator('.fd-care-page')).toBeVisible();
  await expectFixedDock(page, DOCK_STANDARD, 'care');

  await page.goto('/?page=t_mood.md');
  await expect(page.locator('.fd-reader .fd-article__body')).toBeVisible();
  // Focused learning is a mode, not a destination: the reader's own primary stays in the page (its
  // marked source is still there for completion patching) and the ORIGIN tab stays current.
  dock = await expectFixedDock(page, DOCK_STANDARD, 'today');
  const source = page.locator('[data-fd-dock-source="primary-reader"]');
  await expect(source).toHaveCount(1);
  await expect(dock).not.toContainText(await source.getAttribute('data-fd-dock-label'));
  // Mark done is reachable in the page on a phone: the in-flow actions row at the end of the article.
  const markDone = page.locator('.fd-article__actions [data-fd-toggle]:visible');
  await expect(markDone).toHaveCount(1);
  const before = await markDone.getAttribute('aria-pressed');
  await markDone.click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('cw_progress_v1') || '{}')['t_mood.md']?.done)).toBe(before !== 'true');
  await dock.locator('[data-fd-tab="today"]:visible').click();
  await expect(page.locator('.fd-today')).toBeVisible();
  await expectFixedDock(page, DOCK_STANDARD, 'today');

  await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
  const searchDialog = page.getByRole('dialog', { name: 'Search' });
  const browse = searchDialog.getByRole('button', { name: 'Browse the Library' });
  await expect(browse).toBeVisible();
  await browse.click();
  await expect(page.locator('.fd-library')).toBeVisible();
  // Every Essentials row is a .fd-kit__reading since Phase 2 (tools included); check the last one.
  const finalReading = page.locator('.fd-kit__reading[data-fd-open]').last();
  await expect(finalReading).toBeVisible();
  await finalReading.scrollIntoViewIfNeeded();
  await finalReading.focus();
  const clearance = await finalReading.evaluate(el => {
    const row = el.getBoundingClientRect();
    const dock = document.querySelector('.fd-dock').getBoundingClientRect();
    const x = row.left + Math.min(8, row.width / 2);
    const y = row.bottom - Math.min(8, row.height / 2);
    return { rowBottom: row.bottom, dockTop: dock.top, focusVisible: el.contains(document.elementFromPoint(x, y)) };
  });
  expect(clearance.rowBottom).toBeLessThanOrEqual(clearance.dockTop + 0.5);
  expect(clearance.focusVisible).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('adaptive-mobile-dock-standard.png') });
  await expectHealthy(page);
});

test('fixed mobile dock: enhanced Orientation guide keeps the dock and its own Mark done in the page', async ({ page }, testInfo) => {
  await page.setViewportSize(DOCK_PHONE);
  await seedApp(page, testInfo, { state: { autoAdvance: false } });
  await page.goto('/?page=orientation.md');
  await expect(page.locator('.fd-reader--guide')).toBeVisible();
  const dock = await expectFixedDock(page, DOCK_STANDARD, 'today');
  await expect(dock.locator('[data-capture-open]')).toBeVisible();
  // The guide's completion control is the page's own: the in-flow actions row at the end of the
  // article (shown on phones since 2026-10-04, when the dock stopped mirroring it). The fixed
  // action bar's twin stays in the DOM, hidden, still marked for completion patching.
  await expect(dock.getByRole('button', { name: 'Mark done', exact: true })).toHaveCount(0);
  await expect(page.locator('.fd-actionbar [data-fd-dock-source="primary-reader"]')).toHaveCount(1);
  await expect(page.locator('.fd-actionbar [data-fd-dock-source="primary-reader"]')).toBeHidden();
  const complete = page.locator('.fd-article__actions [data-fd-toggle]:visible');
  await expect(complete).toHaveText('Mark done');
  expect((await complete.boundingBox()).height).toBeGreaterThanOrEqual(44);
  // One row stands between the summary and the teaching; the rest opens from "On this page".
  const find = page.getByLabel('Find in this guide', { exact: true });
  const print = page.getByRole('button', { name: 'Print guide', exact: true });
  const practice = page.locator('.fd-guide-practice[data-fd-open]');
  const contents = page.locator('.fd-guide-contents');
  const toggle = contents.locator(':scope > summary');
  await expect(find).toBeHidden();
  await expect(print).toBeHidden();
  await expect(practice).toBeVisible();
  const [toggleBox, practiceBox] = [await toggle.boundingBox(), await practice.boundingBox()];
  expect(practiceBox.x, 'the practice shortcut sits beside the disclosure').toBeGreaterThan(toggleBox.x + toggleBox.width - 1);
  for (const box of [toggleBox, practiceBox]) expect(box.height).toBeGreaterThanOrEqual(44);
  expect(await contents.evaluate(node => node.nextElementSibling.matches('.fd-guide-practice')), 'keyboard order follows the row').toBe(true);
  await toggle.click();
  expect((await toggle.boundingBox()).y, 'opening the disclosure leaves its control in place').toBeCloseTo(toggleBox.y, 0);
  await expect(find).toBeVisible();
  await expect(print).toBeVisible();
  await expect(contents.getByRole('navigation', { name: 'On this page' })).toBeVisible();
  await complete.click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('cw_progress_v1') || '{}')['orientation.md']?.done)).toBe(true);
  await expectFixedDock(page, DOCK_STANDARD, 'today');
  await expectHealthy(page);
});

for (const mutation of ['save', 'delete']) {
  test(`fixed mobile dock: Capture ${mutation} preserves expanded state and restores its exact invoker`, async ({ page }, testInfo) => {
    await page.setViewportSize(DOCK_PHONE);
    await seedApp(page, testInfo);
    await page.goto('/?tab=today');
    await expect(page.locator('.fd-today')).toBeVisible();
    const capture = page.locator('.fd-dock [data-capture-open]:visible');
    await capture.evaluate(el => { window.__dockCaptureInvoker = el; });
    await expect(capture).toHaveAttribute('aria-expanded', 'false');
    await capture.click();
    await expect(capture).toHaveAttribute('aria-expanded', 'true');
    const dialog = page.locator('.cap-sheet[role="dialog"]');
    const input = dialog.locator('#capText');
    await input.fill('How can I organize my learning questions?');
    await dialog.locator('#capSave').click();
    await expect(dialog.locator('.cap-list li')).toHaveCount(1);
    if (mutation === 'delete') {
      await dialog.getByRole('button', { name: 'Delete question: How can I organize my learning questions?', exact: true }).click();
      await expect(dialog.locator('.cap-list li')).toHaveCount(0);
    }
    await expect(input).toBeFocused();
    await expect(capture).toHaveAttribute('aria-expanded', 'true');
    expect(await capture.evaluate(el => el === window.__dockCaptureInvoker)).toBe(true);
    await expect(page.locator('.fd-dock:visible')).toHaveCount(1);
    await expect(capture).toHaveCount(1);
    // Mutation may change the last dialog control; the real first/last trap still applies.
    const last = dialog.locator('button:visible').last();
    await input.press('Shift+Tab');
    await expect(last).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(input).toBeFocused();
    if (mutation === 'save') await input.press('Escape');
    else await dialog.locator('#capCancel').click();
    await expect(dialog).toHaveCount(0);
    await expect(capture).toHaveAttribute('aria-expanded', 'false');
    await expect(capture).toBeFocused();
    expect(await page.evaluate(() => document.activeElement === window.__dockCaptureInvoker)).toBe(true);
    await expectHealthy(page);
  });
}

async function delaySearchIndex(page, term) {
  let releaseIndex;
  const delayed = new Promise(resolve => { releaseIndex = resolve; });
  await page.route('**/search-index.json', async route => {
    await delayed;
    if (!term) return route.continue();
    await route.fulfill({ json: {
      n: 1, avgLen: 10, synonyms: {}, df: { [term]: 1 }, postings: { [term]: [[0, 1]] },
      docs: [{ f: 't_mood.md', t: 'Mood Disorders', L: 10 }],
    } });
  });
  return releaseIndex;
}

test('phone search: delayed Search hydration shows page-text matches and preserves the selection and invoker', async ({ page }, testInfo) => {
  const query = 'wordmarker';
  const releaseIndex = await delaySearchIndex(page, query);
  await page.setViewportSize(DOCK_PHONE);
  await seedApp(page, testInfo);
  await page.goto('/?tab=today');
  await expect(page.locator('.fd-today')).toBeVisible();
  // The sticky header's search pill is the phone's one Search opener (the dock's Browse disclosure
  // that carried Search is gone, 2026-10-04).
  const search = page.locator('.fd-header .fd-searchbtn[data-fd-search]:visible');
  await expect(search).toBeInViewport();
  await search.evaluate(el => { window.__dockSearchInvoker = el; });
  await search.click();
  const dialog = page.getByRole('dialog', { name: 'Search' });
  const input = dialog.getByRole('textbox', { name: 'Search resources' });
  await input.fill(query);
  await expect(dialog.locator('#fd-search-results')).toHaveAccessibleName('0 results');
  await input.evaluate(el => el.setSelectionRange(2, 6, 'backward'));
  await expect(input).toBeFocused();
  releaseIndex();
  await expect(dialog.locator('[data-fd-open="t_mood.md"]')).toBeVisible();
  await expect(dialog.locator('#fd-search-results')).toHaveAccessibleName('1 result');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue(query);
  expect(await input.evaluate(el => [el.selectionStart, el.selectionEnd, el.selectionDirection])).toEqual([2, 6, 'backward']);
  // The header is not re-rendered by hydration while search is open: the opener object survives,
  // and is where focus must return.
  expect(await page.evaluate(() => window.__dockSearchInvoker.isConnected)).toBe(true);
  await expect(search).toHaveCount(1);
  await input.press('Shift+Tab');
  await expect(dialog.locator('button:visible').last()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  await input.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(search).toBeFocused();
  expect(await page.evaluate(() => document.activeElement === window.__dockSearchInvoker)).toBe(true);
  await expectHealthy(page);
});

test('Library search: delayed page-text results keep the keyboard-selected tool visible on a phone', async ({ page }, testInfo) => {
  const releaseIndex = await delaySearchIndex(page);
  await page.setViewportSize(PHONE);
  await seedApp(page, testInfo);
  await page.goto('/?tab=library');
  await openHeaderSearch(page);
  const dialog = page.getByRole('dialog', { name: 'Search' });
  const input = dialog.getByRole('textbox', { name: 'Search resources' });
  await input.fill('treatment');
  await dialog.getByRole('button', { name: 'Show all matches' }).click();
  const tool = dialog.locator('[data-fd-open="oral.html"]');
  const position = () => dialog.locator('.fd-result').evaluateAll(rows => rows.findIndex(row => row.dataset.fdOpen === 'oral.html'));
  const before = await position();
  try {
    expect(before).toBeGreaterThanOrEqual(0);
    await input.press('Enter');
    for (let i = 0; i < before; i++) await page.keyboard.press('Tab');
    await expect(tool).toBeFocused();
    await expect(tool).toBeInViewport({ ratio: 1 });
  } finally {
    releaseIndex();
  }
  // The real index inserts page-text hits above the tool. Wait for that visible change before
  // checking focus and clipping by the scrollable results panel.
  await expect.poll(position).toBeGreaterThan(before);
  await expect(dialog.getByRole('button', { name: 'Show top 8' })).toHaveAttribute('aria-expanded', 'true');
  await expect(tool).toBeFocused();
  await expect(tool).toBeInViewport({ ratio: 1 });
  expect(new URL(page.url()).searchParams.get('tab')).toBe('library');
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('tool')).toBe('oral.html');
  await expect(page.frameLocator('iframe.toolframe').getByRole('heading', { name: 'Your 60-second update' })).toBeVisible();
  await expectHealthy(page);
});

test('Library search: delayed page-text results respect dismissal and are ready on reopening', async ({ page }, testInfo) => {
  const releaseIndex = await delaySearchIndex(page, 'wordmarker');
  await seedApp(page, testInfo);
  await page.goto('/?tab=library');
  const opener = page.locator('.fd-header .fd-searchbtn');
  await opener.click();
  const dialog = page.getByRole('dialog', { name: 'Search' });
  const input = dialog.getByRole('textbox', { name: 'Search resources' });
  await input.fill('wordmarker');
  await expect(dialog.locator('#fd-search-results')).toHaveAccessibleName('0 results');
  await input.press('Escape');
  await expect(opener).toBeFocused();
  releaseIndex();
  await page.evaluate(() => window.cwSearchIndexPromise.then(() => true));
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await opener.click();
  await expect(input).toHaveValue('');
  await input.fill('wordmarker');
  await expect(dialog.locator('[data-fd-open="t_mood.md"]')).toBeVisible();
  await expectHealthy(page);
});

test('fixed mobile dock: resident APP invitation drops Path and relabels Today without changing saved identity', async ({ page }, testInfo) => {
  test.skip(!isResidentProject(testInfo.project.name), 'APP invitation exists only on the resident build');
  await page.setViewportSize(DOCK_PHONE);
  await seedApp(page, testInfo);
  await page.goto('/?tab=library');
  await expect(page.locator('.fd-library')).toBeVisible();
  // Settle the normal Library navigation write before comparing invitation-mode storage.
  await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
  await page.getByRole('dialog', { name: 'Search' }).getByRole('button', { name: 'Browse the Library' }).click();
  await expect(page.locator('.fd-library')).toBeVisible();
  // Prevent the fixture's load-time seeding from masking an APP-mode storage write on reload.
  await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
  const storageSnapshot = () => page.evaluate(() => {
    const values = store => Object.fromEntries(Object.keys(store)
      .filter(key => key.startsWith('cw_') || key.startsWith('rp_'))
      .sort().map(key => [key, store.getItem(key)]));
    return { local: values(localStorage), session: values(sessionStorage) };
  });
  const beforeInvite = await storageSnapshot();
  await page.goto('/?audience=app&tab=today');
  await expect(page.locator('.fd-app')).toBeVisible();
  const dock = await expectFixedDock(page, DOCK_APP, 'today');
  await dock.locator('[data-fd-tab="library"]:visible').first().click();
  await expect(page.locator('.fd-library')).toBeVisible();
  await expectFixedDock(page, DOCK_APP, 'library');
  await expectDockDialogs(page, dock);
  expect(await storageSnapshot()).toEqual(beforeInvite);
  await page.screenshot({ path: testInfo.outputPath('adaptive-mobile-dock-app.png') });
  await page.goto('/?tab=library');
  await page.reload();
  await expect(page.locator('.fd-library')).toBeVisible();
  await expectFixedDock(page, DOCK_STANDARD, 'library');
  expect(await storageSnapshot()).toEqual(beforeInvite);
  expect(JSON.parse(beforeInvite.local.cw_frontdoor_v1).role).toBe('pgy1');
  await expectHealthy(page);
});

test('a marked primary is metadata only: the controller ships no dock forwarding and the resume anchor keeps its real href', async ({ page }) => {
  // 2026-10-04 (one-thread, Phase 1): the dock no longer forwards a marked page primary. The
  // attributes stay as metadata; nothing in fd_wire.js answers to data-fd-dock-forward, and the
  // Resume face's query-preserving href is unchanged.
  await page.route('https://dock.test/**', async (route) => {
    await route.fulfill({ contentType: 'text/html', body: '<main>Dock target</main>' });
  });
  await page.goto('https://dock.test/');
  const snippets = ['fd_data.js', 'fd_due.js', 'fd_wire.js'].map((name) =>
    readFileSync(new URL(`../../13_Faculty_Resources/_automation/site_build/frontdoor/${name}`, import.meta.url), 'utf8'));
  for (const content of snippets) await page.addScriptTag({ content });
  await page.evaluate(() => {
    document.body.innerHTML = fdResumeCard({ queueIds: ['a', 'b', 'c'], idx: 1 }, true);
  });
  const anchor = page.locator('a[data-fd-dock-source="primary-resume"]');
  await expect(anchor).toHaveAttribute('href', '?tool=question-bank-practice.html&resume=1');
  await expect(anchor).toHaveAttribute('data-fd-dock-label', 'Resume question bank');
  expect(await page.evaluate(() => [typeof window.fdDockSource, typeof window.fdForwardDockAction])).toEqual(['undefined', 'undefined']);
  expect(await page.evaluate(() => FD_HANDLED_ATTRS.includes('data-fd-dock-forward') || FD_HANDLED_ATTRS.includes('data-fd-dock-browse-go'))).toBe(false);
  expect(await page.evaluate(() => FD_ACTION_SELECTOR.includes('dock-forward') || FD_ACTION_SELECTOR.includes('dock-browse'))).toBe(false);
});

test('first run reaches the landing (FD_LANDING_VIEW); browse mode exposes the exact audience Library', async ({ page }, testInfo) => {
  const site = audience(testInfo);
  await freezeTime(page);
  await page.goto('/');

  await expect(page.getByRole('heading', { name: "Who's this for?" })).toBeVisible();
  await page.locator(`[data-fd-role="${site.role}"]`).click();
  await expect(page.getByRole('heading', { name: 'Where in the rotation?' })).toBeFocused();
  await expect(page.locator('.fd-weektile[data-fd-week]')).toHaveCount(site.weekCount);
  await page.locator('[data-fd-week="1"]').click();
  await expect(page.locator(LANDING.surface)).toBeVisible();
  await expect(page.locator(`[data-fd-tab="${LANDING.tab}"]:visible`)).toHaveAttribute('aria-current', 'page');
  expect(new URL(page.url()).search).toBe(LANDING.search);
  expect(await page.evaluate(() => localStorage.getItem('cw_rotation_start'))).toBe('2026-08-17');
  // The week just chosen is what Today shows, one tap away.
  await page.locator(TODAY_TAB).click();
  await expect(page.locator('.fd-today__sub')).toContainText('Week 1');

  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator(`[data-fd-role="${site.role}"]`).click();
  await page.locator('[data-fd-week="0"]').click();
  await expect(page.locator('.fd-library')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('cw_rotation_start'))).toBeNull();
  // "Just browse" lands on the whole Library (Everything), not The Essentials.
  await expect(page).toHaveURL(/[?&]library=full(?:&|$)/);
  await expect(page.locator('[data-fd-library-view="essentials"]:visible')).toHaveCount(1);

  const refs = await page.locator('.fd-collink[data-fd-open]').evaluateAll(controls => (
    controls.map(control => control.getAttribute('data-fd-open'))
  ));
  expect(refs.sort()).toEqual(expectedLibraryRefs(testInfo).sort());
  expect(refs.includes('rp-agitation.html')).toBe(Boolean(site.residentRef));
  await expectHealthy(page);
});

test('Safari on an iPhone is asked to add the library to its Home Screen first, and nobody else is', async ({ browser, baseURL }, testInfo) => {
  const userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1';
  for (const [who, options, standalone, shown] of [
    ['Safari on an iPhone', { userAgent }, false, 1],
    ['the Home Screen copy', { userAgent }, true, 0],
    ['another browser', {}, false, 0],
  ]) {
    const context = await browser.newContext({ baseURL, viewport: PHONE, serviceWorkers: 'block', ...options });
    const page = await context.newPage();
    if (standalone) await page.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    await page.goto('/');
    await expect(page.getByRole('heading', { name: "Who's this for?" }), who).toBeVisible();
    await expect(page.getByRole('heading', { name: 'First, add this to your Home Screen' }), who).toHaveCount(shown);
    if (shown) {
      const [step, role] = await page.evaluate(() => ['.fd-setup__home', '.fd-role'].map((s) => document.querySelector(s).getBoundingClientRect().top));
      expect(step, 'the step is above the roles').toBeLessThan(role);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.locator(`[data-fd-role="${audience(testInfo).role}"]`).click();
      await expect(page.getByRole('heading', { name: 'Where in the rotation?' })).toBeVisible();
    }
    await context.close();
  }
});

test('Path projects each audience duration without mobile overflow', async ({ page }, testInfo) => {
  const site = audience(testInfo);
  await page.setViewportSize(PHONE);
  await seedClassic(page, testInfo);
  await page.goto('/');
  await page.locator('[data-fd-change-week]').click();
  const setupOverflow = await page.locator('.fd-setup').evaluate((el) => el.scrollWidth <= el.clientWidth);
  expect(setupOverflow).toBe(true);
  await page.locator('[data-fd-week="1"]').click();
  await page.locator('[data-fd-tab="path"]:is(.fd-tab,.fd-dock__item):visible').click();
  await expect(page.getByRole('heading', { name: site.pathHeading })).toBeVisible();
  await expect(page.locator('.fd-timeline__row')).toHaveCount(site.weekCount);
  expect(await page.locator('.fd-path').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.content()).toContain(site.pathId);
  const retired = await requestGetWithRetry(page.request, '/tools/learning-path.html');
  expect(retired.status()).toBe(404);
  await expectHealthy(page);
});

test('Path route keeps selection, current week, keyboard focus, and mobile rail distinct', async ({ page }, testInfo) => {
  const site = audience(testInfo);
  await seedApp(page, testInfo);
  await page.goto('/');
  await page.locator('[data-fd-tab="path"]:is(.fd-tab,.fd-dock__item):visible').click();

  const tabs = page.getByRole('tab');
  await expect(tabs).toHaveCount(site.weekCount);
  await expect(page.locator('.fd-pathroute__curve')).toBeVisible();
  await expect(page.locator('.fd-pathroute__connector')).toHaveCount(1);
  await expect(page.locator('[data-fd-view-week="1"]')).toHaveAttribute('aria-current', 'step');

  const week2 = page.locator('[data-fd-view-week="2"]');
  await week2.click();
  await expect(week2).toBeFocused();
  await expect(week2).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#fd-path-detail .fd-eyebrow')).toHaveText('Week 2');
  await expect(page.locator('[data-fd-view-week="1"]')).toHaveAttribute('aria-current', 'step');

  const beforeArrow = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('ArrowRight');
  const week3 = page.locator('[data-fd-view-week="3"]');
  await expect(week3).toBeFocused();
  await expect(week3).toHaveAttribute('aria-selected', 'true');
  expect(await page.evaluate(() => window.scrollY)).toBe(beforeArrow);

  await page.keyboard.press('Home');
  await expect(page.locator('[data-fd-view-week="1"]')).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.locator(`[data-fd-view-week="${site.weekCount}"]`)).toBeFocused();

  await page.setViewportSize(PHONE);
  await expect(page.locator('.fd-pathroute__curve')).toBeHidden();
  await expect(page.locator(`[data-fd-view-week="${site.weekCount}"] .fd-timeline__theme`)).toBeVisible();
  expect(await page.locator('.fd-path').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expectHealthy(page);
});

// The road is drawn from the same numbers that place the stops (fd_path.js FD_PATH_* and the
// --fd-path-* properties). This measures the RESULT: every stop centre within 4px of the rendered
// connector, every "WEEK n" label on one baseline, and no horizontal overflow, at three widths.
test('Path stops sit on the road, share one label baseline, and never overflow', async ({ page }, testInfo) => {
  const site = audience(testInfo);
  await seedApp(page, testInfo);
  for (const width of [1280, 1024, 700]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await page.locator('[data-fd-tab="path"]:is(.fd-tab,.fd-dock__item):visible').click();
    // The Path fades up; measure only once every animation in it has finished (mid-fade
    // boxes read fractional sizes).
    await page.locator('.fd-path').evaluate((el) =>
      Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
    const geo = await page.evaluate(() => {
      const p = document.querySelector('.fd-pathroute__connector');
      const m = p.getScreenCTM();
      const len = p.getTotalLength();
      const pts = [];
      for (let i = 0; i <= 600; i++) {
        const q = p.getPointAtLength((len * i) / 600);
        pts.push([m.a * q.x + m.c * q.y + m.e, m.b * q.x + m.d * q.y + m.f]);
      }
      const centres = [...document.querySelectorAll('.fd-pathroute .fd-timeline__number')].map((n) => {
        const r = n.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      });
      const miss = centres.map(([x, y]) => Math.min(...pts.map(([px, py]) => Math.hypot(px - x, py - y))));
      const tops = [...document.querySelectorAll('.fd-pathroute .fd-timeline__n')].map((n) => n.getBoundingClientRect().top);
      const path = document.querySelector('.fd-path');
      return { miss, tops, count: centres.length, fits: path.scrollWidth <= path.clientWidth };
    });
    expect(geo.count).toBe(site.weekCount);
    for (const d of geo.miss) expect(d, `stop centre off the road at ${width}px`).toBeLessThanOrEqual(4);
    expect(Math.max(...geo.tops) - Math.min(...geo.tops), `labels off one baseline at ${width}px`).toBeLessThanOrEqual(1);
    expect(geo.fits, `Path overflows at ${width}px`).toBe(true);
  }
  await expectHealthy(page);
});

// "Complete · Current" is the widest flag the route draws. Finishing the current week is an
// ordinary state, and at narrow desktop widths a nowrap flag positioned over the node spilled onto
// the neighbouring stop (.fd-pathroute is overflow:hidden, so a scrollWidth check cannot see it).
test('the current-week flag never covers another stop, even when that week is complete', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/');
  await page.locator('[data-fd-tab="path"]:is(.fd-tab,.fd-dock__item):visible').click();
  const current = page.locator('.fd-timeline__row[aria-current="step"]');
  await current.click();
  for (let k = 0; k < 30; k++) {
    const open = page.locator('#fd-path-detail [data-fd-toggle][aria-pressed="false"]').first();
    if (!(await open.count())) break;
    await open.click();
  }
  await expect(current.locator('.fd-timeline__status')).toHaveText('Complete · Current');
  for (const width of [1280, 900, 760, 700, 660]) {
    await page.setViewportSize({ width, height: 900 });
    const hits = await page.evaluate(() => {
      const flag = document.querySelector('.fd-timeline__row[aria-current="step"] .fd-timeline__status').getBoundingClientRect();
      const card = document.querySelector('.fd-pathroute').getBoundingClientRect();
      const own = document.querySelector('.fd-timeline__row[aria-current="step"] .fd-timeline__number');
      const overlaps = [...document.querySelectorAll('.fd-pathroute .fd-timeline__number')]
        .filter((n) => n !== own)
        .map((n) => n.getBoundingClientRect())
        .filter((r) => flag.left < r.right && flag.right > r.left && flag.top < r.bottom && flag.bottom > r.top).length;
      const clipped = flag.left < card.left || flag.right > card.right || flag.top < card.top;
      return { overlaps, clipped };
    });
    expect(hits.overlaps, `flag covers another stop at ${width}px`).toBe(0);
    expect(hits.clipped, `flag clipped by the route card at ${width}px`).toBe(false);
  }
  await expectHealthy(page);
});

// A long title must clip inside the 320px pane instead of widening it.
// The synthetic title below keeps that check independent of font metrics.
test('Path detail titles truncate rather than set a horizontal floor at 320px', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await seedClassic(page, testInfo);
  await page.goto('/');
  await page.locator('[data-fd-change-week]').click();
  await page.locator('[data-fd-week="1"]').click();
  await page.locator('[data-fd-tab="path"]:is(.fd-tab,.fd-dock__item):visible').click();
  await expect(page.locator('.fd-path')).toBeVisible();

  await page.evaluate(() => document.fonts.ready);
  expect(await page.locator('.fd-path').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

  // The current title can fit in the shipped font. Use a synthetic long title so this
  // checks clipping across fonts and audiences without weakening the overflow guard.
  const longTitle = 'Synthetic long Path detail title '.repeat(8);
  await page.locator('.fd-row__title').first().evaluate((el, text) => { el.textContent = text; }, longTitle);
  await expect(page.locator('.fd-row__title').first()).toHaveText(longTitle);
  expect(await page.locator('.fd-path').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

  // The row title must be the element that gives: it fills its column and clips, rather than
  // widening the pane. Without align-self:stretch its box equals its full text width, so
  // scrollWidth === clientWidth here and the overflow is pushed up to .fd-path instead.
  const title = await page.locator('.fd-row__title').first().evaluate((el) => ({
    clientWidth: el.clientWidth, scrollWidth: el.scrollWidth,
  }));
  expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
  await expectHealthy(page);
});

test('tab focus order is stable and Path preview does not change rotation until adoption', async ({ page }, testInfo) => {
  await seedClassic(page, testInfo);
  await page.goto('/');

  // Desktop app bar order (one-thread): brand · search · ＋ Ask a question · ✚ Safety · ⚙ · tabs.
  // The week pill is gone from the bar (D4); Today's eyebrow carries "Change week" instead.
  await page.locator('[data-fd-home]').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('.fd-searchbtn[data-fd-search]:visible')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.fd-askbtn[data-capture-open]')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.fd-safetybtn[data-fd-safety]')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.fd-settingsbtn[data-fd-settings]')).toBeFocused();
  await page.keyboard.press('Tab');
  // Library-first tab row (D53 option B): Library, then This week.
  await expect(page.locator('[data-fd-tab="library"]:visible')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-fd-tab="today"]:visible')).toBeFocused();
  await expect(page.locator('.fd-header [data-fd-change-week]')).toHaveCount(0);
  await expect(page.locator('.fd-today__sub [data-fd-change-week]')).toHaveText('Change week');

  await page.locator('[data-fd-tab="path"]:is(.fd-tab,.fd-dock__item):visible').click();
  await expect(page.locator('.fd-path')).toBeVisible();
  await page.locator('[data-fd-view-week="3"]').click();
  await expect(page.locator('.fd-detail .fd-eyebrow')).toHaveText('Week 3');
  expect(await page.evaluate(() => localStorage.getItem('cw_rotation_start'))).toBe('2026-08-17');

  await page.locator('[data-fd-setweek="3"]').click();
  const stored = await page.evaluate(() => localStorage.getItem('cw_rotation_start'));
  expect(stored).toBe('2026-08-03');
  expect(await page.evaluate(value => new Date(`${value}T12:00:00`).getDay(), stored)).toBe(1);
  await page.locator('[data-fd-tab="today"]:visible').click();
  await expect(page.locator('.fd-today__sub')).toContainText('Week 3');
  await expect(page.locator('.fd-thread [aria-current="step"]')).toHaveAttribute('data-fd-view-week', '3');
  await expectHealthy(page);
});

test('legacy completion objects survive Reader previous/next and browser history', async ({ page }, testInfo) => {
  await seedApp(page, testInfo, {
    state: { tab: 'library' },
  });
  await page.goto('/');
  await page.locator('[data-fd-library-view="full"]').click();
  const refs = await page.locator('.fd-collink[data-fd-open]').evaluateAll(controls => (
    controls.map(control => control.getAttribute('data-fd-open'))
  ));
  const firstRef = refs.find(ref => ref.endsWith('.md'));
  expect(firstRef).toBeTruthy();
  await page.locator(`.fd-collink[data-fd-open="${firstRef}"]`).click();
  const nextRef = await page.locator('.fd-prevnext__btn.is-next').getAttribute('data-fd-open');
  expect(nextRef).toMatch(/\.md$/);
  await page.goto('/');
  await page.locator('[data-fd-library-view="full"]').click();
  const legacy = {
    [firstRef]: { done: true, at: '2026-08-10' },
    [nextRef]: { done: false, at: '2026-08-10' },
  };
  await page.evaluate(value => {
    localStorage.setItem('cw_progress_v1', JSON.stringify(value));
  }, legacy);
  await page.locator(`.fd-collink[data-fd-open="${firstRef}"]`).click();
  await expect(page.locator('.fd-reader .fd-article__body')).toBeVisible();
  await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', firstRef);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cw_progress_v1')))).toEqual(legacy);

  const next = page.locator('.fd-prevnext__btn.is-next');
  await expect(next).toHaveAttribute('data-fd-open', nextRef);
  await next.click();
  await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', nextRef);
  expect(new URL(page.url()).searchParams.get('page')).toBe(nextRef);

  const previous = page.locator('.fd-prevnext__btn').filter({
    has: page.locator('.fd-prevnext__label', { hasText: 'Prev' }),
  });
  await previous.click();
  await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', firstRef);
  await page.goBack();
  await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', nextRef);
  await page.goForward();
  await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', firstRef);

  await page.goto(`/?page=${encodeURIComponent(nextRef)}`);
  await page.locator('.fd-article__actions [data-fd-toggle]').click();
  const progress = await page.evaluate(() => JSON.parse(localStorage.getItem('cw_progress_v1')));
  expect(progress[firstRef]).toEqual({ done: true, at: '2026-08-10' });
  expect(progress[nextRef]).toEqual({ done: true, at: '2026-08-17' });
  await expectHealthy(page);
});

// C2 (2026-10-17): Enter in the search field shows the results -- focus moves to the first row
// and nothing opens; a second Enter opens the row the learner can now see.
async function enterShowsThenOpens(page, input) {
  await input.press('Enter');
  await expect(page.locator('.fd-search')).toHaveCount(1);
  await expect(page.locator('.fd-searchpanel__body .fd-result').first()).toBeFocused();
  await page.keyboard.press('Enter');
}

test('command-K and slash search restore focus on dismissal and open results directly', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/');
  const opener = page.locator('.fd-searchbtn[data-fd-search]:visible');

  await opener.click();
  await expect(page.locator('.fd-searchpanel__input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();

  await page.keyboard.press('Meta+k');
  await expect(page.locator('.fd-searchpanel__input')).toBeFocused();
  await page.keyboard.press('Escape');
  await page.locator('[data-fd-home]').focus();
  await page.keyboard.press('/');
  const input = page.locator('.fd-searchpanel__input');
  await expect(input).toBeFocused();
  await input.fill('mood');
  await expect(page.locator('.fd-result')).not.toHaveCount(0);
  const firstRef = await page.locator('.fd-result').first().getAttribute('data-fd-open');
  expect(firstRef).toBeTruthy();
  await enterShowsThenOpens(page, input);
  await expect(page.locator('.fd-reader .fd-article__body')).toBeVisible();
  await expect(page.locator('.fd-search')).toHaveCount(0);
  await expect(page.locator('.fd-sheet')).toHaveCount(0);
  await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', firstRef);
  expect(new URL(page.url()).searchParams.get(firstRef.endsWith('.html') ? 'tool' : 'page')).toBe(firstRef);
  await expectHealthy(page);
});

test('learner-language search finds tasks, safety abbreviations and complete resource names', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/');
  await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
  const input = page.getByRole('textbox', { name: 'Search resources', exact: true });
  for (const [query, ref] of [
    ['prepare for rounds', 'oral.html'], ['ask family for collateral', 'collateral_workflow.md'],
    ['practice a difficult conversation', 'communication-practice.html'],
    ['hearing voices', 't_psychosis.md'], ['PHQ9', 'screeners.html'], ['SI?', 'pg_suicide.md'],
  ]) {
    await input.fill(query);
    const refs = await page.locator('.fd-result').evaluateAll(rows => rows.map(row =>
      row.getAttribute('data-fd-open') || row.getAttribute('data-fd-safety')));
    expect(refs.slice(0, 3)).toContain(ref);
    expect(new Set(refs).size).toBe(refs.length);
  }
  for (const query of ['suicidality', 'S.I.']) {
    await input.fill(query);
    await expect(page.locator('.fd-result').first()).toHaveAttribute('data-fd-safety', 'pg_suicide.md');
  }
  for (const [query, ref] of [['show me mental status exam', 'mse.html'], ['rounding prep', 'oral.html']]) {
    await input.fill(query);
    await expect(page.locator('.fd-result').first()).toHaveAttribute('data-fd-open', ref);
  }
  for (const [title, id] of [['Find a podcast to share', 'podcast-navigator'],
    ['Find services and community supports', 'resource-finder']]) {
    await input.fill(title);
    await expect(page.locator('.fd-result').first()).toHaveAttribute('data-care-resource', id);
  }
  await input.fill('BFCRS');
  await expect(page.getByRole('button', {
    name: /Bush-Francis Catatonia Scale \(BFCRS\) — Official Form & Training.*reference · not reproduced/,
  })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 844 });
  const title = page.locator('.fd-result__title').first();
  await expect(title).toHaveCSS('white-space', 'normal');
  expect(await title.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await title.evaluate(el => el.clientWidth)).toBeGreaterThan(150);
  await input.fill('zzzzqqq');
  await expect(page.locator('.fd-searchpanel__body')).toHaveAttribute('aria-label', '0 results');
  await page.getByRole('button', {name:'Browse the Library', exact:true}).click();
  await expect(page.locator('.fd-library')).toBeVisible();
  await expect(page.locator('.fd-search')).toHaveCount(0);
  await expectHealthy(page);
});

test('Enter on a punctuated exact resource name opens that resource, not a spurious safety panel', async ({ page }, testInfo) => {
  const resident = isResidentProject(testInfo.project.name);
  const cases = [
    ['Case Journeys', 'one-patient-six-weeks.html'],
    ['One Patient, Six Weeks', 'one-patient-six-weeks.html'],
    [`First-Episode Psychosis (Sep 7) — ${resident ? 'Resident' : 'MS3'}`, `cotw_20260907_fep_${resident ? 'res' : 'ms3'}.md`],
    ...(resident ? [['Post-Event Learning Huddle (2 min)', 'rp-post-event-huddle.html']] : []),
  ];
  await seedApp(page, testInfo);
  for (const [query, ref] of cases) {
    await page.goto('/');
    await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
    const input = page.getByRole('textbox', { name:'Search resources', exact:true });
    await input.fill(query);
    await expect(page.locator('.fd-result').first()).toHaveAttribute('data-fd-open', ref);
    await enterShowsThenOpens(page, input);
    await expect(page.locator('.fd-search')).toHaveCount(0);
    await expect(page.locator('.fd-sheet')).toHaveCount(0);
    await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', ref);
    expect(new URL(page.url()).searchParams.get(ref.endsWith('.html') ? 'tool' : 'page')).toBe(ref);
    await expectHealthy(page);
  }
});

test('dated title variants retain safety priority and open the first ordinary resource', async ({ page }, testInfo) => {
  const resident = isResidentProject(testInfo.project.name);
  const query = `Catatonia [Aug 31] — ${resident ? 'Resident' : 'MS3'}?`;
  const ref = `cotw_20260831_catatonia_${resident ? 'res' : 'ms3'}.md`;
  await seedApp(page, testInfo);
  await page.goto('/');
  await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
  const input = page.getByRole('textbox', { name:'Search resources', exact:true });
  await input.fill(query);
  // Since #1087 the title's word "catatonia" is the catatonia protocol's authored trigger, so it
  // leads the safety prefix, followed by Consult Questions (the frontdoor-search-gate.mjs shape).
  await expect(page.locator('.fd-result').first()).toHaveAttribute('data-fd-safety', 'catatonia.md');
  await expect(page.locator('.fd-result').nth(1)).toHaveAttribute('data-fd-safety', 'exp_consult.md');
  await expect(page.locator('.fd-result[data-fd-open]').first()).toHaveAttribute('data-fd-open', ref);
  await enterShowsThenOpens(page, input);
  await expect(page.locator('.fd-search')).toHaveCount(0);
  await expect(page.locator('.fd-sheet')).toBeVisible();
  await page.locator('.fd-sheet__close').click();
  await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
  await input.fill(query);
  await page.locator('.fd-result[data-fd-open]').first().click();
  await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', ref);
  expect(new URL(page.url()).searchParams.get('page')).toBe(ref);
  await expectHealthy(page);
});

test('Safety Kit, theme, and Progress remain usable and restore their invokers', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/');

  const settings = page.locator('.fd-settingsbtn[data-fd-settings]');
  await settings.click();
  await page.locator('[data-fd-theme="dark"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => localStorage.getItem('cw_theme'))).toBe('dark');
  await page.locator('.fd-sheet__close').click();
  await expect(settings).toBeFocused();

  const safety = page.locator('.fd-safetybtn[data-fd-safety]');
  await safety.click();
  await expect(page.locator('.fd-sheet[role="dialog"]')).toHaveAttribute('aria-label', 'Safety kit');
  await expect(page.locator('.fd-sheet__close')).toBeFocused();
  await page.locator('.fd-sheet__close').click();
  await expect(safety).toBeFocused();

  // Two copies of the link exist (rail and phone column); CSS shows exactly one per width.
  await expect(page.locator('.fd-progresscard[data-fd-progress]:visible')).toHaveCount(1);
  await page.locator('.fd-progresscard[data-fd-progress]:visible').click();
  await expect(page).toHaveURL(/\?page=__progress__$/);
  await expect(page.locator('#pgRoot')).toBeVisible();
  await page.locator('.fd-reader__back[data-fd-back]').click();
  await expect(page.locator('.fd-today')).toBeVisible();
  await expectHealthy(page);
});

// Today's exam-date nudge (fd_today.js / fdExamDatePrompt). Without a stored date the taper in
// phase_policy.js never engages, and the date's one home is the settings panel's Pacing field
// (fd_sheet.js) -- the nudge carries no field of its own and only reopens Settings via the SAME
// data-fd-settings action the gear exposes: a second trigger for one action, not a second action.
// The field itself must still commit IN PLACE while the panel is open -- no render, no focus move.
// Closing the panel is what settles the debt: the commit marks the base surface stale (fd_wire.js,
// changeHandler), and closing always changes `sheet`, which is a settlement site for that flag --
// so Today rebuilds without the nudge the instant the panel closes, destroying the CTA that
// reopened it, and restoreInvoker's equivalentControl fallback lands focus on the gear instead.
test('Today nudges once for the exam date on the exam path, and Settings owns the field', async ({ page }, testInfo) => {
  await seedClassic(page, testInfo);
  await page.goto('/');
  await expect(page.locator('.fd-today')).toBeVisible();
  const nudge = page.locator('.fd-today__exam');
  if (isResidentProject(testInfo.project.name)) {
    await expect(nudge).toHaveCount(0);
    await expectHealthy(page);
    return;
  }
  await expect(nudge.locator('.fd-today__examtext')).toContainText('Exam date');
  const cta = nudge.locator('.fd-today__examcta');
  await expect(cta).toHaveAttribute('data-fd-settings', '');
  await expect(page.locator('[data-fd-settings]'), 'the gear and the nudge both trigger the one settings action')
    .toHaveCount(2);

  await cta.click();
  await expect(page.locator('#fdSetExam')).toHaveValue('');
  await page.locator('#fdSetExam').fill('2026-10-30');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('cw_shelf_date'))).toBe('2026-10-30');
  await expect(nudge, 'Today underneath the open panel stays untouched mid-entry').toHaveCount(1);

  await page.locator('.fd-sheet__close').click();
  await expect(page.locator('.fd-today__exam'), 'answered once, asked no more, the instant the panel closes')
    .toHaveCount(0);
  const gear = page.locator('[data-fd-settings]');
  await expect(gear, 'the CTA that opened the panel is gone; only the gear remains').toHaveCount(1);
  await expect(gear).toBeFocused();

  await gear.click();
  await expect(page.locator('#fdSetExam')).toHaveValue('2026-10-30');
  await page.locator('.fd-sheet__close').click();
  await expect(gear).toBeFocused();
  await expectHealthy(page);
});

test('malformed built protocol fails closed with every canonical crisis resource', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.route(/\/\?(?:$|#)|\/$/, async route => {
    const response = await routeFetchWithRetry(route);
    const needle = [
      'var FD_CANONICAL_INDEX=fdBuildIndex(FD_CURRICULUM,FD_TOPIC_META,FD_TOOL_REGISTRY,FD_SITE_MANIFEST);',
      '  var FD_INDEX=FD_CANONICAL_INDEX;',
    ].join('\n');
    const original = await response.text();
    expect(original.split(needle)).toHaveLength(2);
    const body = original.replace(
      needle,
      `${needle}\n  FD_TOPIC_META[FD_INDEX.kit[0].item.ref].safetySteps=[];`,
    );
    await route.fulfill({ response, body });
  });
  await page.goto('/');
  const expectedResources = await page.locator('#fdCrisisTemplate').evaluate(template => (
    [...template.content.querySelectorAll('.crisis-block li')].map(item => item.textContent.trim())
  ));
  expect(expectedResources.length).toBeGreaterThan(0);

  await page.locator('.fd-safetybtn[data-fd-safety]').click();
  await page.locator('.fd-kitrow[data-fd-safety]').first().click();
  await expect(page.locator('.fd-sheet__failure[role="alert"]')).toHaveText(FAILURE_COPY);
  const renderedResources = await page.locator('.fd-sheet .crisis-block li').allTextContents();
  expect(renderedResources.map(text => text.trim())).toEqual(expectedResources);
  await expectHealthy(page);
});

// ---- Safety drawer decision trees (2026-10-10 spec) ----------------------------------------------
// Review state is a FIXTURE, never the live ledger: the index is patched after it is built so the
// kit items read attested (or not) and, for the preview case, the draft flag is on. Trees are
// walked by STRUCTURE (always the last answer) so an owner edit to the wording or ids keeps
// these green.
const SAFETY_NEEDLE = [
  'var FD_CANONICAL_INDEX=fdBuildIndex(FD_CURRICULUM,FD_TOPIC_META,FD_TOOL_REGISTRY,FD_SITE_MANIFEST);',
  '  var FD_INDEX=FD_CANONICAL_INDEX;',
].join('\n');
const SAFETY_MOUNTS = ['fdChromeMount', 'fdCaptureMount', 'fdDockMount', 'content', 'governanceMount', 'fdPlayerMount'];
const TREE_REFS = ['pg_suicide.md', 'agitation.md', 'delirium.md'];

async function serveSafetyTrees(page, { attested = true, draft = false } = {}) {
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await routeFetchWithRetry(route);
    const original = await response.text();
    expect(original.split(SAFETY_NEEDLE)).toHaveLength(2);
    const patch = `\n  FD_INDEX.kit.forEach(function(k){k.item.attested=${attested};});`
      + (draft ? '\n  FD_DRAFT_TREES=true;' : '');
    await route.fulfill({ response, body: original.replace(SAFETY_NEEDLE, SAFETY_NEEDLE + patch) });
  });
}
async function openProtocol(page, ref) {
  await page.locator('.fd-safetybtn[data-fd-safety]').click();
  await page.locator(`.fd-kitrow[data-fd-safety="${ref}"]`).click();
}
async function walkToAction(page) {
  const heading = page.locator('.fd-sheet .fd-tree__heading');
  for (let step = 0; step < 6 && (await page.locator('.fd-tree__option').count()) > 0; step += 1) {
    await page.locator('.fd-tree__option').last().focus();
    await page.keyboard.press('Enter');
    await expect(heading).toBeFocused();
  }
  await expect(page.locator('.fd-tree__verdict')).toBeVisible();
}

test('each safety tree walks by keyboard to its script and back', async ({ page }, testInfo) => {
  await serveSafetyTrees(page);
  await seedApp(page, testInfo);
  await page.goto('/');
  for (const ref of TREE_REFS) {
    await page.locator('.fd-safetybtn[data-fd-safety]').click();
    await page.locator(`.fd-kitrow[data-fd-safety="${ref}"]`).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.fd-sheet.fd-sheet--safety .fd-tree')).toBeVisible();
    await walkToAction(page);
    await page.locator('.fd-tree__escalate').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#fdScriptHeading')).toBeFocused();
    await expect(page.locator('.fd-script__parts dt')).toHaveCount(6);
    await expect(page.locator('.fd-script__blank').first()).toBeVisible();
    await page.locator('[data-fd-escalate-close]').focus();
    await page.keyboard.press('Enter');
    // The script's own heading also carries .fd-tree__heading, so prove the script is gone and
    // the verdict is back before trusting the focus check.
    await expect(page.locator('#fdScriptHeading')).toHaveCount(0);
    await expect(page.locator('.fd-tree__verdict')).toBeVisible();
    await expect(page.locator('.fd-sheet .fd-tree__heading')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('.fd-sheet')).toHaveCount(0);
  }
  await expectHealthy(page);
});

test('escalation is on the first screen, and Escape from a script closes the drawer', async ({ page }, testInfo) => {
  await serveSafetyTrees(page);
  await seedApp(page, testInfo);
  await page.goto('/');
  await openProtocol(page, 'pg_suicide.md');
  const escalate = page.locator('.fd-tree__escalate');
  await expect(escalate).toHaveAttribute('data-fd-escalate', 'now');
  await escalate.click();
  await expect(page.locator('#fdScriptHeading')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.fd-sheet')).toHaveCount(0);
  await expect(page.locator('.fd-safetybtn[data-fd-safety]')).toBeFocused();
  await expectHealthy(page);
});

test('a double press advances one step', async ({ page }, testInfo) => {
  await serveSafetyTrees(page);
  await seedApp(page, testInfo);
  await page.goto('/');
  await openProtocol(page, 'agitation.md');
  await page.locator('.fd-tree__option').first().focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(page.locator('.fd-tree__trail li')).toHaveCount(1);
  await expectHealthy(page);
});

test('production hides an unattested tree behind its checklist', async ({ page }, testInfo) => {
  await serveSafetyTrees(page, { attested: false });
  await seedApp(page, testInfo);
  await page.goto('/');
  await openProtocol(page, 'agitation.md');
  await expect(page.locator('.fd-tree')).toHaveCount(0);
  expect(await page.locator('.fd-step').count()).toBeGreaterThanOrEqual(3);
  await expect(page.locator('.fd-sheet__pending')).toBeVisible();
  await expectHealthy(page);
});

test('a deploy preview shows an unattested tree under the DRAFT banner', async ({ page }, testInfo) => {
  await serveSafetyTrees(page, { attested: false, draft: true });
  await seedApp(page, testInfo);
  await page.goto('/');
  await openProtocol(page, 'agitation.md');
  await expect(page.locator('.fd-tree__draft[role="note"]')).toBeVisible();
  await expect(page.locator('.fd-tree__heading')).toBeVisible();
  await expectHealthy(page);
});

test('tool inputs survive the drawer; the page is inert and paused while it is open', async ({ page }, testInfo) => {
  await serveSafetyTrees(page);
  await seedApp(page, testInfo);
  await page.goto('/?tool=feedback.html');
  const frameEl = page.locator('#content iframe.toolframe');
  const tool = frameEl.contentFrame();
  await tool.locator('#f_msg').fill('Typed before the drawer opened');
  const before = await frameEl.elementHandle();
  await tool.locator('body').evaluate(() => {
    window.__cw = [];
    window.addEventListener('message', (e) => {
      if (e.data && /^cw-/.test(e.data.type || '')) window.__cw.push(e.data.type);
    });
  });
  await page.evaluate(() => {
    const a = document.createElement('audio');
    let paused = false;
    Object.defineProperty(a, 'paused', { get: () => paused });
    a.pause = () => { paused = true; };
    a.id = 'fdTestAudio';
    document.getElementById('content').appendChild(a);
  });
  await page.locator('.fd-safetybtn[data-fd-safety]').click();
  for (const id of SAFETY_MOUNTS) expect(await page.locator(`#${id}`).getAttribute('inert'), id).toBe('');
  expect(await page.locator('#fdOverlayMount').getAttribute('inert')).toBeNull();
  expect(await page.evaluate(() => document.getElementById('fdTestAudio').paused)).toBe(true);
  await page.locator('.fd-kitrow[data-fd-safety="agitation.md"]').click();
  await page.locator('.fd-tree__option').first().click();
  await page.keyboard.press('Escape');
  for (const id of SAFETY_MOUNTS) expect(await page.locator(`#${id}`).getAttribute('inert'), id).toBeNull();
  await expect(page.locator('.fd-safetybtn[data-fd-safety]')).toBeFocused();
  expect(await before.evaluate((el) => el.isConnected)).toBe(true);
  expect(await frameEl.evaluate((el, b) => el === b, before)).toBe(true);
  await expect(tool.locator('#f_msg')).toHaveValue('Typed before the drawer opened');
  await expect.poll(() => tool.locator('body').evaluate(() => window.__cw)).toEqual(['cw-pause', 'cw-resume']);
  await expectHealthy(page);
});

test('Open the full page from a tree releases the page before it mounts', async ({ page }, testInfo) => {
  await serveSafetyTrees(page);
  await seedApp(page, testInfo);
  // Served-ledger fixture, not live state: a pending high-risk page takes focus onto its notice
  // when it mounts, and an inert #content silently refuses that focus -- so the focused notice
  // is the observable proof the release landed BEFORE the mount, not merely at some point.
  await pinGovernance(page, 'delirium.md', { status: 'pending', riskLevel: 'high' });
  await page.goto('/');
  await openProtocol(page, 'delirium.md');
  await page.locator('.fd-sheet [data-fd-open="delirium.md"]').click();
  await expect(page.locator('.fd-sheet')).toHaveCount(0);
  for (const id of SAFETY_MOUNTS) expect(await page.locator(`#${id}`).getAttribute('inert'), id).toBeNull();
  await expect(page.locator('.fd-article')).toBeVisible();
  await expect(page.locator('#content .governance-notice.pending-high')).toBeFocused();
  await expectHealthy(page);
});

test('the safety skip control is the second Tab stop and opens the kit', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/');
  await expect(page.locator('.fd-today')).toBeVisible();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.locator('.skip-safety')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.fd-sheet[role="dialog"]')).toHaveAttribute('aria-label', 'Safety kit');
  await expectHealthy(page);
});

test('the drawer fits a 320px phone with 48px controls', async ({ page }, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await serveSafetyTrees(page);
  await seedApp(page, testInfo);
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/');
    for (const ref of TREE_REFS) {
      await openProtocol(page, ref);
      // Escape on the previous protocol (unread) raised the full-read toast; reopening Safety
      // must clear it -- the drawer never shares the screen with the toast.
      await expect(page.locator('.fd-nudge'), `${ref} toast at ${width}px`).toHaveCount(0);
      for (const sel of ['.fd-tree__option', '.fd-tree__escalate']) {
        // An empty set would pass the height loop vacuously.
        expect(await page.locator(sel).count(), `${ref} ${sel} at ${width}px`).toBeGreaterThan(0);
        for (const box of await page.locator(sel).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height))) {
          expect(box, `${ref} ${sel} at ${width}px`).toBeGreaterThanOrEqual(47.5);
        }
      }
      await page.locator('.fd-tree__escalate').click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${ref} page at ${width}px`).toBe(true);
      expect(await page.locator('.fd-sheet__body').evaluate((el) => el.scrollWidth <= el.clientWidth), `${ref} sheet at ${width}px`).toBe(true);
      await page.keyboard.press('Escape');
    }
  }
  await expectHealthy(page);
});

test('Compass native Tab sequence keeps every link above the mobile dock', async ({ page }, testInfo) => {
  test.skip(audience(testInfo).role !== 'student', 'The Compass belongs to the student Welcome');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seedApp(page, testInfo);
  await page.goto('/?page=welcome.md');
  // The safety link plus six week links (the optional orientation-video link was retired
  // with the video on 2026-09-25).
  const links = page.locator('[data-fd-compass-root] a');
  await expect(links).toHaveCount(7);
  await links.first().focus();
  // Let the browser scroll on native Tab. No scrollIntoView, click or focus on later links.
  for (let index = 0; index < 7; index += 1) {
    if (index) await page.keyboard.press('Tab');
    await expect(links.nth(index)).toBeFocused();
    const focus = await links.nth(index).evaluate(link => {
      const box = link.getBoundingClientRect();
      const dock = document.querySelector('.fd-dock').getBoundingClientRect();
      const corners = [[box.left + 2, box.top + 2], [box.right - 2, box.bottom - 2]];
      return {
        top: box.top, bottom: box.bottom, dockTop: dock.top, viewport: innerHeight,
        unobscured: corners.every(([x, y]) => link.contains(document.elementFromPoint(x, y))),
      };
    });
    expect(focus.top, `link ${index} top`).toBeGreaterThanOrEqual(0);
    expect(focus.bottom, `link ${index} bottom: ${JSON.stringify(focus)}`).toBeLessThanOrEqual(focus.dockTop);
    expect(focus.bottom).toBeLessThanOrEqual(focus.viewport);
    expect(focus.unobscured, `link ${index} hit testing`).toBe(true);
  }
});

for (const [number, title] of [
  [1, 'Foundations & the MSE'], [2, 'Mood, Psychosis & Pharm'],
  [3, 'Psychotherapy & Personality'], [4, 'Family Systems & EE'],
  [5, 'Acute & Emergency'], [6, 'Integration & Exam'],
]) {
  test(`Compass Week ${number} opens its titled reader without adopting another path`, async ({ page }, testInfo) => {
    test.skip(audience(testInfo).role !== 'student', 'The Compass belongs to the student Welcome');
    await seedApp(page, testInfo);
    await page.goto('/?page=welcome.md');
    const start = await page.evaluate(() => localStorage.getItem('cw_rotation_start'));
    await page.locator(`[data-fd-compass-link][href="?page=week${number}.md"]`).click();
    await expect(page.locator('.fd-article__h1')).toHaveText(`Week ${number} — ${title}`);
    await expect(page).toHaveURL(new RegExp(`page=week${number}\\.md`));
    expect(await page.evaluate(() => localStorage.getItem('cw_rotation_start'))).toBe(start);
    await expectHealthy(page);
  });
}

test('MS3 Welcome Compass region keeps its authored accessible name after reading-place install', async ({ page }, testInfo) => {
  test.skip(audience(testInfo).role !== 'student', 'The Compass belongs to the student Welcome');
  await seedApp(page, testInfo);
  await page.goto('/?page=welcome.md');
  const compass = page.locator('section[data-fd-compass]');
  await expect(compass).toBeVisible();
  await expect(compass).toHaveAttribute('aria-labelledby', 'fd-compass-title');
  await expect(compass.locator('h2#fd-compass-title')).toHaveText('Six-Week Compass');
  await expect(page.getByRole('region', { name: 'Six-Week Compass' })).toHaveCount(1);
  await expect(compass.locator('h2')).toHaveAttribute('data-fd-reading-anchor', /^fd-reading-six-week-compass--[0-9a-f]{16}$/);
  await expectHealthy(page);
});

test('Welcome preserves audience scope and gives the MS3 Compass responsive keyboard and touch behavior', async ({ page, browser }, testInfo) => {
  const site = audience(testInfo);
  await seedApp(page, testInfo);
  // This test exercises the pending-notice layout, not the live ledger. Keep that branch explicit
  // so a legitimate faculty attestation cannot turn a UI behavior test red.
  await pinGovernance(page, 'welcome.md', { status: 'pending', riskLevel: 'low' });
  await page.goto('/?page=welcome.md');
  await expect(page.locator('.fd-reader .fd-article__body')).toBeVisible();

  const compassRoot = page.locator('[data-fd-compass-root]');
  if (site.role === 'pgy1') {
    await expect(compassRoot).toHaveCount(0);
    // Metadata and governance sit outside the Markdown body; inspect the complete reader.
    const reader = page.locator('.fd-reader');
    await expect(reader).not.toContainText(/Compass|Orientation Packet|captioned orientation overview/i);
    await expect(reader.locator('.fd-article__lead')).toContainText('four-week');
    await expect(reader.locator('.governance-notice.pending-compact')).toContainText('Pending faculty review');
    await expect(reader.locator('.governance-notice.reviewed-receipt')).toHaveCount(0);
    // The resident onboarding video was retired from the Welcome on 2026-09-25.
    await expect(reader.locator('video')).toHaveCount(0);
    await expectHealthy(page);
    return;
  }

  await expect(compassRoot).toHaveCount(1);
  expect(await compassRoot.evaluate(root => [...root.children].map(child => {
    if (child.hasAttribute('data-fd-compass-safety')) return 'safety';
    if (child.hasAttribute('data-fd-compass-scope')) return 'scope';
    if (child.hasAttribute('data-fd-compass')) return 'compass';
    if (child.hasAttribute('data-fd-compass-prompt')) return 'prompt';
    return 'unexpected';
  }))).toEqual(['safety', 'scope', 'compass', 'prompt']);

  const safetyCopy = 'If you are worried about immediate safety, tell the resident or attending now. Do not wait for rounds. Do not carry it alone.';
  const scopeCopy = 'This map supports orientation, supervised practice, and reflection. It is not a checklist, clinical protocol, or measure of readiness. Using or viewing this map does not establish competence, entrustment, or permission to act independently.';
  const promptCopy = 'Choose the week or task you are preparing to discuss with your supervising team.';
  await expect(compassRoot.locator('[role="note"]')).toHaveCount(1);
  await expect(compassRoot.locator('[data-fd-compass-safety] > p')).toHaveText(safetyCopy);
  await expect(compassRoot.locator('[data-fd-compass-safety] > a')).toHaveText('Open the Orientation Packet');
  await expect(compassRoot.locator('[data-fd-compass-scope]')).toHaveText(scopeCopy);
  await expect(compassRoot.locator('[data-fd-compass-prompt]')).toHaveText(promptCopy);
  // The optional orientation-video link was retired with the video on 2026-09-25.
  await expect(compassRoot.locator('video, [href*="orientation-video"]')).toHaveCount(0);
  await expect(compassRoot.locator('section[aria-labelledby="fd-compass-title"]')).toHaveCount(1);
  await expect(compassRoot.locator('ol')).toHaveCount(1);

  const expectedWeeks = [
    { n: '1', heading: 'Week 1 Foundations & the MSE', href: '?page=week1.md', label: 'Open Week 1' },
    { n: '2', heading: 'Week 2 Mood, Psychosis & Pharm', href: '?page=week2.md', label: 'Open Week 2' },
    { n: '3', heading: 'Week 3 Psychotherapy & Personality', href: '?page=week3.md', label: 'Open Week 3' },
    { n: '4', heading: 'Week 4 Family Systems & EE', href: '?page=week4.md', label: 'Open Week 4' },
    { n: '5', heading: 'Week 5 Acute & Emergency', href: '?page=week5.md', label: 'Open Week 5' },
    { n: '6', heading: 'Week 6 Integration & Exam', href: '?page=week6.md', label: 'Open Week 6' },
  ];
  const renderedWeeks = await compassRoot.locator('[data-fd-compass-weeks] > li').evaluateAll(rows => (
    rows.map(row => {
      const link = row.querySelector('[data-fd-compass-link]');
      return {
        n: row.getAttribute('data-fd-compass-week'),
        heading: row.querySelector('h3')?.textContent.replace(/\s+/g, ' ').trim(),
        href: link?.getAttribute('href'),
        label: link?.textContent.trim(),
      };
    })
  ));
  expect(renderedWeeks).toEqual(expectedWeeks);

  const pending = page.locator(':is(.fd-article, .fd-guide-header, .fd-article__head, .fd-article__body) > .governance-notice.pending-compact[role="status"]');
  await expect(pending).toHaveCount(1);
  await expect(pending.locator('.governance-title')).toHaveText('Pending faculty review');
  await expect(page.locator(':is(.fd-article, .fd-guide-header, .fd-article__head, .fd-article__body) > .governance-notice.reviewed-receipt')).toHaveCount(0);

  const weekLinks = compassRoot.locator('[data-fd-compass-link]');
  await weekLinks.first().focus();
  await expect(weekLinks.first()).toBeFocused();
  for (let index = 1; index < expectedWeeks.length; index += 1) {
    await page.keyboard.press('Tab');
    await expect(weekLinks.nth(index)).toBeFocused();
    await expect(weekLinks.nth(index)).toHaveAttribute('href', expectedWeeks[index].href);
  }

  const widthCases = [
    { viewport: 736, bucket: 'three', tracks: 3 },
    { viewport: 561, bucket: 'two', tracks: 2 },
    { viewport: 390, bucket: 'one', tracks: 1 },
    { viewport: 320, bucket: 'one', tracks: 1 },
  ];
  for (const widthCase of widthCases) {
    await page.setViewportSize({ width: widthCase.viewport, height: 844 });
    const geometry = await page.locator('.fd-compass').evaluate(component => {
      const rootPixels = parseFloat(getComputedStyle(document.documentElement).fontSize);
      const width = component.getBoundingClientRect().width;
      const tracks = getComputedStyle(component.querySelector('.fd-compass__weeks'))
        .gridTemplateColumns.split(/\s+/).filter(Boolean).length;
      return {
        width,
        rootPixels,
        tracks,
        documentScrollWidth: document.documentElement.scrollWidth,
        documentClientWidth: document.documentElement.clientWidth,
        componentScrollWidth: component.scrollWidth,
        componentClientWidth: component.clientWidth,
      };
    });
    const minTwo = 22 * geometry.rootPixels;
    const minThree = 30 * geometry.rootPixels;
    if (widthCase.bucket === 'three') {
      expect(geometry.width, `${widthCase.viewport}px viewport measured Compass width`).toBeGreaterThanOrEqual(minThree);
    } else if (widthCase.bucket === 'two') {
      expect(geometry.width, `${widthCase.viewport}px viewport measured Compass width`).toBeGreaterThanOrEqual(minTwo);
      expect(geometry.width, `${widthCase.viewport}px viewport measured Compass width`).toBeLessThan(minThree);
    } else {
      expect(geometry.width, `${widthCase.viewport}px viewport measured Compass width`).toBeLessThan(minTwo);
    }
    expect(geometry.tracks, `${widthCase.viewport}px viewport measured ${geometry.width}px Compass`).toBe(widthCase.tracks);
    expect(geometry.documentScrollWidth).toBeLessThanOrEqual(geometry.documentClientWidth);
    expect(geometry.componentScrollWidth).toBeLessThanOrEqual(geometry.componentClientWidth);
  }

  await seedApp(page, testInfo, { storage: { cw_theme: 'dark' } });
  await page.goto('/?page=welcome.md');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const darkWeekOne = page.locator('[data-fd-compass-link]').first();
  await darkWeekOne.focus();
  const focusOutline = await darkWeekOne.evaluate(link => {
    const style = getComputedStyle(link);
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  expect(focusOutline.style).not.toBe('none');
  expect(focusOutline.width).toBeGreaterThan(0);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reducedMotion = await page.locator('.fd-compass').evaluate(component => {
    const cards = [...component.querySelectorAll('.fd-compass__weeks > li')];
    return [component, ...cards].map(element => {
      const style = getComputedStyle(element);
      return { animationName: style.animationName, transitionDuration: style.transitionDuration };
    });
  });
  for (const motion of reducedMotion) {
    expect(motion.animationName).toBe('none');
    expect(motion.transitionDuration).toBe('0s');
  }

  const touchContext = await browser.newContext({
    baseURL: testInfo.project.use.baseURL,
    hasTouch: true,
  });
  try {
    const touchPage = await touchContext.newPage();
    await seedApp(touchPage, testInfo);
    await touchPage.goto('/?page=welcome.md');
    await expect(touchPage.locator('[data-fd-compass-root]')).toHaveCount(1);
    // This context does not emulate reduced motion, so the reader's fdPopIn entrance
    // (scale(.985) -> none) can still be running at first paint; measuring then read a
    // 44px target as 43.9998px under load. Touch size is a property of the settled layout.
    await touchPage.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished.catch(() => null))));
    const touchTargets = await touchPage.locator(
      '[data-fd-compass-safety] a, [data-fd-compass-link]',
    ).evaluateAll(links => links.map(link => {
      const box = link.getBoundingClientRect();
      return { width: box.width, height: box.height };
    }));
    expect(touchTargets).toHaveLength(7);
    for (const box of touchTargets) {
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
  } finally {
    await touchContext.close();
  }
  await expectHealthy(page);
});

test('390x844 reduced-motion Reader keeps one fixed 44px dock during scroll without overflow', async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seedApp(page, testInfo, { state: { tab: 'library' } });
  await page.goto('/?page=t_mood.md');
  const bar = page.locator('.fd-dock:visible');
  await expect(bar).toHaveCount(1);
  await expect(page.locator('.fd-actionbar:visible,#fdCaptureMount:visible,.fd-tabs:visible')).toHaveCount(0);

  const before = await bar.boundingBox();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const after = await bar.boundingBox();
  expect(after.y).toBeCloseTo(before.y, 0);
  expect(after.y + after.height).toBeCloseTo(PHONE.height, 0);

  // The 320px four-destinations pin: every dock slot plus every top-bar control is a 44px target.
  // (One-thread, 2026-10-04: the dock's Browse summary and the header Care shortcut are gone; the
  // Settings circle joined the phone bar.)
  const targets = await page.locator(
    '.fd-dock:visible button:visible, '
      + '.fd-brand:visible, .fd-searchbtn:visible, .fd-safetybtn:visible, .fd-settingsbtn:visible',
  ).evaluateAll(controls => controls.map(control => {
      const box = control.getBoundingClientRect();
      return { width: box.width, height: box.height };
    }));
  expect(targets.length, 'five dock slots + brand, search, Safety, Settings').toBe(9);
  for (const target of targets) {
    expect(target.width).toBeGreaterThanOrEqual(44);
    expect(target.height).toBeGreaterThanOrEqual(44);
  }
  // The same four destinations as the desktop tab row, in the same order, with Safety visible.
  expect(await page.locator('.fd-dock:visible button:visible').allTextContents()).toEqual(DOCK_STANDARD);
  await expect(page.locator('.fd-safetybtn:visible')).toHaveCount(1);
  expect(await page.locator('.fd-reader').evaluate(element => (
    getComputedStyle(element).animationName
  ))).toBe('none');
  const widths = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(widths.scroll).toBeLessThanOrEqual(widths.client);
  await expectHealthy(page);
});

test('320-641px header controls remain distinct, readable, and fully tappable', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  // Geometry is measured at scroll 0. A pending/HIGH page focuses its alert notice on open, and
  // on a phone a field guide's header and margin sit above that notice, so the focus scrolls the
  // page. That is governance behaviour, not header layout — pin the row rather than inherit the
  // live ledger (t_mood.md was pending/high when it became a bold-lead guide).
  await pinGovernance(page, 't_mood.md', { status: 'reviewed', riskLevel: 'low' });
  // The phone header is ONE row on every route (one-thread redesign, 2026-10-04): ψ tile, the search
  // pill grown to fill, ✚ Safety and the Settings circle. The week pill and the Care shortcut are
  // gone; "＋ Ask a question" yields to the dock's "＋ Ask" at ≤640px; the brand name is clipped but
  // stays the home button's accessible name. Every control that remains keeps the 2026-08 audit's bar.
  const cases = [
    {
      url: '/', ready: '.fd-today',
      selectors: ['.fd-brand', '.fd-searchbtn', '.fd-askbtn', '.fd-safetybtn', '.fd-settingsbtn'],
    },
    {
      url: '/?page=t_mood.md', ready: '.fd-reader .fd-article__body',
      selectors: ['.fd-brand', '.fd-searchbtn', '.fd-askbtn', '.fd-safetybtn', '.fd-settingsbtn'],
    },
  ];

  for (const width of [320, 360, 390, 561, 600, 601, 640, 641]) {
    await page.setViewportSize({ width, height: 844 });
    for (const surface of cases) {
      await page.goto(surface.url);
      await expect(page.locator(surface.ready)).toBeVisible();
      const visibleSelectors = surface.selectors.filter(selector => (
        selector !== '.fd-askbtn' || width > 640
      ));

      const geometry = await page.evaluate((selectors) => {
        const visible = element => {
          const style = getComputedStyle(element);
          const box = element.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden'
            && box.width > 0 && box.height > 0;
        };
        const paintedRect = selector => {
          const root = document.querySelector(selector);
          const nodes = [root, ...root.querySelectorAll('*')].filter(visible);
          const boxes = nodes.map(node => node.getBoundingClientRect());
          return {
            left: Math.min(...boxes.map(box => box.left)),
            right: Math.max(...boxes.map(box => box.right)),
            top: Math.min(...boxes.map(box => box.top)),
            bottom: Math.max(...boxes.map(box => box.bottom)),
            width: root.getBoundingClientRect().width,
            height: root.getBoundingClientRect().height,
          };
        };
        const controls = Object.fromEntries(selectors.map(selector => [selector, paintedRect(selector)]));
        const intersections = [];
        for (let i = 0; i < selectors.length; i += 1) {
          for (let j = i + 1; j < selectors.length; j += 1) {
            const a = controls[selectors[i]];
            const b = controls[selectors[j]];
            if (a.left < b.right - 0.5 && a.right > b.left + 0.5
                && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5) {
              intersections.push([selectors[i], selectors[j]]);
            }
          }
        }
        const header = document.querySelector('.fd-header').getBoundingClientRect();
        const main = document.querySelector('#content').getBoundingClientRect();
        const brandName = document.querySelector('.fd-brand__name').getBoundingClientRect();
        const searchIcon = document.querySelector('.fd-searchbtn svg').getBoundingClientRect();
        const searchLabel = document.querySelector('.fd-searchbtn__label').getBoundingClientRect();
        const shortcut = document.querySelector('.fd-kbd');
        const hidden = selector => !visible(document.querySelector(selector));
        return {
          controls,
          intersections,
          headerHeight: header.height,
          headerBottom: header.bottom,
          mainTop: main.top,
          brandNameWidth: brandName.width,
          brandAccessibleText: document.querySelector('.fd-brand').textContent.trim(),
          searchAccessibleText: document.querySelector('.fd-searchbtn').textContent.replace(/\s+/g, ' ').trim(),
          searchShortVisible: visible(document.querySelector('.fd-searchbtn__short')),
          tabsHidden: hidden('.fd-tabs'),
          askHidden: hidden('.fd-askbtn'),
          weekPill: document.querySelector('.fd-header [data-fd-change-week], .fd-carebtn'),
          searchIconWidth: searchIcon.width,
          searchLabelWidth: searchLabel.width,
          shortcutDisplay: getComputedStyle(shortcut).display,
          viewportWidth: innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
        };
      }, visibleSelectors);

      expect(geometry.intersections, `${width}px ${surface.url} header collisions`).toEqual([]);
      for (const [selector, box] of Object.entries(geometry.controls)) {
        expect.soft(box.width, `${width}px ${surface.url} ${selector} width`).toBeGreaterThanOrEqual(44);
        expect.soft(box.height, `${width}px ${surface.url} ${selector} height`).toBeGreaterThanOrEqual(44);
        expect.soft(box.left, `${width}px ${surface.url} ${selector} left edge`).toBeGreaterThanOrEqual(0);
        expect.soft(box.right, `${width}px ${surface.url} ${selector} right edge`)
          .toBeLessThanOrEqual(geometry.viewportWidth);
      }
      expect.soft(geometry.weekPill, `${width}px ${surface.url}: no week pill or Care shortcut in the header`).toBeNull();
      if (width <= 640) {
        expect.soft(geometry.tabsHidden, `${width}px hides the tab row for the dock`).toBe(true);
        expect.soft(geometry.askHidden, `${width}px: Ask lives in the dock`).toBe(true);
        expect.soft(geometry.brandNameWidth, `${width}px clips the brand name`).toBeLessThanOrEqual(1);
        expect.soft(geometry.brandAccessibleText, `${width}px home tile keeps its name`).toMatch(/\S/);
        expect.soft(geometry.searchShortVisible, `${width}px shows the short search label`).toBe(true);
        expect.soft(geometry.headerHeight, `${width}px ${surface.url} header is one row`).toBeLessThanOrEqual(66);
      } else {
        expect.soft(geometry.brandNameWidth).toBeGreaterThan(0);
        expect.soft(geometry.tabsHidden, `${width}px ${surface.url} keeps its tabs`).toBe(false);
        expect.soft(geometry.askHidden, `${width}px ${surface.url} keeps Ask a question`).toBe(false);
        expect.soft(geometry.searchShortVisible).toBe(false);
      }
      expect.soft(geometry.searchAccessibleText, 'the search name is the sentence at every width').toContain('Search a symptom, drug, or task');
      expect.soft(geometry.searchIconWidth).toBeGreaterThan(0);
      // The label is text inside the Search button, not a separate touch target.
      // The button's 44px target and collision-free bounds are asserted above.
      expect.soft(geometry.searchLabelWidth, 'Search text remains visible').toBeGreaterThan(0);
      await expect(page.locator('.fd-searchbtn')).toHaveAccessibleName(/Search a symptom, drug, or task/);
      // The ⌘K chip is a ≥1000px affordance now (it yields its width to "＋ Ask a question" below that).
      expect.soft(geometry.shortcutDisplay).toBe('none');
      expect.soft(geometry.headerBottom).toBeLessThanOrEqual(geometry.mainTop + 0.5);
      expect.soft(geometry.scrollWidth).toBeLessThanOrEqual(geometry.viewportWidth);
      await expectHealthy(page);
    }
  }

  const role = audience(testInfo).role;
  for (const width of [601, 641]) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate((browseRole) => {
      sessionStorage.setItem('__fd_test_preserve_seed', '1');
      localStorage.removeItem('cw_rotation_start');
      localStorage.setItem('cw_frontdoor_v1', JSON.stringify({
        screen: 'app', role: browseRole, tab: 'library', viewWeek: 1, browsing: true,
      }));
    }, role);
    await page.goto('/?tab=library');
    await expect(page.locator('.fd-library')).toBeVisible();
    // Browsing without a week shows no week control anywhere in the header (D4).
    await expect(page.locator('.fd-header [data-fd-change-week], .fd-weekpill')).toHaveCount(0);
    const browseHeader = await page.evaluate(() => {
      const selectors = ['.fd-brand', '.fd-searchbtn', '.fd-header__actions'];
      const boxes = selectors.map(selector => document.querySelector(selector).getBoundingClientRect());
      return {
        collisions: boxes.some((a, index) => boxes.slice(index + 1).some(b => (
          a.left < b.right - 0.5 && a.right > b.left + 0.5
            && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5
        ))),
        labelWidth: document.querySelector('.fd-searchbtn__label').getBoundingClientRect().width,
        shortcutDisplay: getComputedStyle(document.querySelector('.fd-kbd')).display,
        scrollWidth: document.documentElement.scrollWidth,
        viewportWidth: innerWidth,
      };
    });
    expect.soft(browseHeader.collisions).toBe(false);
    expect.soft(browseHeader.labelWidth, 'Search text remains visible while browsing').toBeGreaterThan(0);
    await expect(page.locator('.fd-searchbtn')).toHaveAccessibleName(/Search a symptom, drug, or task/);
    expect.soft(browseHeader.shortcutDisplay).toBe('none');
    expect.soft(browseHeader.scrollWidth).toBeLessThanOrEqual(browseHeader.viewportWidth);
    await expectHealthy(page);
  }
});

// One-thread redesign (2026-10-04): Care is reached from exactly one place per width -- the dock's
// fixed Care slot ≤640px, the tab row above it. The header shortcut (.fd-carebtn, 2026-09-24 to
// 2026-10-04) was a third copy of the same destination on one screen and is gone.
test('phone Care is the dock\'s fixed slot, named in full, and the header carries no Care shortcut', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto('/');
  await expect(page.locator('.fd-today')).toBeVisible();

  await expect(page.locator('.fd-header__actions [data-fd-tab="care"], .fd-carebtn')).toHaveCount(0);
  const care = page.locator('.fd-dock [data-fd-tab="care"]:visible');
  await expect(care).toBeVisible();
  await expect(care).toHaveAccessibleName('Patient care resources');
  await expect(care).toHaveText('Care');
  await expect(care).not.toHaveAttribute('aria-current', 'page');
  const order = await page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    return {
      brand: box('.fd-brand'), search: box('.fd-searchbtn'), safety: box('.fd-safetybtn'), settings: box('.fd-settingsbtn'),
      library: box('.fd-dock [data-fd-tab="library"]'), care: box('.fd-dock [data-fd-tab="care"]'), ask: box('.fd-dock [data-capture-open]'),
    };
  });
  // Top bar: ψ · Search · Safety · Settings, one row.
  expect(order.brand.right).toBeLessThanOrEqual(order.search.left + 0.5);
  expect(order.search.right).toBeLessThanOrEqual(order.safety.left + 0.5);
  expect(order.safety.right).toBeLessThanOrEqual(order.settings.left + 0.5);
  expect(Math.abs(order.safety.top - order.search.top)).toBeLessThanOrEqual(1);
  // Dock: … Library · Care · ＋ Ask.
  expect(order.library.right).toBeLessThanOrEqual(order.care.left + 0.5);
  expect(order.care.right).toBeLessThanOrEqual(order.ask.left + 0.5);

  await care.click();
  await expect(page).toHaveURL(/\?tab=care$/);
  await expect(page.locator('.fd-care-page')).toBeVisible();
  await expect(care).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.fd-dock [aria-current="page"]')).toHaveCount(1);
  await expectHealthy(page);

  await page.setViewportSize({ width: 800, height: 844 });
  await expect(page.locator('.fd-dock')).toBeHidden();
  await expect(page.locator('.fd-tab--care')).toBeVisible();
  await expect(page.locator('.fd-tab--care')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.fd-askbtn')).toBeVisible();
});

for (const [firstChoice, width] of [['repeat', 320], ['ask', 390]]) {
  test(`Ms. Bell hearing exercise starts with ${firstChoice} on a ${width}px phone`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    const response = await page.goto('/?page=t_geri.md');
    expect(response.ok()).toBe(true);
    expect((await response.text()).match(/var FD_AUDIENCE="([^"]+)"/)?.[1]).toBe(audienceOf(testInfo.project.name));

    const article = page.locator('.fd-reader .fd-article[data-ref="t_geri.md"] .fd-article__body');
    const activity = article.locator('#bell-hearing');
    const byId = id => activity.locator('#bell-' + id);
    const action = name => activity.locator(`button[data-action="${name}"]:visible`);
    const art = byId('illustration');
    const student = byId('student-line');
    const patient = byId('patient-line');
    const note = byId('note-text');
    const label = byId('note-label');
    const feedback = byId('feedback');
    const question = '“What brought you in yesterday?”';
    const draft = '“Couldn’t explain why she came in.”';

    async function artwork() {
      await expect(art).toBeVisible();
      await art.scrollIntoViewIfNeeded();
      return art.evaluate(async img => { await img.decode(); return img.currentSrc; });
    }
    async function expectDraft() {
      await expect(label).toHaveText('Draft for rounds');
      await expect(note).toHaveText(draft);
    }
    async function expectOpening() {
      await expect(student).toBeVisible();
      await expect(patient).toBeVisible();
      await expect(note).toBeVisible();
      await expect(student).toHaveText(question);
      await expect(patient).toHaveText('“Was that about my daughter?”');
      await expectDraft();
      await expect(feedback).toBeHidden();
      await expect(action('repeat')).toBeVisible();
      await expect(action('ask')).toBeVisible();
      await expect(action('seat')).toHaveCount(0);
    }
    await expect(activity).toBeVisible();
    // Include the last authored bedside action so the exercise cannot interrupt the list.
    const studentLead = article.locator('p > strong').filter({ hasText: /^What the student does$/ });
    const lastAction = article.getByText(/^Sit with the patient unhurried/);
    const dischargeLead = article.locator('p > strong').filter({ hasText: /^Disposition & discharge essentials$/ });
    const landmarks = await studentLead.or(lastAction).or(activity).or(dischargeLead)
      .evaluateAll(nodes => nodes.map(node => node.id === 'bell-hearing' ? node.id : node.textContent.trim()));
    expect(landmarks).toEqual(['What the student does', expect.stringMatching(/^Sit with the patient unhurried/),
      'bell-hearing', 'Disposition & discharge essentials']);
    const studentSection = article.locator('.fd-guide-section:has(> #guide-what-the-student-does)');
    await expect(studentSection.locator('#bell-hearing')).toHaveCount(1);
    await expectOpening();
    await expect(art).toHaveAttribute('alt', /doorway/i);
    const doorway = await artwork();

    if (firstChoice === 'repeat') {
      await action('repeat').click();
      await expect(student).toHaveText(question);
      await expect(patient).toContainText('I heard that part. What did you ask about yesterday?');
      await expect(action('inference')).toContainText(/couldn’t recall/i);
      await expect(action('supported')).toContainText(/heard “yesterday”/i);
      await action('inference').click();
      await expect(feedback).toContainText(/whether she heard the whole question/i);
      await expectDraft();
      await action('supported').click();
      await expect(label).toHaveText('Revised rounds note');
      await expect(note).toContainText(/she heard “yesterday”.*reason for admission is still unclear/i);
      await expect(note).not.toContainText(/drove|three nights|frightened/i);
      await action('repair').click();
    } else {
      await action('ask').click();
    }
    await expectDraft();
    await expect(feedback).toBeHidden();
    await expect(student).toContainText('What would make it easier to hear me?');
    await expect(patient).toContainText('Could you sit here, where I can see your face?');
    await expect(action('seat')).toBeVisible();
    await expect(action('move')).toBeVisible();
    await action(firstChoice === 'repeat' ? 'seat' : 'move').click();
    await expect(student).toHaveText(question);
    await expect(patient).toContainText('My daughter drove me in. I hadn’t slept in three nights, and it scared me.');
    await expect(art).toHaveAttribute('alt', /fac(e|ing)/i);
    expect(await artwork()).not.toBe(doorway);
    await expect(action('inference')).toContainText(/cognition is intact/i);
    await expect(action('supported')).toContainText(/she described what brought her in/i);
    await action('inference').click();
    await expect(feedback).toContainText(/what did you observe/i);
    await expectDraft();
    await action('supported').click();
    await expect(label).toHaveText('Revised rounds note');
    await expect(note).toContainText(/she could see my face.*daughter drove her in after three nights without sleep/i);
    await expect(note).toContainText(/still need to assess attention/i);
    await expect(note).not.toContainText(/cognition is intact|admission is still unclear/i);
    expect(await activity.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
      el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth + 1)).toBe(true);

    await action('restart').click();
    await expectOpening();
    await expect(art).toHaveAttribute('alt', /doorway/i);
    expect(await artwork()).toBe(doorway);
  });
}

test('wide interview table remains accessible and contained in the live Reader', async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  await seedApp(page, testInfo, { state: { tab: 'library' } });
  await page.goto('/?page=pg_interview.md');
  await expect(page.locator('.fd-reader .fd-article__body')).toBeVisible();
  await expect(page.locator('.fd-fallback[role="alert"]')).toHaveCount(0);

  /* pg_interview.md carries the build-injected crisis block (MS3V01-F005), and makeCollapsible()
     deliberately bails out on any page that does, so the crisis lines can never be left inside a
     display:none section body. This page therefore has NO .sec-c wrapper and no toggle to click,
     and asserting that is the point: it pins the crisis-block/no-collapse interaction, which
     until now lived only in a comment in spa_index.html. enhanceTables() runs independently of
     makeCollapsible(), so every accessibility property below still holds, and tableLabel() falls
     back from the missing .sec-h button to the nearest heading -- which is why the label is still
     'MSE Structure table'. The collapse toggle itself moved to the doc_oral.md test below rather
     than being dropped. */
  await expect(page.locator('.fd-article__body .crisis-block-hook')).toHaveCount(1);
  await expect(page.locator('.fd-article__body .sec-c')).toHaveCount(0);

  const viewport = page.locator('.fd-article__body .table-scroll-viewport').first();
  await expect(viewport).toBeVisible();
  await expect(viewport.locator('table')).toBeVisible();

  const shell = page.locator('.fd-article__body .table-scroll').filter({
    has: page.locator('.table-scroll-viewport'),
  }).first();
  await expect(shell).toHaveClass(/is-scrollable/);
  await expect(viewport).toHaveAttribute('role', 'region');
  await expect(viewport).toHaveAttribute('tabindex', '0');
  await expect(viewport).toHaveAttribute('aria-label', 'MSE Structure table');
  await expect(viewport.locator('table')).toBeVisible();
  const scroll = await viewport.evaluate(element => {
    const before = element.scrollLeft;
    element.scrollLeft = Math.min(16, element.scrollWidth - element.clientWidth);
    return {
      before,
      after: element.scrollLeft,
      clientWidth: element.clientWidth,
      scrollWidth: element.scrollWidth,
      overflowX: getComputedStyle(element).overflowX,
    };
  });
  expect(scroll.scrollWidth).toBeGreaterThan(scroll.clientWidth);
  expect(scroll.overflowX).toMatch(/^(auto|scroll)$/);
  expect(scroll.after).toBeGreaterThan(scroll.before);
  await expect(shell.locator('.table-scroll-hint')).toBeVisible();

  const widths = await page.locator('#content').evaluate(element => ({
    content: element.clientWidth,
    document: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
  }));
  expect(widths.content).toBeLessThanOrEqual(widths.document);
  expect(widths.scroll).toBeLessThanOrEqual(widths.document);
  await expectHealthy(page);
});

test('collapsible section toggle hides and restores a wide table', async ({ page }, testInfo) => {
  /* This is the coverage the pg_interview test above used to carry. It moved here when
     pg_interview.md gained a crisis block, which switches that page to never-collapsed by
     design. doc_oral.md has nine sections, no crisis block, and a scrollable rubric table, so
     the toggle behaviour keeps a home instead of quietly losing its only assertion. */
  await page.setViewportSize(PHONE);
  await seedApp(page, testInfo, { state: { tab: 'library' } });
  await page.goto('/?page=doc_oral.md');
  await expect(page.locator('.fd-reader .fd-article__body')).toBeVisible();
  await expect(page.locator('.fd-article__body .crisis-block-hook')).toHaveCount(0);

  const tableSection = page.locator('.fd-article__body .sec-c').filter({
    has: page.locator('.table-scroll-viewport'),
  }).first();
  await expect(tableSection).toBeVisible();
  const tableHeader = tableSection.locator('.sec-h button');
  await expect(tableHeader).toHaveCount(1);
  const viewport = tableSection.locator('.table-scroll-viewport');
  await expect(tableSection).toHaveClass(/open/);
  await expect(viewport.locator('table')).toBeVisible();

  await tableHeader.click();
  await expect(tableSection).not.toHaveClass(/open/);
  await expect(viewport).toBeHidden();
  await expect(tableHeader).toHaveAttribute('aria-expanded', 'false');

  await tableHeader.click();
  await expect(tableSection).toHaveClass(/open/);
  await expect(tableHeader).toHaveAttribute('aria-expanded', 'true');
  await expect(viewport.locator('table')).toBeVisible();
  await expectHealthy(page);
});

// Clinical field guide: exercise the served teaching page, rather than a copied fixture. The
// source assertions below derive their inventory from the fetched Markdown so a missing section,
// reference, or table row cannot silently become the new expected count after a redesign.
const GUIDE_REF = 'therapy_on_the_unit.md';
const GUIDE_URL = `/?page=${GUIDE_REF}`;

/* This suite tests the GUIDE READER, not the ledger, so it pins its fixture page's governance
 * row instead of inheriting whatever the ledger says this week. Two reasons, both learned the
 * hard way when therapy_on_the_unit.md drifted to pending/high:
 *   1. a receipt assertion here is an ASSERTION failure, not snapshot drift, so no baseline
 *      refresh can clear it and every ordinary edit to this page would red CI until the owner
 *      re-attests (the deadlock D1 exists to prevent);
 *   2. a pending/HIGH page focuses its `role="alert"` notice on route change
 *      (focusPendingHighNotice in spa_index.html), which takes focus away from the arrival
 *      passage and the section heading that several tests below assert on.
 * The live rendering of a drifted page is covered where it belongs: governance-warnings.spec.js
 * picks its targets from the built governance.json, and the pending/high FOCUS priority has its
 * own test below that routes this same row the other way, to pending/high, on purpose. */
async function pinGuideGovernance(page, status) {
  await pinGovernance(page, GUIDE_REF, status);
}

async function openClinicalGuide(page, testInfo, query = '') {
  await seedApp(page, testInfo, { state: { tab: 'library' } });
  await pinGuideGovernance(page, {
    status: 'reviewed', riskLevel: 'low', reviewer: 'Joshua Moss, MD', reviewedAt: '2026-08-21',
  });
  await page.goto(`${GUIDE_URL}${query}`);
  await expect(page.locator('.fd-reader--guide .fd-article__body')).toBeVisible();
  // Mobile starts with a native contents disclosure; it remains available without preceding
  // every passage with the expanded navigation inventory.
  await expect(page.locator('nav[aria-label="On this page"]')).toHaveCount(1);
  // A governance notice of SOME kind rendered, and it is not the fetch-failure one. The KIND is
  // not asserted here -- see pinGuideGovernance above.
  await expect(page.locator('.fd-reader .governance-notice').first()).toBeVisible();
  await expect(page.locator('.fd-reader .governance-notice.unavailable')).toHaveCount(0);
}

async function guideSourceInventory(page) {
  const response = await requestGetWithRetry(page.request, `/content/${GUIDE_REF}`);
  expect(response.ok()).toBe(true);
  return page.evaluate(markdown => {
    const template = document.createElement('template');
    template.innerHTML = marked.parse(markdown);
    const root = template.content;
    const normalize = text => text.replace(/\s+/g, ' ').trim();
    const text = element => normalize(element.textContent);
    const crisis = root.querySelector('.crisis-block-hook')?.closest('blockquote');
    const heading = [...root.querySelectorAll('h2')].find(el => text(el) === 'References');
    let referenceList = heading && heading.nextElementSibling;
    while (referenceList && referenceList.tagName !== 'OL' && referenceList.tagName !== 'H2') {
      referenceList = referenceList.nextElementSibling;
    }
    return {
      headings: [...root.querySelectorAll('h2')].map(text),
      blocks: [...root.querySelectorAll('p, li')].map(text).filter(Boolean),
      headers: [...root.querySelectorAll('table th')].map(text),
      rows: [...root.querySelectorAll('table tbody tr')].map(row => (
        [...row.querySelectorAll('td')].map(text)
      )),
      references: referenceList?.tagName === 'OL' ? [...referenceList.children].map(text) : [],
      links: [...root.querySelectorAll('a[href]')].map(link => ({
        text: text(link), href: link.getAttribute('href'),
      })),
      crisis: [...(crisis?.querySelectorAll('li') || [])].map(text),
    };
  }, await response.text());
}

async function guideRenderedInventory(page) {
  return page.locator('.fd-article__body').evaluate(body => {
    const root = body.cloneNode(true);
    // Exclude enhancement-only controls and the alternative table view, never authored nodes.
    // .fd-ref-evidence is the collapsed verified-excerpt box the reader appends inside a cited
    // reference (fd_ref_evidence.js) and .fd-page-changed the one-time changed-page notice
    // (fd_page_changed.js): both are added by the reader, not authored on the page. So is .fd-rq,
    // the "Check yourself" question after a section (fd_reading_question.js).
    root.querySelectorAll('.sec-chev, .sec-toolbar, .pgfb, .fd-guide-table-controls, .fd-guide-table-rows, .table-scroll-hint, .fd-ref-evidence, .fd-page-changed, .fd-rq')
      .forEach(el => el.remove());
    const normalize = text => text.replace(/\s+/g, ' ').trim();
    const text = element => normalize(element.textContent);
    const crisis = root.querySelector('.crisis-block-hook')?.closest('blockquote');
    const heading = [...root.querySelectorAll('h2')].find(el => text(el) === 'References');
    let referenceList = heading?.closest('.sec-c')?.querySelector('.sec-b ol')
      || heading?.nextElementSibling;
    while (referenceList && referenceList.tagName !== 'OL' && referenceList.tagName !== 'H2') {
      referenceList = referenceList.nextElementSibling;
    }
    return {
      headings: [...root.querySelectorAll('h2')].map(text),
      blocks: [...root.querySelectorAll('p, li')].map(text).filter(Boolean),
      headers: [...root.querySelectorAll('table th')].map(text),
      rows: [...root.querySelectorAll('table tbody tr')].map(row => (
        [...row.querySelectorAll('td')].map(text)
      )),
      references: referenceList?.tagName === 'OL' ? [...referenceList.children].map(text) : [],
      links: [...root.querySelectorAll('a[href]')].map(link => ({
        text: text(link), href: link.getAttribute('href'),
      })),
      crisis: [...(crisis?.querySelectorAll('li') || [])].map(text),
    };
  });
}

test.describe('Interactive readings', () => {
  test.beforeEach(async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, info);
  });

  test('Celia’s family call limits disclosure and carries only the sister’s observation into rounds', async ({ page }) => {
    const ref = 'ethics_legal.md';
    const route = '/?page=' + ref + '&guideSection=confidentiality-and-its-limits&guideFind=What+can+you+tell+her+sister%3F&ntl-drawer-state=hidden';
    await page.goto(route);
    const article = page.locator('.fd-reader:visible .fd-article[data-ref="' + ref + '"] .fd-article__body');
    const section = article.locator('.fd-guide-section').filter({ has: page.locator(':scope > #guide-confidentiality-and-its-limits') });
    const card = section.locator('#celia-family-call');
    const field = id => card.locator('#cf-' + id);
    const choice = (stage, value) => card.locator('button[data-' + stage + '="' + value + '"]');
    const debrief = field('debrief');
    const sources = card.locator('a[href]:visible');
    const handoffFeedback = field('handoff-feedback');
    const phoneFeedback = field('phone-feedback');

    await expect(article.locator('#celia-family-call')).toHaveCount(1);
    await expect(card).toBeVisible();
    await expect(field('title')).toHaveText('What can you tell her sister?');
    await expect(card.locator('textarea,input:not([type]),input[type=text],[contenteditable=true]')).toHaveCount(0);
    const art = card.locator('img');
    await expect(art).toBeVisible();
    expect(await art.evaluate(async img => {
      await img.decode();
      return img.naturalWidth > 0 && img.naturalHeight > 0 && !!img.alt.trim();
    })).toBe(true);

    async function noCallResult() {
      for (const id of ['sister-detail', 'ledger', 'handoffs', 'handoff-feedback', 'debrief']) {
        await expect(field(id)).toBeHidden();
      }
      await expect(sources).toHaveCount(0);
    }
    async function initial() {
      await expect(card.locator('button[data-case]')).toHaveCount(2);
      await expect(card.locator('button[data-case][aria-pressed=true]')).toHaveCount(0);
      await expect(field('wish')).toBeHidden();
      await expect(field('phone')).toBeHidden();
      await expect(phoneFeedback).toBeHidden();
      await noCallResult();
    }
    await initial();
    await choice('case', 'glasses').focus();
    await page.keyboard.press('Tab');
    await expect(choice('case', 'private')).toBeFocused();
    for (const [preference, wish, disclosure, supported, spill, shut, authority, certainty] of [
      ['glasses', /glasses/i, /presence.*glasses/i, /permission.*glasses/i, /clinical update/i, /invite/i, /fresh conversation/i, /unknown/i],
      ['private', /don.t tell her/i, /no patient details.*without confirming/i, /privacy.*admission/i, /private message/i, /firsthand observation/i, /permission/i, /could not observe/i],
    ]) {
      await choice('case', preference).press('Enter');
      await expect(choice('case', preference)).toHaveAttribute('aria-pressed', 'true');
      await expect(field('wish-words')).toContainText(wish);
      await expect(phoneFeedback).toBeHidden();
      await expect(card.locator('button[data-phone]')).toHaveCount(3);
      await noCallResult();
      for (const [reply, feedback] of [['spill', spill], ['shut', shut]]) {
        await choice('phone', reply).click();
        await expect(phoneFeedback).toBeVisible();
        await expect(phoneFeedback).toContainText(feedback);
        await noCallResult();
      }
      await choice('phone', 'scope').press('Enter');
      await expect(field('sister-detail')).toContainText(/kitchen drawers.*don.t know when she finally slept/i);
      await expect(field('incoming')).toBeVisible();
      await expect(field('incoming')).toContainText(/3 a\.m\..*drawers.*sister.*hour/i);
      await expect(field('outgoing')).toBeVisible();
      await expect(field('outgoing')).toContainText(disclosure);
      await expect(card.locator('button[data-handoff]')).toHaveCount(3);
      await expect(choice('handoff', 'supported')).toContainText(/sister.*three to four/i);
      await expect(choice('handoff', 'supported')).toContainText(supported);
      await expect(debrief).toBeHidden();
      await expect(sources).toHaveCount(0);
      for (const [handoff, feedback] of [['authority', authority], ['certainty', certainty]]) {
        await choice('handoff', handoff).click();
        await expect(handoffFeedback).toBeVisible();
        await expect(handoffFeedback).toContainText(feedback);
        await expect(debrief).toBeHidden();
        await expect(sources).toHaveCount(0);
      }
      await choice('handoff', 'supported').press('Enter');
      await expect(handoffFeedback).toBeVisible();
      await expect(debrief).toBeVisible();
      await debrief.locator('summary').press('Enter');
      await expect(field('lesson')).toContainText(preference === 'glasses' ? /glasses/i : /private admission/i);
      await expect(debrief.locator('a[href*="hhs.gov/hipaa/"]')).toBeVisible();
      await expect(debrief.locator('a[href*="legislature.maine.gov/statutes/34-b/title34-Bsec1207.html" i]')).toBeVisible();

      if (preference === 'glasses') {
        // A learner can reconsider either decision after opening the sources.
        await choice('handoff', 'authority').click();
        await expect(debrief).toBeHidden();
        await expect(sources).toHaveCount(0);
        await choice('handoff', 'supported').click();
        await debrief.locator('summary').press('Enter');
        await choice('phone', 'shut').click();
        await noCallResult();
        await choice('phone', 'scope').click();
        await expect(handoffFeedback).toBeHidden();
        await choice('handoff', 'supported').click();
        await debrief.locator('summary').press('Enter');
        // Switch Celia's preference with the previous interpretation still open.
      }
    }
    await card.locator('[data-reset]').click();
    await initial();
    await expectHealthy(page);
  });

  test('Nell and Joni rehearse six responses and reveal the team update only after Joni confirms the ride', async ({ page }) => {
    await pinGovernance(page, 'family_playbook.md', { status: 'reviewed', riskLevel: 'low' });
    await page.goto('/?page=family_playbook.md');
    const article = page.locator('.fd-article__body');
    const section = article.locator('section').filter({
      has: page.locator(':scope > h2', { hasText: 'Before the meeting (≈15 min prep)' }),
    });
    const card = section.locator('#nell-family-meeting');
    const id = name => card.locator('#nell-' + name);
    const art = id('scene-art');
    const action = id('feedback-action');
    const teamUpdate = '“In private, Nell asked me to discuss timing and transportation for Thursday’s follow-up with Joni. Nell wants to tell Joni personally what brought them to the hospital. In the meeting, Joni confirmed she can drive Nell to the ten o’clock visit. They still need to agree on a pickup time.”';
    const updateText = article.getByText(/In private, Nell asked me to discuss timing|They still need to agree on a pickup time/);

    async function expectPrintAndOpenKeepUpdateEmpty() {
      // getByText also finds hidden elements. An already-populated, collapsed quote would leak the answer.
      await expect(updateText).toHaveCount(0);
      await page.emulateMedia({ media: 'print' });
      await page.evaluate(async () => {
        window.dispatchEvent(new Event('beforeprint'));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await expect(updateText).toHaveCount(0);
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await page.emulateMedia({ media: 'screen' });
      // Simulate an external disclosure opener without activating the learner's Reveal button.
      const handoff = id('handoff');
      if (await handoff.count()) {
        const wasHidden = await handoff.evaluate(el => {
          const hidden = el.hidden;
          el.hidden = false;
          el.setAttribute('open', '');
          return hidden;
        });
        await handoff.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await expect(updateText).toHaveCount(0);
        await handoff.evaluate((el, hidden) => {
          el.hidden = hidden;
          el.removeAttribute('open');
        }, wasHidden);
      }
    }

    async function expectArt(alt) {
      await expect(art).toHaveAttribute('alt', alt);
      await art.scrollIntoViewIfNeeded();
      return art.evaluate(async img => { await img.decode(); return img.currentSrc; });
    }

    async function expectWidths() {
      for (const viewport of [{ width: 320, height: 750 }, DESKTOP, PHONE]) {
        await page.setViewportSize(viewport);
        expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      }
    }

    async function respond(choice, phrase, speaker, quote, coaching) {
      await expect(id(choice)).toContainText(phrase);
      const words = await id(choice).innerText();
      await id(choice).press('Enter');
      await expect(id('feedback')).toBeFocused();
      await expect(id('said-line')).toHaveText(words);
      await expect(id('reply-speaker')).toHaveText(speaker + ' replies');
      await expect(id('reply-line')).toHaveText('“' + quote + '”');
      await expect(id('coach')).toContainText(coaching);
      await expect(updateText).toHaveCount(0);
    }

    async function retry() {
      await expect(action).toHaveText('Rehearse another response');
      await page.keyboard.press('Tab');
      await expect(action).toBeFocused();
      await page.keyboard.press('Space');
      await expect(id('question')).toBeFocused();
    }

    await expect(card.getByRole('heading', { name: 'What can we talk about together?' })).toBeVisible();
    await expect(id('scene-quote')).toContainText('I want to tell her myself what brought me here.');
    const privateAlt = 'Nell and the resident sit together in the meeting room before Joni arrives.';
    const privateArt = await expectArt(privateAlt);
    expect(privateArt).toBeTruthy();
    await expectWidths();
    await expectPrintAndOpenKeepUpdateEmpty();
    await respond('private-broad', 'I’ll fill Joni in', 'Nell', 'Wait. Fill her in on what? I want to be the one to tell her why I’m here.', '“Fill Joni in” leaves Nell guessing');
    await retry();
    await respond('private-narrow', 'I’ll just listen today', 'Nell', 'Could you ask her about the ride, though? That’s the part I want help with.', 'Try saying exactly what you can take on.');
    await retry();
    await respond('private-scope', 'I can ask Joni about the time and the ride.', 'Nell', 'Yes. Please ask her about Thursday. I’ll decide when to tell her the rest.', 'what they want to say themselves.');
    await expect(action).toHaveText('Join Joni in the meeting');
    await action.press('Enter');
    const meetingArt = await expectArt('Joni joins Nell and the resident for the family meeting.');
    expect(meetingArt).toBeTruthy();
    expect(meetingArt).not.toBe(privateArt);
    await expect(id('scene-quote')).toContainText('But can someone tell me what happened?');
    await expectWidths();
    await respond('meeting-signal', 'there’s more they want to explain to you later', 'Nell', 'I didn’t say I’d explain it later. I wanted to decide that part myself.', '“I spoke for you. I’m sorry. You get to decide whether to have that conversation.”');
    await retry();
    await respond('meeting-pressure', 'Nell, would you tell Joni what brought you in?', 'Nell', 'I wasn’t ready to do that right now.', '“Nell, I put you on the spot. I’m sorry. You get to decide when you want to talk.”');
    await retry();
    await respond('meeting-scope', 'Nell asked me to help with a ride for Thursday at ten.', 'Joni', 'Ten? Yes, I’m off that morning. I can drive you, Nell. We can figure out when to leave.', 'what Nell requested and what Joni agreed to.');
    await expect(action).toHaveText('Reveal the team update');
    await expectPrintAndOpenKeepUpdateEmpty();
    await action.press('Enter');
    await expect(id('handoff-title')).toBeFocused();
    await expect(id('handoff').getByText(teamUpdate, { exact: true })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(id('replay')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(updateText).toHaveCount(0);
    await expect(id('private-broad')).toBeVisible();
    await expect(id('feedback')).toBeHidden();
    expect(await expectArt(privateAlt)).toBe(privateArt);
    await expectHealthy(page);
  });

  test('Nico’s collateral rounds handoff uses only the nights and source the learner heard', async ({ page }) => {
    await page.goto('/?page=collateral_workflow.md&guideSection=5-bring-it-back-to-the-team');
    const section = page.locator('.fd-guide-section').filter({ has: page.locator(':scope > #guide-5-bring-it-back-to-the-team') });
    const card = section.locator('#night-witness');
    await expect(section.locator(':scope > h2')).toHaveText('5. Bring It Back To The Team');
    await expect(card.getByRole('heading', { name: 'Which nights can we account for?' })).toBeVisible();
    await expect(page.locator('#jo-night').locator('xpath=preceding-sibling::h3[1]')).toHaveText('Baseline And Timeline');
    await expect(section.locator('#jo-note')).toHaveCount(1);

    const nights = [
      { day: 'mon', speaker: 'Luz · Monday night', quote: 'if the van would fit', time: 'About 3 a.m.', source: 'Awake · Luz saw', fact: 'saw Nico measuring the garage around 3 a.m. Tuesday' },
      { day: 'tue', speaker: 'Luz · Tuesday night', quote: 'My phone says 1:12.', time: '1:12 a.m.', source: 'Text from Nico', fact: 'got a 1:12 a.m. text Wednesday saying he felt wiped' },
      { day: 'wed', speaker: 'Luz · Wednesday night', quote: 'Dad told me he saw Nico asleep', time: 'Time unknown', source: 'Sleep · relayed', fact: 'heard from their dad that Nico slept on the couch' },
    ];
    const sources = {
      father: {
        speaker: 'Dad · return call', quote: 'five this morning',
        handoff: 'Dad saw him asleep at 5 a.m. Thursday and says the spending is new, so I’d ask Nico how rested he felt and when his energy changed.',
        feedback: { need: 'He can’t tell you how much sleep Nico needed.', unclear: 'Dad’s 5 a.m. observation establishes some sleep.' },
      },
      patient: {
        speaker: 'Nico · on the unit', quote: 'missed my stop',
        handoff: 'Nico describes lying awake worrying and dozing on the bus, so I’d document difficulty sleeping and ask when his mood, energy and spending changed.',
        feedback: { need: 'Nico wanted sleep and was tired enough to miss his stop.', tired: 'That fits Nico’s account.', unclear: 'You can already say how Nico felt yesterday' },
      },
    };
    const factList = new Intl.ListFormat('en-US', { style: 'long', type: 'conjunction' });
    const wednesday = card.locator('[data-night="wed"]');
    const mark = wednesday.locator('[data-mark]');
    const rounds = card.locator('#nw-rounds');
    const sample = card.locator('#nw-sample');
    const feedback = card.locator('#nw-feedback');
    const reset = card.locator('[data-reset]');
    async function expectUnasked() {
      await expect(card.locator('.nw-value')).toHaveText(['Unasked', 'Unasked', 'Unasked']);
      await expect(card.locator('.nw-kind')).toHaveText(['', '', '']);
      await expect(card.locator('[data-mark]:visible, [data-heard="true"], [aria-pressed="true"]')).toHaveCount(0);
      await expect(card.locator('#nw-res')).toBeHidden();
      await expect(card.locator('#nw-consult-answer')).toBeEmpty();
      await expect(feedback).toBeEmpty();
      await expect(rounds).toBeHidden();
      await expect(sample).toBeEmpty();
      await expect(reset).toBeDisabled();
    }
    async function expectSource(source, heardWed) {
      const dad = source === 'father';
      await expect(card.locator('#nw-who')).toHaveText(sources[source].speaker);
      await expect(card.locator('#nw-consult-answer')).toContainText(sources[source].quote);
      await expect(wednesday.locator('.nw-value')).toHaveText(dad ? '5 a.m.' : heardWed ? 'Time unknown' : 'Unasked');
      await expect(wednesday.locator('.nw-kind')).toHaveText(dad ? 'Asleep · Dad saw' : heardWed ? 'Sleep · relayed' : '');
      await expect(mark).toBeVisible({ visible: dad });
      if (dad) {
        await expect(mark.locator('circle')).toHaveCount(1);
        // On this 10 p.m.–6 a.m. arc, 5 a.m. is seven eighths of the way across.
        const point = await mark.evaluate(el => {
          const { e, f } = el.transform.baseVal.getItem(0).matrix;
          return [e, f];
        });
        expect(point[0]).toBeCloseTo(123.58, 1);
        expect(point[1]).toBeCloseTo(45.80, 1);
      }
      await expect(card.locator('#nw-assess')).toBeVisible();
      await expect(feedback).toBeHidden();
      await expect(rounds).toBeHidden();
      await expect(sample).toBeEmpty();
    }

    await expectUnasked();
    for (let mask = 1; mask < 8; mask++) {
      const opened = nights.filter((_, index) => mask & (1 << index));
      const heardTue = opened.some(night => night.day === 'tue');
      const heardWed = opened.some(night => night.day === 'wed');
      await test.step(opened.map(night => night.day).join(' + '), async () => {
        for (const night of opened) {
          await card.locator(`[data-ask="${night.day}"]`).click();
          await expect(card.locator('#nw-label')).toHaveText(night.speaker);
          await expect(card.locator('#nw-answer')).toContainText(night.quote);
        }
        await expect(card.locator('.nw-value')).toHaveText(nights.map(night => opened.includes(night) ? night.time : 'Unasked'));
        await expect(card.locator('.nw-kind')).toHaveText(nights.map(night => opened.includes(night) ? night.source : ''));
        await expect(mark).toBeHidden();
        await expect(card.locator('#nw-assess')).toBeHidden();
        await expect(rounds).toBeHidden();
        for (const [source, account] of Object.entries(sources)) {
          await card.locator(`[data-next="${source}"]`).click();
          await expectSource(source, heardWed);
          const handoff = 'Luz ' + factList.format(opened.map(night => night.fact)) + '. Total sleep is unclear. ' + account.handoff;
          for (const reading of ['need', 'tired', 'unclear']) {
            await card.locator(`[data-read="${reading}"]`).click();
            const expected = source === 'father' && reading === 'tired'
              ? heardTue ? 'His text tells you he felt wiped that night.' : 'Dad didn’t describe how Nico felt the next day.'
              : account.feedback[reading];
            await expect(feedback).toBeVisible();
            await expect(feedback).toContainText(expected);
            await expect(rounds).toHaveJSProperty('open', false);
            await expect(sample).toBeHidden();
            await expect(sample).toBeEmpty();
            await rounds.locator('summary').click();
            await expect(sample).toBeVisible();
            await expect(sample).toHaveText(handoff);
          }
        }
        // Switching back clears the patient interpretation and the already-open rounds disclosure.
        await card.locator('[data-next="father"]').click();
        await expectSource('father', heardWed);
        await reset.click();
        await expectUnasked();
      });
    }
    await expectHealthy(page);
  });

  test('Elena’s interpreted visit connects both openings and the repair to the selected clinical follow-up', async ({ page }) => {
    await page.goto('/?page=cultural_psychiatry.md&guideSection=working-with-interpreters');
    const section = page.locator('.fd-guide-section').filter({has: page.locator(':scope > #guide-working-with-interpreters')});
    const card = section.locator('#elena-visit');
    await expect(card.getByRole('heading', {name:'Who gets the next turn?'})).toBeVisible();
    const pointers = section.locator(':scope > #guide-working-with-interpreters + ul');
    await expect(pointers.getByRole('listitem')).toHaveCount(4);
    await expect(pointers).toContainText('Offer natural eye contact');
    await expect(pointers).toContainText('one question at a time');
    await expect(pointers).toContainText('let the interpreter finish');
    await expect(pointers).toContainText('What are you expecting to happen tonight?');
    await expect(section.locator(':scope > ul + #elena-visit')).toBeVisible();
    await expect(page.locator('#cultural-chart').locator('..')).toContainText('Religion, spirituality & community');
    const art = card.getByRole('img');
    await art.scrollIntoViewIfNeeded();
    expect(await art.evaluate(async img => { await img.decode(); return img.naturalWidth; })).toBeGreaterThan(0);
    const exchange = card.locator('#ei-exchange'), followup = card.locator('#ei-followup');
    const reply = card.locator('#ei-reply'), note = card.locator('#ei-note');
    const btn = name => card.getByRole('button', {name,exact:true});
    const final = ['Elena · via interpreter','“I kept hearing this click. Then I’d be wide awake again.”','direct'];
    const branches = [
      [
        ['You · to Sofía','“Can you ask her how last night went?”','relay'],
        ['Elena · via interpreter','“Were you asking me?”','relay'],
        ['You · to Elena','“Yes, Elena. I was asking you. How did last night go for you?”','direct'],
        final
      ], [
        ['You · to Elena','“How did last night go for you?”','direct'],
        ['Sofía · interpreting into Spanish','“¿Cómo le fue anoche?”','direct'],
        final
      ]
    ];
    const answers = [
      ['“What did you notice when you heard it?”','“A strip of light came across the floor. I wondered if someone was checking on me. I didn’t know how nights worked here.”','Elena recalls light crossing the floor and wonders if someone was checking on her. I’d ask the night team about its routine and explain it to her with the interpreter.'],
      ['“Were you already awake when you heard it?”','“At least once, yes. I was lying there waiting for it. The other times? I’m not sure which came first.”','Elena remembers already being awake before at least one click. She’s unsure of the order on the other occasions.']
    ];
    await expect(exchange).toBeHidden();
    for (const turns of branches) {
      await btn(turns[0][1]).click();
      await expect(reply).toBeHidden();
      await expect(note).toBeEmpty();
      for (const [index, [speaker, words, frame]] of turns.entries()) {
        await expect(card.locator('#ei-speaker')).toHaveText(speaker);
        await expect(card.locator('#ei-line')).toHaveText(words);
        await expect(card.locator('#ei-line')).toHaveAttribute('lang', words.includes('¿') ? 'es' : 'en');
        await expect(art).toHaveCSS('object-position', frame === 'relay' ? '50% 0%' : '50% 100%');
        if (index < turns.length - 1) {
          await expect(followup).toBeHidden();
          await btn(words === '“Were you asking me?”' ? 'Try a repair' : 'Hear the next turn').click();
        }
      }
      await expect(followup).toBeVisible();
      for (const [question, answer, sample] of answers) {
        await btn(question).click();
        await expect(card.locator('#ei-answer')).toHaveText(answer);
        await expect(note).toBeHidden();
        await card.locator('#ei-rounds summary').click();
        await expect(note).toHaveText(sample);
      }
    }
    await btn('Start over').click();
    await expect(exchange).toBeHidden();
    await expect(followup).toBeHidden();
    await expect(card.locator('[aria-pressed="true"]')).toHaveCount(0);
    await expect(btn(branches[0][0][1])).toBeFocused();
  });

  async function openActivity(page, ref, id, heading) {
    await page.goto('/?page=' + ref);
    const activity = page.locator('.fd-article__body #' + id);
    const section = activity.locator('xpath=ancestor::section[contains(@class,"sec-c") or contains(@class,"fd-guide-section")][1]');
    await expect(section.locator(':scope > :is(h2, .fd-guide-lead, .sec-h)')).toContainText(heading);
    await expect(activity).toBeVisible();
    return activity;
  }

  for (const order of [['meaning', 'body'], ['body', 'meaning']]) {
    test('therapy chain starts with ' + order[0] + ' and matches each offer to the patient’s preference', async ({ page }) => {
      const card = await openActivity(page, GUIDE_REF, 'therapy-chain', 'Matching the intervention to the presentation');
      await expect(card.getByRole('heading', { name: 'Where could we have helped sooner?' })).toBeVisible();
      const section = card.locator('xpath=ancestor::section[contains(@class,"sec-c") or contains(@class,"fd-guide-section")][1]');
      await expect(section.locator('table')).toContainText('Distress-tolerance skill + behavior chain review');
      expect(await card.evaluate(node => {
        const table = node.closest('.fd-guide-section, .sec-c').querySelector('table');
        return Boolean(table.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
      })).toBe(true);
      await expect(section.locator('xpath=following-sibling::section[1]').locator(':scope > :is(h2, .fd-guide-lead, .sec-h)'))
        .toContainText('BPD without a DBT unit');

      const id = name => card.locator('#tc-' + name);
      const button = (attribute, value) => card.locator('button[data-' + attribute + '="' + value + '"]');
      const linkText = key => button('slot', key).locator('[data-link-text]');
      const links = {
        meaning: {
          blank: 'What did the call mean to them?',
          correction: '“I don’t know why she didn’t pick up. Mad isn’t quite it.”',
          answer: '“I thought my sister was done with me. I know it was just voicemail, but that’s where my mind went.”',
          feedback: 'The patient told you what they feared. Their sister’s reason for missing the call is still unknown.',
          saved: '“I thought my sister was done with me.”',
        },
        body: {
          blank: 'What happened just before they left?',
          correction: '“Nobody in group did anything. I just got quiet.”',
          answer: '“I got really quiet. My face got hot. I wanted to get out before anyone saw me cry.”',
          feedback: 'They described wanting privacy. Whether they want someone to follow is something you can ask.',
          saved: '“My face got hot. I wanted to get out before anyone saw me cry.”',
        },
      };
      await expect(id('offer')).toBeHidden();
      for (const [index, key] of order.entries()) {
        const link = links[key];
        await expect(linkText(key)).toHaveText(link.blank);
        await button('slot', key).click();
        await button('question', 'guess').click();
        await expect(id('answer')).toBeVisible();
        await expect(id('answer')).toHaveText(link.correction);
        await expect(button('fill', 'grounded')).toBeHidden();
        await expect(linkText(key)).toHaveText(link.blank);
        await button('question', 'invite').click();
        await expect(id('answer')).toHaveText(link.answer);
        await button('fill', 'inferred').click();
        await expect(id('fill-feedback')).toBeVisible();
        await expect(id('fill-feedback')).toHaveText(link.feedback);
        await expect(linkText(key)).toHaveText(link.blank);
        await expect(id('count')).toHaveText(index + ' of 2 links filled');
        await expect(id('offer')).toBeHidden();
        await button('fill', 'grounded').click();
        await expect(linkText(key)).toHaveText(link.saved);
        if (index === 0) await expect(id('offer')).toBeHidden();
      }
      await expect(linkText(order[0])).toHaveText(links[order[0]].saved);
      await expect(id('count')).toHaveText('2 of 2 links filled');
      await expect(id('offer')).toBeVisible();

      const moments = [
        { key: 'phone', line: '“If it goes to voicemail again, would you like me to stay with you while you decide what to do?”',
          reply: '“Right then? Give me a minute to myself. You can check back after.”',
          plan: 'Give them a minute alone after the call, then check back.' },
        { key: 'quiet', line: '“If I notice you going quiet in group, would it help if I asked you to step into the hall with me?”',
          reply: '“When I get quiet like that, ask if I want to step into the hall with you. Just ask me quietly.”',
          plan: 'If they go quiet, discreetly offer to step into the hall together.' },
        { key: 'hall', line: '“If you head into the hall, would it be okay if I came out and sat with you?”',
          reply: '“Yeah. Sit with me for a minute? I might not be ready to go back in.”',
          plan: 'Offer to sit with them in the hall and let them choose when to return.' },
      ];
      for (const moment of moments) {
        await button('moment', moment.key).click();
        await expect(id('offer-line')).toHaveText(moment.line);
        await expect(id('offer-reply')).toBeHidden();
        await expect(id('debrief')).toBeHidden();
        await expect(id('plan-summary')).toBeEmpty();
        await id('make-offer').click();
        await expect(id('their-preference')).toBeVisible();
        await expect(id('their-preference')).toHaveText(moment.reply);
        await expect(id('plan-summary')).toBeVisible();
        await expect(id('plan-summary')).toHaveText(moment.plan);
        if (moment.key === 'quiet') {
          await id('try-moment').click();
          await expect(id('offer-reply')).toBeHidden();
          await expect(id('debrief')).toBeHidden();
          await expect(id('plan-summary')).toBeEmpty();
        }
      }
      await expect(id('debrief').locator('dt')).toHaveText([
        'What the nurse observed', 'What the patient described', 'What the patient wants next time',
      ]);
      await expect(id('account-summary')).toContainText('They thought their sister was done with them.');
      await id('reset').click();
      await expect(id('count')).toHaveText('0 of 2 links filled');
      for (const key of order) await expect(linkText(key)).toHaveText(links[key].blank);
      await expect(id('offer')).toBeHidden();
      await expect(id('reply')).toBeHidden();
      await expect(id('debrief')).toBeHidden();
      await expect(id('plan-summary')).toBeEmpty();
    });
  }

  test('med-pass chart quotes follow the accounts opened under Subjective and keep the later callback separate', async ({ page }) => {
    await pinGovernance(page, 'doc_oral.md', { status: 'reviewed', riskLevel: 'low' });
    await serveQuoteMedPassAudio(page);
    await page.goto('/?page=doc_oral.md&guideSection=student-progress-note-template');
    const section = page.locator('.fd-article__body section').filter({
      has: page.locator(':scope > #guide-student-progress-note-template'),
    });
    const card = section.locator('#quote-med-pass');
    await expect(card.locator('xpath=preceding-sibling::h3[1]')).toHaveText('Subjective');
    const id = name => card.locator(`#qp-${name}`);
    const choice = (kind, value) => card.locator(`[data-${kind}="${value}"]`);
    const clip = key => choice('clip', key);
    const opening = clip('opening');
    const voice = id('voice');
    const editor = id('editor');
    const entry = id('revision');
    const openingQuote = 'Let me call my daughter first.';
    const decisionQuote = /I haven[’']t decided about the pill\./;
    const nurseReport = 'At 20:10, the RN reported that the 20:00 dose had been offered and not yet given.';
    await expect(card.locator('textarea, #qp-compare')).toHaveCount(0);

    async function checkNote(experience, decision) {
      const supported = choice('note', 'source');
      await expect(editor.locator('[data-note]')).toHaveCount(3);
      const patientAccount = await supported.innerText();
      if (experience) {
        expect(patientAccount).toContain('was unsure why');
      } else {
        expect(patientAccount).toContain('described feeling sleepy last night');
        expect(patientAccount).not.toContain('was unsure why');
      }
      const pending = 'Their decision about tonight’s dose is unclear.';
      if (decision) {
        expect(patientAccount).toMatch(decisionQuote);
        expect(patientAccount).not.toContain(pending);
      } else {
        expect(patientAccount).toContain(openingQuote);
        expect(patientAccount).toContain(pending);
        expect(patientAccount).not.toMatch(decisionQuote);
      }
      await choice('note', 'cause').click();
      await expect(id('note-feedback')).toBeVisible();
      await expect(id('note-feedback')).toContainText(/cause/i);
      await expect(id('review')).toBeHidden();
      await choice('note', 'intent').click();
      await expect(id('note-feedback')).toBeVisible();
      await expect(id('note-feedback')).toContainText(decision ? /had not decided/ : /call their daughter first/);
      await expect(id('review')).toBeHidden();
      await supported.click();
      await expect(id('review')).toBeVisible();
      await expect(entry).toHaveText(nurseReport + ' ' + patientAccount);
      await expect(id('callback-body')).toBeHidden();

      await id('trace').locator('summary').click();
      const trace = id('trace-words');
      const source = clip(decision ? 'decision' : 'opening');
      const transcript = await source.locator('blockquote').textContent();
      const plain = text => text.replace(/[“”]/g, '').replaceAll('’', "'").replace(/\s+/g, ' ').trim();
      expect(plain(await trace.innerText())).toBe(plain(transcript));
      await expect(trace.locator('mark')).toHaveText(decision ? decisionQuote : openingQuote);
      const audio = id('trace-audio');
      await expect(audio).toBeVisible();
      await expect(audio).toHaveJSProperty('controls', true);
      expect(new URL(await audio.evaluate(a => a.currentSrc || a.src)).pathname).toBe('/audio/quote-med-pass/' + (decision ? 'decision' : 'opening') + '.mp3');
      await audio.evaluate(a => a.play());
      await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeGreaterThan(0);
      await id('trace').locator('summary').click();
      await expect(audio).toHaveJSProperty('paused', true);
    }

    async function checkAddendum() {
      const initialEntry = await entry.innerText();
      await id('call').click();
      await expect(id('callback-body')).toBeVisible();
      for (const [key, feedback] of [['backdate', /decided at 20:10/], ['witness', /nurse was the witness/]]) {
        await choice('add', key).click();
        await expect(id('add-feedback')).toContainText(feedback);
        await expect(id('addendum')).toBeHidden();
        await expect(entry).toHaveText(initialEntry);
      }
      await choice('add', 'report').click();
      await expect(id('addendum')).toBeVisible();
      await expect(id('addendum')).toHaveText(/20:40.*RN reports observing.*20:36/);
      await expect(entry).toHaveText(initialEntry);
    }

    for (const [first, second] of [['experience', 'decision'], ['decision', 'experience']]) {
      await choice('flag', 'quote').click();
      await expect(id('follow')).toBeHidden();
      await expect(opening.locator('blockquote')).toBeHidden();
      await expect(editor).toBeHidden();
      await opening.locator('.read').click();
      if (first === 'experience') {
        // Check sentence-level highlighting through the actual recording, including the silent gap.
        await opening.locator('.play').click();
        const spoken = opening.locator('blockquote .spoken');
        await expect(opening.locator('.play')).toHaveText('Pause reply');
        await expect(spoken).toHaveText(['Last night I could hardly keep my eyes open.']);
        await page.waitForFunction(audio => audio.currentTime >= 3.9 && audio.currentTime < 4.72 &&
          !document.querySelector('#quote-med-pass blockquote .spoken'), await voice.elementHandle(), { timeout: 10_000 });
        await expect(spoken).toHaveText([openingQuote]);
        await opening.locator('.play').click();
        await expect(spoken).toHaveCount(0);
      } else {
        await id('nurse').locator('summary').click();
      }
      await choice('ask', first).click();
      await expect(editor).toBeHidden();
      if (first === 'experience') {
        await voice.evaluate(audio => { audio.play = () => Promise.reject(new Error('Playback unavailable')); });
        await clip(first).locator('.play').click();
        await expect(clip(first).getByRole('status')).toContainText(/read the transcript/i);
        await expect(editor).toBeHidden();
        await voice.evaluate(audio => { delete audio.play; });
      }
      await clip(first).locator('.read').click();
      if (first === 'experience') {
        await expect(editor).toBeHidden();
        await id('nurse').locator('summary').click();
      }
      await checkNote(first === 'experience', first === 'decision');
      await checkAddendum();

      // Selecting the other question does not supply its answer. Only reading or finishing it does.
      await choice('ask', second).click();
      await expect(id('review')).toBeVisible();
      await expect(id('addendum')).toBeVisible();
      if (second === 'decision') {
        const play = clip(second).locator('.play');
        await play.click();
        await expect(play).toHaveText('Pause reply');
        await expect(id('review')).toBeVisible();
        await expect(play).toHaveText('Replay reply', { timeout: 15_000 });
      } else {
        await clip(second).locator('.read').click();
      }
      await expect(id('review')).toBeHidden();
      await expect(id('addendum')).toBeHidden();
      await checkNote(true, true);
      await id('edit-again').click();
      await expect(id('review')).toBeHidden();
      await choice('note', 'source').click();
      await checkAddendum();
      await id('reset').click();
      for (const stage of ['evidence', 'editor', 'review', 'callback-body', 'addendum']) await expect(id(stage)).toBeHidden();
      await expect(card.locator('[aria-pressed="true"], .spoken')).toHaveCount(0);
      await expect(id('nurse')).toHaveJSProperty('open', false);
    }
    await expectHealthy(page);
  });

  test('Sam’s night sign-out changes the receiving resident’s reply with each handoff detail', async ({ page }) => {
    await page.goto('/?page=doc_oral.md&guideSection=handoff-template');
    const section = page.locator('.fd-article__body section').filter({
      has: page.locator(':scope > #guide-handoff-template'),
    });
    const template = section.locator('blockquote').filter({ hasText: 'If [trigger], do [plan]' });
    const activity = section.locator('#night-signout');
    await expect(template.locator('xpath=following-sibling::*[1][@id="night-signout"]')).toBeVisible();
    await expect(activity.getByRole('heading', { name: 'Can the night team act on this?' })).toBeVisible();
    const send = activity.getByRole('button', { name: 'Hand over to the night resident' });
    const reset = activity.getByRole('button', { name: 'Start over' });
    const question = activity.locator('#ns-question');
    const card = activity.locator('#ns-card dd');
    const details = {
      wish: ['What did Sam ask for?', 'Privacy during the call and a check-in afterward.'],
      time: ['When is the call?', 'Sam’s sister plans to call around seven tonight.'],
      owner: ['Who agreed to check in?', 'Maya, Sam’s evening nurse, agreed to take the check-in.'],
    };
    const pick = key => activity.getByRole('button', { name: details[key][0], exact: true });
    const expectCard = keys => expect(card).toHaveText(keys.map(key => details[key][1]));
    const readback = 'So, their sister’s calling around seven. Sam wants to take it alone, and Maya will check in afterward. Have I got that right?';
    const cases = [
      [[], 'What did Sam ask us to do around the call?'],
      [['wish'], 'I’ll give Sam some privacy. About what time is their sister calling?'],
      [['time'], 'I’ve got the time. Does Sam want me there for the call, or would they rather I stop by afterward?'],
      [['owner'], 'Maya has the check-in. What did Sam say would help them around the call?'],
      [['wish', 'time'], 'Around seven, and Sam would like privacy. Who’s agreed to check in with them afterward?', 'SAM-07.mp3'],
      [['wish', 'owner'], 'Maya’s checking in afterward. When is Sam expecting their sister to call?'],
      [['time', 'owner'], 'I’ve got the time, and Maya has the check-in. Does Sam want company during the call, or would they rather talk afterward?'],
      [['wish', 'time', 'owner'], readback, 'SAM-08.mp3'],
    ];
    const audio = activity.locator('#ns-recording audio');
    for (const [selected, reply, clip] of cases) {
      for (const key of selected) await pick(key).click();
      await expectCard(selected);
      await expect(audio).toHaveCount(0);
      await send.click();
      await expect(question).toBeVisible();
      await expect(question).toContainText(reply);
      if (clip) {
        await expect(audio).toHaveAttribute('src', 'audio/sam-evening-signout/' + clip);
        await expect(audio).toBeVisible();
        await expect(audio).toHaveJSProperty('paused', true);
      } else {
        await expect(audio).toHaveCount(0);
      }
      await expectCard(selected);
      await reset.click();
      await expect(audio).toHaveCount(0);
      await expectCard([]);
      await expect(activity.locator('[aria-pressed=true]')).toHaveCount(0);
      await expect(question).toBeEmpty();
    }

    await send.press('Enter');
    await activity.getByRole('button', { name: 'Ask what Sam wants' }).click();
    await expectCard(['wish']);
    await expect(question).toContainText('About what time is their sister calling?');
    await activity.getByRole('button', { name: 'Check the time of the call' }).click();
    await expectCard(['wish', 'time']);
    await expect(question).toContainText('Who’s agreed to check in with them afterward?');
    await activity.getByRole('button', { name: 'Find out who agreed to check in' }).click();
    await expectCard(['wish', 'time', 'owner']);
    await expect(question).toContainText(readback);
    await expect(activity.locator('#ns-clarify')).toBeHidden();
    await activity.getByRole('button', { name: 'Edit handoff' }).click();
    await expect(question).toBeEmpty();
    await expectCard(['wish', 'time', 'owner']);
    await pick('time').click();
    await expectCard(['wish', 'owner']);
    await expect(activity.locator('#ns-source-time')).toBeHidden();
    await send.click();
    await expect(question).toContainText('When is Sam expecting their sister to call?');
    await expect(question).not.toContainText('around seven');
  });

  test('Supportive call reveals only the current patient preference before choosing a position', async ({ page }) => {
    await page.goto('/?page=exp_tx.md&guideSection=supportive-psychotherapy-basics');
    const section = page.locator('.fd-article__body section').filter({
      has: page.locator(':scope > #guide-supportive-psychotherapy-basics'),
    });
    const card = section.locator('#supportive-call');
    const choice = (step, value) => card.locator(`[data-sc-${step}="${value}"]`);
    const player = card.locator('[data-sc-reply-player]');
    const audio = player.locator('audio');
    const transcript = card.locator('#sc-preference');
    const reports = card.locator('[data-sc-report]:visible');
    const visits = {
      a: { words: 'Would you sit here while I call my son?', place: 'chair', report: 'company' },
      b: { words: 'Could you give me five minutes and come back?', place: 'hall', report: 'privacy' },
    };

    async function expectWaitingForOffer() {
      await expect(audio).toHaveCount(0);
      await expect(player).toBeHidden();
      await expect(choice('place', 'chair')).toBeDisabled();
      await expect(choice('place', 'hall')).toBeDisabled();
      await expect(reports).toHaveCount(0);
    }

    async function offer(visit) {
      await choice('ask', 'offer').press('Enter');
      await expect(transcript).toBeVisible();
      await expect(transcript).toContainText(visits[visit].words);
      await expect(audio).toBeVisible();
      await expect(audio).toHaveAttribute('src', new RegExp(`(?:^|/)visit-${visit}\\.mp3$`));
      await expect(audio).toHaveJSProperty('controls', true);
      await expect(audio).toHaveJSProperty('paused', true);
      await expect(choice('place', visits[visit].place)).toBeEnabled();
      await expect(reports).toHaveCount(0);
    }

    await expect(card).toBeVisible();
    await expectWaitingForOffer();
    for (const ask of ['call', 'wait']) {
      await choice('ask', ask).click();
      await expectWaitingForOffer();
    }
    await offer('a');
    await choice('version', 'b').click();
    await expectWaitingForOffer();
    await offer('b');
    await choice('place', 'chair').click();
    await expect(audio).toHaveCount(0);
    await expect(reports).toHaveCount(0);

    for (const [visit, { place, report }] of Object.entries(visits)) {
      await choice('version', visit).click();
      await expectWaitingForOffer();
      await offer(visit);
      await choice('place', place).press('Enter');
      await expect(audio).toHaveCount(0);
      await expect(choice('report', report)).toBeVisible();
      await choice('report', report).press('Enter');
    }
  });

  test('What happened in the pause opens three conversations after both accounts and gives feedback on each note', async ({ page }) => {
    const activity = await openActivity(page, 'family_modalities.md', 'family-pause', 'The stance that makes any modality work');
    await expect(activity.locator('xpath=preceding-sibling::*[1]')).toContainText('Multipartiality over neutrality');
    await expect(activity.locator('xpath=following-sibling::*[1]')).toContainText('Pair with');
    await expect(activity.getByRole('heading', { name: 'What happened in the pause?', exact: true })).toBeVisible();
    const button = name => activity.getByRole('button', { name, exact: true });
    const devon = button('Ask what Devon noticed');
    const lee = button('Ask what Kiran needed');
    const art = activity.locator('.fp-art');
    const transcript = activity.locator('#fp-transcript');
    const devonAccount = activity.getByText('“I thought Kiran hadn’t heard me. That’s why I asked again.”', { exact: true });
    const leeAccount = activity.getByText('“I was trying to find the words. Then I heard ‘You sure?’ and I lost my place.”', { exact: true });
    const response = activity.locator('#fp-response');
    const noteChoices = activity.locator('#fp-notes').getByRole('button');
    const feedback = activity.locator('#fp-feedback');
    const paths = [
      {
        line: '“Devon asked again, and Kiran went quiet. Have I got the order right?”',
        reply: [
          'Kiran “Other way around. I was quiet first. That was me thinking.”',
          'Devon “Oh. I took the quiet to mean you hadn’t heard me.”',
        ],
        notes: [
          ['Kiran described going quiet after the second question. Devon agreed to wait longer at the next visit.', 'Listen again to Kiran’s correction. The pause came first, and neither person made a plan for the next visit.'],
          ['Kiran said the pause came before the second question. Devon said they read the pause as a missed question.', 'Yes. The note keeps Kiran’s correction and attributes Devon’s interpretation to Devon.'],
          ['The couple identified a recurring pattern at home and agreed to work on it together.', 'Kiran agreed to discuss this exchange. The conversation gives us no account of what usually happens at home.']
        ]
      },
      {
        line: '“Kiran, want to try asking for a moment? Devon, you can answer the way you would here.”',
        reply: [
          'Kiran “Okay. Give me a second. I do want to tell you.”',
          'Devon “Take your time. I can sit here.”',
          'Kiran “Yeah. That helps right now.”',
        ],
        notes: [
          ['In one rehearsal Kiran asked for a moment. Devon offered to wait, and Kiran said that helped here.', 'Yes. Both people spoke for themselves. “In one rehearsal” keeps the claim within what happened on the unit.'],
          ['Kiran and Devon agreed to use a timed pause after discharge.', 'They tried an exchange in the room. Neither person agreed to a timer or a plan for home.'],
          ['Devon’s repeated questions caused Kiran to withdraw during visits.', 'That gives one person’s behavior a causal role across visits. This rehearsal only shows what happened here.']
        ]
      },
      {
        line: '“Could we settle on a ten-minute break whenever this happens?”',
        reply: [
          'Kiran “Ten minutes? I don’t want Devon to leave. I just need a second to answer.”',
          'Devon “I can stay. Kiran, do you want me to wait here with you?”',
          'Kiran “Here, yeah. Let’s leave home for another day.”',
        ],
        notes: [
          ['The partners agreed to take ten-minute breaks at home when a check-in stalls.', 'Kiran declined that plan and kept the discussion in the room.'],
          ['Kiran declined further help from Devon during the admission.', 'Kiran asked Devon to stay. Declining the timer was a preference about this check-in.'],
          ['Kiran declined a timed break and asked for a moment with Devon present. They left plans for home open.', 'Yes. This records Kiran’s preference, Devon’s offer and the boundary Kiran set for this meeting.']
        ]
      }
    ];
    async function expectLocked() {
      for (const path of paths) await expect(button(path.line)).toBeHidden();
      await expect(response).toBeHidden();
      await expect(noteChoices).toHaveCount(0);
      await expect(feedback).toBeHidden();
    }

    await expectLocked();
    await art.scrollIntoViewIfNeeded();
    await expect.poll(() => art.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    for (const [name, position, caption, description] of [
      ['First question', '50% 0%', '“You doing okay?”', 'Kiran looks back.'],
      ['The pause', '50% 50%', 'Kiran looks down. A few seconds pass.', 'Kiran looks down at their hands'],
      ['Second question', '50% 100%', '“I heard you.”', 'Kiran lifts their gaze'],
    ]) {
      await button(name).click();
      await expect(button(name)).toHaveAttribute('aria-pressed', 'true');
      await expect(art).toHaveCSS('object-position', position);
      await expect(art).toHaveAttribute('alt', new RegExp(description));
      await expect(transcript.getByText(caption, { exact: false })).toBeVisible();
      await expectLocked();
    }
    await devon.click();
    await expect(button('The pause')).toHaveAttribute('aria-pressed', 'true');
    await expect(devonAccount).toBeVisible();
    await expect(leeAccount).toBeHidden();
    await expectLocked();
    await lee.press('Enter');
    await expect(leeAccount).toBeVisible();
    for (const path of paths) await expect(button(path.line)).toBeVisible();

    for (const path of paths) {
      const choice = button(path.line);
      await choice.click();
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      await expect(response).toBeVisible();
      await expect(response.locator('p:visible').filter({ hasText: '“' })).toHaveText(path.reply);
      await expect(noteChoices).toHaveText(path.notes.map(([label]) => label));
      await expect(feedback).toBeHidden();
      await expect(feedback).toBeEmpty();
      for (const [label, explanation] of path.notes) {
        const note = button(label);
        await note.click();
        await expect(note).toHaveAttribute('aria-pressed', 'true');
        await expect(feedback).toBeVisible();
        await expect(feedback).toHaveText(explanation);
      }
    }

    await button('Start over').click();
    await expect(devon).toBeFocused();
    await expect(devon).toHaveAttribute('aria-expanded', 'false');
    await expect(lee).toHaveAttribute('aria-expanded', 'false');
    await expect(devonAccount).toBeHidden();
    await expect(leeAccount).toBeHidden();
    await expect(activity.locator('[data-fp-line][aria-pressed="true"], #fp-notes [aria-pressed="true"]')).toHaveCount(0);
    await expect(button('First question')).toHaveAttribute('aria-pressed', 'true');
    await expectLocked();
    await lee.click();
    await expect(leeAccount).toBeVisible();
    await expectLocked();
  });

  test('Quieter on the unit compares the same functional goal across both shifts', async ({ page }) => {
    await page.goto('/?page=exp_tx.md&guideSection=how-to-present-a-treatment-rationale');
    const card = page.locator('.fd-article__body #quieter-on-unit');
    const section = card.locator('xpath=ancestor::section[contains(@class,"sec-c") or contains(@class,"fd-guide-section")][1]');
    await expect(section.locator(':scope > :is(h2,.sec-h)')).toContainText('How To Present A Treatment Rationale');
    const lens = name => card.getByRole('radio', {name, exact:true});
    const open = card.getByRole('button', {name:'Open next-shift update'});
    const worked = card.locator('[data-qt-worked]');
    const trace = card.locator('.qt-trace');
    const line = index => card.locator('[data-qt-statements] input').nth(index);

    await expect(open).toBeDisabled();
    await lens('Following the call').check();
    await expect(trace).toContainText('1 of 3');
    await expect(trace).not.toContainText('3 of 3');
    await lens('Daytime alertness').check();
    await open.press('Enter');
    await expect(card.locator('[data-qt-question]')).toBeFocused();
    await expect(card.locator('[data-qt-gap]')).toBeVisible();
    await expect(line(0)).toBeHidden();
    await lens('Following the call').check();
    await expect(trace).toContainText('3 of 3');
    await line(0).check();
    await expect(worked).toBeHidden();
    await line(1).check();
    await expect(worked).toContainText('felt as awake as yesterday');
    await expect(worked).not.toContainText('less time in the lounge');
    await lens('Time in the lounge').check();
    await expect(worked).toContainText('Nursing observed less time in the lounge');

    await card.getByRole('button', {name:'Try the other history'}).press('Enter');
    await expect(open).toBeDisabled();
    await expect(worked).toBeHidden();
    await lens('Following the call').check();
    await open.press('Enter');
    await expect(trace.locator('[data-qt-next-value]')).toHaveText('1 of 3');
    await line(0).check();
    await expect(card.locator('[data-qt-feedback]')).toContainText('timing alone cannot establish');
    await line(2).check();
    await expect(worked).toContainText('clinician assessing the new dozing now');
    await expect(worked).toContainText('too sleepy to keep talking');
    await expect(worked).not.toContainText('report nodding off');
    await lens('Daytime alertness').check();
    await expect(worked).toContainText('report nodding off');
    await expect(worked).not.toContainText('less time in the lounge');
    await card.getByRole('button', {name:'Start over'}).press('Enter');
    await expect(card.locator('input:checked')).toHaveCount(0);
    await lens('Following the call').check();
    await open.press('Enter');
    await line(1).check();
    await expect(worked).toContainText('still need the patient’s own account');
  });

  test('Resident MAR overlap uses the dated plan for the handoff before the next pass', async ({ page }, info) => {
    const ref = 'adv_psychopharm.md';
    if (!isResidentProject(info.project.name)) {
      const response = await page.request.get('/content/' + ref);
      expect(await response.text()).not.toContain('data-mar-case');
      return;
    }
    await page.goto('/?page=' + ref + '&guideSection=what-the-resident-does');
    const card = page.locator('.fd-guide-section').filter({has: page.locator('#guide-what-the-resident-does')}).locator('#mar-overlap');
    await expect(card.getByRole('heading', {name: 'Why are both antipsychotics still on the MAR?'})).toBeVisible();
    const handoff = card.locator('[data-mar-handoff]');
    const feedback = card.locator('[data-mar-feedback]');
    const debrief = card.locator('[data-mar-debrief]');
    const source = name => card.locator('[data-source="' + name + '"]');
    const versions = [
      {chart:'a', tonight:'Overlap', comments:{defer:'includes Thursday evening', fit:'who owns the next decision', assume:'temporary overlap and a review'}},
      {chart:'b', tonight:'Risperidone only', comments:{assume:'cannot establish Thursday’s intent', defer:'Tonight’s pass comes first', fit:'resolve it before the dose'}},
    ];
    for (const {chart, tonight, comments} of versions) {
      await card.locator('[data-chart="' + chart + '"]').click();
      await expect(card.locator('[data-mar-progress]')).toHaveText('0 of 3 reviewed');
      await expect(handoff).toBeHidden();
      await source('given').click();
      await source('given').click();
      await expect(card.locator('[data-mar-progress]')).toHaveText('1 of 3 reviewed');
      await source('orders').click();
      await expect(handoff).toBeHidden();
      await source('plan').press('Enter');
      await expect(source('plan').locator('[data-mar-cell]').nth(1)).toHaveText(tonight);
      await expect(handoff).toBeVisible();
      await expect(feedback).toBeHidden();
      for (const [choice, explanation] of Object.entries(comments)) {
        await card.locator('[data-choice="' + choice + '"]').click();
        await expect(feedback).toContainText(explanation);
        if (choice === 'fit') {
          await debrief.locator('summary').click();
          await expect(debrief.getByRole('link', {name:/NICE CG178/})).toBeVisible();
        } else {
          await expect(debrief).toBeHidden();
        }
      }
    }
    await card.getByRole('button', {name:'Start this chart again'}).click();
    await expect(handoff).toBeHidden();
    await expect(card.locator('[data-mar-cell]')).toHaveCount(0);
  });

  test('Which line would you coach requires Jules’s self-assessment for each heard line', async ({ page }, info) => {
    const ref = 'supervision_teaching.md';
    if (!isResidentProject(info.project.name)) {
      const response = await page.request.get('/content/' + ref);
      expect(await response.text()).not.toContain('id="coach-line"');
      return;
    }
    await page.goto('/?page=' + ref + '&guideSection=feedback-that-lands');
    const card = page.locator('#guide-feedback-that-lands + #coach-line');
    await expect(card.getByRole('heading', { name: 'Which line would you coach?' })).toBeVisible();
    const reveal = card.getByRole('button', { name: 'Compare a feedback exchange' });
    const model = card.locator('[data-coach-model]');
    const self = card.locator('[data-coach-self]');
    const echo = card.locator('[data-coach-echo]');
    const ask = card.locator('[data-coach-open="ask"]');
    const tell = card.getByRole('button', { name: 'Can I give you the wording I would use?' });
    const back = card.getByRole('button', { name: 'Choose a different line' });
    const scenes = [
      ['At the bedside', [
        ['quieter start', 'hoping to learn', 'noise might matter', 'offered a possible meaning', 'What did I miss?', 'invitation to correct it'],
        ['team group went fine', 'team to take away', 'my summary lost', 'what made staying possible', 'part you want them to hear', 'next interview'],
      ]],
      ['At rounds', [
        ['Group is going well', 'basing the opening', 'One group yesterday', 'a general conclusion', 'checked how today went', 'next presentation'],
        ['Val told me they stayed', 'include the words', 'where the information came from', 'what was still open', 'who reported the change', 'remaining question'],
      ]],
    ];
    await expect(reveal).toBeHidden();
    for (const [setting, branches] of scenes) {
      await card.getByRole('button', { name: setting, exact: true }).click();
      await expect(echo).toBeEmpty();
      await expect(card.getByText('Select one of Jules’s lines in the transcript.')).toBeVisible();
      await expect(card.locator('[data-coach-line]:visible')).toHaveCount(2);
      for (const [quote, question, selfCheck, example, retry, result] of branches) {
        const line = card.getByRole('button', { name: new RegExp(quote) });
        await line.press('Enter');
        await expect(card.getByRole('heading', { name: 'Feedback for Jules' })).toBeFocused();
        await expect(echo).toHaveText('“' + await line.locator('.cl-quote').innerText() + '”');
        await expect(ask).toContainText(question);
        await expect(model).toBeEmpty();
        await expect(self).toBeEmpty();
        await expect(card.locator('#cl-outcome')).toBeEmpty();
        await expect(reveal).toBeHidden();
        await tell.click();
        await expect(card.locator('#cl-hint')).toContainText('First find out');
        await expect(reveal).toBeHidden();
        await ask.click();
        await expect(self).toContainText(selfCheck);
        await expect(model).toBeEmpty();
        await reveal.press('Enter');
        await expect(card.locator('#cl-worked-title')).toBeFocused();
        await expect(model).toContainText(example);
        await expect(card.locator('[data-coach-retry]')).toContainText(retry);
        await card.locator('[data-coach-observe="other"]').click();
        await expect(card.locator('#cl-outcome')).toContainText('particular move');
        await card.locator('[data-coach-observe="match"]').click();
        await expect(card.locator('#cl-outcome')).toContainText(result);
        await back.press('Enter');
        await expect(line).toBeFocused();
      }
    }
    await tell.click();
    await expect(reveal).toBeHidden();
    await expect(model).toBeEmpty();
    await expect(card.locator('#cl-outcome')).toBeEmpty();
    await card.getByRole('button', { name: 'At the bedside' }).click();
    await expect(card.locator('#cl-attempt')).toBeHidden();
    await expect(card.locator('[data-coach-line][aria-pressed=true]')).toHaveCount(0);
  });

  test('home-dose history requires both records and a handoff supported by the current patient reply', async ({ page }) => {
    const sectionId = 'guide-start-here-five-questions-before-choosing-a-drug';
    await page.goto('/?page=psychopharm_primer.md&guideSection=start-here-five-questions-before-choosing-a-drug');
    const opening = page.locator('.fd-article__body :is(.sec-c,.fd-guide-section)').filter({
      has: page.locator(':scope > #' + sectionId),
    });
    const items = opening.locator('ol').first().locator(':scope > li');
    await expect(items).toHaveCount(5);
    const questions = ['What are we treating?', 'What has already happened?',
      'What could change the choice?', 'What will we measure?', 'What happens after discharge?'];
    for (const [index, question] of questions.entries()) {
      await expect(items.nth(index).locator('strong').first()).toHaveText(question);
    }
    const card = items.nth(1).locator('section#home-dose-history');
    await expect(card).toBeVisible();
    const field = name => card.locator('#mh-' + name);
    const claim = name => card.locator('[data-claim="' + name + '"]');
    const mark = (day, value) => card.locator('input[name="mh-' + day + '"][value="' + value + '"]').check();

    for (const [first, second] of [['rx', 'fill'], ['fill', 'rx']]) {
      await expect(field('interim')).toBeHidden();
      await field(first).click();
      await expect(field(first === 'rx' ? 'fill-line' : 'order-line')).toHaveText('Record unopened');
      await expect(field('interim')).toBeHidden();
      await field(second).click();
      await expect(field('interim')).toBeVisible();
      if (first === 'rx') await field('reset').click();
    }
    for (const unsupported of ['daily', 'never']) {
      await claim(unsupported).click();
      await expect(field('claim-feedback')).toBeVisible();
      await expect(field('ask')).toBeHidden();
      await expect(field('handoff')).toBeEmpty();
    }
    await claim('open').click();
    await expect(field('revise')).toBeHidden();
    await field('hear').press('Enter');

    const replies = [
      { quote: /haven’t started/, friday: 'none', dose: 'Patient reports no doses from the Friday fill.' },
      { quote: /Friday’s the only time/, friday: 'taken', dose: 'Patient reports one dose from this fill, Friday night, and none since.' },
    ];
    for (const reply of replies) {
      await expect(field('quote')).toContainText(reply.quote);
      await expect(card.locator('input:checked')).toHaveCount(0);
      await expect(field('final')).toBeHidden();
      await expect(field('handoff')).toBeEmpty();
      await expect(field('dose-line')).toHaveText('History pending');
      await mark('fri', reply.friday);
      await field('check').click();
      await expect(field('revision-feedback')).toContainText('each night');
      await expect(field('final')).toBeHidden();
      await mark('sat', 'taken');
      await field('check').click();
      await expect(field('revision-feedback')).toBeVisible();
      await expect(field('handoff')).toBeEmpty();
      await mark('sat', 'none');
      await field('check').click();
      await expect(field('final')).toBeVisible();
      await expect(field('dose-line')).toHaveText(reply.dose);
      await expect(field('handoff')).toHaveText('“The outpatient prescription lists quetiapine nightly, and the pharmacy confirms Friday pickup. ' + reply.dose + '”');
      await field('other').click();
    }
    await expect(field('handoff')).toBeEmpty();
    await expect(card.locator('input:checked')).toHaveCount(0);
  });

  test('Morgan builds a clozapine differential before revealing the studies and handoff', async ({ page }) => {
    const activity = await openActivity(page, 'psychopharm_primer.md', 'morgan-exposure', 'Antipsychotics');
    const select = (id, value) => activity.locator('#mg-' + id).selectOption(value);
    const act = selector => activity.locator(selector).press('Enter');
    await expect(activity.locator('[data-sources]')).toHaveCount(0);
    await act('[data-stage="unit"]');
    await act('[data-ask="meds"]');
    await select('leading', 'sedative');
    await select('alternate', 'sedative');
    await select('next-check', 'sedative');
    await act('[data-commit]');
    await expect(activity.locator('[data-debrief]')).toBeHidden();
    await select('alternate', 'illness');
    await act('[data-commit]');
    await expect(activity.locator('[data-result="leading"]')).toContainText('after the first sleepiness');
    await act('[data-sample] summary');
    await expect(activity.locator('[data-sample]')).not.toContainText('sore throat');
    await expect(activity.locator('[data-blood-source]')).toHaveCount(0);
    await act('[data-ask="illness"]');
    await expect(activity.locator('[data-debrief]')).toBeHidden();
    await act('[data-commit]');
    await act('[data-sample] summary');
    await expect(activity.locator('[data-result="safety"]')).toContainText('absolute neutrophil count');
    await act('[data-sources] summary');
    for (const pmid of ['11763003', '21599724', '26032842']) {
      await expect(activity.locator('[data-sources] a[href$="/' + pmid + '/"]')).toBeVisible();
    }
  });

  test('Fern’s handoff follows actual antidepressant exposure in both histories', async ({ page }, testInfo) => {
    test.skip(!isResidentProject(testInfo.project.name), 'Advanced Psychopharmacology is a resident reading');
    await page.goto('/?page=adv_psychopharm.md&guideFind=Did+both+antidepressants+get+a+fair+trial');
    const card = page.locator('.fd-reader:visible #fern-trial');
    await expect(card.locator('xpath=preceding-sibling::*[1]')).toContainText('Treatment-resistant depression');
    for (const [med, end] of [['e', 'eight'], ['s', 'partial']]) {
      await card.locator('[data-med="' + med + '"]').click();
      await card.locator('#ft-ask').click();
      await expect(card.locator('#ft-rebuild')).toBeHidden();
      await card.locator('#ft-read').click();
      await card.locator('[data-end="' + end + '"]').click();
      await expect(card.locator('#ft-coach')).toHaveAttribute('data-fit', 'true');
    }
    await card.locator('[data-line="both"]').click();
    await expect(card.locator('#ft-line-feedback')).toContainText('before the planned dose increase');
    await card.locator('[data-line="one"]').click();
    await expect(card.locator('#ft-debrief')).toBeVisible();
    await card.locator('[data-end="unknown"]').click();
    await expect(card.locator('#ft-handoff')).toBeHidden();
    await card.locator('[data-end="partial"]').click();
    await expect(card.locator('#ft-line-feedback')).toBeHidden();
  });

  test('Overnight discharge handoffs follow each callback independently of the day program', async ({ page }, testInfo) => {
    test.skip(!isResidentProject(testInfo.project.name), 'Systems-Based Practice is a resident reading');
    await page.goto('/?page=systems_medlegal.md&guideFind=Where+will+they+sleep');
    const card = page.locator('.fd-reader:visible #overnight-discharge-map');
    await expect(card.locator('xpath=preceding-sibling::*[1]')).toContainText('Disposition and systems-based practice');
    for (const [patient, choice, quote] of [['b', '2', 'haven’t assigned him a bed'], ['a', '0', 'tonight works']]) {
      await card.locator('[data-plan="' + patient + '"]').click();
      await expect(card.locator('[data-node="callback"]')).toBeDisabled();
      await card.locator('[data-node="patient"]').click();
      await card.locator('[data-node="callback"]').click();
      await expect(card.locator('#dm-callback-quote')).toContainText(quote);
      await card.locator('[data-choice="' + choice + '"]').click();
      await expect(card.locator('#dm-feedback')).toHaveAttribute('data-fit', 'true');
    }
    await expect(card.locator('#dm-compare')).toBeVisible();
    await card.locator('[data-choice="1"]').click();
    await expect(card.locator('#dm-compare')).toBeHidden();
    await card.locator('#dm-reset').click();
    await expect(card.locator('#dm-progress')).toHaveText('0 of 2 handoffs matched');
  });

  test('Ms. Lang’s culture stays paired with each interview and both handoffs unlock the comparison', async ({ page }) => {
    await page.goto('/?page=medical_workup.md&guideSection=baseline-workup-of-the-new-admission&guideFind=The+urine+culture+is+positive');
    const card = page.locator('.fd-reader:visible [data-lang-culture]');
    await expect(card.locator('xpath=preceding-sibling::*[1]')).toContainText('urinalysis, with culture');
    const image = card.locator('#lang-case-photo');
    await expect(image).toBeVisible();
    expect(await image.evaluate(async img => {
      await img.decode();
      const box = img.getBoundingClientRect();
      return Math.abs(box.height - box.width * img.naturalHeight / img.naturalWidth);
    })).toBeLessThan(1);
    const compare = card.locator('#lang-compare');
    const feedback = card.locator('#lang-feedback');
    for (const [key, reply, order, expected] of [
      ['a', 'twice last night', [0, 2, 1], ['cause of her inattention open', 'twice at home', 'insufficient reason']],
      ['b', 'had to rush', [0, 1, 2], ['new burning and urgency', 'other contributors', 'remaining uncertainty']],
    ]) {
      await card.locator('[data-visit="' + key + '"]').click();
      await card.locator('[data-ask="change"]').click();
      await expect(card.locator('#lang-words')).toContainText(reply);
      await expect(card.locator('#lang-handoffs')).toBeHidden();
      await card.locator('[data-ask="pain"]').click();
      for (const [index, choice] of order.entries()) {
        await expect(compare).toBeHidden();
        await card.locator('[data-choice="' + choice + '"]').click();
        await expect(feedback).toContainText(expected[index]);
      }
    }
    await compare.locator('summary').click();
    await expect(compare.getByRole('link')).toBeVisible();
    await card.locator('[data-visit="a"]').click();
    await expect(card.locator('[data-choice="1"]')).toHaveAttribute('aria-pressed', 'true');
    await card.locator('[data-choice="2"]').click();
    await expect(compare).toBeHidden();
    await card.locator('[data-reset]').click();
    await expect(card.locator('#lang-progress')).toHaveText('0 of 2 handoffs matched');
  });

  test('The consult callback follows the opened interviews and keeps the assessment decision-specific', async ({ page }) => {
    await page.goto('/?page=exp_consult.md&guideSection=consult-psychiatry-the-student-frame&guideFind=What+decision+is+the+team+waiting+on');
    const card = page.locator('.fd-reader:visible #consult-callback');
    await expect(card.locator('xpath=preceding-sibling::*[1]')).toContainText('Please evaluate.');
    await expect(card.locator('xpath=following-sibling::*[1]')).toHaveAttribute('id', 'grief-consult');
    const focused = card.locator('[data-call="focused"]');
    const reply = card.locator('#cc-reply');
    const receipt = card.locator('#cc-receipt');
    await card.locator('[data-source="patient"]').click();
    await expect(focused).toContainText('name on the bag');
    await expect(focused).not.toContainText('attention');
    await focused.click();
    await expect(receipt).toBeHidden();
    await reply.getByRole('button', {name:'Ask the intern what decision is pending'}).click();
    await expect(card.locator('[data-source="intern"]')).toBeFocused();
    await expect(reply).toBeHidden();
    await focused.click();
    await reply.getByRole('button', {name:'Check with the bedside nurse'}).click();
    await focused.click();
    await expect(receipt).toContainText('change in attention');
    await card.locator('[data-call="premature"]').click();
    await expect(reply).toContainText('name on the bag');
    await expect(receipt).toBeHidden();
    await card.locator('#cc-reset').click();
    await expect(card.locator('#cc-count')).toHaveText('0 of 3 heard');
  });

  test('Leah’s account determines the handoff in the Family Therapy toolbox', async ({ page }) => {
    await page.goto('/?page=family_modalities.md&guideSection=the-toolbox-match-the-tool-to-the-family&guideFind=Who+gets+put+in+the+middle');
    const card = page.locator('.fd-reader:visible #leah-family');
    await expect(card.locator('xpath=preceding-sibling::*[1]')).toContainText('Family-Focused Therapy');
    const field = id => card.locator('#lf-' + id);
    for (const [version, choice, quote, outcome] of [
      ['a', 'direct', 'One night’s fine', 'Mom said yes to one night'],
      ['b', 'supported', 'I don’t know yet where I want to sleep', 'first night is still open'],
    ]) {
      await card.locator('[data-version="' + version + '"]').press('Enter');
      await expect(field('invite')).toBeDisabled();
      await expect(field('brother-clarification')).toBeHidden();
      await expect(field('preference')).toBeHidden();
      for (const person of ['brother', 'patient', 'mother']) {
        await card.locator('[data-person="' + person + '"]').press('Enter');
      }
      await field('ask-brother').press('Enter');
      await expect(field('brother-clarification')).toContainText('pullout was my idea');
      await expect(field('handoffs')).toBeHidden();
      await expect(field('team-update')).toBeHidden();
      await field('invite').press('Enter');
      await expect(field('preference')).toContainText(quote);
      await card.locator('[data-handoff="' + choice + '"]').press('Enter');
      await expect(field('team-update')).toContainText(outcome);
      await card.locator('[data-handoff="assumed"]').press('Enter');
      await expect(field('feedback')).toBeVisible();
      await expect(field('team-update')).toBeHidden();
    }
    await field('reset').press('Enter');
    await expect(field('heard-count')).toHaveText('0 of 3 heard');
    await expect(field('handoffs')).toBeHidden();
  });

  test('The grief pager handoff reflects only the patient’s answers in that conversation', async ({ page }) => {
    await page.goto('/?page=exp_consult.md&guideSection=consult-psychiatry-the-student-frame&guideFind=He+just+lost+his+wife');
    const card = page.locator('.fd-reader:visible #grief-consult');
    await expect(card.locator('xpath=preceding-sibling::*[1]')).toHaveAttribute('id', 'consult-callback');
    await expect(card.locator('xpath=following-sibling::*[1]')).toContainText('Better consult question');
    const update = card.locator('#gc-update');
    const recording = card.locator('#gc-recording audio');
    await expect(recording).toHaveCount(0);
    const field = key => card.locator('#gc-' + key);
    const choose = (group, value) => card.locator('[data-' + group + '="' + value + '"]').press('Enter');
    for (const version of ['a', 'b']) {
      await choose('version', version);
      for (const opening of ['presence', 'practical', 'history']) {
        await choose('opening', opening);
        await expect(update).toBeHidden();
        if (opening !== 'presence') {
          await expect(field('meaning')).toBeHidden();
          await expect(recording).toHaveCount(0);
          await field('repair').press('Enter');
        }
        await expect(recording).toHaveAttribute('src', 'audio/grief-consult/GC-01.mp3');
        await field('meaning').press('Enter');
        await expect(recording).toHaveAttribute('src', 'audio/grief-consult/' + (version === 'a' ? 'GC-02.mp3' : 'GC-03.mp3'));
        const handoff = version === 'a' ? 'call' : 'urgent';
        await choose('line', handoff);
        await expect(update).toBeHidden();
        if (version === 'a') {
          await choose('ask', 'support');
          await choose('line', handoff);
          await expect(update).toContainText('asked me to sit with him while he calls');
          await expect(update).not.toContainText('denied');
        }
        await choose('ask', 'safety');
        await expect(recording).toHaveCount(0);
        await expect(update).toBeHidden();
        await choose('line', handoff);
        await expect(update).toContainText(version === 'a' ? 'denied current suicidal thoughts' : 'thinking about suicide now and feels unsafe alone');
        await choose('line', 'diagnosis');
        await expect(update).toBeHidden();
      }
    }
    await field('reset').press('Enter');
    await expect(recording).toHaveCount(0);
    await expect(card.locator('[data-view="words"]')).toBeDisabled();
    await expect(field('handoffs')).toBeHidden();
    await expect(page.locator('.fd-reader:visible #cc-count')).toHaveText('0 of 3 heard');
  });

  test('CATIE rounds question keeps the two interviews and handoffs independent', async ({ page }) => {
    await page.goto('/?page=rounds_questions.md&guideSection=psychotic-disorders-questions-1-15&guideFind=Why+did+they+stop+taking+it%3F');
    const card = page.locator('.fd-reader:visible #catie-stop');
    await expect(card.locator('xpath=preceding-sibling::*[1]')).toHaveText('5. What did the CATIE trial show?');
    await expect(card.locator('xpath=following-sibling::*[1]')).toContainText('Answer:');
    const interview = key => card.locator('[data-patient="' + key + '"]');
    const choice = key => card.locator('[data-choice="' + key + '"]');
    const feedback = card.locator('#catie-feedback');
    const compare = card.locator('#catie-compare');
    const patients = [
      {key:'a', quote:'we missed the bus', options:[
        ['symptoms','explains the ED visit'], ['uncertain','different reason for stopping'], ['burden','get up in the morning'],
      ]},
      {key:'b', quote:'one every night', options:[
        ['burden','what kept them awake'], ['uncertain','home dose is unclear'], ['symptoms','dose actually taken'],
      ]},
    ];
    await expect(card.locator('#catie-interview')).toBeHidden();
    for (const patient of patients) {
      await interview(patient.key).press('Enter');
      await expect(card.locator('#catie-quote')).toContainText(patient.quote);
      await expect(feedback).toBeHidden();
      for (const [value, explanation] of patient.options) {
        await expect(compare).toBeHidden();
        await choice(value).click();
        await expect(feedback).toContainText(explanation);
      }
    }
    await compare.locator('summary').click();
    await expect(compare.getByRole('link')).toHaveAttribute('href', 'https://pubmed.ncbi.nlm.nih.gov/16172203/');
    await interview('a').click();
    await expect(choice('burden')).toHaveAttribute('aria-pressed', 'true');
    await choice('uncertain').click();
    await expect(compare).toBeHidden();
    await interview('b').click();
    await expect(choice('symptoms')).toHaveAttribute('aria-pressed', 'true');
    await card.getByRole('button', {name:'Start again'}).click();
    await expect(card.locator('#catie-interview')).toBeHidden();
    await expect(card.locator('#catie-progress')).toHaveText('0 of 2 handoffs matched');
  });

  test('fever comparison gates patient-specific interpretations and primary studies', async ({ page }) => {
    const activity = await openActivity(page, 'toxidromes.md', 'febrile-exam-pair', 'The four, side by side');
    const act = selector => activity.locator(selector).press('Enter');
    const article = activity.locator('xpath=ancestor::section[contains(@class,"fd-guide-section") or contains(@class,"sec-c")][1]');
    expect(await article.evaluate(el => !!(el.querySelector('#febrile-exam-pair').compareDocumentPosition(el.querySelector('table')) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
    const plate = activity.locator('.examphoto img');
    expect(await plate.evaluate(async img => { await img.decode(); return img.naturalWidth; })).toBeGreaterThan(500);
    const discuss = async (lead, rival, prediction) => {
      await activity.locator('#fp-lead').selectOption(lead);
      await activity.locator('#fp-rival').selectOption(rival);
      await activity.locator('input[value="' + prediction + '"]').check();
      await act('#fp-commit');
    };
    await act('.spot.taye-ankle');
    await act('[data-pin="taye"]');
    await expect(activity.locator('#fp-commit')).toBeDisabled();
    await expect(activity.locator('#fp-evidence')).toBeHidden();
    await act('[data-med="taye"]');
    await discuss('serotonin', 'infection', 'temperature');
    await expect(activity.locator('#fp-leading-line')).toContainText('linezolid');
    await expect(activity.locator('#fp-prediction-line')).toContainText('limited diagnostic weight');
    await act('#fp-report summary');
    await expect(activity.locator('#fp-sample')).not.toContainText('draining wound');
    await act('[data-ward="taye"]');
    await expect(activity.locator('#fp-result')).toBeHidden();
    await discuss('serotonin', 'infection', 'cultures');
    await act('#fp-report summary');
    await expect(activity.locator('#fp-sample')).toContainText('cultures are pending');
    await act('.spot.ana-arm');
    await act('[data-pin="ana"]');
    await expect(activity.locator('#fp-lead')).toHaveValue('');
    await act('[data-ward="ana"]');
    await act('[data-med="ana"]');
    await discuss('catatonia', 'nms', 'rigidity');
    await act('#fp-report summary');
    await expect(activity.locator('#fp-sample')).toContainText('superimposed NMS');
    await expect(activity.locator('#fp-sample')).not.toContainText(/linezolid|wound/i);
    await act('#fp-evidence summary');
    for (const pmid of ['12925718', '28027111', '1674666']) {
      await expect(activity.locator('#fp-evidence a[href$="/' + pmid + '/"]')).toBeVisible();
    }
    await act('#fp-reset');
    await expect(activity.locator('#fp-result')).toBeHidden();
  });

  async function toggleWithKeyboard(details) {
    await details.locator(':scope > summary').press('Enter');
  }

  test('Auden builds a source-limited timeline and resident handoff for both histories', async ({ page }) => {
    const card = await openActivity(page, 't_sexual.md', 'robin-timeline-case', 'Sexual dysfunctions');
    const part = id => card.locator('#robin-' + id);
    const ask = key => part('ask-' + key).press('Enter');
    const choose = async (form, value) => {
      await part(form).locator('input[value="' + value + '"]').check();
      await part(form).getByRole('button').press('Enter');
    };
    const histories = [
      {
        reading: 'before',
        baseline: /already low/i, timing: /no further change/i,
        reportedBaseline: /low before treatment/i, reportedTiming: /no further change in interest/i,
        decision: /preceded sertraline/i, uncertainty: /sustaining the low interest/i,
        moodTimeline: /interest in music/i, moodReport: /less music/i,
        priorityTimeline: /closeness/i, priorityReport: /feeling close to their partner/i,
      },
      {
        reading: 'after',
        baseline: /could still reach orgasm/i, timing: /arousal preserved/i,
        reportedBaseline: /just before treatment/i, reportedTiming: /about a week later/i,
        decision: /difficulty reaching orgasm followed sertraline/i, uncertainty: /could also contribute/i,
        moodTimeline: /answering friends/i, moodReport: /return to social contact/i,
        priorityTimeline: /preserve gains/i, priorityReport: /preserve recent gains/i,
      },
    ];

    for (const h of histories) {
      await expect(part('begin')).toBeVisible();
      await expect(part('count')).toHaveText('0 of 4 asked');
      await expect(part('assessment')).toBeHidden();
      await expect(part('results')).toBeHidden();
      await expect(part('handoff')).toBeHidden();
      await expect(part('track')).not.toContainText(/sertraline|interest in music|orgasm|closeness|preserve gains/i);
      await part('begin').press('Enter');
      await ask('baseline');
      await expect(part('track')).toContainText(h.baseline);
      await expect(part('assessment')).toBeHidden();
      await ask('timing');
      await expect(part('track')).toContainText(h.timing);
      await expect(part('count')).toHaveText('2 of 4 asked');
      await expect(part('track')).not.toContainText(h.moodTimeline);
      await expect(part('track')).not.toContainText(h.priorityTimeline);
      await choose('assessment', 'unknown');
      await expect(part('results')).toBeHidden();
      await expect(part('reading-feedback')).toContainText(/baseline and timing/i);
      await choose('assessment', h.reading === 'before' ? 'after' : 'before');
      await expect(part('results')).toBeHidden();
      await choose('assessment', h.reading);
      const resident = part('resident');
      await expect(resident.locator('summary')).toContainText(/resident handoff/i);
      await expect(part('plan')).toBeHidden();
      await toggleWithKeyboard(resident);
      await choose('plan', 'goals');
      const handoff = part('handoff');
      await expect(handoff).toBeVisible();
      await expect(handoff).toContainText(h.reportedBaseline);
      await expect(handoff).toContainText(h.reportedTiming);
      await expect(handoff).toContainText(h.decision);
      await expect(handoff).toContainText(h.uncertainty);
      await expect(handoff).toContainText(/mood still needs clarification/i);
      await expect(handoff).toContainText(/what outcome matters most/i);
      await expect(handoff).not.toContainText(h.moodReport);
      await expect(handoff).not.toContainText(h.priorityReport);
      await expect(handoff).toContainText(/meet privately/i);

      await ask('mood');
      await expect(part('track')).toContainText(h.moodTimeline);
      await expect(handoff).toContainText(h.moodReport);
      await expect(handoff).not.toContainText(/mood still needs clarification/i);
      await expect(handoff).not.toContainText(h.priorityReport);
      await expect(handoff).toContainText(/what outcome matters most/i);
      await ask('priority');
      await expect(part('count')).toHaveText('4 of 4 asked');
      await expect(part('track')).toContainText(h.priorityTimeline);
      await expect(handoff).toContainText(h.priorityReport);
      await expect(handoff).not.toContainText(/what outcome matters most/i);
      await expect(handoff).toContainText(h.uncertainty);

      await part('plan').locator('input[value="contributors"]').check();
      await expect(handoff).toBeHidden();
      await part('plan').getByRole('button').press('Enter');
      await expect(handoff).toContainText(/review other medicines/i);
      await expect(handoff).not.toContainText(/meet privately/i);
      await expect(handoff).toContainText(h.moodReport);
      await expect(handoff).toContainText(h.priorityReport);
      await part('replay').press('Enter');
      await expect(part('assessment').locator('input:checked')).toHaveCount(0);
      await expect(part('plan').locator('input:checked')).toHaveCount(0);
    }
  });

  for (const first of ['patient', 'sister']) {
    test(`Impulse-Control history ties the rounds note to the interviews opened, ${first} first`, async ({ page }) => {
      const card = await openActivity(page, 't_impulse.md', 'impulse-history', 'Initial workup');
      await expect(card.getByRole('heading', { name: 'Is this new for them?' })).toBeVisible();
      await expect(card.locator('xpath=following::*[@id="guide-acute-inpatient-management"]')).toHaveCount(1);
      const accounts = {
        patient: {
          ask: 'Ask the patient', baseline: 'Has raised their voice in arguments before.', recent: 'Reports little sleep since Thursday.',
          note: 'The patient describes past arguments and little sleep since Thursday.', newFact: 'little sleep since Thursday',
          quotes: ['I’ve gotten loud in arguments before.', 'What’s new is that I’ve barely slept since Thursday.'],
        },
        sister: {
          ask: 'Call their sister', baseline: 'Describes years of arguments.', recent: 'Reports new, hour-long calls at 3 a.m.',
          note: 'Their sister describes longstanding arguments and new calls at 3 a.m.', newFact: 'new calls at 3 a.m.',
          quotes: ['We’ve argued for years.', 'Calling me at three in the morning to talk for an hour? That started this week.'],
        },
      };
      const decisions = {
        patient: { wrong: { need: 'how they felt the next day', usual: 'What did the patient say had changed' }, followup: 'how they felt the next day' },
        sister: { wrong: { usual: 'Which part of her account is new?', sleep: 'Ask the patient how much they slept' }, followup: 'walk me through one of those nights' },
        both: { wrong: { cause: 'Neither person said what caused the outburst', need: 'How the patient felt the next day' }, followup: 'how their daytime energy compares with usual' },
      };
      const note = card.locator('#ih-note');
      const line = card.locator('#ih-note-line');
      const trace = card.locator('#ih-trace');
      const count = card.locator('#ih-count');
      const feedback = card.locator('#ih-feedback');
      const timeline = card.locator('#ih-timeline');
      const source = key => card.getByRole('button', { name: accounts[key].ask, exact: true });
      const supported = card.locator('button[data-choice="supported"]');
      const other = first === 'patient' ? 'sister' : 'patient';

      await expect(count).toHaveText('Nurse’s report only');
      await expect(timeline).toContainText('Yelled and left group after a phone call.');
      await expect(card.getByRole('heading', { name: 'What would you say on rounds?' })).toBeHidden();
      for (const selected of [[first], [first, other]]) {
        const newest = selected.at(-1);
        await source(newest).click();
        await expect(card.locator('#ih-quote')).toContainText(accounts[newest].quotes.join(' '));
        await expect(count).toHaveText(selected.length === 1 ? '1 interview opened' : '2 interviews opened');
        await expect(note).toBeHidden();
        await expect(trace).toBeHidden();
        await expect(supported).toHaveAttribute('aria-pressed', 'false');
        for (const [id, account] of Object.entries(accounts)) {
          for (const [period, fact] of [['#ih-baseline', account.baseline], ['#ih-week', account.recent]]) {
            if (selected.includes(id)) await expect(timeline.locator(period)).toContainText(fact);
            else await expect(timeline).not.toContainText(fact);
          }
        }

        const decision = decisions[selected.length === 1 ? first : 'both'];
        for (const [choice, correction] of Object.entries(decision.wrong)) {
          await card.locator(`button[data-choice="${choice}"]`).click();
          await expect(feedback).toBeVisible();
          await expect(feedback).toContainText(correction);
          await expect(note).toBeHidden();
        }
        await supported.click();
        await expect(feedback).toBeHidden();
        await expect(note).toBeVisible();
        await expect(line).toContainText(decision.followup);
        await expect(line.getByRole('button')).toHaveCount(selected.length);
        if (selected.length === 1) await expect(line).not.toContainText(accounts[other].newFact);
        for (const id of selected) {
          await line.getByRole('button', { name: accounts[id].note, exact: true }).click();
          await expect(trace).toBeVisible();
          await expect(trace.locator('mark')).toHaveText(accounts[id].quotes);
        }
        const revision = await line.innerText();
        await source(first).click();
        await expect(note).toBeVisible();
        await expect(line).toHaveText(revision);
        await expect(supported).toHaveAttribute('aria-pressed', 'true');
      }
      await card.getByRole('button', { name: 'Start again' }).click();
      await expect(count).toHaveText('Nurse’s report only');
      await expect(timeline.getByText('History to ask about', { exact: true })).toHaveCount(2);
      await expect(card.locator('#ih-quote')).toBeHidden();
      await expect(supported).toHaveCount(0);
      await expect(note).toBeHidden();
      await expect(trace).toBeHidden();
      await expect(source('patient')).toBeFocused();
    });
  }

  test('withdrawal timeline ties the differential to changes in usual intake', async ({ page }) => {
    const card = await openActivity(page, 't_sud.md', 'aw-timeline', 'Initial workup');
    const choose = async (lead, check) => {
      await card.locator('[data-et-lead]').selectOption(lead);
      await card.locator('[data-et-check]').selectOption(check);
      await card.locator('[data-et-commit]').press('Enter');
    };
    const open = key => card.locator('[data-et-source="' + key + '"]').press('Enter');
    await expect(card.locator('[data-et-commit]')).toBeDisabled();
    await open('usual');
    await choose('fall','history');
    await expect(card.locator('[data-et-feedback]')).toContainText('do not yet establish a drop');
    await open('recent');
    await expect(card.locator('[data-et-debrief]')).toBeHidden();
    await choose('fall','exam');
    await expect(card.locator('[data-et-feedback]')).toContainText('marked reduction');
    await toggleWithKeyboard(card.locator('details').first());
    await expect(card.locator('[data-et-sample]')).not.toContainText('seizure');
    await open('prior');
    await choose('fall','history');
    await toggleWithKeyboard(card.locator('details').first());
    await expect(card.locator('[data-et-sample]')).toContainText('prior discharge summary documents a withdrawal seizure');
    await card.locator('[data-et-version="second"]').press('Enter');
    await expect(card.locator('[data-et-debrief]')).toBeHidden();
    await expect(card.locator('[data-reviewed]')).toHaveCount(0);
    await open('recent');
    await choose('fall','level');
    await expect(card.locator('[data-et-feedback]')).toContainText('size of any reduction are uncertain');
    await expect(card.locator('[data-et-next]')).toContainText('alone cannot settle');
    await toggleWithKeyboard(card.locator('details').first());
    await expect(card.locator('[data-et-sample]')).not.toContainText('withdrawal seizure');
    await toggleWithKeyboard(card.locator('details').last());
    await expect(card.locator('a[href*="16912820"]')).toBeVisible();
  });

  test('discharge barrier map distinguishes a filled prescription from a feasible pickup', async ({ page }) => {
    const card = await openActivity(page, 'exp_family.md', 'remy-pickup', 'Discharge Barrier Map');
    for (const [version, outcome] of [['first','pickup plan fits'],['second','ride misses closing time']]) {
      await card.locator('[data-et-version="' + version + '"]').press('Enter');
      await expect(card.locator('[data-et-debrief]')).toBeHidden();
      await card.locator('[data-et-source="pharmacy"]').press('Enter');
      await card.locator('[data-et-lead]').selectOption('ready');
      await card.locator('[data-et-check]').selectOption('ride');
      await card.locator('[data-et-commit]').press('Enter');
      await toggleWithKeyboard(card.locator('details').first());
      await expect(card.locator('[data-et-sample]')).toContainText('still need to confirm');
      await expect(card.locator('[data-et-sample]')).not.toContainText('Tess');
      await card.locator('[data-et-source="ride"]').press('Enter');
      await expect(card.locator('[data-et-debrief]')).toBeHidden();
      await card.locator('[data-et-commit]').press('Enter');
      await toggleWithKeyboard(card.locator('details').first());
      await expect(card.locator('[data-et-sample]')).toContainText(outcome);
      await toggleWithKeyboard(card.locator('details').last());
      await expect(card.locator('a[href*="24421481"]')).toBeVisible();
    }
    await card.locator('[data-et-reset]').press('Enter');
    await expect(card.locator('[data-et-commit]')).toBeDisabled();
  });

  test('whose agenda names both feelings before the vote, then replays the repair and prints whole', async ({ page }) => {
    const card = await openActivity(page, 'family_playbook.md', 'whose-agenda', 'The stance that makes it work');
    await expect(card.getByRole('heading', { name: 'Whose agenda is it?' })).toBeVisible();
    const btn = name => card.getByRole('button', { name, exact: true });
    const vote = card.locator('#wa-vote'), key = card.locator('#wa-key'), repair = card.locator('#wa-repair');
    const rename = card.locator('#wa-rename'), debrief = card.locator('#wa-debrief'), status = card.locator('#wa-status');
    const focused = () => page.evaluate(() => document.activeElement && document.activeElement.id);
    await expect(card.locator('.wa-script').first().getByRole('listitem')).toHaveCount(7);
    for (const hidden of [vote, key, repair, rename, debrief]) await expect(hidden).toBeHidden();

    // A thought is steered back to a feeling and does not open the vote.
    await btn('“Ada doesn’t trust me”').press('Enter');
    await expect(card.locator('[data-wa-person="kai"] [data-wa-feedback]')).toHaveText('That’s a thought. What’s the feeling under it?');
    await btn('unheard').press('Enter');
    await expect(btn('unheard')).toHaveAttribute('aria-pressed', 'true');
    await expect(btn('“Ada doesn’t trust me”')).toHaveAttribute('aria-pressed', 'false');
    await expect(vote).toBeHidden();
    await btn('scared').press('Enter');
    await expect(vote).toBeVisible();
    expect(await focused()).toBe('wa-vote-title');

    await card.locator('[data-wa-choice="b"]').press('Enter');
    await expect(card.locator('[data-wa-choice="b"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(status).toContainText('What do you think Kai does next?');
    await expect(key).toBeHidden();
    await btn('See what each choice does').press('Enter');
    await expect(key).toBeVisible();
    expect(await focused()).toBe('wa-key-title');
    await expect(card.locator('[data-wa-key][data-picked] dt')).toHaveText('B');
    await expect(key).toContainText('borrows the move you just practiced');

    await btn('Replay with the repair').press('Enter');
    await expect(repair.locator('li:visible')).toHaveCount(1);
    for (let shown = 2; shown <= 8; shown++) {
      await btn('Hear the next line').press('Enter');
      await expect(repair.locator('li:visible')).toHaveCount(shown);
    }
    await expect(btn('Hear the next line')).toBeHidden();
    await expect(status).toHaveText('Ada “To listen first. Then figure it out.”');
    await expect(rename).toBeVisible();
    expect(await focused()).toBe('wa-rename-title');
    await expect(debrief).toBeHidden();
    await btn('heard').press('Enter');
    await expect(card.locator('#wa-compare')).toHaveText('In the first take you named Kai unheard. After the repair, you named Kai heard.');
    await expect(debrief).toBeVisible();
    await expect(debrief).toContainText('whose account shapes it');
    // Faculty wording picks (Nov 30): the replay opens with option C's own words, and the debrief names the safety plan.
    await expect(repair.locator('li').nth(1)).toContainText('Kai, if it’s not the texts, what is it?');
    await expect(debrief).toContainText('the repair changes how they happen, not whether');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await btn('Start over').press('Enter');
    for (const hidden of [vote, key, repair, rename, debrief]) await expect(hidden).toBeHidden();
    await expect(card.locator('[aria-pressed="true"]')).toHaveCount(0);
    await expect(btn('unheard')).toBeFocused();

    // The printed handout carries the whole scene, the key and the debrief, with no controls.
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await page.emulateMedia({ media: 'print' });
    await expect(repair.locator('li:visible')).toHaveCount(8);
    await expect(card.locator('.wa-key-list > div:visible')).toHaveCount(3);
    await expect(debrief).toBeVisible();
    await expect(card.locator('.wa-print-note')).toBeVisible();
    await expect(card.locator('[data-wa-choice]:visible')).toHaveCount(3);
    for (const control of ['unheard', 'See what each choice does', 'Replay with the repair', 'Hear the next line', 'Start over']) await expect(btn(control)).toBeHidden();
    await page.emulateMedia({ media: 'screen' });
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expect(vote).toBeHidden();
  });

  test('whose agenda compare line never prints undefined when Kai’s first word is changed to a thought', async ({ page }) => {
    const card = await openActivity(page, 'family_playbook.md', 'whose-agenda', 'The stance that makes it work');
    const btn = name => card.getByRole('button', { name, exact: true });
    await btn('unheard').press('Enter');
    await btn('scared').press('Enter');
    await expect(card.locator('#wa-vote')).toBeVisible();
    // The learner goes back and swaps Kai's feeling for the thought after the vote has opened.
    await btn('“Ada doesn’t trust me”').press('Enter');
    await card.locator('[data-wa-choice="c"]').press('Enter');
    await btn('See what each choice does').press('Enter');
    await btn('Replay with the repair').press('Enter');
    for (let shown = 2; shown <= 8; shown++) await btn('Hear the next line').press('Enter');
    await btn('heard').press('Enter');
    const compare = card.locator('#wa-compare');
    await expect(compare).toHaveText('In the first take you hadn’t settled on a feeling for Kai. After the repair, you named Kai heard.');
    await expect(compare).not.toContainText('undefined');
    await expect(card.locator('#wa-status')).not.toContainText('undefined');
  });

  test('whose agenda replay closes the second naming and the debrief until the new replay ends', async ({ page }) => {
    const card = await openActivity(page, 'family_playbook.md', 'whose-agenda', 'The stance that makes it work');
    const btn = name => card.getByRole('button', { name, exact: true });
    const repair = card.locator('#wa-repair'), rename = card.locator('#wa-rename');
    const debrief = card.locator('#wa-debrief'), compare = card.locator('#wa-compare');
    const hearAll = async () => { for (let shown = 2; shown <= 8; shown++) await btn('Hear the next line').press('Enter'); };
    await btn('unheard').press('Enter');
    await btn('scared').press('Enter');
    await card.locator('[data-wa-choice="c"]').press('Enter');
    await btn('See what each choice does').press('Enter');
    await btn('Replay with the repair').press('Enter');
    await hearAll();
    await btn('heard').press('Enter');
    await expect(debrief).toBeVisible();
    await debrief.locator('summary').first().click();
    await expect(debrief.locator('details').first()).toHaveJSProperty('open', true);

    // Replaying starts the repair over: the later steps close and the second naming clears.
    await btn('Replay with the repair').press('Enter');
    await expect(repair.locator('li:visible')).toHaveCount(1);
    for (const hidden of [rename, debrief, compare]) await expect(hidden).toBeHidden();
    // The rename step is hidden now, so reach its word by attribute: role queries skip hidden buttons.
    await expect(rename.locator('[data-wa-word="heard"]')).toHaveAttribute('aria-pressed', 'false');
    await expect(card.locator('[data-wa-person="kai-after"] [data-wa-feedback]')).toHaveText('');
    await expect(debrief.locator('details').first()).toHaveJSProperty('open', false);
    // The first take's choices stay as the learner left them.
    await expect(btn('unheard')).toHaveAttribute('aria-pressed', 'true');
    await expect(card.locator('[data-wa-choice="c"]')).toHaveAttribute('aria-pressed', 'true');

    // Reaching the end again reopens the naming, and the debrief waits for a new word.
    await hearAll();
    await expect(rename).toBeVisible();
    await expect(debrief).toBeHidden();
    await btn('relieved').press('Enter');
    await expect(compare).toHaveText('In the first take you named Kai unheard. After the repair, you named Kai relieved.');
    await expect(debrief).toBeVisible();
  });

  test('interview reply traces an answer, a redirect, or a privacy question', async ({ page }) => {
    const card = await openActivity(page, 'pg_interview.md', 'reply-thread-case', 'MSE Structure');
    const press = selector => card.locator(selector).press('Enter');
    const last = () => card.locator('[data-rt-phrase]:visible').last().press('Enter');
    await expect(card.locator('[data-rt-rounds]')).toBeHidden();
    await press('[data-rt-next]');
    await press('[data-rt-next]');
    await last();
    await press('[data-rt-rounds] summary');
    await expect(card.locator('[data-rt-rounds]')).toContainText('without my asking again');
    await card.locator('[data-rt-case="alternate"]').press('Enter');
    await press('[data-rt-next]');
    await press('[data-rt-next]');
    await press('[data-rt-ask]');
    await last();
    await press('[data-rt-rounds] summary');
    await expect(card.locator('[data-rt-rounds]')).toContainText('When I asked again');
    await card.locator('[data-rt-case="eden"]').press('Enter');
    await press('[data-rt-next]');
    await press('[data-rt-open]');
    await press('[data-rt-rounds] summary');
    await expect(card.locator('[data-rt-rounds]')).toContainText('My brother comes to visit');
    await expect(card.locator('.rt-return')).toHaveCount(0);
  });

  const nicoTurns = {
    wait: {
      action: 'You stay quiet and give him a moment.',
      reply: '“Anyway, Dad drove me. We barely said a word the whole ride.”',
      quote: '“Anyway, Dad drove me.”',
      observation: 'He returned to the original question on his own.',
      cue: 'Pause',
      rationale: 'Nico supplied the link back to the ride himself.',
      report: 'He came back to the question on his own.',
    },
    repeat: {
      action: '“Let me come back to the ride. How did you get from home to the ED this morning?”',
      reply: '“Oh, the ride? Dad drove me. His car was right outside.”',
      quote: '“Oh, the ride? Dad drove me.”',
      observation: 'He answered when I asked the original question again.',
      cue: 'Ask again',
      rationale: 'Whether he would have returned given more time is still open.',
      report: 'He answered after one redirect.',
    },
    focus: {
      action: '“Who drove you here?”',
      reply: '“My dad.”',
      quote: '“My dad.”',
      observation: 'He answered a narrower question about the driver.',
      cue: 'Who drove?',
      rationale: 'you can’t tell whether he would have returned to the original question on his own.',
      report: 'I’d want to hear another open-ended answer before describing his overall thought process.',
    },
  };
  const nicoQuoteFeedback = {
    rent: 'The rent quote shows what Nico remembered his father saying.',
    end: 'This line gives Nico’s answer about the ride.',
    job: 'The first-job quote explains why the deposit made sense to Nico.',
  };

  for (const [move, turn] of Object.entries(nicoTurns)) {
    test(`Nico thought process: ${move} pairs every quotation with every observation`, async ({ page }) => {
      const card = await openActivity(page, 'pg_interview.md', 'nico-interview', 'MSE Structure');
      await expect(page.locator('#reply-thread-case + #nico-interview')).toBeVisible();
      const at = id => card.locator('#ni-' + id);
      const choose = (group, value) => card.locator(`[data-${group}="${value}"]`).click();
      await expect(at('result')).toBeHidden();
      await expect(at('rounds')).toBeHidden();
      await choose('move', move);
      await expect(at('result')).toBeVisible();
      await expect(at('action')).toHaveText(turn.action);
      await expect(at('reply')).toHaveText(turn.reply);
      await expect(at('map-cue')).toHaveText(turn.cue);
      await expect(card.locator('[data-quote]')).toHaveText([
        '“Dad kept saying, ‘That’s the rent money.’”', turn.quote, '“I thought I’d earn it back on the first job.”',
      ]);
      await expect(at('compare')).toBeHidden();
      for (const [quote, evidence] of Object.entries(nicoQuoteFeedback)) {
        await choose('quote', quote);
        await expect(at('feedback')).toBeHidden();
        if (quote === 'rent') await expect(at('compare')).toBeHidden();
        for (const reading of Object.keys(nicoTurns)) {
          await test.step(`${quote} quotation, ${reading} observation`, async () => {
            const observation = card.getByRole('button', { name: nicoTurns[reading].observation, exact: true });
            await observation.click();
            await expect(observation).toHaveAttribute('aria-pressed', 'true');
            await expect(at('feedback')).toBeHidden();
            await at('compare').click();
            await expect(at('compare')).toHaveAttribute('aria-expanded', 'true');
            await expect(at('feedback')).toBeVisible();
            await expect(at('quote-feedback')).toContainText(evidence);
            await expect(at('reading-feedback')).toContainText(move === reading ? 'That fits.' : 'Look again at your turn.');
            await expect(at('reading-feedback')).toContainText(turn.rationale);
            await expect(at('note')).toBeHidden();
            await toggleWithKeyboard(at('sample'));
            await expect(at('note')).toBeVisible();
            await expect(at('note')).toContainText(turn.report);
          });
        }
      }
      await at('compare').click();
      await expect(at('feedback')).toBeHidden();
      await expect(at('compare')).toHaveAttribute('aria-expanded', 'false');
      await at('compare').click();
      await expect(at('note')).toBeHidden();
      await at('replay').click();
      await expect(at('result')).toBeHidden();
      await expect(at('rounds')).toBeHidden();
      await expect(at('end-label')).toHaveText('Next turn?');
      await expect(card.locator('[aria-pressed="true"]')).toHaveCount(0);
      await expect(card.locator('[data-move]').first()).toBeFocused();
    });
  }

  test('dayroom choices reveal the requested change and reset the previous handoff', async ({ page }) => {
    const activity = await openActivity(page, 'agitation.md', 'vp-dayroom', 'The least-restrictive ladder');
    const paths = [
      ['tv', 'ask me one thing at a time', 'ask the nurse to take the lead'],
      ['voices', 'That game on TV', 'ask whether they want it turned down'],
      ['calming', 'I’d rather stay here', 'offered the calming room'],
    ];
    const recheck = activity.locator('#vp-recheck');
    await expect(recheck).toBeHidden();
    await expect(activity.locator('.vp-result:visible')).toHaveCount(0);
    for (const [place, reply, sample] of paths) {
      const button = activity.locator('[data-vp-place="' + place + '"]');
      const panel = activity.locator('#vp-' + place);
      await expect(button).toHaveAttribute('aria-controls', 'vp-' + place);
      await button.press('Enter');
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(activity.locator('[data-vp-place][aria-pressed="true"]')).toHaveCount(1);
      await expect(activity.locator('.vp-result:visible')).toHaveCount(1);
      await expect(activity.locator('.vp-handoff[open]')).toHaveCount(0);
      await expect(panel.locator('blockquote')).toBeVisible();
      await expect(panel.locator('blockquote')).toContainText(reply);
      const cues = activity.locator('audio[data-ag-clip]');
      await expect(cues).toHaveCount(place === 'calming' ? 2 : 0);
      const handoff = panel.locator('.vp-handoff');
      await toggleWithKeyboard(handoff);
      await expect(handoff.locator('p')).toBeVisible();
      await expect(handoff.locator('p')).toContainText(sample);

      await expect(recheck).toBeVisible();
      await expect(recheck).toHaveJSProperty('open', false);
      await toggleWithKeyboard(recheck);
      await expect(recheck.locator(':scope > blockquote')).toContainText('still so wound up');
      const offer = recheck.locator('#vp-prn-offer');
      await expect(offer).toHaveJSProperty('open', false);
      await toggleWithKeyboard(offer);
      const firstStep = await panel.locator('[data-vp-opening]').textContent();
      for (const [replyId, outcome, missing] of [
        ['vp-prn-yes', 'chose the oral PRN and received it', 'No dose was given'],
        ['vp-prn-no', 'No dose was given', 'chose the oral PRN and received it'],
      ]) {
        const decision = offer.locator('#' + replyId);
        await toggleWithKeyboard(decision);
        const cue = replyId === 'vp-prn-yes' ? 'AG-09' : 'AG-12';
        const oppositeCue = replyId === 'vp-prn-yes' ? 'AG-12' : 'AG-09';
        await expect(decision.locator('audio')).toHaveAttribute('src', 'audio/jules-agitation/' + cue + '.mp3');
        await expect(activity.locator('audio[data-ag-clip="' + oppositeCue + '"]')).toHaveCount(0);
        await expect(offer.locator('[name="vp-prn-reply"][open]')).toHaveCount(1);
        const report = decision.locator('.vp-handoff');
        await expect(report).toHaveJSProperty('open', false);
        await toggleWithKeyboard(report);
        const declined = replyId === 'vp-prn-no';
        if (declined) await report.locator('[data-vp-handoff-choice="account"]').press('Enter');
        const spoken = declined ? report.locator('[data-vp-handoff-worked]') : report.locator('p').last();
        await expect(spoken).toBeVisible();
        await expect(spoken).toContainText(firstStep);
        await expect(spoken).toContainText(outcome);
        await expect(spoken).not.toContainText(missing);
      }
    }
    const image = activity.locator('.vp-room img');
    await image.scrollIntoViewIfNeeded();
    const box = await image.boundingBox();
    for (const [x, place] of [[0.10, 'tv'], [0.70, 'voices'], [0.91, 'calming']]) {
      await page.mouse.click(box.x + x * box.width, box.y + 0.45 * box.height);
      await expect(activity.locator('[data-vp-place="' + place + '"]')).toHaveAttribute('aria-pressed', 'true');
    }
  });

  test('Jules refusal handoff teaches timing and preference and lets the learner retry', async ({ page }) => {
    await page.route('**/audio/jules-agitation/AG-12.mp3', route => route.abort());
    const activity = await openActivity(page, 'agitation.md', 'vp-dayroom', 'The least-restrictive ladder');
    await activity.locator('[data-vp-place="calming"]').press('Enter');
    const refusal = activity.locator('#vp-prn-no');
    const practice = refusal.locator('.vp-handoff');
    for (const details of [activity.locator('#vp-recheck'), activity.locator('#vp-prn-offer'), refusal, practice]) {
      await toggleWithKeyboard(details);
    }
    const choices = practice.locator('[data-vp-handoff-choice]');
    const selected = practice.locator('[data-vp-handoff-choice][aria-pressed="true"]');
    const feedback = practice.locator('[data-vp-handoff-feedback]');
    const worked = practice.locator('[data-vp-handoff-worked]');
    const replay = feedback.locator('[data-vp-handoff-replay]');
    await expect(choices).toHaveText([
      '“Jules felt groggy at the check-back, so we held the oral PRN.”',
      '“Jules declined the oral PRN for now and said they felt groggy last time.”',
      '“Jules asked the nurse to stay while they decided whether to take the oral PRN.”',
    ]);
    await expect(feedback).toBeHidden();
    for (const [key, title] of [
      ['timing', 'When did Jules feel groggy?'],
      ['account', 'That line preserves Jules’s reason.'],
      ['preference', 'Who offered to stay?'],
    ]) {
      const option = practice.locator('[data-vp-handoff-choice="' + key + '"]');
      await option.press('Enter');
      await expect(option).toHaveAttribute('aria-pressed', 'true');
      await expect(selected).toHaveCount(1);
      await expect(feedback.getByRole('heading', { name: title, exact: true })).toBeFocused();
      await expect(replay).toBeVisible();
      if (key === 'timing') {
        await replay.press('Enter');
        await expect(feedback.getByRole('status')).toContainText('Jules’s words are printed above');
        await expect(refusal.locator(':scope > summary')).toContainText('Last time I felt groggy.');
      }
      if (key === 'account') {
        await expect(worked).toBeVisible();
        await expect(worked).toContainText('Jules declined the oral PRN because they remembered feeling groggy last time. No dose was given. The nurse stayed with them. At recheck, Jules was still tense and talking with the nurse.');
      } else {
        await expect(worked).toBeHidden();
      }
    }
    await feedback.locator('[data-vp-handoff-reset]').press('Enter');
    await expect(feedback).toBeHidden();
    await expect(choices.first()).toBeFocused();
    await expect(selected).toHaveCount(0);

    await practice.locator('[data-vp-handoff-choice="account"]').press('Enter');
    await toggleWithKeyboard(activity.locator('#vp-prn-yes'));
    await expect(activity.locator('[data-vp-handoff-choice]:visible')).toHaveCount(0);
    await expect(refusal.locator('audio[data-ag-clip="AG-12"]')).toHaveCount(0);
    await expect(selected).toHaveCount(0);
  });

  test('catatonia comparison shows Kit in the same frame and reveals each handoff separately', async ({ page }) => {
    const activity = await openActivity(page, 'catatonia.md', 'vp-catatonia', 'How it presents on the unit');
    const breakfast = activity.locator('#kit-breakfast');
    const later = activity.locator('#kit-later');
    const breakfastButton = activity.locator('button[data-kit-moment="breakfast"]');
    const laterButton = activity.locator('button[data-kit-moment="later"]');
    const pair = activity.locator('[data-kit-pair]');
    const compare = activity.locator('[data-vp-compare]');
    const handoffs = compare.locator('details.vp-handoff');
    const student = handoffs.first();
    const resident = handoffs.last();
    const homeHistory = activity.locator('header p').filter({ hasText: 'Before admission.' });
    const admission = activity.locator('header p').filter({ hasText: 'On admission.' });
    // Measure relative to the activity so keyboard scrolling cannot shift the comparison.
    const imageRect = frame => frame.locator('img').evaluate(image => {
      const box = image.getBoundingClientRect();
      const card = image.closest('#vp-catatonia').getBoundingClientRect();
      return { x: box.x - card.x, y: box.y - card.y, width: box.width, height: box.height };
    });

    await expect(homeHistory).toBeVisible();
    await expect(homeHistory).toContainText(/sister.*For three days they’ve barely said a word/);
    await expect(homeHistory).toContainText('sit in the same position, even after everyone else gets up');
    await expect(admission).toBeVisible();
    await expect(admission).toContainText(/resident.*long pauses before answering and held one arm out/);
    await expect(admission).toContainText('first morning on the unit');
    await expect(breakfastButton).toHaveAccessibleName(/At breakfast/i);
    await expect(laterButton).toHaveAccessibleName(/Bedside recheck/i);
    await expect(breakfast).toBeVisible();
    await expect(later).toBeHidden();
    await expect(compare).toBeHidden();
    await expect(pair).toBeHidden();
    await expect(breakfastButton).toHaveAttribute('aria-pressed', 'true');
    await expect(breakfast.locator('img')).toHaveAttribute('src', /kit-breakfast\.webp$/);
    await expect.poll(() => breakfast.locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
    await expect(breakfast.locator('figcaption')).toContainText('The nurse says');
    await expect(breakfast.locator('figcaption')).toContainText('took a sip');
    await expect(breakfast.locator('figcaption')).toContainText('The coffee’s good');
    const firstRect = await imageRect(breakfast);
    expect(firstRect.width).toBeGreaterThan(0);
    expect(firstRect.height).toBeGreaterThan(0);
    await laterButton.press('Enter');
    await expect(breakfast).toBeHidden();
    await expect(later).toBeVisible();
    await expect(laterButton).toHaveAttribute('aria-pressed', 'true');
    await expect(later.locator('img')).toHaveAttribute('src', /kit-later\.webp$/);
    await expect.poll(() => later.locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
    await expect(later.locator('figcaption')).toContainText('forearm in the same position');
    await expect(later.locator('figcaption')).toContainText('no spoken response');
    const laterRect = await imageRect(later);
    for (const dimension of ['x', 'y', 'width', 'height']) {
      expect(laterRect[dimension]).toBeCloseTo(firstRect[dimension], 0);
    }
    await expect(compare).toBeVisible();
    await breakfastButton.press('Space');
    await expect(breakfast).toBeVisible();
    await expect(later).toBeHidden();
    await pair.press('Enter');
    await expect(breakfast).toBeVisible();
    await expect(later).toBeVisible();
    await expect(pair).toHaveAttribute('aria-pressed', 'true');
    const pairedBreakfast = await imageRect(breakfast);
    const pairedLater = await imageRect(later);
    expect(pairedLater.width).toBeCloseTo(pairedBreakfast.width, 0);
    expect(pairedLater.height).toBeCloseTo(pairedBreakfast.height, 0);
    await pair.press('Enter');
    await expect(breakfast).toBeVisible();
    await expect(later).toBeHidden();
    await expect(pair).toHaveAttribute('aria-pressed', 'false');
    await expect(handoffs).toHaveCount(2);
    await expect(student).toHaveJSProperty('open', false);
    await expect(resident).toHaveJSProperty('open', false);

    // Browser search or printing can open native details without a learner choosing the reveal.
    await resident.evaluate(details => new Promise(resolve => {
      details.addEventListener('toggle', resolve, { once: true });
      details.open = true;
    }));
    await expect(resident.locator('p')).toBeEmpty();
    await resident.evaluate(details => { details.open = false; });

    await toggleWithKeyboard(student);
    await expect(student.locator('p')).toBeVisible();
    await expect(student.locator('p')).toContainText('Kit’s sister noticed the change three days ago');
    await expect(student.locator('p')).toContainText('The nurse saw Kit drink');
    await expect(student.locator('p')).toContainText('I heard no reply');
    await expect(resident).toHaveJSProperty('open', false);
    await toggleWithKeyboard(student);
    await toggleWithKeyboard(resident);
    await expect(resident.locator('p')).toBeVisible();
    await expect(resident.locator('p')).toContainText('The signs were already present on admission');
    await expect(resident.locator('p')).toContainText('Kit spoke briefly at breakfast');
    await expect(resident.locator('p')).toContainText('catatonia');
    await expect(student).toHaveJSProperty('open', false);

    await activity.locator('[data-kit-reset]').press('Enter');
    await expect(breakfast).toBeVisible();
    await expect(later).toBeHidden();
    await expect(compare).toBeHidden();
    await expect(student).toHaveJSProperty('open', false);
    await expect(resident).toHaveJSProperty('open', false);
    await laterButton.press('Enter');
    await expect(compare).toBeVisible();
    await expect(student.locator('p')).toBeEmpty();
    await expect(resident.locator('p')).toBeEmpty();
  });

  test('medical workup distinguishes copied text, firsthand findings and the opening line', async ({ page }) => {
    const activity = await openActivity(page, 'medical_workup.md', 'vp-workup', 'When to suspect a medical cause');
    await expect(activity.locator('.vp-safety')).toBeVisible();
    const sources = activity.locator('details[name="vp-workup-source"]');
    for (const [index, provenance] of ['copied this line from yesterday', 'nurse saw both conversations'].entries()) {
      await toggleWithKeyboard(sources.nth(index));
      await expect(sources.nth(index).locator('.vp-reply')).toBeVisible();
      await expect(sources.nth(index).locator('.vp-reply')).toContainText(provenance);
    }
    const paths = [
      { finding: 'Check attention', observation: 'need your voice to re-engage', lines: 'vp-workup-attention-line',
        feedback: ['establish orientation', 'raises concern for delirium'], assessment: 'measurements are still pending' },
      { finding: 'Repeat the vital signs', observation: '86% on room air', lines: 'vp-workup-vitals-line',
        feedback: ['give the numbers', 'cannot tell you its cause'], assessment: 'immediate respiratory and medical assessment' },
    ];
    for (const path of paths) {
      const card = activity.locator('details[name="vp-workup-finding"]').filter({ has: page.locator('summary').filter({ hasText: path.finding }) });
      await toggleWithKeyboard(card);
      await expect(activity.locator('details[name="vp-workup-finding"][open]')).toHaveCount(1);
      await expect(card.locator('.vp-reply > p').first()).toContainText(path.observation);
      for (const [index, response] of path.feedback.entries()) {
        const line = card.locator('details[name="' + path.lines + '"]').nth(index);
        await toggleWithKeyboard(line);
        await expect(line.locator('p')).toBeVisible();
        await expect(line.locator('p')).toContainText(response);
      }
      const handoff = card.locator('details.vp-handoff:not([name])');
      await toggleWithKeyboard(handoff);
      await expect(handoff.locator('p')).toBeVisible();
      await expect(handoff.locator('p')).toContainText(path.assessment);
    }
  });

  test('metabolic chart selection precedes the monitoring table and changes the discharge handoff', async ({ page }) => {
    const activity = await openActivity(page, 'nutrition_metabolic.md', 'vp-metabolic', 'Metabolic monitoring you should know cold');
    const measures = activity.locator('details[name="vp-measure"]');
    const tableFollows = await activity.evaluate(node => {
      const section = node.closest('.fd-guide-section, .sec-c');
      const table = section.querySelector('table');
      return Boolean(table && table.textContent.includes('Blood pressure') && (node.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING));
    });
    expect(tableFollows).toBe(true);
    await expect(measures).toHaveCount(2);
    for (const [index, values, reply, sample] of [
      [0, '72 → 74 → 76 kg', 'helps me sleep', 'about 5.6% of baseline'],
      [1, '124 → 122 → 124 mmHg', 'right after dinner', 'pressure is back at its baseline'],
    ]) {
      const measure = measures.nth(index);
      const summary = measure.locator(':scope > summary');
      await expect(summary.locator('svg.vp-plot')).toBeVisible();
      await expect(summary).toContainText(values);
      await toggleWithKeyboard(measure);
      await expect(activity.locator('details[name="vp-measure"][open]')).toHaveCount(1);
      await expect(measure.locator('.vp-reply > p').first()).toContainText(reply);
      const handoff = measure.locator('details').filter({has: page.getByText('Compare a discharge handoff', { exact: true })});
      if (index === 0) {
        const decision = measure.locator('details').filter({has: page.getByText('Resident · What would you decide before discharge?', { exact: true })});
        await toggleWithKeyboard(decision);
        await expect(decision.locator('p')).toContainText('5% gain');
      }
      await toggleWithKeyboard(handoff);
      await expect(handoff.locator('p')).toBeVisible();
      await expect(handoff.locator('p')).toContainText(sample);
    }
  });

  for (const callback of ['pending', 'ready']) {
    test(`dinner map supports all six question orders with the ${callback} callback`, async ({ page }) => {
      const card = await openActivity(page, 'nutrition_metabolic.md', 'dinner-map', 'Population / systems lens');
      await expect(card.locator('xpath=preceding-sibling::*[1]')).toContainText('Food insecurity');
      const at = id => card.locator('#dm-' + id);
      const facts = {
        route: 'Home around 6 p.m. · Pantry closes at 5 p.m.',
        kitchen: 'Shared microwave · Food at home uncertain',
        dinner: 'Would like a meal to take home',
      };
      const orders = [
        ['route', 'kitchen', 'dinner'], ['route', 'dinner', 'kitchen'],
        ['kitchen', 'route', 'dinner'], ['kitchen', 'dinner', 'route'],
        ['dinner', 'route', 'kitchen'], ['dinner', 'kitchen', 'route'],
      ];
      const patientAccount = 'The patient expects to get home after the pantry closes. They can use a shared microwave and are unsure whether there is food at home. ';
      const requested = 'They asked for a meal to take home. I’ll ask the unit nurse what’s available and update the patient before they leave.';
      const pending = 'The patient asked for a take-home meal. The nurse has contacted dietary and will update the patient before their ride leaves. A meal is still unconfirmed.';
      const ready = 'The patient asked for a take-home meal. The unit nurse confirms that a supper bag is ready for pickup at the desk and will give it to the patient before their ride leaves.';
      const note = at('note-text');
      const mapFacts = card.locator('[id^="dm-stop-"] [id^="dm-map-"]');
      for (const order of orders) {
        await test.step(order.join(' → '), async () => {
          await expect(at('count')).toHaveText('0 of 3 heard');
          await expect(at('handoff')).toBeHidden();
          await expect(mapFacts).toHaveText(['', '', '']);
          for (const [index, stop] of order.entries()) {
            await at('stop-' + stop).click();
            await expect(at('quote-' + stop)).toBeVisible();
            const heard = order.slice(0, index + 1);
            await expect(mapFacts).toHaveText(Object.entries(facts).map(([key, text]) => heard.includes(key) ? text : ''));
            await expect(at('count')).toHaveText(heard.length + ' of 3 heard');
            if (heard.length < 3) await expect(at('handoff')).toBeHidden();
          }

          await at('claim-confirmed').click();
          await expect(at('claim-feedback')).toContainText('Who has confirmed a meal is ready?');
          await expect(at('team-note')).toBeHidden();
          await expect(note).toBeEmpty();
          await at('claim-requested').click();
          await expect(note).toBeVisible();
          await expect(note).toHaveText(patientAccount + requested);
          await at('call-unit').click();
          await expect(at('claim-confirmed')).toBeDisabled();
          await at('reply-' + callback).click();
          await expect(at('team-note')).toBeHidden();
          await expect(note).toBeEmpty();
          if (callback === 'ready') {
            await expect(at('nurse-quote')).toContainText('It’s ready for pickup.');
            await expect(at('pin-meal')).toHaveText('Ready for pickup');
            await at('claim-confirmed').click();
            await expect(note).toBeVisible();
            await expect(note).toHaveText(patientAccount + ready);
            await at('reply-pending').click();
            await expect(at('team-note')).toBeHidden();
            await expect(note).toBeEmpty();
          }
          await expect(at('nurse-quote')).toContainText('I haven’t heard back yet.');
          await expect(at('pin-meal')).toHaveText('Awaiting reply');
          await at('claim-confirmed').click();
          await expect(at('claim-feedback')).toContainText('The nurse left a message.');
          await expect(at('team-note')).toBeHidden();
          await expect(note).toBeEmpty();
          await at('claim-requested').click();
          await expect(note).toBeVisible();
          await expect(note).toHaveText(patientAccount + pending);
          await at('reset').click();
          await expect(at('callback')).toBeHidden();
          await expect(note).toBeEmpty();
        });
      }
    });
  }

  test('evening calls unlock the bedside question in either order and clear the rounds sample on revision', async ({ page }) => {
    const card = await openActivity(page, 'psychotherapy.md', 'evening-calls', 'The map — what each is, who it fits');
    const map = card.locator('xpath=ancestor::section[contains(@class,"fd-guide-section")][1]');
    const modalities = card.locator('xpath=preceding-sibling::ul[1]').getByRole('listitem');
    await expect(modalities).toHaveCount(7);
    await expect(modalities.last()).toContainText('Family and group modalities');
    await expect(map.locator('xpath=following-sibling::section[1]').locator(':scope > .fd-guide-lead'))
      .toContainText('What the student does');

    const at = id => card.locator('#ec-' + id);
    const button = name => card.getByRole('button', { name });
    const calls = {
      before: { name: /Before admission/i, alt: /kitchen window/i, quote: 'can I run something by you', annotation: 'Daughter asks for advice about work' },
      week: { name: /This week/i, alt: /on the unit/i, quote: 'Did you eat?', annotation: 'Daughter asks about meds and meals' },
    };
    for (const call of Object.values(calls)) {
      const image = button(call.name).getByRole('img', { name: call.alt });
      await image.scrollIntoViewIfNeeded();
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate(node => node.naturalWidth)).toBeGreaterThan(0);
    }

    for (const order of [['before', 'week'], ['week', 'before']]) {
      await test.step(order.join(' → '), async () => {
        await expect(at('count')).toHaveText('0 of 2 heard');
        await expect(at('meaning-panel')).toBeHidden();
        for (const [index, key] of order.entries()) {
          const call = calls[key];
          await button(call.name).click();
          await expect(button(call.name)).toHaveAttribute('aria-expanded', 'true');
          await expect(at('quote-' + key)).toBeVisible();
          await expect(at('quote-' + key)).toContainText(call.quote);
          await expect(at('annotation-' + key)).toHaveText(call.annotation);
          await expect(at('count')).toHaveText((index + 1) + ' of 2 heard');
          if (index === 0) {
            await button(call.name).click();
            await expect(at('quote-' + key)).toBeHidden();
            await expect(at('count')).toHaveText('1 of 2 heard');
            await expect(at('meaning-panel')).toBeHidden();
          }
        }
        const fewer = button(/Would it help if she called less often/);
        const miss = button(/What do you miss about the way you two used to talk/);
        await fewer.click();
        await expect(at('meaning-words')).toContainText('I look forward to her calls');
        await expect(at('retry')).toBeVisible();
        await expect(at('rounds-panel')).toBeHidden();
        await miss.click();
        await expect(at('meaning-words')).toContainText('I miss being the person she comes to');
        await expect(at('retry')).toBeHidden();
        for (const [choice, feedback] of [
          [/They’d like fewer calls/, 'Did they ask for less contact?'],
          [/They describe an argument/, 'They described a quiet pause'],
        ]) {
          await button(choice).click();
          await expect(at('feedback')).toBeVisible();
          await expect(at('feedback')).toContainText(feedback);
          await expect(at('sample')).toBeHidden();
        }
        await button(/They value the calls and miss/).click();
        await expect(at('feedback')).toBeHidden();
        await expect(at('sample')).toBeVisible();
        await expect(at('sample')).toContainText('what they’d like tonight’s call to sound like');
        await expect(at('sample')).toContainText('Why interpersonal psychotherapy fits');
        await fewer.click();
        await expect(at('rounds-panel')).toBeHidden();
        await miss.click();
        await expect(at('rounds-panel')).toBeVisible();
        await expect(at('sample')).toBeHidden();
        await expect(at('rounds-panel').locator('[aria-pressed="true"]')).toHaveCount(0);
        await button(/Start again/).click();
        await expect(at('count')).toHaveText('0 of 2 heard');
        await expect(at('meaning-panel')).toBeHidden();
        await expect(card.locator('[aria-pressed="true"], [aria-expanded="true"]')).toHaveCount(0);
        await expect(card.locator('[id^="ec-annotation-"]')).toHaveText(['Ask about the call', 'Ask about the call']);
        await expect(button(calls.before.name)).toBeFocused();
      });
    }
  });

  test('breakfast drawer ties both patient accounts and all six rounds updates to the learner’s choices', async ({ page }) => {
    await page.goto('/?page=t_anxiety.md&guideSection=initial-workup');
    const workup = page.locator('.fd-article__body .fd-guide-section').filter({ has: page.locator(':scope > #guide-initial-workup') });
    const card = workup.locator('[data-ocd-drawer]');
    await expect(card).toBeVisible();
    const at = id => card.locator('#ocd-' + id);
    const radio = (slot, value) => card.locator(`input[name="ocd-${slot}"][value="${value}"]`);
    const scene = at('drawer');
    const compare = at('comparison');
    const early = 'Breakfast is called. The patient puts a notebook in the drawer and heads for the hall.';
    const late = 'For 45 minutes the nurse has seen them go back and forth between the drawer and the doorway. Their breakfast is untouched.';
    const questions = {
      meaning: '“Say we got halfway to breakfast. What would be going through your mind?”',
      intake: '“What have you managed to eat and drink since yesterday?”',
      support: '“What would help you get to breakfast this morning?”',
    };
    // Independent copy of the reviewed dialogue so a swapped answer, rationale or rounds update fails here.
    const accounts = {
      responsibility: {
        title: "First reply",
        before: "fear",
        after: "relief",
        quote: "“My sister’s number is on that page. What if it fell out and somebody picked it up? I open the book, see it’s still there and I can breathe. Then I get to the door and think, did I actually see it? Could you look with me?”",
        beforeHint: "What does the patient imagine could happen to the page as they walk away?",
        afterHint: "The patient says they can breathe when they see the page. What changes by the doorway?",
        follow: {
          meaning: [
            "“I’d be trying to picture her number on that page. Then I’d start picking the memory apart. Was that today, or was it yesterday?”",
            "Mentally replaying the check follows the patient into the hall. Ask about time spent on these quieter rituals, too.",
            "The patient describes checking the page for brief relief, then mentally replaying the check on the way to breakfast."
          ],
          intake: [
            "“Some soup at lunch yesterday. By the time I got out for dinner they’d cleared it. I’ve had a few sips of water this morning. I really do want to eat.”",
            "Tell the nurse and supervising clinician about the limited intake now so they can assess hydration and help the patient access a meal.",
            "The patient reports soup yesterday, a missed dinner and only a few sips of water this morning. I’ll update nursing and my supervisor now."
          ],
          support: [
            "“If you check it for me, I’ll just ask you again. Could you walk with me instead? It’d help to talk about something else on the way.”",
            "The patient anticipates what another check would lead to and asks for company. Share that preference so staff can offer consistent support.",
            "The patient asked for company on the walk to breakfast and expects another check would bring another request. We can offer to walk together."
          ]
        }
      },
      incomplete: {
        title: "Alternate reply",
        before: "unfinished",
        after: "tension",
        quote: "“I know the book’s there. It’s like when you stop halfway through a word. I shut the drawer and it still feels half done. I open it again hoping that feeling will go. It hasn’t. I’m hungry and I’m still standing here.”",
        beforeHint: "The patient knows where the book is. What do they say closing the drawer feels like?",
        afterHint: "Listen to “It hasn’t.” What is the patient still waiting to feel before they go to breakfast?",
        follow: {
          meaning: [
            "“I don’t think anything bad would happen. My hand would be itching to go back and close it properly. It’s hard to listen to anyone when it feels like that.”",
            "The patient names a bodily urge and difficulty shifting attention. Use those words without supplying a feared event.",
            "The patient describes a persistent unfinished feeling and a physical urge to repeat the action. They identify no feared consequence."
          ],
          intake: [
            "“Dinner was yogurt and water. The nurse sat with me. This morning I haven’t had a drink yet. My tea’s in the dining room.”",
            "Share what the patient actually ate and drank. Check intake with nursing and help them reach food and fluids this morning.",
            "The patient reports yogurt and water at dinner with nursing support and no fluid yet this morning. I’ll check intake with nursing."
          ],
          support: [
            "“Give me a minute. Then could you come back and say breakfast is still there? When everyone stands in the doorway waiting, I feel rushed.”",
            "Ask when to return and check that breakfast will still be available. A brief agreed check-in gives the patient space and a route back to the meal.",
            "The patient asked for a minute alone and a return visit. I’ll agree on a time and confirm with nursing that breakfast can be kept available."
          ]
        }
      }
    };

    const breakfastImage = scene.locator('.ocd-early img');
    const laterImage = scene.locator('.ocd-late img');
    await scene.scrollIntoViewIfNeeded();
    await expect(scene).toHaveAccessibleName('Show the 8:30 nursing observation');
    await expect(breakfastImage).toBeVisible();
    await expect.poll(() => breakfastImage.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    await expect(laterImage).toBeHidden();
    await expect(at('scene-note')).toHaveText(early);
    await expect(at('interview')).toBeHidden();
    await scene.press('Enter');
    await expect(breakfastImage).toBeHidden();
    await expect(laterImage).toBeVisible();
    await expect.poll(() => laterImage.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
    await expect(at('scene-note')).toHaveText(late);
    await expect(scene).toHaveAccessibleName('Return to the 7:45 breakfast call');
    await scene.click();
    await expect(at('scene-note')).toHaveText(early);
    await scene.click();
    await card.getByRole('button', { name: 'First reply', exact: true }).click();
    for (const [key, account] of Object.entries(accounts)) {
      await test.step(account.title, async () => {
        const other = key === 'responsibility' ? accounts.incomplete : accounts.responsibility;
        await expect(card.locator(`[data-story="${key}"]`)).toHaveAttribute('aria-pressed', 'true');
        await expect(at('quote')).toHaveText(account.quote);
        await expect(at('next')).toBeHidden();
        await expect(compare).toBeHidden();

        await at('check').click();
        await expect(at('map-feedback')).toHaveText('Fill in both ends of the map before checking it.');
        await radio('before', other.before).check();
        await radio('after', other.after).check();
        await at('check').click();
        await expect(at('map-feedback')).toHaveText(account.beforeHint);
        await expect(at('next')).toBeHidden();
        await radio('before', account.before).check();
        await at('check').click();
        await expect(at('map-feedback')).toHaveText(account.afterHint);
        await expect(at('next')).toBeHidden();
        await radio('after', account.after).check();
        await at('check').click();
        await expect(at('map-feedback')).toHaveText('Your map matches this account. Choose what you would ask next.');
        await expect(at('next')).toBeVisible();
        await expect(at('exchange')).toBeHidden();
        await expect(compare).toBeHidden();

        for (const [question, [answer, reason, handoff]] of Object.entries(account.follow)) {
          const choice = card.getByRole('button', { name: questions[question], exact: true });
          await choice.click();
          await expect(choice).toHaveAttribute('aria-pressed', 'true');
          await expect(at('exchange')).toBeVisible();
          await expect(at('answer')).toHaveText(answer);
          await expect(at('reason')).toHaveText(reason);
          await expect(at('handoff')).toBeVisible();
          await expect(at('handoff')).toHaveText(handoff);
          if (key === 'responsibility') await expect(compare).toBeHidden();
        }
      });
      if (key === 'responsibility') {
        await card.getByRole('button', { name: questions.intake, exact: true }).click();
        await at('other').click();
      }
    }

    await compare.locator('summary').click();
    await expect(at('echo-responsibility')).toHaveText('When you asked about food and fluids, the patient said ' + accounts.responsibility.follow.intake[0]);
    await expect(at('echo-incomplete')).toHaveText('When you asked about help getting to breakfast, the patient said ' + accounts.incomplete.follow.support[0]);
    await at('other').click();
    await expect(at('handoff')).toHaveText(accounts.responsibility.follow.intake[2]);
    await radio('before', 'unfinished').check();
    await expect(compare).toBeHidden();
    await expect(compare).toHaveJSProperty('open', false);
    await expect(at('next')).toBeHidden();
    await expect(at('handoff')).toBeEmpty();
    await card.getByRole('button', { name: 'Alternate reply', exact: true }).click();
    await expect(at('handoff')).toBeVisible();
    await expect(at('handoff')).toHaveText(accounts.incomplete.follow.support[2]);
    await expect(compare).toBeHidden();
    await at('reset').click();
    await expect(scene).toBeFocused();
    await expect(at('scene-note')).toHaveText(early);
    await expect(at('interview')).toBeHidden();
    await expect(at('work')).toBeHidden();
    await expect(at('handoff')).toBeEmpty();
    await expect(compare).toBeHidden();
    await expect(card.locator('[aria-pressed="true"], input:checked')).toHaveCount(0);
    await scene.click();
    for (const key of Object.keys(accounts)) {
      await card.locator(`[data-story="${key}"]`).click();
      await expect(card.locator('input:checked')).toHaveCount(0);
      await expect(at('next')).toBeHidden();
    }
  });

  test('Which came first? ties the timeline, interpretation and rounds note to Alex’s selected history', async ({ page }) => {
    await page.goto('/?page=ddx.md&guideSection=4-manic-elevated-irritable');
    const heading = page.locator('.fd-article__body #guide-4-manic-elevated-irritable');
    await expect(heading).toContainText('4. Manic / elevated / irritable');
    const card = heading.locator('xpath=parent::section').locator('#alex-timing');
    await expect(card).toBeVisible();
    const at = id => card.locator('#at-' + id);
    const portrait = card.getByRole('img', { name: /Alex talks with a clinician over breakfast/i });
    await portrait.scrollIntoViewIfNeeded();
    await expect(portrait).toBeVisible();
    await expect.poll(() => portrait.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);

    const histories = [
      { timing: 'before', day: 'Sunday', other: 'after', otherDay: 'Wednesday',
        mismatch: 'a call that had already happened', interpretation: 'underlying mood episode' },
      { timing: 'after', day: 'Wednesday', other: 'before', otherDay: 'Sunday',
        mismatch: 'his sleep before the first dose', interpretation: 'possibility of a medication effect' },
    ];
    const followups = [
      { key: 'prior', words: 'earlier stretches of short sleep', otherWords: 'after those calls' },
      { key: 'course', words: 'how much he slept after those calls', otherWords: 'earlier stretches' },
    ];
    const evidence = at('evidence');
    const source = evidence.locator('a');
    await expect(at('place-before')).toBeDisabled();
    await expect(at('place-after')).toBeDisabled();
    await at('hear').click();
    for (const history of histories) {
      await test.step(history.day + ' callback', async () => {
        await expect(at('quote')).toContainText(history.day);
        await expect(at('map')).toHaveAttribute('data-placement', 'unknown');
        await expect(at('reasoning')).toBeHidden();
        await expect(at('next-step')).toBeHidden();
        await expect(at('note')).toBeEmpty();
        await expect(evidence).toBeHidden();
        await expect(evidence).toHaveJSProperty('open', false);
        await expect(card.locator('[aria-pressed="true"]')).toHaveCount(0);

        await at('place-' + history.other).click();
        await expect(at('placement-feedback')).toBeVisible();
        await expect(at('placement-feedback')).toContainText(history.day);
        await expect(at('reasoning')).toBeHidden();
        await at('place-' + history.timing).click();
        await expect(at('call-label')).toContainText(history.day);
        await expect(at('placement-feedback')).toBeHidden();
        await expect(at('map')).toHaveAttribute('data-placement', history.timing);
        for (const [choice, feedback] of [[history.other, history.mismatch], ['certain', 'when Alex called']]) {
          await at('reason-' + choice).click();
          await expect(at('reason-feedback')).toBeVisible();
          await expect(at('reason-feedback')).toContainText(feedback);
          await expect(at('next-step')).toBeHidden();
        }
        await at('reason-' + history.timing).click();
        await expect(at('reason-feedback')).toBeHidden();
        await expect(at('next-step')).toBeVisible();
        await expect(evidence).toBeHidden();
        for (const question of followups) {
          await at('check-' + question.key).click();
          await expect(at('note')).toBeVisible();
          await expect(at('note')).toContainText(history.day + ', ' + history.timing + ' Monday');
          await expect(at('note')).toContainText(history.interpretation);
          await expect(at('note')).toContainText(question.words);
          await expect(at('note')).not.toContainText(history.otherDay);
          await expect(at('note')).not.toContainText(question.otherWords);
        }
        await evidence.locator('summary').click();
        await expect(source).toBeVisible();
        await expect(source).toHaveAttribute('href', 'https://pubmed.ncbi.nlm.nih.gov/11799343/');
      });
      if (history.timing === 'before') await at('switch').click();
    }
    await at('restart').click();
    await expect(at('hear')).toBeFocused();
    await expect(at('callback')).toBeHidden();
    await expect(at('place-before')).toBeDisabled();
    await expect(at('place-after')).toBeDisabled();
    await expect(at('map')).toHaveAttribute('data-placement', 'unknown');
    await expect(at('reasoning')).toBeHidden();
    await expect(at('next-step')).toBeHidden();
    await expect(at('note')).toBeEmpty();
    await expect(evidence).toHaveJSProperty('open', false);
    await expect(card.locator('[aria-pressed="true"]')).toHaveCount(0);
  });

  test('follow-up study changes the denominator and separates cohort findings from individual decisions', async ({ page }) => {
    const card = await openActivity(page, 'evidence_inpatient.md', 'study-denominators', 'Follow-Up Interventions and Collaborative Care');
    const text = (label) => card.locator('[data-study-' + label + ']');
    const choose = (name, value) => card.locator('[data-study-' + name + '="' + value + '"]').press('Enter');
    const scale = card.getByRole('group', { name: 'Chart view' });
    const study = card.getByRole('link', { name: 'Read the 2018 study in JAMA Psychiatry' });
    await expect(text('count').first()).toContainText('36');
    await expect(text('total').first()).toBeHidden();
    await expect(text('result')).toBeHidden();
    for (const guess of ['more', 'same', 'base']) {
      await choose('pick', guess);
      await expect(card.locator('[data-study-answer]:visible')).toHaveAttribute('data-study-answer', guess);
      await expect(text('rate').nth(0)).toContainText('30');
      await expect(text('rate').nth(1)).toContainText('53');
      await expect(card.locator('.study-plot')).toBeFocused();
      await expect(text('debrief')).toBeHidden();
    }
    await scale.getByRole('button', { name: 'Original groups' }).click();
    await expect(text('total').nth(0)).toHaveText('out of 1,186');
    await expect(text('total').nth(1)).toHaveText('out of 454');
    await expect(text('rate').first()).toBeHidden();
    await scale.getByRole('button', { name: 'Per 1,000 patients' }).click();
    await expect(card.getByRole('meter').first()).toBeVisible();
    for (const claim of ['individual', 'call', 'cohort']) {
      await choose('claim', claim);
      await expect(card.locator('[data-study-reply]:visible')).toHaveAttribute('data-study-reply', claim);
      await expect(text('debrief')).toBeFocused();
      await expect(study).toBeHidden();
      await text('debrief').getByText('Check the primary study', { exact: true }).press('Enter');
      await expect(study).toHaveAttribute('href','https://pubmed.ncbi.nlm.nih.gov/29998307/');
    }
    await text('reset').click();
    await expect(text('controls')).toBeHidden();
    await expect(text('total').first()).toBeHidden();
    await expect(text('result')).toBeHidden();
    await expect(text('pick').first()).toBeFocused();
  });

  test('first evening link opens Leah’s discharge rehearsal', async ({ page }) => {
    await page.goto('/?page=suicide.md');
    const link = page.getByRole('link', { name: 'Rehearse the first evening home with Leah' });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page.getByRole('tabpanel')).toContainText('Make the safety plan usable at home');
    await expect(page.getByRole('tab', { selected: true })).toBeVisible();
  });

  test('perinatal accounts answer the same questions with distinct safety assessments', async ({ page }) => {
    const activity = await openActivity(page, 't_perinatal.md', 'vp-perinatal', 'Initial workup');
    await expect(activity.locator('.vp-safety')).toBeVisible();
    await expect(activity.locator('.vp-safety')).toContainText('get help now');
    const prompts = ['What was happening the last time', 'Who is with your baby now'];
    const accounts = [
      { name: 'Robin', replies: ['picture in my head', 'checking her crib'], assessments: ['intent to harm the infant', 'sister’s availability'] },
      { name: 'Morgan', replies: ['baby monitor spoke to me', 'take him away right now'], assessments: ['Emergency psychiatric and obstetric assessment', 'immediate risk'] },
    ];
    for (const account of accounts) {
      const chart = activity.locator('details[name="vp-perinatal-parent"]').filter({ has: page.locator('summary').filter({ hasText: 'Open ' + account.name }) });
      await toggleWithKeyboard(chart);
      await expect(activity.locator('details[name="vp-perinatal-parent"][open]')).toHaveCount(1);
      const questions = chart.locator('details[name="vp-perinatal-' + account.name.toLowerCase() + '-question"]');
      await expect(questions).toHaveCount(2);
      for (const [index, prompt] of prompts.entries()) {
        const question = questions.nth(index);
        await expect(question.locator(':scope > summary')).toContainText(prompt);
        await toggleWithKeyboard(question);
        await expect(question.locator(':scope > p').first()).toBeVisible();
        await expect(question.locator(':scope > p').first()).toContainText(account.replies[index]);
        const handoff = question.locator('.vp-handoff');
        await toggleWithKeyboard(handoff);
        await expect(handoff.locator('p')).toBeVisible();
        await expect(handoff.locator('p')).toContainText(account.assessments[index]);
      }
    }
    for (const turn of ['next', 'moment']) {
      const morgan = activity.locator('#vp-morgan-' + turn);
      const robin = activity.locator('#vp-robin-' + turn);
      if (!(await morgan.evaluate(node => node.open))) await toggleWithKeyboard(morgan);
      await morgan.locator('[data-vp-ask-other]').press('Enter');
      await expect(robin.locator(':scope > summary')).toBeFocused();
      await expect(robin.locator(':scope > p').first()).toBeVisible();
      await expect(robin.locator('.vp-handoff')).toHaveJSProperty('open', false);
      await robin.locator('[data-vp-ask-other]').press('Enter');
      await expect(morgan.locator(':scope > summary')).toBeFocused();
      await expect(morgan.locator(':scope > p').first()).toBeVisible();
    }

    const openBeforePrinting = await activity.locator('details').evaluateAll(items => items.map(item => item.open));
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await expect(activity.locator('details:not([open])')).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    expect(await activity.locator('details').evaluateAll(items => items.map(item => item.open))).toEqual(openBeforePrinting);
    await expect(activity.locator('details[name="vp-perinatal-parent"]')).toHaveCount(2);
  });
});

test.describe('Clinical field guide', () => {
  test('Noor’s dayroom check-in carries only her selected reply into rounds', async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo);
    await page.goto('/?page=brief_psychotherapy.md&guideSection=match-the-skill-to-the-mechanism');
    const mechanismSection = page.locator('#guide-match-the-skill-to-the-mechanism').locator('..');
    const dayroom = mechanismSection.locator('#noor-dayroom');
    const mechanismTable = mechanismSection.locator('table').filter({
      has: page.locator('th', { hasText: /^Likely mechanism$/ }),
    });
    const checkin = page.locator('#guide-what-the-student-does').locator('..').locator('#noor-checkin');
    const result = checkin.locator('[data-result]');
    const answer = checkin.locator('[data-answer]');
    const rounds = checkin.locator('details[data-rounds]');
    const sample = rounds.locator('[data-sample]');
    await expect(dayroom).toBeVisible();
    await expect(checkin).toHaveCount(1);
    await expect(dayroom.locator('button[data-place]')).toHaveCount(3);
    await expect(mechanismTable.and(dayroom.locator('xpath=following::table'))).toHaveCount(1);
    await expect(result).toBeHidden();

    const paths = [
      {
        place: 'window', account: 'We did see that little brown bird',
        questions: [
          ['meaning', 'enormous boots', 'We sat by the window after breakfast. Noor said she still felt low and went back to bed. The bird reminded her of her niece, and for a moment she wanted to call her.'],
          ['next', 'Come find me after breakfast tomorrow', 'Noor sat by the window with me and saw a bird. She still felt low afterward. She asked me to sit with her there after breakfast tomorrow and to leave the paper behind.'],
        ],
      },
      {
        place: 'lap', account: 'To the clock was plenty',
        questions: [
          ['meaning', 'nice to have company and not have to talk', 'Noor and I walked to the clock, where she wanted to stop. She still had a rough morning. What she liked was having someone beside her without having to make conversation.'],
          ['next', 'I’ll see how I feel then', 'Noor walked with me to the clock this morning. She said that was far enough and was glad I came along. She asked me to check in after breakfast tomorrow and will decide about another walk then.'],
        ],
      },
      {
        place: 'table', account: 'Didn’t draw a thing',
        questions: [
          ['meaning', 'The feet have to be yellow', 'Noor picked a yellow crayon and left when the chairs got noisy. She said the color made her smile because her niece always draws the feet in yellow.'],
          ['next', 'I could start with the feet', 'Noor picked up a yellow crayon and left when the chairs got noisy. She’d like to try the window seat after breakfast tomorrow. She thinks she might start by drawing the feet.'],
        ],
      },
    ];
    for (const path of paths) {
      const choice = dayroom.locator(`[data-place="${path.place}"]`);
      await choice.click();
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      await expect(dayroom.locator('[data-place][aria-pressed="true"]')).toHaveCount(1);
      await expect(result).toBeHidden();
      await expect(result).toBeEmpty();
      await expect(answer).toBeEmpty();
      await expect(sample).toBeEmpty();
      await checkin.locator('[data-check]').click();
      await expect(result).toBeVisible();
      await expect(result).toContainText(path.account);
      await expect(rounds).toBeHidden();
      for (const [question, reply, summary] of path.questions) {
        await checkin.locator(`[data-ask="${question}"]`).click();
        await expect(answer).toBeVisible();
        await expect(answer).toContainText(reply);
        await expect(sample).toBeHidden();
        await rounds.locator('summary').press('Enter');
        await expect(sample).toBeVisible();
        await expect(sample).toHaveText(summary);
      }
    }
    await expectHealthy(page);
  });

  test('OARS reflection follows the chosen ending and coaches the resident on the reply Ren gave', async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo);
    await page.goto('/?page=motivational_interviewing.md&guideSection=your-core-moves-oars');
    const card = page.locator('#last-words-on-rounds');
    const section = card.locator('xpath=ancestor::section[contains(@class,"sec-c") or contains(@class,"fd-guide-section")][1]');
    await expect(section.locator(':scope > h2')).toContainText('Your core moves — OARS');
    await expect(card).toBeVisible();
    const line = card.locator('[data-line]');
    const reply = card.locator('[data-reply-text]');
    const sample = card.locator('[data-note-copy]');
    const worked = card.locator('[data-note]');
    const clip = cue => card.locator('audio[data-ren-clip="' + cue + '"]');
    await expect(clip('REN-01')).toBeVisible();
    await expect(clip('REN-16')).toHaveCount(0);
    const cases = [
      { quote: 'Nobody ever asked', coach: ['Ask the question Ren was missing', 'You heard the discharge preference', 'Check where Ren wants to go next'], handoff: 'previous visits focused on the voices' },
      { quote: 'tell them I said yes', coach: ['Answer the concern about today’s rounds', 'Check the words you will carry into rounds', 'Check your understanding first'], handoff: 'clear on rounds that they have not agreed' },
      { quote: 'Could I be there', coach: ['Connect the past experience to this request', 'Carry the invitation forward', 'Make room for Ren on rounds'], handoff: 'join the discussion of alternatives' },
    ];
    await expect(card.locator('#lw-reply')).toBeHidden();
    for (const [ending, last] of [['weight', 'your jeans didn’t fit'], ['call', 'hear your sister again']]) {
      await card.locator('[data-order="' + ending + '"]').click();
      await expect(line).toContainText('You don’t want to go home on this medicine.');
      await expect(line).toContainText('hear your sister again');
      await expect(line).toContainText('your jeans didn’t fit');
      await expect(line.locator('.lw-accent')).toContainText(last);
      expect((await line.innerText()).endsWith(last + '.”')).toBe(true);
      await expect(reply).toBeEmpty();
      await card.locator('[data-reveal]').press('Enter');
      for (const current of cases) {
        const correction = current === cases[1];
        await expect(reply).toContainText(current.quote);
        await expect(clip('REN-05')).toHaveCount(correction ? 1 : 0);
        await expect(clip('REN-16')).toHaveCount(0);
        await expect(card.locator('[data-coach]')).toBeHidden();
        await expect(worked).toBeHidden();
        for (const [i, move] of ['evoke','repair','plan'].entries()) {
          await card.locator('[data-move="' + move + '"]').click();
          await expect(card.locator('[data-coach] h6')).toHaveText(current.coach[i]);
          await expect(clip('REN-09')).toHaveCount(move === 'repair' ? 1 : 0);
          await expect(clip('REN-16')).toHaveCount(correction && move === 'repair' ? 1 : 0);
          await expect(sample).toBeEmpty();
          await worked.locator('summary').press('Enter');
          await expect(sample).toBeVisible();
          await expect(sample).toContainText(current.handoff);
          for (const other of cases.filter(item => item !== current)) await expect(sample).not.toContainText(other.handoff);
        }
        await card.locator('[data-another]').click();
        await expect(sample).toBeEmpty();
      }
    }
    await card.locator('[data-reset]').click();
    await expect(card.locator('[data-order=weight]')).toBeFocused();
    await expect(line).toHaveText('Pick an ending to build your reflection.');
    await expect(card.locator('#lw-reply')).toBeHidden();
    await expectHealthy(page);
  });

  for (const viewport of [DESKTOP, PHONE]) {
    test(`resource aliases and dated titles arrive honestly when no passage matches at ${viewport.width}px`, async ({ page }, testInfo) => {
      const resident = isResidentProject(testInfo.project.name);
      const cases = [
        ['ask family for collateral', 'collateral_workflow.md'],
        [`First-Episode Psychosis [Sep 7] — ${resident ? 'Resident' : 'MS3'}?`, `cotw_20260907_fep_${resident ? 'res' : 'ms3'}.md`],
      ];
      await page.setViewportSize(viewport);
      await seedApp(page, testInfo);
      for (const [query, ref] of cases) {
        await page.goto('/');
        await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
        await page.getByRole('textbox', { name: 'Search resources', exact: true }).fill(query);
        const result = page.locator(`.fd-result[data-fd-open="${ref}"]`);
        // A partial source excerpt may arrive after the resource is already selectable.
        await expect(result.locator('.fd-result__excerpt')).toBeVisible();
        await result.press('Enter');
        await expect(page.locator('.fd-reader--guide')).toBeVisible();
        await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', ref);
        expect(new URL(page.url()).searchParams.get('guideFind')).toBe(query);
        await expect(page.locator('.fd-guide-arrival')).toContainText('No matching passage in this guide.');
        await expect(page.getByRole('button', { name: 'Go to matching passage', exact: true })).toHaveCount(0);
        await expect(page.locator('.fd-guide-match')).toHaveCount(0);
        await expect(page.locator('.fd-article__h1')).toBeVisible();
        if (viewport === PHONE) await page.locator('.fd-guide-contents > summary').click();
        await expect(page.getByRole('navigation', { name: 'On this page', exact: true })).toBeVisible();
        await expectHealthy(page);
      }
    });
  }

  test('global search hands a literal phrase to the guide and clears it for a practice tool', async ({ page }, testInfo) => {
    await seedApp(page, testInfo);
    await page.goto('/');
    await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
    await page.getByRole('textbox', { name: 'Search resources', exact: true }).fill('change talk');
    await page.locator('.fd-result[data-fd-open="motivational_interviewing.md"]').press('Enter');
    await expect(page.locator('.fd-reader--guide')).toBeVisible();
    const match = page.locator('.fd-guide-match');
    await expect(match).toHaveCount(1);
    await expect(match).toContainText(/change talk/i);
    await expect(match).toBeFocused();
    await expect(match).toBeInViewport();
    await page.locator('.fd-reader [data-fd-open="communication-practice.html"]').first().click();
    await expect(page.locator('.fd-article__body iframe')).toBeVisible();
    const url = new URL(page.url());
    expect(url.searchParams.has('guideFind')).toBe(false);
    expect(url.searchParams.has('guideSection')).toBe(false);
    await page.getByRole('button', { name: 'Return to guide', exact: true }).click();
    await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', 'motivational_interviewing.md');
    await expect(page.getByLabel('Find in this guide', { exact: true })).toHaveValue('change talk');
    expect(new URL(page.url()).searchParams.get('guideFind')).toBe('change talk');
    await page.reload();
    await expect(page.getByLabel('Find in this guide', { exact: true })).toHaveValue('change talk');
    await expect(page.locator('.fd-guide-match')).toContainText(/change talk/i);
    await expectHealthy(page);
  });

  test('preserves the served teaching text, headings, table, references, links, and crisis context', async ({ page }, testInfo) => {
    await openClinicalGuide(page, testInfo);
    const source = await guideSourceInventory(page);
    const actual = await guideRenderedInventory(page);
    expect(source.headings.length).toBeGreaterThan(5);
    expect(source.rows.length).toBeGreaterThan(3);
    expect(source.references.length).toBeGreaterThan(15);
    expect(source.crisis.length).toBeGreaterThan(0);
    expect(actual.headings).toEqual(source.headings);
    expect(actual.headers).toEqual(source.headers);
    expect(actual.rows).toEqual(source.rows);
    expect(actual.references).toEqual(source.references);
    expect(actual.crisis).toEqual(source.crisis);
    for (const block of source.blocks) expect(actual.blocks).toContain(block);
    for (const link of source.links) expect(actual.links).toContainEqual(link);
    expect(await page.evaluate(() => {
      const title = document.querySelector('.fd-article__h1');
      const margin = document.querySelector('.fd-guide-margin');
      return Boolean(title.compareDocumentPosition(margin) & Node.DOCUMENT_POSITION_FOLLOWING);
    })).toBe(true);
    await expect(page.locator('.fd-article__body .sec-c')).toHaveCount(0);
    await expect(page.locator('.fd-article__body blockquote').filter({ has: page.locator('.crisis-block-hook') })).toBeVisible();
    const navLinks = page.getByRole('navigation', { name: 'On this page', exact: true }).getByRole('link');
    await expect(navLinks).toHaveCount(source.headings.length);
    await expectHealthy(page);
  });

  test('arrives at a real passage from a query and finds another passage by keyboard', async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openClinicalGuide(page, testInfo, '&guideFind=behavioral%20activation');
    const arrival = page.locator('.fd-guide-match').first();
    await expect(arrival).toBeVisible();
    await expect(arrival).toContainText(/behavioral[\s-]+activation/i);
    await expect(arrival).toBeInViewport();
    await expect(arrival).toBeFocused();
    const input = page.getByLabel('Find in this guide', { exact: true });
    await input.fill('Listening is not disclosing');
    await page.getByRole('button', { name: 'Find passages', exact: true }).click();
    const result = page.locator('.fd-guide-results').locator('a, button').first();
    await expect(result).toBeVisible();
    await result.focus();
    await result.press('Enter');
    const match = page.locator('.fd-guide-match').filter({ hasText: 'Listening is not disclosing' }).first();
    await expect(match).toBeVisible();
    await expect(match).toBeInViewport();
    expect(await page.evaluate(() => {
      const active = document.activeElement;
      return active.classList.contains('fd-guide-match')
        || active.matches('h2[id^="guide-"]')
        || Boolean(active.closest('.fd-guide-match'));
    })).toBe(true);
    expect(await page.locator('.fd-reader').evaluate(el => getComputedStyle(el).animationName)).toBe('none');
    await expectHealthy(page);
  });

  test('a passage arrival keeps a pending high-risk review warning in focus', async ({ page }, testInfo) => {
    // Synthetic transport fixture only: the actual attestation ledger is never edited. It
    // exercises the focus priority even when every placed teaching page is currently reviewed.
    // The ledger is served immediately so the fixture itself adds no latency. The focus-take no
    // longer depends on that: since takePendingHighFocus() in spa_index.html, the warning is
    // focused whichever lands second — governance.json or the release of the startup gate's
    // `inert` (which silently refuses focus while it is closed). governance-warnings.spec.js
    // covers the gate-second order against the real ledger.
    const response = await requestGetWithRetry(page.request, '/governance.json');
    const ledger = await response.json();
    ledger.items[GUIDE_REF] = {
      ...ledger.items[GUIDE_REF], status: 'pending', riskLevel: 'high',
    };
    await page.route('**/governance.json', route => route.fulfill({ json: ledger }));
    await seedApp(page, testInfo, { state: { tab: 'library' } });
    await page.goto(`${GUIDE_URL}&guideFind=behavioral%20activation`);
    const warning = page.locator(':is(.fd-article, .fd-guide-header, .fd-article__head, .fd-article__body) > .governance-notice.pending-high');
    await expect(page.locator('.fd-reader--guide')).toBeVisible();
    await expect(warning).toHaveCount(1);
    await expect(warning).toContainText('Pending faculty review');
    await expect(warning).toBeFocused();
    await expect(warning).toBeInViewport();
    await page.getByRole('button', { name: 'Go to matching passage', exact: true }).click();
    await expect(page.locator('.fd-guide-match').first()).toBeInViewport();
    await expect(warning).toHaveCount(1);
    await expectHealthy(page);
  });

  test('section navigation has a stable URL, visible focus, and reveals a collapsed section', async ({ page }, testInfo) => {
    await seedApp(page, testInfo, { state: { tab: 'library' } });
    await page.goto('/?page=doc_oral.md');
    const nav = page.getByRole('navigation', { name: 'On this page', exact: true });
    await expect(nav).toBeVisible();
    const section = page.locator('.fd-article__body .sec-c').filter({ has: page.locator('table') }).first();
    const heading = section.locator('h2').first();
    const id = await heading.getAttribute('id');
    expect(id).toMatch(/^guide-.+/);
    await section.locator('.sec-h button').click();
    await expect(section.locator('.sec-h button')).toHaveAttribute('aria-expanded', 'false');
    const link = nav.getByRole('link').filter({ hasText: (await heading.innerText()).replace(/^\s*▸\s*/, '') });
    await expect(link).toHaveCount(1);
    const href = await link.getAttribute('href');
    expect(new URL(href, page.url()).searchParams.get('page')).toBe('doc_oral.md');
    expect(new URL(href, page.url()).searchParams.get('guideSection')).toBe(id.slice('guide-'.length));
    await link.focus();
    // A scripted focus after the pointer-operated disclosure does not activate :focus-visible.
    // Exercise actual keyboard modality before checking the user's focus indicator.
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(link).toBeFocused();
    expect(await link.evaluate(el => {
      const style = getComputedStyle(el);
      return (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0)
        || style.boxShadow !== 'none';
    })).toBe(true);
    await link.press('Enter');
    await expect(section.locator('.sec-h button')).toHaveAttribute('aria-expanded', 'true');
    await expect(section.locator('table')).toBeVisible();
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
    await expect(link).toHaveAttribute('aria-current', 'location');
    expect(new URL(page.url()).searchParams.get('guideSection')).toBe(id.slice('guide-'.length));
    const passageRoute = page.url();
    const tableViewport = section.locator('.table-scroll-viewport').first();
    await tableViewport.focus();
    await tableViewport.press('ArrowRight');
    expect(page.url()).toBe(passageRoute);
    await page.reload();
    await expect(page.locator(`#${id}`)).toBeInViewport();
    await expectHealthy(page);
  });

  for (const title of ['Assessment', 'Guide to assessment', 'Guide guide to assessment']) {
    test(`section bookmark survives practice, return, and reload: ${title}`, async ({ page }, testInfo) => {
      // Exercise headings absent from today's corpus without modifying clinical source files.
      // The route remains intercepted on reload, so the real reader regenerates the same ID.
      await page.route(`**/content/${GUIDE_REF}*`, async route => {
        const response = await routeFetchWithRetry(route);
        await route.fulfill({ response, body: `${await response.text()}\n\n## ${title}\n\nBookmark regression fixture.\n` });
      });
      await openClinicalGuide(page, testInfo);
      const link = page.getByRole('navigation', { name: 'On this page', exact: true })
        .getByRole('link', { name: title, exact: true });
      const id = await link.getAttribute('data-guide-section');
      expect(id).toBe(`guide-${title.toLowerCase().replaceAll(' ', '-')}`);
      await link.click();
      const section = new URL(page.url()).searchParams.get('guideSection');
      expect(section).toBe(id.slice('guide-'.length));
      await page.locator('.fd-reader [data-fd-open$=".html"]').first().click();
      await expect(page.locator('.fd-article__body iframe')).toBeVisible();
      expect(new URL(page.url()).searchParams.has('guideSection')).toBe(false);
      await page.getByRole('button', { name: 'Return to guide', exact: true }).click();
      await expect(page.locator('.fd-reader--guide')).toBeVisible();
      await expect.poll(() => new URL(page.url()).searchParams.get('guideSection')).toBe(section);
      await page.reload();
      await expect(page.locator('.fd-guide-arrival')).toContainText(`Opened at “${title}”.`);
      await expect(page.locator(`#${id}`)).toBeFocused();
      await expect(page.locator(`#${id}`)).toBeInViewport();
      await expectHealthy(page);
    });
  }

  test('the Anxiety bedside case keeps both clues and the resident question behind one reveal', async ({ page }, testInfo) => {
    const ref = 't_anxiety.md';
    await page.setViewportSize({ width: 390, height: 844 });
    await seedApp(page, testInfo, { state: { tab: 'library' } });
    await pinGovernance(page, ref, { status: 'pending', riskLevel: 'high' });
    await page.goto(`/?page=${ref}`);

    const header = page.locator('.fd-guide-header');
    const bedside = header.locator('.fd-article__h1 ~ .fd-bedside-case');
    await expect(header.locator('.governance-notice.pending-high ~ .fd-article__h1')).toBeVisible();
    await expect(bedside.locator('figcaption')).toContainText('What’s behind the pacing?');
    await expect(bedside.locator('img')).toBeVisible();
    expect(await bedside.locator('img').evaluate(async img => { await img.decode(); return img.naturalWidth; })).toBeGreaterThan(0);
    await expect(bedside.locator('.fd-bedside-case__prompt + details')).toHaveCount(1);
    const prompt = bedside.getByText('What would you ask the patient first?', { exact: false });
    await expect(prompt).toBeVisible();

    const reveal = bedside.locator('.fd-bedside-case__prompt + details > summary');
    const hidden = [bedside.getByText('I feel like I have to keep moving.', { exact: false }),
      bedside.getByText('The antipsychotic dose was increased yesterday.'), bedside.getByText('Resident follow-up')];
    for (const text of hidden) await expect(text).toBeHidden();
    await reveal.click();
    for (const text of hidden) await expect(text).toBeVisible();
    await expect(bedside.getByText('What moves up your differential?', { exact: false })).toBeVisible();
    const model = bedside.getByText('An urge to keep moving that starts', {exact: false});
    await expect(model).toBeHidden();
    await bedside.getByText('Compare with this page’s approach', {exact: true}).click();
    await expect(model).toBeVisible();
    await reveal.press('Enter');
    for (const text of hidden) await expect(text).toBeHidden();
    await expect(prompt).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    for (const text of hidden) await expect(text).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    for (const text of hidden) await expect(text).toBeHidden();
    await expect(page.locator('.fd-guide-contents > summary')).toBeVisible();
  });

  async function openDeliriumShift(page, testInfo) {
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo, { state: { tab: 'library' } });
    await pinGovernance(page, 'delirium.md', { status: 'pending', riskLevel: 'high' });
    await page.goto('/?page=delirium.md');
    await expect(page.locator('.fd-reader--guide .governance-notice.pending-high').first()).toBeVisible();
    const root = page.locator('#delirium-shift');
    await expect(root).toBeVisible();
    return {
      root,
      time: key => root.locator(`[data-shift-time="${key}"]`),
      choice: key => root.locator(`[data-shift-choice="${key}"]`),
      encounter: root.locator('#delirium-shift-encounter'),
      feedback: root.locator('[data-shift-feedback]'),
      comparison: root.locator('details[data-shift-comparison]'),
      patterns: root.locator('[data-shift-patterns]'),
      followup: page.locator('details#delirium-shift-followup'),
      draft: page.locator('#delirium-shift-draft'),
      worked: page.locator('details[data-shift-worked]'),
    };
  }

  test('Delirium shift separates quiet movement from attention and reveals comparison after a choice', async ({ page }, testInfo) => {
    const shift = await openDeliriumShift(page, testInfo);
    const { root, time, choice, encounter, feedback, comparison, patterns, followup } = shift;
    await expect(root.locator('[data-shift-time]')).toHaveCount(3);
    await expect(time('afternoon')).toHaveAttribute('aria-pressed', 'true');
    await expect(encounter).toContainText('Drifts asleep mid-sentence; needs repeated prompts to re-engage.');
    await expect(feedback).toBeHidden();
    await expect(comparison).toBeHidden();
    await expect(comparison).not.toHaveAttribute('open');
    await expect(patterns).toBeHidden();
    await expect(followup).not.toHaveAttribute('open');
    expect(await root.evaluate(node => node.closest('.fd-guide-section')?.querySelector('.fd-guide-lead')?.textContent))
      .toMatch(/^How it presents on the unit/);
    expect(await followup.evaluate(node => node.closest('.fd-guide-section')?.querySelector('.fd-guide-lead')?.textContent))
      .toMatch(/^Recognize and screen/);

    // A guide search must not pre-open a gated answer and expose it when a choice is made.
    const find = await openGuideFinder(page);
    await find.getByRole('searchbox').fill('diagnostic score');
    await find.getByRole('button', { name: 'Find passages' }).click();
    await expect(comparison).not.toHaveAttribute('open');

    const scene = encounter.locator('img');
    const sceneAlts = new Set();
    for (const [key, observation] of [
      ['morning', 'Follows this brief exchange.'],
      ['midday', 'Loses the thread of a short conversation.'],
      ['afternoon', 'Drifts asleep mid-sentence; needs repeated prompts to re-engage.'],
    ]) {
      await time(key).focus();
      await time(key).press('Enter');
      await expect(time(key)).toHaveAttribute('aria-pressed', 'true');
      await expect(root.locator('[data-shift-time][aria-pressed="true"]')).toHaveCount(1);
      await expect(encounter).toContainText(observation);
      await expect(scene).toBeVisible();
      expect(await scene.evaluate(async img => { await img.decode(); return img.naturalWidth; })).toBeGreaterThan(0);
      const alt = await scene.getAttribute('alt');
      expect(alt).toBeTruthy();
      sceneAlts.add(alt);
      await expect(feedback).toBeHidden();
      await expect(comparison).toBeHidden();
    }
    expect(sceneAlts.size, 'each selected time describes its own patient scene').toBe(3);

    await time('midday').press('Enter');
    await choice('quiet').press('Enter');
    await expect(choice('quiet')).toHaveAttribute('aria-pressed', 'true');
    await expect(time('afternoon')).toHaveAttribute('aria-pressed', 'true');
    await expect(feedback).toBeVisible();
    await expect(feedback).toContainText('That describes his movement. What changed in his engagement?');
    await expect(feedback).toContainText('prompt bedside reassessment');
    await expect(comparison).toBeVisible();
    await expect(comparison).not.toHaveAttribute('open');
    await expect(patterns).toBeHidden();
    await openGuideFinder(page);
    await find.getByRole('button', { name: 'Find passages' }).click();
    await expect(comparison).not.toHaveAttribute('open');

    await choice('attention').press('Space');
    await expect(choice('attention')).toHaveAttribute('aria-pressed', 'true');
    await expect(root.locator('[data-shift-choice][aria-pressed="true"]')).toHaveCount(1);
    await expect(feedback).toContainText('Lead with the change in attention and wakefulness.');
    await expect(feedback).toContainText('prompt bedside reassessment');
    await expect(comparison).not.toHaveAttribute('open');
    await comparison.locator(':scope > summary').press('Enter');
    await expect(patterns).toBeVisible();
    await comparison.locator(':scope > summary').press('Enter');
    await expect(patterns).toBeHidden();
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      expect(await root.evaluate(el => el.scrollWidth <= el.clientWidth + 1), `case fits ${width}px`).toBe(true);
      expect(await followup.evaluate(el => el.scrollWidth <= el.clientWidth + 1), `follow-up fits ${width}px`).toBe(true);
    }
    await expectHealthy(page);
  });

  test('Delirium shift preserves independent follow-up during reading changes and clears it on reset or a new visit', async ({ page }, testInfo) => {
    const { root, time, choice, feedback, comparison, followup, draft, worked } = await openDeliriumShift(page, testInfo);
    const workedBody = worked.locator(':scope > :not(summary)').first();
    await expect(draft).toBeHidden();
    await expect(worked.locator(':scope > summary')).toBeHidden();
    await followup.locator(':scope > summary').press('Enter');
    await expect(draft).toBeVisible();
    await draft.fill('Synthetic handoff: new drowsiness and difficulty staying engaged.');
    await expect(workedBody).toBeHidden();
    await worked.locator(':scope > summary').press('Enter');
    await expect(workedBody).toBeVisible();
    await expect(feedback).toBeHidden();
    await expect(comparison).toBeHidden();
    await expect(root.locator('[data-shift-choice][aria-pressed="true"]')).toHaveCount(0);

    await choice('attention').click();
    await comparison.locator(':scope > summary').click();
    await time('midday').click();
    const selectedFeedback = await feedback.innerText();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await settings.getByRole('group', { name: 'Reading text size', exact: true })
      .getByRole('button', { name: 'Largest', exact: true }).click();
    await settings.getByRole('button', { name: 'Close side sheet', exact: true }).click();
    await expect(draft).toHaveValue('Synthetic handoff: new drowsiness and difficulty staying engaged.');
    await expect(choice('attention')).toHaveAttribute('aria-pressed', 'true');
    await expect(time('midday')).toHaveAttribute('aria-pressed', 'true');
    await expect(feedback).toHaveText(selectedFeedback, { useInnerText: true });
    await expect(comparison).toHaveAttribute('open', '');
    await expect(followup).toHaveAttribute('open', '');
    await expect(workedBody).toBeVisible();
    expect(await root.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await followup.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

    await root.locator('[data-shift-reset]').click();
    await expect(time('afternoon')).toBeFocused();
    await expect(time('afternoon')).toHaveAttribute('aria-pressed', 'true');
    await expect(root.locator('[data-shift-choice][aria-pressed="true"]')).toHaveCount(0);
    await expect(feedback).toBeHidden();
    await expect(comparison).toBeHidden();
    await expect(comparison).not.toHaveAttribute('open');
    await expect(followup).not.toHaveAttribute('open');
    await expect(worked).not.toHaveAttribute('open');
    await expect(draft).toHaveValue('');

    await choice('quiet').click();
    await time('morning').click();
    await followup.locator(':scope > summary').click();
    await draft.fill('Synthetic draft that must not persist to the next visit.');
    await worked.locator(':scope > summary').click();
    // Keep app storage intact so an accidentally persisted answer or draft cannot be masked.
    await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
    await page.goto('/?page=orientation.md');
    await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', 'orientation.md');
    await page.goto('/?page=delirium.md');
    await expect(root).toBeVisible();
    await expect(time('afternoon')).toHaveAttribute('aria-pressed', 'true');
    await expect(root.locator('[data-shift-choice][aria-pressed="true"]')).toHaveCount(0);
    await expect(feedback).toBeHidden();
    await expect(comparison).toBeHidden();
    await expect(followup).not.toHaveAttribute('open');
    await expect(worked).not.toHaveAttribute('open');
    await expect(draft).toHaveValue('');
    await expectHealthy(page);
  });

  test('Delirium shift printing restores disclosures without answering or unlocking comparison', async ({ page }, testInfo) => {
    const { root, time, choice, feedback, comparison, patterns, followup, draft, worked } = await openDeliriumShift(page, testInfo);
    const printEvent = name => page.evaluate(async eventName => {
      window.dispatchEvent(new Event(eventName));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }, name);

    await time('morning').click();
    await printEvent('beforeprint');
    await expect(root.locator('[data-shift-choice][aria-pressed="true"]')).toHaveCount(0);
    await expect(feedback).toBeHidden();
    await printEvent('afterprint');
    await expect(time('morning')).toHaveAttribute('aria-pressed', 'true');
    await expect(root.locator('[data-shift-choice][aria-pressed="true"]')).toHaveCount(0);
    await expect(feedback).toBeHidden();
    await expect(comparison).toBeHidden();
    await expect(comparison).not.toHaveAttribute('open');
    await expect(patterns).toBeHidden();
    await expect(followup).not.toHaveAttribute('open');
    await expect(worked).not.toHaveAttribute('open');
    await expect(draft).toHaveValue('');

    await choice('attention').click();
    await followup.locator(':scope > summary').click();
    await draft.fill('Synthetic print-state draft.');
    await worked.locator(':scope > summary').click();
    const selectedFeedback = await feedback.innerText();
    await printEvent('beforeprint');
    await printEvent('afterprint');
    await expect(choice('attention')).toHaveAttribute('aria-pressed', 'true');
    await expect(feedback).toHaveText(selectedFeedback, { useInnerText: true });
    await expect(comparison).toBeVisible();
    await expect(comparison).not.toHaveAttribute('open');
    await expect(patterns).toBeHidden();
    await expect(followup).toHaveAttribute('open', '');
    await expect(worked).toHaveAttribute('open', '');
    await expect(draft).toHaveValue('Synthetic print-state draft.');
    await expectHealthy(page);
  });

  const referralSources = ['weight', 'symptoms', 'vitals'];
  const referralSubsets = [[], ['weight'], ['symptoms'], ['vitals'], ['weight', 'symptoms'],
    ['weight', 'vitals'], ['symptoms', 'vitals'], referralSources];

  // Match either wording of each finding. The complete case shortens the two supporting findings.
  const referralFacts = {
    weight: ['Their weight fell from 69 to 61 kg in eight weeks.', 'They lost 8 kg in eight weeks.'],
    symptoms: ['Their vision went dark on standing this morning and they had to sit down.', 'They nearly fainted on standing.'],
    vitals: ['On standing, their blood pressure fell from 104/66 to 82/52 and their pulse rose from 54 to 94.',
      'Standing BP was 82/52 with a pulse of 94.'],
  };

  async function checkReferral(page, reviewed) {
    const root = page.locator('#referral-call');
    const sources = root.locator('details[data-referral-source]');
    const source = key => root.locator(`details[data-referral-source="${key}"]`);
    const lead = key => root.locator(`button[data-referral-lead="${key}"]`);
    const line = root.locator('[data-referral-line]');
    const call = root.locator('details[data-referral-call] > summary');
    const worked = root.locator('details[data-referral-worked] > summary');

    await expect(root).toBeVisible();
    await expect(sources).toHaveCount(3);
    await expect(root.locator('details[open]')).toHaveCount(0);
    await expect(line).toBeHidden();
    expect(await root.evaluate(node => {
      const sections = [...node.closest('.fd-article__body').querySelectorAll('.fd-guide-lead,h2,.sec-h')];
      const before = sections.find(s => s.textContent.trim().startsWith('Medical instability'));
      const after = sections.find(s => s.textContent.trim().startsWith('Refeeding syndrome'));
      const precedes = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      return Boolean(before && after && precedes(before, node) && precedes(node, after));
    }), 'the exercise follows medical instability and precedes refeeding').toBe(true);

    await call.click();
    await expect(line).toBeHidden();
    await worked.press('Enter');
    await expect(line).toBeVisible();
    const baseline = await line.innerText();
    expect(baseline).toContain('I have one weight of 61 kg.');
    const assertFindings = (sample, chosen) => {
      const match = sample.match(/^“Robin, 26, was referred for restrictive intake\. (.+) Can we assess medical stability together now\?”$/);
      expect(match, sample).toBeTruthy();
      if (!reviewed.length) {
        expect(match[1]).toBe('I have one weight of 61 kg.');
        return;
      }
      const sentences = match[1].split(/(?<=\.) /);
      const findings = sentences.map(sentence => referralSources.find(key => referralFacts[key].includes(sentence)));
      expect([...findings].sort(), sample).toEqual([...reviewed].sort());
      if (chosen) expect(findings[0], sample).toBe(chosen);
    };

    for (const key of reviewed) await source(key).locator('summary').click();
    assertFindings(await line.innerText());
    for (const key of reviewed) {
      await lead(key).click();
      await expect(lead(key)).toHaveAttribute('aria-pressed', 'true');
      await expect(root.locator('[data-referral-lead][aria-pressed="true"]')).toHaveCount(1);
      assertFindings(await line.innerText(), key);
    }
    const selectedSample = await line.innerText();
    for (const key of reviewed) await source(key).locator('summary').press('Enter');
    await expect(root.locator('details[data-referral-source][open]')).toHaveCount(0);
    await expect(line).toHaveText(selectedSample);

    // Print may expand disclosures. Those programmatic changes must never count as learner review.
    await page.emulateMedia({ media: 'print' });
    await page.evaluate(async () => {
      window.dispatchEvent(new Event('beforeprint'));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await expect(line).toHaveText(selectedSample);
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await page.emulateMedia({ media: 'screen' });
    await expect(root.locator('details[data-referral-source][open]')).toHaveCount(0);
    await expect(line).toBeVisible();
    await expect(line).toHaveText(selectedSample);
    expect(await root.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  }

  for (const reviewed of referralSubsets) {
    test(`Eating Disorders referral call uses only reviewed sources (${reviewed.join(', ') || 'none'})`, async ({ page }, testInfo) => {
      const ref = 't_eating.md';
      await page.setViewportSize(PHONE);
      await seedApp(page, testInfo);
      await pinGovernance(page, ref, { status: 'pending', riskLevel: 'high' });
      await page.goto(`/?page=${ref}`);
      await checkReferral(page, reviewed);

      // Preserve ordinary app storage across this reload so a mistakenly saved answer would surface.
      if (reviewed.length === referralSources.length) {
        await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
        await page.reload();
        await checkReferral(page, []);
        const find = await openGuideFinder(page);
        await find.getByRole('searchbox').fill('104/66');
        await find.getByRole('button', { name: 'Find passages' }).click();
        await expect(page.locator('#referral-call [data-referral-source="vitals"]')).toHaveAttribute('open', '');
        await expect(page.locator('[data-referral-line]')).toContainText(referralFacts.vitals[0]);
      }
    });
  }

  test('Sleep case keeps observations in their sections and ties the formulation to the opened sources and first step', async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo);
    await pinGovernance(page, 't_sleep.md', { status: 'pending', riskLevel: 'moderate' });
    await page.goto('/?page=t_sleep.md&guideSection=initial-workup');
    const workup = page.locator('#sleep-workup');
    const plan = page.locator('#sleep-plan');
    const followup = page.locator('#sleep-followup');
    const worked = followup.locator('[data-worked]');
    const note = worked.locator('[data-note]');
    for (const [block, section] of [[workup, 'Initial workup'], [plan, 'Acute inpatient management'], [followup, 'What the student does']]) {
      await expect(block.locator('xpath=ancestor::section[contains(@class,"fd-guide-section")][1]').locator('> .fd-guide-lead')).toContainText(section);
    }
    const ask = source => workup.locator('[data-source="' + source + '"]').click();
    const choose = priority => plan.locator('[data-priority="' + priority + '"]').click();
    const compare = async () => {
      await expect(note).toBeEmpty();
      expect(await worked.evaluate(el => el.open)).toBe(false);
      await worked.locator('> summary').press('Enter');
      await expect(note).toBeVisible();
    };
    await ask('nurse');
    await expect(workup.locator('[data-track=nurse] .sn-marker')).toHaveCount(3);
    await expect(workup.locator('[data-track=patient] .sn-marker')).toHaveCount(0);
    await followup.locator('> summary').click();
    // Expanding disclosures for print must not generate an answer.
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await expect(note).toBeEmpty();
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await compare();
    await expect(note).toContainText('From the nursing record');
    await expect(note).not.toContainText('lying awake worrying');
    await expect(note).not.toContainText('breathing pauses');
    await expect(note).toContainText('not yet selected');
    await choose('care');
    await compare();
    await expect(note).toContainText('coordinating nonurgent care');
    await ask('home');
    await expect(workup.locator('.sn-marker')).toHaveCount(3);
    await compare();
    await expect(note).toContainText('breathing pauses');
    await expect(note).not.toContainText('lying awake worrying');
    await choose('contributors');
    await compare();
    await expect(note).toContainText('My first step is to ask more');
    await expect(note).not.toContainText('coordinating nonurgent care');
    await ask('patient');
    await compare();
    await expect(note).toContainText('lying awake worrying');
    await expect(note).toContainText('breathing pauses');
    await expect(note).toContainText('From the nursing record');
    await expect(worked.locator('[data-coverage]')).toContainText('3 of 3');
    await workup.locator('[data-reset]').click();
    await expect(note).toBeEmpty();
    await expect(workup.locator('.sn-marker')).toHaveCount(0);
    await expect(plan.locator('[aria-pressed=true]')).toHaveCount(0);
    await expect(workup.locator('[data-source=patient]')).toBeFocused();
    await followup.locator('> summary').click();
    await compare();
    await expect(note).not.toContainText('From Nora:');
    await expect(note).not.toContainText('From the nursing record');
    await expect(note).not.toContainText('breathing pauses');
    await expect(worked.locator('[data-coverage]')).toContainText('0 of 3');
    await page.setViewportSize({ width: 320, height: 800 });
    await page.locator('.fd-reader').evaluate(el => el.style.setProperty('--fd-reading-scale', '2'));
    const clockRow = workup.locator('.sn-clockrow');
    expect(await clockRow.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expectHealthy(page);
  });

  async function openPersonalityCrisis(page, testInfo) {
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo);
    await pinGovernance(page, 't_personality.md', { status: 'pending', riskLevel: 'high' });
    await page.goto('/?page=t_personality.md&guideSection=initial-workup');
    const card = page.locator('#personality-crisis');
    await expect(card).toBeVisible();
    return { card, plan: page.locator('#personality-response'), follow: page.locator('#personality-followup') };
  }

  test('Personality crisis map keeps the three teaching moments in their requested sections', async ({ page }, testInfo) => {
    const { card, plan, follow } = await openPersonalityCrisis(page, testInfo);
    for (const [block, section] of [[card, 'Initial workup'], [plan, 'Acute inpatient management'], [follow, 'What the student does']]) {
      const lead = block.locator('xpath=ancestor::section[contains(@class,"fd-guide-section")][1]').locator('> .fd-guide-lead');
      await expect(lead).toContainText(section);
    }
    await expect(card.locator('[data-personality-node="meaning"]')).toContainText('Not yet asked.');
    await expect(card.locator('[data-personality-answer]')).toBeHidden();
    await expect(plan.locator('[data-personality-plan-body]')).toBeEmpty();
    expect(await follow.evaluate(el => el.open)).toBe(false);
    expect(await card.locator('img').evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);
    await expect(page.locator('.fd-reader [role="alert"]').filter({ hasText: /faculty review/i })).toHaveCount(1);
    await expectHealthy(page);
  });

  test('Personality crisis map uses explicit inquiry and a visit-only response', async ({ page }, testInfo) => {
    const { card, plan, follow } = await openPersonalityCrisis(page, testInfo);
    const answer = card.locator('[data-personality-answer]');
    await card.locator('[data-personality-question="leading"]').click();
    await expect(card.locator('[data-personality-question-feedback]')).toContainText('supplies an explanation');
    await expect(answer.locator('[data-personality-answer-body]')).toBeEmpty();
    await answer.locator('> summary').press('Enter');
    await expect(card.locator('[data-personality-node="meaning"]')).toContainText('May miss the chance');
    await expect(card.locator('[data-personality-node="feeling"]')).toContainText('Sam reports');
    await plan.locator('[data-personality-response="promise"]').click();
    await expect(plan.locator('[data-personality-response-feedback]')).toContainText('not confirmed');
    await plan.locator('[data-personality-response="plan"]').click();
    await expect(plan.locator('[data-personality-response-feedback]')).toContainText('does not guarantee immediate calm');
    await follow.locator('> summary').click();
    await follow.locator('textarea').fill('Fictional rehearsal, not saved.');
    await page.setViewportSize({ width: 600, height: 900 });
    await card.locator('[data-personality-reset]').click();
    await expect(card.locator('[data-personality-question="open"]')).toBeFocused();
    expect(await card.locator('[data-personality-question="open"]').evaluate(el => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
    })).toBe(true);
    await expect(card.locator('[data-personality-node="meaning"]')).toContainText('Not yet asked.');
    await expect(plan.locator('[data-personality-plan-body]')).toBeEmpty();
    await expect(follow.locator('textarea')).toHaveValue('');
    const findAfterReset = await openGuideFinder(page);
    await findAfterReset.getByRole('searchbox').fill('May miss the chance');
    await findAfterReset.getByRole('button', { name: 'Find passages' }).click();
    await expect(page.locator('.fd-guide-results button')).toHaveCount(0);
    await card.locator('[data-personality-question="open"]').click();
    await answer.locator('> summary').click();
    await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
    await page.reload();
    await expect(card.locator('[data-personality-node="meaning"]')).toContainText('Not yet asked.');
    await expect(plan.locator('[data-personality-plan-body]')).toBeEmpty();
    const find = await openGuideFinder(page);
    await find.getByRole('searchbox').fill('only chance to speak');
    await find.getByRole('button', { name: 'Find passages' }).click();
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await expect(card.locator('[data-personality-node="meaning"]')).toContainText('Not yet asked.');
    await expect(plan.locator('[data-personality-plan-body]')).toBeEmpty();
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expectHealthy(page);
  });

  test('Personality resident response follows the selected account and clears the prior answer', async ({ page }, testInfo) => {
    const { follow } = await openPersonalityCrisis(page, testInfo);
    await follow.locator('> summary').click();
    const worked = follow.locator('[data-personality-worked]');
    const body = worked.locator('[data-personality-worked-body]');
    await expect(body).toBeEmpty();
    for (const [key, expected, absent] of [
      ['practical', 'closing time window', 'experience of being overlooked'],
      ['forgotten', 'experience of being overlooked', 'closing time window'],
      ['practical', 'closing time window', 'experience of being overlooked'],
    ]) {
      await follow.locator(`[data-personality-account="${key}"]`).click();
      await expect(follow.locator('[data-personality-account][aria-pressed="true"]')).toHaveCount(1);
      await expect(body).toBeEmpty();
      expect(await worked.evaluate(el => el.open)).toBe(false);
      // Search/printing can expand native details but must not mount an unrequested answer.
      await worked.evaluate(el => { el.open = true; });
      await expect(body).toBeEmpty();
      await worked.evaluate(el => { el.open = false; });
      await worked.locator('> summary').press('Enter');
      await expect(body).toContainText(expected);
      await expect(body).not.toContainText(absent);
      await expect(body).toContainText('Do not promise the sister will answer.');
    }
    await page.setViewportSize({ width: 320, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await expectHealthy(page);
  });

  test('the Mood bedside case shows both sleep records before the patients’ accounts', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedApp(page, testInfo, { state: { tab: 'library' } });
    await pinGovernance(page, 't_mood.md', { status: 'pending', riskLevel: 'high' });
    await page.goto('/?page=t_mood.md');

    const header = page.locator('.fd-guide-header');
    const warning = page.locator('.fd-reader .governance-notice.pending-high');
    await expect(warning).toHaveCount(1);
    await expect(warning).toBeVisible();
    const bedside = header.locator('.governance-notice.pending-high ~ .fd-article__h1 ~ .fd-bedside-case');
    await expect(bedside.locator('figcaption')).toContainText('Both slept three hours.');
    const art = bedside.locator('img');
    await expect(art).toHaveAttribute('src', 'illustrations/mood-breakfast.webp');
    await art.evaluate(img => img.decode());
    const record = bedside.getByRole('img', { name: /Maya and Alex.*three hours.*1 to 4 a.m/ });
    await expect(record).toBeVisible();
    await expect(record.locator('b')).toHaveText(['3 h', '3 h']);
    const prompt = bedside.locator('.fd-bedside-case__prompt');
    await expect(prompt).toContainText('What would you ask each patient at breakfast');
    const disclosure = bedside.locator('.fd-bedside-case__prompt + details');
    const toggle = disclosure.locator('summary');
    const accounts = disclosure.locator('dd');
    const follow = disclosure.getByText('Resident follow-up', { exact: true });
    await expect(accounts).toHaveText([/kept trying to fall back asleep/, /felt rested/]);
    for (const element of [accounts.first(), accounts.last(), follow]) await expect(element).toBeHidden();
    await toggle.focus();
    await toggle.press('Enter');
    for (const element of [accounts.first(), accounts.last(), follow]) await expect(element).toBeVisible();
    await expect(disclosure.getByText('Compare the accounts', { exact: true })).toBeVisible();
    await toggle.press('Enter');
    for (const element of [accounts.first(), accounts.last(), follow]) await expect(element).toBeHidden();
    await expect(record).toBeVisible();
    await expect(prompt).toBeVisible();
    await expect(page.locator('.fd-guide-contents > summary')).toBeVisible();
  });

  test('Mood rounds uses only the case sources opened on this visit', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedApp(page, testInfo, { state: { tab: 'library' } });
    const workup = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-initial-workup') });
    const student = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-what-the-student-does') });
    const family = workup.locator('[data-rounds-source="family"] > summary');
    const medication = workup.locator('[data-rounds-source="med"] > summary');
    const interview = page.locator('.fd-bedside-case [data-rounds-source="interview"] > summary');
    const rounds = student.locator('[data-rounds-sample]');
    const line = rounds.locator('p');

    await page.goto('/?page=t_mood.md');
    await expect(workup.locator('details[data-rounds-source]')).toHaveCount(2);
    await rounds.locator('summary').click();
    const baseline = await line.innerText();
    expect(baseline).toContain('how he felt on waking');
    await page.emulateMedia({ media: 'print' });
    expect(await page.locator('.fd-rounds-jump').evaluateAll(buttons =>
      buttons.every(button => getComputedStyle(button).display === 'none'))).toBe(true);
    await page.emulateMedia({ media: 'screen' });
    await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
    await expect(workup.locator('details[open]')).toHaveCount(2);
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
    await expect(workup.locator('details[open]')).toHaveCount(0);
    await expect(line).toHaveText(baseline);

    await medication.focus();
    await medication.press('Enter');
    await expect(line).toContainText('prednisone');
    await expect(line).not.toContainText('sister');
    await expect(line).not.toContainText('feels rested');
    await medication.press('Enter');
    await workup.getByRole('button', { name: 'Present Alex on rounds' }).click();
    await expect(student.locator('#mood-rounds')).toBeFocused();
    await expect(line).toContainText('prednisone');

    await student.getByRole('button', { name: 'Try the other source' }).click();
    await expect(workup.locator('#mood-workup')).toBeFocused();
    await family.click();
    await expect(line).toContainText('late-night calls his sister described');
    await expect(line).toContainText('prednisone');
    await interview.click();
    await expect(line).toContainText('he says he feels rested');

    await page.reload();
    await expect(rounds.locator('p')).toBeHidden();
    await family.click();
    await rounds.locator('summary').click();
    await expect(line).toContainText('his sister reports');
    await expect(line).not.toContainText('prednisone');
    await expect(line).not.toContainText('feels rested');
    await interview.click();
    await page.getByRole('button', { name: 'Choose what to check next' }).click();
    await expect(workup.locator('#mood-workup')).toBeFocused();
    await expect(line).toContainText('he says he feels rested');
  });

  const culturalAnswers = ['experience', 'meaning', 'impact'];
  const culturalClauses = {
    opening: 'Since the funeral, the patient sometimes feels their mother nearby',
    experience: 'describes a sense of presence without seeing or hearing her during these moments',
    meaning: 'says the feeling helps them stay close to her',
    impact: 'sometimes pauses briefly before carrying on',
  };

  for (let mask = 0; mask < 8; mask++) {
    const opened = culturalAnswers.filter((key, i) => mask & (1 << i));
    test(`Cultural chart uses only opened answers (${opened.join(', ') || 'none'})`, async ({ page }, testInfo) => {
      const ref = 'cultural_psychiatry.md';
      await page.setViewportSize(PHONE);
      await seedApp(page, testInfo);
      await pinGovernance(page, ref, { status: 'pending', riskLevel: 'high' });
      await page.goto(`/?page=${ref}`);
      const card = page.locator('#cultural-chart');
      const follow = page.locator('#cultural-chart-followup');
      const interview = card.locator('[data-culture-interview]');
      const note = follow.locator('[data-culture-line]');
      const source = key => card.locator(`[data-culture-source="${key}"]`);

      await expect(card).toBeVisible();
      await expect(card.locator('img')).toBeVisible();
      await card.locator('img').scrollIntoViewIfNeeded();
      expect(await card.locator('img').evaluate(async img => { await img.decode(); return img.naturalWidth; })).toBeGreaterThan(0);
      await expect(card.locator('[data-culture-prompt]')).toBeVisible();
      await expect(card.locator('details[open]')).toHaveCount(0);
      await expect(note).toBeHidden();
      await expect(card.locator('..')).toContainText('Religion, spirituality & community');
      await expect(follow.locator('..')).toContainText('What the student does');
      expect(await card.evaluate(node => node.closest('.fd-guide-section').querySelector('.fd-guide-lead').textContent.startsWith('Religion, spirituality & community'))).toBe(true);
      expect(await follow.evaluate(node => node.closest('.fd-guide-section').querySelector('.fd-guide-lead').textContent.startsWith('What the student does'))).toBe(true);

      if (mask === 0) {
        const find = await openGuideFinder(page);
        await find.getByRole('searchbox').fill('experience has changed over time');
        await find.getByRole('button', { name: 'Find passages' }).click();
        await expect(page.locator('.fd-guide-results [role="status"]')).toHaveText('No matching passage in this guide.');
      }
      await card.locator('[data-culture-word="reports"]').press('Enter');
      await expect(interview).not.toHaveAttribute('open', '');
      await card.locator('[data-culture-word="hallucinations"]').press('Enter');
      await expect(interview).toHaveAttribute('open', '');
      for (const key of opened) await source(key).locator('summary').press('Enter');

      await follow.locator(':scope > summary').press('Enter');
      const draft = follow.locator('textarea');
      await draft.fill('Fictional practice note <draft>.');
      await expect(note).toBeHidden();
      await follow.locator('[data-culture-worked] > summary').press('Enter');

      const expected = ['opening', ...opened];
      await expect(note.locator('[data-culture-trace]')).toHaveCount(expected.length);
      for (const key of ['opening', ...culturalAnswers]) {
        const phrase = note.locator(`[data-culture-trace="${key}"]`);
        if (expected.includes(key)) {
          await expect(phrase).toContainText(culturalClauses[key]);
          await phrase.press('Enter');
          await expect(phrase).toHaveAttribute('aria-pressed', 'true');
          const quote = key === 'opening' ? card.locator('[data-culture-opening]') : source(key).locator('blockquote p');
          await expect(follow.locator('[data-culture-quote]')).toHaveText(await quote.textContent());
        } else {
          await expect(phrase).toHaveCount(0);
          await expect(note).not.toContainText(culturalClauses[key]);
        }
      }
      const sample = await note.innerText();
      for (const key of opened) await source(key).locator('summary').click();
      await expect(note).toHaveText(sample);
      await page.emulateMedia({ media: 'print' });
      await page.evaluate(async () => {
        window.dispatchEvent(new Event('beforeprint'));
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await expect(note).toHaveText(sample);
      await expect(note.locator('[data-culture-trace="opening"]')).toBeVisible();
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await page.emulateMedia({ media: 'screen' });
      await expect(card.locator('[data-culture-source][open]')).toHaveCount(0);
      await expect(draft).toHaveValue('Fictional practice note <draft>.');
      expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      expect(await follow.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

      await follow.locator('[data-culture-reset]').click();
      await expect(card.locator('[data-culture-word="reports"]')).toBeFocused();
      await expect(card.locator('details[open]')).toHaveCount(0);
      await expect(follow).not.toHaveAttribute('open', '');
      await expect(draft).toHaveValue('');
      await expect(note.locator('[data-culture-trace]')).toHaveCount(1);

      if (mask === 7) {
        const find = await openGuideFinder(page);
        await find.getByRole('searchbox').fill('one way I stay close');
        await find.getByRole('button', { name: 'Find passages' }).click();
        await expect(interview).toHaveAttribute('open', '');
        await expect(source('meaning')).toHaveAttribute('open', '');
        await expect(note.locator('[data-culture-trace]')).toHaveCount(2);
        await expect(note).toContainText(culturalClauses.meaning);
        await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
        await page.goto('/?page=cultural_psychiatry.md');
        await expect(page.locator('#cultural-chart details[open]')).toHaveCount(0);
        await expect(page.locator('[data-culture-line] [data-culture-trace]')).toHaveCount(1);
        await expect(page.locator('#cultural-chart-draft')).toHaveValue('');
      }
    });
  }

  // Next Ten #10: pages authored without H2s open each section with a bold lead. The guide
  // promotes those at render time. Pinned as a FLOOR plus the Safety-sheet kit targets, never an
  // exact page list — a list would turn every content edit into a build breaker.
  const LEAD_GUIDE_FLOOR = { ms3: 24, res: 27 };
  const KIT_LEAD_PAGES = ['delirium.md', 't_sud.md'];

  test('bold-lead pages gain section navigation; short week pages stay plain', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const site = isResidentProject(testInfo.project.name) ? 'res' : 'ms3';
    const nav = await (await requestGetWithRetry(page.request, '/nav.json')).json();
    const refs = [...new Set(nav.flatMap(section => (section.items || []).map(item => item.f)))]
      .filter(ref => /\.md$/.test(ref));
    // Candidates come from the served markdown, so the floor follows the corpus: no H2 line and at
    // least four paragraphs that open in bold. Whether each one qualifies is the reader's call.
    const candidates = [];
    for (const ref of refs) {
      const md = await (await requestGetWithRetry(page.request, `/content/${ref}`)).text();
      if (!/^##\s/m.test(md) && (md.match(/^\*\*[^*\n]{2,80}\*\*/gm) || []).length >= 4) candidates.push(ref);
    }
    for (const ref of KIT_LEAD_PAGES) expect(candidates, `${ref} is a kit target without H2s`).toContain(ref);
    await seedApp(page, testInfo, { state: { tab: 'library' } });
    const promoted = [];
    const plain = [];
    for (const ref of candidates) {
      await page.goto(`/?page=${ref}`);
      await expect(page.locator('.fd-reader:visible .fd-article')).toHaveAttribute('data-ref', ref);
      await expect(page.locator('.fd-reader:visible .fd-article__body')).toBeVisible();
      const links = page.locator('[data-guide-section]');
      if (await page.locator('.fd-reader--guide').count()) {
        const leads = await page.locator('.fd-guide-section > .fd-guide-lead').count();
        expect(leads, `${ref} is a guide because of its bold leads`).toBeGreaterThanOrEqual(4);
        await expect(links).toHaveCount(leads);
        await expect(page.locator('[data-fd-reading-status]'), `${ref} keeps its reading place`).toHaveCount(1);
        promoted.push(ref);
      } else {
        await expect(links).toHaveCount(0);
        plain.push(ref);
      }
    }
    for (const ref of KIT_LEAD_PAGES) expect(promoted, `${ref} lands kit links on a section`).toContain(ref);
    expect(promoted.length, `promoted: ${promoted.join(', ')}`).toBeGreaterThanOrEqual(LEAD_GUIDE_FLOOR[site]);
    // The rotation week pages carry many bold leads in a few hundred words: navigation would be
    // noise there, and the reader chrome around them must not count toward the word floor.
    const weeks = candidates.filter(ref => /^week\d\.md$/.test(ref));
    expect(weeks.length).toBeGreaterThan(0);
    for (const ref of weeks) expect(plain, `${ref} stays a plain reading`).toContain(ref);
    await expectHealthy(page);
  });

  test('a bold-lead guide keeps its reading place, and a passage link still decides arrival', async ({ page }, testInfo) => {
    const ref = KIT_LEAD_PAGES[0];
    await seedApp(page, testInfo, { state: { tab: 'library' } });
    await pinGovernance(page, ref, { status: 'reviewed', riskLevel: 'low' });
    await page.goto(`/?page=${ref}`);
    await expect(page.locator('.fd-reader--guide')).toBeVisible();
    await expect(page.locator('[data-fd-reading-status]')).toHaveText(READING_SUCCESS);
    const leads = page.locator('.fd-guide-section > .fd-guide-lead');
    expect(await leads.count()).toBeGreaterThanOrEqual(5);
    // The reading anchor is the bold label, not the paragraph, so a prose edit keeps a saved place.
    const label = leads.nth(2).locator('> strong:first-child');
    const anchor = await label.getAttribute('data-fd-reading-anchor');
    expect(anchor).toMatch(/^fd-reading-/);
    await label.evaluate(node => {
      window.scrollTo(0, node.getBoundingClientRect().top + window.scrollY + 85);
      window.dispatchEvent(new Event('scroll'));
    });
    await expect.poll(async () => (await readingPlaces(page))[ref]?.heading).toBe(anchor);
    await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
    await page.reload();
    await expect(page.locator('.fd-reader--guide')).toBeVisible();
    await expect.poll(() => page.locator(`[data-fd-reading-anchor="${anchor}"]`).evaluate(node =>
      Math.abs(window.scrollY - (node.getBoundingClientRect().top + window.scrollY) - 85))).toBeLessThan(12);
    await expect(page.locator('[data-fd-reading-top]')).toBeVisible();

    // A passage link owns arrival: the saved place does not scroll over it or take its focus.
    const target = leads.last();
    const id = await target.getAttribute('id');
    expect(id).toMatch(/^guide-/);
    const heading = await page.getByRole('navigation', { name: 'On this page', exact: true })
      .locator(`[data-guide-section="${id}"]`).innerText();
    await page.goto(`/?page=${ref}&guideSection=${id.slice('guide-'.length)}`);
    await expect(page.locator('.fd-guide-arrival')).toContainText(`Opened at “${heading}”.`);
    await expect(page.locator(`#${id}`)).toBeFocused();
    await expect(page.locator(`#${id}`)).toBeInViewport();
    await expect(page.locator('[data-fd-reading-top]')).toBeHidden();
    await expectHealthy(page);
  });

  test('opens a real practice tool and restores guide focus and position through explicit return and browser Back', async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openClinicalGuide(page, testInfo, '&guideFind=Listening%20is%20not%20disclosing');
    const launcher = page.locator('.fd-reader [data-fd-open$=".html"]').first();
    await expect(launcher).toBeVisible();
    const ref = await launcher.getAttribute('data-fd-open');
    expect(ref).toMatch(/\.html$/);
    await launcher.focus();
    const before = await page.evaluate(() => ({
      y: scrollY, progress: localStorage.getItem('cw_progress_v1'),
    }));
    await launcher.press('Enter');
    const frame = page.locator('.fd-article__body iframe');
    await expect(frame).toBeVisible();
    const src = new URL(await frame.getAttribute('src'), page.url());
    expect(src.pathname).toBe(`/tools/${ref}`);
    expect(src.searchParams.has('guideFind')).toBe(false);
    expect(src.searchParams.has('guideSection')).toBe(false);
    await expect(page.frameLocator('.fd-article__body iframe').locator('body')).not.toBeEmpty();
    await page.getByRole('button', { name: 'Return to guide', exact: true }).click();
    await expect(page.locator('.fd-reader--guide')).toBeVisible();
    const restored = page.locator(`.fd-reader [data-fd-open="${ref}"]`).first();
    await expect(restored).toBeFocused();
    await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(before.y, -1);
    expect(await page.evaluate(() => localStorage.getItem('cw_progress_v1'))).toBe(before.progress);
    await restored.press('Enter');
    await expect(page.locator('.fd-article__body iframe')).toBeVisible();
    await page.goBack();
    await expect(page.locator('.fd-reader--guide')).toBeVisible();
    await expect(page.locator(`.fd-reader [data-fd-open="${ref}"]`).first()).toBeFocused();
    await expect.poll(() => page.evaluate(() => scrollY)).toBeCloseTo(before.y, -1);
    expect(await page.evaluate(() => localStorage.getItem('cw_progress_v1'))).toBe(before.progress);
    await expectHealthy(page);
  });

  for (const theme of ['light', 'dark']) {
    test(`320px ${theme} table retains every source cell in comparison and row reading modes`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 320, height: 844 });
      await seedApp(page, testInfo, { state: { tab: 'library' }, storage: { cw_theme: theme } });
      // Same reason openClinicalGuide pins it: this is a TABLE-geometry test at 320px, and a
      // pending/high alert above the table changes the layout it measures.
      await pinGuideGovernance(page, {
        status: 'reviewed', riskLevel: 'low', reviewer: 'Joshua Moss, MD', reviewedAt: '2026-08-21',
      });
      await page.goto(GUIDE_URL);
      await expect(page.locator('.fd-reader--guide')).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      const contents = page.locator('.fd-guide-contents');
      await contents.locator(':scope > summary').click();
      await expect(contents).toHaveJSProperty('open', true);
      await page.setViewportSize({ width: 320, height: 700 });
      await expect(contents).toHaveJSProperty('open', true);
      await contents.locator(':scope > summary').click();
      const source = await guideSourceInventory(page);
      const controls = page.locator('.fd-guide-table-controls').first();
      const compare = controls.getByRole('button', { name: 'Compare columns', exact: true });
      const byRow = controls.getByRole('button', { name: 'Read by row', exact: true });
      await compare.click();
      await expect(compare).toHaveAttribute('aria-pressed', 'true');
      await expect(byRow).toHaveAttribute('aria-pressed', 'false');
      const viewport = page.locator('.fd-article__body .table-scroll-viewport').first();
      await expect(viewport).toBeVisible();
      await expect(viewport).toHaveAttribute('role', 'region');
      await expect(viewport).toHaveAttribute('tabindex', '0');
      expect(await viewport.getAttribute('aria-label')).toBeTruthy();
      await viewport.focus();
      await expect(viewport).toBeFocused();
      const scrollable = await viewport.evaluate(el => ({ width: el.clientWidth, full: el.scrollWidth }));
      expect(scrollable.full).toBeGreaterThan(scrollable.width);
      const tableRoute = page.url();
      await viewport.press('ArrowRight');
      await expect.poll(() => viewport.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
      expect(page.url()).toBe(tableRoute);
      await byRow.click();
      await expect(byRow).toHaveAttribute('aria-pressed', 'true');
      await expect(compare).toHaveAttribute('aria-pressed', 'false');
      const rowView = page.locator('.fd-guide-table-rows').first();
      await expect(rowView).toBeVisible();
      await expect(viewport).toBeHidden();
      await expect(page.locator('.fd-article__body .table-scroll').first()).not.toHaveClass(/is-scrollable/);
      const cards = rowView.locator('dl');
      await expect(cards).toHaveCount(source.rows.length);
      for (let index = 0; index < source.rows.length; index += 1) {
        const content = (await cards.nth(index).textContent()).replace(/\s+/g, ' ').trim();
        for (const cell of source.rows[index]) expect(content).toContain(cell);
        for (const header of source.headers) expect(content).toContain(header);
      }
      const geometry = await page.evaluate(() => ({
        width: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth,
        font: parseFloat(getComputedStyle(document.querySelector('.fd-article__body p')).fontSize),
      }));
      expect(geometry.scroll).toBeLessThanOrEqual(geometry.width);
      expect(geometry.font).toBeGreaterThanOrEqual(16);
      await compare.click();
      await expect(viewport).toBeVisible();
      await expect(rowView).toBeHidden();
      await expectHealthy(page);
    });
  }

  test('bedside reading · faculty preview mounts Jo’s case and opens the selected observation', async ({ page }) => {
    const ref = 'collateral_workflow.md';
    await page.goto(`/?page=${ref}&reviewKey=page:${ref}&reviewToken=${'a'.repeat(32)}`);
    const card = page.locator('#content #jo-night');
    await card.locator('[data-source="call"]').click();
    await expect(card.locator('#jo-call')).toBeVisible();
    await expect(card.locator('#jo-home')).toBeHidden();
    await expect(page.locator('#content #jo-note [data-ready]')).toBeVisible();
  });

  test('bedside reading · Jo limits the handoff to opened observations', async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, info);
    await page.goto('/?page=collateral_workflow.md&guideFind=How+much+of+the+night+did+Jo+see');
    const card = page.locator('#jo-night');
    const note = page.locator('#jo-note');
    await page.getByRole('button', { name: 'Go to matching passage' }).click();
    await expect(card.locator('#jo-title')).toHaveClass(/fd-guide-match/);
    await expect(card.locator('xpath=preceding-sibling::h3[1]')).toHaveText('Baseline And Timeline');
    await expect(note.locator('xpath=ancestor::section[h2][1]/h2')).toContainText('Bring It Back To The Team');
    const sample = note.locator('#jo-sample');
    const call = card.locator('[data-source="call"]');
    const home = card.locator('[data-source="home"]');
    await expect(note.locator('[data-ready]')).toBeHidden();
    for (const [change, withCall, withHome] of [[call, true, false], [home, true, true], [call, false, true]]) {
      await change.click();
      await expect(sample).toBeEmpty();
      await expect(card.locator('.call')).toBeVisible({ visible: withCall });
      await expect(card.locator('.visit')).toBeVisible({ visible: withHome });
      await card.locator('[data-continue]').click();
      await expect(note.locator('[data-claim="night"]')).toBeFocused();
      await note.locator('[data-claim="night"]').click();
      await expect(note.locator('summary')).toBeHidden();
      await note.locator('[data-claim="contact"]').click();
      await note.locator('summary').click();
      const text = await sample.innerText();
      expect(text.includes('for six minutes')).toBe(withCall);
      expect(text.includes('making coffee at seven')).toBe(withHome);
      expect(text).toContain('We still don’t know how long Sam slept');
    }
    await home.click();
    await expect(note.locator('[data-ready]')).toBeHidden();
    await expect(sample).toBeEmpty();
  });

  test('bedside reading · Mr. Duarte’s handoff uses the postural readings and the chosen account', async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, info);
    await page.goto('/?page=t_geri.md&guideSection=acute-inpatient-management');
    const body = page.locator('.fd-reader:visible .fd-article[data-ref="t_geri.md"] .fd-article__body');
    const card = body.locator('#duarte-posture');
    await expect(card).toHaveCount(1);
    await expect(card).toBeVisible();
    const heading = card.locator('xpath=preceding::*[self::h2 or self::h3 or self::p[*[1][self::strong]]][1]');
    await expect(heading).toContainText(/^Acute inpatient management/i);
    await expect(card.locator('textarea, input:not([type]), input[type="text"], [contenteditable="true"], [data-compare]')).toHaveCount(0);

    const moment = card.locator('#dp-moment');
    const follow = card.locator('#dp-follow');
    const handoffs = card.locator('#dp-handoffs');
    const feedback = card.locator('#dp-feedback');
    const debrief = card.locator('details#dp-debrief');
    for (const id of ['dp-moment', 'dp-follow', 'dp-answer', 'dp-handoffs', 'dp-feedback', 'dp-debrief']) {
      await expect(body.locator('#' + id)).toHaveCount(1);
    }
    await expect(moment).toContainText('138/74');
    await expect(follow).toBeHidden();
    await card.locator('[data-posture="standing"]').click();
    await expect(moment).toContainText('108/62');
    await expect(moment).toContainText(/3.minute standing reading was not taken/i);
    await card.locator('[data-posture="standing"]').click();
    await expect(follow).toBeHidden();
    await card.locator('[data-posture="sitting"]').click();
    await expect(moment).not.toContainText(/\b\d{2,3}\s*\/\s*\d{2,3}\b/);
    await expect(follow).toBeVisible();
    await expect(handoffs).toBeHidden();

    const facts = { symptom: /vision went gray/i, witness: /caught his elbow/i, medication: /quetiapine/i };
    const answers = { symptom: /went gray/i, witness: /caught his elbow/i, medication: /quetiapine/i };
    const positions = new Set();
    for (const [key, fact] of Object.entries(facts)) {
      await follow.locator(`[data-question="${key}"]`).click();
      await expect(card.locator('#dp-answer')).toBeVisible();
      await expect(card.locator('#dp-answer')).toContainText(answers[key]);
      const options = handoffs.locator(`[data-set="${key}"] button[data-handoff]`);
      await expect(handoffs.locator('button[data-handoff]:visible')).toHaveCount(3);
      await expect(options).toHaveCount(3);
      await expect(options.first()).toBeVisible();
      await expect(handoffs.locator('[aria-checked="true"], [aria-pressed="true"]')).toHaveCount(0);
      await expect(feedback).toBeHidden();
      await expect(debrief).toBeHidden();
      const explanations = new Set();
      for (const error of ['attribution', 'inference']) {
        const choice = options.and(card.locator(`[data-handoff="${error}"]`));
        await choice.click();
        await expect(choice).toHaveAttribute('aria-pressed', 'true');
        await expect(feedback).toBeVisible();
        await expect(feedback).toContainText(/\S/);
        explanations.add(await feedback.innerText());
        await expect(debrief).toBeHidden();
      }
      const supported = options.and(card.locator('[data-handoff="supported"]'));
      const order = await options.evaluateAll(buttons => buttons.map(button => button.dataset.handoff));
      positions.add(order.indexOf('supported'));
      await expect(supported).toContainText('138/74');
      await expect(supported).toContainText('108/62');
      await expect(supported).toContainText(fact);
      for (const [other, otherFact] of Object.entries(facts)) {
        if (other !== key) await expect(supported).not.toContainText(otherFact);
      }
      await supported.press('Enter');
      await expect(supported).toHaveAttribute('aria-pressed', 'true');
      await expect(feedback).toBeVisible();
      explanations.add(await feedback.innerText());
      expect(explanations.size).toBe(3);
      await expect(debrief).toBeVisible();
      await debrief.locator('summary').click();
      await expect(debrief.getByText(/symptomatic orthostatic hypotension/i).first()).toBeVisible();
      await expect(debrief.locator('a[href*="cdc.gov"]')).toBeVisible();
      await expect(debrief.locator('a[href*="dailymed.nlm.nih.gov"]')).toBeVisible({ visible: key === 'medication' });
    }
    expect(positions.size).toBeGreaterThan(1);
    await card.locator('[data-reset]').click();
    await expect(moment).toContainText('138/74');
    await expect(follow).toBeHidden();
    await expect(feedback).toBeHidden();
    await expect(debrief).toBeHidden();
    await card.locator('[data-posture="sitting"]').click();
    await expect(follow).toBeHidden();
    await expectHealthy(page);
  });

  test('bedside reading · Rae’s return visit and handoff follow the morning question and afternoon update', async ({ page }, info) => {
    const ref = 't_somatic.md';
    await page.setViewportSize(PHONE);
    await seedApp(page, info);
    await page.goto(`/?page=${ref}&guideSection=acute-inpatient-management`);
    const management = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-acute-inpatient-management') });
    const student = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-what-the-student-does') });
    const card = management.locator('#rae-visit');
    const handoff = student.locator('#rae-handoff');
    const call = card.locator('[data-plan="call"]');
    const book = card.locator('[data-plan="return"]');
    const visit = card.locator('[data-visit]');
    const update = handoff.locator('[data-update]');
    const compare = handoff.locator('details > summary');
    const sample = handoff.locator('[data-handoff-sample]');
    await expect(card.getByText('Will you still come back?', { exact: true })).toBeVisible();
    await expect(handoff).toHaveCount(1);
    await expect(card.locator('[data-reply]')).toBeHidden();
    await expect(call).toBeHidden();
    await expect(book).toBeHidden();
    const expectUnbooked = async () => {
      await expect(visit).toBeHidden();
      await expect(update).toBeHidden();
      await expect(handoff.locator('[data-lead]:visible')).toHaveCount(0);
      await expect(handoff.locator('[data-switch]')).toBeHidden();
      await expect(compare).toBeHidden();
      await expect(sample).toBeEmpty();
    };
    await expectUnbooked();
    const questions = [
      {
        ask: 'goal', reply: 'niece’s birthday', priority: 'birthday card', afternoon: 'outgoing mail',
        progress: 'line they wrote in the birthday card', history: 'niece’s birthday card', other: /dayroom|next shift/,
      },
      {
        ask: 'worry', reply: 'We already checked', priority: 'who will listen', afternoon: 'dayroom',
        progress: 'dayroom', history: 'next shift might dismiss', other: /birthday card/,
      },
    ];
    for (const question of questions) {
      await card.locator(`[data-ask="${question.ask}"]`).click();
      await expect(card.locator('[data-reply]')).toContainText(question.reply);
      await expect(card.locator('[data-priority]')).toContainText(question.priority);
      await expect(card.locator('[data-time]')).toHaveText('Time open');
      await expectUnbooked();
      await call.click();
      await expect(card.getByText(/Give Rae a time they can count on/)).toBeVisible();
      await expect(visit).toBeHidden();
      await book.click();
      await expect(card.locator('[data-time]')).toHaveText('2 p.m.');
      await expect(update).toBeHidden();
      await visit.click();
      for (const lead of ['function', 'change']) {
        if (lead === 'change') await handoff.locator('[data-switch]').click();
        await expect(update).toBeVisible();
        await expect(update).toContainText(lead === 'function' ? question.afternoon : 'sharp, here on the right');
        await expect(compare).toBeHidden();
        await expect(sample).toBeEmpty();
        const otherLead = lead === 'function' ? 'change' : 'function';
        await handoff.locator(`[data-lead="${otherLead}"]`).click();
        const coaching = lead === 'function' ? /ache as familiar/ : /new focal, worsening pain/;
        await expect(handoff.getByText(coaching)).toBeVisible();
        await expect(compare).toBeHidden();
        await expect(sample).toBeEmpty();
        await handoff.locator(`[data-lead="${lead}"]`).click();
        await expect(sample).toBeEmpty();
        await compare.press('Enter');
        await expect(sample).toBeVisible();
        await expect(sample).toContainText(lead === 'function' ? question.progress : question.history);
        await expect(sample).not.toContainText(question.other);
        if (lead === 'change') {
          await expect(sample).toContainText('right-sided abdominal pain');
          await expect(sample).toContainText('reassess Rae with the nurse now');
        } else {
          await expect(sample).toContainText('next check-in');
          await expect(sample).not.toContainText('right-sided');
        }
      }
    }
    await call.click();
    await expectUnbooked();
    await expectHealthy(page);
  });

  test('bedside reading · Imani’s grounding handoff follows the reply the learner heard', async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, info);
    await page.goto('/?page=t_dissociative.md&guideSection=acute-inpatient-management');
    const management = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-acute-inpatient-management') });
    const student = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-what-the-student-does') });
    const bedside = management.locator('#imani-grounding');
    const handoff = student.locator('#imani-handoff');
    const listen = bedside.locator('[data-listen]');
    const reply = bedside.locator('[data-after]');
    const follow = bedside.locator('[data-follow]');
    const next = bedside.locator('[data-next]');
    const sample = handoff.locator('[data-sample]');
    const feedback = handoff.locator('[data-feedback]');
    const expectUnheard = async () => {
      await expect(reply).toBeHidden();
      await expect(follow).toBeHidden();
      await expect(next).toBeHidden();
      await expect(handoff.locator('[data-report]:visible')).toHaveCount(0);
      await expect(handoff.locator('[data-report][aria-pressed="true"]')).toHaveCount(0);
      await expect(feedback).toBeEmpty();
      await expect(sample).toBeHidden();
      await expect(sample).toBeEmpty();
    };
    await expect(bedside.getByRole('heading', { name: 'What helps you feel here?' })).toBeVisible();
    await expect(handoff).toHaveCount(1);
    await expect(listen).toBeHidden();
    await expectUnheard();

    const cases = [
      {
        preference: 'book', reply: 'The room feels a little closer. Still a bit far away, though.',
        follow: 'keep looking or take a break', sample: 'the room felt a little closer, though it still felt distant',
      },
      {
        preference: 'floor', reply: 'The room still feels far away. Can we stop?',
        follow: 'You stop the exercise as soon as Imani asks.', sample: 'asked to stop. We stopped.',
      },
      {
        preference: 'quiet', reply: 'I’d like a quiet minute before we talk again.',
        follow: 'You sit quietly with Imani and the nurse.', sample: 'Imani hasn’t said whether the feeling changed.',
      },
    ];
    for (const current of cases) {
      const choice = bedside.locator(`[data-preference="${current.preference}"]`);
      await choice.press('Enter');
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      await expect(listen).toHaveAttribute('aria-expanded', 'false');
      await expectUnheard();
      await listen.press('Enter');
      await expect(reply).toBeVisible();
      await expect(reply).toContainText(current.reply);
      await expect(follow).toBeVisible();
      await expect(follow).toContainText(current.follow);
      await next.press('Enter');
      await expect(handoff.locator('[data-report]:focus')).toHaveCount(1);
      await expect(sample).toBeHidden();
      const matching = handoff.locator(`[data-report="${current.preference}"]`);
      const others = cases.filter(other => other !== current);
      await matching.press('Enter');
      await expect(sample).toBeVisible();
      await expect(sample).toContainText(current.sample);
      for (const other of others) await expect(sample).not.toContainText(other.sample);
      for (const other of others) {
        await handoff.locator(`[data-report="${other.preference}"]`).click();
        await expect(feedback).toContainText('What did Imani actually tell you?');
        await expect(sample).toBeHidden();
        await expect(sample).toBeEmpty();
      }
      await matching.click();
      await expect(sample).toBeVisible();
      await handoff.locator('[data-back]').press('Enter');
      await expect(choice).toBeFocused();
    }
    await listen.press('Enter');
    await expectUnheard();
    await listen.press('Enter');
    await expect(handoff.locator('[data-report]:visible')).toHaveCount(3);
    await expect(sample).toBeEmpty();
    await expectHealthy(page);
  });

  test('bedside reading · Lee matches onset and follow-up in each formulation', async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, info);
    await page.goto('/?page=t_adjustment.md&guideFind=Did+it+start+with+the+letter');
    const card = page.locator('#lee-letter');
    const resident = page.locator('#lee-res');
    await page.getByRole('button', { name: 'Go to matching passage' }).click();
    await expect(card.locator('#lee-title')).toHaveClass(/fd-guide-match/);
    await expect(card.locator('xpath=ancestor::section[contains(@class,"fd-guide-section")][1]')).toContainText('Initial workup');
    await expect(resident.locator('xpath=ancestor::section[contains(@class,"fd-guide-section")][1]')).toContainText('What the student does');
    const sample = resident.locator('#lee-sample');
    await card.locator('#lee-ask').click();
    for (const [onset, work, mood] of [['after', 'missed two shifts', 'enjoy the call'], ['before', 'difficulty concentrating at work', 'loss of enjoyment']]) {
      if (onset === 'before') await card.locator('#lee-switch').click();
      await expect(sample).toBeEmpty();
      await card.locator('[data-onset="' + (onset === 'before' ? 'after' : 'before') + '"]').click();
      await expect(resident.locator('[data-ready]')).toBeHidden();
      await card.locator('[data-onset="' + onset + '"]').click();
      await card.locator('[data-continue]').click();
      await expect(resident.locator('[data-follow="function"]')).toBeFocused();
      for (const [follow, phrase] of [['function', work], ['mood', mood]]) {
        await resident.locator('[data-follow="' + follow + '"]').click();
        await expect(sample).toBeEmpty();
        await resident.locator('summary').click();
        await expect(sample).toContainText(phrase);
      }
    }
    await card.locator('#lee-ask').click();
    await expect(sample).toBeEmpty();
    await expect(resident.locator('[data-ready]')).toBeHidden();
  });

  test('bedside reading · Robin’s counseling and handoff follow the memory concern', async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, info);
    await page.goto('/?page=ect_neuromodulation.md&guideFind=Which+memory+matters+to+you');
    const card = page.locator('#ect-memory-conversation');
    const resident = page.locator('#em-resident');
    const model = resident.locator('[data-em-model-body]');
    await page.getByRole('button', { name: 'Go to matching passage' }).click();
    await expect(card.locator('#ect-memory-title')).toHaveClass(/fd-guide-match/);
    await expect(card.locator('xpath=preceding-sibling::p[1]')).toContainText('Workup & safety');
    await expect(resident.locator('xpath=preceding-sibling::p[1]')).toContainText('What the student does');
    await expect(card.locator('img')).toBeVisible();
    await expect.poll(() => card.locator('img').evaluate(i => i.naturalWidth)).toBe(1320);
    for (const [concern, general, specific, handoff, other] of [
      ['event', 'toast back', 'part of that day', 'wedding toast today', 'evening calls'],
      ['calls', 'fine on a test', 'pick up where we left off', 'remembering evening calls', 'wedding toast']
    ]) {
      await card.locator('[data-em-concern="' + concern + '"]').click();
      await expect(resident.locator('[data-em-ready]')).toBeHidden();
      await expect(model).toBeEmpty();
      for (const [reply, response] of [['general', general], ['specific', specific]]) {
        await card.locator('[data-em-reply="' + reply + '"]').click();
        await expect(card.locator('[data-em-interpretation]')).toContainText(response);
        await expect(model).toBeEmpty();
        await card.locator('[data-em-continue]').click();
        await expect(resident.locator('#em-resident-title')).toBeFocused();
        await resident.locator('summary').click();
        await expect(model).toContainText(handoff);
        await expect(model).not.toContainText(other);
      }
    }
    await card.locator('[data-em-reset]').click();
    await expect(model).toBeEmpty();
    await expect(resident.locator('[data-em-ready]')).toBeHidden();
  });


  test('Mara’s pillbox handoff follows the Sunday history and preserves the Tuesday account', async ({ page }, testInfo) => {
    const ref = 't_neurocog.md';
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo);
    await pinGovernance(page, ref, { status: 'reviewed', riskLevel: 'low' });
    await page.goto(`/?page=${ref}&guideSection=initial-workup`);
    const workup = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-initial-workup') });
    const student = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-what-the-student-does') });
    const interview = workup.locator('#mara-pillbox');
    const handoff = student.locator('#mara-handoff');
    await expect(interview).toBeVisible();
    await expect(handoff).toBeVisible();

    const sunday = interview.locator('[data-day="sunday"]');
    const tuesday = interview.locator('[data-day="tuesday"]');
    const sundayAnswer = interview.locator(`[id="${await sunday.getAttribute('aria-controls')}"]`);
    const tuesdayAnswer = interview.locator(`[id="${await tuesday.getAttribute('aria-controls')}"]`);
    const ready = handoff.locator('[data-ready]');
    const feedback = handoff.locator('[data-feedback]');
    const model = handoff.locator('details[data-model]');
    const sample = model.locator('[data-sample]');
    const claims = ['opens', 'fills', 'all'];
    const histories = [
      {
        sunday: 'those stubborn caps', coaching: ['choosing and sorting', 'Nina opens the caps', 'leaves to Nina'],
        sample: 'Nina helping to open the bottles', other: 'two mix-ups',
      },
      {
        sunday: 'Nina filled the whole thing', coaching: ['Nina sorts the pills', 'recent change', 'recently handed over sorting'],
        sample: 'Nina started filling the box last month after two mix-ups', other: 'Nina helping to open the bottles',
      },
    ];
    await expect(sundayAnswer).toBeHidden();
    await expect(tuesdayAnswer).toBeHidden();
    await expect(ready).toBeHidden();
    await sunday.press('Enter');
    await expect(sundayAnswer).toContainText(histories[0].sunday);
    await expect(ready).toBeHidden();
    await tuesday.click();
    await expect(tuesdayAnswer).toBeVisible();
    await expect(tuesdayAnswer).toContainText('took what was there');
    const morning = await tuesdayAnswer.textContent();

    for (const [index, history] of histories.entries()) {
      if (index === 1) {
        await handoff.locator('[data-swap]').click();
        await expect(sunday).toHaveAttribute('aria-expanded', 'false');
        await expect(sundayAnswer).toBeHidden();
        await expect(tuesday).toHaveAttribute('aria-expanded', 'true');
        await expect(tuesdayAnswer).toBeVisible();
        await expect(tuesdayAnswer).toHaveText(morning);
        await expect(ready).toBeHidden();
        await expect(feedback).toBeEmpty();
        await expect(sample).toBeEmpty();
        await expect(model).toHaveJSProperty('open', false);
        await sunday.click();
      }
      await expect(sundayAnswer).toBeVisible();
      await expect(sundayAnswer).toContainText(history.sunday);
      await expect(ready).toBeVisible();
      await expect(ready.locator('[data-claim][aria-pressed="true"]')).toHaveCount(0);
      await expect(model).toBeHidden();
      for (const [i, claim] of claims.entries()) {
        const choice = ready.locator(`[data-claim="${claim}"]`);
        await choice.click();
        await expect(choice).toHaveAttribute('aria-pressed', 'true');
        await expect(feedback).toBeVisible();
        await expect(feedback).toContainText(history.coaching[i]);
        await expect(sample).toBeEmpty();
        await model.locator('summary').press('Enter');
        await expect(sample).toBeVisible();
        await expect(sample).toContainText(history.sample);
        await expect(sample).not.toContainText(history.other);
      }
    }
    await expectHealthy(page);
  });

  test('Jules’s lithium handoff follows the collection time, nurse report, and selected lead', async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo);
    await page.goto('/?page=med_monitoring.md&guideSection=baseline-and-ongoing-by-agent');
    const baseline = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-baseline-and-ongoing-by-agent') });
    const timing = baseline.locator('#li-eight-am');
    const table = baseline.locator('table').filter({ hasText: 'Lithium' });
    const student = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-what-the-student-does') });
    const resident = student.locator('#li-resident');
    await expect(timing).toBeVisible();
    await expect(table).toBeVisible();
    const timingBox = await timing.boundingBox();
    expect(timingBox.y + timingBox.height).toBeLessThanOrEqual((await table.boundingBox()).y + 1);
    await expect(resident).toBeVisible();
    await expect(resident.getByText(/return to the timing exercise/i)).toBeVisible();

    const posted = timing.locator('[data-time="posted"]');
    const collection = timing.locator('[data-time="collection"]');
    const interval = timing.locator('[data-interval]');
    const hear = resident.locator('[data-hear]');
    const voice = resident.locator('[data-voice]');
    const coach = resident.locator('[data-coach]');
    const worked = resident.locator('details[data-worked]');
    const note = resident.locator('[data-note]');
    await expect(hear).toBeHidden();
    await posted.click();
    await expect(interval).toHaveText('12 hours from dose to report');
    await expect(hear).toBeHidden();
    await collection.press('Enter');
    await expect(interval).toHaveText('8 hours from dose to draw');
    await hear.click();

    const reports = [
      {
        voice: 'walked down to breakfast', timing: 'Give the collection time', bedside: 'Add that the sample was drawn eight hours',
        handoff: 'walked to breakfast, ate', plan: 'coordinate a 12-hour pre-dose level', otherHandoff: 'newly need help walking',
      },
      {
        voice: 'vomited twice', timing: 'Go to Jules now and alert your supervisor', bedside: 'Lead with the new vomiting and gait change',
        handoff: 'newly need help walking', plan: 'hold lithium, alert the supervising clinician', otherHandoff: 'walked to breakfast, ate',
      },
    ];
    for (const report of reports) {
      await expect(voice).toContainText(report.voice);
      await expect(resident.locator('[data-first][aria-pressed="true"]')).toHaveCount(0);
      await expect(coach).toBeEmpty();
      await expect(worked).toBeHidden();
      await expect(note).toBeEmpty();
      for (const lead of ['timing', 'bedside']) {
        await resident.locator(`[data-first="${lead}"]`).click();
        await expect(coach).toBeVisible();
        await expect(coach).toContainText(report[lead]);
        await expect(worked).toHaveJSProperty('open', false);
        await expect(note).toBeEmpty();
        await worked.locator('summary').press('Enter');
        await expect(note).toBeVisible();
        await expect(note).toContainText(report.handoff);
        await expect(note).toContainText(report.plan);
        await expect(note).not.toContainText(report.otherHandoff);
      }
      if (report === reports[0]) await resident.locator('[data-switch]').click();
    }

    await posted.click();
    await expect(resident.getByText(/return to the timing exercise/i)).toBeVisible();
    await expect(hear).toBeHidden();
    await expect(voice).toBeEmpty();
    await expect(coach).toBeEmpty();
    await expect(note).toBeEmpty();
    await expect(worked).toBeHidden();
    await collection.click();
    await expect(hear).toHaveAttribute('aria-expanded', 'false');
    await hear.click();
    await expect(voice).toContainText(reports[0].voice);
    await expect(resident.locator('[data-first][aria-pressed="true"]')).toHaveCount(0);
    await expectHealthy(page);
  });

  test('Ari’s psychosis timeline carries each patient reply and chosen record into the rounds handoff', async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo);
    await page.goto('/?page=t_psychosis.md&guideSection=duration-and-mood-anchors');
    const duration = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-duration-and-mood-anchors') });
    const timeline = duration.locator('#ari-weeks');
    const table = duration.locator('table').filter({ hasText: 'Schizophreniform disorder' });
    const student = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-what-the-student-does') });
    const handoff = student.locator('#aw-handoff');
    await expect(timeline).toBeVisible();
    await expect(table).toBeVisible();
    const timelineBox = await timeline.boundingBox();
    expect(timelineBox.y + timelineBox.height).toBeLessThanOrEqual((await table.boundingBox()).y + 1);
    await expect(handoff).toHaveCount(1);

    const gap = timeline.locator('[data-gap]');
    const reply = timeline.locator('[data-reply]');
    const ready = handoff.locator('[data-ready]');
    const record = handoff.locator('[data-record]');
    const summary = handoff.locator('summary');
    const sentence = handoff.locator('[data-sentence]');
    const histories = [
      { mark: 'heard', words: 'Every day, all three weeks', rounds: 'daily for three weeks' },
      { mark: 'quiet', words: 'quiet the whole time', rounds: 'only during periods of major depression' },
      { mark: 'uncertain', words: 'before or after I went back', rounds: 'outside a major mood episode remains open' },
    ];
    const records = [
      { source: 'course', text: '18 months earlier', next: 'how much of the full illness' },
      { source: 'exposures', text: 'using cannabis some evenings', next: 'when Ari used cannabis relative to the voice' },
    ];
    for (const history of histories) {
      await expect(reply).toBeEmpty();
      await expect(timeline.locator('[data-mark-choice][aria-pressed="true"]')).toHaveCount(0);
      await expect(ready).toBeHidden();
      await expect(handoff.locator('[data-source][aria-pressed="true"]')).toHaveCount(0);
      await expect(record).toBeEmpty();
      await expect(sentence).toBeEmpty();
      await expect(summary).toBeHidden();
      await gap.press('Enter');
      await expect(reply).toBeVisible();
      await expect(reply).toContainText(history.words);
      const choice = timeline.locator(`[data-mark-choice="${history.mark}"]`);
      await choice.click();
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      await expect(ready).toBeVisible();
      for (const evidence of records) {
        const source = handoff.locator(`[data-source="${evidence.source}"]`);
        await source.click();
        await expect(source).toHaveAttribute('aria-pressed', 'true');
        await expect(handoff.locator('[data-source][aria-pressed="true"]')).toHaveCount(1);
        await expect(record).toBeVisible();
        await expect(record).toContainText(evidence.text);
        await expect(sentence).toBeEmpty();
        await expect(sentence).toBeHidden();
        await summary.press('Enter');
        await expect(sentence).toBeVisible();
        await expect(sentence).toContainText(history.rounds);
        await expect(sentence).toContainText(evidence.next);
        await expect(sentence).not.toContainText(records.find(other => other !== evidence).next);
      }
      if (history === histories[0]) {
        // Correcting a previously matched interval invalidates even an opened sample.
        await timeline.locator('[data-mark-choice="quiet"]').click();
        await expect(ready).toBeHidden();
        await expect(record).toBeEmpty();
        await expect(sentence).toBeEmpty();
        await choice.click();
        await expect(handoff.locator('[data-source][aria-pressed="true"]')).toHaveCount(0);
        await expect(summary).toBeHidden();
      }
      await handoff.locator('[data-another]').click();
    }
    await expect(reply).toBeEmpty();
    await gap.click();
    await expect(reply).toContainText(histories[0].words);
    await expect(ready).toBeHidden();
    await expectHealthy(page);
  });

  test('Alex’s lunch handoff follows the accommodation and distinguishes chewing pain from appetite', async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo);
    await page.goto('/?page=t_neurodev.md&guideSection=initial-workup');
    const interview = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-initial-workup') }).locator('#alex-lunch');
    const handoff = page.locator('.fd-guide-section').filter({ has: page.locator('#guide-what-the-student-does') }).locator('#al-res');
    const ask = interview.locator('#al-ask');
    const answer = interview.locator('#al-answer');
    const seen = handoff.locator('[data-phrase="seen"]');
    const appetite = handoff.locator('[data-phrase="appetite"]');
    const summary = handoff.locator('details > summary');
    const sample = handoff.locator('#al-sample');
    const interpretation = handoff.locator('#al-interpret');
    await expect(interview).toBeVisible();
    await expect(ask).toBeHidden();
    await expect(appetite).toBeHidden();

    const accommodations = [
      { mode: 'type', speaker: 'Alex types', used: /asked to type/i, other: /quiet table/i },
      { mode: 'quiet', speaker: 'Alex says', used: /quiet table, one question at a time/i, other: /asked to type/i },
    ];
    for (const accommodation of accommodations) {
      const choice = interview.locator(`[data-mode="${accommodation.mode}"]`);
      await choice.click();
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      await expect(answer).toBeHidden();
      await expect(appetite).toBeHidden();
      await expect(sample).toBeEmpty();
      await expect(interpretation).toBeEmpty();
      await ask.press('Enter');
      await expect(answer).toBeVisible();
      await expect(answer).toContainText(accommodation.speaker);
      await expect(answer).toContainText(/wanted the sandwich/i);
      await expect(answer).toContainText(/hurts when I bite down/i);
      await interview.locator('[data-continue]').click();
      await expect(seen).toBeFocused();
      await seen.press('Enter');
      await expect(handoff.locator('#al-feedback')).toContainText(/observation/i);
      await expect(summary).toBeHidden();
      await appetite.click();
      await expect(summary).toBeVisible();
      // The print handler expands guide disclosures. Only a learner may request the worked answer.
      await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
      await expect(sample).toBeEmpty();
      await expect(interpretation).toBeEmpty();
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await summary.press('Enter');
      await expect(sample).toBeVisible();
      await expect(sample).toContainText(/saw Alex push the tray aside/i);
      await expect(sample).toContainText(accommodation.used);
      await expect(sample).not.toContainText(accommodation.other);
      await expect(sample).toContainText(/pain with chewing is why they set it aside/i);
      await expect(sample).not.toContainText(/abscess|caries|cracked tooth/i);
      await expect(sample).toContainText(/examine their mouth/i);
      await expect(sample).toContainText(/eat and drink|intake/i);
      await expect(interpretation).toBeVisible();
      await expect(interpretation).toContainText(/diagnostic overshadowing/i);
      await handoff.locator('[data-back]').click();
      await expect(choice).toBeFocused();
    }

    await seen.click();
    await expect(summary).toBeHidden();
    await expect(sample).toBeEmpty();
    await expect(interpretation).toBeEmpty();
    await appetite.click();
    await summary.click();
    await ask.click();
    await expect(answer).toBeHidden();
    await expect(sample).toBeEmpty();
    await expect(interpretation).toBeEmpty();
    await ask.click();
    await expect(seen).toBeVisible();
    await expect(summary).toBeHidden();
    await page.goto('/?page=t_neurodev.md&guideSection=what-the-student-does');
    await handoff.locator('[data-back]').click();
    await expect(interview.locator('[data-mode="type"]')).toBeFocused();
    await expect(ask).toBeHidden();
    await expectHealthy(page);
  });

  test('print reveals the complete guide and safety context while hiding interactive chrome', async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    await openClinicalGuide(page, testInfo);
    await page.locator('.fd-guide-contents > summary').click();
    await expect(page.getByRole('navigation', { name: 'On this page', exact: true })).toBeVisible();
    await page.locator('.fd-guide-table-controls').first().getByRole('button', { name: 'Read by row', exact: true }).click();
    const source = await guideSourceInventory(page);
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByRole('navigation', { name: 'On this page', exact: true })).toBeHidden();
    await expect(page.getByLabel('Find in this guide', { exact: true })).toBeHidden();
    await expect(page.locator('.fd-actionbar')).toBeHidden();
    await expect(page.locator('#fdCaptureMount')).toBeHidden();
    await expect(page.locator('.fd-guide-table-controls')).toBeHidden();
    await expect(page.locator('.fd-guide-table-rows')).toBeHidden();
    await expect(page.locator('.fd-article__body .table-scroll-viewport')).toBeVisible();
    // Print must not hide the governance notice. Its KIND is not asserted: a drifted page
    // renders pending instead of a receipt, and that must not red the print contract.
    await expect(page.locator('.fd-reader .governance-notice').first()).toBeVisible();
    await expect(page.locator('.fd-reader .governance-notice.unavailable')).toHaveCount(0);
    await expect(page.locator('.fd-article__body blockquote').filter({ has: page.locator('.crisis-block-hook') })).toBeVisible();
    const printed = await page.locator('.fd-article__body').innerText();
    for (const heading of source.headings) expect(printed).toContain(heading);
    for (const reference of source.references) expect(printed.replace(/\s+/g, ' ')).toContain(reference);
    for (const row of source.rows) for (const cell of row) expect(printed.replace(/\s+/g, ' ')).toContain(cell);
    await page.emulateMedia({ media: 'screen' });
    await page.goto('/?page=doc_oral.md');
    const sections = page.locator('.fd-article__body .sec-c');
    await expect.poll(() => sections.count()).toBeGreaterThan(3);
    await page.locator('.sec-toolbar').getByRole('button', { name: 'Collapse all', exact: true }).click();
    await expect(sections.first().locator('.sec-b')).toBeHidden();
    await page.emulateMedia({ media: 'print' });
    for (const body of await sections.locator('.sec-b').all()) await expect(body).toBeVisible();
    await expect(page.locator('.sec-toolbar')).toBeHidden();
    await expectHealthy(page);
  });
});

// ---- One Thing First (2026-09-16): exactly one primary action on Today ----------------------
//
// Seeds go through seedApp's `storage` so every store exists before the shell boots. Time is
// frozen at FROZEN_NOW: a block created an hour earlier is live (12 h TTL) and an SRS card due
// an hour earlier counts as due. Landmark-deck ids (`<deck>#<index>`, as review.html builds them)
// land in the daily bucket and are not TOPIC# cards, so srsDropPhantomTopics leaves them alone
// at boot. Both audience projects run every
// test here with the same seed, which is A4 (same primary kind for the same seed) by construction.
const OTF_NOW = FROZEN_NOW.getTime();
const OTF_HOUR = 60 * 60 * 1000;
const OTF = {
  capsule: { v: 1, sessions: { qbank: { expiresAt: OTF_NOW + 24 * OTF_HOUR, queueIds: ['q1', 'q2', 'q3', 'q4', 'q5', 'q6'], idx: 2 } } },
  block: { v: 1, minutes: 10, createdAt: OTF_NOW - OTF_HOUR, steps: [
    { kind: 'review', ref: 'review.html', title: '2 reviews that are due', min: 1, n: 2, done: true },
    { kind: 'qb', ref: 'question-bank-practice.html', title: '4 practice questions', min: 3, n: 4, cat: null },
  ] },
  srs: { v: 1, cards: {
    'AR-50#0': { ease: 2.5, ivl: 1, reps: 1, lapses: 0, due: OTF_NOW - OTF_HOUR, last: OTF_NOW - 25 * OTF_HOUR },
    'AR-50#1': { ease: 2.5, ivl: 1, reps: 1, lapses: 0, due: OTF_NOW - OTF_HOUR, last: OTF_NOW - 25 * OTF_HOUR },
  }, day: { lastDay: '', newToday: 0 }, stats: { streak: 0, lastStudy: '', totalReviews: 0, correct: 0, seen: 0 }, settings: { newPerDay: 12 } },
  capture: { v: 1, items: [{ id: 'otf-c1', text: 'Why hold the lithium tonight?', at: OTF_NOW - 10 * 60 * 1000, ctx: null, triaged: false }] },
};
// The primary: a wrapped device-store row, or the lead card itself when nothing outranked it.
const OTF_PRIMARY = '.fd-primary, .fd-continue:not(.is-secondary), .fd-setupcta';
// Its control: the first focusable inside the wrapper, or the lead card (a button).
const OTF_PRIMARY_CONTROL = '.fd-primary button, .fd-primary a, .fd-continue:not(.is-secondary), .fd-setupcta';

async function otfExpectOnePrimary(page) {
  await expect(page.locator('.fd-today')).toBeVisible();
  await expect(page.locator(OTF_PRIMARY)).toHaveCount(1);
  // 2026-10-01: the "First things first…" explanation line is retired (owner-directed design pass).
  await expect(page.locator('.fd-primary__why')).toHaveCount(0);
  await expect(page.locator('h2.fd-also')).toHaveCount(1);
  await expect(page.locator('h2.fd-also')).toHaveText('Also today');
}

// D1: the first focusable inside the main column IS the primary's control.
async function otfExpectPrimaryIsFirstFocusable(page) {
  const firstIsPrimary = await page.evaluate((sel) => {
    const main = document.querySelector('.fd-today__main');
    const first = main.querySelector('button:not([disabled]),a[href],[tabindex]:not([tabindex="-1"])');
    return first === main.querySelector(sel);
  }, OTF_PRIMARY_CONTROL);
  expect(firstIsPrimary).toBe(true);
}

// A6 + D2 + D3: clicking the primary writes nothing to cw_progress_v1; Enter routes the same way;
// after Back the focus is on the primary's control or Today's h1, never <body>.
async function otfExerciseVisitAndBack(page) {
  const before = await page.evaluate(() => localStorage.getItem('cw_progress_v1'));
  const control = page.locator(OTF_PRIMARY_CONTROL).first();
  await control.click();
  await expect(page).not.toHaveURL(/\/$/);
  const viaClick = new URL(page.url()).search;
  expect(await page.evaluate(() => localStorage.getItem('cw_progress_v1'))).toBe(before);
  await page.goBack();
  await expect(page.locator('.fd-today')).toBeVisible();
  await expect(page.locator(OTF_PRIMARY)).toHaveCount(1);
  const focused = await page.evaluate((sel) => {
    const el = document.activeElement;
    return {
      tag: el.tagName, id: el.id, className: String(el.className).slice(0, 60),
      isPrimary: el === document.querySelector(sel), isH1: el.matches('h1.fd-today__h1'),
      isMain: el.matches('main#content'),
    };
  }, OTF_PRIMARY_CONTROL);
  expect(focused.tag).not.toBe('BODY');
  // D3, measured here for the first time (handoff §9): on 2026-09-16, on both audiences, focus
  // after Back lands on <main id="content"> — the skip-link target the shell focuses on every
  // route announcement — not on the primary's control or the h1. That is a deliberate landmark
  // focus that predates this change, so it is accepted here and reported in the PR as a
  // finding for Josh to decide on; <body> stays forbidden.
  expect(focused.isPrimary || focused.isH1 || focused.isMain,
    `after Back, focus is on <${focused.tag.toLowerCase()} id="${focused.id}" class="${focused.className}"> — expected the primary control, the h1, or main#content`).toBe(true);
  await page.locator(OTF_PRIMARY_CONTROL).first().focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(viaClick.replace(/[.?+*()[\]]/g, '\\$&') + '$'));
  expect(await page.evaluate(() => localStorage.getItem('cw_progress_v1'))).toBe(before);
  await page.goBack();
  await expect(page.locator('.fd-today')).toBeVisible();
}

test('One Thing First A1: everything pending — exactly one primary, and it is Resume', async ({ page }, testInfo) => {
  await seedClassic(page, testInfo, { storage: { cw_sess_v1: OTF.capsule, cw_block_v1: OTF.block, cw_srs_v1: OTF.srs, cw_capture_v1: OTF.capture } });
  await page.goto('/');
  await otfExpectOnePrimary(page);
  await expect(page.locator('.fd-primary .fd-resume.is-primary .fd-sectionhead')).toHaveText('Pick up where you left off');
  await expect(page.locator('.fd-primary .fd-resume__link')).toContainText('Resume question bank — 4 left');
  // A3 (presence + order): every demoted card is still there, below the heading, in the fixed order
  // (one-thread: the week's own Continue row precedes saved questions, which close the list).
  const order = await page.evaluate(() => [...document.querySelector('.fd-today__main')
    .querySelectorAll('.fd-primary, .fd-also, .fd-block, .fd-due, .fd-resume, .fd-lastread, .fd-capture, .fd-continue, .fd-listhead')]
    .map(el => (el.matches('.fd-also') ? 'fd-also' : el.className.split(' ')[0])));
  expect(order).toEqual(['fd-primary', 'fd-resume', 'fd-also', 'fd-block', 'fd-due', 'fd-continue', 'fd-capture', 'fd-listhead']);
  await expect(page.locator('.fd-primary')).toHaveClass(/fd-now fd-now--resume/);
  await expect(page.locator('.fd-continue')).toHaveClass(/is-secondary/);
  // Every demoted face sits in an Also-today row that carries its status mark.
  const marks = await page.locator('.fd-alsolist .fd-also__row').evaluateAll(rows => rows.map(r => r.getAttribute('data-fd-mark')));
  expect(marks).toEqual(['progress', 'due', 'progress', 'plus']);
  await expect(page.locator('.fd-also__row[data-fd-mark="due"]')).toHaveAttribute('data-fd-count', '2');
  await expect(page.locator('.fd-also__row[data-fd-mark="plus"]')).toHaveAttribute('data-fd-count', '1');
  await expect(page.locator('.fd-block.is-live .fd-block__kicker')).toHaveText('Your block · 1 of 2 done');
  await expect(page.locator('.fd-block.is-live [data-block-continue]')).toHaveClass(/fd-btn--accent/);
  await expect(page.locator('.fd-due:not(.is-primary)')).toHaveCount(1);
  await otfExpectPrimaryIsFirstFocusable(page);
  // A3 (behaviour): a demoted row still routes as before.
  await page.locator('.fd-due').click();
  await expect(page).toHaveURL(/tool=review\.html/);
  await page.goBack();
  await expect(page.locator('.fd-today')).toBeVisible();
  await otfExerciseVisitAndBack(page);
  await expectHealthy(page);
});

test('One Thing First screen overrides style the primary and demote Continue outside print', async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  await seedClassic(page, testInfo, { storage: { cw_sess_v1: OTF.capsule, cw_block_v1: OTF.block, cw_srs_v1: OTF.srs } });
  await page.goto('/');
  await otfExpectOnePrimary(page);
  // One shell: the .fd-now wrapper carries the 3px teal top rule and the card shadow; the face inside
  // has given up its own border, and the demoted Continue is a flat row (its wrapper draws the
  // hairline, the face itself none).
  const styles = await page.evaluate(() => {
    const shell = getComputedStyle(document.querySelector('.fd-primary.fd-now'));
    const face = getComputedStyle(document.querySelector('.fd-primary .fd-resume__link'));
    const teal = getComputedStyle(document.documentElement).getPropertyValue('--fd-teal').trim();
    const secondary = getComputedStyle(document.querySelector('.fd-continue.is-secondary'));
    const row = getComputedStyle(document.querySelector('.fd-alsolist .fd-also__row'));
    const cta = getComputedStyle(document.querySelector('.fd-primary .fd-resume__link > span:last-child'));
    return { shellBorder: shell.borderTopWidth, shellShadow: shell.boxShadow !== 'none', faceBorder: face.borderTopWidth,
      secondaryBorder: secondary.borderTopWidth, rowBorder: row.borderTopWidth, ctaFilled: cta.backgroundColor, teal };
  });
  expect(styles.shellBorder).toBe('3px');
  expect(styles.shellShadow).toBe(true);
  expect(styles.faceBorder).toBe('0px');
  expect(styles.secondaryBorder).toBe('0px');
  expect(styles.rowBorder).toBe('1px');
  // The one filled teal button on the screen is the Now card's.
  const hex = styles.teal.replace('#', '');
  const rgb = `rgb(${parseInt(hex.slice(0, 2), 16)}, ${parseInt(hex.slice(2, 4), 16)}, ${parseInt(hex.slice(4, 6), 16)})`;
  expect(styles.ctaFilled).toBe(rgb);
  await expectHealthy(page);
});

// One-thread acceptance: exactly one filled teal button on Today for each primary kind, and it is
// the Now card's. Measured by computed background against --fd-teal across every control in the
// main column and the rail -- a second teal fill anywhere on the screen fails here.
async function otfExpectOneTealFill(page) {
  const fills = await page.evaluate(() => {
    const teal = getComputedStyle(document.documentElement).getPropertyValue('--fd-teal').trim().replace('#', '');
    const rgb = `rgb(${parseInt(teal.slice(0, 2), 16)}, ${parseInt(teal.slice(2, 4), 16)}, ${parseInt(teal.slice(4, 6), 16)})`;
    // Controls and their labelled parts: a button, a link, or a span with a label (the 7px
    // .fd-quicktool__dot marks are decoration, not buttons -- they carry no text).
    const controls = [...document.querySelectorAll('.fd-today button, .fd-today a, .fd-today button > span, .fd-today a > span')]
      .filter(el => el.tagName !== 'SPAN' || el.textContent.trim().length > 0);
    return controls.filter(el => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(el).backgroundColor === rgb;
    }).map(el => ({ label: `${el.tagName.toLowerCase()}.${String(el.className).split(' ').slice(0, 2).join('.')} "${el.textContent.trim().slice(0, 30)}"`, insideNow: !!el.closest('.fd-now') }));
  });
  expect(fills.map(f => f.label), 'exactly one filled teal control, inside the Now card').toHaveLength(1);
  expect(fills[0].insideNow).toBe(true);
}

for (const [kind, storage] of [
  ['resume', { cw_sess_v1: OTF.capsule, cw_block_v1: OTF.block, cw_srs_v1: OTF.srs, cw_capture_v1: OTF.capture }],
  ['block', { cw_block_v1: OTF.block, cw_srs_v1: OTF.srs, cw_capture_v1: OTF.capture }],
  ['due', { cw_srs_v1: OTF.srs, cw_capture_v1: OTF.capture }],
  ['week', { cw_capture_v1: OTF.capture }],
]) {
  for (const viewport of [PHONE, DESKTOP]) {
    test(`One thread: ${kind} primary at ${viewport.width}px -- one Now card, one filled teal button, first after the heading, in the first screen`, async ({ page }, testInfo) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await seedClassic(page, testInfo, { storage });
      await page.goto('/');
      await otfExpectOnePrimary(page);
      await expect(page.locator('.fd-now')).toHaveCount(1);
      await expect(page.locator('.fd-now')).toHaveClass(new RegExp(`fd-now--${kind}\\b`));
      await otfExpectPrimaryIsFirstFocusable(page);
      await otfExpectOneTealFill(page);
      // First after the heading: nothing interactive between the H1 and the Now card except the
      // eyebrow's Change week link and the six thread nodes, and the whole card is in the first screen.
      const geometry = await page.evaluate(() => {
        const h1 = document.querySelector('.fd-today__h1').getBoundingClientRect();
        const now = document.querySelector('.fd-now').getBoundingClientRect();
        const between = [...document.querySelectorAll('.fd-today button, .fd-today a')].filter(el => {
          const b = el.getBoundingClientRect();
          return b.top >= h1.bottom - 1 && b.bottom <= now.top + 1 && b.width > 0;
        }).map(el => String(el.className).split(' ')[0]);
        const dock = document.querySelector('.fd-dock');
        const fold = dock && getComputedStyle(dock).display !== 'none' ? dock.getBoundingClientRect().top : innerHeight;
        return { nowTop: now.top, nowBottom: now.bottom, h1Bottom: h1.bottom, between: [...new Set(between)], fold };
      });
      expect(geometry.nowTop).toBeGreaterThan(geometry.h1Bottom);
      expect(geometry.between.every(c => c === 'fd-thread__node')).toBe(true);
      expect(geometry.nowBottom, 'the whole Now card is in the first screen').toBeLessThanOrEqual(geometry.fold);
      await expectHealthy(page);
    });
  }
}

test('One Thing First A2: remove the capsule and the live block wins', async ({ page }, testInfo) => {
  await seedClassic(page, testInfo, { storage: { cw_block_v1: OTF.block, cw_srs_v1: OTF.srs, cw_capture_v1: OTF.capture } });
  await page.goto('/');
  await otfExpectOnePrimary(page);
  await expect(page.locator('.fd-primary .fd-block.is-live .fd-block__kicker')).toHaveText('Your 10-minute block');
  await expect(page.locator('.fd-primary [data-block-continue]')).toHaveClass(/fd-btn--primary/);
  await expect(page.locator('.fd-resume')).toHaveCount(0);
  // One-thread (README §1.5): the preparation chooser sits AFTER the Also rows at every primary
  // kind -- it no longer precedes a primary timed block -- and keeps its open state and copy.
  await otfExpectPrimaryIsFirstFocusable(page);
  await expect(page.locator('.fd-purpose')).toHaveAttribute('open', '');
  expect(await page.locator('.fd-purpose').evaluate(el => !!(el.compareDocumentPosition(document.querySelector('.fd-alsolist')) & Node.DOCUMENT_POSITION_PRECEDING))).toBe(true);
  expect(await page.locator('.fd-purpose').evaluate(el => !!(el.compareDocumentPosition(document.querySelector('.fd-listhead')) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await otfExerciseVisitAndBack(page);
  await expect(page.locator('.fd-primary .fd-block.is-live')).toHaveCount(1);
  await expectHealthy(page);
});

test('One Thing First A2: remove the block and the dues win', async ({ page }, testInfo) => {
  await seedClassic(page, testInfo, { storage: { cw_srs_v1: OTF.srs, cw_capture_v1: OTF.capture } });
  await page.goto('/');
  await otfExpectOnePrimary(page);
  await expect(page.locator('.fd-primary .fd-due.is-primary .fd-due__kicker')).toHaveText('Clear what’s due');
  await expect(page.locator('.fd-primary .fd-due__label')).toHaveText('2 reviews due');
  await expect(page.locator('.fd-block:not(.is-live)')).toHaveCount(1, 'the planner face is demoted');
  await otfExpectPrimaryIsFirstFocusable(page);
  await otfExerciseVisitAndBack(page);
  await expectHealthy(page);
});

test('One Thing First A2: clear the dues and Continue leads, with the rows below it', async ({ page }, testInfo) => {
  await seedClassic(page, testInfo, { storage: { cw_capture_v1: OTF.capture } });
  await page.goto('/');
  await otfExpectOnePrimary(page);
  await expect(page.locator('.fd-primary')).toHaveCount(0);
  await expect(page.locator('.fd-continue:not(.is-secondary)')).toHaveCount(1);
  await expect(page.locator('.fd-now.fd-now--week .fd-continue')).toHaveCount(1);
  // Now card · offline receipt · plan card · "Also today" · its rows (planner, saved questions) · chooser · week.
  // (The exam-date nudge, present on the exam path only, sits between the chooser and the week.)
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.fd-today__main > *')].map(el => el.className.split(' ')[0]).filter(c => c !== 'fd-today__exam').slice(0, 7)))
    .toEqual(['fd-now', 'fd-offline', 'fd-plancard', 'fd-sectionhead', 'fd-alsolist', 'fd-purpose', 'fd-listhead']);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.fd-alsolist .fd-also__row > *:first-child')].map(el => el.className.split(' ')[0])))
    .toEqual(['fd-study-planner', 'fd-capture']);
  await otfExpectPrimaryIsFirstFocusable(page);
  await otfExerciseVisitAndBack(page);
  await expectHealthy(page);
});

test('One Thing First A2: a completed week looks ahead and offers a fresh set', async ({ page }, testInfo) => {
  await seedClassic(page, testInfo, { storage: {} });
  await page.goto('/');
  await expect(page.locator('.fd-today')).toBeVisible();
  // Mark the week complete through the real toggles, not a seeded store: a tool's done state is
  // week-scoped (fd_state.js practiceWeeks), so a legacy {done:true} seed leaves every tool row
  // undone and the week never completes on an audience whose week 1 carries a tool.
  const total = await page.locator('.fd-list [data-fd-toggle]').count();
  expect(total).toBeGreaterThan(0);
  for (let i = 0; i < total; i += 1) {
    const undone = page.locator('.fd-list [data-fd-toggle][aria-pressed="false"]');
    if (await undone.count() === 0) break;
    await undone.first().click();
    await expect(page.locator('.fd-list [data-fd-toggle][aria-pressed="true"]')).toHaveCount(i + 1);
  }
  await expect(page.locator('.fd-list [data-fd-toggle][aria-pressed="false"]')).toHaveCount(0);
  // Marking a topic done seeds a review card that is due at once (seedSRS), so the moment the
  // week completes, reviews outrank the look-ahead card — the rule working as written. Pin that,
  // then clear the dues to isolate the "week complete, nothing else pending" state.
  await otfExpectOnePrimary(page);
  await expect(page.locator('.fd-primary .fd-due.is-primary')).toHaveCount(1);
  await expect(page.locator('.fd-continue.is-secondary .fd-continue__kicker')).toHaveClass(/is-complete/);
  await page.evaluate(() => {
    sessionStorage.setItem('__fd_test_preserve_seed', '1');
    localStorage.removeItem('cw_srs_v1');
  });
  await page.reload();
  await otfExpectOnePrimary(page);
  await expect(page.locator('.fd-continue:not(.is-secondary) .fd-continue__title')).toHaveText(/^Preview Week \d+$/);
  await expect(page.locator('.fd-continue:not(.is-secondary) .fd-continue__cta')).toHaveText('Preview week →');
  await expect(page.locator('.fd-now.fd-now--ahead .fd-freshset[data-fd-open="question-bank-practice.html"]')).toHaveCount(1);
  await otfExpectPrimaryIsFirstFocusable(page);
  const before = await page.evaluate(() => localStorage.getItem('cw_progress_v1'));
  await page.locator('.fd-freshset').click();
  await expect(page).toHaveURL(/tool=question-bank-practice\.html/);
  expect(await page.evaluate(() => localStorage.getItem('cw_progress_v1'))).toBe(before);
  await page.goBack();
  await expect(page.locator('.fd-continue:not(.is-secondary)')).toHaveCount(1);
  await expectHealthy(page);
});

test('One Thing First A2: no rotation week — the setup CTA leads', async ({ page }, testInfo) => {
  const role = audience(testInfo).role;
  await freezeTime(page);
  await page.addInitScript((browseRole) => {
    if (sessionStorage.getItem('__fd_test_preserve_seed') === '1') return;
    localStorage.removeItem('cw_rotation_start');
    localStorage.setItem('cw_home_v1', 'classic');
    localStorage.setItem('cw_frontdoor_v1', JSON.stringify({ screen: 'app', role: browseRole, tab: 'today', viewWeek: 1, browsing: true }));
  }, role);
  await page.goto('/');
  await otfExpectOnePrimary(page);
  await expect(page.locator('.fd-setupcta')).toHaveCount(1);
  await expect(page.locator('.fd-now.fd-now--setup .fd-setupcta')).toHaveCount(1);
  await expect(page.locator('.fd-primary, .fd-continue')).toHaveCount(0);
  // Setup copy (README, "Setup (no week)"): eyebrow, H1 "Today", kicker, title, button; no Change
  // week link -- the card IS the week action -- and no week list or case step.
  await expect(page.locator('.fd-today__sub')).toHaveText(/^[A-Z][a-z]+day · browsing — no week set$/);
  await expect(page.locator('.fd-today__h1')).toHaveText('Today');
  await expect(page.locator('.fd-setupcta__kicker')).toHaveText('30-second setup');
  await expect(page.locator('.fd-setupcta__title')).toHaveText('Set your rotation week → get a real Today');
  await expect(page.locator('.fd-setupcta__cta')).toHaveText('Set rotation week');
  await expect(page.locator('.fd-today__changeweek, .fd-listhead, .fd-unit')).toHaveCount(0);
  await otfExpectPrimaryIsFirstFocusable(page);
  await otfExpectOneTealFill(page);
  await page.locator('.fd-setupcta').click();
  await expect(page.getByRole('heading', { name: 'Where in the rotation?' })).toBeVisible();
  await expectHealthy(page);
});

test('One Thing First A2: cw_last names an undone week read that is not the Continue target — "You were reading" leads', async ({ page }, testInfo) => {
  await seedClassic(page, testInfo, { storage: {} });
  await page.goto('/');
  await expect(page.locator('.fd-today')).toBeVisible();
  const candidate = await page.evaluate(() => {
    const target = document.querySelector('.fd-continue[data-fd-open]')?.getAttribute('data-fd-open');
    const rows = [...document.querySelectorAll('.fd-list .fd-row')];
    for (const row of rows) {
      const ref = row.querySelector('.fd-row__open')?.getAttribute('data-fd-open');
      // A reading carries no type chip (2026-10-01); only tools and references are labelled.
      const isRead = !row.querySelector('.fd-chip');
      const done = row.querySelector('.fd-check')?.classList.contains('is-done');
      if (ref && ref !== target && isRead && !done) return ref;
    }
    return null;
  });
  test.skip(!candidate, 'this audience’s week 1 has only one undone read, so the row can never lead here');
  await page.evaluate((ref) => {
    sessionStorage.setItem('__fd_test_preserve_seed', '1');
    localStorage.setItem('cw_last', ref);
  }, candidate);
  await page.reload();
  await otfExpectOnePrimary(page);
  await expect(page.locator('.fd-primary .fd-lastread.is-primary')).toHaveAttribute('data-fd-open', candidate);
  await expect(page.locator('.fd-primary .fd-lastread__kicker')).toHaveText('Pick up where you left off');
  await expect(page.locator('.fd-primary .fd-lastread__title')).toHaveText(/^You were reading: /);
  await expect(page.locator('.fd-continue')).toHaveClass(/is-secondary/);
  await otfExpectPrimaryIsFirstFocusable(page);
  await otfExerciseVisitAndBack(page);
  await expectHealthy(page);
});

// ---- "New this week": the Case-of-the-Week announcement row (2026-10-17) -----------------------
// FD_COTW_NEWEST is build-injected per site (cotw_archive_block.newest); fd_today.js shows the row
// only from the registry date through the six days after it. FROZEN_NOW (2026-08-17) is before
// every edition that will ever be newest, so every other Today assertion in this file is untouched;
// this test moves the clock onto the edition's own date and back.
test('Today announces the newest Case of the Week only in the week it ships, as an Also-today row that opens the case', async ({ page }, testInfo) => {
  const twin = isResidentProject(testInfo.project.name) ? 'res' : 'ms3';
  await seedClassic(page, testInfo, { storage: { cw_capture_v1: OTF.capture } });
  await page.goto('/');
  await otfExpectOnePrimary(page);
  const newest = await page.evaluate(() => (typeof FD_COTW_NEWEST === 'object' ? FD_COTW_NEWEST : null));
  expect(newest, 'the served shell embeds the newest edition').toBeTruthy();
  expect(newest.slug).toMatch(new RegExp(`^cotw_\\d{8}_[a-z0-9]+_${twin}\\.md$`));
  expect(newest.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  await expect(page.locator('.fd-newcase')).toHaveCount(0);
  // On the registry date the row is in "Also today", before saved questions, and never the primary.
  const [y, m, d] = newest.date.split('-').map(Number);
  await page.clock.setFixedTime(new Date(y, m - 1, d, 12, 0, 0));
  await page.reload();
  await otfExpectOnePrimary(page);
  const row = page.locator('.fd-alsolist .fd-also__row:has(> .fd-newcase)');
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute('data-fd-mark', 'ring');
  await expect(row.locator('.fd-newcase')).toHaveAttribute('data-fd-open', newest.slug);
  await expect(row.locator('.fd-newcase__kicker')).toHaveText('New this week · Case of the Week');
  await expect(row.locator('.fd-newcase__title')).toHaveText(newest.title);
  // A case still awaiting faculty review carries the compact pending mark; a reviewed one does not.
  const ledger = await (await requestGetWithRetry(page.request, '/governance.json')).json();
  const pending = !!(ledger.items[newest.slug] && ledger.items[newest.slug].status === 'pending');
  await expect(row.locator('.fd-kit__pending')).toHaveCount(pending ? 1 : 0);
  await expect(page.locator('.fd-primary .fd-newcase, .fd-now .fd-newcase')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.fd-alsolist .fd-also__row > *:first-child')].map(el => el.className.split(' ')[0])))
    .toEqual(['fd-study-planner', 'fd-newcase', 'fd-capture']);
  await otfExpectPrimaryIsFirstFocusable(page);
  await row.locator('.fd-newcase').click();
  // The slug is data, not a pattern: compare the query parameter rather than building a RegExp from it.
  await page.waitForURL((url) => url.searchParams.get('page') === newest.slug);
  await expect(page.locator('.fd-article__h1')).toBeVisible();
  await expectHealthy(page);
  // Day eight: gone on its own.
  await page.clock.setFixedTime(new Date(y, m - 1, d + 7, 12, 0, 0));
  await page.goto('/');
  await otfExpectOnePrimary(page);
  await expect(page.locator('.fd-newcase')).toHaveCount(0);
  await expectHealthy(page);
});

test('Nov 23 case keeps rendered learner guidance aligned and faculty notes private', async ({ page }, testInfo) => {
  const resident = isResidentProject(testInfo.project.name);
  const slug = `cotw_20261123_bpd_${resident ? 'res' : 'ms3'}.md`;
  await seedApp(page, testInfo);
  for (const viewport of [PHONE, DESKTOP]) {
    await page.setViewportSize(viewport);
    await page.goto(`/?page=${slug}`);
    await expect(page.locator('.fd-article__h1')).toBeVisible();
    const body = page.locator('.fd-article__body');
    // The Ward practice panel sits beneath the title, outside the article body, since #1293.
    const panel = page.locator('.practice-panel');
    const privateNotes = /facilitator notes|not for learner distribution|assess trauma first|men carry this pattern as often as women|is not bipolar disorder/i;
    await expect(body).toContainText('no statistically significant sex difference');
    await expect(panel).toContainText('what evidence would change your working formulation');
    await expect(body).not.toContainText(privateNotes);
    await expect(panel).not.toContainText(privateNotes);
    if (resident) {
      await expect(body).toContainText('Decreased need for sleep can support hypomania but is not required.');
    }
  }
});

test('One Thing First D2: the Today shortcuts are unchanged with a primary present', async ({ page }, testInfo) => {
  await seedClassic(page, testInfo, { storage: { cw_srs_v1: OTF.srs } });
  await page.goto('/');
  await otfExpectOnePrimary(page);
  // Library-first key order (D53 option B): 1 Library · 2 This week · 3 Path · 4 Care.
  await page.keyboard.press('3');
  await expect(page.locator('[data-fd-tab="path"]:is(.fd-tab,.fd-dock__item):visible')).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('2');
  await expect(page.locator('[data-fd-tab="today"]:visible')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator(OTF_PRIMARY)).toHaveCount(1);
  await page.keyboard.press('/');
  await expect(page.locator('.fd-searchpanel__input')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.fd-searchpanel__input')).toHaveCount(0);
  await expect(page.locator(OTF_PRIMARY)).toHaveCount(1);
  await expectHealthy(page);
});

test('One Thing First E: 390x844, reduced motion — the primary is above the fold, no overflow, 44px controls', async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seedClassic(page, testInfo, { storage: { cw_sess_v1: OTF.capsule, cw_block_v1: OTF.block, cw_srs_v1: OTF.srs, cw_capture_v1: OTF.capture } });
  await page.goto('/');
  await otfExpectOnePrimary(page);
  const geometry = await page.evaluate((sel) => {
    const lead = document.querySelector(sel).getBoundingClientRect();
    const measure = (q) => [...document.querySelectorAll(q)].map(el => ({ q, h: Math.round(el.getBoundingClientRect().height), text: el.textContent.trim().slice(0, 30) }));
    return {
      bottom: lead.bottom,
      dockTop: document.querySelector('.fd-dock').getBoundingClientRect().top,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      newControls: measure('.fd-primary button, .fd-primary a, .fd-due, .fd-resume__link, .fd-lastread, .fd-block button, .fd-freshset, .fd-thread__node, .fd-today__changeweek'),
      captureControls: measure('.fd-capture button'),
    };
  }, OTF_PRIMARY);
  // The fold is the top of the fixed phone dock, not the viewport edge. Measured against 844 this
  // passed on the student site with the card ending at 841px while its button sat under the dock
  // (2026-09-26 fold probe); see the per-state test below for the other primaries.
  expect(geometry.dockTop).toBeLessThan(844);
  expect(geometry.bottom, 'the whole primary card clears the dock').toBeLessThanOrEqual(geometry.dockTop);
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.clientWidth);
  for (const c of geometry.newControls) expect(c.h, `${c.q} "${c.text}"`).toBeGreaterThanOrEqual(44);
  // The capture triage predates this work. It is measured here for the first time; a miss is a
  // pre-existing finding to report in the PR, not something to fix in this change.
  for (const c of geometry.captureControls) expect.soft(c.h, `capture control "${c.text}" (pre-existing surface)`).toBeGreaterThanOrEqual(44);
  await expectHealthy(page);
});

// Every other primary Today can lead with, measured the same way. Each case first proves it is
// the state it claims (the right primary; and, since D2, the 7-day strip is NEVER on Today -- it
// opens Learning activity & review instead), so a seed that silently stopped producing a state
// fails here instead of measuring something else.
const OTF_SRS_NOT_DUE = { ...OTF.srs, cards: Object.fromEntries(Object.entries(OTF.srs.cards)
  .map(([id, card]) => [id, { ...card, due: OTF_NOW + 48 * OTF_HOUR }])) };
for (const [name, storage, check] of [
  ['reviews due', { cw_srs_v1: OTF.srs }, async (page) => {
    await expect(page.locator('.fd-primary .fd-due.is-primary')).toHaveCount(1);
    await expect(page.locator('.fd-consistency')).toHaveCount(0);
  }],
  ['this week, first visit', {}, async (page) => {
    await expect(page.locator('.fd-continue:not(.is-secondary)')).toHaveCount(1);
    await expect(page.locator('.fd-consistency')).toHaveCount(0);
  }],
  ['this week, returning learner (the 7-day strip now lives in the learning record)', { cw_srs_v1: OTF_SRS_NOT_DUE }, async (page) => {
    await expect(page.locator('.fd-continue:not(.is-secondary)')).toHaveCount(1);
    await expect(page.locator('.fd-consistency')).toHaveCount(0);
    await page.locator('.fd-progresscard[data-fd-progress]:visible').first().click();
    await expect(page.locator('.fd-progress-reader .fd-consistency[role="img"]')).toHaveCount(1);
    await expect(page.locator('.fd-progress-reader .fd-consistency')).toHaveAttribute('aria-label', /^Active \d of the last 7 days$/);
    await page.goBack();
    await expect(page.locator('.fd-today')).toBeVisible();
  }],
]) {
  test(`One Thing First E2: 390x844 — ${name}: the whole primary clears the phone dock`, async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await seedClassic(page, testInfo, { storage });
    await page.goto('/');
    await otfExpectOnePrimary(page);
    await check(page);
    const g = await page.evaluate((sel) => ({
      bottom: document.querySelector(sel).getBoundingClientRect().bottom,
      dockTop: document.querySelector('.fd-dock').getBoundingClientRect().top,
    }), OTF_PRIMARY);
    expect(g.dockTop).toBeLessThan(844);
    expect(g.bottom, `${name}: primary card bottom vs dock top`).toBeLessThanOrEqual(g.dockTop);
    await expectHealthy(page);
  });
}

// ---- One Thing First Phase 2: an interrupted block resumes as the block's own step -----------
//
// The block plan's question count depends on the week's first unread page, so these read `n`
// from the planner card rather than assuming it. Driving the question bank inside the reader's
// `.toolframe` mirrors aria-live.spec.js / qbank-retired.spec.js: confidence first, then an
// option, then the two-tier rationale when one is shown, then Next.
const otfFrame = (page) => page.frameLocator('.toolframe');

async function otfAnswerOne(page) {
  const frame = otfFrame(page);
  await frame.locator('.conf-btn').first().click();
  await frame.locator('#optsList .opt').first().click();
  const rationale = frame.locator('#tier2Opts .opt').first();
  if (await rationale.count()) await rationale.click();
  await frame.locator('#nextBtn').click();
}

async function otfStartBlockFromToday(page) {
  await page.locator('[data-today-planner-toggle]').click();
  const planner = page.locator('.fd-block:not(.is-live)');
  await expect(planner).toBeVisible();
  const steps = await planner.locator('.fd-block__step .fd-block__title').allTextContents();
  const qb = steps.find((t) => /^\d+ practice question/.test(t));
  expect(qb, `plan has a question step: ${steps.join(' | ')}`).toBeTruthy();
  expect(steps[0], 'first step is a page so the receipt can count two steps').not.toMatch(/^\d+ (practice|review)/);
  const n = Number(qb.match(/^(\d+) practice/)[1]);
  await planner.locator('[data-block-start]').click();
  return { steps, n };
}

test('One Thing First B1–B3: an interrupted block question set resumes as the block\'s step and survives reload', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await seedClassic(page, testInfo, { storage: {} });
  await page.goto('/');
  await expect(page.locator('.fd-today')).toBeVisible();
  const { n } = await otfStartBlockFromToday(page);
  // Step 1 is the week's first unread page. Its primary action leads with "Mark done ·".
  await expect(page).toHaveURL(/page=[^&]+&block=1/);
  const marker = page.locator('.fd-article__actions [data-fd-toggle]');
  await expect(marker).toContainText(new RegExp(`^Mark done · Continue to your ${n} questions →$`));
  // B3 (reader): a reload keeps the same primary action label.
  await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
  await page.reload();
  await expect(page.locator('.fd-article__actions [data-fd-toggle]')).toContainText(/^Mark done · /);
  await page.locator('.fd-article__actions [data-fd-toggle]').click();
  await expect(page).toHaveURL(new RegExp(`tool=question-bank-practice\\.html&block=1&n=${n}$`));
  await expect(otfFrame(page).locator('#progLabel')).toHaveText(`Question 1 of ${n}`);
  await otfAnswerOne(page);
  await otfAnswerOne(page);
  await expect(otfFrame(page).locator('#progLabel')).toHaveText(`Question 3 of ${n}`);
  // Interrupted: back to Today. A bare "/" would re-open the stored openId (the tool); the tab
  // parameter is what clears it in fdResolveState, which is also what the Today tab button sends.
  await page.goto('/?tab=today');
  await otfExpectOnePrimary(page);
  await expect(page.locator('.fd-primary .fd-resume.is-primary .fd-resume__block')).toHaveText('Block · 1 of 2 done');
  await expect(page.locator('.fd-primary .fd-resume__link')).toHaveAttribute('href', `?tool=question-bank-practice.html&resume=1&block=1&n=${n}`);
  await expect(page.locator('.fd-block.is-live [data-block-continue]')).toHaveText(`Resume: ${n - 2} of ${n} questions left →`);
  // B3 (Today): reload keeps the same primary.
  await page.reload();
  await expect(page.locator('.fd-primary .fd-resume__block')).toHaveText('Block · 1 of 2 done');
  // B2: resume continues the count, and finishing marks the block's question step.
  await page.locator('.fd-primary .fd-resume__link').click();
  await expect(page).toHaveURL(new RegExp(`resume=1&block=1&n=${n}`));
  await expect(otfFrame(page).locator('#progLabel')).toHaveText(`Question 3 of ${n}`);
  for (let i = 2; i < n; i += 1) await otfAnswerOne(page);
  await expect(otfFrame(page).locator('.cw-receipt__blockline')).toHaveText('Block complete · 2 of 2 done');
  expect(await page.evaluate(() => localStorage.getItem('cw_block_v1'))).toBeNull();
  await expectHealthy(page);
});

test('One Thing First B4: a block past its TTL is pruned; the planner returns and an orphaned capsule resumes as an ordinary set', async ({ page }, testInfo) => {
  const stale = Object.assign({}, OTF.block, { createdAt: OTF_NOW - 13 * OTF_HOUR });
  const blockCapsule = { v: 1, sessions: { qbank: Object.assign({}, OTF.capsule.sessions.qbank, { fromBlock: true, n: 6, cat: null }) } };
  await seedClassic(page, testInfo, { storage: { cw_block_v1: stale, cw_sess_v1: blockCapsule } });
  await page.goto('/');
  await otfExpectOnePrimary(page);
  await expect(page.locator('.fd-block:not(.is-live)')).toHaveCount(1);
  await expect(page.locator('.fd-block.is-live')).toHaveCount(0);
  await expect(page.locator('.fd-primary .fd-resume__link')).toHaveAttribute('href', '?tool=question-bank-practice.html&resume=1');
  await expect(page.locator('.fd-resume__block')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('cw_block_v1'))).toBeNull();
  await expectHealthy(page);
});

// ---- One Thing First Phase 3 (F4): a guest deep link ------------------------------------------
//
// A fresh browser that follows a link to one page reads it without the wizard and is assigned no
// role (C1); a resource opened from the guest's Today pushes exactly one history entry and Back
// restores the same primary (C4); the next plain visit asks "Who's this for?" (C2); and the wizard
// from that state lands on the landing (FD_LANDING_VIEW), not on the page read as a guest (C3).
test('One Thing First C1–C4: a guest reads one linked page, keeps no role, and meets the wizard on the next plain visit', async ({ page }, testInfo) => {
  const site = audience(testInfo);
  await freezeTime(page);
  // C1 — the guest read
  await page.goto('/?page=pg_suicide.md');
  await expect(page.locator('.fd-reader .fd-article__body')).toBeVisible();
  await expect(page.getByRole('heading', { name: "Who's this for?" })).toHaveCount(0);
  await expect(page.locator('.fd-header')).not.toContainText(/undefined/);
  await page.locator('[data-fd-settings]').click();
  const chips = page.locator('.fd-choices__btn[data-fd-role]');
  await expect(chips.first()).toBeVisible();
  const pressed = await chips.evaluateAll((els) => els.map((el) => el.getAttribute('aria-pressed')));
  expect(pressed.length).toBeGreaterThan(0);
  expect(pressed.every((v) => v === 'false')).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.locator('.fd-sheet')).toHaveCount(0);
  await page.locator('.fd-reader__back').click();
  // Today for somebody who has set nothing up: the day's questions, and one row that sets the week.
  const setWeek = page.locator('.fd-homerow[data-fd-change-week]');
  await expect(page.locator('.fd-five__go')).toHaveCount(1);
  await expect(setWeek).toHaveCount(1);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('cw_frontdoor_v1') || '{}'));
  expect(Object.prototype.hasOwnProperty.call(stored, 'role')).toBe(false);
  // C4 — one history entry per navigation, same primary on Back
  const historyBefore = await page.evaluate(() => history.length);
  await page.locator('.fd-rail .fd-quicktool').first().click();
  await expect(page).toHaveURL(/tool=/);
  expect(await page.evaluate(() => history.length)).toBe(historyBefore + 1);
  await page.goBack();
  await expect(page.locator('.fd-today')).toBeVisible();
  await expect(setWeek).toHaveCount(1);
  expect(Object.prototype.hasOwnProperty.call(
    await page.evaluate(() => JSON.parse(localStorage.getItem('cw_frontdoor_v1') || '{}')), 'role')).toBe(false);
  // C2 — the next plain visit asks
  await page.goto('/');
  await expect(page.getByRole('heading', { name: "Who's this for?" })).toBeVisible();
  // C3 — the wizard from that state lands on the landing, not on the page read as a guest
  await page.locator(`[data-fd-role="${site.role}"]`).click();
  await expect(page.getByRole('heading', { name: 'Where in the rotation?' })).toBeVisible();
  await page.locator('[data-fd-week="1"]').click();
  await expect(page.locator(LANDING.surface)).toBeVisible();
  expect(new URL(page.url()).searchParams.get('page')).toBeNull();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cw_frontdoor_v1') || '{}').role)).toBe(site.role);
  await expectHealthy(page);
});

// #425 — a returning learner could not leave rotation mode: "Not on rotation — just browse" left
// cw_rotation_start stored, so the next render re-derived the week they had just left, and Back
// from Change week cleared the role while the rotation stayed behind.
test('a returning learner can leave rotation mode: browse clears the rotation, survives reload, and Back cancels safely', async ({ page }, testInfo) => {
  const site = audience(testInfo);
  await seedClassic(page, testInfo);
  await page.goto('/');
  await expect(page.locator('.fd-today')).toBeVisible();
  // The week control is Today's eyebrow link since D4 (the header pill is gone).
  const changeWeek = page.locator('.fd-today__sub .fd-today__changeweek[data-fd-change-week]');
  await expect(page.locator('.fd-today__sub')).toContainText('Week 1');
  await expect(changeWeek).toHaveText('Change week');

  // Back from a returning learner's Change week is a cancel, not a reset.
  await changeWeek.click();
  await expect(page.getByRole('heading', { name: 'Where in the rotation?' })).toBeVisible();
  await expect(page.locator('.fd-setup .fd-sub')).toHaveText('This sets your week. Change it anytime from This week or Path.');
  await page.locator('.fd-setup__back[data-fd-back]').click();
  await expect(page.locator('.fd-today')).toBeVisible();
  await expect(page.getByRole('heading', { name: "Who's this for?" })).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cw_frontdoor_v1')).role)).toBe(site.role);
  expect(await page.evaluate(() => localStorage.getItem('cw_rotation_start'))).toBe('2026-08-17');

  // Leave an ordinary task-filtered Library visit, then choose a fresh browse entrance.
  await page.locator('[data-fd-tab="library"]:visible').click();
  await page.locator('[data-fd-library-task="interview"]').click();
  await expect(page.locator('[data-fd-library-task="interview"]')).toHaveAttribute('aria-pressed','true');
  await page.locator('[data-fd-tab="today"]:visible').click();
  await changeWeek.click();
  await page.locator('[data-fd-week="0"]').click();
  await expect(page.locator('.fd-library')).toBeVisible();
  await expect(page.locator('[data-fd-library-task="all"]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.fd-collink[data-fd-open]')).toHaveCount(site.libraryCount);
  await expect(page.locator('[data-fd-change-week]')).toHaveCount(0, 'the Library carries no week control');
  expect(await page.evaluate(() => localStorage.getItem('cw_rotation_start'))).toBeNull();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cw_frontdoor_v1')).browsing)).toBe(true);

  // Reload keeps browse mode -- on Library, and after moving to Today.
  await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
  await page.reload();
  await expect(page.locator('.fd-library')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('cw_rotation_start'))).toBeNull();
  await page.locator('[data-fd-tab="today"]:visible').click();
  await expect(page.locator('.fd-today')).toContainText('browsing — no week set');
  await page.reload();
  await expect(page.locator('.fd-today')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Where in the rotation?' })).toHaveCount(0);
  await expect(page.locator('.fd-today')).toContainText('browsing — no week set');

  // Choosing a week again leaves browse mode. Without a week, the setup Now card IS the week action.
  await expect(page.locator('.fd-today__changeweek')).toHaveCount(0);
  await page.locator('.fd-setupcta[data-fd-change-week]').click();
  await page.locator('[data-fd-week="2"]').click();
  await expect(page.locator('.fd-today__sub')).toContainText('Week 2');
  await expect(page.locator('.fd-today__sub .fd-today__changeweek')).toHaveCount(1);
  expect(await page.evaluate(() => localStorage.getItem('cw_rotation_start'))).not.toBeNull();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cw_frontdoor_v1')).browsing)).toBe(false);
});

// #429 — "patient refuses medication" ranked Consult Questions, Delirium, Decisional Capacity; the
// tool that answers the question is now first, the consult sheet is still one row below it, and a
// crisis phrasing still routes to the suicide protocol ahead of everything.
test('a medication-refusal search ranks Decisional Capacity first without weakening crisis routing', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/');
  await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
  const input = page.locator('.fd-searchpanel__input');
  await expect(input).toBeFocused();
  await input.fill('patient refuses medication');
  await expect(page.locator('.fd-result').first()).toHaveAttribute('data-fd-open', 'capacity.html');
  await expect(page.locator('.fd-result[data-fd-safety="exp_consult.md"]')).toHaveCount(1);
  await input.fill('she said she wants to die');
  await expect(page.locator('.fd-result').first()).toHaveAttribute('data-fd-safety', 'pg_suicide.md');
  await expectHealthy(page);
});

test('Patient care resources is a safe, responsive fourth destination and search Enter opens its fixed URL', async ({ page }, testInfo) => {
  const expectedUrls = [
    'https://reconnect-tools.netlify.app/tools/reconnect-resource-finder-v7.html',
    'https://reconnect-tools.netlify.app/tools/recovery-meeting-calendar.html',
    'https://mental-health-education-library.netlify.app/patient',
    'https://reconnect-tools.netlify.app/tools/podcast-navigator.html',
    'https://reconnect-tools.netlify.app/tools/relational-bibliotherapy.html',
  ];
  const navigatorCases = [
    ['services', 'resource-finder', ['meeting-calendar']],
    ['meetings', 'meeting-calendar', ['resource-finder']],
    ['explain', 'education-library', ['book-shelf', 'podcast-navigator']],
    ['listen', 'podcast-navigator', ['education-library', 'book-shelf']],
    ['books', 'book-shelf', ['education-library', 'podcast-navigator']],
    ['family-conversation', 'education-library', ['book-shelf', 'podcast-navigator']],
  ];
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedApp(page, testInfo);
  await page.goto('/?tab=care');

  const tabs = page.locator('.fd-tab');
  await expect(tabs).toHaveCount(4);
  expect(await tabs.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-fd-tab'))))
    .toEqual(['library', 'today', 'path', 'care']);
  const careTab = page.locator('.fd-tabs [data-fd-tab="care"]:visible');
  await expect(careTab).toHaveAttribute('aria-current', 'page');
  await expect(careTab).toHaveAccessibleName('Patient care resources');
  // The tab just before Care (Path, since the library-first order) -- Care still sits apart.
  const beforeCareBox = await page.locator('.fd-tabs [data-fd-tab="path"]:visible').boundingBox();
  const careBox = await careTab.boundingBox();
  expect(careBox.x - (beforeCareBox.x + beforeCareBox.width)).toBeGreaterThan(80);

  const links = page.locator('.fd-carelink');
  await expect(links).toHaveCount(5);
  expect(await links.evaluateAll(nodes => nodes.map(node => ({
    href: node.href, target: node.target, rel: node.rel,
  })))).toEqual(expectedUrls.map(href => ({ href, target: '_blank', rel: 'noopener noreferrer' })));
  await expect(page.locator('[data-teaching-resource="family-therapy-companion"]')).toHaveCount(0);
  expect(await page.locator('.fd-care-page').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  const fullListOrder = await links.evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-care-resource')));
  const fixedUrlById = Object.fromEntries(fullListOrder.map((id, index) => [id, expectedUrls[index]]));
  const canonicalTitleById = Object.fromEntries(await links.evaluateAll(nodes => nodes.map(node => [
    node.getAttribute('data-care-resource'),
    node.querySelector('.fd-carelink__title').textContent.trim(),
  ])));
  const choices = page.locator('[data-fd-care-intent]');
  await expect(choices).toHaveCount(6);
  const careStatus = page.locator('#careNavigatorStatus');
  await expect(careStatus).toHaveCount(1);
  await expect(careStatus).toHaveText('');
  expect(await page.evaluate(() => {
    const status = document.getElementById('careNavigatorStatus');
    window.__careStatusBeforeChoice = status;
    return !document.getElementById('content').contains(status);
  })).toBe(true);
  expect(await choices.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-fd-care-intent'))))
    .toEqual(navigatorCases.map(([id]) => id));
  expect(await choices.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-pressed'))))
    .toEqual(navigatorCases.map(() => 'false'));
  await expect(page.locator('.fd-care-navigator__result')).toHaveCount(0);
  const originalUrl = page.url();
  const storageBefore = await page.evaluate(() => ({
    local: Object.fromEntries(Object.keys(localStorage).map(key => [key, localStorage.getItem(key)])),
    session: Object.fromEntries(Object.keys(sessionStorage).map(key => [key, sessionStorage.getItem(key)])),
  }));
  const cookiesBefore = await page.context().cookies();

  for (const [intentId, primaryId, alternativeIds] of navigatorCases) {
    const choice = page.locator(`[data-fd-care-intent="${intentId}"]`);
    await choice.focus();
    await page.keyboard.press('Enter');
    await expect(choice).toBeFocused();
    await expect(choice).toHaveAttribute('aria-pressed', 'true');
    expect(await choices.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-pressed'))))
      .toEqual(navigatorCases.map(([id]) => id === intentId ? 'true' : 'false'));
    const selectedCheck = choice.locator('.fd-care-navigator__check');
    await expect(selectedCheck).toBeVisible();
    await expect(selectedCheck).toHaveText('✓');
    const checkPaint = await selectedCheck.evaluate(el => ({
      color: getComputedStyle(el).color,
      background: getComputedStyle(el).backgroundColor,
    }));
    expect(checkPaint.color).not.toBe('rgba(0, 0, 0, 0)');
    expect(checkPaint.color).not.toBe(checkPaint.background);
    await expect(page.locator('.fd-care-navigator__result')).toBeVisible();
    const recommendations = page.locator('.fd-care-navigator__link');
    expect(await recommendations.evaluateAll(nodes => nodes.map(node => ({
      id: node.getAttribute('data-care-resource'), href: node.href,
      target: node.target, rel: node.rel,
    })))).toEqual([primaryId, ...alternativeIds].map(id => ({
      id, href: fixedUrlById[id], target: '_blank', rel: 'noopener noreferrer',
    })));
    expect(await recommendations.evaluateAll(nodes => nodes.map(node =>
      node.querySelector('.fd-care-navigator__link-title').textContent.trim())))
      .toEqual([primaryId, ...alternativeIds].map(id => canonicalTitleById[id]));
    await expect(recommendations.first()).toContainText('Best starting point');
    const selectedLabel = await choice.locator('span:last-child').textContent();
    await expect(careStatus)
      .toHaveText(`Selected ${selectedLabel}. Best starting point: ${canonicalTitleById[primaryId]}.`);
    expect(await page.evaluate(() => window.__careStatusBeforeChoice
      === document.getElementById('careNavigatorStatus'))).toBe(true);
    expect(await links.evaluateAll(nodes =>
      nodes.map(node => node.getAttribute('data-care-resource')))).toEqual(fullListOrder);
  }

  const storageAfter = await page.evaluate(() => ({
    local: Object.fromEntries(Object.keys(localStorage).map(key => [key, localStorage.getItem(key)])),
    session: Object.fromEntries(Object.keys(sessionStorage).map(key => [key, sessionStorage.getItem(key)])),
  }));
  expect(storageAfter).toEqual(storageBefore);
  expect(await page.context().cookies()).toEqual(cookiesBefore);
  expect(page.url()).toBe(originalUrl);

  await choices.first().focus();
  for (let index = 0; index < navigatorCases.length; index += 1) {
    await expect(choices.nth(index)).toBeFocused();
    await page.keyboard.press('Tab');
  }
  await expect(page.getByRole('button', {name:'Open Family Meeting Playbook', exact:true})).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.fd-care-navigator__link').first()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.fd-care-navigator__alternatives .fd-care-navigator__link').first()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('.fd-care-navigator__alternatives .fd-care-navigator__link').last()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-fd-care-clear]')).toBeFocused();

  await page.locator('[data-fd-care-intent="services"]').click();
  const externalNavigations = [];
  await page.context().route(expectedUrls[0], route => {
    expect(route.request().isNavigationRequest()).toBe(true);
    externalNavigations.push(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>Resource Finder destination fixture</title>',
    });
  });
  const recommendationPopup = page.waitForEvent('popup');
  await page.locator('[data-care-recommendation="resource-finder"]').click();
  const recommendationPage = await recommendationPopup;
  await expect.poll(() => recommendationPage.url()).toBe(expectedUrls[0]);
  expect(externalNavigations).toEqual([expectedUrls[0]]);
  await recommendationPage.close();
  await expect(careTab).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.fd-reader,.fd-search')).toHaveCount(0);
  expect(page.url()).toBe(originalUrl);
  await page.locator('[data-fd-care-clear]').click();
  await expect(careStatus).toHaveText('');
  await expect(choices.first()).toBeFocused();
  await expect(page.locator('.fd-care-navigator__result')).toHaveCount(0);

  await page.keyboard.press('Space');
  await expect(choices.first()).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.fd-tabs [data-fd-tab="library"]:visible').click();
  await expect(careStatus).toHaveText('');
  await page.locator('.fd-tabs [data-fd-tab="care"]:visible').click();
  await expect(page.locator('.fd-care-navigator__result')).toHaveCount(0);
  await choices.first().click();
  await page.reload();
  await expect(page.locator('#careNavigatorStatus')).toHaveText('');
  await expect(page.locator('.fd-care-navigator__result')).toHaveCount(0);
  expect(await links.evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('data-care-resource')))).toEqual(fullListOrder);

  await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
  const input = page.locator('.fd-searchpanel__input');
  await input.fill('housing help');
  await expect(page.locator('.fd-result').first()).toHaveAttribute('data-care-resource', 'resource-finder');
  await input.press('Enter');
  // C2: Enter shows the list (focus on the first row, the care link); the next Enter follows it.
  await expect(page.locator('.fd-result').first()).toBeFocused();
  const popupPromise = page.waitForEvent('popup');
  await page.keyboard.press('Enter');
  const popup = await popupPromise;
  await expect.poll(() => popup.url()).toBe(expectedUrls[0]);
  await popup.close();
  await input.press('Escape');
  await expect(page.locator('.fd-search')).toHaveCount(0);

  await page.setViewportSize(PHONE);
  await expect(careTab).toBeHidden();
  await expect(page.locator('.fd-dock:visible button:visible')).toHaveCount(5);
  await expect(page.locator('.fd-dock:visible [data-fd-tab="care"]')).toHaveAttribute('aria-current', 'page');
  expect(await page.locator('.fd-tabs').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.locator('.fd-care-page').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  await page.locator('.fd-dock:visible [data-fd-tab="library"]').click();
  const teaching = page.locator('[data-teaching-resource="family-therapy-companion"]');
  await expect(teaching).toHaveAccessibleName(/Family Therapy Seminar Companion.*opens in a new tab/);

  // Modify only this browser's served HTML, before its in-script index is built.
  // The Front Door script keeps FD_INDEX private, so page.evaluate cannot reach it.
  let careFixture = 'long-copy';
  await page.route(/\/(?:\?[^/]*)?$/, async route => {
    const response = await routeFetchWithRetry(route);
    const needle = '  var FD_INDEX=FD_CANONICAL_INDEX;';
    const original = await response.text();
    expect(original.split(needle)).toHaveLength(2);
    const mutation = careFixture === 'long-copy'
      ? '  var careServices=FD_INDEX.careNavigator.find(function(intent){return intent.id==="services";});\n'
        + '  careServices.label="W".repeat(64);careServices.explanation="W".repeat(160);'
      : '  FD_INDEX.careNavigator=[];';
    await route.fulfill({ response, body: original.replace(needle, `${needle}\n${mutation}`) });
  });
  await page.goto('/?tab=care');
  await choices.first().click();
  await page.setViewportSize({ width: 320, height: 844 });
  const firstChoice = await choices.nth(0).boundingBox();
  const secondChoice = await choices.nth(1).boundingBox();
  expect(firstChoice).not.toBeNull();
  expect(secondChoice).not.toBeNull();
  expect(Math.abs(secondChoice.x - firstChoice.x)).toBeLessThan(1);
  expect(secondChoice.y).toBeGreaterThan(firstChoice.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await choices.nth(2).click();
  const selectedControls = page.locator('.fd-care-navigator [data-fd-care-intent]:visible, '
    + '.fd-care-navigator__result .fd-care-navigator__link:visible, '
    + '.fd-care-navigator__result [data-fd-care-clear]:visible');
  await expect(selectedControls).toHaveCount(10);
  for (const control of await selectedControls.all()) {
    const box = await control.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await choices.first().click();

  await page.setViewportSize({ width: 640, height: 844 });
  await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.evaluate(() => { document.documentElement.style.zoom = ''; });

  careFixture = 'no-navigator';
  await page.reload();
  await expect(page.locator('.fd-care-navigator')).toHaveCount(0);
  await expect(page.locator('#careNavigatorStatus')).toHaveText('');
  await expect(links).toHaveCount(5);
  expect(await links.evaluateAll(nodes => nodes.map(node => ({
    id: node.getAttribute('data-care-resource'), href: node.href,
  })))).toEqual(fullListOrder.map((id, index) => ({ id, href: expectedUrls[index] })));
  await expectHealthy(page);
});

// The in-flow Today row (#748) was the phone route to Care, then the header shortcut .fd-carebtn
// (2026-09-24 to 2026-10-04). Both are gone: the dock's fixed Care slot is the one phone route (the
// same destination the tab row carries on wider screens), and no copy of it sits in Today or the
// header. APP's On shift keeps its own in-flow entry (app-pathway.spec.js).
test('Patient care resources stays reachable through the dock\'s fixed Care slot and the wide tab', async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  await seedApp(page, testInfo);
  await page.goto('/?tab=today');
  await expect(page.locator('.fd-today .fd-care-entry, .fd-header__actions [data-fd-tab="care"], .fd-carebtn')).toHaveCount(0);
  const entry = page.locator('.fd-dock [data-fd-tab="care"]:visible');
  await expect(entry).toBeVisible();
  await expect(entry).toHaveAccessibleName('Patient care resources');
  await expect(entry).toHaveText('Care');
  expect((await entry.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await expect(page.locator('.fd-dock:visible button:visible')).toHaveCount(5);
  await entry.click();
  await expect(page.locator('.fd-care-page')).toBeVisible();
  await expect(page.locator('.fd-care-pack')).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('tab')).toBe('care');
  await expect(entry).toHaveAttribute('aria-current', 'page');

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?tab=today');
  await expect(page.locator('.fd-care-entry')).toBeHidden();
  await page.locator('.fd-tabs [data-fd-tab="care"]:visible').click();
  await expect(page.locator('.fd-care-page')).toBeVisible();
  await expectHealthy(page);
});

test('Care Quick Share keeps exact links transient, keyboard-safe, and usable at 320 px', async ({ page }, testInfo) => {
  await enablePatientSharing(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: text => {
        window.__careCopied = text;
        return window.__careCopyReject ? Promise.reject(new Error('blocked')) : Promise.resolve();
      } },
    });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedApp(page, testInfo);
  await page.goto('/?tab=care');
  const storageBeforeShare = await page.evaluate(() => localStorage.getItem('cw_frontdoor_v1'));

  const finder = page.locator('.fd-careitem').filter({ has: page.locator('[data-care-resource="resource-finder"]') });
  const showQr = finder.locator('[data-fd-care-share="resource-finder"]');
  const shelfPack = finder.locator('[data-fd-care-pack="resource-finder"]');
  await expect(showQr).toHaveAccessibleName('Show QR for Find services and community supports');
  await showQr.click();

  const drawer = page.locator('.fd-care-share[role="dialog"]');
  await expect(drawer).toBeVisible();
  await expect(drawer).toHaveAttribute('aria-modal', 'true');
  await expect(drawer.locator('h2')).toHaveText('Find services and community supports');
  await expect(drawer.locator('.fd-care-share__url')).toHaveAttribute('href',
    'https://reconnect-tools.netlify.app/tools/reconnect-resource-finder-v7.html');
  await expect(drawer.locator('svg')).toHaveAttribute('aria-label',
    'QR code for Find services and community supports');
  const closeShare = drawer.locator('[data-fd-care-share-close]');
  const drawerPack = drawer.locator('[data-fd-care-pack="resource-finder"]');
  await expect(closeShare).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(drawerPack).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(closeShare).toBeFocused();

  await drawer.locator('[data-fd-care-copy="resource-finder"]').click();
  await expect(drawer.locator('[data-fd-care-copy-status]')).toHaveText('Link copied.');
  await expect(page.locator('.fd-care-pack__copy-status')).toHaveText('');
  expect(await page.evaluate(() => window.__careCopied)).toBe(
    'https://reconnect-tools.netlify.app/tools/reconnect-resource-finder-v7.html');

  await drawerPack.click();
  await expect(drawerPack).toBeFocused();
  await expect(drawerPack).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(showQr).toBeFocused();

  await shelfPack.click();
  await expect(shelfPack).toBeFocused();
  await expect(shelfPack).toHaveAttribute('aria-pressed', 'false');
  await shelfPack.click();
  await page.locator('.fd-careitem [data-fd-care-pack="meeting-calendar"]').click();
  await page.locator('[data-fd-care-copy-selected]').click();
  await expect(page.locator('.fd-care-pack__copy-status')).toHaveText('Selected links copied.');
  expect(await page.evaluate(() => window.__careCopied)).toBe(
    'Find services and community supports\nhttps://reconnect-tools.netlify.app/tools/reconnect-resource-finder-v7.html\n\n'
    + 'Find a recovery meeting\nhttps://reconnect-tools.netlify.app/tools/recovery-meeting-calendar.html');

  await page.evaluate(() => { window.__careCopyReject = true; });
  await page.locator('[data-fd-care-copy-selected]').click();
  await expect(page.locator('.fd-care-pack__copy-status')).toHaveText(
    'Copy failed. Select and copy the links in the handout.');

  expect(await page.evaluate(() => localStorage.getItem('cw_frontdoor_v1'))).toBe(storageBeforeShare);
  await page.locator('.fd-tabs [data-fd-tab="library"]:visible').click();
  await page.locator('.fd-tabs [data-fd-tab="care"]:visible').click();
  await expect(page.locator('.fd-care-pack__choice[aria-pressed="true"]')).toHaveCount(0);
  expect(await page.evaluate(() => {
    const stored = JSON.parse(localStorage.getItem('cw_frontdoor_v1') || '{}');
    return { carePackIds: stored.carePackIds, careShareId: stored.careShareId };
  })).toEqual({ carePackIds: undefined, careShareId: undefined });

  await page.setViewportSize({ width: 320, height: 844 });
  await page.locator('[data-fd-care-share="education-library"]').click();
  await expect(drawer).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await drawer.evaluate(element => Promise.all(
    element.getAnimations().map(animation => animation.finished)));
  const drawerBox = await drawer.boundingBox();
  expect(drawerBox.x).toBeGreaterThanOrEqual(0);
  expect(drawerBox.x + drawerBox.width).toBeLessThanOrEqual(321);
  await expectHealthy(page);
});

test('Supervised Resource Builder opens context-free without changing Care Quick Share', async ({ page }, testInfo) => {
  await enablePatientSharing(page);
  const url = 'https://reconnect-tools.netlify.app/tools/supervised-resource-builder.html';
  const launches = [];
  await page.context().route('https://reconnect-tools.netlify.app/**', async route => {
    launches.push({ url: route.request().url(), referer: route.request().headers().referer });
    await route.fulfill({ contentType: 'text/html', body: '<title>Builder destination fixture</title>' });
  });
  await seedApp(page, testInfo);
  await page.goto('/?tab=care');
  await page.locator('[data-fd-care-intent="services"]').click();
  await page.locator('.fd-care-pack__choice[data-fd-care-pack="resource-finder"]').click();
  const storage = await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }));
  const status = await page.locator('#careNavigatorStatus').textContent();
  const link = page.getByRole('link', { name: 'Build a specific resource handout', exact: true });
  await expect(link).toHaveAttribute('href', url);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(link).toHaveAccessibleDescription(/Choose a topic, broad area.*supervisor/);
  expect(await link.evaluate(el => !!(el.compareDocumentPosition(document.querySelector('.fd-care-pack__picker')) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => document.documentElement.setAttribute('data-theme', value), theme);
    // 640px at a doubled root font exercises text zoom; 320px is the narrow reflow boundary.
    for (const width of [1280, 320, 640]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(value => { document.documentElement.style.fontSize = value; }, width === 640 ? '200%' : '');
      // Establish real keyboard modality before checking :focus-visible.
      await page.keyboard.press('Tab');
      await link.focus();
      await expect(link).toBeFocused();
      const metrics = await link.evaluate(el => {
        const box = el.getBoundingClientRect(), style = getComputedStyle(el);
        return { height: box.height, width: box.width, outline: style.outlineStyle,
          outlineWidth: parseFloat(style.outlineWidth), fits: document.documentElement.scrollWidth <= innerWidth };
      });
      expect(metrics.height).toBeGreaterThanOrEqual(44);
      expect(metrics.width).toBeGreaterThanOrEqual(44);
      expect(metrics.outline).not.toBe('none');
      expect(metrics.outlineWidth).toBeGreaterThan(0);
      expect(metrics.fits).toBe(true);
      await page.keyboard.press('Tab');
      await expect(page.locator('.fd-care-pack__choice').first()).toBeFocused();
    }
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  for (let n = 0; n < 2; n++) {
    await link.focus();
    const popupPromise = page.waitForEvent('popup');
    await page.keyboard.press('Enter');
    const popup = await popupPromise;
    await popup.waitForLoadState();
    expect(popup.url()).toBe(url);
    expect(await popup.evaluate(() => window.opener)).toBe(null);
    await popup.close();
    await expect(page.locator('.fd-care-pack__choice[aria-pressed="true"]')).toHaveCount(1);
    await expect(page.locator('#careNavigatorStatus')).toHaveText(status);
    expect(await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }))).toEqual(storage);
  }
  expect(launches).toEqual([{ url, referer: undefined }, { url, referer: undefined }]);
  await page.emulateMedia({ media: 'print' });
  await expect(link).toBeHidden();
  await expect(page.locator('.fd-care-pack__sheet')).toBeVisible();
  await expect(page.locator('.fd-care-pack__sheet')).not.toContainText('Build a specific resource handout');
  await page.emulateMedia({ media: 'screen' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('[data-fd-care-share="resource-finder"]').first().click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.fd-care-share')).toHaveCount(0);
  await page.locator('.fd-tabs [data-fd-tab="library"]:visible').click();
  await page.locator('.fd-tabs [data-fd-tab="care"]:visible').click();
  await expect(link).toHaveAttribute('href', url);
  await expect(page.locator('.fd-care-pack__choice[aria-pressed="true"]')).toHaveCount(0);
  await expectHealthy(page);
});

test('Care status clears on Home, browser history, and resource opening', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/?tab=care');
  const status = page.locator('#careNavigatorStatus');
  await expect(status).toHaveText('');

  await page.locator('[data-fd-care-intent="services"]').click();
  await expect(status).toHaveText(
    'Selected Find community services. Best starting point: Find services and community supports.');
  await page.locator('[data-fd-home]').click();
  await expect(status).toHaveText('');
  await page.locator('.fd-tabs [data-fd-tab="care"]:visible').click();
  await expect(status).toHaveText('');

  await page.locator('[data-fd-care-intent="meetings"]').click();
  await expect(status).toContainText('Selected ');
  await page.goBack();
  await expect(status).toHaveText('');
  await page.goForward();
  await expect(status).toHaveText('');

  await page.locator('[data-fd-care-intent="services"]').click();
  await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
  await page.locator('.fd-searchpanel__input').fill('patient refuses medication');
  const resource = page.locator('.fd-result[data-fd-open="capacity.html"]');
  await expect(resource).toBeVisible();
  await resource.click();
  await expect(page.locator('.fd-reader')).toBeVisible();
  await expect(status).toHaveText('');
  await expectHealthy(page);
});

// ---- Phone chrome (2026-09-16) --------------------------------------------------------------------
// The same dock owns the phone bottom edge on Today, Library, reader and Progress. The source
// tab row, global Capture launcher and reader action bar remain in the DOM but are not visible.
test('phone chrome: one dock stays at the bottom and the first screen belongs to the page', async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  await seedApp(page, testInfo);
  // Measure the ordinary header here. The Mood bedside case test covers the warning above the title.
  await pinGovernance(page, 't_mood.md', {
    status: 'reviewed', riskLevel: 'low', reviewer: 'Test Faculty', reviewedAt: '2026-10-01',
  });
  await page.goto('/?tab=today');
  await expect(page.locator('.fd-today')).toBeVisible();
  const dock = page.locator('.fd-dock:visible');
  await expect(dock).toHaveCount(1);
  const dockBox = await dock.boundingBox();
  expect(dockBox.y + dockBox.height).toBeCloseTo(PHONE.height, 0);
  const headerBox = await page.locator('.fd-header').boundingBox();
  expect(headerBox.height).toBeLessThanOrEqual(120);
  for (const item of await dock.locator('button:visible').all()) {
    const box = await item.boundingBox();
    expect(box.height, 'dock item keeps its touch target').toBeGreaterThanOrEqual(44);
  }
  await page.goto('/?tab=library');
  await expect(page.locator('.fd-library')).toBeVisible();
  // A bottom bar must not cover the last Library row once the page is scrolled to its end.
  const lastRow = essentialsResources(page).last();
  await lastRow.scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const rowBox = await lastRow.boundingBox();
  const barBox = await dock.boundingBox();
  expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(barBox.y + 0.5);

  await page.goto('/?page=t_mood.md');
  await expect(page.locator('.fd-reader .fd-article__body')).toBeVisible();
  await expect(dock).toHaveCount(1);
  // The phone header is one row on every route (ψ · Search · Safety · Settings); Back stays in the article.
  await expect(page.locator('.fd-tabs:visible,.fd-actionbar:visible,#fdCaptureMount:visible')).toHaveCount(0);
  await expect(page.locator('.fd-weekpill, .fd-askbtn:visible')).toHaveCount(0);
  await expect(page.locator('.fd-settingsbtn')).toBeVisible();
  await expect(page.locator('.fd-safetybtn')).toBeVisible();
  await expect(page.locator('.fd-searchbtn')).toBeVisible();
  await expect(page.locator('.fd-brand')).toHaveAccessibleName(/\S/);
  const readerHeader = await page.locator('.fd-header').boundingBox();
  // One row: 10px padding + 44px controls + 10px padding + the hairline (one-thread phone top bar).
  expect(readerHeader.height, 'reader header is a single row').toBeLessThanOrEqual(66);
  await expect(page.locator('.fd-reader > .fd-reader__back')).toBeVisible();
  await expect(page.locator('.fd-reader .reviewed-receipt')).toHaveText('Reviewed by Test Faculty · 2026-10-01');
  const h1 = await page.locator('.fd-article__h1').boundingBox();
  expect(h1.y, 'the topic title sits in the top quarter of a phone screen').toBeLessThanOrEqual(PHONE.height * 0.25);
  expect(await page.locator('details.practice-panel').evaluate(el => el.open)).toBe(false);
  // Progress retains its top Back link and the same dock.
  await page.goto('/?page=__progress__');
  await expect(page.locator('#pgRoot')).toBeVisible();
  await expect(page.locator('.fd-reader__back[data-fd-back]')).toBeVisible();
  await expect(dock).toHaveCount(1);
  await expectHealthy(page);
});

// Reading first (2026-12-25): before this, 61 of 63 MS3 readings opened with a phone screen of
// controls. A high-risk pending warning may still push the text down; it is pinned away here.
for (const ref of ['agitation.md', 'suicide.md', 'delirium.md']) {
  test(`reading first: ${ref} shows teaching text on the first phone screen`, async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo);
    await pinGovernance(page, ref, {
      status: 'reviewed', riskLevel: 'low', reviewer: 'Test Faculty', reviewedAt: '2026-10-01',
    });
    await page.goto(`/?page=${ref}`);
    await expect(page.locator('.fd-reader--guide .fd-guide-contents')).toBeVisible();
    const dock = await page.locator('.fd-dock').boundingBox();
    const text = await page.locator('.fd-article__body p:visible').first().boundingBox();
    expect(text.y + 60, 'two lines of teaching clear the dock').toBeLessThanOrEqual(dock.y);
    await expectHealthy(page);
  });
}

// "Check yourself" (2026-12-25): one attested question after the section it tests. The question is
// stubbed, so this never depends on which bank items are attested today.
async function openReadingQuestion(page, testInfo, { fail = 0 } = {}) {
  const item = {
    pages: ['agitation.md'], category: 'safety', stem: 'Stub stem?', why: 'Stub reason.', pearl: 'Stub pearl.',
    options: ['A', 'B', 'C', 'D'].map(key => ({
      key, t: `Choice ${key}`, ...(key === 'B' ? { c: true } : {}),
      ...(key === 'A' ? { trap: { name: 'Stub trap', note: 'Stub note.' } } : {}),
    })),
  };
  let requests = 0;
  await page.route('**/reading_questions.json', async route => {
    requests += 1;
    if (requests <= fail) return route.fulfill({ status: 503, body: '' });
    return route.fulfill({ json: { schemaVersion: 1, questions: { stub: item } } });
  });
  await page.route(url => url.pathname === '/', async route => {
    const response = await route.fetch();
    const html = await response.text();
    expect(html).toMatch(/var FD_READING_QUESTIONS=/);
    await route.fulfill({ response, body: html.replace(/var FD_READING_QUESTIONS=.*;/,
      'var FD_READING_QUESTIONS={"agitation.md":[{"id":"stub","after":"Restraint and seclusion"}]};') });
  });
  await seedApp(page, testInfo);
  await page.goto('/?page=agitation.md');
  const card = page.locator('.fd-article__body .fd-rq');
  await expect(card).toHaveCount(1);
  return { card, requests: () => requests };
}

for (const [name, viewport] of [['phone', PHONE], ['laptop', { width: 1280, height: 800 }]]) {
  test(`reading question: closed until tapped, then answered in place (${name})`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const { card, requests } = await openReadingQuestion(page, testInfo);
    // The last thing in its section, whether or not this page folds its sections.
    expect(await card.evaluate(el => {
      const before = [...el.closest('.fd-article__body').querySelectorAll('h2')]
        .filter(h => h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
      return {
        heading: before.at(-1).textContent.trim(),
        last: !el.nextElementSibling || el.nextElementSibling.tagName === 'H2',
      };
    })).toEqual({ heading: expect.stringContaining('Restraint and seclusion'), last: true });
    expect(requests(), 'reading the page asks for nothing').toBe(0);

    const toggle = card.locator('.fd-rq__toggle');
    expect((await toggle.boundingBox()).height).toBeGreaterThanOrEqual(44);
    await toggle.click();
    const options = card.locator('.fd-rq__option');
    await expect(options).toHaveCount(4);
    for (const height of await options.evaluateAll(els => els.map(el => el.getBoundingClientRect().height))) {
      expect(height).toBeGreaterThanOrEqual(44);
    }
    await options.nth(0).focus();
    await page.keyboard.press('Enter');
    await expect(card.locator('.fd-rq__verdict')).toHaveText('Not quite. The answer is B.');
    await expect(card.locator('.fd-rq__feedback')).toContainText('Stub trap');
    await expect(options.nth(0)).toBeFocused();
    await expect(options.nth(0)).toContainText('Your answer. Trap: Stub trap');
    await expect(options.nth(1)).toContainText('Correct answer');
    // dispatchEvent, because Playwright's click waits for an aria-disabled button to be enabled.
    await options.nth(1).dispatchEvent('click');
    await expect(card.locator('.fd-rq__verdict'), 'the first answer stands').toHaveText('Not quite. The answer is B.');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cw_qb_v1')).stub))
      .toMatchObject({ correct: false, source: 'reading', confidence: null, cat: 'safety' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await expectHealthy(page);
  });
}

test('reading question: a failed load says so and reopening tries again', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const { card } = await openReadingQuestion(page, testInfo, { fail: 1 });
  const toggle = card.locator('.fd-rq__toggle');
  await toggle.click();
  await expect(card.locator('.fd-rq__wait')).toContainText('didn’t load');
  await toggle.click();
  await toggle.click();
  await expect(card.locator('.fd-rq__option')).toHaveCount(4);
});

// Placement only, with stand-in ids: whether a placed question is attested today is live
// governance state, and one that is not is left off the page. This holds the reader to the build's
// reading of each section title (section_titles in reading_questions.py), on both kinds of page.
for (const page_ of [...new Set(READING_PLACEMENTS.map(row => row.page))]) {
  test(`reading question: each card on ${page_} ends the section it is placed after`, async ({ page }, testInfo) => {
    const rows = READING_PLACEMENTS.filter(row => row.page === page_);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.route(url => url.pathname === '/', async route => {
      const response = await route.fetch();
      const index = JSON.stringify({ [page_]: rows.map((row, i) => ({ id: `stub_${i}`, after: row.after })) });
      const body = (await response.text()).replace(/var FD_READING_QUESTIONS=.*;/, () => `var FD_READING_QUESTIONS=${index};`);
      await route.fulfill({ response, body });
    });
    await seedApp(page, testInfo);
    await page.goto(`/?page=${page_}`);
    await expect(page.locator('.fd-article__body .fd-rq')).toHaveCount(rows.length);
    const placed = await page.locator('.fd-article__body .fd-rq').evaluateAll(cards => cards.map(card => {
      const section = card.closest('.fd-guide-section,.sec-c');
      const title = section.querySelector('h2,.fd-guide-lead');
      return {
        id: card.dataset.readingQuestion,
        title: (title.tagName === 'H2' ? title : title.querySelector('strong,b')).textContent.replace(/^[\s▸]+/, '').trim(),
        last: !card.nextElementSibling,
      };
    }));
    expect(placed.sort((a, b) => a.id.localeCompare(b.id)))
      .toEqual(rows.map((row, i) => ({ id: `stub_${i}`, title: row.after, last: true })));
    await expectHealthy(page);
  });
}

test('one-thread Phase 3 reader: one status line, folded practice row, Next in this thread', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedApp(page, testInfo);
  await page.goto('/?page=t_mood.md');
  await expect(page.locator('.fd-reader .fd-article__body')).toBeVisible();
  const head = page.locator('.fd-article__head');
  await expect(head.locator('.fd-eyebrow')).toHaveText('Reading');
  const headBox = await head.boundingBox();
  expect(headBox.height, 'the status line is one row at desktop width').toBeLessThanOrEqual(40);
  await expect(page.locator('.fd-article__body > .governance-notice')).toHaveCount(0);
  const summary = page.locator('details.practice-panel:not([open]) > .practice-summary');
  await expect(summary).toBeVisible();
  const box = await summary.boundingBox();
  expect(box.height).toBeGreaterThanOrEqual(52);
  expect(box.height, 'folded to one row').toBeLessThanOrEqual(64);
  await expect(summary.locator('.practice-hint')).toBeHidden();
  const thread = page.getByRole('navigation', { name: 'Next in this thread' });
  await expect(thread).toBeVisible();
  expect(await thread.locator('.fd-nextthread__row').count()).toBeGreaterThanOrEqual(1);
  // <= 4 since C2 (2026-10-17): a topic page also names its newest Case of the Week.
  expect(await thread.locator('.fd-nextthread__row').count()).toBeLessThanOrEqual(4);
  await expectHealthy(page);
});

// "Beyond this page" (README_MEDIA.md M2). The live media map is a DRAFT, so the built shell
// inlines no pages and the block renders nowhere -- the first test pins that. The rest serve an
// APPROVED fixture index by rewriting the inlined FD_MEDIA value on the document response (the
// map file is never touched). Fixture items are real library entries; the guidance lines are
// read from the site's own topic_meta.json, never retyped.
async function serveApprovedMedia(page, testInfo) {
  const meta = await (await requestGetWithRetry(page.request, '/topic_meta.json')).json();
  const site = isResidentProject(testInfo.project.name) ? 'res' : 'ms3';
  const fixture = {
    version: 1, site, status: 'approved',
    pages: {
      't_mood.md': {
        page: 't_mood.md', sites: ['ms3', 'res'],
        guidance: {
          familySay: meta['book_library.md'].clinicalWorkflow.say,
          familySafety: meta['book_library.md'].clinicalWorkflow.safety,
          listenSafety: meta['podcast_library.md'].clinicalWorkflow.safety,
        },
        listen: [
          { n: 25, title: 'The History and Nuances of Bipolar Illness', category: 'Mood & bipolar; suicide', url: 'https://www.youtube.com/watch?v=vBeB6V-KA70' },
          { n: 201, title: 'Psychotic Depression', category: 'Mood & bipolar; suicide', url: 'https://www.youtube.com/watch?v=OoXGcXxvojQ' },
        ],
        listenAll: { ref: 'podcast_library.md', category: 'Mood & bipolar; suicide', anchor: 'mood-bipolar-suicide' },
        family: [
          { isbn: '9781608822195', title: 'Loving Someone with Bipolar Disorder', author: 'Julie Fast & John Preston',
            description: 'Family guide to understanding and supporting someone with bipolar disorder—covers symptoms, treatment, and daily living.',
            category: 'Mood, bipolar & depression', anchor: 'mood-bipolar-depression' },
        ],
        familyAll: { ref: 'book_library.md', category: 'Mood, bipolar & depression', anchor: 'mood-bipolar-depression' },
        practiceRef: 'family-systems.html',
      },
    },
  };
  await page.route(/\/(?:\?[^/]*)?$/, async route => {
    const response = await routeFetchWithRetry(route);
    const original = await response.text();
    const inlined = original.match(/var FD_MEDIA=\{[^;]*\};/g) || [];
    expect(inlined, 'exactly one inlined media index').toHaveLength(1);
    await route.fulfill({ response, body: original.replace(inlined[0], `var FD_MEDIA=${JSON.stringify(fixture)};`) });
  });
  return { meta, fixture };
}

test('Beyond this page: the draft map renders the block nowhere', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/?page=t_mood.md');
  await expect(page.locator('.fd-reader .fd-article__body')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Next in this thread' })).toBeVisible();
  await expect(page.locator('.fd-beyond')).toHaveCount(0);
  await expectHealthy(page);
});

test('Beyond this page: after Next in this thread, keyboard switch, verbatim guidance, nothing stored', async ({ page }, testInfo) => {
  await page.setViewportSize(DESKTOP);
  await seedApp(page, testInfo);
  const { meta } = await serveApprovedMedia(page, testInfo);
  await page.goto('/?page=t_mood.md');
  const block = page.getByRole('region', { name: 'Beyond this page' });
  await expect(block).toBeVisible();
  const order = await page.evaluate(() => {
    const at = (sel) => [...document.querySelectorAll('.fd-article *')].indexOf(document.querySelector(sel));
    return { thread: at('.fd-nextthread'), beyond: at('.fd-beyond'), footer: at('.fd-prevnext') };
  });
  expect(order.thread).toBeLessThan(order.beyond);
  if (order.footer >= 0) expect(order.beyond).toBeLessThan(order.footer);
  const before = await page.evaluate(() => JSON.stringify(Object.keys(localStorage).sort().map(k => [k, localStorage.getItem(k)])));

  const forYou = block.getByRole('button', { name: 'For you · listen' });
  const forFamily = block.getByRole('button', { name: 'For the family · read' });
  await expect(forYou).toHaveAttribute('aria-pressed', 'true');
  await expect(block.locator('#fd-beyond-family')).toBeHidden();
  await expect(block.getByRole('link', { name: 'Episode 25 on YouTube (opens in a new tab)' })).toHaveAttribute('target', '_blank');
  await expect(block.locator('.fd-beyond__note')).toHaveText(meta['podcast_library.md'].clinicalWorkflow.safety);
  await forFamily.focus();
  await page.keyboard.press('Enter');
  await expect(forFamily).toHaveAttribute('aria-pressed', 'true');
  await expect(block.locator('#fd-beyond-listen')).toBeHidden();
  await expect(block.locator('#fd-beyond-family .fd-beyond__card').first()).toBeFocused();
  await expect(block.locator('.fd-beyond__offer')).toHaveText(`How to offer it: ${meta['book_library.md'].clinicalWorkflow.say}`);
  await expect(block.locator('.fd-beyond__safety')).toHaveText(meta['book_library.md'].clinicalWorkflow.safety);
  await expect(block.locator('a[href*="amazon"]')).toHaveCount(0);
  await forYou.focus();
  await page.keyboard.press(' ');
  await expect(block.locator('#fd-beyond-listen .fd-beyond__card').first()).toBeFocused();

  // Bring to family meeting only PREPARES the existing capture dialog: title and author as a draft,
  // the no-patient-details warning shown, Save still the learner's step. Opening it marks nothing
  // read, assigned or done -- completion (cw_progress_v1) and the capture store (cw_capture_v1) are
  // unchanged. (cw_frontdoor_v1 legitimately moves: the reading place saves the scroll position.)
  const progressBefore = await page.evaluate(() => [localStorage.getItem('cw_progress_v1'), localStorage.getItem('cw_capture_v1')]);
  const doneBefore = await page.locator('.fd-article__actions [data-fd-toggle]').getAttribute('aria-pressed');
  await forFamily.click();
  await block.getByRole('button', { name: '＋ Bring to family meeting' }).click();
  await expect(page.locator('#capText')).toHaveValue('Loving Someone with Bipolar Disorder — Julie Fast & John Preston');
  await expect(page.locator('.cap-warn')).toBeVisible();
  await expect(page.locator('#capSave')).toBeVisible();
  await expect(page.locator('.cap-sheet')).not.toContainText(/assigned|completed|marked (as )?read/i);
  expect(await page.evaluate(() => [localStorage.getItem('cw_progress_v1'), localStorage.getItem('cw_capture_v1')]),
    'opening the dialog changes no progress state').toEqual(progressBefore);
  await page.locator('#capCancel').click();
  await expect(page.locator('.fd-article__actions [data-fd-toggle]')).toHaveAttribute('aria-pressed', doneBefore || 'false');
  expect(await page.evaluate(() => [localStorage.getItem('cw_progress_v1'), localStorage.getItem('cw_capture_v1')]),
    'cancelling stores nothing').toEqual(progressBefore);
  const after = await page.evaluate(() => JSON.stringify(Object.keys(localStorage).sort().map(k => [k, localStorage.getItem(k)])));
  expect(after.includes('Loving Someone'), 'no draft or capture stored').toBe(false);
  expect(after.includes('fd-beyond') || after.includes('media'), 'no new persisted key').toBe(false);
  expect(before.length).toBeGreaterThan(0);

  await page.goto('/');
  await expect(page.locator('.fd-beyond')).toHaveCount(0);
  await expectHealthy(page);
});

test('Beyond this page: no horizontal overflow at 320px or at 200% text, 44px targets', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await seedApp(page, testInfo);
  await serveApprovedMedia(page, testInfo);
  await page.goto('/?page=t_mood.md');
  const block = page.locator('.fd-beyond');
  await expect(block).toBeVisible();
  const fits = () => block.evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { block: el.scrollWidth <= el.clientWidth + 1, page: document.documentElement.scrollWidth <= window.innerWidth + 1, right: r.right <= window.innerWidth + 1 };
  });
  expect(await fits()).toEqual({ block: true, page: true, right: true });
  for (const target of await block.locator('.fd-beyond__opt, .fd-beyond__link, .fd-beyond__all a').all()) {
    if (!(await target.isVisible())) continue;
    expect((await target.boundingBox()).height).toBeGreaterThanOrEqual(44);
  }
  const sw = await block.locator('.fd-beyond__switch').boundingBox();
  const bx = await block.boundingBox();
  expect(Math.round(sw.width), 'the switch is full width on a phone').toBeGreaterThanOrEqual(Math.floor(bx.width) - 1);
  await page.addStyleTag({ content: 'html{font-size:200% !important} .fd-beyond{font-size:200%}' });
  await block.locator('.fd-beyond__opt[data-media-side="family"]').click();
  expect(await fits()).toEqual({ block: true, page: true, right: true });
  await expectHealthy(page);
});

test('Beyond this page: a Book Library link opens at the category, and Back returns to the reading at the same scroll', async ({ page }, testInfo) => {
  await page.setViewportSize(DESKTOP);
  await seedApp(page, testInfo);
  await serveApprovedMedia(page, testInfo);
  await page.goto('/?page=t_mood.md');
  const block = page.locator('.fd-beyond');
  await block.locator('.fd-beyond__opt[data-media-side="family"]').click();
  const link = block.getByRole('link', { name: 'In the Book Library' });
  await link.scrollIntoViewIfNeeded();
  const origin = await page.evaluate(() => window.scrollY);
  expect(origin).toBeGreaterThan(200);
  await link.click();
  await expect(page).toHaveURL(/[?&]page=book_library\.md/);
  const heading = page.locator('.fd-article__body h2', { hasText: 'Mood, bipolar & depression' });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await page.goBack();
  await expect(page).toHaveURL(/[?&]page=t_mood\.md/);
  await expect(page.locator('.fd-beyond')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY), { timeout: 5000 })
    .toBeGreaterThan(origin - 80);
  expect(await page.evaluate(() => window.scrollY)).toBeLessThan(origin + 80);
  await expectHealthy(page);
});

test('desktop chrome is untouched: tabs in the header, panel closed, top back link visible', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedApp(page, testInfo);
  await page.goto('/?page=t_mood.md');
  await expect(page.locator('.fd-reader .fd-article__body')).toBeVisible();
  const tabsBox = await page.locator('.fd-tabs').boundingBox();
  expect(tabsBox.y).toBeLessThan(120);
  await expect(page.locator('.fd-reader > .fd-reader__back')).toBeVisible();
  expect(await page.locator('details.practice-panel').evaluate(el => el.open)).toBe(false);
  await expect(page.locator('.fd-actionbar')).toBeHidden();
  await expectHealthy(page);
});

// #427 — opening a resource from deep in Library and returning lost the learner's place: the list
// came back at the top and focus went to the main region instead of the link they had chosen.
test('returning from a Library resource restores the list position and focuses the link that opened it', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await seedApp(page, testInfo);
  await page.goto('/?tab=library');
  await expect(page.locator('.fd-library')).toBeVisible();
  await page.locator('[data-fd-library-view="full"]').click();
  const link = page.locator('.fd-collink[data-fd-open$=".md"]').last();
  const ref = await link.getAttribute('data-fd-open');
  await link.scrollIntoViewIfNeeded();
  const origin = await page.evaluate(() => window.scrollY);
  expect(origin).toBeGreaterThan(200);

  // The reader paints a synchronous shell (real h1 + a loading line) and fills the body on fetch;
  // the fetch's own announceRoute() then focuses the main region, which would steal the restored
  // focus if Back ran mid-fetch. Wait for the body itself, not for a visible child: the resident
  // reader collapses section bodies, so the first list may legitimately be hidden.
  const loadedReader = async () => {
    await expect(page.locator('.fd-article')).toBeVisible();
    await expect(page.locator('.fd-article__body')).not.toContainText('Loading');
    await expect(page.locator('.fd-article__body :is(p, h2, h3, ul, ol, table)').first()).toBeAttached();
  };
  const backAtOrigin = async () => {
    await expect(page.locator('.fd-library')).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.activeElement && document.activeElement.getAttribute('data-fd-open'))).toBe(ref);
    const after = await page.evaluate(() => window.scrollY);
    expect(Math.abs(after - origin)).toBeLessThan(48);
  };

  // In-app Back.
  await link.click();
  await loadedReader();
  await page.locator('.fd-reader__back[data-fd-back]').first().click();
  await backAtOrigin();

  // Keyboard only: Enter on the restored link reopens it; browser Back returns the same way.
  await page.keyboard.press('Enter');
  await loadedReader();
  await page.goBack();
  await backAtOrigin();
  await expectHealthy(page);
});

// Library (one-thread redesign, Phase 2 -- spec docs/superpowers/specs/one-thread-handoff/README.md
// section 2 and its Phase 2 acceptance block). Exercises the rendered controls against the actual
// audience payload; governance branches use controlled fixtures (#729), never the live ledger.
test('medication search: names reach readings while clinical context keeps its destination', async ({ page }, info) => {
  await seedApp(page, info);
  await page.setViewportSize(PHONE);
  await page.goto('/?tab=library');
  await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
  const dialog = page.getByRole('dialog', { name: 'Search' });
  const input = dialog.getByRole('textbox', { name: 'Search resources' });
  for (const query of ['Wellbutrin XL', 'LAMICTAL?', 'Suboxone', 'Ativan']) {
    await input.fill(query);
    await expect(dialog.locator('[data-fd-open="psychopharm_primer.md"]')).toBeVisible();
  }
  await input.fill('Ativan catatonia');
  // catatonia.md is a safety-kit protocol since #1087: it leads as its protocol row and is never
  // double-listed as a plain item.
  await expect(dialog.locator('.fd-result').first()).toHaveAttribute('data-fd-safety', 'catatonia.md');
  await expect(dialog.locator('[data-fd-open="catatonia.md"]')).toHaveCount(0);
  await input.fill('Spravato');
  await expect(dialog.locator('[data-fd-open="ect_neuromodulation.md"]')).toBeVisible();
  await input.fill('Ativan withdrawing from alcohol');
  await expect(dialog.locator('.fd-result').first()).toHaveAttribute('data-fd-safety', 't_sud.md');
  await input.fill('Wellbutrin');
  await dialog.locator('[data-fd-open="psychopharm_primer.md"]').click();
  await expect(page.locator('.fd-article')).toHaveAttribute('data-ref', 'psychopharm_primer.md');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);
  await expectHealthy(page);
});

for (const [device, viewport] of [['phone', PHONE], ['desktop', DESKTOP]]) {
  test(`medication search: punctuated context finds and opens the specific reading on ${device}`, async ({ page }, info) => {
    await seedApp(page, info);
    await page.setViewportSize(viewport);
    await page.goto('/?tab=library');
    await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
    const dialog = page.getByRole('dialog', { name: 'Search' });
    const input = dialog.getByRole('textbox', { name: 'Search resources' });
    for (const [query, ref] of [
      ['patient-suicidal', 'pg_suicide.md'],
      ['lithium suicide-risk', 'pg_suicide.md'],
      ['Ativan alcohol-withdrawal', 't_sud.md'],
      ['Ativan pulled-out-iv', 'agitation.md'],
      ['CIWA-Ar', 't_sud.md'],
      ['patient-si', 'pg_suicide.md'],
    ]) {
      await input.fill(query);
      await expect(dialog.locator('.fd-result').first()).toHaveAttribute('data-fd-safety', ref);
      await expect(dialog.locator(`[data-fd-safety="${ref}"]`)).toHaveCount(1);
      await expect(dialog.locator(`[data-fd-open="${ref}"]`)).toHaveCount(0);
    }
    await input.fill('patient-refuses-medication');
    await expect(dialog.locator('.fd-result').first()).toHaveAttribute('data-fd-open', 'capacity.html');
    await expect(dialog.locator('[data-fd-safety="exp_consult.md"]')).toBeVisible();
    // catatonia.md is a safety-kit protocol since #1087: punctuated context recovers its authored
    // trigger, so it leads as the protocol row (ahead of any primer) and is not double-listed.
    for (const query of ['Ativan catatonia?', 'lorazepam (catatonia)']) {
      await input.fill(query);
      await expect(dialog.locator('.fd-result').first()).toHaveAttribute('data-fd-safety', 'catatonia.md');
      await expect(dialog.locator('[data-fd-safety="catatonia.md"]')).toHaveCount(1);
      await expect(dialog.locator('[data-fd-open="catatonia.md"]')).toHaveCount(0);
    }
    for (const [query, ref] of [
      ['lithium/monitoring', 'med_monitoring.md'],
      ['lithium—monitoring', 'med_monitoring.md'],
      ['lithium monitoring?', 'med_monitoring.md'],
    ]) {
      await input.fill(query);
      await expect(dialog.locator(`[data-fd-open="${ref}"]`)).toBeVisible();
      const refs = await dialog.locator('.fd-result').evaluateAll(rows => rows.map(row => row.getAttribute('data-fd-open')));
      expect(refs.indexOf(ref), query).toBeLessThan(3);
      const primer = refs.indexOf('psychopharm_primer.md');
      if (primer >= 0) expect(refs.indexOf(ref), query).toBeLessThan(primer);
    }
    await dialog.locator('[data-fd-open="med_monitoring.md"]').click();
    await expect(page.locator('.fd-article')).toHaveAttribute('data-ref', 'med_monitoring.md');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    await expectHealthy(page);
  });
}

test.describe('Essentials Phase 2', () => {
  const rows = page => page.locator('.fd-kit .fd-kit__reading[data-fd-open], .fd-library:not(.fd-kit) .fd-collink[data-fd-open]');
  const full = page => page.locator('[data-fd-library-view="full"]');
  const kit = page => page.locator('[data-fd-library-view="essentials"]');
  const kitCount = info => audience(info).role === 'student' ? 31 : 35;
  const curriculum = JSON.parse(readFileSync(new URL('../../curriculum.json', import.meta.url), 'utf8'));
  const shippedPages = JSON.parse(readFileSync(new URL('../../13_Faculty_Resources/_automation/site_build/shipped_pages.json', import.meta.url), 'utf8'));
  const expectedKit = info => curriculum.essentials[audience(info).role === 'student' ? 'ms3' : 'resident'].flatMap(column => column.refs);
  const libraryStatus = page => page.locator('.fd-library__status[role="status"]');
  const filterField = page => page.locator('.fd-library__filter-input[data-fd-library-filter]');
  const shellMemory = () => ({ url: location.href, local: { ...localStorage }, session: { ...sessionStorage } });
  // The served FD_CURRICULUM, for search-only slugs and libraryExclude as this site projects them.
  async function servedCurriculum(page) {
    const body = await (await page.request.get('/')).text();
    const prefix = 'var FD_CURRICULUM=';
    const start = body.indexOf(prefix) + prefix.length;
    const end = body.indexOf(';\n  var FD_TOPIC_META=', start);
    expect(start).toBeGreaterThan(prefix.length);
    expect(end).toBeGreaterThan(start);
    return JSON.parse(body.slice(start, end));
  }
  async function readyReader(page, ref) {
    await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', ref);
    if (ref.endsWith('.html')) {
      await expect(page.locator('.fd-article iframe')).toBeVisible();
      await expect.poll(async () => (await page.frameLocator('.fd-article iframe').locator('body').innerText()).trim().length).toBeGreaterThan(100);
    } else {
      await expect(page.locator('.fd-article__body')).not.toContainText('Loading');
      await expect(page.locator('.fd-article__body :is(p,h2,h3,ul,ol,table)').first()).toBeAttached();
    }
  }
  test('L1–L3: default kit, both view buttons with live counts, URL reload and browser history', async ({ page }, info) => {
    await seedApp(page, info);
    await page.goto('/?tab=library');
    await expect(page.locator('.fd-library.fd-kit .fd-library__h1')).toHaveText('Library');
    await expect(essentialsResources(page)).toHaveCount(kitCount(info));
    expect(await essentialsResourceRefs(page)).toEqual([...expectedKit(info).filter(ref => !ref.endsWith('.html')), ...expectedKit(info).filter(ref => ref.endsWith('.html'))]);
    await expect(kit(page)).toHaveText(`Essentials · ${kitCount(info)}`);
    await expect(full(page)).toHaveText(`Everything · ${audience(info).libraryCount}`);
    await expect(kit(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(libraryStatus(page)).toHaveText(`Showing all ${kitCount(info)} Essentials items.`);
    await full(page).click();
    await expect(rows(page)).toHaveCount(audience(info).libraryCount);
    await expect(libraryStatus(page)).toHaveText(`Showing all ${audience(info).libraryCount} pages.`);
    await expect(page).toHaveURL(/tab=library&library=full/);
    await page.reload();
    await expect(rows(page)).toHaveCount(audience(info).libraryCount);
    await page.locator('.fd-collink[data-fd-open="t_dissociative.md"]').click();
    await readyReader(page, 't_dissociative.md');
    await page.reload();
    await readyReader(page, 't_dissociative.md');
    await page.locator('.fd-reader__back[data-fd-back]').first().click();
    await expect(rows(page)).toHaveCount(audience(info).libraryCount);
    await kit(page).click();
    await expect(essentialsResources(page)).toHaveCount(kitCount(info));
    await page.goBack();
    await expect(rows(page)).toHaveCount(audience(info).libraryCount);
    await page.goForward();
    await expect(essentialsResources(page)).toHaveCount(kitCount(info));
    await page.goto('/?library=full');
    await expect(rows(page)).toHaveCount(audience(info).libraryCount);
    await page.locator('[data-fd-tab="library"]:visible').click();
    await expect(essentialsResources(page)).toHaveCount(kitCount(info));
    expect(new URL(page.url()).searchParams.has('library')).toBe(false);
    await expectHealthy(page);
  });
  test('inventory: every shipped page is in Everything exactly once, or excluded, or search-only; counts match shipped_pages.json', async ({ page }, info) => {
    await seedApp(page, info);
    await page.goto('/?tab=library&library=full');
    const site = audience(info).role === 'student' ? 'ms3' : 'res';
    const shipped = shippedPages.pages.filter(p => p.sites.includes(site)).map(p => p.slug);
    const served = await servedCurriculum(page);
    const placed = new Set((served.libraryColumns || []).flatMap(c => c.refs));
    const excluded = new Set((served.libraryExclude || []).map(e => e.ref));
    const searchOnly = new Set((served.searchResources || []).filter(ref => !placed.has(ref)));
    const refs = await everythingResourceRefs(page);
    expect([...refs].sort(), 'rendered refs match authored audience placement').toEqual(expectedLibraryRefs(info).sort());
    const audit = auditEverything(refs, { shipped, excluded, searchOnly });
    expect(audit.duplicates, 'each page exactly once').toEqual([]);
    expect(audit.notShipped, 'nothing in Everything that does not ship here').toEqual([]);
    expect(audit.unreachable, 'every shipped page is in Everything, excluded on purpose, or search-only').toEqual([]);
    expect(refs.length + [...excluded].filter(r => shipped.includes(r)).length + [...searchOnly].filter(r => shipped.includes(r) && !excluded.has(r)).length).toBe(shipped.length);
    // Essentials stays a view of the Library: every Essentials row is also an Everything row.
    await kit(page).click();
    for (const ref of await essentialsResourceRefs(page)) expect(refs).toContain(ref);
    await expectHealthy(page);
  });
  test('readings-first sections: keyboard disclosure, every section, memory-only state, re-entry reset and Back keeps the section', async ({ page }, info) => {
    await seedApp(page, info);
    await page.goto('/?tab=library');
    await page.locator('[data-fd-tab="library"]:visible').click();
    await expect(page.locator('[data-fd-tab="library"]:visible')).toHaveText('Library');
    const student = audience(info).role === 'student';
    const rail = page.locator('.fd-kit__index');
    const sectionButtons = rail.locator('[data-fd-kit-section]');
    const groups = page.locator('.fd-kit__group');
    await expect(groups).toHaveCount(student ? 8 : 7);
    await expect(sectionButtons).toHaveCount(student ? 10 : 9);
    await expect(page.locator('.fd-kit__reading')).toHaveCount(kitCount(info));
    const allRefs = await essentialsResourceRefs(page);
    expect([...allRefs].sort()).toEqual([...expectedKit(info)].sort());
    const storage = () => page.evaluate(() => ({local: {...localStorage}, session: {...sessionStorage}}));
    const before = await storage(); const url = page.url();
    const expected = await groups.evaluateAll(ns => ns.map(n => [...n.querySelectorAll('.fd-kit__reading')].map(x => x.dataset.fdOpen)));
    const values = await sectionButtons.evaluateAll(ns => ns.slice(1).map(n => n.dataset.fdKitSection).filter(value => value !== 'week'));
    const summary = groups.first().locator('summary');
    await summary.focus(); await summary.press('Enter');
    await expect(groups.first()).not.toHaveAttribute('open', '');
    await summary.press('Space'); await expect(groups.first()).toHaveAttribute('open', '');
    for (let i = 0; i < values.length; i++) {
      const button=rail.locator(`[data-fd-kit-section="${values[i]}"]`);
      await button.click();
      await expect(button).toBeFocused(); await expect(groups).toHaveCount(1);
      expect(await essentialsResourceRefs(page)).toEqual(expected[i]);
      expect(page.url()).toBe(url); expect(await storage()).toEqual(before);
      // D3: the section rides on the history entry, never on the URL or in storage.
      expect(await page.evaluate(() => history.state && history.state.state && history.state.state.kitSection)).toBe(values[i]);
    }
    await rail.locator('[data-fd-kit-section="all"]').click();
    expect(await page.evaluate(() => history.state && history.state.state && Object.hasOwn(history.state.state, 'kitSection'))).toBe(false);
    await groups.first().locator('summary').click();
    await rail.locator(`[data-fd-kit-section="${values[0]}"]`).click(); await rail.locator('[data-fd-kit-section="all"]').click();
    await expect(page.locator('.fd-kit__group[open]')).toHaveCount(student ? 8 : 7);
    // Opening an item and coming back (in-app Back AND browser Back) returns to the same section.
    await rail.locator(`[data-fd-kit-section="${values[0]}"]`).click();
    await page.locator('.fd-kit__reading').first().click();
    await expect(page.locator('.fd-reader .loading')).toHaveCount(0);
    await page.locator('.fd-reader__back[data-fd-back]').first().click();
    await expect(rail.locator(`[data-fd-kit-section="${values[0]}"]`)).toHaveAttribute('aria-pressed','true');
    await expect(groups).toHaveCount(1);
    await page.locator('.fd-kit__reading').first().click();
    await expect(page.locator('.fd-reader .loading')).toHaveCount(0);
    await page.goBack();
    await expect(rail.locator(`[data-fd-kit-section="${values[0]}"]`)).toHaveAttribute('aria-pressed','true');
    // A reload resets to All; so does leaving and re-entering the Library.
    await rail.locator('[data-fd-kit-section="tools"]').click(); await page.reload(); await expect(rail.locator('[data-fd-kit-section="all"]')).toHaveAttribute('aria-pressed','true');
    await rail.locator('[data-fd-kit-section="tools"]').click(); await page.locator('[data-fd-tab="today"]:visible').click();
    await page.locator('[data-fd-tab="library"]:visible').click(); await expect(rail.locator('[data-fd-kit-section="all"]')).toHaveAttribute('aria-pressed','true');
    await expectHealthy(page);
  });
  for (const width of [390, 1280]) {
    test(`tool hint filter match stays visible beside a summary at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await seedApp(page, info);
      await page.goto('/?tab=library');
      const field = filterField(page);
      await page.keyboard.press('/');
      await expect(field).toBeFocused();
      await page.keyboard.type('descriptor');
      const description = page.locator('.fd-kit__reading[data-fd-open="mse.html"] .fd-kit__summary');
      const hint = JSON.parse(readFileSync(new URL('../../curriculum.json', import.meta.url), 'utf8')).libraryHints['mse.html'];
      await expect(description).toHaveText(hint);
      await expect(description.locator('mark')).toHaveText('descriptor');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await field.press('Tab');
      await expect(page.locator('[data-fd-library-filter-clear]')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(field).toHaveValue('');
      await expectHealthy(page);
    });
  }
  test('filter: updates as you type, announces N of M, highlights, restores from history.state, resets on reload, never in URL or storage', async ({ page }, info) => {
    await seedApp(page, info);
    await page.goto('/?tab=library');
    const field = filterField(page);
    await expect(field).toHaveAttribute('placeholder', 'Filter by title or topic — e.g. delirium, family meeting');
    await expect(page.locator('.fd-library__filter-key')).toBeVisible();
    const before = await page.evaluate(shellMemory);
    // "/" focuses the filter on desktop (and does not open Search).
    await page.keyboard.press('/');
    await expect(field).toBeFocused();
    await expect(page.getByRole('dialog', { name: 'Search' })).toHaveCount(0);
    await page.keyboard.type('mood');
    await expect(field).toHaveValue('mood');
    await expect(field).toBeFocused();
    await expect(page.locator('.fd-library__filter-clear[data-fd-library-filter-clear]')).toBeVisible();
    await expect(page.locator('.fd-library__filter-key')).toHaveCount(0);
    const count = await essentialsResources(page).count();
    expect(count).toBeGreaterThan(0); expect(count).toBeLessThan(kitCount(info));
    await expect(libraryStatus(page)).toHaveText(`${count} of ${kitCount(info)} items match “mood”.`);
    for (const title of await page.locator('.fd-kit__reading .fd-kit__title').allInnerTexts()) expect(title.toLowerCase()).toContain('mood');
    await expect(page.locator('.fd-kit__title mark').first()).toHaveText(/mood/i);
    await expect(page.locator('.fd-library__footer .fd-library__searchlink[data-fd-search-query="mood"]')).toHaveText('Search the library for “mood” →');
    // Memory only: same URL, same storage, the entry's history.state carries the query.
    const during = await page.evaluate(shellMemory);
    expect(during).toEqual(before);
    expect(JSON.stringify(during)).not.toContain('mood');
    expect(await page.evaluate(() => history.state.state.libraryFilter)).toBe('mood');
    // Open a row and come back: the same filter, the same view.
    const ref = (await essentialsResourceRefs(page))[0];
    await page.locator(`.fd-kit__reading[data-fd-open="${ref}"]`).click();
    await readyReader(page, ref);
    await page.goBack();
    await expect(field).toHaveValue('mood');
    await expect(libraryStatus(page)).toHaveText(`${count} of ${kitCount(info)} items match “mood”.`);
    await expect(page.locator(`.fd-kit__reading[data-fd-open="${ref}"]`)).toBeFocused();
    await page.goForward(); await readyReader(page, ref); await page.goBack();
    await expect(field).toHaveValue('mood');
    // Switching views keeps the query and re-scopes it; Clear empties it; a reload resets it.
    await full(page).click();
    await expect(filterField(page)).toHaveValue('mood');
    await expect(libraryStatus(page)).toHaveText(new RegExp(`^\\d+ of ${audience(info).libraryCount} pages match “mood”\\.$`));
    await page.locator('[data-fd-library-filter-clear]').click();
    await expect(filterField(page)).toHaveValue('');
    await expect(filterField(page)).toBeFocused();
    await expect(libraryStatus(page)).toHaveText(`Showing all ${audience(info).libraryCount} pages.`);
    await filterField(page).fill('mood');
    await expect(libraryStatus(page)).toHaveText(/ pages match “mood”\.$/);
    await page.reload();
    await expect(filterField(page)).toHaveValue('');
    await expect(libraryStatus(page)).toHaveText(`Showing all ${audience(info).libraryCount} pages.`);
    // Opening the reading above recorded cw_last (an existing store) and the page's content-updated
    // marker and open day in cw_page_seen_v1 (fd_page_changed.js, keyed by ref); nothing else changed,
    // and no stored value ever carried the query.
    const after = await page.evaluate(shellMemory);
    // (The ref itself may contain the query's word, e.g. t_mood.md; the store holds only refs.)
    expect(Object.keys(JSON.parse(after.local.cw_page_seen_v1 || '{}'))).toEqual([ref]);
    delete after.local.cw_last;
    delete after.local.cw_page_seen_v1;
    expect(after).toEqual({ ...before, url: page.url() });
    await expectHealthy(page);
  });
  test('zero results hand the query to Search; the dialog groups results and Close returns focus', async ({ page }, info) => {
    await seedApp(page, info);
    await page.goto('/?tab=library');
    await filterField(page).fill('milieu rules');
    await expect(libraryStatus(page)).toHaveText('No titles match “milieu rules”.');
    const empty = page.locator('.fd-library__empty');
    await expect(empty.getByRole('heading', { level: 2 })).toHaveText('No titles match “milieu rules”');
    await expect(empty).toContainText('This filter checks titles and tool descriptions in the current view. Search also checks summaries and related terms across the library.');
    await expect(empty).toContainText('Still unsure? ＋ Ask a question saves it on this device for supervision.');
    await expect(page.locator('.fd-kit__tool-preview')).toHaveCount(0);
    await expect(page.locator('.fd-btn--primary:visible')).toHaveCount(1);
    await empty.getByRole('button', { name: 'Search the library' }).click();
    const dialog = page.getByRole('dialog', { name: 'Search' });
    const input = dialog.getByRole('textbox', { name: 'Search resources' });
    await expect(input).toHaveValue('milieu rules');
    await expect(input).toBeFocused();
    await expect(dialog.locator('.fd-searchpanel__foot')).toHaveText('Searches page and tool titles, summaries, related terms, and page text. Not here? ＋ Ask a question saves it for supervision.');
    await input.fill('delirium');
    const labels = dialog.locator('.fd-searchpanel__group');
    await expect(labels.first()).toHaveText('Safety protocols');
    await expect(labels.first()).toHaveClass(/is-safety/);
    expect(await labels.allInnerTexts()).toEqual(expect.arrayContaining(['Safety protocols', 'Pages']));
    const first = dialog.locator('.fd-result').first();
    await expect(first).toHaveClass(/is-first/);
    await expect(first).toHaveAttribute('data-fd-safety', 'delirium.md');
    await expect(first.locator('.fd-result__meta')).toHaveText('Vitals · meds · CAM');
    const pageRow = dialog.locator('.fd-result[data-fd-open$=".md"]').first();
    await expect(pageRow.locator('.fd-result__meta')).toHaveText(/^Reading/);
    // A column-placed page names its section and weeks.
    await input.fill('mood');
    await expect(dialog.locator('.fd-result[data-fd-open="t_mood.md"] .fd-result__meta')).toHaveText(/^Reading · .+ · Weeks? \d/);
    await input.fill('delirium');
    await expect(dialog.getByRole('button', { name: 'Close search' })).toHaveText('Close');
    // The panel pops in with a scale animation; measure once it has settled.
    await dialog.locator('.fd-searchpanel').evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)));
    const closeBox = await dialog.getByRole('button', { name: 'Close search' }).boundingBox();
    expect(closeBox.height).toBeGreaterThanOrEqual(44); expect(closeBox.width).toBeGreaterThanOrEqual(44);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(filterField(page)).toHaveValue('milieu rules');
    // Clear filter from the zero state returns to the full list with focus on the field.
    await page.locator('.fd-library__empty [data-fd-library-filter-clear]').click();
    await expect(essentialsResources(page)).toHaveCount(kitCount(info));
    await expect(filterField(page)).toBeFocused();
    // The header opener: Close returns focus to it (existing restoreInvoker rules).
    await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
    await expect(dialog.getByRole('textbox', { name: 'Search resources' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Close search' }).click();
    await expect(page.locator('.fd-searchbtn[data-fd-search]:visible')).toBeFocused();
    await expectHealthy(page);
  });
  test('pending and high-risk badges appear verbatim on every applicable row in both views and in the preview (fixture)', async ({ page }, info) => {
    await seedApp(page, info);
    await page.route('**/*', async route => {
      if (route.request().resourceType() !== 'document' || new URL(route.request().url()).pathname !== '/') return route.continue();
      const response = await routeFetchWithRetry(route);
      const body = await response.text();
      const prefix = 'var FD_SITE_MANIFEST=';
      const start = body.indexOf(prefix) + prefix.length;
      const end = body.indexOf(';\n', start);
      expect(start).toBeGreaterThan(prefix.length);
      const manifest = JSON.parse(body.slice(start, end));
      for (const entry of manifest.md) {
        if (entry[1] === 't_mood.md') entry[3] = { status: 'pending', riskKind: 'clinical', riskLevel: 'high' };
        if (entry[1] === 't_psychosis.md') entry[3] = { status: 'pending', riskKind: 'general', riskLevel: 'low' };
      }
      await route.fulfill({ response, body: body.slice(0, start) + JSON.stringify(manifest) + body.slice(end) });
    });
    await page.goto('/?tab=library&library=full');
    const mood = page.locator('.fd-collink[data-fd-open="t_mood.md"] .governance-badge');
    const psychosis = page.locator('.fd-collink[data-fd-open="t_psychosis.md"] .governance-badge');
    await expect(mood).toHaveText('Pending review · High risk');
    await expect(mood).toHaveClass('governance-badge high');
    await expect(psychosis).toHaveText('Pending review');
    expect(await page.locator('.fd-collink .governance-badge').count()).toBeGreaterThanOrEqual(2);
    await kit(page).click();
    const kitRefs = await essentialsResourceRefs(page);
    if (kitRefs.includes('t_mood.md')) {
      await expect(page.locator('.fd-kit__reading[data-fd-open="t_mood.md"] .governance-badge')).toHaveText('Pending review · High risk');
      await page.locator('.fd-kit__peek[data-fd-kit-tool="t_mood.md"]').click();
      await expect(page.locator('.fd-kit__tool-preview .governance-badge')).toHaveText('Pending review · High risk');
    }
    await expect(page.locator('.fd-kit__review summary')).toHaveText(/^Faculty re-review · \d+ of \d+ readings$/);
    await page.locator('.fd-kit__review summary').click();
    await expect(page.locator('.fd-kit__review p')).toHaveText('These readings changed since they were last attested and are marked pending review. Open a reading to see its full review notice.');
    await expectHealthy(page);
  });
  test('summaries are byte-identical to topic_meta and the desktop preview pane follows the selected row', async ({ page }, info) => {
    await seedApp(page, info);
    await page.goto('/?tab=library');
    const meta = await (await page.request.get('/topic_meta.json')).json();
    const refs = await essentialsResourceRefs(page);
    for (const ref of refs.filter(r => r.endsWith('.md') && meta[r]?.tldr)) {
      expect(await page.locator(`.fd-kit__reading[data-fd-open="${ref}"] .fd-kit__summary`).innerText()).toBe(meta[ref].tldr);
    }
    const before = await page.evaluate(shellMemory);
    const pane = page.locator('.fd-kit__tool-preview');
    await expect(pane).toHaveCount(1);
    await expect(page.locator('.fd-kit__item.is-selected')).toHaveCount(1);
    const peeks = page.locator('.fd-kit__peek');
    await expect(peeks).toHaveCount(kitCount(info));
    const reading = refs.find(r => r.endsWith('.md') && meta[r]?.tldr);
    const title = (await page.locator(`.fd-kit__reading[data-fd-open="${reading}"] .fd-kit__title`).innerText()).trim();
    await page.locator(`.fd-kit__peek[data-fd-kit-tool="${reading}"]`).click();
    await expect(page.locator(`.fd-kit__peek[data-fd-kit-tool="${reading}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator(`.fd-kit__peek[data-fd-kit-tool="${reading}"]`)).toBeFocused();
    await expect(page.locator('.fd-kit__item.is-selected .fd-kit__reading')).toHaveAttribute('data-fd-open', reading);
    await expect(pane.locator('.fd-kit__preview-title')).toHaveText(title);
    await expect(pane.locator('.fd-kit__preview-kicker')).toHaveText(/^Reading/);
    await expect(pane.locator('.fd-kit__preview-summary')).toHaveText(meta[reading].tldr);
    await expect(pane.locator('.fd-kit__preview-note')).toHaveText('Preview is not saved. Reload returns to the list.');
    expect(await page.evaluate(shellMemory)).toEqual(before);
    expect(await page.evaluate(() => JSON.stringify(history.state))).not.toContain(reading);
    await pane.locator(`.fd-kit__preview-open[data-fd-open="${reading}"]`).click();
    await readyReader(page, reading);
    await page.goBack();
    await expect(page.locator('.fd-kit__item.is-selected .fd-kit__reading')).toHaveAttribute('data-fd-open', reading);
    await page.reload();
    await expect(page.locator('.fd-kit__item.is-selected .fd-kit__reading')).not.toHaveAttribute('data-fd-open', reading);
    await expectHealthy(page);
  });
  test('This week follows the actual rotation week, keeps reading order, and stays transient', async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await seedClassic(page, info);
    await page.goto('/?tab=path');
    const payload = await servedCurriculum(page);
    const expectedWeek = n => {
      const assigned = new Set(payload.weeks.find(week => week.n === n).items.map(item => item.ref));
      return expectedKit(info).filter(ref => ref.endsWith('.md') && assigned.has(ref));
    };
    expect(expectedWeek(1).length).toBeGreaterThan(0);
    expect(expectedWeek(2).length).toBeGreaterThan(0);
    expect(expectedWeek(1)).not.toEqual(expectedWeek(2));
    await page.locator('[data-fd-view-week="2"]').click();
    await expect(page.locator('#fd-path-week-2')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#fd-path-week-1')).toHaveAttribute('aria-current', 'step');
    await page.locator('[data-fd-tab="library"]:visible').click();
    const rail = page.locator('.fd-kit__index');
    await expect(rail.locator('[data-fd-kit-section="all"]')).toHaveAttribute('aria-pressed','true');
    await expect(rail.locator('[data-fd-kit-section="week"] .fd-kit__index-count')).toHaveText(String(expectedWeek(1).length));
    const snapshot = () => page.evaluate(() => ({url: location.href, local: {...localStorage}, session: {...sessionStorage}}));
    const before = await snapshot();
    await rail.locator('[data-fd-kit-section="week"]').click();
    await expect(rail.locator('[data-fd-kit-section="week"]')).toBeFocused();
    expect(await essentialsResourceRefs(page)).toEqual(expectedWeek(1));
    await expect(libraryStatus(page)).toHaveText(`Showing ${expectedWeek(1).length} readings for this week.`);
    expect(await snapshot()).toEqual(before);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);
    // Phone: no preview pane, no Preview controls.
    await expect(page.locator('.fd-kit__tool-preview')).toBeHidden();
    await expect(page.locator('.fd-kit__peek').first()).toBeHidden();
    await page.evaluate(() => {document.activeElement.blur(); window.scrollTo(0, 0);});
    await page.evaluate(() => document.fonts.ready);
    const path = info.outputPath(`essentials-this-week-${audience(info).role}.png`);
    await page.screenshot({path, animations:'disabled'});
    await info.attach('Essentials This week', {path, contentType:'image/png'});
    const ref = expectedWeek(1)[0];
    await page.locator(`.fd-kit__reading[data-fd-open="${ref}"]`).click();
    await readyReader(page, ref);
    await page.locator('[data-fd-back]:visible').first().click();
    // Back returns to the same section (Phase 2); a reload resets to All.
    await expect(rail.locator('[data-fd-kit-section="week"]')).toHaveAttribute('aria-pressed','true');
    expect(await essentialsResourceRefs(page)).toEqual(expectedWeek(1));
    await page.reload();
    await expect(rail.locator('[data-fd-kit-section="all"]')).toHaveAttribute('aria-pressed','true');
    await expect(essentialsResources(page)).toHaveCount(kitCount(info));
    // The week is changed from Today (D4): no week control on the Library any more.
    await expect(page.locator('[data-fd-change-week]')).toHaveCount(0);
    await page.locator('[data-fd-tab="today"]:visible').click();
    await page.locator('.fd-today__changeweek[data-fd-change-week]').click();
    await page.locator('[data-fd-week="2"]').click();
    await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
    await page.getByRole('dialog', { name: 'Search' }).getByRole('button', { name: 'Browse the Library' }).click();
    await rail.locator('[data-fd-kit-section="week"]').click();
    await expect(rail.locator('[data-fd-kit-section="week"] .fd-kit__index-count')).toHaveText(String(expectedWeek(2).length));
    expect(await essentialsResourceRefs(page)).toEqual(expectedWeek(2));
    await full(page).click();
    await expect(rows(page)).toHaveCount(audience(info).libraryCount);
    await expectHealthy(page);
  });
  test('This week is absent in browse mode while all Essentials remain available', async ({ page }, info) => {
    await seedApp(page, info, {storage: {cw_rotation_start: ''}});
    await page.goto('/?tab=library');
    // Browse mode: no week control in the header (D4); Today's setup Now card owns the week action.
    await expect(page.locator('[data-fd-change-week]')).toHaveCount(0);
    await expect(page.locator('[data-fd-kit-section="all"]')).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('[data-fd-kit-section="week"]')).toHaveCount(0);
    await expect(essentialsResources(page)).toHaveCount(kitCount(info));
    await expectHealthy(page);
  });
  test('late Essentials section return keeps its section, scroll and a visible focused opener through Back and reload', async ({ page }, info) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, info);
    await page.goto('/?tab=library');
    const rail=page.locator('.fd-kit__index');
    const lateSection=await rail.locator('[data-fd-kit-section]').evaluateAll(buttons =>
      buttons.map(button=>button.dataset.fdKitSection).filter(value=>value!=='all'&&value!=='week'&&value!=='tools').at(-1));
    const openLateReading=async()=>{
      await rail.locator(`[data-fd-kit-section="${lateSection}"]`).click();
      const opener=page.locator('.fd-kit__reading').last();
      await opener.scrollIntoViewIfNeeded();
      const ref=await opener.getAttribute('data-fd-open');
      const scrollY=await page.evaluate(() => window.scrollY);
      await opener.click();
      await readyReader(page,ref);
      return {opener:page.locator(`.fd-kit__reading[data-fd-open="${ref}"]`),ref,scrollY};
    };
    const expectVisibleReturn=async opened=>{
      await expect(rail.locator(`[data-fd-kit-section="${lateSection}"]`)).toHaveAttribute('aria-pressed','true');
      await expect(opened.opener).toBeFocused();
      expect(Math.abs(await page.evaluate(() => window.scrollY) - opened.scrollY), 'the list scrolls back to where it was').toBeLessThan(48);
      const geometry=await opened.opener.evaluate(element=>{
        const box=element.getBoundingClientRect();
        let top=0,bottom=innerHeight;
        const header=document.querySelector('.fd-header');
        if(header&&header.getClientRects().length&&getComputedStyle(header).position==='sticky'){
          const rect=header.getBoundingClientRect();
          if(rect.top<=0&&rect.bottom>0) top=rect.bottom;
        }
        const tabs=document.querySelector('.fd-tabs');
        if(tabs&&tabs.getClientRects().length&&getComputedStyle(tabs).position==='fixed'){
          const rect=tabs.getBoundingClientRect();
          if(rect.bottom>=innerHeight-1) bottom=rect.top;
        }
        return {top:box.top,bottom:box.bottom,visibleTop:top,visibleBottom:bottom};
      });
      expect(geometry.top).toBeGreaterThanOrEqual(geometry.visibleTop);
      expect(geometry.bottom).toBeLessThanOrEqual(geometry.visibleBottom);
    };

    let opened=await openLateReading();
    await page.locator('[data-fd-back]:visible').first().click();
    await expectVisibleReturn(opened);

    opened=await openLateReading();
    await page.goBack();
    await expectVisibleReturn(opened);

    // A reload while reading resets the section memory: Back then lands on All with the opener focused.
    opened=await openLateReading();
    await page.reload();
    await readyReader(page,opened.ref);
    await page.locator('[data-fd-back]:visible').first().click();
    await expect(rail.locator('[data-fd-kit-section="all"]')).toHaveAttribute('aria-pressed','true');
    await expect(opened.opener).toBeFocused();
    await expectHealthy(page);
  });
  test('responsive: targets, no horizontal overflow at 320/390/641/1280 and at 200% text, reduced motion, and actual evidence', async ({ page }, info) => {
    await seedApp(page, info);
    // Always exercise the re-review notice, independent of the live faculty queue: every live pending
    // row is first served as reviewed (main's serveNothingPending contract), then exactly one
    // page -- the primer -- is served pending, so the notice is deterministic.
    await page.route('**/*', async route => {
      if (route.request().resourceType() !== 'document' || new URL(route.request().url()).pathname !== '/') return route.continue();
      const response = await routeFetchWithRetry(route), body = await response.text();
      const prefix = 'var FD_SITE_MANIFEST=', start = body.indexOf(prefix) + prefix.length;
      expect(start).toBeGreaterThan(prefix.length);
      const end = body.indexOf(';\n', start), manifest = JSON.parse(body.slice(start, end));
      for (const list of [manifest.md || [], manifest.tools || []]) {
        for (const entry of list) if (entry[3] && entry[3].status === 'pending') entry[3] = { ...entry[3], status: 'reviewed' };
      }
      const primer = manifest.md.find(entry => entry[1] === 'psychopharm_primer.md');
      expect(primer).toBeTruthy();
      primer[3] = { status: 'pending', riskKind: 'clinical', riskLevel: 'high' };
      await route.fulfill({ response, body: body.slice(0, start) + JSON.stringify(manifest) + body.slice(end) });
    });
    for (const width of [320, 390, 641, 1280]) {
      await page.setViewportSize({width, height: 844}); await page.goto('/?tab=library');
      await expect(page.locator('.fd-kit__reading').first()).toBeVisible();
      await expect(page.locator('.fd-kit__review summary')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const desktop = width >= 1000;
      await expect(page.locator('.fd-kit__tool-preview')).toBeVisible({ visible: desktop });
      await expect(page.locator('.fd-kit__peek').first()).toBeVisible({ visible: desktop });
      await expect(page.locator('.fd-library__filter-key')).toBeVisible({ visible: desktop });
      if (desktop) {
        const index = await page.locator('.fd-kit__index').boundingBox();
        const list = await page.locator('.fd-kit__readings').boundingBox();
        const pane = await page.locator('.fd-kit__tool-preview').boundingBox();
        expect(index.x + index.width).toBeLessThanOrEqual(list.x + 1);
        expect(list.x + list.width).toBeLessThanOrEqual(pane.x + 1);
      } else {
        const row = page.locator('.fd-library__filters');
        expect(await row.evaluate(el => getComputedStyle(el).overflowX)).toBe('auto');
        const [task, section] = [await page.locator('.fd-library__task:visible').first().boundingBox(), await page.locator('[data-fd-kit-section]').first().boundingBox()];
        expect(section.y, 'tasks and sections share one row').toBeCloseTo(task.y, 0);
        if (width <= 390) {
          // One search: the header's. The title filter waits off screen until it is focused.
          const parked = await page.locator('.fd-library__filter').boundingBox();
          expect(parked.x + parked.width).toBeLessThanOrEqual(0);
          await page.keyboard.press('/');
          await expect(filterField(page)).toBeFocused();
          const shown = await page.locator('.fd-library__filter').boundingBox();
          expect(shown.x).toBeGreaterThanOrEqual(0); expect(shown.x + shown.width).toBeLessThanOrEqual(width);
          expect(Math.round(shown.height)).toBeGreaterThanOrEqual(44);
          await filterField(page).blur();
          await expect(page.locator('.fd-kit__reading .fd-kit__summary').first()).toBeHidden();
          const first = await page.locator('.fd-kit__reading').first().boundingBox();
          const dock = await page.locator('.fd-dock:visible').boundingBox();
          expect(first.y + first.height, 'the first reading is whole on the first phone screen, above the dock').toBeLessThanOrEqual(dock.y);
          const third = await page.locator('.fd-kit__reading').nth(2).boundingBox();
          expect(third.y + third.height, 'at least three rows fit above the dock').toBeLessThanOrEqual(dock.y);
        }
      }
      const controls = '.fd-kit__reading, .fd-library__view, .fd-library__task:visible, ' + (width <= 640 ? '' : '.fd-library__filter, ') + '.fd-kit__group > summary, [data-fd-kit-section], .fd-kit__peek:visible, .fd-kit__preview-open:visible';
      for (const control of await page.locator(controls).all()) {
        if (!(await control.evaluate(el => el.matches('.fd-library__filter')))) { await control.focus(); await expect(control).toBeFocused(); }
        const box = await control.boundingBox();
        // 44px on touch widths; 24px minimum on fine pointers (the desktop index rows are 9×12 on
        // 14px text and the segmented options are the spec's 38px).
        const min = desktop && await control.evaluate(el => el.hasAttribute('data-fd-kit-section') || el.hasAttribute('data-fd-library-view')) ? 24 : 44;
        // Chromium can report a CSS 44px target as 43.999984px after scrolling.
        expect(Math.round(box.height * 1000) / 1000).toBeGreaterThanOrEqual(min);
        expect(Math.round(box.width * 1000) / 1000).toBeGreaterThanOrEqual(min);
        expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(width);
      }
      if (width === 390 || width === 1280) {
        await page.evaluate(() => {document.activeElement.blur(); window.scrollTo(0, 0);});
        await page.evaluate(() => document.fonts.ready);
        const path=info.outputPath(`essentials-${audience(info).role}-${width}.png`);
        await page.screenshot({path,animations:'disabled'});
        await info.attach(`essentials-${audience(info).role}-${width}`,{path,contentType:'image/png'});
        await full(page).click();
        await expect(page.locator('.fd-collink').first()).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        const fullPath=info.outputPath(`everything-${audience(info).role}-${width}.png`);
        await page.screenshot({path: fullPath,animations:'disabled'});
        await info.attach(`everything-${audience(info).role}-${width}`,{path: fullPath,contentType:'image/png'});
      }
    }
    // 200% text at 320px: nothing scrolls sideways.
    await page.setViewportSize({width: 320, height: 844}); await page.goto('/?tab=library');
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await expect(page.locator('.fd-kit__reading').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    await full(page).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    // Reduced motion: no animation anywhere in the Library.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/?tab=library');
    expect(await page.locator('.fd-library, .fd-library *').evaluateAll(els => els.filter(el => { const s = getComputedStyle(el); return s.animationName !== 'none' || (s.transitionDuration !== '0s' && s.transitionDuration !== ''); }).length)).toBe(0);
  });
  test('L4: every resource omitted from kit remains readable through Full and Back', async ({ page }, info) => {
    // Exhaustive mounted navigation costs more than one ordinary smoke flow.
    test.setTimeout(240_000);
    await seedApp(page, info);
    await page.goto('/?tab=library');
    const selected = new Set(await essentialsResourceRefs(page));
    expect(selected.size).toBe(kitCount(info));
    await full(page).click();
    const all = await rows(page).evaluateAll(nodes => nodes.map(n => n.dataset.fdOpen));
    expect(all.length).toBe(audience(info).libraryCount);
    const omitted = all.filter(ref => !selected.has(ref));
    expect(omitted.length).toBe(audience(info).libraryCount - kitCount(info));
    for (const ref of omitted) {
      await page.locator(`.fd-collink[data-fd-open="${ref}"]`).click();
      await expect.poll(() => new URL(page.url()).searchParams.get(ref.endsWith('.html') ? 'tool' : 'page')).toBe(ref);
      await readyReader(page, ref);
      await page.goBack();
      await expect(rows(page)).toHaveCount(audience(info).libraryCount);
      await expect(page.locator(`.fd-collink[data-fd-open="${ref}"]`)).toBeFocused();
    }
  });
  test('L5: Dissociative search ranks first and Enter opens the omitted topic', async ({ page }, info) => {
    await seedApp(page, info);
    await page.goto('/?tab=library');
    await expect(page.locator('.fd-kit [data-fd-open="t_dissociative.md"]')).toHaveCount(0);
    await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
    const input = page.locator('.fd-searchpanel__input');
    await input.fill('Dissociative');
    await expect(page.locator('.fd-result').first()).toHaveAttribute('data-fd-open', 't_dissociative.md');
    await input.press('Enter');
    // C2: the first Enter focuses the top result; the second opens it.
    await expect(page.locator('.fd-result').first()).toBeFocused();
    await page.keyboard.press('Enter');
    await readyReader(page, 't_dissociative.md');
    expect(new URL(page.url()).searchParams.get('page')).toBe('t_dissociative.md');
    await page.locator('.fd-searchbtn[data-fd-search]:visible').click();
    await input.fill('she said she wants to die');
    await expect(page.locator('.fd-result').first()).toHaveAttribute('data-fd-safety', 'pg_suicide.md');
    await expect(page.locator('.fd-result').first()).toHaveClass(/is-first/);
    await expectHealthy(page);
  });
  test('L6: view toggles and the filter add no storage keys or stored view, and tool openLibrary resets to kit', async ({ page }, info) => {
    await seedApp(page, info);
    await page.goto('/?tab=library');
    await expect(essentialsResources(page)).toHaveCount(kitCount(info));
    // Settle the existing persisted tab/openId fields before comparing view-only actions.
    await page.locator('[data-fd-tab="library"]:visible').click();
    const snapshot = () => page.evaluate(() => ({
      local: Object.keys(localStorage).sort(), session: Object.keys(sessionStorage).sort(),
      state: JSON.parse(localStorage.getItem('cw_frontdoor_v1')),
    }));
    const before = await snapshot();
    await full(page).click();
    await kit(page).click();
    await filterField(page).fill('mood');
    await page.locator('[data-fd-kit-section="tools"]').click();
    expect(await snapshot()).toEqual(before);
    const payload = await (await page.request.get('/')).text();
    const keys = payload.match(/var FD_KEYS=(\[[^;]+\]);/);
    expect(keys).not.toBeNull();
    expect(keys[1]).not.toContain('libraryView');
    expect(keys[1]).not.toContain('kitSection');
    expect(keys[1]).not.toContain('libraryFilter');
    expect(keys[1]).not.toContain('kitToolPreview');
    await full(page).click();
    await page.locator('[data-fd-library-filter-clear]').click();
    await page.locator('.fd-collink[data-fd-open="mse.html"]').click();
    await readyReader(page, 'mse.html');
    const frame = await page.locator('.fd-article iframe').elementHandle();
    await (await frame.contentFrame()).evaluate(() => parent.postMessage({ type: 'openLibrary' }, location.origin));
    await expect(page.locator('.fd-library.fd-kit .fd-library__h1')).toHaveText('Library');
    await expect(essentialsResources(page)).toHaveCount(kitCount(info));
  });
  test('A2: an entirely unresolved built kit falls back to the complete Library', async ({ page }, info) => {
    await seedApp(page, info);
    await page.route('**/*', async route => {
      if (route.request().resourceType() !== 'document' || new URL(route.request().url()).pathname !== '/') return route.continue();
      const response = await routeFetchWithRetry(route);
      const body = await response.text();
      const prefix = 'var FD_CURRICULUM=';
      const start = body.indexOf(prefix) + prefix.length;
      const end = body.indexOf(';\n  var FD_TOPIC_META=', start);
      expect(start).toBeGreaterThan(prefix.length);
      expect(end).toBeGreaterThan(start);
      const curriculum = JSON.parse(body.slice(start, end));
      expect(curriculum.essentials.length).toBeGreaterThan(0);
      curriculum.essentials.forEach(column => { column.refs = ['missing-phase2-ref.md']; });
      await route.fulfill({ response, body: body.slice(0, start) + JSON.stringify(curriculum) + body.slice(end) });
    });
    await page.goto('/?tab=library');
    await expect(page.locator('.fd-library:not(.fd-kit) .fd-library__h1')).toHaveText('Library');
    await expect(kit(page)).toHaveCount(0);
    await expect(rows(page)).toHaveCount(audience(info).libraryCount);
    await expectHealthy(page);
  });
  test('T1: phone quick tools follow the week below the primary without overflow; wider layouts retain order', async ({ page }, info) => {
    await seedClassic(page, info, { storage: { cw_srs_v1: OTF.srs } });
    for (const width of [390, 640, 641, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/?tab=today');
      const pills = page.locator('.fd-quicktools--pills');
      const pillRefs = await pills.locator('[data-fd-open]').evaluateAll(nodes => nodes.map(node => node.dataset.fdOpen));
      expect(pillRefs.length).toBeGreaterThan(0);
      expect(pillRefs).toEqual(await page.locator('.fd-rail .fd-quicktool').evaluateAll(nodes => nodes.map(node => node.dataset.fdOpen)));
      const primary = await page.locator('.fd-primary').boundingBox();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (width === 1280) {
        await expect(pills).toBeHidden();
        await expect(page.locator('.fd-rail')).toBeVisible();
        const rail = await page.locator('.fd-rail').boundingBox();
        expect(rail.x).toBeGreaterThan(primary.x + primary.width);
        // The rail ends with the learning-record link; the phone copy is hidden here.
        await expect(page.locator('.fd-rail .fd-progresscard')).toBeVisible();
        await expect(page.locator('.fd-today__record')).toBeHidden();
      } else {
        await expect(pills).toBeVisible();
        const bounds = await pills.boundingBox();
        // One-thread (README §1.9): the order:-1 hoist is gone at every width -- the Now card is
        // first after the heading and the pills come after the week list.
        expect(bounds.y).toBeGreaterThan(primary.y + primary.height);
        const list = await page.locator('.fd-list').boundingBox();
        expect(bounds.y).toBeGreaterThanOrEqual(list.y + list.height - 0.5);
        await expect(page.locator('.fd-today__record .fd-progresscard')).toBeVisible();
        const links = pills.locator('button');
        for (let i = 0; i < await links.count(); i++) {
          await links.nth(i).focus();
          await expect(links.nth(i)).toBeFocused();
          const box = await links.nth(i).boundingBox();
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width);
          expect(box.y).toBeGreaterThanOrEqual(0);
          expect(box.y + box.height).toBeLessThanOrEqual(width <= 640
            ? (await page.locator('.fd-dock:visible').boundingBox()).y : 844);
        }
      }
    }
  });
  test('first-screen contact sheet: Today, The Essentials, Reader', async ({ page, context }, info) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, info);
    const images = [];
    for (const [label, route, surface] of [
      ['Today', '/?tab=today', '.fd-today'], ['The Essentials', '/?tab=library', '.fd-library'],
      ['Reader', '/?page=t_mood.md', '.fd-article__body'],
    ]) {
      await page.goto(route);
      await expect(page.locator(surface)).toBeVisible();
      if (label === 'Reader') {
        await readyReader(page, 't_mood.md');
        await expect(page.locator('.fd-reader .governance-notice').first()).toBeVisible();
        await expect(page.locator('.fd-reader .governance-notice.unavailable')).toHaveCount(0);
      }
      await page.evaluate(() => document.fonts.ready);
      images.push({ label, data: (await page.screenshot({ animations: 'disabled' })).toString('base64') });
    }
    const scratch = await context.newPage();
    try {
      const data = await scratch.evaluate(async images => {
        const canvas = document.createElement('canvas');
        canvas.width = 1170; canvas.height = 880;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
        for (let i = 0; i < images.length; i++) {
          const img = new Image(); img.src = 'data:image/png;base64,' + images[i].data;
          await img.decode(); ctx.drawImage(img, i * 390, 36, 390, 844);
          ctx.fillStyle = '#202020'; ctx.font = 'bold 18px sans-serif';
          ctx.fillText(images[i].label, i * 390 + 12, 25);
        }
        return canvas.toDataURL('image/png').split(',')[1];
      }, images);
      await info.attach(`essentials-${audience(info).role === 'student' ? 'ms3' : 'res'}-contact-sheet`, {
        body: Buffer.from(data, 'base64'), contentType: 'image/png',
      });
    } finally { await scratch.close(); }
  });
});

// 2026-09-26 — on production the Progress page's bars ("Mastery by blueprint", "Coverage by
// section", the calibration rows and the placement result) were empty tracks: the label beside
// each read "Mood 77%" while its `.hm-bars .fill` computed display:inline with a 0x0 box, because
// the fill is a <span> nested one level below the flex item and an inline element ignores
// width/height. tests/progress-bars-fill.test.mjs pins the rule in the file; this measures the
// resolved box, which only exists in a browser, under both themes (dark redefines --accent and
// --bg-alt). The learner record is a controlled cw_qb_v1 fixture, never live governance state.
for (const theme of ['light', 'dark']) {
  test(`Progress bars paint a fill whose width tracks the score (${theme} theme)`, async ({ page }, testInfo) => {
    const meta = await (await requestGetWithRetry(page.request, '/topic_meta.json')).json();
    const ref = Object.keys(meta).find(f => Array.isArray(meta[f] && meta[f].shelfBlueprint)
      && meta[f].shelfBlueprint.includes('mood'));
    if (!ref) throw new Error('topic_meta.json serves no page in the mood blueprint area; the fixture needs one');
    await seedApp(page, testInfo, { storage: {
      cw_theme: theme,
      cw_qb_v1: { 'fixture-mood-item': { correct: true, pages: [ref] } },
    } });
    await page.goto('/?page=__progress__');
    await expect(page.locator('#pgRoot')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

    const section = page.locator('.hm-sec', { hasText: 'Mastery by blueprint' });
    const row = section.locator('.hm-bars .brow').filter({ has: page.locator('.lab', { hasText: /^Mood$/ }) });
    await expect(row).toHaveCount(1);
    await expect(row.locator('.pc')).toHaveText(/^\d+%/);
    const pct = parseInt((await row.locator('.pc').textContent()).trim(), 10);
    expect(pct).toBeGreaterThan(0);
    await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished.catch(() => null))));

    const track = await row.locator('.track').boundingBox();
    expect(track, 'the track has a box').not.toBeNull();
    expect(track.width).toBeGreaterThan(0);
    const fill = await row.locator('.fill').boundingBox();
    expect(fill, `the fill has no box at all (declared width ${pct}%)`).not.toBeNull();
    expect(fill.height).toBeGreaterThan(0);
    expect(fill.width).toBeGreaterThan(0);
    expect(Math.abs(fill.width / track.width - pct / 100)).toBeLessThanOrEqual(0.02);

    // Every bar on the page, whichever section emitted it: a declared width must render as a
    // painted box, and a 0% bar must stay empty.
    const bars = await page.locator('.hm-bars .fill').evaluateAll(els => els.map(el => {
      const box = el.getBoundingClientRect();
      const css = getComputedStyle(el);
      return { declared: parseFloat(el.style.width) || 0, width: box.width, height: box.height,
        display: css.display, background: css.backgroundColor };
    }));
    expect(bars.length).toBeGreaterThan(1);
    for (const bar of bars) {
      expect(bar.display).not.toBe('inline');
      expect(bar.background).not.toBe('rgba(0, 0, 0, 0)');
      if (bar.declared > 0) {
        expect(bar.width).toBeGreaterThan(0);
        expect(bar.height).toBeGreaterThan(0);
      } else {
        expect(bar.width).toBe(0);
      }
    }
    await expectHealthy(page);
  });
}

// The score column beside each bar was 42px wide: enough for "72%", not for "50% · few",
// "not started" or a calibration row's "100% · 12", which wrapped onto two lines at every viewport
// (visible in the #825 screenshots). Seeds every label shape the three emitters produce -- a
// low-n mastery row, not-started rows, a coverage row and two calibration rows -- and asserts each
// label renders as ONE line box with nothing overflowing, and that the tracks in a section still
// share one left edge (a fixed basis, not auto, is what keeps them aligned). Desktop and phone.
// The category NAME column is measured the same way: below 620px the 42% column could not hold
// "Somatic / Sleep / Eating (other)" (188px), three names wrapped and the bar beside them shrank
// to 96px at 390px, so the row stacks there and the bar must keep most of the row's width.
for (const viewport of [{ name: 'desktop', width: 1280, height: 800 }, { name: 'phone', ...PHONE }]) {
  test(`Progress bar labels stay on one line and the tracks stay aligned (${viewport.name})`, async ({ page }, testInfo) => {
    const meta = await (await requestGetWithRetry(page.request, '/topic_meta.json')).json();
    const pick = (cat) => Object.keys(meta).find(f => Array.isArray(meta[f] && meta[f].shelfBlueprint)
      && meta[f].shelfBlueprint.includes(cat));
    const mood = pick('mood'), psychosis = pick('psychosis');
    if (!mood || !psychosis) throw new Error('topic_meta.json serves no mood or psychosis blueprint page; the fixture needs both');
    // The shell accepts history only for published questions. Keep performance
    // controlled, but use released IDs so this measures layout after filtering.
    const bank = await (await requestGetWithRetry(page.request, '/question_bank.json')).json();
    const ids = bank.items.map(q => q.id);
    expect(new Set(ids).size, 'the fixture needs 15 distinct published question IDs').toBeGreaterThanOrEqual(15);
    const qb = {};
    for (let i = 0; i < 12; i++) qb[ids[i]] = { correct: true, pages: [mood], confidence: 'certain' };
    for (let i = 0; i < 3; i++) qb[ids[i + 12]] = { correct: i < 1, pages: [psychosis], confidence: 'guess' };
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await seedApp(page, testInfo, { storage: {
      cw_qb_v1: qb,
      cw_progress_v1: { [mood]: { done: true, at: '2026-08-17' } },
    } });
    await page.goto('/?page=__progress__');
    await expect(page.locator('#pgRoot')).toBeVisible();
    const mastery = page.locator('.hm-sec', { hasText: 'Mastery by blueprint' });
    await expect(mastery.locator('.pc', { hasText: /· few$/ })).toHaveCount(1);
    await expect(mastery.locator('.pc', { hasText: /^not started$/ }).first()).toBeVisible();
    const calibration = page.locator('.hm-sec', { hasText: 'Confidence calibration' });
    await expect(calibration.locator('.pc', { hasText: /^100% · 12$/ })).toBeVisible();
    await expect(calibration.locator('.pc', { hasText: /^33% · 3$/ })).toBeVisible();
    await page.evaluate(() => Promise.all(document.getAnimations().map(a => a.finished.catch(() => null))));

    const report = await page.locator('.hm-bars').evaluateAll(sections => sections.map(bars => {
      const rows = [...bars.querySelectorAll('.brow')];
      return {
        heading: ((bars.closest('.hm-sec') || bars).querySelector('h2') || {}).textContent || '(no heading)',
        rows: rows.map(row => {
          const pc = row.querySelector('.pc');
          const lab = row.querySelector('.lab');
          const lineBoxes = (el) => { const range = document.createRange(); range.selectNodeContents(el); return range.getClientRects().length; };
          return {
            label: pc.textContent, lines: lineBoxes(pc),
            name: lab.textContent, nameLines: lineBoxes(lab),
            overflow: pc.scrollWidth - pc.clientWidth,
            rowWidth: row.getBoundingClientRect().width,
            trackLeft: row.querySelector('.track').getBoundingClientRect().left,
            trackWidth: row.querySelector('.track').getBoundingClientRect().width,
          };
        }),
      };
    }));
    expect(report.length).toBeGreaterThanOrEqual(3);
    const labels = report.flatMap(s => s.rows.map(r => r.label));
    expect(labels).toEqual(expect.arrayContaining([expect.stringMatching(/· few$/), 'not started', expect.stringMatching(/^\d+% · \d+$/), expect.stringMatching(/^\d+\/\d+$/)]));
    // On a phone the row stacks (name above, bar beside its score), so the bar keeps most of the
    // row; on desktop the three columns sit side by side and the bar keeps a large minority.
    const minTrackShare = viewport.name === 'phone' ? 0.6 : 0.4;
    for (const section of report) {
      for (const row of section.rows) {
        expect(row.lines, `${section.heading}: "${row.label}" wraps`).toBe(1);
        expect(row.nameLines, `${section.heading}: "${row.name}" wraps`).toBe(1);
        expect(row.overflow, `${section.heading}: "${row.label}" overflows its column`).toBeLessThanOrEqual(0.5);
        expect(row.trackWidth / row.rowWidth, `${section.heading}: "${row.name}" bar squeezed to ${Math.round(row.trackWidth)}px of ${Math.round(row.rowWidth)}px`).toBeGreaterThanOrEqual(minTrackShare);
      }
      const lefts = section.rows.map(r => r.trackLeft);
      expect(Math.max(...lefts) - Math.min(...lefts), `${section.heading}: tracks misaligned`).toBeLessThanOrEqual(0.5);
    }
    await expectHealthy(page);
  });
}

// "Log what they said" (2026-09-26): the four-week path's supervisor question gains a private,
// device-only note. One tap opens it; a clean note saves and survives a reload; a possible patient
// detail is held until the learner edits or confirms; Delete removes it. The six-week path has no
// such control. On a phone, the field and both buttons stay inside the viewport.
test('Path: a supervisor feedback note saves privately, survives reload, and screens patient details', async ({ page }, testInfo) => {
  const resident = isResidentProject(testInfo.project.name);
  await page.setViewportSize(PHONE);
  await seedApp(page, testInfo);
  await page.goto('/');
  await page.locator('[data-fd-tab="path"]:is(.fd-tab,.fd-dock__item):visible').click();
  const open = page.locator('[data-fd-feedback-open]');
  if (!resident) {
    await expect(page.locator('.fd-detail__practice')).toBeVisible();
    await expect(open).toHaveCount(0);
    await expectHealthy(page);
    return;
  }
  await expect(open).toHaveText('Log what they said');
  await open.click();
  const field = page.locator('#fdFeedbackText');
  await expect(field).toBeFocused();
  const box = await field.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
  expect(await field.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);

  await field.fill('Name the acute risk first, then the plan.');
  await page.locator('[data-fd-feedback-save]').click();
  await expect(page.locator('.fd-feedback__status')).toHaveText('Saved on this device.');
  await expect(open).toBeFocused();
  await expect(page.locator('.fd-feedback__note')).toHaveText(['Name the acute risk first, then the plan.']);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('cw_feedback_v1')));
  expect(stored.items).toHaveLength(1);
  expect(stored.items[0]).toMatchObject({ path: 'resident-four-week', week: 1 });

  // A possible patient detail is held, not written, until the learner confirms.
  await open.click();
  await page.locator('#fdFeedbackText').fill('Pt in room 12 needed a clearer plan');
  await page.locator('[data-fd-feedback-save]').click();
  await expect(page.locator('.fd-feedback__hold')).toContainText('This may contain patient details.');
  await expect(page.locator('[data-fd-feedback-edit]')).toBeFocused();
  await expect(page.locator('#fdFeedbackText')).toHaveValue('Pt in room 12 needed a clearer plan');
  expect((await page.evaluate(() => JSON.parse(localStorage.getItem('cw_feedback_v1')))).items).toHaveLength(1);
  await page.locator('[data-fd-feedback-edit]').click();
  await page.locator('#fdFeedbackText').fill('Needed a clearer plan');
  await page.locator('[data-fd-feedback-save]').click();
  await expect(page.locator('.fd-feedback__note')).toHaveCount(2);

  // Another week shows none of week 1's notes; the notes survive a reload.
  await page.locator('[data-fd-view-week="2"]').click();
  await expect(page.locator('.fd-feedback__note')).toHaveCount(0);
  await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
  await page.reload();
  await page.locator('[data-fd-tab="path"]:is(.fd-tab,.fd-dock__item):visible').click();
  await page.locator('[data-fd-view-week="1"]').click();
  await expect(page.locator('.fd-feedback__note')).toHaveCount(2);

  // Visit-only: Back then Forward never restores an open note or its unsaved text (Codex P2, #843).
  await open.click();
  await page.locator('#fdFeedbackText').fill('typed but never saved');
  await page.goBack();
  await page.goForward();
  await expect(page.locator('.fd-feedback')).toBeVisible();
  await expect(page.locator('#fdFeedbackText')).toHaveCount(0);
  await expect(page.locator('[data-fd-view-week="1"]')).toHaveAttribute('aria-selected', 'true');

  await page.locator('.fd-feedback__delete').first().click();
  await expect(page.locator('.fd-feedback__note')).toHaveCount(1);
  await expect(page.locator('.fd-feedback__status')).toHaveText('Note deleted.');
  expect(await page.locator('.fd-path').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expectHealthy(page);
});

test('Concepts Today released count, phone keyboard recall and trusted Path context',async({page},info)=>{
  await page.setViewportSize(PHONE);
  await page.emulateMedia({reducedMotion:'reduce'});
  const feed=await (await page.request.get('/tools/concepts.json')).json();
  const card=feed.cards[0];
  await seedClassic(page,info,{storage:{cw_srs_v1:{v:1,cards:{[card.id]:{due:1,reps:1,ivl:1,ease:2.5,last:1},'CONCEPT#withdrawn:1@1':{due:1}},stats:{seen:0,correct:0}}}});
  await page.goto('/');
  await expect(page.locator('[data-fd-concept-status]')).toHaveCount(0);
  await expect(page.locator('.fd-due__label')).toHaveText('1 review due');
  await page.locator('.fd-due:visible').first().click();
  await expect(page).toHaveURL(/tool=review\.html.*lane=all/);
  const tool=page.locator('#content iframe.toolframe').contentFrame();
  await expect(tool.locator('.allrow .chip')).toHaveAttribute('aria-pressed','true');
  await tool.getByRole('button',{name:/^Review all/}).click();
  await expect(tool.locator('body')).not.toContainText(card.reveal);
  await tool.getByRole('button',{name:'Reveal one way to do it'}).focus();
  await page.keyboard.press('Enter');
  await expect(tool.locator('body')).toContainText(card.reveal);
  await expect(tool.locator('.grades button').first()).toBeFocused();
  await page.screenshot({path:join(tmpdir(),'task5-concepts-'+info.project.name+'.png'),fullPage:true});
  await tool.getByRole('button',{name:/^Good/}).focus();
  await page.keyboard.press('Enter');
  await expect(tool.locator('.cw-receipt')).toBeVisible();
  await expect(tool.locator('#cwReviewDashBtn')).toBeFocused();
  await expect(tool.locator('body')).toContainText('Next due:');
  await tool.locator('a[href*="page='+card.page+'"]').first().click();
  await expect(page.locator('.fd-reader .fd-article')).toHaveAttribute('data-ref', card.page);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('Review companion stays hidden until reveal and opens the exact article card',async({page},info)=>{
  const companion=await (await page.request.get('/tools/review_companions.json')).json();
  const pair=companion.pairs[0];
  // Live governance state, not a defect (docs/agent-guide/gates.md, "A test may not depend on live
  // governance state"). A pair is published only while its clinical page is attested: the one pair
  // today hangs on t_psychosis.md, so ANY content edit to that page withholds its Concepts card,
  // the build ships zero pairs, and this test died on pair.clinicalCardId -- which also meant the
  // edit could never merge and so could never be re-attested. Skip with the reason; the pairing
  // logic itself is pinned without a build by site_build/test_review_companions.py.
  test.skip(!pair,'no review-companion pair is published: its clinical page is awaiting faculty re-attestation');
  const concepts=await (await page.request.get('/tools/concepts.json')).json();
  const clinical=concepts.cards.find(card=>card.id===pair.clinicalCardId);
  const quizzes=await (await page.request.get('/tools/quizzes.json')).json();
  const article=quizzes.decks.find(deck=>pair.articleCardId.startsWith(deck.id+'#'));
  const question=article.questions[Number(pair.articleCardId.split('#')[1])];
  expect(clinical).toBeTruthy();
  await seedApp(page,info,{storage:{cw_srs_v1:{v:1,cards:{[clinical.id]:{due:1,reps:1,ivl:1,ease:2.5,last:1}},stats:{seen:0,correct:0}}}});
  await page.goto('/?tool=review.html&lane=clerkship&focus='+encodeURIComponent(clinical.id));
  const tool=page.locator('#content iframe.toolframe').contentFrame();
  await expect(tool.locator('.qtext')).toHaveText(clinical.q);
  await expect(tool.locator('.bridge')).toHaveCount(0);
  await expect(tool.locator('body')).not.toContainText(pair.result);
  await tool.getByRole('button',{name:'Reveal one way to do it'}).click();
  await expect(tool.locator('.bridge')).toContainText(pair.result);
  await expect(tool.locator('.bridge')).toContainText(pair.limitation);
  await tool.getByRole('link',{name:/Study companion article card/}).click();
  await expect(tool.locator('.qtext')).toHaveText(question.q);
});

test('a fresh companion card waits when the shared daily new-card limit is reached',async({page},info)=>{
  const companion=await (await page.request.get('/tools/review_companions.json')).json();
  const pair=companion.pairs[0];
  // Live governance state, not a defect (docs/agent-guide/gates.md, "A test may not depend on live
  // governance state"). A pair is published only while its clinical page is attested: the one pair
  // today hangs on t_psychosis.md, so ANY content edit to that page withholds its Concepts card,
  // the build ships zero pairs, and this test died on pair.clinicalCardId -- which also meant the
  // edit could never merge and so could never be re-attested. Skip with the reason; the pairing
  // logic itself is pinned without a build by site_build/test_review_companions.py.
  test.skip(!pair,'no review-companion pair is published: its clinical page is awaiting faculty re-attestation');
  await seedApp(page,info);
  await page.addInitScript(()=>{
    const now=new Date();
    const day=now.getFullYear()+'-'+(now.getMonth()+1)+'-'+now.getDate();
    localStorage.setItem('cw_srs_v1',JSON.stringify({v:1,cards:{},day:{lastDay:day,newToday:30},
      settings:{newPerDay:5,userSet:true},stats:{seen:0,correct:0}}));
  });
  await page.goto('/tools/review.html?lane=landmark&focus='+encodeURIComponent(pair.articleCardId));
  await expect(page.locator('.qtext')).toHaveCount(0);
  await expect(page.getByRole('status').filter({hasText:'new-card limit is reached for today'})).toBeVisible();
  await expect(page.getByRole('button',{name:/Landmark Evidence/})).toHaveAttribute('aria-pressed','true');
});

test('malformed successful Review feeds show unavailable instead of false zero counts',async({page},info)=>{
  await seedApp(page,info);
  await page.route('**/tools/quizzes.json*',route=>route.fulfill({status:200,contentType:'application/json',body:'{}'}));
  await page.route('**/tools/review_companions.json',route=>route.fulfill({status:200,contentType:'application/json',body:'{}'}));
  await page.goto('/tools/review.html');
  await expect(page.locator('body')).toContainText('Landmark Evidence unavailable');
  await expect(page.locator('body')).toContainText('Study companion unavailable');
  await expect(page.getByRole('button',{name:/Landmark Evidence/})).toContainText('Counts unavailable');
});

test('timed Review block does not start from a malformed landmark feed',async({page},info)=>{
  const concepts=await (await page.request.get('/tools/concepts.json')).json();
  const block={...OTF.block,steps:[{...OTF.block.steps[0],done:false},OTF.block.steps[1]]};
  const srs={...OTF.srs,cards:{
    [concepts.cards[0].id]:{ease:2.5,ivl:1,reps:1,lapses:0,due:OTF_NOW-OTF_HOUR,last:OTF_NOW-25*OTF_HOUR},
    'AR-50#0':OTF.srs.cards['AR-50#0'],
  }};
  await seedApp(page,info,{storage:{cw_block_v1:block,cw_srs_v1:srs}});
  await page.route('**/tools/quizzes.json*',route=>route.fulfill({status:200,contentType:'application/json',body:'{}'}));
  await page.goto('/tools/review.html?block=1&limit=2');
  await expect(page.locator('body')).toContainText('Timed review cannot start');
  await expect(page.locator('.qtext')).toHaveCount(0);
  await expect(page.locator('.cw-receipt')).toHaveCount(0);
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('cw_block_v1')));
  expect(saved.steps[0].done).not.toBe(true);
});

test('timed Review block does not record completion when a practice-card feed fails',async({page},info)=>{
  const topics=await (await page.request.get('/topic_meta.json')).json();
  const topic=Object.keys(topics).find(key=>topics[key]?.quiz?.q);
  expect(topic).toBeTruthy();
  const block={...OTF.block,steps:[{...OTF.block.steps[0],done:false},OTF.block.steps[1]]};
  const srs={...OTF.srs,cards:{
    ['TOPIC#'+topic]:{ease:2.5,ivl:1,reps:1,lapses:0,due:OTF_NOW-OTF_HOUR,last:OTF_NOW-25*OTF_HOUR},
    'AR-50#0':OTF.srs.cards['AR-50#0'],
  }};
  await seedApp(page,info,{storage:{cw_block_v1:block,cw_srs_v1:srs}});
  await page.route('**/topic_meta.json',route=>route.fulfill({status:503,body:'temporarily unavailable'}));
  await page.goto('/tools/review.html?block=1&limit=2');
  await expect(page.locator('body')).toContainText('Timed review cannot start');
  await expect(page.locator('.qtext')).toHaveCount(0);
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('cw_block_v1')));
  expect(saved.steps[0].done).not.toBe(true);
});

test('timed Review block rejects a practice feed whose rows make no cards',async({page},info)=>{
  const communication=await (await page.request.get('/communication_cases.json')).json();
  const block={...OTF.block,steps:[{...OTF.block.steps[0],done:false},OTF.block.steps[1]]};
  const srs={...OTF.srs,cards:{
    ['COMM#'+communication.cases[0].id]:{ease:2.5,ivl:1,reps:1,lapses:0,due:OTF_NOW-OTF_HOUR,last:OTF_NOW-25*OTF_HOUR},
    'AR-50#0':OTF.srs.cards['AR-50#0'],
  }};
  await seedApp(page,info,{storage:{cw_block_v1:block,cw_srs_v1:srs}});
  await page.route('**/communication_cases.json',route=>route.fulfill({status:200,contentType:'application/json',body:'{"cases":[{}]}'}));
  await page.goto('/tools/review.html?block=1&limit=2');
  await expect(page.locator('body')).toContainText('Timed review cannot start');
  await expect(page.locator('.qtext')).toHaveCount(0);
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('cw_block_v1')));
  expect(saved.steps[0].done).not.toBe(true);
});

test('timed Review block rejects a nonempty feed missing a scheduled due card',async({page},info)=>{
  const topics=await (await page.request.get('/topic_meta.json')).json();
  const topic=Object.keys(topics).find(key=>topics[key]?.quiz?.q);
  expect(topic).toBeTruthy();
  const block={...OTF.block,steps:[{...OTF.block.steps[0],done:false},OTF.block.steps[1]]};
  const srs={...OTF.srs,cards:{
    ['TOPIC#'+topic]:{ease:2.5,ivl:1,reps:1,lapses:0,due:OTF_NOW-OTF_HOUR,last:OTF_NOW-25*OTF_HOUR},
    'AR-50#0':OTF.srs.cards['AR-50#0'],
  }};
  await seedApp(page,info,{storage:{cw_block_v1:block,cw_srs_v1:srs}});
  delete topics[topic];
  await page.route('**/topic_meta.json',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(topics)}));
  await page.goto('/tools/review.html?block=1&limit=2');
  await expect(page.locator('body')).toContainText('Timed review cannot start');
  await expect(page.locator('.qtext')).toHaveCount(0);
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('cw_block_v1')));
  expect(saved.steps[0].done).not.toBe(true);
  await page.goto('/tools/review.html');
  await expect(page.locator('body')).toContainText('Practice card sources unavailable');
  await expect(page.getByRole('button',{name:/Clerkship Review/})).toContainText('Counts incomplete');
});

test('ordinary Clerkship Review labels practice counts incomplete when its feed fails',async({page},info)=>{
  const topics=await (await page.request.get('/topic_meta.json')).json();
  const topic=Object.keys(topics).find(key=>topics[key]?.quiz?.q);
  expect(topic).toBeTruthy();
  const srs={...OTF.srs,cards:{['TOPIC#'+topic]:{ease:2.5,ivl:1,reps:1,lapses:0,due:OTF_NOW-OTF_HOUR,last:OTF_NOW-25*OTF_HOUR}}};
  await seedApp(page,info,{storage:{cw_srs_v1:srs}});
  await page.route('**/topic_meta.json',route=>route.fulfill({status:503,body:'temporarily unavailable'}));
  await page.goto('/tools/review.html');
  await expect(page.locator('body')).toContainText('Practice card sources unavailable');
  await expect(page.getByRole('button',{name:/Clerkship Review/})).toContainText('Counts incomplete');
  await expect(page.getByRole('button',{name:/All due/})).toContainText('at least');
});

test('Concepts altered feed visibly leaves Today count incomplete',async({page},info)=>{
  await seedApp(page,info);
  await page.route('**/tools/concepts.json',route=>route.fulfill({contentType:'application/json',body:'{}'}));
  await page.goto('/');
  await expect(page.locator('[data-fd-concept-status]')).toContainText('unavailable. Review counts are incomplete.');
});


test('Concepts timed block keeps one-card limit and records recall receipt',async({page},info)=>{
  const feed=await (await page.request.get('/tools/concepts.json')).json();
  const card=feed.cards[0];
  await seedApp(page,info,{storage:{cw_srs_v1:{v:1,cards:{[card.id]:{due:1,reps:1,ivl:1,ease:2.5,last:1}},stats:{seen:0,correct:0}}}});
  await page.goto('/?tool=review.html&block=1&limit=1');
  const tool=page.locator('#content iframe.toolframe').contentFrame();
  await expect(tool.locator('.scount')).toHaveText('1 / 1');
  await tool.getByRole('button',{name:'Reveal one way to do it'}).click();
  await expect(tool.locator('[aria-live="polite"]')).toHaveCount(1);
  await expect(tool.locator('[aria-live="polite"]')).toContainText(card.reveal);
  await tool.getByRole('button',{name:/^Good/}).click();
  await expect(tool.locator('body')).toContainText('Self-rated recall Good/Easy');
  await expect(tool.locator('body')).toContainText('Next due:');
  await expect(tool.getByRole('button',{name:/^Good/})).toHaveCount(0);
});


// UI regressions must not depend on which clinical sources faculty have released.
// These neutral fixture faces exercise the real byte-digest verifier and renderer;
// source/ledger eligibility remains covered by the separate concept Python suites.
const conceptUiSiblings = [
  {id:'CONCEPT#ui-sibling:1@1',editorialId:'ui-sibling:1',noteId:'ui-sibling',ordinal:1,revision:1,target:'amber token',q:'Study the […] and cobalt token.'},
  {id:'CONCEPT#ui-sibling:2@1',editorialId:'ui-sibling:2',noteId:'ui-sibling',ordinal:2,revision:1,target:'cobalt token',q:'Study the amber token and […].'},
].map(card=>({...card,reveal:'Study the amber token and cobalt token.',topic:'Study tokens',page:READING_REF,source:'03_Core_Topics/Mood/mood_disorders_inpatient_teaching.md'}));

async function controlledConceptFeed(page,cards){
  const body=JSON.stringify({schemaVersion:1,cards,withheld:[]})+'\n';
  const digest=createHash('sha256').update(body).digest('hex');
  await page.route('**/tools/concepts.json',route=>route.fulfill({contentType:'application/json',body}));
  await page.route(/\/tools\/review\.html(?:\?|$)/,async route=>{
    const response=await routeFetchWithRetry(route);
    const html=await response.text();
    const tag=/<meta name="cw-concept-digest" content="[a-f0-9]{64}">/g;
    expect(html.match(tag)).toHaveLength(1);
    await route.fulfill({response,body:html.replace(tag,'<meta name="cw-concept-digest" content="'+digest+'">')});
  });
  // The fixture's source ref remains a working shipped reading on both sites.
  expect((await requestGetWithRetry(page.request,'/content/'+READING_REF)).ok()).toBe(true);
  return digest;
}

test('Concepts sibling clozes keep answers private and completion is announced and focused',async({page},info)=>{
  const siblings=conceptUiSiblings;
  const digest=await controlledConceptFeed(page,siblings);
  await seedApp(page,info);
  await page.addInitScript((cards)=>{
    const now=new Date();
    const day=now.getFullYear()+'-'+(now.getMonth()+1)+'-'+now.getDate();
    localStorage.setItem('cw_srs_v1',JSON.stringify({v:1,cards:Object.fromEntries(cards.map(c=>[c.id,{due:1,reps:1,ivl:1,ease:2.5,last:1}])),day:{lastDay:day,newToday:30},stats:{seen:0,correct:0},settings:{newPerDay:12}}));
  },siblings);
  await page.goto('/tools/review.html');
  await expect(page.locator('meta[name="cw-concept-digest"]')).toHaveAttribute('content',digest);
  await page.getByRole('button',{name:/^Review all/}).click();
  await expect(page.locator('.scount')).toHaveText('1 / 2');
  await page.getByRole('button',{name:'Reveal one way to do it'}).click();
  await page.getByRole('button',{name:/^Good/}).click();
  await expect(page.locator('.scount')).toHaveText('2 / 2');
  const prompt=await page.locator('.qtext').innerText();
  const current=siblings.find(c=>c.q===prompt);
  expect(current).toBeTruthy();
  await expect(page.locator('body')).not.toContainText(current.target);
  await expect(page.locator('body')).not.toContainText('Next due:');
  await expect(page.locator('.qtext')).toBeFocused();
  await page.getByRole('button',{name:'Reveal one way to do it'}).click();
  await page.getByRole('button',{name:/^Good/}).click();
  await expect(page.locator('.cw-receipt')).toBeVisible();
  await expect(page.locator('#cwReviewDashBtn')).toBeFocused();
  await expect(page.locator('[aria-live="polite"]')).toHaveCount(1);
  await expect(page.locator('[aria-live="polite"]')).toContainText('Review complete. 2 cards graded.');
  await expect(page.locator('body')).toContainText('Next due:');
});


test('Concepts stalled response times out while other Daily Review cards become available',async({page},info)=>{
  await seedApp(page,info);
  await page.route('**/tools/concepts.json',()=>new Promise(()=>{}));
  await page.goto('/tools/review.html');
  await expect(page.locator('body')).toContainText('Concepts unavailable — review is incomplete.',{timeout:15000});
  await expect(page.getByRole('button',{name:/^Review all/})).toBeVisible();
  await page.getByRole('button',{name:/^Review all/}).click();
  await expect(page.locator('.qtext')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Loading the question bank');
});


test('Concepts topic cannot disclose the fixture target before reveal',async({page},info)=>{
  const card={...conceptUiSiblings[0],topic:'Study the amber token'};
  const digest=await controlledConceptFeed(page,[card]);
  await seedApp(page,info,{storage:{cw_srs_v1:{v:1,cards:{[card.id]:{due:1,reps:1,ivl:1,ease:2.5,last:1}},stats:{seen:0,correct:0}}}});
  await page.goto('/tools/review.html?block=1&limit=1');
  await expect(page.locator('meta[name="cw-concept-digest"]')).toHaveAttribute('content',digest);
  await expect(page.locator('.qtext')).toHaveText(card.q);
  await expect(page.locator('.deckchip').last()).toHaveText('Concepts');
  await expect(page.locator('body')).not.toContainText(card.target);
  await page.getByRole('button',{name:'Reveal one way to do it'}).click();
  await expect(page.locator('body')).toContainText(card.reveal);
});

test('Concepts real generated feed keeps evidence out of DOM until reveal',async({page},info)=>{
  const feed=await (await requestGetWithRetry(page.request,'/tools/concepts.json')).json();
  expect(feed.cards.length).toBeGreaterThan(0);
  for(const c of feed.cards){expect(c.q).not.toContain('[^');expect(c.reveal).not.toContain('[^');}
  // Exercise the current release without requiring any fixed live governance count.
  // The root DOM/package suites independently exercise all 154 catalog cards.
  const card=feed.cards.find(c=>c.evidence?.length)||feed.cards[0];
  await seedApp(page,info,{storage:{cw_srs_v1:{v:1,cards:{[card.id]:{due:1,reps:1,ivl:1,ease:2.5,last:1}},stats:{seen:0,correct:0}}}});
  await page.goto('/tools/review.html?block=1&limit=1');
  await expect(page.locator('.qtext')).toHaveText(card.q);
  await expect(page.locator('.deckchip').last()).toHaveText('Concepts');
  for(const evidence of card.evidence||[]){
    expect(await page.locator('#root').innerHTML()).not.toContain(evidence.url);
    expect(await page.locator('#root').innerHTML()).not.toContain(evidence.id);
  }
  await page.getByRole('button',{name:'Reveal one way to do it'}).click();
  await expect(page.locator('.rvl')).toContainText(card.reveal);
  for(const [index,evidence] of (card.evidence||[]).entries())await expect(page.getByRole('link',{name:'Evidence '+(index+1),exact:true})).toHaveAttribute('href',evidence.url);
});

test('Concepts Retry restores a transient fetch failure without reloading',async({page},info)=>{
  await seedApp(page,info);let failed=true;
  await page.route('**/tools/concepts.json',route=>failed?route.fulfill({status:503,body:'temporarily unavailable'}):route.continue());
  await page.goto('/tools/review.html');
  await expect(page.locator('body')).toContainText('Concept counts unavailable');
  await page.evaluate(()=>window.conceptRetryDocumentMarker='same document');
  failed=false;
  await page.getByRole('button',{name:'Retry Concepts'}).click();
  await expect(page.locator('body')).toContainText(/\d+ available · \d+ due · \d+ new/);
  await expect(page.getByRole('button',{name:'Retry Concepts'})).toHaveCount(0);
  expect(await page.evaluate(()=>window.conceptRetryDocumentMarker)).toBe('same document');
  await expect(page.getByRole('link',{name:'Practice Questions',exact:true})).toHaveAttribute('href','question-bank-practice.html');
  await expect(page.locator('body')).toContainText('Progress saved in this browser; Anki reviews are separate.');
});

test('Concepts Retry keeps mismatched bytes unavailable',async({page},info)=>{
  await seedApp(page,info);
  await page.route('**/tools/concepts.json',async route=>{
    const response=await routeFetchWithRetry(route);
    await route.fulfill({response,body:(await response.text())+' '});
  });
  await page.goto('/tools/review.html');
  await expect(page.locator('body')).toContainText('Concept counts unavailable');
  await page.getByRole('button',{name:'Retry Concepts'}).click();
  await expect(page.getByRole('button',{name:'Retry Concepts'})).toBeVisible({timeout:15000});
  await expect(page.locator('body')).toContainText('Concept counts unavailable');
  await expect(page.locator('body')).not.toContainText(/\d+ available · \d+ due · \d+ new/);
});

test('Concepts shell stalled response becomes actionable unavailable',async({page},info)=>{
  await seedApp(page,info);
  await page.route('**/tools/concepts.json',()=>new Promise(()=>{}));
  await page.goto('/');
  await expect(page.locator('[data-fd-concept-status]')).toContainText('unavailable. Review counts are incomplete. Open Daily Review to retry.',{timeout:15000});
});

// Cache availability and practice evidence are independent of clinical readiness.
for (const practiced of [false, true]) {
  test(`Progress separates unpracticed areas from measured weakness (${practiced ? 'missed answers' : 'first use'})`, async ({ page }, info) => {
    const answers = practiced ? { 'ux-mood-miss': { correct: false, cat: 'mood', pages: ['t_mood.md'] } } : {};
    await seedApp(page, info, {storage:{cw_qb_v1:answers}});
    await page.goto('/?page=__progress__');
    await expect(page.getByRole('heading', {name:'Try an unpracticed area', exact:true})).toBeVisible();
    const start = page.locator('.hm-sec').filter({has:page.getByRole('heading', {name:'Try an unpracticed area', exact:true})});
    await expect(start).toContainText('No practice answers yet');
    await expect(start.locator('[data-practice]')).toHaveCount(1);
    const weak = page.getByRole('heading', {name:'Practice your weakest areas', exact:true});
    if (practiced) {
      await expect(weak).toBeVisible();
      await expect(page.locator('.hm-sec').filter({has:weak}).locator('[data-practice="mood"]')).toBeVisible();
      await expect(start.locator('[data-practice="mood"]')).toHaveCount(0);
    } else await expect(weak).toHaveCount(0);
    await page.setViewportSize({width:320,height:844});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await expectHealthy(page);
  });
}

test('Care Playbook returns to Care with its existing transient reset; offline labels reflow with large text', async ({ page }, info) => {
  await seedClassic(page, info);
  await page.goto('/');
  const availability = page.locator('[data-fd-offline-entry]');
  await expect(availability).toHaveAttribute('aria-label','Offline availability');
  await expect(availability).not.toContainText('Shift-ready');
  for (const width of [1280,320,640]) {
    await page.setViewportSize({width,height:900});
    await page.evaluate(value=>document.documentElement.style.fontSize=value,width===640?'200%':'');
    expect(await availability.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    await page.keyboard.press('Tab');
    const control=availability.locator('[data-fd-offline-open]');
    await control.focus();
    await page.keyboard.press('Enter');
    await expect(availability.locator('[data-fd-offline-card]')).toBeVisible();
    await availability.locator('[data-fd-offline-close]').click();
    await expect(control).toBeFocused();
  }
  await page.evaluate(()=>document.documentElement.style.fontSize='');
  await page.setViewportSize({width:1280,height:900});
  await page.locator('[data-fd-tab="care"]:visible').click();
  await expect(page.getByRole('heading',{name:'Share resource websites',exact:true})).toHaveCount(0);
  await expect(page.getByRole('link',{name:'Build a specific resource handout',exact:true})).toHaveCount(0);
  for (const width of [1280,320,640]) {
    await page.setViewportSize({width,height:900});
    await page.evaluate(value=>document.documentElement.style.fontSize=value,width===640?'200%':'');
    await page.locator('[data-fd-care-intent="family-conversation"]').click();
    const open=page.getByRole('button',{name:'Open Family Meeting Playbook',exact:true});
    await page.keyboard.press('Tab'); await open.focus();
    const paint=await open.evaluate(el=>({outline:getComputedStyle(el).outlineStyle, fits:document.documentElement.scrollWidth<=innerWidth,height:el.getBoundingClientRect().height}));
    expect(paint.outline).not.toBe('none'); expect(paint.fits).toBe(true); expect(paint.height).toBeGreaterThanOrEqual(44);
    await page.keyboard.press('Enter');
    await expect(page.locator('.fd-article')).toHaveAttribute('data-ref','family_playbook.md');
    await expect(page.locator('.fd-article__h1')).toContainText('Family Meeting Playbook');
    await page.locator('.fd-reader__back[data-fd-back]').click();
    await expect(page.getByRole('heading',{name:'Patient care resources',exact:true,level:1})).toBeVisible();
    await expect(open).toHaveCount(0);
    await expect(page.locator('[data-fd-care-intent="family-conversation"]')).toHaveAttribute('aria-pressed','false');
    await expect(page.locator('.fd-care-pack')).toHaveCount(0);
    await expect(page.locator('#careNavigatorStatus')).toHaveText('');
  }
  await expectHealthy(page);
});


for (const blockedStorage of [false,true]) {
  test(`formative placement is honest about length and interrupted answers (${blockedStorage?'placement storage unavailable':'device storage'})`, async ({ page }, info) => {
    await seedApp(page,info);
    await page.goto('/?page=__progress__');
    await expect(page.locator('[data-pt="pretest"]')).toBeVisible();
    if(blockedStorage) await page.evaluate(()=>{
      const read=Storage.prototype.getItem,write=Storage.prototype.setItem;
      Storage.prototype.getItem=function(key){if(this===localStorage)throw new DOMException('Blocked','SecurityError');return read.call(this,key);};
      Storage.prototype.setItem=function(key,value){if(this===localStorage)throw new DOMException('Blocked','QuotaExceededError');return write.call(this,key,value);};
    });
    const launch=page.locator('[data-pt="pretest"]');
    await expect(launch).toContainText('formative placement');
    await expect(launch).not.toContainText('2-minute');
    await launch.click();
    const root=page.locator('#ptRoot');
    await expect(root.getByRole('heading',{name:'12-question formative placement',exact:true})).toBeVisible();
    await expect(root.locator('.pt-q')).toHaveCount(12);
    await expect(root).toContainText('Optional, untimed practice');
    await expect(root).toContainText('Unsubmitted answers are not saved');
    const status=root.getByRole('status');
    await expect(status).toHaveText('0 of 12 answered');
    await expect(status).toHaveAttribute('aria-live','polite');
    for(const width of [1280,320,640]){
      await page.setViewportSize({width,height:900});
      await page.evaluate(value=>document.documentElement.style.fontSize=value,width===640?'200%':'');
      const answer=root.locator('.pt-opt[data-qi="0"]').first();
      await page.keyboard.press('Tab');await answer.focus();
      expect(await answer.evaluate(el=>getComputedStyle(el).outlineStyle)).not.toBe('none');
      await page.keyboard.press('Enter');await page.keyboard.press('Enter');
      await expect(answer).toHaveClass(/sel/);
      await expect(status).toHaveText('1 of 12 answered');
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    }
    await page.evaluate(()=>document.documentElement.style.fontSize='');
    await page.locator('[data-progress-action="progress"]').click();
    await page.locator('[data-pt="pretest"]').click();
    await expect(page.locator('#ptCount')).toHaveText('0 of 12 answered');
    await expect(root.locator('.pt-opt.sel')).toHaveCount(0);
    if(blockedStorage){
      await root.locator('.pt-opt[data-qi="0"]').first().click();
      await page.locator('[data-pt="submit"]').click();
      await expect(page.getByRole('heading',{name:'Your formative placement',exact:true})).toBeVisible();
    }
    await page.reload();
    await expect(page.locator('[data-pt="pretest"]')).toBeVisible();
    await expectHealthy(page);
  });
}

test('formative placement keeps scoring and genuine practice precedence on retake',async({page},info)=>{
  const response=await requestGetWithRetry(page.request,'/pretest_pool.json');
  const pool=(await response.json()).items;
  expect(pool).toHaveLength(12);
  const first=pool[0];
  const practice={correct:false,cat:first.cat,pages:first.pages,confidence:4,source:'practice'};
  await seedApp(page,info,{storage:{cw_qb_v1:{[first.id]:practice}}});
  await page.goto('/?page=__progress__');await page.locator('[data-pt="pretest"]').click();
  for(let i=0;i<pool.length;i++){
    const correct=pool[i].options.find(o=>o.c).key;
    await page.locator(`.pt-opt[data-qi="${i}"][data-key="${correct}"]`).click();
  }
  await expect(page.locator('#ptCount')).toHaveText('12 of 12 answered');
  await page.locator('[data-pt="submit"]').click();
  await expect(page.getByRole('heading',{name:'Your formative placement',exact:true})).toBeVisible();
  const stored=await page.evaluate(()=>({attempt:JSON.parse(localStorage.getItem('cw_pretest_v1')),bank:JSON.parse(localStorage.getItem('cw_qb_v1')),plan:JSON.parse(localStorage.getItem('cw_plan_v1'))}));
  expect(stored.attempt.answers).toHaveLength(12);expect(stored.attempt.answers.every(x=>x.correct)).toBe(true);
  expect(stored.bank[first.id]).toEqual(practice);expect(stored.plan.weeks).toHaveLength(audience(info).weekCount);
  await page.locator('[data-pt="pretest"]').click();await expect(page.locator('#ptCount')).toHaveText('0 of 12 answered');
  await expectHealthy(page);
});


// "Your plan" (2027-01-01): the door on This week, the plan it builds, and Back.
test('Build my plan goes from This week to a plan that updates with practice, and Back returns',async({page},info)=>{
  const pool=(await (await requestGetWithRetry(page.request,'/pretest_pool.json')).json()).items;
  await seedClassic(page,info);await page.goto('/');
  await expect(page.locator('.fd-today')).toBeVisible();
  const card=page.locator('.fd-plancard');
  await expect(card).toHaveCount(1);await expect(card).toContainText('Build my plan');
  await otfExpectOnePrimary(page);
  await card.click();
  await expect(page).toHaveURL(/\?page=__progress__$/);
  await expect(page.locator('#ptRoot')).toBeVisible();
  for(let i=0;i<pool.length;i++){
    const option=pool[i].options.find(o=>i===0?!o.c:o.c).key;
    await page.locator(`.pt-opt[data-qi="${i}"][data-key="${option}"]`).click();
  }
  await page.locator('[data-pt="submit"]').click();
  const results=page.locator('#ptRoot');
  await expect(results.getByRole('heading',{name:'Your next step',exact:true})).toBeVisible();
  await expect(results.locator('.fd-plannext .hm-btn')).toHaveCount(1);
  await expect(results.locator('.fd-planarea.is-start li').first()).toBeVisible();
  await expect(results.locator('.fd-planweek')).toHaveCount(audience(info).weekCount);
  await expect(results.locator('.fd-planweek[open]')).toHaveCount(1);
  expect(await results.innerText()).not.toMatch(/\d%/);
  for(const width of [1280,320]){
    await page.setViewportSize({width,height:900});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  await page.goBack();
  await expect(card).toContainText('Your focus this week');
  await otfExpectOnePrimary(page);
  await card.click();
  await expect(page.locator('#planRoot')).toBeVisible();
  await expect(page.locator('#planRoot .fd-planarea.is-start')).toHaveCount(1);
  const stored=await page.evaluate(()=>localStorage.getItem('cw_plan_v1'));
  // Back then Forward is ordinary Progress, and the card opens the plan again.
  await page.goBack();await expect(card).toBeVisible();
  await page.goForward();await expect(page.locator('#pgRoot')).toBeVisible();
  await page.goBack();await card.click();await expect(page.locator('#planRoot')).toBeVisible();
  // Answer the missed question correctly in the real practice tool: nothing stays flagged, no retake.
  await page.locator('.fd-plannext [data-practice]').click();
  await expect(page).toHaveURL(/tool=question-bank-practice\.html/);
  const tool=page.frameLocator('iframe[src*="question-bank-practice"]');
  await tool.locator('#redoMissesBtn').click();
  await tool.locator('.conf-btn.likely').click();
  await tool.locator(`.opt[data-key="${pool[0].options.find(o=>o.c).key}"]`).click();
  await expect.poll(()=>page.evaluate(id=>JSON.parse(localStorage.getItem('cw_qb_v1'))[id].correct,pool[0].id)).toBe(true);
  await page.locator('[data-fd-tab="today"]:visible').click();await card.click();
  await expect(page.locator('#planRoot')).toBeVisible();
  await expect(page.locator('#planRoot .fd-planarea.is-start')).toHaveCount(0);
  expect(await page.evaluate(()=>localStorage.getItem('cw_plan_v1'))).toBe(stored);
  // The ordinary Progress link still opens Progress itself.
  await page.goBack();await page.locator('.fd-progresscard[data-fd-progress]:visible').click();
  await expect(page.locator('#pgRoot')).toBeVisible();
  await expectHealthy(page);
});

test('formative placement delayed loading cannot erase a newer reopened attempt',async({page},info)=>{
  await seedApp(page,info);
  const reply=await requestGetWithRetry(page.request,'/pretest_pool.json');const pool=await reply.json();
  let firstRoute=null,requests=0;
  await page.route('**/pretest_pool.json',async route=>{
    requests++;
    if(requests===1){firstRoute=route;return;}
    await route.fulfill({json:pool});
  });
  await page.goto('/?page=__progress__');await page.locator('[data-pt="pretest"]').click();
  await expect.poll(()=>requests).toBe(1);
  await page.locator('[data-progress-action="progress"]').click();
  await page.locator('[data-pt="pretest"]').click();
  await expect(page.locator('#ptCount')).toHaveText('0 of 12 answered');
  const answer=page.locator('.pt-opt[data-qi="0"]').first();
  await page.locator('[data-progress-action="progress"]').focus();await page.keyboard.press('Tab');
  await expect(answer).toBeFocused();await page.keyboard.press('Enter');
  await expect(page.locator('#ptCount')).toHaveText('1 of 12 answered');
  const finished=page.waitForEvent('requestfinished',{predicate:request=>request.url().endsWith('/pretest_pool.json')});
  await firstRoute.fulfill({json:pool});await finished;
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(page.locator('#ptCount')).toHaveText('1 of 12 answered');
  await expect(answer).toHaveClass(/sel/);
  await page.locator('[data-fd-tab="library"]:visible').click();
  await page.goBack();
  await expect(page.locator('[data-pt="pretest"]')).toBeVisible();
  await page.goForward();await expect(page.locator('.fd-library:visible')).toBeVisible();
  await expectHealthy(page);
});

test('Today purpose is optional, session-only, and preserves the regular planner and private stores',async({page},info)=>{
  await seedClassic(page,info,{storage:{cw_feedback_v1:{v:1,items:[]},cw_private_reflection_v1:'synthetic private note'}});
  await page.goto('/');await otfExpectOnePrimary(page);await otfExpectPrimaryIsFirstFocusable(page);
  const chooser=page.locator('.fd-purpose'),toggle=chooser.locator('summary');
  await expect(chooser).toHaveAttribute('open','');
  const initialURL=page.url();
  const primary=await page.locator(OTF_PRIMARY).textContent();
  const stores=await page.evaluate(()=>Object.fromEntries(['cw_frontdoor_v1','cw_block_v1','cw_feedback_v1','cw_private_reflection_v1'].map(key=>[key,localStorage.getItem(key)])));
  await toggle.focus();await page.keyboard.press('Enter');await expect(chooser).not.toHaveAttribute('open');
  await page.keyboard.press('Enter');await expect(chooser).toHaveAttribute('open','');
  const first=chooser.locator('[data-today-purpose="rounds"]');await page.keyboard.press('Tab');await expect(first).toBeFocused();
  for(const id of ['rounds','interview','family','study','interview']){
    const choice=chooser.locator(`[data-today-purpose="${id}"]`);
    await choice.click();await expect(choice).toBeFocused();await expect(choice).toHaveAttribute('aria-pressed','true');
    await expect(chooser.getByRole('status')).toContainText('Suggested because you chose');
    expect(page.url()).toBe(initialURL);expect(await page.locator(OTF_PRIMARY).textContent()).toBe(primary);
    await otfExpectOnePrimary(page);
  }
  expect(await page.evaluate(()=>Object.fromEntries(['cw_frontdoor_v1','cw_block_v1','cw_feedback_v1','cw_private_reflection_v1'].map(key=>[key,localStorage.getItem(key)])))).toEqual(stores);
  await chooser.locator('[data-today-purpose="study"]').click();
  await chooser.locator('[data-today-planner]').click();
  await page.locator('[data-block-minutes="20"]').click();
  await chooser.locator('[data-today-planner]').click();
  await expect(page.locator('[data-block-minutes="20"]')).toBeFocused();
  await expect(page.locator('[data-block-minutes="20"]')).toHaveAttribute('aria-pressed','true');
  expect(await page.evaluate(()=>localStorage.getItem('cw_block_v1'))).toBe(stores.cw_block_v1);
  await chooser.locator('[data-today-purpose=""]').click();await expect(toggle).toBeFocused();await expect(chooser).not.toHaveAttribute('open');
  await toggle.click();await chooser.locator('[data-today-purpose="family"]').click();
  await page.locator('[data-fd-tab="library"]:visible').click();await page.goBack();
  await expect(page.locator('[data-today-purpose="family"]')).toHaveAttribute('aria-pressed','true');
  await page.goForward();await expect(page.locator('.fd-library:visible')).toBeVisible();
  await page.goBack();await page.reload();await expect(chooser).toHaveAttribute('open','');
  await expect(chooser.locator('[data-today-purpose=""]')).toHaveAttribute('aria-pressed','true');
  await expectHealthy(page);
});

// ---- "Presenting tomorrow" (F4, 2026-10-18) -----------------------------------------------------
// Under "Before rounds" the chooser offers the syndromes the site's topic hubs carry a workflow
// block for AND whose attestation is bound; a pick renders one phased card from the syndrome's own
// attested record and routes to the guide, the newest Case of the Week and the drills.
// Session-only, like the purpose itself.
// Review state is a FIXTURE, never the live ledger: the served shell's embedded manifest reads
// every page reviewed except ONE F4 hub (the first that is not t_mood.md), which reads the pending
// triplet the build projects for a drifted row. That hub must not be offered and none of its
// workflow lines may render (2026-11-10: the card claimed "attested records only" while showing
// four drifted hubs).
async function servePresentingFixture(page) {
  const fixture = { drifted: null };
  await page.route('**/*', async route => {
    if (route.request().resourceType() !== 'document' || new URL(route.request().url()).pathname !== '/') return route.continue();
    const response = await routeFetchWithRetry(route);
    let body = await response.text();
    const slice = (prefix) => {
      const at = body.indexOf(prefix);
      expect(at, `the served shell embeds ${prefix}`).toBeGreaterThan(-1);
      const start = at + prefix.length;
      return { start, end: body.indexOf(';\n', start) };
    };
    const p = slice('var FD_PRESENTING=');
    const presenting = JSON.parse(body.slice(p.start, p.end));
    fixture.drifted = presenting.syndromes.map(s => s.ref).find(ref => ref !== 't_mood.md');
    const m = slice('var FD_SITE_MANIFEST=');
    const manifest = JSON.parse(body.slice(m.start, m.end));
    let found = false;
    for (const list of [manifest.md || [], manifest.tools || []]) {
      for (const entry of list) {
        if (!entry[3]) continue;
        const drifted = entry[1] === fixture.drifted;
        found = found || drifted;
        entry[3] = { ...entry[3], status: drifted ? 'pending' : 'reviewed' };
      }
    }
    expect(found, `the manifest carries a governance triplet for ${fixture.drifted}`).toBe(true);
    body = body.slice(0, m.start) + JSON.stringify(manifest) + body.slice(m.end);
    await route.fulfill({ response, body });
  });
  return fixture;
}

test('Before rounds offers the syndrome picker; a pick renders the phased card from the attested record and opens the case', async ({ page }, info) => {
  const resident = isResidentProject(info.project.name);
  await seedClassic(page, info);
  const fixture = await servePresentingFixture(page);
  await page.goto('/');
  await otfExpectOnePrimary(page);
  const chooser = page.locator('.fd-purpose');
  await expect(chooser).toHaveAttribute('open', '');
  await expect(page.locator('.fd-prep')).toHaveCount(0);
  await chooser.locator('[data-today-purpose="rounds"]').click();
  const prep = chooser.locator('.fd-prep');
  await expect(prep).toHaveCount(1);
  await expect(prep.locator('.fd-prep__prompt')).toHaveText('Presenting a specific patient? Pick the syndrome.');
  const payload = await page.evaluate(() => (typeof FD_PRESENTING === 'object' ? FD_PRESENTING : null));
  expect(payload && payload.syndromes.length).toBeGreaterThanOrEqual(3);
  // Every bound hub is offered, in registry order; the drifted one is not.
  expect(fixture.drifted).toBeTruthy();
  const offered = await prep.locator('[data-today-prep]').evaluateAll(els => els.map(el => el.getAttribute('data-today-prep')));
  expect(offered).toEqual(payload.syndromes.map(s => s.ref).filter(ref => ref !== fixture.drifted));
  await expect(prep.locator(`[data-today-prep="${fixture.drifted}"]`)).toHaveCount(0);
  await expect(prep.locator('.fd-prep__card')).toHaveCount(0);
  const builtMeta = await (await requestGetWithRetry(page.request, '/topic_meta.json')).json();
  const driftedLines = Object.values(builtMeta[fixture.drifted].clinicalWorkflow || {}).filter(v => typeof v === 'string' && v.trim());
  expect(driftedLines.length).toBeGreaterThan(0);
  // Pick Mood disorders: phase pills appear (first phase pressed) and the card carries the record's own lines.
  const mood = prep.locator('[data-today-prep="t_mood.md"]');
  await mood.click();
  await expect(mood).toBeFocused();
  await expect(mood).toHaveAttribute('aria-pressed', 'true');
  await expect(prep.locator('[data-today-prep-phase]')).toHaveCount(payload.phases.length);
  await expect(prep.locator(`[data-today-prep-phase="${payload.phases[0].id}"]`)).toHaveAttribute('aria-pressed', 'true');
  const card = prep.locator('.fd-prep__card');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.fd-prep__title')).toHaveText(`Mood disorders · ${payload.phases[0].label}`);
  // The built topic_meta.json is the same object the shell inlines as FD_TOPIC_META.
  const meta = builtMeta['t_mood.md'];
  await expect(card.locator('.fd-prep__line dd').first()).toHaveText(meta.clinicalWorkflow.ask);
  expect(await card.locator('.fd-prep__line').count()).toBeGreaterThanOrEqual(3);
  await expect(card.locator('.fd-prep__epa')).toHaveCount(resident ? 1 : 0);
  // The primary action, the URL and the stores are untouched by the picks.
  await otfExpectOnePrimary(page);
  expect(new URL(page.url()).searchParams.has('page')).toBe(false);
  // Day 2–3: the Case of the Week link is this site's own twin and opens in the reader.
  await prep.locator('[data-today-prep-phase="rounds"]').click();
  await expect(prep.locator('[data-today-prep-phase="rounds"]')).toHaveAttribute('aria-pressed', 'true');
  // No phase of the bound card ever carries a line of the drifted hub's record.
  const chooserText = await chooser.innerText();
  for (const line of driftedLines) expect(chooserText.includes(line), `drifted ${fixture.drifted} line rendered`).toBe(false);
  const cotw = card.locator('.fd-prep__links [data-fd-open^="cotw_"]');
  await expect(cotw).toHaveCount(1);
  const slug = await cotw.getAttribute('data-fd-open');
  expect(slug).toMatch(new RegExp(`_${resident ? 'res' : 'ms3'}\\.md$`));
  await cotw.click();
  await page.waitForURL((url) => url.searchParams.get('page') === slug);
  await expect(page.locator('.fd-article__h1')).toBeVisible();
  // Back: the pick is still there (session), Regular Today clears the picker.
  await page.locator('.fd-reader__back[data-fd-back]').first().click();
  await expect(chooser.locator('.fd-prep__card')).toHaveCount(1);
  await chooser.locator('[data-today-purpose=""]').click();
  await expect(page.locator('.fd-prep')).toHaveCount(0);
  await expectHealthy(page);
});

test('Today purpose uses published reader/tool routes with keyboard, mobile and large text',async({page},info)=>{
  await seedClassic(page,info);await page.goto('/');
  const routes=[{id:'rounds',ref:'oral.html',tool:true},{id:'interview',ref:'pg_interview.md',tool:false},{id:'family',ref:'family_playbook.md',tool:false}];
  for(let i=0;i<routes.length;i++){
    const item=routes[i],width=[1280,320,640][i];await page.setViewportSize({width,height:900});
    await page.evaluate(value=>document.documentElement.style.fontSize=value,width===640?'200%':'');
    const chooser=page.locator('.fd-purpose');
    if(!await chooser.evaluate(el=>el.open))await chooser.locator('summary').click();
    await chooser.locator(`[data-today-purpose="${item.id}"]`).click();
    const open=chooser.locator(`[data-fd-open="${item.ref}"]`);await page.keyboard.press('Tab');await open.focus();
    // Measure the settled layout: an entrance transform can report 43.9999px
    // for a 44px target. Keep the full bound rather than accepting a smaller target.
    await open.evaluate(async el=>{
      await document.fonts.ready;
      const animations=[];
      for(let node=el;node;node=node.parentElement)animations.push(...node.getAnimations());
      await Promise.all(animations.filter(a=>Number.isFinite(a.effect?.getComputedTiming().endTime)).map(a=>a.finished.catch(()=>null)));
    });
    const paint=await open.evaluate(el=>({outline:getComputedStyle(el).outlineStyle,height:el.getBoundingClientRect().height,fits:document.documentElement.scrollWidth<=innerWidth}));
    expect(paint.outline).not.toBe('none');expect(paint.height).toBeGreaterThanOrEqual(44);expect(paint.fits).toBe(true);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp((item.tool?'tool':'page')+'='+item.ref.replace('.','\\.')));
    if(item.tool)await expect(page.locator('iframe.toolframe')).toBeVisible();
    else await expect(page.locator('.fd-article')).toHaveAttribute('data-ref',item.ref);
    expect(new URL(page.url()).searchParams.has('purpose')).toBe(false);
    await page.goBack();await expect(page.locator(`[data-today-purpose="${item.id}"]`)).toHaveAttribute('aria-pressed','true');
  }
  await page.evaluate(()=>document.documentElement.style.fontSize='');await expectHealthy(page);
});

test('Today purpose does not replace interrupted work, due reviews or an existing study block',async({page},info)=>{
  await seedClassic(page,info,{storage:{cw_sess_v1:OTF.capsule,cw_block_v1:OTF.block,cw_srs_v1:OTF.srs}});
  await page.goto('/');await otfExpectOnePrimary(page);
  await expect(page.locator('.fd-primary .fd-resume__link')).toContainText('Resume question bank — 4 left');
  const primary=await page.locator(OTF_PRIMARY).textContent();
  const before=await page.evaluate(()=>({block:localStorage.getItem('cw_block_v1'),session:localStorage.getItem('cw_sess_v1'),dues:localStorage.getItem('cw_srs_v1')}));
  await expect(page.locator('.fd-purpose')).toHaveAttribute('open','');
  for(const id of ['rounds','study','family',''])await page.locator(`[data-today-purpose="${id}"]`).click();
  expect(await page.locator(OTF_PRIMARY).textContent()).toBe(primary);
  expect(await page.evaluate(()=>({block:localStorage.getItem('cw_block_v1'),session:localStorage.getItem('cw_sess_v1'),dues:localStorage.getItem('cw_srs_v1')}))).toEqual(before);
  await page.locator('.fd-purpose summary').click();await page.locator('[data-today-purpose="study"]').click();
  await page.locator('[data-today-planner]').click();await expect(page.locator('[data-block-continue]')).toBeFocused();
  await expectHealthy(page);
});

test('Today purpose works when local storage becomes unavailable and rejects forged purposes',async({page},info)=>{
  // On the page that needs no stored setting: with storage gone, the earlier page's setting cannot be read either.
  await seedApp(page,info);await page.goto('/');await openFold(page,'more');await expect(page.locator('.fd-purpose')).toBeVisible();
  await page.evaluate(()=>{
    const get=Storage.prototype.getItem,set=Storage.prototype.setItem;
    Storage.prototype.getItem=function(k){if(this===localStorage)throw new DOMException('Blocked','SecurityError');return get.call(this,k);};
    Storage.prototype.setItem=function(k,v){if(this===localStorage)throw new DOMException('Blocked','QuotaExceededError');return set.call(this,k,v);};
  });
  await expect(page.locator('.fd-purpose')).toHaveAttribute('open','');await page.locator('[data-today-purpose="interview"]').click();
  await expect(page.locator('[data-today-purpose="interview"]')).toHaveAttribute('aria-pressed','true');
  await page.evaluate(()=>{const b=document.createElement('button');b.setAttribute('data-today-purpose','unknown-private-target');document.querySelector('.fd-purpose').appendChild(b);b.click();b.remove();});
  await expect(page.locator('[data-today-purpose="interview"]')).toHaveAttribute('aria-pressed','true');
  await page.locator('[data-today-purpose=""]').click();await expect(page.locator('.fd-purpose')).not.toHaveAttribute('open');
  await expectHealthy(page);
});


test('Today purpose active text meets contrast in both themes and disclosure stays keyboard controlled',async({page},info)=>{
  await seedClassic(page,info);
  for(const theme of ['light','dark']){
    await page.addInitScript(value=>localStorage.setItem('cw_theme',value),theme);await page.goto('/');
    const chooser=page.locator('.fd-purpose'),summary=chooser.locator('summary');
    await expect(chooser).toHaveAttribute('open','');
    await chooser.locator('[data-today-purpose="study"]').click();
    const ratios=await chooser.evaluate(root=>{
      const rgb=value=>{
        const parts=String(value).match(/[\d.]+/g);if(!parts)return null;
        const scale=String(value).startsWith('color(srgb')?255:1;
        return {c:parts.slice(0,3).map(Number).map(v=>v*scale),a:parts.length>3?Number(parts[3]):1};
      };
      const lum=color=>color.map(v=>{const s=v/255;return s<=0.03928?s/12.92:Math.pow((s+0.055)/1.055,2.4);}).reduce((a,v,i)=>a+v*[0.2126,0.7152,0.0722][i],0);
      return [...root.querySelectorAll('summary,p,button')].filter(el=>el.getBoundingClientRect().height>0).map(el=>{
        const ink=rgb(getComputedStyle(el).color);let node=el,ground=null;
        while(node&&!ground){const bg=rgb(getComputedStyle(node).backgroundColor);if(bg&&bg.a>0.99)ground=bg.c;node=node.parentElement;}
        if(!ink||!ground)throw new Error('Missing rendered color');
        const a=lum(ink.c),b=lum(ground);return {text:el.textContent,ratio:(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)};
      });
    });
    expect(ratios.length).toBeGreaterThanOrEqual(8);for(const row of ratios)expect(row.ratio,row.text).toBeGreaterThanOrEqual(4.5);
    await summary.focus();await page.keyboard.press('Enter');await expect(chooser).not.toHaveAttribute('open');
    await expect(summary).toBeFocused();await page.keyboard.press('Enter');await expect(chooser).toHaveAttribute('open','');
    expect(await summary.evaluate(el=>getComputedStyle(el).outlineStyle)).not.toBe('none');
  }
  await expectHealthy(page);
});

for (const viewport of [{ width: 1280, height: 720 }, PHONE]) {
  for (const theme of ['light', 'dark']) {
    // One-thread (README §1.5): the chooser is open on load and sits after the "Also today" rows
    // (the collapsed study planner among them) and before the week list; it never changes the plan.
    test(`Today purpose is initially open, after the Also rows and before the week: ${viewport.width}px ${theme}`, async ({ page }, testInfo) => {
      await page.setViewportSize(viewport);
      await seedClassic(page, testInfo, { storage: { cw_theme: theme } });
      await page.goto('/');
      const chooser = page.locator('.fd-purpose');
      const block = page.locator('.fd-block');
      await expect(chooser).toHaveAttribute('open', '');
      await expect(chooser.getByRole('button', { name: 'Family conversation', exact: true })).toBeVisible();
      await expect(page.locator('[data-today-planner-toggle]')).toBeVisible();
      await expect(block).not.toBeVisible();
      expect(await chooser.evaluate(el => !!(el.compareDocumentPosition(document.querySelector('.fd-alsolist .fd-study-planner')) & Node.DOCUMENT_POSITION_PRECEDING))).toBe(true);
      expect(await chooser.evaluate(el => !!(el.compareDocumentPosition(document.querySelector('.fd-listhead')) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const studyBefore = await block.textContent();
      const toggle = chooser.locator('summary');
      await toggle.focus();
      await page.keyboard.press('Enter');
      await expect(chooser).not.toHaveAttribute('open', '');
      await expect(toggle).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(chooser).toHaveAttribute('open', '');
      // Hydration can replace Today while a remote screenshot scroll is settling.
      // Retry only this read-only positioning step; interaction assertions remain unchanged.
      await expect(async () => { await chooser.scrollIntoViewIfNeeded(); }).toPass({ timeout: 5000 });
      await page.screenshot({ path: testInfo.outputPath(`purpose-${viewport.width}-${theme}.png`), animations: 'disabled' });
      const family = chooser.getByRole('button', { name: 'Family conversation', exact: true });
      await family.focus();
      await page.keyboard.press('Enter');
      await expect(family).toHaveAttribute('aria-pressed', 'true');
      await expect(block).toHaveText(studyBefore);
      await chooser.getByRole('button', { name: 'Family Meeting Playbook (90-min)', exact: true }).click();
      await expect(page.locator('.fd-article__h1')).toContainText('Family Meeting Playbook');
      await page.goBack();
      await expect(chooser).toHaveAttribute('open', '');
      await expect(family).toHaveAttribute('aria-pressed', 'true');
      await page.reload();
      await expect(chooser).toHaveAttribute('open', '');
      await expect(chooser.getByRole('button', { name: 'Regular Today', exact: true })).toHaveAttribute('aria-pressed', 'true');
      // No suggested resource after reload; the Prepare-for-tomorrow line that lives inside the
      // chooser on the site that ships it (one-thread §1.5) is a different, standing control.
      await expect(chooser.locator('.fd-btn--accent[data-fd-open]')).toHaveCount(0);
      await expect(chooser.locator('[data-fd-open]:not(.fd-prepare [data-fd-open])')).toHaveCount(0);
    });
  }
}

// One-thread (README §1.5): the preparation chooser keeps its open state and copy but sits in its
// one place -- after "Also today", before the week -- at every primary kind, including an unfinished
// block, which it used to precede. The Now card is first after the heading.
test('Today purpose follows an unfinished primary study block, open, and never changes the primary', async ({ page }, testInfo) => {
  await seedClassic(page, testInfo, { storage: { cw_block_v1: {
    v: 1, minutes: 10, createdAt: FROZEN_NOW.getTime(),
    steps: [{ kind: 'page', ref: 'pg_interview.md', title: 'Interview & MSE', min: 5 }],
  } } });
  await page.goto('/');
  const block = page.locator('.fd-primary.fd-now--block .fd-block');
  await expect(block).toBeVisible();
  await expect(page.locator('.fd-purpose')).toHaveAttribute('open', '');
  await expect(page.locator('.fd-purpose__summary')).toHaveText('What am I preparing for?');
  await expect(page.locator('.fd-purpose__note')).toHaveText('Optional. Your choice stays in this page session and resets on reload. Regular Today and your due-review plan stay unchanged.');
  expect(await page.locator('.fd-purpose').evaluate(el => !!(el.compareDocumentPosition(document.querySelector('.fd-primary .fd-block')) & Node.DOCUMENT_POSITION_PRECEDING))).toBe(true);
  expect(await page.locator('.fd-purpose').evaluate(el => !!(el.compareDocumentPosition(document.querySelector('.fd-listhead')) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
  await expect(block.locator('[data-block-continue]')).toHaveCount(1);
  // Choosing a purpose is session-only and never moves the primary.
  await page.locator('[data-today-purpose="interview"]').click();
  await expect(page.locator('.fd-purpose__reason')).toContainText('Suggested because you chose Interview.');
  await expect(page.locator('.fd-primary.fd-now--block .fd-block')).toHaveCount(1);
  await expect(page.locator('.fd-now')).toHaveCount(1);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(k => /purpose/i.test(k)))).toEqual([]);
  await page.reload();
  await expect(page.locator('.fd-purpose')).toHaveAttribute('open', '');
  await expect(page.locator('.fd-purpose__reason')).toHaveCount(0);
});

for (const viewport of [{ width: 1280, height: 720 }, PHONE]) {
  for (const theme of ['light', 'dark']) {
    test(`Study planner disclosure preserves navigation: ${viewport.width}px ${theme}`, async ({ page }, info) => {
      await page.setViewportSize(viewport);
      await seedClassic(page, info, { storage: { cw_theme: theme } });
      await page.goto('/');
      const disclosure = page.locator('.fd-study-planner');
      const toggle = disclosure.locator('summary');
      await expect(disclosure).not.toHaveAttribute('open');
      await expect(page.locator('[data-block-start]')).not.toBeVisible();
      await otfExpectOnePrimary(page);
      await expect(async () => { await toggle.scrollIntoViewIfNeeded(); }).toPass({ timeout: 5000 });
      await page.screenshot({ path: info.outputPath(`planner-${viewport.width}-${theme}-closed.png`), animations: 'disabled' });
      await toggle.focus(); await page.keyboard.press('Enter');
      await expect(disclosure).toHaveAttribute('open', '');
      await expect(toggle).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.locator('[data-block-minutes="5"]')).toBeFocused();
      await page.locator('[data-block-minutes="20"]').click();
      await expect(disclosure).toHaveAttribute('open', '');
      await expect(page.locator('[data-block-start="20"]')).toBeVisible();
      await page.locator('[data-fd-tab="library"]:visible').first().click();
      await page.goBack(); await expect(disclosure).toHaveAttribute('open', '');
      await page.goForward(); await expect(page.locator('.fd-library')).toBeVisible();
      await page.goBack(); await page.reload();
      await expect(disclosure).not.toHaveAttribute('open');
      await page.locator('[data-today-purpose="study"]').click();
      await page.locator('[data-today-planner]').click();
      await expect(disclosure).toHaveAttribute('open', '');
      await expect(page.locator('[data-block-minutes][aria-pressed="true"]')).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath(`planner-${viewport.width}-${theme}-open.png`), animations: 'disabled' });
      await expectHealthy(page);
    });
  }
}


test('shared Library navigation: local views survive history and reload', async ({ page }, testInfo) => {
  await seedApp(page, testInfo);
  await page.goto('/?tab=today');
  const library = page.locator('.fd-tabs [data-fd-tab="library"]');
  await expect(library).toHaveText('Library');
  await library.click();
  const views = page.getByRole('navigation', { name: 'Library views', exact: true });
  await expect(views.getByRole('button', { name: /^Essentials/ })).toHaveAttribute('aria-pressed', 'true');
  await views.getByRole('button', { name: /^Everything/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.fd-library:not(.fd-kit)')).toBeVisible();
  await expect(library).toHaveAttribute('aria-current', 'page');
  await page.reload();
  await expect(views.getByRole('button', { name: /^Everything/ })).toHaveAttribute('aria-pressed', 'true');
  await page.goBack();
  await expect(page.locator('.fd-kit')).toBeVisible();
  await page.goForward();
  await expect(page.locator('.fd-library:not(.fd-kit)')).toBeVisible();
  await expectHealthy(page);
});

test('shared Library navigation: the phone dock\'s Library slot survives delayed hydration and keeps focus', async ({ page }, testInfo) => {
  // One-thread (2026-10-04): the dock's Browse <details> is gone; the Library slot is a plain button
  // and the in-Library view switch chooses Essentials / Everything. A dock refresh mid-hydration
  // must leave the focused slot focused (same-route focus restoration) and never re-add a menu.
  const releaseIndex = await delaySearchIndex(page);
  await page.setViewportSize(PHONE);
  await seedApp(page, testInfo);
  await page.goto('/?tab=today');
  await expect(page.locator('.fd-today')).toBeVisible();
  const library = page.locator('.fd-dock [data-fd-tab="library"]');
  await expect(library).toHaveText('Library');
  await expect(page.locator('.fd-dock details, .fd-dock [data-fd-dock-browse-go]')).toHaveCount(0);
  await library.focus();
  await page.evaluate(() => {
    window.__libraryHydrated = false;
    new MutationObserver((records, observer) => {
      if (records.some(record => record.addedNodes.length)) { window.__libraryHydrated = true; observer.disconnect(); }
    }).observe(document.querySelector('#fdDockMount'), { childList: true });
  });
  releaseIndex();
  await page.waitForFunction(() => window.__libraryHydrated);
  // The observed dock refresh proves hydration settled before checking focus landed on the
  // equivalent slot (the dock re-renders; focus restoration finds the same destination).
  await expect(library).toBeFocused();
  await expect(page.locator('.fd-dock details')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(page.locator('.fd-kit')).toBeVisible();
  await expect(library).toHaveAttribute('aria-current', 'page');
  await page.locator('[data-fd-library-view="full"]:visible').first().click();
  await expect(page.locator('.fd-library:not(.fd-kit)')).toBeVisible();
  await expect(library).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.fd-dock [aria-current="page"]')).toHaveCount(1);
  await expectHealthy(page);
});

// One-thread Phase 1 acceptance, measured end to end: the same four destinations, labels and order
// at 320, 390, 768 and 1280px; Safety visible at all of them; Search one activation away; the six-
// week thread previews a week on Path without changing the learner's week, and Back / Forward /
// reload keep the destination and the preview; no horizontal scroll at any of the widths.
// (The Back/Forward/reload flow and the scrollWidth pin are salvaged from #967, re-targeted from
// its .fd-weekmap to the spec's .fd-thread.)
for (const width of [320, 390, 768, 1280]) {
  test(`one thread at ${width}px: four destinations, Safety, Search, the thread previews on Path, history holds`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await seedClassic(page, info);
    await page.goto('/');
    await expect(page.locator('.fd-today')).toBeVisible();
    const phone = width <= 640;
    const destinations = phone
      ? page.locator('.fd-dock:visible button[data-fd-tab]')
      : page.locator('.fd-tabs:visible .fd-tab[data-fd-tab]');
    expect(await destinations.evaluateAll(nodes => nodes.map(n => n.getAttribute('data-fd-tab')))).toEqual(['library', 'today', 'path', 'care']);
    expect((await destinations.allTextContents()).map(t => t.trim())).toEqual(phone
      ? ['Library', 'This week', 'Path', 'Care'] : ['Library', 'This week', 'Path', 'Patient care resources']);
    await expect(page.locator(phone ? '.fd-tabs' : '.fd-dock')).toBeHidden();
    await expect(page.locator('.fd-safetybtn:visible')).toHaveCount(1);
    await expect(page.locator('.fd-header .fd-searchbtn:visible')).toHaveCount(1);
    await expect(page.locator('.fd-askbtn:visible, .fd-dock [data-capture-open]:visible')).toHaveCount(1);
    await expect(page.locator('.fd-header [data-fd-change-week], .fd-carebtn, .fd-weekpill[data-fd-change-week]')).toHaveCount(0);

    const thread = page.locator('.fd-thread');
    await expect(thread).toHaveAttribute('aria-label', 'Rotation weeks');
    await expect(thread.locator('.fd-thread__node')).toHaveCount(audience(info).weekCount);
    const weekGrid = await thread.locator('.fd-thread__list').evaluate(list => {
      const cells = [...list.children].map(node => node.getBoundingClientRect());
      const box = list.getBoundingClientRect();
      return {count: cells.length, width: box.width, lastRight: cells.at(-1).right, right: box.right,
        cellWidths: cells.map(cell => cell.width)};
    });
    expect(Math.abs(weekGrid.lastRight - weekGrid.right), 'actual weeks fill the thread').toBeLessThan(1);
    for (const cellWidth of weekGrid.cellWidths) {
      expect(Math.abs(cellWidth - weekGrid.width / weekGrid.count)).toBeLessThan(1);
    }
    await expect(thread.locator('[aria-current="step"]')).toHaveAttribute('data-fd-view-week', '1');
    await expect(thread.locator('[aria-current="step"]')).toHaveAccessibleName(/^Week 1: .+ \(current week\)$/);
    // Phone: only the current label is shown; every node is still a 44px target with its name.
    if (phone) {
      const labels = await thread.locator('.fd-thread__label').evaluateAll(nodes => nodes.map(n => ({
        current: !!n.closest('.is-current'), width: n.getBoundingClientRect().width,
      })));
      expect(labels.filter(l => !l.current).every(l => l.width <= 1), 'non-current labels are clipped').toBe(true);
      expect(labels.find(l => l.current).width).toBeGreaterThan(20);
      for (const node of await thread.locator('.fd-thread__node').all()) {
        const box = await node.boundingBox();
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
    await thread.locator('[data-fd-view-week="2"]').click();
    await expect(page.locator('.fd-path')).toBeVisible();
    await expect(page.locator('#fd-path-week-2')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#fd-path-week-1')).toHaveAttribute('aria-current', 'step');
    expect(await page.evaluate(() => localStorage.getItem('cw_rotation_start'))).toBe('2026-08-17');
    await expect(page.locator(phone ? '.fd-dock [data-fd-tab="path"]' : '.fd-tabs [data-fd-tab="path"]')).toHaveAttribute('aria-current', 'page');
    await page.goBack();
    await expect(thread).toBeVisible();
    await expect(thread.locator('[aria-current="step"]')).toHaveAttribute('data-fd-view-week', '1');
    await page.goForward();
    await expect(page.locator('#fd-path-week-2')).toHaveAttribute('aria-selected', 'true');
    await page.reload();
    await expect(page.locator('#fd-path-week-2')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#fd-path-week-1')).toHaveAttribute('aria-current', 'step');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await expectHealthy(page);
  });
}

// Phase 1 acceptance: 1-4 switch destinations, "/" and ⌘K open Search, Esc closes and returns focus
// to the invoker, the active destination carries aria-current, and the four landmarks exist.
test('one thread keyboard: 1-4, slash, cmd-K, Escape, focus return, aria-current and landmarks', async ({ page }, info) => {
  await page.setViewportSize(DESKTOP);
  await seedApp(page, info);
  await page.goto('/');
  await expect(page.locator('.fd-today')).toBeVisible();
  const landmarks = await page.evaluate(() => ({
    banner: document.querySelectorAll('header.fd-header').length,
    nav: document.querySelectorAll('nav.fd-tabs, nav.fd-thread, nav.fd-dock').length,
    main: document.querySelectorAll('main#content').length,
    complementary: document.querySelectorAll('aside.fd-rail').length,
  }));
  expect(landmarks.banner).toBe(1);
  expect(landmarks.nav).toBeGreaterThanOrEqual(2);
  expect(landmarks.main).toBe(1);
  expect(landmarks.complementary).toBe(1);
  for (const [key, tab] of [['3', 'path'], ['1', 'library'], ['4', 'care'], ['2', 'today']]) {
    await page.keyboard.press(key);
    await expect(page.locator(`.fd-tabs [data-fd-tab="${tab}"]`)).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.fd-tabs [aria-current="page"]')).toHaveCount(1);
  }
  const search = page.locator('.fd-header .fd-searchbtn');
  await search.focus();
  await page.keyboard.press('/');
  const dialog = page.getByRole('dialog', { name: 'Search' });
  await expect(dialog.getByRole('textbox', { name: 'Search resources' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(search).toBeFocused();
  await page.keyboard.press('Meta+k');
  await expect(dialog.getByRole('textbox', { name: 'Search resources' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(search).toBeFocused();
  // The header's Ask opens the capture dialog and gets focus back on close.
  const ask = page.locator('.fd-askbtn[data-capture-open]');
  await ask.click();
  await expect(page.locator('.cap-sheet[role="dialog"]')).toBeVisible();
  await expect(ask).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('.cap-sheet')).toHaveCount(0);
  await expect(ask).toBeFocused();
  await expect(ask).toHaveAttribute('aria-expanded', 'false');
  await expectHealthy(page);
});

// Phase 1 acceptance: at 200% text and at 320px there is no horizontal scroll and nothing is
// clipped; under reduced motion nothing animates on Today.
test('one thread at 200% text and 320px: no horizontal scroll, no clipping, no animation under reduced motion', async ({ page }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await seedApp(page, info, { storage: { cw_srs_v1: OTF.srs, cw_capture_v1: OTF.capture } });
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await expect(page.locator('.fd-today')).toBeVisible();
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await page.evaluate(() => document.fonts.ready);
    const probe = await page.evaluate(() => {
      // The quick-tool pills live in a deliberate sideways scroller (one row, 2026-09-26 fold probe);
      // items inside a horizontally scrollable ancestor are reachable, not clipped.
      const scroller = el => { for (let n = el.parentElement; n; n = n.parentElement) { const o = getComputedStyle(n).overflowX; if (o === 'auto' || o === 'scroll') return true; } return false; };
      const clipped = [...document.querySelectorAll('.fd-today__main button, .fd-today__main a, .fd-header button')].filter(el => {
        const box = el.getBoundingClientRect();
        return box.width > 0 && !scroller(el) && (box.right > document.documentElement.clientWidth + 0.5 || box.left < -0.5);
      }).map(el => String(el.className).split(' ')[0]);
      const animated = [...document.querySelectorAll('.fd-today, .fd-today *')].filter(el => {
        const s = getComputedStyle(el);
        return s.animationName !== 'none' && s.animationDuration !== '0s';
      }).map(el => String(el.className).split(' ')[0]);
      return { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth, clipped: [...new Set(clipped)], animated: [...new Set(animated)] };
    });
    expect(probe.scrollWidth, `${width}px at 200% text: no horizontal scroll`).toBeLessThanOrEqual(probe.clientWidth);
    expect(probe.clipped, `${width}px at 200% text: nothing clipped`).toEqual([]);
    expect(probe.animated, `${width}px reduced motion: nothing animates`).toEqual([]);
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  }
  await expectHealthy(page);
});


test('Library view switch fits at 320px with wider fallback font metrics', async ({page}, info) => {
  await seedApp(page, info);
  await page.setViewportSize({width:320,height:844});
  await page.goto('/?tab=library');
  await expect(page.locator('.fd-library__views')).toBeVisible();
  await page.addStyleTag({content:'.fd-library__views {font-family:Verdana,sans-serif}'});
  const buttons=page.locator('.fd-library__view');
  for(const button of await buttons.all()) {
    const box=await button.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x+box.width).toBeLessThanOrEqual(320);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(await button.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  }
  await buttons.nth(1).click();
  await expect(buttons.nth(1)).toHaveAttribute('aria-pressed','true');
  await expectHealthy(page);
});

// Both guide formats use the page title as the entry point for practice.
for (const [ref, section] of [['t_anxiety.md', 'initial-workup'], ['orientation.md', 'daily-rhythm']]) {
  test(`practice panel precedes guide navigation and bedside teaching on ${ref}`, async ({ page }, testInfo) => {
    await page.setViewportSize(PHONE);
    await seedApp(page, testInfo);
    await pinGovernance(page, ref, { status: 'reviewed', riskLevel: 'low' });
    await page.goto(`/?page=${ref}`);

    const reader = page.locator('.fd-reader--guide');
    const header = reader.locator('.fd-guide-header');
    const panel = header.locator('.fd-article__h1 ~ details.practice-panel');
    const summary = panel.locator(':scope > summary');
    await expect(reader.locator('details.practice-panel')).toHaveCount(1);
    await expect(summary).toHaveAccessibleName(/^On the Unit Practice and Tools\b/);
    await expect(summary).toBeInViewport();
    await expect(panel).toHaveJSProperty('open', false);
    const contents = reader.locator('.fd-guide-contents');
    const summaryBox = await summary.boundingBox();
    expect(summaryBox.y + summaryBox.height).toBeLessThanOrEqual((await contents.boundingBox()).y + 1);
    if (ref === 't_anxiety.md') {
      await expect(header.locator('details.practice-panel ~ .fd-bedside-case')).toBeVisible();
    }

    await summary.press('Enter');
    await expect(panel.locator('.practice-body')).toBeVisible();
    await summary.press('Space');
    await expect(panel.locator('.practice-body')).toBeHidden();
    await contents.locator('summary').click();
    await contents.locator(`[data-guide-section="guide-${section}"]`).click();
    await expect(reader.locator(`#guide-${section}`)).toBeFocused();
    await expect(page).toHaveURL(new RegExp(`guideSection=${section}(?:&|$)`));
    await expectHealthy(page);
  });
}

// The Ward accessory is a native disclosure; a new page mount never carries its expanded
// presentation. Saved study records and the article's own disclosures are independent.
for (const width of [320, 390, 1280]) {
  test(`ward default: keyboard and every page visit stay independent at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width < 1000 ? 740 : 800 });
    const savedQuiz = { 't_mood.md': { seen: 2, wrong: 1, last: '2026-10-09' } };
    const capture = { v: 2, items: [{ id: 'study-fixture', text: 'Synthetic study question?', at: 1,
      ctx: null, route: null, state: 'open' }] };
    await seedApp(page, testInfo, { storage: { cw_quiz_v1: savedQuiz, cw_capture_v1: capture } });
    // A reload must preserve the existing synthetic records rather than reseeding them.
    for (const ref of ['t_mood.md', 'pg_interview.md']) {
      await pinGovernance(page, ref, { status: 'reviewed', riskLevel: 'low' });
      await page.route(`**/content/${ref}`, route => route.fulfill({ contentType: 'text/markdown',
        body: '# Synthetic study notes\n\n<details id="unrelated-study" open><summary>Article study notes</summary><p>Synthetic notes remain available.</p></details>\n\n### Study section\n\nNeutral study text.' }));
    }
    const ward = page.locator('.fd-reader details.practice-panel');
    const summary = ward.locator(':scope > summary');
    async function ready(ref) {
      await expect(page.locator('.fd-article')).toHaveAttribute('data-ref', ref);
      await expect(ward).toHaveCount(1);
      await expect(ward).not.toHaveAttribute('open', '');
      expect(await ward.evaluate(el => el.open)).toBe(false);
      await expect(summary).toHaveAccessibleName(/^On the Unit Practice and Tools\b/);
      const authored = page.locator('#unrelated-study');
      const title = page.locator('.fd-article__h1');
      const summaryBox = await summary.boundingBox();
      expect(summaryBox.y).toBeGreaterThanOrEqual((await title.boundingBox()).y);
      expect(summaryBox.y + summaryBox.height).toBeLessThanOrEqual((await authored.boundingBox()).y + 1);
      await expect(authored).toHaveAttribute('open', '');
      await expect(page.locator('#unrelated-study p')).toBeVisible();
    }
    await page.goto('/?page=t_mood.md');
    await ready('t_mood.md');
    await page.evaluate(() => sessionStorage.setItem('__fd_test_preserve_seed', '1'));
    await summary.focus();
    await expect(summary).toBeFocused();
    const box = await summary.boundingBox();
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    await page.keyboard.press('Enter');
    await expect(ward).toHaveAttribute('open', '');
    await expect(ward.locator('.practice-body')).toBeVisible();
    await page.keyboard.press('Space');
    expect(await ward.evaluate(el => el.open)).toBe(false);
    await page.keyboard.press('Enter');
    await expect(ward).toHaveAttribute('open', '');
    await page.screenshot({ path: testInfo.outputPath(`ward-expanded-${width}.png`) });
    // A real routed reading link exercises the controller rather than page.goto().
    await page.evaluate(() => {
      const a = document.createElement('a');
      a.id = 'ward-navigation-fixture'; a.href = '?page=pg_interview.md';
      a.textContent = 'Open another synthetic reading';
      document.querySelector('.fd-article__body').append(a);
    });
    await page.locator('#ward-navigation-fixture').click();
    await ready('pg_interview.md');
    await summary.click();
    await expect(ward).toHaveAttribute('open', '');
    await page.goBack();
    await ready('t_mood.md');
    await summary.click();
    await page.goForward();
    await ready('pg_interview.md');
    await summary.click();
    await page.reload();
    await ready('pg_interview.md');
    await page.screenshot({ path: testInfo.outputPath(`ward-collapsed-${width}.png`) });
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cw_quiz_v1')))).toEqual(savedQuiz);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('cw_capture_v1')))).toEqual(capture);
    await expectHealthy(page);
  });
}


test('reading comfort preserves section, keyboard focus and saved preferences without remounting', async ({ page }, testInfo) => {
  await page.setViewportSize(PHONE);
  await seedApp(page,testInfo);
  await controlledReading(page);
  await page.goto(`/?page=${READING_REF}&tab=library`);
  const reader=await readingReady(page),original=await reader.elementHandle();
  const body=reader.locator('.fd-article__body');
  const font=()=>body.evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
  const base=await font();
  await scrollReadingTo(page,1,85);
  await expect.poll(async()=>((await readingPlaces(page))[READING_REF]||{}).offset).toBeCloseTo(85,0);
  const place=(await readingPlaces(page))[READING_REF],url=page.url();
  const anchorTop=()=>reader.locator('.fd-article__body h3').nth(1).evaluate(el=>el.getBoundingClientRect().top);
  const beforeSize=await anchorTop();
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'Settings',exact:true});
  const size=settings.getByRole('group',{name:'Reading text size',exact:true});
  const spacing=settings.getByRole('group',{name:'Reading line spacing',exact:true});
  const larger=size.getByRole('button',{name:'Larger',exact:true});
  await larger.focus();await larger.press('Enter');
  await expect(larger).toHaveAttribute('aria-pressed','true');
  await expect(larger).toBeFocused();
  await expect.poll(font).toBeCloseTo(base*1.15,1);
  // Scroll destinations round to a device pixel while heading layout can be fractional.
  // Compare actual positions per change, rather than an unrepresentable requested -85px.
  await expect.poll(async()=>Math.abs((await anchorTop())-beforeSize)).toBeLessThanOrEqual(1);
  const beforeSpacing=await anchorTop();
  await spacing.getByRole('button',{name:'Spacious',exact:true}).click();
  await expect.poll(()=>body.evaluate(el=>parseFloat(getComputedStyle(el).lineHeight)/parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(2,1);
  expect(await reader.evaluate((el,original)=>el===original,original)).toBe(true);
  expect(page.url()).toBe(url);
  expect((await readingPlaces(page))[READING_REF].heading).toBe(place.heading);
  await expect.poll(async()=>Math.abs((await anchorTop())-beforeSpacing)).toBeLessThanOrEqual(1);
  await settings.getByRole('button',{name:'Close side sheet',exact:true}).click();
  await page.evaluate(()=>sessionStorage.setItem('__fd_test_preserve_seed','1'));
  await page.reload();await readingReady(page);
  await expect(reader).toHaveAttribute('data-fd-reader-size','larger');
  await expect(reader).toHaveAttribute('data-fd-reader-spacing','spacious');
  await expect.poll(font).toBeCloseTo(base*1.15,1);
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  await settings.getByRole('button',{name:'Reset reading comfort',exact:true}).click();
  await expect(size.getByRole('button',{name:'Standard',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(spacing.getByRole('button',{name:'Standard',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect.poll(font).toBeCloseTo(base,1);
  await page.evaluate(()=>{const write=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='cw_frontdoor_v1')throw new DOMException('Blocked','QuotaExceededError');return write.call(this,key,value);};});
  await size.getByRole('button',{name:'Largest',exact:true}).click();
  await expect(size.getByRole('button',{name:'Standard',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(settings.getByRole('status')).toContainText('Could not save');
  await expect.poll(font).toBeCloseTo(base,1);
  await expectHealthy(page);
});

test('reading comfort fits phone, desktop and 200 percent CSS zoom with reduced motion', async ({ page },testInfo) => {
  await page.emulateMedia({reducedMotion:'reduce'});
  await seedApp(page,testInfo,{state:{readingComfort:{size:'largest',spacing:'spacious'}}});
  await controlledReading(page);
  await page.goto(`/?page=${READING_REF}&tab=library`);
  const reader=await readingReady(page);
  await expect(reader).toHaveAttribute('data-fd-reader-size','largest');
  for(const width of [320,390,1280]) {
    await page.setViewportSize({width,height:844});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
    await page.getByRole('button',{name:'Settings',exact:true}).click();
    const settings=page.getByRole('dialog',{name:'Settings',exact:true});
    for(const button of await settings.locator('[data-fd-reading-size],[data-fd-reading-spacing],[data-fd-reading-reset]').all()) {
      const box=await button.boundingBox();
      expect(box.width).toBeGreaterThanOrEqual(44);expect(box.height).toBeGreaterThanOrEqual(44);
    }
    await settings.screenshot({path:testInfo.outputPath(`comfort-settings-${width}.png`)});
    await settings.getByRole('button',{name:'Close side sheet',exact:true}).click();
  }
  await page.evaluate(()=>{document.documentElement.style.zoom='2';});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await expect(reader.locator('.fd-article__body')).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('comfort-css-zoom-200.png')});
  await page.evaluate(()=>{document.documentElement.style.zoom='';sessionStorage.setItem('__fd_test_preserve_seed','1');});
  await page.goto('/?page=orientation.md');
  const guide=page.locator('.fd-reader--guide');
  await expect(guide).toBeVisible();
  const guideBody=guide.locator('.fd-article__body');
  const largeFont=await guideBody.evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'Settings',exact:true});
  await settings.getByRole('button',{name:'Reset reading comfort',exact:true}).click();
  await expect.poll(()=>guideBody.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(largeFont/1.3,1);
  await settings.getByRole('button',{name:'Close side sheet',exact:true}).click();
  await page.goto('/?tool=mse.html');
  const tool=page.locator('.fd-reader--tool');
  await expect(tool).toBeVisible();
  const frame=page.frameLocator('iframe.toolframe').locator('body');
  await expect(frame).toBeVisible();const toolFont=await frame.evaluate(el=>getComputedStyle(el).fontSize);
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  await settings.getByRole('group',{name:'Reading text size',exact:true}).getByRole('button',{name:'Largest',exact:true}).click();
  await expect(tool).not.toHaveAttribute('data-fd-reader-size');
  expect(await frame.evaluate(el=>getComputedStyle(el).fontSize)).toBe(toolFont);
  await expectHealthy(page);
});


test('reading comfort scales guide example, references, crisis text and both table views', async ({ page },testInfo) => {
  await page.setViewportSize(PHONE);await seedApp(page,testInfo);
  const ref='pg_formulation.md';
  await pinGovernance(page,ref,{status:'reviewed',riskLevel:'low'});
  await page.route(`**/content/${ref}`,route=>route.fulfill({contentType:'text/markdown',body:
    '# Study note\n\n## Example\n\nA synthetic teaching example.\n\n> <span class="crisis-block-hook">A synthetic safety note.</span>\n\n## References\n\n- A synthetic reference.\n\n## Comparison\n\n| Item | Detail |\n| --- | --- |\n| First | A synthetic explanation. |\n'}));
  await page.goto(`/?page=${ref}`);
  const guide=page.locator('.fd-reader--guide');await expect(guide).toBeVisible();
  const expand=guide.getByRole('button',{name:'Expand all',exact:true});if(await expand.count())await expand.click();
  await guide.getByRole('button',{name:'Read by row',exact:true}).click();
  const selectors=['.fd-guide-example p','.fd-guide-references li','blockquote:has(.crisis-block-hook)','table th','table td','.fd-guide-table-rows dt','.fd-guide-table-rows dd'];
  const sizes=async()=>Promise.all(selectors.map(selector=>guide.locator(selector).first().evaluate(el=>({font:parseFloat(getComputedStyle(el).fontSize),leading:parseFloat(getComputedStyle(el).lineHeight)/parseFloat(getComputedStyle(el).fontSize)}))));
  const before=await sizes();
  await page.getByRole('button',{name:'Settings',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'Settings',exact:true});
  await settings.getByRole('group',{name:'Reading text size',exact:true}).getByRole('button',{name:'Largest',exact:true}).click();
  await settings.getByRole('group',{name:'Reading line spacing',exact:true}).getByRole('button',{name:'Spacious',exact:true}).click();
  const after=await sizes();
  for(let i=0;i<selectors.length;i++) {
    expect(after[i].font,selectors[i]).toBeCloseTo(before[i].font*1.3,1);
    expect(after[i].leading,selectors[i]).toBeCloseTo(2,1);
  }
  await expectHealthy(page);
});
