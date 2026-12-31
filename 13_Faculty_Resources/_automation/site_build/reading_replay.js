/* One delayed follow-up for this pilot. The browser keeps only the pair, its due
   time and completion. The released feed supplies the question on every visit. */
var CW_READING_REPLAY_DELAY = 3 * 24 * 60 * 60 * 1000;

function cwReadingReplayRead(){
  try{
    var entry=JSON.parse(localStorage.getItem('cw_reading_replay_v1'));
    if(entry && entry.v===1 && typeof entry.source==='string' && typeof entry.question==='string' &&
        entry.source!==entry.question && Number.isFinite(entry.dueAt) && typeof entry.done==='boolean') return entry;
  }catch(_){}
  return null;
}

function cwReadingReplaySchedule(source, question, now){
  var entry=cwReadingReplayRead();
  if(entry && entry.source===source && entry.question===question) return entry.done?'complete':'pending';
  try{
    localStorage.setItem('cw_reading_replay_v1',JSON.stringify({
      v:1, source:source, question:question, dueAt:now+CW_READING_REPLAY_DELAY, done:false
    }));
    return 'scheduled';
  }catch(_){ return 'unavailable'; }
}

function cwReadingReplayDue(now){
  var entry=cwReadingReplayRead();
  return entry && !entry.done && entry.dueAt<=now ? entry : null;
}

function cwReadingReplayComplete(entry, now){
  var current=cwReadingReplayDue(now);
  if(!current || current.source!==entry.source || current.question!==entry.question || current.dueAt!==entry.dueAt) return false;
  current.done=true;
  try{
    localStorage.setItem('cw_reading_replay_v1',JSON.stringify(current));
    return true;
  }catch(_){ return false; }
}

function cwReadingReplayQuestion(feed, entry){
  if(!feed || feed.schemaVersion!==1 || !feed.replays || !feed.questions) return null;
  var owns=Object.prototype.hasOwnProperty;
  var replay=owns.call(feed.replays,entry.source) && feed.replays[entry.source];
  if(!replay || replay.question!==entry.question || !owns.call(feed.questions,entry.question)) return null;
  return feed.questions[entry.question];
}
