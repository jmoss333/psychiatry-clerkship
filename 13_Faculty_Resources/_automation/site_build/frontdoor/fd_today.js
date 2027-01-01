/* Today -- "What should I do now?" (one-thread redesign, Phase 1, 2026-10-04).

   Order, top to bottom (docs/superpowers/specs/one-thread-handoff/README.md, Screens §1):
     0. the active-testing line (owner decision D1: one row -- title · Details · Share feedback)
     1. place: eyebrow ("Week 2 of 6 · Thursday" + Change week), week-title H1, theme line
     2. the projected-week thread (.fd-thread) -- one node per week, each routing to that week on Path
     3. the Now card (.fd-now) -- ONE shell for every primary kind
        with no week set: the first-visit starters (.fd-starters) follow it, and the offline
        receipt moves from here to after the chooser
     4. "Also today" -- the device-store rows that did not win, as flat rows with a status mark;
        in the week a Case of the Week ships, its announcement row sits here too (fdNewCase)
     5. the preparation chooser (fdTodayPurpose; the shell owns its open state)
     6. "This week" -- the week's rows, with "N of M done" at the right; above them its listening,
        one button (fd_player.js), where the week has any
     7. "On the unit this week" -- derived from longitudinal_case.json, only where the tool ships
     8. the rail (desktop): Safety kit, Quick tools, Learning activity & review
   Removed from Today: the seven-day activity strip (D2 -- fdConsistency still renders, inside
   Learning activity & review), the daily pick (reachable from the Library), and the phone pills'
   order:-1 hoist.

   Both the desktop rail (.fd-rail) and the phone pill row (.fd-quicktools--pills) are ALWAYS
   emitted from the same quickTools list -- this file does not branch on a device/viewport flag.
   frontdoor.css ships the breakpoint that picks between them, so a single render is correct at
   any viewport and a live resize or tablet rotation needs no re-render. The same holds for the
   Learning activity & review link: once in the rail, once under the pills.

   Pure: no DOM, no browser storage, no reading the system clock directly. "Now" arrives as
   state.nowMs so the day name and the exam countdown are testable without depending on when the
   test happens to run -- see tests/fd-today.test.mjs. Injected via /*__FD_TODAY__*\/ (see
   SNIPPET_MARKERS in common.py). ES5 only: var/function, no const/let/arrow functions/template
   literals -- matches the other frontdoor/ modules.

   ---- Composition: what the shell hands in ----------------------------------------------------
   The device-store rows (the SRS due count, the question-bank capsule, the live timed block, the
   last opened reading, the capture list) read runtime stores this pure renderer cannot see. Until
   2026-10-04 the shell string-spliced them in at an HTML-comment marker after the lead card. That
   marker is gone: the shell (spa_index.html fdTodayLive) now resolves every runtime face and
   hands the RESULTS in on state, and this file composes the page in one place --
     state.primaryKind  which kind won (fdTodayPrimary); undefined keeps the pre-picker render
     state.nowHtml      the winning device-store face, when a device-store kind won
     state.alsoRows     [{mark, count, share, html}] the faces that did not win, in order
     state.purposeHtml  the preparation chooser (fdTodayPurpose, rendered by the shell)
     state.offlineHtml  the offline-readiness receipt
     state.statusHtml   a bare status line after the Also rows (the concept-count status, no due row)
     state.listeningHtml the week's listening (fdPlayer.weekHtml), or '' where it has none
     state.caseWeek     fdWeekCaseStep(...) -- this week's step of the longitudinal case, or null
     state.dailyPatients the build-injected FD_DAILY_PATIENTS ([{id, drill, patient}]), raw;
                        fdDailyPatient picks the day's one.
     state.five         Today's five ({state, tally, more, missed}, fdTodayFive below); with it the page
                        opens on one card and folds the rest, without it every line below holds
     state.folds        {week, more}: which folds of that page are open (the shell owns them)
     state.pickUp       the kind of device-store row to keep in sight under the card, or ''
     state.newCase      the build-injected FD_COTW_NEWEST ({slug, title, date}), raw; fdNewCase
                        decides from state.nowMs whether Today announces it this week
   -- which is the same contract state.offlineHtml already used. Every field is optional, so a
   fixture that passes none of them renders Today exactly as a learner with empty stores sees it.

   Copy rule: every string here ships to BOTH sites unrebranded -- audience-neutral, no
   MS3/clerkship/student/shelf/resident/UNE/MMC/Sanford. The exam countdown comes verbatim from
   fdExamCountdown() (fd_state.js) rather than being reworded here, so this file never spells
   "Exam" itself. */

var FD_TODAY_DAYNAMES=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

/* Pure progress arithmetic, split out because it is what the Now card's meta line, the "N of M
   done" label and the week-complete state all read -- three surfaces that must never disagree. */
function fdTodayProgress(items, doneMap){
  var done=0, next=null, d=doneMap||{}, list=items||[];
  for(var i=0;i<list.length;i++){
    if(d[list[i].ref]===true) done++;
    else if(!next) next=list[i];
  }
  return { done: done, total: list.length, pct: list.length?Math.round(done*100/list.length):0, next: next };
}

/* ---- One Thing First: the priority rule (2026-09-16) -------------------------------------
   Today shows exactly one primary action. fdTodayPrimary picks it as the first true row of
   FD_TODAY_PRIMARY_ORDER, top-down, from plain inputs the shell already derives (the question
   bank capsule, the live timed block, the SRS due count, this week's progress, the last opened
   item). Pure: no store, no clock -- the shell resolves every input, this file only ranks.

   The order is ONE array on purpose. Assumption A1 in the handoff -- "unfinished outranks
   reviews due" -- was approved on a preview, not answered directly; reversing it is a swap of
   two entries here plus the expected column of the picker table in tests/fd-today.test.mjs,
   and nothing else moves.

   Kinds: resume (a capsule with questions left), block (a live block with a next step), read
   (cw_last names an undone read in this week that is not already the Continue target), due
   (reviews due), week (Continue the week), ahead (week complete: look ahead), setup (no week).
   The first three are one row in the learner-facing rule ("Pick up where you left off"); they
   stay distinct here because each renders a different face inside the one Now-card shell. */
var FD_TODAY_PRIMARY_ORDER=['resume','block','read','due','week','ahead','setup'];

/* The four kinds whose face the SHELL renders (fd_due.js / fd_block.js over runtime stores) and
   hands in as state.nowHtml. The other three (week, ahead, setup) are this file's own lead card. */
var FD_TODAY_DEVICE_KINDS=['resume','block','read','due'];

function fdTodayPrimaryHolds(kind, inp){
  var wp=inp.weekProgress||{};
  if(kind==='resume') return typeof inp.capsuleLeft==='number'&&inp.capsuleLeft>0;
  if(kind==='block') return !!inp.blockNext;
  if(kind==='read'){
    var lr=inp.lastRead;
    return !!lr&&lr.kind==='read'&&lr.done!==true&&lr.isContinueTarget!==true;
  }
  if(kind==='due') return typeof inp.dueTotal==='number'&&inp.dueTotal>0;
  if(kind==='week') return inp.hasWeek===true&&!!wp.next;
  if(kind==='ahead') return inp.hasWeek===true&&typeof wp.total==='number'&&wp.total>0&&wp.done===wp.total;
  if(kind==='setup') return inp.hasWeek!==true;
  return false;
}

function fdTodayPrimary(inputs){
  var inp=inputs||{};
  for(var i=0;i<FD_TODAY_PRIMARY_ORDER.length;i++){
    if(fdTodayPrimaryHolds(FD_TODAY_PRIMARY_ORDER[i], inp)) return {kind:FD_TODAY_PRIMARY_ORDER[i]};
  }
  /* A week with no items: nothing is next and nothing is complete. Continue is still the honest
     lead -- it previews the next week. */
  return {kind:'week'};
}

/* Resolves the last opened ref against THIS week's items. Null when it is not a week item (a
   library read, a tool from the rail, nothing opened yet): the row is about picking the week
   back up, not a general history. done and isContinueTarget ride along so the picker's "read"
   row and the shell's Also-today list read one object. */
function fdTodayLastRead(ref, weekItems, progress, doneMap){
  if(typeof ref!=='string'||!ref) return null;
  var list=weekItems||[], d=doneMap||{}, it=null;
  for(var i=0;i<list.length;i++){ if(list[i]&&list[i].ref===ref){ it=list[i]; break; } }
  if(!it) return null;
  var target=(progress&&progress.next)?progress.next.ref:null;
  return {ref:it.ref, kind:it.kind, title:it.title, minutes:it.minutes,
    done:d[it.ref]===true, isContinueTarget:target===it.ref};
}

/* The type chip, shared by the row and the Continue card. A reading is the default kind, so it
   carries no chip -- its minutes say enough, and a "read" pill on every row was noise (2026-10-01
   design pass). Only the exceptions are labelled: a tool, and a rights reference, which is
   kind 'tool' but reads "reference". */
function fdKindChip(it){
  if(!it||it.kind!=='tool') return '';
  return '<span class="fd-chip is-tool">'+(it.rights?'reference':'tool')+'</span>';
}

