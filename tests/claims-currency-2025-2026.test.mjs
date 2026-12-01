// Currency guards for high-risk claims whose correct answer changed in 2025-2026, plus the two
// corrections from the sweep that produced them.
//
// WHERE THESE COME FROM. On 2026-11-29 the 20 rows flagged "changed 2025-26" in the High-Risk
// Clinical Claims Audit Checklist were swept against everything a learner can read.
//   * CLZ-1, BW-11, DEL-1, BW-1, DOS-8: the library already taught these correctly. Unlike the
//     A*/B* tests in clinical-claims-regression.test.mjs, these reproduce no finding. Each pins
//     wording that is right today against the specific way it goes wrong: a writer, human or
//     model, working from what was true before the change. "Clozapine is dispensed only through
//     the REMS" was correct until June 2025 and is still what most reference text says.
//   * BW-14 and CAP-9: each reproduces one finding the same change corrected, both approved by
//     Joshua Moss, MD, on 2026-11-29. Rounds Questions called acute hepatitis a naltrexone
//     contraindication (the current oral label carries a hepatotoxicity warning instead; the
//     library's own naltrexone card was corrected on 2026-10-03). The Maine navigator mapped only
//     the "yellow flag" law, 34-B §3862-A, and not the court petition under 25 M.R.S. §2244 that
//     took effect in February 2026.
//
// WHY A GUARD THAT HAS NEVER FAILED IS NOT VACUOUS HERE. Every guard carries two fixture lists and
// is run against them first: each `stale` sentence must trip it, and each `current` sentence (the
// library's own present wording) must not. Then it must find its subject in the shipped text; a
// guard whose subject has left the library fails and says so, instead of passing over nothing.
//
// WHAT IT READS. The same derived listing as the other regression tests (shipped_pages.json,
// ADR-002) PLUS two learner-visible data files that listing does not carry, because no page names
// them as a source: topic_meta.json (build_deploy.py copies it into each site: the summaries,
// points and quiz text around every page) and pharmacy.json (build_deploy.py projects it into
// pharmacy_public.json: the drug cards). Internal bookkeeping subtrees of pharmacy.json are skipped.
// Only text is read. Nothing here looks at who has signed what, so faculty sign-offs cannot turn
// it red (invariant 10).
//
// A WRONG-ANSWER OPTION IS NOT A CLAIM. The text of a multiple-choice option that is not the keyed
// answer is skipped; its feedback, and everything else, is read.
//
// IF ONE OF THESE FAILS: either the new sentence is stale (fix the sentence), or the guideline,
// label or statute has moved again (then the claim needs faculty review first, and this file
// changes with it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let ROOT = path.dirname(fileURLToPath(import.meta.url));
while (!fs.existsSync(path.join(ROOT, 'CLAUDE.md'))) {
  const up = path.dirname(ROOT);
  if (up === ROOT) throw new Error('repository root not found (no CLAUDE.md above this file)');
  ROOT = up;
}
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const SHIPPED = (() => {
  const j = JSON.parse(read('13_Faculty_Resources/_automation/site_build/shipped_pages.json'));
  const set = new Set();
  for (const p of (Array.isArray(j) ? j : j.pages)) { if (p.source) set.add(p.source); for (const e of p.extraSources || []) set.add(e); }
  return [...set].filter(f => /\.(md|html|json|js)$/.test(f) && fs.existsSync(path.join(ROOT, f))).sort();
})();
// Published to learners by the build, absent from shipped_pages.json.
const LEARNER_DATA = ['topic_meta.json', 'pharmacy.json'];
// pharmacy.json only: where each card field was copied from, and how it was fetched. Never shown.
const CARD_BOOKKEEPING = new Set(['provenance', 'retrieval']);
const UNIVERSE = [...new Set([...SHIPPED, ...LEARNER_DATA])];

// Every string a learner can read: JSON string leaves, or the lines of a text file. [{file, where, text}]
function* units(file) {
  const raw = read(file);
  if (!file.endsWith('.json')) {
    const lines = raw.split('\n');
    for (let i = 0; i < lines.length; i++) yield { file, where: `L${i + 1}`, text: lines[i] };
    return;
  }
  const skip = file === 'pharmacy.json' ? CARD_BOOKKEEPING : new Set();
  const walk = function* (node, where) {
    if (typeof node === 'string') yield { file, where, text: node };
    else if (Array.isArray(node)) for (let i = 0; i < node.length; i++) yield* walk(node[i], `${where}[${node[i] && node[i].id ? node[i].id : i}]`);
    else if (node && typeof node === 'object') {
      // {t, c} options: c === true is the keyed answer. Anything else with option furniture is a distractor.
      const wrongAnswer = typeof node.t === 'string' && node.c !== true && ('c' in node || 'trap' in node || 'fb' in node);
      for (const k of Object.keys(node)) {
        if (skip.has(k) || (wrongAnswer && k === 't')) continue;
        yield* walk(node[k], `${where}/${k}`);
      }
    }
  };
  yield* walk(JSON.parse(raw), '');
}
const sentences = t => t.split(/(?<=[.;!?])\s+/);

