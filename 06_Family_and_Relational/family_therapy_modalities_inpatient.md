# Family Therapy Modalities Commonly Used Inpatient

> **Source:** adapted from Dr. Moss's Family Therapy Inpatient Didactic ("The Toolbox" slide). Educational; fictional composites only, no PHI.

**The frame:** most inpatient family work is **brief, psychoeducational, and systemic** — you rarely complete therapy on the unit. The goal is to *start the work and secure the handoff.* Knowing the toolbox lets you **match the modality to the family** in front of you.

## The toolbox — match the tool to the family

| Modality | Core moves | Best inpatient use |
|---|---|---|
| **Family psychoeducation / multifamily groups** *(McFarlane)* | Structured illness education + coping & communication skills | The default, highest-evidence approach — start illness education and a shared warning-signs plan |
| **Behavioral family therapy** *(Falloon)* | Communication + problem-solving skills training; lowers expressed emotion | Coach one concrete communication or problem-solving skill before discharge |
| **Structural** *(Minuchin)* | Realign roles, subsystems, and boundaries; use enactment | Re-clarify roles when a parent/partner is over- or under-functioning |
| **Bowenian / intergenerational** | Differentiation, triangles, over-/under-functioning; genogram-driven | A quick genogram to see the pattern across generations and triangles |
| **Emotionally Focused Therapy (EFT)** *(Johnson)* | Attachment-based; de-escalate the negative cycle, rebuild the bond (couples) | Name and soften the pursue–withdraw cycle in a distressed couple |
| **CRAFT** (Community Reinforcement & Family Training) | The family changes its **own** behavior to invite treatment — no blame | Substance use: give the family concrete, blame-free moves that pull toward care |
| **CBT-informed / reduce accommodation** *(SPACE; ERP)* | Coach the family to stop accommodating anxiety/OCD; support graded exposure | Anxiety/OCD: identify and dial back family accommodation |
| **DBT-informed family skills** | Validation + limits; reduce invalidation; manage high-intensity dyads | Borderline-pattern crises: pair validation with consistent limits |
| **Solution-focused / single-session** | Amplify existing strengths in one high-yield consultation | When you get only one meeting — make it count on strengths and next steps |
| **Open Dialogue / network meetings** | Rapid, transparent network meetings during acute crisis | First-episode/crisis: convene the network early and transparently. *Evidence: its first randomized trial (ODDESSI, adults in crisis in English community services) found no statistically significant difference in time to relapse (HR 0.95, 95% CI 0.67–1.32); inpatient admission and self-rated recovery favored Open Dialogue as secondary outcomes (Pilling 2026).* |

*Only the family-psychoeducation and Open Dialogue rows carry outcome evidence checked for this page, and none of those trials tested a single inpatient meeting.*

*Also commonly cited for bipolar maintenance: **Family-Focused Therapy (Miklowitz)** — psychoeducation + communication + problem-solving alongside medication; family or conjoint therapy was associated with fewer recurrences than treatment as usual (Miklowitz 2021).*

