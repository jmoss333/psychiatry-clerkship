import { teachingPlan } from './teaching-plans.mjs';

const { roles } = teachingPlan({ topic: 'handoff', audience: 'res', minutes: 20 });
const list = document.getElementById('handoff-roles');
for (const { label, href } of roles) {
  const item = document.createElement('li');
  const link = document.createElement('a');
  link.textContent = label;
  link.href = href;
  item.append(link);
  list.append(item);
}
