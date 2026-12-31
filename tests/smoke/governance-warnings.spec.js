import { test, expect } from '@playwright/test';
import { requestGetWithRetry } from './net-resilience.js';

// Risk-aware review status against the final built Front Door. Route-level notices still use the
// full governance ledger; Library and Search use the compact build-projected triplet. Targets are
// selected only from the rendered Library intersection so the test never chooses an intentionally
// unplaced nav-only route and then mistakes that absence for a governance regression.

function flattenNav(nav) {
  const out = [];
  for (const section of nav) {
    for (const item of (section.items || [])) out.push(item);
  }
  return out;
}

async function loadNavItems(request, baseURL) {
  const res = await requestGetWithRetry(request, `${baseURL}/nav.json`);
  const nav = await res.json();
  return flattenNav(nav);
}

// The safety-kit protocol refs, read from the curriculum the built shell embeds. Search routes a
// kit ref to its protocol (a data-fd-safety result), never to a plain page row, so a test about
// page rows must not pick one -- and whether a kit page is pending is the faculty's queue, not
// the code: re-attesting or drifting a protocol must not decide what this test checks.
async function safetyKitRefs(request, baseURL) {
  const body = await (await requestGetWithRetry(request, `${baseURL}/`)).text();
  const prefix = 'var FD_CURRICULUM=';
  const start = body.indexOf(prefix);
  const end = start < 0 ? -1 : body.indexOf(';\n', start);
  if (start < 0 || end < 0) throw new Error('FD_CURRICULUM is missing from the served shell');
  const curriculum = JSON.parse(body.slice(start + prefix.length, end));
  return new Set((curriculum.safetyKit || []).map((entry) => entry.ref));
}

async function seedCompleteSetup(page) {
  await page.addInitScript(() => {
    localStorage.setItem('cw_rotation_start', '2026-08-17');
    localStorage.setItem('cw_frontdoor_v1', JSON.stringify({
      role: 'staff', tab: 'library', viewWeek: 1,
    }));
  });
}

async function loadPlacedNavItems(page, request, baseURL) {
  await seedCompleteSetup(page);
  await page.goto(`${baseURL}/?tab=library`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-fd-library-view="full"]').click();
  const placed = new Set(await page.locator('.fd-collink[data-fd-open]').evaluateAll(controls => (
    controls.map(control => control.getAttribute('data-fd-open'))
  )));
  return (await loadNavItems(request, baseURL)).filter(item => placed.has(item.f));
}

function findItem(items, predicate, description) {
  const item = items.find(predicate);
  // Which governance states have a *placed* example is a property of current content, not of
  // the code: the Library is a curated allowlist (curriculum.json -> libraryColumns), and
  // attesting the last placed item in a state empties the set. #380 hit this as a hard throw;
  // the 2026-08-27 unstranding (interaction-cards attested — then the MS3 Library's only
  // placed pending item) made an empty state a legitimate steady state, so an empty state now
  // SKIPS, visibly, instead of failing. The state branches themselves stay pinned against a
  // synthetic ledger by tests/surface-governance-ui.test.mjs, and each audience project still
  // runs every test its own content can exercise (nav-res covers pending-high via the rp-*
  // draft tools while they remain pending).
  test.skip(!item,
    `no placed nav item is currently "${description}" — no placed item is in that governance `
    + 'state right now; check reviewed.json against curriculum.json libraryColumns');
  return item;
}

