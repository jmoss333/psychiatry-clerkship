# Family Meeting Playbook (90-min)

> **Review status:** Reviewed and attested by Joshua Moss, MD (2026-07-03). Educational; fictional composites only, no PHI.

**In one line** — A structured 90-minute inpatient family meeting: prepare deliberately, join the family, share the picture in plain language, surface and de-shame expressed emotion, then build a concrete plan together. Use it as a scaffold, not a script — the family's needs set the pace.

## When to use it

Convene a family meeting for a first episode, a relapse, a high-expressed-emotion home, a complex disposition, a safety plan that depends on the family, or any time the people who will support the patient after discharge need a shared understanding. Earlier is better — don't save the meeting for the day of discharge. You are **planting a seed, not harvesting one**: the relapse-prevention benefit of family work accrues over the following ~12 months, and a single meeting rarely shows its payoff on the unit — which is exactly why starting it inpatient and securing the outpatient handoff matters (NICE advises at least 10 planned sessions; in trials, family psychoeducation of two sessions or fewer did not significantly reduce relapse).

## Before the meeting (≈15 min prep)

- **Confirm consent and scope.** The patient agrees to the meeting and to what may be shared; document it. Respect the patient's limits on disclosure (PHI is the patient's to share). Some patients decline family involvement for privacy reasons or because they expect a different kind of involvement (Tham & Solomon 2024). Ask what they would be comfortable with, and offer to revisit it before discharge.
- **Set the goal in one sentence.** "Align on the diagnosis and the discharge plan," or "Lower the temperature at home and agree on warning signs." A meeting with one clear goal beats a meeting that tries to do everything.
- **Know your audience.** Who is coming, who is missing, who holds influence, what each person is most worried about.
- **Brief the team.** Agree on who leads, who takes notes, who watches the patient's distress, and the two or three messages everyone will keep consistent.
- **Logistics.** A private room, enough chairs, phones silenced, a qualified professional interpreter if anyone needs one (not a family member), ~90 minutes protected, and a plan for breaks.

