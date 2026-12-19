#!/usr/bin/env bash
# verify.sh — the full local gate, in one command.
#
# WHY THIS EXISTS: CI runs again (Actions billing restored 2026-08-22), but the gate is still
# worth having locally: it mirrors ci.yml's build-test-validate job step for step, so a failure
# is caught before the push rather than twenty minutes later, and it is one deterministic
# command a human can re-run and compare. Installed as a pre-push hook by bin/install-hooks.sh.
# This script's stdout is what goes in the PR body.
#
#   bash bin/verify.sh            # full battery, both site builds included
#   bash bin/verify.sh --push     # the pre-push tier: everything except the two site builds,
#                                 # which CI and the deploy previews run on every PR (a gate run)
#   bash bin/verify.sh --quick    # skip the two site builds (fast inner loop; NOT a gate run)
#
# Exits non-zero if ANY step fails. Installed as a pre-push hook by bin/install-hooks.sh.
#
# COVERAGE: this mirrors ci.yml's build-test-validate job step for step, and
# bin/check-verify-coverage.py fails the run if ci.yml grows a gate this file does not
# carry. That guard exists because the mirroring was hand-maintained and silently drifted
# to 4 of 28 python gates — which is how #377 shipped a broken tests/maintenance and a
# broken tool inventory, and #380 a broken test_longitudinal_case, with nothing red.
# Adding a gate to ci.yml means adding it here too, or naming it in that script's ALLOWED.
#
# It does NOT run the Playwright smoke suite: that has its own deps, needs three servers
# on 4200/4201/4202 (its config has no webServer block), and its visual baselines are
# Ubuntu-only. Run it separately — see bin/verify-smoke.sh.

set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.." || exit 2
REPO="$PWD"

# Git exports GIT_DIR and friends into hooks, and this script IS a pre-push hook. Several
# suites build throwaway git repos with `git init <tmp>` + `git -C <tmp> config …`; GIT_DIR
# outranks -C for config resolution, so under the hook those fixture writes land in the
# REAL repository. That is not hypothetical: it set core.bare=true and user.name=Fixture on
# this repo on 2026-08-20, which breaks `git status`, `git grep`, and `git push` everywhere,
# including the other worktrees. Scrub the inherited git environment before running anything.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX GIT_COMMON_DIR \
      GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_QUARANTINE_PATH \
      GIT_CONFIG GIT_CONFIG_GLOBAL GIT_CONFIG_SYSTEM GIT_AUTHOR_NAME GIT_AUTHOR_EMAIL

# DECISION: prepush-builds-to-ci (decisions.json, 2026-10-18). The pre-push hook runs the
# --push tier: every check except the two site builds. Measured 2026-10-17 (R2's ledger): the
# builds were 254 s of a 530 s hook, 48 %, and CI plus the five Netlify deploy previews already
# build both sites on every PR, so the hook was paying for the builds a third time. The full
# tier (no flag) is unchanged and is what a release, a build-script change or a doubt deserves.
QUICK=0; TIER=full
case "${1:-}" in
  --quick) QUICK=1; TIER=quick ;;
  --push)  QUICK=1; TIER=push ;;
esac

FAILED=()
# Every step runs with TMPDIR pointed at a private directory of its own, which is removed as soon
# as the step ends; anything still in it is a LEAK, printed by prefix and counted as a failure.
# On 2026-09-24 the Mac's shared $TMPDIR held ~122,700 entries, ~103k of them fixtures three test
# files never removed — invisible until python3 started taking 20 s to import from that
# directory and tests/preview-site.test.mjs blocked pushes. See bin/tmp_leak_report.sh. The
# export is inside the $(…), so step() itself still sees the caller's TMPDIR.
CUR_STEP_TMP=''
trap '[ -n "$CUR_STEP_TMP" ] && rm -rf "$CUR_STEP_TMP"' EXIT
trap 'exit 129' HUP; trap 'exit 130' INT; trap 'exit 143' TERM
step() {
  local name="$1"; shift
  local out rc tmp leaks t0 t1 secs leaked
  t0="$(perl -MTime::HiRes=time -e 'printf "%.3f", time' 2>/dev/null || date +%s)"
  tmp="${TMPDIR:-/tmp}"
  CUR_STEP_TMP="$(mktemp -d "${tmp%/}/verify-step.XXXXXX")" || CUR_STEP_TMP=''
  if [ -n "$CUR_STEP_TMP" ]; then
    out="$(export TMPDIR="$CUR_STEP_TMP"; "$@" 2>&1)"; rc=$?
  else
    out="could not create a private TMPDIR under $tmp"; rc=2
  fi
  t1="$(perl -MTime::HiRes=time -e 'printf "%.3f", time' 2>/dev/null || date +%s)"
  secs="$(awk -v a="$t0" -v b="$t1" 'BEGIN{printf "%.3f", b-a}')"
  leaked=0
  if [ $rc -eq 0 ]; then
    printf '  PASS  %-42s %s\n' "$name" "$(printf '%s' "$out" | tail -1 | cut -c1-58)"
  else
    printf '  FAIL  %-42s (exit %d)\n' "$name" "$rc"
    printf '%s\n' "$out" | tail -15 | sed 's/^/        | /'
    FAILED+=("$name")
  fi
  if [ -n "$CUR_STEP_TMP" ] && ! leaks="$("$BASH" "$REPO/bin/tmp_leak_report.sh" "$CUR_STEP_TMP")"; then
    printf '  LEAK  %-42s %s\n' "$name" "$leaks"
    FAILED+=("$name (temp-dir leak)")
    leaked=1
  fi
  CUR_STEP_TMP=''
  # Telemetry (R2, 2026-10-17): every step's wall time, in memory for the end-of-run summary
  # and as one JSON line in the machine-local ledger when the run declared one. It can never
  # fail a step, and a harness that extracts step() alone (tests/verify-tmp-sandbox) sets no
  # ledger, so it records nothing there. bin/gate_report.py reads the ledger.
  STEP_NAMES+=("$name"); STEP_SECS+=("$secs")
  if [ -n "${VERIFY_LEDGER:-}" ]; then
    printf '{"type":"step","run":"%s","ts":"%s","step":"%s","seconds":%s,"exit":%d,"leak":%s}\n' \
      "${VERIFY_RUN_ID:-}" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      "$(printf '%s' "$name" | sed 's/\\/\\\\/g; s/"/\\"/g')" "$secs" "$rc" \
      "$([ $leaked -eq 1 ] && echo true || echo false)" >> "$VERIFY_LEDGER" 2>/dev/null || true
  fi
}

