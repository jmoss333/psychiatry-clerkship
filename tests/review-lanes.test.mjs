import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const review = readFileSync(new URL('../07_Evidence_and_Reading/Landmark_Trials/review.html', import.meta.url), 'utf8');
const quizzes = JSON.parse(readFileSync(new URL('../07_Evidence_and_Reading/Landmark_Trials/quizzes.json', import.meta.url), 'utf8'));

function laneHelpers() {
  const a = review.indexOf('/* ---------- review lanes ---------- */');
  const b = review.indexOf('/* ---------- end review lanes ---------- */', a);
  assert.ok(a >= 0 && b > a, 'lane helpers must be present in review.html');
  return new Function(review.slice(a, b) + ';return {reviewLane,reviewLaneAllows,reviewInitialLane,reviewFocusedCard,reviewFocusAllowed,reviewVerifiedArticles,reviewVerifiedCompanions,reviewMissingDueIds,reviewReopenRevisedCards,reviewPaperCards,REVIEW_PAPER_CARDS};')();
}

test('revised CATIE teaching becomes due once without erasing the learner schedule', () => {
  const {reviewReopenRevisedCards} = laneHelpers();
  const card = {...quizzes.decks.find(deck => deck.id === 'AR-24').questions[5], id: 'AR-24#5'};
  const now = 1000;
  const state = {cards: {'AR-24#5': {due: 9000, ivl: 14, reps: 4}, 'AR-24#4': {due: 9000}}, stats: {totalReviews: 12}};
  assert.equal(reviewReopenRevisedCards([{...card, q: 'old CATIE wording'}], state, now), false);
  assert.equal(state.cards['AR-24#5'].due, 9000);
  assert.equal(reviewReopenRevisedCards([card], state, now), true);
  assert.equal(state.cards['AR-24#5'].due, now);
  assert.deepEqual(state.cards['AR-24#4'], {due: 9000});
  assert.equal(state.cards['AR-24#5'].ivl, 14);
  assert.equal(state.cards['AR-24#5'].reps, 4);
  assert.deepEqual(state.stats, {totalReviews: 12});
  assert.equal(reviewReopenRevisedCards([card], state, now + 5000), false);
  assert.equal(state.cards['AR-24#5'].due, now);
  assert.match(review, /reviewReopenRevisedCards\(out,[^)]*\)/);
});

test('every real article question belongs to Landmark Evidence without changing its ID', () => {
  const {reviewLane} = laneHelpers();
  const ids = quizzes.decks.flatMap(deck => (deck.questions || []).flatMap((q, i) => q?.q && q?.o ? [`${deck.id}#${i}`] : []));
  assert.equal(ids.length, 437);
  assert.ok(ids.every(id => reviewLane({id}) === 'landmark'));
  assert.equal(reviewLane({id:'CONCEPT#t_psychosis-pearl3:1@2'}), 'clerkship');
  assert.equal(reviewLane({id:'TOPIC#t_mood.md'}), 'clerkship');
  assert.equal(reviewLane({id:'FAM#a#b'}), 'clerkship');
});

test('All due excludes new and future cards while each ordinary lane offers its own new cards', () => {
  const {reviewLaneAllows} = laneHelpers();
  const now = 1000, article = {id:'AR-24#5'}, concept = {id:'CONCEPT#t_psychosis-pearl3:1@2'};
  assert.equal(reviewLaneAllows(article, 'landmark', null, now), true);
  assert.equal(reviewLaneAllows(article, 'clerkship', {due:0}, now), false);
  assert.equal(reviewLaneAllows(concept, 'clerkship', null, now), true);
  assert.equal(reviewLaneAllows(article, 'all', null, now), false);
  assert.equal(reviewLaneAllows(article, 'all', {due:2000}, now), false);
  assert.equal(reviewLaneAllows(article, 'all', {due:0}, now), true);
});

