# Advanced Psychopharmacology on the Inpatient Unit
> **Review status:** Reviewed and attested by Joshua Moss, MD (2026-07-31).

**In one line** — On a 4-week adult inpatient rotation, your job is not to know every drug but to sequence therapy rationally, recognize when first-line trials have genuinely failed, escalate to definitive treatments without unnecessary delay, and own the safety monitoring that keeps patients alive between doses.

**Treatment-resistant depression** — "Resistance" is a measurement claim, so make it measurable: confirm adequate dose *and* adequate duration of prior trials, verify adherence, and track response with a repeated scale (PHQ-9 or QIDS) rather than gestalt. STAR*D's enduring lesson is humility — remission rates fell with each successive step, and the widely quoted ~67% cumulative remission figure was overstated: a 2023 reanalysis faithful to the original protocol (blinded HRSD, correct exclusions) put true cumulative remission near **35%**, roughly half the reported rate (so about two-thirds never remitted). Neither switching nor augmenting is clearly superior; the move that helps *this* patient is empirical. Augmentation options with the strongest support include lithium, a second-generation antipsychotic (aripiprazole is the prototypical adjunct), and T3; esketamine (intranasal, REMS-restricted; labeled for TRD and, with an oral antidepressant, for depressive symptoms in MDD with acute suicidal ideation or behavior — though it has not been shown to reduce suicidality itself) and off-label IV ketamine offer rapid antidepressant effect in TRD. Do not let an algorithm delay ECT when the clinical picture demands it: severe, psychotic, or catatonic depression, food/fluid refusal, pregnancy where pharmacology is constrained, and high acute suicide risk are all settings where ECT is reasonably *first*-line, not a last resort.

