/* Side sheet -- the safety kit list, a single protocol view, an item preview, and the nudge toast
   raised after a protocol closes. See CLASS-INVENTORY.md section 8 and the prototype's side-sheet
   section (Front-Door-Hi-Fi-v2.dc.html, search "══", line 384).

   Injected via /*__FD_SHEET__*\/ once a later plan registers the marker (see SNIPPET_MARKERS in
   common.py) -- this task does not register it or touch that file. ES5 only: var/function, no
   arrow functions or template literals -- matches the other frontdoor/ modules.

   Pure: fdSheet(index, topicMeta, state) -> string and fdNudge(item) -> string. No DOM, no browser
   storage, no clock access. Protocol state also carries the shell's build-injected `crisisHtml`
   and an owner-approved `protocolFailureCopy`; `done` is accepted (the interface brief's shape)
   but never read here -- whether a protocol's page is unread is what decides if the CALLER raises
   fdNudge at all, not anything this renderer draws. This module is a pure renderer of
   already-resolved state: it draws whichever surface state.sheet names and does no event
   handling. The data-fd-* attributes it emits are read by the wiring layer, not by anything here.

   *** The single rule this file exists to keep: protocol content comes only from topic_meta. ***
   Steps render from topicMeta[ref].safetySteps and the Document callout from
   topicMeta[ref].safetyDoc. Not one clinical string is a literal in this file, and none may ever
   be added. Those fields carry the repo's high-safety governance bundle and faculty attestation
   (design spec §4); a copy pasted in here would be unreviewed clinical text on the one surface
   whose entire purpose is being correct under time pressure. tests/fd-sheet.test.mjs pins this
   twice: no real step or doc line may appear as a substring of this file, and a list of
   distinctive clinical tokens is banned from it outright, comments included.

   The prototype's own PROTOCOLS object is SUPERSEDED and must not be copied from (handoff
   README, "What is NOT normative"): it is an earlier draft of this content, and its withdrawal
   protocol was attached to the wrong page. curriculum.json's safetyKit names the five refs and
   their subtitles; topic_meta.json owns everything else.

   *** The attested affordance must never over-claim. *** item.attested is fd_data.js's projection
   of facultyReview.status === 'reviewed', and it gates BOTH attested affordances:
     - protocol view: the teal .fd-sheet__attribution line ("✓ From: … · faculty-attested").
     - item preview: the .fd-attested pill.
   Neither has a "probably reviewed" middle state. Where a structurally valid 3–5-step protocol is
   not attested this file still shows its provenance -- the same ref, in the explicit
   .fd-sheet__pending state -- because naming the source is a true statement, while the teal ✓
   treatment reads as an endorsement and would be a false one. Missing, malformed, or wrong-length
   protocol data renders neither state; it takes the owner-controlled failure path instead. A pill
   asserting a review that did not happen is worse than no pill.

   ---- Attributes: reused conventions, one addition -------------------------------------------
     - data-fd-safety (bare)     -- open the kit. fd_shell.js's .fd-safetybtn already means exactly
                                    this, so the "‹ kit" back button reuses it rather than naming a
                                    second back action; data-fd-back means "leave the reader for
                                    its originating tab" and is a different thing.
     - data-fd-safety="<ref>"    -- open that protocol. fd_today.js's .fd-kitcard payload, reused
                                    verbatim for the kit rows.
     - data-fd-open="<ref>"      -- navigate to the page. Both "Open the full page →" buttons and
                                    the nudge's "Read it".
     - data-fd-close-sheet       -- close. On the backdrop and the ✕, matching fd_search.js's
                                    data-fd-close-search naming.
     - data-fd-close-nudge       -- dismiss the toast, same naming family.
     - data-fd-theme="<mode>"    -- select a colour theme. fd_wire.js has owned this action since
                                    the header carried a theme glyph; the settings panel's
                                    segmented control is now its only emitter.
     - data-fd-step="<index>"    -- the one new action. Toggling a step check is genuinely distinct
                                    from data-fd-toggle (which marks an ITEM done, keyed by ref and
                                    persisted): step checks are keyed by position within one
                                    protocol, are session-only, and reset every time the sheet
                                    opens. Overloading data-fd-toggle with a bare index risks a
                                    numeric key colliding with the persisted progress map.

   ---- A borrowed class, flagged for review ---------------------------------------------------
   frontdoor.css is frozen for this plan, so nothing here invents a class. The item preview's meta
   line ("4 min · Week 1") needs small dim label text that CLASS-INVENTORY's section-8 outline does
   not name a class for (the "Source:" label that shared it was removed 2026-09-29). It reuses .fd-row__min, whose
   rule is unscoped and whose Shared-Components entry is that exact treatment ("12 min", 12px dim).
   The alternative was inventing .fd-sheet__meta, which the freeze forbids. Flagged rather than
   passed over in silence: if the reviewer would rather have a dedicated class, it is a one-line
   rule plus a rename here.

   Two other prototype details are deliberately dropped, both for the same reason: the kit row's
   trailing "›" chevron and the sheet head's close-button hover wash exist in the prototype only as
   raw-hex inline colour, which markup here may not carry, and neither has a class. The kit rows
   already read as tappable from .fd-kitrow's border and hover rule.

   Copy rule: every string here ships to BOTH sites unrebranded -- audience-neutral, no
   MS3/clerkship/student/shelf/resident/UNE/MMC/Sanford. */

