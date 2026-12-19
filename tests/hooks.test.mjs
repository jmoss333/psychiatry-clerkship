import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { scrubInheritedGitEnv } from './_git_env.mjs';

// Builds git repositories: an inherited GIT_DIR would aim them at the repo running this file.
scrubInheritedGitEnv();

// Drives every Claude Code hook in .claude/hooks/ with canned tool-call JSON and asserts the
// decision it returns, so the hooks are under the same node suite as everything else.
// Contract: PreToolUse hooks print a permissionDecision JSON or nothing (allow); PostToolUse
// and Stop hooks print {"decision":"block"} or additionalContext or nothing.

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hooks = path.join(repo, '.claude', 'hooks');
const settingsPath = path.join(repo, '.claude', 'settings.json');

function runHook(script, input, { env = {}, cwd = repo } = {}) {
  const proc = spawnSync('python3', [path.join(hooks, script)], {
    cwd,
    input: JSON.stringify(input),
    encoding: 'utf8',
    env: cleanEnv({ CLAUDE_PROJECT_DIR: cwd, ...env }),
    timeout: 120_000,
  });
  assert.equal(proc.status, 0, `${script} exited ${proc.status}: ${proc.stderr}`);
  const out = proc.stdout.trim();
  return out ? JSON.parse(out) : null;
}

const decision = (result) => result?.hookSpecificOutput?.permissionDecision ?? 'allow';
const reason = (result) => result?.hookSpecificOutput?.permissionDecisionReason ?? '';

function editCall(file, newString, cwd = repo) {
  return { hook_event_name: 'PreToolUse', tool_name: 'Edit', cwd, tool_input: { file_path: path.join(cwd, file), old_string: 'x', new_string: newString } };
}

// The crisis number under test is read from the data file so this test never hard-codes one.
const crisis = JSON.parse(fs.readFileSync(path.join(repo, 'crisis_resources.json'), 'utf8'));
const lifeline = crisis.resources.find((r) => /lifeline/i.test(r.name));
const lifelineDigits = lifeline.contact.match(/\d{3,}/)[0];

// Git exports GIT_DIR and friends into hooks; a fixture repo must not inherit them or its
// writes land in the real repository (bin/verify.sh documents the 2026-08-20 incident).
function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  return env;
}

function tmpRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clerkship-hooks-'));
  const git = (...args) => {
    const p = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: cleanEnv() });
    assert.equal(p.status, 0, `git ${args.join(' ')} failed: ${p.stderr}`);
    return p.stdout;
  };
  git('init', '-q');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'user.name', 'Fixture');
  git('config', 'commit.gpgsign', 'false');
  return { dir, git };
}

const POINTER = 'version https://git-lfs.github.com/spec/v1\noid sha256:' + 'a'.repeat(64) + '\nsize 12345\n';

// ---------------------------------------------------------------- settings.json

test('settings.json wires every hook to a script that exists', () => {
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const events = Object.keys(settings.hooks);
  assert.deepEqual(events.sort(), ['PostToolUse', 'PreToolUse', 'SessionStart', 'Stop']);
  for (const [event, groups] of Object.entries(settings.hooks)) {
    for (const group of groups) {
      for (const hook of group.hooks) {
        assert.equal(hook.type, 'command');
        const m = hook.command.match(/\.claude\/hooks\/([\w.]+)/);
        assert.ok(m, `${event}: command must reference a script under .claude/hooks/: ${hook.command}`);
        assert.ok(fs.existsSync(path.join(hooks, m[1])), `${event}: ${m[1]} missing`);
        assert.ok(hook.command.includes('$CLAUDE_PROJECT_DIR'), `${event}: use $CLAUDE_PROJECT_DIR for the path`);
        assert.equal(typeof hook.timeout, 'number');
      }
    }
  }
});

test('hook scripts carry no hard-coded crisis numbers or machine paths', () => {
  const scripts = fs.readdirSync(hooks).filter((f) => /\.(py|sh)$/.test(f));
  assert.ok(scripts.length >= 6, 'expected the hook scripts to be present');
  for (const file of scripts) {
    const text = fs.readFileSync(path.join(hooks, file), 'utf8');
    assert.ok(!text.includes(lifelineDigits), `${file}: crisis numbers are derived from crisis_resources.json at runtime`);
    assert.doesNotMatch(text, /\/(Users|sessions)\/[a-z]/, `${file}: no machine-specific paths`);
  }
});

// ---------------------------------------------------------------- pre_edit_guard

test('pre_edit_guard denies a crisis contact on a learner surface', () => {
  const r = runHook('pre_edit_guard.py', editCall('03_Core_Topics/Mood/mood_disorders_inpatient_teaching.md', `Call ${lifelineDigits} now.`));
  assert.equal(decision(r), 'deny');
  assert.match(reason(r), /crisis-contact/);
  assert.match(reason(r), /crisis-block/);
});

