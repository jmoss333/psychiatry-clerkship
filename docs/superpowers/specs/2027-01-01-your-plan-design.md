# Your plan: a visible way into the placement, and a plan that keeps up

Date: 2027-01-01. Status: draft for the program director's preview. Nothing merges before that approval.

## Why

The formative placement and the personalized plan already work, but the only way in was "Learning
activity & review" at the end of This week. One wrong answer showed as 38% and one right answer as
63%, which reads as a grade. The saved plan changed only after a retake.

## What changes

1. **This week** has a card after the Now card and the offline receipt. Before a placement it says
   "Build my plan". After one it says "Your focus this week" and names this week's flagged areas.
   It needs a week to be set, and a faculty preview never shows it.
2. **The results and plan pages** open with one next step and the reason for it. The weeks follow, with
   the current week open. "Where you stand" comes last, in three groups: Start here, Not enough answers
   yet, Keep going. Each area shows its raw count. Neither page shows a percentage.
3. **The plan keeps up with practice.** What is drawn comes from the live record each time.

## Rules

- "Start here" is the plan's existing weak rule: at least one miss, and a shrunk score under 70.
- The next step looks at this week, then later weeks, then earlier ones. A miss anywhere comes before an
  area with no answers.
- `cw_plan_v1` is unchanged. It stays the placement's receipt, and `fdLoadPlan` stays its only repairer.
  There is no new storage key, and the plan views write nothing.
- The card is outlined, so the Now card keeps the only primary on Today.
- `data-fd-progress="plan"` is an ordinary Progress open with `view: 'plan'`. Back returns to This week.
  Forward lands on Progress.

## Approaches considered

- **Re-derive at render (chosen).** No storage change and no migration, and old plans benefit at once.
- **Rewrite the saved plan after each answer.** Needs writes from the practice tool and breaks the pinned
  order of storage operations.
- **A new Plan tab.** More visible, but it adds a fifth destination to the navigation.

## Not in scope

The Progress page's own bars and percentages, the placement questions and their answers, the schedule of
any week, and any account or server.

## Checks

`tests/your-plan.test.mjs`, the dispatch case in `tests/fd-wire.test.mjs`, and "Build my plan goes from This
week…" in `tests/smoke/front-door.spec.js`, run on both sites.