test.describe('risk-aware review status (shared shell)', () => {
  test('pending high-risk Library item shows one alert and focuses it after a normal route change', async ({
    page, request, baseURL,
  }) => {
    const items = await loadPlacedNavItems(page, request, baseURL);
    const target = findItem(
      items,
      (it) => it.governance && it.governance.status === 'pending' && it.governance.riskLevel === 'high',
      'pending high-risk Library item',
    );
    const url = target.k === 'tool'
      ? `${baseURL}/?tool=${encodeURIComponent(target.f)}`
      : `${baseURL}/?page=${encodeURIComponent(target.f)}`;

    await page.goto(url, { waitUntil: 'domcontentloaded' });

    const alert = page.locator('.fd-reader .governance-notice.pending-high');
    await expect(alert).toHaveCount(1);
    await expect(alert).toContainText('Pending faculty review');
    await expect(alert).toBeFocused();
  });

  test('pending high-risk tool embedded in the shell shows exactly one visible alert', async ({
    page, request, baseURL,
  }) => {
    const items = await loadPlacedNavItems(page, request, baseURL);
    const target = findItem(
      items,
      (it) => it.k === 'tool' && it.governance && it.governance.status === 'pending' && it.governance.riskLevel === 'high',
      'pending high-risk tool',
    );

    await page.goto(`${baseURL}/?tool=${encodeURIComponent(target.f)}`, { waitUntil: 'domcontentloaded' });

    await expect(page.locator('.fd-reader .governance-notice.pending-high')).toBeVisible();
    const frame = page.frameLocator('.toolframe');
    await expect(frame.locator('.surface-governance-direct')).toBeHidden();
    await expect(page.locator('.governance-notice.pending-high:visible')).toHaveCount(1);

    const src = await page.locator('.toolframe').getAttribute('src');
    expect(src || '').toMatch(/[?&]governed=1(&|$)/);
  });

  test('the same tool visited directly (not embedded) shows its own internal alert', async ({
    page, request, baseURL,
  }) => {
    const items = await loadPlacedNavItems(page, request, baseURL);
    const target = findItem(
      items,
      (it) => it.k === 'tool' && it.governance && it.governance.status === 'pending' && it.governance.riskLevel === 'high',
      'pending high-risk tool',
    );

    await page.goto(`${baseURL}/tools/${target.f}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.surface-governance-pending-high')).toBeVisible();
    await expect(page.locator('.surface-governance-direct:visible')).toHaveCount(1);
  });

  // axe `region` (moderate), found by the 2026-10-07 axe run: the injected status block is the
  // first child of <body>, outside the tool's own <main>, so on every directly-opened tool it was
  // content outside all landmarks. role="status"/"alert" are not landmarks. This asserts what that
  // rule checks, for the injected block only: it sits in exactly one named region landmark, and
  // the governed embed hides that landmark with the block. Receipt and pending are both covered
  // because they are separate markup branches; the receipt is the one on almost every tool.
  test('the directly-opened status block, receipt or pending, sits inside a named landmark', async ({
    page, request, baseURL,
  }, testInfo) => {
    const tools = (await loadNavItems(request, baseURL)).filter((it) => it.k === 'tool' && it.governance);
    const pick = (status) => [...tools].sort((a, b) => a.f.localeCompare(b.f))
      .find((it) => it.governance.status === status);
    const targets = [pick('reviewed'), pick('pending')].filter(Boolean);
    testInfo.annotations.push({ type: 'direct-status-landmark', description: targets.map((it) => it.f).join(', ') });
    expect(targets.length, 'at least one directly-openable tool carries a status block').toBeGreaterThan(0);
    const LANDMARK = 'main,header,footer,nav,aside,section[aria-label],section[aria-labelledby],'
      + '[role="main"],[role="banner"],[role="contentinfo"],[role="navigation"],'
      + '[role="complementary"],[role="search"],[role="form"],[role="region"][aria-label],'
      + '[role="region"][aria-labelledby]';

    for (const target of targets) {
      await page.goto(`${baseURL}/tools/${target.f}`, { waitUntil: 'domcontentloaded' });
      const region = page.getByRole('region', { name: 'Faculty review status', exact: true });
      await expect(region, target.f).toHaveCount(1);
      await expect(region.locator('.surface-governance-direct'), target.f).toBeVisible();
      const orphans = await page.locator('.surface-governance-direct').evaluate((block, selector) => (
        [block, ...block.querySelectorAll('*')].filter((el) => !el.closest(selector)).map((el) => el.tagName)
      ), LANDMARK);
      expect(orphans, `${target.f}: status content outside every landmark`).toEqual([]);

      await page.goto(`${baseURL}/?tool=${encodeURIComponent(target.f)}`, { waitUntil: 'domcontentloaded' });
      const frame = page.frameLocator('.toolframe');
      await expect(frame.locator('.surface-governance-region'), target.f).toHaveCount(1);
      await expect(frame.locator('.surface-governance-region'), target.f).toBeHidden();
      await expect(frame.getByRole('region', { name: 'Faculty review status' }), target.f).toHaveCount(0);
    }
  });

  // How many pending moderate/low items this test actually loads. It used to visit EVERY one,
  // which was affordable while the ledger held a handful — and stopped being affordable the moment
  // drift projection landed: 70 (ms3) / 76 (res) placed items today, each a full page.goto inside
  // one 60s test, in CANARY_SHARED_SPECS. The property under test is per-item and identical for
  // every item, so a bounded deterministic sample buys the same signal at a fixed cost; the total
  // is annotated so a reader never mistakes the sample for the population.
  const COMPACT_SAMPLE = 8;

  // Asserts over a deterministic sample of placed pending/non-high items rather than one
  // arbitrary find(), so the test does not depend on one item keeping its status. When the set
  // is empty the end-to-end wiring simply has no live example to exercise; the branch itself
  // stays pinned by tests/surface-governance-ui.test.mjs, which renders a synthetic
  // pending/moderate ledger and asserts the compact markup directly. Skipping is visible in the
  // report and annotated with the count; throwing read as a governance regression and was not.
  test('every pending moderate/low item shows a compact status, never an alert', async ({
    page, request, baseURL,
  }, testInfo) => {
    const items = await loadPlacedNavItems(page, request, baseURL);
    const targets = items.filter(
      (it) => it.governance && it.governance.status === 'pending' && it.governance.riskLevel !== 'high',
    );
    // Sorted before slicing: nav order is a build artefact, so an unsorted head would silently
    // change which items are covered whenever a section moves.
    const sample = [...targets].sort((a, b) => a.f.localeCompare(b.f)).slice(0, COMPACT_SAMPLE);
    testInfo.annotations.push({
      type: 'placed-pending-non-high',
      description: `${targets.length} placed item(s); asserting ${sample.length}: `
        + `${sample.map((it) => it.f).join(', ') || 'none'}`,
    });
    test.skip(
      targets.length === 0,
      'no placed item is pending at moderate/low risk in the current ledger — the compact branch '
      + 'is pinned by tests/surface-governance-ui.test.mjs',
    );

    for (const target of sample) {
      const url = target.k === 'tool'
        ? `${baseURL}/?tool=${encodeURIComponent(target.f)}`
        : `${baseURL}/?page=${encodeURIComponent(target.f)}`;

      await page.goto(url, { waitUntil: 'domcontentloaded' });

      await expect(page.locator('.fd-reader .governance-notice.pending-compact')).toBeVisible();
      await expect(page.locator('.fd-reader .governance-notice.pending-high')).toHaveCount(0);
    }
  });

  test('reviewed item shows a reviewer/date receipt', async ({ page, request, baseURL }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    const items = await loadPlacedNavItems(page, request, baseURL);
    const target = findItem(
      items,
      (it) => it.k === 'md' && it.governance && it.governance.status === 'reviewed',
      'reviewed page',
    );

    await page.goto(`${baseURL}/?page=${encodeURIComponent(target.f)}`, { waitUntil: 'domcontentloaded' });

    const receipt = page.locator('.fd-reader .governance-notice.reviewed-receipt');
    await expect(receipt).toContainText(/Reviewed by .+ · \d{4}-\d{2}-\d{2}/);
    const date = receipt.locator('time');
    await expect(date).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}$/);
    expect(await date.evaluate(element => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getClientRects().length;
    })).toBe(1);
  });

  test('an aborted governance.json request stays usable and never implies review', async ({
    page, request, baseURL,
  }) => {
    await seedCompleteSetup(page);
    const items = await loadNavItems(request, baseURL);
    const target = findItem(items, (it) => it.k === 'md', 'any page');

    await page.route('**/governance.json', (route) => route.abort());
    await page.goto(`${baseURL}/?page=${encodeURIComponent(target.f)}`, { waitUntil: 'domcontentloaded' });

    const notice = page.locator('.fd-reader .governance-notice.unavailable');
    await expect(notice).toHaveText('Review status unavailable—verify with faculty');
    await expect(page.locator('.governance-notice.reviewed-receipt')).toHaveCount(0);
    await expect(page.locator('#content h1')).toBeVisible();
  });

  test('pending nav and search rows expose accessible status text, not color alone', async ({
    page, request, baseURL,
  }) => {
    const items = await loadPlacedNavItems(page, request, baseURL);
    const kit = await safetyKitRefs(request, baseURL);
    const target = findItem(
      items,
      (it) => it.governance && it.governance.status === 'pending' && !kit.has(it.f),
      'any pending page that search lists as a page row (not a safety-kit protocol)',
    );
    const label = target.governance.riskLevel === 'high' ? 'Pending review · High risk' : 'Pending review';

    const libraryBadge = page.locator(
      `.fd-collink[data-fd-open="${target.f}"] .governance-badge`,
    );
    await expect(libraryBadge).toHaveText(label);
    await expect(libraryBadge).toHaveAttribute('aria-label', label);

    await page.locator('.fd-header .fd-searchbtn[data-fd-search]').click();
    await page.locator('.fd-searchpanel__input').fill(target.f);
    // The target's own row, not "the only row". Which page heads the pending queue is the
    // faculty's state, and a file-name query may list a sibling beside it: maine_law.md also
    // lists the Maine Law Navigator tool, so "exactly one result" went red the first time the
    // Maine Law page was the target (#1335) while both rows carried the correct badge.
    const targetResult = page.locator(`.fd-result[data-fd-open="${target.f}"]`);
    await expect(targetResult).toHaveCount(1);
    const resultBadge = page.locator(
      `.fd-result[data-fd-open="${target.f}"] .governance-badge`,
    );
    await expect(resultBadge).toHaveText(label);
    await expect(resultBadge).toHaveAttribute('aria-label', label);
  });
});