test('pre_edit_guard enforces every registered contact, the emergency-services number included', () => {
  const emergency = crisis.resources.find((r) => /emergency/i.test(r.name));
  const digits = emergency.contact.match(/\d{3,}/)[0];
  const r = runHook('pre_edit_guard.py', editCall('04_Acute_and_Safety/Agitation_and_Restraint/agitation_restraint_inpatient_teaching.md', `If the patient is unsafe, call ${digits}.`));
  assert.equal(decision(r), 'deny');
  assert.match(reason(r), /crisis-contact/);
  // Spelling the code with one repeated separator is still the number.
  const d = digits.split('');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('04_Acute_and_Safety/Agitation_and_Restraint/agitation_restraint_inpatient_teaching.md', `Dial ${d.join('-')} first.`))), 'deny');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('04_Acute_and_Safety/Agitation_and_Restraint/agitation_restraint_inpatient_teaching.md', `Dial ${d.join(' ')} first.`))), 'deny');
  // An ICD code, a year, or a mixed run that merely contains the digits is not a hit.
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('03_Core_Topics/Mood/mood_disorders_inpatient_teaching.md', `Code F${d[0]}${d[1]}.${d[2]}, code F${d[0]} ${d[1]}.${d[2]}, the year 1${digits}, and ${digits}0.`))), 'allow');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('03_Core_Topics/Mood/mood_disorders_inpatient_teaching.md', `Item ${d.join('-')}-2 on the list.`))), 'allow');
});

test('pre_edit_guard allows the same number inside crisis_resources.json and in docs', () => {
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('crisis_resources.json', `"contact": "Call or text ${lifelineDigits}"`))), 'allow');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('docs/superpowers/specs/x.md', `Deny ${lifelineDigits} in content.`))), 'allow');
});

// Handoff notes name the crisis contacts in prose and ship on neither site, so the crisis check
// skips them -- but only there, and only while nothing under Handoffs/ ships.
test('pre_edit_guard exempts faculty handoff notes from the crisis check, and nothing else', () => {
  const handoff = '13_Faculty_Resources/Handoffs/some_handoff.md';
  assert.equal(decision(runHook('pre_edit_guard.py', editCall(handoff, `Surfaces carry ${lifelineDigits}.`))), 'allow');
  // A sibling faculty folder is not exempt, and neither is a learner page that merely mentions Handoffs.
  for (const file of ['13_Faculty_Resources/Feedback/feedback.html', '03_Core_Topics/Handoffs/x.md']) {
    const r = runHook('pre_edit_guard.py', editCall(file, `Call ${lifelineDigits}.`));
    assert.equal(decision(r), 'deny', file);
    assert.match(reason(r), /crisis-contact/);
  }
});

test('no shipped page is sourced from Handoffs/, which the crisis check exempts', () => {
  const shipped = JSON.parse(fs.readFileSync(
    path.join(repo, '13_Faculty_Resources/_automation/site_build/shipped_pages.json'), 'utf8'));
  const sources = shipped.pages.flatMap((p) => [p.source, ...(p.extraSources ?? [])]).filter(Boolean);
  assert.ok(sources.length > 100, `read ${sources.length} shipped sources -- expected the full listing`);
  const exempt = sources.filter((s) => s.startsWith('13_Faculty_Resources/Handoffs/'));
  assert.deepEqual(exempt, [], 'a Handoffs/ file now ships: drop it from CRISIS_EXEMPT_PREFIXES');
});

// A content digest is not prose. On 2026-09-28 three of reviewed.json's contentHash/clinicalHash
// values held a short crisis code between two hex letters, and because the pre-commit gate scans a
// staged file whole, every commit that staged the ledger was blocked (the weekly case run stopped
// short of committing). A hex run is built around the code so no digest is hard-coded here.
const emergencyDigits = crisis.resources.find((r) => /emergency/i.test(r.name)).contact.match(/\d{3,}/)[0];
function digestWith(code, length) {
  return `c${code}b${'0f1e2d3c4b5a6978'.repeat(5)}`.slice(0, length);
}

test('a crisis code that is only digits inside a content digest is not a contact', () => {
  for (const code of [lifelineDigits, emergencyDigits]) {
    for (const [file, text] of [
      ['13_Faculty_Resources/reviewed.json', `"clinicalHash": "${digestWith(code, 40)}"`], // git blob sha
      ['13_Faculty_Resources/reviewed.json', `"evidenceHash": "${digestWith(code, 64)}"`], // sha256
      ['13_Faculty_Resources/ledger/keys.json', `"keyId": "${digestWith(code, 16)}"`], // ledger key id
    ]) {
      assert.equal(decision(runHook('pre_edit_guard.py', editCall(file, text))), 'allow', `${file}: ${text}`);
    }
    // The same number as words in the same file is still a contact...
    const ledgerProse = runHook('pre_edit_guard.py', editCall('13_Faculty_Resources/reviewed.json', `"reason": "call ${code} if unsafe"`));
    assert.equal(decision(ledgerProse), 'deny');
    assert.match(reason(ledgerProse), /crisis-contact/);
    // ...and so is a number fused to letters that is not a standalone digest: a URL, a short token.
    const page = '03_Core_Topics/Mood/mood_disorders_inpatient_teaching.md';
    assert.equal(decision(runHook('pre_edit_guard.py', editCall(page, `See ${code}lifeline.org today.`))), 'deny');
    assert.equal(decision(runHook('pre_edit_guard.py', editCall(page, `Token ab${code}cd here.`))), 'deny');
    // Fifteen hex characters is below the shortest digest this repo writes, so it stays scanned.
    assert.equal(decision(runHook('pre_edit_guard.py', editCall(page, `id ${digestWith(code, 15)} here`))), 'deny');
  }
});

test('pre_edit_guard denies dose literals only where the QA gate is hard', () => {
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('tools/rp-taper-planner.html', 'start at 5 mg nightly'))), 'deny');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('_prototypes/sp-interview/sp-interview.pack.json', '"line": "I take 10 mg"'))), 'deny');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('tools/other-tool.html', 'start at 5 mg nightly'))), 'allow');
});

