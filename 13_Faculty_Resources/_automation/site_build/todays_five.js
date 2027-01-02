/* Today's five -- which questions a learner gets today, and the record of how today went.

   The home page (spa_index.html) picks the set and the practice bank (question-bank-practice.html?five=1)
   plays it. Both carry this file through the TODAYS_FIVE marker, so they agree on what "today" and "done"
   mean. Pure: no DOM, no storage, no clock (`now` is passed in), no wording. ES5 only, like the other
   injected snippets.

   A set is at most five: the day's made-up patient, then bank questions, in this order until it is full:
     two seen once, three or more days ago; two new; the others seen once; one that the review schedule
     says is due; more new ones; the rest of what is due; then the core questions seen least.
   Second sightings lead because a short list is worth more met twice than a long one met once (the January
   2027 plan). New core questions open week by week, and in the last week of a block nothing new comes in
   while an old one is left. tests/todays-five.test.mjs runs whole blocks on this code: a list of 40 is met
   twice by nearly everyone who opens it four days a week.
   The patient's place goes to a question while the learner has that patient in hand: with few medication
   cards signed, the same one comes round every other day.
   Only what the caller names in `bank` and `patients` can be picked, and the caller names only signed
   content.

   The record (cw_five_v1, this browser only) is {v:1, day, ids:[{id, why}], got:{id: true|false}, met}: the
   day's number, the set, whether each answer was right, and the patients answered right so far (fiveMet).
   It holds ids, never a question's words. */
var FIVE_KEY='cw_five_v1', FIVE_SIZE=5, FIVE_GAP_DAYS=3, FIVE_REST_DAYS=7;
var FIVE_ID=/^(?:qb_[a-z]+_[0-9]{3}|patient-[a-z0-9-]{1,60})$/;

/* The calendar day on the learner's own clock, as one number (fdDailyPatient counts days the same way). */
function fiveDay(ms){var d=new Date(ms);return Math.round(Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/86400000);}

/* The question a review card belongs to: 'qb_mood_001' for QB#qb_mood_001, 'patient-lithium-tsh' for
   RX#lithium#patient-lithium-tsh, '' for every other card. */
function fiveIdOf(cardId){
  var m=/^QB#(qb_[a-z]+_[0-9]{3})$/.exec(cardId)||/^RX#[^#]+#(patient-[a-z0-9-]{1,60})$/.exec(cardId);
  return m?m[1]:'';
}

/* How many of the list's questions are open by this week. All of them in the week before the last one,
   and all of them when no week is set. */
function fiveOpen(total,week,weeks){
  return week>=1&&weeks>1?Math.min(total,Math.round(total*week/(weeks-1))):total;
}

/* The patients answered right, carried from one record to the next: {'patient-lithium-tsh': [times in a row,
   day number]}. The review schedule holds a patient only after a miss, so it cannot say this. */
function fiveMetIn(raw){
  var had=raw&&raw.met&&typeof raw.met==='object'?raw.met:{},met={},key;
  for(key in had)if(key.indexOf('patient-')===0&&FIVE_ID.test(key)&&Array.isArray(had[key])&&had[key][0]>0&&had[key][1]>0)met[key]=[had[key][0],had[key][1]];
  return met;
}
/* The same with the record's own answers counted: what the next record starts from. */
function fiveMet(raw){
  var met=fiveMetIn(raw),got=raw&&raw.v===1&&raw.day>0&&raw.got&&typeof raw.got==='object'?raw.got:{},key;
  for(key in got){
    if(key.indexOf('patient-')!==0||!FIVE_ID.test(key))continue;
    if(got[key]===true)met[key]=[(met[key]?met[key][0]:0)+1,raw.day];else delete met[key];
  }
  return met;
}

/* inp: {now, patient: 'lithium-tsh' or '', patients: [case ids], bank: [question ids], core: [question
   ids, in teaching order], cards: cw_srs_v1's cards, met: fiveMet's answer, week, weeks}. Returns
   [{id, why}], why being 'patient', 'back' (seen before) or 'new'. */
