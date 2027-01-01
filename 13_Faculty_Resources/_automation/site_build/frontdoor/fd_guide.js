/* Clinical field guide. ES5, learner DOM enhancement only; no authored text or storage writes.
 * The existing reader remains the content/governance authority. Dispose global listeners when
 * its mount is replaced; preserveResource transitions must leave this mount and live tools alone.
 */
function fdGuideNormalize(text){
  return String(text||'').toLowerCase().replace(/[\u2010-\u2015\u2018-\u201f]/g,' ')
    .replace(/[^a-z0-9\u00c0-\uffff]+/g,' ').trim();
}
function fdGuideSlug(text){
  return fdGuideNormalize(text).replace(/\s+/g,'-').slice(0,110)||'section';
}
/* Bold section leads. 38 teaching pages were authored without H2s: each section opens with a
   paragraph whose first element is a bold label ("**Initial workup** — …", "**Management.** …").
   The guide promotes those paragraphs to sections at render time, so kit links, search and the
   "On this page" list can land inside a long page. Authored bytes are never rewritten. Detection
   is structural and deliberately narrow: a bold word that merely opens a sentence ("**Never**
   leave …") has no separator and is not a section, and a page qualifies only when its authored
   content is long enough to need navigation and carries no H2 at any depth (an embedded
   component's own heading, like the Compass on Welcome, keeps that page out of this mode). */
var FD_GUIDE_LEAD_MIN=4, FD_GUIDE_LEAD_MIN_WORDS=500;
function fdGuideLeadLabel(node){
  if(!node||node.tagName!=='P')return '';
  var lead=node.firstChild;
  while(lead&&lead.nodeType===3&&!/\S/.test(lead.nodeValue))lead=lead.nextSibling;
  if(!lead||lead.nodeType!==1||(lead.tagName!=='STRONG'&&lead.tagName!=='B'))return '';
  var raw=lead.textContent.replace(/\s+/g,' ').trim(), label=raw.replace(/[\s.:\u2013\u2014-]+$/,''), rest='';
  if(label.length<2||label.length>80)return '';
  for(var next=lead.nextSibling;next;next=next.nextSibling)rest+=next.textContent;
  rest=rest.replace(/^\s+/,'');
  if(rest&&!/[.:]$/.test(raw)&&!/^[\u2013\u2014:-]/.test(rest))return '';
  return label;
}
/* Chrome the reader adds to every page — the governance receipt, the practice panel, the
   feedback link, a week's listening with its papers' words, the build-injected crisis block —
   says nothing about how long the authored teaching is. Counted, it put a 418-word week page
   over the floor. */
var FD_GUIDE_CHROME='.governance-notice,.topic-tpl,.pgfb,.fd-weekly,.crisis-block-hook';
function fdGuideLeads(body){
  var leads=[], words=0, heading=false;
  if(!body)return leads;
  [].forEach.call(body.children,function(node){
    if(heading||node.matches(FD_GUIDE_CHROME)||node.querySelector('.crisis-block-hook'))return;
    if(node.tagName==='H2'||node.querySelector('h2')){heading=true;return;}
    if(fdGuideLeadLabel(node))leads.push(node);
    words+=String(node.textContent||'').split(/\s+/).filter(Boolean).length;
  });
  return heading||leads.length<FD_GUIDE_LEAD_MIN||words<FD_GUIDE_LEAD_MIN_WORDS?[]:leads;
}
/* Among matching passages, prefer a unique verbatim excerpt. Before excerpts load, only
   an unambiguous authored section lead is strong enough to target this way. */
function fdGuideSearchTarget(matches,query,sentence){
  var phrase=fdGuideNormalize(query), quote=String(sentence||'').replace(/\s+/g,' ').trim();
  if(!quote&&!phrase)return null;
  var hits=matches.filter(function(node){
    if(node.closest('[hidden],[aria-hidden="true"],template'))return false;
    if(quote)return node.textContent.replace(/\s+/g,' ').indexOf(quote)!==-1;
    var label=fdGuideNormalize(fdGuideLeadLabel(node));
    return !!label&&(label+' ').indexOf(phrase+' ')===0;
  });
  return hits.length===1?hits[0]:null;
}
/* What a learner types is rarely a page's exact words: "haldol" where the page says haloperidol, or
   a whole question. When no passage has every typed word, these two look again. Neither may open a
   closed disclosure, which can hold an answer nobody has asked to see, or stop at a reference. */