/* Shared week-item row -- CLASS-INVENTORY's Shared Components section (.fd-row, .fd-check,
   .fd-chip, ...). The checkmark glyph is ALWAYS emitted; .fd-check's CSS toggles its colour
   (transparent vs filled) rather than the markup toggling the glyph itself, so a screenshot at
   any state still has the character to colour.

   ---- Why the glyph is aria-hidden and the state lives on the button --------------------------
   Same treatment, same reasoning as fd_sheet.js:157-176, which this row must not diverge from.
   Emitting the character in both states is right visually and a lie when announced: a screen
   reader reads it regardless of colour, so an UNDONE row announced as "✓ Page A" tells the user
   an item is finished when it is not, and the only thing distinguishing the two states was
   colour -- WCAG 1.4.1 and 4.1.2 both. So the glyph is decoration (aria-hidden="true") and the
   real state moves to aria-pressed on the button, which is the toggle. The glyph gains a bare
   wrapper span purely to have something to hang aria-hidden on -- it carries no class, so no rule
   matches it; .fd-check is display:flex and the character was already an anonymous flex item,
   which the span now simply names. The button keeps its accessible name from the title attribute
   it already had ("Mark done"), which the ✓ text content used to override.

   fd_path.js's detail card renders through this same function (compact=true), so Path inherits
   the fix rather than needing its own; tests/fd-path.test.mjs pins that it did.

   is-just-done is never applied here -- it is a transient "the user just clicked this" flag with
   no field in this renderer's state shape, and belongs to the DOM-side click handler, not this
   pure render. The row carries no per-row entrance delay any more (one-thread redesign: the
   stagger is removed from Today, and under prefers-reduced-motion there is no animation at
   all); idx stays in the signature so every caller and test is unchanged.

   compact is optional (falsy for every existing call site, so nothing else changes): fd_path.js's
   detail card uses the same row with the card treatment stripped (CLASS-INVENTORY's
   ".fd-row.is-compact"), and passes true rather than this file growing a second, drifting copy
   of the row markup. */
function fdRow(it, idx, doneMap, compact){
  var on=(doneMap||{})[it.ref]===true;
  var titleCls=on?'fd-row__title is-done':'fd-row__title';
  var checkCls=on?'fd-check is-done':'fd-check';
  /* A rights reference reads "reference": the page teaches administration and points at the
     official form. Calling it a tool is what sent a learner reaching for a scorer to a removal
     notice. The chip is the only thing that changes -- kind stays 'tool' so the page still loads
     from /tools/. */
  var minLabel=(it.kind!=='tool'&&typeof it.minutes==='number')?(it.minutes+' min'):'';
  var rowCls=compact?'fd-row is-compact':'fd-row';
  var editionMeta=fdEditionCoreMetaMarkup(it);
  /* The name carries the item and tracks the state, so nine toggles in a week list are nine
     distinct announcements ("Mark done: Interview & MSE") rather than "Mark done" nine times,
     and the name says what the NEXT press does rather than restating aria-pressed. */
  var toggleName=(on?'Mark undone: ':'Mark done: ')+it.title;
  return '<div class="'+rowCls+'">'+
    '<button type="button" class="'+checkCls+'" data-fd-toggle="'+fdEsc(it.ref)+'" '+
      'title="'+fdEsc(toggleName)+'" aria-pressed="'+(on?'true':'false')+'">'+
      '<span aria-hidden="true">✓</span></button>'+
    '<button type="button" class="fd-row__open" data-fd-open="'+fdEsc(it.ref)+'">'+
      '<span class="fd-row__content"><span class="'+titleCls+'">'+fdRowTitleMarkup(it.title)+'</span>'+editionMeta+'</span>'+
      '<span class="fd-row__meta">'+
        fdKindChip(it)+
        '<span class="fd-row__min">'+fdEsc(minLabel)+'</span>'+
      '</span>'+
    '</button>'+
  '</div>';
}

/* The Continue card. When the week is finished (progress.next is null but the week had items)
   the button re-targets to a preview of next week instead of an item, so it carries data-fd-tab
   + data-fd-view-week rather than data-fd-open. The view attribute is intentionally distinct from
   setup-only data-fd-week, so the two actions cannot collide. The next target comes from the
   projected path: its final week reviews itself rather than inventing another.

   Inside the Now card the whole card is the control, so its "one button" is a SPAN styled as the
   filled teal button (.fd-continue__cta) -- a <button> inside a <button> is invalid markup and the
   controller would see one click twice. The count and minutes-left line is the card's meta. */
function fdContinue(index, state, wk, progress, primary){
  /* primary===false demotes the card (a device-store row won Today's one primary slot);
     undefined means primary, so every caller and test that predates the picker renders exactly
     as before. */
  var isPrimary=primary!==false;
  var isComplete=progress.total>0&&progress.done===progress.total;
  var suggested=index.path&&index.path.id==='ms3-six-week';
  var kickerCls=isComplete?'fd-continue__kicker is-complete':'fd-continue__kicker';
  var kickerText=isComplete?('Week '+fdEsc(state.week)+(suggested?' activities complete':' complete')):('Continue · Week '+fdEsc(state.week));
  var titleText, openAttrs, chip='', dockLabel='Continue', ctaText='Continue →';
  if(progress.next){
    titleText=progress.next.title;
    openAttrs=' data-fd-open="'+fdEsc(progress.next.ref)+'"'+
      (progress.next.kind==='read'?' data-fd-reading-resume="1"':'');
    /* Same chip rule as fdRow: a rights reference reads "reference", never "tool". */
    chip=fdKindChip(progress.next);
  } else {
    var nextWeek=fdNextWeek(index,state.week);
    var target=nextWeek?nextWeek.n:state.week;
    titleText=(nextWeek?'Preview Week ':'Review Week ')+target;
    dockLabel=nextWeek?'Preview week':'Review week';
    ctaText=dockLabel+' →';
    openAttrs=' data-fd-tab="path" data-fd-view-week="'+fdEsc(target)+'"';
  }
  var done=fdProgressForWeek(index,state,state.week), leftMin=0;
  for(var i=0;i<wk.items.length;i++){
    if(done[wk.items[i].ref]!==true&&typeof wk.items[i].minutes==='number') leftMin+=wk.items[i].minutes;
  }
  var leftLabel=leftMin>0?('~'+leftMin+' min left'):'';
  /* The week as segments, one per activity, filled from the left as they are done (2026-10-01
     design pass). It replaces the "0%" ring: a percentage of a short list told the learner less
     than the list's own shape does. Decorative -- the count beside it is the accessible text. */
  var segs='';
  for(var s=0;s<progress.total;s++){
    segs+='<span class="fd-continue__seg'+(s<progress.done?' is-done':'')+'"></span>';
  }
  var out='<button type="button" class="'+(isPrimary?'fd-continue':'fd-continue is-secondary')+'"'+openAttrs+
    (isPrimary?' data-fd-dock-source="primary-'+(isComplete?'ahead':'week')+'" data-fd-dock-label="'+dockLabel+'"':'')+'>'+
    '<span class="fd-continue__body">'+
      '<span class="'+kickerCls+'">'+kickerText+'</span>'+
      '<span class="fd-continue__title">'+fdEsc(titleText)+chip+(isPrimary?'':' →')+'</span>'+
    '</span>'+
    (isPrimary?'<span class="fd-continue__cta" aria-hidden="true">'+fdEsc(ctaText)+'</span>':'')+
    '<span class="fd-continue__meta">'+
      '<span class="fd-continue__count">'+progress.done+' of '+progress.total+(suggested?' activities done':' done')+'</span>'+
      '<span class="fd-continue__left">'+leftLabel+'</span>'+
    '</span>'+
    (segs?'<span class="fd-continue__segs" aria-hidden="true">'+segs+'</span>':'')+
  '</button>';
  /* Week complete AND primary: the look-ahead card leads, and a learner with time left wants
     questions, not a preview. A sibling, never nested -- a button inside a button is invalid
     markup and the controller would see one click twice. */
  if(isComplete&&isPrimary){
    out+='<button type="button" class="fd-btn fd-btn--ghost fd-freshset" data-fd-open="question-bank-practice.html">Practice a fresh set →</button>';
  }
  return out;
}

/* The setup face of the Now card (no week set). Same kicker / title / button shape as every other
   face; the button is a span for the same reason as fdContinue's. */
function fdSetupCta(primary){
  return '<button type="button" class="fd-setupcta" data-fd-change-week'+
    (primary===false?'':' data-fd-dock-source="primary-setup" data-fd-dock-label="Set rotation week"')+'>'+
    '<span style="flex:1">'+
      '<span class="fd-setupcta__kicker">30-second setup</span>'+
      '<span class="fd-setupcta__title">Set your rotation week → get a real Today</span>'+
    '</span>'+
    '<span class="fd-setupcta__cta" aria-hidden="true">Set rotation week</span>'+
  '</button>';
}

/* First-visit starters (2026-11-09). A learner with no week set saw the setup card and an empty
   "Also today" -- nothing on the first screen said what this site can DO. These three rows name
   the practice tools a newcomer is least likely to find alone. Rules:
     - only when no week is set: once a week exists, Today is the week's page and One Thing First
       owns the column. The setup card above stays the ONE filled button; these are quiet rows.
     - only tools this site ships (index.byRef) -- a missing tool drops its row, and no rows means
       no section, so a fixture or an edition without them renders exactly as before.
     - data-fd-open, the same action Quick tools uses; nothing is stored and nothing is counted.
   Copy is audience-neutral (the copy rule at the top of this file). */
var FD_TODAY_STARTERS=[
  {ref:'sp-interview.html',title:'Interview a patient',
    line:'Practice an admission interview with a simulated patient, then read the feedback.'},
  {ref:'one-patient-six-weeks.html',title:'Follow one patient',
    line:'A fictional admission told in chapters, from the first day to discharge.'},
  {ref:'question-bank-practice.html',title:'Answer practice questions',
    line:'Short sets, with the reasoning behind every answer.'}
];

