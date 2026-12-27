/**
 * The listening bar (fd_player.js) in a real browser, on both learner sites: a recording keeps
 * playing while the learner moves around, one voice plays at a time, the place and speed survive a
 * reload, and the bar covers nothing.
 *
 * The sound and the narration entries are fixtures, so nothing here depends on which narrations are
 * switched on today or on a media file being in the checkout. Pure rules (which recordings it takes
 * over, what a button says, what a saved record may hold) are in tests/fd-player.test.mjs.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { routeFetchWithRetry } from './net-resilience.js';
import { isResidentProject } from './audience.js';

const PHONE = { width: 390, height: 664 };
const VOICES = 'https://pub-1cad9007104e44248678f70ef83b44d0.r2.dev';
const NARRATION_RE = /var FD_NARRATION=\{.*?\};/;
const WEEKS_RE = /var FD_WEEK_LISTENING=\{.*?\};/;
const QUESTIONS_RE = /var FD_PAPER_QUESTIONS=\{.*?\};/;
const WORDS_RE = /var FD_PAPER_WORDS=\{.*?\};/;
const narration = (ref) => `${VOICES}/listen/v1/${ref.replace('.md', '')}/${ref.replace('.md', '')}--abc1234.mp3`;

/** Ninety seconds of silence (8 kHz, 8-bit, mono), so a jump has somewhere to go. */
const SECONDS = 90;
const SOUND = (() => {
  const rate = 8000, size = rate * SECONDS, wav = Buffer.alloc(44 + size, 0x80);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + size, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate, 28); wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34);
  wav.write('data', 36); wav.writeUInt32LE(size, 40);
  return wav;
})();

function serveSound(route) {
  const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range || '');
  const from = range ? Number(range[1]) : 0;
  const to = range && range[2] ? Number(range[2]) : SOUND.length - 1;
  const headers = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes' };
  if (range) headers['content-range'] = `bytes ${from}-${to}/${SOUND.length}`;
  return route.fulfill({ status: range ? 206 : 200, headers, body: SOUND.subarray(from, to + 1) });
}

/** The same three recordings for every week, so no test depends on which week today is. Only the
    student path has a page for each week. */
const LISTENING = [
  { name: 'Paper One 1970', src: 'audio/01_LM_01_One_1_00.m4a', secs: 60 },
  { name: 'Paper Two 1980', src: 'audio_oe/OE-02_Two.m4a', secs: 60 },
  { ref: 't_mood.md', src: narration('t_mood.md'), secs: 120 },
];
/** The two papers' quizzes: real ones, because the link leads into the real tool. */
const QUESTIONS = { LM_01: ['AR-24', 6], 'OE-02': ['AR-06', 6] };
/** A paper's narration, and what it says (paper_words.py). */
const SPOKEN = `${VOICES}/listen/v1/papers/three_1990--abc1234.mp3`;
const WORDS = { three_1990: { said: ['This is an AI narration.', 'With a plan, fewer people came back.'], from: [
  [['The paper', 'https://doi.org/10.1000/three'], ', the result: "fewer readmissions"'],
  ['Already in the library: the same plan', ['t_mood.md']],
] } };
const everyWeek = (testInfo, items) => Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) =>
  [n, isResidentProject(testInfo.project.name) ? { items } : { page: `week${n}.md`, items }]));

/** A returning learner on `path`, with narrations for exactly the pages in `narrated`. With a
    `listening` list they are in their first week, it is every week's list, and its papers have the
    quizzes above; without one the papers keep the site's own. So do their words, unless given. */
async function open(page, testInfo, path, { narrated = [], listening = [], words, theme = 'light', size } = {}) {
  if (size) await page.setViewportSize(size);
  // What the lock screen and a headphone button would call: the handlers the bar gives the browser.
  await page.addInitScript(() => {
    const real = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
    window.__lockScreen = {};
    navigator.mediaSession.setActionHandler = (name, handler) => { window.__lockScreen[name] = handler; real(name, handler); };
  });
  await page.addInitScript(({ role, theme: value, inWeekOne }) => {
    if (sessionStorage.getItem('__listen_seeded')) return;
    sessionStorage.setItem('__listen_seeded', '1');
    localStorage.setItem('cw_theme', value);
    localStorage.setItem('cw_rotation_start', inWeekOne ? new Date(Date.now() - 864e5).toISOString().slice(0, 10) : '2026-08-17');
    localStorage.setItem('cw_frontdoor_v1', JSON.stringify({ role, tab: 'today', viewWeek: 1 }));
  }, { role: isResidentProject(testInfo.project.name) ? 'pgy1' : 'student', theme, inWeekOne: listening.length > 0 });
  const pages = Object.fromEntries(narrated.map((ref) => [ref, { src: narration(ref), minutes: 2, reviewedAt: '2026-12-11' }]));
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await routeFetchWithRetry(route);
    const html = await response.text();
    expect(html.match(NARRATION_RE), 'the inlined narration index').not.toBeNull();
    expect(html.match(WEEKS_RE), 'the inlined weekly listening').not.toBeNull();
    expect(html.match(QUESTIONS_RE), 'the inlined paper questions').not.toBeNull();
    expect(html.match(WORDS_RE), 'the inlined words of the papers\' narrations').not.toBeNull();
    await route.fulfill({ response, body: html
      .replace(NARRATION_RE, () => `var FD_NARRATION=${JSON.stringify({ voice: 'Fixture', pages })};`)
      .replace(WEEKS_RE, () => `var FD_WEEK_LISTENING=${JSON.stringify(listening.length ? everyWeek(testInfo, listening) : {})};`)
      .replace(QUESTIONS_RE, (own) => (listening.length ? `var FD_PAPER_QUESTIONS=${JSON.stringify(QUESTIONS)};` : own))
      .replace(WORDS_RE, (own) => (words ? `var FD_PAPER_WORDS=${JSON.stringify(words)};` : own)) });
  });
  await page.route(/\/audio(_oe)?\/[^/?]+\.m4a/, serveSound);
  await page.route(`${VOICES}/**`, serveSound);
  await page.goto(path);
}