<section class="bedside-case" id="nell-family-meeting" aria-labelledby="nell-title">
<header><p class="case-kicker">Family meeting · Fictional case</p>
<h3 id="nell-title">What can we talk about together?</h3>
<p>You’re the resident. Check in with Nell before their sister Joni joins you, then practice what to say with both of them in the room.</p></header>
<div class="nell-spread">
<figure id="nell-scene" tabindex="-1" aria-labelledby="nell-scene-label"><img id="nell-scene-art" width="640" height="480" src="illustrations/nell-private.avif" alt="Nell and the resident sit together in the meeting room before Joni arrives."><figcaption><strong id="nell-scene-label"></strong><span id="nell-scene-people"></span></figcaption></figure>
<div class="nell-dialogue">
<p class="case-kicker" id="nell-speaker"></p><blockquote id="nell-scene-quote"></blockquote>
<div id="nell-choice-panel"><h4 id="nell-question" tabindex="-1"></h4><div id="nell-options" role="group" aria-labelledby="nell-question"></div></div>
<div id="nell-feedback" tabindex="-1" role="group" aria-label="Response to your words" hidden>
<p><strong>You said</strong> <span id="nell-said-line"></span></p>
<div class="case-reply"><p class="case-kicker" id="nell-reply-speaker"></p><blockquote id="nell-reply-line"></blockquote></div>
<p id="nell-coach"></p><button type="button" id="nell-feedback-action"></button></div>
<div id="nell-handoff" aria-labelledby="nell-handoff-title" hidden><h4 id="nell-handoff-title" tabindex="-1">Your update to the team</h4><blockquote></blockquote><button type="button" class="case-link" id="nell-replay">Rehearse again</button></div>
</div></div>
<template data-nell-stage="private">
<img src="illustrations/nell-private.avif" alt="Nell and the resident sit together in the meeting room before Joni arrives."><strong data-label>1 of 2 · Private check-in</strong><span data-people>Nell and you</span>
<p data-speaker>Nell · in private</p><blockquote data-quote>“I’d like Joni to drive me to my follow-up on Thursday at ten. You can talk with her about the time and the ride. I want to tell her myself what brought me here.”</blockquote><p data-question>How will you check what Nell wants?</p>
<div data-choice><button id="nell-private-broad" type="button">“I’ll fill Joni in and then we can figure out Thursday. Does that work?”</button>
<span data-speaker>Nell replies</span><blockquote data-reply>“Wait. Fill her in on what? I want to be the one to tell her why I’m here.”</blockquote><p data-coach>“Fill Joni in” leaves Nell guessing about what you will share. Try naming the part Nell asked you to handle.</p></div>
<div data-choice data-confirm><button id="nell-private-scope" type="button">“I can ask Joni about the time and the ride. You want to tell her yourself what brought you here. Did I get that right?”</button>
<span data-speaker>Nell replies</span><blockquote data-reply>“Yes. Please ask her about Thursday. I’ll decide when to tell her the rest.”</blockquote><p data-coach>Nell has confirmed what you can discuss with Joni and what they want to say themselves.</p></div>
<div data-choice><button id="nell-private-narrow" type="button">“I’ll just listen today and let you handle the conversation with Joni.”</button>
<span data-speaker>Nell replies</span><blockquote data-reply>“Could you ask her about the ride, though? That’s the part I want help with.”</blockquote><p data-coach>Nell asked for your help with one practical task. Try saying exactly what you can take on.</p></div>
</template>
<template data-nell-stage="meeting">
<img src="illustrations/nell-meeting.avif" alt="Joni joins Nell and the resident for the family meeting."><strong data-label>2 of 2 · In the meeting</strong><span data-people>Nell, Joni and you</span>
<p data-speaker>Joni · with Nell present</p><blockquote data-quote>“I can help with rides. But can someone tell me what happened? I didn’t even know Nell was here until yesterday.”</blockquote><p data-question>What will you say to Joni?</p>
<div data-choice><button id="nell-meeting-signal" type="button">“Nell told me there’s more they want to explain to you later. For now, could we talk about Thursday?”</button>
<span data-speaker>Nell replies</span><blockquote data-reply>“I didn’t say I’d explain it later. I wanted to decide that part myself.”</blockquote><p data-coach>Try a repair with Nell first. “I spoke for you. I’m sorry. You get to decide whether to have that conversation.” Then come back to Joni’s concern and the ride.</p></div>
<div data-choice><button id="nell-meeting-pressure" type="button">“It sounds like you’ve been worried. Nell, would you tell Joni what brought you in?”</button>
<span data-speaker>Nell replies</span><blockquote data-reply>“I wasn’t ready to do that right now.”</blockquote><p data-coach>Try a repair. “Nell, I put you on the spot. I’m sorry. You get to decide when you want to talk.” Then return to the part Nell asked you to handle.</p></div>
<div data-choice data-confirm><button id="nell-meeting-scope" type="button">“That sounds like a shock, Joni. I’m here to listen if there’s something you’d like us to know. Nell asked me to help with a ride for Thursday at ten. Would that time work for you?”</button>
<span data-speaker>Joni replies</span><blockquote data-reply>“Ten? Yes, I’m off that morning. I can drive you, Nell. We can figure out when to leave.”</blockquote><p data-coach>Joni confirmed she can drive on Thursday. You can now report what Nell requested and what Joni agreed to.</p></div>
</template>
<template data-nell-update>“In private, Nell asked me to discuss timing and transportation for Thursday’s follow-up with Joni. Nell wants to tell Joni personally what brought them to the hospital. In the meeting, Joni confirmed she can drive Nell to the ten o’clock visit. They still need to agree on a pickup time.”</template>
</section>

## The 90-minute arc

