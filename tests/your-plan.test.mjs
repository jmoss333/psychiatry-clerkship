// "Your plan" (2027-01-01): what the learner sees of the placement and the plan.
// Design: docs/superpowers/specs/2027-01-01-your-plan-design.md
// The real functions are extracted from the shell and run; no logic is copied here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const BUILD = new URL('../13_Faculty_Resources/_automation/site_build/', import.meta.url);
const shell = fs.readFileSync(new URL('spa_index.html', BUILD), 'utf8');
const today = fs.readFileSync(new URL('frontdoor/fd_today.js', BUILD), 'utf8');

function pick(source, name, indent) {
  const found = source.match(new RegExp(`^${indent}function ${name}\\([^)]*\\)\\{(?:.*\\}$|[\\s\\S]*?\\n${indent}\\})`, 'm'));
  assert.ok(found, `${name} must stay extractable`);
  return found[0];
}

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const NAMES = ['fdPlanStatus', 'fdPlanByStatus', 'fdPlanCount', 'fdPlanNext', 'fdPlanNextHtml', 'fdPlanAreasHtml', 'renderPlanCards'];
const F = new Function('esc', 'fdEsc', 'shelfIntensityHtml', 'LS',
  `${NAMES.map(n => pick(shell, n, '  ')).join('\n')}\nreturn {${NAMES.join(',')}};`)(esc, esc, () => '', () => '');
const fdPlanCard = new Function('fdEsc', `${pick(today, 'fdPlanCard', '')}\nreturn fdPlanCard;`)(esc);

const INDEX = { weeks: [
  { n: 1, focusCategories: ['safety'] },
  { n: 2, focusCategories: ['mood', 'psychosis'] },
  { n: 3, focusCategories: ['anxiety'] },
] };
const row = (c, n, miss, score) => ({ c, label: c.toUpperCase(), n, miss, score });
const ROWS = [row('safety', 1, 1, 38), row('mood', 1, 0, 63), row('psychosis', 0, 0, null), row('anxiety', 4, 3, 36)];

test('an area is "start" only after a miss, so one right answer never reads as weak', () => {
  assert.equal(F.fdPlanStatus(row('x', 1, 0, 63)), 'keep');
  assert.equal(F.fdPlanStatus(row('x', 1, 1, 38)), 'start');
  assert.equal(F.fdPlanStatus(row('x', 9, 1, 79)), 'keep');
  assert.equal(F.fdPlanStatus(row('x', 0, 0, null)), 'unknown');
  assert.equal(F.fdPlanStatus(undefined), 'unknown');
});

test('the next step prefers this week, then the weeks ahead, then the weeks behind', () => {
  assert.deepEqual(F.fdPlanNext(INDEX, ROWS, 1), { c: 'safety', label: 'SAFETY', status: 'start', n: 1, miss: 1, week: 1, current: true });
  assert.equal(F.fdPlanNext(INDEX, ROWS, 2).c, 'anxiety', 'a miss next week outranks an unanswered area this week');
  assert.equal(F.fdPlanNext(INDEX, [ROWS[0], ROWS[1]], 3).c, 'safety', 'wraps to an earlier week');
  assert.equal(F.fdPlanNext(INDEX, [ROWS[1], ROWS[2]], 2).status, 'unknown');
  assert.equal(F.fdPlanNext(INDEX, [ROWS[1]], 2), null);
  assert.equal(F.fdPlanNext(INDEX, ROWS, null).week, 1, 'no week set still gives a step');
});

test('the next step gives its reason from the raw count and one practice button', () => {
  const html = F.fdPlanNextHtml(F.fdPlanNext(INDEX, ROWS, 1));
  assert.match(html, /You missed the one question you have answered here, and it is one of this week’s areas\./);
  assert.equal((html.match(/<button/g) || []).length, 1);
  assert.match(html, /data-practice="safety"/);
  assert.match(F.fdPlanNextHtml(F.fdPlanNext(INDEX, ROWS, 2)), /You missed 3 of 4 questions here, and it comes up in Week 3\./);
  assert.match(F.fdPlanNextHtml(null), /No area is flagged right now/);
});

test('no plan view shows a percentage', () => {
  const plan = { weeks: INDEX.weeks.map(w => ({ week: w.n, title: `Week ${w.n} — T`, allCats: w.focusCategories, focus: [] })) };
  const html = F.fdPlanAreasHtml(ROWS) + F.renderPlanCards(plan, ROWS, 2);
  assert.doesNotMatch(html, /%/);
  assert.match(html, /Start here<\/h3>[\s\S]*ANXIETY<\/span><span class="fd-planarea__n">1 of 4 right/);
  assert.match(html, /Not enough answers yet<\/h3>[\s\S]*PSYCHOSIS/);
  assert.equal((html.match(/<details[^>]* open>/g) || []).length, 1, 'only the current week is open');
  assert.match(html, /<details class="fd-planweek" open><summary><span class="fd-planweek__title">Week 2/);
});

test('practice after the placement moves an area out of "Start here" without a retake', () => {
  const plan = { weeks: [{ week: 1, title: 'Week 1', allCats: ['safety'], focus: [{ c: 'safety', label: 'SAFETY' }] }] };
  assert.match(F.renderPlanCards(plan, [row('safety', 1, 1, 38)], 1), /Start here: <strong>SAFETY/);
  assert.match(F.renderPlanCards(plan, [row('safety', 8, 1, 77)], 1), /Keep going\. Nothing is flagged\./);
});

test('the plan views never write storage', () => {
  for (const name of [...NAMES, 'fdPlanBodyHtml', 'fdPlanToday']) assert.doesNotMatch(pick(shell, name, '  '), /setItem|removeItem/, name);
});

test('the Today card invites, then names this week’s areas, and is never a second primary', () => {
  const build = fdPlanCard({ status: 'build', weekCount: 4 });
  assert.match(build, /Build my plan/);
  assert.match(build, /a 4-week plan/);
  assert.match(build, /Not graded; your answers stay on this device\./);
  assert.match(build, /^<button type="button" class="fd-plancard" data-fd-progress="plan">/);
  assert.match(fdPlanCard({ status: 'ready', start: ['Mood', 'Safety'], unknown: ['Ethics'] }), /Your focus this week[\s\S]*Mood, Safety/);
  assert.match(fdPlanCard({ status: 'ready', start: [], unknown: ['Ethics'] }), /Ethics[\s\S]*have not answered a question here yet/);
  assert.match(fdPlanCard({ status: 'ready', start: [], unknown: [] }), /Nothing is flagged/);
  assert.equal(fdPlanCard(null), '');
  assert.equal(fdPlanCard(undefined), '');
  assert.match(fdPlanCard({ status: 'ready', start: ['<b>'], unknown: [] }), /&lt;b>/);
  assert.match(shell, /live\.plan=facultyPreviewRequest\|\|!hasWeek\?null:fdPlanToday\(weekN\)/, 'never in a faculty preview, never without a week');
});