var FD_SHEET_ITEM_PREFIX='item:';

/* The kit entry ({item, sub}) for a ref, or null when the ref names no protocol. Membership of
   index.kit -- curriculum.json's safetyKit, in order -- is what makes a ref a protocol; a page
   that merely happens to carry safetySteps is not one. */
function fdSheetKitEntry(index, ref){
  var kit=(index&&index.kit)||[];
  for(var i=0;i<kit.length;i++){
    if(kit[i].item.ref===ref) return kit[i];
  }
  return null;
}

/* True for the sheets the safety drawer owns: the kit list and any kit protocol. False for
   Settings and item previews. The shell pauses the page only under these, and only these take
   the high-contrast .fd-sheet--safety treatment. */
function fdSheetIsSafety(index, sheet){
  if(!sheet) return false;
  return sheet==='kit'||!!fdSheetKitEntry(index, sheet);
}

/* {ref: title} for the kit, so a tree's `see` link can name the protocol it opens. */
function fdSheetKitTitles(index){
  var kit=(index&&index.kit)||[], out={};
  for(var i=0;i<kit.length;i++) out[kit[i].item.ref]=kit[i].item.title;
  return out;
}

/* Week number containing ref, or null for a library-only page. The prototype read this off its
   items' own `w` field; this repo's items carry no week (curriculum.json owns that structure), so
   it is a lookup rather than a property read. */
function fdSheetWeekOf(index, ref){
  var weeks=(index&&index.weeks)||[];
  for(var w=0;w<weeks.length;w++){
    var items=weeks[w].items||[];
    for(var i=0;i<items.length;i++){
      if(items[i].ref===ref) return weeks[w].n;
    }
  }
  return null;
}

/* Same degradation fd_reader.js uses for a ref the index does not carry: a titled shell rather
   than a throw. renderHome()'s history in this repo is that one unguarded throw blanks the whole
   surface. */
function fdSheetMissingItem(ref){
  return {
    ref: ref||'', kind:'read', title: ref||'', minutes:null, summary:'',
    points:[], attested:false, toolRef:null, risk:null, href:'',
  };
}

function fdSheetHead(title, hasBack){
  var out='<div class="fd-sheet__head">';
  /* Bare data-fd-safety: "open the kit", the same payload-free form fd_shell.js's header button
     carries. Rendered only for a protocol reached FROM the kit -- the label names a specific place
     to return to, so a protocol opened from a kit card or a search hit shows nothing here. */
  if(hasBack) out+='<button type="button" class="fd-sheet__back" data-fd-safety aria-label="Back to safety kit"><span aria-hidden="true">‹</span> kit</button>';
  out+='<span class="fd-sheet__title">'+fdEsc(title)+'</span>';
  out+='<button type="button" class="fd-sheet__close" data-fd-close-sheet '+
    'aria-label="Close side sheet" title="Close — you’ll land exactly where you were">✕</button>';
  out+='</div>';
  return out;
}

/* Kit rows are emitted as DIRECT siblings with no wrapper between them: frontdoor.css spaces them
   with `.fd-kitrow + .fd-kitrow{margin-top:9px}` (CLASS-INVENTORY's adjacent-sibling trap), where
   the prototype used a flex container with a gap. The leading .fd-sheet__intro paragraph is not a
   .fd-kitrow, so the first row correctly gets no top margin. */
function fdSheetKitBody(index){
  var kit=(index&&index.kit)||[];
  var out='<p class="fd-sheet__intro">For the moment on the unit. Each opens right here — '+
    'your page underneath doesn’t move.</p>';
  for(var i=0;i<kit.length;i++){
    var k=kit[i];
    out+='<button type="button" class="fd-kitrow" data-fd-safety="'+fdEsc(k.item.ref)+'">'+
      '<span class="fd-kitrow__dot"></span>'+
      /* Bare grouping span: flex:1;min-width:0 keeps a long title from overflowing the row. Same
         structural, non-colour inline style fd_today.js's .fd-kitcard uses for the same grouping;
         no class in frontdoor.css covers it. */
      '<span style="flex:1;min-width:0">'+
        '<span class="fd-kitrow__title">'+fdEsc(k.item.title)+'</span>'+
        '<span class="fd-kitrow__sub">'+fdEsc(k.sub)+'</span>'+
      '</span>'+
    '</button>';
  }
  return out;
}