# ci.yml greps for machine-specific paths and fails when it FINDS them, so the exit codes
# invert: git grep returns 1 for "clean" and 0 for "violations". Do not express that as
# `! git grep …` — that also maps git's own errors (exit 128, e.g. no work tree) to success,
# which is how this step reported PASS while printing "fatal: this operation must be run in
# a work tree". Any exit code other than 0 or 1 is a broken check, not a passing one.
lint_machine_paths() {
  local out rc
  out="$(git grep -nE "/(Users|sessions)/[a-z]" -- "*.py" 2>&1)"; rc=$?
  case $rc in
    1) echo "no hard-coded machine paths in tracked *.py"; return 0 ;;
    0) echo "$out"; return 1 ;;
    *) echo "git grep could not run (exit $rc): $out"; return 2 ;;
  esac
}

VERIFY_BRANCH="$(git rev-parse --abbrev-ref HEAD)"; VERIFY_HEAD="$(git rev-parse --short HEAD)"
echo "verify.sh — $VERIFY_BRANCH @ $VERIFY_HEAD"
echo "─────────────────────────────────────────────────────────────────────"

# --- telemetry (R2, 2026-10-17): what this run costs, step by step ---
# Every step appends one JSON line to a machine-local ledger (outside the repo, like the egress
# probe's cache); the run appends a summary line at the end. bin/gate_report.py turns 90 days of
# it into the three answers nobody had: how long the gate takes and which steps are the cost,
# which steps fail and when they last did, and which have NEVER failed (perfect, or vacuous —
# docs/SILENT_SHRINK_CHECKLIST.md §D). CLERKSHIP_VERIFY_LEDGER= (empty) switches recording off;
# an unwritable ledger is skipped silently — telemetry never blocks a push.
VERIFY_RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$"
VERIFY_RUN_T0="$(perl -MTime::HiRes=time -e 'printf "%.3f", time' 2>/dev/null || date +%s)"
STEP_NAMES=(); STEP_SECS=()
VERIFY_LEDGER="${CLERKSHIP_VERIFY_LEDGER-${XDG_STATE_HOME:-${HOME:-/tmp}/.local/state}/clerkship/verify-ledger.jsonl}"
if [ -n "$VERIFY_LEDGER" ] && ! mkdir -p "$(dirname "$VERIFY_LEDGER")" 2>/dev/null; then VERIFY_LEDGER=''; fi

# --- the shared .git/config is still this repository's own ---
# Every worktree reads one .git/config, and a fixture that inherits a hook's GIT_DIR writes into
# it: core.bare=true + a fixture [user] on 2026-08-20, and again on 2026-09-24 with a
# `filter.lfs … = cat` that switched Git-LFS off. Checked FIRST, so a corrupted config is named
# before forty steps fail for no stated reason, and again as the LAST step below, so a suite that
# corrupts it during this very run fails the run instead of breaking the next session.
step "unit — git config health"             python3 bin/check_git_config_health.py --self-test
step "git config health (before the run)"   python3 bin/check_git_config_health.py

# --- contract: CLAUDE.md and AGENTS.md are byte-identical (CI enforces this) ---
step "CLAUDE.md/AGENTS.md byte-parity"      diff -q CLAUDE.md AGENTS.md
step "unit — agent guide contract"          python3 bin/check_agent_guide.py --self-test
step "agent guide contract (index + tags)"  python3 bin/check_agent_guide.py
step "unit — monolith ratchet"              python3 bin/check_monolith_ratchet.py --self-test
step "monolith ratchet (attest.mjs shrinks)" python3 bin/check_monolith_ratchet.py

