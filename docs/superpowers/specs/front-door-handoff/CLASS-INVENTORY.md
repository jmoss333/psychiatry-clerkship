# Front door — class inventory

The complete contract between `frontdoor.css` and the markup that tasks 3–9 emit.

**Normative (2026-10-03):** this inventory and `frontdoor.css` are the source of truth for visual values; the hi-fi prototype is history (see the handoff README).

**Source of truth:** `13_Faculty_Resources/_automation/site_build/frontdoor/frontdoor.css`
(947 distinct `fd-*` selector names, 41 `is-*` state classes). Every class below has a rule in that file unless
marked *(no rule)*.

**One-thread redesign, Phase 3 (2026-10-05)** — focused reading: one status line, the reviewed
receipt inside it and pending notices above the H1, "Next in week N", "Next in this thread", and the
one-row folded practice panel. §6 below carries the twelve new names.

**One-thread redesign, Phase 1 (2026-10-04)** — shell and Today were rebuilt to
`docs/superpowers/specs/one-thread-handoff/README.md` (owner decisions D1–D6). Sections 1 and 3
below describe the new contract; the per-row notes name what each change replaced.

**Why this file exists.** The original implementation plan named 39 contract classes. Its stylesheet styled
273. The remaining 234 were `__element` and `--modifier` names introduced while porting the
prototype's inline styles into a stylesheet — a renderer briefed only on the 39 would emit markup
that misses most of the CSS, and the failure is silent: the page renders, tests pass, the surface
just looks wrong. Read the surface you are building before writing its markup.

## How to read this

- `.fd-block__element` — element belongs *inside* `.fd-block`, though only the entries under
  **Nesting that is load-bearing** actually *require* it via a descendant selector.
- `.is-*` — state class, always applied **to the same element** as the base class
  (`class="fd-check is-done"`), never to a wrapper.
- **⚠ traps** are called out per surface. They are the rules whose selector depends on structure,
  so correct-looking markup can still miss them.

## Global rules that apply everywhere

| Class | Element | Notes |
|---|---|---|
| `.fd-shell` | outermost wrapper | **Required.** Paints `--fd-bg`/`--fd-text`, sets the font stack, and scopes three descendant rules: `a` / `a:hover` colours, `*{box-sizing:border-box}`, and its `:focus-visible` outline. Non-overlay content outside `.fd-shell` loses all four. |
| `.fd-main` | `<main>` | `max-width:1200px`, page padding. Sibling of `#fdDockMount` and `#fdChromeMount` (which contains `.fd-header`), child of `.fd-shell`. At phone widths, its bottom padding and viewport scroll padding clear the one fixed dock, including the safe area. |

⚠ **The four overlay surfaces are portalled outside `.fd-shell`** (`.fd-search`, `.fd-sheet`,
`.fd-sheetbackdrop`, `.fd-nudge`) — they are `position:fixed` and listed *separately* in the
reduced-motion block for exactly that reason. They still do **not** inherit its font stack, links,
or box sizing, but `.fd-search`, `.fd-sheet`, and `.fd-nudge` receive their own token-based
`:focus-visible` rule. Render them inside `.fd-shell` if you can.

⚠ **Responsive visibility is done in CSS, not JS.** Do not conditionally render these — always emit
them and let the breakpoint decide:

