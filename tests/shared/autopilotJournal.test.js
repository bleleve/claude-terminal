/**
 * The Autopilot's decision journal (shared/autopilot-journal.js): events
 * gathered into one dossier per decision, a month per project, filters.
 */

const J = require('../../src/shared/autopilot-journal');

const DAY = 24 * 60 * 60 * 1000;
const ev = (over) => J.normalizeEvent({ at: 1000, projectId: 'p1', agentId: 'navigator', template: 'navigator', kind: 'question', event: 'proposed', ...over });

describe('an event', () => {
  test('keeps the reason, the rules, the answer, the questions and what it changed; drops the rest', () => {
    const e = ev({
      decisionId: 'r1', reason: 'They use Jest', rules: [{ text: 'Never skip tests' }, 'Prefer Jest'], rule: 'Leave me billing',
      answer: { answers: { 'Which runner?': 'Vitest' } }, questions: [{ question: 'Which runner?', options: [{ label: 'Jest' }, 'Vitest'] }],
      effects: { tickets: [{ key: 'ENG-1', from: { id: 's1', name: 'In Progress' } }], tabs: [{ tabId: 't1', cliSessionId: 'c1', closed: true }], processes: 2, evil: 1 },
      proposal: { decision: 'answer', answers: { 'Which runner?': 'Jest' }, evil: 'x' }, toolUseId: 'toolu_1', sourceTabId: 't9', evil: 'x',
    });
    expect(e).toMatchObject({
      decisionId: 'r1', reason: 'They use Jest', rules: ['Never skip tests', 'Prefer Jest'], rule: 'Leave me billing',
      answer: { answers: { 'Which runner?': 'Vitest' } }, questions: [{ question: 'Which runner?', options: ['Jest', 'Vitest'] }],
      toolUseId: 'toolu_1', sourceTabId: 't9',
    });
    expect(e.proposal).toEqual({ decision: 'answer', answers: { 'Which runner?': 'Jest' } });
    expect(e.effects).toEqual({ tickets: [{ key: 'ENG-1', connectionId: null, ref: null, title: null, from: { id: 's1', name: 'In Progress', category: null } }], tabs: [{ tabId: 't1', cliSessionId: 'c1', closed: true }], processes: 2 });
    expect(e.evil).toBeUndefined();
    expect(ev({ event: 'bogus' })).toBeNull();
    expect(ev({ projectId: '' })).toBeNull();
  });

  test('a waiting or a hold that repeats its decision is a repeat; anything else is not', () => {
    expect(J.isRepeat(ev({ event: 'waiting' }), ev({ event: 'waiting' }))).toBe(true);
    expect(J.isRepeat(ev({ event: 'held', held: { reason: 'cap' } }), ev({ event: 'held', held: { reason: 'cap' } }))).toBe(true);
    expect(J.isRepeat(ev({ event: 'held', held: { reason: 'cap' } }), ev({ event: 'held', held: { reason: 'gate' } }))).toBe(false);
    expect(J.isRepeat(ev({ event: 'proposed' }), ev({ event: 'proposed' }))).toBe(false);
    expect(J.isRepeat(null, ev({ event: 'waiting' }))).toBe(false);
  });
});

describe('retention', () => {
  test('a month per project, and each project counted on its own', () => {
    const now = 40 * DAY;
    const events = [
      ev({ at: now - 31 * DAY }),
      ev({ at: now - 29 * DAY }),
      ...Array.from({ length: 5 }, (_, i) => ev({ projectId: 'busy', at: now - i })),
      ev({ projectId: 'quiet', at: now - 20 * DAY }),
    ].sort((a, b) => a.at - b.at);
    const kept = J.retain(events, now, { perProject: 3 });
    expect(kept.filter((e) => e.projectId === 'p1')).toHaveLength(1);
    expect(kept.filter((e) => e.projectId === 'busy')).toHaveLength(3);
    // The busy project's activity never pushes the quiet one's history out.
    expect(kept.filter((e) => e.projectId === 'quiet')).toHaveLength(1);
  });
});

