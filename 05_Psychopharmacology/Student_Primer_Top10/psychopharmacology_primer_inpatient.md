# Psychopharmacology Primer — Inpatient Essentials

**In one line.** Know what the medication is meant to change, why this patient might choose it, what harm to watch for, and how the team will know it is helping.

This adult inpatient primer supports supervised learning. It provides no starting doses, titration schedules, or order sets. Use the current product label, pharmacist, supervising clinician, and local protocol for prescribing. Cases below are fictional; no patient information is used.

## Start here: five questions before choosing a drug

1. **What are we treating?** Name the diagnosis, illness phase, and target symptom. Psychosis, mania, bipolar depression, unipolar depression, withdrawal, and delirium call for different plans. Sedation alone does not show that the underlying illness is improving.
2. **What has already happened?** Ask about previous benefit, adverse effects, adequate trials, missed doses, access, and the patient's explanation of the problem.

   <section class="bedside-case" id="home-dose-history" aria-labelledby="mh-title">
   <p class="case-kicker">Sunday evening · Fictional inpatient admission</p>
   <h3 id="mh-title">What did they actually take?</h3>
   <p class="mh-intro">You’re admitting a patient to the psychiatry unit. The home medication list includes quetiapine. The night resident has one question.</p>
   <figure class="mh-scene"><img src="illustrations/formulation-pharmacy.webp" loading="lazy" width="400" height="248" alt="Illustration of a patient and pharmacist at a pickup counter."><figcaption><span class="case-kicker">Night resident</span><q>When did they last take it at home?</q></figcaption></figure>
   <div class="mh-section" aria-labelledby="mh-record-title"><h4 id="mh-record-title">Open the two records</h4>
   <p class="mh-instruction">Read them in either order. Build the first line of your handoff.</p>
   <div class="mh-sources">
   <button type="button" class="mh-source" id="mh-rx" aria-pressed="false" aria-controls="mh-record"><span class="mh-origin">Prescription</span><span class="mh-glyph" aria-hidden="true">↗</span><span class="mh-state">Open record</span></button>
   <button type="button" class="mh-source" id="mh-fill" aria-pressed="false" aria-controls="mh-record"><span class="mh-origin">Pharmacy</span><span class="mh-glyph" aria-hidden="true">↗</span><span class="mh-state">Open record</span></button>
   </div><div class="mh-record" id="mh-record" aria-live="polite" hidden><strong id="mh-record-label"></strong><span id="mh-record-copy"></span></div>
   <div class="mh-paper"><div class="mh-paper-head"><h5>Admission handoff</h5><small>Sunday PM</small></div><dl>
   <div class="mh-line"><dt>Order</dt><dd id="mh-order-line">Record unopened</dd></div>
   <div class="mh-line"><dt>Pickup</dt><dd id="mh-fill-line">Record unopened</dd></div>
   <div class="mh-line" id="mh-dose-row"><dt>Home doses</dt><dd id="mh-dose-line">History pending</dd></div>
   </dl></div></div>
   <div class="mh-section" id="mh-interim" aria-labelledby="mh-interim-title" hidden><p class="case-kicker">Before the interview</p><h4 id="mh-interim-title">What can you tell the resident?</h4><div class="mh-choices">
   <button type="button" class="mh-choice" data-claim="daily" aria-pressed="false">“They’ve been taking quetiapine nightly since Friday.”</button>
   <button type="button" class="mh-choice" data-claim="open" aria-pressed="false">“It was picked up Friday. I still need to ask when they took it.”</button>
   <button type="button" class="mh-choice" data-claim="never" aria-pressed="false">“There’s no dose on our chart, so they haven’t started it.”</button>
   </div><p id="mh-claim-feedback" class="feedback" role="status" hidden></p></div>
   <div class="mh-section" id="mh-ask" hidden><h4 tabindex="-1" id="mh-ask-title">Ask the patient</h4><p class="mh-instruction">“Walk me through Friday and Saturday nights. What did you end up taking?”</p><button type="button" class="mh-primary" id="mh-hear" aria-expanded="false" aria-controls="mh-reply">Hear their reply</button>
   <div id="mh-reply" class="mh-dialogue" hidden><p class="case-kicker">At the bedside</p><blockquote id="mh-quote" tabindex="-1"></blockquote></div>
   </div>
   <div class="mh-section" id="mh-revise" hidden><p class="case-kicker">Resident follow-up</p><h4>Revise the home-dose history</h4><p class="mh-instruction">Mark what the patient recalls taking from this fill on each night.</p>
   <div class="mh-nights" id="mh-nights">
   <fieldset><legend>Friday night</legend>
   <label><input type="radio" id="mh-fri-taken" name="mh-fri" value="taken"> Took a dose</label>
   <label><input type="radio" id="mh-fri-none" name="mh-fri" value="none"> No dose</label>
   <label><input type="radio" id="mh-fri-unclear" name="mh-fri" value="unclear"> Unclear</label>
   </fieldset>
   <fieldset><legend>Saturday night</legend>
   <label><input type="radio" id="mh-sat-taken" name="mh-sat" value="taken"> Took a dose</label>
   <label><input type="radio" id="mh-sat-none" name="mh-sat" value="none"> No dose</label>
   <label><input type="radio" id="mh-sat-unclear" name="mh-sat" value="unclear"> Unclear</label>
   </fieldset>
   </div>
   <div class="mh-actions"><button class="mh-primary" type="button" id="mh-check">Check my handoff</button></div><p id="mh-revision-feedback" class="feedback" role="status" hidden></p>
   <div id="mh-final" class="mh-final" hidden><h5 id="mh-final-title" tabindex="-1">Your handoff to the night resident</h5><blockquote id="mh-handoff"></blockquote><details id="mh-practice"><summary>Why ask about the last dose?</summary><p>The pharmacy can verify pickup. The patient can tell you how they used the medication at home. Naming each source makes the handoff easier to act on. <a href="https://www.ahrq.gov/patient-safety/settings/hospital/match/figure-9.html">AHRQ medication interview guide</a></p></details></div>
   <button type="button" id="mh-other" class="case-link">Hear the other patient reply</button></div>
   <div class="mh-actions"><button type="button" class="case-link" id="mh-reset" hidden>Start again</button></div>
   <p id="mh-status" role="status" class="fd-visually-hidden"></p>
   <template id="mh-copy">
   <span data-copy="rx-label">Outpatient prescription · Friday</span>
   <span data-copy="rx-full">New prescription: quetiapine by mouth at bedtime.</span>
   <span data-copy="rx-line">Quetiapine prescribed nightly.</span>
   <span data-copy="fill-label">Community pharmacy · Friday</span>
   <span data-copy="fill-full">Pickup log: new quetiapine prescription collected on Friday afternoon.</span>
   <span data-copy="fill-line">Pharmacy confirms Friday pickup.</span>
   <span data-copy="unopened-quote">“I picked it up after work on Friday. It’s still in the bag on my kitchen counter. I haven’t started it.”</span>
   <span data-copy="unopened-dose">Patient reports no doses from the Friday fill.</span>
   <span data-copy="unopened-coach">They said the new bottle is still unopened. Which nights could they have taken a dose from it?</span>
   <span data-copy="friday-quote">“I took it Friday night when I got home. Saturday I stayed over at my brother’s and left the bottle at my place. Friday’s the only time I’ve taken it.”</span>
   <span data-copy="friday-dose">Patient reports one dose from this fill, Friday night, and none since.</span>
   <span data-copy="friday-coach">They remember taking it when they got home on Friday. Where was the bottle on Saturday night?</span>
   <span data-copy="daily">Pickup establishes that the medication was collected. Which source would tell you whether a dose was taken?</span>
   <span data-copy="never">Home doses can be missing from the hospital chart. What does the pharmacy record actually establish?</span>
   <span data-copy="partial">Choose an answer for each night. You can mark a night unclear if the patient didn’t say.</span>
   <span data-copy="handoff">The outpatient prescription lists quetiapine nightly, and the pharmacy confirms Friday pickup.</span>
   </template>
   </section>

