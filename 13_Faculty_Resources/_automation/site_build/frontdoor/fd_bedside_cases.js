/* The clinical text lives with its reading. Each mounted exercise keeps its choices in the DOM. */
function fdMountBedsideCases(body) {
  fdMountOcdDrawer(body);
  fdMountHomeDoseHistory(body);
  fdMountMorganExposure(body);
  fdMountFeverExams(body);
  fdMountImpulseHistory(body);
  fdMountJoCall(body);
  fdMountNicoCall(body);
  fdMountLeeTimeline(body);
  fdMountNightSignout(body);
  fdMountFamilyPause(body);
  fdMountQuoteMedPass(body);
  fdMountCeliaCall(body);
  fdMountCoachLine(body);
  fdMountMarOverlap(body);
  fdMountBreakfastHistory(body);
  fdMountAlexTiming(body);
  fdMountEveningCalls(body);
  fdMountDinnerMap(body);
  fdMountTherapyChain(body);
  fdMountEctMemory(body);
  fdMountDuartePosture(body);
  fdMountRaeReturnVisit(body);
  fdMountImaniGrounding(body);
  fdMountSupportiveCall(body);
  fdMountTreatmentRationale(body);
  fdMountFollowupStudy(body);
  fdMountRobinTimeline(body);
  fdMountFernTrial(body);
  fdMountResidentDischargeMap(body);
  fdMountBellInterview(body);
  fdMountLangCulture(body);
  fdMountCatieStop(body);
  fdMountDayroomChoices(body);
  fdMountCatatoniaFrames(body);
  fdMountConsultCallback(body);
  fdMountGriefConsult(body);
  fdMountLeahFamily(body);
  fdMountOvernightPlan(body);
  fdMountPerinatalComparison(body);
  fdMountEvidenceRails(body);
  fdMountReplyThread(body);
  fdMountNicoInterview(body);
  fdMountElenaVisit(body);
  fdMountNellFamilyMeeting(body);
  fdMountWhoseAgenda(body);
}

function fdMountLeahFamily(body) {
  const card = body.querySelector('#leah-family');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const field = id => card.querySelector('#lf-' + id);
  const people = Array.from(card.querySelectorAll('button[data-person]'));
  const versions = Array.from(card.querySelectorAll('button[data-version]'));
  const choices = Array.from(card.querySelectorAll('button[data-handoff]'));
  const shared = card.querySelector('template[data-family-accounts]').content;
  const text = (container, key) => container.querySelector('[data-text="' + key + '"]').textContent;
  const initial = {};
  for (const id of ['invite-help', 'speaker-name', 'speaker-quote', 'answer-route']) initial[id] = field(id).textContent;
  const heard = new Set();
  let script;

  function select(buttons, current) {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button === current));
  }
  function renderRoute() {
    const route = field('answer-route');
    if (!field('preference').hidden) {
      route.replaceChildren(...script.content.querySelector('[data-route]').cloneNode(true).childNodes);
    } else if (!field('brother-clarification').hidden) {
      route.textContent = text(shared, 'clarified-route');
    } else {
      route.textContent = heard.has('brother') ? text(shared, 'brother-route') : initial['answer-route'];
    }
  }
  function begin(key) {
    script = card.querySelector('template[data-family-version="' + key + '"]');
    heard.clear();
    select(versions, versions.find(button => button.dataset.version === key));
    select(people, null);
    select(choices, null);
    for (const button of people) {
      delete button.dataset.heard;
      button.setAttribute('aria-label', 'Replay ' + text(shared, 'name-' + button.dataset.person));
    }
    for (const [id, value] of Object.entries(initial)) field(id).textContent = value;
    field('heard-count').textContent = '0 of 3 heard';
    for (const id of ['ask-brother', 'invite']) {
      field(id).disabled = true;
      field(id).setAttribute('aria-expanded', 'false');
    }
    for (const id of ['brother-clarification', 'preference', 'handoffs', 'feedback', 'team-update']) field(id).hidden = true;
    field('preference').replaceChildren();
    field('feedback').textContent = '';
    field('team-update').querySelector('p').textContent = '';
    field('teaching').textContent = '';
    field('debrief').open = false;
    for (const button of choices) button.textContent = text(script.content, 'option-' + button.dataset.handoff);
  }
  for (const button of people) button.addEventListener('click', () => {
    const who = button.dataset.person;
    heard.add(who);
    select(people, button);
    button.dataset.heard = 'true';
    const name = text(shared, 'name-' + who);
    button.setAttribute('aria-label', name + ', heard. Replay');
    field('heard-count').textContent = heard.size + ' of 3 heard';
    field('speaker-name').textContent = name;
    field('speaker-quote').textContent = text(shared, 'words-' + who);
    if (heard.size === people.length && field('preference').hidden) {
      field('invite').disabled = false;
      field('ask-brother').disabled = false;
      if (field('brother-clarification').hidden) field('invite-help').textContent = text(shared, 'ready');
    }
    renderRoute();
  });
  field('ask-brother').addEventListener('click', () => {
    field('ask-brother').setAttribute('aria-expanded', 'true');
    field('brother-clarification').hidden = false;
    field('invite-help').textContent = text(shared, 'after-brother');
    renderRoute();
    field('brother-clarification').focus();
  });
  field('invite').addEventListener('click', () => {
    field('invite').setAttribute('aria-expanded', 'true');
    field('ask-brother').disabled = true;
    const reply = field('preference');
    reply.replaceChildren(...script.content.querySelector('[data-dialogue]').cloneNode(true).childNodes);
    reply.hidden = false;
    field('handoffs').hidden = false;
    field('invite-help').textContent = text(shared, 'turn-back');
    renderRoute();
    reply.focus();
  });
  for (const button of choices) button.addEventListener('click', () => {
    const choice = button.dataset.handoff;
    const match = choice === script.dataset.match;
    select(choices, button);
    field('feedback').textContent = text(script.content, 'feedback-' + choice);
    field('feedback').hidden = false;
    field('team-update').hidden = !match;
    field('team-update').querySelector('p').textContent = match ? text(script.content, 'update') : '';
    field('teaching').textContent = match ? text(script.content, 'teaching') : '';
    if (!match) field('debrief').open = false;
  });
  for (const button of versions) button.addEventListener('click', () => {
    if (button.dataset.version !== script.dataset.familyVersion) begin(button.dataset.version);
  });
  field('reset').addEventListener('click', () => {
    begin('a');
    people[0].focus();
  });
  begin('a');
}

function fdMountGriefConsult(body) {
  const card = body.querySelector('#grief-consult');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const field = key => card.querySelector('#gc-' + key);
  const buttons = key => Array.from(card.querySelectorAll('button[data-' + key + ']'));
  const versions = buttons('version');
  const openings = buttons('opening');
  const questions = buttons('ask');
  const choices = buttons('line');
  const views = buttons('view');
  const common = card.querySelector('template[data-grief-common]').content;
  const nursePage = field('scene-quote').textContent;
  const nurseLabel = field('scene-speaker').textContent;
  const recording = field('recording');
  const heard = new Set();
  let script, opening, patientWords;

  function line(source, key) {
    const alternatives = source.querySelectorAll('[data-text="' + key + '"]');
    const selected = Array.from(alternatives).find(el => el.dataset.after && heard.has(el.dataset.after));
    return (selected || alternatives[0]).textContent;
  }
  function select(buttons, fieldName, value) {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset[fieldName] === value));
  }
  function showSource(source) {
    select(views, 'view', source);
    field('scene-quote').textContent = source === 'page' ? nursePage : patientWords;
    field('scene-speaker').textContent = source === 'page' ? nurseLabel : line(common, 'patient-label');
  }
  function hear(id, words) {
    field(id).textContent = words;
    patientWords = words;
    views.find(button => button.dataset.view === 'words').disabled = false;
    showSource('words');
  }
  function clearHandoff() {
    select(choices, 'line', null);
    for (const id of ['feedback', 'update', 'debrief']) field(id).hidden = true;
    field('debrief').open = false;
  }
  function setRecording(source) {
    if (!recording) return;
    const old = recording.querySelector('audio');
    if (old) {
      old.pause();
      old.removeAttribute('src');
      old.load();
    }
    recording.replaceChildren();
    const model = source?.querySelector('[data-grief-player]');
    if (!model) return;
    const player = model.cloneNode(true);
    const audio = player.querySelector('audio');
    audio.src = 'audio/grief-consult/' + audio.dataset.griefClip + '.mp3';
    recording.append(player);
  }
  function clearFollowup() {
    setRecording();
    heard.clear();
    select(questions, 'ask', null);
    for (const id of ['clue-panel', 'questions', 'answer-panel', 'immediate', 'handoffs']) field(id).hidden = true;
    clearHandoff();
  }
  function enter(version) {
    script = card.querySelector('template[data-grief-version="' + version + '"]');
    opening = null;
    patientWords = '';
    views.find(button => button.dataset.view === 'words').disabled = true;
    showSource('page');
    clearFollowup();
    select(versions, 'version', version);
    select(openings, 'opening', null);
    for (const id of ['reaction-panel', 'repair', 'meaning']) field(id).hidden = true;
    for (const button of questions) button.textContent = line(script.content, 'question-' + button.dataset.ask);
  }
  function refreshChoices() {
    for (const button of choices) {
      if (button.dataset.line !== 'diagnosis') button.textContent = line(script.content, 'label-' + button.dataset.line);
    }
  }
  for (const button of views) button.addEventListener('click', () => showSource(button.dataset.view));
  for (const button of versions) button.addEventListener('click', () => {
    if (button.dataset.version !== script.dataset.griefVersion) enter(button.dataset.version);
  });
  for (const button of openings) button.addEventListener('click', () => {
    opening = button.dataset.opening;
    clearFollowup();
    select(openings, 'opening', opening);
    hear('reaction', line(common, 'opening-' + opening));
    field('reaction-panel').hidden = false;
    const needsRepair = opening !== 'presence';
    field('repair').hidden = !needsRepair;
    if (needsRepair) field('repair').textContent = line(common, 'repair-' + opening);
    field('meaning').hidden = needsRepair;
    if (!needsRepair) setRecording(common);
  });
  field('repair').addEventListener('click', () => {
    hear('reaction', line(common, 'repaired-' + opening));
    field('repair').hidden = true;
    field('meaning').hidden = false;
    setRecording(common);
    field('meaning').focus();
  });
  field('meaning').addEventListener('click', () => {
    hear('clue', line(script.content, 'clue'));
    field('meaning').hidden = true;
    setRecording(script.content);
    for (const id of ['clue-panel', 'questions', 'handoffs']) field(id).hidden = false;
    refreshChoices();
    field('clue').focus();
  });
  for (const button of questions) button.addEventListener('click', () => {
    setRecording();
    const key = button.dataset.ask;
    if (!heard.has(key)) clearHandoff();
    heard.add(key);
    select(questions, 'ask', key);
    hear('answer', line(script.content, 'answer-' + key));
    field('answer-panel').hidden = false;
    field('immediate').hidden = !(script.dataset.urgent && heard.has('safety'));
    refreshChoices();
  });
  for (const button of choices) button.addEventListener('click', () => {
    const choice = button.dataset.line;
    select(choices, 'line', choice);
    field('feedback').textContent = line(script.content, 'feedback-' + choice);
    field('feedback').hidden = false;
    const supported = choice === script.dataset.match && heard.has(script.dataset.requires);
    field('update').hidden = !supported;
    field('debrief').hidden = !supported;
    if (supported) {
      field('update').querySelector('p').textContent = line(script.content, 'update');
      field('teaching').textContent = line(script.content, 'teaching');
    } else {
      field('debrief').open = false;
    }
  });
  field('contacts').addEventListener('click', event => {
    const contacts = body.querySelector('.crisis-block-hook')?.closest('blockquote');
    if (!contacts) return;
    event.preventDefault();
    contacts.tabIndex = -1;
    contacts.focus();
    contacts.scrollIntoView({block: 'center'});
  });
  field('reset').addEventListener('click', () => {
    enter('a');
    openings[0].focus();
  });
  enter('a');
}

function fdMountConsultCallback(body) {
  const card = body.querySelector('#consult-callback');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const field = key => card.querySelector('#cc-' + key);
  const answers = card.querySelector('template[data-answers]').content;
  const sourceButtons = [...card.querySelectorAll('button[data-source]')];
  const callButtons = [...card.querySelectorAll('button[data-call]')];
  const accounts = new Map([...answers.querySelectorAll('[data-account]')].map(el => [el.dataset.account, el]));
  const heard = new Set();
  const panel = field('source-card');
  const reply = field('reply');
  const receipt = field('receipt');
  const focused = card.querySelector('[data-call="focused"]');
  let expanded = null;

  function accountText(key, fieldName) {
    return accounts.get(key).querySelector('[data-' + fieldName + ']').textContent;
  }
  function clearCall() {
    for (const button of callButtons) button.setAttribute('aria-pressed', 'false');
    reply.hidden = true;
    reply.replaceChildren();
    receipt.hidden = true;
    receipt.querySelector('details').open = false;
  }
  function renderMap() {
    const opened = [];
    for (const button of sourceButtons) {
      const key = button.dataset.source;
      const slot = button.closest('[data-slot]');
      const instruction = accountText(key, 'instruction');
      const summary = accountText(key, 'summary');
      slot.dataset.opened = String(heard.has(key));
      slot.querySelector('.slot-text').textContent = heard.has(key) ? summary : instruction;
      button.setAttribute('aria-label', heard.has(key) ? instruction + '. Heard. ' + summary : instruction);
      button.setAttribute('aria-expanded', String(expanded === key));
      if (heard.has(key)) opened.push(key);
      if (expanded === key) {
        slot.append(panel);
        panel.querySelector('.speaker').textContent = accountText(key, 'speaker');
        panel.querySelector('[data-quote]').textContent = accountText(key, 'quote');
      }
    }
    panel.hidden = expanded === null;
    field('count').textContent = heard.size + ' of ' + sourceButtons.length + ' heard';
    const evidence = opened.join(' ') || 'none';
    focused.textContent = answers.querySelector('[data-question-for="' + evidence + '"]').textContent;
  }
  for (const button of sourceButtons) button.addEventListener('click', () => {
    const key = button.dataset.source;
    const isNew = !heard.has(key);
    heard.add(key);
    expanded = expanded === key ? null : key;
    if (isNew || receipt.hidden) clearCall();
    renderMap();
  });

  function replyVariant(choice, missing) {
    if (choice === 'broad') return heard.has('intern') ? 'intern' : 'initial';
    if (choice === 'premature') return heard.has('patient') ? 'patient' : 'initial';
    return missing || 'complete';
  }
  for (const button of callButtons) button.addEventListener('click', () => {
    const choice = button.dataset.call;
    for (const other of callButtons) other.setAttribute('aria-pressed', String(other === button));
    const missing = ['intern', 'patient', 'nurse'].find(key => !heard.has(key));
    const variant = choice + '-' + replyVariant(choice, missing);
    const words = document.createElement('p');
    words.textContent = answers.querySelector('[data-reply-for="' + variant + '"]').textContent;
    const speaker = document.createElement('strong');
    speaker.textContent = accountText('intern', 'speaker');
    reply.replaceChildren(speaker, words);
    if (choice === 'focused' && missing) {
      const followUp = document.createElement('button');
      followUp.type = 'button';
      followUp.className = 'follow-up';
      followUp.textContent = missing === 'intern'
        ? answers.querySelector('[data-ask-intern]').textContent : accountText(missing, 'instruction');
      followUp.addEventListener('click', () => {
        const source = sourceButtons.find(item => item.dataset.source === missing);
        source.click();
        source.focus();
        source.scrollIntoView({block:'center'});
      });
      reply.append(followUp);
    }
    reply.hidden = false;
    receipt.hidden = choice !== 'focused' || Boolean(missing);
    if (receipt.hidden) receipt.querySelector('details').open = false;
  });
  field('reset').addEventListener('click', () => {
    heard.clear();
    expanded = null;
    clearCall();
    renderMap();
    sourceButtons[0].focus();
  });
  renderMap();
}

function fdMountImpulseHistory(body) {
  const card = body.querySelector('#impulse-history');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const find = id => card.querySelector('#ih-' + id);
  const sources = Array.from(card.querySelectorAll('[data-ih-source]'));
  const opened = new Set();
  const periods = ['baseline', 'week'];
  const empty = find('baseline').firstElementChild.cloneNode(true);
  const count = find('count');
  const counts = [count.textContent, count.dataset.one, count.dataset.both];
  const options = () => find('options-' + (opened.size === 2 ? 'both' : [...opened][0])).content;
  const account = id => find('account-' + id).content;

  function clearNote() {
    find('note').hidden = find('trace').hidden = find('feedback').hidden = true;
    for (const id of ['note-line', 'trace', 'feedback']) find(id).replaceChildren();
  }
  function drawHistory() {
    count.textContent = counts[opened.size];
    for (const period of periods) {
      const entries = find(period);
      entries.replaceChildren();
      if (!opened.size) entries.append(empty.cloneNode(true));
      for (const button of sources) {
        const id = button.dataset.ihSource;
        if (!opened.has(id)) continue;
        const record = account(id);
        const entry = document.createElement('p');
        const speaker = document.createElement('small');
        speaker.textContent = record.querySelector('[data-speaker]').textContent;
        entry.append(speaker, record.querySelector('[data-' + period + ']').textContent);
        entries.append(entry);
      }
    }
    find('reason').hidden = !opened.size;
    find('choices').replaceChildren();
    if (opened.size) {
      for (const option of options().querySelectorAll('button')) find('choices').append(option.cloneNode(true));
    }
    clearNote();
  }
  function showWords(id, target, highlight) {
    const record = account(id);
    const label = document.createElement('p');
    label.className = 'case-kicker';
    label.textContent = record.querySelector('[data-speaker]').textContent;
    const quote = record.querySelector('blockquote').cloneNode(true);
    if (highlight) {
      quote.id = 'ih-trace-quote';
      for (const phrase of quote.querySelectorAll('span')) {
        const mark = document.createElement('mark');
        mark.textContent = phrase.textContent;
        phrase.replaceWith(mark);
      }
    }
    target.hidden = false;
    target.replaceChildren(label, quote);
  }

  for (const button of sources) button.addEventListener('click', () => {
    const id = button.dataset.ihSource;
    if (!opened.has(id)) {
      opened.add(id);
      drawHistory();
    }
    for (const source of sources) source.setAttribute('aria-pressed', String(source === button));
    showWords(id, find('quote'), false);
    find('reset').hidden = false;
  });
  find('choices').addEventListener('click', event => {
    const choice = event.target.closest('[data-choice]');
    if (!choice) return;
    clearNote();
    for (const option of find('choices').children) option.setAttribute('aria-pressed', String(option === choice));
    const key = choice.dataset.choice;
    if (key !== 'supported') {
      find('feedback').hidden = false;
      find('feedback').textContent = options().querySelector('[data-feedback="' + key + '"]').textContent;
      return;
    }
    for (const source of sources) {
      const id = source.dataset.ihSource;
      if (opened.has(id)) find('note-line').append(account(id).querySelector('[data-ih-trace]').cloneNode(true), ' ');
    }
    find('note-line').append(options().querySelector('[data-next]').textContent);
    find('note').hidden = false;
    find('note').focus();
  });
  find('note-line').addEventListener('click', event => {
    const claim = event.target.closest('[data-ih-trace]');
    if (claim) showWords(claim.dataset.ihTrace, find('trace'), true);
  });
  find('reset').addEventListener('click', () => {
    opened.clear();
    drawHistory();
    for (const source of sources) source.setAttribute('aria-pressed', 'false');
    find('quote').replaceChildren();
    find('reset').hidden = find('quote').hidden = true;
    sources[0].focus();
  });
}