const ALL = UNIVERSE.flatMap(f => [...units(f)]);
const SENTENCES = ALL.flatMap(u => sentences(u.text).map(s => ({ file: u.file, where: u.where, unit: u.text, s })));

// A sentence that denies the claim, or asks about it, is not asserting it.
const DENIES = /\b(not|never|no|none|without|cannot|can't|won't|doesn't|don't|didn't|isn't|aren't|neither|nor|fail(?:s|ed)?|unproven|whether)\b/i;
const ASKS = /\?\s*$/;

const ANTIPSYCHOTIC = String.raw`\b(?:antipsychotics?|neuroleptics?|haloperidol|quetiapine|olanzapine|risperidone|ziprasidone)\b`;
const AP_THEN_EFFECT = new RegExp(ANTIPSYCHOTIC + String.raw`[^.;]{0,60}\b(?:prevents?|shortens?|hastens?|cures?|reduc(?:es|e) (?:the )?(?:incidence|risk|duration|length) of delirium|reduc(?:es|e) delirium|treats? (?:the )?(?:underlying )?delirium)\b`, 'i');
const DELIRIUM_BY_AP = new RegExp(String.raw`delirium[^.;]{0,40}\b(?:prevented|shortened|treated|reduced)\b[^.;]{0,25}\b(?:with|by|using)\b[^.;]{0,30}` + ANTIPSYCHOTIC, 'i');
const BENZODIAZEPINE = /\b(?:benzodiazepines?|alprazolam|lorazepam|clonazepam|diazepam|chlordiazepoxide)\b/i;
// Naltrexone: "contraindicated ... in acute hepatitis" in either word order, or a boxed warning.
const NTX_CONTRA_THEN_LIVER = /\bnaltrexone\b[^.;]{0,160}contraindicat[^.;]{0,120}\b(?:hepatitis|liver failure|hepatic failure)\b/i;
const LIVER_IS_NTX_CONTRA = /\b(?:acute hepatitis|liver failure)\b[^.;,]{0,25}\b(?:is|are|remains?)\b[^.;,]{0,15}\bcontraindicat[^.;]{0,60}\bnaltrexone\b/i;
const NTX_BOXED = /\b(?:naltrexone|vivitrol)\b[^.;]{0,80}\b(?:boxed|black[- ]?box) warning\b/i;
const DENIES_CONTRA = /\b(?:not|no longer|never|isn't)\b[^.;]{0,30}\bcontraindicat|rather than[^.;]{0,60}contraindicat/i;

// subject(x): is this sentence about the claim at all?   violates(x): does it assert the stale version?
// x = {s: the sentence, unit: the whole string it came from}
const GUARDS = [
  {
    id: 'CLZ-1',
    name: 'a sentence that names clozapine and its REMS says the REMS ended',
    why: 'FDA removed the clozapine REMS in 2025 (evidence registry: clozapine-rems). ANC monitoring is still recommended per the prescribing information; it is no longer a condition of dispensing.',
    subject: x => /clozapine/i.test(x.s) && /\bREMS\b/.test(x.s),
    violates(x) { return this.subject(x) && !/(eliminat|discontinu|remov|\bended\b|no longer|not REMS-enforced|\bformer\b|original REMS)/i.test(x.s); },
    minSubjects: 5,
    stale: [
      'Clozapine is dispensed only through the Clozapine REMS, which verifies a current ANC.',
      'Enroll the prescriber, the pharmacy and the patient in the clozapine REMS before the first dose.',
      'Clozapine REMS: weekly ANC reporting for the first 6 months.',
    ],
    current: [
      'Although the FDA eliminated the clozapine REMS in 2025, ANC monitoring remains recommended according to prescribing information.',
      'Clozapine workflow: monitoring continues per the PI, not REMS-enforced.',
      'The FDA discontinued the clozapine REMS in 2025.',
    ],
  },
  {
    id: 'BW-11',
    name: 'esketamine for treatment-resistant depression is not taught as requiring an oral antidepressant',
    why: 'Since January 2025 the Spravato label allows monotherapy for treatment-resistant depression. Only the indication for depressive symptoms in MDD with acute suicidal ideation or behavior still requires an oral antidepressant.',
    subject: x => /\b(?:esketamine|spravato)\b/i.test(x.s),
    violates(x) {
      return this.subject(x)
        && /\b(?:only|must|requires?|required)\b[^.;]{0,80}\b(?:with|alongside|in conjunction with|in combination with|added to|adjunct(?:ive)? to|on top of)\b[^.;]{0,25}\bantidepressant/i.test(x.s)
        && !/monotherapy/i.test(x.s) && !/suicid/i.test(x.s);
    },
    minSubjects: 5,
    stale: [
      'Esketamine must be given in conjunction with an oral antidepressant.',
      'Spravato is approved for treatment-resistant depression only in combination with an oral antidepressant.',
      'Esketamine nasal spray requires co-prescription with an oral antidepressant.',
    ],
    current: [
      'The current US Spravato label permits adult treatment-resistant depression as monotherapy or with an oral antidepressant.',
      'Esketamine for depressive symptoms in MDD with acute suicidal ideation or behavior must be used with an oral antidepressant.',
      'Esketamine + SSRI/SNRI showed higher remission than quetiapine XR + SSRI/SNRI at 8 weeks.',
    ],
  },
  {
    id: 'DEL-1',
    name: 'no sentence says an antipsychotic prevents, shortens or treats delirium itself',
    why: 'APA 2025 delirium guideline: antipsychotics are not for preventing delirium or hastening its resolution. MIND-USA and AID-ICU found no benefit over placebo. Their place is distress or danger after non-drug measures fail.',
    subject: x => /deliri/i.test(x.s) && new RegExp(ANTIPSYCHOTIC, 'i').test(x.s),
    violates(x) { return this.subject(x) && (AP_THEN_EFFECT.test(x.s) || DELIRIUM_BY_AP.test(x.s)) && !DENIES.test(x.s) && !ASKS.test(x.s); },
    minSubjects: 5,
    stale: [
      'Low-dose haloperidol shortens the duration of delirium and should be started early.',
      'Prophylactic haloperidol prevents postoperative delirium in older adults.',
      'Delirium can be prevented with low-dose quetiapine at night.',
    ],
    current: [
      'Antipsychotics do not prevent or shorten delirium: MIND-USA found haloperidol and ziprasidone no better than placebo.',
      "We can use a low-dose antipsychotic to keep him safe, but it won't shorten his delirium.",
      'Non-pharmacologic measures prevent delirium, whereas antipsychotics are reserved for dangerous agitation.',
      'Does ziprasidone shorten delirium?',
    ],
  },
  {
    id: 'BW-1',
    name: 'the antidepressant boxed warning is not confined to children',
    why: 'The boxed warning covers pediatric patients and young adults (through age 24), and asks for close monitoring of all treated patients.',
    subject: x => /(?:black[- ]?box|boxed)/i.test(x.s) && /(?:antidepressant|SSRI|SNRI|suicid)/i.test(x.s),
    violates(x) {
      return this.subject(x)
        && /\b(?:only|just|solely|limited to|restricted to|confined to)\b[^.;]{0,40}\b(?:children|pediatric|paediatric|adolescents?|teen(?:ager)?s?|minors|under[- ]18|younger than 18|18 and under)\b/i.test(x.s)
        && !DENIES.test(x.s);
    },
    minSubjects: 3,
    stale: [
      'The antidepressant boxed warning applies only to children and adolescents.',
      'The SSRI black box warning for suicidality is limited to patients under 18.',
    ],
    current: [
      'The suicidality black-box covers antidepressants through age 24 — monitor young adults closely early.',
      'The FDA black-box warning for suicidality spans all antidepressants through age 24, not just children.',
    ],
  },
  {
    id: 'DOS-8',
    name: 'no benzodiazepine taper is taught at a fifth or more of the dose per week',
    why: 'The 2025 joint benzodiazepine tapering guideline (Brunner 2025) starts at 5-10% of the dose every 2-4 weeks, individualized, and never abrupt.',
    subject: x => BENZODIAZEPINE.test(x.unit) && /taper/i.test(x.s),
    violates: x => BENZODIAZEPINE.test(x.unit) && /\b(?:taper|reduc|decreas|wean|cut|lower)/i.test(x.s)
      && /\b(?:2[05]|3[03]|50)\s?%[^.;]{0,40}\b(?:per|every|each|a)\s+(?:week|1 week|one week|(?:3|three|4|four|5|five|few) days)\b/i.test(x.s),
    minSubjects: 3,
    stale: [
      'Taper the benzodiazepine by 25% per week.',
      'For alprazolam, reduce the dose by 50% every week, then stop.',
    ],
    current: [
      'Convert alprazolam to a longer-half-life agent, then reduce gradually, with an initial pace of 5–10% of the current dose every 2–4 weeks, individualized to his response.',
      'Do not abruptly stop a benzodiazepine in someone likely to be physically dependent; use an individualized supervised taper.',
    ],
  },
  {
    id: 'BW-14',
    name: 'no sentence calls acute hepatitis a naltrexone contraindication, or gives naltrexone a boxed warning',
    why: 'The current oral naltrexone label lists five contraindications, all about opioids or allergy; hepatotoxicity is a warning, and no naltrexone product carries a boxed warning. Acute hepatitis is a reason to avoid the drug, not a labeled contraindication.',
    subject: x => /\b(?:naltrexone|vivitrol)\b/i.test(x.s),
    violates: x => ((NTX_CONTRA_THEN_LIVER.test(x.s) || LIVER_IS_NTX_CONTRA.test(x.s)) && !DENIES_CONTRA.test(x.s))
      || (NTX_BOXED.test(x.s) && !DENIES.test(x.s)),
    minSubjects: 5,
    stale: [
      'Naltrexone is a μ-opioid antagonist — it is contraindicated in patients currently using opioids (precipitates withdrawal) and in acute hepatitis.',
      'Acute hepatitis is a contraindication to naltrexone.',
      'Naltrexone carries a boxed warning for hepatotoxicity.',
    ],
    current: [
      'Naltrexone is a μ-opioid antagonist — it is contraindicated in patients currently using or dependent on opioids (precipitates withdrawal). The oral label warns about liver injury; acute hepatitis is a reason to avoid it, not a labeled contraindication.',
      'Naltrexone is hepatically metabolized and is avoided in acute hepatitis or decompensated liver disease, and is contraindicated in anyone on or likely to need opioids.',
      'Naltrexone has no boxed warning; the selected oral label warns about hepatic injury rather than listing acute hepatitis as a formal contraindication.',
      'Acamprosate is safe in liver disease but contraindicated in severe renal impairment.',
    ],
  },
];

const asSentences = text => sentences(text).map(s => ({ file: '(fixture)', where: '', unit: text, s }));

test('the universe is every shipped source plus the two learner-visible data files the listing omits', () => {
  assert.ok(SHIPPED.length > 100 && ALL.length > 5000, `shipped universe looks empty (${SHIPPED.length} files, ${ALL.length} strings) -- refusing to pass over nothing`);
  for (const f of LEARNER_DATA) {
    assert.ok(ALL.some(u => u.file === f), `${f} produced no text -- these guards would be blind to it`);
  }
  assert.ok(!ALL.some(u => u.file === 'pharmacy.json' && /\/(provenance|retrieval)(\/|\[|$)/.test(u.where)), 'pharmacy.json bookkeeping subtrees must stay out of the scan');
});

for (const g of GUARDS) {
  test(`${g.id} fixtures: each stale sentence trips the guard and the library's current wording does not`, () => {
    const missed = g.stale.filter(t => !asSentences(t).some(x => g.violates(x)));
    assert.deepEqual(missed, [], `${g.id} no longer catches the wording it exists to catch`);
    const flagged = g.current.filter(t => asSentences(t).some(x => g.violates(x)));
    assert.deepEqual(flagged, [], `${g.id} now objects to correct wording`);
  });
  test(`${g.id} ${g.name}`, () => {
    const subjects = SENTENCES.filter(x => g.subject(x));
    assert.ok(subjects.length >= g.minSubjects,
      `${g.id}: only ${subjects.length} sentence(s) in the shipped text are about this claim (expected at least ${g.minSubjects}). `
      + 'If the library deliberately stopped teaching it, retire this guard in the same change; do not leave it passing over nothing.');
    const bad = SENTENCES.filter(x => g.violates(x)).map(x => `${x.file} ${x.where}: ${x.s.slice(0, 200)}`);
    assert.deepEqual(bad, [], `${g.why}\n  ${bad.join('\n  ')}`);
  });
}

// ---------- CAP-9: Maine has two weapons-restriction routes since February 2026 -----------------
const MAINE_SURFACES = [
  '03_Core_Topics/Ethics_Legal/maine_law_capacity_navigator.md',
  '03_Core_Topics/Ethics_Legal/maine-law-navigator.html',
];
// A surface that maps the yellow flag law (34-B §3862-A) must also name the court petition (25 M.R.S. §2244).
const mapsOneRouteOnly = text => /3862-A/.test(text) && !/§\s?2244/.test(text);
const ONLY_YELLOW_FLAG = /\bonly\b[^.;]{0,40}\byellow[- ]flag\b|\byellow[- ]flag\b[^.;]{0,60}\b(?:only|sole)\b[^.;]{0,30}\b(?:law|route|pathway|mechanism)\b/i;
// "Maine no longer has only a yellow flag law" denies the claim; a negation elsewhere in the sentence does not.
const DENIES_ONLY = /\b(?:no longer|not|never|isn't)\b[^.;]{0,25}\bonly\b/i;
const saysOnlyYellowFlag = x => ONLY_YELLOW_FLAG.test(x.s) && /\b(?:Maine|weapons?|firearms?|guns?)\b/i.test(x.unit) && !DENIES_ONLY.test(x.s);

test('CAP-9 fixtures: a one-route map and an "only a yellow flag law" sentence are both caught', () => {
  assert.equal(mapsOneRouteOnly('| Extreme risk protection (weapons) | 34-B §3862-A | Law enforcement, after protective custody |'), true);
  assert.equal(mapsOneRouteOnly('34-B §3862-A ("yellow flag") and 25 M.R.S. §2244 ("red flag")'), false);
  assert.equal(mapsOneRouteOnly('A page about something else.'), false);
  assert.ok(asSentences('Maine has only a yellow flag law, so a family cannot petition a court about weapons.').some(saysOnlyYellowFlag));
  assert.ok(!asSentences("Maine's yellow flag law, the only one of its kind in the country, runs alongside the red flag law.").some(saysOnlyYellowFlag));
  assert.ok(!asSentences('Maine no longer has only a yellow flag law: a red flag petition has existed since February 2026.').some(saysOnlyYellowFlag));
});
test('CAP-9 both Maine navigator surfaces map the red flag petition (25 M.R.S. §2244) beside the yellow flag law', () => {
  for (const f of MAINE_SURFACES) {
    const text = read(f);
    assert.match(text, /3862-A/, `${f} no longer maps the yellow flag law: if that is deliberate, retire this guard in the same change`);
    assert.equal(mapsOneRouteOnly(text), false, `${f} maps 34-B §3862-A without 25 M.R.S. §2244, in effect since February 2026: a family or household member, or law enforcement, may petition the court directly`);
  }
  const bad = SENTENCES.filter(saysOnlyYellowFlag).map(x => `${x.file} ${x.where}: ${x.s.slice(0, 200)}`);
  assert.deepEqual(bad, [], `Maine has had a second route since February 2026 (25 M.R.S. §2244)\n  ${bad.join('\n  ')}`);
});

// ---------- BW-7: lamotrigine and HLA-B*1502 (added to the boxed warning in October 2025) -----------
// Approved by Joshua Moss, MD, on 2026-11-30: one line on the lamotrigine drug card. The label names
// the allele as a risk factor for serious rash and does not require testing for it.
test('BW-7 the lamotrigine card names HLA-B*1502 as a labeled rash risk factor and does not teach mandatory testing', () => {
  const cards = JSON.parse(fs.readFileSync(path.join(ROOT, 'pharmacy.json'), 'utf8')).records;
  const card = cards.find(c => c.id === 'lamotrigine');
  assert.ok(card, 'pharmacy.json has no lamotrigine record');
  const summary = (card.boxedWarning && card.boxedWarning.summary) || '';
  assert.match(summary, /HLA-B\*1502/, 'the October 2025 boxed warning lists the HLA-B*1502 allele as a risk factor for serious rash');
  const text = JSON.stringify({ ...card, provenance: undefined, retrieval: undefined });
  const mandates = /HLA-B\*1502[^.;]{0,80}\b(?:must|required|mandatory)\b|\b(?:must|required|mandatory)\b[^.;]{0,60}HLA-B\*1502/i;
  const denies = /does not require|not required|no requirement/i;
  const bad = text.split(/(?<=[.;!?])\s+/).filter(s => mandates.test(s) && !denies.test(s));
  assert.deepEqual(bad, [], 'the lamotrigine label does not require HLA-B*1502 testing');
});
