/* The listening player: one recording at a time, in a bar that stays while the learner moves around.

   Before this module every recording was its own native <audio> inside the page that carried it, so
   opening another page stopped the sound, coming back started it again from 0:00, two recordings
   could talk over each other, and the phone's lock screen showed nothing to press.

   WHAT IT TAKES OVER: the library's own recordings only -- the landmark paper overviews
   (audio/NN_LM_...), the landmark briefs on the week pages (audio_oe/OE-...) and the Reader's
   "Listen" narration (.fd-listen__audio). Each native player on a mounted reading becomes one Play
   button that drives the shared bar. The voices inside teaching cases keep their own controls: a
   case clip belongs to the exact line it sits beside. Starting any of them still pauses the bar.

   A page with a narration also gets a small Listen button above its title: on the status line, or on
   a phone in the back link's row. On the pages that carry the crisis block the Listen box sits under
   the whole reading (nothing may come between a learner and the contacts), which on a phone is
   several screens down; the button adds no height, so the contacts stay exactly where they were.

   WHERE IT LIVES: #fdPlayerMount, a sibling of #content, because #content is replaced on every
   route. The one <audio> element is attached there (never detached), so the safety drawer's
   fdPauseMedia(document) finds it and stops it like every other sound on the page.

   WHAT IT KEEPS on this device (cw_listen_v1): the chosen speed, and for each unfinished recording
   the second it stopped at. The key is the recording's own address, and a re-voiced narration has a
   new address, so a saved place can never point into different words. Nothing is sent or counted.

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
var FD_PLAYER_PAPER_RE=/^(?:audio\/\d+_LM_[^\/?#]+|audio_oe\/OE-\d+_[^\/?#]+)\.m4a$/;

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
  var out={rate:1,places:{}}, parsed=null;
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
  return out;
}

/* Pure: the record after the learner stopped `src` at second t of d. A recording barely started or
   practically finished keeps no place. Past the cap the longest-untouched rows go first. */
function fdPlayerKeep(saved, src, t, d, nowMs){
  var next={rate:saved.rate,places:{}}, k;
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
        '<span class="fd-player__note" data-player-note role="status"></span></span>'+
    '</div>'+
    '<button type="button" class="fd-player__btn fd-player__more" data-player="more" aria-expanded="false" aria-controls="fdPlayerPanel" aria-label="Player controls">'+fdPlayerIcon('chevron-down')+'</button>'+
    '<div class="fd-player__panel" id="fdPlayerPanel">'+
      '<button type="button" class="fd-player__btn" data-player="back" aria-label="Back '+FD_PLAYER_BACK+' seconds">−'+FD_PLAYER_BACK+'</button>'+
      '<input type="range" class="fd-player__seek" data-player-seek min="0" max="0" step="1" value="0" aria-label="Position in the recording">'+
      '<button type="button" class="fd-player__btn" data-player="ahead" aria-label="Ahead '+FD_PLAYER_AHEAD+' seconds">+'+FD_PLAYER_AHEAD+'</button>'+
      '<button type="button" class="fd-player__btn" data-player="rate"></button>'+
    '</div>'+
    '<button type="button" class="fd-player__btn fd-player__close" data-player="close" aria-label="Close the player">'+fdPlayerIcon('x')+'</button>'+
  '</section>';
}

/* The device store, or null: reading the property itself throws when site storage is blocked. */
function fdPlayerStore(win){
  try{ return win&&win.localStorage?win.localStorage:null; }catch(_){ return null; }
}

/* The DOM half. opts: {document, window, mount, open(ref), store?, now?()}.
   Returns {enhance(root,ctx), watch(frame), giveWay(), forget()}, or null with nothing to mount on. */