<section id="leah-family" class="bedside-case" aria-labelledby="lf-title">
<h3 id="lf-title">Who gets put in the middle?</h3>
    <p class="intro">At a discharge planning meeting, the resident asks where Leah might spend her first night out of the hospital. Last week, when Leah stopped answering her phone, Mom let herself into Leah’s apartment with her spare key.</p>
    <div class="version-bar"><span>Same meeting, two ways it can go</span><div class="switch" role="group" aria-label="Conversation"><button type="button" data-version="a" aria-label="Conversation A" aria-pressed="true">A</button><button type="button" data-version="b" aria-label="Conversation B" aria-pressed="false">B</button></div></div>
    <section class="map-card" aria-label="Family conversation map">
      <div class="map-guide"><strong>Tap to replay each person’s words</strong><span id="lf-heard-count" aria-live="polite">0 of 3 heard</span></div>
      <div id="lf-family-map">
        <img width="1080" height="720" src="illustrations/leah-family-meeting.webp" loading="lazy" alt="Mom leans toward Dan. His sister Leah looks down at a folded napkin while he glances over at her.">
        <div class="seats" role="group" aria-label="Replay the opening exchange">
          <button data-person="mother" type="button" aria-pressed="false" aria-controls="lf-voice"><span class="tag"><i aria-hidden="true"></i>Mom</span></button>
          <button data-person="patient" type="button" aria-pressed="false" aria-controls="lf-voice"><span class="tag"><i aria-hidden="true"></i>Leah</span></button>
          <button data-person="brother" type="button" aria-pressed="false" aria-controls="lf-voice"><span class="tag"><i aria-hidden="true"></i>Dan</span></button>
        </div>
      </div>
      <div id="lf-voice" aria-live="polite" aria-atomic="true"><p id="lf-speaker-name">At the table</p><p id="lf-speaker-quote">Mom turns to Dan, Leah’s brother. “Should I put sheets on the pullout?”</p></div>
      <div class="route" role="group" aria-labelledby="lf-route-label">
        <h4 id="lf-route-label">Who’s answering whom?</h4>
        <div class="route-row"><span class="row-title">Question</span><span id="lf-question-route"><span class="node">Mom</span><span class="arrow" aria-hidden="true">→</span><span class="fd-visually-hidden"> then </span><span class="node">Dan</span></span></div>
        <div class="route-row"><span class="row-title">Response</span><span id="lf-answer-route">Listen around the table</span></div>
      </div>
    </section>
    <section class="invitation" aria-labelledby="lf-invite-title">
      <h4 id="lf-invite-title">What would you say next?</h4>
      <p id="lf-invite-help">Replay the three voices to join the conversation.</p>
      <button type="button" id="lf-ask-brother" aria-controls="lf-brother-clarification" aria-expanded="false" disabled>“Dan, what did you two talk about last night?”</button>
      <blockquote id="lf-brother-clarification" class="clarification" tabindex="-1" hidden><span class="speaker">Dan</span><p>“She said, ‘I don’t want to walk into an empty apartment.’ The pullout was my idea. I never asked if she wanted it.”</p></blockquote>
      <button type="button" id="lf-invite" aria-controls="lf-preference" aria-expanded="false" disabled>“Leah, what do you think? Want to tell your mom, or would it help if Dan started?”</button>
      <div id="lf-preference" tabindex="-1" aria-label="How the family responds" hidden></div>
    </section>
    <section id="lf-handoffs" aria-labelledby="lf-handoff-title" hidden>
      <h4 id="lf-handoff-title">The nurse asks, “What did you work out?”</h4>
      <div class="choices" role="group" aria-label="Choose a handoff">
        <button type="button" data-handoff="assumed"></button>
        <button type="button" data-handoff="direct"></button>
        <button type="button" data-handoff="supported"></button>
      </div>
      <p id="lf-feedback" role="status" hidden></p>
      <div id="lf-team-update" hidden>
        <h4>Handoff for rounds</h4><p></p>
        <details id="lf-debrief"><summary>Where’s the triangle?</summary><p id="lf-teaching"></p></details>
      </div>
    </section>
    <footer><span>Fictional teaching case</span><button type="button" id="lf-reset">Start again</button></footer>
