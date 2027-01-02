import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// The rendered pharmacy page never shows a drug whose faculty review is invalid.
// The build ships only valid reviews (build_pharmacy_public.py); these checks prove the page
// also refuses a feed that was tampered with after the build, and shows nothing rather than
// something unchecked.

test.beforeEach(async ({ page }) => {
  // Every page load starts with an empty schedule, unless the test asks to keep the one it made.
  await page.addInitScript(() => { if (sessionStorage.getItem('keep-schedule') !== '1') window.localStorage.removeItem('cw_srs_v1'); });
});

async function feed(request, baseURL) {
  const res = await request.get(`${baseURL}/pharmacy_public.json`);
  expect(res.ok()).toBe(true);
  return res.json();
}

test('lists exactly the reviewed drugs in the shipped feed, each with its review stamp', async ({ page, request, baseURL }) => {
  const data = await feed(request, baseURL);
  expect(data.agents.length).toBeGreaterThan(0);
  await page.goto(`${baseURL}/tools/pharmacy.html`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('button.drug')).toHaveCount(data.agents.length);
  const first = data.agents[0];
  await page.locator(`#drug-${first.id}`).click();
  await expect(page.locator('.stamp')).toHaveText(
    `Faculty-reviewed by ${first.review.reviewer} · ${first.review.lastReviewed}`);
  const raw = JSON.stringify(data);
  expect(raw).not.toMatch(/reviewedFieldsHash|retrievalHash|provenance/);
});

for (const [label, tamper] of [
  ['a drug with no faculty review', (d) => { const x = { ...d.agents[0], id: 'unreviewed', generic: 'Unreviewedine' }; delete x.review; d.agents.push(x); }],
  ['a card for a drug that is not shown', (d) => { d.cards.push({ ...d.cards[0], id: 'RX#ghost#boxed', drug: 'ghost' }); }],
]) {
  test(`a tampered feed with ${label} shows nothing at all`, async ({ page, request, baseURL }) => {
    const data = await feed(request, baseURL);
    tamper(data);
    await page.route('**/pharmacy_public.json', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) }));
    await page.goto(`${baseURL}/tools/pharmacy.html`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#status')).toContainText('could not be loaded');
    await expect(page.locator('button.drug')).toHaveCount(0);
    await expect(page.getByText('Unreviewedine')).toHaveCount(0);
  });
}