<section id="fern-trial" class="bedside-case" aria-labelledby="ft-title">
<h3 id="ft-title">Did both antidepressants get a fair trial?</h3>
<figure class="ft-case"><img src="illustrations/fern-calendar.webp" loading="lazy" width="1008" height="672" alt="Fern points to a calendar while she and the resident talk on the unit."><figcaption><p class="ft-eyebrow">Fictional admission · Morning rounds</p><blockquote>“When you say eight weeks, do you mean how long it was on the list or how long I took it?”</blockquote></figcaption></figure>
<p class="ft-setup">Fern was admitted yesterday with worsening depression. The transfer note says “failed two SSRIs.” Both prescriptions appear in the chart for eight weeks during this episode. Your attending asks what you can tell the team about each one.</p>
<section class="ft-sheet" aria-labelledby="ft-work-title"><h4 id="ft-work-title">Rebuild the two timelines</h4><p class="ft-instruction">Choose a medication. Check the clinic note and hear Fern’s account, then mark how far the course actually went.</p>
<div class="ft-tabs" role="group" aria-label="Choose a prescription"><button data-med="s" type="button" aria-pressed="true" aria-controls="ft-work">Sertraline <span>April–May</span></button><button data-med="e" type="button" aria-pressed="false" aria-controls="ft-work">Escitalopram <span>August–September</span></button></div>
<div id="ft-work"><h4 id="ft-med-title" tabindex="-1">Sertraline</h4>
<div class="ft-board" aria-label="Eight-week medication timeline"><p class="ft-row-label">Weeks on the medication list</p><div id="ft-scale" class="ft-scale" aria-hidden="true"><span>1</span><span>2</span><span>3</span><span>4</span><span>5</span><span>6</span><span>7</span><span>8</span></div><div id="ft-order" class="ft-track ft-order" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div><p class="ft-row-label">Weeks Fern reports taking it</p><div id="ft-actual" class="ft-track" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div><p class="ft-legend" id="ft-track-state">Awaiting your reconstruction.</p></div>
<div class="ft-source"><button id="ft-read" aria-expanded="false" aria-controls="ft-note">Read the outpatient note</button><p id="ft-note" class="ft-excerpt" hidden></p><button id="ft-ask" aria-expanded="false" aria-controls="ft-words">Ask Fern how it went</button><blockquote id="ft-words" class="ft-excerpt ft-patient" hidden></blockquote></div>
<section id="ft-rebuild" hidden><h4>Where does her account end?</h4><div class="ft-choices ft-endpoints" role="group" aria-label="Mark the last week taken"><button data-end="first">End of week 1</button><button data-end="partial">Partway through week 2</button><button data-end="eight">End of week 8</button><button data-end="unknown">Still unclear</button></div><p id="ft-coach" class="ft-feedback" role="status" hidden></p></section>
<button id="ft-next" class="ft-next" hidden></button></div>
<section id="ft-handoff" class="ft-handoff" hidden><h4 tabindex="-1" id="ft-rounds">What will you say on rounds?</h4><div class="ft-summary"><p><b>Sertraline</b> · Stopped on day 10 at the starting dose.</p><p><b>Escitalopram</b> · Eight weeks at the documented therapeutic dose. Sleep improved a little. Mood and function changed little.</p></div><div class="ft-choices" role="group" aria-label="Choose your handoff">
<button data-line="both">“The chart shows two eight-week SSRI trials this episode. I’d document two adequate trials with limited response.”</button>
<button data-line="one">“Sertraline ended early because of nausea. Escitalopram had a sustained trial with little recovery in mood or function. I can support one adequate trial with limited benefit.”</button>
<button data-line="none">“Fern slept better on escitalopram. I’d count that as a successful trial and document the current symptoms as a relapse.”</button></div><p id="ft-line-feedback" class="ft-feedback" role="status" hidden></p>
<details id="ft-debrief" class="ft-debrief" hidden><summary>Debrief with your attending</summary><p>Ask what Fern most hoped would change and how symptoms and daily life changed during the second course. The first course gives you important tolerability history. The second gives you a better basis for discussing response. These two prescriptions alone do not establish treatment-resistant depression.</p><a href="https://www.nice.org.uk/guidance/ng222/chapter/Recommendations#further-line-treatment">NICE NG222 · Further-line treatment, §1.9</a></details></section>
<footer class="ft-foot"><span id="ft-progress" role="status"></span><button id="ft-reset">Start again</button></footer></section>
<template data-course="s" data-target="partial">
<span data-title>Sertraline</span>
<span data-note>April clinic visit. Started low because Fern was worried about nausea. Plan was to increase after two weeks if she could tolerate it. The prescription stayed active until late May. No follow-up dose was documented.</span>
<span data-words>“Ten mornings. I remember because I took the bottle on a work trip. I felt sick before every shift. When I got home I put it in the bathroom cabinet. I never went up to the bigger tablet.”</span>
<span data-feedback="first">Ten days extends into the second week. Mark the part she actually describes.</span>
<span data-feedback="partial">Day 10 falls partway through week 2. She stopped because of nausea before the planned increase. That history tells you about tolerability.</span>
<span data-feedback="eight">Eight weeks is how long the prescription stayed on the list. Fern describes ten mornings at the starting dose.</span>
<span data-feedback="unknown">The note leaves actual use open. Fern gives you the stop day and explains why she stopped.</span>
</template>
<template data-course="e" data-target="eight">
<span data-title>Escitalopram</span>
<span data-note>August and September clinic visits. Her prescriber documented the same therapeutic dose at the start and at both follow-ups. At the eight-week visit Fern was still missing shifts and described her mood as low most days.</span>
<span data-words>“That one I kept taking. Every morning with my coffee, right through that last appointment at eight weeks. I slept a little better. My sister was still coming over to get me out of bed for work.”</span>
<span data-feedback="first">Fern remembers taking it through the eight-week follow-up.</span>
<span data-feedback="partial">The early stop belongs to the other medication. Fern describes this one as part of her morning routine for eight weeks.</span>
<span data-feedback="eight">The clinic notes and Fern’s account support eight weeks at the therapeutic dose. Sleep improved a little, while disabling symptoms persisted.</span>
<span data-feedback="unknown">You have a documented dose, two follow-ups, and Fern’s account of taking it through week 8.</span>
</template>
<template data-feedback-key>
<span data-span="first">Through the end of week 1.</span>
<span data-span="partial">Through day 10, partway through week 2.</span>
<span data-span="eight">Through the end of week 8.</span>
<span data-span="unknown">Duration marked unclear.</span>
<span data-handoff="both">This counts time on the medication list as time taken. Fern stopped sertraline before the planned dose increase. Try again.</span>
<span data-handoff="one">You separated the early stop for nausea from the longer treatment with limited benefit. That gives the team a defensible starting point for its next discussion with Fern.</span>
<span data-handoff="none">Better sleep was meaningful to Fern, but her mood and functioning remained impaired throughout. You have no interval of recovery to support a relapse. Try again.</span>
</template>
</section>

