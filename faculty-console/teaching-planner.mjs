import { teachingPlan } from './teaching-plans.mjs';

const byId = id => document.getElementById(id);
const options = byId('plan-options');
const fields = options.elements;

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function linkRow(resource, prefix = '') {
  const item = element('li', prefix);
  const link = element('a', resource.label);
  link.href = resource.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  item.append(link);
  return item;
}

function render(plan, announce) {
  const { title, audienceLabel, competency, minutes } = plan;
  const meta = `${audienceLabel} · ${minutes} minutes · ${competency}`;
  byId('plan-meta').textContent = meta;
  byId('plan-title').textContent = title;
  byId('plan-objective').textContent = plan.objective;
  byId('plan-setup').textContent = plan.setup;
  let start = 0;
  byId('plan-agenda').replaceChildren(...plan.steps.map(step => {
    const item = element('li', '');
    const time = element('span', `${start}–${start + step.minutes} min`);
    time.className = 'time';
    start += step.minutes;
    const action = element('div', '');
    action.append(element('strong', step.title), element('p', step.instruction));
    item.append(time, action);
    return item;
  }));
  byId('plan-materials').replaceChildren(
    linkRow(plan.reading, 'Read · '),
    linkRow(plan.practice),
  );
  byId('plan-roles').replaceChildren(...plan.roles.map(role => linkRow(role)));
  byId('plan').hidden = false;
  if (announce) byId('plan-status').textContent = `${title} · ${meta}`;
}

const initial = teachingPlan(Object.fromEntries(new URLSearchParams(location.search)));
fields.topic.value = initial.topic;
fields.audience.value = initial.audience;
fields.minutes.value = initial.minutes;
render(initial, false);

options.addEventListener('submit', event => event.preventDefault());
options.addEventListener('change', () => {
  const plan = teachingPlan(Object.fromEntries(new FormData(options)));
  const url = new URL(location.href);
  url.search = new URLSearchParams({ topic: plan.topic, audience: plan.audience, minutes: plan.minutes });
  history.replaceState(null, '', url);
  render(plan, true);
});
byId('print').addEventListener('click', () => window.print());