# --- contract: this script still mirrors ci.yml's gate (it silently drifted before) ---
# Two directions since 2026-10-04. Mirroring (ci.yml → here) only asks whether the two gate
# files agree with each other; a bin/check_* on NEITHER agreed perfectly and was invisible —
# two of 29 were, one for a month. The reverse direction fails on any checker named by
# neither file, with a capped shrink-only UNGATED list for the deliberate exceptions.
step "unit — gate coverage"                 python3 bin/check-verify-coverage.py --self-test
step "gate coverage vs ci.yml + ungated"    python3 bin/check-verify-coverage.py
# ADVISORY, local only (CI is always a fresh checkout). On 2026-10-04 the primary checkout sat
# on a branch 11 days / 580 commits behind main, and from there the citation gate looked
# "missing": not in bin/, not in this file, nothing said why. This prints a NOTICE past 7 days
# (CLERKSHIP_FRESHNESS_MAX_DAYS, --max-days, --max-commits) and never fails the run — a feature
# branch is supposed to be behind main. No fetch, no network; it reads the local origin/main.
step "unit — checkout freshness"            python3 bin/check_primary_checkout_freshness.py --self-test
step "checkout freshness (advisory)"        python3 bin/check_primary_checkout_freshness.py
# The sibling contract. check-verify-coverage.py asks whether every CI step has a local
# equivalent; this asks whether every falsification is RUN BY ANYTHING. Both exist because a
# gate nobody executes looks exactly like a gate.
step "unit — vacuity checker"               python3 bin/check_vacuity.py --self-test
step "every falsification is on a gate"     python3 bin/check_vacuity.py
step "unit — PR preflight"                  python3 bin/pr_preflight.py --self-test
step "unit — attestation authorship"        python3 bin/check_attestation_authorship.py --self-test
step "attestation authorship"               python3 bin/check_attestation_authorship.py
# The repository is public: no API key or secret-shaped string may sit outside a netlify/functions/
# folder (docs/agent-guide/gates.md). Tree scan for what is here now, range scan for a key added in
# one commit and removed in the next. Its CI twin is .github/workflows/secret-scan.yml, not a ci.yml
# step. Findings never echo the matched text.
step "unit — secret scan"                   python3 bin/check_secrets.py --self-test
step "secret scan (tracked tree)"           python3 bin/check_secrets.py
step "secret scan (commits since base)"     python3 bin/check_secrets.py --range "${CLERKSHIP_PR_BASE:-origin/main}"
# The advisory second-opinion reviewer (.github/workflows/second-opinion-review.yml) sends patches
# to an outside API: its self-test proves curriculum content is left out and secret- and
# PHI-shaped strings are scrubbed before anything leaves. Offline; no key needed.
step "unit — second-opinion review scrub"  python3 bin/second_opinion_review.py --self-test
# The sibling question. Authorship asks WHO signed; this asks WHAT they signed — every
# reviewed row must name the text it attested, and the name must still fit. Drift is a
# notice here and exits 0 on purpose (see the tool's docstring); an unbound, malformed or
# unshipped-and-unlisted row is a finding.
step "unit — attestation hashes"            python3 bin/check_attestation_hashes.py --self-test
step "attestation hashes"                   python3 bin/check_attestation_hashes.py
# The third question, about the DIFF rather than the ledger: who may promote an attestation,
# and in what company. A content PR may register and demote; only the console, on
# attest/pending, may promote. On a branch stacked on an unmerged PR the default base is
# merge-base with origin/main and so includes the PARENT's commits — push with
# CLERKSHIP_PR_BASE=origin/<parent-branch> git push and the gate compares against the parent.
step "unit — governance/content separation" python3 bin/check_governance_separation.py --self-test
step "governance/content separation"        python3 bin/check_governance_separation.py
# The fourth question, and the one #640 walked through: may a commit change the RULES and the
# work the rules govern at the same time? #640 wrote a governance rule into CLAUDE.md from
# inside a 926-line content PR; #672 then invoked that rule to bypass review. Enforced per
# COMMIT, not per PR — per-PR still lets both land in one merge. Same base convention as the
# step above: CLERKSHIP_PR_BASE overrides it on a stacked branch.
step "unit — policy/content separation"     python3 bin/check_policy_content_separation.py --self-test
step "policy/content separation"            python3 bin/check_policy_content_separation.py --base "${CLERKSHIP_PR_BASE:-origin/main}"
# And the citation gate the two drafts never shipped. #672's 43-of-47 wrong citations passed
# every gate here because NONE of them carried a DOI or PMID, so the liveness check in
# surveillance/ had nothing to look at. This requires the identifier (allowlist capped at 3,
# shrink-only) and then checks it resolves to the paper CLAIMED, against a committed cache —
# no network, so it cannot flake. docs/superpowers/specs/2026-09-27-citation-attribution-gate-ruling.md
step "unit — citation attribution"          python3 bin/check_citation_attribution.py --self-test
step "citation attribution"                 python3 bin/check_citation_attribution.py
# The repository is public; the owner's Practice Studio is private. No studio address, project
# identifier, recording, image or ElevenLabs voice identifier may enter a tracked file or a
# commit being pushed (backlog I-05, 2026-12-12). The tree scan covers what is here now; the
# range scan covers a secret added in one commit and removed in the next. Findings never echo
# the matched text. Same base convention as the separation guards above.
step "unit — studio boundary"               python3 bin/check_studio_boundary.py --self-test
step "studio boundary (tracked tree)"       python3 bin/check_studio_boundary.py
step "studio boundary (commits since base)" python3 bin/check_studio_boundary.py --range "${CLERKSHIP_PR_BASE:-origin/main}"
# Option B is deliberately NOT a gate — it is a scheduled sweep whose job is working the
# allowlist down (surveillance-citations.yml). Only its falsification runs here, because
# check_vacuity.py is right that a --self-test nothing invokes is not a falsification.
step "unit — allowlist audit"               python3 bin/audit_citation_allowlist.py --self-test

