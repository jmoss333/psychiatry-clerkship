// How We Know says how many claims the evidence ledger holds and how they divide. The page is signed
// as written and the ledger grows without it, so the build puts the ledger's figures into the page
// (site_build/how_we_know_counts.py), and the generator writes the page with the same function.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, '13_Faculty_Resources/_automation/site_build');
const LEDGER = join(ROOT, 'evidence_annotations.json');
const ledger = JSON.parse(readFileSync(LEDGER, 'utf8'));
const claims = ledger.annotations.flatMap((source) => source.claims ?? []);
const directions = ['mixed', 'positive', 'descriptive', 'negative'];
const of = (direction) => claims.filter((claim) => claim.direction === direction).length;
/* What a reader sees on the page: the words between the tags of <main>. */
const text = (html) => [...html.slice(html.lastIndexOf('<main'), html.lastIndexOf('</main>')).matchAll(/>([^<]+)/g)].map((match) => match[1]).join('').replace(/\s+/g, ' ');

/* The learner edition, as the generator writes it from today's ledger. */
const page = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'how-we-know-'));
  try {
    const run = spawnSync('python3', ['bin/build_how_we_know.py', '--without-corrections', '--out', join(dir, 'page.html')], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    return readFileSync(join(dir, 'page.html'), 'utf8');
  } finally { rmSync(dir, { recursive: true }); }
})();

/* how_we_know_counts.fill() on each page given: its answer, or the message it stopped with. */
function filled(pages) {
  const run = spawnSync('python3', ['-c', `
import json, sys
sys.path.insert(0, sys.argv[1])
import how_we_know_counts as counts
ledger = json.load(open(sys.argv[2], encoding="utf-8"))
out = []
for page in json.load(sys.stdin):
    try:
        out.append(counts.fill(page, ledger))
    except counts.CountsError as error:
        out.append({"stopped": str(error)})
print(json.dumps(out))`, SITE, LEDGER], { input: JSON.stringify(pages), encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

test('the numbers, the legend, the bar and the sentence under it all come from the ledger', () => {
  const shown = text(page);
  assert.match(shown, new RegExp(`${ledger.annotations.length}\\s*sources with a stored`));
  assert.match(shown, new RegExp(`${claims.length}\\s*claims licensed`));
  assert.match(shown, new RegExp(`${ledger.policy.orphanBacklog.length}\\s*legacy sources`));
  assert.match(shown, new RegExp(`Only ${of('positive')} of ${claims.length} claims report a clean positive finding\\. Another ${of('mixed')} are mixed`));
  assert.match(shown, new RegExp(`The ${of('descriptive')} descriptive ones`));
  assert.match(shown, new RegExp(`ledger last updated ${ledger.updated}`));
  assert.match(shown, new RegExp(directions.map((name) => `${name[0].toUpperCase()}${name.slice(1)} — ${of(name)}`).join('\\s*')));
  const widths = [...page.matchAll(/<i [^>]*style="width:([\d.]+)%/g)].map((match) => Number(match[1]));
  assert.equal(widths.length, directions.length);
  directions.forEach((name, i) => assert.ok(Math.abs(widths[i] - (100 * of(name)) / claims.length) < 0.01, `${name}: ${widths[i]}%`));
});

test('the page ranks no group, and promises only what the ledger holds', () => {
  assert.doesNotMatch(text(page), /largest group|how small the/i);
  /* Some descriptive claims are response rates and effect sizes. */
  assert.doesNotMatch(text(page), /whether something worked/i);
  assert.doesNotMatch(page, /each clinical claim|every clinical claim/i);
});

test('the page learners get marks its figures for the build, and repeats no sentence that says too much', () => {
  const [shown] = filled([readFileSync(join(ROOT, '07_Evidence_and_Reading/How_We_Know/how-we-know.html'), 'utf8')]);
  assert.match(shown, new RegExp(`data-ledger="claims">${claims.length}<`));
  assert.doesNotMatch(shown, /largest group|how small the|each clinical claim|every clinical claim/i);
  /* A sentence nobody entered in the ledger builds. And the exercise's paper does compare: the first
     week with the days after it (IRR 2.99), and its rates with the global one (PMC6475206). */
  assert.doesNotMatch(shown, /no span, no build|makes no comparison/i);
  assert.doesNotMatch(readFileSync(join(ROOT, 'curriculum.json'), 'utf8'), /how each claim here is tied/);
});

test('old figures become the ledger\'s, and nothing else on the page changes', () => {
  const old = page.replace(/(data-ledger="\w+"[^>]*>)[^<]*/g, '$11').replace(/(data-ledger-share="\w+" style="width:)[\d.]+/g, '$12.5');
  assert.notEqual(old, page);
  assert.deepEqual(filled([old, page]), [page, page]);
});

test('a page that marks no figure is left alone; one that lost a figure stops the build', () => {
  const plain = '<p>No figures here.</p>';
  const without = (name) => page.replaceAll(`data-ledger="${name}"`, 'data-x');
  const [same, ...stopped] = filled([plain, without('mixed'), without('updated'), page.replace('data-ledger-share="negative"', 'data-x'), page.replace('data-ledger="backlog"', 'data-ledger="debt"')]);
  assert.equal(same, plain);
  for (const [i, name] of ['mixed', 'updated', 'negative', 'debt'].entries()) assert.match(stopped[i].stopped ?? '', new RegExp(name));
});

test('a ledger that has grown since does not make the signed page out of date', () => {
  const run = spawnSync('python3', ['-c', `
import contextlib, io, json, pathlib, sys, tempfile
sys.path.insert(0, "bin")
import build_how_we_know as how
with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stdout(io.StringIO()):
    ledger, page = pathlib.Path(folder) / "ledger.json", str(pathlib.Path(folder) / "page.html")
    doc = json.loads(how.ANNOTATIONS.read_text(encoding="utf-8"))
    how.ANNOTATIONS = ledger
    ledger.write_text(json.dumps(doc), encoding="utf-8")
    how.main(["--without-corrections", "--out", page])
    doc["updated"] = "2099-01-01"
    doc["annotations"][0]["claims"] *= 2
    ledger.write_text(json.dumps(doc), encoding="utf-8")
    grown = how.main(["--without-corrections", "--check", "--out", page])
    with open(page, "a", encoding="utf-8") as words:
        words.write("one more word")
    reworded = how.main(["--without-corrections", "--check", "--out", page])
sys.exit(0 if (grown, reworded) == (0, 1) else "grown %s, reworded %s" % (grown, reworded))`], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
});

test('the build reads the ledger into the page both sites ship', () => {
  assert.match(readFileSync(join(SITE, 'build_deploy.py'), 'utf8'), /_hwk_counts\.fill\(/);
});
