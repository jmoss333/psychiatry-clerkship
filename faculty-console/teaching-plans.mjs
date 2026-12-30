const audiences = {
  ms3: { label: 'MS3', origin: 'https://une-ms3-psychiatry.netlify.app' },
  res: { label: 'Resident', origin: 'https://mmc-psychiatry-residents-sanford.netlify.app' },
};

const catalog = {
  capacity: {
    competency: 'C28',
    title: 'Decision-making capacity assessment',
    timedStation: 'capacity',
    shortStation: 'capacity',
    roles: [['interviewer', 'Interviewer'], ['patient', 'Patient'], ['observer', 'Observer']],
    readings: {
      ms3: ['exp_consult.md', 'Capacity Basics', 'capacity-basics'],
      res: ['cl_reference.md', 'Decisional capacity', 'decisional-capacity-quick-epidemiology'],
    },
    objective: {
      ms3: 'Practice a focused interview about one decision and summarize what the patient actually said.',
      res: 'Give a concise capacity assessment, identify what remains uncertain, and coach one improvement in the next attempt.',
    },
    feedback: {
      ms3: 'Ask the observer for one interview question to keep and one to try again.',
      res: 'Ask the observer where the summary went beyond the interview. Give one specific coaching point.',
    },
  },
  handoff: {
    competency: 'C34',
    title: 'Handoffs',
    timedStation: 'communication-handoff-20',
    shortStation: 'admission-presentation',
    roles: [['presenter', 'Presenter'], ['resident', 'Receiver'], ['observer', 'Observer']],
    readings: {
      ms3: ['doc_oral.md', 'Handoff Template', 'handoff-template'],
      res: ['doc_oral.md', 'Handoff Template', 'handoff-template'],
    },
    objective: {
      ms3: 'Give a concise admission handoff that leaves the receiver able to name the next step.',
      res: 'Supervise a handoff, surface an uncertainty, and confirm who owns the next action.',
    },
    feedback: {
      ms3: 'Ask the observer for one detail that made the next step clear and one change for the repeat.',
      res: 'Coach one change the presenter can make immediately. Ask the receiver which action they took ownership of.',
    },
  },
};

export function teachingPlan(selection) {
  const topic = selection.topic === 'handoff' ? 'handoff' : 'capacity';
  const audience = selection.audience === 'res' ? 'res' : 'ms3';
  const minutes = Number(selection.minutes) === 20 ? 20 : 10;
  const spec = catalog[topic];
  const { origin, label } = audiences[audience];
  const fullStation = minutes === 20;
  const station = fullStation ? spec.timedStation : spec.shortStation;
  const [page, title, guideSection] = spec.readings[audience];
  const reading = { label: title, href: learnerUrl(origin, { page, guideSection }) };
  const practice = {
    label: topic === 'capacity' ? 'Open capacity station' :
      fullStation ? 'Open 20-minute handoff circuit' : 'Open admission handoff station',
    href: learnerUrl(origin, { page: 'osce.md', station }),
  };
  const roles = spec.roles.map(([role, label], index) => ({
    label,
    href: learnerUrl(origin, {
      page: 'osce.md',
      station,
      role: station === 'communication-handoff-20' ? 'abc'[index] : role,
    }),
  }));
  const feedback = spec.feedback[audience];
  let steps;
  if (!fullStation) {
    steps = [
      [2, 'Set up', 'Skim the linked reading. Assign the three roles and open the fictional case.'],
      [4, 'Rehearse', topic === 'capacity' ?
        'Take three minutes for one part of the interview and one minute for an oral summary.' :
        'Take three minutes for the handoff and one minute for the receiver’s read-back.'],
      [2, 'Give feedback', feedback],
      [2, 'Try again', topic === 'capacity' ?
        'Repeat the question or summary line the observer picked. Ask what changed.' :
        'Repeat the closing lines and ask the receiver to read back the next action.'],
    ];
  } else if (topic === 'capacity') {
    steps = [
      [12, 'Interview', 'Run the fictional encounter using the capacity station timer.'],
      [5, 'Summarize', 'Give the oral summary. The observer checks it against the station’s rater focus.'],
      [3, 'Debrief', feedback],
    ];
  } else {
    steps = [
      [6, 'Present', 'Start the handoff circuit. The presenter gives the admission handoff.'],
      [4, 'Take questions', 'Have the receiver ask for clarification. The observer chooses one feedback focus.'],
      [5, 'Debrief', feedback],
      [5, 'Repeat and read back', 'Use the circuit’s repeat round. Check what the receiver heard and who will act next.'],
    ];
  }

  return {
    topic, audience, minutes, audienceLabel: label,
    competency: spec.competency,
    title: spec.title,
    objective: spec.objective[audience],
    setup: fullStation
      ? 'Before starting the clock, open the reading and assign the three roles.'
      : 'Use your own 10-minute timer with the station’s role cards.',
    rolePickerPath: topic === 'handoff' && audience === 'res' && fullStation ? '/handoff-roles.html' : null,
    reading, practice, roles,
    steps: steps.map(([minutes, title, instruction]) => ({ minutes, title, instruction })),
  };
}

function learnerUrl(origin, params) {
  const url = new URL('/', origin);
  url.search = new URLSearchParams(params);
  return url.href;
}