describe('dossiers', () => {
  test('one per decision, newest first, with its status, who answered, why and what was given instead', () => {
    const events = [
      ev({ decisionId: 'r1', at: 1, event: 'proposed', reason: 'They use Jest', proposal: { decision: 'answer', answers: { Q: 'Jest' } }, subject: 'Q', tabId: 't7' }),
      ev({ decisionId: 'crew:k', at: 2, agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'waiting' }),
      ev({ decisionId: 'r1', at: 3, event: 'changed', by: 'user', answer: { answers: { Q: 'Vitest' } } }),
      ev({ decisionId: 'r1', at: 4, event: 'redirected', by: 'user', note: 'Use Vitest', target: 'ENG-12' }),
    ];
    const labels = { t7: { tabId: 't7', name: 'ENG-12', topicId: 'tp', topicName: 'Checkout' } };
    const [first, second] = J.decisionsOf(events, labels);
    expect(first).toMatchObject({ id: 'r1', status: 'redirected', reason: 'They use Jest', answer: { answers: { Q: 'Vitest' } }, session: 'ENG-12', topic: { id: 'tp', name: 'Checkout' } });
    expect(first.redirects).toEqual([{ at: 4, text: 'Use Vitest', target: 'ENG-12' }]);
    expect(first.events.map((e) => e.event)).toEqual(['proposed', 'changed', 'redirected']);
    expect(second).toMatchObject({ id: 'crew:k', status: 'waiting' });
  });

  test('filters stack, a session finds what it raised too, and words are found with or without accents', () => {
    const list = J.decisionsOf([
      ev({ decisionId: 'a', at: 10, subject: 'Quelle réponse ?', tabId: 't1' }),
      ev({ decisionId: 'b', at: 20, agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'handled', tabId: 't2', proposal: { decision: 'send', pr: { number: 42, title: 'Fix', url: 'u' } } }),
      ev({ decisionId: 'c', at: 30, kind: 'report', event: 'handled', tabId: 'pilot', sourceTabId: 't1', proposal: { decision: 'pilot' } }),
    ]);
    const ids = (f) => J.filterDecisions(list, { now: 100, ...f }).map((d) => d.id);
    expect(ids({})).toEqual(['c', 'b', 'a']);
    expect(ids({ agents: ['mechanic'] })).toEqual(['b']);
    expect(ids({ statuses: ['auto'] })).toEqual(['c', 'b']);
    expect(ids({ tabIds: ['t1'] })).toEqual(['c', 'a']);
    expect(ids({ query: 'reponse' })).toEqual(['a']);
    expect(ids({ query: '#42' })).toEqual(['b']);
    expect(J.facetCounts(list, { agents: ['mechanic'] }, 'agents', (d) => d.template).get('navigator')).toBe(2);
  });

  test('lines from before the decision journal are grouped, a run of them up to the line that ends it', () => {
    const legacy = J.fromLegacy([
      { at: 1, projectId: 'p1', agentId: 'navigator', kind: 'question', event: 'proposed', subject: 'Q', tabId: 't' },
      { at: 2, projectId: 'p1', agentId: 'navigator', kind: 'question', event: 'unchanged', subject: 'Q', tabId: 't' },
      { at: 3, projectId: 'p1', agentId: 'navigator', kind: 'question', event: 'proposed', subject: 'Q', tabId: 't' },
    ]);
    expect(legacy[0].decisionId).toBe(legacy[1].decisionId);
    expect(legacy[2].decisionId).not.toBe(legacy[0].decisionId);
    expect(legacy[0].decisionId.startsWith('legacy:')).toBe(true);
  });
});

describe('labels', () => {
  test('a tab is named again only when something changed, its reopening data included', () => {
    const a = J.normalizeLabel({ at: 1, tabId: 't', name: 'ENG-1', cliSessionId: 'c1', cwd: '/repo' });
    expect(a).toMatchObject({ type: 'label', tabId: 't', name: 'ENG-1', cliSessionId: 'c1', cwd: '/repo' });
    expect(J.labelChanged(a, { ...a })).toBe(false);
    expect(J.labelChanged(a, { ...a, topicId: 'tp', topicName: 'T' })).toBe(true);
    expect(J.labelChanged(null, { tabId: 't' })).toBe(false);
  });

  test('the file reads line by line, a broken line skipped and counted', () => {
    const text = [J.toLine(ev({ decisionId: 'r1', at: 2 })), '{"broken', J.toLine(J.normalizeLabel({ at: 1, tabId: 't', name: 'N' })), J.toLine(ev({ decisionId: 'r0', at: 1 }))].join('\n');
    const read = J.parseLines(text);
    expect(read.events.map((e) => e.decisionId)).toEqual(['r0', 'r1']);
    expect(read.labels.t.name).toBe('N');
    expect(read.bad).toBe(1);
  });
});
