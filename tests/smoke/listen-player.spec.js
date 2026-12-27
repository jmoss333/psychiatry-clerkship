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

/** A returning learner on `path`, with narrations for exactly the pages in `narrated`. */
async function open(page, testInfo, path, { narrated = [], theme = 'light', size } = {}) {
  if (size) await page.setViewportSize(size);
  // What the lock screen and a headphone button would call: the handlers the bar gives the browser.
  await page.addInitScript(() => {
    const real = navigator.mediaSession.setActionHandler.bind(navigator.mediaSession);
    window.__lockScreen = {};
    navigator.mediaSession.setActionHandler = (name, handler) => { window.__lockScreen[name] = handler; real(name, handler); };
  });
  await page.addInitScript(({ role, theme: value }) => {
    if (sessionStorage.getItem('__listen_seeded')) return;
    sessionStorage.setItem('__listen_seeded', '1');
    localStorage.setItem('cw_theme', value);
    localStorage.setItem('cw_rotation_start', '2026-08-17');
    localStorage.setItem('cw_frontdoor_v1', JSON.stringify({ role, tab: 'today', viewWeek: 1 }));
  }, { role: isResidentProject(testInfo.project.name) ? 'pgy1' : 'student', theme });
  const pages = Object.fromEntries(narrated.map((ref) => [ref, { src: narration(ref), minutes: 2, reviewedAt: '2026-12-11' }]));
  await page.route((url) => url.pathname === '/', async (route) => {
    const response = await routeFetchWithRetry(route);
    const html = await response.text();
    expect(html.match(NARRATION_RE), 'the inlined narration index').not.toBeNull();
    await route.fulfill({ response, body: html.replace(NARRATION_RE, () => `var FD_NARRATION=${JSON.stringify({ voice: 'Fixture', pages })};`) });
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

  await page.locator('[data-player-seek]').evaluate((input) => {
    input.value = String(Number(input.max) - 1);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await inState(page, 'ended');
  await expect(page.locator('[data-player-note]')).toHaveText('Finished');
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
