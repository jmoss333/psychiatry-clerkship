/* The listening player: one recording at a time, in a bar that stays while the learner moves around.

   Before this module every recording was its own native <audio> inside the page that carried it, so
   opening another page stopped the sound, coming back started it again from 0:00, two recordings
   could talk over each other, and the phone's lock screen showed nothing to press.

   WHAT IT TAKES OVER: the library's own recordings only -- the landmark paper overviews
   (audio/NN_LM_..., or listen/v1/papers/... on the audio host for one that was recorded again), the
   landmark briefs on the week pages (audio_oe/OE-...) and the Reader's "Listen" narration
   (.fd-listen__audio). Each native player on a mounted reading becomes one Play button that drives
   the shared bar. A link to a reading that is marked data-narration, as a week's pairing can write
   one (pairings_block.py), gets the same button beside it. The voices inside teaching cases keep
   their own controls: a case clip belongs to the exact line it sits beside. Starting any of them
   still pauses the bar.

   A page with a narration also gets a small Listen button above its title: on the status line, or on
   a phone in the back link's row. On the pages that carry the crisis block the Listen box sits under
   the whole reading (nothing may come between a learner and the contacts), which on a phone is
   several screens down; the button adds no height, so the contacts stay exactly where they were.

   WHERE IT LIVES: #fdPlayerMount, a sibling of #content, because #content is replaced on every
   route. The one <audio> element is attached there (never detached), so the safety drawer's
   fdPauseMedia(document) finds it and stops it like every other sound on the page.

   WHAT IT KEEPS on this device (cw_listen_v1): the chosen speed, for each unfinished recording the
   second it stopped at, and for each week's list the recording it had reached. The key is the
   recording's own address, and a re-voiced narration has a new address, so a saved place can never
   point into different words. Nothing is sent or counted.

   "THIS WEEK'S LISTENING" is one button for several recordings: the papers a week's page names, then
   one or two readings (week_listening.py decides which). It stands on the This week screen, and on the week's
   own page where there is one. The bar plays the list in order, says which part it is on and offers
   Next; the button picks up at the part the learner had reached.

   A PAPER'S QUESTIONS: most papers here have a short quiz (paper_questions.py says which). "5
   questions" stands beside the paper's Play button, and in the bar once its recording has finished,
   where it takes the place of the controls on a phone. A week's list offers the questions on all its
   papers. The link opens Spaced Review on just those, so an answer joins the learner's own schedule.

   WHAT A PRACTICE SESSION MISSED: Practice Questions, Daily Review and the exam-style sets end on one
   receipt (session_receipt.js), whose "Worth a second look" rows name the pages to read again. When
   some of those pages have a narration here, one more row offers them as a list to hear, in the order
   of the receipt. The bar adds that row to the tool's page while it is open; the tool itself knows
   nothing of it, and opened on its own it shows none.

   Speed starts at normal and changes only when the learner changes it: in the one trial the library
   leans on, 1.5x cost recall on one of two quizzes (doi 10.5811/westjem.2017.10.36027).

   fdPlayer*-named helpers above fdPlayerInstall are pure. fdPlayerInstall is the DOM half; it never
   throws into the reader, and where it cannot run the native players simply stay. */

var FD_PLAYER_KEY='cw_listen_v1';
var FD_PLAYER_MAX=80;
var FD_PLAYER_BACK=15;
var FD_PLAYER_AHEAD=30;
var FD_PLAYER_RATES=[1,1.25,1.5,0.85];
/* A place this close to either end is not worth keeping: the first seconds are the disclosure line,
   and the last ones are the sign-off. */