function fdGuideReadable(candidates){
  return candidates.filter(function(node){
    return !node.closest('[hidden],[aria-hidden="true"],template,details:not([open]),.fd-guide-references');
  }).map(function(node){return {node:node,text:' '+fdGuideNormalize(node.textContent)+' '};});
}
/* Whole words, or the start of one from five letters on ("rigid" finds rigidity): the rule the
   quoted sentence already follows (fd_search.js). */
function fdGuideHas(text,term){
  return text.indexOf(' '+term+(term.length>=5?'':' '))!==-1;
}
/* First, another name for the same thing (fdSearchAlternatives: whole questions, one name swapped
   in each). Keep the name most passages use. */
function fdGuideOtherName(readable,questions){
  var best={name:'',nodes:[]};
  questions.forEach(function(question){
    var words=question.split(' '), nodes=readable.filter(function(passage){
      return words.every(function(word){return fdGuideHas(passage.text,word);});
    }).map(function(passage){return passage.node;});
    if(nodes.length>best.nodes.length)best={name:question,nodes:nodes};
  });
  return best;
}
/* Then, for a guide opened from Search, the passage with the most of the words that matter
   (fdSearchPlaceWords). Two ordinary words are enough when they are at least half of them. One is
   enough when the synonym list knows it by another name, because that is a medicine, a syndrome or
   a test, not a turn of phrase. The sentence quoted on the tapped row breaks a tie, then page order. */
