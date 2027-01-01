// The patient of the day as a calendar (patient_calendar.py). The file is read back here the way a
// calendar app reads it, and every weekday of two years is compared with the home page's own rule.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const path = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const read = (p) => readFileSync(path(p), 'utf8');
const B = '13_Faculty_Resources/_automation/site_build';
const tmp = mkdtempSync(join(tmpdir(), 'calendar-'));
after(() => rmSync(tmp, { recursive: true, force: true }));
const feed = join(tmp, 'pharmacy_public.json');
const DAY = 86400000;
const HOST = { ms3: 'une-ms3-psychiatry.netlify.app', res: 'mmc-psychiatry-residents-sanford.netlify.app' };

const today = read(`${B}/frontdoor/fd_today.js`);
const fdDailyPatient = new Function(`${today.slice(today.indexOf('function fdDailyPatient('), today.indexOf('function fdDailyPatientRow('))}\nreturn fdDailyPatient;`)();

/* A feed in which only these drugs are signed, with a made-up review so that no live sign-off matters. */
const sign = (keep) => writeFileSync(feed, JSON.stringify({ schemaVersion: 1, cards: [], agents: JSON.parse(read('pharmacy.json')).records.filter(keep)
  .map((r) => ({ id: r.id, generic: r.generic, contraindications: r.contraindications, monitoring: r.monitoring, review: { reviewer: 'T', lastReviewed: '2026-12-31' } })) }));
const patients = () => JSON.parse(execFileSync('python3', [path(`${B}/daily_patients.py`), '--feed', feed], { encoding: 'utf8' }));
const file = (site = 'ms3') => execFileSync('python3', [path(`${B}/patient_calendar.py`), '--feed', feed, '--site', site]);
const python = (code) => execFileSync('python3', ['-c', code, path(B), tmp], { encoding: 'utf8' }).trim();

function parse(bytes) {
  const text = bytes.toString('utf8');
  assert.ok(!/[^\r]\n|\r[^\n]/.test(text), 'every line ends in CRLF');
  for (const line of text.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
  const events = []; let now = null;
  for (const line of text.replace(/\r\n /g, '').split('\r\n')) {
    if (line === 'BEGIN:VEVENT') now = {};
    else if (line === 'END:VEVENT') { events.push(now); now = null; } else if (now) { const at = line.indexOf(':'); now[line.slice(0, at)] = line.slice(at + 1); }
  }
  const plain = (v) => v.replace(/\\n/g, '\n').replace(/\\([\\;,])/g, '$1');
  return events.map((e) => ({ ...e, SUMMARY: plain(e.SUMMARY), DESCRIPTION: plain(e.DESCRIPTION || '') }));
}
const dayOf = (v) => Date.UTC(+v.slice(0, 4), +v.slice(4, 6) - 1, +v.slice(6, 8)) / DAY;

/* day number -> the patients whose entries fall on it, for two years from the first Monday */
function expand(events) {
  const first = dayOf('20270104'), days = new Map();
  for (const e of events) {
    const step = 7 * Number(/^FREQ=WEEKLY;INTERVAL=(\d+)$/.exec(e.RRULE)[1]);
    for (let d = dayOf(e['DTSTART;VALUE=DATE']); d < first + 730; d += step) days.set(d, [...(days.get(d) || []), e]);
  }
  return { first, days };
}

for (const [name, keep, n] of [
  ['one patient', (r) => r.id === 'lithium', 1],
  ['two patients', (r) => ['lithium', 'clozapine'].includes(r.id), 2],
  ['every patient', () => true, null],
]) {
  test(`${name}: each weekday of two years has the one the home page shows that day, and weekends have none`, () => {
    sign(keep);
    const list = patients();
    if (n) assert.equal(list.length, n); else assert.ok(list.length > 30);
    const { first, days } = expand(parse(file()));
    for (let d = first; d < first + 730; d += 1) {
      const date = new Date(d * DAY), on = days.get(d) || [];
      if ([0, 6].includes(date.getUTCDay())) { assert.equal(on.length, 0); continue; }
      const phone = fdDailyPatient(list, new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 7).getTime());
      assert.equal(on.length, 1, date.toISOString());
      assert.equal(new URL(on[0].URL).searchParams.get('patient'), phone.id, date.toISOString());
      assert.ok(on[0].SUMMARY.endsWith(phone.patient));
    }
  });
}