var FD_PLAYER_EDGE=10;
var FD_PLAYER_ACTIONS=['play','pause','stop','seekbackward','seekforward','seekto'];
var FD_PLAYER_PAPER_RE=/^(?:(?:audio\/\d+_LM_[^\/?#]+|audio_oe\/OE-\d+_[^\/?#]+)\.m4a|https:\/\/[^\/?#]+\/listen\/v1\/papers\/[a-z]+_\d{4}--[0-9a-f]{7}\.mp3)$/;
/* The number a paper's recording carries in its file name, which its quiz is listed under. A
   narration has the paper's own key there instead: linehan_1991. */
var FD_PLAYER_NUMBER_RE=/^(?:audio(?:\/\d+_(LM_\d+)|_oe\/(OE-\d+))_|https:\/\/[^\/?#]+\/listen\/v1\/papers\/([a-z]+_\d{4})--)/;
/* Spaced Review asks at most this many at a time (REVIEW_PAPER_CARDS in review.html). */
var FD_PLAYER_ASK_MAX=10;

function fdPlayerNum(value){ return typeof value==='number'&&isFinite(value)&&value>=0?value:0; }

/* 65 -> "1:05", 3725 -> "1:02:05". */
function fdPlayerClock(sec){
  var s=Math.floor(fdPlayerNum(sec)), h=Math.floor(s/3600), m=Math.floor((s%3600)/60), r=s%60;
  return (h?h+':'+(m<10?'0':''):'')+m+':'+(r<10?'0':'')+r;
}

/* The same time for a screen reader: "1 minute 5 seconds". */
function fdPlayerSpoken(sec){
  var s=Math.floor(fdPlayerNum(sec)), h=Math.floor(s/3600), m=Math.floor((s%3600)/60), r=s%60, out=[];
  if(h) out.push(h+(h===1?' hour':' hours'));
  if(m) out.push(m+(m===1?' minute':' minutes'));
  if(r||!out.length) out.push(r+(r===1?' second':' seconds'));
  return out.join(' ');
}

/* The first m:ss in a label ("Listen (1:29)"), in seconds; 0 when there is none. */
function fdPlayerSeconds(text){
  var m=/(?:^|[^\d:])(\d{1,3}):([0-5]\d)(?![\d:])/.exec(String(text==null?'':text));
  return m?(+m[1])*60+(+m[2]):0;
}

function fdPlayerRateLabel(rate){ return String(rate)+'×'; }

/* The next speed in the ring; a stored value outside it starts again at normal. */
function fdPlayerNextRate(rate){
  var i=FD_PLAYER_RATES.indexOf(rate);
  return FD_PLAYER_RATES[i<0?0:(i+1)%FD_PLAYER_RATES.length];
}

/* The stored record, or an empty one. Anything malformed is dropped row by row. */
function fdPlayerParse(raw){
  var out={rate:1,places:{},lists:{}}, parsed=null;
  try{ parsed=raw?JSON.parse(raw):null; }catch(_){ parsed=null; }
  if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)) return out;
  if(FD_PLAYER_RATES.indexOf(parsed.rate)>-1) out.rate=parsed.rate;
  var places=parsed.places;
  if(places&&typeof places==='object'&&!Array.isArray(places)){
    for(var src in places){
      if(!Object.prototype.hasOwnProperty.call(places,src)) continue;
      var row=places[src];
      if(row&&typeof row==='object'&&fdPlayerNum(row.t)>0) out.places[src]={t:row.t,at:fdPlayerNum(row.at)};
    }
  }
  var lists=parsed.lists;
  if(lists&&typeof lists==='object'&&!Array.isArray(lists)){
    for(var ref in lists) if(Object.prototype.hasOwnProperty.call(lists,ref)&&lists[ref]&&typeof lists[ref]==='string') out.lists[ref]=lists[ref];
  }
  return out;
}

/* Pure: the record after the learner stopped `src` at second t of d. A recording barely started or
   practically finished keeps no place. Past the cap the longest-untouched rows go first. */
function fdPlayerKeep(saved, src, t, d, nowMs){
  var next={rate:saved.rate,places:{},lists:saved.lists||{}}, k;
  for(k in saved.places) if(Object.prototype.hasOwnProperty.call(saved.places,k)&&k!==src) next.places[k]=saved.places[k];
  var at=fdPlayerNum(t), length=fdPlayerNum(d);
  if(src&&at>=FD_PLAYER_EDGE&&(!length||at<=length-FD_PLAYER_EDGE)) next.places[src]={t:Math.floor(at),at:nowMs};
  var keys=Object.keys(next.places);
  if(keys.length>FD_PLAYER_MAX){
    keys.sort(function(a,b){ return next.places[a].at-next.places[b].at; });
    while(keys.length>FD_PLAYER_MAX) delete next.places[keys.shift()];
  }
  return next;
}

/* Where `src` should start: a moment before the saved second, so the sentence makes sense. */
function fdPlayerPlace(saved, src){
  var row=saved&&saved.places&&Object.prototype.hasOwnProperty.call(saved.places,src)?saved.places[src]:null;
  return row?Math.max(0,row.t-3):0;
}

/* A week's list as recordings the bar can play. week: {page?, items} in playing order, each item a
   paper {name, src, secs} or a reading {ref, src, secs} (week_listening.py). nameOf(ref) is what the
   library calls that reading. The bar's title opens a reading's own page, and for a paper the week
   page that names it. */
function fdPlayerList(week, nameOf){
  var out=[];
  for(var i=0;i<week.items.length;i++){
    var row=week.items[i], reading=row.ref;
    out.push({src:row.src, title:reading?nameOf(reading):row.name, ref:reading||week.page||'',
      page:"This week's listening", narration:!!reading, by:reading?'AI narration':'AI-voiced paper summary',
      length:fdPlayerNum(row.secs)});
  }
  return out;
}

/* Which recording a week's list goes on from: the one it had reached, or the first. One that has
   since been taken off the list starts it again. */
function fdPlayerListAt(saved, week, list){
  var lists=saved&&saved.lists, src=lists&&Object.prototype.hasOwnProperty.call(lists,week)?lists[week]:'';
  for(var i=0;i<list.length;i++) if(list[i].src===src) return i;
  return 0;
}

/* The words on a week's button: what the list is, or where pressing it will go on. */
function fdPlayerListText(state, title, at, place, idle){
  if(state==='playing'||state==='loading') return 'Pause';
  if(!at&&!place) return idle;
  return 'Resume '+title+(place?' at '+fdPlayerClock(place):'');
}
function fdPlayerListIdle(list){
  var total=0;
  for(var i=0;i<list.length;i++) total+=list[i].length;
  return "This week's listening · "+Math.max(1,Math.round(total/60))+' min';
}

/* The questions on these recordings' papers, as a link into Spaced Review, or null when none of them
   has a quiz. quizzes: {recording number: [quiz id, how many questions]} (paper_questions.py). */
function fdPlayerAsk(list, quizzes){
  var ids=[], total=0, title='';
  for(var i=0;i<list.length;i++){
    var m=FD_PLAYER_NUMBER_RE.exec(list[i].src), number=m?m[1]||m[2]||m[3]:'';
    if(!number||!quizzes||!Object.prototype.hasOwnProperty.call(quizzes,number)) continue;
    ids.push(quizzes[number][0]); total+=quizzes[number][1]; title=list[i].title;
  }
  if(!ids.length) return null;
  var text=Math.min(total,FD_PLAYER_ASK_MAX)+' questions';
  return {href:'?tool=review.html&lane=landmark&deck='+ids.join(','), text:text,
    label:text+' on '+(ids.length>1?'these papers':title)};
}

/* What a list plays, in words: "Mood, Psychosis, then Suicide Risk". */
function fdPlayerThen(names){
  var last=names[names.length-1];
  return names.length===1?last:names.slice(0,-1).join(', ')+', then '+last;
}

/* What the narrations in a list say, to read instead of hear, folded: the script, then the paper's
   own sentences it rests on. words: {a narration's key: {said, from}} (paper_words.py). `named` puts
   the papers' names on the fold, where nothing above it says whose words these are. '' when none of
   the recordings has its words here. */
function fdPlayerWords(list, words, nameOf, named){
  var names=[], texts=[];
  /* Text is a string, a link [words, address], a page of the library [file]. */
  function source(parts){
    var html='', pages=0, lost=0;
    for(var i=0;i<parts.length;i++){
      var part=parts[i], name=part.length===1&&typeof part!=='string'?nameOf(part[0]):'';
      if(typeof part==='string') html+=fdEsc(part);
      else if(part.length===2) html+='<a href="'+fdEsc(part[1])+'" target="_blank" rel="noopener">'+fdEsc(part[0])+'</a>';
      else if(name===part[0]) lost++;
      else{ html+=' (<a href="?page='+encodeURIComponent(part[0])+'">'+fdEsc(name)+'</a>)'; pages++; }
    }
    return lost&&!pages?'':'<li>'+html+'</li>';
  }
  for(var i=0;i<list.length;i++){
    var m=FD_PLAYER_NUMBER_RE.exec(list[i].src), key=m&&m[3];
    if(!key||!words||!Object.prototype.hasOwnProperty.call(words,key)) continue;
    var said='', from='', w=words[key], n;
    for(n=0;n<w.said.length;n++) said+='<p>'+fdEsc(w.said[n])+'</p>';
    for(n=0;n<w.from.length;n++) from+=source(w.from[n]);
    names.push(list[i].title);
    texts.push(said+'<p><strong>Where it comes from</strong></p><ul>'+from+'</ul>');
  }
  if(!names.length) return '';
  var label='Read the words: '+fdEsc(fdPlayerThen(names));
  if(names.length>1) for(i=0;i<names.length;i++) texts[i]='<p><strong>'+fdEsc(names[i])+'</strong></p>'+texts[i];
  return '<details class="fd-words"><summary'+(named?'>'+label:' aria-label="'+label+'">Read the words')+'</summary>'+
    '<div class="fd-words__body">'+texts.join('')+'</div></details>';
}

/* "This week's listening" as a block: its button, and a line that names what it plays, in order, and
   the questions to try afterwards (ask, from fdPlayerAsk, when its papers have any), then its papers'
   words (fdPlayerWords). */
function fdPlayerListHtml(list, button, ask, words){
  var names=[], one=list.length===1;
  for(var i=0;i<list.length;i++){
    var name=fdEsc(list[i].title);
    names.push(list[i].narration?'<a href="?page='+encodeURIComponent(list[i].ref)+'">'+name+'</a>':name);
  }
  var order=(one?'':'In order: ')+fdPlayerThen(names);
  return '<section class="fd-weekly" aria-label="This week\'s listening">'+button+
    '<p class="fd-weekly__note">'+order+'. '+
    (ask?'Afterwards: <a href="'+fdEsc(ask.href)+'">'+fdEsc(ask.label)+'</a>. ':'')+(one?'An AI voice; the written version is':'AI voices; the written versions are')+' the reference.</p>'+(words||'')+'</section>';
}

/* The pages a practice session sent the learner back to that have a narration here, once each, in the
   receipt's own order: recordings the bar can play. refs: the pages its rows name. voiceOf(ref) gives
   {src, minutes}. Whole minutes are all the site knows before a file has answered, so they stay out
   of `length`, which the bar would show as the exact time. */
function fdPlayerMissed(refs, nameOf, voiceOf){
  var out=[], seen={};
  for(var i=0;i<refs.length;i++){
    var ref=refs[i], voice=ref&&voiceOf(ref);
    if(!voice||!voice.src||seen[voice.src]) continue;
    seen[voice.src]=true;
    out.push({src:voice.src, title:nameOf(ref), ref:ref, page:'Worth a second look', narration:true,
      by:'AI narration', length:0, minutes:Math.max(1,fdPlayerNum(voice.minutes))});
  }
  return out;
}
/* The words on its button, and under it: which pages, in what order. */
function fdPlayerMissedIdle(list){
  var total=0;
  for(var i=0;i<list.length;i++) total+=list[i].minutes;
  return 'Hear '+(list.length===1?list[0].title:list.length+' of these pages')+' · '+total+' min';
}
function fdPlayerMissedNote(list){
  var names=[];
  for(var i=0;i<list.length;i++) names.push(list[i].title);
  return (names.length===1?'':fdPlayerThen(names)+'. ')+'An AI voice; the written version is the reference.';
}

/* The "Suggested reading" line of a week's own page, which the block answers, or null. */
function fdPlayerReadingLine(root){
  var leads=root.querySelectorAll('p > strong:first-child');
  for(var i=0;i<leads.length;i++) if(/^\s*Suggested reading:/.test(leads[i].textContent||'')) return leads[i].parentNode;
  return null;
}

/* What the bar calls a recording, read from the native player it replaces and the words beside it.
   Returns null for anything that is not one of the library's own recordings. */
function fdPlayerTrack(audio, ctx){
  if(!audio||typeof audio.getAttribute!=='function') return null;
  var src=audio.getAttribute('src')||'', c=ctx||{};
  var narration=!!(audio.classList&&audio.classList.contains('fd-listen__audio'));
  if(!src||(!narration&&!FD_PLAYER_PAPER_RE.test(src))) return null;
  var parent=audio.parentNode, strong=parent&&parent.querySelector?parent.querySelector('strong'):null;
  var beside=strong?String(strong.textContent||'').replace(/\s+/g,' ').replace(/^ | $/g,''):'';
  var label=String(audio.getAttribute('aria-label')||'').replace(/^Landmark brief:\s*/,'');
  var title=narration?(c.title||''):(label||beside);
  if(!title) title=c.title||'Recording';
  var around=parent&&!narration?String(parent.textContent||''):'';
  return {src:src, title:title, ref:c.ref||'', page:narration?'':(c.title||''), narration:narration,
    by:narration?'AI narration':'AI-voiced paper summary',
    length:narration?0:fdPlayerSeconds(around)};
}

/* The recording to offer beside a link to a reading, or null when this site has none of it. The page
   only names the reading: which file that is comes from voiceOf(ref), the site's own list of its
   narrations. nameOf(ref) is what the site calls the reading, so a recording has one name wherever
   it starts. */
function fdPlayerReading(link, nameOf, voiceOf){
  var page=/[?&]page=([^&#]+)/.exec(link.getAttribute('href')||''), ref=page?decodeURIComponent(page[1]):'';
  var voice=ref&&voiceOf(ref);
  if(!voice||!voice.src) return null;
  return {src:voice.src, title:nameOf(ref), ref:ref, page:'', narration:true, by:'AI narration',
    length:fdPlayerSeconds(link.parentNode.textContent)};
}

/* The words on a Play button for a recording in a given state. `idle` is what the button beside a
   page's title says before anything has played ("Listen · 8 min"). */
function fdPlayerButtonText(state, place, idle){
  if(state==='playing'||state==='loading') return 'Pause';
  if(!place) return idle||'Play';
  return idle?'Resume · '+fdPlayerClock(place):'Resume at '+fdPlayerClock(place);
}

function fdPlayerIcon(name){ return typeof fdIcon==='function'?fdIcon(name,{size:'md'}):''; }

function fdPlayerButtonHtml(text){
  return fdPlayerIcon(text==='Pause'?'pause':'play')+'<span>'+fdEsc(text)+'</span>';
}

/* The bar. Built once per page load, then only patched, so the <audio> in it is never replaced.
   Source order is the wide, one-row order, where a keyboard meets it; on a phone the grid puts the
   panel on a second row behind the "Player controls" button. */
function fdPlayerMarkup(){
  return '<section class="fd-player" aria-label="Listening">'+
    '<audio class="fd-player__audio" preload="none"></audio>'+
    '<button type="button" class="fd-player__btn fd-player__btn--main" data-player="toggle" aria-label="Play">'+fdPlayerIcon('play')+'</button>'+
    '<div class="fd-player__text">'+
      '<button type="button" class="fd-player__title" data-player="page"></button>'+
      '<span class="fd-player__meta"><span class="fd-player__time" data-player-time></span>'+
        '<span class="fd-player__part" data-player-part></span>'+
        '<span class="fd-player__note" data-player-note role="status"></span>'+
        '<span class="fd-player__voice" data-player-voice></span></span>'+
    '</div>'+
    '<button type="button" class="fd-player__btn fd-player__more" data-player="more" aria-expanded="false" aria-controls="fdPlayerPanel" aria-label="Player controls">'+fdPlayerIcon('chevron-down')+'</button>'+
    '<div class="fd-player__panel" id="fdPlayerPanel">'+
      '<button type="button" class="fd-player__btn" data-player="back" aria-label="Back '+FD_PLAYER_BACK+' seconds">−'+FD_PLAYER_BACK+'</button>'+
      '<input type="range" class="fd-player__seek" data-player-seek min="0" max="0" step="1" value="0" aria-label="Position in the recording">'+
      '<button type="button" class="fd-player__btn" data-player="ahead" aria-label="Ahead '+FD_PLAYER_AHEAD+' seconds">+'+FD_PLAYER_AHEAD+'</button>'+
      '<button type="button" class="fd-player__btn" data-player="rate"></button>'+
      '<button type="button" class="fd-player__btn" data-player="next" hidden>Next</button>'+
    '</div>'+
    '<a class="fd-player__ask" data-player="ask" hidden></a>'+
    '<button type="button" class="fd-player__btn fd-player__close" data-player="close" aria-label="Close the player">'+fdPlayerIcon('x')+'</button>'+
  '</section>';
}

/* The device store, or null: reading the property itself throws when site storage is blocked. */
function fdPlayerStore(win){
  try{ return win&&win.localStorage?win.localStorage:null; }catch(_){ return null; }
}

/* The DOM half. opts: {document, window, mount, open(ref), nameOf(ref), voiceOf(ref), page?(), weeks?,
   quizzes?, words?, store?, now?()}: page() is the page that is open, weeks the lists by week number,
   quizzes the papers' questions (fdPlayerAsk), words what their narrations say (fdPlayerWords),
   nameOf(ref) a page's name, voiceOf(ref) its narration {src}, when it has one.
   Returns {enhance(root,ctx), weekHtml(number), playWeek(number), watch(frame), giveWay(),
   forget()}, or null with nothing to mount on. */
function fdPlayerInstall(opts){
  var o=opts||{}, doc=o.document, win=o.window||{}, mount=o.mount;
  if(!doc||!mount) return null;
  var store=o.store===undefined?fdPlayerStore(win):o.store;
  var clock=typeof o.now==='function'?o.now:function(){ return Date.now(); };
  var saved=fdPlayerParse(readStore()), track=null, state='idle', ui=null, startAt=-1, savedAt=0, tracks={}, wanted='', holds=null, heard=0, loose=[];
  /* weeks: each week's list, {name, page, list, idle, ask, words}, by its number, and beside them what a
     practice session missed, by its recordings. queue: the one the bar is playing, {week, list, at},
     or null for a recording on its own. missed: the button for that last kind on the tool that is
     open, {key, button}, or null. */
  var weeks={}, queue=null, missed=null, n, rows;
  for(n in o.weeks||{}) if(Object.prototype.hasOwnProperty.call(o.weeks,n)){
    rows=fdPlayerList(o.weeks[n],o.nameOf);
    weeks[n]={name:"This week's listening",page:o.weeks[n].page||'',list:rows,idle:fdPlayerListIdle(rows),ask:fdPlayerAsk(rows,o.quizzes),
      words:fdPlayerWords(rows,o.words,o.nameOf,true)};
  }

  function readStore(){ try{ return store?store.getItem(FD_PLAYER_KEY):null; }catch(_){ return null; } }
  function writeStore(){ try{ if(store) store.setItem(FD_PLAYER_KEY,JSON.stringify(saved)); }catch(_){} }
  /* Another tab may have moved a different recording on: fold its rows in before writing ours. */
  function keep(t){
    if(!track) return;
    var disk=fdPlayerParse(readStore());
    saved=fdPlayerKeep({rate:saved.rate,places:disk.places,lists:disk.lists},track.src,t,length(),clock());
    /* Only a week comes back with the same list: what a session missed is not looked for again. */
    if(queue&&!weeks[queue.week].once){
      if(state==='ended'&&!following()) delete saved.lists[queue.week]; else saved.lists[queue.week]=track.src;
    }
    savedAt=clock();
    writeStore();
  }

  function length(){ var d=ui?ui.audio.duration:0; return isFinite(d)&&d>0?d:(track?fdPlayerNum(track.length):0); }
  /* Before the file has answered, the place is where it will start, not zero. */
  function position(){ return ui?(startAt<0?fdPlayerNum(ui.audio.currentTime):startAt):0; }
  function each(list,fn){ for(var i=0;i<list.length;i++) fn(list[i]); }
  function busy(){ return state==='playing'||state==='loading'; }
  /* The recording after this one in the week's list, or null. */
  function following(){ return queue&&queue.list[queue.at+1]||null; }
  /* The questions to offer now: on what has just finished, when nothing follows it. */
  function toAsk(){
    if(state!=='ended'||following()) return null;
    return queue?weeks[queue.week].ask:fdPlayerAsk([track],o.quizzes);
  }

  function build(){
    if(ui) return;
    mount.innerHTML=fdPlayerMarkup();
    var q=function(sel){ return mount.querySelector(sel); };
    ui={root:q('.fd-player'),audio:q('audio'),toggle:q('[data-player="toggle"]'),title:q('[data-player="page"]'),
      time:q('[data-player-time]'),note:q('[data-player-note]'),more:q('[data-player="more"]'),
      seek:q('[data-player-seek]'),rate:q('[data-player="rate"]'),part:q('[data-player-part]'),next:q('[data-player="next"]'),
      ask:q('[data-player="ask"]'),voice:q('[data-player-voice]')};
    ui.root.addEventListener('click',onClick);
    ui.seek.addEventListener('input',function(){ jump(+ui.seek.value); });
    var a=ui.audio;
    a.addEventListener('loadedmetadata',function(){ settle(); paint(); });
    a.addEventListener('canplay',settle);
    a.addEventListener('playing',function(){ settle(); set('playing'); });
    a.addEventListener('waiting',function(){ if(!a.paused) set('loading'); });
    a.addEventListener('pause',function(){ if(a.ended||state==='error'||state==='idle') return; keep(position()); set('paused'); });
    /* The next part starts here and now: a phone with its screen locked allows play() only while it
       is still handling the end of the last one. */
    a.addEventListener('ended',function(){ state='ended'; keep(0); if(!goOn()) paint(); });
    a.addEventListener('error',function(){ if(track&&a.getAttribute('src')) set('error'); });
    a.addEventListener('durationchange',paint);
    a.addEventListener('timeupdate',function(){
      var now=a.currentTime, moved=now-heard;
      heard=now;
      settle();
      /* Two seconds of sound and still nowhere to move to: go on from here. */
      if(startAt>=0&&now>2) startAt=-1;
      if(startAt>=0) return;
      /* After a jump WebKit can say "waiting" and never "playing" again. A clock that moves is playing. */
      if(state==='loading'&&!a.paused&&!a.seeking&&moved>0&&moved<2) set('playing');
      paintTime();
      if(state==='playing'&&clock()-savedAt>5000) keep(position());
    });
  }

  /* Safari drops a move made before it knows what it can move within, and that can come after the
     metadata, so a move waits here until the range reaches it, and is then made once. */
  function settle(){
    var a=ui&&ui.audio, range=a&&a.seekable;
    if(startAt<0||!range||a.readyState<1||!range.length||range.end(range.length-1)<startAt-1) return;
    var at=startAt; startAt=-1;
    try{ a.currentTime=at; }catch(_){}
  }

  function set(next){ state=next; paint(); }

  function paint(){
    if(!ui||!track) return;
    ui.root.setAttribute('data-state',state);
    ui.toggle.innerHTML=fdPlayerIcon(busy()?'pause':'play');
    ui.toggle.setAttribute('aria-label',busy()?'Pause':'Play');
    ui.title.textContent=track.title;
    if(track.ref) ui.title.setAttribute('aria-label',track.title+', open the page');
    else ui.title.removeAttribute('aria-label');
    ui.title.disabled=!track.ref;
    ui.rate.textContent=fdPlayerRateLabel(saved.rate);
    ui.rate.setAttribute('aria-label','Speed '+fdPlayerRateLabel(saved.rate)+', change speed');
    var after=following();
    ui.next.hidden=!after;
    if(after) ui.next.setAttribute('aria-label','Next: '+after.title);
    var ask=toAsk();
    ui.ask.hidden=!ask;
    if(ask){ ui.ask.href=ask.href; ui.ask.textContent=ask.text; ui.ask.setAttribute('aria-label',ask.label); }
    ui.part.textContent=queue&&queue.list.length>1&&state!=='error'&&!ask?'Part '+(queue.at+1)+' of '+queue.list.length:'';
    var note='';
    if(state==='loading') note='Loading';
    else if(state==='ended') note='Finished';
    else if(state==='error') note=win.navigator&&win.navigator.onLine===false
      ?'No connection. Press Play to try again.':'Did not load. Press Play to try again.';
    if(ui.note.textContent!==note) ui.note.textContent=note;
    ui.voice.textContent=state!=='error'&&/^AI\b/.test(track.by)?'AI voice':'';
    paintTime();
    sync();
  }

  function paintTime(){
    var d=length(), t=state==='ended'?d:position();
    ui.time.textContent=state==='error'?'':fdPlayerClock(t)+(d?' of '+fdPlayerClock(d):'');
    ui.seek.max=String(Math.floor(d)); ui.seek.disabled=!d;
    ui.seek.value=String(Math.floor(t));
    ui.seek.setAttribute('aria-valuetext',fdPlayerSpoken(t)+(d?' of '+fdPlayerSpoken(d):''));
    ui.root.style.setProperty('--fd-player-at',(d?Math.min(100,100*t/d):0).toFixed(2)+'%');
    tellSystem(t,d);
  }

  /* Lock screen, headphones, car: the browser's media session. Absent in older browsers. The bar
     holds it from the moment it plays until it closes or another voice starts. From then on those
     buttons belong to the other voice, and must not reach this recording. */
  function session(){ return win.navigator&&win.navigator.mediaSession||null; }
  function tellSystem(t,d){
    var ms=session();
    if(!ms||!holds) return;
    try{
      ms.playbackState=busy()?'playing':'paused';
      if(d&&ms.setPositionState) ms.setPositionState({duration:d,playbackRate:saved.rate,position:Math.min(t,d)});
    }catch(_){}
  }
  function claimSystem(){
    var ms=session();
    if(!ms||holds===track) return;
    holds=track;
    try{
      if(typeof win.MediaMetadata==='function') ms.metadata=new win.MediaMetadata({title:track.title,artist:track.by,
        album:track.page,artwork:[{src:'icon-192.png',sizes:'192x192',type:'image/png'},{src:'icon-512.png',sizes:'512x512',type:'image/png'}]});
    }catch(_){}
    var does={play:play,pause:pause,stop:close,
      seekbackward:function(e){ jump(position()-((e&&e.seekOffset)||FD_PLAYER_BACK)); },
      seekforward:function(e){ jump(position()+((e&&e.seekOffset)||FD_PLAYER_AHEAD)); },
      seekto:function(e){ if(e&&typeof e.seekTime==='number') jump(e.seekTime); }};
    each(FD_PLAYER_ACTIONS,function(name){ try{ ms.setActionHandler(name,does[name]); }catch(_){} });
  }
  function releaseSystem(){
    var ms=session();
    if(!ms||!holds) return;
    holds=null;
    try{ ms.metadata=null; ms.playbackState='none'; if(ms.setPositionState) ms.setPositionState(); }catch(_){}
    each(FD_PLAYER_ACTIONS,function(name){ try{ ms.setActionHandler(name,null); }catch(_){} });
  }

  /* One voice at a time: every other sound on the page, and inside an open tool, stops. */
  function quiet(m){ if(m!==(ui&&ui.audio)&&m.paused===false) try{ m.pause(); }catch(_){} }
  function hushOthers(){
    each(doc.querySelectorAll('audio,video'),quiet);
    each(doc.querySelectorAll('iframe'),function(frame){
      try{ if(frame.contentDocument) each(frame.contentDocument.querySelectorAll('audio,video'),quiet); }catch(_){}
    });
    each(loose,quiet);
  }

  /* While a Safety sheet is open the shell makes this mount inert and stops every sound, and it stays
     stopped. That puts the bar out of reach, but not the lock screen or the button on a headphone. */
  function stilled(){ return mount.hasAttribute('inert'); }

  function play(){
    if(!track||!ui||stilled()) return;
    var a=ui.audio;
    hushOthers();
    claimSystem();
    if(state==='error'){ if(startAt<0) startAt=placeOf(track.src); a.load(); }
    a.defaultPlaybackRate=saved.rate; a.playbackRate=saved.rate;
    set('loading');
    var going=a.play();
    /* AbortError is this module changing its mind (a new recording, a pause); anything else that
       stops play leaves the bar offering Play again rather than claiming to load for ever. */
    if(going&&going.catch) going.catch(function(err){
      if(state==='loading'&&a.paused&&!(err&&err.name==='AbortError')) set(a.error?'error':'paused');
    });
  }
  function pause(){ if(ui&&track&&!ui.audio.paused) ui.audio.pause(); }
  /* Another voice has the floor: stop, and leave the lock screen to it. */
  function giveWay(){ pause(); releaseSystem(); }

  /* The saved place as a move to make, or -1 for none: a recording never played starts by itself. */
  function placeOf(src){ return fdPlayerPlace(saved,src)||-1; }

  function jump(to){
    if(!ui||!track) return;
    var d=length(), t=Math.max(0,d?Math.min(to,d):to);
    startAt=t; settle();
    if(state==='ended'&&t<d) state='paused';
    paint();
  }

  function toggle(){ if(busy()) pause(); else play(); }

  /* Load a recording and play it: on its own, or as one part of a week's list. */
  function begin(next,list){
    build();
    if(track&&state!=='ended') keep(position());
    state='idle';
    queue=list||null; track=next; startAt=placeOf(next.src); savedAt=clock();
    mount.hidden=false;
    ui.audio.setAttribute('src',next.src);
    play();
  }
  function start(next){ if(track&&track.src===next.src&&state!=='idle') toggle(); else begin(next); }

  /* On to the next part of the list, when there is one. */
  function goOn(){
    var next=following();
    if(next) begin(next,{week:queue.week,list:queue.list,at:queue.at+1});
    return !!next;
  }

  /* A week's button: play its list from where it stopped, or pause it. The button is redrawn with
     the screen it stands on, so the page's own click handler (fdAuxClick) calls this. */
  function playWeek(number){
    if(track&&queue&&queue.week===number&&state!=='ended'){ toggle(); return; }
    var list=weeks[number].list, at=fdPlayerListAt(saved,number,list), next={week:number,list:list,at:at};
    /* That recording is already playing, from its own button: carry on, with the rest to follow. */
    if(track&&track.src===list[at].src&&busy()){ queue=next; keep(position()); paint(); return; }
    begin(list[at],next);
  }

  function close(){
    if(!ui||!track) return;
    var home=buttonFor(track.src)||doc.getElementById('content'), held=mount.contains(doc.activeElement);
    if(state!=='ended'&&state!=='error') keep(position());
    state='idle'; ui.audio.pause();
    ui.audio.removeAttribute('src'); ui.audio.load();
    track=null; queue=null; startAt=-1;
    mount.hidden=true;
    releaseSystem();
    sync();
    /* A keyboard user who closed the bar goes back to the button that opened it, when it is here. */
    if(held&&home&&home.focus) home.focus({preventScroll:true});
  }

  /* "Clear this device" (fd_wire.js): stop, and write nothing more. The page reloads next, and its
     pagehide would otherwise put the place straight back. */
  function forget(){ store=null; saved=fdPlayerParse(null); close(); }

  function onClick(event){
    var button=event.target&&event.target.closest?event.target.closest('[data-player]'):null;
    if(!button||!track) return;
    var what=button.getAttribute('data-player');
    if(what==='toggle') toggle();
    else if(what==='next') goOn();
    else if(what==='back') jump(position()-FD_PLAYER_BACK);
    else if(what==='ahead') jump(position()+FD_PLAYER_AHEAD);
    /* A finished recording has nothing left to control. The link itself is fdAuxClick's to open. */
    else if(what==='close'||what==='ask') close();
    else if(what==='page') visit();
    else if(what==='more'){
      var open=!ui.root.classList.contains('is-open');
      ui.root.classList.toggle('is-open',open);
      ui.more.setAttribute('aria-expanded',String(open));
    }
    else if(what==='rate'){
      saved.rate=fdPlayerNextRate(saved.rate);
      ui.audio.defaultPlaybackRate=saved.rate; ui.audio.playbackRate=saved.rate;
      keep(state==='ended'?0:position());
      paint();
    }
  }

  /* The button for `src` on the screen that is open now, or null: the week's own while the bar is
     playing that week's list. */
  function buttonFor(src){
    var found=queue?doc.querySelector('[data-player-week="'+queue.week+'"]'):null;
    each(doc.querySelectorAll('[data-player-src]'),function(b){ if(!found&&b.getAttribute('data-player-src')===src) found=b; });
    return found;
  }
  /* A reading's folded section opens by its own toggle, which also keeps what the toggle says right. */
  function reveal(button){
    for(var n=button.parentNode;n&&n!==doc;n=n.parentNode) if(n.tagName==='DETAILS') n.open=true;
    var folded=button.closest('.sec-c:not(.open)');
    if(folded) folded.querySelector('.sec-h button').click();
    if(button.scrollIntoView) button.scrollIntoView({block:'center'});
    button.focus({preventScroll:true});
  }

  /* The bar's title leads back to what is playing: to its button when its page is open, otherwise to
     that page. A paper is one of many on its page, so its button is where that visit lands; a
     narration speaks for the whole page, which opens wherever the reader keeps its place. */
  function visit(){
    var button=buttonFor(track.src), open=typeof o.page==='function'?o.page():track.ref;
    if(button&&(!track.ref||track.ref===open)){ reveal(button); return; }
    if(!track.ref||typeof o.open!=='function') return;
    wanted=track.narration?'':track.src;
    o.open(track.ref);
  }

  /* What a week's button says now. */
  function weekWords(number){
    var week=weeks[number], on=!!(track&&queue&&queue.week===number&&state!=='ended');
    var at=on?queue.at:fdPlayerListAt(saved,number,week.list), next=week.list[at];
    var text=fdPlayerListText(on?state:'idle',next.title,at,
      on?(state==='paused'?position():0):fdPlayerPlace(saved,next.src),week.idle);
    return {text:text,label:text===week.idle?text:text+': '+week.name};
  }
  function weekButton(number){
    var words=weekWords(number);
    return '<button type="button" class="fd-playbtn'+(words.text==='Pause'?' is-playing':'')+'" data-player-week="'+fdEsc(number)+
      '" data-player-text="'+fdEsc(words.text)+'" aria-label="'+fdEsc(words.label)+'">'+fdPlayerButtonHtml(words.text)+'</button>';
  }

  /* A week's block, as text for a screen to draw, or '' for a week with nothing recorded. */
  function weekHtml(number){
    var key=String(number);
    return Object.prototype.hasOwnProperty.call(weeks,key)?fdPlayerListHtml(weeks[key].list,weekButton(key),weeks[key].ask,weeks[key].words):'';
  }

  /* On the week's own page the block goes under the reading line it answers. */
  function placeWeek(root,ref){
    for(var number in weeks) if(ref&&weeks[number].page===ref){
      var line=fdPlayerReadingLine(root);
      if(line) line.insertAdjacentHTML('afterend',weekHtml(number));
      return !!line;
    }
    return false;
  }

  /* Every Play button on the screen says what pressing it will do now. */
  function sync(){
    function say(button,text,label,html){
      if(button.getAttribute('data-player-text')===text) return;
      button.setAttribute('data-player-text',text);
      button.innerHTML=html||fdPlayerButtonHtml(text);
      button.setAttribute('aria-label',label);
      button.classList.toggle('is-playing',text==='Pause');
    }
    each(doc.querySelectorAll('[data-player-src]'),function(b){
      var src=b.getAttribute('data-player-src'), mine=!!(track&&track.src===src), known=tracks[src];
      var text=fdPlayerButtonText(mine?state:'idle',mine?(state==='paused'?position():0):fdPlayerPlace(saved,src),
        b.getAttribute('data-player-idle'));
      say(b,text,text+': '+(known?known.title:'recording'));
    });
    each(doc.querySelectorAll('[data-player-week]'),function(b){
      var words=weekWords(b.getAttribute('data-player-week'));
      say(b,words.text,words.label);
    });
    /* Words alone in a tool's page: the shell's icons are drawn from a sheet it does not have. */
    if(missed){ var now=weekWords(missed.key); say(missed.button,now.text,now.label,fdEsc(now.text)); }
  }

  function makeButton(next, idle){
    var button=doc.createElement('button');
    button.type='button'; button.className='fd-playbtn'+(idle?' fd-playbtn--head':'');
    button.setAttribute('data-player-src',next.src);
    if(idle) button.setAttribute('data-player-idle',idle);
    button.addEventListener('click',function(){ start(next); });
    return button;
  }
  /* The link beside a paper's Play button. */
  function makeAsk(ask){
    var link=doc.createElement('a');
    link.className='fd-playask'; link.href=ask.href; link.textContent=ask.text;
    link.setAttribute('aria-label',ask.label);
    return link;
  }

  /* Swap the native players under `root` for Play buttons, put one beside each link marked
     data-narration, and on a week's own page add its list.
     ctx: {ref, title, minutes} of the page (minutes: how long its narration runs, when it has one).
     Returns how many buttons it made. */
  function enhance(root,ctx){
    var done=0, seek=wanted;
    wanted='';
    if(!root||!root.querySelectorAll) return done;
    if(placeWeek(root,ctx&&ctx.ref)) done++;
    each(root.querySelectorAll('audio[controls][src]'),function(native){
      var next=fdPlayerTrack(native,ctx);
      if(!next||!native.parentNode) return;
      tracks[next.src]=next;
      if(track&&track.src===next.src&&!queue){ track.title=next.title; track.ref=next.ref; }
      var button=makeButton(next,''), before=native.previousElementSibling;
      native.parentNode.replaceChild(button,native);
      /* On a phone every Play button starts its own line, whatever the length of the title before it. */
      if(before&&before.tagName!=='BR'&&!next.narration){
        var br=doc.createElement('br');
        br.className='fd-playbtn__br';
        button.parentNode.insertBefore(br,button);
      }
      var ask=next.narration?null:fdPlayerAsk([next],o.quizzes);
      if(ask) button.parentNode.insertBefore(makeAsk(ask),button.nextSibling);
      if(!next.narration) button.parentNode.insertAdjacentHTML('afterend',fdPlayerWords([next],o.words,o.nameOf));
      if(next.narration){
        var line=root.querySelector('.fd-article__head'), min=fdPlayerNum(ctx&&ctx.minutes);
        if(line) line.appendChild(makeButton(next,'Listen'+(min?' · '+min+' min':'')));
      }
      done++;
    });
    each(root.querySelectorAll('a[data-narration]'),function(link){
      var next=fdPlayerReading(link,o.nameOf,o.voiceOf);
      if(!next) return;
      tracks[next.src]=next;
      link.parentNode.appendChild(doc.createElement('br'));
      link.parentNode.appendChild(makeButton(next,''));
      done++;
    });
    if(done) sync();
    /* Two frames: after the reader has restored its own saved place, so the recording asked for wins. */
    var target=seek&&buttonFor(seek), frame=win.requestAnimationFrame;
    if(target&&frame) frame.call(win,function(){ frame.call(win,function(){ if(doc.documentElement.contains(target)) reveal(target); }); });
    return done;
  }

  /* The last row of a receipt's "Worth a second look": the pages above it that can be heard. It wears
     the receipt's own classes, so it looks like the rows it stands under in either theme. */
  function offerMissed(tool){
    var receipt=tool.querySelector('.cw-receipt'), rows=receipt?receipt.querySelectorAll('.cw-receipt__item'):[], refs=[];
    if(!rows.length||receipt.querySelector('[data-player-missed]')) return;
    each(receipt.querySelectorAll('.cw-receipt__item [data-cw-receipt-ref]'),function(a){ refs.push(a.getAttribute('data-cw-receipt-ref')); });
    var list=fdPlayerMissed(refs,o.nameOf,o.voiceOf), key=[], row=tool.createElement('div'), last=rows[rows.length-1];
    if(!list.length) return;
    each(list,function(next){ key.push(next.src); });
    key=key.join(' ');
    weeks[key]={name:'Worth a second look',page:'',list:list,idle:fdPlayerMissedIdle(list),ask:null,once:true};
    row.className='cw-receipt__item';
    row.innerHTML='<span class="cw-receipt__tag">Listen</span><span style="flex:1;min-width:0">'+
      '<button type="button" class="cw-receipt__btn" data-player-missed></button>'+
      '<span class="cw-receipt__note">'+fdEsc(fdPlayerMissedNote(list))+'</span></span>';
    last.parentNode.insertBefore(row,last.nextSibling);
    missed={key:key,button:row.querySelector('button')};
    missed.button.addEventListener('click',function(){ playWeek(key); });
    sync();
  }

  /* A tool with its own sound: starting it stops the bar, like any other voice on the page.
     A tool can also play a sound it never puts on its page, as Canon Quiz does with
     new Audio(file).play(). The document hears nothing from that one and no selector finds it, so
     play() itself is watched in the tool's window, and what it starts is kept in `loose`: for the
     bar to stop, and for Safety, whose cw-pause that tool does not act on. A live voice (srcObject)
     stops the bar too but is never stopped from here: nothing in the Interview Room would start it
     again. */
  function watch(frame){
    if(!frame||!frame.addEventListener) return;
    frame.addEventListener('load',function(){
      loose=[]; missed=null;
      try{
        /* A tool draws its receipt when a session ends, and a new one after the next session. */
        var page=frame.contentDocument;
        new win.MutationObserver(function(){ offerMissed(page); }).observe(page.body,{childList:true,subtree:true});
        offerMissed(page);
      }catch(_){}
      try{
        frame.contentDocument.addEventListener('play',giveWay,true);
        var tool=frame.contentWindow, media=tool.HTMLMediaElement.prototype, real=media.play;
        media.play=function(){
          var sound=this;
          if(!sound.isConnected){
            loose=loose.filter(function(other){ return other!==sound&&!other.paused; });
            if(!sound.srcObject) loose.push(sound);
            giveWay();
          }
          return real.apply(sound,arguments);
        };
        tool.addEventListener('message',function(event){
          if(event.data&&event.data.type==='cw-pause') each(loose,quiet);
        });
      }catch(_){}
    });
  }

  /* Media events do not bubble but they are captured: any other voice on the page wins, and a phone
     that restarts this one by itself while Safety is open is stopped again. */
  doc.addEventListener('play',function(event){
    if(ui&&event.target!==ui.audio) giveWay();
    else if(stilled()) pause();
  },true);
  if(win.addEventListener) win.addEventListener('pagehide',function(){ if(track&&state!=='ended'&&state!=='error') keep(position()); });

  return {enhance:enhance,weekHtml:weekHtml,playWeek:playWeek,watch:watch,giveWay:giveWay,forget:forget};
}