**MAOIs** — They retain a niche in atypical and genuinely refractory depression, and an inpatient stay is often the safest place to start one because you control diet and timing. Counsel on tyramine restriction (aged cheeses, cured/fermented meats, tap/draft beer, soy/fermented products) to prevent a hypertensive crisis presenting as thunderclap headache and severe hypertension. Respect washout windows in both directions — a serotonergic washout before starting an MAOI (longer for fluoxetine given its long-lived metabolite) and a washout after stopping one before reintroducing serotonergic agents — to avoid serotonin syndrome. Treat the combination of MAOI plus serotonergic or sympathomimetic agents (including many OTC cold remedies and meperidine) as contraindicated.

**Bipolar maintenance** — Lithium remains the maintenance benchmark. Meta-analysis of randomized trials supports an anti-suicidal effect (Cipriani 2013), but more recent randomized evidence is mixed (Katz 2022; Wang 2025) — teach a meaningful but uncertain signal, not certain suicide prevention. The trade-off is a narrow therapeutic index and real organ stewardship — monitor renal function, TSH, and calcium/PTH, and remember that NSAIDs, ACE inhibitors/ARBs, and thiazides raise levels toward toxicity. Valproate is effective, particularly for mixed/rapid-cycling presentations, but is teratogenic (neural tube defects) and associated with PCOS and weight gain — generally avoid in people who can become pregnant when alternatives exist. Lamotrigine is the maintenance agent for the depressive pole; its value is gated by a slow titration to mitigate Stevens-Johnson syndrome risk, and dosing must be adjusted when combined with valproate or estrogen-containing contraceptives.

**Schizophrenia and clozapine** — Among non-clozapine antipsychotics, efficacy is broadly comparable, so select by side-effect liability: weigh metabolic burden, EPS/akathisia and tardive risk, prolactin elevation, sedation, and QTc against the individual patient. The pivotal decision is recognizing treatment-resistant schizophrenia — failure of two adequate antipsychotic trials — because clozapine is the *only* agent with demonstrated superiority in TRS and also carries an anti-suicidal indication; it is routinely under-used and started too late. Clozapine's practicalities define its use: ANC monitoring for agranulocytosis (recommended per the prescribing information — the FDA discontinued the clozapine REMS in 2025, so ANC monitoring is guideline/PI-recommended, not REMS-enforced), vigilance for myocarditis (especially early), dose-related seizure risk, and severe constipation that can progress to ileus and be fatal (treat bowel regimens as non-optional). Add metabolic monitoring, manage sialorrhea, and remember the CYP1A2 interaction — smoking *induces* clearance, so abrupt smoking cessation (common at admission) can drive levels up and require dose reduction.

**Long-acting injectables and neuromodulation** — Consider an LAI when nonadherence drives relapse, when covert nonadherence is suspected, or to prevent the readmission cycle; conceptually, several second-generation agents (and first-generation depots — haloperidol and fluphenazine decanoate) are available across multiple dosing intervals, and the inpatient stay is a natural place to initiate and bridge. For neuromodulation beyond ECT: ECT also serves as effective continuation/maintenance therapy after acute response, and rTMS is an evidence-based, non-anesthetic option for treatment-resistant *unipolar* depression in patients who can attend a daily outpatient course.