function fdMountOvernightPlan(body) {
  const card = body.querySelector('#lucia-rehearsal');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const find = key => card.querySelector('#lucia-' + key);
  const questions = card.querySelectorAll('button[aria-controls^="lucia-reply-"]');
  const choices = card.querySelectorAll('input[name="lucia-revision"]');

  function clearResult() {
    find('result').hidden = find('feedback').hidden = true;
    find('new-line').textContent = '';
  }

  function clearChoice() {
    clearResult();
    for (const choice of choices) choice.checked = false;
    find('apply').disabled = true;
  }

  function showNight(isNight) {
    find('day').hidden = isNight;
    find('night').hidden = find('work').hidden = !isNight;
    find(isNight ? 'barrier' : 'title').focus();
  }

  find('try-night').addEventListener('click', () => showNight(true));
  for (const question of questions) {
    const reply = card.querySelector('#' + question.getAttribute('aria-controls'));
    const choice = find('pick-' + question.id.slice('lucia-ask-'.length));
    question.addEventListener('click', () => {
      const opening = reply.hidden;
      reply.hidden = !opening;
      question.setAttribute('aria-expanded', String(opening));
      if (opening) choice.disabled = false;
    });
  }
  for (const choice of choices) {
    choice.addEventListener('change', () => {
      clearResult();
      find('apply').disabled = false;
    });
  }
  find('apply').addEventListener('click', () => {
    const selected = card.querySelector('input:checked:enabled');
    if (!selected) return;
    clearResult();
    if (selected.value === 'sister') {
      find('feedback').hidden = false;
      find('feedback').focus();
      return;
    }
    find('new-line').textContent = find('line-' + selected.value).content.textContent;
    find('result').hidden = false;
    find('result-title').focus();
  });
  find('edit').addEventListener('click', () => {
    clearChoice();
    find('questions').focus();
  });
  find('reset').addEventListener('click', () => {
    clearChoice();
    for (const question of questions) {
      question.setAttribute('aria-expanded', 'false');
      card.querySelector('#' + question.getAttribute('aria-controls')).hidden = true;
    }
    find('pick-roommate').disabled = find('pick-text').disabled = true;
    showNight(false);
  });
}

function fdMountNicoInterview(body) {
  const card = body.querySelector('#nico-interview');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const find = id => card.querySelector('#ni-' + id);
  const sample = find('sample');
  const compare = find('compare');
  const checkLabel = compare.textContent;
  const mapOpening = find('map-title').textContent;
  const nextTurn = find('end-label').textContent;
  const choices = {move: '', quote: '', reading: ''};
  let scenario;

  const field = name => scenario.content.querySelector('[data-ni-' + name + ']').textContent;

  function select(group, value) {
    choices[group] = value;
    for (const button of card.querySelectorAll('[data-' + group + ']')) {
      button.setAttribute('aria-pressed', String(button.dataset[group] === value));
    }
  }

  function closeFeedback() {
    find('feedback').hidden = true;
    compare.setAttribute('aria-expanded', 'false');
    compare.textContent = checkLabel;
    sample.open = false;
    find('note').textContent = '';
    find('quote-feedback').textContent = '';
    find('reading-feedback').textContent = '';
    find('source').hidden = true;
  }

  function showExchange(move) {
    select('move', move);
    select('quote', '');
    select('reading', '');
    closeFeedback();
    scenario = move ? card.querySelector('template[data-ni-turn="' + move + '"]') : null;
    find('check').hidden = true;
    find('result').hidden = find('rounds').hidden = !scenario;
    for (const name of ['action', 'reply']) find(name).textContent = scenario ? field(name) : '';
    card.querySelector('[data-quote="end"]').textContent = scenario ? field('quote') : '';
    find('end-label').textContent = scenario ? field('end') : nextTurn;
    find('map-title').textContent = scenario ? field('map') : mapOpening;
    find('map-cue').textContent = scenario ? scenario.dataset.cue : '';
    find('finish').setAttribute('d', scenario ? scenario.dataset.path : '');
    find('finish').toggleAttribute('hidden', !scenario);
    find('redirect').toggleAttribute('hidden', !scenario || move === 'wait');
    find('terminal').setAttribute('class', scenario ? 'person' : 'unknown');
  }

  card.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || button.getAttribute('aria-pressed') === 'true') return;
    if (button.dataset.move) {
      showExchange(button.dataset.move);
      find('live').textContent = field('action') + ' Nico says ' + field('reply');
    } else if (button.dataset.quote || button.dataset.reading) {
      const group = button.dataset.quote ? 'quote' : 'reading';
      select(group, button.dataset[group]);
      closeFeedback();
      find('check').hidden = !(choices.quote && choices.reading);
      find('live').textContent = find('check').hidden ? 'Choice selected.' : 'Your choices are ready to check.';
    } else if (button === compare && scenario && choices.quote && choices.reading) {
      if (!find('feedback').hidden) {
        closeFeedback();
        return;
      }
      const quoteFeedback = card.querySelector('template[data-ni-feedback="' + choices.quote + '"]').content;
      find('quote-feedback').textContent = quoteFeedback.textContent.trim();
      find('reading-feedback').textContent = (choices.move === choices.reading ? 'That fits. ' : 'Look again at your turn. ') + field('reasoning');
      find('feedback').hidden = false;
      compare.setAttribute('aria-expanded', 'true');
      compare.textContent = 'Hide feedback';
      find('live').textContent = find('quote-feedback').textContent + ' ' + find('reading-feedback').textContent;
    } else if (button === find('replay')) {
      showExchange('');
      fdBedsideFocus(card.querySelector('[data-move]'));
      find('live').textContent = 'New interview. Choose your next move.';
    }
  });

  // Search and print can expand details. Only a learner's reveal supplies the worked note.
  sample.querySelector('summary').addEventListener('click', () => {
    const revealing = !sample.open && !find('feedback').hidden && scenario;
    find('note').textContent = revealing ? field('note') : '';
    find('source').hidden = !(revealing && choices.move === 'wait');
  });
}

/* Each reading owns its timeline, patient dialogue and ordered debrief rules. */
function fdMountEvidenceRails(body) {
  for (const rail of body.querySelectorAll('.evidence-rail')) {
    if (rail.dataset.mounted) continue;
    rail.dataset.mounted = 'true';
    const find = selector => rail.querySelector(selector);
    const bank = find('[data-et-bank]').content;
    const versions = [...rail.querySelectorAll('[data-et-version]')];
    const sources = [...rail.querySelectorAll('[data-et-source]')];
    const lead = find('[data-et-lead]'), check = find('[data-et-check]');
    const answer = find('[data-et-answer]'), debrief = find('[data-et-debrief]');
    const commit = find('[data-et-commit]'), status = find('[data-et-status]');
    const instruction = status.textContent, read = new Set();
    let version;

    function story(source) {
      return bank.querySelector('[data-et-story="' + version + '-' + source + '"]') ||
        bank.querySelector('[data-et-story="both-' + source + '"]');
    }
    function explanation(group) {
      // More specific rules precede the unconditional fallback in the authored reading.
      const rules = bank.querySelectorAll('[data-et-group="' + group + '"]');
      for (const rule of rules) {
        const conditions = (rule.dataset.when || '').split(' ').filter(Boolean);
        if (conditions.every(key => key === version || read.has(key))) return rule.textContent;
      }
      return '';
    }
    function updateAssessment() {
      debrief.hidden = true;
      debrief.replaceChildren();
      commit.disabled = !(read.size && lead.value && check.value);
      status.textContent = commit.disabled ? instruction : '';
    }
    function switchVersion(key) {
      version = key;
      read.clear();
      for (const button of versions) button.setAttribute('aria-pressed', String(button.dataset.etVersion === key));
      for (const button of sources) {
        button.setAttribute('aria-pressed', 'false');
        button.querySelector('[data-et-state]').textContent = 'Unopened';
        delete button.dataset.reviewed;
      }
      answer.hidden = true;
      answer.replaceChildren();
      lead.value = check.value = '';
      updateAssessment();
    }
    for (const button of versions) {
      button.addEventListener('click', () => {
        if (version !== button.dataset.etVersion) switchVersion(button.dataset.etVersion);
      });
    }
    for (const button of sources) {
      button.addEventListener('click', () => {
        const key = button.dataset.etSource;
        for (const source of sources) source.setAttribute('aria-pressed', String(source === button));
        button.dataset.reviewed = 'true';
        button.querySelector('[data-et-state]').textContent = 'Reviewed';
        const entry = story(key).cloneNode(true);
        entry.querySelector('[data-et-note]').remove();
        answer.replaceChildren(entry);
        answer.hidden = false;
        if (!read.has(key)) {
          read.add(key);
          updateAssessment();
        }
      });
    }
    lead.addEventListener('change', updateAssessment);
    check.addEventListener('change', updateAssessment);
    commit.addEventListener('click', () => {
      if (commit.disabled) return;
      const result = find('[data-et-result]').content.cloneNode(true);
      result.querySelector('[data-et-feedback]').textContent = explanation('lead-' + lead.value);
      result.querySelector('[data-et-next]').textContent = explanation('check-' + check.value);
      const report = [explanation('opening')];
      for (const button of sources) {
        const key = button.dataset.etSource;
        if (read.has(key)) report.push(story(key).querySelector('[data-et-note]').textContent);
      }
      report.push(explanation('handoff'), explanation('extra'));
      result.querySelector('[data-et-sample]').textContent = '“' + report.filter(Boolean).join(' ') + '”';
      debrief.replaceChildren(result);
      debrief.hidden = false;
      status.textContent = '';
      fdBedsideFocus(debrief.querySelector('[data-et-title]'));
    });
    find('[data-et-reset]').addEventListener('click', () => {
      switchVersion(versions[0].dataset.etVersion);
      fdBedsideFocus(sources[0]);
    });
    switchVersion(versions[0].dataset.etVersion);
  }
}

/* The reading supplies the patient replies, feedback and worked rounds sentences. */
function fdMountReplyThread(body) {
  const card = body.querySelector('#reply-thread-case');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const get = selector => card.querySelector(selector);
  const caseButtons = Array.from(card.querySelectorAll('[data-rt-case]'));
  const panels = Array.from(card.querySelectorAll('[data-rt-panel]'));
  const map = get('[data-rt-map]');
  const next = get('[data-rt-next]');
  const ask = get('[data-rt-ask]');
  const open = get('[data-rt-open]');
  const rounds = get('[data-rt-rounds]');
  const feedback = get('[data-rt-feedback]');
  let panel, phrases, selected;

  function drawMap() {
    const visible = phrases.filter(button => !button.closest('li').hidden);
    const count = visible.length + 1;
    const labels = map.querySelector('ol');
    const svg = map.querySelector('svg');
    const svgNode = (tag, attributes) => {
      const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
      return element;
    };
    const points = Array.from({length: count}, (_, i) => {
      const phrase = visible[i - 1];
      const returned = selected && selected === phrase && phrase.dataset.rtPhrase;
      return {x: (i + 0.5) * 400 / count, y: i === 0 || returned ? 26 : (i % 2 ? 36 : 46)};
    });
    labels.style.gridTemplateColumns = 'repeat(' + count + ', minmax(0, 1fr))';
    labels.replaceChildren();
    svg.replaceChildren();
    svg.append(svgNode('line', {class: 'rt-baseline', x1: points[0].x, y1: 26, x2: points[count - 1].x, y2: 26}));
    svg.append(svgNode('polyline', {class: 'rt-line', points: points.map(p => p.x + ',' + p.y).join(' ')}));
    points.forEach((point, i) => {
      const phrase = visible[i - 1];
      const active = Boolean(phrase && selected === phrase);
      const label = document.createElement('li');
      label.textContent = phrase ? phrase.querySelector('[data-rt-topic]').textContent : 'Question';
      label.classList.toggle('rt-current', active);
      labels.append(label);
      svg.append(svgNode('circle', {class: active || !i ? 'rt-dot rt-filled' : 'rt-dot', cx: point.x, cy: point.y, r: 4.5}));
      if (active && phrase.dataset.rtPhrase) {
        const origin = points[0].x;
        const end = point.x;
        svg.append(svgNode('path', {class: 'rt-return', d: 'M ' + end + ' 17 V 13 Q ' + end + ' 6 ' + (end - 8) + ' 6 H ' + (origin + 8) + ' Q ' + origin + ' 6 ' + origin + ' 13 V 17 m -4 -4 4 4 4 -4'}));
      }
    });
  }

  function clearChoice() {
    selected = null;
    for (const phrase of phrases) phrase.setAttribute('aria-pressed', 'false');
    feedback.textContent = '';
    rounds.hidden = true;
    rounds.querySelector('details').open = false;
    get('[data-rt-sample]').replaceChildren();
  }

  function updateControls() {
    const visible = phrases.filter(p => !p.closest('li').hidden);
    const redirected = visible.some(p => p.closest('[data-rt-redirect]'));
    next.hidden = redirected || phrases.slice(0, -1).every(p => !p.closest('li').hidden);
    ask.hidden = redirected || visible.some(p => p.dataset.rtPhrase);
    drawMap();
  }

  function restart(button) {
    for (const choice of caseButtons) choice.setAttribute('aria-pressed', String(choice === button));
    panel = panels.find(p => p.dataset.rtPanel === button.dataset.rtCase);
    for (const item of panels) item.hidden = item !== panel;
    phrases = Array.from(panel.querySelectorAll('[data-rt-phrase]'));
    phrases.forEach((phrase, i) => { phrase.closest('li').hidden = i > 0; });
    panel.querySelector('[data-rt-map-place]').append(map);
    map.hidden = false;
    const privacy = panel.dataset.rtPanel === 'eden';
    ask.firstElementChild.hidden = privacy;
    ask.lastElementChild.hidden = !privacy;
    clearChoice();
    updateControls();
  }

  function reveal(phrase) {
    clearChoice();
    phrase.closest('li').hidden = false;
    updateControls();
    phrase.focus();
  }

  function showChoice(phrase) {
    clearChoice();
    selected = phrase;
    const visible = phrases.filter(p => !p.closest('li').hidden);
    const privacy = panel.dataset.rtPanel === 'eden';
    let result;
    if (phrase) {
      phrase.setAttribute('aria-pressed', 'true');
      result = phrase.dataset.rtPhrase || (privacy ? 'concern' : 'detail');
    } else if (visible.some(p => p.dataset.rtPhrase)) {
      result = 'look';
    } else if (!next.hidden) {
      result = 'early';
    } else {
      result = privacy ? 'privacy' : 'open';
    }
    const content = get('template[data-rt-result="' + result + '"]').content;
    feedback.textContent = content.querySelector('p').textContent;
    const model = content.querySelector('blockquote');
    if (model) {
      const copy = model.cloneNode(true);
      const evidence = selected || visible[visible.length - 1];
      copy.querySelector('span').textContent = evidence.querySelector('[data-rt-quote]').textContent;
      get('[data-rt-sample]').replaceChildren(...copy.childNodes);
      rounds.hidden = false;
    }
    drawMap();
  }

  for (const button of caseButtons) button.addEventListener('click', () => restart(button));
  card.addEventListener('click', event => {
    const phrase = event.target.closest('[data-rt-phrase]');
    if (phrase && panel.contains(phrase)) showChoice(phrase);
  });
  next.addEventListener('click', () => reveal(phrases.find(p => p.closest('li').hidden)));
  ask.addEventListener('click', () => reveal(phrases[phrases.length - 1]));
  open.addEventListener('click', () => showChoice(null));
  get('[data-rt-restart]').addEventListener('click', () => {
    const current = caseButtons.find(b => b.getAttribute('aria-pressed') === 'true');
    restart(current);
    current.focus();
  });
  restart(caseButtons[0]);
}

function fdMountPerinatalComparison(body) {
  const interview = body.querySelector('#vp-perinatal');
  if (!interview || interview.dataset.mounted) return;
  interview.dataset.mounted = 'true';
  for (const button of interview.querySelectorAll('[data-vp-ask-other]')) {
    button.addEventListener('click', () => {
      const question = interview.querySelector('#' + button.dataset.vpAskOther);
      question.closest('.vp-card').open = true;
      question.open = true;
      question.querySelector('details').open = false;
      fdBedsideFocus(question.querySelector('summary'));
    });
  }
}

function fdMountBellInterview(body) {
  const card = body.querySelector('#bell-hearing');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const find = key => card.querySelector('#bell-' + key);
  const action = key => card.querySelector('[data-action="' + key + '"]');
  const art = find('illustration');
  const doorway = {
    src: art.getAttribute('src'), alt: art.alt, position: find('position').textContent,
    caption: find('caption').textContent, question: find('student-line').textContent,
    reply: find('patient-line').textContent, draft: find('note-text').textContent
  };
  const noteLabel = find('note-label').textContent;
  const initialPrompt = find('prompt').textContent;
  let turn;
  function field(key) {
    return turn.content.querySelector('[data-field="' + key + '"]');
  }

  function interview(stage) {
    turn = card.querySelector('template[data-bell-stage="' + stage + '"]');
    const seated = stage === 'chair';
    const canRevise = seated || stage === 'repeat';
    const image = seated ? field('art') : null;
    const src = image ? image.dataset.src : doorway.src;
    if (art.getAttribute('src') !== src) art.setAttribute('src', src);
    art.alt = image ? image.textContent : doorway.alt;
    find('position').textContent = seated ? field('position').textContent : doorway.position;
    find('caption').textContent = seated ? field('caption').textContent : doorway.caption;
    find('student-line').textContent = stage === 'ask' ? field('question').textContent : doorway.question;
    find('patient-line').textContent = turn ? field('reply').textContent : doorway.reply;
    find('note-label').textContent = noteLabel;
    find('note-text').textContent = doorway.draft;
    find('note').classList.remove('bell-revised');
    find('feedback').hidden = true;
    find('feedback').textContent = '';
    find('decision').hidden = false;
    find('prompt').textContent = canRevise ? 'Revise the rounds note' : stage === 'ask' ? 'Try it her way' : initialPrompt;
    for (const group of card.querySelectorAll('[data-bell-at]')) {
      group.hidden = !group.dataset.bellAt.split(' ').includes(stage);
    }
    if (canRevise) {
      const options = Array.from(turn.content.querySelectorAll('[data-field="supported"],[data-field="inference"]'));
      card.querySelectorAll('[data-bell-option]').forEach((button, i) => {
        button.dataset.action = options[i].dataset.field;
        button.textContent = options[i].textContent;
      });
    }
    action('seat').hidden = stage !== 'ask';
    action('repair').hidden = stage !== 'repeat';
    action('restart').hidden = stage === 'start';
    if (seated) find('scene').focus();
    else if (stage === 'start') find('title').focus();
    else find('exchange').focus();
  }

  card.addEventListener('click', event => {
    const button = event.target.closest('button[data-action]');
    if (!button || !card.contains(button)) return;
    switch (button.dataset.action) {
      case 'repeat': interview('repeat'); break;
      case 'ask': case 'repair': interview('ask'); break;
      case 'move': case 'seat': interview('chair'); break;
      case 'restart': interview('start'); break;
      case 'inference':
        find('feedback').textContent = field('feedback').textContent;
        find('feedback').hidden = false;
        find('feedback').focus();
        break;
      case 'supported':
        find('note-label').textContent = 'Revised rounds note';
        find('note-text').textContent = field('note').textContent;
        find('note').classList.add('bell-revised');
        find('decision').hidden = true;
        find('note').focus();
        break;
    }
  });
}

function fdMountDayroomHandoff(room) {
  const practice = room.querySelector('#vp-refusal-practice');
  if (!practice) return;
  const choices = practice.querySelectorAll('[data-vp-handoff-choice]');
  const feedback = practice.querySelector('[data-vp-handoff-feedback]');
  const worked = practice.querySelector('[data-vp-handoff-worked]');
  const replay = practice.querySelector('[data-vp-handoff-replay]');
  const status = practice.querySelector('[data-vp-audio-status]');
  const replyAudio = () => room.querySelector('audio[data-ag-clip="AG-12"]');

  function clearAnswer() {
    const audio = replyAudio();
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    replay.textContent = 'Replay Jules’s words';
    status.textContent = '';
    for (const choice of choices) choice.setAttribute('aria-pressed', 'false');
    for (const answer of feedback.querySelectorAll('[data-vp-answer]')) answer.hidden = true;
    feedback.hidden = true;
    worked.hidden = true;
  }

  for (const choice of choices) choice.addEventListener('click', () => {
    clearAnswer();
    const selection = choice.dataset.vpHandoffChoice;
    const answer = feedback.querySelector('[data-vp-answer="' + selection + '"]');
    choice.setAttribute('aria-pressed', 'true');
    answer.hidden = false;
    worked.hidden = selection !== 'account';
    feedback.hidden = false;
    answer.querySelector('h4').focus();
  });
  practice.querySelector('[data-vp-handoff-reset]').addEventListener('click', () => {
    clearAnswer();
    choices[0].focus();
  });

  replay.addEventListener('click', async () => {
    const audio = replyAudio();
    if (!audio) return;
    if (!audio.paused) {
      audio.pause();
      return;
    }
    try {
      status.textContent = '';
      audio.currentTime = 0;
      await audio.play();
    } catch (error) {
      if (error.name !== 'AbortError') status.textContent = 'Audio is unavailable. Jules’s words are printed above.';
    }
  });
  for (const type of ['play', 'pause', 'ended']) room.addEventListener(type, event => {
    if (event.target === replyAudio()) {
      replay.textContent = event.target.paused ? 'Replay Jules’s words' : 'Pause Jules’s reply';
    }
  }, true);
  room.addEventListener('toggle', () => {
    if (!feedback.hidden && practice.closest('details:not([open])')) clearAnswer();
  }, true);
}