test('a direct visit defaults to Clerkship Review; Today and timed blocks select All due', () => {
  const {reviewInitialLane} = laneHelpers();
  assert.equal(reviewInitialLane(''), 'clerkship');
  assert.equal(reviewInitialLane('?lane=landmark'), 'landmark');
  assert.equal(reviewInitialLane('?lane=all'), 'all');
  assert.equal(reviewInitialLane('?block=1&limit=5'), 'all');
  assert.equal(reviewInitialLane('?lane=landmark&block=1'), 'all');
});

test('metrics and queue both apply the lane predicate before counting or selecting', () => {
  assert.match(review, /function metrics\([\s\S]*?reviewLaneAllows\(c,[^)]*\)/);
  assert.match(review, /function start\([\s\S]*?reviewLaneAllows\(c,[^)]*\)/);
  assert.doesNotMatch(review, /localStorage\.setItem\(['"]cw_review_lane/);
});

test('the actual session builder serves each due share and All due introduces no new cards', () => {
  const a=review.indexOf('/* ---------- review lanes ---------- */');
  const b=review.indexOf('/* ---------- end review lanes ---------- */',a);
  const start=review.indexOf('  function metrics(which){');
  const end=review.indexOf('  function choose(i)',start);
  assert.ok(a>=0 && b>a && start>=0 && end>start);
  const cards=[{id:'CONCEPT#due',page:'x'},{id:'AR-24#5'},{id:'CONCEPT#new',page:'x'},{id:'SP-2#0'}];
  const state={cards:{'CONCEPT#due':{due:0,ivl:1,reps:1},'AR-24#5':{due:0,ivl:1,reps:1}},day:{newToday:0}};
  const make = new Function('cards','lane','state', `
    ${review.slice(a,b)}
    var DAY=86400000, blockLimit={current:null}, gradedThisSession={}, store=state, weekRefs=null, conceptFilter='all', session;
    function loadS(){return state;} function rollDay(s){return s;} function queueable(){return true;}
    function newConceptAllowed(){return true;} function effectiveNewPerDay(){return 2;}
    function maturity(){return 'young';} function shuffle(x){return x;}
    function saveS(){} function setStore(){} function setSess(s){session=s;}
    ${review.slice(start,end)}
    return {count:metrics(),start:function(){start(false);return session;}};
  `);
  for(const [lane, ids] of [
    ['clerkship',['CONCEPT#due','CONCEPT#new']],
    ['landmark',['AR-24#5','SP-2#0']],
    ['all',['CONCEPT#due','AR-24#5']],
  ]) {
    const app=make(cards,lane,state);
    assert.deepEqual(app.start().queue.map(c=>c.id),ids,lane);
    assert.equal(app.count.due+app.count.newRemain,ids.length,lane);
  }
  assert.deepEqual(Object.keys(state.cards).sort(),['AR-24#5','CONCEPT#due']);
});

test('Quick 5 and Quick 10 cap the existing due-first queue while Review all serves the full selected lane', () => {
  const a=review.indexOf('/* ---------- review lanes ---------- */');
  const b=review.indexOf('/* ---------- end review lanes ---------- */',a);
  const start=review.indexOf('  function metrics(which){');
  const end=review.indexOf('  function choose(i)',start);
  assert.ok(a>=0 && b>a && start>=0 && end>start);
  const now=Date.now();
  const due=Array.from({length:12},(_,i)=>({id:`CONCEPT#due${i+1}`,page:'x'}));
  const cards=[...due,{id:'AR-24#5'}];
  const state={cards:Object.fromEntries(cards.map((card,i)=>[card.id,{due:now-(13-i)*86400000,ivl:1,reps:1}])),day:{newToday:0}};
  const run=new Function('cards','lane','state', `
    ${review.slice(a,b)}
    var DAY=86400000, blockLimit={current:null}, gradedThisSession={}, store=state, weekRefs=null, conceptFilter='all', session;
    function loadS(){return state;} function rollDay(s){return s;} function queueable(){return true;}
    function newConceptAllowed(){return true;} function effectiveNewPerDay(){return 12;}
    function maturity(){return 'young';} function shuffle(x){return x;}
    function saveS(){} function setStore(){} function setSess(s){session=s;}
    ${review.slice(start,end)}
    return {quick:function(n){startQuick(n);return session;},all:function(){start(false);return session;}};
  `);
  const clerk=run(cards,'clerkship',state);
  const ids=due.map(card=>card.id);
  assert.deepEqual(clerk.quick(5).queue.map(card=>card.id),ids.slice(0,5));
  assert.deepEqual(clerk.quick(10).queue.map(card=>card.id),ids.slice(0,10));
  assert.deepEqual(clerk.all().queue.map(card=>card.id),ids);
  assert.deepEqual(run(cards,'landmark',state).quick(5).queue.map(card=>card.id),['AR-24#5']);
  assert.deepEqual(Object.keys(state.cards).sort(),cards.map(card=>card.id).sort(),
    'short sessions do not create a second schedule');
});

test('an empty Quick attempt does not cap a later Review all session', () => {
  const a=review.indexOf('/* ---------- review lanes ---------- */');
  const b=review.indexOf('/* ---------- end review lanes ---------- */',a);
  const start=review.indexOf('  function metrics(which){');
  const end=review.indexOf('  function choose(i)',start);
  const cards=[];
  const state={cards:{},day:{newToday:0}};
  const run=new Function('cards','state', `
    ${review.slice(a,b)}
    var DAY=86400000, blockLimit={current:null}, gradedThisSession={}, store=state, weekRefs=null, conceptFilter='all', lane='clerkship', session;
    function loadS(){return state;} function rollDay(s){return s;} function queueable(){return true;}
    function newConceptAllowed(){return true;} function effectiveNewPerDay(){return 12;}
    function maturity(){return 'young';} function shuffle(x){return x;}
    function saveS(){} function setStore(){} function setSess(s){session=s;}
    ${review.slice(start,end)}
    return {quick:function(){startQuick(5);return session;},all:function(){start(false);return session;}};
  `)(cards,state);
  assert.equal(run.quick().empty,true);
  for(let i=0;i<8;i++)cards.push({id:`TOPIC#${i}`});
  assert.equal(run.all().queue.length,8);
});

test('a companion deep link focuses only a mapped existing card', () => {
  const {reviewFocusedCard}=laneHelpers();
  const cards=[{id:'AR-24#5'},{id:'CONCEPT#paired'},{id:'AR-24#4'}];
  const pairs={pairs:[{clinicalCardId:'CONCEPT#paired',articleCardId:'AR-24#5'}]};
  assert.equal(reviewFocusedCard(cards,'?lane=landmark&focus=AR-24%235',pairs),cards[0]);
  assert.equal(reviewFocusedCard(cards,'?focus=AR-24%234',pairs),null);
  assert.equal(reviewFocusedCard(cards,'?focus=AR-24%235',null),null);
});

test('companion focus respects the shared new-card limit while scheduled cards remain available', () => {
  const {reviewFocusAllowed}=laneHelpers();
  const article={id:'AR-24#5'};
  assert.equal(reviewFocusAllowed(article,null,0),false);
  assert.equal(reviewFocusAllowed(article,null,1),true);
  assert.equal(reviewFocusAllowed(article,{due:999999},0),true);
  assert.match(review,/focused&&reviewFocusAllowed\(focused,current\.cards\[focused\.id\],remaining\)/);
});

test('a link from a recording asks for its papers\' questions: due first, then unseen, papers in turn, ten at most', () => {
  const {reviewPaperCards, REVIEW_PAPER_CARDS} = laneHelpers();
  const deck = (id, count) => Array.from({length: count}, (_, i) => ({id: `${id}#${i}`, deck: id}));
  const cards = [...deck('AR-06', 6), ...deck('AR-24', 6), ...deck('SP-27', 5), {id: 'CONCEPT#a', deck: 'AR-24'}, {id: 'TOPIC#b', deck: 'TOPIC'}];
  const now = 1000;
  const ask = (deckParam, state = {}) => reviewPaperCards(cards, state, `?tool=review.html&lane=landmark&deck=${deckParam}`, now).map((card) => card.id);
  assert.deepEqual(ask('SP-27'), ['SP-27#0', 'SP-27#1', 'SP-27#2', 'SP-27#3', 'SP-27#4']);
  const two = ask('AR-24,AR-06');
  assert.equal(REVIEW_PAPER_CARDS, 10);
  assert.equal(two.length, REVIEW_PAPER_CARDS);
  assert.deepEqual(two.slice(0, 5), ['AR-24#0', 'AR-06#0', 'AR-24#1', 'AR-06#1', 'AR-24#2'], 'in the order the week plays them');
  assert.deepEqual(ask('SP-27', {'SP-27#3': {due: now}, 'SP-27#0': {due: now + 1}, 'SP-27#1': {due: 0}}),
    ['SP-27#1', 'SP-27#3', 'SP-27#2', 'SP-27#4', 'SP-27#0'], 'due, unseen, then the ones answered already');
  for (const none of ['', 'AR-99', 'TOPIC', '%20', 'AR-24%23']) assert.deepEqual(ask(none), [], none || 'an empty value');
  assert.deepEqual(reviewPaperCards(cards, {}, '?lane=landmark', now), [], 'an ordinary visit');
  assert.deepEqual(reviewPaperCards(null, {}, '?deck=AR-24', now), [], 'before the cards arrive');
});

test('a paper\'s questions start once per visit, before the companion link, and are not held back by the new-card limit', () => {
  const effect = review.slice(review.indexOf('if(!cards||sess||blockUnavailable)return;'), review.indexOf("else if(focused) setFocusNotice("));
  const asked = effect.indexOf('if(!paperAsked.current){');
  assert.ok(effect.indexOf('start(false); return;') < asked && asked < effect.indexOf("if(companionStatus==='loading')return;"),
    'a timed block comes first, and the papers do not wait for the companion feed');
  const paper = effect.slice(asked, effect.indexOf("if(companionStatus==='loading')return;"));
  assert.match(paper, /^if\(!paperAsked\.current\)\{\s*paperAsked\.current=true;/);
  assert.match(paper, /queue:paper,[^}]*sessionLane:lane\}/);
  assert.doesNotMatch(paper, /effectiveNewPerDay|reviewFocusAllowed/);
});

test('malformed successful feed responses cannot become ready with false zero cards', () => {
  const {reviewVerifiedArticles,reviewVerifiedCompanions}=laneHelpers();
  assert.equal(reviewVerifiedArticles(quizzes),quizzes);
  assert.throws(()=>reviewVerifiedArticles({}),/incomplete/);
  assert.throws(()=>reviewVerifiedArticles({...quizzes,questionCount:quizzes.questionCount-1}),/mismatch/);
  const companion={schemaVersion:1,pairs:[{articleCardId:'AR-24#5',clinicalCardId:'CONCEPT#paired',result:'R',limitation:'L',url:'https://example.org'}]};
  assert.equal(reviewVerifiedCompanions(companion),companion);
  assert.equal(reviewVerifiedCompanions({schemaVersion:1,pairs:[]}).pairs.length,0);
  assert.throws(()=>reviewVerifiedCompanions({}),/incomplete/);
  assert.throws(()=>reviewVerifiedCompanions({schemaVersion:1,pairs:[{}]}),/incomplete/);
  assert.match(review,/\.then\(reviewVerifiedArticles\)\.then\(function\(out\)\{setArticleStatus\('ready'\)/);
  assert.match(review,/\.then\(reviewVerifiedCompanions\)\.then\(function\(out\)\{setCompanions\(out\);setCompanionStatus\('ready'\)/);
});

test('timed-block integrity checks served due IDs without treating retired Concepts or QB cards as missing', () => {
  const {reviewMissingDueIds}=laneHelpers();
  const state={cards:{
    'TOPIC#missing':{due:0},'AR-24#5':{due:0},'COMM#future':{due:2000},
    'CONCEPT#withdrawn':{due:0},'QB#separate':{due:0},
  }};
  assert.deepEqual(reviewMissingDueIds([{id:'AR-24#5'}],state,1000),['TOPIC#missing']);
});