test('pre_edit_guard denies localStorage keys outside cw_/rp_', () => {
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('tools/x.html', "localStorage.setItem('progress', 1)"))), 'deny');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('tools/x.html', "localStorage.setItem('cw_progress', 1); localStorage.getItem('rp_flags')"))), 'allow');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('tests/x.test.mjs', "localStorage.setItem('progress', 1)"))), 'allow');
});

test('pre_edit_guard asks on the PHI heuristic but ignores bibliographic identifiers', () => {
  const phi = runHook('pre_edit_guard.py', editCall('08_Cases_and_Simulation/case-of-the-week/x.md', 'Chart note: MRN on file, DOB recorded.'));
  assert.equal(decision(phi), 'ask');
  assert.match(reason(phi), /phi-heuristic/);
  assert.ok(!/MRN on file/.test(reason(phi)), 'reason must not echo the matched text');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('08_Cases_and_Simulation/case-of-the-week/x.md', 'See PMID 29792475 and doi:10.1037/pst0000172.'))), 'allow');
});

test('pre_edit_guard asks when an instrument name meets item-shaped text', () => {
  const items = ['PHQ-9 administration notes', '1. first made-up stem used only by this test', '2. second made-up stem used only by this test', '3. third made-up stem used only by this test'].join('\n');
  const r = runHook('pre_edit_guard.py', editCall('02_Clinical_Skills/Screeners/x.md', items));
  assert.equal(decision(r), 'ask');
  assert.match(reason(r), /instrument-reproduction/);
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('02_Clinical_Skills/Screeners/x.md', 'Teach how to give the PHQ-9 and what a negative result fails to rule out.'))), 'allow');
});

test('pre_edit_guard locates an HTML Edit on disk and skips the PHI pass inside <script>', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clerkship-script-'));
  fs.mkdirSync(path.join(dir, 'tools'));
  const file = path.join(dir, 'tools', 'x.html');
  fs.writeFileSync(file, '<p>Synthetic case.</p>\n<script>\nconst timeout = 12345678;\n</script>\n');
  const edit = (oldString, newString) => ({ hook_event_name: 'PreToolUse', tool_name: 'Edit', cwd: dir, tool_input: { file_path: file, old_string: oldString, new_string: newString } });
  assert.equal(decision(runHook('pre_edit_guard.py', edit('const timeout = 12345678;', 'const timeout = 87654321;'), { cwd: dir })), 'allow');
  const multi = { hook_event_name: 'PreToolUse', tool_name: 'MultiEdit', cwd: dir, tool_input: { file_path: file, edits: [{ old_string: 'const timeout = 12345678;', new_string: 'const cacheMs = 86400000;' }] } };
  assert.equal(decision(runHook('pre_edit_guard.py', multi, { cwd: dir })), 'allow');
  const prose = runHook('pre_edit_guard.py', edit('<p>Synthetic case.</p>', '<p>Chart MRN 12345678</p>'), { cwd: dir });
  assert.equal(decision(prose), 'ask');
  assert.match(reason(prose), /phi-heuristic/);
  // An old_string that is not on disk cannot be placed, so the prose pass still runs.
  assert.equal(decision(runHook('pre_edit_guard.py', edit('not in the file', 'MRN 12345678'), { cwd: dir })), 'ask');
  // A range that starts in script but runs through </script> into prose is not script.
  const straddle = runHook('pre_edit_guard.py', edit('const timeout = 12345678;\n</script>\n', 'const timeout = 1;\n</script>\n<p>Chart MRN 12345678</p>\n'), { cwd: dir });
  assert.equal(decision(straddle), 'ask');
  assert.match(reason(straddle), /phi-heuristic/);
  // A replacement that closes the block itself can land prose after it.
  assert.equal(decision(runHook('pre_edit_guard.py', edit('const timeout = 12345678;', 'const t = 1;</script><p>Chart MRN 12345678</p><script>'), { cwd: dir })), 'ask');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pre_edit_guard denies machine paths in tracked python', () => {
  const machine = '/' + 'Users' + '/someone/repo';
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('bin/tool.py', `ROOT = "${machine}"`))), 'deny');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('docs/notes.md', `ROOT = "${machine}"`))), 'allow');
});

test('pre_edit_guard ignores files outside the repository (scratchpad scripts)', () => {
  const machine = '/' + 'Users' + '/someone/repo';
  const outside = path.join(os.tmpdir(), 'clerkship-scratch', 'helper.py');
  const call = { hook_event_name: 'PreToolUse', tool_name: 'Write', cwd: repo, tool_input: { file_path: outside, content: `ROOT = "${machine}"\nprint(${lifelineDigits})` } };
  assert.equal(decision(runHook('pre_edit_guard.py', call)), 'allow');
});

test('pre_edit_guard PHI pass skips script code and the governed shell', () => {
  const tool = '<p>Synthetic case.</p><script>var cacheMs = 86400000; var seed = 12345678;</script>';
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('tools/x.html', tool))), 'allow');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('13_Faculty_Resources/_automation/site_build/spa_index.html', 'var id = 12345678;'))), 'allow');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('13_Faculty_Resources/_automation/site_build/frontdoor/fd_data.js', 'var id = 12345678;'))), 'allow');
  assert.equal(decision(runHook('pre_edit_guard.py', editCall('tools/x.html', '<p>Chart MRN 12345678</p>'))), 'ask');
});

