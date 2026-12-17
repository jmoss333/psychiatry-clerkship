# Library batch QA

Run 50144425452 at ce289dd, model claude-opus-5-5, 2026-12-17T20:10:12Z. Advisory only: nothing in the library changed.

- Pages reviewed: 127 of 127
- Findings: 658 (high 4, medium 124, low 530)
- Contradictions between pages: 14
- Draft practice questions: 449
- Reading-level outliers: 2
- Clinical Review Queue rows drafted: 85
- Model output dropped because a quote was not found verbatim: {'finding_quotes': 1, 'claim_quotes': 4, 'questions': 3, 'contradiction_quotes': 0}
- Cost from reported usage: $15.19

## High-severity findings

- **therapy_on_the_unit.md** (unsupported_claim): Neither stored span licenses this. Schwenker 2023 says MI may reduce use only versus no intervention and 'may make little to no difference' versus treatment as usual, with moderate-to-no confidence. Bastos Maia 2025 reports most outcomes non-significant and does not compare treatment-seeking with non-treatment-seeking patients. The sentence also contradicts §3's own 'MI's outcome evidence in substance use is modest and honest calibration matters [18 ✓]'.
- **therapy_on_the_unit.md** (unsupported_claim): The Tetzlaff 2025 span is about factors associated with alliance quality in severe mental illness. Symptom severity influenced clinician-rated but not client-rated alliance, and secure attachment favored it. It says nothing about alliance predicting outcomes. Nor does it support the adjacent claim that the 'human' relationship is what patients consistently say they value. This misattributes evidence.
- **t_personality.md** (possibly_outdated_or_unsafe): The pearl, and the body text 'do not start or escalate benzodiazepines', has no exception for alcohol or sedative-hypnotic withdrawal. The same page tells trainees to 'Screen for intoxication and withdrawal.' Standard practice is benzodiazepine-based management of alcohol withdrawal regardless of a BPD diagnosis, and established benzodiazepines are not stopped abruptly. A trainee applying 'Never' literally to a BPD patient in alcohol withdrawal could withhold life-saving treatment. This must be checked against current primary withdrawal-management sources.
- **psychopharm_primer.md** (unsupported_claim): The stored CATIE span licenses the 74% discontinuation figure, longer persistence with olanzapine vs quetiapine/risperidone, and greater metabolic burden with olanzapine. It does not license a prescribing rule to choose antipsychotics by side-effect profile, and says nothing about recency. The sentence also conflicts with the page's own framing. The very next sentences say the endpoint 'did not establish equal symptom efficacy'. The section intro and pearl say to compare prior response, indication, adverse effects, patient priorities and formulation. A trainee could read this as CATIE showing that efficacy is equivalent and only side effects matter.

## Contradictions between pages

- medium: cotw_20261005_mddaug_res.md vs cotw_20261005_mddaug_ms3.md on adequate antidepressant trial duration. The two pages set different minimum durations for an adequate antidepressant trial. A trainee could call a trial failed, and switch or label the depression treatment-resistant, at 4 weeks under one page but not under the other. The ms3 page also gives 6–8 weeks elsewhere on the same page, as does cotw_20260720_mdd_ms3.md.
- medium: cotw_20260803_lithium_ms3.md vs cotw_20261109_lithium_ms3.md on serial lithium level frequency in toxicity. The pages give different sampling intervals for serial levels in acute lithium toxicity. The same split exists between the two resident pages (q2–4h in 20260803_res vs q4–6h in 20261109_res). Monitoring cadence could change how quickly rebound or a rising level is caught.
- medium: cases.md vs t_sud.md on thiamine and glucose sequencing. Some pages (cases, exp_consult, ddx, rapid_review) teach thiamine before or with glucose and warn that carbohydrate loading precipitates Wernicke. Others (t_sud, core_readings, protocol_library, cotw_20260726_etohwd_ms3) say the order does not matter. A trainee may delay non-urgent carbohydrate under one framing but not the other.
- low: cotw_20260726_etohwd_res.md vs canon_200.md on AUD pharmacotherapy NNT. The two pages give different NNTs for the same outcome (return to any drinking): 11 vs 12 for acamprosate and 18 vs 20 for naltrexone.
- low: therapy_on_the_unit.md vs reading_map.md on inpatient family meeting length. The standard inpatient family meeting is framed as 30 minutes on one page and 90 minutes on others (reading_map, week4, family_playbook). Students may be confused about which format they are preparing.
- low: cotw_20261005_mddaug_res.md vs med_monitoring.md on baseline ECG before lithium. One page ties the baseline ECG to an age threshold over 40. The other ties it only to cardiac risk. cotw_20260928_mania_ms3 says an ECG is needed whenever lithium is planned.
- low: cotw_20261109_lithium_res.md vs cotw_20260928_mania_res.md on long-term lithium lab monitoring interval. Renal and thyroid monitoring on stable long-term lithium is every 3 months on one page and every 6–12 months on another.
- low: medical_workup.md vs cotw_20260907_fep_res.md on Wilson disease screening in psychosis. One page suggests copper studies for any young patient with neuropsychiatric signs. The other restricts testing to patients with hepatic or movement findings.
- low: cotw_20260827_bpd_ms3.md vs cotw_20261123_bpd_res.md on BPD crisis medication. One page names preferred crisis agents. The other instructs against naming a sedative or antipsychotic as the default crisis response.
- low: cotw_20260928_mania_ms3.md vs t_psychosis.md on schizoaffective disorder criterion. DSM-5-TR requires the absence of a major mood episode, not the absence of any mood symptoms. The mania page's wording is stricter than the criterion.
- low: cotw_20260709_ssnms_ms3.md vs cotw_20260914_ssnms_ms3.md on serotonin syndrome resolution time. The two pages give different expected resolution windows after the serotonergic drug is stopped.
- low: canon_200.md vs therapy_reading_room.md on safety planning intervention effect size. canon_200 states a causal ~50% reduction. Other pages report an associational ~45% reduction from a nonrandomized cohort (Stanley 2018).
- low: canon_200.md vs cotw_20261005_mddaug_res.md on STAR*D step-1 remission. The two pages give different first-step remission rates for citalopram in STAR*D (~33% vs 36.8%).
- low: cotw_20260827_bpd_ms3.md vs cotw_20261123_bpd_ms3.md on BPD prevalence. The pages quote markedly different adult BPD prevalence figures without reconciling point vs lifetime estimates or methods.

## Reading-level outliers

- landmark_trials.md: grade 537.0 (high; ms3 median 13.4)
- podcast_library.md: grade 41.4 (high; ms3 median 13.4)
