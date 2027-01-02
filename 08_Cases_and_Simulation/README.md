# 08 · Cases & Simulation
- 🔧 **Composite teaching cases** → `teaching/archive/composite_cases_v1.md` — promote out of archive, map to weeks.
- ✅ **Population case studies** → `population-adaptations/` (Marcus/Forensic, Amira/Refugee, Daniel/IDD — all fictional composites).
- ✳️ **Decision labs** (resident overlay) and OSCE crosswalk → see `09_Exam_Prep/`.
> All cases are fictional composites; **no PHI**.

**Status tags:** ✅ Exists · 🔧 Revise · ➕ Expand · ✳️ Create · 🔀 Merge · 🗄️ Archive

## Handoff Studio · faculty draft

After [Three Chairs](three-chairs.html), try a shift change. Download the
[standalone exercise](_source/handoff-studio/handoff-studio.html) or open it
from a checkout in a browser. For each of the 12 fictional pairs, rehearse
the handoff, swap one detail and give the handoff again. Ask the receiving
clinician what still holds, who agreed to what, and when to check back.

This source is public on GitHub. Neither learner site publishes it. Keep all
review notes, scoring materials and responses out of the repository.

### Before learner release

1. Have faculty review both versions of every pair for clear trainee scope,
   permission boundaries, unsupported commitments and a realistic next action.
   Verify the keyboard and narrow-screen flow with fictional details only.
2. Once faculty authorize placement, move the HTML out of `_source`, register
   it in the site manifest and place it under **Present and Work with the Team**
   beside Treatment Team Rounding Prep. Add a matching `tool_registry.json`
   entry and a pending `13_Faculty_Resources/reviewed.json` row. Pending
   status alone does not withhold a tool from learners.
3. Regenerate `shipped_pages.json` and the analytics allowlist with
   `shipped_pages.py --write` and `analytics_events.py --write` in
   `13_Faculty_Resources/_automation/site_build/`. Update the placement
   tests in `tests/handoff-studio.test.mjs` to cover the approved audiences.
   Verify both builds, search, direct open and the faculty review queue.
   Faculty sign through the console. Use the normal release train.