function fdTodayStarters(index){
  var byRef=(index&&index.byRef)||{}, rows='', i, s;
  for(i=0;i<FD_TODAY_STARTERS.length;i++){
    s=FD_TODAY_STARTERS[i];
    if(!Object.prototype.hasOwnProperty.call(byRef,s.ref)) continue;
    rows+='<button type="button" class="fd-starter" data-fd-open="'+fdEsc(s.ref)+'">'+
      '<span class="fd-starter__body">'+
        '<span class="fd-starter__title">'+fdEsc(s.title)+'</span>'+
        '<span class="fd-starter__line">'+fdEsc(s.line)+'</span>'+
      '</span>'+
      '<span class="fd-starter__go" aria-hidden="true">Open →</span>'+
    '</button>';
  }
  if(!rows) return '';
  return '<section class="fd-starters" aria-labelledby="fd-starters-title">'+
    '<h2 class="fd-sectionhead" id="fd-starters-title">Or try one of these first</h2>'+
    '<div class="fd-starters__list">'+rows+'</div></section>';
}

/* .fd-quicktool is the same element in the rail and in the pill row (CLASS-INVENTORY's ⚠) --
   this is the one function that renders it, called from both branches in fdToday. */
/* A rail is ~250px wide, so a title with a subtitle after an em dash ("The Interview Room — AI
   Standardized Patient") always truncated mid-word. The rail shows the part before the dash; the
   full title stays on the button as its tooltip (2026-10-01 design pass). */
function fdQuickToolLabel(title){
  var t=String(title||''), cut=t.indexOf(' — ');
  return cut>0?t.slice(0,cut):t;
}

/* The same split for a week row's title, kept in the markup rather than cut: the subtitle sits in
   its own span that a phone hides visually (frontdoor.css, max-width 640px) but a screen reader
   still reads, so the row's name and textContent are the full title at every width. */
function fdRowTitleMarkup(title){
  var t=String(title||''), short=fdQuickToolLabel(t);
  return short===t?fdEsc(t):fdEsc(short)+'<span class="fd-row__sub">'+fdEsc(t.slice(short.length))+'</span>';
}

function fdQuickToolBtn(it){
  var label=fdQuickToolLabel(it.title);
  return '<button type="button" class="fd-quicktool" data-fd-open="'+fdEsc(it.ref)+'"'+
    (label!==it.title?' title="'+fdEsc(it.title)+'"':'')+'>'+
    '<span class="fd-quicktool__dot"></span>'+
    '<span class="fd-quicktool__label">'+fdEsc(label)+'</span>'+
  '</button>';
}

/* Kit cards open a protocol directly rather than the kit overview the header's Safety button
   opens, so data-fd-safety carries the item's ref as a payload here instead of standing bare the
   way it does on .fd-safetybtn -- same attribute, reused rather than inventing a second one. */
function fdKitCard(k){
  return '<button type="button" class="fd-kitcard" data-fd-safety="'+fdEsc(k.item.ref)+'">'+
    '<span style="flex:1;min-width:0">'+
      '<span class="fd-kitcard__title">'+fdEsc(k.item.title)+'</span>'+
      '<span class="fd-kitcard__sub">'+fdEsc(k.sub)+'</span>'+
    '</span>'+
  '</button>';
}

/* The Learning activity & review link. Emitted twice by fdToday -- once in the rail and once under
   the phone pills -- for the same CSS-decides reason as the quick tools; the two never render at
   the same width. */
function fdProgressAccess(){
  return '<button type="button" class="fd-progresscard" data-fd-progress>'+
    '<span class="fd-progresscard__title">Learning activity &amp; review</span>'+
    '<span class="fd-progresscard__meta">Coverage · blueprint · calibration →</span>'+
  '</button>';
}

/* The plan card (state.plan, resolved by the shell's fdPlanToday): the visible door to the formative
   placement and, once it is done, to the plan. It follows the Now card and the offline receipt and is
   outlined, never filled, so One Thing First keeps its one primary. data-fd-progress="plan"
   is an ordinary Progress open for the controller, which then asks the shell to mount the plan. */
function fdPlanCard(plan){
  if(!plan||(plan.status!=='build'&&plan.status!=='ready')) return '';
  var kicker,title,line,cta,start=plan.start||[],unknown=plan.unknown||[];
  if(plan.status==='build'){
    kicker='Optional'; title='Build my plan'; cta='Start →';
    line='Answer a short set of questions and get a '+plan.weekCount+'-week plan that shows where to start. Not graded; your answers stay on this device.';
  } else {
    kicker='Your focus this week'; cta='Open my plan →';
    title=start.length?start.join(', '):(unknown.length?unknown.join(', '):'Keep going');
    line=start.length?'You missed a question in '+(start.length===1?'this area':'each of these areas')+', so start here.'
      :(unknown.length?'You have not answered a question here yet.':'Nothing is flagged in this week’s areas.');
  }
  return '<button type="button" class="fd-plancard" data-fd-progress="plan">'+
    '<span class="fd-plancard__body">'+
      '<span class="fd-plancard__kicker">'+fdEsc(kicker)+'</span>'+
      '<span class="fd-plancard__title">'+fdEsc(title)+'</span>'+
      '<span class="fd-plancard__line">'+fdEsc(line)+'</span>'+
    '</span>'+
    '<span class="fd-plancard__go" aria-hidden="true">'+cta+'</span>'+
  '</button>';
}

/* Week-relevant tools first, then the rest of the library's tools (sorted by ref for
   determinism, matching fdLibraryOnlyReads' own tie-break) fill out to 5. The prototype pins two
   tools by an id this repo's data does not carry, so this is a re-derivation from the join index
   rather than a port of that exact list -- CLASS-INVENTORY's ×5 cap is what is actually
   contractual here, not the selection order past "this week's tools first". */
/* Rights references are excluded: Quick Tools is the reach-for-it-mid-shift rail, and a page
   whose purpose is to say the instrument is not reproduced here is the opposite of that. */
var FD_QUICKTOOLS_PREFERRED=['mse.html','capacity.html','withdrawal.html','violence.html','interaction-cards.html'];

function fdQuickTools(index, weekItems, toolPins){
  var out=[], seen={}, i, ref;
  for(i=0;i<weekItems.length;i++){
    if(weekItems[i].kind==='tool'&&!weekItems[i].rights&&!seen[weekItems[i].ref]){ out.push(weekItems[i]); seen[weekItems[i].ref]=true; }
  }
  /* Fill to five from a short, fixed list of on-shift tools first (2026-09-26), then the rest by
     ref as before, so the fallback leads with bedside tools rather than with the alphabet. A ref a
     site does not ship is skipped, so one list serves both sites. */
  for(i=0;i<FD_QUICKTOOLS_PREFERRED.length&&out.length<5;i++){
    ref=FD_QUICKTOOLS_PREFERRED[i];
    var pick=index.byRef[ref];
    if(pick&&pick.kind==='tool'&&!pick.rights&&!pick.searchOnly&&!seen[ref]){ out.push(pick); seen[ref]=true; }
  }
  if(out.length<5){
    var all=[];
    for(ref in index.byRef){
      if(index.byRef[ref].kind==='tool'&&!index.byRef[ref].rights&&!index.byRef[ref].searchOnly) all.push(index.byRef[ref]);
    }
    all.sort(function(a,b){ return a.ref<b.ref?-1:(a.ref>b.ref?1:0); });
    for(i=0;i<all.length&&out.length<5;i++){
      if(!seen[all[i].ref]){ out.push(all[i]); seen[all[i].ref]=true; }
    }
  }
  return toolPins&&toolPins.length&&typeof fdToolPinsSelect==='function'
    ?fdToolPinsSelect(index,toolPins,out):out.slice(0,5);
}

/* Seven-day activity strip. state.activityDays arrives pre-derived (fdActivityDays, fd_state.js:
   seven booleans, oldest first, ending today) so this stays a pure function of state + nowMs.
   Renders nothing until the learner has been active on at least one of the seven days: a fresh
   device gets no "0 of the last 7 days" line to be nagged by. The dots are decoration -- the
   sentence carries the meaning, so the wrapper is one image with the sentence as its name and
   the dot row is hidden from assistive tech (same treatment as the ✓ glyph in fdRow). Day
   letters are derived by walking back from nowMs with the local Date constructor, which keeps
   DST transitions from shifting a label.
   Owner decision D2 (2026-10-04): this no longer renders on Today. The shell mounts it at the top
   of Learning activity & review (spa_index.html fdProgressMarkup) instead, which is where the
   rest of the learner's own record already lives. */
function fdConsistency(activityDays, nowMs){
  var days=Object.prototype.toString.call(activityDays)==='[object Array]'?activityDays:[];
  if(days.length!==7) return '';
  var count=0, i;
  for(i=0;i<7;i++){ if(days[i]===true) count++; }
  if(count===0) return '';
  var base=new Date(nowMs), dots='';
  if(isNaN(base.getTime())) return '';
  for(i=0;i<7;i++){
    var d=new Date(base.getFullYear(), base.getMonth(), base.getDate()-(6-i));
    var letter=FD_TODAY_DAYNAMES[d.getDay()].charAt(0);
    dots+='<span class="fd-consistency__day">'+
      '<span class="fd-consistency__dot'+(days[i]===true?' is-on':'')+'"></span>'+
      '<span class="fd-consistency__label">'+letter+'</span>'+
    '</span>';
  }
  var text='Active '+count+' of the last 7 days';
  return '<div class="fd-consistency" role="img" aria-label="'+text+'">'+
    '<span class="fd-consistency__dots" aria-hidden="true">'+dots+'</span>'+
    '<span class="fd-consistency__text" aria-hidden="true">'+text+'</span>'+
  '</div>';
}

/* The active-testing line (owner decision D1, 2026-10-04): ONE row at the very top of Today --
   the existing title, a "Details" disclosure that reveals the existing sentence verbatim, and the
   existing "Share feedback" launcher. Copy and the no-PHI boundary are unchanged; nothing is
   removed, only folded. The pgfb-b class deliberately routes through the shell's existing private
   feedback launcher, while data-fb-context tells the form this came from Today rather than from
   a specific learning page.
   `open`: the page with Today's five has the line last, with room for the sentence, so it is not folded. */