**1 · Open and join — 0:00–0:15.** Introduce everyone and their role. Name the goal and the rough agenda, and set simple ground rules (one person at a time; everyone gets heard; we focus on what helps next). Start by asking the family what *they* most want from the meeting — and write it down.

**2 · Share the picture — 0:15–0:35.** Give the team's understanding in plain language: what the diagnosis is and isn't, what the course and treatment look like, and what to expect. Avoid jargon; check understanding as you go ("What's your understanding of what we just covered?"). Let the patient speak to their own experience.

**3 · Hear the family and read the emotional climate — 0:35–0:55.** Invite each member's perspective and validate it. Listen for **expressed emotion** — criticism, hostility, and emotional over-involvement — without correcting it in the moment. De-shame: frame symptoms and behavior as illness and regulation, not character or fault. In our experience this is the phase most often squeezed out, and it is where expressed emotion becomes workable; protect the time for it.

**4 · Problem-solve and plan — 0:55–1:20.** Move to concrete, shared goals. Agree on roles, on a few communication skills to try at home, on early warning signs and what to do about them, on the crisis and safety plan, and on the discharge logistics (medications, follow-up, transport, supports). Keep it specific and realistic.

**5 · Summarize and close — 1:20–1:30.** Recap the plan in the family's own words, hand over a written version, name the next contact and follow-up, and answer remaining questions. End with one realistic, hopeful next step.

## The stance that makes it work

Multipartiality over neutrality — you can hold several truths at once. Take the **translator** role (structure ↔ control, anger ↔ fear). Keep a **de-shaming** lens (behavior as regulation, not character). Coach **influence, not control.** With an acutely psychotic or highly distressed patient, keep it brief, concrete, and low-stimulation — interpretation waits.