**Cross-cutting safety** — Distinguish NMS (idiosyncratic, days-long onset, lead-pipe rigidity, hyporeflexia, markedly elevated CK) from serotonin syndrome (rapid onset, *hyperreflexia* and clonus, often GI prominence) — the tempo and the neuromuscular exam separate them. Audit cumulative QTc burden when stacking agents, monitor metabolic parameters on a defined schedule for antipsychotics, hold a low threshold for suspecting lithium toxicity during any volume or interacting-drug change, and keep the high-yield CYP interactions in view (1A2 with clozapine/smoking; fluoxetine/paroxetine as 2D6 inhibitors). Peripartum: no decision is risk-free — weigh treated illness against medication exposure collaboratively, favor agents with the most reproductive-safety data, and loop in maternal-fetal and pharmacy expertise rather than defaulting to discontinuation.

**What the resident does**
- Quantify prior trials (dose, duration, adherence) before labeling depression treatment-resistant; track response with a repeated standardized scale.
- Name the failure threshold for schizophrenia (two adequate trials) and proactively raise clozapine rather than cycling further agents.
- Identify the patient for whom ECT is first-line and advocate for it without algorithm-driven delay.
- Build the monitoring scaffolding at order entry — lithium levels and renal/thyroid/PTH, clozapine ANC and bowel regimen, antipsychotic metabolic panel, QTc on stacking.
- Reconcile interaction risks at admission, especially smoking-cessation effects on clozapine and serotonergic washouts around MAOIs.

