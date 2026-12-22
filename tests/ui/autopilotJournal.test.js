/**
 * The decision journal drawn (ui/components/AutopilotJournal.js): the
 * Cockpit's, every project's agents with stacked filters, and a session's
 * Timeline, what it asked and who decided; and a decision redirected from
 * its dossier (services/AutopilotRedirect.js). The tabs and the journal
 * state are real; TerminalManager is faked.
 */

jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({
  sendToTab: jest.fn(() => ({ ok: true })),
  revealTab: jest.fn(),
  resumeSession: jest.fn(),
}));
jest.mock('../../src/renderer/ui/components/Toast', () => ({ showToast: jest.fn() }));

const J = require('../../src/shared/autopilot-journal');
const T = require('../../src/shared/session-timeline');
const TM = require('../../src/renderer/ui/components/TerminalManager');
const { terminalsState } = require('../../src/renderer/state/terminals.state');
const { autopilotJournalState } = require('../../src/renderer/state/autopilotJournal.state');
const Journal = require('../../src/renderer/ui/components/AutopilotJournal');
const Redirect = require('../../src/renderer/services/AutopilotRedirect');

const project = { id: 'p1', name: 'acme', path: '/repo' };
const NOW = Date.now();
const flush = () => new Promise((r) => setTimeout(r, 0));

function events(list) {
  autopilotJournalState.set({ events: list.map((e, i) => J.normalizeEvent({ at: NOW - (list.length - i) * 1000, projectId: 'p1', ...e })), labels: {}, loaded: true });
}

function host() {
  document.body.innerHTML = '<section id="h"></section>';
  return document.getElementById('h');
}

const rows = (el) => [...el.querySelectorAll('.ap-jd')];
const chipOf = (el, group, value) => el.querySelector(`.ap-jf-chip[data-group="${group}"][data-value="${value}"]`);

beforeEach(() => {
  jest.clearAllMocks();
  Journal._resetFilters();
  window.electron_api.autopilot = { journalRedirected: jest.fn().mockResolvedValue({ success: true }) };
  window.electron_api.chat = { ...(window.electron_api.chat || {}), interrupt: jest.fn() };
  terminalsState.set({ terminals: new Map([[7, { project, mode: 'chat', name: 'ENG-12', tabId: 'tab-7', status: 'ready', chatView: { getSessionId: () => 's7' } }]]), activeTerminal: 7 });
});