3. **What could change the choice?** Review kidney/liver function, other medical illness, reproductive goals and pregnancy potential, overdose risk, substance use, interactions, and patient priorities.
4. **What will we measure?** Record a target such as sleep need, hallucination distress, ability to eat, or participation in care, alongside adverse effects and necessary labs.
5. **What happens after discharge?** Confirm supply, affordability, follow-up, monitoring responsibility, and a plan for missed doses or problems.

**A useful rounds sentence:** “We are treating ___ with ___ because ___. Since yesterday, ___ changed. The main adverse effect or monitoring issue is ___. The patient wants ___.”

## Antidepressants: match the burden to the person

SSRIs and SNRIs are common options for unipolar depression and several anxiety disorders. They are not immediate tranquilizers. Track early tolerability and safety while allowing an adequate supervised trial; do not label a drug ineffective after a few inpatient days. Medication, psychotherapy, sleep, activity, and social support belong in the same treatment plan. Choose together, then agree on what to reassess.

| Common examples | Why the team might choose one | What to ask about or watch for |
| --- | --- | --- |
| **SSRIs:** sertraline, escitalopram, fluoxetine | Familiar depression/anxiety options; prior response and interactions guide selection. | GI upset, sexual dysfunction, activation, bleeding risk with relevant co-medications, and hyponatremia in susceptible patients. Fluoxetine persists longer after stopping; citalopram has specific QT precautions. |
| **SNRIs:** [venlafaxine](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=c848a5d8-ba94-4c84-80e3-0bf35fb8e32e), [duloxetine](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=2f7d4d67-10c1-4bf4-a7f2-c185fbad64ba) | Depression/anxiety; duloxetine also has pain indications. | Blood pressure, sexual effects, and discontinuation symptoms. Check duloxetine's hepatic/renal restrictions. Venlafaxine missed doses can cause prominent withdrawal symptoms. |
| **Bupropion** | A different adverse-effect profile when sexual effects are a concern; norepinephrine/dopamine reuptake effects differ from SSRIs. | Activation, insomnia, seizure risk. Contraindicated with seizure disorder, current/prior bulimia or anorexia nervosa, and abrupt withdrawal from alcohol or certain sedatives. |
| **[Mirtazapine](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=98ad1917-a094-44f5-a28f-a64a8cfcd887)** | Depression when poor appetite and disturbed sleep are also important. | Sedation and weight gain may be useful to one patient and unacceptable to another. Sedation does not establish antidepressant response. |
| **[Trazodone](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=fa7afa93-b98c-4dc7-bbb8-ab6a058427b9)** | An antidepressant also used off-label for sleep. | Orthostasis, next-day sedation, falls, rare priapism. A sleep-only regimen is not automatically an adequate antidepressant trial. |
| **TCAs / MAOIs:** nortriptyline, phenelzine | Specialist options in selected patients after reviewing earlier treatment. | TCAs: anticholinergic burden, cardiac effects and overdose toxicity. MAOIs: major drug/food interactions and agent-specific switching intervals. Involve pharmacy. |

**Safety anchor:** Don't start an SSRI without screening for bipolarity, and expect delayed onset. The suicidality black-box covers antidepressants through age 24 — monitor young adults closely early. Monitor clinical worsening and suicidal thinking in all ages, especially after initiation or changes; the warning calls for follow-up, not blanket withholding. Review the [sertraline label](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=fda754f6-d0f3-4dce-a17a-927d64f912f7) and [bupropion contraindications](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=a435da9d-f6e8-4ddc-897d-8cd2bf777b21).

**Resident nuance — withdrawal versus relapse.** New dizziness, nausea, sensory symptoms, or disequilibrium soon after missed doses or a reduction should prompt a discontinuation assessment. Timing and symptom pattern help but do not settle the diagnosis. Plan an individualized taper with the prescriber rather than stopping abruptly or applying one schedule to everyone.

## Antipsychotics: compare efficacy, adverse effects, and formulation

Most familiar antipsychotics block dopamine D2 receptors; aripiprazole and cariprazine are partial agonists. Receptor actions help explain effects but do not by themselves rank benefit. Compare prior response, indication, metabolic and movement risks, prolactin, QT effects, sedation, and patient priorities.

**What CATIE actually teaches:** 74% discontinued their assigned drug before 18 months, for inefficacy, intolerability or other reasons — so weigh prior response and side-effect profile together. That combined endpoint did not establish equal symptom efficacy. Olanzapine had longer treatment persistence than some comparators but greater metabolic burden[^lieberman-2005-catie]. In a later network meta-analysis of acute, multi-episode schizophrenia, symptom-reduction estimates favored antipsychotics over placebo, but six drugs did not reach statistical significance; these findings should not be generalized to every clinical setting[^huhn-2019-antipsychotics].

| Familiar options | Tradeoff to recognize | Practical observation |
| --- | --- | --- |
| **[Haloperidol](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=a0751f2e-05ab-4ba9-9bae-7b791bf1a621)** | Prominent dystonia, parkinsonism, akathisia and prolactin risks; QT risk depends on patient, route and exposure. | Ask about an inner need to move, stiffness, swallowing difficulty, and painful muscle contractions. |
| **[Risperidone](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=7e117c7e-02fc-4343-92a1-230061dfc5e0) / paliperidone** | Prolactin elevation, movement effects and metabolic effects; oral and long-acting products exist. | Ask about sexual/reproductive symptoms and stiffness; review renal function and the exact product. |
| **Olanzapine** | Substantial weight/metabolic burden; sedation and anticholinergic effects. | Track appetite, weight, glucose/lipids, alertness and bowel function. |
| **Quetiapine** | Sedation, orthostasis and metabolic effects; indications include selected bipolar phases. | Observe standing dizziness and daytime function; avoid a reflex sleep prescription without a clear indication. |
| **[Aripiprazole](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=c040bd1d-45b7-49f2-93ea-aed7220b30ac) / cariprazine** | Often less metabolic burden than olanzapine, but akathisia and activation can be troublesome. | Ask whether “anxiety” followed a treatment change. Lower metabolic risk does not remove monitoring. |
| **[Lurasidone](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=afad3051-9df2-4c54-9684-e8262a133af8) / [ziprasidone](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=5d576819-cd14-4a61-8a2f-6b90d8eac07e)** | Food requirements affect exposure; indications and QT profiles differ. | Confirm the meal requirement in the specific label. Ziprasidone requires particular attention to QT risk and interactions. |

