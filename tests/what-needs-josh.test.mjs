/**
 * bin/what_needs_josh.py — the author-gated mirror of the agent work queue.
 *
 * what_can_i_do_today.py answers "what can an unattended agent do here". Nothing answered the
 * other half — what can ONLY the author do — so attestation and a rights decision lived in
 * memory files and handoff notes. (The Interview Room red-team signature was a row until
 * 2026-09-27; decision sp-redteam-signoff-retired made the live checklist optional.)
 *
 * The numbers move as the work gets done; that is the point. What needs pinning are the
 * invariants that make the list trustworthy:
 *
 *   · a measurement that FAILS reports `unknown`, NEVER `done` — zero means finished and would
 *     silently retire work only a person can do.
 *   · a row that reaches zero retires ITSELF, so this cannot rot into a checklist someone has to
 *     remember to prune.
 *   · a row's predicate must be satisfiable ONLY by the human act. The queue learned this the
 *     hard way: "isbn-verify" was measured by whether a line carried an ISBN-13, so a DIFFERENT
 *     task writing them retired it having confirmed nothing.
 *   · it is report-only: exit 0 always, even when every measurement fails.
 *
 * NO TEST HERE TOUCHES THE NETWORK — the gh-backed rows are exercised through injected stubs.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(repo, 'bin', 'what_needs_josh.py');

// The whole-script runs below put a `gh` that always fails first on PATH: the GitHub rows then
// take their real failure path (`unknown`) and the suite never reaches GitHub. Without it every
// run made one REST call per open PR -- inside the pre-push hook.
const offlineBin = fs.mkdtempSync(path.join(os.tmpdir(), 'wnj-gh-'));
fs.writeFileSync(path.join(offlineBin, 'gh'), '#!/bin/sh\necho "gh: offline in tests" >&2\nexit 1\n',
  { mode: 0o755 });
test.after(() => fs.rmSync(offlineBin, { recursive: true, force: true }));

function run(args = []) {
  const proc = spawnSync('python3', [script, ...args], {
    cwd: repo, encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, PATH: `${offlineBin}${path.delimiter}${process.env.PATH}` },
  });
  return proc;
}

function py(snippet) {
  const proc = spawnSync(
    'python3',
    ['-c', `import sys; sys.path.insert(0, "bin")\nimport what_needs_josh as J\n${snippet}`],
    { cwd: repo, encoding: 'utf8', timeout: 120_000 },
  );
  assert.equal(proc.status, 0, `python failed: ${proc.stderr}`);
  return proc.stdout.trim();
}

test('a failed measurement reports unknown, never done', () => {
  // The invariant everything rests on. A moved file must not be able to retire the
  // attestation backlog by looking like completion.
  const out = py(`
def boom():
    raise FileNotFoundError("reviewed.json moved")
status, remaining, total, note = J.evaluate({"measure": boom})
print(status, remaining, total)`);
  assert.equal(out.split(' ')[0], 'unknown');
  assert.match(out, /None None$/);
});

test('a row measuring zero retires itself', () => {
  const out = py(`
status, *_ = J.evaluate({"measure": lambda: (0, 12)})
print(status)`);
  assert.equal(out, 'done');
});

test('unknown is rendered as explicitly not retired', () => {
  const out = py(`
rows = [{"key": "x", "status": "unknown", "remaining": None, "total": None,
         "note": "gh missing", "unit": "u", "do": "d", "why": "w"}]
print(J.render(rows, False))`);
  assert.match(out, /COULD NOT MEASURE/);
  assert.match(out, /unknown is NOT zero/);
});

test('the retired red-team row stays retired (decision sp-redteam-signoff-retired)', () => {
  // The live checklist is optional since 2026-09-27, so a signature for it is not owner work.
  // A row that came back would put a permanent, never-satisfied item on the owner's list again.
  const proc = run(['--json']);
  assert.equal(proc.status, 0);
  const keys = JSON.parse(proc.stdout).map((row) => row.key);
  assert.ok(!keys.includes('red-team'), `red-team row is back: ${keys.join(', ')}`);
  assert.doesNotMatch(fs.readFileSync(script, 'utf8'), /def measure_red_team/);
});

test('a question sent back to draft is owed a signature; retired ones are not counted', () => {
  // #1404 moved three attested questions back to draft and #1405 re-signed two of them; with no
  // row for questions, qb_cog_004 waited unnamed. A retired question is off every surface.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wnj-qb-'));
  const bank = path.join(tmp, 'question_bank.json');
  fs.writeFileSync(bank, JSON.stringify({ items: [
    { id: 'qb_a_001', status: 'attested' },
    { id: 'qb_cog_004', status: 'draft' },
    { id: 'qb_old_009', status: 'draft', retired: true },
  ] }));
  try {
    const out = py(`
from pathlib import Path
J.QBANK = Path(${JSON.stringify(bank)})
print(J.measure_draft_questions())
print(J.describe_draft_questions())
print(J.evaluate({"measure": J.measure_draft_questions})[0])`);
    const [measured, detail, status] = out.split('\n');
    assert.equal(measured, '(1, 2)');
    assert.equal(detail, 'Sign or retire 1 draft question: qb_cog_004');
    assert.equal(status, 'waiting');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const keys = JSON.parse(run(['--json']).stdout).map((row) => row.key);
  assert.ok(keys.includes('draft-questions'), keys.join(', '));
});

test('a page whose text changed after review is owed a re-attestation, not settled', () => {
  // Root cause 2 of the 2026-09-16 breach: a reviewed row named a person and a date and
  // never the text. Once it names the text, an edit to that text is visible — and it is
  // the author's work, because only the author can re-attest. A row that still read as
  // settled would hide exactly the pages the breach rewrote.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wnj-'));
  fs.mkdirSync(path.join(tmp, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'docs', 'ward.md'), '# Ward\n\nedited AFTER the review\n');
  fs.writeFileSync(path.join(tmp, 'shipped.json'), JSON.stringify({
    version: 1,
    pages: [{
      slug: 'ward.md', kind: 'page', sites: ['ms3'], title: 'Ward',
      source: 'docs/ward.md', producer: 'site_manifest',
    }],
  }));
  fs.writeFileSync(path.join(tmp, 'reviewed.json'), JSON.stringify({
    'ward.md': {
      status: 'reviewed', at: '2026-07-13', by: 'Historical Reviewer, MD',
      risk: { kind: 'clinical', level: 'high' },
      contentHash: '0'.repeat(40),   // bound to text this file no longer contains
    },
  }));
  fs.writeFileSync(path.join(tmp, 'topic_meta.json'), '{}');
  const out = py(`
import pathlib
J.ROOT = pathlib.Path(${JSON.stringify(tmp)})
J.SHIPPED = J.ROOT / "shipped.json"
J.REVIEWED = J.ROOT / "reviewed.json"
J.TOPIC_META = J.ROOT / "topic_meta.json"
print(J.describe_reattestation())
print(J.measure_reattestation())
print(J.measure_attestation())`);
  const [detail, reattest, attestation] = out.split('\n');
  assert.equal(detail, 'Re-attest 1 page whose inputs changed since review: ward.md');
  assert.equal(reattest, '(1, 1)');
  assert.equal(attestation, '(1, 1)', 'a drifted row must not count as settled');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('a long drift list names the first few and says how many more', () => {
  // A 94-slug paragraph is a line nobody reads, and an uncapped one is what today's
  // backlog would render. The count stays exact; only the naming is capped.
  const out = py(`
J.stale_attestations = lambda: ["p%02d.md" % i for i in range(12)]
print(J.describe_reattestation())`);
  assert.match(out, /^Re-attest 12 pages whose inputs changed since review: p00\.md, p01\.md/);
  assert.match(out, / … and 4 more$/);
  assert.ok(!out.includes('p08.md'), 'the capped tail must not be named');
});

test('a pack case that is not reviewed is owner work, named, until it is flipped', () => {
  // Decision pack-case-review-is-registration as amended 2026-09-27. Controlled fixture, never the live pack: a live
  // count is a test of the owner's queue, and adding a pending case in a content PR would turn
  // it red for being right.
  const out = py(`
import json, tempfile, pathlib
pack = {"cases": [
  {"id": "sp_fixture_reviewed_001", "facultyReview": {"status": "reviewed", "reviewer": "R", "lastReviewed": "2026-01-01"}},
  {"id": "sp_fixture_pending_001", "facultyReview": {"status": "pending", "reviewer": None, "lastReviewed": None}},
]}
with tempfile.TemporaryDirectory() as d:
    p = pathlib.Path(d) / "pack.json"; p.write_text(json.dumps(pack), encoding="utf-8")
    J.PACK = p
    print(J.measure_pack_cases(), "|", J.describe_pack_cases())
    pack["cases"][1]["facultyReview"]["status"] = "reviewed"
    p.write_text(json.dumps(pack), encoding="utf-8")
    print(J.measure_pack_cases())`);
  const [waiting, retired] = out.split('\n');
  assert.equal(waiting, '(1, 2) | Read and flip to reviewed: sp_fixture_pending_001');
  assert.equal(retired, '(0, 2)', 'the row retires itself once the case is reviewed');
});

test('pack-cases counts every case that is not literally reviewed: attested is not selectable', () => {
  // Codex P2 on #855: the predicate read `attested` as done. The attestation validator lets
  // `attested` into a reviewed pack, but the tool, the proxy and bin/redteam-offline.mjs select
  // on exactly `reviewed` (the runner refuses `attested` with FAIL PACK), so an `attested` case
  // is a case learners cannot select that no surface names -- exactly what this row is for.
  // A missing block, a null block, an empty or whitespace-padded status, a typo and a case with
  // no id count the same way (the id-less one is named "?"); only the literal flip retires.
  const out = py(`
import json, tempfile, pathlib
pack = {"cases": [
  {"id": "sp_fixture_reviewed_001", "facultyReview": {"status": "reviewed", "reviewer": "R", "lastReviewed": "2026-01-01"}},
  {"id": "sp_fixture_attested_001", "facultyReview": {"status": "attested", "reviewer": "R", "lastReviewed": "2026-01-01"}},
  {"id": "sp_fixture_typo_001", "facultyReview": {"status": "Reviewed", "reviewer": "R", "lastReviewed": "2026-01-01"}},
  {"id": "sp_fixture_blockless_001"},
  {"id": "sp_fixture_padded_001", "facultyReview": {"status": " reviewed", "reviewer": "R", "lastReviewed": "2026-01-01"}},
  {"id": "sp_fixture_nullblock_001", "facultyReview": None},
  {"id": "sp_fixture_empty_001", "facultyReview": {"status": "", "reviewer": None, "lastReviewed": None}},
  {"facultyReview": {"status": "pending", "reviewer": None, "lastReviewed": None}},
]}
with tempfile.TemporaryDirectory() as d:
    p = pathlib.Path(d) / "pack.json"; p.write_text(json.dumps(pack), encoding="utf-8")
    J.PACK = p
    print(J.measure_pack_cases(), "|", J.describe_pack_cases())
    for c in pack["cases"]:
        c["facultyReview"] = {"status": "reviewed", "reviewer": "R", "lastReviewed": "2026-01-01"}
    p.write_text(json.dumps(pack), encoding="utf-8")
    print(J.measure_pack_cases())`);
  const [waiting, retired] = out.split('\n');
  assert.equal(
    waiting,
    '(7, 8) | Read and flip to reviewed: sp_fixture_attested_001, sp_fixture_typo_001, '
      + 'sp_fixture_blockless_001, sp_fixture_padded_001, sp_fixture_nullblock_001, sp_fixture_empty_001, ?',
  );
  assert.equal(retired, '(0, 8)', 'only the literal reviewed spelling retires the row');
});

test('the pack-cases row is wired to its own measure and detail', () => {
  // Both tests above call the functions directly; without this pin a row that counted with a
  // different measure, or dropped its detail (describe() renders "" for a missing detail), would
  // keep every test green while the queue stopped naming the cases -- the naming is the point.
  const out = py(`
row = next(r for r in J.ROWS if r["key"] == "pack-cases")
print(row["measure"] is J.measure_pack_cases, row.get("detail") is J.describe_pack_cases)`);
  assert.equal(out, 'True True', 'the row must count with measure_pack_cases and name with describe_pack_cases');
});

test('a pack whose cases are missing or not a list reports unknown for pack-cases, never zero', () => {
  // The invariant at the top of this file, on this row's own failure path: a pack this cannot
  // read must degrade to unknown, because (0, 0) would render as done and retire the row.
  const out = py(`
import json, tempfile, pathlib
row = next(r for r in J.ROWS if r["key"] == "pack-cases")
with tempfile.TemporaryDirectory() as d:
    p = pathlib.Path(d) / "pack.json"
    J.PACK = p
    p.write_text(json.dumps({"version": "2", "engine": {}}), encoding="utf-8")
    print(J.evaluate(row)[0])
    p.write_text(json.dumps({"cases": {"sp_x": {"facultyReview": {"status": "pending"}}}}), encoding="utf-8")
    print(J.evaluate(row)[0])`);
  assert.equal(out, 'unknown\nunknown', 'a pack this cannot read must not retire the row');
});

test('a long pack-case list names the first few and says how many more', () => {
  const out = py(`
J._pack_cases_not_reviewed = lambda: (["sp_c%02d" % i for i in range(12)], 12)
print(J.describe_pack_cases())`);
  assert.match(out, /^Read and flip to reviewed: sp_c00, sp_c01/);
  assert.match(out, / and 4 more$/);
  assert.ok(!out.includes('sp_c08'), 'the capped tail must not be named');
});

test('every row carries a measurement, a unit, a rationale and a way to act', () => {
  const out = py(`
bad = [r["key"] for r in J.ROWS
       if not callable(r.get("measure"))
       or not str(r.get("unit") or "").strip()
       or not str(r.get("why") or "").strip()
       or not str(r.get("do") or "").strip()
       or not str(r.get("title") or "").strip()]
print(",".join(bad))`);
  assert.equal(out, '', `rows missing required fields: ${out}`);
});

test('row keys are unique', () => {
  const out = py(`
keys = [r["key"] for r in J.ROWS]
print(len(keys) == len(set(keys)))`);
  assert.equal(out, 'True');
});

test('it is report-only: exit 0 even when a measurement explodes', () => {
  const proc = run([]);
  assert.equal(proc.status, 0, `report-only must never fail a shell: ${proc.stderr}`);
  const json = run(['--json']);
  assert.equal(json.status, 0);
  const parsed = JSON.parse(json.stdout);
  assert.ok(Array.isArray(parsed) && parsed.length > 0);
  for (const row of parsed) {
    assert.ok(['waiting', 'done', 'unknown'].includes(row.status), row.status);
  }
});

test('--why explains one row and rejects an unknown key without failing', () => {
  const ok = run(['--why', 'pack-cases']);
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /pack-case-review-is-registration/);
  const bad = run(['--why', 'not-a-row']);
  assert.equal(bad.status, 0, 'a typo must not fail the report');
  assert.match(bad.stderr, /no such row/);
});

test('it carries no machine-specific paths', () => {
  const source = fs.readFileSync(script, 'utf8');
  assert.doesNotMatch(source, /\/Users\//, 'derive paths from __file__, never hard-code a home');
  assert.doesNotMatch(source, /\/sessions\//);
});

// ── label-drift: a reviewed pharmacy card whose DailyMed label changed after the review ──────
// Controlled fixtures only (never the live pharmacy.json or a real ledger): the ledger is
// per-machine state written by check_label_drift.py --record, located by its ledger_path().

function driftFixture({ lastChecked = '2026-10-10', drifts = [], lastReviewed = '2026-09-29',
  lithiumStatus = 'reviewed' } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wnj-drift-'));
  const lithiumReview = lastReviewed === null ? { status: lithiumStatus }
    : { status: lithiumStatus, lastReviewed };
  fs.writeFileSync(path.join(tmp, 'pharmacy.json'), JSON.stringify({ records: [
    { id: 'lithium', facultyReview: lithiumReview },
    { id: 'clozapine', facultyReview: { status: 'reviewed', lastReviewed: '2026-09-29' } },
    { id: 'quetiapine', facultyReview: { status: 'pending' } },
  ] }));
  fs.writeFileSync(path.join(tmp, 'ledger.json'), JSON.stringify({ schemaVersion: 1, lastChecked, drifts }));
  return tmp;
}

function driftRow(agent, observedOn = '2026-10-10') {
  return { agent, observedOn, fromVersion: 13, toVersion: 14, fromDate: '2026-08-24',
    toDate: '2026-10-06', sections: ['5.3'], fields: ['flags', 'monitoring'], quotesBroken: 0 };
}

function measureDrift(tmp, { ledger = path.join(tmp, 'ledger.json'), today = '2026-10-12' } = {}) {
  const proc = spawnSync('python3', ['-c', `import sys, pathlib; sys.path.insert(0, "bin")
import what_needs_josh as J
J.PHARMACY = pathlib.Path(${JSON.stringify(path.join(tmp, 'pharmacy.json'))})
status, remaining, total, note = J.evaluate({"measure": J.measure_label_drift})
print(status, remaining, total)
print(note)
print(J.describe_label_drift() if status == "waiting" else "")`], {
    cwd: repo, encoding: 'utf8', timeout: 120_000,
    env: { ...process.env, CLERKSHIP_LABEL_DRIFT_LEDGER: ledger, CLERKSHIP_TODAY: today },
  });
  assert.equal(proc.status, 0, proc.stderr);
  const [summary, note, detail] = proc.stdout.split('\n');
  return { summary, note, detail };
}

test('label-drift: a reviewed card whose label changed after the review is owed, and named', () => {
  const tmp = driftFixture({ drifts: [driftRow('lithium'), driftRow('quetiapine')] });
  const { summary, detail } = measureDrift(tmp);
  assert.equal(summary, 'waiting 2 3', 'pending cards keep recorded obligations until matching evidence is reviewed');
  assert.equal(detail, 'Re-review against the new label: lithium (label v14, 2026-10-06: flags, monitoring); quetiapine (label v14, 2026-10-06: flags, monitoring)');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('label-drift: a later review date without matching evidence does not retire it', () => {
  // The predicate is the human act. A later clean check (lastChecked moves on, the drift stays
  // in the append-only ledger) must NOT retire it -- that is the isbn-verify trap.
  let tmp = driftFixture({ lastChecked: '2026-10-17', drifts: [driftRow('lithium')] });
  assert.equal(measureDrift(tmp, { today: '2026-10-18' }).summary, 'waiting 1 2');
  fs.rmSync(tmp, { recursive: true, force: true });
  tmp = driftFixture({ drifts: [driftRow('lithium')], lastReviewed: '2026-10-10' });
  assert.equal(measureDrift(tmp).summary, 'waiting 1 2');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('label-drift: no ledger, a never-completed check, or a stale one is unknown, never zero', () => {
  const tmp = driftFixture();
  let out = measureDrift(tmp, { ledger: path.join(tmp, 'absent.json') });
  assert.match(out.summary, /^unknown/);
  assert.match(out.note, /never recorded here/);
  fs.writeFileSync(path.join(tmp, 'ledger.json'), JSON.stringify({ schemaVersion: 1, lastChecked: null, drifts: [] }));
  assert.match(measureDrift(tmp).summary, /^unknown/);
  fs.writeFileSync(path.join(tmp, 'ledger.json'), JSON.stringify({ schemaVersion: 1, lastChecked: '2026-09-01', drifts: [] }));
  out = measureDrift(tmp, { today: '2026-10-12' });
  assert.match(out.summary, /^unknown/);
  assert.match(out.note, /41 days ago, limit 14/);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('label-drift: a fresh full check with nothing owed retires the row', () => {
  const tmp = driftFixture();
  assert.equal(measureDrift(tmp).summary, 'done 0 2');
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('label-drift: demoting a card to pending does not retire a drift it owed (Codex P1 #955)', () => {
  // The ledger records whether the card was reviewed WHEN the drift was observed. A content fix
  // that demotes the card -- keeping or dropping lastReviewed -- must leave the drift owed until
  // an evidence-bound review for the exact label transition.
  const owedRow = { ...driftRow('lithium'), cardReviewedOn: '2026-09-29' };
  for (const lastReviewed of ['2026-09-29', null]) {
    const tmp = driftFixture({ drifts: [owedRow], lithiumStatus: 'pending', lastReviewed });
    assert.equal(measureDrift(tmp).summary, 'waiting 1 2', `lastReviewed=${lastReviewed}`);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  // A drift observed while pending is still outstanding without matching review evidence.
  const tmp = driftFixture({ drifts: [{ ...driftRow('lithium'), cardReviewedOn: null }] });
  assert.equal(measureDrift(tmp).summary, 'waiting 1 2');
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ── the GitHub rows: REST through `gh api`, never GraphQL ──────────────────────────────────────
// `gh pr list` / `gh issue list` are GraphQL underneath and a Claude Code session is refused
// GraphQL (HTTP 403), so both rows read `unknown` in every cloud session until 2026-10-18.
// Stubbed `_gh_json` only: no test here reaches GitHub.

test('merge-decisions: only a non-draft PR whose REST mergeable_state is clean is waiting', () => {
  // #1 reads `unknown` first, as GitHub answers while it computes, and settles on the re-read.
  const out = py(`
calls = []
pulls = [{"number": 1, "draft": False}, {"number": 2, "draft": True},
         {"number": 3, "draft": False}, {"number": 4, "draft": False}]
states = {1: ["unknown", "clean"], 3: ["blocked"], 4: ["dirty"]}
def fake(args):
    calls.append(args)
    if "/pulls?" in args[1]:
        return pulls
    return {"mergeable_state": states[int(args[1].rsplit("/", 1)[1])].pop(0)}
J._gh_json = fake
J.MERGE_STATE_WAIT_S = 0
print(J.measure_merge_decisions())
print(all(a[0] == "api" and a[1].startswith("repos/{owner}/{repo}/") for a in calls))
print(any(a[1].endswith("/pulls/2") for a in calls))`);
  assert.deepEqual(out.split('\n'), ['(1, 4)', 'True', 'False'],
    'one clean PR of four open; every call is REST on repos/{owner}/{repo}; a draft is never probed');
});

test('merge-decisions: a mergeability GitHub never finishes computing is unknown, not not-ready', () => {
  const out = py(`
J._gh_json = lambda args: ([{"number": 7, "draft": False}] if "/pulls?" in args[1]
                           else {"mergeable_state": "unknown"})
J.MERGE_STATE_WAIT_S = 0
print(J.evaluate({"measure": J.measure_merge_decisions})[0])`);
  assert.equal(out, 'unknown');
});

test('stale-priorities: a pull request on the REST issues list is not an issue', () => {
  const out = py(`
import datetime as dt
def ago(days):
    return (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")
L = lambda name: [{"name": name}]
issues = [
    {"number": 1, "updated_at": ago(30), "labels": L("P1")},
    {"number": 2, "updated_at": ago(2), "labels": L("P0")},
    {"number": 3, "updated_at": ago(30), "labels": L("priority:P0")},
    {"number": 4, "updated_at": ago(30), "labels": L("P1"), "pull_request": {"url": "u"}},
    {"number": 5, "updated_at": ago(30), "labels": L("maintenance")},
]
J._gh_json = lambda args: issues
print(J.measure_stale_review_issues())`);
  assert.equal(out, '(2, 3)', 'idle P1 and idle priority:P0 count; the fresh P0 is urgent but not stale');
});

test('a REST list is read whole, page by page, without --paginate', () => {
  // --paginate follows GitHub's Link header to repositories/<numeric id>/..., which the Claude
  // Code proxy refuses; explicit page= keeps every request on repos/{owner}/{repo}.
  const out = py(`
import re
J.PAGE_SIZE = 2
pages = {1: [{"n": 1}, {"n": 2}], 2: [{"n": 3}, {"n": 4}], 3: [{"n": 5}]}
seen = []
def fake(args):
    seen.append(args)
    return pages[int(re.search(r"&page=(\\d+)$", args[1]).group(1))]
J._gh_json = fake
print(len(J._gh_rest_list("repos/{owner}/{repo}/issues?state=open")))
print(all(a == ["api", "repos/{owner}/{repo}/issues?state=open&per_page=2&page=%d" % (i + 1)]
          for i, a in enumerate(seen)))`);
  assert.deepEqual(out.split('\n'), ['5', 'True']);
});

test('a REST list longer than MAX_PAGES is unknown, never the prefix it read', () => {
  const out = py(`
J.PAGE_SIZE = 1
J.MAX_PAGES = 3
J._gh_json = lambda args: [{"n": 1}]
print(J.evaluate({"measure": J.measure_merge_decisions})[0])`);
  assert.equal(out, 'unknown');
});