function fdPilotFeedback(open){
  var copy='<div class="fd-pilot__copy"><p>Use it alongside your official rotation materials and supervision. Tell us what helped, what was unclear, or what did not work.</p></div>';
  return '<section class="fd-pilot" aria-labelledby="fd-pilot-title">'+
    '<h2 class="fd-pilot__title" id="fd-pilot-title">This learning site is in active testing</h2>'+
    (open?copy:'<details class="fd-pilot__details"><summary class="fd-pilot__more">Details</summary>'+copy+'</details>')+
    '<button type="button" class="fd-pilot__button pgfb-b" data-fb-context="Today landing page">Share feedback</button>'+
  '</section>';
}

/* ---- The projected-week thread ----------------------------------------------------------------
   One node per projected week, in path order. A week is DONE only when every item in it is done
   for that week (fdProgressForWeek -- week-scoped, #949), never merely because it is in the past:
   the thread must not mark work complete that the learner has not done. The current week carries
   aria-current="step"; the node is a button that previews that week on Path through the same
   data-fd-tab + data-fd-view-week pair the completed Continue card already uses, so browsing the
   thread never changes the learner's week. Labels are the week titles; a phone shows only the
   current one (CSS). The connector after a done week is teal, otherwise the control line (CSS
   reads .is-done on the step). Renders nothing without a valid projected path.
   Label in Name (WCAG 2.5.3): the node's name "Week N: <title>" must contain the visible text in
   order, and that text is the mark then the label. The space between the two spans is what keeps
   them two words ("1 Foundations", not "1Foundations") when a checker joins inline text with no
   separator, as axe 4.14's label-content-name-mismatch does. The node is a flex column, so the
   space renders nothing; do not drop it. */
function fdThread(index, state){
  var idx=index||{}, st=state||{};
  if(!fdActivePathValid(idx)) return '';
  var weeks=idx.weeks, cur=(typeof st.week==='number'&&!isNaN(st.week))?st.week:null;
  var out='<nav class="fd-thread" aria-label="Rotation weeks"><ol class="fd-thread__list">';
  for(var i=0;i<weeks.length;i++){
    var w=weeks[i], items=fdItemsForWeek(idx,w.n);
    var p=fdTodayProgress(items,fdProgressForWeek(idx,st,w.n));
    var isDone=p.total>0&&p.done===p.total, isCur=cur===w.n;
    var cls='fd-thread__step'+(isDone?' is-done':'')+(isCur?' is-current':'');
    var name='Week '+w.n+': '+w.title+(isCur?' (current week)':(isDone?' (done)':''));
    out+='<li class="'+cls+'">'+
      '<button type="button" class="fd-thread__node" data-fd-tab="path" data-fd-view-week="'+fdEsc(w.n)+'"'+
        (isCur?' aria-current="step"':'')+' aria-label="'+fdEsc(name)+'">'+
        '<span class="fd-thread__mark" aria-hidden="true">'+(isDone?'✓':fdEsc(w.n))+'</span> '+
        '<span class="fd-thread__label" aria-hidden="true">'+fdEsc(w.title)+'</span>'+
      '</button></li>';
  }
  return out+'</ol></nav>';
}

/* ---- "On the unit this week" -----------------------------------------------------------------
   Pure derivation over longitudinal_case.json (read-only; the build inlines it as FD_CASE_ARC and
   the shell hands the parsed object in, so the section exists at first render). Returns this
   week's step of the longitudinal case, or null when the tool does not ship for the site, the week
   has no matching entry, or the data is not what the tool itself expects. Nothing here edits the
   case: the week title, learnerTask and handoff render verbatim, and the deep link is the tool's
   existing ?week=N. */
var FD_CASE_TOOL_REF='one-patient-six-weeks.html';

function fdWeekCaseStep(index, caseData, week){
  var tool=index&&index.byRef&&index.byRef[FD_CASE_TOOL_REF];
  if(!tool||tool.kind!=='tool') return null;
  if(typeof week!=='number'||isNaN(week)||week<1) return null;
  var weeks=caseData&&caseData.weeks;
  if(Object.prototype.toString.call(weeks)!=='[object Array]') return null;
  var w=weeks[week-1];
  if(!w||typeof w.title!=='string'||typeof w.learnerTask!=='string') return null;
  return {n:week, title:w.title, learnerTask:w.learnerTask,
    handoff:typeof w.handoff==='string'?w.handoff:'', ref:FD_CASE_TOOL_REF, governance:tool.governance};
}

function fdUnitWeek(step){
  if(!step) return '';
  var n=fdEsc(step.n);
  return '<section class="fd-unit" aria-labelledby="fd-unit-title">'+
    '<span class="fd-unit__line" aria-hidden="true"></span>'+
    '<div class="fd-unit__body">'+
      '<span class="fd-unit__kicker">On the unit this week · Case Journeys, week '+n+'</span>'+
      '<h2 class="fd-unit__title" id="fd-unit-title">'+fdEsc(step.title)+'</h2>'+
      governanceBadge(step.governance,{compact:true})+
      '<p class="fd-unit__task">'+fdEsc(step.learnerTask)+'</p>'+
      (step.handoff?'<p class="fd-unit__handoff"><strong>Carry it to rounds:</strong> '+fdEsc(step.handoff)+'</p>':'')+
      /* A real link, not a ref-only data-fd-open: the Front Door action drops query parameters,
         and the tool's week lives in ?week=N (same precedent as fdDueRow's lane link). */
      '<a class="fd-btn fd-btn--ghost fd-unit__open" href="?tool='+fdEsc(step.ref)+'&amp;week='+n+'">Open case week '+n+'</a>'+
    '</div></section>';
}

/* ---- "Also today": the device-store rows that did not win --------------------------------------
   Each row the shell hands in is wrapped with its status mark (spec "Status marks"): a due count in
   an olive ring, a partly filled teal ring for work in progress (share = the fraction done, as a
   custom property the CSS conic reads), a plain ring for not-started, "＋" for saved questions.
   The wrapper carries the mark; the face inside keeps its own markup (fd_due.js / fd_block.js)
   and frontdoor.css flattens it to a row under .fd-alsolist. */
function fdAlsoRow(row){
  var r=row||{}, mark=r.mark||'ring', attrs=' data-fd-mark="'+fdEsc(mark)+'"';
  if(typeof r.count==='number') attrs+=' data-fd-count="'+fdEsc(r.count)+'"';
  if(typeof r.share==='number') attrs+=' style="--mark-share:'+Math.max(0,Math.min(100,Math.round(r.share)))+'%"';
  return '<div class="fd-also__row"'+attrs+'>'+(r.html||'')+'</div>';
}

/* ---- "New this week": the Case-of-the-Week announcement row -----------------------------------
   Pure over the build-injected FD_COTW_NEWEST ({slug, title, date} from cotw_archive_block.newest,
   the same data that renders the index's "Newest case" line) and state.nowMs. The registry date is
   the trigger: the row renders on that calendar day and the six after it (local time, like the day
   name above), then disappears on its own -- Today announces a case the week it ships and never
   carries a stale one. Null for anything malformed, so a build with no edition renders nothing.
   The row is never the Now card: One Thing First keeps the learner's own work ahead of an
   announcement, so it joins the "Also today" list after the week row and before saved questions. */
var FD_NEWCASE_WINDOW_DAYS=7;

function fdNewCaseStamp(d){ return d.getFullYear()*10000+(d.getMonth()+1)*100+d.getDate(); }

function fdNewCase(newest, nowMs){
  var n=newest||{};
  if(typeof n.slug!=='string'||!n.slug||typeof n.title!=='string'||!n.title) return null;
  var m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof n.date==='string'?n.date:'');
  if(!m||typeof nowMs!=='number'||isNaN(nowMs)) return null;
  var y=+m[1], mo=+m[2]-1, d=+m[3], today=fdNewCaseStamp(new Date(nowMs));
  if(today<fdNewCaseStamp(new Date(y,mo,d))||today>=fdNewCaseStamp(new Date(y,mo,d+FD_NEWCASE_WINDOW_DAYS))) return null;
  return {slug:n.slug, title:n.title};
}

/* `item` is the index entry for the slug (searchResources puts every shipped case in byRef with
   its manifest governance), so a case still awaiting faculty review carries the same compact
   pending mark the Safety kit and "On the unit this week" use -- an announcement never outranks
   the page's own review state. */
function fdNewCaseRow(c, item){
  if(!c) return '';
  return '<button type="button" class="fd-newcase" data-fd-open="'+fdEsc(c.slug)+'">'+
    '<span class="fd-newcase__kicker">New this week · Case of the Week</span>'+
    '<span class="fd-newcase__title">'+fdEsc(c.title)+'</span>'+
    governanceBadge(item&&item.governance,{compact:true})+
    '<span class="fd-newcase__action">Open →</span>'+
  '</button>';
}

/* ---- "One patient today": one made-up drill patient a day ---------------------------------------
   Pure over the build-injected FD_DAILY_PATIENTS ([{id, drill, patient}] from daily_patients.py: the
   pharmacy page's own patients whose drug cards are all signed) and state.nowMs. The calendar day
   picks the patient, so everyone on the unit sees the same one and can talk it over before rounds.
   Nothing is stored, and the row does not know whether it was answered. Opening it starts the drill
   on that patient. It is never the Now card: it joins Also today after the learner's own rows and
   before the announcements. An empty or malformed list renders nothing. */
function fdDailyPatient(patients, nowMs){
  if(Object.prototype.toString.call(patients)!=='[object Array]'||!patients.length) return null;
  if(typeof nowMs!=='number'||isNaN(nowMs)) return null;
  var d=new Date(nowMs), day=Math.round(Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000);
  var p=patients[day%patients.length];
  return p&&/^[a-z0-9-]{1,60}$/.test(p.id)&&p.patient&&p.drill?p:null;
}