/* The check is a <span>, not a <button>: .fd-step is itself the button and a nested button is
   invalid HTML (the prototype has the same shape). .fd-check's rule sets cursor/padding
   explicitly, so it needs no button element to look right, and the 20px size comes from the
   ancestor-keyed `.fd-step .fd-check` rule -- there is no size modifier class and none may be
   invented. is-just-done is not applied here: it is a transient "the user just clicked this" flag
   with no field in this renderer's state shape.

   ---- Why the glyph is aria-hidden and the state lives on the button --------------------------
   The ✓ glyph is emitted in BOTH states and .fd-check's CSS colours it (transparent vs filled),
   so a screenshot at any state still has the character to colour -- the same idiom fd_today.js's
   row check uses. Visually that is right; announced literally it is a lie, because a screen
   reader reads the character regardless of colour and an UNCHECKED step would be announced as
   "✓ <step text>". On an ordinary list that is untidy; on a safety checklist it inverts the
   meaning of the item, telling someone a step is complete when it is not. So the glyph carries
   aria-hidden="true" (it is decoration -- the colour, not the character, is what conveys state)
   and the real state moves to aria-pressed on the .fd-step button itself, which is the toggle.
   Keeping the character in the DOM preserves the visual exactly; hiding it from the a11y tree
   removes the false claim. */
function fdSheetStep(text, i, stepsDone){
  var on=!!(stepsDone||{})[i];
  var checkCls=on?'fd-check is-done':'fd-check';
  return '<button type="button" class="fd-step" data-fd-step="'+i+'" '+
    'aria-pressed="'+(on?'true':'false')+'">'+
    '<span class="'+checkCls+'" aria-hidden="true">✓</span>'+
    '<span class="fd-step__text">'+fdEsc(text)+'</span>'+
  '</button>';
}

/* Classify before rendering so reviewed, pending, and failed-load states are mutually exclusive.
   Runtime checks remain strict even though the build validator rejects malformed current kit
   data: an interrupted payload or stale browser artifact must fail closed too. */
function fdSheetProtocolData(entry, topicMeta){
  var item=entry.item;
  var meta=(topicMeta||{})[item.ref]||{};
  var sourceSteps=meta.safetySteps;
  var doc=(typeof meta.safetyDoc==='string')?meta.safetyDoc:'';
  if(!Array.isArray(sourceSteps)||sourceSteps.length<3||sourceSteps.length>5||!doc.trim()){
    return {kind:'missing'};
  }
  var steps=[];
  for(var i=0;i<sourceSteps.length;i++){
    if(typeof sourceSteps[i]!=='string'||!sourceSteps[i].trim())return {kind:'missing'};
    steps.push(sourceSteps[i]);
  }
  return {kind:item.attested===true?'reviewed':'pending',steps:steps,doc:doc};
}

function fdSheetProtocolFailure(copy, crisisHtml){
  if(typeof copy!=='string'||!copy.trim()){
    throw new Error('Owner-approved protocol failure copy is required');
  }
  return '<p class="fd-sheet__failure" role="alert">'+fdEsc(copy)+'</p>'+String(crisisHtml||'');
}

/* Every clinical value below is read from topicMeta[ref]; the crisis block is a trusted build
   artifact passed through the shell's inert template. Neither is defaulted to clinical text. */
function fdSheetProtocolBody(entry, topicMeta, stepsDone, crisisHtml, failureCopy, treeState){
  var item=entry.item;
  var protocol=fdSheetProtocolData(entry,topicMeta);
  if(protocol.kind==='missing')return fdSheetProtocolFailure(failureCopy,crisisHtml);
  /* A tree replaces the checklist only when its page is attested -- the attestation hash covers
     the whole topic_meta record, so an edited tree demotes its page and drops back to the
     checklist by itself. A deploy preview (draftTrees, build-injected only there) shows an
     unattested tree under a DRAFT banner so faculty can review it. Missing steps still fail
     closed above: the checklist is the tree's fallback and must exist. */
  var ts=treeState||{}, tree=((topicMeta||{})[item.ref]||{}).safetyTree;
  var showTree=typeof fdTreeValid==='function'&&fdTreeValid(tree)&&
    (protocol.kind==='reviewed'||ts.draft===true);
  var out='';
  if(showTree){
    out+=fdTreeView(tree,{path:ts.path,escalate:ts.escalate},
      {draft:protocol.kind!=='reviewed',kitTitles:ts.kitTitles});
  } else {
    var steps=protocol.steps;
    /* Wrapper carries only the 16px gap down to the callout (the prototype's own step container).
       The steps stay siblings of each other inside it, so the + rule above still applies. */
    out+='<div style="margin-bottom:16px">';
    for(var i=0;i<steps.length;i++){ out+=fdSheetStep(steps[i], i, stepsDone); }
    out+='</div>';
  }
  out+='<div class="fd-doccallout"><b>Document:</b> '+fdEsc(protocol.doc)+'</div>';
  /* "From:" names the PAGE, not the file. The prototype's line is `From: {{ protoSrc }}` with a
     human-readable source ("Acute & Safety / Toxidromes"); the first implementation substituted
     item.ref and a learner read "From: pg_suicide.md · faculty-attested" — an internal slug on the
     most safety-critical surface in the product (2026-09-18 critique). The ref stays machine-
     readable on the element (data-ref) for the smoke crawler and for faculty feedback. The item
     preview's "Source:" chip went the same way on 2026-09-29; the open button's data-fd-open
     still carries the ref. Titles are escaped like every interpolated value. */
  var fromName=fdEsc(item.title||item.ref);
  if(protocol.kind==='reviewed'){
    out+='<div class="fd-sheet__attribution" data-ref="'+fdEsc(item.ref)+'">✓ From: '+fromName+' · faculty-attested</div>';
  } else {
    out+='<p class="fd-sheet__pending" data-ref="'+fdEsc(item.ref)+'">Not yet faculty-reviewed · From: '+fromName+'</p>';
  }
  out+='<button type="button" class="fd-btn fd-btn--ghost" style="margin-top:16px" '+
    'data-fd-open="'+fdEsc(item.ref)+'">Open the full page →</button>';
  out+=String(crisisHtml||'');
  return out;
}