<section id="mar-overlap" class="bedside-case" data-mar-case aria-labelledby="mar-title">
<header><h3 id="mar-title">Why are both antipsychotics still on the MAR?</h3></header>
<figure class="mar-scene"><figcaption><p class="folio">Thursday, March 12 · 18:45</p><blockquote>“I’ve got olanzapine and risperidone on here for eight. Did days mean for both to stay on?”</blockquote></figcaption><img src="illustrations/evening-med-pass.webp" alt="An evening nurse asks the covering resident about the medication record at the nurses’ station."></figure>
<div class="mar-bar"><h4>Review the chart</h4><div class="mar-charts" role="group" aria-label="Choose chart version">
<button type="button" data-chart="a" aria-pressed="true">Chart A</button>
<button type="button" data-chart="b" aria-pressed="false">Chart B</button>
</div></div>
<p>Open the three sources in any order. Use their dates to decide what to tell the nurse before the next pass.</p>
<div class="mar-sheet" role="group" aria-label="Three-day medication timeline">
<div class="mar-days" aria-hidden="true"><span>March</span><span><b>Wed 11</b>Yesterday</span><span><b>Thu 12</b>Tonight</span><span><b>Fri 13</b>Tomorrow</span></div>
<button type="button" class="mar-track" data-source="orders" aria-pressed="false" aria-controls="mar-record"><strong>Orders</strong><span class="mar-fold">Open active orders</span></button>
<button type="button" class="mar-track" data-source="plan" aria-pressed="false" aria-controls="mar-record"><strong>Switch plan</strong><span class="mar-fold">Open prescriber’s note</span></button>
<button type="button" class="mar-track" data-source="given" aria-pressed="false" aria-controls="mar-record"><strong>Given</strong><span class="mar-fold">Check the signed MAR</span></button>
</div>
<p class="mar-legend"><span>— No entry in this source.</span><span role="status" data-mar-progress>0 of 3 reviewed</span></p>
<div id="mar-record" class="case-reply" data-mar-record aria-live="polite" hidden></div>
<div class="step" data-mar-handoff hidden><h4>What will you hand off before 20:00?</h4>
<div class="mar-options" data-mar-options role="group" aria-label="Choose a handoff"></div>
<p class="case-reply" id="mar-feedback" data-mar-feedback aria-live="polite" hidden></p>
<details id="mar-debrief" data-mar-debrief hidden><summary>Compare your reasoning</summary><p data-mar-lesson></p>
<p>The medication administration record (MAR) documents what was given. Active orders show what is scheduled. The prescriber’s dated plan tells you whether today’s overlap was intended.</p>
<p>Guidance recognizes brief overlap during a medication change. This fictional chart rehearses reconciling the record before a dose. <a href="https://www.nice.org.uk/guidance/cg178/resources/psychosis-and-schizophrenia-in-adults-prevention-andmanagement-pdf-35109758952133#page=17">NICE CG178, recommendation 1.3.6.10 (PDF)</a></p>
<button type="button" class="case-link" data-mar-swap>Try the other chart</button></details></div>
<footer class="mar-bar"><span>Fictional medication record</span><button type="button" class="case-link" data-reset>Start this chart again</button></footer>
<template data-mar-document="orders"><div data-mar-entries>
<span data-mar-cell aria-label="Wednesday: no entry in this source">—</span>
<span data-mar-cell aria-label="Thursday: Both active">Both active</span>
<span data-mar-cell aria-label="Friday: no entry in this source">—</span>
</div><div data-mar-excerpt><p class="case-kicker">Active orders · Thu 12 Mar, 18:45</p>
<ul><li>Olanzapine · scheduled nightly · next due 20:00</li><li>Risperidone · scheduled nightly · next due 20:00</li></ul>
</div></template>
<template data-mar-document="given"><div data-mar-entries>
<span data-mar-cell aria-label="Wednesday: Both given">Both given</span>
<span data-mar-cell aria-label="Thursday: None yet">None yet</span>
<span data-mar-cell aria-label="Friday: no entry in this source">—</span>
</div><div data-mar-excerpt><p class="case-kicker">Medication administration record · checked with evening RN</p>
<ul><li>Wed 11 Mar, 20:05 · Olanzapine and risperidone both signed as given.</li><li>Thu 12 Mar, 18:45 · No administration signed for tonight’s 20:00 pass.</li></ul>
</div></template>
<template data-mar-document="plan-a"><div data-mar-entries>
<span data-mar-cell aria-label="Wednesday: Overlap">Overlap</span>
<span data-mar-cell aria-label="Thursday: Overlap">Overlap</span>
<span data-mar-cell aria-label="Friday: 09:00 review">09:00 review</span>
</div><div data-mar-excerpt><p class="case-kicker">Prescriber’s note · Wed 11 Mar, 15:40</p>
<p class="mar-voice">“Switching from olanzapine to risperidone. Both are planned for Wednesday and Thursday evenings. Day team to review response and tolerability Friday at 09:00 and decide whether to stop olanzapine.”</p>
</div></template>
<template data-mar-document="plan-b"><div data-mar-entries>
<span data-mar-cell aria-label="Wednesday: Last overlap">Last overlap</span>
<span data-mar-cell aria-label="Thursday: Risperidone only">Risperidone only</span>
<span data-mar-cell aria-label="Friday: no entry in this source">—</span>
</div><div data-mar-excerpt><p class="case-kicker">Prescriber’s note · Wed 11 Mar, 15:40</p>
<p class="mar-voice">“Switching from olanzapine to risperidone. Wednesday evening is the last planned olanzapine dose. From Thursday evening, risperidone alone. Day team to discontinue the olanzapine order Thursday morning.”</p>
</div></template>
<template data-mar-chart="a"><div data-mar-buttons>
<button type="button" data-choice="defer" aria-pressed="false" aria-controls="mar-feedback mar-debrief">“Both are still ordered. The note leaves tonight unresolved, so I’ll ask days why they didn’t stop olanzapine this morning.”</button>
<button type="button" data-choice="fit" aria-pressed="false" aria-controls="mar-feedback mar-debrief">“Both were given last night, and tonight’s overlap matches the switch plan. I’ll flag the Friday 09:00 olanzapine review for the day team.”</button>
<button type="button" data-choice="assume" aria-pressed="false" aria-controls="mar-feedback mar-debrief">“Both were given last night and they’re active again tonight. I’ll list both as the ongoing regimen when I sign out.”</button>
</div>
<p data-mar-comment="defer">Read the days named in the note. It includes Thursday evening and puts the decision about olanzapine on Friday.</p>
<p data-mar-comment="fit">The signed doses, tonight’s orders, and the dated plan line up. You also handed off who owns the next decision and when.</p>
<p data-mar-comment="assume">Two signed administrations establish exposure. The plan describes a temporary overlap and a review, so an open-ended two-drug regimen overstates the record.</p>
<p data-mar-interpretation>Friday is a review point. The note does not commit the team to stopping olanzapine on Friday or to continuing both medications indefinitely.</p></template>
<template data-mar-chart="b"><div data-mar-buttons>
<button type="button" data-choice="assume" aria-pressed="false" aria-controls="mar-feedback mar-debrief">“Both were given last night and both remain active. I’ll tell the nurse tonight is another planned night of the switch.”</button>
<button type="button" data-choice="defer" aria-pressed="false" aria-controls="mar-feedback mar-debrief">“Wednesday was the planned last olanzapine dose. I’ll leave the order discrepancy for tomorrow’s team to sort out on rounds.”</button>
<button type="button" data-choice="fit" aria-pressed="false" aria-controls="mar-feedback mar-debrief">“Both were given last night. Olanzapine is still active after its planned stop. I’ll reconcile that order with the responsible prescriber and nurse before 20:00.”</button>
</div>
<p data-mar-comment="assume">Last night’s doses matched Wednesday’s plan. They cannot establish Thursday’s intent. Tonight’s olanzapine order conflicts with the note.</p>
<p data-mar-comment="defer">Tonight’s pass comes first. The nurse needs a reconciled plan from the responsible prescriber before that administration.</p>
<p data-mar-comment="fit">You identified the conflict and who will resolve it before the dose. Tonight’s MAR has no signed administration yet.</p>
<p data-mar-interpretation>Wednesday’s plan and Thursday’s active order disagree. That discrepancy needs clarification now. It does not establish that an extra dose was given.</p></template>
</section>