function fdMountDayroomChoices(body) {
  const room = body.querySelector('#vp-dayroom');
  if (!room || room.dataset.mounted) return;
  room.dataset.mounted = 'true';
  fdMountDayroomHandoff(room);
  const choices = room.querySelectorAll('[data-vp-place]');
  const recheck = room.querySelector('#vp-recheck');
  const recordings = room.querySelectorAll('template[data-ag-player]');
  function syncRecordings() {
    for (const template of recordings) {
      const current = template.nextElementSibling;
      const player = current?.matches('.vp-audio') ? current : null;
      if (template.closest('[hidden], details:not([open])')) {
        if (player) {
          const audio = player.querySelector('audio');
          audio.pause();
          audio.removeAttribute('src');
          audio.load();
          player.remove();
        }
      } else if (!player) {
        const fragment = template.content.cloneNode(true);
        const audio = fragment.querySelector('audio');
        audio.src = 'audio/jules-agitation/' + audio.dataset.agClip + '.mp3';
        template.after(fragment);
      }
    }
  }
  new MutationObserver(syncRecordings).observe(room, {
    subtree: true, attributes: true, attributeFilter: ['hidden', 'open']
  });
  syncRecordings();
  room.addEventListener('play', event => {
    if (!event.target.matches('audio[data-ag-clip]')) return;
    for (const other of room.querySelectorAll('audio[data-ag-clip]')) {
      if (other !== event.target && !other.paused) other.pause();
    }
  }, true);
  for (const choice of choices) choice.addEventListener('click', () => {
    if (choice.getAttribute('aria-pressed') === 'true') return;
    const selectedPanel = room.querySelector('#' + choice.getAttribute('aria-controls'));
    recheck.hidden = false;
    recheck.open = false;
    for (const disclosure of recheck.querySelectorAll('details[open]')) disclosure.open = false;
    for (const history of recheck.querySelectorAll('[data-vp-first-step]')) {
      history.textContent = selectedPanel.querySelector('[data-vp-opening]').textContent;
    }
    for (const option of choices) {
      const selected = option === choice;
      option.setAttribute('aria-pressed', String(selected));
      const result = room.querySelector('#' + option.getAttribute('aria-controls'));
      result.hidden = !selected;
      if (!selected) result.querySelector('details').open = false;
    }
    room.querySelector('.vp-announcement').textContent = selectedPanel.querySelector('blockquote').textContent;
  });
}

function fdMountCatatoniaFrames(body) {
  const caseCard = body.querySelector('#vp-catatonia');
  if (!caseCard || caseCard.dataset.mounted) return;
  caseCard.dataset.mounted = 'true';
  const momentButtons = [...caseCard.querySelectorAll('[data-kit-moment]')];
  const frames = caseCard.querySelector('#kit-frames');
  const pair = caseCard.querySelector('[data-kit-pair]');
  const practice = caseCard.querySelector('[data-vp-compare]');
  const status = caseCard.querySelector('[role="status"]');
  const handoffs = practice.querySelectorAll('.vp-handoff');
  let current = 'breakfast';
  let viewedLater = false;
  let paired = false;

  function render() {
    for (const button of momentButtons) {
      const selected = button.dataset.kitMoment === current;
      button.setAttribute('aria-pressed', String(selected && !paired));
      caseCard.querySelector('#' + button.getAttribute('aria-controls')).hidden = !selected && !paired;
    }
    frames.classList.toggle('is-paired', paired);
    pair.setAttribute('aria-pressed', String(paired));
    pair.textContent = paired ? 'Show one frame' : 'Compare both frames';
    caseCard.querySelector('.kit-actions').hidden = practice.hidden = !viewedLater;
    caseCard.querySelector('[data-vp-compare-hint]').hidden = viewedLater;
  }

  for (const button of momentButtons) button.addEventListener('click', () => {
    current = button.dataset.kitMoment;
    if (current === 'later') viewedLater = true;
    paired = false;
    render();
    status.textContent = current === 'later' ? 'Showing the bedside recheck. Handoff practice is available below.' : 'Showing breakfast.';
  });

  pair.addEventListener('click', () => {
    if (!viewedLater) return;
    paired = !paired;
    render();
    status.textContent = paired ? 'Showing both moments.' : 'Showing one moment.';
  });

  // The reader opens details for search and printing. Only the learner's own reveal supplies the answer.
  for (const handoff of handoffs) {
    const answer = handoff.querySelector('p');
    const sample = answer.textContent;
    answer.textContent = '';
    handoff.querySelector('summary').addEventListener('click', event => {
      event.preventDefault();
      if (!viewedLater) return;
      const reveal = !(handoff.open && answer.textContent);
      answer.textContent = reveal ? sample : '';
      handoff.open = reveal;
    });
  }
  caseCard.querySelector('[data-kit-reset]').addEventListener('click', () => {
    current = 'breakfast';
    viewedLater = paired = false;
    for (const handoff of handoffs) {
      handoff.open = false;
      handoff.querySelector('p').textContent = '';
    }
    render();
    momentButtons[0].focus();
    status.textContent = 'Practice restarted at breakfast.';
  });
}

function fdBedsideFocus(control) {
  const section = control.closest('.sec-c');
  if (section && !section.classList.contains('open')) section.querySelector('.sec-h button').click();
  control.focus({preventScroll: true});
  control.scrollIntoView({block: 'center'});
}

function fdMountOcdDrawer(body) {
  const card = body.querySelector('[data-ocd-drawer]');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const find = name => card.querySelector('#ocd-' + name);
  const read = (source, key) => source.querySelector('[data-copy="' + key + '"]').textContent;
  const common = find('copy').content;
  const accounts = Array.from(card.querySelectorAll('template[data-account]'));
  const replies = card.querySelectorAll('button[data-story]');
  const questions = card.querySelectorAll('button[data-question]');
  const radios = card.querySelectorAll('input[type="radio"]');
  const drawer = find('drawer');
  const earlyLabel = drawer.getAttribute('aria-label');
  const earlyNote = find('scene-note').textContent;
  const states = new Map();
  let current;

  function resetMaps() {
    for (const account of accounts) {
      states.set(account.dataset.account, { account, before: '', after: '', verified: false, question: '' });
    }
  }

  function showMoment(later) {
    drawer.setAttribute('aria-pressed', String(later));
    drawer.setAttribute('aria-label', later ? 'Return to the 7:45 breakfast call' : earlyLabel);
    find('scene-note').textContent = later ? read(common, 'later') : earlyNote;
    if (later) find('interview').hidden = find('reset').hidden = false;
  }

  function clearFeedback() {
    find('map-feedback').hidden = true;
    find('map-feedback').textContent = '';
  }

  function followSource(state) {
    return state.account.content.querySelector('[data-follow="' + state.question + '"]');
  }

  function renderFollow() {
    const question = current && current.question;
    const source = question && followSource(current);
    find('next').hidden = !current || !current.verified;
    find('exchange').hidden = find('other').hidden = !source;
    for (const button of questions) button.setAttribute('aria-pressed', String(button.dataset.question === question));
    for (const key of ['answer', 'reason', 'handoff']) find(key).textContent = source ? read(source, key) : '';
    const finished = Array.from(states.values()).every(state => state.verified && state.question);
    const comparison = find('comparison');
    comparison.hidden = !finished;
    if (!finished) comparison.open = false;
    for (const [key, state] of states) {
      find('echo-' + key).textContent = finished
        ? read(common, 'echo-' + state.question) + ' ' + read(followSource(state), 'answer')
        : '';
    }
  }

  function alternate() {
    return accounts.find(account => account !== current.account).dataset.account;
  }

  function selectAccount(key) {
    current = states.get(key);
    for (const button of replies) {
      const active = button.dataset.story === key;
      button.setAttribute('aria-pressed', String(active));
      if (active) find('reply-label').textContent = button.textContent + ' · Patient';
    }
    find('quote').textContent = read(current.account.content, 'quote');
    find('reply').hidden = find('work').hidden = false;
    for (const input of radios) input.checked = current[input.name.slice(4)] === input.value;
    find('other').textContent = read(common, 'other-' + alternate());
    clearFeedback();
    renderFollow();
    fdBedsideFocus(find('quote'));
  }

  resetMaps();
  drawer.addEventListener('click', () => showMoment(drawer.getAttribute('aria-pressed') !== 'true'));
  for (const button of replies) button.addEventListener('click', () => selectAccount(button.dataset.story));
  for (const input of radios) input.addEventListener('change', () => {
    current[input.name.slice(4)] = input.value;
    current.verified = false;
    current.question = '';
    clearFeedback();
    renderFollow();
  });
  find('check').addEventListener('click', () => {
    const { account, before, after } = current;
    let message;
    if (!before || !after) message = read(common, 'missing');
    else if (before !== account.dataset.before) message = read(account.content, 'before-hint');
    else if (after !== account.dataset.after) message = read(account.content, 'after-hint');
    current.verified = !message;
    find('map-feedback').textContent = message || read(common, 'matched');
    find('map-feedback').hidden = false;
    renderFollow();
    if (current.verified) fdBedsideFocus(find('next-title'));
  });
  for (const button of questions) button.addEventListener('click', () => {
    current.question = button.dataset.question;
    renderFollow();
    fdBedsideFocus(find('answer'));
  });
  find('other').addEventListener('click', () => selectAccount(alternate()));
  find('reset').addEventListener('click', () => {
    current = null;
    resetMaps();
    showMoment(false);
    for (const button of replies) button.setAttribute('aria-pressed', 'false');
    for (const input of radios) input.checked = false;
    for (const key of ['interview','reply','work','reset']) find(key).hidden = true;
    for (const key of ['quote','reply-label']) find(key).textContent = '';
    clearFeedback();
    renderFollow();
    fdBedsideFocus(drawer);
  });
}

function fdMountImaniGrounding(body) {
  const bedside = body.querySelector('#imani-grounding');
  const handoff = body.querySelector('#imani-handoff');
  if (!bedside || !handoff || bedside.dataset.mounted) return;
  bedside.dataset.mounted = 'true';

  const choices = bedside.querySelectorAll('[data-preference]');
  const reports = handoff.querySelectorAll('[data-report]');
  const listen = bedside.querySelector('[data-listen]');
  const listenLabel = listen.textContent;
  const ready = handoff.querySelector('[data-ready]');
  let branch;

  function selectReport(selected) {
    for (const report of reports) report.setAttribute('aria-pressed', String(report === selected));
    const matches = selected && selected.dataset.report === branch.dataset.branch;
    handoff.querySelector('[data-handoff]').hidden = !matches;
    handoff.querySelector('[data-sample]').textContent = matches ? branch.content.querySelector('[data-report]').textContent : '';
    const feedback = handoff.querySelector('[data-feedback]');
    feedback.textContent = '';
    if (selected) feedback.textContent = matches ? 'That matches Imani’s words.' : 'Read Imani’s last line again. What did Imani actually tell you?';
  }

  function showReply(heard) {
    listen.setAttribute('aria-expanded', String(heard));
    listen.textContent = heard ? 'Hide Imani’s response' : listenLabel;
    bedside.querySelector('#imani-after').hidden = !heard;
    bedside.querySelector('[data-after]').textContent = heard ? branch.content.querySelector('[data-reply]').textContent : '';
    bedside.querySelector('[data-follow]').textContent = heard ? branch.content.querySelector('[data-follow]').textContent : '';
    ready.hidden = !heard;
    handoff.querySelector('[data-locked]').hidden = heard;
    selectReport(null);
  }

  for (const choice of choices) choice.addEventListener('click', () => {
    if (choice.getAttribute('aria-pressed') === 'true') return;
    for (const option of choices) option.setAttribute('aria-pressed', String(option === choice));
    branch = bedside.querySelector('template[data-branch="' + choice.dataset.preference + '"]');
    bedside.querySelector('[data-line]').textContent = branch.content.querySelector('[data-line]').textContent;
    bedside.querySelector('#imani-turn').hidden = false;
    showReply(false);
  });
  listen.addEventListener('click', () => showReply(listen.getAttribute('aria-expanded') !== 'true'));
  for (const report of reports) report.addEventListener('click', () => selectReport(report));
  bedside.querySelector('[data-next]').addEventListener('click', () => fdBedsideFocus(reports[0]));
  handoff.querySelector('[data-back]').addEventListener('click', () => {
    fdBedsideFocus(bedside.querySelector('[data-preference][aria-pressed="true"]') || choices[0]);
  });
}

function fdMountHomeDoseHistory(body) {
  const card = body.querySelector('#home-dose-history');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const get = id => card.querySelector('#mh-' + id);
  const copy = Object.fromEntries(Array.from(get('copy').content.children,
    row => [row.dataset.copy, row.textContent]));
  const sources = {rx: 'order-line', fill: 'fill-line'};
  const claims = card.querySelectorAll('[data-claim]');
  const nights = get('nights');
  const recordInputs = nights.querySelectorAll('input');
  const opened = new Set();
  const pending = get('dose-line').textContent;
  const unopened = get('order-line').textContent;
  const openLabel = get('rx').querySelector('.mh-state').textContent;
  let history = 'unopened';

  function clearHandoff() {
    get('handoff').textContent = '';
    get('final').hidden = true;
    get('practice').open = false;
    get('dose-line').textContent = pending;
    get('dose-row').classList.remove('mh-complete');
    get('revision-feedback').hidden = true;
  }

  function clearInterview() {
    clearHandoff();
    for (const input of recordInputs) input.checked = false;
    get('quote').textContent = '';
    get('reply').hidden = get('revise').hidden = true;
    get('hear').hidden = false;
    get('hear').setAttribute('aria-expanded', 'false');
  }

  function hear(nextHistory) {
    clearInterview();
    history = nextHistory;
    get('quote').textContent = copy[history + '-quote'];
    get('hear').hidden = true;
    get('hear').setAttribute('aria-expanded', 'true');
    get('reply').hidden = get('revise').hidden = false;
    get('quote').focus();
  }

  for (const [key, line] of Object.entries(sources)) get(key).addEventListener('click', () => {
    opened.add(key);
    for (const id of opened) {
      get(id).setAttribute('aria-pressed', String(id === key));
      get(id).querySelector('.mh-state').textContent = id === key ? 'Reading' : 'Reviewed';
    }
    get('record-label').textContent = copy[key + '-label'];
    get('record-copy').textContent = copy[key + '-full'];
    get('record').hidden = false;
    get(line).textContent = copy[key + '-line'];
    get('interim').hidden = opened.size < 2;
    get('reset').hidden = false;
    if (opened.size === 2) get('status').textContent = 'Both records reviewed. Choose a handoff below.';
  });

  for (const choice of claims) choice.addEventListener('click', () => {
    const key = choice.dataset.claim;
    for (const option of claims) option.setAttribute('aria-pressed', String(option === choice));
    clearInterview();
    get('ask').hidden = key !== 'open';
    get('claim-feedback').hidden = key === 'open';
    get('claim-feedback').textContent = key === 'open' ? '' : copy[key];
    if (key === 'open') get('ask-title').focus();
  });

  get('hear').addEventListener('click', () => hear('unopened'));
  get('other').addEventListener('click', () => hear(history === 'unopened' ? 'friday' : 'unopened'));
  nights.addEventListener('change', clearHandoff);
  get('check').addEventListener('click', () => {
    const friday = nights.querySelector('[name="mh-fri"]:checked');
    const saturday = nights.querySelector('[name="mh-sat"]:checked');
    if (!friday || !saturday || friday.value !== (history === 'friday' ? 'taken' : 'none') || saturday.value !== 'none') {
      clearHandoff();
      get('revision-feedback').textContent = !friday || !saturday ? copy.partial : copy[history + '-coach'];
      get('revision-feedback').hidden = false;
      return;
    }
    const dose = copy[history + '-dose'];
    get('revision-feedback').hidden = true;
    get('dose-line').textContent = dose;
    get('dose-row').classList.add('mh-complete');
    get('handoff').textContent = '“' + copy.handoff + ' ' + dose + '”';
    get('final').hidden = false;
    get('final-title').focus();
  });

  get('reset').addEventListener('click', () => {
    opened.clear();
    clearInterview();
    for (const choice of claims) choice.setAttribute('aria-pressed', 'false');
    for (const [key, line] of Object.entries(sources)) {
      get(key).setAttribute('aria-pressed', 'false');
      get(key).querySelector('.mh-state').textContent = openLabel;
      get(line).textContent = unopened;
    }
    get('record-label').textContent = get('record-copy').textContent = '';
    get('claim-feedback').hidden = get('interim').hidden = get('ask').hidden = get('record').hidden = true;
    get('reset').hidden = true;
    get('rx').focus();
    get('status').textContent = 'Case restarted.';
  });
}

function fdMountBreakfastHistory(body) {
  const card = body.querySelector('#impulse-breakfast');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const field = name => card.querySelector('[data-bf="' + name + '"]');
  const versions = Array.from(card.querySelectorAll('button[data-version]'));
  const sources = Array.from(card.querySelectorAll('button[data-source]'));
  const choices = Array.from(card.querySelectorAll('button[data-handoff]'));
  const common = card.querySelector('template[data-breakfast-common]').content;
  const copy = (template, key) => template.querySelector('[data-copy="' + key + '"]').textContent;
  const heard = new Set();
  let version, history, activeSource;

  function clearHandoff() {
    for (const button of choices) button.setAttribute('aria-pressed', 'false');
    for (const key of ['feedback', 'handoff-output', 'debrief', 'compare']) field(key).hidden = true;
    for (const key of ['text', 'feedback', 'reasoning']) field(key).replaceChildren();
    field('debrief').open = false;
  }

  function paintTimeline() {
    const account = field('account');
    account.hidden = !activeSource;
    for (const button of sources) {
      const key = button.dataset.source;
      const row = button.closest('[data-row]');
      const active = key === activeSource;
      const opened = heard.has(key);
      row.dataset.opened = String(opened);
      button.setAttribute('aria-expanded', String(active));
      button.querySelector('[data-bf-sign]').textContent = active ? '−' : opened ? '↺' : '+';
      const detail = button.querySelector('[data-bf-detail]');
      detail.hidden = !opened;
      detail.textContent = opened ? copy(history, key + '-detail') : '';
      if (active) {
        row.append(account);
        button.setAttribute('aria-controls', account.id);
      } else {
        button.removeAttribute('aria-controls');
      }
    }
    field('question').textContent = activeSource ? copy(common, 'ask-' + activeSource) : '';
    field('quote').textContent = activeSource ? '“' + copy(history, activeSource + '-quote') + '”' : '';
    field('progress').textContent = heard.size + ' of ' + sources.length + ' heard';
    field('handoffs').hidden = heard.size === 0;
  }

  function enter(id) {
    history = card.querySelector('template[data-breakfast-history="' + id + '"]').content;
    version = id;
    activeSource = null;
    heard.clear();
    for (const button of versions) button.setAttribute('aria-pressed', String(button.dataset.version === id));
    clearHandoff();
    paintTimeline();
  }

  function feedbackFor(choice) {
    if (choice === 'pattern') {
      if (heard.has('sister') && version === 'b') return 'sister-change';
      if (!heard.has('nurse')) return 'need-nurse';
      if (!heard.has('sister')) return 'need-pattern';
    }
    if (choice === 'change') {
      if (heard.has('patient') && version === 'a') return 'tired';
      if (heard.has('sister') && version === 'a') return 'usual';
      if (!heard.has('patient')) return 'need-patient';
      if (!heard.has('sister')) return 'need-change';
    }
    return null;
  }

  for (const button of versions) button.addEventListener('click', () => {
    if (version !== button.dataset.version) enter(button.dataset.version);
  });
  for (const button of sources) button.addEventListener('click', () => {
    const key = button.dataset.source;
    if (!heard.has(key)) {
      heard.add(key);
      clearHandoff();
    }
    activeSource = activeSource === key ? null : key;
    paintTimeline();
  });
  for (const button of choices) button.addEventListener('click', () => {
    const choice = button.dataset.handoff;
    clearHandoff();
    button.setAttribute('aria-pressed', 'true');
    const reason = feedbackFor(choice);
    if (reason) {
      field('feedback').textContent = copy(common, reason);
      field('feedback').hidden = false;
      return;
    }
    const text = field('text');
    text.append(copy(common, 'opening'), ' ');
    for (const key of ['patient', 'nurse', 'sister']) {
      if (!heard.has(key)) continue;
      const fact = document.createElement('span');
      fact.dataset.fact = key;
      fact.textContent = copy(history, key + '-fact');
      text.append(fact, ' ');
    }
    text.append(copy(common, 'end-' + choice));
    field('handoff-output').hidden = false;
    if (heard.size === sources.length) {
      field('reasoning').textContent = copy(history, 'debrief');
      field('debrief').hidden = field('compare').hidden = false;
    }
  });
  field('compare').addEventListener('click', () => {
    enter(version === 'a' ? 'b' : 'a');
    versions.find(button => button.dataset.version === version).focus();
  });
  enter('a');
}

