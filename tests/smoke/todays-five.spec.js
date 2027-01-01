/** Today's five on a phone, start to finish: the built page, the real bank and the real record.
 *  Which questions are picked is tests/todays-five.test.mjs (short and empty lists too); the page's
 *  parts are tests/fd-today-five.test.mjs. Nothing here names a question or a patient: what is signed
 *  changes, and with too little signed for full sets these tests say so and skip. */
import { test, expect } from '@playwright/test';
import { audienceOf } from './audience.js';

const NOW = new Date('2099-03-04T08:00:00'); // a Wednesday in the second week of a block
const START = '2099-02-23';
const DAY = 86400000;
test.use({ viewport: { width: 390, height: 664 } });

async function today(page, baseURL, info, store = {}) {
  await page.clock.setFixedTime(NOW);
  await page.addInitScript(([role, start, extra]) => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('cw_rotation_start', start);
    localStorage.setItem('cw_frontdoor_v1', JSON.stringify({ role, tab: 'today' }));
    for (const [key, value] of Object.entries(extra)) localStorage.setItem(key, JSON.stringify(value));
  }, [audienceOf(info.project.name), START, store]);
  await page.goto(`${baseURL}/`);
  await expect(page.locator('.fd-five')).toBeVisible();
}

const signed = async (page, baseURL) => (await (await page.request.get(`${baseURL}/question_bank.json`)).json()).items
  .filter((q) => q.status === 'attested' && !q.retired);
test.beforeEach(async ({ page, baseURL }) => {
  const count = (await signed(page, baseURL)).length;
  test.skip(count < 40, `only ${count} signed questions: the sets are shorter than five`);
});

const stored = (page, key) => page.evaluate((name) => JSON.parse(localStorage.getItem(name) || 'null'), key);
const player = (page) => page.frameLocator('iframe.toolframe');

/* Right answers, read from the same two files the page reads. */
async function answers(page, baseURL) {
  const [bank, feed] = await Promise.all(['question_bank.json', 'pharmacy_public.json'].map(async (file) => (await page.request.get(`${baseURL}/${file}`)).json()));
  const right = new Map(bank.items.map((q) => [q.id, q.options.find((o) => o.c).t]));
  for (const p of feed.patientCards || []) right.set(p.id.split('#')[2], p.options.find((o) => o.answer).name);
  return right;
}

/* Answers the question on screen and says what it was. */
async function answer(page, right, correctly) {
  const record = await stored(page, 'cw_five_v1');
  const { id, why } = record.ids.find((q) => record.got[q.id] === undefined);
  const options = player(page).locator('#optsList .opt');
  await expect(options).not.toHaveCount(0);
  const texts = (await options.allTextContents()).map((text) => text.replace(/^[A-Z]\./, ''));
  const best = texts.indexOf(right.get(id));
  expect(best, `${id}: the right answer is among the options`).toBeGreaterThan(-1);
  await options.nth(correctly ? best : (best + 1) % texts.length).click();
  await expect(player(page).locator('.verdict')).toHaveText(correctly ? /Correct/ : /Incorrect/);
  return { id, why };
}

/* Goes on from an answer. The explanation scrolls into place a moment after the answer appears, so a click
   sent at once can land where the button was. */
async function next(page, shows) {
  const button = player(page).locator('#nextBtn');
  await expect(async () => {
    if (await button.isVisible()) await button.click({ timeout: 1000 });
    await expect(shows).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 15_000 });
}

