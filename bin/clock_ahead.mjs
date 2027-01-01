// Move "today" forward for a Playwright run: the test code and every page it opens.
//
//   CLOCK_AHEAD_DAYS=60 NODE_OPTIONS="--import <repo>/bin/clock_ahead.mjs" npx playwright test …
//
// Used by bin/expiring_tests.py, which asks which tests will start failing only because the date
// changed. Nothing in CI's own gate or in a shipped page loads this file.
//
// A test that freezes its own clock (page.clock) keeps the time it asked for. Playwright copies a
// Date's enumerable properties onto its frozen one, so the functions below must stay non-enumerable,
// as they are on the real Date. Elapsed time is untouched, so timeouts still work.
import { createRequire } from 'node:module';

// Set to 0, the shifted Date is still installed, so a test it upsets shows itself on today's date.
const DAYS = process.env.CLOCK_AHEAD_DAYS;

function shift(ahead) {
  const Real = globalThis.Date;
  const now = () => Real.now() + ahead;
  function Ahead(...args) {
    if (!new.target) return new Real(now()).toString();
    return Reflect.construct(Real, args.length ? args : [now()], new.target === Ahead ? Real : new.target);
  }
  Ahead.prototype = Real.prototype;
  for (const [key, value] of Object.entries({ now, parse: Real.parse, UTC: Real.UTC, name: 'Date' })) {
    Object.defineProperty(Ahead, key, { value, configurable: true, writable: true, enumerable: false });
  }
  globalThis.Date = Ahead;
}

if (DAYS) {
  const ahead = Number(DAYS) * 86_400_000;
  const { chromium } = createRequire(`${process.cwd()}/package.json`)('@playwright/test');
  const launch = chromium.launch.bind(chromium);
  chromium.launch = async (...args) => {
    const browser = await launch(...args);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...options) => {
      const context = await newContext(...options);
      await context.addInitScript(`(${shift})(${ahead})`);
      return context;
    };
    return browser;
  };
  shift(ahead);
}
