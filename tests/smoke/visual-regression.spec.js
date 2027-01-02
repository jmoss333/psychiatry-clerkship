/**
 * Deterministic resident Front Door visual contract.
 *
 * Baselines are generated only by the repository's Ubuntu/Chromium workflow
 * ("Refresh visual baselines"). This file deliberately does not support local macOS
 * baseline generation.
 *
 * WHAT THIS FILE COVERS, AND WHY IT IS SHAPED THIS WAY
 *
 * Until 2026-09-04 the entire baseline set was four images covering two routes: the
 * Front Door root and `?page=t_mood.md`. That was discovered the hard way — PR #506
 * added a block to all six week pages, and the smoke job went GREEN, because no week
 * page had ever been baselined.
 *
 * The deeper problem was that `t_mood.md` is not a representative content page. It is
 * close to the least representative one available: measured against the built resident
 * site, it has ZERO `<h2>`s, no tables, no audio, no video, no iframe and no
 * disclosure element. In particular it carries a crisis block, and
 * spa_index.html's makeCollapsible() BAILS OUT on `.crisis-block-hook` — so the
 * page that stood in for 86 content pages was one where the collapse machinery is
 * switched off by design.
 *
 * Measured over the 86 built resident content pages:
 *   - 36 render through makeCollapsible() (>= 4 h2 and no crisis hook) — sections,
 *     chevrons, aria-expanded, and the Expand all / Collapse all toolbar. ZERO of
 *     those were baselined.
 *   - 23 carry a crisis block (the makeCollapsible bail-out path) — covered by t_mood.
 *   - 6 carry a build-injected <details> disclosure and a recording: an inline <audio>
 *     then, a Play button for the listening bar since #1480. ZERO were baselined.
 *
 * Since #809 (2026-09-25) t_mood is also the BOLD-LEAD FIELD GUIDE archetype: a page
 * with no H2 whose sections open with a bold label is promoted to guide sections at
 * render time (fd_guide.js), gaining the guide header, the "On this page" margin and
 * section targets, while keeping its reading place. Its screenshot therefore asserts
 * that machinery first, because the loose tolerance below let the pre-guide baseline
 * pass against the guide layout — and would equally let a regression back to a plain
 * reader pass unnoticed.
 *
 * So the set below baselines one page per STRUCTURAL ARCHETYPE rather than one
 * arbitrary page. Each entry states the machinery it exists to protect, and its
 * settle() ASSERTS that machinery is actually present before the screenshot is
 * taken. That assertion is the load-bearing part: without it, machinery that
 * silently stopped running would simply be re-baselined as the new normal on the
 * next refresh, and the gate would quietly protect nothing.
 *
 * GOVERNANCE IS PINNED, NOT READ. Every capture runs under governance-fixture.js: all pages
 * reviewed by one fixture reviewer on one fixture date, whatever reviewed.json says today.
 * Before 2026-09-27 the baselines rendered live review state, so a faculty sign-off or an
 * attestation drift re-opened PNGs no code change had touched (#833's refresh: eight of 16).
 * expectGovernancePinned() fails a test whose fixture did not engage, rather than letting it
 * baseline live state again; the reader and Essentials tests also assert the pinned rendering.
 *
 * Known limitation, deliberately not changed here: playwright.config.js sets
 * `maxDiffPixelRatio: 0.20` for every snapshot in the repo. That is a loose gate,
 * and it is especially loose on a short page. Tightening it would re-open all four
 * pre-existing baselines, so it is its own reviewed decision.
 */

import { test, expect } from '@playwright/test';
import { essentialsResources } from './essentials-inventory.js';
import {
  governancePinState, pinVisualGovernance, VISUAL_REVIEWER, VISUAL_REVIEWED_AT,
} from './governance-fixture.js';

const FROZEN_NOW = new Date('2026-08-17T12:00:00-04:00');
const VIEWPORTS = [
  { label: 'desktop', width: 1280, height: 800 },
  { label: 'mobile', width: 390, height: 844 },
];