test('quiz grades write RX# cards to the shared store, and nothing else', async ({ page, request, baseURL }) => {
  const data = await feed(request, baseURL);
  const drug = data.agents.find((a) => data.cards.some((c) => c.drug === a.id));
  await page.goto(`${baseURL}/tools/pharmacy.html#${drug.id}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^Quiz me on / }).click();
  await page.getByRole('button', { name: 'Show answer' }).click();
  await page.getByRole('button', { name: 'Good', exact: true }).click();
  const srs = await page.evaluate(() => JSON.parse(window.localStorage.getItem('cw_srs_v1') || '{}'));
  const ids = Object.keys(srs.cards || {});
  expect(ids).toHaveLength(1);
  expect(ids[0]).toMatch(new RegExp(`^RX#${drug.id}#`));
  expect(srs.cards[ids[0]].due).toBeGreaterThan(Date.now());
  expect((srs.stats || {}).totalReviews || 0).toBe(0);
});

// Re-rendering the depth/family controls must not discard an in-progress quiz or
// strand keyboard users on the document body.
test('depth and family toggles preserve the current revealed quiz card and focus', async ({ page, request, baseURL }) => {
  const data = await feed(request, baseURL);
  const drug = data.agents.find((a) => data.cards.filter((c) => c.drug === a.id).length > 1);
  await page.goto(`${baseURL}/tools/pharmacy.html#${drug.id}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: /^Quiz me on / }).click();
  await page.getByRole('button', { name: 'Show answer' }).click();
  await page.getByRole('button', { name: 'Good', exact: true }).click();
  await page.getByRole('button', { name: 'Show answer' }).click();
  const quiz = await page.locator('#quiz').textContent();
  expect(quiz).toContain('Card 2 of');
  const saved = await page.evaluate(() => localStorage.getItem('cw_srs_v1'));
  for (const control of [page.getByRole('button', { name: /^Resident depth:/ }),
    page.getByRole('button', { name: 'How would you explain this to a family?' })]) {
    await control.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#quiz')).toHaveText(quiz);
    await expect(control).toBeFocused();
    await expect(control).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => localStorage.getItem('cw_srs_v1'))).toBe(saved);
    await page.keyboard.press('Space');
    await expect(control).toBeFocused();
    await expect(control).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#quiz')).toHaveText(quiz);
  }
});

// "Who can't have this?" is offered only for cards that ship, and how many ship is up to faculty
// review, so these tests hand the page two cases' worth of stamped cards.
const DAILY_PATIENTS = fileURLToPath(new URL('../../13_Faculty_Resources/_automation/site_build/daily_patients.py', import.meta.url));
const RECORDS = JSON.parse(readFileSync(new URL('../../pharmacy.json', import.meta.url), 'utf8')).records;
// What the drills leave on the device: the ids they scheduled for Daily Review.
const scheduled = (page) => page.evaluate(() => Object.keys((JSON.parse(localStorage.getItem('cw_srs_v1') || '{}')).cards || {}));
// A stand-in carries its own stamp, so these tests hold even when no card is signed.
const STAMP = { reviewer: 'Faculty reviewer', lastReviewed: '2026-08-01' };
async function withCards(page, data, ids) {
  for (const id of ids) {
    if (data.agents.some((a) => a.id === id)) continue;
    const r = RECORDS.find((x) => x.id === id);
    data.agents.push({ ...r, ...data.agents[0], review: STAMP, id, generic: r.generic, contraindications: r.contraindications, monitoring: r.monitoring });
  }
  data.agents = data.agents.filter((a) => ids.includes(a.id));
  data.cards = data.cards.filter((c) => ids.includes(c.drug));
  data.patientCards = []; // the built ones name drugs this test may have taken out
  await page.route('**/pharmacy_public.json', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) }));
}

test('rule-out drill: picks, shows the label line, keeps focus, and schedules only a miss', async ({ page, request, baseURL }) => {
  const data = await feed(request, baseURL);
  await withCards(page, data, ['quetiapine', 'olanzapine', 'lithium', 'valproate', 'sertraline', 'mirtazapine', 'escitalopram', 'nortriptyline']);
  await page.goto(`${baseURL}/tools/pharmacy.html`, { waitUntil: 'domcontentloaded' });
  const drill = page.locator('#ruleout');
  await expect(drill).toContainText('2 patients so far');
  await page.locator('#rule-start').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#rulehead')).toBeFocused();
  let missed = '';
  const answers = [[/cirrhosis/, 'divalproex sodium (valproate)', 'Liver disease or significant liver dysfunction'],
    [/heart attack/, 'nortriptyline', 'Recovery from a recent heart attack']];
  for (const n of [0, 1]) {
    await expect(drill).toContainText(`Patient ${n + 1} of 2`);
    const patient = await page.locator('#rulepatient').textContent();
    const [, answer, line] = answers.find(([re]) => re.test(patient));
    if (n === 1) missed = /cirrhosis/.test(patient) ? 'RX#valproate#patient-cirrhosis-mania' : 'RX#nortriptyline#patient-heart-attack-depression';
    const options = drill.locator('.rule__opt');
    await expect(options).toHaveCount(4);
    // Right on the first patient, wrong on the second.
    const names = await options.allTextContents();
    const pick = n === 0 ? names.indexOf(answer) : names.findIndex((x) => x !== answer);
    await options.nth(pick).focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#ruleres')).toBeFocused();
    await expect(page.locator('#ruleres')).toContainText(n === 0 ? `Yes, ${answer}.` : `Not that one. It is ${answer}.`);
    await expect(page.locator('#ruleres')).toContainText(line);
    await expect(drill.locator('.rule__opt--out')).toContainText(`${answer}Ruled out by its label`);
    await expect(drill.locator('.rule__opt:enabled')).toHaveCount(0);
    await drill.getByRole('button', { name: n === 0 ? 'Next patient' : 'Finish' }).click();
    await expect(page.locator('#rulehead')).toBeFocused();
  }
  await expect(drill).toContainText('You found 1 of 2.');
  expect(await scheduled(page)).toEqual([missed]);
  await drill.getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('#rule-start')).toBeFocused();
});

test('rule-out drill: opens the answer card, and is absent when no case has four shown cards', async ({ page, request, baseURL }) => {
  const data = await feed(request, baseURL);
  await withCards(page, data, ['quetiapine', 'olanzapine', 'lithium', 'valproate']);
  await page.goto(`${baseURL}/tools/pharmacy.html`, { waitUntil: 'domcontentloaded' });
  await page.locator('#rule-start').click();
  await page.locator('.rule__opt').first().click();
  await page.getByRole('button', { name: /^Open the divalproex sodium/ }).click();
  await expect(page.locator('#dname')).toHaveText('divalproex sodium (valproate)');
  await expect(page.locator('#dname')).toBeFocused();
  await page.unroute('**/pharmacy_public.json');
  await withCards(page, data, ['quetiapine', 'olanzapine', 'lithium']);
  await page.goto(`${baseURL}/tools/pharmacy.html?again=1`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('button.drug')).toHaveCount(3);
  await expect(page.locator('#ruleout')).toBeEmpty();
});

test('check-first drill: one signed card is enough, and it runs beside the other drill', async ({ page, request, baseURL }) => {
  const data = await feed(request, baseURL);
  await withCards(page, data, ['quetiapine', 'olanzapine', 'lithium', 'valproate']);
  await page.goto(`${baseURL}/tools/pharmacy.html`, { waitUntil: 'domcontentloaded' });
  const drill = page.locator('#checkfirst');
  await expect(drill).toContainText('3 patients so far');
  await page.locator('#first-start').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#firsthead')).toBeFocused();
  let missed = '';
  const answers = { lithium: ['Thyroid test (TSH)', 'TSH'], olanzapine: ['Fasting glucose or A1c', 'Fasting glucose or A1c'],
    valproate: ['Platelet count', 'CBC with platelets'] };
  for (const n of [1, 2, 3]) {
    await expect(drill).toContainText(`Patient ${n} of 3`);
    const patient = await page.locator('#firstpatient').textContent();
    const [name, line] = answers[Object.keys(answers).find((drug) => patient.includes(drug))];
    const names = await drill.locator('.rule__opt').allTextContents();
    if (n === 2) missed = `RX#${patient.match(/lithium|olanzapine|valproate/)[0]}#patient-${{ lithium: 'lithium-tsh', olanzapine: 'olanzapine-glucose', valproate: 'valproate-platelets' }[patient.match(/lithium|olanzapine|valproate/)[0]]}`;
    await drill.locator('.rule__opt').nth(n === 2 ? names.findIndex((x) => x !== name) : names.indexOf(name)).click();
    await expect(page.locator('#firstres')).toBeFocused();
    await expect(page.locator('#firstres')).toContainText(n === 2 ? `Not that one. It is: ${name}.` : 'Yes.');
    await expect(page.locator('#firstres')).toContainText(line);
    await expect(drill.getByText('This patient comes back in Daily Review.')).toHaveCount(n === 2 ? 1 : 0);
    // The other drill keeps its own place.
    await expect(page.locator('#rule-start')).toBeVisible();
    await drill.getByRole('button', { name: n === 3 ? 'Finish' : 'Next patient' }).click();
  }
  await expect(drill).toContainText('You found 2 of 3.');
  expect(await scheduled(page)).toEqual([missed]);
});

test('check-first drill: one signed card alone gives one patient, answered to the end', async ({ page, request, baseURL }) => {
  await withCards(page, await feed(request, baseURL), ['lithium']);
  await page.goto(`${baseURL}/tools/pharmacy.html`, { waitUntil: 'domcontentloaded' });
  const drill = page.locator('#checkfirst');
  await expect(page.locator('#ruleout')).toBeEmpty();
  await page.locator('#first-start').click();
  await expect(drill).toContainText('Patient 1 of 1');
  await drill.getByRole('button', { name: 'Thyroid test (TSH)' }).click();
  await drill.getByRole('button', { name: 'Finish' }).click();
  await expect(drill).toContainText('You found 1 of 1.');
});

test('a missed patient comes back in Daily Review as the same choice, and only after the miss', async ({ page, request, baseURL }, testInfo) => {
  const data = await feed(request, baseURL);
  const id = 'RX#lithium#patient-lithium-tsh';
  await withCards(page, data, ['lithium']);
  // The patient cards come from the build's own step. Daily Review opens the medication file only if it
  // is the one the build published, so this feed needs its own fingerprint on that page.
  const file = testInfo.outputPath('feed.json');
  writeFileSync(file, JSON.stringify(data));
  const body = execFileSync('python3', [DAILY_PATIENTS, '--feed', file, '--shipped'], { encoding: 'utf8' });
  await page.unroute('**/pharmacy_public.json');
  await page.route('**/pharmacy_public.json', (route) => route.fulfill({ status: 200, contentType: 'application/json', body }));
  await page.route('**/tools/review.html', async (route) => {
    const response = await route.fetch();
    const html = (await response.text()).replace(/("pharmacy":")[0-9a-f]{64}/, `$1${createHash('sha256').update(body).digest('hex')}`);
    await route.fulfill({ response, body: html });
  });
  await page.goto(`${baseURL}/tools/review.html`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#root')).not.toBeEmpty();
  await expect(page.getByRole('button', { name: /^All due/ })).toHaveText('All due · 0');
  await expect(page.getByRole('region', { name: 'Bring to rounds' })).toHaveCount(0);
  await page.goto(`${baseURL}/tools/pharmacy.html?patient=lithium-tsh`, { waitUntil: 'domcontentloaded' });
  const patient = await page.locator('#firstpatient').textContent();
  const question = await page.locator('#firstask').textContent();
  const choices = (await page.locator('#checkfirst .rule__opt').allTextContents()).sort();
  await page.locator('#checkfirst .rule__opt', { hasText: 'Liver tests' }).click();
  expect(await scheduled(page)).toEqual([id]);
  await page.evaluate(() => sessionStorage.setItem('keep-schedule', '1'));
  await page.goto(`${baseURL}/tools/review.html`, { waitUntil: 'domcontentloaded' });
  // Until it is passed, the dashboard lists it to bring to rounds, with the answer out of sight.
  const rounds = page.getByRole('region', { name: 'Bring to rounds' });
  await expect(rounds.locator('li')).toHaveCount(1);
  for (const line of [patient, question, ...choices]) await expect(rounds.getByText(line).first()).toBeVisible();
  await expect(rounds.getByText('Before the first dose: TSH')).toBeHidden();
  await rounds.getByText('Show the answer').click();
  await expect(rounds.getByText('Before the first dose: TSH')).toBeVisible();
  await page.getByRole('button', { name: 'All due · 1' }).click();
  await page.getByRole('button', { name: /^Review all/ }).click();
  await expect(page.getByText(patient)).toBeVisible();
  await expect(page.getByText(question)).toBeVisible();
  for (const choice of choices) await expect(page.getByRole('button', { name: choice })).toBeVisible();
  // Missed again: the card's line is shown, not only that the pick was wrong.
  await page.getByRole('button', { name: 'Liver tests' }).click();
  await expect(page.getByText('Before the first dose: TSH').first()).toBeVisible();
  await page.getByRole('button', { name: /^Again/ }).click();
  await page.getByRole('button', { name: 'Thyroid test (TSH)' }).click();
  await page.getByRole('button', { name: /^Good/ }).click();
  await page.getByRole('button', { name: 'Back to dashboard' }).click();
  await expect(page.getByRole('button', { name: 'All due · 0' })).toBeVisible();
  await expect(rounds).toHaveCount(0);
});

test('the two drills keep their own place while both are open', async ({ page, request, baseURL }) => {
  const data = await feed(request, baseURL);
  await withCards(page, data, ['quetiapine', 'olanzapine', 'lithium', 'valproate', 'sertraline', 'mirtazapine', 'escitalopram', 'nortriptyline']);
  await page.goto(`${baseURL}/tools/pharmacy.html`, { waitUntil: 'domcontentloaded' });
  const [rule, first] = [page.locator('#ruleout'), page.locator('#checkfirst')];
  await page.locator('#rule-start').click();
  await rule.locator('.rule__opt').first().click();
  await rule.getByRole('button', { name: 'Next patient' }).click();
  const held = await rule.innerText();
  expect(held).toContain('Patient 2 of');
  await page.locator('#first-start').click();
  await first.locator('.rule__opt').first().click();
  await first.getByRole('button', { name: 'Next patient' }).click();
  await expect(first).toContainText('Patient 2 of');
  expect(await rule.innerText()).toBe(held);
});

test('a patient link opens its own drill on that patient, and an unknown one changes nothing', async ({ page, request, baseURL }) => {
  const data = await feed(request, baseURL);
  await withCards(page, data, ['quetiapine', 'olanzapine', 'lithium', 'valproate']);
  await page.goto(`${baseURL}/tools/pharmacy.html?patient=olanzapine-glucose`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#firstpatient')).toContainText('about to start olanzapine');
  await expect(page.locator('#firsthead')).toBeFocused();
  await expect(page.locator('#rule-start')).toBeVisible();
  await page.goto(`${baseURL}/tools/pharmacy.html?patient=cirrhosis-mania`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#rulepatient')).toContainText('cirrhosis');
  await expect(page.locator('#rulehead')).toBeFocused();
  await expect(page.locator('#first-start')).toBeVisible();
  await page.goto(`${baseURL}/tools/pharmacy.html?patient=no-such-patient`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#first-start')).toBeVisible();
  await expect(page.locator('#rule-start')).toBeVisible();
});

test('the built home page lists exactly the patients the medication page offers', async ({ page, request, baseURL }) => {
  // Nothing is pinned here: whatever is signed today, the two pages agree.
  const shell = await (await request.get(`${baseURL}/`)).text();
  const found = shell.match(/var FD_DAILY_PATIENTS=(.*);\n/);
  expect(found, 'the build writes the list into the home page').toBeTruthy();
  const listed = JSON.parse(found[1]);
  await page.goto(`${baseURL}/tools/pharmacy.html`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#status')).not.toHaveText(/^Loading|could not be loaded/); // holds with no cards too
  const offered = (await page.locator('#ruleout, #checkfirst').allInnerTexts())
    .reduce((sum, text) => sum + Number((text.match(/(\d+) patients? so far/) || [0, 0])[1]), 0);
  expect(listed).toHaveLength(offered);
  for (const { id, patient } of listed) {
    await page.goto(`${baseURL}/tools/pharmacy.html?patient=${id}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#rulepatient, #firstpatient')).toHaveText(patient);
  }
});

test('the home page shows one patient a day, and opens the drill on that patient', async ({ page, request, baseURL }, testInfo) => {
  const data = await feed(request, baseURL);
  await withCards(page, data, ['quetiapine', 'olanzapine', 'lithium', 'valproate']);
  const patients = [
    { id: 'lithium-tsh', drill: 'What do you check first?', patient: 'First pinned patient.' },
    { id: 'olanzapine-glucose', drill: 'What do you check first?', patient: 'Second pinned patient.' },
  ];
  await page.addInitScript(({ list, role }) => {
    Object.defineProperty(window, 'FD_DAILY_PATIENTS', { configurable: true, get: () => list, set() {} });
    localStorage.setItem('cw_rotation_start', '2026-08-17');
    localStorage.setItem('cw_home_v1', 'classic'); // on Today's five the day's patient is the first question instead
    localStorage.setItem('cw_frontdoor_v1', JSON.stringify({ role, tab: 'today', viewWeek: 1 }));
  }, { list: patients, role: /res/.test(testInfo.project.name) ? 'pgy1' : 'ms3' });
  const row = page.locator('.fd-alsolist .fd-newcase--patient');
  const seen = [];
  for (const day of [17, 18]) {
    await page.clock.setFixedTime(new Date(2026, 7, day, 7, 0, 0));
    await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
    await expect(row).toHaveCount(1);
    await expect(row.locator('.fd-newcase__kicker')).toHaveText('One patient today · What do you check first?');
    seen.push(await row.getAttribute('data-fd-patient'));
  }
  expect([...seen].sort()).toEqual(['lithium-tsh', 'olanzapine-glucose']);
  await expect(page.locator('.fd-now .fd-newcase--patient, .fd-primary .fd-newcase--patient')).toHaveCount(0);
  await row.click();
  await page.waitForURL((url) => url.searchParams.get('tool') === 'pharmacy.html' && url.searchParams.get('patient') === seen[1]);
  const drug = seen[1].split('-')[0];
  await expect(page.frameLocator('iframe').locator('#firstpatient')).toContainText(drug);
});

test('on a phone, the patient of the day opens with the patient on the screen', async ({ page, request, baseURL }) => {
  // The frame starts one screen tall and grows once the tool has loaded. When the patient opened before
  // that, growing the frame undid the scroll to the patient and left the page's introduction on screen.
  // A slow picture holds the tool's load event back, so the patient always opens first here.
  const data = await feed(request, baseURL);
  await withCards(page, data, ['lithium', 'valproate']);
  await page.setViewportSize({ width: 390, height: 664 });
  await page.route('**/tools/pharmacy.html*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('</body>', '<img src="/slow.png" alt=""></body>') });
  });
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  await page.route('**/slow.png', async (route) => { await held; await route.fulfill({ status: 404, body: '' }); });
  await page.goto(`${baseURL}/?tool=pharmacy.html&patient=lithium-tsh`, { waitUntil: 'domcontentloaded' });
  const tool = page.frameLocator('iframe.toolframe');
  const onScreen = async () => { for (const id of ['#firstpatient', '#firstask']) await expect(tool.locator(id)).toBeInViewport({ ratio: 1 }); };
  await onScreen();
  await expect(page.locator('iframe.toolframe.is-content-sized')).toHaveCount(0);
  release();
  await expect(page.locator('iframe.toolframe.is-content-sized')).toHaveCount(1);
  await onScreen();
});

test('a calendar entry opens the patient it names, and Settings offers the calendar only when there is one', async ({ page, request, baseURL }, testInfo) => {
  // What is signed changes, so nothing is pinned: with no signed patient the file has no link, and there is no section.
  const listed = JSON.parse((await (await request.get(`${baseURL}/`)).text()).match(/var FD_DAILY_PATIENTS=(.*);\n/)[1]);
  const file = await request.get(`${baseURL}/patient-of-the-day.ics`);
  expect(file.status()).toBe(200);
  const lines = (await file.text()).replace(/\r\n /g, '').split('\r\n');
  const titles = lines.filter((line) => line.startsWith('SUMMARY:Practice patient: '));
  const entries = new Map(lines.filter((line) => line.startsWith('URL:')).map((line, i) => [new URL(line.slice(4)).search,
    titles[i].slice('SUMMARY:Practice patient: '.length).replace(/\\([\\;,])/g, '$1')]));
  expect(entries.size).toBe(listed.length);
  for (const [search, patient] of [...entries].slice(0, 3)) {
    await page.goto(`${baseURL}/${search}`, { waitUntil: 'domcontentloaded' });
    await expect(page.frameLocator('iframe.toolframe').locator('#rulepatient, #firstpatient')).toHaveText(patient);
  }
  await page.addInitScript((role) => {
    localStorage.setItem('cw_rotation_start', '2026-08-17');
    localStorage.setItem('cw_frontdoor_v1', JSON.stringify({ role, tab: 'today', viewWeek: 1 }));
  }, /res/.test(testInfo.project.name) ? 'pgy1' : 'ms3');
  await page.goto(`${baseURL}/`, { waitUntil: 'domcontentloaded' });
  await page.locator('[data-fd-settings]:visible').first().click();
  const section = page.locator('.fd-set', { hasText: 'in your calendar' });
  await expect(page.locator('.fd-set', { hasText: 'Your data' })).toBeVisible();
  await expect(section).toHaveCount(listed.length ? 1 : 0);
  if (listed.length) await expect(section.locator('a').first()).toHaveAttribute('href', `webcal://${new URL(baseURL).host}/patient-of-the-day.ics`);
});

test('scenario and comparison controls retain keyboard focus through updates', async ({ page, request, baseURL }) => {
  // The comparison needs three drugs. How many ship is up to faculty review (two on 2026-12-31, when
  // two cards went back for signature), so stand-ins top up whatever is signed today.
  const data = await feed(request, baseURL);
  for (const n of [1, 2]) data.agents.push({ ...data.agents[0], id: `stand-in-${n}`, generic: `Stand-in ${n}` });
  await page.route('**/pharmacy_public.json', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) }));
  await page.goto(`${baseURL}/tools/pharmacy.html`, { waitUntil: 'domcontentloaded' });
  const scenario = page.locator('#scenarios button').first();
  await scenario.focus();
  await page.keyboard.press('Enter');
  await expect(scenario).toBeFocused();
  await expect(scenario).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Space');
  await expect(scenario).toBeFocused();
  await expect(scenario).toHaveAttribute('aria-pressed', 'false');
  const choices = page.locator('.cmp__btn');
  for (let i = 0; i < 2; i++) {
    await choices.nth(i).focus();
    await page.keyboard.press('Enter');
    await expect(choices.nth(i)).toBeFocused();
  }
  const toggle = page.locator('#grid-toggle');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#gridname')).toBeFocused();
  // Updating an already open grid must not steal focus from the selection.
  await choices.nth(2).focus();
  await page.keyboard.press('Enter');
  await expect(choices.nth(2)).toBeFocused();
  await expect(page.locator('#grid th[scope="col"]')).toHaveCount(3);
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toBeFocused();
  await expect(page.locator('#gridname')).toHaveCount(0);
  await page.getByRole('button', { name: 'Clear', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(choices.first()).toBeFocused();
  await expect(page.locator('#cmpbar')).toBeEmpty();
});

test('reading medication buttons preserve prose and skip protected content', async ({ page }) => {
  const frontdoor = new URL('../../13_Faculty_Resources/_automation/site_build/frontdoor/', import.meta.url);
  await page.setContent(`<div class="fd-article__body">
    <h2>Alpha heading</h2>
    <p id="first">Try <em>ALPHA</em> and <b>Beta</b> XR. Repeat Alpha and B.</p>
    <section class="fd-guide-section"><p class="fd-guide-lead"><strong>Alpha</strong> — Beta.</p></section>
    <p id="bounds">pre<strong>Alpha</strong> and <em>Beta</em>-like. <a href="#alpha">Alpha</a>
      <button>Beta</button> <cite>Alpha</cite> <code>Beta</code> <sup>Alpha</sup></p>
    <ul><li><strong>Alpha</strong><ul><li>Beta XR</li></ul></li></ul>
    <section class="sec-c"><h2 class="sec-h"><button>▸ References</button></h2>
      <div class="sec-b"><ol><li>Alpha, Beta. Journal.</li></ol></div></section>
    <section class="fd-guide-section"><h2>Teaching</h2><p>Alpha.</p>
      <h3>Selected citations</h3><p>Beta XR et al.</p><h4>Trials</h4><ul><li>Alpha.</li></ul>
      <h3>Return to teaching</h3><p>Beta XR.</p></section>
    <div class="table-scroll"><div class="fd-guide-table-controls"><button>Alpha</button></div>
      <div class="table-scroll-viewport" role="region" tabindex="0"><table><thead><tr><th>Alpha</th></tr></thead>
        <tbody><tr><td>Beta XR</td></tr></tbody></table></div>
      <div class="fd-guide-table-rows" hidden><dl><dt>Alpha</dt><dd>Beta XR</dd></dl></div></div>
    <p class="footnote">Alpha.</p><section class="bedside-case"><p>Alpha.</p><button>Beta</button></section>
    <details><summary>Alpha</summary><p>Beta</p></details><div contenteditable><p>Alpha</p></div>
  </div>`);
  for (const name of ['fd_search.js', 'fd_guide.js']) {
    await page.addScriptTag({ path: new URL(name, frontdoor).pathname });
  }
  const body = page.locator('.fd-article__body');
  const original = await body.textContent();
  const apply = () => body.evaluate(el => fdLinkReadingMedications(el, fdSearchPharmacyNames([
    { id: 'alpha', generic: 'Alpha' }, { id: 'beta', generic: 'Beta XR', brands: ['B', 'Beta'] },
  ])));
  await apply();
  const buttons = body.locator('[data-fd-reading-pharmacy]');
  expect(await buttons.allTextContents()).toEqual([
    'ALPHA', 'Beta XR', 'Beta', 'Alpha', 'Beta XR', 'Alpha', 'Beta XR', 'Beta XR', 'Beta XR',
  ]);
  await expect(buttons.first()).toHaveAccessibleName('ALPHA — open Pharmacy card');
  await expect(buttons.first()).toHaveAttribute('type', 'button');
  await expect(buttons.first()).toHaveAttribute('data-fd-reading-pharmacy', 'alpha');
  await expect(body.locator('#first em')).toHaveText('ALPHA');
  await expect(body.locator('#first button b')).toHaveText('Beta');
  expect(await body.textContent()).toBe(original);
  const rendered = await body.innerHTML();
  await apply();
  expect(await body.innerHTML()).toBe(rendered);
});