**High-yield pearls**
- Clozapine carries an anti-suicidal indication in schizophrenia and schizoaffective disorder; lithium's anti-suicidal signal is meaningful but uncertain (Cipriani 2013; Katz 2022; Wang 2025). Weigh both in your risk-benefit math.
- Clozapine-associated constipation is a lethal, under-recognized complication; a bowel regimen is part of the prescription, not an afterthought.
- Smoking cessation raises clozapine levels (CYP1A2) — the patient who quits at admission may need a dose *decrease*, not the reflexive increase.
- Tempo plus reflexes triages the hyperthermic patient: hyporeflexic and slow-onset points to NMS; hyperreflexic with clonus points to serotonin syndrome.
- Lamotrigine's benefit lives on the depressive pole and is bought with a slow titration; rushing it buys rash.
- "Failed an antidepressant" usually means underdosed or under-duration — verify before you escalate.

**Pair with** — [Psychopharmacology Primer](?page=psychopharm_primer.md), [Protocol Library](?page=protocol_library.md), [Mood Disorders](?page=t_mood.md), [Psychotic Disorders](?page=t_psychosis.md), [Evidence-Based Inpatient Psychiatry](?page=evidence_inpatient.md).

*Joshua Moss, MD | Psychiatrist · Educational; fictional composites only, no PHI. Doses, washout intervals, and monitoring schedules here are teaching illustrations, not prescribing guidance — verify against current labeling, your institution's monitoring protocols, and your attending.*