**Older adults:** antipsychotics carry a boxed warning for increased mortality in older patients with dementia-related psychosis. Review indication and alternatives with the supervising clinician; see the [clozapine boxed warning](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=90876802-0e3a-44c9-9ff7-1754dfbe736a).

**Long-acting injections (LAIs):** discuss convenience, preference, and difficulty taking daily medication. An injection is not a punishment or a guarantee against relapse. The exact formulation determines tolerability testing, overlap/loading, missed-dose instructions, and visit timing. Verify these before discharge. APA guidance supports offering an LAI when the patient prefers it or adherence has been poor or uncertain[^apa-2020-schizophrenia].

**Clozapine deserves its own conversation.** Consider it for treatment-resistant schizophrenia after establishing adequate prior trials, exposure/adherence, and diagnosis. Although the FDA eliminated the clozapine REMS in 2025, **ANC monitoring remains recommended according to prescribing information**[^clozapine-rems]. The administrative change did not remove severe neutropenia risk. Ask about bowel movements, fever/infection, chest symptoms, dizziness and sedation. Missed treatment can require re-titration: never assume the previous regimen can simply resume. See the [FDA notice](https://www.fda.gov/drugs/drug-safety-and-availability/fda-removes-risk-evaluation-and-mitigation-strategy-rems-program-antipsychotic-drug-clozapine) and [clozapine label](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=90876802-0e3a-44c9-9ff7-1754dfbe736a).

<section class="bedside-case mg-case" id="morgan-exposure" aria-labelledby="mg-title">
  <header><p class="case-kicker">Clozapine · Fictional case</p><h3 id="mg-title">Same prescription. <em>What changed?</em></h3>
    <p>On the third morning of admission, Morgan keeps drifting off at breakfast. The clozapine order is unchanged. The nurse has called the covering clinician, who is assessing Morgan now. What would you ask to explain the change?</p></header>
  <div class="mg-stages" role="group" aria-label="Choose a care setting">
    <button type="button" data-stage="home" aria-pressed="true" aria-controls="mg-home">Home</button>
    <button type="button" data-stage="unit" aria-pressed="false" aria-controls="mg-unit">On the unit</button>
    <button type="button" data-stage="discharge" aria-pressed="false" aria-controls="mg-discharge">Discharge</button>
  </div>
  <div class="mg-workspace">
    <div class="mg-interview">
      <div id="mg-home" data-scene="home">
        <p class="case-kicker">Before admission</p><h4 tabindex="-1">Start with home.</h4><p>Which part of Morgan’s life at home would you ask about first? You can move on after one question or ask a follow-up.</p>
        <button type="button" class="mg-ask" data-ask="doses" aria-expanded="false" aria-controls="mg-answer-doses">“Walk me through how you took clozapine at home.”</button>
        <div id="mg-answer-doses" class="case-reply" hidden></div>
        <button type="button" class="mg-ask" data-ask="cigarettes" aria-expanded="false" aria-controls="mg-answer-cigarettes">“What did smoking look like on a usual day?”</button>
        <div id="mg-answer-cigarettes" class="case-reply" hidden></div>
        <button type="button" class="mg-ask" data-ask="baseline" aria-expanded="false" aria-controls="mg-answer-baseline">“At home, how awake did you feel by breakfast?”</button>
        <div id="mg-answer-baseline" class="case-reply" hidden></div>
        <button type="button" class="case-link" data-next="unit">Go to the unit →</button>
      </div>
      <div id="mg-unit" data-scene="unit" hidden>
        <p class="case-kicker">During admission</p><h4 tabindex="-1">Ask at the bedside.</h4><p>Morgan can answer between naps. The nurse and medication record are also available. Where would you start?</p>
        <button type="button" class="mg-ask" data-ask="illness" aria-expanded="false" aria-controls="mg-answer-illness">“Besides feeling sleepy, what else feels different?”</button>
        <div id="mg-answer-illness" class="case-reply" hidden></div>
        <button type="button" class="mg-ask" data-ask="last" aria-expanded="false" aria-controls="mg-answer-last">“When did you last smoke an actual cigarette?”</button>
        <div id="mg-answer-last" class="case-reply" hidden></div>
        <button type="button" class="mg-ask" data-ask="meds" aria-expanded="false" aria-controls="mg-answer-meds">Ask the nurse what was given before Morgan got sleepy.</button>
        <div id="mg-answer-meds" class="case-reply" hidden></div>
        <button type="button" class="mg-ask" data-ask="patch" aria-expanded="false" aria-controls="mg-answer-patch">“What have you been using for cravings?”</button>
        <div id="mg-answer-patch" class="case-reply" hidden></div>
        <button type="button" class="case-link" data-next="discharge">Go to discharge →</button>
      </div>
      <div id="mg-discharge" data-scene="discharge" hidden>
        <p class="case-kicker">Planning a transition</p><h4 tabindex="-1">Ask about tomorrow.</h4><p>Later, during discharge planning, what would you clarify with Morgan for the person taking over?</p>
        <button type="button" class="mg-ask" data-ask="contact" aria-expanded="false" aria-controls="mg-answer-contact">“How could the clinic reach you after you leave?”</button>
        <div id="mg-answer-contact" class="case-reply" hidden></div>
        <button type="button" class="mg-ask" data-ask="future" aria-expanded="false" aria-controls="mg-answer-future">“What do you expect to do about cigarettes when you go home?”</button>
        <div id="mg-answer-future" class="case-reply" hidden></div>
        <button type="button" class="mg-ask" data-ask="support" aria-expanded="false" aria-controls="mg-answer-support">“Who would notice if you started feeling too sleepy again?”</button>
        <div id="mg-answer-support" class="case-reply" hidden></div>
        <button type="button" class="case-link" data-next="assessment">Make your assessment ↓</button>
      </div>
    </div>
    <div class="mg-chart" role="group" aria-label="Prescription and exposure history across settings">
      <p class="case-kicker">Pinned medication</p><h4>Clozapine</h4>
      <div class="mg-times" aria-hidden="true"><span>Home</span><span>On unit</span><span>After discharge</span></div>
      <p class="mg-track-title">Prescription on chart</p>
      <ul class="mg-track mg-orders" aria-label="Prescription on chart">
        <li aria-label="Home: Home order">Home order</li><li aria-label="On unit: Same order">Same order</li><li aria-label="After discharge: To be reconciled">To be reconciled</li>
      </ul>
      <p class="mg-track-title" id="mg-exposure-label">Exposure history</p>
      <ul class="mg-track mg-smoke" aria-labelledby="mg-exposure-label">
        <li><span class="sr-only">Home: </span><span data-track="home">Not asked</span></li>
        <li><span class="sr-only">On unit: </span><span data-track="unit">Not asked</span></li>
        <li><span class="sr-only">After discharge: </span><span data-track="discharge">Plan unknown</span></li>
      </ul>
      <aside class="mg-record"><p class="case-kicker">Notes from your questions</p><div data-notes>Choose a question to add Morgan’s history.</div></aside>
    </div>
  </div>
  <div class="mg-assessment"><h4>Your assessment</h4><p>What could explain the sleepiness on day three? Choose a working explanation, a competing explanation and the check that could change your mind.</p>
    <div class="mg-fields">
      <label for="mg-leading">Working explanation<select id="mg-leading"><option value="">Choose one…</option><option value="smoke">Changed cigarette exposure</option><option value="illness">An acute illness or inflammation</option><option value="sedative">Another sedating medicine</option><option value="adherence">A change in clozapine actually taken</option><option value="unknown">Too little evidence to rank the causes</option></select></label>
      <label for="mg-alternate">Keep in the differential<select id="mg-alternate"><option value="">Choose one…</option><option value="smoke">Changed cigarette exposure</option><option value="illness">An acute illness or inflammation</option><option value="sedative">Another sedating medicine</option><option value="adherence">A change in clozapine actually taken</option></select></label>
      <label for="mg-next-check">What would you check next?<select id="mg-next-check"><option value="">Choose one…</option><option value="smoke">Compare actual smoking at home and on the unit</option><option value="illness">Assess vitals, symptoms and signs of illness</option><option value="sedative">Check medication times against symptom onset</option><option value="adherence">Compare home use with doses documented as given</option><option value="level">Review a timed level alongside the clinical exam</option></select></label>
    </div>
    <button type="button" class="mg-commit" data-commit>Commit and compare</button>
    <p class="mg-error" role="alert" data-error hidden></p>
    <div data-debrief hidden></div>
    <button type="button" class="case-link" data-reset>Start over</button>
  </div>
  <p class="sr-only" role="status" aria-live="polite" data-announcement></p>
  <template data-mg-template="question-doses">
    <p class="case-kicker">Morgan · at home</p><blockquote>“I took it at night from my pillbox. I can’t remember missing any last week.”</blockquote>
  </template>
  <template data-mg-template="question-cigarettes">
    <p class="case-kicker">Morgan · at home</p><blockquote>“About ten cigarettes most days. The first one was usually with my morning coffee.”</blockquote>
  </template>
  <template data-mg-template="question-baseline">
    <p class="case-kicker">Morgan · at home</p><blockquote>“I was usually up before everyone else. I’d eat and take the dog out.”</blockquote>
  </template>
  <template data-mg-template="question-illness">
    <p class="case-kicker">Morgan · on the unit</p><blockquote>“I started coughing yesterday. My throat hurts today.”</blockquote>
    <p class="mg-safety" data-safety>Tell the covering clinician about the new cough and sore throat now. Check a CBC with differential, including the absolute neutrophil count, while assessing for infection.</p>
  </template>
  <template data-mg-template="question-last">
    <p class="case-kicker">Morgan · on the unit</p><blockquote>“Just before I came in. This unit is smoke-free. I haven’t smoked a cigarette since then.”</blockquote>
  </template>
  <template data-mg-template="question-meds">
    <p class="case-kicker">Nurse · medication administration record</p><blockquote>“The nightly clozapine is signed as given. I documented the sleepiness at breakfast. The hydroxyzine was given later that morning.”</blockquote>
  </template>
  <template data-mg-template="question-patch">
    <p class="case-kicker">Morgan · on the unit</p><blockquote>“I’ve been using a nicotine patch here. It takes the edge off.”</blockquote>
  </template>
  <template data-mg-template="question-future">
    <fieldset><legend>Choose Morgan’s reply for this version</legend>
      <label><input type="radio" name="mg-future-plan" value="resume"> “I expect I’ll start smoking again.”</label>
      <label><input type="radio" name="mg-future-plan" value="free"> “I want to stay smoke-free.”</label>
      <label><input type="radio" name="mg-future-plan" value="unsure"> “I don’t know yet.”</label>
    </fieldset>
  </template>
  <template data-mg-template="question-contact">
    <p class="case-kicker">Morgan · discharge planning</p><blockquote>“Call my cell the first evening. If I miss it, leave me a message to call the clinic back.”</blockquote>
  </template>
  <template data-mg-template="question-support">
    <p class="case-kicker">Morgan · discharge planning</p><blockquote>“My sister usually sees me after work. I’d like her to know who to call.”</blockquote>
  </template>
  <template data-mg-template="copy">
    <p data-copy="note-doses">Morgan recalls taking clozapine nightly at home.</p>
    <p data-copy="why-doses">Asking how Morgan took clozapine tests whether the written order reflects exposure.</p>
    <p data-copy="note-cigarettes">Morgan reports about ten cigarettes most days at home.</p>
    <p data-copy="why-cigarettes">Asking about cigarettes establishes a baseline for comparing settings.</p>
    <p data-copy="note-baseline">Morgan recalls being awake for breakfast at home.</p>
    <p data-copy="why-baseline">Asking about alertness tests whether the day-three observation is a change.</p>
    <p data-copy="note-illness">Morgan reports a new cough and sore throat.</p>
    <p data-copy="why-illness">Asking about physical symptoms can uncover an illness needing assessment now.</p>
    <p data-copy="note-last">Morgan reports no cigarettes since just before admission.</p>
    <p data-copy="why-last">Asking about the last cigarette checks actual exposure on the unit.</p>
    <p data-copy="note-meds">Unit doses are signed as given. Hydroxyzine followed the first observed sleepiness.</p>
    <p data-copy="why-meds">Checking administration times tests whether an additional sedative came before the change.</p>
    <p data-copy="note-patch">Morgan reports using a nicotine patch on the unit.</p>
    <p data-copy="why-patch">Asking about the patch identifies a nicotine source. It leaves cigarette use open.</p>
    <p data-copy="why-future">Asking about Morgan’s intentions gives the receiving team a change to look for.</p>
    <p data-copy="note-contact">Morgan prefers a call to their cell phone the first evening.</p>
    <p data-copy="why-contact">Asking how to reach Morgan makes it possible to verify what actually happens.</p>
    <p data-copy="note-support">Morgan wants their sister to know who to call about new sleepiness.</p>
    <p data-copy="why-support">Asking who might notice a change identifies someone Morgan wants included.</p>
    <p data-copy="report-resume">Morgan expects to resume smoking.</p>
    <p data-copy="track-resume">Intends to resume</p>
    <p data-copy="action-resume">If Morgan resumes cigarettes after a smoke-free interval, clozapine levels may fall. Confirm when and how much they smoke and review symptom control and levels.</p>
    <p data-copy="report-free">Morgan intends to stay smoke-free.</p>
    <p data-copy="track-free">Intends to stay smoke-free</p>
    <p data-copy="action-free">If Morgan remains smoke-free after stopping regular smoking, reassess tolerability and levels in that setting. Ask about renewed sleepiness or dizziness.</p>
    <p data-copy="report-unsure">Morgan is unsure whether they will smoke after discharge.</p>
    <p data-copy="track-unsure">Undecided</p>
    <p data-copy="action-unsure">At follow-up ask whether cigarettes restarted. If so, review symptom control and levels. If the smoke-free interval continues, review tolerability and levels.</p>
    <p data-copy="smoke-neither">You have neither Morgan’s home cigarette pattern nor their last cigarette. Ask about both. A unit policy cannot establish either fact.</p>
    <p data-copy="smoke-home">You know the home pattern. Ask when Morgan last smoked a cigarette to establish what changed.</p>
    <p data-copy="smoke-unit">You know when the last cigarette was. Ask how regularly Morgan smoked before admission to establish the baseline.</p>
    <p data-copy="smoke-both">Morgan describes regular cigarettes at home and none since admission. Loss of smoke-induced CYP1A2 activity could raise clozapine exposure over the next few days. This fits the timing. A level and exam would help establish its clinical significance.</p>
    <p data-copy="unknown-both">Leaving the cause open is reasonable. The cigarette histories on both sides of admission support a change in exposure. The case supplies no measured level or confirmed cause.</p>
    <p data-copy="unknown">Keeping the cause open is defensible.</p>
    <p data-copy="illness-heard">The new cough and sore throat make acute illness plausible. Examine Morgan and check vitals. Inflammation can accompany higher clozapine concentrations. Symptoms alone cannot establish infection or its effect on the level.</p>
    <p data-copy="illness-missing">Your history contains no illness review. Ask about new physical symptoms and assess vitals and examination findings now.</p>
    <p data-copy="sedative-heard">The nurse places hydroxyzine after the first sleepiness. It could add to later sedation, but it cannot explain the onset. Review earlier administrations too.</p>
    <p data-copy="sedative-missing">The chart order alone cannot tell you whether a sedating medicine preceded breakfast. Ask the nurse for administration times.</p>
    <p data-copy="adherence-both">Morgan recalls nightly use at home, and inpatient doses are signed as given. A major change in doses taken has less support. Confirm the home account if uncertainty remains.</p>
    <p data-copy="adherence-home">Morgan recalls nightly use at home. Compare that report with actual inpatient administrations.</p>
    <p data-copy="adherence-unit">Inpatient doses are signed as given. Home use is still unknown. Ask how Morgan took clozapine before admission.</p>
    <p data-copy="adherence-neither">You have the written prescription only. Ask how Morgan took it at home and compare that with inpatient administrations.</p>
    <p data-copy="check-smoke-both">Both parts of the cigarette history are already documented. A timed level or a competing cause could add more information now.</p>
    <p data-copy="check-illness-heard">A new cough and sore throat give the bedside assessment a concrete target. Ask the medical team what they found.</p>
    <p data-copy="check-illness-missing">Get the symptom history and bedside findings. The effect of inflammation remains an open question.</p>
    <p data-copy="check-sedative-heard">You already placed hydroxyzine after onset. Reconstruct any earlier sedative exposure before attributing the change to medication.</p>
    <p data-copy="check-sedative-missing">Read the actual administration record alongside the nurse’s first observation of sleepiness.</p>
    <p data-copy="check-level">Ask the prescriber and pharmacist about a level, document sampling time and last dose, and compare with a prior level if available. Clinical assessment proceeds immediately.</p>
    <p data-copy="patch">Morgan’s patch relieves cravings. Nicotine replacement does not reproduce the smoke-related increase in CYP1A2 activity. A patch can be used by someone who still smokes.</p>
    <p data-copy="report">Morgan was newly sleepy at breakfast on day three. The chart lists the same clozapine order.</p>
    <p data-copy="handoff-smoke-both">The loss of regular smoke exposure could be raising clozapine levels. Other causes can coexist.</p>
    <p data-copy="handoff-smoke-home">We know Morgan’s home smoking pattern. We still need to establish the pattern since admission.</p>
    <p data-copy="handoff-smoke-unit">We know when Morgan last smoked. We still need their usual cigarette pattern before admission.</p>
    <p data-copy="handoff-smoke-neither">We still need Morgan’s home cigarette pattern and last cigarette to interpret any change in exposure.</p>
    <p data-copy="assessment">The covering clinician is assessing Morgan now. Review alertness, vital signs, medicines and possible illness with the team. Involve the clozapine prescriber and pharmacist in monitoring.</p>
    <p data-copy="future-unknown">Ask what Morgan expects to do about cigarettes after discharge. Confirm what actually happens at follow-up.</p>
    <p data-copy="incomplete-resume">Ask when and how much Morgan actually smokes after discharge. Compare with verified unit use before predicting a change in levels.</p>
    <p data-copy="incomplete-free">Check whether the smoke-free plan holds. Compare actual smoking across all three settings before interpreting a change in levels.</p>
    <p data-copy="incomplete-unsure">Ask about actual cigarette use after discharge and fill in the missing history before predicting the direction of any change in levels.</p>
    <p data-copy="transition">Before discharge, agree who from the clozapine team will call, review symptoms and levels, and respond to changes.</p>
    <p data-copy="track-home">About 10 daily</p>
    <p data-copy="track-unit">None since admission</p>
  </template>
  <template data-mg-template="debrief">
    <div class="mg-feedback"><h4 tabindex="-1">How your reasoning fits</h4>
      <p><strong>Working explanation.</strong> <span data-result="leading"></span></p>
      <p><strong>Competing explanation.</strong> <span data-result="alternate"></span></p>
      <p><strong>Next check.</strong> <span data-result="check"></span></p>
      <p hidden><strong>Nicotine patch.</strong> <span data-result="patch"></span></p>
      <p hidden><strong>Your opening question.</strong> <span data-result="opening"></span></p>
    </div>
    <details data-sample><summary>Read a handoff from the history you took</summary>
      <p><strong>Report.</strong> <span data-result="report"></span></p>
      <p><strong>Assessment today.</strong> <span data-result="assessment"></span></p>
      <p hidden><strong>New infection symptoms.</strong> <span data-result="safety"></span></p>
      <p><strong>At transition.</strong> <span data-result="transition"></span></p>
    </details>
    <details data-sources><summary>Primary studies and clinical guidance</summary>
    <p><strong>Cigarettes and clozapine.</strong> Meyer compared levels in 11 patients on stable doses before and after a hospital smoking ban. Levels rose on average after cessation, with substantial variation. The study cannot predict Morgan’s level. <a target="_blank" rel="noopener noreferrer" href="https://pubmed.ncbi.nlm.nih.gov/11763003/">Meyer, 2001 · PMID 11763003</a></p>
    <p><strong>Nicotine replacement.</strong> In a randomized crossover study of 12 smokers, Hukkanen and colleagues found that nicotine patches did not increase CYP1A2 activity. They measured caffeine metabolism as a probe rather than measuring clozapine. <a target="_blank" rel="noopener noreferrer" href="https://pubmed.ncbi.nlm.nih.gov/21599724/">Hukkanen et al., 2011 · PMID 21599724</a></p>
    <p><strong>Illness and clozapine.</strong> Hefner and colleagues compared measurements within 33 clozapine-treated patients. Dose-adjusted concentrations were higher when C-reactive protein was elevated. This retrospective association cannot identify the cause of an individual’s sleepiness. <a target="_blank" rel="noopener noreferrer" href="https://pubmed.ncbi.nlm.nih.gov/26032842/">Hefner et al., 2016 · PMID 26032842</a></p>
    <p><strong>Practice guidance.</strong> The NHS Specialist Pharmacy Service describes specialist review and blood-level monitoring when cigarette smoking changes. <a target="_blank" rel="noopener noreferrer" href="https://sps.nhs.uk/articles/managing-specific-interactions-with-smoking/#clozapine">Clozapine and smoking</a></p>
    <p data-blood-source hidden><strong>Infection symptoms during clozapine treatment.</strong> The U.S. prescribing information and medication guide cover prompt reporting, evaluation for infection and blood counts for neutropenia. <a target="_blank" rel="noopener noreferrer" href="https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=90876802-0e3a-44c9-9ff7-1754dfbe736a">CLOZARIL prescribing information · severe neutropenia</a></p>
    </details>
  </template>
</section>

**Resident nuance — exposure can change without a prescription change.** Combustible tobacco smoke, rather than nicotine itself, induces metabolism of clozapine and olanzapine. Admission to a smoke-free setting and resumption after discharge can change exposure. Ask about smoking changes, acute illness, interactions and missed doses; involve pharmacy in the monitoring plan.

## Bipolar treatment: the phase comes first

“Mood stabilizer” does not mean a drug treats every phase. CANMAT/ISBD separates acute mania, bipolar depression, and prevention of recurrence. For bipolar I depression, antidepressant monotherapy is not recommended[^keramatian-2023-canmat-bipolar].

| Medication | Role to understand | Safety and follow-up |
| --- | --- | --- |
| **[Lithium](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=f7f5b69a-c2a1-4586-a189-1475d41387c0)** | Acute mania and maintenance; selected bipolar-depression plans. | Narrow therapeutic window. Check kidney/thyroid function, calcium, pregnancy considerations and timed levels. Dehydration, NSAIDs, ACE inhibitors/ARBs and thiazides can raise toxicity risk. |
| **[Valproate / divalproex](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=08a65cf4-7749-4ceb-6895-8f4805e2b01f)** | Acute mania and selected maintenance plans. | Review liver function, CBC/platelets, interactions and levels when indicated. New abdominal pain, vomiting or unexplained mental-status change needs assessment. Do not start valproate in someone who is pregnant or could become pregnant unless other options have failed or are unacceptable (boxed warning); this requires specialist reproductive counseling, and the label calls for effective contraception if it is used. |
| **Lamotrigine** | Maintenance, especially depressive recurrence; also a guideline-supported bipolar-depression option. **Not acute antimanic treatment.** | Slow titration and missed-dose restart rules reduce serious rash risk. Valproate and estrogen-containing products alter exposure. A new rash needs prompt assessment, particularly with fever or mucosal symptoms. |
| **Selected antipsychotics** | Some treat mania, some bipolar depression, and some maintenance; indications are not interchangeable. | Quetiapine, lurasidone and cariprazine are familiar bipolar-depression options. Aripiprazole's mania/maintenance role does not establish bipolar-depression monotherapy efficacy. Apply each agent's monitoring plan. |

**Label versus guideline:** the US lamotrigine label establishes bipolar I maintenance; acute mood-episode efficacy is not established in that label. The guideline's bipolar-depression recommendation is a separate evidence judgment. Check the [lamotrigine label](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=d7e3572d-56fe-4727-2bb4-013ccca22678) rather than translating a recommendation into an FDA indication.

**Resident nuance — lithium and suicide outcomes.** Lithium remains an important bipolar treatment. Meta-analysis of randomized trials supports an anti-suicidal effect: fewer suicides with lithium than placebo, based on few events[^cipriani-2013-lithium-suicide]. More recent randomized evidence is mixed. The VA trial adding lithium to usual care found no reduction in repeated suicide-related events[^katz-2022-lithium-va]. An updated randomized-trial meta-analysis found a nonsignificant reduction in suicide attempts[^wang-2025-lithium-suicidality]. Teach a meaningful but uncertain anti-suicidal signal, not certain suicide prevention. Medication does not replace assessment, safety planning and appropriate observation.

## Anxiety, sleep, and PRNs: name the target before the order

First check pain, withdrawal, delirium, akathisia, mania, environmental disruption and unmet needs. “Anxious” and “not sleeping” are observations that need an explanation.

| Option | Useful distinction | Avoid the common trap |
| --- | --- | --- |
| **Lorazepam and other benzodiazepines** | Rapid GABA-mediated effects; important in alcohol/sedative withdrawal and catatonia, and selected short-term indications. | Scheduled treatment can be appropriate. Specify indication, reassessment and continuation/taper plan; monitor sedation, breathing and falls, especially with opioids or other sedatives. |
| **[Hydroxyzine](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=58d99cf6-2319-410b-b8be-de9c304541b6)** | Sometimes used for short-term anxiety; a sedating antihistamine. | “Non-benzodiazepine” does not mean harmless: anticholinergic effects, sedation and QT cautions matter. |
| **[Buspirone](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=fa4d5cac-f687-4440-99d2-8bb27cf2f4ed)** | Scheduled treatment for selected anxiety presentations; benefit develops over time. | It is not a rapid rescue PRN. |
| **Sleep-focused measures / melatonin** | Protect sleep opportunity, reduce overnight disruption and address the cause of insomnia. | Avoid accumulating sedatives without reviewing overnight response and next-day function. |
| **Propranolol / benztropine** | May address particular medication-induced movement symptoms after assessment. | Akathisia, parkinsonism, dystonia and tardive dyskinesia are different. Benztropine is not universal “EPS” treatment and can worsen cognition/constipation. |

**Two rules can both be true:** reduce unnecessary benzodiazepine exposure. Do not abruptly stop treatment in someone likely to be physically dependent and at risk of withdrawal[^brunner-2025-benzodiazepine-taper]. Withdrawal can be severe; use an individualized supervised taper. Catatonia guidance includes benzodiazepines and ECT as central treatments; a blanket ban on scheduled benzodiazepines would misteach that care[^bap-catatonia-2023].

## Treat substance use disorders during the admission

Withdrawal treatment and longer-term addiction treatment are different jobs. Ask what the patient wants help with and arrange continuity before discharge.

| Treatment | What the learner should recognize |
| --- | --- |
| **Buprenorphine / methadone for opioid use disorder** | Evidence-based ongoing treatments. Verify current treatment, last opioid exposure and the induction/continuation plan; buprenorphine initiation can precipitate withdrawal. Sedation, interactions and methadone's QT risk need attention. Withdrawal management alone is not an adequate OUD plan. |
| **[Naltrexone](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=db911559-26f5-43a0-b61f-3425176c936f)** | An opioid antagonist used for alcohol or opioid use disorder. Confirm absence of current opioid use/dependence and the required opioid-free interval before initiation; discuss blocked opioid analgesia and hepatic precautions. |
| **[Acamprosate](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=1cfe4675-766f-4f1a-b1a8-96bbdacfcfa5)** | Supports alcohol abstinence after withdrawal; assess kidney function, renal restrictions and the practicality of its schedule. |
| **Nicotine replacement / varenicline** | Offer treatment for tobacco dependence and cravings. Separately review smoke-related drug interactions; nicotine replacement does not reproduce tobacco smoke's enzyme induction. |
| **Naloxone** | Overdose rescue education and access belong in an OUD discharge plan; naloxone does not replace maintenance treatment. |

Oral naltrexone and acamprosate have evidence for reducing return to any drinking[^mcpheeters-2023-aud]. Pair medication treatment with psychosocial care. Use [SAMHSA TIP 63](https://library.samhsa.gov/product/tip-63-medications-opioid-use-disorder/pep21-02-01-002) for OUD principles and the Library's [Substance Use & Withdrawal](?page=t_sud.md) and [withdrawal assessment tool](?tool=withdrawal.html) for further learning.

## ECT, TMS, and ketamine/esketamine

| Treatment | Where it fits | What to explain |
| --- | --- | --- |
| **ECT** | Consider early in severe depression with psychosis, catatonia, urgent medical compromise or need for rapid response, as well as selected treatment-resistant illness. | Requires anesthesia and individualized medical assessment. Discuss confusion and memory effects, including possible persistent autobiographical gaps, and plan continuation treatment. |
| **Repetitive TMS** | Noninvasive treatment for selected depressive illness, often after inadequate response or tolerability problems. | Requires a course and attendance; assess device-specific contraindications and seizure risk. It is not interchangeable with ECT when urgent stabilization is needed. |
| **IV ketamine / intranasal esketamine** | Specialist treatments with different formulations, evidence and regulatory status. IV ketamine for depression is off-label. | Discuss dissociation, sedation, respiratory depression, blood-pressure effects and misuse risk. Esketamine requires at least 2 hours of on-site monitoring, including pulse oximetry, in a REMS-certified setting. Rapid symptom change does not establish durable recovery or suicide prevention. |

For adults with major depression, CANMAT supports ECT as a first-line option in severe illness — psychotic or catatonic features, severe suicidal ideation, or a deteriorating physical condition — and otherwise generally recommends considering rTMS before ECT because it is less invasive[^lam-2024-canmat-mdd]. The current US **Spravato** label permits adult treatment-resistant depression as monotherapy or with an oral antidepressant. Its indication for depressive symptoms in MDD with acute suicidal ideation/behavior requires an oral antidepressant. The label does **not** establish suicide prevention or reduction of suicidal ideation/behavior. Administration requires the REMS setting and post-treatment monitoring. See the [Spravato label](https://dailymed.nlm.nih.gov/dailymed/drugInfo.cfm?setid=d81a6a79-a74a-44b7-822c-0dfa3036eaed) and [ECT & Neuromodulation](?page=ect_neuromodulation.md).

## Monitoring: know the purpose, result, and next owner

| Treatment | Baseline and follow-up priorities |
| --- | --- |
| **Antipsychotics** | Weight/BMI, blood pressure, glucose or A1c, lipids, movement symptoms and relevant sexual/prolactin symptoms. ECG/electrolytes according to agent and patient risk. A routine chemistry panel does not substitute for glucose/A1c and lipid assessment. |
| **Lithium** | Renal/thyroid function, calcium, hydration/interactions, pregnancy considerations and timed serum levels after relevant changes. Interpret levels with the examination and time since the last dose. |
| **Valproate** | Liver function, CBC/platelets, reproductive counseling and levels when indicated. Consider ammonia with unexplained encephalopathy; routine liver results do not exclude hyperammonemia. |
| **Clozapine** | ANC per label, bowel function, orthostasis, metabolic effects and surveillance for myocarditis/other toxicity under the local protocol. Reconcile smoking and interruptions. |
| **Antidepressants / sedatives** | Mood activation, suicidal thinking, adverse effects and interactions. Assess sodium, blood pressure, ECG, breathing or falls according to drug and patient risk. |

Check what is available, identify what is missing, and ask who will act on the result. Do not delay urgent treatment by mechanically demanding every test first; escalate to the supervising clinician. Use [Medication Monitoring & Labs](?page=med_monitoring.md) and the [Protocol Library](?page=protocol_library.md) for operational details.

## Medication emergencies: recognize and escalate

- *Serotonin syndrome:* clonus, hyperreflexia, and autonomic instability with rapid onset, usually after a serotonergic agent was started or increased[^boyer-shannon-2005-serotonin-syndrome].
- *Neuroleptic malignant syndrome:* "lead-pipe" rigidity, hyperthermia, and elevated CK in someone on a dopamine blocker — slower and stiffer than serotonin syndrome. These are typical patterns, not requirements; atypical or incomplete presentations occur.
- *Lithium toxicity:* tremor, ataxia, and confusion, often when something changed (dehydration, renal function, an interacting drug).
- *Clozapine red flags:* agranulocytosis / low ANC, myocarditis, ileus, and lowered seizure threshold — any of these is a "tell someone now" finding.
- **Also escalate:** syncope/palpitations with QT risk; excessive sedation or slowed breathing; severe rash or mucosal symptoms; airway dystonia; delirium with cumulative anticholinergic exposure.

Assess immediate safety and vital signs and contact the resident/attending or emergency response team as appropriate. Do not wait for a textbook pattern or confirmatory lab.

**Switching caution:** the familiar MAOI teaching rule is to allow ≥2 weeks after stopping most SSRIs (≥5 weeks after fluoxetine, due to its long half-life) before starting an MAOI, and ≥2 weeks after stopping an MAOI before starting a serotonergic agent[^fda-prozac-label-maoi-switching]. This is not a universal switching schedule: verify the exact pair, formulation, context and current labels with pharmacy.

## What changed overnight? Five short cases

1. **“More anxious” after an antipsychotic increase.** The patient cannot sit still and describes an internal urge to move. Ask about onset and examine for akathisia before assuming worsening psychosis or escalating the same drug. Discuss with the team; do not automatically give an anticholinergic.
2. **Lithium plus vomiting and new unsteadiness.** Check hydration, renal/interacting-drug changes and last-dose timing; escalate possible toxicity promptly. A previously reassuring level does not settle today's presentation.
3. **Clozapine and “just constipation.”** Abdominal pain, distension, vomiting or reduced bowel movements may signal dangerous hypomotility. Obtain urgent assessment rather than treating it as a minor comfort issue.
4. **Lamotrigine after an interruption.** The home list shows the old regimen, but treatment has been missed. Verify the interruption and product-specific restart plan; do not assume resuming the old regimen is safe.
5. **Scheduled lorazepam at discharge.** Is the indication catatonia, withdrawal, another condition, or an unreconciled PRN? Clarify benefit, dependence risk, follow-up and supervised continuation/taper. Neither automatic renewal nor abrupt cessation is a safe default.

**Practice the conversation:** “Which matters most right now: symptom relief, staying alert, sleep, weight, sexual effects, or how easy the plan is to follow?” Rehearse [medication ambivalence about weight gain](?tool=communication-practice.html&case=medication_ambivalence_001).

## High-yield pearls

- Match bipolar treatment to the illness phase; a maintenance role does not establish acute antimanic efficacy.
- Compare prior response, adverse effects, patient priorities and formulation when choosing an antipsychotic.
- Lithium needs renal/thyroid monitoring and timed levels; do not promise suicide prevention.
- Benzodiazepines require a specific indication and reassessment; avoid abrupt cessation when physical dependence is likely.
- Clozapine requires ongoing ANC monitoring and attention to bowel function, myocarditis, smoking changes and interrupted treatment.

## References

Read by clinical question rather than a universal ranking of “most important” papers. Research checked 2026-10-11; evidence verification is separate from faculty approval. PubMed-indexed studies and full guidelines support the teaching; official labels govern the regulatory statements above.

1. Lam RW, et al. Canadian Network for Mood and Anxiety Treatments (CANMAT) 2023 Update on Clinical Guidelines for Management of Major Depressive Disorder in Adults. *Can J Psychiatry*. 2024;69:641–687. [PMID: 38711351](https://pubmed.ncbi.nlm.nih.gov/38711351/). DOI: 10.1177/07067437241245384. **Question:** how should depression treatment be selected and reassessed? The 2025 correction concerns an author's name, not recommendations.
2. Keramatian K, Chithra NK, Yatham LN. The CANMAT and ISBD Guidelines for the Treatment of Bipolar Disorder: Summary and a 2023 Update of Evidence. *Focus*. 2023;21:344–353. [PMID: 38695002](https://pubmed.ncbi.nlm.nih.gov/38695002/). DOI: 10.1176/appi.focus.20230009. **Question:** which phase are we treating?
3. Keepers GA, et al. The American Psychiatric Association Practice Guideline for the Treatment of Patients With Schizophrenia. *Am J Psychiatry*. 2020;177:868–872. [PMID: 32867516](https://pubmed.ncbi.nlm.nih.gov/32867516/). DOI: 10.1176/appi.ajp.2020.177901. **Question:** when should clozapine or an LAI enter the discussion?
4. Lieberman JA, et al. Effectiveness of antipsychotic drugs in patients with chronic schizophrenia. *N Engl J Med*. 2005;353:1209–1223. [PMID: 16172203](https://pubmed.ncbi.nlm.nih.gov/16172203/). DOI: 10.1056/NEJMoa051688. **Question:** what does discontinuation measure? The recorded 2010 correction does not change the discontinuation/metabolic findings used here.
5. Huhn M, et al. Comparative efficacy and tolerability of 32 oral antipsychotics for the acute treatment of adults with multi-episode schizophrenia: a systematic review and network meta-analysis. *Lancet*. 2019;394:939–951. [PMID: 31303314](https://pubmed.ncbi.nlm.nih.gov/31303314/). DOI: 10.1016/S0140-6736(19)31135-3. **Question:** which differences matter, and to whom do these trials apply?
6. Katz IR, et al. Lithium Treatment in the Prevention of Repeat Suicide-Related Outcomes in Veterans With Major Depression or Bipolar Disorder: A Randomized Clinical Trial. *JAMA Psychiatry*. 2022;79:24–32. [PMID: 34787653](https://pubmed.ncbi.nlm.nih.gov/34787653/). DOI: 10.1001/jamapsychiatry.2021.3170. **Question:** what did this specific augmentation trial fail to demonstrate?
7. Wang JX, et al. The efficacy of lithium in the treatment of suicidal ideation, behavior and suicide: An updated systematic review and meta-analysis of randomized controlled trials. *J Affect Disord*. 2025;387:119487. [PMID: 40441661](https://pubmed.ncbi.nlm.nih.gov/40441661/). DOI: 10.1016/j.jad.2025.119487. **Question:** how should uncertainty alter our teaching?
8. Brunner E, et al. Joint Clinical Practice Guideline on Benzodiazepine Tapering: Considerations When Risks Outweigh Benefits. *J Gen Intern Med*. 2025;40:2814–2859. [PMID: 40526204](https://pubmed.ncbi.nlm.nih.gov/40526204/). DOI: 10.1007/s11606-025-09499-2. **Question:** when should risks prompt a supervised taper?
9. Rogers JP, et al. Evidence-based consensus guidelines for the management of catatonia: Recommendations from the British Association for Psychopharmacology. *J Psychopharmacol*. 2023;37:327–369. [PMID: 37039129](https://pubmed.ncbi.nlm.nih.gov/37039129/). DOI: 10.1177/02698811231158232. **Question:** why can targeted scheduled benzodiazepines be appropriate?
10. McPheeters M, et al. Pharmacotherapy for Alcohol Use Disorder: A Systematic Review and Meta-Analysis. *JAMA*. 2023;330:1653–1665. [PMID: 37934220](https://pubmed.ncbi.nlm.nih.gov/37934220/). DOI: 10.1001/jama.2023.19761. **Question:** what should follow alcohol-withdrawal treatment?
11. Cipriani A, et al. Lithium in the prevention of suicide in mood disorders: updated systematic review and meta-analysis. *BMJ*. 2013;346:f3646. [PMID: 23814104](https://pubmed.ncbi.nlm.nih.gov/23814104/). DOI: 10.1136/bmj.f3646. **Question:** how large, and how certain, is the reduction in suicides compared with placebo?

Continue to [Landmark Trials — Listen & Test](?page=landmark_trials.md) for appraisal practice and the [Resident Library](https://mmc-psychiatry-residents-sanford.netlify.app/) for advanced psychopharmacology and deeper sequencing discussions.