test('an entry has the patient, the question, its options and the link, and never the answer', () => {
  sign(() => true);
  const cards = JSON.parse(execFileSync('python3', [path(`${B}/daily_patients.py`), '--feed', feed, '--shipped'], { encoding: 'utf8' })).patientCards;
  for (const site of ['ms3', 'res']) {
    const events = parse(file(site));
    assert.equal(new Set(events.map((e) => e.UID)).size, events.length, 'every entry has its own id');
    for (const e of events) {
      const link = new URL(e.URL), card = cards.find((c) => c.id.endsWith(`#patient-${link.searchParams.get('patient')}`));
      assert.equal(link.host, HOST[site]);
      assert.equal(link.searchParams.get('tool'), 'pharmacy.html');
      assert.ok(e.UID.endsWith(`@${HOST[site]}`));
      // The whole text, so that nothing added later can mark or name the answer.
      assert.equal(e.DESCRIPTION, `${card.ask}\n${card.options.map((o) => `- ${o.name}`).join('\n')}\n\nAnswer it here: ${e.URL}\n\nA made-up patient from the inpatient psychiatry library.`);
      assert.equal(e.SUMMARY, `Practice patient: ${card.patient}`, 'nobody reading over a shoulder takes it for a real one');
      assert.deepEqual(Object.keys(e).filter((k) => !/^(UID|DTSTAMP|DTSTART;VALUE=DATE|DTEND;VALUE=DATE|RRULE|SUMMARY|DESCRIPTION|URL|TRANSP|X-MICROSOFT-CDO-BUSYSTATUS)$/.test(k)), []);
      assert.equal(e.TRANSP, 'TRANSPARENT', 'it never blocks the day');
      assert.equal(dayOf(e['DTEND;VALUE=DATE']) - dayOf(e['DTSTART;VALUE=DATE']), 1);
    }
  }
});

test('the same patients give the same bytes, and a changed entry gets a new id', () => {
  sign((r) => ['lithium', 'clozapine'].includes(r.id));
  const two = file();
  assert.deepEqual(file(), two);
  const ids = new Set(parse(two).map((e) => e.UID));
  sign((r) => r.id === 'lithium');
  for (const e of parse(file())) assert.ok(!ids.has(e.UID), 'the repeat changed, so the entry is a new one');
});

test('no signed patient: the file stays, with one entry in the past, so a subscribed calendar drops what it had', () => {
  const install = (site) => python(`import sys; sys.path.insert(0, sys.argv[1]); import patient_calendar as c; print(c.install(sys.argv[2], "${site}"))`);
  const shipped = () => readFileSync(join(tmp, 'patient-of-the-day.ics'));
  sign((r) => r.id === 'lithium');
  assert.equal(install('ms3'), '1');
  assert.equal(install('res'), '1');
  const text = shipped().toString().replace(/\r\n /g, '');
  assert.ok(text.includes(HOST.res) && !text.includes(HOST.ms3), 'the resident site replaces the copy it started from');
  sign(() => false);
  assert.equal(install('res'), '0');
  const [only, ...more] = parse(shipped());
  assert.deepEqual(more, []);
  assert.equal(only.SUMMARY, 'No practice patient right now');
  assert.ok(!only.RRULE && dayOf(only['DTEND;VALUE=DATE']) <= dayOf('20270104'), 'it is over and does not repeat');
});

test('a calendar app may fetch the file, and the offline copy of the site leaves it out', () => {
  const build = read(`${B}/build_deploy.py`);
  assert.match(build, /User-agent: \*\\nAllow: \/%s\\nDisallow: \/\\n"%_patient_calendar\.NAME/);
  assert.match(build, /\/patient-of-the-day\.ics\\n  Content-Type: text\/calendar; charset=utf-8/);
  assert.equal(python('import sys; sys.path.insert(0, sys.argv[1]); import common, patient_calendar as c; print(c.NAME in common.SW_EXCLUDE_NAMES)'), 'True');
});

// ---- Settings --------------------------------------------------------------------------------------
const parts = ['phase_policy.js', 'frontdoor/fd_state.js', 'frontdoor/fd_data.js', 'frontdoor/fd_shell.js', 'frontdoor/fd_sheet.js'].map((f) => read(`${B}/${f}`)).join('\n');
const settings = new Function(`${parts}\nreturn fdSheetSettingsBody;`)();

test('Settings offers the calendar only where there is one, as links to this site\'s own file', () => {
  assert.ok(!settings({}).includes('calendar'));
  assert.ok(!settings({ calendarHost: '' }).includes('calendar'));
  const html = settings({ calendarHost: 'example.test' });
  const links = [...html.matchAll(/<a class="fd-set__link" href="([^"]+)"([^>]*)>/g)].map((m) => [m[1].replaceAll('&amp;', '&'), m[2]]);
  assert.equal(links.length, 3);
  const feedAddress = 'webcal://example.test/patient-of-the-day.ics';
  assert.equal(links[0][0], feedAddress);
  assert.ok(!links[0][1].includes('_blank'), 'the phone hands webcal to its calendar; there is no page to open');
  assert.equal(new URL(links[1][0]).searchParams.get('cid'), feedAddress);
  assert.equal(new URL(links[2][0]).searchParams.get('url'), feedAddress);
  for (const [, rest] of links.slice(1)) assert.match(rest, /target="_blank" rel="noopener noreferrer"/);
  assert.ok(html.includes('https://example.test/patient-of-the-day.ics'));
  assert.ok(html.indexOf('Your data') < html.indexOf('in your calendar'), 'the fixed sections keep their order');
});