function fivePlan(inp){
  var now=inp.now,today=fiveDay(now),cards=inp.cards||{},bank=inp.bank||[],may={},core={},seen={},out=[],taken={},i,id,key;
  for(i=0;i<bank.length;i++)may[bank[i]]=true;
  for(i=0;i<(inp.patients||[]).length;i++)may['patient-'+inp.patients[i]]=true;
  var list=(inp.core||[]).filter(function(q){if(!may[q]||core[q])return false;core[q]=true;return true;});
  for(key in cards){
    if(!Object.prototype.hasOwnProperty.call(cards,key))continue;
    id=fiveIdOf(key);var c=cards[key];
    if(id&&may[id]&&c&&c.reps>0)seen[id]={n:c.reps,last:fiveDay(c.last||0),due:c.due||0,ivl:c.ivl||1};
  }
  var patient=inp.patient&&may['patient-'+inp.patient]?'patient-'+inp.patient:'';
  /* In hand: the schedule holds it for a later day, or it was answered right within a week (two weeks after
     two in a row, and so on). */
  var held=patient&&seen[patient],right=patient&&(inp.met||{})[patient];
  if(held?held.due>now||held.last>=today:right&&today-right[1]<FIVE_REST_DAYS*right[0])patient='';
  function by(keys){return function(a,b){for(var k=0;k<keys.length;k++){var d=keys[k](a)-keys[k](b);if(d)return d;}return a<b?-1:a>b?1:0;};}
  function last(q){return seen[q].last;}
  function times(q){return seen[q].n;}
  function late(q){return -(now-seen[q].due)/(seen[q].ivl*86400000);}
  function extra(q){return core[q]?0:1;}
  /* An answer given today does not come back today. */
  var old=Object.keys(seen).filter(function(q){return q!==patient&&seen[q].last<today;});
  var second=old.filter(function(q){return seen[q].n===1&&today-seen[q].last>=FIVE_GAP_DAYS;}).sort(by([extra,last]));
  var due=old.filter(function(q){return seen[q].due<=now&&second.indexOf(q)<0;}).sort(by([late]));
  var least=old.filter(function(q){return core[q];}).sort(by([times,last]));
  function unseen(q){return !seen[q];}
  var fresh=list.slice(0,fiveOpen(list.length,inp.week,inp.weeks)).filter(unseen);
  /* Past this point a learner has met everything that is open: the rest of the list, then of the bank. */
  var spare=list.concat(bank).filter(unseen);
  var order=inp.weeks>1&&inp.week===inp.weeks?[second,due,least,spare]:
    [second.slice(0,2),fresh.slice(0,2),second.slice(2),due.slice(0,1),fresh.slice(2),due,least,spare];
  if(patient){out.push({id:patient,why:'patient'});taken[patient]=true;}
  order=[].concat.apply([],order);
  for(i=0;i<order.length&&out.length<FIVE_SIZE;i++){
    id=order[i];
    if(taken[id])continue;
    taken[id]=true;out.push({id:id,why:seen[id]?'back':'new'});
  }
  return out;
}

/* A new record for today, or null when there is nothing to ask. */
function fiveNew(plan,now,met){return plan&&plan.length?{v:1,day:fiveDay(now),ids:plan.slice(0,FIVE_SIZE),got:{},met:met||{}}:null;}

/* Today's record from storage. Yesterday's, or anything that is not whole, reads as no record. */
function fiveRead(raw,now){
  if(!raw||raw.v!==1||raw.day!==fiveDay(now)||!Array.isArray(raw.ids)||!raw.ids.length||raw.ids.length>FIVE_SIZE)return null;
  var ids=[],got={},had=raw.got&&typeof raw.got==='object'?raw.got:{},i,q;
  for(i=0;i<raw.ids.length;i++){
    q=raw.ids[i];
    if(!q||typeof q.id!=='string'||!FIVE_ID.test(q.id)||['patient','back','new'].indexOf(q.why)<0||ids.some(function(x){return x.id===q.id;}))return null;
    ids.push({id:q.id,why:q.why});
    if(had[q.id]===true||had[q.id]===false)got[q.id]=had[q.id];
  }
  return {v:1,day:raw.day,ids:ids,got:got,met:fiveMetIn(raw)};
}

/* The record in numbers: {total, answered, right, left, patient, back, fresh}. */
function fiveTally(rec){
  var t={total:0,answered:0,right:0,left:0,patient:0,back:0,fresh:0};
  (rec&&rec.ids||[]).forEach(function(q){
    t.total++;t[q.why==='new'?'fresh':q.why]++;
    if(rec.got[q.id]===undefined)t.left++;else{t.answered++;if(rec.got[q.id])t.right++;}
  });
  return t;
}

/* How many made-up patients wait for "Bring to rounds": missed, and not passed since. The same rule as
   Daily Review's own list (reviewBringToRounds), which shows at most three. */
function fiveMissed(cards,patients){
  var n=0,key,id,c;
  for(key in cards||{}){
    id=fiveIdOf(key);c=cards[key];
    if(c&&id.indexOf('patient-')===0&&(patients||[]).indexOf(id.slice(8))>=0&&(c.lapses||0)>0&&!(typeof c.last==='number'&&c.due>c.last))n++;
  }
  return Math.min(n,3);
}