function fdDailyPatientRow(p, item){
  if(!p||!item) return '';
  return '<button type="button" class="fd-newcase fd-newcase--patient" data-fd-open="'+fdEsc(item.ref)+'" data-fd-patient="'+fdEsc(p.id)+'">'+
    '<span class="fd-newcase__kicker">One patient today · '+fdEsc(p.drill)+'</span>'+
    '<span class="fd-newcase__title">'+fdEsc(p.patient)+'</span>'+
    governanceBadge(item.governance,{compact:true})+
    '<span class="fd-newcase__action">Answer →</span>'+
  '</button>';
}

/* ---- "Updated since you read it": readings an author corrected after the learner read them -------
   Pure over three inputs the shell hands in: state.contentUpdates, the build-injected
   FD_CONTENT_UPDATES ([{ref, updated}] -- every shipped reading carrying an author's
   content-updated marker, newest first, from content_updates.py); state.progressRaw, the
   cw_progress_v1 map ({ref: {done, at}}); and state.pageSeen, the reader's cw_page_seen_v1 map
   ({ref: {v, at}}, fd_page_changed.js), where v is the marker the device last saw on that page.

   A row shows for a reading only when ALL of these hold: it is in this site's index as a reading;
   the learner marked it done; and the learner has not opened it since the update. "Not opened
   since" reads the reader's own record first -- the marker it last saw differs from the current
   one -- so the row and the reader's one-time notice agree, and opening the page clears both.
   A page this device never opened since the reader started recording (no cw_page_seen_v1 row)
   falls back to the day it was marked done: done strictly before the marker's date means the
   learner read the earlier version. Done on or after that date shows nothing -- the author's
   date can precede the day the change shipped, so that case can miss a row, but it never
   announces a page the learner demonstrably read after it changed.

   Only pages the learner read are announced. A changelog of every edit would tell a learner who
   never opened a page that it changed, which asks for nothing; this asks for one reread.
   Capped at FD_UPDATED_READS_MAX rows, newest first; the kicker carries "N of M" when more are
   waiting, and each row leaves as its page is reopened. Never the Now card: these join Also
   today after the Case-of-the-Week row and before saved questions. Copy is audience-neutral. */
var FD_UPDATED_READS_MAX=3;
var FD_UPDATED_DAY_RE=/^\d{4}-\d{2}-\d{2}$/;

function fdUpdatedReads(updates, index, progressRaw, pageSeen){
  var out=[], list=Object.prototype.toString.call(updates)==='[object Array]'?updates:[];
  var byRef=(index&&index.byRef)||{}, prog=progressRaw&&typeof progressRaw==='object'?progressRaw:{};
  var seen=pageSeen&&typeof pageSeen==='object'&&!Array.isArray(pageSeen)?pageSeen:{};
  var own=Object.prototype.hasOwnProperty, taken={};
  for(var i=0;i<list.length;i++){
    var u=list[i];
    if(!u||typeof u.ref!=='string'||!u.ref||typeof u.updated!=='string'||!FD_UPDATED_DAY_RE.test(u.updated)) continue;
    if(own.call(taken,u.ref)) continue;
    var item=own.call(byRef,u.ref)?byRef[u.ref]:null;
    if(!item||item.kind!=='read'||typeof item.title!=='string'||!item.title) continue;
    var entry=own.call(prog,u.ref)?prog[u.ref]:null;
    if(!entry||entry.done!==true) continue;
    var row=own.call(seen,u.ref)?seen[u.ref]:null, stale;
    if(row&&typeof row==='object'){
      /* A first-version reader row ({h, at}) recorded no marker: read as "no marker seen". */
      stale=(typeof row.v==='string'?row.v:'')!==u.updated;
    } else {
      stale=typeof entry.at==='string'&&FD_UPDATED_DAY_RE.test(entry.at)&&entry.at<u.updated;
    }
    if(!stale) continue;
    taken[u.ref]=true;
    out.push({ref:u.ref, title:item.title, updated:u.updated, governance:item.governance||null});
  }
  /* The build already sorts newest first; sort again so a hand-built fixture cannot reorder Today. */
  out.sort(function(a,b){ return a.updated<b.updated?1:a.updated>b.updated?-1:(a.ref<b.ref?-1:a.ref>b.ref?1:0); });
  return out;
}

function fdUpdatedReadRow(u, n, total){
  if(!u) return '';
  var count=total>1?' · '+n+' of '+total:'';
  return '<button type="button" class="fd-newcase fd-newcase--updated" data-fd-open="'+fdEsc(u.ref)+'">'+
    '<span class="fd-newcase__kicker">Updated since you read it'+count+' · '+fdEsc(u.updated)+'</span>'+
    '<span class="fd-newcase__title">'+fdEsc(u.title)+'</span>'+
    governanceBadge(u.governance,{compact:true})+
    '<span class="fd-newcase__action">Reread →</span>'+
  '</button>';
}

/* ---- The pieces both pages are built from ------------------------------------------------------ */

/* Readings corrected since the learner read them (fdUpdatedReads), as Also-today rows, newest first. */
function fdTodayUpdatedRows(idx, st){
  var updated=fdUpdatedReads(st.contentUpdates,idx,st.progressRaw,st.pageSeen), out=[];
  for(var i=0;i<updated.length&&i<FD_UPDATED_READS_MAX;i++) out.push(fdAlsoRow({mark:'ring',html:fdUpdatedReadRow(updated[i],i+1,updated.length)}));
  return out;
}

/* The exam-date nudge, below the Now card and the Also rows: One Thing First keeps its single
   primary action, and nothing here can push that card past the phone fold. The date has exactly
   one home, the settings panel's Pacing section (fd_sheet.js); this only nudges toward it, via
   the SAME data-fd-settings action the gear already exposes. fdExamDatePrompt (fd_state.js)
   decides whether to ask and names the field. */
function fdTodayExam(idx, nowMs){
  var examLabel=fdExamDatePrompt(idx.path&&idx.path.id,nowMs);
  if(!examLabel) return '';
  return '<div class="fd-today__exam">'+
    '<p class="fd-today__examtext"><strong>'+fdEsc(examLabel)+'</strong> — set it once and Today paces your reviews toward it.</p>'+
    '<button type="button" class="fd-today__examcta" data-fd-settings>Set exam date</button></div>';
}

/* The week's rows, with "N of M done" at the right of the heading (the theme moved under the H1). */
function fdTodayWeekList(idx, st, wItems, done, progress){
  var out='<div class="fd-listhead"><h2 class="fd-sectionhead">'+(idx.path&&idx.path.id==='ms3-six-week'?'Suggested this week':'This week')+'</h2>'+
    '<span class="fd-listhead__count">'+progress.done+' of '+progress.total+' done</span></div>';
  if(st.listeningHtml) out+=st.listeningHtml;
  out+='<div class="fd-list">';
  for(var i=0;i<wItems.length;i++){ out+=fdRow(wItems[i], i, done); }
  return out+'</div>';
}

/* Phone pill row and desktop rail are both always emitted -- see the header comment. Same
   quickTools list feeds both, per the design's "both come from the same data". The pills follow
   the week (no order:-1 hoist any more), and the phone's Learning activity & review link sits
   under them. */
function fdTodayPills(quickTools){
  var out='<div class="fd-quicktools--pills">';
  for(var q=0;q<quickTools.length;q++){ out+=fdQuickToolBtn(quickTools[q]); }
  return out+'</div><div class="fd-today__record">'+fdProgressAccess()+'</div>';
}

/* The rail. Safety kit first, Quick tools second: the rail order lines up with the header,
   where the red Safety button outranks the gear/search/tab controls -- so the rail reads as an
   extension of that button rather than a tools list with safety tacked on the end. */
function fdTodayRail(idx, quickTools){
  var out='<aside class="fd-rail">';
  /* One panel, one red rule, quiet rows (2026-10-01 design pass): five separately bordered red
     cards competed with each other, so none of them read as the one to grab. */
  out+='<div><h2 class="fd-sectionhead">Safety kit</h2><div class="fd-railkit">';
  for(var k=0;k<idx.kit.length;k++){ out+=fdKitCard(idx.kit[k]); }
  out+='</div></div>';
  out+='<div><h2 class="fd-sectionhead">Quick tools</h2>';
  for(var q=0;q<quickTools.length;q++){ out+=fdQuickToolBtn(quickTools[q]); }
  return out+'</div>'+fdProgressAccess()+'</aside>';
}

/* The Now card. One Thing First: state.primaryKind arrives from the shell's picker. The lead card
   (Continue / setup) is primary unless a device-store row won; undefined keeps the pre-picker
   render. Exactly one .fd-now renders, so the page has one filled teal button. */
function fdTodayLeadPrimary(pk){ return pk===undefined||pk==='week'||pk==='ahead'||pk==='setup'; }
function fdTodayNow(st, hasWeek, progress, leadHtml){
  if(fdTodayLeadPrimary(st.primaryKind)){
    var leadKind=hasWeek?((progress.total>0&&progress.done===progress.total)?'ahead':'week'):'setup';
    return '<div class="fd-now fd-now--'+leadKind+'">'+leadHtml+'</div>';
  }
  return typeof st.nowHtml==='string'&&st.nowHtml
    ?'<div class="fd-primary fd-now fd-now--'+fdEsc(st.primaryKind)+'">'+st.nowHtml+'</div>':'';
}

/* ---- Today's five (January 2027) -----------------------------------------------------------------
   The page a learner gets unless this browser asked for the earlier one (Settings, "Today"), which is
   then fdToday below with no state.five. One card with one button, and under it at most five rows.
   Everything the earlier page shows is still here, under "This week" and "More".
   state.five = {state: 'ready' | 'part' | 'done', tally, more, missed} comes from the shell:
   todays_five.js picks and counts, and nothing is decided here. Until the day's set is done it is the
   page's one primary action (state.primaryKind is 'five'). Once it is done the earlier picker takes
   over, and its Now card follows the finished line. */