function fdSheetItemBody(item, index){
  var isTool=(item.kind==='tool');
  var typeCls=isTool?'fd-chip is-tool':'fd-chip';
  var typeLabel=isTool?'tool':'read';
  var metaText=isTool?'self-paced':((typeof item.minutes==='number')?(item.minutes+' min'):'');
  var wk=fdSheetWeekOf(index, item.ref);
  if(wk!==null) metaText=metaText?(metaText+' · Week '+wk):('Week '+wk);

  /* A bare grouping div (structural inline styles only, no colour) for the chip row --
     CLASS-INVENTORY's section-8 outline names the chips but no container for them, same as
     fd_shell.js's grouping spans. */
  var out='<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px">';
  out+='<span class="'+typeCls+'">'+typeLabel+'</span>';
  if(metaText) out+='<span class="fd-row__min">'+fdEsc(metaText)+'</span>';
  if(item.attested) out+='<span class="fd-attested">✓ faculty-attested</span>';
  out+='</div>';
  out+='<p class="fd-sheet__lead">'+fdEsc(item.summary)+'</p>';
  out+='<button type="button" class="fd-btn fd-btn--primary" data-fd-open="'+fdEsc(item.ref)+'">'+
    'Open the full page →</button>';
  out+='<p class="fd-sheet__note">Or ✕ to close — you’ll land exactly where you were.</p>';
  return out;
}

/* Library Details uses the same projected facts and governance priority as its desktop pane.
   The short use-case line is navigation copy, never a clinical recommendation or attestation. */
function fdResourcePreviewBody(item, index){
  var tool=item.kind==='tool', kind=item.rights?'Reference':(tool?'Tool':'Reading');
  var purpose=tool?(item.hint||item.summary||''):(item.summary||item.hint||'');
  var estimated=typeof item.minutes==='number'&&isFinite(item.minutes)&&item.minutes>0;
  var time=estimated?(item.minutes+(tool?' min':' min read')):(tool?'Self-paced':'Not estimated');
  var out='<p class="fd-resource__kind">'+kind+'</p>';
  out+='<h3 class="fd-resource__label">Purpose</h3><p class="fd-resource__text">'+
    fdEsc(purpose||'Open the resource for its full description.')+'</p>';
  out+='<h3 class="fd-resource__label">Estimated time</h3><p class="fd-resource__text">'+fdEsc(time)+'</p>';
  out+='<div class="fd-resource__when"><h3 class="fd-resource__label">Useful when…</h3><p class="fd-resource__text">'+
    fdEsc(fdResourcePreviewCopy(item.ref))+'</p></div>';
  var week=fdSheetWeekOf(index,item.ref);
  if(week!==null) out+='<p class="fd-resource__placement">Week '+week+' in your learning path</p>';
  var g=item.governance;
  if(g&&g.status==='pending') out+=governanceBadge(g);
  else if((g&&g.status==='reviewed')||(!g&&item.attested===true)) out+='<span class="fd-attested">✓ faculty-attested</span>';
  return out;
}

/* The settings panel. Pure like every other body renderer here: everything it cannot derive --
   the theme mode a learner picked, and in later sections the role list and the analytics posture
   -- arrives on state, the way st.crisisHtml already does.

   Copy rule applies in full: these strings ship to BOTH sites unrebranded. "Exam", never "Shelf".

   Sections are emitted as direct siblings spaced by `.fd-set + .fd-set` (frontdoor.css), matching
   the adjacent-sibling idiom the kit rows use -- no wrapper div between them. A later section can
   therefore be inserted before or after this one by adding a line, with no restructuring. */
/* Three toggle buttons in a labelled group, NOT role="radio" in a role="radiogroup". The radio
   roles are a promise of a keyboard contract -- roving tabindex so the set is one tab stop, arrow
   keys moving the selection, Home/End -- and none of it is implemented here; implementing it means
   reaching into fdKeyAction, the shared keyboard map, for a three-item control. A role that lies
   is worse than no role: a screen-reader user hears "radio button, 1 of 3", presses the arrow key
   the role just told them to press, and nothing happens. As buttons the promise is one the markup
   keeps on its own -- each is tabbable, Enter and Space activate it, and the announcement is
   "Color theme, group, Dark, pressed". `is-active` is what the CSS fills and aria-pressed is what
   assistive tech reads; both are set from the same `active`, and a test pins that they agree. */