function fdMountAlexTiming(body) {
  const card = body.querySelector('#alex-timing');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const get = id => card.querySelector('#at-' + id);
  const copy = Object.fromEntries(Array.from(get('copy').content.children,
    item => [item.dataset.copy, item.textContent]));
  const dates = ['before', 'after'];
  const reasons = ['before', 'after', 'certain'];
  const questions = ['prior', 'course'];
  const initialLabel = get('call-label').textContent;
  const initialHint = get('map-hint').textContent;
  let version = null;

  function select(group, keys, active) {
    for (const key of keys) get(group + '-' + key).setAttribute('aria-pressed', String(key === active));
  }

  function clearNote() {
    select('check', questions, null);
    get('note').textContent = '';
    get('sample').hidden = true;
    get('evidence').open = false;
  }

  function clearReasoning() {
    clearNote();
    select('reason', reasons, null);
    get('reason-feedback').hidden = get('next-step').hidden = true;
  }

  function drawPlacement(side) {
    get('map').dataset.placement = side || 'unknown';
    select('place', dates, side);
    for (const key of dates) {
      const pin = get('place-' + key);
      pin.disabled = !version;
      pin.querySelector('b').textContent = key === side ? '✓' : '+';
    }
    get('call-label').textContent = side ? copy[side + '-day'] + ' · First unusual call at 3 a.m.' : initialLabel;
  }

  function loadStory(next) {
    version = next;
    clearReasoning();
    drawPlacement(null);
    get('reasoning').hidden = get('placement-feedback').hidden = true;
    get('callback').hidden = get('switch').hidden = get('restart').hidden = !next;
    get('hear').hidden = Boolean(next);
    get('hear').setAttribute('aria-expanded', String(Boolean(next)));
    get('map-hint').textContent = next ? 'Tap the day of the first unusual call.' : initialHint;
    get('caller').textContent = next ? copy[next + '-label'] : '';
    get('quote').textContent = next ? copy[next + '-quote'] : '';
    get(next ? 'caller' : 'hear').focus();
    get('status').textContent = next ? 'New callback. Place the first unusual call on the timeline.' : 'Started again.';
  }

  get('hear').addEventListener('click', () => loadStory('before'));
  get('switch').addEventListener('click', () => loadStory(version === 'before' ? 'after' : 'before'));
  get('restart').addEventListener('click', () => loadStory(null));
  for (const side of dates) get('place-' + side).addEventListener('click', () => {
    clearReasoning();
    const correct = side === version;
    drawPlacement(correct ? side : null);
    get('reasoning').hidden = !correct;
    get('placement-feedback').hidden = correct;
    get('placement-feedback').textContent = correct ? '' : copy[version + '-coached'];
    if (correct) {
      get('status').textContent = copy[side + '-day'] + ' placed. Choose how that changes your differential.';
      get('rh').focus();
    }
  });
  for (const reason of reasons) get('reason-' + reason).addEventListener('click', () => {
    clearNote();
    select('reason', reasons, reason);
    const fits = version === reason;
    get('reason-feedback').hidden = fits;
    get('next-step').hidden = !fits;
    get('reason-feedback').textContent = fits ? '' : copy[reason === 'certain' ? 'overclaim' : version + '-mismatch'];
    if (fits) get('nh').focus();
  });
  for (const question of questions) get('check-' + question).addEventListener('click', () => {
    select('check', questions, question);
    get('note').textContent = '“' + [copy.intro, copy[version + '-interpretation'], copy[question]].join(' ') + '”';
    get('sample').hidden = false;
    get('sh').focus();
  });
}

function fdMountEveningCalls(body) {
  const card = body.querySelector('#evening-calls');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const find = id => card.querySelector('#ec-' + id);
  const copy = Object.fromEntries(Array.from(find('copy').content.children,
    item => [item.dataset.copy, item.textContent]));
  const calls = ['before', 'week'];
  const heard = new Set();
  const initialLabel = find('annotation-before').textContent;
  let current = null;

  function drawCalls() {
    for (const call of calls) {
      const open = call === current;
      const button = find('call-' + call);
      button.setAttribute('aria-expanded', String(open));
      button.dataset.heard = String(heard.has(call));
      button.querySelector('.symbol').textContent = open ? '−' : '+';
      find('quote-' + call).hidden = !open;
      find('annotation-' + call).textContent = heard.has(call) ? copy[call] : initialLabel;
    }
    find('count').textContent = heard.size + ' of 2 heard';
    find('meaning-panel').hidden = heard.size !== calls.length;
    find('reset').hidden = heard.size === 0;
  }

  function press(group, key) {
    for (const button of group.querySelectorAll('button[aria-pressed]')) {
      button.setAttribute('aria-pressed', String(button.id === 'ec-' + key));
    }
  }
  function clearRounds() {
    press(find('rounds-panel'), null);
    find('feedback').hidden = find('sample').hidden = true;
    find('feedback').textContent = '';
  }

  for (const call of calls) find('call-' + call).addEventListener('click', () => {
    heard.add(call);
    current = current === call ? null : call;
    drawCalls();
    const transcript = current ? find('quote-' + current).innerText + ' ' : '';
    find('status').textContent = transcript + find('count').textContent +
      (heard.size === calls.length ? '. Choose a follow-up question below.' : '.');
  });

  for (const ask of ['ask-fewer', 'ask-miss']) find(ask).addEventListener('click', () => {
    clearRounds();
    press(find('meaning-panel'), ask);
    find('meaning-words').textContent = copy[ask];
    find('meaning-reply').hidden = false;
    const heardMeaning = ask === 'ask-miss';
    find('retry').hidden = heardMeaning;
    find('rounds-panel').hidden = !heardMeaning;
    find('status').textContent = copy[ask] + ' ' +
      (heardMeaning ? 'The rounds choices are available below.' : find('retry').textContent);
  });

  for (const line of ['line-fewer', 'line-role', 'line-conflict']) find(line).addEventListener('click', () => {
    press(find('rounds-panel'), line);
    const grounded = line === 'line-role';
    find('sample').hidden = !grounded;
    find('feedback').hidden = grounded;
    find('feedback').textContent = grounded ? '' : copy[line];
  });

  find('reset').addEventListener('click', () => {
    current = null;
    heard.clear();
    drawCalls();
    clearRounds();
    press(find('meaning-panel'), null);
    find('meaning-words').textContent = '';
    find('meaning-reply').hidden = find('retry').hidden = find('rounds-panel').hidden = true;
    find('status').textContent = 'Started again. Choose either evening call.';
    find('call-before').focus();
  });
}

function fdMountDinnerMap(body) {
  const card = body.querySelector('#dinner-map');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const find = id => card.querySelector('#dm-' + id);
  const copy = Object.fromEntries(Array.from(find('copy').content.querySelectorAll('[data-copy]'),
    piece => [piece.dataset.copy, piece.textContent]));
  const stops = ['route', 'kitchen', 'dinner'];
  const claims = ['requested', 'confirmed'];
  const replies = ['pending', 'ready'];
  const initialPrompt = find('evidence').textContent;
  const heard = new Set();
  let report = null;

  function drawMap() {
    find('pin-pantry').hidden = find('pin-home').hidden = !heard.has('route');
    find('pin-kitchen').hidden = !heard.has('kitchen');
    const meal = find('pin-meal');
    meal.hidden = !heard.has('dinner');
    meal.textContent = meal.dataset[report || 'requested'];
    meal.classList.toggle('dm-verified', report === 'ready');
    find('count').textContent = find('count').dataset.format.replace('{n}', heard.size);
    find('reset').hidden = heard.size === 0;
    find('handoff').hidden = heard.size !== stops.length;
  }

  function clearClaim() {
    claims.forEach(key => find('claim-' + key).setAttribute('aria-pressed', 'false'));
    for (const id of ['claim-feedback', 'team-note']) find(id).hidden = true;
    find('claim-feedback').textContent = find('note-text').textContent = '';
  }

  function enableClaims(enabled) {
    claims.forEach(key => { find('claim-' + key).disabled = !enabled; });
  }

  function ask(key) {
    const open = find('quote-' + key).hidden;
    heard.add(key);
    for (const stop of stops) {
      const active = open && stop === key;
      find('stop-' + stop).setAttribute('aria-expanded', String(active));
      find('quote-' + stop).hidden = !active;
    }
    find('map-' + key).textContent = find('map-' + key).dataset.fact;
    find('stop-' + key).closest('li').classList.add('dm-heard');
    drawMap();
    find('announce').textContent = find('count').textContent +
      (heard.size === stops.length ? '. The handoff is available below.' : '.');
  }

  function chooseClaim(key) {
    clearClaim();
    find('claim-' + key).setAttribute('aria-pressed', 'true');
    if ((key === 'confirmed') !== (report === 'ready')) {
      find('claim-feedback').textContent = copy['feedback-' + (report || 'requested')];
      find('claim-feedback').hidden = false;
      return;
    }
    find('note-text').textContent = copy.account + ' ' + copy[report ? report + '-summary' : 'requested'];
    find('team-note').hidden = false;
    find('call-unit').hidden = !find('callback').hidden;
  }

  function hearCallback(key) {
    clearClaim();
    report = key;
    drawMap();
    enableClaims(true);
    replies.forEach(reply => find('reply-' + reply).setAttribute('aria-pressed', String(reply === key)));
    find('nurse-quote').textContent = copy[key + '-quote'];
    find('nurse-report').hidden = false;
    find('evidence').textContent = copy['after-call'];
    find('announce').textContent = copy[key + '-quote'] + ' Revise the handoff below.';
  }

  stops.forEach(key => find('stop-' + key).addEventListener('click', () => ask(key)));
  claims.forEach(key => find('claim-' + key).addEventListener('click', () => chooseClaim(key)));
  replies.forEach(key => find('reply-' + key).addEventListener('click', () => hearCallback(key)));
  find('call-unit').addEventListener('click', () => {
    clearClaim();
    enableClaims(false);
    find('evidence').textContent = copy['await-call'];
    find('callback').hidden = false;
    find('call-unit').hidden = true;
    find('call-unit').setAttribute('aria-expanded', 'true');
    find('reply-pending').focus();
  });
  find('reset').addEventListener('click', () => {
    heard.clear();
    report = null;
    drawMap();
    clearClaim();
    enableClaims(true);
    for (const key of stops) {
      find('map-' + key).textContent = '';
      find('stop-' + key).closest('li').classList.remove('dm-heard');
      find('stop-' + key).setAttribute('aria-expanded', 'false');
      find('quote-' + key).hidden = true;
    }
    for (const id of ['call-unit', 'callback', 'nurse-report']) find(id).hidden = true;
    replies.forEach(key => find('reply-' + key).setAttribute('aria-pressed', 'false'));
    find('call-unit').setAttribute('aria-expanded', 'false');
    find('evidence').textContent = initialPrompt;
    find('nurse-quote').textContent = '';
    find('announce').textContent = 'Started again. The evening map is empty.';
    find('stop-route').focus();
  });
}

function fdMountTherapyChain(body) {
  const card = body.querySelector('#therapy-chain');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const find = id => card.querySelector('#tc-' + id);
  const slots = Array.from(card.querySelectorAll('[data-slot]'));
  const moments = card.querySelectorAll('[data-moment]');
  const prompts = slots.map(slot => slot.querySelector('[data-link-text]').textContent);
  const completed = new Set();
  let activeSlot;
  let chosenMoment;

  function getTemplate(kind, key) {
    return find(kind + '-' + key).content;
  }
  function press(buttons, selected) {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button === selected));
  }
  function showOptions(group, template) {
    const buttons = template.querySelector('[data-' + group + ']').children;
    find(group).replaceChildren(...Array.from(buttons, button => button.cloneNode(true)));
  }
  function drawMap() {
    slots.forEach((slot, index) => {
      const key = slot.dataset.slot;
      const complete = completed.has(key);
      const record = getTemplate('link', key);
      slot.setAttribute('aria-expanded', String(slot === activeSlot));
      slot.dataset.filled = String(complete);
      slot.querySelector('.tc-symbol').textContent = complete ? '✓' : '＋';
      slot.querySelector('.case-kicker').textContent =
        (complete ? 'Patient · ' : 'Missing link · ') + record.querySelector('[data-name]').textContent;
      slot.querySelector('[data-link-text]').textContent = complete ? record.querySelector('[data-saved]').textContent : prompts[index];
    });
    find('count').textContent = find('count').dataset.format.replace('{n}', completed.size);
  }
  function clearAnswer() {
    for (const id of ['reply', 'add-link', 'fill-feedback']) find(id).hidden = true;
    find('answer').textContent = find('fill-feedback').textContent = '';
    find('fills').replaceChildren();
  }
  function clearOffer() {
    chosenMoment = null;
    press(moments, null);
    for (const id of ['offer-script', 'offer-reply', 'debrief', 'try-moment']) find(id).hidden = true;
    for (const id of ['offer-line', 'their-preference', 'plan-summary']) find(id).textContent = '';
    find('make-offer').hidden = false;
  }
  function closeInterview() {
    activeSlot = null;
    find('interview').hidden = true;
    clearAnswer();
    drawMap();
    find('offer').hidden = completed.size !== slots.length;
  }
  function hear(question) {
    const record = getTemplate('link', activeSlot.dataset.slot);
    const invited = question.dataset.question === 'invite';
    press(find('questions').children, question);
    find('answer').textContent = record.querySelector(invited ? '[data-reply]' : '[data-correction]').textContent;
    find('reply').hidden = false;
    find('fill-feedback').hidden = true;
    find('add-link').hidden = !invited;
    if (invited) showOptions('fills', record);
  }
  for (const slot of slots) slot.addEventListener('click', () => {
    activeSlot = slot;
    const record = getTemplate('link', slot.dataset.slot);
    clearOffer();
    clearAnswer();
    drawMap();
    find('offer').hidden = true;
    find('interview').hidden = find('reset').hidden = false;
    find('interview-title').textContent = record.querySelector('[data-title]').textContent;
    showOptions('questions', record);
    if (completed.has(slot.dataset.slot)) hear(find('questions').querySelector('[data-question="invite"]'));
    fdBedsideFocus(find('interview-title'));
  });
  find('questions').addEventListener('click', event => {
    const button = event.target.closest('[data-question]');
    if (button && activeSlot) hear(button);
  });
  find('fills').addEventListener('click', event => {
    const button = event.target.closest('[data-fill]');
    if (!button || !activeSlot) return;
    const key = activeSlot.dataset.slot;
    const record = getTemplate('link', key);
    press(find('fills').children, button);
    if (button.dataset.fill === 'inferred') {
      find('fill-feedback').hidden = false;
      find('fill-feedback').textContent = record.querySelector('[data-feedback]').textContent;
      return;
    }
    completed.add(key);
    closeInterview();
    find('announce').textContent = record.querySelector('[data-saved]').textContent + ' ' + find('count').textContent;
    fdBedsideFocus(slots.find(slot => !completed.has(slot.dataset.slot)) || find('offer-title'));
  });
  find('back').addEventListener('click', () => {
    const previous = activeSlot;
    closeInterview();
    fdBedsideFocus(previous);
  });
  for (const moment of moments) moment.addEventListener('click', () => {
    clearOffer();
    chosenMoment = getTemplate('moment', moment.dataset.moment);
    press(moments, moment);
    find('offer-line').textContent = chosenMoment.querySelector('[data-line]').textContent;
    find('offer-script').hidden = false;
  });
  find('make-offer').addEventListener('click', () => {
    if (!chosenMoment || completed.size !== slots.length) return;
    find('their-preference').textContent = chosenMoment.querySelector('[data-reply]').textContent;
    find('plan-summary').textContent = chosenMoment.querySelector('[data-plan]').textContent;
    for (const id of ['offer-reply', 'debrief', 'try-moment']) find(id).hidden = false;
    find('make-offer').hidden = true;
    fdBedsideFocus(find('offer-reply'));
  });
  find('try-moment').addEventListener('click', () => {
    clearOffer();
    fdBedsideFocus(moments[0]);
  });
  find('reset').addEventListener('click', () => {
    completed.clear();
    clearOffer();
    closeInterview();
    find('reset').hidden = true;
    find('announce').textContent = find('count').textContent;
    fdBedsideFocus(slots[0]);
  });
}

function fdMountElenaVisit(body) {
  const card = body.querySelector('#elena-visit');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const find = selector => card.querySelector(selector);
  const openings = card.querySelectorAll('[data-ei-opening]');
  const questions = card.querySelectorAll('[data-ei-question]');
  const crop = find('.ei-crop'), art = crop.querySelector('img'), initialAlt = art.alt;
  const exchange = find('#ei-exchange'), speaker = find('#ei-speaker'), line = find('#ei-line');
  const next = find('#ei-next'), nextLabel = next.textContent, followup = find('#ei-followup');
  const reply = find('#ei-reply'), rounds = find('#ei-rounds'), note = find('#ei-note');
  const status = find('#ei-status');
  let turns = [], position = 0;

  function select(buttons, selected) {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button === selected));
  }

  function clearReply() {
    select(questions, null);
    reply.hidden = true;
    rounds.open = false;
    find('#ei-answer').textContent = note.textContent = '';
  }

  function renderTurn() {
    const turn = turns[position];
    const last = position === turns.length - 1;
    crop.dataset.view = turn.dataset.view;
    art.alt = art.dataset[turn.dataset.view];
    speaker.textContent = turn.dataset.speaker;
    line.textContent = turn.textContent;
    line.lang = turn.lang || 'en';
    find('#ei-count').textContent = (position + 1) + ' of ' + turns.length;
    next.textContent = turn.hasAttribute('data-repair') ? next.dataset.repair : nextLabel;
    next.hidden = last;
    exchange.hidden = false;
    followup.hidden = !last;
    status.textContent = speaker.textContent + '. ' + line.textContent;
    if (last) find('#ei-follow-title').focus({preventScroll:true});
  }

  for (const button of openings) button.addEventListener('click', () => {
    const path = find('template[data-ei-path="' + button.dataset.eiOpening + '"]').content;
    turns = [...path.children, find('[data-ei-last]').content.firstElementChild];
    position = 0;
    select(openings, button);
    clearReply();
    renderTurn();
    next.focus({preventScroll:true});
    exchange.scrollIntoView({block:'nearest'});
  });

  next.addEventListener('click', () => {
    if (position + 1 < turns.length) {
      position++;
      renderTurn();
    }
  });

  for (const button of questions) button.addEventListener('click', () => {
    const answer = find('template[data-ei-answer="' + button.dataset.eiQuestion + '"]').content;
    select(questions, button);
    rounds.open = false;
    find('#ei-answer').textContent = answer.querySelector('blockquote').textContent;
    note.textContent = answer.querySelector('p').textContent;
    reply.hidden = false;
    status.textContent = find('#ei-answer').textContent;
  });

  find('#ei-reset').addEventListener('click', () => {
    turns = [];
    position = 0;
    select(openings, null);
    clearReply();
    exchange.hidden = followup.hidden = true;
    crop.dataset.view = 'direct';
    art.alt = initialAlt;
    speaker.textContent = line.textContent = status.textContent = '';
    fdBedsideFocus(openings[0]);
  });
}


function fdMountDuartePosture(body) {
  const card = body.querySelector('#duarte-posture');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const find = name => card.querySelector('#dp-' + name);
  const postures = card.querySelectorAll('[data-posture]');
  const questions = card.querySelectorAll('[data-question]');
  const sets = card.querySelectorAll('[data-set]');
  const handoffs = card.querySelectorAll('[data-handoff]');
  const feedback = find('feedback');
  const debrief = find('debrief');
  const visited = new Set();

  function select(buttons, chosen) {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button === chosen));
  }
  function showPosture(button) {
    const key = button.dataset.posture;
    visited.add(key);
    select(postures, button);
    const panel = card.querySelector('template[data-moment="' + key + '"]');
    find('moment').replaceChildren(panel.content.cloneNode(true));
    find('progress').textContent = visited.size + ' of ' + postures.length + ' viewed';
    find('instruction').hidden = visited.size === postures.length;
    find('follow').hidden = visited.size !== postures.length;
  }
  function clearHandoff() {
    select(handoffs, null);
    feedback.hidden = true;
    feedback.textContent = '';
    debrief.open = false;
    debrief.hidden = true;
  }
  function chooseQuestion(button) {
    clearHandoff();
    select(questions, button);
    const key = button.dataset.question;
    const reply = card.querySelector('template[data-reply="' + key + '"]');
    find('answer').replaceChildren(reply.content.cloneNode(true));
    find('answer').hidden = false;
    for (const set of sets) set.hidden = set.dataset.set !== key;
    find('handoffs').hidden = false;
    find('med-ref').hidden = key !== 'medication';
  }
  function chooseHandoff(button) {
    select(handoffs, button);
    const key = button.dataset.handoff;
    const set = button.closest('[data-set]');
    feedback.textContent = set.querySelector('template[data-feedback="' + key + '"]').content.textContent;
    feedback.hidden = false;
    debrief.open = false;
    debrief.hidden = key !== 'supported';
    feedback.focus();
  }
  function reset() {
    visited.clear();
    select(questions, null);
    clearHandoff();
    find('answer').replaceChildren();
    find('answer').hidden = true;
    find('handoffs').hidden = true;
    for (const set of sets) set.hidden = true;
    showPosture(postures[0]);
  }
  for (const button of postures) button.addEventListener('click', () => showPosture(button));
  for (const button of questions) button.addEventListener('click', () => chooseQuestion(button));
  for (const button of handoffs) button.addEventListener('click', () => chooseHandoff(button));
  card.querySelector('[data-reset]').addEventListener('click', () => {
    reset();
    postures[0].focus();
  });
  reset();
}

