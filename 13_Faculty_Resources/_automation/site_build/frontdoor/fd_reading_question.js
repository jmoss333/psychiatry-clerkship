/* "Check yourself" -- one faculty-attested question inside a reading, after the section it tests.

   The build decides which page gets which question (site_build/reading_questions.py) and inlines
   only the page list, FD_READING_QUESTIONS. This module puts a closed disclosure at the end of
   the named section; the question itself is fetched the first time a learner opens it, so a page
   costs nothing extra to read and its text never moves underneath the reader.

   What it never does: write teaching text. The stem, choices, explanation and pearl are the bank
   item's own words. A question that cannot be loaded says so and can be tried again.

   An answer given here is a weaker signal than one given cold in the practice tool: the learner
   has just read the section. So it is saved like a placement answer -- no confidence, marked with
   its source -- and never replaces a real practice record. Faculty preview saves nothing. */

var FD_READING_QUESTION_URL='reading_questions.json';

function fdReadingQuestionEsc(s){
  return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    .replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function fdReadingQuestionHostHtml(id){
  return '<details class="fd-rq" data-reading-question="'+fdReadingQuestionEsc(id)+'">'+
    '<summary class="fd-rq__toggle"><span class="fd-rq__kicker">Check yourself</span>'+
    '<span class="fd-rq__title">One question on this section</span></summary>'+
    '<div class="fd-rq__body"></div></details>';
}

function fdReadingQuestionHtml(item){
  var h='<p class="fd-rq__stem">'+fdReadingQuestionEsc(item.stem)+'</p>'+
    '<div class="fd-rq__options" role="group" aria-label="Answer choices">';
  for(var i=0;i<item.options.length;i++){
    var o=item.options[i];
    h+='<button type="button" class="fd-rq__option" data-key="'+fdReadingQuestionEsc(o.key)+'">'+
      '<span class="fd-rq__key">'+fdReadingQuestionEsc(o.key)+'.</span> '+
      '<span class="fd-rq__text">'+fdReadingQuestionEsc(o.t)+'</span></button>';
  }
  return h+'</div><div class="fd-rq__feedback" role="status"></div>';
}

/* What the learner is told, from the item's own fields: the verdict, the note on the choice they
   made if it was wrong, then the item's explanation and pearl. Null for a key the item lacks. */
function fdReadingQuestionResult(item, key){
  var picked=null, right=null;
  for(var i=0;i<item.options.length;i++){
    if(item.options[i].key===key) picked=item.options[i];
    if(item.options[i].c===true) right=item.options[i];
  }
  if(!picked||!right) return null;
  var correct=picked===right, e=fdReadingQuestionEsc;
  var h='<p class="fd-rq__verdict">'+(correct?'Correct.':'Not quite. The answer is '+e(right.key)+'.')+'</p>';
  if(!correct&&picked.trap){
    h+='<p class="fd-rq__note"><strong>'+e(picked.key)+': '+e(picked.trap.name)+'.</strong> '+e(picked.trap.note)+'</p>';
  }
  h+='<p class="fd-rq__note"><strong>Why.</strong> '+e(item.why)+'</p>'+
    '<p class="fd-rq__note"><strong>Pearl.</strong> '+e(item.pearl)+'</p>';
  return {correct:correct, right:right.key, html:h};
}

/* The words added to each choice once one is picked. Every wrong choice gets its trap's name, not
   only the one picked: most explanations refer to the traps by name, so without the names a
   learner who answered correctly could not follow the explanation. */
function fdReadingQuestionTag(option, pickedKey){
  var picked=option.key===pickedKey;
  if(option.c===true) return picked?'Your answer, correct':'Correct answer';
  var trap=option.trap?'Trap: '+option.trap.name:'';
  return picked?(trap?'Your answer. '+trap:'Your answer'):trap;
}

/* cw_qb_v1 is the practice tool's record. Same rule as the placement check in spa_index.html: this
   may fill a gap or replace another low-stakes record, and real practice history always wins. */
function fdReadingQuestionRecord(store, id, item, correct, nowMs){
  var records=store&&typeof store==='object'&&!Array.isArray(store)?store:{};
  var prior=records[id];
  if(prior&&prior.source!=='pretest'&&prior.source!=='reading') return null;
  records[id]={correct:correct, pages:item.pages||[], cat:item.category, confidence:null,
    source:'reading', at:new Date(nowMs).toISOString().slice(0,10)};
  return records;
}

function fdReadingQuestionSave(id, item, correct){
  try{
    var next=fdReadingQuestionRecord(JSON.parse(localStorage.getItem('cw_qb_v1')||'{}'), id, item, correct, Date.now());
    if(next) localStorage.setItem('cw_qb_v1', JSON.stringify(next));
  }catch(_){ }
}

var fdReadingQuestionFile=null;
function fdReadingQuestionLoad(){
  if(!fdReadingQuestionFile){
    fdReadingQuestionFile=fetch(FD_READING_QUESTION_URL)
      .then(function(r){ return r.ok?r.json():null; })
      .catch(function(){ return null; })
      .then(function(file){
        if(!file||file.schemaVersion!==1){ fdReadingQuestionFile=null; return null; }
        return file.questions||{};
      });
  }
  return fdReadingQuestionFile;
}

function fdReadingQuestionAnswer(host, item, button, save){
  if(host.getAttribute('data-answered')) return;
  var picked=button.getAttribute('data-key'), result=fdReadingQuestionResult(item, picked);
  if(!result) return;
  host.setAttribute('data-answered', result.correct?'right':'missed');
  var buttons=host.querySelectorAll('.fd-rq__option');
  for(var i=0;i<buttons.length;i++){
    var b=buttons[i], tag=fdReadingQuestionTag(item.options[i], picked);
    /* aria-disabled, not disabled: a disabled button drops keyboard focus mid-read. */
    b.setAttribute('aria-disabled','true');
    if(item.options[i].c===true) b.classList.add('is-right');
    else if(b===button) b.classList.add('is-missed');
    if(tag) b.insertAdjacentHTML('beforeend','<span class="fd-rq__tag">'+fdReadingQuestionEsc(tag)+'</span>');
  }
  var feedback=host.querySelector('.fd-rq__feedback');
  feedback.innerHTML=result.html;
  if(save) save(host.getAttribute('data-reading-question'), item, result.correct, feedback);
}

function fdReadingQuestionOpen(host, load, save){
  var body=host.querySelector('.fd-rq__body');
  if(body.getAttribute('data-state')) return Promise.resolve(false);
  body.setAttribute('data-state','loading');
  body.innerHTML='<p class="fd-rq__wait" role="status">Loading the question…</p>';
  return Promise.resolve(load()).catch(function(){ return null; }).then(function(questions){
    var item=questions&&questions[host.getAttribute('data-reading-question')];
    if(!item){
      body.removeAttribute('data-state');
      body.innerHTML='<p class="fd-rq__wait" role="status">The question didn’t load. Check your connection, then close this and open it again.</p>';
      return false;
    }
    body.setAttribute('data-state','ready');
    body.innerHTML=fdReadingQuestionHtml(item);
    var buttons=body.querySelectorAll('.fd-rq__option');
    for(var i=0;i<buttons.length;i++) buttons[i].addEventListener('click',function(){
      fdReadingQuestionAnswer(host, item, this, save);
    });
    return true;
  });
}

/* fdGuideLeadLabel (fd_guide.js). That module lives inside the Front Door script's closure, which
   this one cannot see, so spa_index.html hands the function across once it is injected. */
var fdReadingQuestionLead=null;

function fdReadingQuestionReplaySave(save, source, entrySource){
  if(!save || !source || source!==entrySource) return save;
  return function(id,item,correct,feedback){
    save(id,item,correct);
    var status=cwReadingReplaySchedule(source,id,Date.now());
    var messages={
      scheduled:'This follow-up will come back in Daily Review in 3 days in this browser.',
      pending:'This follow-up is already scheduled in Daily Review in this browser.',
      complete:'You already completed this follow-up in Daily Review.',
      unavailable:'This browser couldn’t save a Daily Review reminder.'
    };
    var note=feedback.ownerDocument.createElement('p');
    note.className='fd-rq__note';
    note.textContent=messages[status];
    feedback.appendChild(note);
  };
}

/* The section title an element opens, or ''. On a page written without h2s the bold label that
   starts a paragraph is the title, by the reading guide's own rule, so a question ends the same
   section "On this page" lists. */
function fdReadingQuestionSection(node, byLead){
  if(byLead) return fdReadingQuestionLead?fdReadingQuestionLead(node):'';
  return node.tagName==='H2'?node.textContent.trim():'';
}

/* Runs on the rendered page before makeCollapsible and the reading guide, while every section
   title is still a direct child of the body: the disclosure goes just before the next title, so
   it stays with its section. A title that is not there leaves the page alone. */
function fdMountReadingQuestions(body, placements, options){
  var opts=options||{}, mounted=0, kids, k, byLead=true;
  if(!body||!placements||!placements.length||body.querySelector('.fd-rq')) return 0;
  kids=body.children;
  for(k=0;k<kids.length;k++) if(kids[k].tagName==='H2') byLead=false;
  for(var p=0;p<placements.length;p++){
    var node=null;
    for(k=0;k<kids.length;k++){
      if(fdReadingQuestionSection(kids[k],byLead)===placements[p].after){ node=kids[k]; break; }
    }
    if(!node) continue;
    while(node.nextElementSibling&&!fdReadingQuestionSection(node.nextElementSibling,byLead)) node=node.nextElementSibling;
    node.insertAdjacentHTML('afterend', fdReadingQuestionHostHtml(placements[p].id));
    (function(host,save){
      host.addEventListener('toggle',function(){
        if(host.open) fdReadingQuestionOpen(host, opts.load||fdReadingQuestionLoad, save);
      });
    })(node.nextElementSibling,fdReadingQuestionReplaySave(opts.save,placements[p].replayFrom,opts.replayFrom));
    mounted++;
  }
  return mounted;
}