function fdPlayerInstall(opts){
  var o=opts||{}, doc=o.document, win=o.window||{}, mount=o.mount;
  if(!doc||!mount) return null;
  var store=o.store===undefined?fdPlayerStore(win):o.store;
  var clock=typeof o.now==='function'?o.now:function(){ return Date.now(); };
  var saved=fdPlayerParse(readStore()), track=null, state='idle', ui=null, startAt=-1, savedAt=0, tracks={}, wanted='', holds=null, heard=0, loose=[];

  function readStore(){ try{ return store?store.getItem(FD_PLAYER_KEY):null; }catch(_){ return null; } }
  function writeStore(){ try{ if(store) store.setItem(FD_PLAYER_KEY,JSON.stringify(saved)); }catch(_){} }
  /* Another tab may have moved a different recording on: fold its rows in before writing ours. */
  function keep(t){
    if(!track) return;
    var disk=fdPlayerParse(readStore());
    saved=fdPlayerKeep({rate:saved.rate,places:disk.places},track.src,t,length(),clock());
    savedAt=clock();
    writeStore();
  }

  function length(){ var d=ui?ui.audio.duration:0; return isFinite(d)&&d>0?d:(track?fdPlayerNum(track.length):0); }
  /* Before the file has answered, the place is where it will start, not zero. */
  function position(){ return ui?(startAt<0?fdPlayerNum(ui.audio.currentTime):startAt):0; }
  function each(list,fn){ for(var i=0;i<list.length;i++) fn(list[i]); }

  function build(){
    if(ui) return;
    mount.innerHTML=fdPlayerMarkup();
    var q=function(sel){ return mount.querySelector(sel); };
    ui={root:q('.fd-player'),audio:q('audio'),toggle:q('[data-player="toggle"]'),title:q('[data-player="page"]'),
      time:q('[data-player-time]'),note:q('[data-player-note]'),more:q('[data-player="more"]'),
      seek:q('[data-player-seek]'),rate:q('[data-player="rate"]')};
    ui.root.addEventListener('click',onClick);
    ui.seek.addEventListener('input',function(){ jump(+ui.seek.value); });
    var a=ui.audio;
    a.addEventListener('loadedmetadata',function(){ settle(); paint(); });
    a.addEventListener('canplay',settle);
    a.addEventListener('playing',function(){ settle(); set('playing'); });
    a.addEventListener('waiting',function(){ if(!a.paused) set('loading'); });
    a.addEventListener('pause',function(){ if(a.ended||state==='error'||state==='idle') return; keep(position()); set('paused'); });
    a.addEventListener('ended',function(){ keep(0); set('ended'); });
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
    var busy=state==='playing'||state==='loading';
    ui.root.setAttribute('data-state',state);
    ui.toggle.innerHTML=fdPlayerIcon(busy?'pause':'play');
    ui.toggle.setAttribute('aria-label',busy?'Pause':'Play');
    ui.title.textContent=track.title;
    if(track.ref) ui.title.setAttribute('aria-label',track.title+', open the page');
    else ui.title.removeAttribute('aria-label');
    ui.title.disabled=!track.ref;
    ui.rate.textContent=fdPlayerRateLabel(saved.rate);
    ui.rate.setAttribute('aria-label','Speed '+fdPlayerRateLabel(saved.rate)+', change speed');
    var note='';
    if(state==='loading') note='Loading';
    else if(state==='ended') note='Finished';
    else if(state==='error') note=win.navigator&&win.navigator.onLine===false
      ?'No connection. Press Play to try again.':'Did not load. Press Play to try again.';
    if(ui.note.textContent!==note) ui.note.textContent=note;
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
      ms.playbackState=state==='playing'||state==='loading'?'playing':'paused';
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

  function start(next){
    if(track&&track.src===next.src&&state!=='idle'){
      if(state==='playing'||state==='loading') pause(); else play();
      return;
    }
    build();
    if(track&&state!=='ended') keep(position());
    state='idle';
    track=next; startAt=placeOf(next.src); savedAt=clock();
    mount.hidden=false;
    ui.audio.setAttribute('src',next.src);
    play();
  }

  function close(){
    if(!ui||!track) return;
    var src=track.src, held=mount.contains(doc.activeElement);
    if(state!=='ended'&&state!=='error') keep(position());
    state='idle'; ui.audio.pause();
    ui.audio.removeAttribute('src'); ui.audio.load();
    track=null; startAt=-1;
    mount.hidden=true;
    releaseSystem();
    sync();
    /* A keyboard user who closed the bar goes back to the button that opened it, when it is here. */
    if(held){
      var home=buttonFor(src)||doc.getElementById('content');
      if(home&&home.focus) home.focus({preventScroll:true});
    }
  }

  /* "Clear this device" (fd_wire.js): stop, and write nothing more. The page reloads next, and its
     pagehide would otherwise put the place straight back. */
  function forget(){ store=null; saved=fdPlayerParse(null); close(); }

  function onClick(event){
    var button=event.target&&event.target.closest?event.target.closest('[data-player]'):null;
    if(!button||!track) return;
    var what=button.getAttribute('data-player');
    if(what==='toggle'){ if(state==='playing'||state==='loading') pause(); else play(); }
    else if(what==='back') jump(position()-FD_PLAYER_BACK);
    else if(what==='ahead') jump(position()+FD_PLAYER_AHEAD);
    else if(what==='close') close();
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

  /* The button for `src` on the page that is open now, or null. */
  function buttonFor(src){
    var found=null;
    each(doc.querySelectorAll('[data-player-src]'),function(b){ if(!found&&b.getAttribute('data-player-src')===src) found=b; });
    return found;
  }

  function reveal(button){
    for(var n=button.parentNode;n&&n!==doc;n=n.parentNode) if(n.tagName==='DETAILS') n.open=true;
    if(button.scrollIntoView) button.scrollIntoView({block:'center'});
    button.focus({preventScroll:true});
  }

  /* The bar's title leads back to what is playing: to its button when that page is open, otherwise
     to its page. A paper is one of many on its page, so its button is where that visit lands; a
     narration speaks for the whole page, which opens wherever the reader keeps its place. */
  function visit(){
    var here=buttonFor(track.src);
    if(here){ reveal(here); return; }
    if(!track.ref||typeof o.open!=='function') return;
    wanted=track.narration?'':track.src;
    o.open(track.ref);
  }

  /* Every Play button on the page says what pressing it will do now. */
  function sync(){
    each(doc.querySelectorAll('[data-player-src]'),function(b){
      var src=b.getAttribute('data-player-src'), mine=!!(track&&track.src===src), known=tracks[src];
      var text=fdPlayerButtonText(mine?state:'idle',mine?(state==='paused'?position():0):fdPlayerPlace(saved,src),
        b.getAttribute('data-player-idle'));
      if(b.getAttribute('data-player-text')===text) return;
      b.setAttribute('data-player-text',text);
      b.innerHTML=fdPlayerButtonHtml(text);
      b.setAttribute('aria-label',text+': '+(known?known.title:'recording'));
      b.classList.toggle('is-playing',text==='Pause');
    });
  }

  function makeButton(next, idle){
    var button=doc.createElement('button');
    button.type='button'; button.className='fd-playbtn'+(idle?' fd-playbtn--head':'');
    button.setAttribute('data-player-src',next.src);
    if(idle) button.setAttribute('data-player-idle',idle);
    button.addEventListener('click',function(){ start(next); });
    return button;
  }

  /* Swap the native players under `root` for Play buttons. ctx: {ref, title, minutes} of the page
     (minutes: how long its narration runs, when it has one). Returns how many it took over. */
  function enhance(root,ctx){
    var done=0, seek=wanted;
    wanted='';
    if(!root||!root.querySelectorAll) return done;
    each(root.querySelectorAll('audio[controls][src]'),function(native){
      var next=fdPlayerTrack(native,ctx);
      if(!next||!native.parentNode) return;
      tracks[next.src]=next;
      if(track&&track.src===next.src){ track.title=next.title; track.ref=next.ref; }
      var button=makeButton(next,''), before=native.previousElementSibling;
      native.parentNode.replaceChild(button,native);
      /* On a phone every Play button starts its own line, whatever the length of the title before it. */
      if(before&&before.tagName!=='BR'&&!next.narration){
        var br=doc.createElement('br');
        br.className='fd-playbtn__br';
        button.parentNode.insertBefore(br,button);
      }
      if(next.narration){
        var line=root.querySelector('.fd-article__head'), min=fdPlayerNum(ctx&&ctx.minutes);
        if(line) line.appendChild(makeButton(next,'Listen'+(min?' · '+min+' min':'')));
      }
      done++;
    });
    if(done) sync();
    /* Two frames: after the reader has restored its own saved place, so the recording asked for wins. */
    var target=seek&&buttonFor(seek), frame=win.requestAnimationFrame;
    if(target&&frame) frame.call(win,function(){ frame.call(win,function(){ if(doc.documentElement.contains(target)) reveal(target); }); });
    return done;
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
      loose=[];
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

  return {enhance:enhance,watch:watch,giveWay:giveWay,forget:forget};
}