function fdMountWhoseAgenda(body) {
  const card = body.querySelector('#whose-agenda');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const find = selector => card.querySelector(selector);
  const status = find('#wa-status');
  const vote = find('#wa-vote'), afterVote = find('#wa-after-vote'), key = find('#wa-key');
  const repair = find('#wa-repair'), rename = find('#wa-rename'), debrief = find('#wa-debrief');
  const compare = find('#wa-compare'), next = find('#wa-next');
  const lines = [...repair.querySelectorAll('li')];
  const choices = card.querySelectorAll('[data-wa-choice]');
  const named = {};
  let shown = 1;

  function reveal(section) {
    section.hidden = false;
    const heading = section.querySelector('h4');
    heading.focus({preventScroll:true});
    heading.scrollIntoView({block:'nearest'});
  }

  function say(text) { status.textContent = text; }

  for (const group of card.querySelectorAll('[data-wa-person]')) {
    const person = group.dataset.waPerson;
    const words = group.querySelectorAll('[data-wa-word]');
    const feedback = group.querySelector('[data-wa-feedback]');
    for (const button of words) button.addEventListener('click', () => {
      for (const other of words) other.setAttribute('aria-pressed', String(other === button));
      if (button.hasAttribute('data-wa-thought')) {
        delete named[person];
        feedback.textContent = 'That’s a thought. What’s the feeling under it?';
      } else {
        named[person] = button.dataset.waWord;
        feedback.textContent = 'You named it: ' + named[person] + '.';
      }
      say(feedback.textContent);
      if (person === 'kai-after') {
        compare.hidden = !named[person];
        if (named[person]) {
          compare.textContent = named.kai
            ? 'In the first take you named Kai ' + named.kai + '. After the repair, you named Kai ' + named[person] + '.'
            : 'In the first take you hadn’t settled on a feeling for Kai. After the repair, you named Kai ' + named[person] + '.';
          say(compare.textContent);
          if (debrief.hidden) reveal(debrief);
        }
      } else if (named.kai && named.ada && vote.hidden) {
        reveal(vote);
        say(feedback.textContent + ' Now choose what you would say next.');
      }
    });
  }

  for (const button of choices) button.addEventListener('click', () => {
    for (const other of choices) other.setAttribute('aria-pressed', String(other === button));
    for (const row of key.querySelectorAll('[data-wa-key]')) row.toggleAttribute('data-picked', row.dataset.waKey === button.dataset.waChoice);
    afterVote.hidden = false;
    say('You chose ' + button.dataset.waChoice.toUpperCase() + '. What do you think Kai does next?');
  });

  find('#wa-show-key').addEventListener('click', () => reveal(key));

  function renderLines() {
    lines.forEach((line, index) => { line.hidden = index >= shown; });
    next.hidden = shown >= lines.length;
  }

  // A replay starts the repair over, so the second naming and the debrief that
  // follow it close again until the learner reaches the end of the new replay.
  function clearAfterRepair() {
    delete named['kai-after'];
    for (const button of rename.querySelectorAll('[aria-pressed]')) button.setAttribute('aria-pressed', 'false');
    for (const feedback of rename.querySelectorAll('[data-wa-feedback]')) feedback.textContent = '';
    for (const details of debrief.querySelectorAll('details')) details.open = false;
    rename.hidden = debrief.hidden = compare.hidden = true;
    compare.textContent = '';
  }

  find('#wa-replay').addEventListener('click', () => {
    shown = 1;
    clearAfterRepair();
    renderLines();
    if (repair.hidden) reveal(repair);
    else repair.querySelector('h4').focus({preventScroll:true});
  });

  next.addEventListener('click', () => {
    if (shown >= lines.length) return;
    shown++;
    renderLines();
    const line = lines[shown - 1];
    say(line.textContent.replace(/\s+/g, ' ').trim());
    if (shown >= lines.length) reveal(rename);
    else next.focus({preventScroll:true});
  });

  find('#wa-reset').addEventListener('click', () => {
    for (const person of Object.keys(named)) delete named[person];
    for (const button of card.querySelectorAll('[aria-pressed]')) button.setAttribute('aria-pressed', 'false');
    for (const feedback of card.querySelectorAll('[data-wa-feedback]')) feedback.textContent = '';
    for (const row of key.querySelectorAll('[data-wa-key]')) row.removeAttribute('data-picked');
    for (const details of card.querySelectorAll('details')) details.open = false;
    vote.hidden = afterVote.hidden = key.hidden = repair.hidden = rename.hidden = debrief.hidden = compare.hidden = true;
    compare.textContent = '';
    shown = 1;
    renderLines();
    say('');
    fdBedsideFocus(card.querySelector('[data-wa-word]'));
  });
}

function fdMountRaeReturnVisit(body) {
  const card = body.querySelector('#rae-visit');
  const handoff = body.querySelector('#rae-handoff');
  if (!card || !handoff || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const questions = card.querySelectorAll('[data-ask]');
  const plans = card.querySelectorAll('[data-plan]');
  const leads = handoff.querySelectorAll('[data-lead]');
  const next = card.querySelector('[data-visit]');
  const time = card.querySelector('[data-time]');
  const who = card.querySelector('[data-who]');
  const timeOpen = time.textContent;
  const teamOpen = who.textContent;
  const booking = card.querySelector('template[data-booking]').content;
  const worked = handoff.querySelector('details');
  const sample = handoff.querySelector('[data-handoff-sample]');
  const copy = (source, field) => source.querySelector('[data-' + field + ']').textContent;
  let morning;
  let outcome;

  function select(buttons, current) {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button === current));
  }
  function chooseLead(button) {
    select(leads, button);
    const matched = button && button.dataset.lead === outcome.dataset.outcome;
    handoff.querySelector('[data-feedback]').textContent = button ? copy(outcome.content, matched ? 'match' : 'hint') : '';
    worked.hidden = !matched;
    worked.open = false;
    sample.textContent = '';
  }
  function showUpdate(key) {
    outcome = key && handoff.querySelector('template[data-outcome="' + key + '"]');
    handoff.querySelector('[data-ready]').hidden = !outcome;
    handoff.querySelector('[data-locked]').hidden = Boolean(outcome);
    const update = handoff.querySelector('[data-update]');
    update.textContent = !outcome ? '' : key === 'change' ? copy(outcome.content, 'words') : copy(morning, 'afternoon');
    chooseLead(null);
  }
  function closeVisit(button) {
    select(plans, button);
    const booked = button && button.dataset.plan === 'return';
    time.textContent = booked ? copy(booking, 'agreed-time') : timeOpen;
    who.textContent = booked ? copy(booking, 'team') : teamOpen;
    card.querySelector('[data-plan-note]').textContent = button ? copy(booking, button.dataset.plan) : '';
    next.hidden = !booked;
    showUpdate(null);
  }
  for (const button of questions) button.addEventListener('click', () => {
    if (button.getAttribute('aria-pressed') === 'true') return;
    morning = card.querySelector('template[data-morning="' + button.dataset.ask + '"]').content;
    select(questions, button);
    card.querySelector('[data-answer]').hidden = card.querySelector('[data-closing]').hidden = false;
    card.querySelector('[data-reply]').textContent = copy(morning, 'words');
    card.querySelector('[data-priority]').textContent = copy(morning, 'card');
    closeVisit(null);
  });
  for (const button of plans) button.addEventListener('click', () => {
    if (button.getAttribute('aria-pressed') !== 'true') closeVisit(button);
  });
  next.addEventListener('click', () => {
    if (!outcome) showUpdate('function');
    fdBedsideFocus(leads[0]);
  });
  handoff.querySelector('[data-switch]').addEventListener('click', () => {
    showUpdate(outcome.dataset.outcome === 'change' ? 'function' : 'change');
    fdBedsideFocus(leads[0]);
  });
  for (const button of leads) button.addEventListener('click', () => chooseLead(button));
  handoff.querySelector('[data-back]').addEventListener('click', () => {
    fdBedsideFocus(card.querySelector('[data-ask][aria-pressed="true"]') || questions[0]);
  });
  worked.querySelector('summary').addEventListener('click', () => {
    sample.textContent = '';
    if (worked.open || worked.hidden) return;
    const nextStep = copy(outcome.content, 'next');
    const report = outcome.dataset.outcome === 'change'
      ? nextStep + ' ' + copy(morning, 'history')
      : copy(morning, 'progress') + ' ' + nextStep;
    sample.textContent = '“' + report + '”';
  });
}

function fdMountRobinTimeline(body) {
  const card = body.querySelector('#robin-timeline-case');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const find = selector => card.querySelector(selector);
  const part = id => find('#robin-' + id);
  const questions = Array.from(card.querySelectorAll('[data-robin-ask]'));
  const phases = Array.from(part('track').children);
  const labels = phases.map(phase => phase.querySelector('strong').textContent);
  const shared = find('[data-robin-shared]').content;
  const heard = new Set();
  let version = 'before';
  let bank;
  let lastQuestion;
  let nextStep = '';

  const text = (root, key) => root.querySelector('[data-text="' + key + '"]').textContent;
  const source = key => bank.querySelector('[data-source="' + key + '"]');

  function updateTimeline() {
    const facts = phases.map(() => []);
    for (const key of ['mood', 'baseline', 'timing', 'priority']) {
      if (!heard.has(key)) continue;
      for (const fact of source(key).querySelectorAll('[data-slot]')) {
        facts[Number(fact.dataset.slot)].push(fact.textContent);
      }
    }
    phases.forEach((phase, index) => {
      const filled = facts[index].length > 0;
      const descriptions = phase.querySelector('div');
      descriptions.replaceChildren();
      phase.classList.toggle('has-facts', filled);
      for (const line of filled ? facts[index] : ['History still open']) {
        const p = document.createElement('p');
        p.textContent = line;
        descriptions.appendChild(p);
      }
      phase.querySelector('strong').textContent = labels[index];
    });
    if (heard.has('timing')) {
      phases[2].querySelector('strong').textContent = text(shared, 'firstDose');
      phases[3].querySelector('strong').textContent = text(bank, 'afterTiming');
    }
    part('count').textContent = heard.size + ' of ' + questions.length + ' asked';
    const ready = heard.has('baseline') && heard.has('timing');
    part('hint').hidden = ready;
    part('assessment').hidden = !ready;
  }

  function updateHandoff() {
    const box = part('handoff');
    box.hidden = !nextStep;
    if (!nextStep) return;
    const report = [text(shared, 'start')];
    for (const key of heard) report.push(source(key).querySelector('[data-report]').textContent);
    const reasoning = [text(bank, 'decision'), text(bank, 'uncertainty')];
    if (!heard.has('mood')) reasoning.push(text(shared, 'openMood'));
    if (!heard.has('priority')) reasoning.push(text(shared, 'openPriority'));
    box.querySelector('[data-robin-report]').textContent = report.join(' ');
    box.querySelector('[data-robin-assessment]').textContent = reasoning.join(' ');
    box.querySelector('[data-robin-next]').textContent = text(shared, nextStep);
  }

  function updateDebrief() {
    if (part('results').hidden) return;
    for (const field of part('debrief').querySelectorAll('[data-robin-field]')) {
      const key = field.dataset.robinField;
      field.hidden = key === 'moodInterpretation' && !heard.has('mood');
      field.textContent = key === 'line' && !heard.has('priority') ? text(shared, 'askPriority') : text(bank, key);
    }
    updateHandoff();
  }

  function clearPlan() {
    nextStep = '';
    part('plan-feedback').textContent = '';
    part('handoff').hidden = true;
    for (const p of part('handoff').querySelectorAll('[data-robin-report],[data-robin-assessment],[data-robin-next]')) p.textContent = '';
  }

  function clearAssessment() {
    part('results').hidden = true;
    part('reading-feedback').textContent = '';
    part('plan').reset();
    clearPlan();
    for (const details of part('results').querySelectorAll('details[open]')) details.open = false;
  }

  function reset() {
    bank = find('[data-robin-history="' + version + '"]').content;
    lastQuestion = null;
    heard.clear();
    part('assessment').reset();
    clearAssessment();
    part('opening').hidden = false;
    part('questions').hidden = part('reason').hidden = part('back').hidden = true;
    part('interview').textContent = 'Ask permission';
    for (const button of questions) {
      button.setAttribute('aria-expanded', 'false');
      button.querySelector('[data-robin-heard]').hidden = true;
      const reply = part('reply-' + button.dataset.robinAsk);
      reply.hidden = true;
      reply.querySelector('blockquote').textContent = '';
    }
    updateTimeline();
  }

  part('begin').addEventListener('click', () => {
    part('opening').hidden = true;
    part('questions').hidden = part('reason').hidden = part('back').hidden = false;
    part('interview').textContent = 'Ask Robin';
    fdBedsideFocus(part('interview'));
  });
  for (const button of questions) button.addEventListener('click', () => {
    const key = button.dataset.robinAsk;
    const open = button.getAttribute('aria-expanded') !== 'true';
    for (const choice of questions) {
      const active = open && choice === button;
      choice.setAttribute('aria-expanded', String(active));
      part('reply-' + choice.dataset.robinAsk).hidden = !active;
    }
    if (!open) return;
    lastQuestion = button;
    part('reply-' + key).querySelector('blockquote').textContent = source(key).querySelector('blockquote').textContent;
    button.querySelector('[data-robin-heard]').hidden = false;
    heard.add(key);
    updateTimeline();
    updateDebrief();
  });
  for (const jump of card.querySelectorAll('[data-robin-jump]')) {
    jump.addEventListener('click', () => fdBedsideFocus(part('timeline')));
  }
  part('back').addEventListener('click', () => fdBedsideFocus(lastQuestion || questions[0]));
  part('assessment').addEventListener('change', clearAssessment);
  part('assessment').addEventListener('submit', event => {
    event.preventDefault();
    const choice = part('assessment').querySelector('input:checked');
    if (!choice || choice.value !== version) {
      part('reading-feedback').textContent = choice ? 'Read Robin’s baseline and timing answers together. What was already true on the day of the first dose?' : 'Choose the account you would present on rounds.';
      return;
    }
    part('reading-feedback').textContent = '';
    part('results').hidden = false;
    updateDebrief();
    fdBedsideFocus(part('debrief'));
  });
  part('plan').addEventListener('change', clearPlan);
  part('plan').addEventListener('submit', event => {
    event.preventDefault();
    const choice = part('plan').querySelector('input:checked');
    if (!choice) {
      part('plan-feedback').textContent = 'Choose the next step you want the team to take.';
      return;
    }
    part('plan-feedback').textContent = '';
    nextStep = choice.value;
    updateHandoff();
    fdBedsideFocus(part('handoff'));
  });
  part('replay').addEventListener('click', () => {
    version = version === 'before' ? 'after' : 'before';
    reset();
    fdBedsideFocus(part('title'));
  });
  reset();
}

function fdMountSupportiveCall(body) {
  const card = body.querySelector('#supportive-call');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const field = name => card.querySelector('#sc-' + name);
  const buttons = action => card.querySelectorAll('[data-sc-' + action + ']');
  const player = card.querySelector('[data-sc-reply-player]');
  const message = name => field('messages').content.querySelector('[data-' + name + ']').textContent;
  let visit;

  function select(action, selected) {
    for (const button of buttons(action)) button.setAttribute('aria-pressed', String(button === selected));
  }

  function clearPlayer() {
    const audio = player.querySelector('audio');
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      audio.remove();
    }
    player.hidden = true;
  }

  function clearHandoff() {
    select('report', null);
    field('report-feedback').textContent = '';
    field('debrief').hidden = true;
    field('detail').textContent = '';
  }

  function resetQuestion() {
    for (const audio of card.querySelectorAll('audio')) audio.pause();
    clearPlayer();
    clearHandoff();
    select('place', null);
    for (const button of buttons('place')) button.disabled = true;
    field('handoff').hidden = field('heard').hidden = field('map-open').hidden = true;
    field('map-locked').hidden = false;
    for (const name of ['preference', 'ask-feedback', 'position-feedback']) field(name).textContent = '';
  }

  function start(button) {
    resetQuestion();
    visit = card.querySelector('template[data-sc-visit="' + button.dataset.scVersion + '"]');
    select('version', button);
    select('ask', null);
  }

  for (const button of buttons('version')) button.addEventListener('click', () => {
    start(button);
    field('ask').focus();
  });
  for (const button of buttons('ask')) button.addEventListener('click', () => {
    resetQuestion();
    select('ask', button);
    const question = button.dataset.scAsk;
    if (question !== 'offer') {
      field('ask-feedback').textContent = message(question);
      return;
    }
    field('preference').textContent = visit.content.querySelector('[data-quote]').textContent;
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'none';
    audio.setAttribute('aria-label', 'Hear his preference for Visit ' + visit.dataset.scVisit.toUpperCase());
    audio.setAttribute('aria-describedby', 'sc-preference');
    audio.src = visit.dataset.recording;
    player.append(audio);
    player.hidden = field('heard').hidden = field('map-open').hidden = false;
    field('map-locked').hidden = true;
    for (const place of buttons('place')) place.disabled = false;
    field('preference').focus();
  });
  for (const button of buttons('place')) button.addEventListener('click', () => {
    clearPlayer();
    clearHandoff();
    select('place', button);
    const matched = button.dataset.scPlace === visit.dataset.place;
    field('handoff').hidden = !matched;
    field('position-feedback').textContent = matched ? '' : visit.content.querySelector('[data-hint]').textContent;
    if (matched) field('report-title').focus();
  });
  for (const button of buttons('report')) button.addEventListener('click', () => {
    select('report', button);
    const answer = button.dataset.scReport;
    const matched = answer === visit.dataset.report;
    field('report-feedback').textContent = matched ? '' : message(answer === 'completed' ? 'completed' : 'mismatch');
    field('detail').textContent = matched ? visit.content.querySelector('[data-detail]').textContent : '';
    field('debrief').hidden = !matched;
    if (matched) field('debrief').querySelector('h4').focus();
  });
  card.addEventListener('play', event => {
    for (const audio of card.querySelectorAll('audio')) if (audio !== event.target) audio.pause();
  }, true);
  field('other').addEventListener('click', () => card.querySelector('[data-sc-version][aria-pressed="false"]').click());
  start(card.querySelector('[data-sc-version="a"]'));
}