| Class | Hidden | Shown |
|---|---|---|
| `.fd-rail`, `.fd-railnav` | below 1000px | ≥ 1000px |
| `.fd-actionbar`, `.fd-actionbar__spacer` | ≥ 1000px and ≤ 640px | 641–999px only; on phones their DOM stays (the marked `data-fd-dock-source` twin that `fdPatchCompletion` relabels) but nothing renders from it |
| `.fd-dock` | above 640px | ≤ 640px on learner app screens, including enhanced guides |
| `#fdCaptureMount` | always (it is kept empty: `#fdCaptureMount:empty{display:none}`) | never — the floating launcher retired 2026-10-04; the header's `.fd-askbtn` and the dock's "＋ Ask" open the same dialog |
| `.fd-askbtn` ("＋ Ask a question") | ≤ 640px (the dock's "＋ Ask" takes over) | above 640px |
| `.fd-quicktools--pills`, `.fd-today__record` (phone copy of the learning-record link) | ≥ 1000px | below 1000px |
| `.fd-article__actions` | 641–999px (the fixed `.fd-actionbar` serves there) | ≥ 1000px, and ≤ 640px since 2026-10-04 — with the dock no longer mirroring the reader's primary, a phone's "Mark done" is this in-flow row at the end of the article |
| `.fd-article .fd-tip` (Reader's keyboard hint **only** — the wizard's `.fd-tip--setup` line is a different subtree and stays visible) | below 1000px | ≥ 1000px |
| `.fd-tabs` | ≤ 640px on every route | above 640px; still emitted inside `.fd-header` to preserve tablet/desktop behavior |
| `.fd-brand__name`, `.fd-searchbtn__long` | clipped (never `display:none`) ≤ 640px on **every** route, so the home button and the search opener keep their accessible names; `.fd-searchbtn__short` ("Search", `aria-hidden`) shows instead | above 640px |
| `.fd-thread__label` on a non-current week | ≤ 640px (clipped; the node's `aria-label` carries the week) | above 640px |
| `.fd-article__head` and an empty `.fd-article__lead` on a **tool** (`.fd-reader--tool`); `.fd-article__h1` is clipped there, never `display:none`. Not a breakpoint: a tool supplies its own `<h1>` (calibrated on every shipped tool 2026-09-19; `tool-expand.spec.js` opens each one and asserts it), so the shell's masthead yields at every width. | every width | never on a tool |

The enhanced `.fd-reader--guide` is a scoped exception: its week `.fd-railnav` remains
available below the article at every width. Its new `.fd-guide-margin` is sticky beside the
article at ≥1000px and flows before the article below 1000px. See §6a.

Every row above has a matching rule in `frontdoor.css`'s `@media (min-width:1000px)` /
`@media (max-width:999px)` blocks — checked 2026-08-16 after `.fd-article__actions` and the
reader's `.fd-tip` were found listed only as parenthetical annotations on the surface outlines
below, with no rule actually implementing them (issue caught during Task 7 implementation). No
other outline annotation in this file had the same gap: `.fd-rail`/`.fd-quicktools--pills` (§3),
`.fd-railnav`/`.fd-actionbar`/`.fd-actionbar__spacer` (§6), and `.fd-weekgrid`'s 3→2 column drop
(§2) were all re-verified against the stylesheet directly, not just against each other.

⚠ **Adjacent-sibling spacing.** These get their vertical gap from `X + X {margin-top}`, so they
must be **direct siblings with no wrapper between them**: `.fd-role`, `.fd-quicktool`,
`.fd-kitcard`, `.fd-kitrow`, `.fd-step`. (`.fd-row` and the Library links use container `gap`
instead — see their surfaces.)

---

## Shared components (used by 2+ surfaces)

| Class | Element | Notes |
|---|---|---|
| `.fd-h1` | `<h1>` | Georgia 30px. Setup screens. |
| `.fd-sub` | `<p>` | Lead paragraph under `.fd-h1`. |
| `.fd-eyebrow` | `<span>` | 12px sentence-case terracotta label. No label in this stylesheet is uppercased or tracked out (2026-10-01): every label shows the sentence-case text its markup carries. |
| `.fd-sectionhead` | `<h2>` | 19px (`--fd-font-section`, 2026-10-04) sentence-case serif heading in mid ink ("Also today", "This week", "Quick tools", "Safety kit"); was 15px, and before 2026-10-01 a 12px tracked-caps label. |
| `.fd-tip` | `<p>` | 11.5px keyboard hint. |
| `.fd-logo` | `<span>` | 30px terracotta ψ tile. |
| `.fd-attested` | `<span>` | "✓ faculty-attested" pill. Sheet item preview, and a reading only while it has no governance notice: the notice states review status once (2026-12-25). |
| `.fd-src` | `<span>` | Monospace source-path chip. Not-found reader only ("Requested:") — the Reader's and sheet item preview's "Source:" chips were removed 2026-09-29; the ref rides on `.fd-article[data-ref]` instead. |
| `.fd-btn` | `<button>` | Base. **Always pair with a modifier** — `.fd-btn` alone has no colour. |
| `.fd-btn--primary` | + `.fd-btn` | Filled terracotta. |
| `.fd-btn--ghost` | + `.fd-btn` | Outlined. |
| `.fd-btn--accent` | + `.fd-btn` | Teal wash ("Set as my week"). |
| `.fd-chip` | `<span>` | Type chip. In the week rows and the Continue card it is emitted only for the exceptions (`fdKindChip`, `fd_today.js`): a tool, or a rights reference. A reading carries none (2026-10-01). The item sheet still labels a reading "read". |
| `.fd-chip.is-tool` | same element | Teal variant for tools. |
| `.fd-chip.is-card`, `.fd-chip.is-module` | same element | Depth chips on Everything rows (`fdDepthChip`, `fd_library.js`, 2026-10-17): `pg_` readings are pocket cards (olive wash), `exp_` readings are short modules (plain chip). A guide carries none; Essentials rows carry none. |
| `.fd-kit__subhead`, `.fd-kit__subcount` | `<h3>` + `<span>` | Sub-group heading inside a grouped Everything column (`curriculum.libraryColumns[].groups`, partition-checked by `validate_curriculum.py`): 12px/700 uppercase dim eyebrow with " · n", `margin: space-7 0 space-1` (space-4 above the first). A plain heading, never a `<details>`, so no row leaves the accessibility tree or the nav-crawl inventory. |
| `.fd-check` | `<button>` | 22px done-toggle circle. |
| `.fd-check.is-done` | same element | Filled success + visible ✓. |
| `.fd-check.is-done.is-just-done` | same element | **Both** state classes needed for the pop animation. |
| `.fd-row` | `<div>` | Item row. Flat since 2026-10-04 (one-thread): `padding:12px 2px`, a hairline above, no card, no entrance stagger (`fdRow` emits no `animation-delay`). |
| `.fd-row.is-compact` | same element | Strips card bg/shadow/padding for the Path detail pane. |
| `.fd-row__open` | `<button>` | Fills the row; wraps title + meta. |
| `.fd-row__title` | `<span>` | |
| `.fd-row__title.is-done` | same element | Dim + strike-through. |
| `.fd-row__title.is-done.is-just-done` | same element | **All three** classes needed to animate the strike. |
| `.fd-row__sub` | `<span>` | Inside `.fd-row__title`: the part of an item title from its ` — ` subtitle on (`fdRowTitleMarkup`, `fd_today.js`). At ≤640px it is clipped visually (not `display:none`), so the row shows "The Interview Room" instead of a mid-word ellipsis while its accessible name and `textContent` stay the full title (2026-10-03). |
| `.fd-row__meta` | `<span>` | Right-aligned group holding `.fd-chip` + `.fd-row__min`. |
| `.fd-row__min` | `<span>` | "12 min". |

⚠ `.fd-step .fd-check` — a `.fd-check` **inside a `.fd-step`** shrinks 22px → 20px. That is the only
size variant, and it is keyed on the ancestor, not a modifier class.

⚠ **`.fd-check`'s tap target.** The visible circle is 22px; a transparent `::after` grows it to 44px
under `@media (pointer:coarse)`. Do not add padding or resize it to hit 44px — that breaks the row.

---

## 1. Shell — header and tabs

```
.fd-header
  .fd-header__bar
    .fd-brand              <button>
      .fd-logo             <span>ψ</span>
      .fd-brand__name      <span>
    .fd-searchbtn          <button>          (search affordance, not an input)
      <svg>
      .fd-searchbtn__label <span>
        .fd-searchbtn__long  <span>         (the sentence: the accessible name at every width)
        .fd-searchbtn__short <span aria-hidden> ("Search"; shown ≤640px only)
      .fd-kbd              <span>⌘K</span>
    .fd-header__actions
      .fd-weekpill.fd-weekpill--identity <span>APP</span>   (APP only; a label, not a control)
      .fd-askbtn           <button data-capture-open>  ("＋ Ask a question"; hidden ≤640px)
      .fd-safetybtn        <button>
      .fd-settingsbtn      <button>          (compact settings-panel gear)
  .fd-tabs                 <nav>          (hidden ≤640px)
    .fd-tab                <button> ×4 standard / ×3 APP
      .fd-tab__label[data-compact]       (Care label only)
    .fd-tab.fd-tab--care   <button>      (far-right Patient care resources destination)
#fdDockMount               <div>          (sibling of #fdChromeMount and .fd-main)
  .fd-dock                <nav aria-label="Learning actions"> (≤640px only)
    .fd-dock__item        <button> ×5 standard / ×4 APP (.fd-dock--four)
```

| Class | Notes |
|---|---|
| `.fd-header` | `position:sticky; top:0; z-index:40`. |
| `.fd-header__bar` | The 1200px-capped flex row, `padding:12px 40px 0; gap:16px` (one-thread). At 640px and below it stays ONE row on every route: ψ tile (32px, name clipped), the search pill grown to fill (44 tall, "Search"), ✚ Safety (44) and the 44px Settings circle. The two-row phone grid and its reader-only exception are gone (2026-10-04). Sides are 20px below 1000px and 12px at ≤390px (where the search pill's own padding also drops to 12px), so the "Search" label stays a 44px target at 320px. `.fd-header` alone has no max-width. |
| `.fd-searchbtn` | The search opener (a `<button>`, not an input): `max-width:440px; margin-left:20px` beside the brand on the desktop bar, `margin-left:12px` below 1000px (the 20px offset was what left the clipped placeholder a 42px label at 641px), `flex:1; margin-left:0` at ≤640px. |
| `.fd-header__actions` | `margin-left:auto; gap:8px`: the APP identity chip when applicable, "＋ Ask a question", ✚ Safety, Settings. The week pill (`data-fd-change-week`) and the phone Care shortcut (`.fd-carebtn`) were removed 2026-10-04 (owner decision D4): the week is changed from Today's eyebrow, Path and first-run setup; Care is a tab above 640px and a fixed dock slot below. |
| `.fd-askbtn` | Ghost pill (min-height 36, 7×14, 1.5px `--fd-line-strong`, 13/600 mid) carrying `data-capture-open aria-haspopup="dialog" aria-expanded="false"` — the same action and state pair the dock's "＋ Ask" and the retired floating launcher used; the capture open/close handler updates it. Hidden ≤640px. |
| `.fd-weekpill` | Now only `.fd-weekpill--identity`, the APP chip: a `<span>`, no hover, no action. |
| `.fd-settingsbtn` | 36px icon-only header gear opening the settings panel (44px on phones); `aria-label` names the action. |
| `.fd-tab.is-active` | Bold + teal + teal underline. |
| `.fd-tab[data-fd-tab="everything"]` | Not a distinct `state.tab` value -- clicking it dispatches the same `data-fd-library-view="full"` transition as the in-Library segmented control (fd_library.js), landing on `tab:'library', libraryView:'full'`. `is-active` on Everything and on Essentials are mutually exclusive projections of that one `libraryView` field (fd_shell.js `fdTabs`). |
| `.fd-tab--care` | Uses `margin-left:auto` plus a quiet divider to keep Patient care resources visually separate at the far right on tablet and desktop. |
| `.fd-tab__label[data-compact]` | One resilient text node per responsive tab. Its full button `aria-label` remains accessible. |
| `.fd-tab--care` | Uses `margin-left:auto` plus a quiet divider to keep Patient care resources visually separate at the far right. At ≤640px the divider and auto margin disappear. |
| `.fd-tab__label[data-compact]` | One resilient text node per responsive tab. At ≤640px CSS paints the short `data-compact` value while the full button `aria-label` remains accessible; an older or briefly stale stylesheet still shows one full label instead of concatenating two labels. |

⚠ `.fd-tabs` is a **sibling** of `.fd-header__bar` inside `.fd-header`, not a child of it.
⚠ Rails stick to `top:106px`, which assumes the full header (bar + tabs) is present and sticky.

### Fixed dock — mounted phone contract (one-thread, 2026-10-04)

```
.fd-dock                 <nav aria-label="Learning actions">   (.fd-dock--four for APP)
  .fd-dock__item         <button data-fd-tab="today">   Today  (On shift for APP)
  .fd-dock__item         <button data-fd-tab="path">    Path   (absent for APP)
  .fd-dock__item         <button data-fd-tab="library"> Library
  .fd-dock__item         <button data-fd-tab="care" aria-label="Patient care resources"> Care
  .fd-dock__item         <button data-capture-open aria-haspopup="dialog" aria-expanded="false"> ＋ Ask
```

| Class | Notes |
|---|---|
| `.fd-dock` | `<nav aria-label="Learning actions">`; fixed phone grid under `#fdDockMount`: `repeat(5,minmax(0,1fr))`, `gap:4px`, `padding:6px 6px 8px` plus the safe-area inset, 66px tall, `--fd-surface-warm`, hairline top, `--fd-shadow-bar`. Hidden above 640px. |
| `.fd-dock--four` | APP modifier: four columns (On shift · Library · Care · ＋ Ask); APP has no Path. |
| `.fd-dock__item` | Every slot is a plain `<button>` with a FIXED meaning — the same four destinations as the tab row, in the same order, plus the capture opener. 13/600 mid, radius 10, 52px tall with two visible lines; every target is at least 44×44. `[aria-current="page"]` marks the current destination (teal wash, teal-deep, 700) — including while a reading or tool is open, when the ORIGIN tab stays current (focused learning is a mode, not a destination); `:disabled` dims an unavailable item. |
| ~~`.fd-dock__item--context`~~ | Retired 2026-10-04. The centre slot that mirrored the page's primary action through `data-fd-dock-forward` is gone, and so are `fdDockSource` / `fdForwardDockAction` and the `data-fd-dock-forward` action in fd_wire.js. `data-fd-dock-source` / `data-fd-dock-label` are still emitted by the surfaces that own a primary (and `fdPatchCompletion` still carries the label), but nothing renders from them. |
| ~~`.fd-dock__browse`, `.fd-dock__browsemenu`, `.fd-dock__browseitem`~~ | Retired 2026-10-04 with the `data-fd-dock-browse-go` action. The Library tab reaches Essentials/Everything; Search is reached from the header's `.fd-searchbtn`, which is inside the sticky `.fd-header` and so on screen at every scroll position and width. |

`fdRenderDock` (spa_index.html) renders from live state alone — it no longer reads `contentEl`
and derives no `dockAction`. It still refreshes after each base render, completion change and
settled resource load; reuses the same "＋ Ask" button object across refreshes, preserving its
open-dialog invoker and expanded state without taking focus from the dialog; restores focus to the
equivalent destination on a same-route refresh (never on navigation or under an overlay); marks
the origin tab current; and clears the dock on setup, faculty preview and non-app screens.
Enhanced guides retain this single dock while their inline Find, Print, Practice and contents
controls keep their existing behavior. Capture retains its existing dialog focus trap and returns
focus to the exact dock button that opened it.

---

## 2. Setup wizard (first-run, steps 1 and 2)

```
.fd-setup                          (flex centring host, fills the viewport)
  .fd-setup__inner                 (step 1 — role)
  .fd-setup__inner .fd-setup__inner--week   (step 2 — week; both classes)
    .fd-setup__brand
      .fd-setup__back    <button>  (step 2 only)
      .fd-logo           <span>    (step 1 only)
      .fd-setup__brand-name        (step 1 only)
      .fd-setup__done    <span>    (step 2 only — "MS3 ✓" confirmation pill)
    .fd-h1 / .fd-sub
    .fd-role   <button> ×N         (step 1)
      .fd-role__name / .fd-role__desc / .fd-role__hint
    .fd-tip.fd-tip--setup <p>      (step 1 only — closing "Tap once…" line)
    .fd-setup__home  <div>         (step 1 only, on an iPhone or iPad in Safari — one <h2>, two <p>)
    .fd-setup__visit <div>         (step 1 only — visitor line: one <p>, one <a> to How We Know)
    .fd-weekgrid                   (step 2)
      .fd-weektile <button> ×6
        .fd-weektile__n / .fd-weektile__title
      .fd-weekgrid__browse <button>
```

| Class | Notes |
|---|---|
| `.fd-setup__inner--week` | Modifier: widens 440px → 480px. **Apply alongside `.fd-setup__inner`**, not instead of it. |
| `.fd-weektile.is-sel` | Terracotta border on the chosen week. |
| `.fd-weekgrid__browse` | "Not on rotation — just browse". Dashed full-width button, **inside** `.fd-weekgrid`'s parent, after the grid. |
| `.fd-tip--setup` | Modifier: `margin:22px 0 0; font-size:12.5px` — step 1's closing tip sits further off and a touch larger than the shared `.fd-tip` (11.5px, authored for the Reader's keyboard hint). **Apply alongside `.fd-tip`** (`class="fd-tip fd-tip--setup"`), not instead of it — colour/token stay on the base class. |
| `.fd-setup__home` | Step 1's Home Screen step, above the roles: teal wash, radius lg. Drawn only when `fdWantsHomeScreen` says the page is in Safari on an iPhone or iPad and not already a Home Screen copy. |
| `.fd-setup__visit` | Step 1's way in for a visitor with no role: hairline above, a `<p>` and one 44px-tall text link that opens How We Know as a guest. Stores no role. |

⚠ `.fd-setup__brand .fd-logo` — the logo inside a setup brand block grows 30px → 38px. Keyed on the
ancestor; there is no modifier class for it.
⚠ `.fd-weekgrid` is 3 columns, dropping to 2 below 1000px. Do not set columns in markup.
⚠ `.fd-role` siblings space via `+`; do not wrap them individually.

---

## 3. Today

Order, top to bottom (one-thread README §1; `fd_today.js` composes it, the shell hands the runtime
faces in on state — `nowHtml`, `alsoRows`, `purposeHtml`, `offlineHtml`, `statusHtml` (the bare
concept-count status line when nothing is due), `caseWeek`):

```
.fd-today
  .fd-pilot              <section aria-labelledby>   0. the active-testing LINE (D1): one 44px row
    .fd-pilot__title     <h2>                         "This learning site is in active testing"
    .fd-pilot__details   <details>  .fd-pilot__more <summary>Details</summary>
      .fd-pilot__copy    <div><p>                     the existing sentence, verbatim, folded
    .fd-pilot__button    <button.pgfb-b>              "Share feedback" (text link)
  .fd-today__place                                     1. place
    .fd-today__sub       <p>                          eyebrow "Week 2 of 6 · Thursday" [· exam countdown]
      .fd-today__changeweek <button data-fd-change-week>  "Change week" (only with a week set)
    .fd-today__h1        <h1>                         the week title (34px; "Today" without a week)
    .fd-today__theme     <p>                          the week theme (only with a week set)
  .fd-thread             <nav aria-label="Rotation weeks">   2. the projected-week thread
    .fd-thread__list     <ol>
      .fd-thread__step(.is-done)(.is-current) <li> ×N
        .fd-thread__node <button data-fd-tab="path" data-fd-view-week="N" [aria-current="step"] aria-label>
          .fd-thread__mark  <span aria-hidden>        ✓ when done, else N
          .fd-thread__label <span aria-hidden>        the week title (clipped on phones unless current)
  .fd-today__cols
    .fd-today__main
      .fd-now.fd-now--{week|ahead|setup}               3. THE Now card -- the lead card is primary
        .fd-continue <button> | .fd-setupcta <button>
      .fd-primary.fd-now.fd-now--{resume|block|read|due}   ...or a device-store face won (state.nowHtml)
        .fd-due | .fd-resume | .fd-lastread | .fd-block     (fd_due.js / fd_block.js, chrome stripped)
      .fd-offline        <section>                    the offline receipt, right after the Now card (week set)
      .fd-starters       <section aria-labelledby>    first-visit starters -- ONLY with no week set
        .fd-sectionhead#fd-starters-title <h2>
        .fd-starters__list
          .fd-starter <button data-fd-open=REF> ×≤3   only tools this site ships
            .fd-starter__body > .fd-starter__title + .fd-starter__line
            .fd-starter__go <span aria-hidden>        "Open →"
      .fd-sectionhead.fd-also <h2>                    4. "Also today" (always rendered)
      .fd-alsolist                                     (only when a row exists)
        .fd-also__row[data-fd-mark][data-fd-count][style=--mark-share] ×N   the faces that did not win
          .fd-due / .fd-study-planner|.fd-block / .fd-resume / .fd-lastread / .fd-continue.is-secondary / .fd-newcase / .fd-capture
          .fd-newcase <button data-fd-open>            the Case-of-the-Week announcement, only in the week it ships (fdNewCase)
          .fd-newcase.fd-newcase--updated <button data-fd-open>  "Updated since you read it", one per reading (fdUpdatedReads, max 3)
            .fd-newcase__kicker / .fd-newcase__title / .fd-newcase__action
      .fd-purpose        <details>                    5. the preparation chooser (shell-owned open state)
        .fd-prep                                       (only while "Before rounds" is the active purpose) "Presenting tomorrow" (F4)
          .fd-prep__prompt <p> / .fd-prep__syndromes [role=group] button[data-today-prep] ×N / .fd-prep__phases [role=group] button[data-today-prep-phase] ×3
          .fd-prep__card[data-prep-ref][data-prep-phase]   (once a syndrome is picked)
            .fd-prep__title <h3> / .fd-prep__lead <p> / .fd-prep__lines <dl> > .fd-prep__line (dt label, dd attested text) ×N
            .fd-prep__links <ul> > li > .fd-btn.fd-btn--ghost (data-fd-open for a page, href for a query-bearing drill/tool) / .fd-prep__epa <p> (resident build)
        .fd-prepare                                    the Prepare-for-tomorrow line + ghost button (sites shipping the tool)
      .fd-today__exam    <div>                        exam-date nudge: exam path only, until a date is stored
        .fd-today__examtext <p> / .fd-today__examcta <button data-fd-settings>
      .fd-listhead                                     6. "This week"
        .fd-sectionhead / .fd-listhead__count          "N of M done" at the right
      .fd-weekly                                       the week's listening, where it has any (§6)
      .fd-list
        .fd-row ×N                                     flat rows (see Shared)
      .fd-unit           <section aria-labelledby>    7. "On the unit this week" (only where the case tool ships)
        .fd-unit__line   <span aria-hidden>            the vertical thread line
        .fd-unit__body
          .fd-unit__kicker / .fd-unit__title <h2> / .fd-unit__task <p> / .fd-unit__handoff <p>
          .fd-unit__open <a.fd-btn.fd-btn--ghost href="?tool=one-patient-six-weeks.html&week=N">
      .fd-quicktools--pills                            (below 1000px only) after the week
        .fd-quicktool ×5
      .fd-today__record                                (below 1000px only)
        .fd-progresscard <button data-fd-progress>
    .fd-rail                                           8. (≥1000px only)
      .fd-sectionhead "Safety kit"
      .fd-railkit                                      one panel, 3px --fd-danger top rule
        .fd-kitcard    <button> ×5
          .fd-kitcard__title / .fd-kitcard__sub
      .fd-sectionhead "Quick tools"
      .fd-quicktool  <button> ×5                       flat rows
        .fd-quicktool__dot / .fd-quicktool__label
      .fd-progresscard <button data-fd-progress>       "Learning activity & review →"
```

**Today's five (January 2027).** With `state.five` present the same function composes a shorter page, and
everything above is inside its two folds. A browser set to "The week first" (Settings, `cw_home_v1`), the
faculty preview and a build with no question list get the page above, unchanged.

```
.fd-today
  .fd-today__cols
    .fd-today__main
      .fd-today__sub     <p>                          eyebrow "Week 2 of 6 · Friday" (no "Change week" here)
      .fd-five(.is-done) <section aria-labelledby>    the card: .fd-five__title <h1>, .fd-five__line <p>,
                                                      .fd-five__go <button data-fd-open data-fd-five>, .fd-five__note <p>
                                                      done: .fd-five__done <span>, .fd-five__more <button data-five-more>
      .fd-now            (only when the five are done) the Now card, as above
      .fd-homerows
        .fd-alsolist     (only for work broken off)   one .fd-also__row: the set, block or reading to pick up
        .fd-homerow      <button> ×≤3                 "Bring to rounds", "Build my plan" or "Your focus this week"
                                                      (data-fd-progress="plan", fdPlanRow), "Practice an interview"
        .fd-homefold     <details>                    "This week: …" — theme, thread, Continue, new case, list, unit
          summary.fd-homerow[data-today-fold="week"] + .fd-homefold__body
        .fd-homefold     <details>                    "More" — the other Also-today rows, chooser, offline, tools
      .fd-pilot                                       the active-testing note, last; its sentence shows with no "Details" to open
    .fd-rail                                          unchanged
```

Removed from Today (2026-10-04): `.fd-consistency` (D2 — it now opens Learning activity & review,
`fdProgressMarkup`), `.fd-pick` (the daily pick; the Library reaches every library-only read), the
`.fd-quicktools--pills` `order:-1` hoist, the `<!--fd-lead-end-->` splice marker, and the
`.fd-pilot__eyebrow` badge.

| Class | Notes |
|---|---|
| `.fd-now` | THE shell of the Now card, one per Today: `padding:22px 24px 24px`, radius 12, `--fd-surface`, hairline, `border-top:3px solid --fd-teal`, `--fd-shadow-card`. `.fd-now--{kind}` names `fdTodayPrimary`'s winner. The face inside gives up its own border/background/shadow/padding under this ancestor and maps onto four parts: kicker (13/700 teal-deep: `.fd-continue__kicker`, `.fd-setupcta__kicker`, `.fd-due__kicker`, `.fd-lastread__kicker`, the `.fd-resume` `.fd-sectionhead`, `.fd-block__kicker`), title (26px serif: `.fd-continue__title`, `.fd-setupcta__title`, `.fd-due__label`, `.fd-lastread__title`, the resume link's first span), ONE filled teal button (`.fd-continue__cta`, `.fd-setupcta__cta`, `.fd-due__action`, `.fd-lastread__action`, the resume link's last span, `.fd-block .fd-btn--primary`) and a 13px dim meta line. When the whole face is already the control (`.fd-continue`, `.fd-setupcta`, `.fd-due`, `.fd-lastread`, `.fd-resume__link`) the button is a `<span>`: a button inside a button is invalid markup. 21px title and a full-width button ≤640px. |
| `.fd-five`, `.fd-five__title`, `.fd-five__line`, `.fd-five__go`, `.fd-five__note`, `.fd-five__done`, `.fd-five__more` | Today's five (`fdFiveCard`, `fd_today.js`; the set comes from `todays_five.js`). The Now card's shell (hairline, 3px teal top, radius 12, `--fd-shadow-card`) around an `<h1>` (30px), one line at 17px, one filled button (full width and 56px high on a phone, 240px or more from 641px) and a 13px note. `.is-done` drops the teal top and the shadow, sets the title at 21px and puts a ghost "Five more" at the right. `.fd-five__go` shares `.fd-now__cta`'s rule. |
| `.fd-homerows`, `.fd-homerow`, `.fd-homerow__body`, `.fd-homerow__title`, `.fd-homerow__line`, `.fd-homerow__go` | The plain rows under the card (`fdHomeRow`): hairline above, 44px or more, title 15/600 over a 13px dim line, "Open" / "Set" at the right in teal-deep 14/700 (`aria-hidden`: the row is the control). On a fold's `<summary>` the word is "Show" or "Hide", from the stylesheet. |
| `.fd-homefold`, `.fd-homefold__body` | A native `<details>` whose summary is a `.fd-homerow` (`fdHomeFold`). `data-today-fold="week|more"` lets the shell remember which are open for the visit, so a redraw leaves them as they were. |
| `.fd-primary` | Still marks the one device-store face that won; since 2026-10-04 it always travels with `.fd-now` (`class="fd-primary fd-now fd-now--due"`), and carries no chrome of its own. Absent when the lead card (`.fd-continue` / `.fd-setupcta`) is the primary. |
| `.fd-thread`, `.fd-thread__list`, `.fd-thread__step`, `.fd-thread__node`, `.fd-thread__mark`, `.fd-thread__label` | The projected-week thread (`fdThread`): one equal grid column per actual projected week; a 28px mark per week joined by a 2px connector at `top:13px` from centre to centre (teal after a done week, `--fd-line-strong` otherwise). Done = teal fill + ✓, computed from real week-scoped completion (`fdProgressForWeek`), never from the week being past; current = 2px teal ring, 4px `--fd-teal-wash` halo, teal-deep number, `aria-current="step"`; future = control-line ring, dim number. Each node previews that week on Path through `data-fd-tab="path" data-fd-view-week="N"` (the completed Continue card's existing pair) and never sets the week. Labels 12/1.3, capped at the column width or 24ch (14ch on phones); only the current label shows ≤640px. Renders only on a valid projected path. |
| `.fd-today__place`, `.fd-today__sub`, `.fd-today__changeweek`, `.fd-today__h1`, `.fd-today__theme` | The place block. Eyebrow 13/600 mid with the "Change week" text link (teal-deep 700, reopens week setup via the retired pill's `data-fd-change-week` action, so Back and focus restore are unchanged); H1 Source Serif 4 700 at `--fd-font-4xl` (34) / 1.15 / −.01em, `--fd-font-3xl` ≤640px; theme line 15px mid. |
| `.fd-pilot`, `.fd-pilot__title`, `.fd-pilot__details`, `.fd-pilot__more`, `.fd-pilot__copy`, `.fd-pilot__button` | The active-testing line (D1): one row, min-height 44, `--fd-callout` ground, hairline, radius 8, 13px. Title 700 · "Details" disclosure (teal-deep) revealing `.fd-pilot__copy` as a full-width row · "Share feedback" as a text link (`.pgfb-b`, `data-fb-context="Today landing page"`). The sentence is folded, never hidden by a breakpoint. |
| `.fd-also`, `.fd-alsolist`, `.fd-also__row` | "Also today": `.fd-also` is the `<h2>` modifier (margin-top 32); `.fd-alsolist` holds the rows; each `.fd-also__row` is a flat row (`padding:13px 2px`, hairline above) whose `::before` draws the 22px status mark from `data-fd-mark` — `due` (2px olive ring with `data-fd-count`), `progress` (2px teal ring, conic fill from the row's inline `--mark-share`), `ring` (not started), `plus` ("＋" for saved questions). Inside, the faces (`.fd-due`, `.fd-resume`, `.fd-lastread`, `.fd-capture`, `.fd-block`/`.fd-study-planner`, `.fd-continue.is-secondary`) lose their card chrome: title 15/600, meta 13 dim (`order:9`), trailing link 14/700 teal-deep with a 44px target. Row order is the shell's (block · due · resume · read), then the week's own Continue (partly filled mark), then saved questions last. |
| `.fd-listhead__count` | "N of M done" at the right of the week heading (replaces `.fd-listhead__theme`; the theme moved under the H1). |
| `.fd-unit`, `.fd-unit__line`, `.fd-unit__body`, `.fd-unit__kicker`, `.fd-unit__title`, `.fd-unit__task`, `.fd-unit__handoff`, `.fd-unit__open` | "On the unit this week" (`fdUnitWeek` over `fdWeekCaseStep`): a `28px | 1fr` grid with a vertical teal thread line, kicker "On the unit this week · Case Journeys, week N", the case week's title (serif 21), the source tool's compact governance badge, `learnerTask` (15/1.6 mid), the "Carry it to rounds:" callout (3px teal left rule on `--fd-callout`) and a ghost `<a>` "Open case week N" to `?tool=one-patient-six-weeks.html&week=N` — a real link, since a ref-only action drops the query. Every string is verbatim from `longitudinal_case.json`, which `build_deploy.py` inlines read-only as `FD_CASE_ARC` (verified needle, same mechanism as `RETIRED_QB_IDS`) so the section exists at first render and Today's DOM never churns after boot; renders only where the tool ships and the week exists. |
| `.fd-plancard`, `.fd-plancard__body`, `.fd-plancard__kicker`, `.fd-plancard__title`, `.fd-plancard__line`, `.fd-plancard__go` | The door to the formative placement and the plan (`fdPlanCard`, 2027-01-01): one `<button data-fd-progress="plan">` after the Now card and the offline receipt, only with a week set and never in a faculty preview. Hairline card with a 3px teal left rule and a text link, no filled button, so the Now card stays the only primary. `build` invites; `ready` names this week's flagged areas from the live record. The plan page's own `.fd-plannext`, `.fd-planarea` and `.fd-planweek` rules live in `spa_index.html` beside `.hm-*`. |
| `.fd-today__record` | Wrapper for the phone's copy of the `.fd-progresscard` link, under the pills; hidden ≥1000px where the rail carries it. |
| `.fd-continue__cta`, `.fd-setupcta__cta` | The Now card's filled button on the two lead faces, as `aria-hidden` spans (the card is the control; the kicker and title are its name). "Continue →" / "Preview week →" / "Review week →" / "Set rotation week". A demoted Continue (`.is-secondary`) has none and arrows its title instead. |
| `.fd-continue__kicker.is-complete` | Switches teal → terracotta when the week is finished. |
| `.fd-starters`, `.fd-starters__list`, `.fd-starter`, `.fd-starter__body`, `.fd-starter__title`, `.fd-starter__line`, `.fd-starter__go` | First-visit starters (2026-11-09), rendered by `fdTodayStarters` only when no week is set and only for tools in `index.byRef`. One hairline-bordered list on `--fd-surface` (the `.fd-railkit` shape), rows divided by hairlines, 44px minimum height, hover `--fd-callout`. Quiet on purpose: the setup card above keeps the only filled button. With no week set the `.fd-offline` receipt renders AFTER the preparation chooser instead of after the Now card. |
| `.fd-continue__segs` | The week's progress as one `.fd-continue__seg` per activity, `.is-done` filled teal over the `--fd-ring-track` ground from the left (2026-10-01). Replaces the retired `.fd-ring` percentage ring. Decorative (`aria-hidden`): `.fd-continue__count` is the text. On a secondary Continue it still renders; the title drops to 17px. |
| `.fd-railkit` | The rail's Safety kit as ONE panel (2026-10-01): warm surface, hairline border, a 4px `--fd-danger` rule on the left. Its `.fd-kitcard` rows have no border or ground of their own -- hairline dividers between them, `--fd-danger-wash` on hover -- so `.fd-kitcard__sub` ink is gated against `--fd-surface-warm`. The sheet's `.fd-kitrow` is unchanged. |
| `.fd-quicktool` (label) | `fdQuickToolLabel` shows the title before its ` — ` subtitle ("The Interview Room"), and the full title rides on the button as `title` (2026-10-01). |
| `.fd-list` | Flat rows separated by `.fd-row`'s own hairline (gap 0 since 2026-10-04). |
| `.fd-consistency` | Seven-day activity strip (2026-09-02, not in the prototype). Derived at render time by `fdActivityDays` from the timestamps every tool already stores; nothing new is persisted. Since 2026-10-04 (owner decision D2) it renders at the top of **Learning activity & review** (`fdProgressMarkup`), not on Today. |
| `.fd-prep`, `.fd-prep__prompt`, `.fd-prep__syndromes`, `.fd-prep__phases`, `.fd-prep__card`, `.fd-prep__title`, `.fd-prep__lead`, `.fd-prep__lines`, `.fd-prep__line`, `.fd-prep__links`, `.fd-prep__epa` | "Presenting tomorrow" (F4, 2026-10-18; `fdPrepPicker` / `fdPrepCard`, `fd_today.js`), rendered inside the purpose chooser only while *Before rounds* is active: syndrome pills (the topic hubs that carry a `clinicalWorkflow` block and ship on the site, from the build-injected `FD_PRESENTING`, minus any hub whose governance triplet is not `reviewed` — `fdPrepBound`, 2026-11-10: a drifted hub gets no pill and no card), hospital-day pills (Admission · Day 2–3 · presenting · Pre-discharge), then one card with a 3px teal left rule: `h3` "Topic · Phase", the phase's lead, the syndrome's own attested `clinicalWorkflow` / `firstMove` / `ruleOut` lines as `dt`/`dd` (label 12/700 uppercase dim, text 15/1.5), ghost links (guide → `data-fd-open`; Case of the Week → `data-fd-open`; drill / family scenario / tool → real `href`, since the Front Door action drops query parameters; a destination awaiting review carries `.fd-kit__pending` inside the link, as `.fd-newcase` does), and on the resident build the record's EPA codes. Every label is payload data (`presenting_tomorrow.json`); every line is the record's. `presenting_tomorrow.py` fails the build if any syndrome × phase cell renders fewer than 3 items. |
| `.fd-prepare`, `.fd-prepare__title`, `.fd-prepare__copy` | Optional preparation invitation, emitted only for the resolved known tool item — INSIDE the preparation chooser (`fdTodayPurpose`) since 2026-10-04: a hairline-topped line (title in bold, the 5/15-minute sentence, the compact governance badge) plus one `.fd-btn--ghost[data-fd-open]`. No primary rule, durable state or nested scrolling. |
| `.fd-offline` | One in-flow cache receipt after Today's actual primary card, or immediately after the APP's marked primary resource inside its starting-route resources or selected task's Prepare links. The Care entry stays in flow at ≤640px; the five-item dock is unchanged. State classes `.is-checking`, `.is-ready`, `.is-update`, and `.is-not-ready` change border shape/color and surface wash while visible text carries the meaning. It uses the existing warm palette tokens in light and dark themes; all controls meet `--fd-target-touch`. |
| `.fd-today__exam` | Today's exam-date nudge, after the primary action (and the offline availability receipt when present), before the week list. Rendered only on the path that ends in an exam and only until a parseable date is stored (`fdExamDatePrompt`, `fd_state.js`). The date has exactly one home, the settings panel's Pacing field (`.fd-set__date`, `fd_sheet.js`) — this nudge carries no field of its own. `.fd-today__examcta` reopens Settings via the SAME `data-fd-settings` action the gear exposes: a second *trigger* for one action, not a second action. It does not disappear on its own — closing the field's `change` handler only sets `baseStale` (`fd_wire.js`); Today's base render, this nudge included, is rebuilt the next time `absorbStaleBase` finds that flag set, which is exactly when the panel closes (`data-fd-close-sheet` always touches `sheet`, a base-triggering settlement). That render destroys the CTA along with the rest of the stale Today markup, so `restoreInvoker` finds it disconnected and falls back to `equivalentControl` — any live control sharing the same action attribute and value, i.e. the gear — needing no bespoke focus-restore code of its own. (2026-09-26 — previously this duplicated the panel's own `<input type=date>` inline and deliberately avoided `data-fd-settings` for this same reason, before this settle-on-close path was confirmed to cover it.) |
| `.fd-offline__status`, `.fd-offline__detail`, `.fd-offline__scope`, `.fd-offline__checked` | Detailed state, reason, current route, and current-session verification timestamp. `Checked just now` is emitted only for a validated active-worker response. |
| `.fd-offline__inventory` | Counts present and missing eligible reading, tool, shell/navigation, and search-data files. Device-only Reading place/Capture and connection-required media, live services, external links, and email delivery are always separate lines. Only this response subtree is replaced after a cache reply; focused controls are siblings outside it. |
| `.fd-offline__refresh-status` | Stable live text for update-check success/failure or the offline explanation. The existing worker Refresh/Later prompt remains the sole reload decision. |

Task 5 composes device-local activity around the pure Today renderer and reuses the Reader for
internal Progress. These are part of the same shipped class contract:

| Class | Element / notes |
|---|---|
| `.fd-due` | Due-review button; contains `.fd-due__label`, `.fd-due__breakdown`, and `.fd-due__action`. |
| `.fd-due-group` | Wrapper `fdDueRow` emits ONLY when practice-bank (QB#) cards are due beside Daily Review ones (2026-09-24): the `.fd-due` button, then `.fd-due-group__bank`. Daily Review cannot serve QB# cards, so the row keeps its route to `review.html` and the bank's share gets its own control. Without both kinds due the row is the bare `.fd-due` button as before — bank-only dues route that button to `question-bank-practice.html`. Carries no `.fd-due`, so a due-row count still finds one. |
| `.fd-due-group__bank` | Secondary `<button data-fd-open="question-bank-practice.html">` "Practice bank · N due for review →", a SIBLING of `.fd-due` (never nested: a button may not contain one). No `data-fd-dock-source` — it is never Today's primary. N is the shell's QB# servability count, pinned equal to the bank's own "Due for review (N)" by `tests/fd-due-bank-parity.test.mjs`. |
| `.fd-resume` | Session-resume section; `.fd-resume__link` is the query-preserving link. |
| `.fd-resume__block` | Progress line inside `.fd-resume__link` when the capsule came from a timed block ("Block · 1 of 2 done"); the link then carries `resume=1&block=1&n[&cat]` (Phase 2, 2026-09-16). |
| `.fd-block` | Timed block card (2026-09-02, not in the prototype), spliced in with the due row and resume card by `fdTodayLive`. Planner face: `.fd-block__head` (`__kicker`, `__chips` › `__chip(.is-sel)`, `__hint`), `.fd-block__steps` › `__step` (`__dot.is-review/.is-page/.is-qb`, `__title`, `__min`), `.fd-block__actions` (a `.fd-btn--primary` carrying `data-block-start`), or `.fd-block__empty`. Live face adds `.is-live` on the card, `__count`, `__check` on each `__step(.is-done)`, and `__doneline`. Click attributes are `data-block-minutes` / `-start` / `-continue` / `-end`, owned by the shell's auxiliary click handler — deliberately outside the `data-fd-*` controller namespace. Rendered by `fdBlockCard` (`frontdoor/fd_block.js`). |
| ~~`.fd-primary__why`~~ | Retired 2026-10-01 (owner-directed design pass) with `fdTodayWhy`: the page's order already says what the line explained. |
| `.fd-newcase`, `.fd-newcase__kicker`, `.fd-newcase__title`, `.fd-newcase__action` | "New this week · Case of the Week" row (`fdNewCaseRow` over `fdNewCase`, `fd_today.js`): a `<button data-fd-open="<slug>">` Also-today face with a `ring` mark, rendered only from the registry date of the newest edition through the six days after it (local calendar days, `FD_NEWCASE_WINDOW_DAYS`), then gone on its own. Kicker (13/700 dim, `order:-1`, full width), title (15/600), the compact `.fd-kit__pending` mark when the case's manifest governance is still `pending`, trailing "Open →" (14/700 teal-deep, 44px target). The data is `FD_COTW_NEWEST` ({slug, title, date} from `cotw_archive_block.newest`), inlined read-only by `build_deploy.py` and swapped per site by `resident_section.py` — the same registry row the archive index lists as "Newest case". Never the Now card; sits after the week row, before saved questions. |
| `.fd-newcase--updated` | "Updated since you read it" row (`fdUpdatedReadRow` over `fdUpdatedReads`, `fd_today.js`): the same `.fd-newcase` face and `ring` mark, one per reading the learner marked done that an author has since marked `content-updated` and the learner has not reopened (`cw_page_seen_v1`), newest first, at most `FD_UPDATED_READS_MAX` (3). Kicker "Updated since you read it[ · n of N] · YYYY-MM-DD", the reading's index title, the compact `.fd-kit__pending` mark when its governance is pending, trailing "Reread →". The modifier carries no rule of its own in `frontdoor.css`; it exists so a test or a later style can tell the two rows apart. Data: `FD_CONTENT_UPDATES` (`content_updates.py` over the built pages), inlined by `build_deploy.py` and swapped per site by `resident_section.py`. Sits after the Case-of-the-Week row, before saved questions. |
| `.fd-lastread` | "You were reading" row (`fdLastReadRow`, `frontdoor/fd_due.js`): the last opened item when it is an undone read from this week and not already the Continue target. Shares the runtime-row rule with `.fd-due`. Contains `.fd-lastread__kicker` (primary only), `.fd-lastread__title`, `.fd-lastread__action`. |
| `.fd-due__kicker` | "Clear what's due" line, present only when the due row is the primary (`.fd-due.is-primary`). |
| `.fd-freshset` | Ghost `.fd-btn` sibling of a completed-week `.fd-continue` that is primary: "Practice a fresh set →", opens the question bank. |
| ~~`.fd-capture-launch`, `.fd-capture-launch--global`~~ | Retired 2026-10-04. The floating launcher is replaced by the header's standing `.fd-askbtn` ("＋ Ask a question") and the dock's "＋ Ask", both `data-capture-open`. `#fdCaptureMount` stays in the DOM, empty, hidden by `:empty`. |
| `.fd-capture` | Compact Today/On shift follow-up for the oldest open unrouted question only. Contains `.fd-capture__head` with a section heading, `.fd-capture__question` with escaped learner text, `.fd-capture__new` as the **View all N** dialog opener, and `.fd-capture__purpose` with the device-local privacy boundary. If no unrouted question remains, this card is omitted even while routed items remain in Capture. The full inbox, route buttons, Copy questions, Delete, Erase all, and explicit email selection live in the portalled `.cap-sheet` styled by the shell's inline CSS (`.cap-list__row`, `.cap-route`, `.cap-next__done`). The global and dock Capture launchers still open it. |
| `.fd-progresscard` | Internal-Progress entry; contains `.fd-progresscard__title` and `.fd-progresscard__meta`. |
| `.fd-progress-reader` | Reader modifier for the internal Progress surface. |

### Capture email review overlay

The full inbox places an unchecked `.cap-email-select` checkbox beside each open question; its
`#capEmailSelect` button remains disabled until a learner selects at least one. The separate
`.cap-email-backdrop` and `.cap-email-sheet` are portalled under `<body>` above `.cap-sheet`.
While the review dialog is open, the Capture sheet is `inert` and `aria-hidden`; Escape and Tab
are owned by the email dialog's own trap. Closing it clears the checkboxes and all in-memory
recipient, affirmation, digest, and URI state, then focuses the first previously selected
question checkbox in Capture. If that checkbox is unavailable, focus falls back to a still-enabled
invoker or the editor.

| Class | Notes |
|---|---|
| `.cap-email-head`, `.cap-email-count`, `.cap-email-digest` | Heading/close row, selected count, and wrapped, escaped preview. The digest preview uses `textContent`, never learner text in `innerHTML`. |
| `.cap-email-label`, `.cap-email-address`, `.cap-email-hint` | Input and adjacent immutable `@mainehealth.org` text. The suffix has `id="capEmailSuffix"`; the input's `aria-describedby` names the suffix and the validation hint, including when invalid. `input[aria-invalid="true"]` is the inline error state; the hint also states mailbox existence cannot be verified. |
| `.cap-email-affirm`, `.cap-email-status` | Required no-PHI checkbox and live handoff/failure message. Disabled Open draft uses the shared `.cap-btn` style. |
| `.cap-email-fallback` | Revealed after clipboard absence/rejection or a URI too long to open. `[hidden]` wins over the layout rule; its read-only textarea keeps the complete selectable text. |

The email overlay selectors have `cap-*` names and add no `fd-*` or `is-*` classes to the totals above.

⚠ **`.fd-ring` is retired** (2026-10-01): Today's Continue card shows `.fd-continue__segs`
instead. `--fd-ring-pct` survives only on Path's `.fd-timeline__number`, which still needs it set
inline -- it defaults to `0%`, so a ring rendered without it silently shows an empty track.

⚠ **`.fd-quicktool` is the same element in both layouts.** Inside `.fd-quicktools--pills` it becomes
a rounded pill (`.fd-quicktools--pills .fd-quicktool`); inside `.fd-rail` it stays a full-width row.
Emit the identical inner markup for both; only the container class differs.

⚠ **`.fd-pilot` is ONE row at every width** (D1, 2026-10-04): title · Details · Share feedback, the
sentence folded behind the disclosure. Nothing about it is breakpoint-hidden any more; the 390px
`display:none` rule the old banner needed to stay above the fold is gone with it.

⚠ **At 640px and narrower the pill row is ONE sideways-scrolling row** (2026-09-26), placed AFTER the
week since 2026-10-04 (the `order:-1` hoist is gone: the Now card is first after the heading at every
width). Do not let it wrap again: wrapped, five long tool names took 164–207px. The row's padding keeps
a focused pill's outline inside the scroller, which clips on both axes. `tests/fd-today.test.mjs` pins
the rule and `front-door.spec.js` "One Thing First E/E2" measures the primary against the dock top.

⚠ `.fd-today__cols` is the flex wrapper that puts `.fd-today__main` and `.fd-rail` side by side.
Omitting it collapses the rail underneath.

---

## 3a. Patient care resources

```
.fd-care-page
  .fd-care-page__head
    .fd-care-page__source
    h1 / .fd-care-page__intro
    .fd-care-page__provenance
      strong / span
  .fd-care-page__notice               role="note"
    strong / span
  .fd-care-navigator
    .fd-care-navigator__head
      h2 / p
    .fd-care-navigator__choices
      .fd-care-navigator__choice <button> ×6
        .fd-care-navigator__check
        span
      .fd-care-navigator__choice.is-selected [aria-pressed="true"] (is-selected has no rule)
    .fd-visually-hidden role="status" aria-live="polite"
    .fd-care-navigator__result
      .fd-care-navigator__result-head
        h3 / p
      .fd-care-navigator__link <a> primary
        .fd-care-navigator__kicker / __link-title / __link-description
      .fd-care-navigator__alternatives
        .fd-care-navigator__link <a> ×0–2
      .fd-care-navigator__clear <button>
  .fd-care-pack                     + .is-print-ready only with 1–3 choices and governed crisis HTML
    .fd-care-pack__head
      h2 / p
      .fd-care-pack__included           valid governed crisis content only
      .fd-care-pack__crisis-failure      role="alert" in the header when crisis content is missing
    .fd-care-builder <aside>             external launch only; excluded from print
      div / p / .fd-care-builder__link <a>
    .fd-care-pack__workbench
      .fd-care-pack__picker
        .fd-care-pack__choices
          .fd-care-pack__choice <button> ×5
            .fd-care-pack__check
          .fd-care-pack__choice.is-selected [aria-pressed="true"]
        .fd-care-pack__picker-foot
          #fd-care-pack-limit / .fd-care-pack__clear <button>
      .fd-care-pack__sheet
        .fd-care-pack__sheet-head
        .fd-care-pack__resources
          .fd-care-pack__resource ×0–3
            .fd-care-pack__resource-copy
            .fd-care-pack__scan
              .fd-care-pack__qr <svg> | .fd-care-pack__qr-fallback
        .fd-care-pack__empty
        details.fd-care-pack__crisis
          summary / .crisis-block
        .fd-care-pack__provenance
    .fd-care-pack__actions
      p / .fd-care-pack__copy <button> / .fd-care-pack__print <button>
      .fd-care-pack__copy-status [role="status"]
  .fd-care-page__groups
    .fd-care-group ×2                 support / education
      .fd-care-group__head
        h2 / p
      .fd-care-group__list
        .fd-careitem ×2 or ×3
          .fd-carelink <a>            fixed external URL; new tab
            .fd-carelink__mark
            .fd-carelink__copy
              .fd-carelink__title / .fd-carelink__description
          .fd-careitem__actions
            .fd-careitem__qr / .fd-careitem__pack <button>

.fd-care-sharebackdrop
.fd-care-share [role="dialog"]
  .fd-care-share__head
    p / h2 / .fd-care-share__close <button>
  .fd-care-share__body
    p / .fd-care-share__scan
      .fd-care-share__qr or .fd-care-share__qr-fallback
    .fd-care-share__url <a> / .fd-care-share__limit
    .fd-care-share__actions
      .fd-care-share__copy / .fd-care-share__pack <button>
    .fd-care-share__status [role="status"] / .fd-care-share__privacy
```

| Class | Notes |
|---|---|
| `.fd-care-page` | Top-level, shared learner destination rendered by `fd_care.js`; it is navigation, not a completion or attestation item. |
| `.fd-care-page__provenance` | Names the creator and the several-year, personally curated ReConnect database origin without implying that the Clerkship attests the linked apps. |
| `.fd-care-page__notice` | Current-information and no-PHI boundary. The page never appends a query, route state, search text, or patient context to an external URL. |
| `.fd-care-navigator` | Fixed-choice task map between the notice and full resource groups. The groups remain visible as siblings below it; no navigator class participates in completion or attestation. |
| `.fd-care-navigator__choices` | Two columns at wider widths, one column at ≤640px; each native choice button has a 44px minimum target and wrapping text. |
| `.fd-care-navigator__choice.is-selected` | Only the active choice owns `.is-selected` (no rule) and `aria-pressed="true"`; the attribute paints the visible checkmark and inset rule so selection is not color-only. Other choices keep `aria-pressed="false"`. |
| `.fd-care-navigator__result` | Appears only with a selection and has a labeled heading; primary and alternative links use canonical external destinations. It does not own the live announcement because this subtree is replaced after every choice. |
| `.vh-live` (`#careNavigatorStatus`) | Persistent, initially empty shell status beside `#routeStatus`, outside replaceable `#content`. The shell updates its polite, atomic text after a valid Care choice and clears it when the choice or Care surface ends. It keeps the same DOM node through Care re-renders. |
| `.fd-care-navigator__alternatives` | Zero to two secondary links; shares the responsive one-column phone layout. |
| `.fd-care-navigator__clear` | Native button returns to the unselected task map without changing the resource groups. |

| `.fd-care-builder` / `.fd-care-builder__link` | Fixed context-free ReConnect launcher before the local picker, outside the handout sheet. Copy is linked by `aria-describedby`; new-tab link has `noopener noreferrer`, 44px minimum height, wrapping and visible focus. Flex stacks at ≤640px; `@media print` hides it in every state. No selection, QR, storage or analytics hook. |
| `.fd-care-pack__workbench` | Transient two-column builder: a flat choice list beside a paper-like preview, stacking to one column at ≤640px. It accepts only canonical `careResources` records and has no patient fields, route state, storage, analytics, or network request. |
| `.fd-care-pack__choice.is-selected` | The active choice pairs `.is-selected` with `aria-pressed="true"`; its visible check and inset rule keep selection non-color-only. A fourth unselected choice disables until one of the three is removed. |
| `.fd-care-share__qr` / `.fd-care-share__qr-fallback` | The drawer renders the local SVG in the QR wrapper; the fallback replaces it with text when local QR generation is unavailable. Neither branch makes a network request. |
| `.fd-care-share__limit` | Visible explanation tied to a disabled drawer toggle when all three handout slots are already used. |
| `.fd-care-pack.is-print-ready` | Added only when one to three canonical resources and the governed crisis block are both present. Every handout-only print selector, including shell hiding, requires this class. Native Print on an invalid pack retains the ordinary Care page and hides the empty or crisis-free preview sheet. |
| `.fd-care-pack__sheet` | The paper preview. It becomes the isolated printable handout only in `.is-print-ready` state; invalid native Print hides the sheet. A ready handout contains one to three exact canonical links with locally generated QR SVGs. |
| `.fd-care-pack__crisis` | Owns the exact build-injected crisis block derived from `crisis_resources.json`. It is collapsed on screen and forced fully visible on a ready handout. Missing governed HTML renders `.fd-care-pack__crisis-failure` in the ordinary Care header and disables Print; the renderer never invents contacts. |
| `.fd-care-pack__actions` | States that choices stay on screen only. “Copy selected links” is enabled with one to three valid resources and copies only curated titles plus exact canonical URLs. Print additionally requires the governed crisis block. |
| `.fd-care-page__groups` | Two-column shelf at larger widths and one column at ≤640px. The support shelf holds Resource Finder and Recovery Meeting Calendar; education holds the patient library, Podcast Navigator, and Relational Bibliotherapy book shelf. |
| `.fd-care-entry` | In-flow Care route button near the top of APP On shift at ≤640px, hidden on wider screens where the Care tab is visible. **Today no longer emits it** (2026-09-26): the header `.fd-carebtn` (2026-09-24) is Today's phone route to Care and the Care tab its wide route, so the row was a duplicate that pushed the primary toward the dock. `fd-today.test.mjs` asserts Today's markup carries none; APP's must stay (`app-pathway`). The fixed phone dock remains five items. |
| `.fd-carelink` | Static external anchor with an explicit new-tab mark and visible title/description. Its sibling actions never wrap patient context into the destination. |
| `.fd-careitem__actions` | Touch-sized “Show QR” and handout-toggle buttons for each canonical resource. The handout control shares the transient `carePackIds` state and disables an unselected fourth item at the limit. |
| `.fd-care-share` | Transient accessible QR dialog, rendered in the overlay mount and bottom-docked at ≤640px. It shows one locally generated QR, description, exact canonical URL, Copy link, and the shared handout toggle; it adds no patient fields, storage, analytics, or network request. |
| `.fd-care-sharebackdrop` | Separate fixed backdrop. Click closes the Quick Share dialog; Escape and the close button use the same controller action. |


### 3a-i. Community directory search and the aftercare packet

Added with the packet (PR B). The search panel (`fd_care_search.js`) was not inventoried when it shipped;
the packet hooks into it, so both are recorded here. Everything marked **(packet)** renders only while
`FD_CARE_PACKET_ENABLED` is true; with the gate off the markup is exactly the search panel without those nodes.

```
.fd-care-search [data-care-directory]
  .fd-care-search__head / form.fd-care-search__form / .fd-care-search__privacy / __notice
  [data-care-directory-results]                       the ONLY node repainted while typing
    h3.fd-care-search__count#fd-care-directory-count   tabindex=-1; focus target after paging
    .fd-care-search__bulk role="group"                 (packet) Add from this page / Add from all results, with capacity descriptions
    ol.fd-care-search__list
      li.fd-care-search__result
        article[.is-packed]                            (packet) is-packed adds the left rule
          p.fd-care-search__meta                       (packet) + span.fd-care-search__packed "In packet"
          .fd-care-search__actions
            a (Call / Text) / a (Website)
            button.fd-care-search__pack                (packet) aria-pressed, action label "Add to packet" / "Remove from packet"
            OR p.fd-care-search__ineligible [data-fd-care-packet-ineligible=CODE]   (packet) plain text where the button would be:
                                                       "Can’t be added to the packet: <reason>" — not focusable, not a disabled button
    nav.fd-care-search__pages
  .fd-care-search__tray [data-fd-care-packet-tray]     (packet) AFTER the results mount; never repainted by typing
    section.fd-care-packet
      header.fd-care-packet__head
        h3#fd-care-packet-title (tabindex=-1) + span.fd-care-packet__count
        p.fd-care-packet__hint                         at 9+ ("Eight or fewer…") and at 12 ("full at 12")
      [data-fd-care-packet-starter-panel]              only when a starter list is configured
        button[data-fd-care-packet-starter] + p.fd-care-packet__hint[data-fd-care-packet-starter-note]
      p.fd-care-packet__empty                          or:
      section.fd-care-packet__group > h4 + ol.fd-care-packet__list
        li.fd-care-packet__item [data-fd-care-packet-item]
          .fd-care-packet__name / [span.fd-care-packet__why [data-fd-care-packet-ineligible]] / .fd-care-packet__btns > up / down / Remove <button>
      button.fd-care-packet__clear                     whenever ANY state is saved (listings, a unit, a profile, Final, a page switch)
      p.fd-care-packet__hint [data-fd-care-packet-reminder]    nonblocking sharing/privacy reminder; no confirmation controls
      button.fd-care-packet__preview-toggle            only for a non-empty packet
      .fd-care-packet__card > button.fd-care-packet__cardbtn [data-fd-care-packet-card-print] + p.fd-care-packet__note [data-fd-care-packet-card-note]
                                                       the wallet card is its OWN one-sided print, available with no listings
```

| Class | Notes |
|---|---|
| `.fd-care-search__pack` | The label never changes ("Add to packet"), so the accessible name always contains the visible text (WCAG 2.5.3). State is `aria-pressed`, the `✓` painted by `::before`, and the `In packet` tag on the card, so it is never colour alone. Disabled only when the packet is full and this listing is not in it. |
| `.fd-care-search__bulk` | Sits in the results bar above the list. "All" means every match across pages, not the visible five. Both buttons disable when the packet is full or nothing new would be added. |
| `.fd-care-search__result article.is-packed` | 3px olive left rule; `padding-left` compensates so text does not shift on toggle. |
| `.fd-care-search__tray` | Outside the results mount on purpose: typing repaints only results, so tray focus is never lost. |
| `.fd-care-packet__item` | Wraps at phone width; the up/down/Remove buttons keep the 44px target (`.fd-care-search button`). Moving swaps within a category only, because the printed pages group by category. |
| `[data-fd-care-packet-starter-panel]` | Explicit "Load Sanford starter" action. The note is its accessible description and explains any disabled state. Loading is atomic: all configured resources must be currently available, eligible and fit the packet. Existing resource order, page choices and copy mode stay intact; typed details or another unit prevent replacement. Success loads the current Sanford profile, remembers only its ID, opens the preview and moves focus to its heading. Approval is still checked independently. No automatic printing or new storage key. The controls are patched in place when only their availability changes. |
| `[data-fd-care-packet-addon]` | Optional Sanford group after the starter: native "Add transport" and "Add housing help" buttons with separate accessible description notes. Uses existing packet button and hint styles; no new CSS classes. Each explicit action adds its complete current bundle or explains why it cannot: all rows must be present, eligible, within their directory review date, and fit the packet. Preserves resource order, copy/page choices, saved and typed unit details, and device preference. Repeated clicks deduplicate. Success opens the preview and focuses its heading, with a fresh independent approval check for any selected unit; it never loads a unit or prints automatically. Availability is patched in place. |
| `.fd-care-packet__check` | Shared by the preview's copy-mode radios, page switches and separate planned-call confirmations. The 44px target is the whole `<label>` row; its input is 24px (the WCAG 2.5.8 minimum, so a fixed bar scrolled over it cannot leave an undersized target). The four general print-review confirmations were retired by the [October 16 decision](../../plans/2026-10-16-care-packet-streamlined-print.md); this shared control style remains. |
| `.fd-care-packet__hint[data-fd-care-packet-reminder]` | Plain, nonblocking text: “Check these resources with the patient before sharing. Do not enter patient-identifying information.” It stores no confirmation and makes no review-complete claim. Print and Copy remain in the preview beside the reason an actual output requirement is unmet. The preview button's `aria-expanded` is patched in place so an existing control is not replaced while the user is tabbing. |
| `.fd-care-packet__preview-toggle` | "Preview and print", shown only for a non-empty packet. A disclosure: constant label, `aria-expanded`, `aria-controls="fd-care-packet-preview"` (a region that is always rendered, `hidden` when closed). Never a dialog. |

---

### 3a-ii. The packet preview and the printable sheet

Added with the print PR. Everything here renders only while `FD_CARE_PACKET_ENABLED` is true.

```
.fd-care-search__preview#fd-care-packet-preview [data-fd-care-packet-preview] [hidden when closed]   after the tray
  h3.fd-care-packet-preview__title#fd-care-packet-preview-title (tabindex=-1)
  [data-fd-care-packet-controls]                       rendered once per opening, then PATCHED IN PLACE
    fieldset.fd-care-packet-preview__mode > legend "Copy to print" + 2 × label.fd-care-packet__check (input[type=radio]) + p.__hint [data-fd-care-packet-modenote]
    fieldset.fd-care-packet-preview__pages > legend "Pages to include" + p.__always + label.fd-care-packet__check × N (checkbox)
    .fd-care-packet-preview__profile [data-fd-care-packet-profile]   unit choice and current approval status
      label + .fd-care-packet-preview__profilerow > select [data-fd-care-packet-profile-select] + button [data-fd-care-packet-profile-load]
      (or p.__hint [data-fd-care-packet-profile-none]) + p.__hint [data-fd-care-packet-profile-status]
      p.__hint [data-fd-care-packet-profile-memory] + button [data-fd-care-packet-profile-forget][hidden when no remembered ID is present]
      button [data-fd-care-packet-profile-unlink][hidden when no profile is loaded]
    .fd-care-packet-preview__unit > .fd-care-packet-preview__field × 2 (label + input[readonly when a profile is loaded] + p.__error)  + p.__hint + p.__hint [data-fd-care-packet-readback]
    p.fd-care-packet-preview__reason#fd-care-packet-reason (tabindex=-1)
    .fd-care-packet-preview__actions > button.fd-care-packet__print + button.fd-care-packet__copy *(no rule)*
    p.__summary / p.__hint [data-fd-care-packet-hint] / [data-fd-care-packet-fallback] > label + textarea
                                                       the fallback is cleared by any change
  .fd-care-packet-preview__sheet [data-fd-care-packet-pages]    repainted ~200 ms after typing stops
    p.__stale [data-fd-care-packet-stale]              the directory copy is more than a week old
    ul.__withheld                                      what was left off the paper, and why (a note or dose, or a crisis number)
    details.__addresses > summary + ul > li (b + span.__url)   the full address behind each QR code; OUTSIDE the sheet
    then EITHER p.__fail (the sheet was refused) OR .fd-packet-sheet.fd-packet-sheet--screen > article.fd-packet-page × N
    (the notices above render together with the sheet, in that order)
body > #fdPacketPrint.fd-packet-sheet.fd-packet-sheet--paper                       built for one print, removed with it
                                                   (or a single p.fd-packet-notice: Ctrl+P without a current authorized print action, or with a field still being typed)
body > .fd-packet-measurewrap > .fd-packet-sheet--paper > article.fd-packet-page   the hidden measuring box
article.fd-packet-page [data-fd-packet-page] aria-label="Page n of N"
  .fd-packet-band[.is-empty]  ·  .fd-packet-body > UNITS  ·  footer.fd-packet-foot
UNITS (each is ONE root element, spaced by its own padding-bottom):
  header.fd-packet-head > .fd-packet-head__box (p.fd-packet-org [only when an approved org or a unit name is set] + h1.fd-packet-title + p.fd-packet-draft [data-fd-packet-draft]) · section.fd-packet-ins.fd-packet-intro
  section.fd-packet-crisis *(no rule)* > .fd-packet-crisis__box
  section.fd-packet-ins (h2.__title on the first part only) · div.fd-packet-sechead > h2.fd-packet-sec · p.fd-packet-cat
  section.fd-packet-res (span.fd-packet-box[.is-blank] + .__main + .fd-packet-qr; h3.__name) · div.fd-packet-tipwrap > p.fd-packet-tip
body > #fdPacketPrint (the wallet card, its own print) > article.fd-packet-page.fd-packet-cardsheet [data-fd-packet-page]
  h1.fd-packet-vh · .fd-packet-cardpair > section.fd-packet-card [data-fd-packet-card=crisis] (h2.__title + ul.__lines > li) + section.fd-packet-card [data-fd-packet-card=mine] (h2.__title + .fd-packet-card__rows > .fd-packet-card__row × n (span + i + i))
  p.fd-packet-cardsheet__note
```

| Class | Notes |
|---|---|
| `.fd-care-packet-preview__*` | Controls are **never replaced** after the first paint: a `change` event fires when a field loses focus, before focus moves, so replacing the Print button then drops keyboard focus and loses the click. The controller sets `disabled`, text and `aria-invalid` on the existing nodes. Native `disabled` is kept (fails closed). An invalid field is marked by weight, a heavier border and a ⚠ glyph, never red: red means safety. |
| `.fd-care-search__preview` | Hidden in print **always**, so Ctrl+P cannot bypass the current profile-approval, content and layout checks or print a stale preview. Only the separately staged packet is printable. |
| `.fd-packet-sheet` | Ink only: `Canvas`/`CanvasText`, borders and weight, `color-scheme:light`. No `GrayText` (3.95:1 on Canvas, and "disabled" in forced colours). No hex, rgb or hsl (the stylesheet's zero-literal gate), no tint (it vanishes on a monochrome ward printer or without background graphics). |
| `.fd-packet-page` | Reflows on screen (`width:100%`, `max-width:8.5in`). On paper (`--paper`) it is `min-height:11in`, **never `height`**: a fixed-height box silently drops overflowing text from the PDF while the page count stays the same, whereas `min-height` spills to an extra sheet that a test can see. Nothing on a page clips (only `overflow-x:clip` as a backstop); every feed field has `overflow-wrap:anywhere`. |
| `.fd-packet-body > *` | A unit spaces itself with `padding-bottom`, because the measurer reads boxes and margins are not in a box. Anything bordered is an INNER element: `.fd-packet-head__box`, `.fd-packet-crisis__box`, and the plain wrappers `.fd-packet-sechead` and `.fd-packet-tipwrap` around the section rule and the tick-box tip. A unit root carries no outer margin; the reset is `:where()` (specificity 0) so the spacing rules after it win. Three units override the default 16px: the section head and the tip (10px, they sit in a keep-together chain) and the category label (6px). A sibling selector may style the inside of ONE unit; no rule may depend on a neighbouring unit, because the measurer reads each unit alone. |
| `.fd-packet-band` | Ink only (rules above and below). The slot is reserved in Final too (`.is-empty`) so the two modes lay out alike. |
| `.fd-packet-res` | Three explicit columns: the tick box (1), the text (2), the QR code (3), so placement never depends on the box being in the grid. The tick box column is reserved in Final too (`.fd-packet-box.is-blank`, `visibility:hidden`); on screen it is `display:none`. At 640px and below the QR code drops under the text. |
| `.fd-packet-table` | Carries explicit ARIA table roles because the narrow-screen layout (640px and below, **screen only**) changes the cells' `display` and stacks each row; some engines read that as "not a table". The measuring host and the paper keep the fixed three-column table. |
| `.fd-care-packet-preview__stale`, `__addresses`, `__url` | The preview-only notices. They are outside the sheet, so they never change a page count or a printed byte. The old-copy notice is a left rule and bold text, not a colour. |
| `.fd-packet-qr` | 0.9in square, `shape-rendering:crispEdges`; omitted by the sheet above 49 modules. |
| `.fd-packet-card` | ID-1 sized (3.375in, min-height 2.125in), two on one single-sided Letter page, each inside its own dashed cut line. The wallet card is NOT a page of the packet: it prints by itself from its own tray button, so a duplex packet is never cut up. A panel's size is a floor; its CONTENT must fit with headroom under a wide face (194.5px of 204 on the crisis panel measured in the default, Verdana and Arial faces). Every crisis line is two lines (the number over the governed name), so a sixth line or any wrap no longer fits; the validator caps the card at five lines and the browser spec asserts no wrap. |
| `.fd-packet-sheet` fonts | Arial / Liberation Sans for text and Times / Liberation Serif for titles: metric-compatible pairs, so the Mac, the ward's Windows machines and the Ubuntu CI runner wrap the same text alike. Georgia and system-ui differed per machine, and a page count measured on one was not true on another. |
| `.fd-packet-draft` | The paper's missing-contact line, in ink (bold with a rule above), never colour. Printed only when no unit phone is filled in; a typed number prints with no such line. |
| `.fd-care-search__ineligible`, `.fd-care-packet__why` | Plain text, not a button and not focusable: a listing the packet cannot carry (a crisis-category service, one that lists a crisis line number, or one with no working phone or website) says why where the button would be, or beside its name in the tray with Remove still available. Never colour alone. |
| `.fd-care-packet-preview__profile` | A native `<select>` and a "Load profile" button; changing the select alone never loads a profile. Loading remembers only its raw ID in `cw_care_unit_profile_v1` localStorage for this browser and site. A new controller may restore that ID once from the current usable profiles, only when the existing tab's packet has no profile or typed unit details. It never restores approval. The select keeps the 44px target. While a profile is loaded the name and phone are `readonly` (dashed border); "Use my own details instead" removes the remembered preference and unlinks the current profile. Typed details are never treated as confirmed. |
| `.fd-care-packet-preview__hint[data-fd-care-packet-profile-memory]` | Plain storage-status text, separate from approval status. Unreadable preferences are ignored; failed writes or removal show a truthful hint rather than claiming success. "Forget this unit" removes the remembered preference without changing the current packet. Both controls are patched in place so focus survives a status change. Clear packet keeps the preference for a later visit, without restoring it in the same controller. See the [remembered-unit decision](../../plans/2026-10-16-care-packet-remember-unit.md). |
| `#fdPacketPrint` | `display:none` on screen; shown only by `@media print` while `body.fd-packet-printing` is present. A leftover cannot hide the app. The print rules are appended at the END of the stylesheet because the older pack's print-isolation pin slices from the first `@media print` to the end of the file. |
| `.fd-packet-measurewrap` | Zero-sized and clipped, `visibility:hidden`, removed in the same task as it is read: screen readers never see a second copy, and it adds no horizontal scroll. |

---

## 4. Path

```
.fd-path
  .fd-path__h1
  .fd-path__intro
  nav.fd-pathroute
    svg.fd-pathroute__curve[aria-hidden="true"]
      path.fd-pathroute__connector
    .fd-pathroute__weeks.fd-pathroute__weeks--{4|6}  [role="tablist"]
      button.fd-timeline__row  [role="tab"] ×4 or ×6
        .fd-timeline__gutter
          .fd-dot
          .fd-timeline__line
        .fd-timeline__body
          .fd-timeline__n
          .fd-timeline__number          (ring via inline --fd-ring-pct)
          .fd-timeline__title
          .fd-timeline__theme
          .fd-timeline__status        (current and/or complete only)
        .fd-timeline__count
  .fd-path__cols
    .fd-detail
      .fd-detail__head
        .fd-eyebrow / .fd-detail__here
      .fd-detail__h2
      .fd-detail__practice
        .fd-feedback                   (data-driven paths only, not the six-week path)
          button.fd-btn.fd-btn--ghost.fd-feedback__open   ("Log what they said"; no note open)
          p.fd-feedback__status[role="status"]            (after a save or delete, that week only)
          label.fd-feedback__label + textarea.fd-feedback__text#fdFeedbackText   (note open)
          p.fd-feedback__hint#fdFeedbackHint
          p.fd-feedback__error[role="alert"]              (the device refused the save)
          .fd-feedback__hold[role="alert"]                (possible patient detail: Edit / confirm)
          .fd-feedback__acts                              (Cancel / Save note, or Edit / confirm)
          p.fd-feedback__h + ul.fd-feedback__list
            li.fd-feedback__item ×N
              .fd-feedback__day / .fd-feedback__note / button.fd-feedback__delete
      .fd-detail__list
        .fd-row.is-compact ×N
      .fd-btn.fd-btn--accent           ("Set as my week")
```

| Class | Notes |
|---|---|
| `.fd-pathroute__connector` | One decorative, neutral stroke, generated by `fdPathConnectorD(n)` so it passes through every stop centre; `vector-effect:non-scaling-stroke`. It never gains selected, current, complete, or progress state. |
| `.fd-pathroute__weeks--4` / `--6` | Matches the audience-projected canonical week count. |
| `.fd-timeline__row.is-sel` | Selected week: `--fd-selected` background, double-ring number, `aria-selected="true"`, and the only `tabindex="0"`. |
| `.fd-timeline__number` | The stop's numeral inside a per-week progress ring: a conic-gradient driven by the inline `--fd-ring-pct` (that week's saved progress only, never week order). No `stroke-dasharray` anywhere on Path. |
| `.fd-dot.is-done` | Filled success; on the desktop route it is the check badge at the node's lower right, and other dots are hidden there. |
| `.fd-dot.is-current` | Phone rail only; the desktop route states current with the flag. |
| `.fd-timeline__status` | Visible non-colour state text: Current, Complete, or Complete · Current. On `[aria-current=step]` it is the terracotta flag above the node at ≥1000px, inline below that. |
| `.fd-timeline__theme` | Canonical curriculum theme; shown on every stop. |
| `.fd-detail__here` | "you are here" pill. |
| `.fd-feedback` | The learner's private supervisor-feedback notes for the viewed week (`cw_feedback_v1`, device only). Never progress, never exported, never an assessment. |
| `.fd-feedback__text` | Type size is `max(var(--fd-font-base),1rem)`: iOS Safari zooms the page into any field under 16px when it takes focus. |
| `.fd-feedback__hold` | Same fail-closed interstitial as the ward capture: the shell's `capRisky` decides, and an unwired screen holds every note. |
| `.fd-feedback__delete` | Keeps the 44px touch target in both directions; its accessible name carries the note's date. |

⚠ The open note is visit-only (`feedbackDraft`): leaving Path, opening a resource or choosing another
week closes it. Its text is kept on the controller as it is typed, so a repaint never empties the field.

⚠ The route is a roving tab set. Arrow Left/Right/Up/Down wraps, Home/End jump to the audience's
real endpoints, and the rebuilt selected control regains focus with `preventScroll`. Keep
`data-fd-view-week`, `role="tab"`, `aria-selected`, `aria-controls`, and the detail panel's
`aria-labelledby` paired when changing markup.

⚠ Selected, current, and completed are separate states. `is-sel` follows transient `viewWeek`;
`aria-current="step"`, `.is-current`, and “Current” follow the actual `week`; `.is-done` and
“Complete” follow the saved activity result. The neutral connector never derives from any of them.

⚠ `--fd-path-band`, `--fd-path-y-low` and `--fd-path-y-high` on `.fd-pathroute` duplicate `FD_PATH_BAND` /
`FD_PATH_Y_LOW` / `FD_PATH_Y_HIGH` in fd_path.js — change both (pinned by `fd-path-route.test.mjs`). Row
centres must stay at `(i+0.5)/n`: keep `.fd-pathroute__weeks` at `gap:0` and space rows with margin,
never gap. Rows are never translated; only `.fd-timeline__number` moves, inside the fixed band, so
every stop's labels share one baseline (`front-door.spec.js` measures both).
Hover and `is-sel` washes are `linear-gradient(transparent var(--fd-path-band), …)` so they start
below the road — an opaque row background would hide the road across that column and make it
appear to change with selection. The current flag sits above the node only at ≥1000px; below
the lg breakpoint it drops into the label flow (a nowrap "Complete · Current" covered the next
stop at 660px). `@media (forced-colors:active)` outlines every node in `CanvasText` on `Canvas`
and marks `is-sel` with `Highlight` — the ring is a background image and vanishes there.

⚠ At `max-width:640px` the SVG curve is hidden and `.fd-pathroute__weeks::before` becomes the
vertical rail. The theme must remain inside its node—do not move it exclusively into the detail
panel.

⚠ `.fd-timeline__row:last-child .fd-timeline__line` is `display:none`. **Always emit
`.fd-timeline__line` on every row**, including the last — do not conditionally omit it. The
legacy selector handles the final connector and the phone route retains the complete row shape.

⚠ `.fd-detail .fd-row.is-compact` — compact rows regain a 1px border **only inside `.fd-detail`**.
A compact row used elsewhere is borderless.

---

## 5. Library

One-thread redesign, Phase 2 (2026-10-04; spec `docs/superpowers/specs/one-thread-handoff/README.md`
section 2). The view switch uses two shrinkable grid tracks, bounded by the container; labels and counts may wrap under wider fallback fonts while retaining touch targets. Practice recommendations retain each source tool's review badge.
Essentials and Everything are two views of ONE Library and render through one shell
(fd_library.js `fdLibraryShell`). The Essentials root carries the `.fd-kit` modifier; Everything is
the bare `.fd-library`.

```
.fd-library[.fd-kit]
  .fd-library__head
    .fd-library__h1                      ("Library", 34px serif)
    .fd-library__lede                    (one 15px sentence)
  .fd-library__controls
    nav.fd-library__views                (segmented control, aria-label="Library views")
      button.fd-library__view[data-fd-library-view][aria-pressed] ×2   + .is-active
        .fd-library__view-count          (" · N", live totals, never filtered)
    .fd-library__filter [role=search]
      <svg>
      input.fd-library__filter-input[data-fd-library-filter]
      button.fd-library__filter-clear[data-fd-library-filter-clear]   (only with a query)
      .fd-kbd.fd-library__filter-key     ("/", desktop only, only without a query)
  .fd-library__body                      + .has-preview (Essentials with a previewed item)
    p.fd-library__status [role=status]   (13px dim line; visually hidden at ≤640px without a query)
    .fd-library__filters                 (one scrolling row below 1000px; display:contents on desktop)
      .fd-library__tasks [role=group]    (Library tasks: All / Interview / Rounds)
        button.fd-library__task[data-fd-library-task][aria-pressed] ×3 + .is-active
      nav.fd-kit__index                  (aria-label="Essentials sections" | "Catalogue sections")
        .fd-kit__index-track
          button.fd-kit__index-item[data-fd-kit-section][aria-pressed] ×N   + .is-active
            span / .fd-kit__index-count
    .fd-kit__readings
      .fd-kit__review                    (only with pending readings; compact olive notice)
        details > summary "Faculty re-review · N of M readings" + p
                                         (44px target; expanded text explains changed/awaiting-review state)
      details.fd-kit__group[open] ×N
        summary
          .fd-kit__group-name / .fd-kit__group-count ("· N") / .fd-kit__chevron
        h3.fd-kit__subhead ×G            (Everything, columns with curriculum `groups` only) "Name" + .fd-kit__subcount (" · n"); plain heading, never disclosure
        .fd-kit__item ×N                 + .is-selected (the previewed row, Essentials)
          button.fd-kit__reading[data-fd-open]      (Essentials)  |  button.fd-collink[data-fd-open]  (Everything)
            .fd-kit__titlerow
              .fd-kit__safety [role=img aria-label="Safety"]   (kit pages and acute-safety tools)
              .fd-kit__title (serif 19)                        |  .fd-collink__label (Inter 600 16)
              .fd-chip.is-tool ("tool" | "reference")          (tools only)
              .fd-chip.is-card ("card") | .fd-chip.is-module ("module")   (Everything only; pg_ / exp_ readings; a guide carries none)
              governanceBadge(item.governance)                 (full badge, verbatim, when pending)
            .fd-kit__summary             (reading summary verbatim; tool hint verbatim, summary fallback; Everything: hint only)
            .fd-kit__meta                ("Reading|Tool|Reference · N min · Safety kit · Week N · Case week N")
          button.fd-kit__peek[data-fd-kit-tool][aria-pressed]  (Essentials only; desktop only)
      .fd-library__footer                (with a query and matches)
        button.fd-library__searchlink[data-fd-search][data-fd-search-query]
      .fd-library__empty                 (with a query and no matches; replaces the groups)
        .fd-library__empty-h / .fd-library__empty-p
        .fd-library__empty-actions
          .fd-btn.fd-btn--primary[data-fd-search][data-fd-search-query]  "Search the library"
          .fd-btn.fd-btn--ghost[data-fd-library-filter-clear]            "Clear filter"
        .fd-library__empty-note
      .fd-kit__teaching                  (Essentials, All/Tools, no query — external teaching companion)
        h3 / .fd-teachinglink <a> (.fd-teachinglink__title / .fd-teachinglink__description) / .fd-teachinglink__note
    aside.fd-kit__tool-preview#fd-kit-tool-preview [aria-label=Preview]   (Essentials, desktop only)
      .fd-kit__preview-kicker / .fd-kit__preview-title / .fd-kit__preview-summary
      .fd-kit__preview-h "Where it is used" + ul.fd-kit__preview-list
      .fd-kit__preview-h "Practice with" + p.fd-kit__preview-practice ×N
      .fd-kit__preview-status [.fd-kit__preview-attested]   (badge verbatim | "✓ faculty-attested")
      .fd-btn.fd-btn--primary.fd-kit__preview-open[data-fd-open]   ("Open reading" | "Open tool")
      .fd-kit__preview-note
```

Layout. Below 1000px `.fd-library__body` is one column: `.fd-library__filters` is one horizontally
scrolling row of 44px pill chips (Interview and Rounds, a hairline, then the sections), the preview
pane and every `.fd-kit__peek` are `display:none`. At 1000px and wider `.fd-library__filters`
dissolves (`display:contents`): tasks take the first line, the status the second, and below them
the body is `200px | minmax(0,1fr)`
(index sidebar of 9×12 rows, active row on teal-wash), or `200px | 1fr | 320px` with
`.has-preview`, which also shows the pane and the per-row Preview control. `.fd-kit__item.is-selected`
is styled only inside `.has-preview`. The row itself (`data-fd-open`) opens the page at every width;
the Preview control (`data-fd-kit-tool`) only changes the pane. No row animation: the list repaints on
every keystroke of the filter.

Phone (≤640px, 2026-12-25): one search, one filter row, short rows. The header's Search is the one
visible search field. `.fd-library__filter` is parked off screen at full size, like a skip link, and
returns when focused ("/" or Tab) or while it holds a query. `.fd-library__status` is clipped until
there is a query. Neither leaves the accessibility tree.
`.fd-library__lede` is hidden, rows show title, marks and meta, `.fd-kit__summary` shows only when it
holds a `<mark>`, `.fd-chip.is-tool` is hidden because the meta names the kind, and Details and Pin
share the row's line. Review badges and the re-review notice are unchanged.

State. Section (`kitSection`), filter (`libraryFilter`) and preview (`kitToolPreview`) are controller
memory only (fd_wire.js): never persisted, never in the URL. Section and filter ride on the Library's
history entry via `history.replaceState` so Back/Forward restore them (owner decision D3); a reload
resets them. The preview is not in history. `/` focuses the filter in the Library; ⌘K still opens Search.

Strings. Status: "Showing all N Essentials items." / "Showing all N pages." / "Showing N readings in
X." / "Showing N pages in X." / "Showing N readings for this week." / "Showing N tools."; with a query
"N of M items|pages match “q”." or "No titles match “q”.". The review banner, summaries, hints and
badges are byte-identical to their sources; `<mark>` wraps the matched run without changing it.

| Class | Notes |
|---|---|
| `.fd-library__titlebar` / `.fd-library__continuity` | The Library heading and “On this device” shortcut share one flex row. The shortcut has a 44px minimum target and scrolls/focuses the continuation heading below the catalogue. It adds no block before the first reading. |
| `.fd-library__pin` | A separate 44px Pin/Unpin control in canonical tool rows; pressed state uses teal wash. It never replaces the direct title opener, Details, or desktop Preview. |
| `.fd-continuity` / `.fd-continuity__title` / `.fd-continuity__intro` | A hairline-separated device continuation area after the complete Library grid in both views. The named heading uses 600-weight Source Serif 4 with Georgia fallback, accepts programmatic focus, and has a top scroll margin. The copy distinguishes saved places and pins from the active filters. |
| `.fd-continuity__columns` / `.fd-continuity__group` | Two responsive groups: up to three unfinished saved readings and up to five pinned tools. Columns collapse to one on phones; the existing catalogue counts and selected preview exclude this separate area. |
| `.fd-continuity__row` / `.fd-continuity__open` / `.fd-continuity__remove` / `.fd-continuity__clear` | Flex rows with wrapping title openers and 44px Remove/Unpin/Clear controls. Governance badges stay verbatim and wrap within the open button. Forgetting saved places preserves completion. |
| `.fd-continuity__notice` | Polite live status for successful changes, a full pin list, or unavailable storage. A failed mutation never claims a saved change. |
| `.fd-library__views` | Re-valued (was a row of ghost buttons): `inline-grid 2 cols; padding:3px; radius 10` on `--fd-chip`; the active option lifts onto `--fd-surface` with a 1px/3px shadow, teal-deep 700. |
| `.fd-library__filter` | The bordered box is the control (`flex:1 1 320px; min-height:44px; 1.5px --fd-line-strong; radius 10`); the input inside is borderless and `:focus-within` paints the ring on the box. |
| `.fd-library__tasks` / `.fd-library__task` | Task buttons with 44px touch targets: a wrapping line on desktop, the start of `.fd-library__filters` below 1000px, where the label and All are hidden because a pressed task releases on a second tap. All preserves the full view; Interview and Rounds intersect the selected section and title filter. Task results use curated order, with Suicide Risk & Safety first in Interview; Rounds selects the audience’s formulation guide. Counts and the desktop preview follow the final visible results. Task state is visit-only and rides the Library history entry for Open/Back; reload resets it. |
| `.fd-library__status` | Replaces the visually-hidden status paragraph: visible 13px `--fd-text-dim`, still `role="status" aria-live="polite"`. At ≤640px it is clipped until the list holds a query, because the view, section and group counts already say the same thing. |
| `.fd-kit__index-item` | One markup, two shapes: pill chip (phone) or sidebar row (desktop). `.is-active` is teal-wash + teal-deep 700 in both. Counts show matches while a query is live. |
| `.fd-kit__review` | Existing string verbatim, now on `--fd-olive-wash` with `border-left:3px solid --fd-olive`; the summary is olive-deep 700 underlined. |
| `.fd-kit__group > summary` | "Name · count", 13px/700 `--fd-text-mid`, `border-bottom:1px solid --fd-line-strong`; every group starts open. |
| `.fd-kit__item` | Row wrapper: `grid minmax(0,1fr) auto; border-bottom:1px solid --fd-line`. `.is-selected` (desktop Essentials): `--fd-selected` background, `inset 3px 0 0 --fd-teal`, bleeds 16px into the gutters. |
| `.fd-kit__reading` / `.fd-collink` | The row button: `padding:16px 2px` (Everything 14px), name first. Essentials uses 8px vertical padding at ≤640px, retaining its 44px minimum height and all text. Serif 600 19px title in Essentials, Inter 600 16px in Everything. Hover colours the title teal-deep. |
| `.fd-kit__safety` | The 8px `--fd-danger` dot — the only red in the list. |
| `.fd-kit__meta` | 13px `--fd-text-dim`. Replaces `.fd-kit__minutes`. |
| `mark` | `--fd-teal-wash`, `color:inherit`, radius 3 — inside titles, labels and tool hints in both views; reading summaries stay verbatim. |
| `.fd-kit__peek` | Desktop Essentials only (`display:none` otherwise): 44px pill, `aria-pressed` on the previewed row. |
| `.fd-library__details` | Four-resource pilot: separate 44px Details button with `data-fd-library-details` and `aria-haspopup="dialog"`. Shown in compact Essentials and at every width in Everything; hidden inside desktop `.has-preview`, where the existing Preview control remains. Title taps still open directly. If dismissal follows a resize that hides Details, focus returns to the same row's visible title. |
| `.fd-kit__tool-preview` | Re-valued as the one card on the screen: padding 20, radius 12, `border-top:3px solid --fd-teal`, `--fd-shadow-card`. Shown only inside `.has-preview` at ≥1000px. |
| `.fd-library__empty` | Max-width 560, `border-top:1px solid --fd-line-strong`; "Search the library" is the screen's one filled teal button in this state (the preview pane is withheld). |
| `.fd-kit__teaching` | Keeps the Family Therapy Seminar Companion with teaching tools rather than patient-facing care links. Its fixed external link opens in a new tab, names that behavior with `.fd-visually-hidden` text, and preserves its local-browser/no-identifiers boundary in the note. |

Retired on 2026-10-04 (Phase 2): `.fd-library__grid`, `.fd-col`, `.fd-col__name`, `.fd-collink__dot`,
`.fd-collink__hint`, `.fd-library__count`, `.fd-library__shortcut`, `.fd-kit__layout`,
`.fd-kit__layout--tools`, `.fd-kit__tools`, `.fd-kit__tool-group`, `.fd-kit__tool-switcher`,
`.fd-kit__tool-tabs`, `.fd-kit__tool-tab`, `.fd-kit__minutes`. The five-column multicol flow and the
tool tablist (with its arrow-key roving in fd_wire.js) left with them; `role="tablist"` is gone from
the Library.

---

## 6. Reader (reading / tool pane)

In reading text, a dotted underline on a medication name opens its reviewed Pharmacy card.
The inline button inherits the surrounding type and prints as ordinary text. Closing the
card returns focus to the same word and preserves the reading position.

When a resource opens from Search, the top `.fd-reader__back` button becomes “Back to search results.”
It restores the query, expansion, selected action and results scroll from the current visit.
The saved result order survives a delayed page-text load. Editing or starting a new search uses
the current index. Opening a safety card's full reading keeps the same return path.
Resources opened from the ordinary navigation retain their tab return control.

```
.fd-reader                              + .is-nav-next | .is-nav-prev
  [tool only, same element] &.fd-reader--tool  + &.is-tool-expanded
    .fd-reader__toolbar
      .fd-reader__back   <button>
      .fd-btn.fd-btn--ghost[data-fd-expand-tool]  <button> (≥1000px)
  [read only] .fd-reader__back   <button>
  .fd-reader__cols
    .fd-article
      [read only] .governance-notice.pending-compact | .pending-high | .unavailable
                                         (relocated above the status line; bytes unchanged)
      .fd-article__head                  (tool: display:none at EVERY width — the tool titles itself)
        .fd-eyebrow / .fd-article__dot / .fd-article__meta / .fd-article__pos / .fd-attested (only without a notice)
        [read only] .governance-notice.reviewed-receipt   (the one status line)
      .fd-article__h1                    (tool: clipped, never removed — the outer document keeps its heading)
      .fd-article__lead                  (tool: hidden when empty)
      .fd-article__body                  (rendered long-form content)
        figure.fd-case-timeline          (Case Formulation, before the MS3 prompt)
          figcaption + ol > li ×3        (illustration and text per event, stacked at ≤640px)
        [Delirium guide body, under How it presents on the unit]
        .fd-shift-case#delirium-shift
          .fd-shift-case__head > .fd-shift-case__label + h3 + p
          .fd-shift-case__times [role=group] > button[data-shift-time][aria-pressed] ×3
          .fd-shift-case__encounter[data-shift-encounter] [aria-live=polite]
            .fd-shift-case__picture + --morning | --midday | --afternoon (one cropped triptych)
            .fd-shift-case__observation > dl ×2 + p
          .fd-shift-case__practice
            .fd-shift-case__label / .fd-shift-case__question / .fd-shift-case__hint
            .fd-shift-case__choices > button[data-shift-choice][aria-pressed] ×2
            .fd-shift-case__feedback[data-shift-feedback] [hidden until choice]
            details[data-shift-comparison] [hidden until choice; closed until explicit reveal]
              summary + [data-shift-comparison-body] > .fd-shift-case__patterns > div ×3
              (answer template mounts only on explicit summary activation; one column at ≤640px)
            .fd-shift-case__reset[data-shift-reset]
        [Delirium guide body, under Recognize and screen]
        .fd-shift-followup#delirium-shift-followup <details>
          summary + .fd-shift-followup__body (draft and native worked-response disclosure)
          (visit-local choices and text; Settings preserves them, reset/new visit clears them)
      .fd-keypoints
        .fd-keypoints__label
        .fd-keypoints__item ×N
          .fd-keypoints__bullet
      .fd-trynow      <button>
        .fd-trynow__icon / .fd-trynow__title / .fd-trynow__sub
      .fd-reading-place                    (read only; empty until a verified write or failure)
      .fd-reading-place__top <button hidden> (read only; shown after a valid restoration)
      .fd-article__actions                (≥1000px)
        .fd-btn.fd-btn--primary
        .fd-article__next <button>        (in-week, not last: "Next in week N: Title →")
        .fd-btn.fd-btn--ghost
      .fd-nextthread <nav>                (0–3 rows; omitted when empty)
        .fd-nextthread__title <h2>
        .fd-nextthread__list <ul>
          .fd-nextthread__row <button>|<a> ×N
            .fd-nextthread__mark          + --tool | --read
            .fd-nextthread__text
              .fd-nextthread__name / .fd-nextthread__meta
      .fd-beyond <section>                (reads only; omitted unless the media index has this page)
        .fd-beyond__head
          .fd-beyond__title <h2> / .fd-beyond__tag
        .fd-beyond__switch [role=group]   (only when BOTH sides exist)
          .fd-beyond__opt <button data-media-side aria-pressed> ×2
        .fd-beyond__panel [data-media-panel] ×1–2   (+ [hidden] on the unselected side)
          .fd-beyond__cards
            .fd-beyond__card [tabindex=-1] ×1–2
              .fd-beyond__kicker            + --family
              .fd-beyond__name
                .fd-beyond__by              (book author)
              .fd-beyond__meta              (episode) | .fd-beyond__desc (book, when the library has one)
              .fd-beyond__link <a>
          .fd-beyond__note                  (listen side: podcast safety line)
          .fd-beyond__offer                 (family side: "How to offer it:" + book say line)
          .fd-beyond__safety                (family side: book safety line)
          .fd-beyond__actions
            .fd-btn.fd-btn--ghost.fd-beyond__bring <button data-capture-open data-cap-prefill>
            .fd-beyond__practice <a>
          .fd-beyond__all
            <a data-media-anchor>
      .fd-prevnext
        .fd-prevnext__btn                 (prev)
        .fd-prevnext__btn.is-next         (next)
          .fd-prevnext__label / .fd-prevnext__title
      .fd-tip                             (≥1000px — this instance only, via `.fd-article .fd-tip`)
    .fd-railnav                           (≥1000px)
      .fd-railnav__label
      .fd-railnav__list
        .fd-railnav__row <button> ×N      + .is-current
          .fd-railnav__dot                + .is-done
          .fd-railnav__title              + .is-done
          .fd-visually-hidden             (done rows only: "Completed")
  .fd-actionbar__spacer                   (641–999px)
.fd-actionbar                             (641–999px, fixed; hidden source on phones)
  .fd-btn.fd-btn--ghost
  .fd-btn.fd-btn--primary
    <span>label</span>
```

| Class | Notes |
|---|---|
| `.fd-reader` | Opacity-only arrival (`fdBackdropIn`): vertical entrance movement changes heading geometry while saved reading positions restore, causing scroll drift on reload. |
| `.fd-reader.is-nav-next` / `.is-nav-prev` | Horizontal slide-in direction. **Same element as `.fd-reader`.** Vertical heading geometry stays fixed. |
| `.fd-reader--tool.is-tool-expanded` | Tool-only wide workspace state. The same state is mirrored on `.fd-main`; neither class is applied to reads. |
| `html:has(.fd-reader--tool)` | `scroll-padding-top` = the sticky header's height (68px ≤640px, 112px above) while a tool is open. The frame is content-height, so the page is its only scroll surface and the tool cannot see the header: without this, focus or `scrollIntoView` inside the frame parks a control under the bar, where a tap lands on ✚ Safety (2026-10-04). In-page readers keep their own `scroll-margin-top`. |
| `.fd-reader__toolbar` | Tool-only row containing Back and the stable `Expand tool` toggle. The toggle is hidden below 1000px while its saved preference remains intact. |
| `.fd-article__body` | Base long-form markdown typography: `--fd-font-lg` (17px), 1.72 line-height, 62ch measure. Enhanced field guides use the scoped type treatment in §6a. |
| `.fp-case` / `.mg-case` | Paired bedside fever exams and the clozapine interview timeline. Both keep histories with their source and require a differential and next finding or check before the debrief. |
| `#celia-family-call` | Celia’s privacy choice changes the phone replies and rounds handoffs. After a suitable reply, two labeled rows show the sister’s observation and the information shared with her. |
| `#family-pause` | A three-frame illustrated check-in. Learners replay the pause, then tap Lee and Devon in the scene to hear both accounts and open three clinician responses. Each conversation has its own three notes and feedback. |
| `#night-signout` | Sam’s sign-out slip shows the details selected by the learner. The receiving resident asks about one missing detail or reads back the complete plan. |
| `#impulse-history` | Patient and sister interviews add source-labeled observations to the timeline under Initial workup. A revised note links back to the words used in each opened account. |
| `#fern-trial` | Two eight-week prescription tracks can be reconstructed independently. The selected handoff follows the matched timelines. |
| `#overnight-discharge-map` | Two patients share one day-program intake. Overnight support and handoff feedback follow the selected patient and callback. |
| `#lang-culture` | In Medical Workup, the full portrait stacks above the quote on phones. Each interview remembers which questions and handoff the learner selected. The comparison opens after both handoffs fit. |
| `#catie-stop` | Under the CATIE rounds question, each illustrated timeline opens a separate medication history and three handoffs. Selecting a supported handoff for each patient opens the comparison. Revising either answer updates it. |
| `#supportive-call` | Asking the patient what he wants opens his spoken and printed preference. The chair and hall on the room plan lead to visit-specific handoffs. |
| `#quieter-on-unit` | The two-row chart compares the same observation across shifts. The handoff uses the patient’s call and any additional observations the learner opened. |
| `#quote-med-pass` | In Subjective, students compare an unsigned note with a nurse and patient interview. The selectable 20:10 note uses the replies heard or read. Its quoted line links to the matching patient recording, and the 20:40 nurse callback adds a separate entry. |
| `#ocd-breakfast` | Under Initial workup in Anxiety, OCD & Trauma, compare two morning observations, map each patient account, and choose a follow-up. The rounds update and final comparison use the replies heard in that account. |
| `#home-dose-history` | In the second Primer question, learners open the prescription and pickup record, mark both nights from the patient’s reply, and revise the home-dose line in the handoff. |
| `#alex-timing` | Alex’s weekly timeline compares two possible callbacks about the first unusual call. Each rounds update uses the current callback and follow-up question. |
| `#evening-calls` | Comparing two illustrated calls opens a bedside question and a rounds exercise about the change in the patient’s role. |
| `#dinner-map` | Three patient answers add stops to the evening map. The nurse’s callback updates the unit pin and determines whether the handoff can confirm a meal is ready for pickup. |
| `#duarte-posture` | Three illustrated postures separate a supervised blood pressure check from the earlier near-fall. Each follow-up account opens three selectable handoffs with source-specific feedback. |
| `#therapy-chain` | Two illustrated ward observations bracket the patient’s account. Eliciting and recording both links opens three offers. The team update reflects the selected offer and the patient’s reply. |
| `#mar-overlap` | Resident medication reconciliation. Opening a source fills its three dated cells. Each chart unlocks three handoffs after all sources have been reviewed. Switching charts clears the timeline and feedback. |
| `#coach-line` | Select a transcript and a student line, invite self-assessment, then rehearse feedback and a next attempt. The transcript and coaching panel stack on narrow screens. |
| `.visual-practice` | In-reading room choices, paired observation frames, evidence cards, parent accounts and selectable trend charts. Jules’s Agitation case places a labeled native audio control beside each unlocked line. After Jules declines, three selectable first sentences give feedback. The matching choice opens the rounds example and the replay uses Jules’s same recording. Named disclosures keep each answer with its source. Kit’s time buttons switch between two same-angle views. After seeing both, learners can show the frames together and open the sample call and resident interpretation separately. |
| `#bell-hearing` | Geriatric Psychiatry interview. Accepting Ms. Bell’s request to sit changes the illustration and her reply. The rounds note records the observed exchange. Returning to the interview clears the revised note. |
| `#nell-family-meeting` | Illustrated private check-in and family meeting. Nell confirms what may be shared. Joni’s agreement to the ride unlocks the team update. |
| `.bedside-case` | Paired bedside and rounds exercises in Collateral, Adjustment Disorders, ECT and Somatic Symptom Disorders. Choices update the observation log, symptom timeline, patient-specific counseling or return visit card. Each worked handoff uses the current choices and opens on request. |
| `.bedside-case` | Paired bedside and rounds exercises in Collateral, Adjustment Disorders, ECT, Somatic Symptom Disorders and Dissociative Disorders. Each worked handoff follows the current choices. In Imani’s case the learner hears a grounding preference and response, then selects the matching handoff. |
| `.al-case` | Neurodevelopmental Disorders. The conversation in `#alex-lunch` unlocks the handoff edit in `#al-res`. The learner opens the worked handoff and its interpretation after identifying the unsupported appetite claim. Changing Alex’s reply clears both. |
| `.aw-case` | Psychotic Disorders. In `#ari-weeks`, the two rows share an eight-week scale and the learner fills weeks 4–6 from Ari’s reply. A matching mark opens the handoff in `#aw-handoff`. Its disclosure combines that history with the selected record. The case clears the previous sentence when the reply, mark or record changes. |
| `.robin-workspace` | The Sexual dysfunctions interview pairs Robin’s answers with five time anchors. The resident handoff uses the opened answers and selected follow-up. |
| `.study-plot` | Two study cohorts on the inpatient evidence page. Learners compare six-month event counts, switch to the same denominator, and test a claim about the combined intervention. |
| `.noor-case` | Brief Psychotherapy pairs the three `.nd-invitations` in `#noor-dayroom` with the after-lunch exchange in `#noor-checkin`. Reading settings apply to both, invitation buttons stack at narrow widths, and the rounds disclosure follows the selected reply. |
| `#lucia-rehearsal` | A day and night illustration frame Lucía’s Safety Planning rehearsal. The reader opens her answers and applies an overnight revision. The original and revised lines appear together. |
| `#last-words-on-rounds` | OARS exercise in Motivational Interviewing. The two `.lw-scene` buttons span the illustration and its caption row inside `.lw-plate > .lw-hotspots`. Their shared grid keeps both captions below the image as labels wrap. The pressed button shows a check, and `.lw-accent` underlines the chosen ending in `[data-line].lw-composed`. The `.lw-reply` contains three follow-up buttons in `.lw-lines`, coaching in `.lw-coach`, and a native disclosure for the rounds note. The buttons stack in a narrow reading column. Reader type size and spacing apply throughout, and `[hidden]` takes precedence over each control’s layout. |
| `.fd-reading-place` | Under `.fd-article` after Source, before actions. Ordinary readings only; initially empty. Runtime writes the exact device-only success copy after a successful store write, or the failure copy when storage is disallowed or fails. No live region or status badge. Tools, Progress, not-found, setup, faculty preview, and enhanced guides do not retain it. |
| `.fd-reading-place__top` | Sibling button following the status, initially `hidden`. Runtime reveals it only for a valid restored heading; activation clears this page's record, scrolls and focuses its H1, then hides it again. `[hidden]` explicitly wins over the button's display rule. |
| `.fd-compass` | Six-Week Compass, build-injected into `.fd-article__body` on the six-week Welcome (`welcome_compass.py`). Children: `.fd-compass__title`, `.fd-compass__weeks` (`<ol>`, markerless card grid), `.fd-compass__week` (`<li>` card), `.fd-compass__heading` (`<h3>`), `.fd-compass__kicker` (the `Week N` span inside that heading), `.fd-compass__link` *(no rule)*. Every rule but the root is written as a two-class selector so it outranks the `.fd-article__body` element rules it sits inside. Links reserve bottom scroll margin for the phone dock and tablet action bar, so native Tab focus stays unobscured. |
| `.fd-visually-hidden` | Accessible completion suffix on done rail rows; never use `aria-pressed` for navigation. |
| `.fd-prevnext__btn.is-next` | Right-aligns the next button's contents. |
| `.fd-article__actions` | Desktop-only primary/ghost pair. **Always emit it** (no `desk` JS branch). At 641–999px the fixed action bar supplies the same actions. At phone widths the dock forwards to the hidden action bar's primary, while the reader header retains Back. |
| `.fd-article__pos` | One-thread Phase 3 status line: "Week N · i of M" (positional, not a done count — the rail keeps "X of Y done"). Emitted only when the page is in the reader's week. |
| `.fd-article__head .governance-notice` | A READING's reviewed receipt joins the status line (margin reset only; `.reviewed-receipt` keeps its pill). Pending-compact, pending-high (`role="alert"`) and unavailable notices lead `.fd-article` above the head instead. `fdReaderSplitNotice()` moves the leading `renderGovernanceNotice()` element; it never edits it. Tools leave the notice above the frame (their head is hidden). |
| `.fd-article__next` | Link-styled navigation button inside `.fd-article__actions`, beside the primary: opens the POSITIONAL next item in the week (same target as `.fd-prevnext__btn.is-next`), never marks done. 44px target. The primary's label is unchanged because auto-advance can navigate on mark. |
| `.fd-nextthread` | "Next in this thread": practice tool (toolRef, else first `role:'practice'` pairing), this week's Case Journeys step (a real `?tool=…&week=N` link, compact pending badge when pending), next item (in week, else first of next week). Rows are `<button data-fd-open>` except the case row (`<a>`). Hidden with the rest of reader chrome when a field guide prints. |
| `.fd-nextthread__mark--tool` / `--read` | 10px dot: tool = `--fd-teal` fill, reading = `--fd-line-hover` ring. Decorative (`aria-hidden`); the meta line names the kind in text. |
| `.fd-beyond` | "Beyond this page" (README_MEDIA.md, direction B): optional podcast/book picks from the build-inlined media index (`media_index.py` over `media_map.json`), after `.fd-nextthread`, before `.fd-prevnext`. Reads only, never tools. Absent when the index has no entry for the page — and while the map is a draft the index has none, so it is absent everywhere. Follows the article body, so it can never precede a crisis block or sit inside a governance notice. `margin-top` `--fd-space-11` (32px) + `padding-top` 20px over a `--fd-line-strong` rule. |
| `.fd-beyond--quiet` | Safety-kit pages (`idx.kit`): cards become plain rows (no surface, border or radius; a `--fd-line` rule between rows) so the block carries no weight beyond the thread rows. |
| `.fd-beyond__switch` / `.fd-beyond__opt` | Segmented control, two `<button aria-pressed>` with `data-media-side` (NOT a `data-fd-*` action: `spa_index.html` `fdMediaSwitch` flips buttons and `[data-media-panel][hidden]` in place and focuses the first `.fd-beyond__card`). Transient: no state, URL or storage; a re-render returns to "For you". Options are 44px; the selected one takes `--fd-surface` + `--fd-shadow-sm` + `--fd-teal-deep` 700. Full width below 1000px. |
| `.fd-beyond__cards` / `.fd-beyond__card` | `repeat(auto-fit,minmax(min(240px,100%),1fr))`, 14px gap; cards 14px padding, `--fd-radius-md`, `--fd-surface`, 1px `--fd-line`. `tabindex="-1"` so the switch can move focus to the first card; it shows a 3px `--fd-focus` ring for keyboard focus only. |
| `.fd-beyond__kicker` / `--family` | 12px/700. "For you" in `--fd-teal-deep`; "For the family" (`--family`) in `--fd-text-mid`. |
| `.fd-beyond__link` / `.fd-beyond__practice` / `.fd-beyond__all a` | 44px-tall `--fd-teal-deep` 700 links. The episode link is external (`target=_blank`, `rel="noopener noreferrer"`, accessible name "Episode N on YouTube (opens in a new tab)"); the book and "All …" links are internal `?page=…#anchor` links carrying `data-media-anchor`, which the shell resolves against the target page's h2 labels after mount (`fdMediaHeadingFor`). No Amazon link is rendered. |
| `.fd-beyond__offer` / `.fd-beyond__safety` / `.fd-beyond__note` | Guidance read verbatim from `topic_meta.json` (`book_library.md` / `podcast_library.md` → `clinicalWorkflow.say` / `.safety`) by the build: offer = `--fd-callout` with a 3px `--fd-teal` left rule; safety = `--fd-olive-wash` / `--fd-olive-deep`; note (listen side) = 13px `--fd-text-mid`. |
| `.fd-listen` / `__head` / `__title` / `__meta` / `__audio` / `__note` | The Reader's "Listen" player (`fdReaderListen`, fed by the build-inlined `FD_NARRATION`): a bordered 12px-radius box under `.fd-article__lead`, or after `.fd-article__body` on a safety-kit or crisis-block page so nothing sits between the learner and the contacts. Head = 600-weight "Listen" + 13px `--fd-text-mid` meta ("AI narration in Dr. Moss's voice · N min"); `<audio controls preload="none">` full width; note 13px `--fd-text-mid`. No entry, no element: draft or stale narrations never render. When the page has changed since it was signed the note says the recording is the older of the two (`entry.edited`). No state, storage or counter of its own: `fd_player.js` swaps the `<audio>` for a `.fd-playbtn`. |
| `.fd-playbtn` / `--head` / `__br` | The Play button that replaces a native `<audio>` for the library's own recordings (landmark overviews, week-page briefs, narrations; never the voices inside a case): 44px, `--fd-surface`, `--fd-teal-deep` 600, play/pause glyph + words ("Play", "Resume at 3:12", "Pause"). `is-playing` tints it `--fd-teal-wash`. `--head` is the borderless one beside the title of a page with a narration ("Listen · 8 min"): it **adds no height**, because the crisis block may be the next thing down. It overhangs the status line above 640px and shares the back link's row below it. `__br` puts a phone's button on its own line. |
| `.fd-playask` | "5 questions", the link straight after a paper's `.fd-playbtn` (`fd_player.js`, fed by the build-inlined `FD_PAPER_QUESTIONS`): an ordinary underlined body link with a 44px target that opens Spaced Review on that paper's questions, named "5 questions on Engel 1977 - Biopsychosocial" for a screen reader. A paper without a quiz has none, and neither does a reading. It and the paper's own link share the button's line and wrap to the text edge. Prints nothing. |
| `.fd-weekly` / `__note` | "This week's listening" (`fd_player.js`, fed by the build-inlined `FD_WEEK_LISTENING`): one `.fd-playbtn` for a week's recordings ("This week's listening · 12 min", "Resume Rosenhan 1973 at 0:31", "Pause") over a 13px `--fd-text-mid` line that names them in order, links the reading, offers the questions on its papers ("Afterwards: 10 questions on these papers") and says the voices are AI. On Today it opens the week's list, under `.fd-listhead`; on a week's own page it follows the "Suggested reading" line. A week with nothing recorded has no element, and neither does the faculty preview. Prints nothing. |
| `.fd-player` / `__btn` / `__text` / `__title` / `__meta` / `__time` / `__part` / `__note` / `__voice` / `__more` / `__panel` / `__seek` / `__ask` / `__close` / `__audio` | The listening bar (`fd_player.js`), alone in `#fdPlayerMount`. Fixed to the bottom, z-index 58: on the 66px dock at ≤640px, on the 69px `.fd-actionbar` at 641–999px, on the screen edge above. One 57px row; at ≤640px `is-open` adds a second one (`__panel`: −15, seek, +30, speed, and Next while a week's list has another part) behind `__more`. `__part` ("Part 2 of 3") shows only for a week's list. `__voice` ("AI voice") closes the line for every recording whose `by` says AI, which today is all of them; the line never cuts a word, so on a 320px phone it gives way to `__part`. `data-state` = `loading` · `playing` · `paused` · `ended` · `error`; `error` drops `__more` and the panel on a phone so the message fits. `__ask` ("5 questions", teal wash, 44px) shows once a paper's recording has finished and nothing follows it: at ≤640px it takes the place of `__more` and the panel, above that it stands before `__close`. The 2px line on its top edge is `--fd-player-at`, set in JS. Play, chevron and close stand without a visible label (each has an `aria-label`): the one exception to D7's label rule. Prints nothing. When a practice session ends, the bar also adds one row to the receipt inside the tool's own page (`offerMissed`, `[data-player-missed]`): "Hear 2 of these pages · 15 min". It wears the receipt's classes (`.cw-receipt__item`, `__tag`, `__btn`, `__note`) and has none of its own. |
| `.fd-beyond__bring` | Ghost button on `.fd-btn--ghost`: opens the existing capture dialog (`data-capture-open`) with `data-cap-prefill` = the books' "Title — Author" only. The dialog's own no-patient-details warning and PHI interstitial are unchanged; nothing is saved until Save. |
| `.fd-reader .practice-panel:not([open])` | The practice panel follows the reading title, ahead of cases and guide navigation. Its closed state folds to one ≥52px row: `.practice-title` + `.practice-sub` (ellipsis) + `.practice-chev`. `.practice-tab` and `.practice-hint` are hidden in that state only; on phones the cue sits directly below the title and the chevron spans both lines. The panel's own rules live in `spa_index.html`. |
| `.fd-tip` (Reader instance) | The `←`/`→`/`1`/`2`/`3` keyboard hint. Hidden below 1000px via the descendant selector `.fd-article .fd-tip` — **do not** hide the bare `.fd-tip` class, which would also blank the wizard's `.fd-tip--setup` line (§2). |

⚠ **`#fdPlayerMount` must stay a direct child of `.fd-shell` and outside `#content`.** Everything
that floats above the bar, and `.fd-main`'s bottom padding, moves by `--fd-player-h` through
`.fd-shell:has(>#fdPlayerMount:not([hidden]))`; and `#content` is replaced on every route, which
would stop the sound. A new fixed-bottom surface needs its own line there.

⚠ **`.fd-actionbar .fd-btn--primary` requires its label wrapped in a bare `<span>`**
(`.fd-actionbar .fd-btn--primary span` supplies the ellipsis). A text-only child overflows on
narrow screens.

⚠ `.fd-actionbar` is `position:fixed` at tablet widths — it must be a **sibling of `.fd-reader`, not inside it**, or
the article's stacking context traps it. `.fd-actionbar__spacer` goes **inside** `.fd-reader` as the
last child to reserve tablet scroll room. At phone widths both are hidden, but the marked primary
button stays in the DOM for dock forwarding; the reader's Back and tool toolbar remain visible.

⚠ `.fd-railnav__row.is-current .fd-railnav__dot` and `… .fd-railnav__title` recolour from the
**row's** state. `.fd-railnav__dot.is-done` and `.fd-railnav__title.is-done` are separate,
independent states on the child. A current *and* done item carries both.

⚠ `.fd-railnav` is `display:none` below 1000px and `display:block` at/above it — do not set
`display:flex` on it; `.fd-railnav__list` is the flex container.

---

## 6a. Clinical field guide

Scoped enhancement of a real teaching page; never applied to an activity iframe or faculty
preview. Full behavior and content-preservation contract:
[`2026-09-15-clinical-field-guide-components.md`](../2026-09-15-clinical-field-guide-components.md).

```
.fd-reader.fd-reader--guide
  .fd-reader__cols
    .fd-guide-header                      (original identity, title and lead moved here)
    .fd-guide-margin                      (after orientation, before teaching)
      .fd-guide-practice                   (canonical related activity, when available; follows .fd-guide-contents below 1000px)
      .fd-guide-contents <details>
        <summary>On this page</summary>
        <nav> links[data-guide-section]
      .fd-guide-find <form>
        <label> / <input> / <button>
      .fd-guide-results
      .fd-guide-print <button>
    .fd-article                          (existing teaching and progress controls)
      .fd-article__body
        .fd-guide-arrival
        .fd-guide-section | .sec-c        (section target)
          h2 | p.fd-guide-lead            (authored H2, or a promoted bold-lead paragraph)
          original content
          .fd-guide-table-controls       (optional comparison/row toggles)
          .table-scroll
            .table-scroll-viewport       (original semantic table)
            .fd-guide-table-rows          (derived alternative; hidden initially)
              dl > dt + dd
    .fd-railnav                          (week navigation after the article)
.fd-guide-return                         (temporary return button on an activity)
```

| Class | Notes |
|---|---|
| `.fd-reader--guide` | Modifier on the existing reader. Removes the enclosing article card; 18px/1.75 prose, 720px maximum reading column, serif display title and section headings. Existing activity layout remains separate. |
| `.fd-guide-header` | Original identity, H1 and lead nodes move into this semantic header. First in DOM; desktop column two/row one, centered in natural narrow-screen flow. |
| `.fd-bedside-case` | Authored bedside exercise between the practice panel and the guide lead. The initial case information and MS3 prompt remain visible. One native disclosure holds the patient accounts or clues and the resident follow-up. |
| `.evidence-rail` | Selectable history and discharge milestones. The current stop and previously opened sources remain visible. A committed assessment opens the evidence-specific resident handoff. |
| `#reply-thread-case` | Interview turns can be traced back to the opening question before the learner compares an observation with a worked MSE note. |
| `#nico-interview` | Immediately after the thought-process exercise in MSE Structure. The trace distinguishes interviewer turns from Nico’s answers. A quote and an observation unlock feedback and a worked rounds sentence for the selected exchange. |
| `.fd-rounds-exercise`, `.fd-rounds-quote`, `.fd-rounds-jump` | The Mood reading places the two source disclosures in Initial workup and the tailored sample in What the student does. Jumps move focus within the mounted reading and preserve the sources opened there. |
| `.fd-sleep-record` | The Mood case’s estimate of overnight sleep. The two bars and time labels share the same clock scale, with an accessible description naming both patients, their interval, and duration. |
| `.fd-guide-margin` | Sticky 180–220px desktop column with bounded scrolling, spanning header/article rows. Below 1000px it is one two-column row before the teaching (“On this page” and the practice shortcut); the finder and Print show only while the disclosure is open. Follows `.fd-guide-header` and precedes `.fd-article` in DOM; CSS never reverses keyboard order. |
| `.fd-guide-practice` | Shortcut to the existing related activity: full width in the desktop margin, beside “On this page” below 1000px, where `fd_guide.js` moves the node so keyboard order matches. Long canonical titles wrap. Uses the real `data-fd-open` route and carries no simulated activity. |
| `.fd-guide-contents` | Native `<details>` containing a labeled section `<nav>`. Desktop starts expanded; narrow views start collapsed, and opening spans the row and reveals `.fd-guide-find` and `.fd-guide-print` (sibling rule on `:not([open])`). Links expose current location with `aria-current="location"`. |
| `.fd-guide-find` | Page-scoped finder form. The narrow desktop margin stacks its field and action; the wider mobile flow pairs them. The label spans all form columns; input shrinks safely and action remains visible. |
| `.fd-guide-results` | Finder feedback/results. Result buttons fill their container and wrap text. |
| `#elena-visit` | Two illustrated views from Elena’s chair show whom the student addresses. Replaying an opening controls the dialogue and repair. Each resident question supplies its own answer and rounds sentence. |
| `#whose-agenda` | Family Meeting Playbook exercise under The stance that makes it work. The first-take script stays visible. Naming a feeling for both Kai and Ada opens the three-choice vote; a thought gets steered back to a feeling. The key, the line-by-line repair replay, the second naming and the debrief open in turn, each taking focus at its heading. Print shows the whole script, the key and the debrief, and hides every control. Nothing is saved or scored. |
| `#impulse-breakfast` | The morning timeline expands each interview in place. The rounds handoff draws facts only from accounts opened in the selected history. |
| `#leah-family` | The three seats replay the family’s accounts. Asking Dan for collateral leaves the handoff locked until Leah responds. Each version then offers a different exchange and three handoffs. |
| `#grief-consult` | A second medicine page pairs the bedside illustration with the nurse’s page or the patient’s latest words. A handoff becomes available after the learner clarifies his request or hears his safety disclosure. |
| `#consult-callback` | In Consult Psychiatry the pager, three interviews and callback stay together. The consult question follows the sources heard, and trying a callback can reopen a missing interview. |
| `#night-witness` | Nico’s collateral call under Bring It Back to the Team. Three overnight dials track reports from Luz and the selected follow-up. The learner’s interpretation controls coaching. Opening the rounds sample combines only the selected accounts. |
| `.cultural-chart` | Cultural Formulation interview and note-writing disclosure in their authored sections. Native question disclosures share visit-local evidence with the worked note. Phrase buttons trace to exact patient quotations. Source opening through guide search counts, print expansion does not. |
| `#referral-call` | Eating Disorders exercise within Medical instability. The three source disclosures, lead-selection buttons and sample handoff share visit-local state. The compact vitals table fits the phone reading column. |
| `#sleep-workup`, `#sleep-plan`, `#sleep-followup` | Sleep history exercise. The two `.sn-track` lanes use round and square time markers for opened accounts. Home history appears separately. The resident sample combines the opened sources with the chosen first step. |
| `#personality-crisis`, `.fd-before-*` | Personality exercise under Initial workup. Four-node map separates observed behavior from unknown meaning/feeling; explicit patient-account summary activation supplies the two reported cells. Native question buttons expose authored feedback and the initially closed answer. Warm/teal/olive surfaces use existing tokens and stack at phone widths. |
| `#personality-response` | Acute inpatient management continuation. The response-choice template mounts only after the patient account is explicitly opened. Feedback, choices and map are visit-only and reset together. |
| `#personality-followup` | What the student does continuation. The resident account selector updates the quote, clears and closes any prior worked response, and mounts only the selected account's template on explicit reveal. Programmatic guide-find/print expansion does not supply answers. Rehearsal is neither saved nor scored. |
| `.fd-guide-section` | Wrapper preserving a non-collapsible authored heading and its following content. `.sec-c` keeps the existing explicit disclosure behavior where allowed. |
| `.fd-guide-lead` | The authored paragraph that opens a section on a page with no H2: its first element is a bold label followed by a separator (`—`, `:`) or ending in `.`/`:`, or standing alone. It stays a `<p>` with its inline `<strong>` untouched; the class adds only the landing scroll margin. The section's navigation label is the bold text without trailing punctuation. A page qualifies only with no H2 anywhere (an embedded component's own heading keeps it out), at least four leads and 500 words — the rotation week pages stay plain. **Trap:** such a page keeps its reading place (`[data-fd-reading-status]`, Start at top), unlike an H2 guide, and the reading-place anchor is the lead's `<strong>`, not the paragraph, so editing the prose keeps a saved place. |
| `.fd-guide-orientation` | Teal summary/orientation treatment applied to an authored section by a narrow heading match. |
| `.fd-guide-caution` | Olive rule and wash for an explicitly titled caution section. Meaning remains in the original heading. |
| `.fd-guide-example` | Teal rule and smaller supporting type for an explicitly identified example block. |
| `.fd-guide-references` | Ruled reference region with 14px/1.7 text and long citation wrapping. |
| `.fd-guide-match` | Temporary passage outline and wash; no completion or review meaning. Scroll margin keeps it below sticky chrome. |
| `.fd-guide-arrival` | Visible context for passage arrival. It says how the passage was found: every typed word; another name for the same thing (the synonym list, named in the notice); or, for a guide opened from Search, the closest passage, which is never called a match. Closed disclosures and references are never landings for the last two. Hidden on paper, while the passage itself remains. |
| `.mp-case` | Neurocognitive Disorders. The Sunday and Tuesday question buttons in `#mara-pillbox` reveal Mara’s answers in Initial workup. Both answers unlock the three rounds claims in `#mara-handoff`. Changing Sunday preserves the open Tuesday answer and clears the selected claim, feedback and worked note. The scene buttons stack in a narrow reading column and follow reader type scaling. |
| `.li-case` | Medication Monitoring & Labs. The timeline in `#li-eight-am` ends at the selected clock time. The resident exercise in `#li-resident` uses the current nurse report for its coaching and worked handoff. The illustrated timing and handoff cards inherit the reader’s type size and stack their controls in a narrow reading column. |
| `.fd-guide-table-controls` | Wrapping buttons with real `aria-pressed` state. Minimum 44px height. |
| `.fd-guide-table-rows` | Derived row reading view, one `<dl>` per original row; exact source header/cell text. The semantic table remains the print representation. |
| `.fd-guide-return` | Temporary practice return control; deliberately styled outside the guide modifier because it appears while a real activity is open. |

⚠ **Hidden means hidden.** `.fd-reader--guide [hidden]` wins on screen. Print overrides only
the original `.table-scroll-viewport[hidden]`, hides the row alternative and controls, expands
all teaching/disclosures, and retains safety and review notices. Native details are opened and
restored by the print lifecycle as well as having a CSS fallback.

⚠ **Purpose is presentation.** These classes never add a clinical interpretation or change
source wording. The crisis block stays in its original context and remains outside collapsed
content. The high-risk governance focus rule outranks passage arrival focus.

---

## 7. APP On shift workspace

```
.fd-app
  .fd-app__intro
    .fd-app__eyebrow / h1 / .fd-app__boundary
  .fd-app__bridge-picker [role=group]
    .fd-app__bridge-choice <button> ×2   (+ .is-active)
  .fd-app__bridge
    .fd-app__bridge-head / .fd-app__bridge-copy
    .fd-app__resources (+ .fd-app__resources--with-offline when this route owns the primary)
      .fd-app__resource <button> ×8
      .fd-offline                      immediately after the marked first resource when no task owns primary
    .fd-app__reflection
      .fd-app__reflection-actions [role=group]
        .fd-app__reflection-choice <button> ×3
  .fd-app__work
    .fd-app__tasks
      .fd-app__task <article> ×3          (+ .is-active)
        .fd-app__task-head <button>
        .fd-app__stages
          .fd-app__stage <section> ×3
            .fd-app__step-link <button> ×N
            .fd-offline                immediately after the marked first Prepare link in the selected task
            .fd-app__practice-open <button> (rehearsal stage, when a pack resolves)
            .fd-app__practice-error <p role=alert> (when a pack cannot resolve)
    .fd-app__practice-host (sibling of .fd-app__tasks, when practice is open)
      .fd-app-practice <section> (+ .is-revealing only until the first classification)
        .fd-app-practice__head
          .fd-app-practice__close <button>
        .fd-app-practice__snapshot
        .fd-app-practice__action <button> (reveal, before change)
        .fd-app-practice__change (after reveal)
          .fd-app-practice__before / .fd-app-practice__seam / .fd-app-practice__now
        .fd-app-practice__row ×3 (after reveal)
          .fd-app-practice__choices [role=group] (named by its statement; three fixed-category buttons)
        .fd-app-practice__summary / .fd-app-practice__questions [role=group] (after all three classifications)
        .fd-app-practice__recap (after a fixed question is selected)
        .fd-app-practice__reset <button> (after reveal)
        .fd-app-practice__privacy
```

| Class | Notes |
|---|---|
| `.fd-app__bridge-choice` | Optional starting route, never an identity claim or competence tier. `.is-active` and `aria-pressed` move together. |
| `.fd-app__resource` | Canonical resource title and governance badge from the joined index; the APP data stores only refs. Missing refs render `.fd-app__error`, never a shortened sequence. |
| `.fd-app__resources--with-offline` | Makes the first starting-route button and its immediately following readiness receipt span the resource grid so they remain vertically adjacent on desktop and phone. Other resource buttons keep their existing order. |
| `.fd-app__reflection` | Visit-only formative choice. The controller may repaint it but only `appBridge` belongs to `FD_KEYS`; reflection and activity state never survive reload. |
| `.fd-app__task` | Shared work-preparation card. Each card visibly retains all three stages: prepare independently, rehearse here, arrange observation. |
| `.fd-app__step-link` | Opens an existing governed resource. It is not a completion or supervisor-approval control. |
| `.fd-app__practice-open`, `.fd-app__practice-error` | The button opens the mapped pack; an invalid pack produces a scoped alert while preparation resources stay available. The open button has a touch-sized target and visible keyboard focus. |
| `.fd-app__practice-host`, `.fd-app-practice` | The visit-only player follows the task grid. It uses one enclosing surface, with no saved response, route, score, or separate card stack. |
| `.fd-app-practice__change`, `.fd-app-practice__before`, `.fd-app-practice__seam`, `.fd-app-practice__now` | The revealed before/now pair sits side by side at wide widths and stacks at 640px and below. `.is-revealing` animates the seam on reveal and clears after the first classification; reduced motion removes animation while both text panels remain. |
| `.fd-app-practice__choices`, `.fd-app-practice__questions` | Fixed button groups use `aria-pressed`, readable labels, touch-sized targets, and visible focus. Each classification group is named by its statement's stable ID. The question group appears only after all three statements have a category. |
| `.fd-app-practice__head`, `.fd-app-practice__snapshot`, `.fd-app-practice__row` | Heading, starting facts, and statement rows carry the sequence in plain text. The changed detail is absent until reveal. |
| `.fd-app-practice__action`, `.fd-app-practice__close`, `.fd-app-practice__reset` | Reveal, close, and start-again are buttons. Reset clears the visit-only practice session. |
| `.fd-app-practice__summary`, `.fd-app-practice__recap`, `.fd-app-practice__privacy` | Text and counts report progress without a grade. The privacy sentence says no score, saved response, or transmission. |

⚠ The observation stage is explanatory only. It never collects a supervisor name, feedback,
patient information, or an attestation, and it never turns a website action into clinical authority.

---

## 8. Search overlay

```
.fd-search                          (fixed, full-screen scrim + flex host; click = close)
  .fd-searchpanel                   (stopPropagation here; radius 16, 3px teal top)
    .fd-searchpanel__head           (min-height 56)
      <svg>
      .fd-searchpanel__input   <input>
      .fd-searchpanel__esc     <button>Close</button>   (44px; aria-label="Close search")
    .fd-searchpanel__browse
      .fd-btn[data-fd-tab="library"] <button>Browse the Library</button> (standard mode only)
    .fd-searchpanel__body
      .fd-searchpanel__summary       (typed queries: visible match count)
        p                           ("Showing the top 8 of N matches" / "Showing all N matches")
        .fd-btn[data-fd-search-expand] (only >8 matches: "Show all matches" / "Show top 8")
      .fd-searchpanel__group ×N       + .is-safety | .is-care   ("Safety protocols" / "Pages" / "Tools" / "Patient care resources")
        .fd-result <button|a> ×N      + .is-first (a leading protocol, on --fd-danger-wash) | .is-care
          .fd-result__dot         + .is-tool | .is-safety | .is-care   (default: outlined = a page)
          .fd-result__title
          governanceBadge
          .fd-result__meta
          .fd-result__excerpt       (optional complete source sentence; matching words in <mark>)
      .fd-searchpanel__empty          (no-results state; long pasted words wrap within the panel)
      .fd-searchpanel__related        (up to three curated equivalent-query buttons after results)
      .fd-searchpanel__recovery       (zero matches: suggested spelling when available / Edit search / Browse Library / blank Capture)
    .fd-searchpanel__foot             ("Searches page and tool titles, summaries, related terms, and page text. Not here? ＋ Ask a question saves it for supervision.")
```

Groups (one-thread redesign, Phase 2, spec section 6) appear in the order their best-ranked member
holds in `fdSearchResults`, so the first rendered row is always `results[0]`. Enter in the field
focuses that row; a second Enter opens it. A
crisis query leads with its trigger protocol by contract, so Safety protocols lead exactly as the
concept draws; an alias query (#429, "patient refuses medication") keeps its tool ahead of a protocol
that merely shares a word. Meta lines: protocols carry the kit's own cue line (`safetyKit[].sub`);
pages "Reading · <libraryColumns section> · Weeks…"; tools their `libraryHints` hint; a rights
reference its existing "reference · not reproduced" line. On phones the panel sits `12px 10px 0` from the top edge.

| Class | Notes |
|---|---|
| `.fd-search` | Carries the scrim **and** the centring — it is not a separate backdrop element (unlike the sheet). Phone: `padding:12px 10px 20px`. |
| `.fd-searchpanel__esc` | Re-valued: a 44×44 text button reading "Close" (teal-deep 700), no border. The class name is unchanged so the mobile 44px rule keeps matching. |
| `.fd-searchpanel__browse` | Standard MS3/resident Search offers an explicit Library route above suggestions/matches. At zero matches the route moves into the recovery group. APP already has The Essentials in dock slot 2, so this row is absent. |
| `.fd-searchpanel__related` | Up to three alternatives from the same curated synonym groups used for matching; no suggestions for unknown terms. Appears after results, preserving safety priority. Buttons wrap at phone widths with 44px targets, update the transient query, reset expansion and focus the input; nothing is saved. |
| `.fd-searchpanel__recovery` | Zero-match actions stack with at least 44px targets. A known misspelling offers “Did you mean …?” when the correction has results on this site. Tapping it searches for the corrected term. Edit search focuses the existing query. Browse opens the current audience's Library. Capture closes Search and opens a blank editor; Cancel/Escape restores the transient query and input focus. Only explicit Save stores the learner's question. Faculty preview omits Capture; APP omits the Library route. |
| `.fd-searchpanel[data-pharmacy-lookup]` | A reviewed medication opens in an embedded Pharmacy card between Back to search results and the return control. The originating surface stays mounted. |
| `.fd-searchpanel__body` | `max-height:46vh` + scroll. The scroll container. Native scroll anchoring is disabled because hydration/return explicitly restore the selected row and scroll; late updates reserve room for the selected row's focus outline. |
| `.fd-searchpanel__summary` | Wrapping count/action row inside the scroll container. A typed query reports the complete match count; >8 matches offer a stable toggle with `aria-expanded` and `aria-controls="fd-search-results"`. Expansion reveals the remaining matches without changing rank or the first result. It resets on input, search opening/closing, and history navigation; never persisted. Empty-query suggestions stay capped at 8. |
| `.fd-searchpanel__group` | 12px/700 group label, `--fd-text-mid`; `.is-safety` in `--fd-danger-dark`; `.is-care` olive-deep. |
| `.fd-result` | A `8px | 1fr` grid at every width (title, badge and meta stack in column 2). `.is-first`: `--fd-danger-wash` background, 700 title. |
| `.fd-guide-passage-review` | A guide opened from a matching search result shows its current high-risk review warning immediately before the selected paragraph. The warning receives focus and returns to its normal location above the title when the learner leaves the passage or prints. |
| `.fd-result__excerpt` | Optional source sentence in column 2, up to 240 characters, wrapping without clipping. Literal query words (or the existing five-character prefix rule) are highlighted with escaped `<mark>` text. More distinct matching words wins; ties keep source order. Question words (how, can, after…) do not count, and a word's one-word other names from the synonym list do (haldol quotes haloperidol). A content-addressed prose file loads once after a nonempty search, outside the offline precache budget. Missing/offline prose and unmatched passages omit the excerpt. Late prose preserves focus and row visibility. Excerpts never change ranking, and the return-to-search snapshot preserves them alongside rows and scroll. |
| `.fd-result__dot` | Default: outlined 1.5px `--fd-text-dim` ring (a page); `.is-tool` teal fill; `.is-safety` danger fill; `.is-care` olive-deep fill. |
| `.fd-result.is-care` | Static external ReConnect result rendered as an anchor. `data-care-resource` pairs the visible first result with the controller's Enter shortcut, so keyboard activation clicks that exact fixed anchor. Curated search terms are matched locally; the learner's query is never added to the URL or sent to ReConnect. Explicit safety results still sort first. |

⚠ The search overlay uses **one** element for scrim + layout. The sheet uses **two**
(`.fd-sheetbackdrop` + `.fd-sheet`). Do not mirror one pattern onto the other.

---

## 9. Side sheet and nudge

```
.fd-sheetbackdrop                   (fixed, z-90, separate element)
.fd-sheet                           (fixed right, z-95)
  .fd-sheet__head
    .fd-sheet__back    <button>     (only when reached from the kit)
    .fd-sheet__title   <span>
    .fd-sheet__close   <button>
  .fd-sheet__body
    ── kit variant ──
    .fd-sheet__intro
    .fd-kitrow <button> ×N
      .fd-kitrow__dot / .fd-kitrow__title / .fd-kitrow__sub
    ── protocol variant ──
    .fd-step  <button> ×N
      .fd-check                     (20px here — see Shared)
      .fd-step__text
    .fd-doccallout
    .fd-sheet__attribution
    .fd-sheet__pending                 (non-reviewed, valid 3–5-step protocol only)
    .fd-sheet__failure    [role=alert] (missing/malformed protocol data only)
    .fd-btn.fd-btn--ghost           ("Open the full page →")
    ── item-preview variant ──
    .fd-chip / .fd-attested
    .fd-sheet__lead
    .fd-btn.fd-btn--primary
    .fd-sheet__note
    ── settings variant ──
    .fd-sheet__intro
    .fd-set  <section> ×N            (direct siblings, no wrapper)
      .fd-set__h  <h3>
      .fd-choices      [role=group]            (You — role; omitted when no roles are supplied)
        .fd-choices__btn <button> ×N           (.is-active + aria-pressed on the chosen one)
      .fd-set__label   <label for>             (Pacing — names the date field)
      .fd-set__date    <input type=date>       (Pacing — the exam date)
      .fd-seg          [role=group]            (Appearance — aria-label "Color theme")
        .fd-seg__btn   <button> ×3             (System / Light / Dark; .is-active + aria-pressed on the chosen one)
      .fd-set__note
      ── Your data ──
      .fd-set__link    <button>                (routes to the Progress page's export)
      .fd-set__danger  <button>                (calm: one control — "Clear everything on this device")
      .fd-set__note.fd-set__note--warn  [role=alert]   (armed only — both classes)
      .fd-set__row                             (armed only)
        .fd-btn.fd-btn--ghost <button>         ("Keep my data")
        .fd-set__danger       <button>         ("Erase everything")
      ── Usage ──                              (whole section absent unless the usage emitter shipped)
      .fd-seg          [role=group]            (Usage — aria-label "Usage counting"; the panel's SECOND .fd-seg)
        .fd-seg__btn   <button> ×2             (On / Off; .is-active + aria-pressed on the chosen one)
      .fd-set__note                            (states what is true of THIS device in each state)
                                               (under a browser DNT/GPC signal: the note alone, no segments)
    ── safety-tree variant ──
    .fd-sheet--safety                  (modifier: kit list + kit protocols only)
    .fd-tree                           (protocol body when the page carries an attested safetyTree)
      .fd-tree__draft      [role=note] (deploy previews only, unattested tree)
      .fd-tree__escalate               (every tree screen; the script's urgency upgrade too)
      .fd-tree__trail                  (answers taken, only once there is one)
      .fd-tree__heading    [tabindex=-1] (focused after every tree action)
      .fd-tree__hint / .fd-tree__options > li > .fd-tree__option
      .fd-tree__verdict(.is-danger) > .fd-tree__tone + .fd-tree__heading
      .fd-tree__acts / .fd-tree__see / .fd-tree__nav
      .fd-script > .fd-script__label + .fd-script__parts(dt/dd) > .fd-script__blank

.fd-nudge                           (fixed, z-120, bottom-centre toast)
  .fd-nudge__text
  .fd-nudge__go       <button>
  .fd-nudge__dismiss  <button>
```

### Library resource Details pilot

The four pilot refs are `pg_interview.md`, `case_formulation.md`, `collateral_workflow.md`, and
`mse.html`. Only Library Details (`sheet: item:<ref>`, `sheetFrom: library`) takes this treatment;
generic item previews and safety sheets retain their existing bodies and actions. The shared
sheet controller owns modal focus, Escape, backdrop dismissal and nested Search. No new storage
or route state is introduced. The new “Useful when…” lines are navigation copy in
`fdResourcePreviewCopy`; purpose, title, time, placement and review status remain projected data.

| Class | Contract |
|---|---|
| `.fd-sheet--resource` | Right sheet on wider screens; bottom sheet at ≤640px, at most 92dvh (92vh fallback), with a teal top rule and rounded top corners. The title wraps, the close target is 44px, and the body has `min-height:0` so it can scroll without pushing Open off-screen. |
| `.fd-resource__kind` | Reading, Tool or Reference label from the existing item kind/rights flag. |
| `.fd-resource__label` / `.fd-resource__text` | Purpose, Estimated time and Useful when heading/value pairs. Purpose is escaped source summary or authored tool hint. A positive finite estimate is labelled “N min read” for readings; missing time stays “Not estimated” or “Self-paced,” never inferred from a title. |
| `.fd-resource__when` | Quiet teal wash and left rule for the short curated use-case line. No clinical advice or new review claim. |
| `.fd-resource__placement` | The resource's first assigned week on the current audience's path, omitted when absent. |
| `.fd-resource__footer` | A flex-shrink-free sibling after the scroll body, with safe-area bottom padding and a full-width Open button at least 48px tall. Opens the same existing resource route. |

Projected pending/high-risk badges take priority over any legacy `attested` flag. Reviewed
appearance is shown only when the projected governance state is reviewed, or when there is no
projection and the existing attested flag is true. The preview itself adds no attestation.

| Class | Notes |
|---|---|
| `.fd-sheetbackdrop` | Separate sibling element, before `.fd-sheet`. Carries the click-to-close. |
| `.fd-sheet__body` | The scroll container (`flex:1; overflow-y:auto`). Safety results opened from Search start with a “Back to search results” button using `.fd-btn.fd-btn--ghost`. |
| `.fd-doccallout` | Amber "Document:" callout. Border is derived via `color-mix` from the two olive tokens. |
| `.fd-sheet__attribution` | "✓ From: <page title> · faculty-attested". Names the page, never the file (the prototype's `protoSrc` was a readable source); the ref rides on `data-ref`. |
| `.fd-sheet__pending` | Affirmative not-yet-reviewed state for a valid 3–5-step protocol; mutually exclusive with attribution and failure. |
| `.fd-sheet__failure` | Fail-closed alert with an owner-controlled sentence; protocol steps and documentation remain absent. |
| `.fd-set` | One settings section. Spaced by `.fd-set + .fd-set`, so sections are direct siblings and a new one can be inserted anywhere in the order without a wrapper. |
| `.fd-seg` | Labelled button group with adjacent segments. Appearance has three choices; Reading comfort has text size (Standard/Larger/Largest) and spacing (Standard/Spacious). Usage adds On/Off only where enabled and allowed by device privacy signals. |
| `.fd-seg__btn` | An ordinary toggle button, never `role="radio"` — that role promises roving tabindex and arrow-key selection, which this control does not implement. `.is-active` (what the CSS fills) and `aria-pressed` (what assistive tech reads) are set together and must stay on the same button. |
| `.fd-choices` | Wrapping chip set for a single choice from a variable-length list (today: role). Chips size to their text and wrap, because the labels are per-site prose — equal segments strand them over three lines at phone width. |
| `.fd-set__label` | Visible label for a settings field, bound by `for`. The panel's other sections are button groups named by `aria-label`; this is the one control that needs a real `<label>`. |
| `.fd-set__date` | The Pacing section's `<input type="date">`. Borrows `.fd-choices__btn`'s border, radius and surface so the panel reads as one control family, and takes the full sheet width because a native date input's intrinsic width is barely wider than its own text. Declare `font:inherit` **before** the size step or the shorthand resets it. It is the only control in the panel outside the delegated click path — `fd_wire.js` commits it on a change event and deliberately renders nothing, because rebuilding the overlay destroys the input mid-entry. |
| `.fd-choices__btn` | Same rules as `.fd-seg__btn`: an ordinary toggle button, never `role="radio"`, with `.is-active` and `aria-pressed` on the same one. **Not `.fd-chip`** — that is the static type badge on result rows, with no border, no pointer, no touch target and no `.is-active` rule, so a chip set built on it paints every option identically. |
| `.fd-set__link` | The Your-data route to the export the Progress page already ships (`data-act="studyexport"`). Painted as a link, not a control, and labelled with a trailing arrow: it navigates, it does not export, and a button promising a download that delivers a page change is the same over-claim the attested-pill rules forbid. |
| `a.fd-set__link`, `.fd-set__address` | The day’s patient in a calendar (`fdSettingsCalendar`; the file is `patient-of-the-day.ics`, from `patient_calendar.py`). The same row as a real link: `webcal:` for the phone’s own calendar, then Google and Outlook in a new tab. `.fd-set__address` is the plain address for any other app: one tap selects all of it, and it wraps anywhere. |
| `.fd-set__danger` | The destructive control, **outlined in both states** — calm ("Clear everything on this device") and armed ("Erase everything"). Never filled: a red slab under the fingertip that just armed the confirm invites the reflex second tap the two-tap pattern exists to prevent. Its armed partner is `.fd-btn.fd-btn--ghost`, so the pair still reads red-versus-neutral. |
| `.fd-set__note--warn` | Modifier: the armed erase warning. **Apply alongside `.fd-set__note`**, not instead of it — it overrides the base note's `--fd-text-mid` ink to `--fd-text`, which is the gated pair against `--fd-danger-wash`. Carries `role="alert"`, and is rendered ONLY when armed: the panel is rebuilt on every render, so the button the learner pressed is gone and the generic focus restore has no equivalent to return to — the live region is the only thing that announces the arming. |
| `.fd-set__row` | The armed pair's two-button row. Wraps at phone width; both children stretch. The only place in the panel where two controls share a line. |
| `.fd-sheet--safety` | Scope for the high-contrast safety treatment; never on Settings or item previews. Under it the sheet's own chrome and kit text ink `--fd-text` (7:1+): `.fd-sheet__back`, `.fd-sheet__close`, `.fd-sheet__intro`, `.fd-kitrow__sub`, `.fd-sheet__attribution`, `.fd-sheet__pending`, `.fd-doccallout`. `.fd-sheet__back` and `.fd-sheet__close` are 48px targets (close 48px square), and every ghost button in the drawer (tree Back / Start over, the see links, "Back to where you were", "Open the full page") is 48px with a 2px `--fd-text-dim` border instead of the 1px `--fd-line-strong` hairline. Overrides sit after the base rules. |
| `.fd-tree__heading` | The one focus target after an answer, back, restart or script toggle (fd_wire focusSheetHeading). |
| `.fd-tree__verdict` | Action verdict: 6px tone bar + wash; `.is-danger` swaps teal for danger. Tone is also a word. |
| `.fd-script__blank` | A spoken blank; keeps its brackets so it reads as a blank with styles off. |

At the mobile breakpoint, primary actions, navigation controls, dialog close/back controls, and
icon-sized controls have a minimum 44px hit target. Icon-sized controls also have a 44px minimum
width; desktop dimensions remain unchanged.

⚠ `.fd-nudge` inverts by construction: it paints `--fd-text` as its background and `--fd-bg` as its
text, so it stays a high-contrast slab in both themes. Do not override its colours.

⚠ All three sheet variants share `.fd-sheet__head` / `.fd-sheet__body`; only the body contents
differ. `.fd-sheet__back` is rendered only for a protocol reached from the kit.

⚠ Tone is never ink: neither --fd-danger nor --fd-teal reaches 7:1 as text on the dark sheet; `.fd-tree__tone` carries the word in --fd-text.

---

## State-class reference

| State | Applied to | Meaning |
|---|---|---|
| `.is-active` | `.fd-tab`, `.fd-seg__btn`, `.fd-choices__btn`, `.fd-app__bridge-choice`, `.fd-app__task`, `.fd-app__reflection-choice`, `.fd-library__view`, `.fd-library__task`, `.fd-kit__index-item` | current tab / chosen segment / chosen chip / APP route, task, or private reflection / selected Library view / selected Library section |
| `.is-sel` | `.fd-weektile`, `.fd-timeline__row` | chosen / viewed |
| `.is-current` | `.fd-dot`, `.fd-railnav__row` | "you are here" |
| `.is-done` | `.fd-check`, `.fd-dot`, `.fd-row__title`, `.fd-railnav__dot`, `.fd-railnav__title` | completed |
| `.is-just-done` | `.fd-check`, `.fd-row__title` | **with `.is-done`** — fires the one-shot animation |
| `.is-complete` | `.fd-continue__kicker` | whole week finished |
| `.is-compact` | `.fd-row` | Path detail density |
| `.is-tool` | `.fd-chip`, `.fd-result__dot` | item is a tool, not a read |
| `.is-selected` | `.fd-kit__item` | the Essentials row the desktop preview pane shows (transient) |
| `.is-first` | `.fd-result` | the leading protocol row of a search that opens with Safety protocols (danger wash) |
| `.has-preview` | `.fd-library__body` | Essentials body with a previewed item: adds the 320px preview column and the per-row Preview control at ≥1000px |
| `.is-safety` | `.fd-result__dot`, `.fd-searchpanel__group` | search hit is a safety protocol / the Safety protocols group label |
| `.is-care` | `.fd-result`, `.fd-result__dot`, `.fd-searchpanel__group` | search hit is an external ReConnect patient-care resource / its group label |
| `.is-next` | `.fd-prevnext__btn` | right-aligned variant |
| `.is-nav-next` / `.is-nav-prev` | `.fd-reader` | slide direction |
| `.is-tool-expanded` | `.fd-main`, `.fd-reader--tool` | saved desktop tool workspace width |
| `.is-primary` | `.fd-due`, `.fd-resume`, `.fd-lastread` | this row is Today's primary action (kicker copy changes; the visual treatment comes from the `.fd-primary` wrapper) |
| `.is-secondary` | `.fd-continue` | a device-store row won the primary slot; the Continue card drops its gradient and top accent |
| `.is-print-ready` | `.fd-care-pack` | one to three valid resources and the governed crisis block are present; only this state activates isolated handout print styling |
| `.is-danger` | `.fd-tree__verdict` | an "Act now" verdict: the tone bar and wash swap teal for danger (the word in `.fd-tree__tone` carries the meaning too) |
| `.is-checking` / `.is-ready` / `.is-update` / `.is-not-ready` | `.fd-offline` | Worker check pending / all current-route eligible files verified / verified current copy with a waiting update / verification failed or files missing. Never color-only: compact and detailed text name each state. |

## Keyframes

Namespaced `fd*` because this stylesheet shares a document with ~21 tools that ship their own
animations: `fdFadeUp`, `fdSheetIn`, `fdBackdropIn`, `fdPopIn`, `fdCheckPop`, `fdStrikeDraw`,
`fdSlideR`, `fdSlideL` (`fdRingPulse` retired with `.fd-ring`, 2026-10-01). All are disabled under `prefers-reduced-motion: reduce`.

## Display face

Headings use **Source Serif 4** (2026-10-01), self-hosted at `fonts/source-serif-4-latin-opsz-wght600-700.woff2`
beside `frontdoor.css` and precached by the service worker; its SIL OFL 1.1 licence ships as
`fonts/source-serif-4-OFL.txt`. The face covers weights **600–700 only**, so it is named only by rules
that set a weight of 600+ or by bold-by-default `h1`–`h3` rules, always with Georgia behind it.
A lighter rule pointed at it would render semibold. `tests/fd-display-font.test.mjs` pins all of this.

## Colour

Markup must not carry colour. Every colour is a `var(--fd-*)` token declared in
`13_Faculty_Resources/_automation/site_build/clinical-warm.css` (34 tokens, each with a light and a
dark value). `tests/fd-tokens.test.mjs` fails the build on any raw hex in `frontdoor.css`, and
`tests/fd-contrast.test.mjs` enforces WCAG AA across both palettes.

**Red means safety (2026-10-01).** `frontdoor.css` paints no `--fd-terracotta*` at all, and
`--fd-danger*` only on safety and crisis surfaces (Safety button, Safety kit, crisis blocks and their
failure notices), form errors and destructive controls. Teal is "act / you are here" (logo, primary
buttons, the dock's current destination, selected and current markers) and, since D6 (2026-10-04),
also DONE: `--fd-success` carries the same value as `--fd-teal` in both themes, so the palette has
three status roles — teal act/progress/done, olive review, red safety; olive is review/recall and small
labels; status notices are neutral (`.fd-offline.is-not-ready` reads `--fd-callout` with a
`--fd-text-dim` rule). `tests/fd-tokens.test.mjs` fails on a new terracotta or an unlisted red.

The two custom properties the markup owns are `--fd-ring-pct` on Path's `.fd-timeline__number` and
`--mark-share` on Today's `.fd-also__row[data-fd-mark="progress"]` (the conic fill of an in-progress
mark; deliberately outside the `--fd-*` namespace `tests/fd-tokens.test.mjs` pins to clinical-warm.css).

**Focus (2026-10-04):** one ring everywhere — `outline:3px solid var(--fd-focus); outline-offset:2px`
on `.fd-shell :focus-visible` and on the portalled overlays. **Motion:** 120ms colour/border
transitions on controls, 180ms-class disclosures, no entrance animation on Today; under
`prefers-reduced-motion: reduce` nothing animates or transitions.

Offline availability: `.fd-offline__open` wraps its label and cache status for small screens and large text; its status describes the current route cache, not clinical or shift readiness. The family-conversation result uses the existing `.fd-btn.fd-btn--ghost` internal Playbook control, only when the active audience index contains `family_playbook.md`.

## Optional session purpose chooser (2026-10-01)

`fd-purpose`, `fd-purpose__summary`, `fd-purpose__choices`, `fd-purpose__note`, `fd-purpose__reason` style the optional disclosure. Since 2026-10-04 (one-thread README §1.5) it sits AFTER the "Also today" rows and BEFORE the week list at every primary kind — including when an unfinished block is the primary, which used to pull it above the Now card; it never changes the primary. Spec values: margin-top 24, `padding:4px 0 18px`, hairline below; summary 44 tall at 15/600; choices are 44px pills (1.5px `--fd-line-strong`, 14/600; pressed = teal border on teal wash, teal-deep 700). The Prepare-for-tomorrow invitation (`.fd-prepare`) renders inside it. It is a quiet hairline-ruled disclosure, not a card, and its summary draws the shared rotating chevron in place of the browser's ▶ marker. `.fd-today__exam` is likewise a quiet line with a link-styled `.fd-today__examcta`, not a bordered card (2026-10-01). The disclosure starts open on each fresh page load and remains learner-collapsible. Buttons reuse `fd-btn` tokens and pressed state uses an attribute selector. Purpose choices and open state are in-memory only; standard primary/due-review/planner rules remain unchanged.

### Optional study planning (phase one, 2026-10-03)

`.fd-study-planner` is a native details disclosure around an **unstarted** Today
study plan. Its summary (`data-today-planner-toggle`) names the 5/10/20-minute
choices; the existing `.fd-block` is its child. It starts closed on reload, keeps
its state through same-session navigation and rerenders, and the preparation
chooser's Study action opens it before focusing the selected duration. Live
blocks never enter the disclosure. The expanded purpose chooser stays before
timed study; the primary picker and due-review routes are unchanged.


### Shared Library navigation (2026-10-03)

The desktop header has one **Library** destination, selected for both Essentials and
Everything. The phone disclosure uses the same **Library** label and retains Search. Its summary
marks the current Library destination, including the Everything view; the center
Essential shortcut is not incorrectly marked current for Everything.
`.fd-library__views` is the local view switch in the Library's controls row (a segmented control
since the one-thread redesign, Phase 2, 2026-10-04 -- see section 5); its two
`.fd-library__view` options carry `aria-pressed` selection and live counts. It replaces the
distant Everything footer and full-view return button. Existing Library routes remain unchanged.
Same-route dock refreshes retain the disclosure and focused choice; route changes
close it. Escape closes the disclosure and returns focus to its summary.

## Care directory search (2026-10-12)

`fd_care_search.js` renders `.fd-care-search`, `__head`, `__eyebrow`, `__finder`,
`__form`, `__query`, `__filters`, `__privacy`, `__notice`, `__count`, `__list`,
`__result`, `__meta`, `__details`, `__verification`, `__actions`, `__contact`,
`__pages` and `__foot` beneath that prefix. The `.fd-care-search__retry` button
uses the scoped button rule. Controls have 44px minimum targets and visible
focus; filters and header reflow at 640px. Results alone update during typing.
The persistent `#careDirectoryStatus.vh-live` announces result counts politely.

## G-B owner-approved controls (2026-10-13)

- `.fd-care-search__capacity` spans the bulk bar; each button has its own remaining-capacity description.
- `.fd-care-packet__outcome` retains the last bulk result and an expandable omission list, outside patient output and storage.
- `dialog.fd-care-packet__confirm` is a body-level native modal with counted heading, Keep packet first, Clear packet second; Escape/backdrop preserve state. It uses the shared theme and focus tokens.
- Category order is fixed; moves operate within a category and clear review confirmations.


### Reading comfort (original learner UX idea 6)

Settings adds a Reading comfort section before Your data, using existing `.fd-set`, `.fd-seg`, `.fd-seg__btn`, `.fd-set__note` and `.fd-btn--ghost` classes. Each choice is a normal `aria-pressed` button; Reset reading comfort restores both Standard choices. A status note reports save success or failure; failure retains the prior choice.

Reading roots carry non-action `data-fd-reader-size` / `data-fd-reader-spacing` markers. Larger/Largest set `--fd-reading-scale` to 1.15/1.3; Spacious sets `--fd-reading-leading` to 2. Standard keeps the existing typography, including the guide's existing scale and leading. Rules affect reading bodies, guide leads, section headings, examples, references, crisis blocks and both table views; tool roots carry no markers. No new class selectors or motion. The mounted reading stays intact, and the reading-place session preserves its heading and offset through reflow, including a transient signed gap above the first heading. Selecting an already painted choice never takes scroll ownership.

## Usage notice footer (L8 D3, 2026-10-27)

Rendered by `fdUsageNotice` (fd_shell.js) into `<footer id="fdUsageMount">`, a sibling after
`.fd-main` inside `.fd-shell`, **only on builds that ship the usage emitter** — empty, and therefore
hidden, everywhere else.

| Class | Element | Notes |
|---|---|---|
| `.fd-usage-foot` | `<footer id="fdUsageMount">` | `:empty` → `display:none`, so off builds keep their exact layout. Same max width as `.fd-main`; at ≤ 640px its bottom padding clears the fixed dock. Inerted by the safety pause. |
| `.fd-usage-notice` | `<p>` | One muted line (`--fd-font-xs`, `--fd-text-mid`). |
| `.fd-usage-notice__btn` | `<button data-fd-settings>` | Text-style link that opens Settings › Usage — the only opt-out writer stays the emitter. |


### OSCE stations

The teaching plan uses two `.fd-session__choices` navigation groups for duration and teaching goal. Each group marks its selected link with `aria-current="page"`.

The reader's `.fd-station` section contains role links in `.fd-station__roles`. The capacity station has two timed phases. The family meeting agenda uses a single timer. Both use `.fd-station__clock` and `.fd-station__actions`. Role views reuse the same article typography and shared buttons. The full OSCE reading is accessible from each view.

Both circuits label the current case with `.fd-circuit__case`. The facilitator uses `.fd-circuit__timer` for a fixed clock and controls above the phone dock. Each learner link has an expandable `.fd-circuit__qr` and follows its assigned roles as the group advances. The full circuit remembers the last station for each learner link on that browser.

During “Repeat the handoff,” the timer caption displays the observer’s selected feedback focus. The observer can share a link or QR code that opens the facilitator timer with that focus selected.

When the repeat ends, the primary timer button takes the facilitator to the receiver read-back. On phones up to 430px wide, a selected feedback focus shares the first row with the countdown. The controls sit on a separate row so switching from Start to Read-back leaves the focus and time readable.

### Reference excerpts — "In the paper's own words" (2026-11-25)

`fd_ref_evidence.js` appends one collapsed `<details class="fd-ref-evidence">` to the end of a
reading's list item (`li`) when the item cites a PMID or DOI that `evidence_excerpts.json` knows.
Four selectors, no new colour, no state class:

| Class | Element | Notes |
|---|---|---|
| `.fd-ref-evidence` | `details` | Sits inside the citing `li`, after the citation text. Scales with `--fd-reading-scale`. |
| `.fd-ref-evidence__toggle` | `summary` | "In the paper's own words"; a 44px touch target with the shared 3px focus ring. |
| `.fd-ref-evidence__quote` | `blockquote` | The verbatim span. Upright, not italic: it is a quotation, not emphasis. |
| `.fd-ref-evidence__meta` | `p` | Span kind and the date it was checked against the source. |

⚠ trap: the excerpt lives inside the `li`, so any rule that styles `li > *` in a reading also
reaches it. It carries text only: no links, buttons or storage.

### Question inside a reading — "Check yourself" (2026-12-25)

`fd_reading_question.js` puts one closed `<details class="fd-rq">` at the end of the section a
faculty-attested question tests. `site_build/reading_questions.json` says which page and section
(an `h2`, or the bold label a paragraph opens with on a page that has none, as in `fd_guide.js`);
the words come from the released question bank and are fetched on the first open.

| Class | Element | Notes |
|---|---|---|
| `.fd-rq` | `details` | Last thing in its section, before the next section title. Mounted before `makeCollapsible` and `fdGuideMount`, so it stays with the section. Not printed while closed. |
| `.fd-rq__toggle` | `summary` | Holds `.fd-rq__kicker` ("Check yourself") and `.fd-rq__title`. 44px, shared focus ring, `+` / `–` drawn in CSS. |
| `.fd-rq__body` | `div` | Empty until opened. `data-state` is `loading` then `ready`; it is removed when a load fails, so reopening tries again. |
| `.fd-rq__stem`, `.fd-rq__wait` | `p` | The question, or the loading / could-not-load line. |
| `.fd-rq__options` | `div[role=group]` | One `.fd-rq__option` button per choice, each with `.fd-rq__key` and `.fd-rq__text` *(no rule)*. |
| `.fd-rq__option.is-right`, `.is-missed` | `button` | Set once, after an answer. Teal for right, a heavier neutral line for missed, and always a `.fd-rq__tag` in words. Every other wrong choice is tagged with its trap name. |
| `.fd-rq__feedback` | `div[role=status]` *(no rule)* | Holds `.fd-rq__verdict`, then `.fd-rq__note` paragraphs. |

⚠ trap: answered buttons use `aria-disabled`, not `disabled`, so keyboard focus is not dropped.

**Tappable citations.** `fdRefCiteMarkup` gives each entry of the page's closing References list
`id="fd-ref-N"` and `tabindex="-1"`, and turns each bracketed number in the text above it that
names an entry into `<button type="button" class="fd-cite">N</button>` (the brackets stay text).
A tap opens a collapsed `.sec-c` section if the entry sits in one, scrolls the entry to the
middle of the screen and focuses it. One selector:

| Class | Element | Notes |
|---|---|---|
| `.fd-cite` | `button` | Inline, inherits the sentence's font; underlined teal like a link. Never inside a link, code, a heading or another button. |

### "Updated since you last opened it" (2026-11-25)

`fd_page_changed.js` keeps the page's author-set `<!-- content-updated: YYYY-MM-DD -->` marker and the
day it was opened on the device (`cw_page_seen_v1`, ref → `{v, at}`, capped at 400 pages) each time
the reader opens it. When a page the learner marked read is opened with a marker other than the one
the device last saw, one status line goes directly after the page's `h1`, once; the next open is
silent. An unmarked edit (a typo fix) never shows it. Learner reader only, never the faculty preview.

| Class | Element | Notes |
|---|---|---|
| `.fd-page-changed` | `p[role=status]` | Olive wash and rule (information, not danger). Scales with `--fd-reading-scale`. |