describe('the Cockpit', () => {
  const sample = [
    { decisionId: 'r1', agentId: 'navigator', template: 'navigator', kind: 'question', event: 'proposed', subject: 'Which runner?', tabId: 'tab-7', reason: 'They use Jest', proposal: { decision: 'answer', answers: { 'Which runner?': 'Jest' } } },
    { decisionId: 'r1', agentId: 'navigator', template: 'navigator', kind: 'question', event: 'changed', by: 'user', tabId: 'tab-7', answer: { answers: { 'Which runner?': 'Vitest' } } },
    { decisionId: 'crew:k', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'waiting', subject: '#160 Crew', tabId: 'tab-7' },
    { decisionId: 'crew:k', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'waiting', subject: '#160 Crew', tabId: 'tab-7' },
    { decisionId: 'perm-1', agentId: 'user', kind: 'permission', event: 'answered', by: 'user', subject: 'Bash: ls', tabId: 'tab-7' },
  ];

  test('one row per decision, the user\'s own permissions left out, newest first', () => {
    events(sample);
    const el = host();
    Journal.mount(el, { scope: 'cockpit' });
    expect(rows(el).map((r) => r.dataset.id)).toEqual(['crew:k', 'r1']);
    expect(el.querySelector('.ap-jd-count').textContent).toBe('Decisions: 2');
  });

  test('filters stack and say what each would keep; Show everything puts them back', () => {
    events(sample);
    const el = host();
    Journal.mount(el, { scope: 'cockpit' });
    expect(chipOf(el, 'agents', 'mechanic').textContent).toContain('1');
    chipOf(el, 'agents', 'mechanic').click();
    expect(rows(el).map((r) => r.dataset.id)).toEqual(['crew:k']);
    // A facet lists only what the others leave: no correction among the Mechanic's.
    expect(chipOf(el, 'statuses', 'corrected')).toBeNull();
    chipOf(el, 'agents', 'mechanic').click();
    chipOf(el, 'statuses', 'corrected').click();
    expect(rows(el).map((r) => r.dataset.id)).toEqual(['r1']);
    el.querySelector('.ap-jf-reset').click();
    expect(rows(el)).toHaveLength(2);
  });

  test('a dossier unfolds: what was asked, proposed and why, what you gave instead, its events', () => {
    events(sample);
    const el = host();
    Journal.mount(el, { scope: 'cockpit' });
    el.querySelector('.ap-jd[data-id="r1"] .ap-jd-head').click();
    const body = el.querySelector('.ap-jd[data-id="r1"] .ap-jd-body').textContent;
    expect(body).toContain('They use Jest');
    expect(body).toContain('Vitest');
    expect(el.querySelectorAll('.ap-jd[data-id="r1"] .ap-jd-events li')).toHaveLength(2);
    // Corrected by the user: a rule to teach the Navigator.
    expect(el.querySelector('.ap-jd[data-id="r1"] [data-action="teach"]')).not.toBeNull();
  });

  test('words are searched in the whole dossier', async () => {
    events(sample);
    const el = host();
    Journal.mount(el, { scope: 'cockpit' });
    const search = el.querySelector('.ap-jf-search');
    search.value = 'jest';
    search.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 200));
    expect(rows(el).map((r) => r.dataset.id)).toEqual(['r1']);
    search.value = 'nothing like it';
    search.dispatchEvent(new Event('input'));
    await new Promise((r) => setTimeout(r, 200));
    expect(rows(el)).toHaveLength(0);
    expect(el.querySelector('.ap-jd-empty').textContent).toBe('No decision matches these filters.');
  });
});