function fdSettingsSeg(mode){
  var opts=[['system','System'],['light','Light'],['dark','Dark']];
  var cur=fdThemeMode(mode);
  var out='<div class="fd-seg" role="group" aria-label="Color theme">';
  for(var i=0;i<opts.length;i++){
    var active=(opts[i][0]===cur);
    out+='<button type="button" class="fd-seg__btn'+(active?' is-active':'')+'" '+
      'data-fd-theme="'+opts[i][0]+'" aria-pressed="'+(active?'true':'false')+'">'+
      opts[i][1]+'</button>';
  }
  return out+'</div>';
}

/* What Today opens on (Today's five, January 2027). `page` is 'five' or 'classic'; undefined means this
   build or this page has no Today's five, and the section does not render. Same idiom and a11y shape as
   the theme. */
function fdSettingsHomepage(page){
  var opts=[['five','Today’s five'],['classic','The week first']];
  var out='<div class="fd-seg" role="group" aria-label="What Today opens on">';
  for(var i=0;i<opts.length;i++){
    var active=opts[i][0]===page;
    out+='<button type="button" class="fd-seg__btn'+(active?' is-active':'')+'" '+
      'data-fd-homepage="'+opts[i][0]+'" aria-pressed="'+(active?'true':'false')+'">'+
      opts[i][1]+'</button>';
  }
  return out+'</div><p class="fd-set__note">“The week first” brings back the earlier page. Your answers stay either way.</p>';
}

function fdSettingsReadingComfort(state){
  var st=state||{}, pref=fdReadingComfort(st.readingComfort);
  var groups=[['Reading text size','size','data-fd-reading-size',[['standard','Standard'],['larger','Larger'],['largest','Largest']]],
    ['Reading line spacing','spacing','data-fd-reading-spacing',[['standard','Standard'],['spacious','Spacious']]]];
  var out='<p class="fd-set__note">Readings only. Tools keep their own layout.</p>';
  for(var g=0;g<groups.length;g++){
    var group=groups[g];
    out+='<p class="fd-set__note">'+group[0]+'</p><div class="fd-seg" role="group" aria-label="'+group[0]+'">';
    for(var i=0;i<group[3].length;i++){
      var opt=group[3][i], active=pref[group[1]]===opt[0];
      out+='<button type="button" class="fd-seg__btn'+(active?' is-active':'')+'" '+
        group[2]+'="'+opt[0]+'" aria-pressed="'+active+'">'+opt[1]+'</button>';
    }
    out+='</div>';
  }
  out+='<p class="fd-set__note"><button type="button" class="fd-btn fd-btn--ghost" data-fd-reading-reset>Reset reading comfort</button></p>';
  out+='<p class="fd-set__note" role="status">'+fdEsc(st.readingComfortNotice||'')+'</p>';
  return out;
}

function fdSettingsSection(title, body){
  return '<section class="fd-set"><h3 class="fd-set__h">'+fdEsc(title)+'</h3>'+body+'</section>';
}

/* The role the first-run wizard asked for, made changeable. Until this existed fdResolveState
   returned to screen:'setup-role' only when the stored role was EMPTY, so a learner who tapped the
   wrong row on day one was stuck with it short of clearing site data.

   Drawn from the per-site FD_ROLES the wizard itself uses, so no role name is ever written here;
   `roleId` is the RAW id, which the caller must capture before it resolves out.role to the display
   name (spa_index.html). An unknown stored id marks nothing rather than silently promoting the
   first chip -- showing a role the learner never chose is worse than showing none.

   A wrapping chip set rather than .fd-seg: role names are per-site prose ("Nursing · SW · family")
   where the theme's are one word each, and three equal segments of a 390px sheet strand them over
   three lines at phone width. The a11y shape is the settled one -- role="group" with aria-pressed
   buttons, NEVER role="radio", whose roving tabindex and arrow-key contract nothing here
   implements (see fdSettingsSeg above; 60b246b took those roles off the segments for this reason
   and nothing about these chips differs).

   Author decision, 2026-09-10: the setting ships WITHOUT EXPLANATION -- a plain label and the
   chips, no sublabel describing what role affects. One consequence binds: role's effect is close
   to invisible today, so selection fires no toast and no "Saved". The chip's own filled state is
   the entire feedback, which is also why the dispatch leaves `sheet` alone and the panel stays
   open. */
function fdSettingsRoles(roles, roleId){
  var list=roles||[];
  if(!list.length) return '';
  var out='<div class="fd-choices" role="group" aria-label="Who you are">';
  for(var i=0;i<list.length;i++){
    var r=list[i]||{}, active=(r.id===roleId);
    out+='<button type="button" class="fd-choices__btn'+(active?' is-active':'')+'" '+
      'data-fd-role="'+fdEsc(r.id)+'" aria-pressed="'+(active?'true':'false')+'">'+
      fdEsc(r.name)+'</button>';
  }
  return out+'</div>';
}