async function seedResident(page, tab = 'today') {
  await pinVisualGovernance(page);
  await page.clock.setFixedTime(FROZEN_NOW);
  await page.addInitScript(({ initialTab }) => {
    localStorage.setItem('cw_rotation_start', '2026-08-17');
    // The Today pictures are of the earlier page, which Settings brings back ("The week first"). Today's
    // five gets its own pictures from the "Collect visual baselines" workflow once its look is settled.
    localStorage.setItem('cw_home_v1', 'classic');
    localStorage.setItem('cw_frontdoor_v1', JSON.stringify({
      role: 'pgy1', tab: initialTab, viewWeek: 1,
    }));
    localStorage.setItem('cw_progress_v1', JSON.stringify({
      'orientation.md': { done: true, at: '2026-08-17' },
    }));
    localStorage.setItem('cw_theme', 'light');
  }, { initialTab: tab });
}

// The fixture rewrote the shell (its inlined manifest and topic_meta) and the fetched ledger.
// Without this, renaming an inlined registry or moving the ledger would silently stop the pin
// and the baselines would read live state again.
async function expectGovernancePinned(page) {
  await expect.poll(() => governancePinState(page).ledgers).toBeGreaterThan(0);
  const state = governancePinState(page);
  expect(state.error).toBeNull();
  expect(state.shells).toBeGreaterThan(0);
}

async function waitForStableFrontDoor(page, surface) {
  await expect(page.locator(surface)).toBeVisible();
  await expectGovernancePinned(page);
  await expect(page.locator('.fd-fallback[role="alert"]')).toHaveCount(0);
  await page.evaluate(() => document.fonts && document.fonts.ready);
}

async function waitForStableReader(page) {
  await waitForStableFrontDoor(page, '.fd-reader .fd-article__body');
  // The pinned ledger arrived and the reader painted it: exactly the fixture receipt, never a
  // live reviewer, a pending notice, or "Review status unavailable" (a governance FETCH FAILURE,
  // which must never be frozen into a reference image).
  await expect(page.locator('.fd-reader .governance-notice.reviewed-receipt').first())
    .toHaveText(`Reviewed by ${VISUAL_REVIEWER} · ${VISUAL_REVIEWED_AT}`);
  await expect(page.locator('.fd-reader .governance-notice:not(.reviewed-receipt)')).toHaveCount(0);
}

/**
 * One representative page per structural archetype. `page` is a route, `settle`
 * proves the archetype's machinery ran. Adding a route here costs two images.
 */
const READER_ARCHETYPES = [
  {
    slug: 'sections',
    page: 'exp_tx.md',
    title: 'collapsed sections + tables',
    // Chosen over evidence_inpatient.md (14 h2, 21 tables) which exercises the same
    // machinery at four times the byte size: a larger page means more unrelated
    // content churn re-opening this baseline for reasons that have nothing to do
    // with the collapse UI. exp_tx.md is 9 h2 / 1 table / ~4KB, carries no audio,
    // video or iframe, and has not changed since the baseline commit.
    // It must never carry a crisis marker: makeCollapsible() returns early on any
    // body with .crisis-block-hook, so a crisis surface has no .sec-c to settle on.
    // osce.md held this slot until peer-review WP-8 (J3) made it a crisis surface.
    async settle(page) {
      // The collapse pass must have actually run — sections plus its toolbar.
      await expect(page.locator('.fd-reader .sec-c').first()).toBeVisible();
      await expect(page.locator('.fd-reader .sec-toolbar')).toBeVisible();
      // Tables live inside collapsed section bodies, so they are present in the DOM
      // but not visible. Assert on count, never visibility. The screenshot captures
      // the COLLAPSED default, which is what a learner lands on; the last section is
      // force-opened by makeCollapsible and supplies the one expanded body.
      expect(await page.locator('.fd-reader table').count()).toBeGreaterThan(0);
    },
  },
  {
    slug: 'disclosure',
    page: 'week5.md',
    title: 'build-injected disclosure block + its recording',
    // The archetype PR #506 introduced and nothing covered. Week pages have zero h2s,
    // so makeCollapsible never touches them and the <details> is the only disclosure
    // on the page — which is exactly why a regression here would be invisible.
    async settle(page) {
      const block = page.locator('.fd-reader details.pairing-block');
      await expect(block).toHaveCount(1);
      // Baseline the block OPEN. Closed, the screenshot proves only that a summary
      // line exists; open, it covers the rendered Read/Listen/Practice rows, which is
      // the part a build change could actually break.
      await block.evaluate((el) => { el.open = true; });
      // The block's one recording is played by the listening bar (fd_player.js), which swaps the
      // native player for this button. A native player left behind means the bar did not run.
      await expect(block.locator('button.fd-playbtn')).toHaveCount(1);
      await expect(block.locator('audio')).toHaveCount(0);
      expect(await block.locator('a[href^="?page="]').count()).toBeGreaterThan(0);
    },
  },
];