function fdGuideClosest(readable,selection){
  var words=(selection&&selection.words)||[], best=null, most=0;
  var quote=fdGuideNormalize(selection&&selection.sentence);
  readable.forEach(function(passage){
    var found=words.filter(function(names){
      return names.some(function(term){return fdGuideHas(passage.text,term);});
    });
    var named=found.filter(function(names){return names.length>1;}).length;
    if(!named&&(found.length<2||found.length*2<words.length))return;
    var score=found.length+named/2+(quote&&passage.text.indexOf(' '+quote+' ')!==-1?0.25:0);
    if(score>most){most=score;best=passage.node;}
  });
  return best;
}
function fdGuideMount(body,options){
  var o=options||{}, reader=body&&body.closest('.fd-reader');
  if(!reader||reader.classList.contains('fd-reader--tool'))return null;
  /* Place the same disclosure beneath the title on both plain readings and field guides. */
  var article=body.closest('.fd-article'), title=article.querySelector(':scope > .fd-article__h1');
  var panel=body.querySelector(':scope > .practice-panel');
  if(panel&&title)title.insertAdjacentElement('afterend',panel);
  /* Embedded components may contain their own headings (the orientation Compass does).
     Only the reader's top-level teaching sections opt into this layout. */
  var leads=[];
  if(![].some.call(body.children,function(node){
    return node.tagName==='H2'||(node.classList.contains('sec-c')&&node.querySelector('.sec-h'));
  })){
    leads=fdGuideLeads(body);
    if(!leads.length)return null;
  }
  var doc=body.ownerDocument, win=doc.defaultView, ref=o.ref;
  var disposed=false, frame=0, printOpened=[], printGroups=[], tableModes=[], invokers=[];
  function el(tag,cls,text){
    var node=doc.createElement(tag);
    if(cls)node.className=cls;
    if(text!==undefined)node.textContent=text;
    return node;
  }
  function button(text,cls){var b=el('button',cls,text);b.type='button';return b;}
  function each(nodes,fn){[].forEach.call(nodes,fn);}
  function desktop(){return win.matchMedia('(min-width:1000px)').matches;}
  function headingText(h){
    return h.classList.contains('fd-guide-lead')?fdGuideLeadLabel(h):h.textContent.replace(/^[\s▸]+/,'').trim();
  }
  reader.classList.add('fd-reader--guide');

  /* Wrap direct headings without collapsing. This includes all crisis-bearing pages, which
     makeCollapsible deliberately leaves completely expanded. Move original nodes, never copy
     or paraphrase their clinical prose. Existing optional disclosures retain their mechanics. */
  var group=null;
  each([].slice.call(body.children),function(node){
    if(node.classList.contains('crisis-block-hook')||node.querySelector('.crisis-block-hook')){
      group=null;
    }else if(node.tagName==='H2'||leads.indexOf(node)!==-1){
      if(node.tagName!=='H2')node.classList.add('fd-guide-lead');
      group=el('section','fd-guide-section');body.insertBefore(group,node);group.appendChild(node);
    }else if(group){group.appendChild(node);}
  });
  var headings=[].slice.call(body.querySelectorAll('.fd-guide-section>h2,.fd-guide-section>.fd-guide-lead,.sec-c>.sec-h'));
  var used={};
  headings.forEach(function(h){
    var text=headingText(h), id=h.id||('guide-'+fdGuideSlug(text)), base=id, n=1;
    while(used[id])id=base+'-'+(++n);
    used[id]=true;h.id=id;h.tabIndex=-1;
    var section=h.closest('.fd-guide-section,.sec-c');
    if(!section)return;
    /* These are typographic roles from explicit headings, not clinical judgments. */
    if(/^(objectives|in \d+ seconds|at a glance|learning objectives)/i.test(text))section.classList.add('fd-guide-orientation');
    if(/\b(references|bibliography)\b/i.test(text))section.classList.add('fd-guide-references');
    if(/\b(cautions?|pitfalls?|what not to do)\b/i.test(text))section.classList.add('fd-guide-caution');
    if(/\b(examples?|vignette)\b/i.test(text))section.classList.add('fd-guide-example');
  });

  var margin=el('aside','fd-guide-margin');
  var contents=el('details','fd-guide-contents'), wide=desktop();contents.open=wide;
  contents.appendChild(el('summary','','On this page'));
  var nav=el('nav');nav.setAttribute('aria-label','On this page');contents.appendChild(nav);
  var navLinks=[];
  function passageURL(id,query){
    var u=new URL(win.location.href);
    u.hash='';u.searchParams.delete('tool');u.searchParams.set('page',ref);
    u.searchParams.delete('guideFind');u.searchParams.delete('guideSection');
    if(id)u.searchParams.set('guideSection',id.replace(/^guide-/,''));
    if(query)u.searchParams.set('guideFind',query);
    return u.pathname+u.search;
  }
  function replaceURL(id,query){
    try{win.history.replaceState(win.history.state,'',passageURL(id,query));}catch(_){}
  }
  function expose(target){
    var node=target;
    while(node&&node!==reader){
      if(node.tagName==='DETAILS')node.open=true;
      if(node.classList&&node.classList.contains('sec-c')){
        node.classList.add('open');
        var toggle=node.querySelector('.sec-h button');
        if(toggle)toggle.setAttribute('aria-expanded','true');
      }
      node=node.parentElement;
    }
    tableModes.forEach(function(mode){if(mode.viewport.contains(target))mode.set(false);});
  }
  function go(target,highlight){
    if(!target)return;
    expose(target);
    each(reader.querySelectorAll('.fd-guide-match'),function(n){n.classList.remove('fd-guide-match');});
    if(highlight)target.classList.add('fd-guide-match');
    if(!desktop())contents.open=false;
    target.tabIndex=-1;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:'start',behavior:'instant'});
    updateCurrent();
  }
  headings.forEach(function(h){
    var a=el('a','',headingText(h));a.href=passageURL(h.id,'');a.setAttribute('data-guide-section',h.id);
    a.addEventListener('click',function(event){
      event.stopPropagation();
      if(event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
      event.preventDefault();replaceURL(h.id,'');go(h,false);
    });
    nav.appendChild(a);navLinks.push(a);
  });
  margin.appendChild(contents);
  var form=el('form','fd-guide-find');form.setAttribute('role','search');
  var label=el('label','','Find in this guide');label.htmlFor='fd-guide-query';
  var input=el('input');input.type='search';input.id='fd-guide-query';input.maxLength=160;
  input.autocomplete='off';input.placeholder='Word or phrase';
  var submit=button('Find passages','fd-btn fd-btn--ghost');submit.type='submit';
  form.appendChild(label);form.appendChild(input);form.appendChild(submit);margin.appendChild(form);
  var status=el('p');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
  var results=el('div','fd-guide-results');results.hidden=true;results.appendChild(status);margin.appendChild(results);
  var print=button('Print guide','fd-guide-print fd-btn fd-btn--ghost');print.addEventListener('click',function(){win.print();});margin.appendChild(print);
  var practice=reader.querySelector('.fd-trynow[data-fd-open]'), shortcut=null;
  if(practice){
    shortcut=button('Practice: '+((practice.querySelector('.fd-trynow__title')||practice).textContent.trim().replace(/^Open tool · /,'')),'fd-guide-practice fd-btn fd-btn--ghost');
    shortcut.setAttribute('data-fd-open',practice.getAttribute('data-fd-open'));
    margin.insertBefore(shortcut,contents);
  }
  /* Desktop's sticky column leads with the practice shortcut. Below it, "On this page" leads a
     two-button row, so opening it widens the control in place instead of moving it. The node moves
     with the breakpoint because CSS here never reverses keyboard order. */
  function placeShortcut(){
    if(shortcut)margin.insertBefore(shortcut,wide?contents:contents.nextSibling);
  }
  var columns=reader.querySelector('.fd-reader__cols');
  var guideHeader=el('header','fd-guide-header');
  var bedsideCase=body.querySelector(':scope > .fd-bedside-case');
  each([].slice.call(article.children),function(node){
    if(node.matches('.governance-notice,.fd-article__head,.fd-article__h1,.fd-article__lead')||node===panel)guideHeader.appendChild(node);
    if(bedsideCase&&node===(panel||title))guideHeader.appendChild(bedsideCase);
  });
  columns.insertBefore(guideHeader,article);columns.insertBefore(margin,article);
  if(bedsideCase)fdMountCaseRounds(reader,function(source){return printOpened.indexOf(source)!==-1;});

  /* A second view is offered only for simple rectangular tables. Both views come from the same
     original cells. Complex tables keep their original accessible, scrollable representation. */
  each(body.querySelectorAll('.table-scroll'),function(shell,index){
    var viewport=shell.querySelector('.table-scroll-viewport'), table=viewport&&viewport.querySelector('table');
    if(!table)return;
    var headers=table.querySelectorAll('thead th'), rows=table.querySelectorAll('tbody tr');
    if(headers.length<2||!rows.length||table.querySelector('[rowspan],[colspan],input,button,textarea,select'))return;
    var valid=true;
    each(rows,function(row){if(row.cells.length!==headers.length)valid=false;});
    if(!valid)return;
    each(headers,function(h){if(!h.hasAttribute('scope'))h.setAttribute('scope','col');});
    var controls=el('div','fd-guide-table-controls');controls.setAttribute('role','group');controls.setAttribute('aria-label','Table reading view');
    var compare=button('Compare columns'), byRow=button('Read by row');
    controls.appendChild(compare);controls.appendChild(byRow);shell.insertBefore(controls,shell.firstChild);
    var stack=el('div','fd-guide-table-rows');stack.id='fd-guide-rows-'+index;
    viewport.id='fd-guide-table-'+index;
    compare.setAttribute('aria-controls',viewport.id);byRow.setAttribute('aria-controls',stack.id);
    each(rows,function(row){
      var dl=el('dl');
      each(row.cells,function(cell,j){
        dl.appendChild(el('dt','',headers[j].textContent));
        var dd=el('dd');
        each(cell.childNodes,function(child){dd.appendChild(child.cloneNode(true));});
        /* Cloned IDs must not create a second target for any authored fragment link. */
        each(dd.querySelectorAll('[id]'),function(node){node.removeAttribute('id');});
        dl.appendChild(dd);
      });stack.appendChild(dl);
    });
    shell.appendChild(stack);
    var mode={viewport:viewport,rows:stack,set:function(stacked){
      viewport.hidden=stacked;stack.hidden=!stacked;
      shell.classList.toggle('is-scrollable',!stacked&&viewport.scrollWidth>viewport.clientWidth+1);
      compare.setAttribute('aria-pressed',String(!stacked));byRow.setAttribute('aria-pressed',String(stacked));
      var hint=shell.querySelector('.table-scroll-hint');if(hint)hint.hidden=stacked;
    }};
    compare.onclick=function(){mode.set(false);};byRow.onclick=function(){mode.set(true);};mode.set(false);tableModes.push(mode);
    viewport.addEventListener('keydown',function(event){
      if(event.target!==viewport)return;
      var delta=event.key==='ArrowRight'?80:(event.key==='ArrowLeft'?-80:0);
      if(delta){event.preventDefault();event.stopPropagation();viewport.scrollLeft+=delta;}
      else if(event.key==='Home'||event.key==='End'){
        event.preventDefault();event.stopPropagation();viewport.scrollLeft=event.key==='Home'?0:viewport.scrollWidth;
      }
    });
  });

  var passages='p,li,tr,h3';
  var panelPassages=panel?[].slice.call(panel.querySelectorAll(passages)):[];
  var candidates=panelPassages.concat([].slice.call(body.querySelectorAll(passages))).filter(function(node){
    return !node.closest('.fd-guide-table-rows,.governance-notice,.pgfb,.tpl')&&
      !(node.tagName==='P'&&node.closest('li'))&&node.textContent.trim().length>2;
  });
  var cue=null;
  function arrival(text,target,label){
    if(cue)cue.remove();
    cue=el('div','fd-guide-arrival');cue.appendChild(el('p','',text));
    if(target){var jump=button(label||'Go to matching passage');jump.onclick=function(){go(target,true);};cue.appendChild(jump);}
    var notice=body.querySelector('.governance-notice');
    if(notice&&notice.parentNode===body)notice.insertAdjacentElement('afterend',cue);
    else body.insertBefore(cue,body.firstChild);
  }
  var restoreSearchNotice=null;
  function openSearchPassage(target,notice){
    /* Temporarily place the ONE page warning immediately before the requested paragraph.
       It returns to its normal header on leaving the passage, printing, or teardown. A late
       ledger replaces the same node in the slot, so always retrieve its current child. */
    var slot=el('div','fd-guide-passage-review');
    var high=notice.classList.contains('pending-high');
    var home=button(high?'Pending faculty review · High risk':'Review status unavailable—verify with faculty','fd-btn fd-btn--ghost');
    notice.parentNode.insertBefore(home,notice);
    target.parentNode.insertBefore(slot,target);
    slot.appendChild(notice);
    function focusNotice(){
      expose(target);
      var current=slot.firstElementChild;
      current.tabIndex=-1;
      current.focus({preventScroll:true});
      slot.scrollIntoView({block:'start',behavior:'instant'});
    }
    home.onclick=focusNotice;
    var observer;
    restoreSearchNotice=function(){
      if(observer)observer.disconnect();
      var current=slot.firstElementChild, focused=doc.activeElement===current;
      home.replaceWith(current);
      if(focused)current.focus({preventScroll:true});
      slot.remove();
      restoreSearchNotice=null;
    };
    if(high){
      target.classList.add('fd-guide-match');
      focusNotice();
    }else{
      /* A reviewed or unavailable ledger must not remove the focused element when it
         replaces the placeholder. A late high-risk ledger takes focus through the shell. */
      go(target,true);
    }
    if(win.IntersectionObserver){
      /* A short viewport can show just the warning on arrival. Observer callbacks
         report only changed elements, so retain both states between deliveries. */
      var visible=new Set([slot,target]);
      observer=new win.IntersectionObserver(function(entries){
        entries.forEach(function(entry){
          if(entry.isIntersecting)visible.add(entry.target);
          else visible.delete(entry.target);
        });
        if(!visible.size&&restoreSearchNotice)restoreSearchNotice();
      });
      observer.observe(slot);
      observer.observe(target);
    }
  }
  function find(query,autoFocus,selection){
    query=String(query||'').trim().slice(0,160);input.value=query;
    each(reader.querySelectorAll('.fd-guide-match'),function(node){node.classList.remove('fd-guide-match');});
    if(cue){cue.remove();cue=null;}
    var words=fdGuideNormalize(query).split(/\s+/).filter(Boolean), matches=[];
    if(words.length)candidates.forEach(function(node){
      var text=fdGuideNormalize(node.textContent);
      if(words.every(function(word){return text.indexOf(word)!==-1;}))matches.push(node);
    });
    /* Lead-in matches (e.g. a named micro-intervention) precede incidental mentions in an
       objective or reference. Stable document order breaks ties; this is page-local only. */
    var phrase=fdGuideNormalize(query);
    matches.sort(function(a,b){
      var aa=fdGuideNormalize(a.textContent).indexOf(phrase)===0?1:0;
      var bb=fdGuideNormalize(b.textContent).indexOf(phrase)===0?1:0;
      return bb-aa||candidates.indexOf(a)-candidates.indexOf(b);
    });
    var readable=matches.length||!words.length?[]:fdGuideReadable(candidates);
    var other=readable.length?fdGuideOtherName(readable,o.otherNames?o.otherNames(query):[]):null;
    if(other)matches=other.nodes;
    var closest=matches.length?null:fdGuideClosest(readable,selection);
    if(closest)matches=[closest];
    /* A partial excerpt can explain why Search offered a resource. It can reorder a
       guide's genuine matches, but cannot create one for a resource alias or title. */
    var selected=closest||(selection&&fdGuideSearchTarget(matches,query,selection.sentence));
    if(selected){
      matches.splice(matches.indexOf(selected),1);
      matches.unshift(selected);
    }
    while(results.children.length>1)results.removeChild(results.lastChild);
    results.hidden=false;
    status.textContent=!words.length?'Enter a word or phrase.':
      closest?'No passage here has every word you typed. This is the closest.':
      (matches.length?matches.length+' matching passage'+(matches.length===1?'':'s')+' in this guide'+
        (other?' for “'+other.name+'”, another name for the same thing.':'.'):'No matching passage in this guide.');
    matches.slice(0,20).forEach(function(node){
      var excerpt=node.textContent.replace(/\s+/g,' ').trim();
      var section=node.closest('.fd-guide-section,.sec-c'), h=section&&section.querySelector('h2,.fd-guide-lead');
      var b=button((h?headingText(h)+' — ':'')+excerpt.slice(0,180)+(excerpt.length>180?'…':''));
      b.onclick=function(){go(node,true);};results.appendChild(b);
    });
    if(matches.length>20)results.appendChild(el('p','','Showing the first 20. Refine your phrase for fewer results.'));
    if(words.length)arrival(status.textContent+' Search: “'+query+'”.',matches[0],closest?'Go to the closest passage':'');
    var notice=selected&&reader.querySelector('.governance-notice.pending-high,.governance-notice.unavailable');
    if(notice)openSearchPassage(selected,notice);
    else if(autoFocus&&matches.length)go(matches[0],true);
    return matches;
  }
  form.addEventListener('submit',function(event){event.preventDefault();replaceURL('',input.value.trim().slice(0,160));find(input.value,true);});

  function updateCurrent(){
    if(disposed)return;
    var current=headings[0];
    headings.forEach(function(h){if(h.getBoundingClientRect().top<=165)current=h;});
    navLinks.forEach(function(a){
      if(a.getAttribute('data-guide-section')===current.id)a.setAttribute('aria-current','location');
      else a.removeAttribute('aria-current');
    });
  }
  function onScroll(){if(!frame)frame=win.requestAnimationFrame(function(){frame=0;updateCurrent();});}
  function onResize(){
    var nextWide=desktop();
    if(nextWide!==wide){wide=nextWide;contents.open=wide;placeShortcut();}
    updateCurrent();
  }
  function beforePrint(){
    if(restoreSearchNotice)restoreSearchNotice();
    if(printOpened.length||printGroups.length)return;
    /* An exclusive disclosure would otherwise close its sibling during printing. */
    each(reader.querySelectorAll('.visual-practice details[name]'),function(d){
      printGroups.push([d,d.getAttribute('name')]);d.removeAttribute('name');
    });
    /* A recording's words (fd_player.js) print only when the learner has opened them. */
    each(reader.querySelectorAll('.fd-article__body details:not([open]):not(.fd-words),.fd-bedside-case details:not([open]),.practice-panel:not([open]),.practice-panel details:not([open])'),function(d){printOpened.push(d);d.open=true;});
  }
  function afterPrint(){
    printOpened.forEach(function(d){d.open=false;});printOpened=[];
    printGroups.forEach(function(pair){pair[0].setAttribute('name',pair[1]);});printGroups=[];
  }
  win.addEventListener('scroll',onScroll,{passive:true});win.addEventListener('resize',onResize);
  win.addEventListener('beforeprint',beforePrint);win.addEventListener('afterprint',afterPrint);
  /* Index only stable resource controls, after table generation. No durable learner state. */
  invokers=[].slice.call(reader.querySelectorAll('a[href],[data-fd-open],[data-tool],[data-f]'));
  /* After the index, whose order must not depend on the width the learner left or returned at. */
  placeShortcut();
  function capturePractice(event){
    var control=event.target.closest&&event.target.closest('a[href],[data-fd-open],[data-tool],[data-f]');
    if(!control||!reader.contains(control)||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    var target=control.getAttribute('data-fd-open')||control.getAttribute('data-tool')||control.getAttribute('data-f');
    if(!target&&control.tagName==='A'){
      var u;try{u=new URL(control.href,win.location.href);}catch(_){return;}
      if(u.origin!==win.location.origin||u.pathname!==win.location.pathname)return;
      target=u.searchParams.get('tool')||u.searchParams.get('page');
    }
    if(!target||!o.isPractice||!o.isPractice(target)||!o.onPractice)return;
    o.onPractice({ref:ref,target:target,search:win.location.search,scroll:win.scrollY,
      invoker:invokers.indexOf(control),
      sections:[].map.call(body.querySelectorAll('.sec-c'),function(s){return s.classList.contains('open');}),
      tables:tableModes.map(function(m){return !m.rows.hidden;})});
  }
  reader.addEventListener('click',capturePractice,true);updateCurrent();
  return {
    /* A lead-promoted page keeps the saved reading place it had before it gained sections. */
    leads:leads.length>0,
    arrive:function(search,focusAllowed,selection){
      var params=new URLSearchParams(search||''), query=params.get('guideFind'), id=params.get('guideSection');
      if(id&&id.length>130)id=null;
      if(query)find(query,focusAllowed,selection);
      else if(id){
        var h=headings.filter(function(node){return node.id===id||node.id==='guide-'+id;})[0];
        if(h){arrival('Opened at “'+headingText(h)+'”.',h);if(focusAllowed)go(h,false);}
      }
    },
    restore:function(bookmark,focusAllowed){
      /* Ordinary navigation strips passage context. A return to this same guide restores
         it in the URL as well as the UI, so reload and copied links keep the passage. */
      var params=new URLSearchParams(bookmark.search||'');
      var section=(params.get('guideSection')||'').slice(0,130);
      /* The saved value is already serialized; restore the prefix that passageURL removes. */
      replaceURL(section?'guide-'+section:'',(params.get('guideFind')||'').slice(0,160));
      each(body.querySelectorAll('.sec-c'),function(s,i){
        var open=bookmark.sections[i]!==false;s.classList.toggle('open',open);
        var b=s.querySelector('.sec-h button');if(b)b.setAttribute('aria-expanded',String(open));
      });
      tableModes.forEach(function(m,i){m.set(bookmark.tables[i]===true);});
      if(!focusAllowed)return;
      var control=invokers[bookmark.invoker];
      if(control){expose(control);control.focus({preventScroll:true});}
      win.scrollTo(0,bookmark.scroll);
      win.requestAnimationFrame(function(){if(!disposed){win.scrollTo(0,bookmark.scroll);updateCurrent();}});
    },
    destroy:function(){
      if(restoreSearchNotice)restoreSearchNotice();
      disposed=true;if(frame)win.cancelAnimationFrame(frame);afterPrint();
      win.removeEventListener('scroll',onScroll);win.removeEventListener('resize',onResize);
      win.removeEventListener('beforeprint',beforePrint);win.removeEventListener('afterprint',afterPrint);
      reader.removeEventListener('click',capturePractice,true);
    }
  };
}

/* Match only the exact generic/brand index shared with Search. Keep ambiguous names in the
   expression: a longer ambiguous name must also suppress a shorter unambiguous prefix. */
function fdReadingNamePattern(names){
  var keys=Array.from(names.keys()).sort(function(a,b){return b.length-a.length;});
  if(!keys.length)return null;
  return new RegExp(keys.map(function(name){
    return name.replace(/[.*+?^${}()|[\]\\]/g,'\\$&').replace(/ /g,'\\s+');
  }).join('|'),'giu');
}
var FD_READING_NAME_JOIN='[\\p{L}\\p{M}\\p{N}_/+\\u00ad\\u2010-\\u2013-]';
var FD_READING_JOIN_LEFT=new RegExp(FD_READING_NAME_JOIN+'$','u');
var FD_READING_JOIN_RIGHT=new RegExp('^'+FD_READING_NAME_JOIN,'u');
function fdReadingNameMatches(text,names,pattern){
  var found=[], match;
  pattern.lastIndex=0;
  while((match=pattern.exec(text))){
    var start=match.index, end=pattern.lastIndex, card=names.get(fdPharmacyName(match[0]));
    if(card&&!FD_READING_JOIN_LEFT.test(text.slice(Math.max(0,start-2),start))&&
        !FD_READING_JOIN_RIGHT.test(text.slice(end,end+2))){
      found.push({start:start,end:end,id:card.id});
    }
  }
  return found;
}

function fdLinkReadingMedications(body,names){
  if(!body||!names||!names.size)return;
  var pattern=fdReadingNamePattern(names), doc=body.ownerDocument;
  var blocks='p,li,td,dd', headings='h1,h2,h3,h4,h5,h6,.fd-guide-lead';
  var structure='ul,ol,blockquote,dl,table,tbody,tr,.fd-guide-section,.sec-c,.sec-b,'+
    '.table-scroll,.table-scroll-viewport,.fd-guide-table-rows';
  var protectedContent='[contenteditable],[inert],[onclick],[aria-hidden="true"],'+
    '[role]:not([role="region"]),.fd-guide-references,.footnotes,.footnote,.citation,.references';

  function annotate(block){
    var pieces=[], text='', seen=new Set();
    var leadLabel=block.classList.contains('fd-guide-lead')?block.firstElementChild:null;
    function collect(node){
      if(node.nodeType===3){
        pieces.push({node:node,start:text.length,end:text.length+node.length});
        text+=node.data;
      }else if(node.nodeType===1){
        /* Only plain inline typography can become part of a button. Keep the surrounding
           characters of a link/control in the boundary check even when markup splits a word. */
        if(node!==leadLabel&&node.matches('strong,em,b,i,span,u,s,mark,small')&&!node.attributes.length){
          [].forEach.call(node.childNodes,collect);
        }else{
          var existing=node.getAttribute('data-fd-reading-pharmacy');
          if(existing)seen.add(existing);
          text+=node.matches('br,ul,ol,p,table')?'\n':(node.textContent||'\ufffc');
        }
      }
    }
    [].forEach.call(block.childNodes,collect);
    var selections=[], index=0;
    fdReadingNameMatches(text,names,pattern).forEach(function(match){
      if(seen.has(match.id))return;
      while(index<pieces.length&&pieces[index].end<=match.start)index++;
      var first=pieces[index], last=first, next=index;
      if(!first||first.start>match.start)return;
      while(last.end<match.end&&pieces[next+1]&&pieces[next+1].start===last.end)last=pieces[++next];
      if(last.end<match.end)return;
      seen.add(match.id);
      var range=doc.createRange();
      range.setStart(first.node,match.start-first.start);
      range.setEnd(last.node,match.end-last.start);
      selections.push({range:range,id:match.id,label:text.slice(match.start,match.end)});
    });
    /* Work backward so each range keeps its original text boundaries. Moving the selected
       contents preserves emphasis, spelling, punctuation, and the page's accessible text. */
    selections.reverse().forEach(function(selection){
      var button=doc.createElement('button');
      button.type='button';
      button.setAttribute('data-fd-reading-pharmacy',selection.id);
      button.setAttribute('aria-label',selection.label+' — open Pharmacy card');
      button.appendChild(selection.range.extractContents());
      selection.range.insertNode(button);
    });
  }

  /* Visit only the markdown structure and the wrappers our reader installs around it. An
     embedded exercise, disclosure, frame or other widget owns its entire subtree. A reference
     heading governs its sibling blocks until a heading of equal or higher rank starts. */
  function visit(parent){
    var referenceLevel=0;
    [].forEach.call(parent.children,function(child){
      var heading=child.matches(headings), label=child.matches('p')?fdGuideLeadLabel(child):'';
      if(heading||label){
        var level=/^H[1-6]$/.test(child.tagName)?Number(child.tagName.slice(1)):2;
        var reference=/\b(references|bibliography|sources|citations|further reading)\b/i.test(label||child.textContent);
        if(!referenceLevel||level<=referenceLevel)referenceLevel=reference?level:0;
        if((heading&&child.tagName!=='P')||reference)return;
      }
      if(referenceLevel||child.matches(protectedContent))return;
      if(child.hidden&&!child.matches('.fd-guide-table-rows,.table-scroll-viewport'))return;
      if(child.matches(blocks)){annotate(child);visit(child);}
      else if(child.matches(structure))visit(child);
    });
  }
  visit(body);
}