/* Pacing -- the exam date. It used to live in Progress behind its own Save button and it lives
   here now, and ONLY here. The store it writes through has a single home and this renderer names
   no key at all -- two writable homes for one key silently desync (fd_state.js:17 records the same
   rule for progress), and fd_sheet.js is storage-free by contract (tests/fd-sheet.test.mjs).

   A native <input type="date"> rather than a text field plus a Save button: the platform picker,
   the locale-correct display and keyboard segment editing all come free, and the value handed back
   is already the ISO string the store wants. It is also the reason this is the one control in the
   panel that is NOT on the delegated click path -- fd_wire.js commits it on `change`, renders
   nothing, and moves no focus, because rebuilding the overlay would destroy the input the learner
   is typing in. See the changeHandler comment there.

   No Save confirmation, for the same reason the role chips have none: the field's own value is
   the feedback, and a "Saved" for a change with no visible consequence promises more than it did.

   Copy rule: "Exam", never "Shelf". */
function fdSettingsPacing(examDate){
  return '<label class="fd-set__label" for="fdSetExam">Exam date</label>'+
    '<input id="fdSetExam" class="fd-set__date" type="date" data-fd-exam-date '+
    'value="'+fdEsc(examDate||'')+'">'+
    '<p class="fd-set__note">Used on this device to pace what Today suggests.</p>';
}

/* Your data -- the only section in this panel that destroys anything.

   Two controls, and the first one is a ROUTE, not an action: the export lives on the Progress
   page (its own button is the one this borrows its wording from), so this navigates there. It
   carries the arrow the rest of the front door uses for "this takes you somewhere" -- without it
   a button reading "Export my anonymous progress" promises a download and delivers a page
   change, which is the same over-claim the attested-pill rules above exist to prevent.

   The clear takes two taps and the second one REPLACES the first rather than appearing beside it.
   A confirm that sits next to the button that raised it doubles the number of destructive targets
   on screen at the moment the learner is least certain, and on a phone the two end up a thumb's
   width apart. So the calm state has exactly one control and the armed state has exactly one
   destructive control, never both.

   The armed copy names what goes -- progress, practice answers, review cards, preferences, and
   the Interview Room's setup -- and says it cannot be undone, because "Clear everything on this
   device" alone does not tell a learner whether "everything" includes the week they set up or
   only the theme.

   The Interview Room is named because the erase takes every key the library owns on this device,
   and the room keeps its endpoint and its voice consent among them: erasing those un-configures
   it, so the next visit opens its own settings instead of a conversation. Nothing in
   "preferences" predicts a tool you have to set up again, and the room ships on both sites.

   The room's passcode is deliberately NOT named. It lives in per-tab storage this erase never
   reaches -- measured in the built page, 2026-09-11 -- so a confirm promising the passcode goes
   would describe something that does not happen, which is the same over-claim the export
   control's arrow exists to prevent. Audience-neutral, like every string in this panel.

   role="alert" is doing real work here rather than decorating. The panel is rebuilt on every
   render, so the button the learner just pressed no longer exists and fd_wire.js's generic focus
   restore has no equivalent to return to; without the live region a screen-reader user would arm
   an irreversible erase and hear nothing at all. The warning is rendered ONLY when armed: a calm
   panel carrying it hidden would read the irreversible-erase sentence to someone who has tapped
   nothing, and would leave the confirm one stylesheet edit away from being live unarmed. */
function fdSettingsData(confirming){
  var out='<button type="button" class="fd-set__link" data-fd-progress>'+
    'Export my anonymous progress →</button>';
  if(!confirming){
    return out+'<button type="button" class="fd-set__danger" data-fd-clear-ask>'+
      'Clear everything on this device</button>';
  }
  return out+
    '<p class="fd-set__note fd-set__note--warn" role="alert">This erases your progress, practice '+
    'answers, review cards, feedback notes, preferences and your Interview Room setup on this '+
    'device. It cannot be undone.</p>'+
    '<div class="fd-set__row">'+
    '<button type="button" class="fd-btn fd-btn--ghost" data-fd-clear-cancel>Keep my data</button>'+
    '<button type="button" class="fd-set__danger" data-fd-clear-confirm>Erase everything</button>'+
    '</div>';
}

/* Calendar -- the patient of the day in the learner's own calendar app (patient_calendar.py writes the file).

   Links, not a setting: nothing is stored here, and this page never learns whether the learner added it.
   webcal:// hands the address to the phone's or the Mac's calendar, which offers to subscribe. Google and
   Outlook each take the same address in a link of their own; Google's works only in a computer's browser.
   The plain address is there for every other app. `host` comes from the shell, and is empty on a build with
   no signed patient. */