var FD_FIVE_REF='question-bank-practice.html';
var FD_FIVE_WORDS=['none','one','two','three','four','five'];
function fdFiveWord(n, capital){
  var w=FD_FIVE_WORDS[n]||String(n);
  return capital?w.charAt(0).toUpperCase()+w.slice(1):w;
}

/* "One patient, two that came back, two new. About five minutes." */
function fdFiveLine(t){
  var parts=[];
  if(t.patient) parts.push('one patient');
  if(t.back) parts.push(fdFiveWord(t.back)+' that came back');
  if(t.fresh) parts.push(fdFiveWord(t.fresh)+' new'+(t.back?'':(t.fresh===1?' question':' questions')));
  var line=parts.join(', ');
  return line.charAt(0).toUpperCase()+line.slice(1)+'. About '+fdFiveWord(t.total)+' minute'+(t.total===1?'':'s')+'.';
}

function fdFiveCard(five){
  var t=five.tally, done=five.state==='done', part=five.state==='part';
  var line=done?fdFiveWord(t.right,true)+' of '+fdFiveWord(t.total)+' right.'
    :(part?fdFiveWord(t.answered,true)+' of '+fdFiveWord(t.total)+' answered.':fdFiveLine(t));
  var note=done&&t.right===t.total?'They come back another day.':'What you miss comes back another day.';
  return '<section class="fd-five'+(done?' is-done':'')+'" aria-labelledby="fd-five-title">'+
    '<h1 class="fd-five__title" id="fd-five-title">Today’s five'+(done?' <span class="fd-five__done">✓ Done</span>':'')+'</h1>'+
    '<p class="fd-five__line">'+line+'</p>'+
    (done?(five.more?'<button type="button" class="fd-btn fd-btn--ghost fd-five__more" data-five-more>Five more</button>':'')
      :'<button type="button" class="fd-five__go" data-fd-open="'+FD_FIVE_REF+'" data-fd-five="1" data-fd-dock-source="primary-five" data-fd-dock-label="Today’s five">'+(part?'Continue':'Start')+'</button>')+
    '<p class="fd-five__note">'+note+'</p></section>';
}

function fdHomeRowBody(title, line, go){
  return '<span class="fd-homerow__body"><span class="fd-homerow__title">'+fdEsc(title)+'</span>'+
    (line?' <span class="fd-homerow__line">'+fdEsc(line)+'</span>':'')+'</span>'+
    '<span class="fd-homerow__go" aria-hidden="true">'+go+'</span>';
}
function fdHomeRow(attrs, title, line, go){
  return '<button type="button" class="fd-homerow" '+attrs+'>'+fdHomeRowBody(title,line,go)+'</button>';
}
/* A fold's open state is the shell's, like the study planner's: a redraw must not close it. "Show" and
   "Hide" come from the stylesheet, which knows whether it is open. */
/* The door to the placement and the plan (fdPlanCard) on this page: one row, not a second card. */
function fdPlanRow(plan){
  if(!plan||(plan.status!=='build'&&plan.status!=='ready')) return '';
  var build=plan.status==='build', start=plan.start||[], unknown=plan.unknown||[];
  return fdHomeRow('data-fd-progress="plan"',build?'Build my plan':'Your focus this week',
    build?'A short set of questions shows where to start':start.length?start.join(', ')
      :unknown.length?unknown.join(', ')+': no answers yet':'Nothing is flagged','Open');
}
function fdHomeFold(id, open, title, line, body){
  return '<details class="fd-homefold"'+(open?' open':'')+'><summary class="fd-homerow" data-today-fold="'+id+'">'+
    fdHomeRowBody(title,line,'')+'</summary><div class="fd-homefold__body">'+body+'</div></details>';
}

function fdTodayFive(idx, st, page){
  var five=st.five, done=five.state==='done', hasWeek=page.hasWeek, byRef=idx.byRef||{}, folds=st.folds||{};
  var rows=Object.prototype.toString.call(st.alsoRows)==='[object Array]'?st.alsoRows:[];
  var near='', rest=[], dueCount=0, saved=0, i;
  for(i=0;i<rows.length;i++){
    if(!rows[i]||!rows[i].html) continue;
    if(st.pickUp&&rows[i].kind===st.pickUp) near+=fdAlsoRow(rows[i]); else rest.push(fdAlsoRow(rows[i]));
    if(rows[i].mark==='due') dueCount=rows[i].count||0;
    if(rows[i].mark==='plus') saved=rows[i].count||0;
  }
  var updated=fdTodayUpdatedRows(idx,st), quickTools=fdQuickTools(idx,page.items,st.toolPins);

  var out='<section class="fd-today fd-today--five"><div class="fd-today__cols"><div class="fd-today__main">';
  out+='<p class="fd-today__sub">'+page.sub+'</p>'+fdFiveCard(five);
  if(done) out+=fdTodayNow(st,hasWeek,page.progress,page.lead);
  out+='<div class="fd-homerows">';
  /* Work that was broken off stays in sight; it only stops being the first thing. */
  if(near) out+='<div class="fd-alsolist">'+near+'</div>';
  if(five.missed&&byRef['review.html']) out+=fdHomeRow('data-fd-open="review.html"','Bring to rounds',
    five.missed===1?'A patient you missed':fdFiveWord(five.missed,true)+' patients you missed','Open');
  out+=fdPlanRow(st.plan);
  if(byRef['sp-interview.html']) out+=fdHomeRow('data-fd-open="sp-interview.html"','Practice an interview','With feedback at the end','Open');

  if(hasWeek){
    var p=page.progress, newCase=fdNewCase(st.newCase,st.nowMs), caseRow=newCase?fdNewCaseRow(newCase,byRef[newCase.slug]):'';
    var weekLine=(p.next?'Next: '+fdQuickToolLabel(p.next.title)+' · ':'')+p.done+' of '+p.total+' done'+(caseRow?' · new case':'');
    var inWeek='<p class="fd-today__theme">'+fdEsc(page.week.theme||'')+' <button type="button" class="fd-today__changeweek" data-fd-change-week>Change week</button></p>'+
      fdThread(idx,st)+fdTodayExam(idx,st.nowMs);
    var own=(done&&fdTodayLeadPrimary(st.primaryKind)?'':fdAlsoRow({mark:'progress',share:p.pct,html:page.lead}))+
      (caseRow?fdAlsoRow({mark:'ring',html:caseRow}):'');
    if(own) inWeek+='<div class="fd-alsolist">'+own+'</div>';
    inWeek+=fdTodayWeekList(idx,st,page.items,page.done,p)+fdUnitWeek(st.caseWeek);
    out+=fdHomeFold('week',folds.week===true,'This week: '+page.week.title,weekLine,inWeek);
  } else {
    out+=fdHomeRow('data-fd-change-week','Set your rotation week','Then the questions follow your weeks','Set');
  }

  var waiting=[];
  if(dueCount) waiting.push(dueCount+' review'+(dueCount===1?'':'s')+' due');
  if(saved) waiting.push(saved+' saved question'+(saved===1?'':'s'));
  if(updated.length) waiting.push('pages updated since you read them');
  var more='';
  if(!hasWeek) more+=fdTodayStarters(idx);
  rest=rest.concat(updated);
  if(rest.length) more+='<h2 class="fd-sectionhead fd-also">Also today</h2><div class="fd-alsolist">'+rest.join('')+'</div>';
  more+=(st.statusHtml||'')+(st.purposeHtml||'')+(st.offlineHtml||'')+fdTodayPills(quickTools);
  out+=fdHomeFold('more',folds.more===true,'More',waiting.length?waiting.join(', '):'Study block, tomorrow’s task, tools',more);
  out+='</div>'+fdPilotFeedback(true)+'</div>'; /* .fd-homerows, .fd-today__main */
  return out+fdTodayRail(idx,quickTools)+'</div></section>';
}