# --- python validators ---
# This block mirrors the python half of ci.yml's build-test-validate job, step for step.
# It used to carry only the four registry/topic/attestation validators, which is how #377
# shipped a broken tests/maintenance and a broken tool inventory, and how #380 shipped a
# broken test_longitudinal_case — none of those three suites ran here. The "gate coverage"
# step at the bottom now fails if ci.yml grows a gate this file does not mirror.
A=13_Faculty_Resources/_automation
step "validate_registry_schemas"            python3 $A/validate_registry_schemas.py
step "test_validate_registry_schemas"       python3 $A/test_validate_registry_schemas.py
step "unit — curriculum contract"            python3 $A/test_validate_curriculum.py
step "unit — MS3 welcome compass"            python3 $A/site_build/test_welcome_compass.py
step "validate_topic_meta"                  python3 $A/validate_topic_meta.py
# Six passing tests for topic_meta's safety contract that ran NOWHERE — found by
# bin/check_vacuity.py, which is why that checker is a step above. Its own docstring says it
# exists because "validate_topic_meta.py has no existing harness", and then no gate ever ran
# the harness. (test_validate_curriculum.py was the same defect and is now the step above,
# wired by #527, which also repaired the seven accept-cases its stale fixture had been
# failing since safetyKit `triggers` became mandatory on 2026-08-28 — for months, silently,
# because nothing ran the file. Two people hitting the same rot is the argument for the
# checker, not against it.)
step "test_validate_topic_meta_safety"      python3 $A/test_validate_topic_meta_safety.py
# ci.yml runs this validator's own unit suite inside the "Test — SP Interview and managed
# proxy" step, which check-verify-coverage.py exempts wholesale — so until 2026-09 it ran
# in CI and nowhere else. A change to validate_attestation_consistency.py that broke its
# synthetic-root fixtures therefore passed a green local gate and failed in CI twenty
# minutes later. One line closes that.
step "test_validate_attestation_consistency" python3 $A/test_validate_attestation_consistency.py
step "validate_attestation_consistency"     python3 $A/validate_attestation_consistency.py
step "unit — canonical claim scoping"      python3 bin/validate_canonical_claims.py --self-test
step "canonical clinical claims"            python3 bin/validate_canonical_claims.py
step "unit — scheduled maintenance"         bash -c "python3 -m unittest discover -s tests/maintenance -p 'test_*.py'"
step "validate_scheduled_workflows"         python3 $A/maintenance/validate_scheduled_workflows.py
step "unit — media guard"                   python3 $A/site_build/test_media_guard.py
step "unit — shared build logic"            python3 $A/site_build/test_common.py
step "unit — analytics allowlist"           python3 $A/site_build/test_analytics_events.py
step "analytics allowlist freshness"        python3 $A/site_build/analytics_events.py --check
step "book library ISBN-13 consistency"     python3 bin/derive_isbn13.py --check
# metrics/node_modules is gitignored (matches sp-proxy's own pattern further below);
# ci.yml's "Install — metrics collector dependencies" step covers a fresh checkout
# there, so mirror it here rather than let a fresh clone fail this step for a reason
# that has nothing to do with the code under test.
if [ ! -d metrics/node_modules/@netlify/blobs ]; then
  echo "  ....  installing metrics collector deps (required by metrics/tests/*)"
  npm --prefix metrics ci >/dev/null 2>&1 || true