describe('a session\'s Timeline', () => {
  const ts = (s) => new Date(NOW - 60000 + s * 1000).toISOString();
  const transcript = [
    { type: 'assistant', timestamp: ts(1), message: { content: [{ type: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: { questions: [{ question: 'Which checks?', multiSelect: true, options: [{ label: 'Lint' }, { label: 'Types' }, { label: 'E2E' }] }] } }] } },
    { type: 'user', timestamp: ts(2), toolUseResult: { answers: { 'Which checks?': 'Lint, E2E' } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_q', content: 'ok' }] } },
    { type: 'assistant', timestamp: ts(3), message: { content: [{ type: 'tool_use', id: 'toolu_p', name: 'ExitPlanMode', input: { plan: '# Ship it' } }] } },
    { type: 'user', timestamp: ts(4), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_p', content: 'approved' }] } },
  ];
  const items = () => {
    const c = T.createCollector();
    for (const l of transcript) c.onLine(JSON.stringify(l));
    return c.result();
  };
  const mountTimeline = (onReveal = jest.fn()) => {
    const el = host();
    Journal.mount(el, { scope: 'session', getTab: () => ({ tabId: 'tab-7', projectId: 'p1', name: 'ENG-12' }), timeline: { getItems: items, onReveal } });
    return el;
  };

  test('what the session asked, with what was picked, and who decided each', () => {
    events([
      { decisionId: 'r9', agentId: 'navigator', template: 'navigator', kind: 'question', event: 'handled', toolUseId: 'toolu_q', tabId: 'tab-7', proposal: { decision: 'answer', answers: { 'Which checks?': 'Lint, E2E' } } },
    ]);
    const el = mountTimeline();
    const question = rows(el).find((r) => r.dataset.id === 'r9');
    const plan = rows(el).find((r) => r.dataset.id === 'item:toolu_p');
    expect(question.querySelector('.ap-jd-decider').textContent).toBe('Navigator · auto');
    expect(plan.querySelector('.ap-jd-decider').textContent).toBe('You');
    expect(plan.querySelector('.ap-jd-status').textContent).toBe('Approved');
    question.querySelector('.ap-jd-head').click();
    const picked = [...el.querySelectorAll('.ap-jd[data-id="r9"] .ap-jd-q-choices li.picked .ap-jd-q-label')].map((x) => x.textContent);
    expect(picked).toEqual(['Lint', 'E2E']);
    expect(el.querySelector('.ap-jd[data-id="r9"] .ap-jd-q-multi')).not.toBeNull();
  });

  test('after a restart the tab has a new id: the decisions made under the old one are still its own', () => {
    events([
      { decisionId: 'crew:k', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'handled', tabId: 'tab-old', proposal: { decision: 'send', code: 'conflicts' } },
    ]);
    autopilotJournalState.set({ labels: { 'tab-old': { type: 'label', at: 1, tabId: 'tab-old', name: 'ENG-12', cliSessionId: 'cli-12' } } });
    const el = host();
    Journal.mount(el, { scope: 'session', getTab: () => ({ tabId: 'tab-7', cliSessionId: 'cli-12' }), timeline: { getItems: () => [] } });
    expect(rows(el).map((r) => r.dataset.id)).toEqual(['crew:k']);
  });

  test('moved to another account on a summary: the decisions of the session left behind stay, and a redirect goes to this tab', async () => {
    events([
      { decisionId: 'r8', agentId: 'navigator', template: 'navigator', kind: 'question', event: 'handled', subject: 'Which runner?', tabId: 'tab-old', proposal: { decision: 'answer', answers: { 'Which runner?': 'Jest' } } },
    ]);
    autopilotJournalState.set({ labels: { 'tab-old': { type: 'label', at: 1, tabId: 'tab-old', name: 'ENG-12', projectId: 'p1', cliSessionId: 'cli-old' } } });
    const el = host();
    Journal.mount(el, { scope: 'session', getTab: () => ({ tabId: 'tab-7', cliSessionId: 'cli-new', sessionIds: ['cli-new', 'cli-old'] }), timeline: { getItems: () => [] } });
    expect(rows(el).map((r) => r.dataset.id)).toEqual(['r8']);
    el.querySelector('.ap-jd-head').click();
    el.querySelector('[data-action="redirect"]').click();
    const text = el.querySelector('.ap-jd-redirect-text');
    text.value = 'Use Vitest';
    text.dispatchEvent(new Event('input', { bubbles: true }));
    el.querySelector('.ap-jd-redirect-send').click();
    for (let i = 0; i < 5; i++) await flush();
    expect(TM.resumeSession).not.toHaveBeenCalled();
    expect(TM.sendToTab).toHaveBeenCalledWith('tab-7', expect.stringContaining('Use Vitest'), { background: true });
  });

  test('says it is reading, not that there is nothing, while the transcripts load', () => {
    events([]);
    let loading = true;
    const el = host();
    const mounted = Journal.mount(el, { scope: 'session', getTab: () => ({ tabId: 'tab-7' }), timeline: { getItems: () => [], isLoading: () => loading } });
    const text = () => el.querySelector('.ap-jd-empty').textContent;
    const reading = text();
    loading = false;
    mounted.redraw();
    expect(reading).toBe('Loading...');
    expect(text()).not.toBe(reading);
  });

  test('filters by kind and by who decided; a moment leads back to the conversation', () => {
    events([]);
    const onReveal = jest.fn();
    const el = mountTimeline(onReveal);
    expect(chipOf(el, 'deciders', 'you').textContent).toContain('2');
    chipOf(el, 'kinds', 'plan').click();
    expect(rows(el)).toHaveLength(1);
    rows(el)[0].querySelector('.ap-jd-head').click();
    el.querySelector('[data-action="reveal"]').click();
    expect(onReveal).toHaveBeenCalledWith(expect.objectContaining({ kind: 'plan', item: expect.objectContaining({ toolUseId: 'toolu_p' }) }));
  });
});

describe('redirecting a decision', () => {
  const applied = [
    { decisionId: 'r1', agentId: 'navigator', template: 'navigator', kind: 'question', event: 'handled', subject: 'Which runner?', tabId: 'tab-7', proposal: { decision: 'answer', answers: { 'Which runner?': 'Jest' } } },
  ];

  test('only what an agent applied and that reached a conversation', () => {
    events(applied);
    const [d] = J.decisionsOf(autopilotJournalState.get().events);
    expect(Redirect.canRedirect(d)).toBe(true);
    expect(Redirect.canRedirect({ ...d, events: [{ event: 'proposed' }] })).toBe(false);
    expect(Redirect.canRedirect({ ...d, kind: 'landed', proposal: { decision: 'finish' } })).toBe(false);
  });

  test('the message quotes the decision, then the correction, then asks to undo what no longer holds', () => {
    events(applied);
    const [d] = J.decisionsOf(autopilotJournalState.get().events);
    const text = Redirect.messageOf(d, 'Use Vitest');
    expect(text).toContain('Which runner?');
    expect(text).toContain('"Jest"');
    expect(text).toContain('What I want instead: Use Vitest');
    expect(text).toContain('undo what no longer holds');
  });

  test('after a restart, the tab now holding the conversation is the one told, not a second copy', () => {
    const d = { kind: 'question', proposal: { decision: 'answer', answers: {} }, events: [{ event: 'handled' }], tabId: 'tab-old' };
    const labels = { 'tab-old': { tabId: 'tab-old', name: 'ENG-12', cliSessionId: 'cli-12' } };
    const terminals = new Map([[7, { tabId: 'tab-7', name: 'ENG-12', claudeSessionId: 'cli-12' }]]);
    expect(Redirect.targetOf(d, { labels, terminals })).toMatchObject({ tabId: 'tab-old', termId: 7 });
  });

  test('a stall is told to the topic\'s pilot, even closed, from its label', () => {
    const d = { kind: 'stalled', proposal: { decision: 'relay', topicId: 'tp' }, events: [{ event: 'handled' }], tabId: 'tab-child' };
    const labels = { 'tab-p': { tabId: 'tab-p', name: 'Pilot', topicId: 'tp', topicRole: 'pilot', cliSessionId: 'c1' } };
    expect(Redirect.targetOf(d, { labels, terminals: new Map() })).toMatchObject({ tabId: 'tab-p', name: 'Pilot', termId: null });
  });

  test('from the dossier: the form, the message as it will go, sent to the session, written on the decision', async () => {
    terminalsState.set({ terminals: new Map([[7, { project, mode: 'chat', name: 'ENG-12', tabId: 'tab-7', status: 'working', chatView: { getSessionId: () => 's7' } }]]), activeTerminal: 7 });
    events(applied);
    const el = host();
    Journal.mount(el, { scope: 'cockpit' });
    el.querySelector('.ap-jd-head').click();
    el.querySelector('[data-action="redirect"]').click();
    const text = el.querySelector('.ap-jd-redirect-text');
    expect(el.querySelector('.ap-jd-redirect-to').textContent).toBe('To ENG-12');
    expect(el.querySelector('.ap-jd-redirect-send').disabled).toBe(true);
    text.value = 'Use Vitest';
    text.dispatchEvent(new Event('input', { bubbles: true }));
    expect(el.querySelector('.ap-jd-redirect-preview pre').textContent).toContain('Use Vitest');
    // Stops a session at work first: it is not busy any more once interrupted.
    window.electron_api.chat.interrupt.mockImplementation(() => {
      const td = terminalsState.get().terminals.get(7);
      terminalsState.set({ terminals: new Map([[7, { ...td, status: 'ready' }]]) });
    });
    el.querySelector('.ap-jd-redirect-send').click();
    for (let i = 0; i < 5; i++) await flush();
    expect(window.electron_api.chat.interrupt).toHaveBeenCalledWith({ sessionId: 's7' });
    expect(TM.sendToTab).toHaveBeenCalledWith('tab-7', expect.stringContaining('What I want instead: Use Vitest'), { background: true });
    expect(window.electron_api.autopilot.journalRedirected).toHaveBeenCalledWith({ decisionId: 'r1', note: 'Use Vitest', target: 'ENG-12', tabId: 'tab-7', reopened: false });
    expect(el.querySelector('.ap-jd-redirect')).toBeNull();
  });
});