function fdMountTreatmentRationale(body) {
  const card = body.querySelector('#quieter-on-unit');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const find = selector => card.querySelector(selector);
  const bank = find('template').content;
  const lenses = Array.from(card.querySelectorAll('input[name="qt-lens"]'));
  const question = find('[data-qt-question]');
  const instruction = find('[data-qt-instruction]');
  const openingQuestion = question.textContent;
  const openingInstruction = instruction.textContent;
  const options = find('[data-qt-statements]');
  const openButton = find('[data-qt-open]');
  const compared = new Set();
  let historyIndex = 0;
  let nextShift = false;
  const history = () => bank.querySelector('[data-history="' + historyIndex + '"]');

  function updateHandoff() {
    const hasCall = compared.has('call');
    options.hidden = !hasCall;
    find('[data-qt-gap]').hidden = hasCall;
    const selected = options.querySelector('input:checked');
    const feedback = find('[data-qt-feedback]');
    const worked = find('[data-qt-worked]');
    feedback.hidden = !(hasCall && selected);
    feedback.textContent = feedback.hidden ? '' : history().querySelector('[data-feedback="' + selected.value + '"]').textContent;
    worked.hidden = feedback.hidden || !selected.hasAttribute('data-correct');
    const handoff = find('[data-qt-handoff]');
    handoff.replaceChildren();
    if (worked.hidden) return;
    const report = history().querySelector('[data-handoff]').cloneNode(true);
    for (const condition of report.querySelectorAll('[data-if-open],[data-if-unopened]')) {
      const {ifOpen, ifUnopened} = condition.dataset;
      if (ifOpen ? !compared.has(ifOpen) : compared.has(ifUnopened)) condition.remove();
    }
    handoff.textContent = report.textContent;
  }

  function showReading(period, reading) {
    const value = find('[data-qt-' + period + '-value]');
    const quote = find('[data-qt-' + period + '-quote]');
    if (reading) {
      value.replaceChildren(reading.querySelector('[data-value]').cloneNode(true));
      quote.textContent = reading.querySelector('[data-quote]').textContent;
    } else {
      value.textContent = '—';
      quote.textContent = bank.querySelector('[data-pending]').textContent;
    }
  }

  function compare() {
    const lens = lenses.find(input => input.checked);
    find('[data-qt-empty]').hidden = Boolean(lens);
    find('.qt-trace').hidden = !lens;
    openButton.disabled = !lens;
    if (lens) {
      const key = lens.value;
      const metric = bank.querySelector('[data-metric="' + key + '"]');
      find('[data-qt-metric]').textContent = metric.querySelector('[data-title]').textContent;
      find('[data-qt-note]').textContent = metric.querySelector('[data-note]').textContent;
      showReading('base', bank.querySelector('[data-reading="base-' + key + '"]'));
      showReading('next', nextShift && history().querySelector('[data-reading="' + key + '"]'));
      if (nextShift) compared.add(key);
    }
    updateHandoff();
  }

  function showPhase() {
    const isAlternate = historyIndex === 1;
    const phase = nextShift ? (isAlternate ? 'other-open' : 'open') : (isAlternate ? 'alternate' : 'base');
    find('[data-qt-phase]').textContent = bank.querySelector('[data-phase-' + phase + ']').textContent;
    question.textContent = nextShift ? bank.querySelector('[data-question-open]').textContent : openingQuestion;
    instruction.textContent = nextShift ? bank.querySelector('[data-instruction-open]').textContent : openingInstruction;
    const context = find('[data-qt-context]');
    context.querySelector('span').textContent = nextShift ? history().querySelector('[data-context]').textContent : '';
    context.hidden = find('[data-qt-nurse]').hidden = find('[data-qt-practice]').hidden = !nextShift;
    openButton.hidden = nextShift;
    const optionList = options.querySelector('div');
    optionList.replaceChildren();
    if (nextShift) optionList.replaceChildren(...history().querySelector('[data-options]').cloneNode(true).children);
    compare();
    fdBedsideFocus(question);
  }

  for (const lens of lenses) lens.addEventListener('change', compare);
  options.addEventListener('change', updateHandoff);
  openButton.addEventListener('click', () => {
    nextShift = true;
    showPhase();
  });
  function restart(index) {
    historyIndex = index;
    nextShift = false;
    compared.clear();
    for (const lens of lenses) lens.checked = false;
    showPhase();
  }
  find('[data-qt-other]').addEventListener('click', () => restart(1 - historyIndex));
  find('[data-qt-reset]').addEventListener('click', () => restart(0));
}

function fdMountFernTrial(body) {
  const card = body.querySelector('#fern-trial');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const part = id => card.querySelector('#ft-' + id);
  const courseTemplates = [...card.querySelectorAll('template[data-course]')];
  const courses = Object.fromEntries(courseTemplates.map(t => [t.dataset.course, t]));
  const key = card.querySelector('template[data-feedback-key]').content;
  const medButtons = [...card.querySelectorAll('button[data-med]')];
  const endButtons = [...card.querySelectorAll('button[data-end]')];
  const lines = [...card.querySelectorAll('button[data-line]')];
  const sources = [['note', 'read'], ['words', 'ask']];
  let active, visits, handoff;

  function selected(buttons, field, choice) {
    for (const btn of buttons) btn.setAttribute('aria-pressed', String(btn.dataset[field] === choice));
  }
  function matched(med) {
    return visits[med].mark === courses[med].dataset.target;
  }
  function otherMed() {
    return active === 's' ? 'e' : 's';
  }
  function render() {
    const visit = visits[active];
    const content = courses[active].content;
    const mark = visit.mark;
    const total = Object.keys(courses).filter(matched).length;
    selected(medButtons, 'med', active);
    part('med-title').textContent = content.querySelector('[data-title]').textContent;
    for (const [source, button] of sources) {
      part(source).textContent = content.querySelector('[data-' + source + ']').textContent;
      part(source).hidden = !visit.open.has(source);
      part(button).setAttribute('aria-expanded', String(visit.open.has(source)));
    }
    for (const [i, bar] of [...part('actual').children].entries()) {
      bar.classList.toggle('full', mark === 'eight' || (i === 0 && (mark === 'first' || mark === 'partial')));
      bar.classList.toggle('partial', mark === 'partial' && i === 1);
    }
    part('track-state').textContent = mark
      ? 'Your timeline · ' + key.querySelector('[data-span="' + mark + '"]').textContent
      : 'Awaiting your reconstruction.';
    part('rebuild').hidden = visit.seen.size !== sources.length;
    selected(endButtons, 'end', mark);
    part('coach').hidden = !mark;
    part('coach').textContent = mark ? content.querySelector('[data-feedback="' + mark + '"]').textContent : '';
    part('coach').dataset.fit = String(matched(active));
    part('progress').textContent = total + ' of 2 timelines matched';
    part('next').hidden = !matched(active) || total === 2;
    part('next').textContent = 'Open ' + courses[otherMed()].content.querySelector('[data-title]').textContent.toLowerCase() + ' →';
    part('handoff').hidden = total !== 2;
    if (total !== 2) handoff = null;
    selected(lines, 'line', handoff);
    part('line-feedback').hidden = !handoff;
    part('line-feedback').textContent = handoff ? key.querySelector('[data-handoff="' + handoff + '"]').textContent : '';
    part('line-feedback').dataset.fit = String(handoff === 'one');
    part('debrief').hidden = handoff !== 'one';
    if (part('debrief').hidden) part('debrief').open = false;
  }
  function visit(med) {
    active = med;
    render();
    part('med-title').focus();
  }
  function reset() {
    active = 's';
    visits = Object.fromEntries(Object.keys(courses).map(med => [med, { seen: new Set(), open: new Set(), mark: null }]));
    handoff = null;
    render();
  }
  for (const button of medButtons) button.addEventListener('click', () => visit(button.dataset.med));
  for (const [source, button] of sources) part(button).addEventListener('click', () => {
    const {open, seen} = visits[active];
    if (open.has(source)) open.delete(source);
    else open.add(source);
    seen.add(source);
    render();
  });
  for (const button of endButtons) button.addEventListener('click', () => {
    visits[active].mark = button.dataset.end;
    render();
  });
  part('next').addEventListener('click', () => visit(otherMed()));
  for (const button of lines) button.addEventListener('click', () => {
    handoff = button.dataset.line;
    render();
  });
  part('reset').addEventListener('click', () => {
    reset();
    medButtons[0].focus();
  });
  reset();
}

function fdMountResidentDischargeMap(body) {
  const card = body.querySelector('#overnight-discharge-map');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const field = name => card.querySelector('#dm-' + name);
  const tabs = Array.from(card.querySelectorAll('button[data-plan]'));
  const sources = Array.from(card.querySelectorAll('button[data-node]'));
  const options = field('lines');
  const feedback = field('feedback');
  const compare = field('compare');
  const night = field('night');
  const badge = field('night-status');
  const initialNight = night.textContent;
  const initialStatus = badge.textContent;
  const visits = new Map();
  let account;
  let visit;

  function render() {
    const status = account.querySelector('[data-status]');
    night.textContent = visit.heard.has('callback') ? account.querySelector('[data-result]').textContent
      : visit.heard.has('patient') ? account.querySelector('[data-proposed]').textContent : initialNight;
    badge.textContent = visit.heard.has('callback') ? status.textContent
      : visit.heard.has('patient') ? badge.dataset.expectation : initialStatus;
    badge.dataset.status = visit.heard.has('callback') ? status.dataset.status : 'pending';
    for (const button of sources) {
      const key = button.dataset.node;
      const answer = account.querySelector('[data-reply="' + key + '"]');
      const quote = field(key + '-quote');
      button.textContent = answer.dataset.button;
      button.setAttribute('aria-expanded', String(visit.open.has(key)));
      button.disabled = key === 'callback' && !visit.heard.has('patient');
      quote.hidden = !visit.open.has(key);
      quote.querySelector('.stamp').textContent = answer.dataset.speaker;
      quote.querySelector('blockquote').textContent = quote.hidden ? '' : answer.textContent;
    }
    field('question').hidden = !visit.heard.has('callback');
    for (const option of options.children) {
      option.setAttribute('aria-pressed', String(option.dataset.choice === visit.choice));
    }
    feedback.hidden = visit.choice === null;
    feedback.textContent = feedback.hidden ? '' : account.querySelector('[data-coaching="' + visit.choice + '"]').textContent;
    feedback.dataset.fit = String(visit.matched);
    const count = Array.from(visits.values()).filter(item => item.matched).length;
    field('progress').textContent = count + ' of ' + tabs.length + ' handoffs matched';
    compare.hidden = count !== tabs.length;
    if (compare.hidden) compare.open = false;
  }

  function enter(tab) {
    const key = tab.dataset.plan;
    if (!visits.has(key)) visits.set(key, { heard: new Set(), open: new Set(), choice: null, matched: false });
    visit = visits.get(key);
    account = card.querySelector('template[data-account="' + key + '"]').content;
    field('map-title').textContent = account.querySelector('[data-title]').textContent;
    for (const button of tabs) button.setAttribute('aria-pressed', String(button === tab));
    options.replaceChildren(...account.querySelector('[data-handoffs]').cloneNode(true).children);
    render();
  }

  function showIntake(open) {
    field('day-source').setAttribute('aria-expanded', String(open));
    field('day-quote').hidden = !open;
  }

  function reset() {
    visits.clear();
    showIntake(false);
    enter(tabs[0]);
  }

  for (const tab of tabs) tab.addEventListener('click', () => {
    enter(tab);
    field('map-title').focus();
  });
  for (const button of sources) button.addEventListener('click', () => {
    const key = button.dataset.node;
    visit.heard.add(key);
    if (visit.open.has(key)) visit.open.delete(key);
    else visit.open.add(key);
    render();
  });
  field('day-source').addEventListener('click', () => showIntake(field('day-quote').hidden));
  options.addEventListener('click', event => {
    const button = event.target.closest('button[data-choice]');
    if (!button || !visit.heard.has('callback')) return;
    visit.choice = button.dataset.choice;
    visit.matched = button.hasAttribute('data-matched');
    render();
  });
  field('reset').addEventListener('click', () => {
    reset();
    tabs[0].focus();
  });
  reset();
}

function fdMountLangCulture(body) {
  const card = body.querySelector('[data-lang-culture]');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const field = name => card.querySelector('#lang-' + name);
  const visits = Array.from(card.querySelectorAll('button[data-visit]'));
  const questions = Array.from(field('questions').querySelectorAll('button[data-ask]'));
  const options = field('options');
  const feedback = field('feedback');
  const comparison = field('compare');
  const histories = new Map();
  let account;
  let history;

  function update() {
    const matched = Array.from(histories.values()).filter(item => item.matched).length;
    field('progress').textContent = matched + ' of ' + visits.length + ' handoffs matched';
    comparison.hidden = matched !== visits.length;
    if (comparison.hidden) comparison.open = false;
    if (!history) return;

    for (const question of questions) {
      const key = question.dataset.ask;
      const answer = account.querySelector('[data-reply="' + key + '"]');
      question.setAttribute('aria-pressed', String(history.last === key));
      question.querySelector('.lang-tag').textContent = history.heard.has(key) ? answer.dataset.label : 'Ask';
    }
    field('reply').hidden = !history.last;
    field('words').textContent = history.last ? account.querySelector('[data-reply="' + history.last + '"]').textContent : '';
    field('handoffs').hidden = history.heard.size !== questions.length;
    for (const button of options.children) {
      button.setAttribute('aria-pressed', String(button.dataset.choice === history.choice));
    }
    feedback.hidden = history.choice === null;
    feedback.textContent = feedback.hidden ? '' : account.querySelector('[data-coaching="' + history.choice + '"]').textContent;
    feedback.dataset.fit = String(history.matched);
    field('other').hidden = feedback.hidden || !comparison.hidden;
  }

  function enter(visit) {
    const key = visit.dataset.visit;
    if (!histories.has(key)) histories.set(key, { heard: new Set(), last: null, choice: null, matched: false });
    account = card.querySelector('template[data-account="' + key + '"]').content;
    history = histories.get(key);
    for (const tab of visits) tab.setAttribute('aria-pressed', String(tab === visit));
    field('interview-title').textContent = visit.textContent + ' · At the bedside';
    const otherVisit = visits.find(tab => tab !== visit);
    field('other').textContent = 'Open interview ' + otherVisit.dataset.visit.toUpperCase();
    options.replaceChildren(...account.querySelector('[data-handoffs]').cloneNode(true).children);
    field('interview').hidden = false;
    update();
    field('interview-title').focus();
  }

  for (const visit of visits) visit.addEventListener('click', () => enter(visit));
  for (const question of questions) question.addEventListener('click', () => {
    history.last = question.dataset.ask;
    history.heard.add(history.last);
    update();
  });
  options.addEventListener('click', event => {
    const choice = event.target.closest('button[data-choice]');
    if (!choice || field('handoffs').hidden) return;
    history.choice = choice.dataset.choice;
    history.matched = choice.hasAttribute('data-matched');
    update();
  });
  field('other').addEventListener('click', () => enter(visits.find(tab => tab.getAttribute('aria-pressed') === 'false')));
  card.querySelector('[data-reset]').addEventListener('click', () => {
    histories.clear();
    history = account = null;
    for (const tab of visits) tab.setAttribute('aria-pressed', 'false');
    field('interview').hidden = field('reply').hidden = field('handoffs').hidden = feedback.hidden = true;
    options.replaceChildren();
    field('words').textContent = feedback.textContent = '';
    update();
    visits[0].focus();
  });
}

function fdMountCatieStop(body) {
  const card = body.querySelector('#catie-stop');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const field = id => card.querySelector('#catie-' + id);
  const patients = Array.from(card.querySelectorAll('button[data-patient]'));
  const handoffs = field('handoffs');
  const feedback = field('feedback');
  const compare = field('compare');
  const answers = new Map();
  const visited = new Set();
  let active = null;
  let account = null;

  function updateResults() {
    const matched = Array.from(answers.values()).filter(answer => answer.matched).length;
    field('progress').textContent = matched + ' of ' + patients.length + ' handoffs matched';
    compare.hidden = matched !== patients.length;
    if (compare.hidden) compare.open = false;
    const answer = answers.get(active);
    for (const button of handoffs.children) {
      button.setAttribute('aria-pressed', String(button.dataset.choice === answer?.choice));
    }
    feedback.hidden = !answer;
    feedback.dataset.supported = String(Boolean(answer?.matched));
    feedback.textContent = answer ? account.querySelector('[data-explanation="' + answer.choice + '"]').textContent : '';
    field('other').hidden = !answer || !compare.hidden;
  }

  function renderPatientButtons() {
    for (const button of patients) {
      const key = button.dataset.patient;
      const isActive = key === active;
      button.setAttribute('aria-pressed', String(isActive));
      const state = button.querySelector('.ct-open-state');
      state.textContent = isActive ? 'Open now' : visited.has(key) ? 'Revisit' : 'Open interview';
    }
  }

  function openInterview(key) {
    active = key;
    visited.add(key);
    account = card.querySelector('template[data-interview="' + key + '"]').content;
    renderPatientButtons();
    field('overnight').textContent = account.querySelector('[data-note]').textContent;
    field('quote').textContent = account.querySelector('[data-account]').textContent;
    field('interview-title').textContent = 'Patient ' + key.toUpperCase() + '’s account';
    field('other').textContent = 'Open Patient ' + (key === 'a' ? 'B' : 'A') + '’s interview';
    handoffs.replaceChildren(...account.querySelector('[data-options]').cloneNode(true).children);
    field('interview').hidden = false;
    updateResults();
    field('interview-title').focus();
  }

  for (const patient of patients) patient.addEventListener('click', () => openInterview(patient.dataset.patient));
  handoffs.addEventListener('click', event => {
    const button = event.target.closest('button[data-choice]');
    if (!button || !active) return;
    answers.set(active, {choice: button.dataset.choice, matched: button.hasAttribute('data-matched')});
    updateResults();
  });
  field('other').addEventListener('click', () => openInterview(active === 'a' ? 'b' : 'a'));
  card.querySelector('[data-reset]').addEventListener('click', () => {
    active = null;
    account = null;
    answers.clear();
    visited.clear();
    field('interview').hidden = true;
    field('overnight').textContent = field('quote').textContent = '';
    handoffs.replaceChildren();
    renderPatientButtons();
    updateResults();
    patients[0].focus();
  });
}

function fdMountFollowupStudy(body) {
  const card = body.querySelector('#study-denominators');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const all = selector => Array.from(card.querySelectorAll(selector));
  const group = attribute => all('[data-study-' + attribute + ']');
  const controls = card.querySelector('[data-study-controls]');
  const result = card.querySelector('[data-study-result]');
  const debrief = card.querySelector('[data-study-debrief]');
  function mark(buttons, choice) {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button === choice));
  }
  function showView(view) {
    for (const count of group('count')) count.hidden = view === 'rate';
    for (const rate of group('rate')) rate.hidden = view !== 'rate';
    card.querySelector('#study-scale').hidden = view !== 'rate';
    mark(group('view'), card.querySelector('[data-study-view="' + view + '"]'));
  }
  function clearClaim() {
    mark(group('claim'), null);
    debrief.hidden = true;
    for (const detail of debrief.querySelectorAll('details[open]')) detail.open = false;
    for (const reply of group('reply')) reply.hidden = true;
  }
  for (const button of group('view')) {
    button.addEventListener('click', () => showView(button.dataset.studyView));
  }
  for (const button of group('pick')) {
    button.addEventListener('click', () => {
      mark(group('pick'), button);
      clearClaim();
      for (const reply of group('answer')) reply.hidden = reply.dataset.studyAnswer !== button.dataset.studyPick;
      for (const denominator of group('total')) denominator.hidden = false;
      controls.hidden = result.hidden = false;
      showView('rate');
      fdBedsideFocus(card.querySelector('.study-plot'));
    });
  }
  for (const button of group('claim')) {
    button.addEventListener('click', () => {
      clearClaim();
      mark(group('claim'), button);
      card.querySelector('[data-study-reply="' + button.dataset.studyClaim + '"]').hidden = false;
      debrief.hidden = false;
      fdBedsideFocus(debrief);
    });
  }
  card.querySelector('[data-study-reset]').addEventListener('click', () => {
    clearClaim();
    result.hidden = controls.hidden = true;
    for (const denominator of group('total')) denominator.hidden = true;
    for (const reply of group('answer')) reply.hidden = true;
    mark(group('pick'), null);
    showView('count');
    fdBedsideFocus(group('pick')[0]);
  });
}