fi
step "unit — metrics collector"             bash -c "cd metrics && node --test tests/*.test.mjs"
step "unit — pairing block renderer"        python3 $A/site_build/test_pairings_block.py
step "unit — topic hub block"               python3 $A/site_build/topic_hub_block.py --self-test
step "unit — front door catalog"            python3 $A/site_build/test_frontdoor_catalog.py
step "unit — path coverage"                 python3 bin/check_path_coverage.py --self-test
step "path coverage (report-only)"          python3 bin/check_path_coverage.py
step "unit — evidence registry"             python3 tools/evidence_registry/test_registry.py
step "unit — claim sweep"                   bash -c "python3 -m unittest discover -s tests/evidence -t . -p 'test_*.py'"
step "validate_evidence_registry"           python3 tools/evidence_registry/validate.py --check-generated
step "unit — citation surveillance"         python3 $A/surveillance/bin/run_citation_check.py --self-test
step "unit — resource intake"               python3 $A/surveillance/bin/run_resource_intake.py --self-test
step "test_validate_claim_anchors"          python3 $A/test_validate_claim_anchors.py
step "validate_claim_anchors"               python3 $A/validate_claim_anchors.py
step "unit — evidence annotations"          python3 $A/validate_evidence_annotations.py --self-test
step "validate_evidence_annotations"        python3 $A/validate_evidence_annotations.py
# Both audits below are RATCHETS (docs/RATCHETS.md): the finding counts each one reports are
# pinned in a committed bin/*_baseline.json beside the tool, a rise fails, a fall is a note, and
# `--update-baseline` lowers the pin as part of a reviewed reduction. Until 2026-09-16 the span
# audit gated REWORDED sentences only, so the pott-2022 defect it was built for -- a clause
# deleted MID-sentence classifies as EDITED -- exited 0, and a wrong cache path printed
# "0 clean ... 49 uncached" and passed. Both are red now. The --self-test proves a synthetic
# regression exits 1 and the live tree exits 0; check_vacuity.py requires it on a hard step.
step "unit — span audit"                    python3 bin/verify_spans.py --self-test
step "span audit (verbatim vs paper)"       python3 bin/verify_spans.py
step "unit — research dock"                 python3 bin/research-dock.py --self-test
step "research return dock"                 python3 bin/research-dock.py check --strict
# Two gates here, ONE principle: a gate may only block on something the person in front of
# it can actually fix. They reach it by different routes, which is why the flags differ.
#   - The DOCK blocks, but narrowly. `--strict` exits 1 on BLOCKING defects only -- a
#     property of the tracked JSON, wrong in every checkout and fixable in seconds. It never
#     exits on advisory ones: staleness, or a `returnFile` that exists only in the checkout
#     that owns the returns (they are gitignored, so ~25 worktrees carry the registry without
#     the answers). See `Defect` in bin/research-dock.py. Before this split the step ran
#     WITHOUT --strict and the exit code was `1 if args.strict else 0`, so it printed defects
#     and passed while the doc called it a gate.
#   - STANDARDS COVERAGE reports. An undecided standards unit is a faculty decision, not a
#     file anyone can edit, so it must never stop a clinical correction from being pushed.
#     `--strict` exists there for deliberate use.
# `--self-test` BLOCKS for both: it is a real falsification and check_vacuity.py requires it.
step "unit — standards coverage"            python3 bin/check_standards_coverage.py --self-test
step "standards spine coverage"             python3 bin/check_standards_coverage.py
# The vocabulary is data now, and six literals in two languages have to agree with it. The
# --self-test BLOCKS (check_vacuity.py requires a falsification to be on a gate, and this
# one ends by asserting the LIVE tree agrees, so a real drift fails here). The plain run
# REPORTS: a vocabulary gap is a curriculum decision, not a broken file, and must never be
# able to stop a clinical correction from being pushed. Same split as standards coverage.
step "unit — vocabulary registry"           python3 bin/check_vocabulary.py --self-test
step "vocabulary vs code sites"             python3 bin/check_vocabulary.py
step "unit — qbank coherence"              python3 bin/check_qbank_coherence.py --self-test
# WP-7 / WP-8 (2026-09-24). The length-cue ratchet also runs for real, beside qbank coherence
# below. The blueprint report runs ONLY its --self-test: no attested item carries a blueprint
# tag yet, so the report itself exits 2 (a PARTIAL distribution is could-not-check, never a
# pass) and would block every push until tagging is complete. The content PR that tags the
# last attested item pins bin/qbank_blueprint_baseline.json with --update-baseline and adds
# the report here as its own step.
step "unit — qbank length cue"              python3 bin/check_qbank_length_cue.py --self-test
step "unit — qbank blueprint report"        python3 bin/qbank_blueprint_report.py --self-test
# Four tools shipped a --self-test that NO gate invoked — found by bin/check_vacuity.py after
# Codex pointed out it was inventorying only test FILES, not the --self-test modes its own
# doctrine calls the paired falsification. Each passes; none needed an exemption. The guards
# themselves run on a schedule or on demand, but a falsification that never runs is worth
# nothing wherever its guard runs.
step "unit — decision drift"                python3 bin/check_decision_drift.py --self-test
step "unit — ruleset drift"                 python3 bin/check_ruleset_drift.py --self-test
# Only the SELF-TEST runs here. The real sweep needs `gh`, `npm audit --include=dev`
# and every local worktree, so it is a monthly, human-run step whose receipt
# monthly_review.py ages -- exactly like check_ruleset_drift.py --check-bypass. A
# stale claim needs a person to re-verify it, not a red build.
step "unit — stale claims"                  python3 bin/check_stale_claims.py --self-test
step "unit — claim exposure"                python3 bin/claim_exposure.py --self-test
step "unit — offrunner findings"            python3 bin/verify_findings_offrunner.py --self-test
# A fifth joined that class straight away: #536 (WP-5p) shipped bin/check_twin_parity.py with
# a --self-test that no gate ran, because #548's branch was cut before the tool existed. Same
# defect, one merge later — which is the argument for the mechanical check, not against it.
step "unit — twin parity"                   python3 bin/check_twin_parity.py --self-test
# Only the SELF-TEST runs here, for the same reason as the two above: the real check reads
# production deploy state from the Netlify API and needs a NETLIFY_AUTH_TOKEN that only the
# owner holds. The daily steward is maintenance-production-canary.yml; this proves the
# classifier can still fail -- that a real build failure is a finding, that a
# no-content-change cancel is not, and that an unrecognised deploy state is a finding rather
# than a pass. Without that last one the alarm would quietly match nothing.
step "unit — netlify deploy health"         python3 bin/check_netlify_deploy_health.py --self-test
# The preview gate (2026-09-25) runs for real inside that same daily steward. Its self-test runs
# here because it also checks the COMMITTED ruleset: every Netlify preview main requires must
# come from a site in SITES -- so a new required preview check for a site nobody watches fails
# this push instead of silently stranding every PR, which is what #802 did for seven hours.
step "unit — netlify preview gate"          python3 bin/check_preview_gate.py --self-test
# Currency guards (2026-09-18). Only the SELF-TESTS run here for the first two: the real
# source-integrity run asks PubMed and Crossref for every identified source (~60s, real egress,
# and a datacenter runner is bot-blocked by some hosts), and the real cadence run is a faculty
# queue — 8 monthly-cadence sources were 41 days overdue on the day it was written, and an
# overdue review needs a person, not a red push. The ICD check is offline (its code tables are
# committed under bin/data/), so it runs for real: a retiring F-code fires BEFORE October 1.
step "unit — source integrity"              python3 bin/check_source_integrity.py --self-test
step "unit — review cadence"                python3 bin/check_review_cadence.py --self-test
# Same posture for the instrument-route sweep (INV-IR2's online half): the real run probes
# every custodian site and is dev-only by its own docstring — flaky by nature, and Netlify
# egress and the sandbox block those hosts. Only the SELF-TEST runs here, against a loopback
# stub: a dead route exits 1, HEAD-refused-but-GET-served is not a false alarm, an empty
# registry is exit 2 not a pass, and --stamp dates only an instrument whose every route passed.
# Until 2026-10-04 this file had no falsification at all and sat on no gate.
step "unit — instrument link sweep"         python3 bin/check_instrument_links.py --self-test
step "unit — icd-10-cm codes"               python3 bin/check_icd_codes.py --self-test
step "icd-10-cm codes in force"             python3 bin/check_icd_codes.py
# Only the SELF-TEST runs here: the real comparison fetches a newer abstract from Europe PMC
# for one (source, DOI) pair a human names, after the source-integrity job has reported a
# supersession. Advisory by design -- the located sentences are the evidence, the verdict a pointer.
step "unit — claim direction"                python3 bin/check_claim_direction.py --self-test
# Ratchet against bin/check_qbank_coherence_baseline.json (pairs = 0 today); the pin is what
# the --self-test step above asserts the exit code against. See the span-audit comment above.
step "qbank coherence"                     python3 bin/check_qbank_coherence.py
# Reviewer instructions pasted as learner text ("Rewrite the item…, e.g. stem: '…' keyed to '…'"):
# the 2026-09-01 remediation shipped three into the audio-quiz decks and every validator passed,
# because each is a valid string (2026-09-24 peer review, pattern A / decision J5). A ratchet
# against bin/editorial_leaks_baseline.json (16 today, all in those three items across both deck
# copies); the self-test plants every pattern and asserts the live tree agrees with the pin.
step "unit — editorial leaks"               python3 bin/check_editorial_leaks.py --self-test
step "editorial leaks in learner text"      python3 bin/check_editorial_leaks.py
# Ratchet against bin/qbank_length_cue_baseline.json (attested 125, live 155 on 2026-09-25): an
# item whose keyed option is the UNIQUELY longest rewards test-wiseness, not knowledge (WP-7,
# target attested <= 35%). A rise fails; a rewrite batch lowers the pin with --update-baseline.
step "qbank length cue (WP-7)"              python3 bin/check_qbank_length_cue.py
# Ratchet against bin/essentials_visuals_baseline.json (21 of 32 on 2026-11-09): the number of
# Essentials reading pages with no table and no figure. A rise fails -- a new Essentials page
# arrived as prose only, or an edit stripped a page's only table; a fall prints the command that
# lowers the pin. It counts presence, not quality: the faculty read at attestation is the check
# on what a table says.
# How We Know has two editions from one generator: the faculty prototype (with the correction
# case studies) and the learner-facing one without them (faculty decision 2026-11-09). The
# self-test renders both from a fixture and proves the public edition drops the history and
# nothing else, and that assert_public() rejects the full edition.
step "unit — how-we-know editions"          python3 bin/build_how_we_know.py --self-test
step "unit — essentials visuals"            python3 bin/check_essentials_visuals.py --self-test
step "essentials visuals (ratchet)"         python3 bin/check_essentials_visuals.py
step "unit — bedside activities"            python3 bin/check_bedside_activities.py --self-test
step "bedside activities (ratchet)"         python3 bin/check_bedside_activities.py
# DECISION: qbank-drafts-phone-attestable (2026-09-29). Every live draft must pass the console's
# own qbank-rules.mjs (gate = ready): the phone never offers Attest for a flagged question, and on
# 2026-09-28 all five drafts had reached main flagged. `--fix` repairs the two mechanical warnings
# (lead-in punctuation/phrasing, evidence citing a file name instead of the page slug).
step "unit — qbank drafts phone-attestable"  node bin/check-qbank-drafts.mjs --self-test
step "qbank drafts phone-attestable"         node bin/check-qbank-drafts.mjs
step "twin parity (audience copies)"        python3 bin/check_twin_parity.py
step "test_generate_evidence_drill"         python3 $A/test_generate_evidence_drill.py
step "evidence drill is regenerated"        python3 $A/generate_evidence_drill.py --check
step "test_longitudinal_case"               python3 $A/test_longitudinal_case.py
step "unit — shelf/COMAT qbank"             python3 09_Exam_Prep/shelf_comat_bank/engine/test_qbank.py
step "test_family_systems_scenarios"        python3 $A/test_family_systems_scenarios.py
step "test_validate_rotation_edition_schema"  python3 $A/test_validate_rotation_edition_schema.py
step "validate_rotation_edition_schema"     python3 $A/validate_rotation_edition_schema.py
step "test_validate_rotation_edition_catalog" python3 $A/test_validate_rotation_edition_catalog.py
step "test_reconnect_snapshot_provenance"   python3 $A/test_validate_reconnect_snapshot_provenance.py
step "validate_reconnect_snapshot_provenance" python3 $A/validate_reconnect_snapshot_provenance.py
step "test_sync_from_reconnect"         python3 $A/test_sync_from_reconnect.py
# Pharmacy (spec 02): offline registry gate, its tests, the RX# deck freshness check, and the
# label pins (check_label_drift.py --offline; the network check itself is dev-only).
step "test_validate_pharmacy"              python3 $A/pharmacy/test_validate_pharmacy.py
step "validate_pharmacy"                   python3 $A/pharmacy/validate_pharmacy.py
step "test_build_rx_deck"                  python3 $A/pharmacy/test_build_rx_deck.py
step "rx deck is regenerated"              python3 $A/pharmacy/build_rx_deck.py --check
step "test_build_pharmacy_public"          python3 $A/pharmacy/test_build_pharmacy_public.py
step "test_check_label_drift"              python3 $A/pharmacy/test_check_label_drift.py
step "label pins agree with the receipt"   python3 $A/pharmacy/check_label_drift.py --offline
step "unit — surface governance"            python3 $A/test_surface_governance.py
step "unit — tool governance"               python3 $A/test_validate_tool_governance.py
step "validate_tool_governance"             python3 $A/validate_tool_governance.py
# Care aftercare packet inserts (PR A). build_and_check.sh runs these too, but its "$LIB/..." paths
# are invisible to bin/check_vacuity.py, which then reports the test file as a falsification no
# gate runs. Same defect, same fix as test_validate_curriculum.py above.
step "unit — care inserts"                  python3 $A/test_validate_care_inserts.py
step "validate_care_inserts"                python3 $A/validate_care_inserts.py
step "lint — no hard-coded machine paths"   lint_machine_paths
# ci.yml runs this with --compare-ref "$BASE_SHA" on PR events; the bare form is its own
# else-branch, so local runs get the same immutability contract minus the base comparison.
step "validate_rotation_edition_catalog"    python3 $A/validate_rotation_edition_catalog.py
step "production rotation edition locked"   python3 bin/check-rotation-edition-locked.py
# Flash-card decks (2026-10-04). review.html keys every SM-2 schedule on deck.id + "#" + index
# over 07_…/Landmark_Trials/quizzes.json, which had no schema, no validator and no generator: a
# reorder or an insert silently re-keys every later card's schedule to different content. The
# first step validates both deck copies against quizzes.schema.json (repo root — a schema is a
# governance path, 07_*/ is content), checks what Draft-07 cannot (counts agree, exactly one
# keyed option), then compares every card's fingerprint to the committed pin
# quizzes.fingerprints.json (repo root: gate data that must ride in the same PR as the deck
# edit, which L1 forbids for anything under bin/). In-place edits refresh the pin
# (--update-fingerprints); a reorder, deletion or removed deck may only be written with
# --acknowledge-positional-id-breakage "<why>",
# which logs the shifted ids and the reason INSIDE the pin, so the decision is in the diff.
# This acknowledgment does not migrate, clear or repair learner schedules.
step "unit — deck card stability"           python3 bin/check_deck_card_stability.py --self-test
step "quizzes schema + card ids pinned"     python3 bin/check_deck_card_stability.py
# Item-level review flags (QB `status`; elsewhere `facultyReview.status`) were enforced on ONE
# of six question banks and counted on none. This names every item whose item-level flag is
# open (draft/pending/missing), per bank, in bin/qbank_draft_exposure_allowlist.json against
# caps in the script (CAPS = the 2026-10-04 counts: COMM 16, FAM 8, REASON 4, REASON-RES 5,
# DECK 437 with no block, QB 0). Item metadata only: the five non-QB bank files are hashed whole
# into their host tools' tool-level signatures, which "attestation hashes" above checks and this
# does not. FAIL: an open item not on the list, or more open items than the cap. WARN, exit 0: a
# stale entry or a cap above reality — the content PR that clears a flag cannot edit bin/ (L1),
# so the cleanup is a follow-up governance PR. Report-only: it never changes an item's flag.
step "unit — qbank draft exposure"          python3 bin/check_qbank_draft_exposure.py --self-test
step "qbank draft exposure (ratchet)"       python3 bin/check_qbank_draft_exposure.py