<section id="whose-agenda" class="bedside-case" aria-labelledby="wa-title">
<header><p class="case-kicker">Fictional family meeting · Pause and pick</p><h3 id="wa-title">Whose agenda is it?</h3>
<p>Kai is on an adult inpatient unit. Kai invited their sister, Ada, to a twenty-minute meeting and has already said what is okay to discuss. The goal is the support that will help after discharge.</p></header>
<ol class="wa-script" aria-label="The meeting, first take">
<li><span class="case-kicker">Clinician</span> “Welcome in. Thanks for coming, Ada. We’ve got about twenty minutes. I keep the goals open, but I’d love us to land on what support would help when Kai goes home.”</li>
<li><span class="case-kicker">Ada</span> “I keep asking if they’re okay, and Kai stops talking to me.”</li>
<li><span class="case-kicker">Clinician</span> “Kai, what’s it like hearing that?”</li>
<li><span class="case-kicker">Kai</span> “I don’t know. It’s a lot.”</li>
<li><span class="case-kicker">Ada</span> “Last time they didn’t answer for two days. I drove over at eleven at night. I’m not trying to be a cop. I just need to know they’re okay.”</li>
<li><span class="case-kicker">Clinician</span> “That’s fair. Two days is a long time to sit with that. Okay, let’s make this concrete. What if Ada texts once after dinner, and Kai, you send back a thumbs-up so she knows you’re okay? Would that work?”</li>
<li><span class="case-kicker">Kai</span> “I guess.” <em class="wa-beat">Beat.</em> “It’s not really about the texts.”</li>
</ol>
<p class="wa-pause">Pause the scene here.</p>
<section class="step" aria-labelledby="wa-feel-title"><h4 id="wa-feel-title">Name the feeling first</h4>
<p>Naming the feeling keeps the choice grounded in the people. Pick one word for each of them.</p>
<div class="wa-feel" data-wa-person="kai"><p id="wa-kai-q"><strong>What is Kai feeling right now?</strong></p>
<div class="case-choices" role="group" aria-labelledby="wa-kai-q"><button type="button" data-wa-word="unheard" aria-pressed="false">unheard</button><button type="button" data-wa-word="ashamed" aria-pressed="false">ashamed</button><button type="button" data-wa-word="tired" aria-pressed="false">tired</button><button type="button" data-wa-word="angry" aria-pressed="false">angry</button><button type="button" data-wa-word="trapped" aria-pressed="false">trapped</button><button type="button" data-wa-word="Ada doesn’t trust me" data-wa-thought aria-pressed="false">“Ada doesn’t trust me”</button></div>
<p class="feedback" data-wa-feedback></p></div>
<div class="wa-feel" data-wa-person="ada"><p id="wa-ada-q"><strong>And Ada?</strong></p>
<div class="case-choices" role="group" aria-labelledby="wa-ada-q"><button type="button" data-wa-word="scared" aria-pressed="false">scared</button><button type="button" data-wa-word="helpless" aria-pressed="false">helpless</button><button type="button" data-wa-word="frustrated" aria-pressed="false">frustrated</button><button type="button" data-wa-word="Kai isn’t taking this seriously" data-wa-thought aria-pressed="false">“Kai isn’t taking this seriously”</button></div>
<p class="feedback" data-wa-feedback></p></div>
<p class="wa-print-note">Other feeling words that fit. Kai: unheard, ashamed, tired, angry, trapped. Ada: scared, helpless, frustrated.</p></section>
<section id="wa-vote" class="step" aria-labelledby="wa-vote-title" hidden><h4 id="wa-vote-title" tabindex="-1">What do you say next?</h4>
<div class="wa-options" role="group" aria-labelledby="wa-vote-title"><button type="button" data-wa-choice="a" aria-pressed="false"><strong>A</strong> “Let’s put the text down for now. We can come back to the rest if we have time.”</button>
<button type="button" data-wa-choice="b" aria-pressed="false"><strong>B</strong> “Kai, Ada’s asking because she’s scared. Could you meet her halfway on one text?”</button>
<button type="button" data-wa-choice="c" aria-pressed="false"><strong>C</strong> “Hang on. I went straight to a plan before I heard what you wanted me to understand. Kai, if it’s not the texts, what is it?” <em class="wa-beat">Wait.</em></button></div>
<div id="wa-after-vote" hidden><p><strong>What do you think Kai does next?</strong> Decide before you look.</p><button type="button" id="wa-show-key">See what each choice does</button></div></section>
<section id="wa-key" class="step case-reply" aria-labelledby="wa-key-title" hidden><h4 id="wa-key-title" tabindex="-1">What each choice does</h4>
<dl class="wa-key-list"><div data-wa-key="a"><dt>A</dt><dd>Keeps the plan moving. Kai’s one real sentence gets parked, and Kai learns whose meeting this is.</dd></div>
<div data-wa-key="b"><dt>B</dt><dd>Names Ada’s feeling accurately, then uses it as leverage. The feeling gets named, but for Ada and against Kai, and now Kai is outnumbered. This is the one to linger on, because it borrows the move you just practiced.</dd></div>
<div data-wa-key="c"><dt>C</dt><dd>Owns the clinician’s move and hands the floor back. It only works if the clinician then waits.</dd></div></dl>
<p>C is the one we’ll replay. It isn’t the only good answer. A gentle guess can work too, as long as you invite the correction.</p>
<button type="button" id="wa-replay">Replay with the repair</button></section>
<section id="wa-repair" class="step" aria-labelledby="wa-repair-title" hidden><h4 id="wa-repair-title" tabindex="-1">The replay, with the repair</h4>
<ol class="wa-script" aria-label="The meeting, with the repair">
<li><span class="case-kicker">Kai</span> “I guess.” <em class="wa-beat">Beat.</em> “It’s not really about the texts.”</li>
<li hidden><span class="case-kicker">Clinician</span> “Hang on. I went straight to a plan before I heard what you wanted me to understand. Kai, if it’s not the texts, what is it?” <em class="wa-beat">Wait.</em></li>
<li hidden><span class="case-kicker">Kai</span> “I want her to ask. I just don’t want every answer to turn into a meeting about me.”</li>
<li hidden><span class="case-kicker">Clinician</span> “Okay. Thanks for telling me. Let’s leave the schedule alone for a minute. What do you wish Ada would do after she asks?” <em class="wa-beat">Wait.</em></li>
<li hidden><span class="case-kicker">Kai, to Ada</span> “If I say I had a rough day, can you just hear me out before we decide what to do?”</li>
<li hidden><span class="case-kicker">Ada</span> “I can try. It’s hard for me not to jump in when I’m scared.”</li>
<li hidden><span class="case-kicker">Clinician</span> “That’s fair. Ada, what did you just hear Kai ask for?”</li>
<li hidden><span class="case-kicker">Ada</span> “To listen first. Then figure it out.”</li>
</ol>
<button type="button" id="wa-next">Hear the next line</button></section>
<section id="wa-rename" class="step" aria-labelledby="wa-rename-title" hidden><h4 id="wa-rename-title" tabindex="-1">Name Kai’s feeling again</h4>
<div class="wa-feel" data-wa-person="kai-after"><p id="wa-after-q"><strong>What is Kai feeling now?</strong></p>
<div class="case-choices" role="group" aria-labelledby="wa-after-q"><button type="button" data-wa-word="heard" aria-pressed="false">heard</button><button type="button" data-wa-word="relieved" aria-pressed="false">relieved</button><button type="button" data-wa-word="hopeful" aria-pressed="false">hopeful</button><button type="button" data-wa-word="wary" aria-pressed="false">wary</button><button type="button" data-wa-word="still tired" aria-pressed="false">still tired</button><button type="button" data-wa-word="Ada finally gets it" data-wa-thought aria-pressed="false">“Ada finally gets it”</button></div>
<p class="feedback" data-wa-feedback></p></div>
<p id="wa-compare" class="case-reply" hidden></p></section>
<section id="wa-debrief" class="step" aria-labelledby="wa-debrief-title" hidden><h4 id="wa-debrief-title" tabindex="-1">What changed for Kai?</h4>
<details><summary>Questions to take further</summary><ul>
<li>Where did Kai actually get to change what happened next?</li>
<li>Did we lose the plan? No. Ada still asks. What changes is what happens after she asks.</li>
<li>What did the repair cost the clinician? About thirty seconds, and being wrong out loud.</li>
<li>If check-ins are part of Kai’s safety plan, the repair changes how they happen, not whether. Say so out loud, and agree on what Ada does if Kai doesn’t answer.</li></ul></details>
<details><summary>What to listen for</summary><ul>
<li>Kai moves from answering the clinician to talking to Ada.</li>
<li>Ada’s fear gets said instead of acted on.</li>
<li>The clinician was wrong out loud, and the meeting got better.</li></ul></details>
<p class="wa-close">The discharge plan still matters. The difference is whose account shapes it.</p></section>
<p class="fd-visually-hidden" role="status" id="wa-status"></p>
<footer><span>Fictional teaching scenario</span><button type="button" id="wa-reset" class="case-link">Start over</button></footer>
</section>

## Document it

Chart who attended, the consent and disclosure limits, the shared understanding reached, the agreed plan and roles, the warning signs and crisis plan, and the follow-up. A good note makes the meeting durable.

## Common pitfalls

Letting information-sharing eat the whole meeting; correcting expressed emotion instead of understanding it; promising what the system can't deliver; running the meeting *at* the family rather than *with* them; and convening so late that there's no time to act on what you learn.

<!-- crisis-block -->

**Pair with** the [Family Therapy Modalities](?page=family_modalities.md) overview and the expressed-emotion teaching, the [Family & Discharge](?page=exp_family.md) module, and Week 4 of the curriculum.

*Joshua Moss, MD | Psychiatrist · Educational; fictional composites only, no PHI.*

**Pending re-attestation:** session-count parenthesis changed 2026-11-22 (NICE CG178; Rodolico 2022); declining-patients sentence added to the consent step 2026-11-22 (Tham & Solomon 2024)