function fdToday(index, state){
  var st=state||{};
  var idx=index||{byRef:{}, weeks:[], columns:[], kit:[]};
  var nowMs=st.nowMs;
  var dayName=FD_TODAY_DAYNAMES[new Date(nowMs).getDay()];

  var wk=(typeof st.week==='number'&&!isNaN(st.week))?fdFindWeek(idx, st.week):null;
  var hasWeek=!!wk;
  var wItems=hasWeek?fdItemsForWeek(idx, st.week):[];
  var done=fdProgressForWeek(idx,st,st.week);
  var progress=fdTodayProgress(wItems, done);

  /* The heading is the week's theme-title, not a time-of-day greeting (2026-10-01): "Good evening"
     was the largest text on the page and told the learner nothing. Without a week it is "Today". */
  var heading=hasWeek?fdEsc(wk.title):'Today';
  var weekCount=(idx.weeks&&idx.weeks.length)||0;
  var sub=hasWeek
    ?('Week '+fdEsc(st.week)+(weekCount>=st.week?' of '+weekCount:'')+' · '+dayName)
    :(dayName+' · browsing — no week set');
  /* fdExamCountdown returns a bare fragment -- its separator dot included, its leading space NOT
     ('· exam in ~5 days'). The caller owns the join, so it must supply that space. Guarded rather
     than unconditional because the empty return is the common case, and ' '+'' would leave a
     trailing space on the eyebrow. fdPathExamCountdown is the audience gate in front of that
     arithmetic: no countdown on a path that does not end in an exam unless the learner stored a
     date (fd_state.js says why). */
  var countdown=fdPathExamCountdown(idx.path&&idx.path.id,st.week,idx.weeks,nowMs,st.rotationStart);
  if(countdown) sub+=' '+countdown;
  var leadPrimary=fdTodayLeadPrimary(st.primaryKind);
  var leadHtml=hasWeek?fdContinue(idx,st, wk, progress, leadPrimary):fdSetupCta(leadPrimary);

  if(st.five) return fdTodayFive(idx,st,{sub:sub,hasWeek:hasWeek,week:wk,items:wItems,done:done,progress:progress,lead:leadHtml});

  var out='<section class="fd-today">';
  /* 0. The active-testing line, at the very top on both sizes (D1). */
  out+=fdPilotFeedback();
  /* 1. Place. "Change week" reopens the existing week setup -- the same data-fd-change-week action
     the retired header pill dispatched, so focus restoration and the setupFrom:'app' Back path are
     unchanged. Only a learner WITH a week sees it; without one the Now card IS the setup action. */
  out+='<div class="fd-today__place">';
  /* No text space before the button: the eyebrow is a flex row and CSS owns the gap, so the text
     node stays exactly the joined sentence tests/fd-today.test.mjs reads. */
  out+='<p class="fd-today__sub">'+sub+
    (hasWeek?'<button type="button" class="fd-today__changeweek" data-fd-change-week>Change week</button>':'')+'</p>';
  out+='<h1 class="fd-today__h1">'+heading+'</h1>';
  if(hasWeek&&wk.theme) out+='<p class="fd-today__theme">'+fdEsc(wk.theme)+'</p>';
  out+='</div>';
  /* 2. The projected-week thread. */
  out+=fdThread(idx,st);

  out+='<div class="fd-today__cols"><div class="fd-today__main">';

  /* 3. The Now card, the first thing in the column, so the one filled teal button is first after
     the heading at every width. */
  out+=fdTodayNow(st,hasWeek,progress,leadHtml);
  /* The offline receipt follows the Now card once a week is set. On a first visit it reads "Not
     verified" (the worker does not control the page yet), which is true and useless as the second
     thing a newcomer sees -- so with no week it moves to the foot of the column, after the
     starters and the chooser. Same markup, same actions; only its place changes. */
  if(hasWeek&&st.offlineHtml)out+=st.offlineHtml;
  if(hasWeek)out+=fdPlanCard(st.plan);
  if(!hasWeek)out+=fdTodayStarters(idx);

  /* 4. Also today: the rows that did not win, in the shell's order, then -- when the lead lost --
     the week's own Continue as a flat row with a partly filled mark. The heading always renders:
     the preparation chooser sits under it even when no device-store row is waiting. */
  var rows=[], r;
  var shellRows=Object.prototype.toString.call(st.alsoRows)==='[object Array]'?st.alsoRows:[];
  for(r=0;r<shellRows.length;r++){ if(shellRows[r]&&shellRows[r].html) rows.push(fdAlsoRow(shellRows[r])); }
  if(!leadPrimary){
    var weekRow=fdAlsoRow({mark:hasWeek?'progress':'ring',share:hasWeek?progress.pct:0,html:leadHtml});
    /* Saved questions close the list (spec order: due · the week · saved questions), so the week
       row goes before a trailing capture row and after everything else. */
    var last=shellRows.length?shellRows[shellRows.length-1]:null;
    if(last&&last.mark==='plus') rows.splice(rows.length-1,0,weekRow); else rows.push(weekRow);
  }
  /* The patient of the day, first among the rows that are not the learner's own. */
  var patientHtml=fdDailyPatientRow(fdDailyPatient(st.dailyPatients,nowMs),idx.byRef&&idx.byRef['pharmacy.html']);
  if(patientHtml){
    var patientRow=fdAlsoRow({mark:'ring',html:patientHtml});
    var endRow=shellRows.length?shellRows[shellRows.length-1]:null;
    if(endRow&&endRow.mark==='plus') rows.splice(rows.length-1,0,patientRow); else rows.push(patientRow);
  }
  /* The Case-of-the-Week announcement, only in the week it ships: after the learner's own rows and
     the week row, before saved questions, which still close the list. */
  var newCase=fdNewCase(st.newCase,nowMs);
  var newCaseHtml=newCase?fdNewCaseRow(newCase,idx.byRef&&idx.byRef[newCase.slug]):'';
  if(newCaseHtml){
    var caseRow=fdAlsoRow({mark:'ring',html:newCaseHtml});
    var lastRow=shellRows.length?shellRows[shellRows.length-1]:null;
    if(lastRow&&lastRow.mark==='plus') rows.splice(rows.length-1,0,caseRow); else rows.push(caseRow);
  }
  /* Readings corrected since the learner read them, after the case row and before saved questions,
     which still close the list. */
  var updated=fdTodayUpdatedRows(idx,st);
  for(var ur=0;ur<updated.length;ur++){
    var tailRow=shellRows.length?shellRows[shellRows.length-1]:null;
    if(tailRow&&tailRow.mark==='plus') rows.splice(rows.length-1,0,updated[ur]); else rows.push(updated[ur]);
  }
  out+='<h2 class="fd-sectionhead fd-also">Also today</h2>';
  if(rows.length) out+='<div class="fd-alsolist">'+rows.join('')+'</div>';
  /* A bare status line the shell may hand in (the transient concept-count status when nothing is
     due); no row, no mark -- it comes and goes with a fetch. */
  if(st.statusHtml) out+=st.statusHtml;

  /* 5. The preparation chooser, open state owned by the shell. */
  if(st.purposeHtml) out+=st.purposeHtml;
  if(!hasWeek&&st.offlineHtml)out+=st.offlineHtml;

  if(hasWeek){
    out+=fdTodayExam(idx,nowMs);
    /* 6. This week. */
    out+=fdTodayWeekList(idx,st,wItems,done,progress);
    /* 7. On the unit this week -- only where the case tool ships and has this week. */
    out+=fdUnitWeek(st.caseWeek);
  }

  var quickTools=fdQuickTools(idx, wItems, st.toolPins);
  out+=fdTodayPills(quickTools);
  out+='</div>'; /* .fd-today__main */
  /* 8. The rail. */
  out+=fdTodayRail(idx,quickTools);

  out+='</div></section>'; /* .fd-today__cols, .fd-today */
  return out;
}


/* Optional session purpose shortcuts. The shell owns transient selection/disclosure state;
   this renderer neither stores the choice nor changes Today priority or the study plan. The
   Prepare-for-tomorrow invitation lives inside this chooser (one-thread redesign) rather than as a
   card of its own: it only exists on a site shipping the tool, and it is one more way of answering
   "what am I preparing for?". */
var FD_TODAY_PURPOSES=[
  {id:'rounds',label:'Before rounds',ref:'oral.html'},
  {id:'interview',label:'Interview',ref:'pg_interview.md'},
  {id:'family',label:'Family conversation',ref:'family_playbook.md'},
  {id:'study',label:'Study',ref:null}
];
function fdTodayPurposeOptions(index){
  var out=[], rows=(index&&index.byRef)||{};
  for(var i=0;i<FD_TODAY_PURPOSES.length;i++){
    var option=FD_TODAY_PURPOSES[i],item=option.ref?rows[option.ref]:null;
    if(option.ref&&(!item||item.rights||item.searchOnly))continue;
    out.push({id:option.id,label:option.label,ref:option.ref,title:item?item.title:'Use your study planner'});
  }
  return out;
}
function fdPrepareInvitation(index){
  var item=index&&index.byRef&&index.byRef['prepare-for-tomorrow.html'];
  if(!item||item.kind!=='tool') return '';
  return '<div class="fd-prepare">'+
    '<p class="fd-prepare__copy"><strong class="fd-prepare__title">'+fdEsc(item.title)+'</strong> · Choose a task and prepare in 5 or 15 minutes.</p>'+
    governanceBadge(item.governance,{compact:true})+
    '<button type="button" class="fd-btn fd-btn--ghost" data-fd-open="'+fdEsc(item.ref)+'">Choose tomorrow’s task</button></div>';
}
/* ---- "Presenting tomorrow" (F4, 2026-10-18) ---------------------------------------------------
   Under "Before rounds": "Presenting a specific patient? Pick the syndrome", then the hospital day.
   The card is a pure render over data the shell already has at first paint -- the syndrome's own
   attested topic_meta record (opts.meta = FD_TOPIC_META: clinicalWorkflow / firstMove / ruleOut /
   epa, the SAME text the topic page's "On the unit" card shows), the hub's Case-of-the-Week
   editions (index.cotwForTopic) and the build-injected routing payload (opts.prep = FD_PRESENTING:
   which fields and links each phase shows, the syndromes that qualify on this site, the case
   titles). presenting_tomorrow.py fails the build if any syndrome x phase cell would render fewer
   than its minimum items, and fdPrepItems draws exactly the list its cell_items() counts
   (tests/presenting-tomorrow.test.mjs pins the parity). No new clinical text lives here: every
   label is payload data, every line is the record's. Session-only choices (the shell owns them),
   never persisted, never in the URL; the syndrome row is rendered only while "Before rounds" is
   the active purpose, so Regular Today is unchanged.
   ATTESTED MEANS BOUND, NOW (2026-11-10). A hub is offered -- and its card renders -- only while
   its attestation still fits the text it attested: fdPrepBound reads the hub's governance triplet
   (the build's effective-ledger projection, the one every other Front Door surface reads for
   "Pending faculty review"), and falls back to the built facultyReview flag only on an
   unprojected index, exactly as fdLibraryPreview does. A drifted hub (reviewed.json row stale
   against its contentHash, projected to pending by load_effective_ledger) or one never signed
   is simply not offered: no pill, no card, none of its workflow lines. Its page stays placed and
   badged everywhere else -- drift warns, it never unplaces -- but this card claims "from attested
   records only", so it shows nothing it cannot back. A link destination still awaiting review
   (a Case of the Week, a drill) carries the compact pending mark fdNewCaseRow uses: the card
   never outranks the destination's own review state. */