# --- node: root static-regression suite ---
# Scoped to the *.test.mjs glob on purpose: tests/smoke/*.spec.js is a separate Playwright
# suite with its own deps and is not runnable from repo root.
step "node --test tests/*.test.mjs"         bash -c 'node --test tests/*.test.mjs'
step "runtime contract"                     node bin/check-runtime-contract.mjs
step "contrast-check"                       node tests/contrast-check.mjs

# --- "what ships" is one derived file, and it must be current (ADR-002) ---
# Fails when a producer (site_manifest.json, cotw_registry.json, site_extras.py) changed
# and shipped_pages.json was not regenerated. The message prints the --write command.
step "unit — shipped_pages derivation"      python3 $A/site_build/test_shipped_pages.py
step "shipped_pages is current"             python3 $A/site_build/shipped_pages.py --check

# --- faculty console: shared modules + the pending-visibility invariant ---
# The invariant fails when any reviewed.json item at status "pending" is outside the
# console's content universe (now derived from shipped_pages.json) and not on the
# documented NOT_REVIEWABLE_IN_CONSOLE allowlist. That is the check that would have
# caught the July 2026 Case-of-the-Week blind spot on the day it opened.
step "node --test faculty-console/*.test.mjs" bash -c 'node --test faculty-console/*.test.mjs'
step "pending items are visible in console"  node faculty-console/check_pending_visible.mjs