for (const viewport of VIEWPORTS) {
  test.describe(`resident Front Door visual @ ${viewport.label}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test('Today first viewport', async ({ page, baseURL }) => {
      await seedResident(page);
      await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
      await waitForStableFrontDoor(page, '.fd-today');
      await expect(page).toHaveScreenshot(`front-door-today-${viewport.label}.png`);
    });

    test('Reader first viewport', async ({ page, baseURL }) => {
      await seedResident(page, 'library');
      await page.goto(`${baseURL}/?page=t_mood.md`, { waitUntil: 'domcontentloaded' });
      await waitForStableReader(page);
      // The bold-lead guide must have run (see the header): a guide reader, sections
      // opened by promoted leads, and the reading place that lead guides keep.
      await expect(page.locator('.fd-reader--guide')).toBeVisible();
      expect(await page.locator('.fd-article__body .fd-guide-section > .fd-guide-lead').count())
        .toBeGreaterThanOrEqual(4);
      await expect(page.locator('.fd-reader [data-fd-reading-status]')).toHaveCount(1);
      await expect(page).toHaveScreenshot(`front-door-reader-${viewport.label}.png`);
    });

    for (const archetype of READER_ARCHETYPES) {
      test(`Reader archetype — ${archetype.title}`, async ({ page, baseURL }) => {
        await seedResident(page, 'library');
        await page.goto(`${baseURL}/?page=${archetype.page}`, { waitUntil: 'domcontentloaded' });
        await waitForStableReader(page);
        await archetype.settle(page);
        await expect(page).toHaveScreenshot(`reader-${archetype.slug}-${viewport.label}.png`);
      });
    }
  });
}

// Phase 2 extends, rather than replaces, the resident reader/archetype baselines above.
for (const site of ['ms3', 'res']) {
  for (const viewport of VIEWPORTS) {
    test.describe(`Essentials ${site} visual @ ${viewport.label}`, () => {
      test.use({ viewport: { width: viewport.width, height: viewport.height } });
      for (const view of ['kit', 'full', ...(site === 'ms3' ? ['today'] : [])]) {
        test(`${view} first viewport`, async ({ page }) => {
          await pinVisualGovernance(page);
          await page.clock.setFixedTime(FROZEN_NOW);
          await page.addInitScript(role => {
            localStorage.setItem('cw_rotation_start', '2026-08-17');
            localStorage.setItem('cw_home_v1', 'classic'); // the same page as the resident Today picture above
            localStorage.setItem('cw_frontdoor_v1', JSON.stringify({ role, tab: 'today', viewWeek: 1 }));
            localStorage.setItem('cw_theme', 'light');
          }, site === 'ms3' ? 'student' : 'pgy1');
          const base = site === 'ms3' ? process.env.MS3_BASE_URL || 'http://localhost:4200' : process.env.RES_BASE_URL || 'http://localhost:4201';
          await page.goto(`${base}/?tab=${view === 'today' ? 'today' : 'library'}${view === 'full' ? '&library=full' : ''}`);
          await waitForStableFrontDoor(page, view === 'today' ? '.fd-today' : '.fd-library');
          await expect(page.locator('.governance-badge, .fd-kit__pending')).toHaveCount(0);
          if (view !== 'today') await expect(
            view === 'full' ? page.locator('.fd-collink') : essentialsResources(page),
          ).toHaveCount(view === 'full' ? (site === 'ms3' ? 100 : 104) : (site === 'ms3' ? 31 : 35)); // Three Chairs, Safety Events, Restraint and Seclusion, De-escalation Rehearsal, Anxiety in Clinic, and the Family Turn Map each add one Everything tile per edition; MS3 full +1: ms3_book_catalog.md (2026-11-19).
          await expect(page).toHaveScreenshot(`essentials-${site}-${view}-${viewport.label}.png`);
        });
      }
    });
  }
}