var FD_PREP_WORKFLOW_KEYS=['ask','mse','safety','say','collateral','rounds','exam'];

function fdPrepBound(index, ref){
  var item=index&&index.byRef&&typeof ref==='string'?index.byRef[ref]:null, g=item&&item.governance;
  if(!item) return false;
  return g?g.status==='reviewed':item.attested===true;
}

/* The index item a card link opens: its ref, or the page/tool a query-bearing href names. */
function fdPrepLinkItem(index, it){
  var byRef=(index&&index.byRef)||{}, m;
  if(it.ref) return byRef[it.ref]||null;
  m=/^\?(?:page|tool)=([^&#]+)/.exec(it.href||'');
  return m?(byRef[m[1]]||null):null;
}

function fdPrepPhase(prep, id){
  var phases=(prep&&Object.prototype.toString.call(prep.phases)==='[object Array]')?prep.phases:[];
  for(var i=0;i<phases.length;i++){ if(phases[i]&&phases[i].id===id) return phases[i]; }
  return phases.length?phases[0]:null;
}

function fdPrepSyndrome(prep, ref){
  var list=(prep&&Object.prototype.toString.call(prep.syndromes)==='[object Array]')?prep.syndromes:[];
  for(var i=0;i<list.length;i++){ if(list[i]&&list[i].ref===ref) return list[i]; }
  return null;
}

/* The items one card renders, in order: the renderer's contract with presenting_tomorrow.py. */
function fdPrepItems(index, prep, meta, syn, phase){
  var rec=(meta&&syn&&meta[syn.ref])||{}, cw=rec.clinicalWorkflow||{}, labels=(prep&&prep.labels)||{};
  var cases=(index&&index.cotwForTopic&&syn)?(index.cotwForTopic[syn.ref]||[]):[];
  var items=[], f, k, a, key;
  var fields=(phase&&phase.fields)||[], links=(phase&&phase.links)||[];
  for(f=0;f<fields.length;f++){
    key=fields[f];
    if(FD_PREP_WORKFLOW_KEYS.indexOf(key)>-1){
      if(typeof cw[key]==='string'&&cw[key].replace(/\s+/g,'')) items.push({kind:'text',key:key,label:labels[key]||key,value:cw[key]});
    } else if(key==='firstMove'){
      if(typeof rec.firstMove==='string'&&rec.firstMove.replace(/\s+/g,'')) items.push({kind:'text',key:key,label:labels[key]||key,value:rec.firstMove});
    } else if(key==='ruleOut'){
      if(Object.prototype.toString.call(rec.ruleOut)==='[object Array]'&&rec.ruleOut.length) items.push({kind:'text',key:key,label:labels[key]||key,value:rec.ruleOut.join(' · ')});
    }
  }
  for(k=0;k<links.length;k++){
    key=links[k];
    if(key==='guide'){
      var page=index&&index.byRef&&index.byRef[syn.ref];
      items.push({kind:'link',key:'guide',label:labels.guide||key,title:(page&&page.title)||syn.topic,ref:syn.ref});
    } else if(key==='cotw'&&cases.length&&cases[0]&&cases[0].slug){
      items.push({kind:'link',key:'cotw',label:labels.cotw||key,title:cases[0].title||cases[0].slug,ref:cases[0].slug});
    } else if(key==='comm'&&syn.comm&&syn.comm.id){
      items.push({kind:'link',key:'comm',label:labels.comm||key,title:syn.comm.title||syn.comm.id,href:'?tool=communication-practice.html&case='+syn.comm.id});
    } else if(key==='family'&&syn.family&&syn.family.id){
      items.push({kind:'link',key:'family',label:labels.family||key,title:syn.family.title||syn.family.id,href:'?tool=family-systems.html&scenario='+syn.family.id});
    } else if(key==='actions'){
      var acts=Object.prototype.toString.call(syn.actions)==='[object Array]'?syn.actions:[];
      for(a=0;a<acts.length;a++){ if(acts[a]&&typeof acts[a].href==='string') items.push({kind:'link',key:'action',label:labels.actions||key,title:acts[a].label||acts[a].href,href:acts[a].href}); }
    }
  }
  return items;
}

function fdPrepCard(index, prep, meta, syn, phase, audience){
  if(!syn||!phase||!fdPrepBound(index,syn.ref)) return '';
  var items=fdPrepItems(index,prep,meta,syn,phase), rec=(meta&&meta[syn.ref])||{}, i;
  var h='<div class="fd-prep__card" data-prep-ref="'+fdEsc(syn.ref)+'" data-prep-phase="'+fdEsc(phase.id)+'">';
  h+='<h3 class="fd-prep__title">'+fdEsc(syn.topic)+' · '+fdEsc(phase.label)+'</h3>';
  if(phase.lead) h+='<p class="fd-prep__lead">'+fdEsc(phase.lead)+'</p>';
  h+='<dl class="fd-prep__lines">';
  for(i=0;i<items.length;i++){ if(items[i].kind==='text') h+='<div class="fd-prep__line"><dt>'+fdEsc(items[i].label)+'</dt><dd>'+fdEsc(items[i].value)+'</dd></div>'; }
  h+='</dl><ul class="fd-prep__links">';
  for(i=0;i<items.length;i++){
    var it=items[i]; if(it.kind!=='link') continue;
    /* A ref-only destination routes through data-fd-open; a destination that carries a query
       (a drill's case=, a scenario=, a tool's own parameters) is a real link, because the Front
       Door action drops query parameters (fdUnitWeek precedent). */
    var target=fdPrepLinkItem(index,it);
    var text=fdEsc(it.label)+': '+fdEsc(it.title)+governanceBadge(target&&target.governance,{compact:true});
    h+='<li>'+(it.ref?'<button type="button" class="fd-btn fd-btn--ghost" data-fd-open="'+fdEsc(it.ref)+'">'+text+'</button>'
                     :'<a class="fd-btn fd-btn--ghost" href="'+fdEsc(it.href)+'">'+text+'</a>')+'</li>';
  }
  h+='</ul>';
  if(audience==='resident'&&Object.prototype.toString.call(rec.epa)==='[object Array]'&&rec.epa.length){
    h+='<p class="fd-prep__epa">'+fdEsc(((prep&&prep.labels)||{}).epa||'EPA')+' · '+fdEsc(rec.epa.join(' · '))+'</p>';
  }
  return h+'</div>';
}

function fdPrepPicker(index, opts){
  var o=opts||{}, prep=o.prep, list, i;
  if(!prep||Object.prototype.toString.call(prep.syndromes)!=='[object Array]'||!prep.syndromes.length) return '';
  list=[];
  for(i=0;i<prep.syndromes.length;i++){ var s=prep.syndromes[i]; if(s&&fdPrepBound(index,s.ref)) list.push(s); }
  if(!list.length) return '';
  var syn=fdPrepSyndrome({syndromes:list},o.prepRef), phase=fdPrepPhase(prep,o.prepPhase);
  var h='<div class="fd-prep">';
  h+='<p class="fd-prep__prompt">'+fdEsc(prep.prompt||'')+'</p>';
  h+='<div class="fd-prep__syndromes" role="group" aria-label="'+fdEsc(prep.heading||'')+'">';
  for(i=0;i<list.length;i++){
    h+='<button type="button" class="fd-btn fd-btn--ghost" data-today-prep="'+fdEsc(list[i].ref)+'" aria-pressed="'+(syn&&syn.ref===list[i].ref?'true':'false')+'">'+fdEsc(list[i].topic)+'</button>';
  }
  h+='</div>';
  if(syn&&phase){
    h+='<div class="fd-prep__phases" role="group" aria-label="'+fdEsc(prep.phasePrompt||'')+'">';
    for(i=0;i<prep.phases.length;i++){
      h+='<button type="button" class="fd-btn fd-btn--ghost" data-today-prep-phase="'+fdEsc(prep.phases[i].id)+'" aria-pressed="'+(prep.phases[i].id===phase.id?'true':'false')+'">'+fdEsc(prep.phases[i].label)+'</button>';
    }
    h+='</div>'+fdPrepCard(index,prep,o.meta,syn,phase,o.audience);
  }
  return h+'</div>';
}

function fdTodayPurpose(index,id,isOpen,opts){
  var options=fdTodayPurposeOptions(index),active=null,i;
  for(i=0;i<options.length;i++){if(options[i].id===id)active=options[i];}
  var h='<details class="fd-purpose"'+(isOpen?' open':'')+'>';
  h+='<summary class="fd-purpose__summary" data-today-purpose-toggle>What am I preparing for?</summary>';
  h+='<p class="fd-purpose__note">Optional. Your choice stays in this page session and resets on reload. Regular Today and your due-review plan stay unchanged.</p>';
  h+='<div class="fd-purpose__choices" role="group" aria-label="Preparation purpose">';
  for(i=0;i<options.length;i++){
    var o=options[i];
    h+='<button type="button" class="fd-btn fd-btn--ghost" data-today-purpose="'+o.id+'" aria-pressed="'+(active&&active.id===o.id?'true':'false')+'">'+fdEsc(o.label)+'</button>';
  }
  h+='<button type="button" class="fd-btn fd-btn--ghost" data-today-purpose="" aria-pressed="'+(!active?'true':'false')+'">Regular Today</button></div>';
  if(active){
    h+='<p class="fd-purpose__reason" role="status">Suggested because you chose '+fdEsc(active.label)+'.</p>';
    h+='<button type="button" class="fd-btn fd-btn--accent" '+(active.ref?'data-fd-open="'+fdEsc(active.ref)+'"':'data-today-planner')+'>'+fdEsc(active.title)+'</button>';
    /* F4: only "Before rounds" offers the syndrome picker; every other purpose is as before. */
    if(active.id==='rounds') h+=fdPrepPicker(index,opts);
  }
  h+=fdPrepareInvitation(index);
  return h+'</details>';
}