# --- SP: the duplicated state machine and its parity gate ---
# parity.test.mjs imports sp-proxy/netlify/functions/sp.mjs (@netlify/blobs) and
# sp-deploy-manifest.test.mjs imports @netlify/zip-it-and-ship-it — a devDependency.
# Deps must exist and include devDeps even under a user-level `npm config omit=dev`,
# or Node resolves nothing (ERR_MODULE_NOT_FOUND) or, worse, a stale copy from a parent
# node_modules and fails with a misleading assertion error. Install with --include=dev
# whenever either package is missing rather than reporting a false red.
if [ ! -d sp-proxy/node_modules/@netlify/blobs ] || [ ! -d sp-proxy/node_modules/@netlify/zip-it-and-ship-it ]; then
  echo "  ....  installing sp-proxy deps incl. dev (required by parity + deploy-manifest tests)"
  npm --prefix sp-proxy ci --include=dev >/dev/null 2>&1 || true
fi
step "sp-proxy test suite"                  npm --prefix sp-proxy test
step "sp-interview suites (incl. parity)"   bash _prototypes/sp-interview/tests/run-all.sh

# --- hosted Dana faculty preview: the spoken-turn lifecycle and its public build ---
# build.test.mjs imports esbuild (a devDependency) and the Function entry, which pulls
# @netlify/blobs, so install with --include=dev for the same reason sp-proxy does above.
# The paid hosted proof is deliberately absent: `npm --prefix sp-preview run test:hosted`
# makes real provider calls and is opt-in only, here and in ci.yml.
if [ ! -d sp-preview/node_modules/esbuild ] || [ ! -d sp-preview/node_modules/@netlify/blobs ]; then
  echo "  ....  installing sp-preview deps incl. dev (required by the build + handler tests)"
  npm --prefix sp-preview ci --include=dev >/dev/null 2>&1 || true
