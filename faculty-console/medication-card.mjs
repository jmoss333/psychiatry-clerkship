// One saved medication in the order learners read it, for the sign-off page. Pure: no DOM, no network.
// The learner page (pharmacy.html) owns that order. tests/medication-card.test.mjs runs its model on every card and
// fails if it shows a word that is missing here, so add a section here first, then on the page.
const list = value => Array.isArray(value) ? value : [];
const part = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const text = value => (typeof value === 'string' && value) || typeof value === 'number' ? [{ text: String(value) }] : [];
const lines = value => list(value).flatMap(text);
const labelled = pairs => pairs.flatMap(([label, value]) => text(Array.isArray(value) ? value.join(', ') : value).map(item => ({ label, ...item })));

export function learnerCard(record) {
  const [monitoring, adverseEffects, interactions, populations, flags, pk, dosing, pearls] =
    ['monitoring', 'adverseEffects', 'interactions', 'populations', 'flags', 'pk', 'dosing', 'pearls'].map(name => part(record[name]));
  const cyp = part(interactions.cyp), resident = true;
  const sections = [
    { title: 'What it is used for', items: [...lines(record.fdaIndications).map(item => ({ label: 'FDA', ...item })),
      ...list(record.inpatientUses).flatMap(use => text(use?.use && `${use.use}${use.offLabel ? ' (off-label)' : ''}`))] },
    { title: 'Do not use', items: lines(record.contraindications) },
    { title: 'How it works', resident, items: text(record.mechanism?.t1) },
    { title: 'Before the first dose', items: lines(monitoring.baseline) },
    { title: 'Once it is started', resident, items: lines(monitoring.ongoing) },
    { title: 'Dangerous adverse effects, and your first move', items: list(adverseEffects.dangerous).filter(effect => effect?.name)
      .map(effect => ({ text: effect.name, more: labelled([['Recognize', effect.recognize], ['First move', effect.firstMove]]) })) },
    { title: 'Common adverse effects', resident, items: lines(adverseEffects.common) },
    { title: 'Interaction traps', items: lines(interactions.keyTraps) },
    { title: 'CYP pathways', resident, items: labelled([['Substrate of', cyp.substrateOf], ['Inhibits', cyp.inhibits], ['Induces', cyp.induces]]) },
    { title: 'Special populations', resident, items: labelled([['Pregnancy', populations.pregnancy], ['Lactation', populations.lactation],
      ['Older adults', populations.geriatric], ['Kidney', populations.renal], ['Liver', populations.hepatic]]) },
    { title: 'Starting and titrating', resident, items: [...text(dosing.titration), ...labelled([['Forms', dosing.forms]])] },
    { title: 'At a glance', resident, items: labelled([['QTc risk', flags.qtcRisk], ['Weight', flags.weightImpact], ['Blood monitoring', flags.bloodMonitoring],
      ['EKG', flags.ekgRequired], ['Half-life (h)', pk.halfLifeHours], ['Time to effect', pk.timeToEffect]]) },
    { title: 'Pearls: student', items: lines(pearls.t1) },
    { title: 'Pearls: resident', resident, items: lines(pearls.t2) },
    { title: 'Explaining it to a family', items: [...text(record.familyExplainer?.text), ...labelled([['ReConnect family handout', record.familyExplainer?.handoutRef]])] },
  ];
  return {
    names: [record.brands, record.class].map(names => list(names).join(', ')).filter(Boolean).join(' · '),
    boxedWarning: record.boxedWarning?.present ? record.boxedWarning.summary || 'Present, with no summary recorded.' : '',
    rems: record.regulatory?.rems === true,
    sections: sections.filter(section => section.items.length),
    empty: sections.filter(section => !section.items.length).map(section => section.title),
  };
}

// Each question with the lines it reveals, worded as build_rx_deck.py words them. No mapping: learners see it with no answer.
const valueAt = (record, path) => {
  const names = typeof path === 'string' && path.match(/[^.[\]]+/g);
  return names ? names.reduce((value, name) => value?.[name], record) : undefined;
};
function answer(value) {
  if (Array.isArray(value)) return value.flatMap(answer);
  if (!value || typeof value !== 'object') return value === undefined || value === null || value === '' ? [] : [String(value)];
  if ('name' in value) return [[value.name, value.recognize, value.firstMove].filter(Boolean).join(' — ')];
  if ('use' in value) return [value.use];
  return Object.entries(value).filter(([, item]) => typeof item === 'string').map(([name, item]) => `${name}: ${item}`);
}
export function reviewQuestions(record) {
  return list(record.attendingAsks).map((ask, index) => ({ ask,
    answers: list(record.retrieval).filter(entry => entry?.askIndex === index).flatMap(entry => list(entry.revealFrom)).flatMap(path => answer(valueAt(record, path))) }));
}

// Saved values the learner card leaves out, in their saved shape. Whatever is not named here is listed, so a new field shows up by itself.
const ON_CARD = ['generic', 'brands', 'class', 'boxedWarning.present', 'boxedWarning.summary', 'regulatory.rems', 'fdaIndications', 'inpatientUses.use', 'inpatientUses.offLabel',
  'contraindications', 'mechanism.t1', 'monitoring.baseline', 'monitoring.ongoing', 'adverseEffects.dangerous.name', 'adverseEffects.dangerous.recognize',
  'adverseEffects.dangerous.firstMove', 'adverseEffects.common', 'interactions.keyTraps', 'interactions.cyp.substrateOf', 'interactions.cyp.inhibits',
  'interactions.cyp.induces', 'populations.pregnancy', 'populations.lactation', 'populations.geriatric', 'populations.renal', 'populations.hepatic',
  'dosing.titration', 'dosing.forms', 'flags.qtcRisk', 'flags.weightImpact', 'flags.bloodMonitoring', 'flags.ekgRequired', 'pk.halfLifeHours',
  'pk.timeToEffect', 'pearls.t1', 'pearls.t2', 'familyExplainer.text', 'familyExplainer.handoutRef', 'attendingAsks',
  'retrieval', 'provenance', 'facultyReview']; // the last three have their own places on the sign-off page
export function notOnCard(value, path = '') {
  if (ON_CARD.includes(path)) return undefined;
  if (!value || typeof value !== 'object') return value;
  if (path === 'boxedWarning' && value.summary && value.present !== true) return value; // the card shows the text only while the warning is marked present
  const kept = Object.entries(value).map(([name, item]) => [name, notOnCard(item, Array.isArray(value) ? path : path ? `${path}.${name}` : name)])
    .filter(([, item]) => item !== undefined);
  if (!kept.length) return undefined;
  return Array.isArray(value) ? kept.map(([, item]) => item) : Object.fromEntries(kept);
}