function fdMountNicoCall(body) {
  const card = body.querySelector('#night-witness');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const find = selector => card.querySelector(selector);
  const bank = find('[data-nw-bank]');
  const answers = bank.content;
  const nights = [...card.querySelectorAll('[data-night]')];
  const questions = card.querySelectorAll('[data-ask]');
  const followups = card.querySelectorAll('[data-next]');
  const readings = card.querySelectorAll('[data-read]');
  const dial = find('#nw-dial').content;
  const rounds = find('#nw-rounds');
  const sample = find('#nw-sample');
  const reset = find('[data-reset]');
  const opened = new Set();
  let question, speaker, reading;

  const answerFor = night => answers.querySelector('[data-answer-for="' + night + '"]');
  const responseFor = person => answers.querySelector('[data-followup-for="' + person + '"]');
  for (const night of nights) {
    night.append(dial.cloneNode(true));
    const key = night.dataset.night;
    const observation = key === 'wed' ? responseFor('father') : answerFor(key);
    const {minutes, shape} = observation.dataset;
    const angle = Math.PI * (1 - Number(minutes) / 480);
    const mark = night.querySelector('[data-mark]');
    mark.setAttribute('transform', 'translate(' + (70 + 58 * Math.cos(angle)) + ' ' + (68 - 58 * Math.sin(angle)) + ')');
    mark.dataset.shape = shape;
  }

  function render() {
    const followup = speaker && responseFor(speaker);
    for (const night of nights) {
      const key = night.dataset.night;
      let observation = opened.has(key) && answerFor(key);
      if (key === 'wed' && speaker === 'father') observation = followup;
      night.querySelector('[data-mark]').toggleAttribute('hidden', !observation || !observation.hasAttribute('data-minutes'));
      night.querySelector('.nw-value').textContent = observation ? observation.dataset.time : bank.dataset.unasked;
      night.querySelector('.nw-kind').textContent = observation ? observation.dataset.source : '';
    }
    for (const button of questions) {
      button.dataset.heard = String(opened.has(button.dataset.ask));
      button.setAttribute('aria-pressed', String(question === button.dataset.ask));
    }
    const answer = question && answerFor(question);
    find('#nw-reply').hidden = !answer;
    find('#nw-label').textContent = answer ? answer.dataset.speaker : '';
    find('#nw-answer').textContent = answer ? answer.querySelector('blockquote').textContent : '';
    find('#nw-res').hidden = !answer;
    for (const button of followups) button.setAttribute('aria-pressed', String(button.dataset.next === speaker));
    find('#nw-consult').hidden = find('#nw-assess').hidden = !followup;
    find('#nw-who').textContent = followup ? followup.dataset.speaker : '';
    find('#nw-consult-answer').textContent = followup ? followup.querySelector('blockquote').textContent : '';
    for (const button of readings) button.setAttribute('aria-pressed', String(button.dataset.read === reading));
    let feedback = '';
    if (reading) {
      const options = answers.querySelectorAll('[data-coach-for="' + speaker + '-' + reading + '"]');
      feedback = [...options].find(option => !option.dataset.ifOpen || opened.has(option.dataset.ifOpen)).textContent;
    }
    find('#nw-feedback').textContent = feedback;
    find('#nw-feedback').hidden = rounds.hidden = !reading;
    rounds.open = false;
    sample.textContent = '';
    reset.disabled = !opened.size;
  }

  for (const button of questions) button.addEventListener('click', () => {
    question = button.dataset.ask;
    if (!opened.has(question)) reading = null;
    opened.add(question);
    render();
  });
  for (const button of followups) button.addEventListener('click', () => {
    if (speaker !== button.dataset.next) reading = null;
    speaker = button.dataset.next;
    render();
  });
  for (const button of readings) button.addEventListener('click', () => {
    reading = button.dataset.read;
    render();
  });
  rounds.querySelector('summary').addEventListener('click', () => {
    sample.textContent = '';
    if (!reading || rounds.open) return;
    const facts = nights.map(night => night.dataset.night).filter(key => opened.has(key))
      .map(key => answerFor(key).querySelector('p').textContent);
    const family = bank.dataset.patientFamily + ' ' + new Intl.ListFormat('en-US').format(facts) + '.';
    sample.textContent = [family, bank.dataset.uncertainty, responseFor(speaker).querySelector('p').textContent].join(' ');
  });
  reset.addEventListener('click', () => {
    opened.clear();
    question = speaker = reading = null;
    render();
    fdBedsideFocus(questions[0]);
  });
  render();
}

function fdMountJoCall(body) {
  const call = body.querySelector('#jo-night');
  const handoff = body.querySelector('#jo-note');
  if (!call || !handoff || call.dataset.mounted) return;
  call.dataset.mounted = 'true';

  const sources = Array.from(call.querySelectorAll('[data-source]'));
  const claims = handoff.querySelectorAll('[data-claim]');
  const description = call.querySelector('figcaption');
  const initialCaption = description.textContent;
  const next = call.querySelector('[data-continue]');
  const worked = handoff.querySelector('details');
  const sample = handoff.querySelector('#jo-sample');
  const template = handoff.querySelector('template').content;
  const copy = field => template.querySelector('[data-' + field + ']').textContent;
  const opened = () => sources.filter(button => button.getAttribute('aria-pressed') === 'true');

  function chooseClaim(button) {
    for (const option of claims) option.setAttribute('aria-pressed', String(option === button));
    const claim = button && button.dataset.claim;
    handoff.querySelector('#jo-feedback').textContent = claim ? copy(claim) : '';
    handoff.querySelector('#jo-ready').hidden = claim !== 'contact';
    worked.open = false;
    sample.textContent = '';
  }

  for (const button of sources) button.addEventListener('click', () => {
    const selected = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', String(selected));
    const key = button.dataset.source;
    call.querySelector('#jo-' + key).hidden = !selected;
    call.querySelector(key === 'call' ? '.call' : '.visit').hidden = !selected;
    const captions = opened().map(source => call.querySelector('#jo-' + source.dataset.source + ' p').textContent);
    description.textContent = captions.length ? captions.join(' / ') + ' · Hatched time is unobserved.' : initialCaption;
    next.hidden = handoff.querySelector('[data-ready]').hidden = !captions.length;
    handoff.querySelector('[data-locked]').hidden = Boolean(captions.length);
    chooseClaim(null);
  });
  for (const button of claims) button.addEventListener('click', () => chooseClaim(button));
  next.addEventListener('click', () => fdBedsideFocus(claims[0]));
  handoff.querySelector('[data-back]').addEventListener('click', () => fdBedsideFocus(sources[0]));
  // A search or print operation can expand a disclosure. Only a learner action fills it.
  worked.querySelector('summary').addEventListener('click', () => {
    const observations = opened().map(button => copy(button.dataset.source));
    sample.textContent = !worked.open && observations.length && !handoff.querySelector('#jo-ready').hidden
      ? '“' + copy('start') + ' ' + observations.join(' and ') + '. ' + copy('end') + '”' : '';
  });
}

function fdMountLeeTimeline(body) {
  const timeline = body.querySelector('#lee-letter');
  const resident = body.querySelector('#lee-res');
  if (!timeline || !resident || timeline.dataset.mounted) return;
  timeline.dataset.mounted = 'true';

  const ask = timeline.querySelector('#lee-ask');
  const askLabel = ask.textContent;
  const alternate = timeline.querySelector('#lee-switch');
  const next = timeline.querySelector('[data-continue]');
  const marks = timeline.querySelectorAll('[data-onset]');
  const questions = resident.querySelectorAll('[data-follow]');
  const worked = resident.querySelector('#lee-worked');
  const sample = resident.querySelector('#lee-sample');
  let history = timeline.querySelector('template[data-history="after"]');
  let question;
  const copy = field => history.content.querySelector('[data-' + field + ']').textContent;

  function chooseFollowUp(button) {
    for (const option of questions) option.setAttribute('aria-pressed', String(option === button));
    question = button && button.dataset.follow;
    resident.querySelector('#lee-more').hidden = worked.hidden = !question;
    resident.querySelector('#lee-detail').textContent = question ? copy(question + '-words') : '';
    worked.open = false;
    sample.textContent = '';
  }
  function markOnset(button) {
    for (const option of marks) option.setAttribute('aria-pressed', String(option === button));
    const matched = button && button.dataset.onset === history.dataset.history;
    next.hidden = resident.querySelector('[data-ready]').hidden = !matched;
    resident.querySelector('[data-locked]').hidden = Boolean(matched);
    timeline.querySelector('#lee-feedback').textContent = button ? copy(matched ? 'feedback' : 'hint') : '';
    chooseFollowUp(null);
  }
  function showStory(show) {
    timeline.querySelector('#lee-story').hidden = timeline.querySelector('#lee-mark').hidden = alternate.hidden = !show;
    timeline.querySelector('#lee-reply').textContent = show ? copy('words') : '';
    ask.setAttribute('aria-expanded', String(show));
    ask.textContent = show ? 'Close Lee’s account' : askLabel;
    markOnset(null);
  }
  ask.addEventListener('click', () => showStory(ask.getAttribute('aria-expanded') !== 'true'));
  alternate.addEventListener('click', () => {
    const key = history.dataset.history === 'after' ? 'before' : 'after';
    history = timeline.querySelector('template[data-history="' + key + '"]');
    showStory(true);
    fdBedsideFocus(marks[0]);
  });
  for (const button of marks) button.addEventListener('click', () => markOnset(button));
  for (const button of questions) button.addEventListener('click', () => chooseFollowUp(button));
  next.addEventListener('click', () => fdBedsideFocus(questions[0]));
  resident.querySelector('[data-back]').addEventListener('click', () => fdBedsideFocus(ask));
  worked.querySelector('summary').addEventListener('click', () => {
    sample.textContent = !worked.open && question ? '“' + copy(question + '-note') + '”' : '';
  });
}


function fdMountFamilyPause(body) {
  const card = body.querySelector('#family-pause');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const find = selector => card.querySelector(selector);
  const voices = Array.from(card.querySelectorAll('[data-fp-ask]'));
  const frames = card.querySelectorAll('[data-fp-frame]');
  const captions = card.querySelectorAll('[data-fp-caption]');
  const stage = find('.fp-stage'), art = find('.fp-art');
  const lines = card.querySelectorAll('[data-fp-line]');
  const heard = new Set();
  const hint = find('#fp-hint'), openingHint = hint.textContent;
  const responses = find('#fp-lines'), response = find('#fp-response');
  const dialogue = find('#fp-dialogue'), resident = find('#fp-resident');
  const notes = find('#fp-notes'), feedback = find('#fp-feedback');

  function markChoice(buttons, chosen) {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button === chosen));
  }

  function showFrame(key) {
    stage.dataset.frame = key;
    for (const button of frames) button.setAttribute('aria-pressed', String(button.dataset.fpFrame === key));
    for (const caption of captions) {
      caption.hidden = caption.dataset.fpCaption !== key;
      if (!caption.hidden) art.alt = caption.dataset.alt;
    }
  }
  for (const button of frames) button.addEventListener('click', () => showFrame(button.dataset.fpFrame));

  for (const button of voices) button.addEventListener('click', () => {
    const answer = find('#' + button.getAttribute('aria-controls'));
    answer.hidden = !answer.hidden;
    button.setAttribute('aria-expanded', String(!answer.hidden));
    if (!answer.hidden) {
      heard.add(button);
      showFrame('pause');
    }
    if (heard.size === voices.length && responses.hidden) {
      responses.hidden = false;
      hint.textContent = hint.dataset.readyText;
    }
  });

  for (const button of lines) button.addEventListener('click', () => {
    const branch = find('template[data-fp-branch="' + button.dataset.fpLine + '"]').content;
    markChoice(lines, button);
    dialogue.replaceChildren(branch.querySelector('[data-fp-reply]').cloneNode(true));
    notes.replaceChildren(branch.querySelector('[data-fp-choices]').cloneNode(true));
    feedback.hidden = true;
    feedback.textContent = '';
    response.hidden = resident.hidden = false;
    fdBedsideFocus(response);
  });

  notes.addEventListener('click', event => {
    const choice = event.target.closest('button');
    if (!choice || !notes.contains(choice)) return;
    markChoice(notes.querySelectorAll('button'), choice);
    feedback.hidden = false;
    feedback.textContent = choice.nextElementSibling.textContent;
  });

  find('[data-fp-reset]').addEventListener('click', () => {
    heard.clear();
    showFrame('first');
    for (const button of voices) {
      button.setAttribute('aria-expanded', 'false');
      find('#' + button.getAttribute('aria-controls')).hidden = true;
    }
    markChoice(lines, null);
    responses.hidden = response.hidden = resident.hidden = feedback.hidden = true;
    dialogue.replaceChildren();
    notes.replaceChildren();
    feedback.textContent = '';
    hint.textContent = openingHint;
    fdBedsideFocus(voices[0]);
  });
}

function fdMountNightSignout(body) {
  const card = body.querySelector('#night-signout');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const find = selector => card.querySelector(selector);
  const bank = find('[data-ns-bank]').content;
  const buttons = Array.from(card.querySelectorAll('[data-pick]'));
  const order = buttons.map(button => button.dataset.pick);
  const selected = new Set();
  const slip = find('#ns-slip-label'), openingLabel = slip.textContent;
  const speaker = find('#ns-resident-label'), residentLabel = speaker.textContent;
  const question = find('#ns-question'), status = find('#ns-status');
  const recording = find('#ns-recording');
  let sent = false;
  const firstGap = () => order.find(key => !selected.has(key));
  const fact = key => bank.querySelector('[data-fact="' + key + '"]');
  const label = key => bank.querySelector('[data-ns-' + key + ']').textContent;

  function render() {
    const included = order.filter(key => selected.has(key));
    const list = find('#ns-card');
    list.replaceChildren(...included.map(key => fact(key).cloneNode(true)));
    list.hidden = !included.length;
    slip.textContent = sent ? label('sent') : included.length ? label('draft') : openingLabel;
    for (const button of buttons) {
      const isIncluded = selected.has(button.dataset.pick);
      button.setAttribute('aria-pressed', String(isIncluded));
      find('#' + button.getAttribute('aria-controls')).hidden = !isIncluded;
    }
    find('#ns-compose').hidden = sent;
    find('#ns-received').hidden = !sent;
    const missing = firstGap();
    speaker.textContent = missing ? residentLabel : label('readback');
    question.dataset.missing = sent && missing ? missing : 'none';
    const reply = sent && bank.querySelector('[data-heard="' + (included.join('-') || 'none') + '"]');
    question.textContent = reply ? reply.textContent : '';
    if (recording) {
      const previous = recording.querySelector('audio');
      if (previous) {
        previous.pause();
        previous.removeAttribute('src');
        previous.load();
        recording.replaceChildren();
      }
      if (reply && reply.dataset.recording) {
        const player = bank.querySelector('[data-ns-player]').cloneNode(true);
        player.querySelector('audio').src = reply.dataset.recording;
        recording.append(player);
      }
    }
    find('#ns-repair').hidden = !missing;
    if (missing) find('#ns-clarify').textContent = fact(missing).dataset.clarify;
  }

  function receive(newFact) {
    sent = true;
    render();
    status.textContent = [newFact, question.textContent].filter(Boolean).join(' ');
    const next = find('#ns-recording audio') || find(firstGap() ? '#ns-clarify' : '#ns-edit');
    next.focus({preventScroll:true});
    find('.ns-reader').scrollIntoView({block:'nearest'});
  }

  function edit(reset) {
    if (reset) selected.clear();
    sent = false;
    render();
    status.textContent = label(reset ? 'restarted' : 'editing');
    fdBedsideFocus(buttons[0]);
  }

  for (const button of buttons) button.addEventListener('click', () => {
    const key = button.dataset.pick;
    if (selected.has(key)) selected.delete(key);
    else selected.add(key);
    render();
    status.textContent = selected.has(key) ? find('#' + button.getAttribute('aria-controls')).textContent : label('removed');
  });
  find('#ns-send').addEventListener('click', () => receive(''));
  find('#ns-clarify').addEventListener('click', () => {
    const key = firstGap();
    if (!sent || !key) return;
    selected.add(key);
    receive(fact(key).querySelector('dd').textContent);
  });
  find('#ns-edit').addEventListener('click', () => edit(false));
  find('#ns-reset').addEventListener('click', () => edit(true));
}

function fdMountMarOverlap(body) {
  const card = body.querySelector('[data-mar-case]');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const charts = Array.from(card.querySelectorAll('[data-chart]'));
  const rows = Array.from(card.querySelectorAll('[data-source]'));
  const opened = new Set();
  const part = name => card.querySelector('[data-mar-' + name + ']');
  const record = part('record');
  const handoff = part('handoff');
  const options = part('options');
  const feedback = part('feedback');
  const debrief = part('debrief');
  const progress = part('progress');
  let activeChart;
  let chartText;

  function setChart(key) {
    activeChart = key;
    chartText = card.querySelector('template[data-mar-chart="' + key + '"]').content;
    opened.clear();
    for (const button of charts) button.setAttribute('aria-pressed', String(button.dataset.chart === key));
    for (const row of rows) {
      for (const cell of row.querySelectorAll('[data-mar-cell]')) cell.remove();
      row.querySelector('.mar-fold').hidden = false;
      row.removeAttribute('aria-label');
      row.setAttribute('aria-pressed', 'false');
    }
    record.replaceChildren();
    feedback.textContent = '';
    part('lesson').textContent = '';
    handoff.hidden = record.hidden = feedback.hidden = debrief.hidden = true;
    debrief.open = false;
    progress.textContent = '0 of 3 reviewed';
    options.replaceChildren(...chartText.querySelector('[data-mar-buttons]').cloneNode(true).children);
  }

  function openSource(row) {
    const key = row.dataset.source;
    const documentKey = key === 'plan' ? 'plan-' + activeChart : key;
    const entry = card.querySelector('template[data-mar-document="' + documentKey + '"]').content;
    if (!opened.has(key)) {
      opened.add(key);
      row.querySelector('.mar-fold').hidden = true;
      const cells = Array.from(entry.querySelectorAll('[data-mar-cell]'), cell => cell.cloneNode(true));
      row.append(...cells);
      const datedEntries = cells.map(cell => cell.getAttribute('aria-label')).join('. ');
      row.setAttribute('aria-label', row.querySelector('strong').textContent + '. ' + datedEntries);
    }
    for (const other of rows) other.setAttribute('aria-pressed', String(other === row));
    record.replaceChildren(...entry.querySelector('[data-mar-excerpt]').cloneNode(true).children);
    record.hidden = false;
    progress.textContent = opened.size + ' of ' + rows.length + ' reviewed';
    handoff.hidden = opened.size !== rows.length;
  }

  for (const row of rows) row.addEventListener('click', () => openSource(row));
  for (const button of charts) button.addEventListener('click', () => setChart(button.dataset.chart));
  options.addEventListener('click', event => {
    const button = event.target.closest('button[data-choice]');
    if (!button || handoff.hidden) return;
    const key = button.dataset.choice;
    for (const other of options.children) other.setAttribute('aria-pressed', String(other === button));
    feedback.textContent = chartText.querySelector('[data-mar-comment="' + key + '"]').textContent;
    feedback.hidden = false;
    feedback.dataset.fit = String(key === 'fit');
    debrief.open = false;
    debrief.hidden = key !== 'fit';
    part('lesson').textContent = debrief.hidden ? '' : chartText.querySelector('[data-mar-interpretation]').textContent;
  });
  function restart(key) {
    setChart(key);
    charts.find(button => button.dataset.chart === key).focus();
  }
  card.querySelector('[data-reset]').addEventListener('click', () => restart(activeChart));
  part('swap').addEventListener('click', () => restart(activeChart === 'a' ? 'b' : 'a'));
  setChart('a');
}

function fdMountCeliaCall(body) {
  const card = body.querySelector('#celia-family-call');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const part = name => card.querySelector('#cf-' + name);
  const preferences = card.querySelector('.cf-preferences');
  const phoneOptions = part('phone-choices');
  const roundsOptions = part('rounds-options');
  const debrief = part('debrief');
  let account;

  function select(group, chosen) {
    for (const button of group.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', String(button === chosen));
    }
  }
  function populate(group, kind) {
    const options = account.querySelector('[data-options="' + kind + '"]').cloneNode(true);
    group.replaceChildren(...options.children);
  }
  function showFeedback(kind, key, correct) {
    const feedback = part(kind + '-feedback');
    feedback.textContent = account.querySelector('[data-comment="' + kind + '-' + key + '"]').textContent;
    feedback.classList.toggle('cf-supported', correct);
    feedback.hidden = false;
  }
  function clearFeedback(kind) {
    const feedback = part(kind + '-feedback');
    feedback.hidden = true;
    feedback.textContent = '';
  }
  function clearCall() {
    clearFeedback('phone');
    clearFeedback('handoff');
    debrief.open = false;
    debrief.hidden = true;
    for (const id of ['sister-detail', 'ledger', 'handoffs']) part(id).hidden = true;
    roundsOptions.replaceChildren();
    part('outgoing').textContent = '';
    part('lesson').textContent = '';
  }
  preferences.addEventListener('click', event => {
    const button = event.target.closest('button[data-case]');
    if (!button) return;
    select(preferences, button);
    account = card.querySelector('template[data-account="' + button.dataset.case + '"]').content;
    clearCall();
    part('wish-words').textContent = account.querySelector('[data-copy="wish"]').textContent;
    part('wish').hidden = part('phone').hidden = false;
    populate(phoneOptions, 'phone');
  });
  phoneOptions.addEventListener('click', event => {
    const button = event.target.closest('button[data-phone]');
    if (!button) return;
    clearCall();
    select(phoneOptions, button);
    const key = button.dataset.phone;
    showFeedback('phone', key, key === 'scope');
    if (key !== 'scope') return;
    part('outgoing').textContent = account.querySelector('[data-copy="outgoing"]').textContent;
    part('lesson').textContent = account.querySelector('[data-copy="lesson"]').textContent;
    populate(roundsOptions, 'handoff');
    for (const id of ['sister-detail', 'ledger', 'handoffs']) part(id).hidden = false;
  });
  roundsOptions.addEventListener('click', event => {
    const button = event.target.closest('button[data-handoff]');
    if (!button) return;
    select(roundsOptions, button);
    const key = button.dataset.handoff;
    showFeedback('handoff', key, key === 'supported');
    debrief.open = false;
    debrief.hidden = key !== 'supported';
  });
  card.querySelector('[data-reset]').addEventListener('click', () => {
    clearCall();
    account = null;
    select(preferences, null);
    phoneOptions.replaceChildren();
    part('wish-words').textContent = '';
    part('wish').hidden = part('phone').hidden = true;
    preferences.querySelector('button').focus();
  });
}