<template data-family-accounts>
<span data-text="name-mother">Mom</span>
<span data-text="words-mother">“Should I put sheets on the pullout? Dan, you talked to her last night. Is she coming to mine?”</span>
<span data-text="name-brother">Dan · brother</span>
<span data-text="words-brother">“I told Mom you probably would. You called me at eleven and said you didn’t want to go back to an empty apartment.”</span>
<span data-text="name-patient">Leah · patient</span>
<span data-text="words-patient">“Dan, I called because I couldn’t sleep. Now Mom’s making up the couch.”</span>
<span data-text="ready">There’s a pause. You have time for a question.</span>
<span data-text="after-brother">Dan has told you what he remembers. Leah is still sitting across from you.</span>
<span data-text="turn-back">You turn back to Leah.</span>
<span data-text="clarified-route">Dan says the pullout was his idea</span>
<span data-text="brother-route">Dan thinks she’ll stay with Mom</span>
</template>
<template data-family-version="a" data-match="direct">
<div data-dialogue>
<blockquote><span class="speaker">Leah</span><p>“I’ve got it, Dan. Mom, could I stay with you the first night? Just the one. I want to go back to my place the next day.”</p></blockquote>
<blockquote><span class="speaker">Mom</span><p>“Yeah, honey. One night’s fine. Just let me know when they say you can leave.”</p></blockquote>
</div>
<div data-route><span class="node">Leah</span><span class="arrow" aria-hidden="true">→</span><span class="fd-visually-hidden"> then </span><span class="node">Mom</span><span class="arrow" aria-hidden="true">→</span><span class="fd-visually-hidden"> then </span><span class="node">Leah</span></div>
<span data-text="option-assumed">Leah will stay with Mom the first night. Mom will pick her up when the unit calls.</span>
<span data-text="option-direct">Leah asked to stay one night and Mom said yes. We still need to sort out how she’ll get there.</span>
<span data-text="option-supported">Mom offered the pullout. Dan is going to check whether Leah wants to take her up on it.</span>
<span data-text="feedback-direct">“One night’s fine” answers Leah’s request. Nobody offered a ride or named a discharge date.</span>
<span data-text="feedback-assumed">Mom said to let her know when Leah can leave. Did she say she could come get her?</span>
<span data-text="feedback-supported">Listen to the last two turns. Leah asked Mom herself, and Mom answered her.</span>
<span data-text="update">Leah asked Mom if she could stay the first night after discharge. Mom said yes to one night. We still need to confirm the ride and discharge date.</span>
<span data-text="teaching">Mom went to Dan because he had talked to Leah the night before. His account helped explain the offer. Leah’s own request and Mom’s answer are what let you put one night at Mom’s in the handoff.</span>
</template>
<template data-family-version="b" data-match="supported">
<div data-dialogue>
<blockquote><span class="speaker">Leah</span><p>“Dan, can you start? The thing with the key. I keep trying to say it and we end up fighting.”</p></blockquote>
<blockquote><span class="speaker">Dan</span><p>“Mom, when you used the spare key last week, it freaked her out.”</p></blockquote>
<blockquote><span class="speaker">Leah</span><p>“Yeah. Mom, call me first, okay? Give me a chance to get the door. I don’t know yet where I want to sleep.”</p></blockquote>
<blockquote><span class="speaker">Mom</span><p>“I was scared, honey. You hadn’t picked up in two days.”</p></blockquote>
</div>
<div data-route><span class="node">Dan starts</span><span class="arrow" aria-hidden="true">→</span><span class="fd-visually-hidden"> then </span><span class="node">Leah addresses Mom</span></div>
<span data-text="option-assumed">Leah and Mom agreed that Mom will call before using the key. The first night is still up in the air.</span>
<span data-text="option-direct">Leah wants to go back to her apartment. She asked Mom to call first and give her time to get the door.</span>
<span data-text="option-supported">Leah asked Dan to bring up the key, then told Mom what she wanted. She hasn’t picked where she’ll stay.</span>
<span data-text="feedback-direct">Leah did ask Mom to call. Her next sentence was “I don’t know yet where I want to sleep.”</span>
<span data-text="feedback-assumed">Leah made that request. Mom explained why she used the key. You haven’t heard her agree to a plan yet.</span>
<span data-text="feedback-supported">Dan helped with the part Leah asked him to start. Leah made the request herself and left the first night open.</span>
<span data-text="update">Leah asked Dan to start the conversation about the spare key. She then asked Mom to call first and give her time to answer the door. We haven’t heard Mom agree to that yet. Where Leah will stay the first night is still open.</span>
<span data-text="teaching">Dan spoke twice for different reasons. Early on he guessed what Leah wanted. Later she asked him to help start a hard conversation and then spoke for herself. That distinction matters when the team decides whom to ask next.</span>
</template>
</section>

