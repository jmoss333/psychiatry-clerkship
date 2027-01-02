import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Parallel-work ceilings. Two agents each individually green can make the SECOND merge fail:
// the qa-baseline computed-key counts are exact ceilings, and SNIPPET_MARKERS is a 3-line dict
// every snippet PR edits. This test turns both into a named PR-time failure. If you are here
// because it went red: you (or a concurrent PR) changed a shared ceiling — bump the pins below
// IN THE SAME DIFF as the change, after confirming the other agent's PRs in flight.

// +1 (2026-09-22): APP one-detail practice engine (fd_app_practice.js).
// +1 (2026-09-23): device reading-place helper (fd_reading_place.js).
// +1 (2026-09-23): pure Capture faculty email builder (fd_capture_email.js).
// +1 (2026-09-23): Patient care resources destination (fd_care.js).
// +1 (2026-09-23): Fixed-choice Care navigator (fd_care_navigator.js).
// +1 (2026-09-23): Patient resource pack renderer (fd_care_pack.js).
// +1 (2026-09-23): Verified offline readiness model (fd_offline.js).
// +1 (2026-10-09): Front Door icon helper (fd_icons.js), C1 icons & wayfinding.
// +1 (2026-11-11): capacity station reader and timer (fd_capacity_station.js).
// +1 (2026-11-16): source-aware case presentation in the reader and faculty preview (fd_case_rounds.js).
// +1 (2026-11-18): paired bedside teaching cases (fd_bedside_cases.js).
// +2 (2026-11-20): Morgan’s clozapine interview and the paired fever exam.
// +1 (2026-11-25): verified source excerpts under reference lists (fd_ref_evidence.js).
// +1 (2026-11-25): "updated since you last opened it" notice on read pages (fd_page_changed.js).
// +1 (2026-12-25): one attested question inside a reading (fd_reading_question.js).
// +1 (2026-12-26): the listening bar that keeps playing between pages (fd_player.js).
// +1: shared delayed replay storage for Check yourself and Daily Review (reading_replay.js).
// +1 (2027-01-01): which questions Today's five asks, for the home page and the practice bank (todays_five.js).
const EXPECTED_MARKER_COUNT = 59; // +1 2026-10-09: /*__FD_ICONS__*/ (C1 icon helper); +1 2026-10-16: /*__OUTCOME_TALLY__*/ (draft outcome counters, nested in calib_log.js); +1 2026-10-17: /*__FD_TOOL_PINS__*/ (local learner tool refs); +1: live care profile approval // +1 2026-10-10: /*__FD_TREE__*/ (safety decision trees); +1 2026-10-12: /*__FD_CARE_SEARCH__*/; +1 2026-10-12: /*__FD_CARE_PACKET__*/; +1 2026-10-12: /*__FD_CARE_PACKET_SHEET__*/ (the packet's payload is a verified needle, not a marker)

test('SNIPPET_MARKERS entry count matches the pinned constant', () => {
  const src = fs.readFileSync(
    path.join(ROOT, '13_Faculty_Resources/_automation/site_build/common.py'), 'utf8');
  const block = src.match(/SNIPPET_MARKERS = \{([\s\S]*?)\n\}/);
  assert.ok(block, 'SNIPPET_MARKERS literal not found');
  const entries = block[1].match(/"\/\*__[A-Z0-9_]+__\*\/"\s*:/g) || [];
  assert.equal(entries.length, EXPECTED_MARKER_COUNT,
    `SNIPPET_MARKERS has ${entries.length} entries; bump EXPECTED_MARKER_COUNT in the same PR`);
});

test('qa-baseline.json matches the pinned ceilings exactly', () => {
  const actual = JSON.parse(fs.readFileSync(
    path.join(ROOT, '13_Faculty_Resources/_automation/site_build/qa-baseline.json'), 'utf8'));
  // computed-key +1 each (2026-09-03): communication-practice.html and diagnostic-reasoning.html
  // now read localStorage[SRS_KEY] through the shared srs_store.js snippet rather than a
  // literal, the same indirection already accepted for family, question-bank, review and
  // shelf-mode. (res counts the resident-only tools too, hence its higher ceiling.)
  // computed-key +1 each (2026-09-30): pharmacy.html grades RX# cards through the same
  // shared srs_store.js snippet (srsLoadStore / srsGradeCard), the same accepted indirection.
  //
  // blueprint-gap 0 -> 6 (2026-09-18, PR 1b): §4a2 counts pages the BUILT governance.json
  // calls "reviewed", and the builds now render an attestation whose attested inputs have
  // drifted as pending — 94 of 108 reviewed shipped rows on the tree that day. Six
  // blueprint codes lost their last attested page as a result. This ceiling is a count of
  // work the owner still has to do, not a defect to design around: every re-attestation
  // lowers it, and the gate prints an invitation to lock the drop in. Do not fix a red
  // here by widening it — check what stopped being attested first.
  const expected = {
    ms3: { metadata: 1, 'blueprint-gap': 6, 'computed-key': 8, 'legacy-metadata': 1 },
    res: { metadata: 1, 'blueprint-gap': 6, 'computed-key': 11, 'legacy-metadata': 1 },
  };
  assert.deepEqual(actual, expected,
    'qa-baseline.json changed — a computed-key or soft-class ceiling moved; update this pin deliberately');
});