const bar = (page) => page.locator('#fdPlayerMount .fd-player');
const control = (page, name) => page.locator(`#fdPlayerMount [data-player="${name}"]`);
const inState = (page, state) => expect(bar(page)).toHaveAttribute('data-state', state);
const sound = (page) => page.evaluate(() => {
  const a = document.querySelector('#fdPlayerMount audio');
  return { paused: a.paused, at: a.currentTime, rate: a.playbackRate };
});
/** Whose name and buttons the lock screen shows: the bar's recording, or nobody's. */
const lockScreen = (page) => page.evaluate(() => ({
  title: navigator.mediaSession.metadata?.title ?? null,
  buttons: Object.keys(window.__lockScreen).filter((name) => window.__lockScreen[name]).sort(),
}));
const NOT_THE_BAR = { title: null, buttons: [] };
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('cw_listen_v1') || 'null'));
/** Move the playing recording to its last second. */
const nearTheEnd = (page) => page.locator('[data-player-seek]').evaluate((input) => {
  input.value = String(Number(input.max) - 1);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
/** Spaced Review on the questions a link asked for: which question of how many it is showing. */
const asked = (page) => page.frameLocator('iframe.toolframe').locator('.smeta');
const box = async (locator) => { const b = await locator.boundingBox(); return { ...b, bottom: b.y + b.height, right: b.x + b.width }; };

test('a paper overview plays on while the learner moves around, and the bar leads back to it', async ({ page }, testInfo) => {
  await open(page, testInfo, '/?page=landmark_trials.md', { size: PHONE });
  const buttons = page.locator('.fd-article__body .fd-playbtn');
  await expect(buttons.first()).toBeAttached();
  await expect(page.locator('.fd-article__body audio')).toHaveCount(0);
  const one = buttons.nth(Math.min(20, (await buttons.count()) - 1));
  const src = await one.getAttribute('data-player-src');
  await one.click();
  await inState(page, 'playing');
  await expect(one).toHaveText('Pause');

  await page.locator('.fd-dock__item[data-fd-tab="library"]').click();
  await expect(page.locator('.fd-library')).toBeVisible();
  await inState(page, 'playing');
  await expect.poll(async () => (await sound(page)).at).toBeGreaterThan(0.2);

  await control(page, 'page').click();
  const back = page.locator(`.fd-playbtn[data-player-src="${src}"]`);
  await expect(back).toBeFocused();
  await expect(back).toBeInViewport();
  await inState(page, 'playing');
});

test('the bar\'s title opens the folded section that its button is in', async ({ page }, testInfo) => {
  await open(page, testInfo, '/?page=landmark_trials.md', { size: PHONE });
  const button = page.locator('.fd-article__body .sec-c .fd-playbtn').first();
  await button.click();
  await inState(page, 'playing');
  await page.locator('.sec-all', { hasText: 'Collapse all' }).click();
  await expect(button).toBeHidden();

  await control(page, 'page').click();
  await expect(button).toBeFocused();
  await expect(button).toBeInViewport();
  const section = page.locator('.sec-c').filter({ has: page.locator('.fd-playbtn.is-playing') });
  await expect(section.locator('.sec-h button')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('.sec-c.open')).toHaveCount(1);
  await inState(page, 'playing');
});

test('a paper\'s questions wait beside its Play button, and in the bar once its recording has finished', async ({ page }, testInfo) => {
  await open(page, testInfo, '/?page=landmark_trials.md', { size: PHONE });
  const play = page.locator('.fd-playbtn:has(+ .fd-playask)').first();
  const beside = page.locator('.fd-playbtn + .fd-playask').first();
  const words = await beside.textContent();
  const href = await beside.getAttribute('href');
  expect(words).toMatch(/^\d+ questions$/);
  const ask = control(page, 'ask');
  await play.click();
  await inState(page, 'playing');
  await expect(ask).toBeHidden();
  await nearTheEnd(page);
  await inState(page, 'ended');
  await expect(ask).toHaveText(words);
  await expect(ask).toHaveAttribute('href', href);
  await expect(ask).toHaveAccessibleName(`${words} on ${await control(page, 'page').textContent()}`);
  await expect(control(page, 'more'), 'on a phone they take the controls\' place').toBeHidden();
  await control(page, 'toggle').click();
  await inState(page, 'playing');
  await expect(ask).toBeHidden();
  await expect(control(page, 'more')).toBeVisible();
  await control(page, 'close').click();

  await beside.click();
  await expect(asked(page), 'as many as the link says').toContainText(`1 / ${parseInt(words, 10)}`);
  await page.locator('.fd-dock__item[data-fd-tab="library"]').click();
  await expect(page.locator('.fd-library')).toBeVisible();
  expect(new URL(page.url()).searchParams.has('deck'), 'asked once, not on the next visit').toBe(false);
});

/** Two papers on a page both sites have, the way media_guard.py writes them; one has its words. */
async function openPapers(page, testInfo, options) {
  await page.route('**/content/t_psychosis.md', (route) => route.fulfill({ contentType: 'text/markdown', body: `# Papers

## Plans

**Paper Three 1990 - Plans**  ·  _1:00_<br>_AI narration in Dr. Moss's voice_
<audio controls preload="none" src="${SPOKEN}"></audio>

**Paper Four 1995 - Notes**  ·  _1:00_
<audio controls preload="none" src="audio/04_LM_04_Four_1995_Notes_1_00.m4a"></audio>
` }));
  await open(page, testInfo, '/?page=t_psychosis.md', { words: WORDS, ...options });
  const fold = page.locator('.fd-article__body .fd-words');
  await expect(fold, 'only the paper whose words the site has').toHaveCount(1);
  return { fold, summary: fold.locator('summary'), said: fold.getByText('With a plan, fewer people came back.') };
}

test('a paper\'s words wait, folded, under its Play button: to read along, and for "Find in this guide"', async ({ page }, testInfo) => {
  const { fold, summary, said } = await openPapers(page, testInfo, { size: { width: 1280, height: 800 } });
  await expect(page.locator('p:has(.fd-playbtn) + .fd-words')).toHaveCount(1);
  await expect(fold.getByLabel('Read the words: Paper Three 1990 - Plans')).toHaveText('Read the words');
  await expect(said).toBeHidden();
  await fold.locator('xpath=preceding-sibling::p[1]').getByRole('button').click();
  await inState(page, 'playing');
  await summary.click();
  await expect(said).toBeVisible();
  await expect(fold.getByRole('link', { name: 'The paper' })).toHaveAttribute('href', 'https://doi.org/10.1000/three');
  await inState(page, 'playing');
  await summary.click();
  await expect(said).toBeHidden();

  await page.locator('#fd-guide-query').fill('fewer people');
  await page.getByRole('button', { name: 'Find passages' }).click();
  await expect(said).toBeFocused();
  await expect(said).toBeInViewport();
});

test('a paper\'s words print only when they are open', async ({ page }, testInfo) => {
  const { fold, summary, said } = await openPapers(page, testInfo, { size: { width: 1280, height: 800 } });
  // Playwright's print media raises no print events, and the reader opens a guide's folds in them.
  const say = (name) => page.evaluate((type) => { dispatchEvent(new Event(type)); }, name);
  const print = async () => { await page.emulateMedia({ media: 'print' }); await say('beforeprint'); };
  const done = async () => { await say('afterprint'); await page.emulateMedia({ media: 'screen' }); };
  await print();
  await expect(fold).toBeHidden();
  await done();
  await summary.click();
  await print();
  await expect(said).toBeVisible();
  await done();
  await expect(said).toBeVisible();
});

test('one voice at a time, and the lock screen belongs to the one that is playing', async ({ page }, testInfo) => {
  await open(page, testInfo, '/?page=landmark_trials.md');
  await page.locator('.fd-article__body .fd-playbtn').first().click();
  await inState(page, 'playing');
  const ours = await lockScreen(page);
  expect(ours.title).toBe(await control(page, 'page').textContent());
  expect(ours.buttons).toEqual(['pause', 'play', 'seekbackward', 'seekforward', 'seekto', 'stop']);
  await page.evaluate(() => {
    const clip = Object.assign(document.createElement('audio'), { id: 'caseClip', src: 'audio/01_LM_clip.m4a' });
    document.querySelector('.fd-article__body').append(clip);
    return clip.play();
  });
  await inState(page, 'paused');
  expect(await lockScreen(page)).toEqual(NOT_THE_BAR);
  await control(page, 'toggle').click();
  await inState(page, 'playing');
  expect(await page.evaluate(() => document.getElementById('caseClip').paused)).toBe(true);
  expect(await lockScreen(page)).toEqual(ours);
  await control(page, 'close').click();
  expect(await lockScreen(page)).toEqual(NOT_THE_BAR);
});

test('a sound that a tool never puts on its page takes turns with the bar, and Safety stops it', async ({ page }, testInfo) => {
  // Canon Quiz (residents) plays a deck's recording with new Audio(file).play(). The student site has
  // no tool that does, so there the same call is made inside one.
  const resident = isResidentProject(testInfo.project.name);
  await page.addInitScript(() => {
    const Real = window.Audio;
    window.Audio = function Audio(src) { window.__sound = new Real(src); return window.__sound; };
  });
  await open(page, testInfo, '/?page=landmark_trials.md');
  await page.locator('.fd-article__body .fd-playbtn').first().click();
  await inState(page, 'playing');
  await page.evaluate((ref) => {
    history.pushState({}, '', `/?page=${ref}`);
    dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  }, resident ? 'rp-canon-quiz.html' : 'mse.html');
  await expect(page.locator('.toolframe')).toBeAttached();
  const tool = await (await page.locator('.toolframe').elementHandle()).contentFrame();
  await tool.waitForLoadState('load');
  const startTool = () => (resident ? tool.locator('button.aud').first().click()
    : tool.evaluate(() => new Audio('../audio_oe/OE-01_clip.m4a').play()));
  const toolPlays = () => tool.evaluate(() => Boolean(window.__sound) && !window.__sound.paused);
  await inState(page, 'playing');

  await startTool();
  await inState(page, 'paused');
  expect(await toolPlays()).toBe(true);
  expect(await tool.evaluate(() => window.__sound.isConnected)).toBe(false);
  expect(await lockScreen(page)).toEqual(NOT_THE_BAR);

  await control(page, 'toggle').click();
  await inState(page, 'playing');
  expect(await toolPlays()).toBe(false);

  await startTool();
  await inState(page, 'paused');
  await page.locator('.fd-safetybtn[data-fd-safety]').click();
  await expect.poll(toolPlays).toBe(false);
});

test('the Interview Room stops the sound, and a headphone tap cannot start it again', async ({ page }, testInfo) => {
  await open(page, testInfo, '/?page=suicide.md', { narrated: ['suicide.md'], size: PHONE });
  await page.locator('.fd-playbtn--head').click();
  await inState(page, 'playing');
  await page.evaluate(() => {
    history.pushState({}, '', '/?page=sp-interview.html');
    dispatchEvent(new PopStateEvent('popstate', { state: {} }));
  });
  await expect(page.locator('.toolframe')).toBeAttached();
  await inState(page, 'paused');
  expect(await lockScreen(page)).toEqual(NOT_THE_BAR);
});

test('the bar reads "playing" from the clock when the browser never says it after a jump', async ({ page }, testInfo) => {
  await open(page, testInfo, '/?page=t_mood.md', { narrated: ['t_mood.md'] });
  await page.locator('.fd-playbtn--head').click();
  await inState(page, 'playing');
  // WebKit: "waiting" after a seek, then sound, and no "playing" event.
  const stuck = await page.evaluate(() => {
    document.querySelector('#fdPlayerMount audio').dispatchEvent(new Event('waiting'));
    return document.querySelector('.fd-player').getAttribute('data-state');
  });
  expect(stuck).toBe('loading');
  await inState(page, 'playing');
});

test('the place and the speed survive a reload, and finishing clears the place', async ({ page }, testInfo) => {
  await open(page, testInfo, '/?page=t_mood.md', { narrated: ['t_mood.md'] });
  const listen = page.locator('.fd-playbtn--head');
  await expect(listen).toHaveText('Listen · 2 min');
  await listen.click();
  await inState(page, 'playing');
  await control(page, 'ahead').click();
  await control(page, 'rate').click();
  await expect.poll(async () => (await sound(page)).rate).toBe(1.25);
  await page.reload();
  await expect(listen).toHaveText(/^Resume · 0:(2|3)\d$/);
  await expect(page.locator('#fdPlayerMount')).toBeHidden();
  await listen.click();
  await inState(page, 'playing');
  const resumed = await sound(page);
  expect(resumed.at).toBeGreaterThan(24);
  expect(resumed.rate).toBe(1.25);

  await nearTheEnd(page);
  await inState(page, 'ended');
  await expect(page.locator('[data-player-note]')).toHaveText('Finished');
  await expect(control(page, 'next'), 'a recording on its own is not part of a list').toBeHidden();
  await expect(listen).toHaveText('Listen · 2 min');
  expect((await saved(page)).places).toEqual({});
});

test('Safety stops the sound, and nothing starts it again until it closes, the lock screen included', async ({ page }, testInfo) => {
  await open(page, testInfo, '/?page=suicide.md', { narrated: ['suicide.md'], size: PHONE });
  await page.locator('.fd-playbtn--head').click();
  await inState(page, 'playing');
  await page.locator('.fd-safetybtn[data-fd-safety]').click();
  await inState(page, 'paused');
  expect(await page.locator('#fdPlayerMount').evaluate((mount) => mount.inert)).toBe(true);

  const heard = await page.evaluate(async () => {
    const audio = document.querySelector('#fdPlayerMount audio'), settle = () => new Promise((done) => { setTimeout(done, 300); });
    window.__lockScreen.play();
    await settle();
    const pressed = !audio.paused;
    audio.play().catch(() => {}); // an older phone skips the handler and restarts the element itself
    await settle();
    return { pressed, restarted: !audio.paused };
  });
  expect(heard).toEqual({ pressed: false, restarted: false });
  await inState(page, 'paused');

  await page.keyboard.press('Escape');
  await expect.poll(() => page.locator('#fdPlayerMount').evaluate((mount) => mount.inert)).toBe(false);
  expect((await sound(page)).paused).toBe(true);
  await page.evaluate(() => window.__lockScreen.play());
  await inState(page, 'playing');
});

/* 641px is the narrowest screen that gets every control in one row. */
for (const [label, size] of [['phone', PHONE], ['320px', { width: 320, height: 568 }], ['641px', { width: 641, height: 900 }], ['desktop', { width: 1280, height: 800 }]]) {
  test(`the Listen button beside a title moves nothing on a crisis page · ${label}`, async ({ page }, testInfo) => {
    const measure = () => page.evaluate(() => ['#content h1', '.fd-article__body', 'blockquote:has(.crisis-block-hook)'].map((sel) => {
      const el = document.querySelector(sel);
      return el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : sel;
    }));
    await open(page, testInfo, '/?page=suicide.md', { narrated: ['suicide.md'], size });
    const listen = page.locator('.fd-playbtn--head');
    await expect(listen).toBeInViewport();
    const withButton = await measure();
    expect(withButton.every(Number.isFinite), JSON.stringify(withButton)).toBe(true);
    await listen.evaluate((button) => button.remove());
    expect(await measure()).toEqual(withButton);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });

  test(`the open bar covers neither the page's last line nor what is fixed below it · ${label}`, async ({ page }, testInfo) => {
    await open(page, testInfo, '/?page=suicide.md', { narrated: ['suicide.md'], size });
    await page.locator('.fd-playbtn--head').click();
    await inState(page, 'playing');
    if (await control(page, 'more').isVisible()) await control(page, 'more').click();
    for (const name of ['toggle', 'page', 'back', 'ahead', 'rate', 'close']) {
      const b = await box(control(page, name));
      expect(Math.min(b.width, b.height), name).toBeGreaterThanOrEqual(44);
      expect(b.x, name).toBeGreaterThanOrEqual(0);
      expect(b.right, name).toBeLessThanOrEqual(size.width);
    }
    const player = await box(bar(page));
    /* The dock on a phone, the reader's action bar on a tablet. */
    const below = page.locator(size.width < 1000 ? '.fd-dock:visible,.fd-actionbar:visible' : '.fd-dock:visible');
    if (await below.count()) expect(player.bottom).toBeLessThanOrEqual((await box(below)).y + 1);
    else expect(player.bottom).toBe(size.height);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => page.evaluate(() => {
      const top = document.querySelector('.fd-player').getBoundingClientRect().top;
      const lines = [...document.querySelectorAll('#content *, #fdUsageMount *')]
        .filter((el) => !el.childElementCount && el.textContent.trim() && el.getClientRects().length && !el.closest('.fd-actionbar'));
      return Math.max(...lines.map((el) => el.getBoundingClientRect().bottom)) <= top;
    })).toBe(true);
  });
}

test('a recording that does not load says so, and Play tries again', async ({ page }, testInfo) => {
  await open(page, testInfo, '/?page=t_mood.md', { narrated: ['t_mood.md'], size: PHONE });
  const refuse = (route) => route.abort();
  await page.route(`${VOICES}/**`, refuse);
  await page.locator('.fd-playbtn--head').click();
  await inState(page, 'error');
  const note = page.locator('[data-player-note]');
  await expect(note).toHaveText('Did not load. Press Play to try again.');
  expect(await note.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the message fits a phone').toBe(true);
  await page.unroute(`${VOICES}/**`, refuse);
  await control(page, 'toggle').click();
  await inState(page, 'playing');
  await expect(note).toHaveText('');
});

test('the bar says the voice is an AI voice, whole or not at all', async ({ page }, testInfo) => {
  await open(page, testInfo, '/', { narrated: ['t_mood.md'], listening: LISTENING, size: PHONE });
  const voice = page.locator('[data-player-voice]');
  const onItsLine = () => voice.evaluate((el) => {
    const line = el.parentElement.getBoundingClientRect(), own = el.getBoundingClientRect();
    return own.top >= line.bottom ? 'left out' : own.right <= line.right ? 'whole' : 'cut';
  });
  await weekButton(page).click();
  await inState(page, 'playing');
  await expect(voice).toHaveText('AI voice');
  await expect(part(page)).toBeInViewport({ ratio: 1 });
  expect(await onItsLine(), 'beside the time and the part').toBe('whole');
  await page.setViewportSize({ width: 320, height: 568 });
  expect(await onItsLine(), 'the time and the part come first').toBe('left out');
  await expect(part(page)).toBeInViewport({ ratio: 1 });

  await page.goto('/?page=t_mood.md');
  await page.locator('.fd-playbtn--head').click();
  await inState(page, 'playing');
  await expect(voice, 'a reading in the faculty voice says so too').toHaveText('AI voice');
  expect(await onItsLine(), 'there is room when nothing else follows the time').toBe('whole');
});

test('a keyboard reaches every control in order, and closing hands focus back', async ({ page }, testInfo) => {
  await open(page, testInfo, '/?page=t_mood.md', { narrated: ['t_mood.md'] });
  await page.locator('.fd-playbtn--head').press('Enter');
  await inState(page, 'playing');
  await control(page, 'toggle').focus();
  const order = [];
  for (let i = 0; i < 7; i += 1) {
    order.push(await page.evaluate(() => document.activeElement.getAttribute('data-player') || document.activeElement.type));
    if (i < 6) await page.keyboard.press('Tab');
  }
  expect(order).toEqual(['toggle', 'page', 'back', 'range', 'ahead', 'rate', 'close']);
  await page.keyboard.press('Enter');
  await expect(page.locator('#fdPlayerMount')).toBeHidden();
  expect(await page.evaluate(() => document.activeElement.className)).toContain('fd-playbtn');
});

test('"Clear this device" forgets where recordings stopped, and the reload does not bring it back', async ({ page }, testInfo) => {
  await open(page, testInfo, '/?page=t_mood.md', { narrated: ['t_mood.md'] });
  await page.locator('.fd-playbtn--head').click();
  await inState(page, 'playing');
  await control(page, 'ahead').click();
  await control(page, 'toggle').click();
  await expect.poll(async () => Object.keys((await saved(page))?.places || {}).length).toBe(1);
  await control(page, 'toggle').click();
  await inState(page, 'playing');
  await page.locator('.fd-settingsbtn:visible').click();
  await page.locator('[data-fd-clear-ask]:visible').click();
  await Promise.all([page.waitForEvent('load'), page.locator('[data-fd-clear-confirm]:visible').click()]);
  expect(await saved(page)).toBeNull();
});

// ---------- "This week's listening" ----------

const weekButton = (page) => page.locator('.fd-weekly .fd-playbtn');
const part = (page) => page.locator('[data-player-part]');

test('one button plays the week in order, and goes on by itself while the learner moves around', async ({ page }, testInfo) => {
  await open(page, testInfo, '/', { listening: LISTENING, narrated: ['t_mood.md'], size: PHONE });
  await expect(weekButton(page)).toHaveText("This week's listening · 4 min");
  const reading = await page.locator('.fd-weekly__note a').first().textContent();
  await expect(page.locator('.fd-weekly__note')).toHaveText(
    `In order: Paper One 1970, Paper Two 1980, then ${reading}. Afterwards: 10 questions on these papers. AI voices; the written versions are the reference.`);
  await weekButton(page).click();
  await inState(page, 'playing');
  await expect(weekButton(page)).toHaveText('Pause');
  await expect(control(page, 'page')).toHaveText('Paper One 1970');
  await expect(part(page)).toHaveText('Part 1 of 3');
  await control(page, 'more').click();
  await expect(control(page, 'next')).toHaveAttribute('aria-label', 'Next: Paper Two 1980');

  await page.locator('.fd-dock__item[data-fd-tab="library"]').click();
  await expect(page.locator('.fd-library')).toBeVisible();
  await nearTheEnd(page);
  await expect(part(page), 'the end of one part starts the next').toHaveText('Part 2 of 3');
  await expect(control(page, 'ask'), 'and asks nothing yet').toBeHidden();
  await inState(page, 'playing');
  await control(page, 'next').click();
  await expect(part(page)).toHaveText('Part 3 of 3');
  await expect(control(page, 'next')).toBeHidden();
  await inState(page, 'playing');

  await control(page, 'page').click();
  await expect(page.locator('.fd-article__h1'), 'the list calls a reading what its page is called').toHaveText(reading);
  await expect(page.locator('.fd-playbtn--head'), 'the reading\'s own button knows it is playing').toHaveText('Pause');
  await nearTheEnd(page);
  await inState(page, 'ended');
  await expect(page.locator('[data-player-note]')).toHaveText('Finished');
  await page.locator('.fd-dock__item[data-fd-tab="today"]').click();
  await expect(weekButton(page), 'a finished week starts again').toHaveText("This week's listening · 4 min");
  expect((await saved(page)).lists).toEqual({});
  await expect(control(page, 'ask')).toHaveAccessibleName('10 questions on these papers');
  await control(page, 'ask').click();
  await expect(asked(page)).toContainText('1 / 10');
  await expect(page.locator('#fdPlayerMount'), 'nothing is left to control').toBeHidden();
});

test('after a reload the week goes on from the part it had reached', async ({ page }, testInfo) => {
  await open(page, testInfo, '/', { listening: LISTENING });
  await weekButton(page).click();
  await inState(page, 'playing');
  await control(page, 'next').click();
  await expect(part(page)).toHaveText('Part 2 of 3');
  await inState(page, 'playing');
  await control(page, 'ahead').click();
  await weekButton(page).click();
  await inState(page, 'paused');
  await expect(weekButton(page)).toHaveText(/^Resume Paper Two 1980 at 0:3\d$/);
  await page.reload();
  await expect(weekButton(page)).toHaveText(/^Resume Paper Two 1980 at 0:(2|3)\d$/);
  await expect(page.locator('#fdPlayerMount')).toBeHidden();
  await weekButton(page).click();
  await inState(page, 'playing');
  await expect(part(page)).toHaveText('Part 2 of 3');
  expect((await sound(page)).at).toBeGreaterThan(24);
});

test('the week\'s papers have their words under the line that names them, and a source leads to its page', async ({ page }, testInfo) => {
  const spoken = { name: 'Paper Three 1990', src: SPOKEN, secs: 60 };
  await open(page, testInfo, '/', { listening: [LISTENING[0], spoken, LISTENING[2]], words: WORDS, size: PHONE });
  const fold = page.locator('.fd-weekly__note + .fd-words');
  await expect(fold.locator('summary')).toHaveText('Read the words: Paper Three 1990');
  await fold.locator('summary').click();
  await expect(fold.getByText('With a plan, fewer people came back.')).toBeVisible();
  const plan = fold.locator('a[href^="?page="]'), title = await plan.textContent();
  await plan.click();
  await expect(page.locator('.fd-article__h1')).toHaveText(title);
});

test('a week\'s own page has the same button under its reading line; the faculty preview shows the page alone', async ({ page }, testInfo) => {
  test.skip(isResidentProject(testInfo.project.name), 'the resident path has no page for each week');
  await open(page, testInfo, '/?page=week3.md', { listening: LISTENING, size: PHONE });
  await expect(page.locator('p:has(> strong:text-is("Suggested reading:")) + .fd-weekly')).toHaveCount(1);
  await weekButton(page).click();
  await inState(page, 'playing');
  await page.locator('.fd-dock__item[data-fd-tab="library"]').click();
  await expect(page.locator('.fd-library')).toBeVisible();
  await control(page, 'page').click();
  await expect(weekButton(page), 'a paper leads back to the week that names it').toBeFocused();
  await expect(weekButton(page)).toHaveText('Pause');

  await page.goto(`/?page=week3.md&reviewKey=page:week3.md&reviewToken=${'a1'.repeat(16)}`);
  await expect(page.locator('#content p > strong:text-is("Suggested reading:")')).toBeVisible();
  await expect(page.locator('.fd-weekly, .fd-playbtn')).toHaveCount(0);
});

test('a reading its week\'s pairing says to listen to plays from that line, and without the bar the line leads to it', async ({ page }, testInfo) => {
  // The block pairings_block.py writes (test_pairings_block.py pins this line), on a page both sites have.
  await page.route('**/content/t_psychosis.md', (route) => route.fulfill({ contentType: 'text/markdown', body: `# A Week

<details class="pairing-block">
<summary><strong>This week's pairing</strong> — A topic</summary>
<ul class="pairing-items">
  <li><strong>Listen (1:30)</strong> — <a href="?page=t_mood.md" data-narration>A reading</a> <span class="pairing-src">— AI narration</span></li>
</ul>
</details>
` }));
  await open(page, testInfo, '/?page=t_psychosis.md', { narrated: ['t_mood.md'], size: PHONE });
  const line = page.locator('.pairing-items li');
  await page.locator('.pairing-block > summary').click();
  await line.getByRole('button', { name: 'Play' }).click();
  await inState(page, 'playing');
  await expect(line.locator('.fd-playbtn')).toHaveText('Pause');
  const reading = await control(page, 'page').textContent();
  await control(page, 'page').click();
  await expect(page.locator('.fd-article__h1'), 'the bar calls the reading what its page is called').toHaveText(reading);
  await expect(page.locator('.fd-playbtn--head'), 'the reading\'s own button knows it is playing').toHaveText('Pause');

  await page.goto(`/?page=t_psychosis.md&reviewKey=page:t_psychosis.md&reviewToken=${'a1'.repeat(16)}`);
  await page.locator('.pairing-block > summary').click();
  await expect(line.getByRole('link', { name: 'A reading' })).toBeVisible();
  await expect(page.locator('.fd-playbtn')).toHaveCount(0);
});

for (const [label, size] of [['phone', PHONE], ['320px', { width: 320, height: 568 }], ['desktop', { width: 1280, height: 800 }]]) {
  test(`the week's button and the bar with Next fit · ${label}`, async ({ page }, testInfo) => {
    const long = [{ ...LISTENING[0], name: 'A Paper With a Much Longer Name Than Any Of Them 1970' }, ...LISTENING.slice(1)];
    await open(page, testInfo, '/', { listening: long, size });
    const fits = async (name, locator) => {
      const b = await box(locator);
      expect(Math.min(b.width, b.height), name).toBeGreaterThanOrEqual(44);
      expect(b.x, name).toBeGreaterThanOrEqual(0);
      expect(b.right, name).toBeLessThanOrEqual(size.width);
    };
    await fits('idle', weekButton(page));
    await weekButton(page).click();
    await inState(page, 'playing');
    if (await control(page, 'more').isVisible()) await control(page, 'more').click();
    for (const name of ['toggle', 'page', 'back', 'ahead', 'rate', 'next', 'close']) await fits(name, control(page, name));
    await expect.poll(async () => (await sound(page)).at).toBeGreaterThan(0);
    await control(page, 'ahead').click();
    await control(page, 'toggle').click();
    await expect(weekButton(page)).toHaveText(/^Resume A Paper With .* at 0:3\d$/);
    await fits('resume', weekButton(page));
    await weekButton(page).click();
    await inState(page, 'playing');
    for (const at of ['Part 2 of 3', 'Part 3 of 3']) {
      await control(page, 'next').click();
      await expect(part(page)).toHaveText(at);
    }
    await inState(page, 'playing');
    await nearTheEnd(page);
    await inState(page, 'ended');
    for (const name of ['toggle', 'page', 'ask', 'close']) await fits(name, control(page, name));
    const ask = await box(control(page, 'ask'));
    expect(ask.x, 'after the words').toBeGreaterThanOrEqual((await box(control(page, 'page'))).right);
    expect(ask.right, 'before Close').toBeLessThanOrEqual((await box(control(page, 'close'))).x);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
}

/** A practice session of four misses, saved at its last question: opening it goes straight to the
    receipt. Its questions are a fixture, so no test depends on what the bank holds today. */
const MISSED = ['pg_suicide.md', 't_neurodev.md', 't_mood.md', 'pg_suicide.md'];
async function finishSession(page, testInfo, pages, options = {}) {
  await page.route('**/question_bank.json', (route) => route.fulfill({ json: { version: 1, items: pages.map((ref, i) => ({
    id: `qb_fixture_${i}`, status: 'attested', type: 'single', category: 'mood', difficulty: 1, pages: [ref],
    stem: `Fixture question ${i + 1}`, options: [{ key: 'A', t: 'Right', c: true }, { key: 'B', t: 'Wrong' }],
    why: 'Because.', pearl: 'A fixture pearl.', evidence: 'A fixture.' })) } }));
  await page.addInitScript((count) => {
    const ids = Array.from({ length: count }, (_, i) => `qb_fixture_${i}`);
    localStorage.setItem('cw_sess_v1', JSON.stringify({ v: 1, sessions: { qbank: { at: Date.now(), expiresAt: Date.now() + 864e5,
      queueIds: ids, idx: count, responses: ids.map((id) => ({ id, correct: false, confidence: 'certain' })) } } }));
  }, pages.length);
  await open(page, testInfo, '/?tool=question-bank-practice.html&resume=1', options);
  const tool = page.frameLocator('iframe.toolframe');
  await expect(tool.locator('.cw-receipt__item').first()).toBeVisible();
  return tool;
}

test('a practice session\'s receipt offers the pages it missed, and plays them one after the other', async ({ page }, testInfo) => {
  const tool = await finishSession(page, testInfo, MISSED, { narrated: ['t_mood.md', 'pg_suicide.md'], size: PHONE });
  const rows = tool.locator('.cw-receipt__item'), hear = tool.locator('[data-player-missed]');
  await expect(rows).toHaveCount(MISSED.length + 1);
  await expect(hear, 'each page once, and only those with a recording').toHaveText('Hear 2 of these pages · 4 min');
  const note = await rows.last().locator('.cw-receipt__note').textContent();
  const [, first, second] = /^(.+), then (.+)\. An AI voice; the written version is the reference\.$/.exec(note);

  await hear.click();
  await inState(page, 'playing');
  await expect(hear).toHaveText('Pause');
  await expect(control(page, 'page')).toHaveText(first);
  await expect(part(page)).toHaveText('Part 1 of 2');
  await nearTheEnd(page);
  await expect(part(page), 'the end of one page starts the next').toHaveText('Part 2 of 2');
  await inState(page, 'playing');
  await hear.click();
  await inState(page, 'paused');
  await expect(hear).toHaveText(new RegExp(`^Resume ${second}`));
  await expect(hear).toHaveAccessibleName(/: Worth a second look$/);
  await hear.click();
  await inState(page, 'playing');

  // The learner leaves the tool: the sound goes with them, and the bar leads to the page it reads.
  await page.locator('.fd-dock__item[data-fd-tab="library"]').click();
  await expect(page.locator('.fd-library')).toBeVisible();
  await inState(page, 'playing');
  await control(page, 'page').click();
  await expect(page.locator('.fd-article')).toHaveAttribute('data-ref', 't_mood.md');
  await expect(page.locator('.fd-article__h1')).toHaveText(second);
  await expect(page.locator('.fd-playbtn--head'), 'the reading\'s own button knows it is playing').toHaveText('Pause');
  expect((await saved(page)).lists, 'only a week is looked for again').toEqual({});
});

test('a receipt whose pages have no recording offers none, nor does the tool opened by itself', async ({ page }, testInfo) => {
  const tool = await finishSession(page, testInfo, ['t_neurodev.md'], { narrated: ['t_mood.md'] });
  await expect(tool.locator('.cw-receipt__item')).toHaveCount(1);
  await page.goto('/tools/question-bank-practice.html?resume=1');
  await expect(page.locator('.cw-receipt__item')).toHaveCount(1);
  await expect(page.locator('[data-player-missed]')).toHaveCount(0);
});

test('the faculty preview keeps the plain players', async ({ page }, testInfo) => {
  await open(page, testInfo, `/?page=landmark_trials.md&reviewKey=page:landmark_trials.md&reviewToken=${'a1'.repeat(16)}`);
  await expect(page.locator('#content audio[controls]').first()).toBeAttached();
  await expect(page.locator('.fd-playbtn')).toHaveCount(0);
  await expect(page.locator('#fdPlayerMount')).toBeEmpty();
});

for (const theme of ['light', 'dark']) {
  test(`axe — the listening bar and its buttons · ${theme}: no violations`, async ({ page }, testInfo) => {
    await open(page, testInfo, '/?page=t_mood.md', { narrated: ['t_mood.md'], theme, size: PHONE });
    await page.locator('.fd-playbtn--head').click();
    await inState(page, 'playing');
    await control(page, 'more').click();
    const results = await new AxeBuilder({ page }).include('#fdPlayerMount').include('.fd-playbtn').analyze();
    expect(results.passes.length, 'axe examined the bar').toBeGreaterThan(5);
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
}

for (const theme of ['light', 'dark']) {
  test(`axe — the week's listening · ${theme}: no violations`, async ({ page }, testInfo) => {
    await open(page, testInfo, '/', { listening: LISTENING, theme, size: PHONE });
    await weekButton(page).click();
    await inState(page, 'playing');
    await control(page, 'more').click();
    const clean = async () => {
      const results = await new AxeBuilder({ page }).include('#fdPlayerMount').include('.fd-weekly').analyze();
      expect(results.passes.length, 'axe examined the block').toBeGreaterThan(5);
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    };
    await clean();
    await control(page, 'next').click();
    await expect(part(page)).toHaveText('Part 2 of 3');
    await control(page, 'next').click();
    await expect(part(page)).toHaveText('Part 3 of 3');
    await inState(page, 'playing');
    await nearTheEnd(page);
    await inState(page, 'ended');
    await expect(control(page, 'ask')).toBeVisible();
    await clean();
  });
}

for (const theme of ['light', 'dark']) {
  test(`axe — a paper's words, open on the narrowest phone · ${theme}: no violations`, async ({ page }, testInfo) => {
    const { fold, summary, said } = await openPapers(page, testInfo, { theme, size: { width: 320, height: 568 } });
    expect((await box(summary)).height).toBeGreaterThanOrEqual(44);
    await summary.click();
    await expect(said).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await fold.scrollIntoViewIfNeeded();
    const results = await new AxeBuilder({ page }).include('.fd-words').analyze();
    expect(results.passes.length, 'axe examined the words').toBeGreaterThan(5);
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  });
}