## Why it's worth the friction — what the evidence does and does not show
- **OR 0.18 (95% CI 0.12–0.27)** — versus treatment as usual at 12 months, every one of 11 family-intervention models except crisis-oriented interventions and family psychoeducation of two sessions or fewer significantly reduced relapse, with odds ratios from 0.18 for family psychoeducation alone to 0.63 for community-based interventions involving family members; the review's confidence in its estimates ranged from moderate to very low across comparisons, and trials in which all patients were acutely ill were excluded (Rodolico et al., *Lancet Psychiatry* 2022; 90 RCTs). NICE advises family intervention of at least 10 planned sessions over 3 months to 1 year.
- **About 10% vs 37%** — in these trials 37% of patients on usual care relapsed within 12 months; applying the odds ratio to that rate, the authors estimate about 10% (7–14%) with family psychoeducation alone. That is a model estimate, not a rate seen in one trial, and none of the included trials was at low risk of bias (Rodolico 2022).
- **NNT 7** — the 2010 Cochrane review estimated an NNT of about 7 for relapse, worded as family intervention "may decrease" relapse (Pharoah, *Cochrane* 2010; 32 of its 53 RCTs). The 2024 Cochrane update rates the evidence low-certainty (relapse up to one month after the intervention RR 0.66, 95% CI 0.49–0.89; 4 RCTs, 229 participants) and finds that it may make little to no difference to hospital admission up to one month after the intervention (RR 0.81, 95% CI 0.51–1.29; 2 RCTs, 153 participants; low-certainty evidence) (Chien et al., *Cochrane* 2024).
- **OR 0.56 (95% CI 0.43–0.74)** — in bipolar disorder (39 RCTs, 3,863 participants; conclusions drawn for outpatients), manualized psychotherapies added to medication were associated with lower recurrence than control treatments; family or conjoint therapy (Family-Focused Therapy, multifamily and caregiver groups) had the lowest recurrence odds versus treatment as usual (OR 0.30, 0.17–0.53). A component model estimated that psychoeducation with guided skill practice lowered recurrence more in a family or group format than individually (OR 0.12, 95% credible interval 0.02–0.94). Family or conjoint therapy and brief psychoeducation were each associated with higher study retention than standard-length psychoeducation (OR 0.46 and 0.44); family or conjoint therapy's effect on depressive symptoms was less certain (SMD −0.46, −1.01 to 0.08) (Miklowitz et al., *JAMA Psychiatry* 2021).
- **OR 2.79** — in 179 New York Medicaid inpatients with severe mental illness, any involvement between family members and inpatient staff was associated with higher odds of attending an outpatient visit within 7 days (adjusted OR 2.79, 95% CI 1.28–6.08). This is an association from chart review, not proof of cause (Haselden 2019).
- **Started on the unit** — in a German trial of 236 inpatients with schizophrenia or schizoaffective disorder, eight patient sessions and eight separate relatives' sessions, beginning during the admission, were followed by fewer readmissions at 2 years among patients who completed follow-up (41% vs 58%); in an analysis that counted dropouts as readmitted (194 patients), the difference was not significant (54% vs 66%) (Pitschel-Walz 2006).
- **Reaches a minority of families** — UK studies report implementation rates for family intervention from 0% to 53% (Ince 2016). In a US sample, 30% of patients in contact with their families said the family had received information, advice or support about the illness, and 8% that the family had attended an educational or support program (Dixon 1999). Organizational barriers are reported most often, followed by staff and service-user barriers (Ince 2016); reviews also describe uncertainty about confidentiality policies and some patients declining family involvement for privacy reasons (Tham & Solomon 2024). A cluster-randomized implementation trial (231 patients) found no significant change in patients' interpersonal difficulties, though patients in the intervention units perceived less criticism from relatives (Norheim 2025).
- **Expressed emotion:** high-EE roughly **quintuples the odds of relapse within 12 months (OR ~4.87; ~2-fold for later relapse, OR 2.13)**, while family *warmth* is protective (OR ~0.35) (Ma et al. 2021, 33 cohorts). These are odds from cohort studies, not risks: relapse is common, so the absolute difference is smaller than "five-fold" suggests. An earlier meta-analysis of 27 studies found expressed emotion a significant and robust predictor of relapse in schizophrenia (Butzlaff & Hooley, *Arch Gen Psychiatry* 1998). Family-based interventions, mostly weekly or biweekly over five weeks to two years, may shift more family members from high to low expressed emotion (RR 3.90, 95% CI 1.11–13.71; 2 RCTs, 72 participants; low-certainty evidence; Chien et al., *Cochrane* 2024).

**What the evidence does and does not show.** Multi-session family psychoeducation lowers 12-month relapse odds in schizophrenia (Rodolico 2022), but those trials excluded samples in which every patient was acutely ill, and programs of two sessions or fewer did not significantly reduce relapse. Brief family intervention has little trial evidence: four studies with 163 people, results equivocal for relapse and admission, all rated low or very low quality (Okpokoro 2014). A randomized trial of family intervention given only during the admission (a mean of 8.6 sessions; 92 patients with schizophrenia) found little effect at discharge; by 18 months women, most clearly those with poor prehospital functioning, did better, while men were unaffected or did slightly worse. It did not report relapse (Glick 1990). Involving family during the admission is associated with prompt follow-up (Haselden 2019), a good reason to do it, but not proof that one meeting prevents relapse.