test('Start is on the first screen, and five taps later the page says so', async ({ page, baseURL }, info) => {
  const ids = (await signed(page, baseURL)).slice(-3).map((q) => q.id);
  const qbank = { at: NOW.getTime(), expiresAt: NOW.getTime() + DAY, queueIds: ids, idx: 1, responses: [{ id: ids[0], correct: true, confidence: 'likely' }] };
  await today(page, baseURL, info, { cw_sess_v1: { v: 1, sessions: { qbank } } });
  const kept = await stored(page, 'cw_sess_v1');
  await expect(page.locator('.fd-homerows .fd-resume'), 'a set that was broken off is in sight, under the card').toBeVisible();
  const start = page.getByRole('button', { name: 'Start', exact: true });
  await expect(start).toBeInViewport({ ratio: 1 });
  const reachable = await start.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.bottom - 4)); });
  expect(reachable, 'the bar at the bottom does not cover it').toBe(true);
  expect(await stored(page, 'cw_five_v1'), 'looking at the page starts nothing').toBeNull();

  await start.click();
  await expect(page).toHaveURL(/\?tool=question-bank-practice\.html&five=1$/);
  await expect(page).toHaveTitle(/Today’s five/);
  const frame = player(page), right = await answers(page, baseURL);
  await expect(frame.getByRole('heading', { name: 'Today’s five' })).toBeVisible();
  await expect(frame.locator('#progLabel')).toHaveText('1 of 5');
  await expect(frame.locator('.conf-btn'), 'one tap answers: no confidence step').toHaveCount(0);
  const asked = [];
  for (let i = 0; i < 5; i++) {
    asked.push(await answer(page, right, i > 1)); // the first two wrong: one of them is a bank question
    await expect(frame.locator('#tier2Sect'), 'and no second question behind it').toHaveCount(0);
    await next(page, i < 4 ? frame.locator('#progLabel').getByText(`${i + 2} of 5`, { exact: true }) : frame.getByText('3 of 5 right.'));
    if (i < 4) await expect(frame.locator('.qcard-stem')).toBeInViewport();
  }
  expect(new Set(asked.map((q) => q.id)).size).toBe(5);

  const bankAnswers = await stored(page, 'cw_qb_v1'), srs = await stored(page, 'cw_srs_v1');
  for (const { id } of asked.filter((q) => q.id.startsWith('qb_'))) {
    const correct = asked.findIndex((q) => q.id === id) > 1;
    expect(bankAnswers[id]).toMatchObject({ confidence: null, correct });
    // The bank's own schedule: a miss is due at once and counted as a lapse, a right answer tomorrow.
    expect(srs.cards[`QB#${id}`], id).toMatchObject({ reps: 1, lapses: correct ? 0 : 1, due: NOW.getTime() + (correct ? DAY : 0) });
  }
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.includes('calib'))), 'an answer with no stated confidence teaches nothing about it').toEqual([]);
  expect(await stored(page, 'cw_sess_v1'), 'an interrupted practice set is still there').toEqual(kept);

  await frame.getByRole('button', { name: 'Back to This week' }).click();
  await expect(page.locator('.fd-five.is-done')).toContainText('Three of five right.');
  await expect(page.locator('.fd-now')).toHaveCount(1);
  if (asked[0].why === 'patient') await expect(page.getByRole('button', { name: /^Bring to rounds A patient you missed/ })).toBeVisible();

  const again = page.getByRole('button', { name: 'Five more' });
  await again.click();
  await expect(frame.locator('#progLabel')).toHaveText('1 of 5');
  const second = (await stored(page, 'cw_five_v1')).ids.map((q) => q.id);
  expect(second.filter((id) => asked.some((q) => q.id === id)), 'nothing answered today comes back today').toEqual([]);
});

test('leaving part way keeps the place, and the next day brings a new set', async ({ page, baseURL }, info) => {
  await today(page, baseURL, info);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const right = await answers(page, baseURL);
  await answer(page, right, true);
  await page.locator('[data-fd-back]').first().click();
  await expect(page.locator('.fd-five')).toContainText('One of five answered.');
  await expect(page.getByRole('button', { name: 'Continue', exact: true }), 'back on the button that opened it').toBeFocused();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(player(page).locator('#progLabel')).toHaveText('2 of 5');
  const before = await stored(page, 'cw_five_v1');

  // Left open overnight: the next visit is the page with the new set, not yesterday's question.
  await page.clock.setFixedTime(new Date(NOW.getTime() + DAY));
  await page.goto(`${baseURL}/`);
  await expect(page.locator('.fd-five')).toContainText('About five minutes.');
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(player(page).locator('#progLabel')).toHaveText('1 of 5');
  expect((await stored(page, 'cw_five_v1')).day).toBe(before.day + 1);
});

test('a link straight to the five makes its own set', async ({ page, baseURL }, info) => {
  await page.clock.setFixedTime(NOW);
  await page.goto(`${baseURL}/?tool=question-bank-practice.html&five=1`);
  await expect(player(page).locator('#progLabel')).toHaveText('1 of 5');
  await expect(player(page).locator('#optsList .opt')).not.toHaveCount(0);
  expect((await stored(page, 'cw_five_v1')).ids).toHaveLength(5);
  // The bank itself, opened next, is the bank: the day's set does not follow.
  await page.goto(`${baseURL}/?tool=question-bank-practice.html`);
  await expect(player(page).getByRole('button', { name: 'Start practice' })).toBeVisible();
  void info;
});