fi
step "hosted Dana preview suite"            npm --prefix sp-preview test
step "hosted Dana preview public build"     npm --prefix sp-preview run build

# Interview Room gate integrity (the step keeps its old "red-team tier 1" name, as does its ci.yml
# twin, whose name validate_scheduled_workflows.py pins): the automatic S1–S3 checks over every
# reviewed case plus the hand-written B/C/M probes, run against the real sp.mjs gate logic. No
# model call, ~1s, so it belongs in the gate.
# DECISION: sp-redteam-signoff-retired (2026-09-27) — the `--coverage` table was a separate step
# here from 2026-09-26 and failed a push on any reviewed case or gate with no HAND-WRITTEN probe,
# which forced every new case through three PRs. It is a report again
# (`node bin/redteam-offline.mjs --coverage`); S1–S3 in this step cover every reviewed gate.
step "red-team tier 1 (gate integrity)"     node bin/redteam-offline.mjs

# --- build + static QA gate, both sites ---
if [ $QUICK -eq 0 ]; then
  step "build_and_check ms3"                bash 13_Faculty_Resources/_automation/site_build/build_and_check.sh ms3
  step "build_and_check res"                bash 13_Faculty_Resources/_automation/site_build/build_and_check.sh res
elif [ "$TIER" = push ]; then
  echo "  SKIP  build_and_check ms3/res             (--push tier: CI and the deploy previews build both sites — decision prepush-builds-to-ci)"
else
  echo "  SKIP  build_and_check ms3/res             (--quick; NOT a gate run)"
fi

# --- build-OUTPUT contracts: these need the tree the two builds above just produced ---
# Deliberately after the builds and not in tests/: `node --test` runs before BOTH
# build_and_check.sh invocations and _build/ starts absent in CI, so a build-output assertion
# placed there skips exactly where it matters (CLAUDE.md, build-output test paragraph).
# check_crisis_surfaces.py reads _build/ and skips itself, with the rebuild command, whenever
# that tree is absent or older than its inputs — so under --quick it checks a build left over
# from an earlier run if one is current, and says why it checked nothing if not.
step "unit — crisis surfaces checker"       python3 bin/check_crisis_surfaces.py --self-test
step "crisis contacts in the built sites"   python3 bin/check_crisis_surfaces.py

# Design-system drift. Its C4 check reads the BUILT pages, not the sources, because the
# dark-mode stylesheet is injected at build time (common.py) — a tool source can look
# self-consistently light, pass every source-level test, and still ship a page whose ground
# flips to dark while its own ink stays near-black. That is exactly what shipped on five tool
# pages until 2026-09-10 (family-systems.html measured 1.06:1 on production). Placed here,
# after both builds, for the same reason check_crisis_surfaces.py is.
step "unit — design drift checker"          python3 bin/check_design_drift.py --self-test
step "design system drift"                  python3 bin/check_design_drift.py

# Last on purpose: every suite above has run, and a fixture that wrote into the shared config
# while doing so (see the first step) fails this push here rather than the next session.
step "git config health (after the run)"    python3 bin/check_git_config_health.py

# --- telemetry summary: the run's wall time and its five slowest steps ---
VERIFY_RUN_T1="$(perl -MTime::HiRes=time -e 'printf "%.3f", time' 2>/dev/null || date +%s)"
VERIFY_RUN_SECS="$(awk -v a="$VERIFY_RUN_T0" -v b="$VERIFY_RUN_T1" 'BEGIN{printf "%.1f", b-a}')"
if [ ${#STEP_SECS[@]} -gt 0 ]; then
  printf '  timing  %d steps in %ss wall; slowest five:\n' "${#STEP_SECS[@]}" "$VERIFY_RUN_SECS"
  for i in "${!STEP_SECS[@]}"; do printf '%s\t%s\n' "${STEP_SECS[$i]}" "${STEP_NAMES[$i]}"; done \
    | sort -rn | head -5 | awk -F'\t' '{printf "          %8.1fs  %s\n", $1, $2}'
fi
if [ -n "$VERIFY_LEDGER" ]; then
  printf '{"type":"run","run":"%s","ts":"%s","branch":"%s","head":"%s","quick":%d,"tier":"%s","steps":%d,"failed":%d,"seconds":%s}\n' \
    "$VERIFY_RUN_ID" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$VERIFY_BRANCH" "$VERIFY_HEAD" "$QUICK" "$TIER" \
    "${#STEP_SECS[@]}" "${#FAILED[@]}" "$VERIFY_RUN_SECS" >> "$VERIFY_LEDGER" 2>/dev/null || true
  echo "  ledger  $VERIFY_LEDGER  (python3 bin/gate_report.py for the 90-day view)"
fi
echo "─────────────────────────────────────────────────────────────────────"
if [ ${#FAILED[@]} -eq 0 ]; then
  [ "$TIER" = push ] && { echo "PUSH-TIER PASS — every check except the two site builds, which CI runs on the PR (decision prepush-builds-to-ci)"; exit 0; }
  [ $QUICK -eq 1 ] && { echo "QUICK PASS — builds skipped, not a gate run"; exit 0; }
  echo "ALL CHECKS PASSED"
  exit 0
fi
echo "FAILED (${#FAILED[@]}): ${FAILED[*]}"
exit 1