## The stance that makes any modality work
Multipartiality over neutrality ("not a courtroom; multiple truths") · the **translator** role (structure ↔ control; anger ↔ fear) · a **de-shaming** lens (behavior as regulation, not character) · coach **influence, not control**. With an acutely psychotic patient, keep it brief, concrete, low-stimulation — interpretation waits.

<section id="family-pause" class="bedside-case visual-practice" aria-labelledby="fp-title">
<header><h3 id="fp-title">What happened in the pause?</h3>
<p>At a family meeting on the unit, Kiran agrees to practice one check-in with their partner, Devon. “Just this bit,” Kiran says. “I don’t want to get into what happened at home.”</p></header>
<figure class="fp-sheet" aria-labelledby="fp-caption">
<figcaption id="fp-caption"><strong class="case-kicker">The check-in</strong><small>Tap a name to ask about the pause.</small></figcaption>
<div class="fp-stage" data-frame="first">
<img src="illustrations/family-meeting-pause.webp" width="800" height="1200" alt="Devon turns toward Kiran with an open hand. Kiran looks back." class="fp-art">
<button type="button" class="fp-pin fp-devon" data-fp-ask aria-label="Ask what Devon noticed" aria-controls="fp-devon" aria-expanded="false">Devon</button>
<button type="button" class="fp-pin fp-lee" data-fp-ask aria-label="Ask what Kiran needed" aria-controls="fp-lee" aria-expanded="false">Kiran</button>
</div>
<div class="fp-strip" role="group" aria-label="Replay the conversation">
<button type="button" data-fp-frame="first" aria-pressed="true" aria-controls="fp-transcript">First question</button>
<button type="button" data-fp-frame="pause" aria-pressed="false" aria-controls="fp-transcript">The pause</button>
<button type="button" data-fp-frame="second" aria-pressed="false" aria-controls="fp-transcript">Second question</button>
</div>
<div id="fp-transcript" aria-live="polite">
<div data-fp-caption="first" data-alt="Devon turns toward Kiran with an open hand. Kiran looks back."><p class="case-kicker">Devon</p><blockquote>“You doing okay?”</blockquote></div>
<div data-fp-caption="pause" data-alt="Kiran looks down at their hands while Devon sits beside them." hidden><p class="case-kicker">In the room</p><p class="fp-observation">Kiran looks down. A few seconds pass.</p></div>
<div data-fp-caption="second" data-alt="Devon opens a hand again. Kiran lifts their gaze and starts to answer." hidden><p><strong>Devon</strong> “You sure?”</p><p><strong>Kiran</strong> “I heard you.”</p></div>
</div>
<div class="fp-accounts" aria-live="polite">
<div class="fp-account fp-from-devon" id="fp-devon" hidden><p class="case-kicker">Devon · partner</p><p>“I thought Kiran hadn’t heard me. That’s why I asked again.”</p></div>
<div class="fp-account" id="fp-lee" hidden><p class="case-kicker">Kiran · patient</p><p>“I was trying to find the words. Then I heard ‘You sure?’ and I lost my place.”</p></div>
</div></figure>
<section class="step" aria-labelledby="fp-coach"><p class="case-kicker">MS3 · In the meeting</p><h4 id="fp-coach">What would you say next?</h4>
<p id="fp-hint" class="fp-hint" role="status" data-ready-text="Choose a line to hear how Kiran and Devon respond.">Ask both people about the pause to open the three responses.</p>
<div class="fp-options" id="fp-lines" hidden>
<button type="button" data-fp-line="order" aria-pressed="false">“Devon asked again, and Kiran went quiet. Have I got the order right?”</button>
<button type="button" data-fp-line="rehearse" aria-pressed="false">“Kiran, want to try asking for a moment? Devon, you can answer the way you would here.”</button>
<button type="button" data-fp-line="break" aria-pressed="false">“Could we settle on a ten-minute break whenever this happens?”</button>
</div>
<div class="fp-reply" id="fp-response" hidden tabindex="-1" role="region" aria-labelledby="fp-reply-title"><p class="case-kicker" id="fp-reply-title">Back in the room</p><div id="fp-dialogue"></div></div></section>
<section class="step" id="fp-resident" hidden aria-labelledby="fp-note-title"><p class="case-kicker">Resident · After the meeting</p><h4 id="fp-note-title">Which note could you stand behind?</h4>
<p class="fp-hint">Choose the line you could support from this conversation.</p>
<div id="fp-notes" class="fp-options"></div><p class="fp-feedback" id="fp-feedback" role="status" hidden></p></section>
<footer><span>Fictional teaching case</span><button type="button" class="case-link" data-fp-reset>Start over</button></footer>
<template data-fp-branch="order">
<div data-fp-reply>
<p><strong>Kiran</strong> “Other way around. I was quiet first. That was me thinking.”</p>
<p><strong>Devon</strong> “Oh. I took the quiet to mean you hadn’t heard me.”</p>
</div>
<div data-fp-choices>
<div><button type="button" aria-pressed="false">Kiran described going quiet after the second question. Devon agreed to wait longer at the next visit.</button><span hidden>Listen again to Kiran’s correction. The pause came first, and neither person made a plan for the next visit.</span></div>
<div><button type="button" aria-pressed="false">Kiran said the pause came before the second question. Devon said they read the pause as a missed question.</button><span hidden>Yes. The note keeps Kiran’s correction and attributes Devon’s interpretation to Devon.</span></div>
<div><button type="button" aria-pressed="false">The couple identified a recurring pattern at home and agreed to work on it together.</button><span hidden>Kiran agreed to discuss this exchange. The conversation gives us no account of what usually happens at home.</span></div>
</div>
</template>
<template data-fp-branch="rehearse">
<div data-fp-reply>
<p><strong>Kiran</strong> “Okay. Give me a second. I do want to tell you.”</p>
<p><strong>Devon</strong> “Take your time. I can sit here.”</p>
<p><strong>Kiran</strong> “Yeah. That helps right now.”</p>
</div>
<div data-fp-choices>
<div><button type="button" aria-pressed="false">In one rehearsal Kiran asked for a moment. Devon offered to wait, and Kiran said that helped here.</button><span hidden>Yes. Both people spoke for themselves. “In one rehearsal” keeps the claim within what happened on the unit.</span></div>
<div><button type="button" aria-pressed="false">Kiran and Devon agreed to use a timed pause after discharge.</button><span hidden>They tried an exchange in the room. Neither person agreed to a timer or a plan for home.</span></div>
<div><button type="button" aria-pressed="false">Devon’s repeated questions caused Kiran to withdraw during visits.</button><span hidden>That gives one person’s behavior a causal role across visits. This rehearsal only shows what happened here.</span></div>
</div>
</template>
<template data-fp-branch="break">
<div data-fp-reply>
<p><strong>Kiran</strong> “Ten minutes? I don’t want Devon to leave. I just need a second to answer.”</p>
<p><strong>Devon</strong> “I can stay. Kiran, do you want me to wait here with you?”</p>
<p><strong>Kiran</strong> “Here, yeah. Let’s leave home for another day.”</p>
</div>
<div data-fp-choices>
<div><button type="button" aria-pressed="false">The partners agreed to take ten-minute breaks at home when a check-in stalls.</button><span hidden>Kiran declined that plan and kept the discussion in the room.</span></div>
<div><button type="button" aria-pressed="false">Kiran declined further help from Devon during the admission.</button><span hidden>Kiran asked Devon to stay. Declining the timer was a preference about this check-in.</span></div>
<div><button type="button" aria-pressed="false">Kiran declined a timed break and asked for a moment with Devon present. They left plans for home open.</button><span hidden>Yes. This records Kiran’s preference, Devon’s offer and the boundary Kiran set for this meeting.</span></div>
</div>
</template>
</section>

**Pair with** the **[Family Meeting Playbook (90-min)](?page=family_playbook.md)** and the expressed-emotion teaching in the Family & Relational material, and Week 4 of the curriculum.

*Joshua Moss, MD | Psychiatrist · Adapted from the Family Therapy Inpatient Didactic. Educational; fictional composites only, no PHI.*