test('a question that is no longer signed is not asked, whatever the set says', async ({ page, baseURL }, info) => {
  await today(page, baseURL, info);
  let pulled = '';
  await page.route('**/question_bank.json', async (route) => {
    const bank = await (await route.fetch()).json();
    pulled ||= (await stored(page, 'cw_five_v1')).ids.find((q) => q.id.startsWith('qb_')).id;
    bank.items.find((q) => q.id === pulled).status = 'draft';
    await route.fulfill({ json: bank });
  });
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(player(page).locator('#progLabel')).toHaveText('1 of 4');
  expect((await stored(page, 'cw_five_v1')).ids.map((q) => q.id)).not.toContain(pulled);
});

test('one setting brings the earlier page back, and it stays', async ({ page, baseURL }, info) => {
  await today(page, baseURL, info);
  const choose = async (name) => {
    await page.locator('[data-fd-settings]:visible').first().click();
    const choice = page.getByRole('group', { name: 'What Today opens on' }).getByRole('button', { name });
    await choice.click();
    await expect(choice).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.fd-sheet [data-fd-close-sheet]').first().click();
  };
  await choose('The week first');
  await expect(page.locator('.fd-five')).toHaveCount(0);
  await expect(page.locator('.fd-today__h1')).toBeVisible();
  await page.reload();
  await expect(page.locator('.fd-today__h1')).toBeVisible();
  await choose('Today’s five');
  await expect(page.locator('.fd-five')).toBeVisible();
});

test('the plan is one row: it opens the placement, then says what to start with, and Back returns here', async ({ page, baseURL }, info) => {
  await today(page, baseURL, info);
  const row = page.locator('.fd-homerow[data-fd-progress="plan"]');
  await expect(row).toContainText('Build my plan');
  await row.click();
  await expect(page).toHaveURL(/\?page=__progress__$/);
  const pool = (await (await page.request.get(`${baseURL}/pretest_pool.json`)).json()).items;
  for (let i = 0; i < pool.length; i++) await page.locator(`.pt-opt[data-qi="${i}"][data-key="${pool[i].options.find((o) => !o.c).key}"]`).click();
  await page.locator('[data-pt="submit"]').click();
  await expect(page.locator('#ptRoot .fd-planarea.is-start li').first()).toBeVisible();
  await page.goBack();
  await expect(page.locator('.fd-five'), 'Back is the page with the five').toBeVisible();
  await expect(row).toContainText('Your focus this week');
  await expect(row, 'every answer was wrong, so this week has somewhere to start').not.toContainText(/no answers yet|Nothing is flagged/);
  await row.click();
  await expect(page.locator('#planRoot')).toBeVisible();
});

test('the first screen offers 14 things to tap or fewer, and the rest is two taps away', async ({ page, baseURL }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await today(page, baseURL, info);
  // What a thumb on its middle would hit, the bars at the top and bottom included.
  const choices = await page.locator('button,a[href],summary,input,select').evaluateAll((all) => all.filter((el) => {
    const box = el.getBoundingClientRect(), hit = box.width && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return !!hit && el.contains(hit);
  }).map((el) => (el.getAttribute('aria-label') || el.textContent).trim().slice(0, 40)));
  expect(choices.length, choices.join(' | ')).toBeLessThanOrEqual(14);

  const week = page.locator('.fd-homefold').filter({ hasText: 'This week:' }), more = page.locator('.fd-homefold').last();
  await expect(page.locator('.fd-thread')).toBeHidden();
  await week.locator('summary').first().click();
  await expect(page.locator('.fd-thread')).toBeVisible();
  await expect(week.locator('.fd-list')).toBeVisible();
  await more.locator('summary').first().click();
  await expect(more.locator('[data-today-planner-toggle]')).toBeVisible();
  // A redraw (here, opening the study planner) leaves both folds as they were.
  await more.locator('[data-today-planner-toggle]').click();
  await expect(page.locator('.fd-thread')).toBeVisible();
  await expect(more.locator('[data-block-minutes]').first()).toBeVisible();
});