function fdSettingsCalendar(host){
  var feed='webcal://'+host+'/patient-of-the-day.ics', address=encodeURIComponent(feed);
  var rows=[['iPhone, iPad or Mac',feed],
    ['Google Calendar (on a computer)','https://calendar.google.com/calendar/r?cid='+address],
    ['Outlook (work or school)','https://outlook.office.com/calendar/0/addfromweb?url='+address+'&name='+
      encodeURIComponent('Practice patient of the day')]];
  var out='<p class="fd-set__note">One made-up patient each weekday, with the question and a link. It sits at '+
    'the top of the day and makes no sound. There is no sign-up.</p>';
  for(var i=0;i<rows.length;i++){
    out+='<a class="fd-set__link" href="'+fdEsc(rows[i][1])+'"'+(i?' target="_blank" rel="noopener noreferrer"':'')+'>'+
      rows[i][0]+(i?' <span aria-hidden="true">↗</span><span class="vh-live"> (opens in a new tab)</span>':'')+'</a>';
  }
  return out+'<p class="fd-set__note">Another app? Subscribe to '+
    '<span class="fd-set__address">https://'+fdEsc(host)+'/patient-of-the-day.ics</span>. To stop, remove the calendar there.</p>';
}

/* Usage -- the only section in this panel that is usually ABSENT, and the reason it renders from
   state rather than from a global. The usage emitter ships only when CLERKSHIP_ANALYTICS named
   the site at build time, and that flag defaults to off, so on every build shipped today the page
   carries no cwAnalytics at all: st.analytics arrives null and this renders nothing. A notice
   about collection that is not happening is worse than silence.

   (The emitter's own file is not named anywhere in this comment, and must not be: a shipped page
   that merely MENTIONS it fails the build's own "ships nothing analytics-related when disabled"
   gate, which reads the built index.html as text. Grep cwAnalytics to find it.)

   TWO REASONS, NEVER CONFLATED. The emitter's enabled() is `!signalsPrivacy() && !optedOut()`, so
   it is false both for a learner who turned counting off here and for one whose browser sends
   DNT or GPC. The second learner did not make that choice in this panel and cannot unmake it
   here, so they get a sentence explaining who decided -- never a control the panel could not
   honour if they operated it. The state the caller supplies keeps the two apart; this renderer
   reads `optedIn` ONLY in the branch where no signal is set, because under a signal the emitter
   exposes no way to know it (tests/fd-settings.test.mjs pins that the two signalled states render
   byte-identical output).

   A PAIR OF SEGMENTS, not one button whose label flips. The panel's focus guarantee
   (refocusInvoker in fd_wire.js) re-queries the rebuilt panel for the same attribute AND THE SAME
   VALUE, so a single control carrying data-fd-analytics="on" that re-renders as "off" has no
   equivalent to return to: focus falls back to the dialog's close button and a screen-reader user
   hears nothing about the change they just made. Two segments with fixed values survive their own
   render, announce the resulting state through aria-pressed, and make this the third instance of
   the idiom already used by Appearance and You rather than a third interaction model. Same a11y
   ruling as those two: role="group" with aria-pressed buttons, NEVER role="radio".

   The copy states what is true of THIS DEVICE in each state. One sentence describing what the
   counter collects, rendered unchanged over a device excluded from it, would be true about the
   system and false about the reader -- which is the same defect as rendering the section at all
   where no emitter shipped.

   THE OPT-OUT KEY IS NOT NAMED HERE, and not anywhere else in the front door either. It belongs
   to the usage emitter, the one definition of what a stored value and an absent one mean; a
   second writer is how the two drift, and a grep for that key returning exactly one file is what
   keeps the ownership checkable. The wiring delegates to cwAnalytics.optIn()/optOut() and
   tests/fd-settings.test.mjs pins the whole directory against the literal. */
function fdSettingsUsage(an){
  if(an.privacySignal){
    return '<p class="fd-set__note">Your browser asks sites not to measure usage, so this '+
      'device is already excluded. Nothing is counted.</p>';
  }
  var opts=[['on','On'],['off','Off']], counted=(an.optedIn===true);
  var out='<div class="fd-seg" role="group" aria-label="Usage counting">';
  for(var i=0;i<opts.length;i++){
    var active=((opts[i][0]==='on')===counted);
    out+='<button type="button" class="fd-seg__btn'+(active?' is-active':'')+'" '+
      'data-fd-analytics="'+opts[i][0]+'" aria-pressed="'+(active?'true':'false')+'">'+
      opts[i][1]+'</button>';
  }
  return out+'</div><p class="fd-set__note">'+(counted
    ?'This device is counted: which pages get opened, by week. No identity, no text, nothing '+
      'you typed.'
    :'This device is not counted. Turned on, it records which pages get opened, by week — no '+
      'identity, no text, nothing you typed.')+'</p>';
}