function fdMountCoachLine(body) {
  const card = body.querySelector('#coach-line');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const get = selector => card.querySelector(selector);
  const views = card.querySelectorAll('[data-coach-view]');
  const scenes = card.querySelectorAll('[data-coach-scene]');
  const lines = card.querySelectorAll('[data-coach-line]');
  const openings = card.querySelectorAll('[data-coach-open]');
  const observations = card.querySelectorAll('[data-coach-observe]');
  const ask = get('[data-coach-open="ask"]');
  const match = get('[data-coach-observe="match"]');
  const other = get('[data-coach-observe="other"]');
  const hint = get('#cl-hint');
  const outcome = get('#cl-outcome');
  const student = get('#cl-student');
  const worked = get('#cl-worked');
  const reveal = get('[data-coach-reveal]');
  const status = get('[data-coach-status]');
  let selectedLine, branch;

  function press(group, selected) {
    for (const button of group) button.setAttribute('aria-pressed', String(button === selected));
  }
  function copy(field) {
    return branch.content.querySelector('[data-' + field + ']').textContent;
  }
  function clearPractice() {
    student.hidden = worked.hidden = true;
    reveal.setAttribute('aria-expanded', 'false');
    for (const selector of ['[data-coach-self]', '[data-coach-model]', '[data-coach-retry]']) {
      get(selector).textContent = '';
    }
    hint.textContent = outcome.textContent = status.textContent = '';
    match.textContent = other.textContent = '';
    press(observations, null);
  }

  for (const view of views) view.addEventListener('click', () => {
    if (view.getAttribute('aria-pressed') === 'true') return;
    press(views, view);
    for (const scene of scenes) scene.hidden = scene.dataset.coachScene !== view.dataset.coachView;
    selectedLine = branch = null;
    press(lines, null);
    press(openings, null);
    clearPractice();
    get('#cl-attempt').hidden = true;
    get('[data-coach-empty]').hidden = false;
    get('[data-coach-echo]').textContent = ask.textContent = '';
  });
  for (const line of lines) line.addEventListener('click', () => {
    selectedLine = line;
    branch = get('template[data-coach-branch="' + line.dataset.coachLine + '"]');
    press(lines, line);
    press(openings, null);
    clearPractice();
    get('[data-coach-empty]').hidden = true;
    get('#cl-attempt').hidden = false;
    get('[data-coach-echo]').textContent = '“' + line.querySelector('.cl-quote').textContent + '”';
    ask.textContent = copy('ask');
    const openingGroup = get('[data-coach-openings]');
    openingGroup.prepend(branch.hasAttribute('data-ask-first') ? ask : get('[data-coach-open="tell"]'));
    fdBedsideFocus(get('#cl-private-title'));
    status.textContent = line.closest('[data-coach-scene]').dataset.status;
  });
  for (const opening of openings) opening.addEventListener('click', () => {
    press(openings, opening);
    clearPractice();
    if (opening !== ask) {
      hint.textContent = hint.dataset.hint;
      return;
    }
    get('[data-coach-self]').textContent = copy('self');
    student.hidden = false;
    status.textContent = status.dataset.selfStatus;
  });
  reveal.addEventListener('click', () => {
    if (student.hidden) return;
    get('[data-coach-model]').textContent = copy('model');
    get('[data-coach-retry]').textContent = copy('retry');
    match.textContent = copy('match');
    other.textContent = copy('other');
    get('[data-coach-observations]').prepend(branch.hasAttribute('data-match-first') ? match : other);
    outcome.textContent = '';
    press(observations, null);
    worked.hidden = false;
    reveal.setAttribute('aria-expanded', 'true');
    fdBedsideFocus(get('#cl-worked-title'));
  });
  for (const choice of observations) choice.addEventListener('click', () => {
    press(observations, choice);
    outcome.textContent = choice === match ? copy('result') : outcome.dataset.hint;
  });
  get('[data-coach-back]').addEventListener('click', () => fdBedsideFocus(selectedLine));
}

function fdMountEctMemory(body) {
  const card = body.querySelector('#ect-memory-conversation');
  const resident = body.querySelector('#em-resident');
  if (!card || !resident || card.dataset.mounted) return;
  card.dataset.mounted = 'true';

  const concerns = card.querySelectorAll('[data-em-concern]');
  const replies = card.querySelectorAll('[data-em-reply]');
  const patient = card.querySelector('#em-patient');
  const practice = card.querySelector('#em-practice');
  const feedback = card.querySelector('#em-feedback');
  const next = card.querySelector('[data-em-continue]');
  const reset = card.querySelector('[data-em-reset]');
  const status = card.querySelector('[data-em-status]');
  const ready = resident.querySelector('[data-em-ready]');
  const model = resident.querySelector('[data-em-model]');
  const modelBody = model.querySelector('[data-em-model-body]');
  let scenario;
  let plan;

  function press(buttons, current) {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button === current));
  }
  function clearReply() {
    press(replies, null);
    feedback.hidden = next.hidden = ready.hidden = true;
    feedback.querySelector('[data-em-interpretation]').textContent = '';
    feedback.querySelector('[data-em-coach]').textContent = '';
    resident.querySelector('[data-em-locked]').hidden = false;
    resident.querySelector('[data-em-rehearse]').textContent = '';
    model.open = false;
    modelBody.replaceChildren();
  }
  for (const button of concerns) button.addEventListener('click', () => {
    if (button.getAttribute('aria-pressed') === 'true') return;
    press(concerns, button);
    clearReply();
    const branch = button.dataset.emConcern;
    scenario = card.querySelector('template[data-em-scenario="' + branch + '"]').content;
    plan = resident.querySelector('template[data-em-plan="' + branch + '"]').content;
    const words = scenario.querySelector('[data-patient]').textContent;
    patient.querySelector('[data-em-patient]').textContent = words;
    card.querySelector('[data-em-reply="specific"]').textContent = scenario.querySelector('[data-specific]').textContent;
    patient.hidden = practice.hidden = reset.hidden = false;
    status.textContent = patient.querySelector('.case-kicker').textContent + '. ' + words;
  });
  for (const button of replies) button.addEventListener('click', () => {
    if (!scenario || button.getAttribute('aria-pressed') === 'true') return;
    clearReply();
    press(replies, button);
    const reaction = scenario.querySelector(button.dataset.emReply === 'general' ? '[data-general]' : '[data-reaction]').textContent;
    const coaching = scenario.querySelector('[data-coach]').textContent;
    feedback.querySelector('[data-em-interpretation]').textContent = reaction;
    feedback.querySelector('[data-em-coach]').textContent = coaching;
    resident.querySelector('[data-em-rehearse]').textContent = plan.querySelector('[data-rehearse]').textContent;
    feedback.hidden = next.hidden = ready.hidden = false;
    resident.querySelector('[data-em-locked]').hidden = true;
    status.textContent = feedback.querySelector('.case-kicker').textContent + '. ' + reaction + ' ' + coaching;
  });

  // Reader search and print may open details. Only a learner's activation supplies the model.
  model.querySelector('summary').addEventListener('click', () => {
    modelBody.replaceChildren();
    if (!ready.hidden && !model.open) modelBody.append(plan.querySelector('[data-model]').cloneNode(true));
  });
  next.addEventListener('click', () => fdBedsideFocus(resident.querySelector('#em-resident-title')));
  resident.querySelector('[data-em-back]').addEventListener('click', () => {
    fdBedsideFocus(card.querySelector('[data-em-concern][aria-pressed="true"]') || concerns[0]);
  });
  reset.addEventListener('click', () => {
    scenario = plan = null;
    press(concerns, null);
    clearReply();
    patient.hidden = practice.hidden = reset.hidden = true;
    patient.querySelector('[data-em-patient]').textContent = '';
    card.querySelector('[data-em-reply="specific"]').textContent = '';
    fdBedsideFocus(concerns[0]);
    status.textContent = status.dataset.resetMessage;
  });
}

function fdMountNellFamilyMeeting(body) {
  const card = body.querySelector('#nell-family-meeting');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const part = name => card.querySelector('#nell-' + name);
  const choices = part('choice-panel');
  const feedback = part('feedback'), next = part('feedback-action');
  const handoff = part('handoff'), update = handoff.querySelector('blockquote');
  let stage, selected;

  function respond(choice) {
    selected = choice;
    part('said-line').textContent = choice.querySelector('button').textContent;
    part('reply-speaker').textContent = choice.querySelector('[data-speaker]').textContent;
    part('reply-line').textContent = choice.querySelector('[data-reply]').textContent;
    part('coach').textContent = choice.querySelector('[data-coach]').textContent;
    next.textContent = 'Rehearse another response';
    if (selected.hasAttribute('data-confirm')) {
      next.textContent = stage === 'private' ? 'Join Joni in the meeting' : 'Reveal the team update';
    }
    choices.hidden = true;
    feedback.hidden = false;
    fdBedsideFocus(feedback);
  }

  function showStage(name) {
    stage = name;
    selected = null;
    const scene = card.querySelector('template[data-nell-stage="' + name + '"]').content;
    const image = scene.querySelector('img');
    part('scene-art').src = image.getAttribute('src');
    part('scene-art').alt = image.alt;
    part('scene-label').textContent = scene.querySelector('[data-label]').textContent;
    part('scene-people').textContent = scene.querySelector('[data-people]').textContent;
    part('speaker').textContent = scene.querySelector('[data-speaker]').textContent;
    part('scene-quote').textContent = scene.querySelector('[data-quote]').textContent;
    part('question').textContent = scene.querySelector('[data-question]').textContent;
    const buttons = Array.from(scene.querySelectorAll('[data-choice]'), choice => {
      const button = choice.querySelector('button').cloneNode(true);
      button.addEventListener('click', () => respond(choice));
      return button;
    });
    part('options').replaceChildren(...buttons);
    choices.hidden = next.hidden = false;
    feedback.hidden = handoff.hidden = true;
    update.textContent = '';
    for (const field of ['said-line', 'reply-speaker', 'reply-line', 'coach']) part(field).textContent = '';
  }

  next.addEventListener('click', () => {
    if (!selected || feedback.hidden || next.hidden) return;
    if (!selected.hasAttribute('data-confirm')) {
      showStage(stage);
      fdBedsideFocus(part('question'));
    } else if (stage === 'private') {
      showStage('meeting');
      fdBedsideFocus(part('scene'));
    } else {
      update.textContent = card.querySelector('template[data-nell-update]').content.textContent;
      handoff.hidden = false;
      next.hidden = true;
      fdBedsideFocus(part('handoff-title'));
    }
  });
  part('replay').addEventListener('click', () => {
    showStage('private');
    fdBedsideFocus(part('scene'));
  });
  showStage('private');
}

function fdMountQuoteMedPass(body) {
  const card = body.querySelector('#quote-med-pass');
  if (!card || card.dataset.mounted) return;
  card.dataset.mounted = 'true';
  const el = id => card.querySelector('#qp-' + id);
  const copy = Object.fromEntries(Array.from(el('copy').content.children,
    line => [line.dataset.line, line.textContent]));
  const traceAudio = el('trace-audio');
  const voice = el('voice');
  const clips = new Map();
  const heard = new Set();
  let nurseReviewed = false;
  let activeClip = null;
  let playAttempt = 0;

  function focusStage(id) {
    el(id).focus({preventScroll: true});
    el(id).scrollIntoView({block: 'start'});
  }
  function selectButton(selector, selected) {
    for (const button of card.querySelectorAll(selector)) {
      button.setAttribute('aria-pressed', String(button === selected));
    }
  }
  function clearReview() {
    el('review').hidden = true;
    el('trace').open = el('detail').open = false;
    traceAudio.pause();
    if (traceAudio.hasAttribute('src')) {
      traceAudio.removeAttribute('src');
      traceAudio.load();
    }
    for (const id of ['revision', 'trace-words', 'sources', 'note-feedback', 'add-feedback', 'addendum']) {
      el(id).replaceChildren();
    }
    el('call').hidden = false;
    el('call').setAttribute('aria-expanded', 'false');
    el('callback-body').hidden = el('addendum').hidden = true;
    selectButton('[data-note], [data-add]', null);
  }
  function updateAccess(sourcesChanged = false) {
    const hasOpening = heard.has('opening');
    const ready = nurseReviewed && hasOpening && (heard.has('decision') || heard.has('experience'));
    el('follow').hidden = !hasOpening;
    el('editor').hidden = !ready;
    if (ready && sourcesChanged) renderChoices();
    el('unlock').hidden = ready;
    el('unlock').textContent = copy[!hasOpening ? 'unlock-opening' : nurseReviewed ? 'unlock-follow' : 'unlock-nurse'];
  }
  function reviewSource(key) {
    if (heard.has(key)) return;
    heard.add(key);
    clearReview();
    updateAccess(true);
  }

  function paintPhrase() {
    for (const clip of clips.values()) {
      const time = clip === activeClip && !voice.paused && !clip.quote.hidden ? voice.currentTime : -1;
      for (const phrase of clip.phrases) {
        phrase.classList.toggle('spoken', time >= Number(phrase.dataset.start) && time < Number(phrase.dataset.end));
      }
    }
  }
  function stopAudio() {
    playAttempt++;
    if (activeClip) activeClip.play.textContent = heard.has(activeClip.key) ? 'Replay reply' : 'Play reply';
    activeClip = null;
    voice.pause();
    voice.removeAttribute('src');
    voice.load();
    paintPhrase();
  }
  async function playReply(clip) {
    traceAudio.pause();
    if (activeClip === clip && !voice.paused) {
      voice.pause();
      return;
    }
    if (activeClip !== clip) {
      stopAudio();
      activeClip = clip;
      voice.src = clip.figure.dataset.audio;
    }
    const attempt = ++playAttempt;
    clip.status.textContent = '';
    try {
      await voice.play();
      if (attempt === playAttempt) clip.play.textContent = 'Pause reply';
    } catch (error) {
      if (attempt !== playAttempt || error.name === 'AbortError') return;
      clip.status.textContent = 'Audio is unavailable. Read the transcript to continue.';
      clip.play.textContent = 'Try audio again';
    }
  }
  for (const figure of card.querySelectorAll('[data-clip]')) {
    const key = figure.dataset.clip;
    const quote = figure.querySelector('blockquote');
    const clip = {
      key, figure, quote, phrases: quote.querySelectorAll('[data-start]'),
      play: figure.querySelector('.play'), read: figure.querySelector('.read'), status: figure.querySelector('[role=status]')
    };
    clips.set(key, clip);
    clip.play.addEventListener('click', () => playReply(clip));
    clip.read.addEventListener('click', () => {
      quote.hidden = !quote.hidden;
      clip.read.setAttribute('aria-expanded', String(!quote.hidden));
      clip.read.textContent = quote.hidden ? 'Read transcript' : 'Hide transcript';
      if (!quote.hidden) {
        clip.status.textContent = '';
        reviewSource(key);
      }
      paintPhrase();
    });
  }
  voice.addEventListener('pause', () => {
    if (activeClip && voice.paused && !voice.ended) activeClip.play.textContent = 'Resume reply';
  });
  voice.addEventListener('ended', () => {
    if (!activeClip || !voice.ended) return;
    reviewSource(activeClip.key);
    activeClip.play.textContent = 'Replay reply';
    activeClip.status.textContent = 'Reply complete.';
  });
  for (const event of ['timeupdate', 'playing', 'pause', 'seeking', 'ended', 'emptied']) {
    voice.addEventListener(event, paintPhrase);
  }

  for (const button of card.querySelectorAll('[data-flag]')) {
    button.addEventListener('click', () => {
      selectButton('[data-flag]', button);
      el('lead').textContent = copy['lead-' + button.dataset.flag];
      el('evidence').hidden = el('reset').hidden = false;
      updateAccess();
      focusStage('ev-title');
    });
  }
  el('nurse').addEventListener('toggle', () => {
    if (!el('nurse').open || nurseReviewed) return;
    nurseReviewed = true;
    clearReview();
    updateAccess(true);
  });
  for (const button of card.querySelectorAll('[data-ask]')) {
    button.addEventListener('click', () => {
      const key = button.dataset.ask;
      if (activeClip && activeClip.key !== key) stopAudio();
      selectButton('[data-ask]', button);
      for (const clip of clips.values()) clip.figure.hidden = clip.key !== 'opening' && clip.key !== key;
    });
  }

  function renderChoices() {
    const experience = copy[heard.has('experience') ? 'sample-experience' : 'sample-opening'];
    const decision = copy[heard.has('decision') ? 'sample-decided' : 'sample-pending'];
    const choices = {
      source: experience + ' ' + decision,
      cause: copy['cause-error'] + ' ' + decision,
      intent: experience + ' ' + copy['intent-error'],
    };
    const order = heard.has('decision') ? ['intent', 'source', 'cause'] : ['cause', 'intent', 'source'];
    el('note-options').replaceChildren(...order.map(key => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'qp-secondary';
      button.dataset.note = key;
      button.textContent = choices[key];
      button.setAttribute('aria-pressed', 'false');
      return button;
    }));
  }
  function showEvidence() {
    const sources = el('sources');
    sources.replaceChildren();
    function row(label, value) {
      const line = document.createElement('div');
      line.className = 'source';
      const title = document.createElement('strong');
      title.textContent = label;
      const detail = document.createElement('span');
      detail.textContent = value;
      line.append(title, detail);
      sources.append(line);
    }
    row('You saw', copy.observed);
    row('Nurse saw', copy.rn);
    row('Patient said', clips.get('opening').quote.textContent);
    if (heard.has('experience')) row('Last night', copy['last-night']);
    if (heard.has('decision')) row('Tonight', copy.tonight);
    row('Still open', copy[heard.has('decision') ? 'undecided' : 'unasked']);
  }

  el('note-options').addEventListener('click', event => {
    const button = event.target.closest('[data-note]');
    if (!button) return;
    clearReview();
    selectButton('[data-note]', button);
    const key = button.dataset.note;
    if (key !== 'source') {
      const feedback = key === 'cause' ? 'caution-cause' : heard.has('decision') ? 'caution-decided' : 'caution-pending';
      el('note-feedback').textContent = copy[feedback];
      return;
    }
    el('revision').textContent = el('rn-prefix').textContent + ' ' + button.textContent;
    const clip = clips.get(heard.has('decision') ? 'decision' : 'opening');
    const quoted = clip.quote.querySelector('[data-note-quote]');
    for (const phrase of clip.phrases) {
      const text = document.createElement(phrase === quoted ? 'mark' : 'span');
      text.textContent = phrase.textContent;
      el('trace-words').append(text, ' ');
    }
    traceAudio.src = clip.figure.dataset.audio;
    showEvidence();
    el('review').hidden = false;
    focusStage('review-title');
  });
  traceAudio.addEventListener('play', () => { if (!traceAudio.paused) voice.pause(); });
  el('trace').addEventListener('toggle', () => { if (!el('trace').open) traceAudio.pause(); });
  el('edit-again').addEventListener('click', () => {
    clearReview();
    el('note-options').querySelector('[data-note]').focus();
  });
  el('call').addEventListener('click', () => {
    el('call').hidden = true;
    el('call').setAttribute('aria-expanded', 'true');
    el('callback-body').hidden = false;
    focusStage('rn-late');
  });
  for (const button of card.querySelectorAll('[data-add]')) {
    button.addEventListener('click', () => {
      const key = button.dataset.add;
      selectButton('[data-add]', button);
      el('add-feedback').textContent = copy['add-' + key];
      el('addendum').hidden = key !== 'report';
      el('addendum').textContent = key === 'report' ? copy.addendum : '';
    });
  }
  el('reset').addEventListener('click', () => {
    stopAudio();
    nurseReviewed = false;
    heard.clear();
    el('note-options').replaceChildren();
    el('nurse').open = false;
    for (const clip of clips.values()) {
      clip.figure.hidden = clip.key !== 'opening';
      clip.read.setAttribute('aria-expanded', 'false');
      clip.read.textContent = 'Read transcript';
      clip.play.textContent = 'Play reply';
      clip.status.textContent = '';
      clip.quote.hidden = true;
    }
    selectButton('[data-flag], [data-ask]', null);
    clearReview();
    updateAccess();
    el('evidence').hidden = el('reset').hidden = true;
    card.querySelector('[data-flag]').focus();
  });
}