test('pre_edit_guard reads Write content and MultiEdit edits, and denies win over asks', () => {
  const write = { hook_event_name: 'PreToolUse', tool_name: 'Write', cwd: repo, tool_input: { file_path: path.join(repo, 'tools/rp-new.html'), content: 'dose 2 mg; MRN noted' } };
  const r = runHook('pre_edit_guard.py', write);
  assert.equal(decision(r), 'deny');
  assert.match(reason(r), /dose-literal/);
  const multi = { hook_event_name: 'PreToolUse', tool_name: 'MultiEdit', cwd: repo, tool_input: { file_path: path.join(repo, 'tools/x.html'), edits: [{ old_string: 'a', new_string: 'fine' }, { old_string: 'b', new_string: "localStorage.setItem('bad', 1)" }] } };
  assert.equal(decision(runHook('pre_edit_guard.py', multi)), 'deny');
});

test('pre_edit_guard allows on malformed or empty input', () => {
  assert.equal(runHook('pre_edit_guard.py', { tool_input: {} }), null);
  assert.equal(runHook('pre_edit_guard.py', editCall('03_Core_Topics/x.md', '')), null);
});

// ---------------------------------------------------------------- lfs_guard

test('lfs_guard denies bulk git staging when git-lfs is absent and media phantoms exist', () => {
  const { dir, git } = tmpRepo();
  fs.writeFileSync(path.join(dir, 'brief.m4a'), POINTER);
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n');
  git('add', '.');
  git('commit', '-q', '-m', 'seed');
  fs.appendFileSync(path.join(dir, 'brief.m4a'), '\n');
  const call = (command) => ({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: dir, tool_input: { command } });
  const env = { CLERKSHIP_FORCE_NO_LFS: '1' };
  assert.equal(decision(runHook('lfs_guard.py', call('git add -A && git commit -m x'), { env, cwd: dir })), 'deny');
  assert.equal(decision(runHook('lfs_guard.py', call('git add brief.m4a'), { env, cwd: dir })), 'deny');
  assert.equal(decision(runHook('lfs_guard.py', call('git checkout -- .'), { env, cwd: dir })), 'deny');
  // Long options and whole-tree pathspecs are bulk operations too.
  assert.equal(decision(runHook('lfs_guard.py', call('git add --update'), { env, cwd: dir })), 'deny');
  assert.equal(decision(runHook('lfs_guard.py', call('git add :/'), { env, cwd: dir })), 'deny');
  assert.equal(decision(runHook('lfs_guard.py', call('git add --all && git commit -m x'), { env, cwd: dir })), 'deny');
  assert.equal(decision(runHook('lfs_guard.py', call('git stash'), { env, cwd: dir })), 'deny');
  assert.equal(decision(runHook('lfs_guard.py', call('git commit --all -m x'), { env, cwd: dir })), 'deny');
  assert.equal(decision(runHook('lfs_guard.py', call('git add README.md'), { env, cwd: dir })), 'allow');
  assert.equal(decision(runHook('lfs_guard.py', call('git add --ignore-removal README.md'), { env, cwd: dir })), 'allow', '--ignore-removal is --no-all, not a sweep');
  assert.equal(decision(runHook('lfs_guard.py', call('git add --no-ignore-removal'), { env, cwd: dir })), 'deny', '--no-ignore-removal is --all');
  // --pathspec-from-file is judged by what the file lists, not by the option.
  fs.writeFileSync(path.join(dir, 'paths.txt'), 'README.md\n');
  assert.equal(decision(runHook('lfs_guard.py', call('git add --pathspec-from-file=paths.txt'), { env, cwd: dir })), 'allow');
  assert.equal(decision(runHook('lfs_guard.py', call('git add --pathspec-from-file paths.txt'), { env, cwd: dir })), 'allow');
  fs.writeFileSync(path.join(dir, 'paths.txt'), 'README.md\nbrief.m4a\n');
  assert.equal(decision(runHook('lfs_guard.py', call('git add --pathspec-from-file=paths.txt'), { env, cwd: dir })), 'deny');
  fs.writeFileSync(path.join(dir, 'paths.txt'), '.\n');
  assert.equal(decision(runHook('lfs_guard.py', call('git add --pathspec-from-file=paths.txt'), { env, cwd: dir })), 'deny');
  assert.equal(decision(runHook('lfs_guard.py', call('git add --pathspec-from-file=-'), { env, cwd: dir })), 'deny', 'stdin cannot be inspected');
  assert.equal(decision(runHook('lfs_guard.py', call('git add --pathspec-from-file=missing.txt'), { env, cwd: dir })), 'deny', 'unreadable cannot be inspected');
  assert.equal(decision(runHook('lfs_guard.py', call('git stash list'), { env, cwd: dir })), 'allow');
  assert.equal(decision(runHook('lfs_guard.py', call('git commit -m x'), { env, cwd: dir })), 'allow', 'nothing staged yet');
  assert.equal(decision(runHook('lfs_guard.py', call('git status'), { env, cwd: dir })), 'allow');
  assert.equal(decision(runHook('lfs_guard.py', call('ls -la'), { env, cwd: dir })), 'allow');
  // Once a phantom is staged, a plain commit is denied whatever flags it carries.
  git('add', 'brief.m4a');
  const staged = runHook('lfs_guard.py', call('git commit -m x'), { env, cwd: dir });
  assert.equal(decision(staged), 'deny');
  assert.match(reason(staged), /staged/);
  assert.equal(decision(runHook('lfs_guard.py', call('git commit'), { env, cwd: dir })), 'deny');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- post_edit_validate

test('post_edit_validate re-syncs AGENTS.md from CLAUDE.md and blocks direct AGENTS.md edits', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clerkship-parity-'));
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# guide v2\n');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# guide v1\n');
  const call = (file) => ({ hook_event_name: 'PostToolUse', tool_name: 'Edit', cwd: dir, tool_input: { file_path: path.join(dir, file), old_string: 'a', new_string: 'b' }, tool_response: {} });
  const synced = runHook('post_edit_validate.py', call('CLAUDE.md'), { cwd: dir });
  assert.match(synced.hookSpecificOutput.additionalContext, /re-synced/);
  assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), '# guide v2\n');
  const blocked = runHook('post_edit_validate.py', call('AGENTS.md'), { cwd: dir });
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.reason, /CLAUDE\.md/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('post_edit_validate runs the registry validator for an edited registry', () => {
  const call = { hook_event_name: 'PostToolUse', tool_name: 'Edit', cwd: repo, tool_input: { file_path: path.join(repo, 'crisis_resources.json'), old_string: 'a', new_string: 'b' }, tool_response: {} };
  const r = runHook('post_edit_validate.py', call);
  assert.ok(r, 'expected a validator note');
  assert.match(r.hookSpecificOutput?.additionalContext ?? r.reason ?? '', /validate_crisis_resources\.py/);
  assert.notEqual(r.decision, 'block', `crisis validator should pass on the committed data: ${r.reason}`);
});

/* ADR-002: editing a "what ships" producer without regenerating shipped_pages.json is the
   one new failure mode that design trades for the old silent-invisibility one, so the hook
   catches it at the edit. Both directions are asserted — clean passes, stale blocks. */
test('post_edit_validate checks shipped_pages.json after a producer edit', () => {
  const producers = [
    '13_Faculty_Resources/_automation/site_build/site_manifest.json',
    '13_Faculty_Resources/_automation/site_build/site_extras.py',
    '08_Cases_and_Simulation/case-of-the-week/cotw_registry.json',
  ];
  for (const producer of producers) {
    const call = { hook_event_name: 'PostToolUse', tool_name: 'Edit', cwd: repo, tool_input: { file_path: path.join(repo, producer), old_string: 'a', new_string: 'b' }, tool_response: {} };
    const r = runHook('post_edit_validate.py', call);
    assert.ok(r, `expected hook output for ${producer}`);
    const text = r.hookSpecificOutput?.additionalContext ?? r.reason ?? '';
    assert.match(text, /shipped_pages\.py --check/, producer);
    assert.notEqual(r.decision, 'block', `shipped_pages should be current on HEAD: ${r.reason}`);
  }
});

test('post_edit_validate blocks when a producer edit leaves shipped_pages.json stale', (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'clerkship-stale-producer-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  // Discovery now reads actual tool inputs. Give the isolated producer fixture
  // those inputs so this test still fails for the deliberately added week,
  // rather than an absent module or a missing teaching file.
  const shipped = JSON.parse(fs.readFileSync(path.join(repo,
    '13_Faculty_Resources/_automation/site_build/shipped_pages.json'), 'utf8'));
  const toolInputs = shipped.pages.filter(page => page.kind === 'tool')
    .flatMap(page => [page.source, ...(page.extraSources || [])]);
  for (const rel of new Set([
    '13_Faculty_Resources/_automation/site_build/shipped_pages.py',
    '13_Faculty_Resources/_automation/attestation_hash.py',
    '13_Faculty_Resources/_automation/site_build/teaching_dependencies.py',
    '13_Faculty_Resources/_automation/site_build/site_extras.py',
    '13_Faculty_Resources/_automation/site_build/cotw_slug.py',
    // derive() binds approved "Beyond this page" recommendations (media_index.bound_sources),
    // which reads media_map.json; both travel with the producer so the derivation runs whole.
    '13_Faculty_Resources/_automation/site_build/media_index.py',
    'media_map.json',
    '13_Faculty_Resources/_automation/site_build/site_manifest.json',
    '13_Faculty_Resources/_automation/site_build/shipped_pages.json',
    '08_Cases_and_Simulation/case-of-the-week/cotw_registry.json',
    // The companion projection validates the canonical registry at build time.
    // Its selected fields are pinned by the pair map, so the entire registry is
    // deliberately not an attestation input in shipped_pages.json.
    'evidence_registry.json',
    // Same shape for the pharmacy: pharmacy_public.json is projected from pharmacy.json, which
    // is attested per drug by its own review hashes, so it is not an attestation input either.
    'pharmacy.json',
    ...toolInputs,
  ])) {
    const target = path.join(fixture, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(path.join(repo, rel), target);
  }
  const registry = path.join(fixture, '08_Cases_and_Simulation/case-of-the-week/cotw_registry.json');
  const original = fs.readFileSync(registry, 'utf8');
  const originalTimes = fs.statSync(registry);
  const document = JSON.parse(original);
  document.weeks = [...document.weeks, {
    date: '2099-01-01',
    topic: 'synthetic',
    label: 'Synthetic week (test fixture)',
    ms3_src: '2099-01-01_synthetic_MS3.md',
    res_src: '2099-01-01_synthetic_Resident.md',
  }];
  fs.writeFileSync(registry, JSON.stringify(document, null, 2) + '\n');
  try {
    // Other test files run concurrently. Their real-root freshness check must
    // stay green while this test's deliberately stale producer is present.
    const reader = spawnSync('python3', [path.join(repo,
      '13_Faculty_Resources/_automation/site_build/shipped_pages.py'), '--check'],
    { cwd: repo, encoding: 'utf8', env: cleanEnv() });
    assert.equal(reader.status, 0, `the stale fixture affected the real registry: ${reader.stdout}${reader.stderr}`);
    const call = { hook_event_name: 'PostToolUse', tool_name: 'Edit', cwd: fixture, tool_input: { file_path: registry, old_string: 'a', new_string: 'b' }, tool_response: {} };
    const r = runHook('post_edit_validate.py', call, { cwd: fixture });
    assert.equal(r.decision, 'block');
    assert.match(r.reason, /shipped_pages\.json is stale/);
    assert.match(r.reason, /shipped_pages\.py --write/);
    assert.match(r.reason, /cotw_20990101_synthetic_ms3\.md/);
  } finally {
    fs.writeFileSync(registry, original);
    /* Restoring the BYTES is not enough. cotw_registry.json is a declared panel-freshness input
       (PANEL_BUILD_INPUTS in tests/_panel_render.mjs), and staleBuildReason() compares MTIMES --
       so a rewrite with today's timestamp makes every later `node bin/render_panels.mjs` in the
       session exit 2 against a build that is actually current. build_and_check.sh happens to be
       immune (it runs the node suite BEFORE build_deploy.py, so the build re-stamps afterwards),
       which is exactly why this would otherwise be found by hand and not by a gate. */
    fs.utimesSync(registry, originalTimes.atime, originalTimes.mtime);
  }
});

test('post_edit_validate reminds about evidence spans when new text asserts a finding', () => {
  const call = { hook_event_name: 'PostToolUse', tool_name: 'Edit', cwd: repo, tool_input: { file_path: path.join(repo, '03_Core_Topics/Mood/mood_disorders_inpatient_teaching.md'), old_string: 'a', new_string: 'The trial showed a 40% reduction in relapse.' }, tool_response: {} };
  const r = runHook('post_edit_validate.py', call);
  assert.match(r.hookSpecificOutput?.additionalContext ?? '', /sourceSpan/);
  assert.match(r.hookSpecificOutput?.additionalContext ?? '', /attestation|reviewed\.json|sourceSpan/);
});

// ---------------------------------------------------------------- precommit_gate

test('precommit_gate blocks raw media, parity drift, and machine paths in staged content', () => {
  const { dir, git } = tmpRepo();
  const run = () => spawnSync('python3', [path.join(hooks, 'precommit_gate.py')], { cwd: dir, encoding: 'utf8', env: cleanEnv() });

  fs.writeFileSync(path.join(dir, 'raw.mp3'), Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x00, 0x00, 0x11, 0x22]));
  git('add', 'raw.mp3');
  let p = run();
  assert.equal(p.status, 1);
  assert.match(p.stdout, /raw media/);
  git('reset', '-q', 'raw.mp3');

  fs.writeFileSync(path.join(dir, 'pointer.mp3'), POINTER);
  git('add', 'pointer.mp3');
  assert.equal(run().status, 0);

  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# v2\n');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# v1\n');
  git('add', 'CLAUDE.md', 'AGENTS.md');
  p = run();
  assert.equal(p.status, 1);
  assert.match(p.stdout, /parity/);
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# v2\n');
  git('add', 'AGENTS.md');
  assert.equal(run().status, 0);

  fs.writeFileSync(path.join(dir, 'tool.py'), 'ROOT = "' + '/' + 'Users' + '/someone/x"\n');
  git('add', 'tool.py');
  p = run();
  assert.equal(p.status, 1);
  assert.match(p.stdout, /machine-path/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('precommit_gate blocks a private studio address, project id or voice id in staged content', (t) => {
  /* Backlog I-05 (2026-12-12): the repository is public and the owner's Practice Studio is not.
     The strings are assembled here so this file passes bin/check_studio_boundary.py itself. */
  const { dir, git } = tmpRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = () => spawnSync('python3', [path.join(hooks, 'precommit_gate.py')], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
  const domain = ['chat', 'gpt'].join('') + '.' + 'site';
  const voice = ['Ab3dEf6hIj', '9kLm2nOp5q'].join('');
  const seeds = [
    ['plan.md', `Lesson lives at https://rooms.example-owner.${domain}/index.html\n`, /private-host/, `rooms.example-owner.${domain}`],
    ['shell.json', `{"projectId":"${['app', 'g', 'prj'].join('')}_0123456789abcdef0123456789abcdef"}\n`, /project-id/, '0123456789abcdef'],
    ['voices.json', `{"voice_id": "${voice}"}\n`, /voice-id/, voice],
  ];
  for (const [name, body, rule, secret] of seeds) {
    fs.writeFileSync(path.join(dir, name), body);
    git('add', name);
    const p = run();
    assert.equal(p.status, 1, `${name} should block: ${p.stdout}${p.stderr}`);
    assert.match(p.stdout, rule);
    assert.ok(!p.stdout.includes(secret), 'a finding must not echo the matched text');
    git('rm', '-q', '-f', '--cached', name);
    fs.rmSync(path.join(dir, name));
  }
  fs.writeFileSync(path.join(dir, 'ok.md'), 'Preview at https://une-ms3-psychiatry.netlify.app, voice "narrator-warm".\n');
  git('add', 'ok.md');
  assert.equal(run().status, 0);
});

test('precommit_gate passes a staged ledger whose only crisis digits sit inside its hashes', (t) => {
  const { dir, git } = tmpRepo();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const run = () => spawnSync('python3', [path.join(hooks, 'precommit_gate.py')], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
  // The patterns come from the fixture's own crisis_resources.json, as in the real repository.
  fs.copyFileSync(path.join(repo, 'crisis_resources.json'), path.join(dir, 'crisis_resources.json'));
  fs.mkdirSync(path.join(dir, '13_Faculty_Resources'));
  const ledger = path.join(dir, '13_Faculty_Resources', 'reviewed.json');
  const write = (rows) => fs.writeFileSync(ledger, `${JSON.stringify(rows, null, 2)}\n`);

  // The 2026-09-28 shape: the whole staged ledger is scanned, and its hashes carry the codes.
  write({ 'a.md': { status: 'reviewed', contentHash: digestWith(lifelineDigits, 40), clinicalHash: digestWith(emergencyDigits, 40) } });
  git('add', 'crisis_resources.json', '13_Faculty_Resources/reviewed.json');
  let p = run();
  assert.equal(p.status, 0, p.stdout + p.stderr);

  // A crisis number written into a field a learner can read is still blocked.
  write({ 'a.md': { status: 'pending', reason: `call ${lifelineDigits} if unsafe` } });
  git('add', '13_Faculty_Resources/reviewed.json');
  p = run();
  assert.equal(p.status, 1);
  assert.match(p.stdout, /crisis-contact/);
});

test('precommit_gate passes with nothing staged', () => {
  const { dir } = tmpRepo();
  const p = spawnSync('python3', [path.join(hooks, 'precommit_gate.py')], { cwd: dir, encoding: 'utf8', env: cleanEnv() });
  assert.equal(p.status, 0, p.stdout + p.stderr);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------------------------------------------------------------- stop_quick_gate

test('stop_quick_gate blocks once on parity drift and respects stop_hook_active', () => {
  const { dir, git } = tmpRepo();
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# v1\n');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# v1\n');
  git('add', '.');
  git('commit', '-q', '-m', 'seed');
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# v2\n');
  const call = (active) => ({ hook_event_name: 'Stop', cwd: dir, stop_hook_active: active });
  const r = runHook('stop_quick_gate.py', call(false), { cwd: dir });
  assert.equal(r.decision, 'block');
  assert.match(r.reason, /AGENTS\.md/);
  assert.equal(runHook('stop_quick_gate.py', call(true), { cwd: dir }), null);
  assert.equal(runHook('stop_quick_gate.py', call(false), { cwd: dir, env: { CLERKSHIP_STOP_GATE: 'off' } }), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

// A fixture repo whose node suite the gate will run. NODE_TEST_CONTEXT is dropped because this
// file itself runs under `node --test`, and a nested runner that inherits it reports to its
// parent instead of printing TAP; the gate never inherits it in a real session.
function stopGateFixture(files) {
  const { dir, git } = tmpRepo();
  fs.mkdirSync(path.join(dir, 'tests'));
  fs.writeFileSync(path.join(dir, 'tests', 'seed.test.mjs'), "import test from 'node:test';\ntest('seed', () => {});\n");
  git('add', '.');
  git('commit', '-q', '-m', 'seed');
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, 'tests', name), body);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clerkship-stop-gate-tmp-'));
  const env = { TMPDIR: tmp, NODE_TEST_CONTEXT: undefined };
  const call = { hook_event_name: 'Stop', cwd: dir, stop_hook_active: false };
  const cleanup = () => { for (const d of [dir, tmp]) fs.rmSync(d, { recursive: true, force: true }); };
  return { dir, tmp, env, call, cleanup };
}

function savedLog(reason, label) {
  const match = reason.match(new RegExp(`${label}: (\\S+\\.log)`));
  assert.ok(match, `reason must name the saved log (${label}): ${reason}`);
  return match[1];
}

test('stop_quick_gate quotes the failing TAP block and saves the whole suite output', (t) => {
  // 2026-11-29: the gate kept only `not ok` lines, so the launcher's own stderr — the line that
  // names the cause of a flake — was discarded and the failure could not be diagnosed.
  const f = stopGateFixture({
    'red.test.mjs': "import assert from 'node:assert/strict';\nimport test from 'node:test';\n"
      + "test('fixture red test', () => { assert.equal('stop-gate-detail-marker', 'other'); });\n",
  });
  t.after(f.cleanup);
  const r = runHook('stop_quick_gate.py', f.call, { cwd: f.dir, env: f.env });
  assert.equal(r.decision, 'block');
  assert.match(r.reason, /not ok \d+ - fixture red test/);
  assert.match(r.reason, /stop-gate-detail-marker/, 'the error detail must reach the agent, not only the test name');
  assert.match(r.reason, /# fail 1/);
  const log = savedLog(r.reason, 'Full output');
  assert.ok(log.startsWith(fs.realpathSync(f.tmp)) || log.startsWith(f.tmp), `log must live under TMPDIR: ${log}`);
  const text = fs.readFileSync(log, 'utf8');
  assert.match(text, /TAP version 13/, 'the gate pins the TAP reporter: node 25 defaults to spec even on a pipe');
  assert.match(text, /# Subtest: seed/, 'the saved log is the whole run, passing tests included');
  assert.match(text, /stop-gate-detail-marker/);
});

test('stop_quick_gate refuses a log directory it does not own outright, and still blocks', (t) => {
  // TMPDIR can be a shared /tmp off macOS: a planted symlink must not receive the suite output.
  const f = stopGateFixture({
    'red.test.mjs': "import assert from 'node:assert/strict';\nimport test from 'node:test';\n"
      + "test('fixture red test', () => { assert.equal('stop-gate-detail-marker', 'other'); });\n",
  });
  t.after(f.cleanup);
  const elsewhere = path.join(f.tmp, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.symlinkSync(elsewhere, path.join(f.tmp, 'clerkship-stop-gate'));
  const r = runHook('stop_quick_gate.py', f.call, { cwd: f.dir, env: f.env });
  assert.equal(r.decision, 'block');
  assert.match(r.reason, /stop-gate-detail-marker/, 'the excerpt still reaches the agent');
  assert.match(r.reason, /Full output: \(could not be saved\)/);
  assert.deepEqual(fs.readdirSync(elsewhere), [], 'nothing may be written through the symlink');
});

test('stop_quick_gate reports a suite that outruns its budget as unfinished, not red, and kills it', (t) => {
  const f = stopGateFixture({
    'slow.test.mjs': "import fs from 'node:fs';\nimport test from 'node:test';\n"
      + "test('slow fixture', async () => {\n"
      + "  fs.writeFileSync(process.env.STOP_GATE_PID_FILE, String(process.pid));\n"
      + "  await new Promise((resolve) => setTimeout(resolve, 60_000));\n});\n",
  });
  t.after(f.cleanup);
  const pidFile = path.join(f.tmp, 'slow-test.pid');
  const started = Date.now();
  const r = runHook('stop_quick_gate.py', f.call, {
    cwd: f.dir, env: { ...f.env, CLERKSHIP_STOP_GATE_BUDGET_S: '8', STOP_GATE_PID_FILE: pidFile },
  });
  assert.ok(Date.now() - started < 30_000, 'the gate must give up at its budget');
  assert.equal(r.decision, 'block');
  assert.match(r.reason, /did not finish within \d+s/);
  assert.match(r.reason, /not a test failure/);
  assert.doesNotMatch(r.reason, /is red/);
  assert.ok(fs.existsSync(savedLog(r.reason, 'Partial output')));
  // The test-file process is a grandchild of the gate; killing only `node --test` leaves it
  // running (and loading the machine) for the rest of its minute. "Running" is read from ps,
  // not kill(pid, 0): once its parent dies the killed process is re-parented, and a container
  // whose PID 1 never reaps (Netlify's build image, 2026-11-30) keeps it as a zombie that
  // kill(pid, 0) still answers for. A zombie has exited; anything else is a survivor.
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  let state = processState(pid);
  for (let i = 0; i < 40 && state && !state.startsWith('Z'); i += 1) {
    spawnSync('sleep', ['0.05']);
    state = processState(pid);
  }
  assert.ok(!state || state.startsWith('Z'), `test-file process ${pid} outlived the gate's timeout (ps state ${state})`);
});

// The ps state of one process ('' once nothing by that PID exists). An unreadable ps is a
// failure, never "gone" — that is the answer that would let a real survivor through.
function processState(pid) {
  const result = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  assert.ok(!result.error && typeof result.stdout === 'string', `ps failed: ${result.error?.message}`);
  // No match is a silent exit 1 on both Darwin and procps; anything on stderr is a real error.
  assert.ok(result.status === 0 || !result.stderr.trim(), `ps failed: ${result.stderr.trim()}`);
  return result.status === 0 ? result.stdout.trim() : '';
}

test('stop_quick_gate answers before Claude Code would cancel it, and production uses that default', () => {
  // A Stop hook cancelled at its settings.json timeout counts as "no decision": the stop goes
  // ahead unchecked. So the gate's own budget must end before that timeout. The budget override
  // exists for the test above; production must still take the default (gates.md, test-only flags).
  const source = fs.readFileSync(path.join(hooks, 'stop_quick_gate.py'), 'utf8');
  const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  const stopHook = settings.hooks.Stop.flatMap((g) => g.hooks).find((h) => /stop_quick_gate\.py/.test(h.command));
  const pinned = Number(source.match(/^SETTINGS_STOP_TIMEOUT_S = (\d+)$/m)?.[1]);
  const margin = Number(source.match(/^HOOK_MARGIN_S = (\d+)$/m)?.[1]);
  assert.equal(pinned, stopHook.timeout, 'SETTINGS_STOP_TIMEOUT_S must equal the Stop hook timeout in settings.json');
  assert.ok(margin >= 15 && margin < pinned / 4, `HOOK_MARGIN_S ${margin} must leave room to answer`);
  assert.match(source, /^DEFAULT_BUDGET_S = SETTINGS_STOP_TIMEOUT_S - HOOK_MARGIN_S$/m);
  assert.doesNotMatch(stopHook.command, /CLERKSHIP_STOP_GATE_BUDGET_S/, 'production must take the default budget');
  assert.ok(pinned - margin >= 480, 'a loaded full suite took 252 s on 2026-11-29; keep about 2x headroom');
});

test('install-hooks.sh installs a pre-commit that calls the gate', () => {
  const text = fs.readFileSync(path.join(repo, 'bin', 'install-hooks.sh'), 'utf8');
  assert.match(text, /HOOK_DIR\/pre-commit/);
  assert.match(text, /precommit_gate\.py/);
});