function fdSheetSettingsBody(state){
  var st=state||{};
  var out='<p class="fd-sheet__intro">Everything here is saved on this device only.</p>';
  var roles=fdSettingsRoles(st.roles, st.roleId);
  if(roles) out+=fdSettingsSection('You', roles);
  if(st.homepage==='five'||st.homepage==='classic') out+=fdSettingsSection('Today', fdSettingsHomepage(st.homepage));
  out+=fdSettingsSection('Pacing', fdSettingsPacing(st.examDate));
  out+=fdSettingsSection('Appearance',
    fdSettingsSeg(st.themeMode)+
    '<p class="fd-set__note">System follows your device’s light or dark setting.</p>');
  /* Last of the sections that ALWAYS render: a learner scrolling this panel meets every
     reversible setting before the one that is not. */
  out+=fdSettingsSection('Reading comfort',fdSettingsReadingComfort(st));
  out+=fdSettingsSection('Your data', fdSettingsData(st.settingsConfirmClear===true));
  /* And Usage after it, on the builds that have one. A section present on some builds and absent
     on most must not open a gap in the middle of the fixed order, and this one is reversible, so
     placing it after the erase costs the rule above nothing. */
  if(st.calendarHost) out+=fdSettingsSection('The day’s patient in your calendar', fdSettingsCalendar(st.calendarHost));
  if(st.analytics) out+=fdSettingsSection('Usage', fdSettingsUsage(st.analytics));
  return out;
}

/* state.sheet is 'kit', 'settings', a kit ref, or 'item:<ref>'. Anything else -- absent, null, or
   a ref that names no protocol -- renders the empty string, so a caller can concatenate the result
   unconditionally and a stale sheet key degrades to "no sheet" rather than to an empty protocol
   shell with a title and no content. */
function fdSheet(index, topicMeta, state){
  var idx=index||{byRef:{}, weeks:[], columns:[], kit:[]};
  var st=state||{};
  var sheet=st.sheet;
  if(!sheet) return '';

  var title='', body='', hasBack=false, resourcePreview=null;
  if(sheet==='settings'){
    title='Settings';
    body=fdSheetSettingsBody(st);
  } else if(sheet==='kit'){
    title='Safety kit';
    body=fdSheetKitBody(idx);
  } else if(String(sheet).indexOf(FD_SHEET_ITEM_PREFIX)===0){
    var iref=String(sheet).slice(FD_SHEET_ITEM_PREFIX.length);
    var item=(idx.byRef||{})[iref]||fdSheetMissingItem(iref);
    title=item.title;
    resourcePreview=st.sheetFrom==='library'&&fdResourcePreviewCopy(iref)&&idx.byRef&&idx.byRef[iref]?item:null;
    body=resourcePreview?fdResourcePreviewBody(item,idx):fdSheetItemBody(item, idx);
  } else {
    var entry=fdSheetKitEntry(idx, sheet);
    if(!entry) return '';
    title=entry.item.title;
    hasBack=(st.sheetFrom==='kit');
    body=fdSheetProtocolBody(
      entry, topicMeta, st.stepsDone, st.crisisHtml, st.protocolFailureCopy,
      {path:st.treePath, escalate:st.escalate, draft:st.draftTrees===true,
        kitTitles:fdSheetKitTitles(idx)}
    );
  }

  /* Two elements, not one: .fd-sheetbackdrop is a separate sibling emitted BEFORE the panel and
     carries the click-to-close. Only the search overlay merges scrim and layout into one element
     (CLASS-INVENTORY's ⚠ trap -- do not mirror one pattern onto the other). */
  var safety=fdSheetIsSafety(idx, sheet);
  if(safety&&st.searchReturn){
    body='<button type="button" class="fd-btn fd-btn--ghost" data-fd-search-return>Back to search results</button>'+body;
  }
  return '<div class="fd-sheetbackdrop" data-fd-close-sheet></div>'+
    '<aside class="fd-sheet'+(safety?' fd-sheet--safety':'')+(resourcePreview?' fd-sheet--resource':'')+'" role="dialog" aria-modal="true" aria-label="'+fdEsc(title)+'">'+
      fdSheetHead(title, hasBack)+
      '<div class="fd-sheet__body">'+body+'</div>'+
      (resourcePreview?'<div class="fd-resource__footer"><button type="button" class="fd-btn fd-btn--primary" data-fd-open="'+fdEsc(resourcePreview.ref)+'" aria-label="Open '+fdEsc(title)+'">Open</button></div>':'')+
    '</aside>';
}

/* The toast raised when a protocol closes over a page the reader has not read yet -- whether to
   raise it at all is the caller's decision (it owns the done map and the 8s timer); this renders
   one for whichever item it is handed. The minute clause is omitted rather than guessed when the
   page carries no read time. */
function fdNudge(item){
  if(!item||!item.ref) return '';
  var mins=(typeof item.minutes==='number')?(' — '+item.minutes+' min'):'';
  return '<div class="fd-nudge">'+
    '<span class="fd-nudge__text">“'+fdEsc(item.title)+'” is the full read'+mins+'.</span>'+
    '<button type="button" class="fd-nudge__go" data-fd-open="'+fdEsc(item.ref)+'">Read it</button>'+
    '<button type="button" class="fd-nudge__dismiss" data-fd-close-nudge aria-label="Dismiss alert">✕</button>'+
  '</div>';
}
