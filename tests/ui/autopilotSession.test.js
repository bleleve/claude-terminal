/**
 * The Autopilot seen from a session (ui/components/chat/autopilotSession.js):
 * the footer chip with who is on duty and what they did for this session,
 * the crew's proposals about it above the composer, and a line in the
 * conversation when an agent acts on it. The tabs and the Autopilot state are
 * real; the crew's confirm/dismiss are faked.
 */

jest.mock('../../src/renderer/services/AutopilotCrew', () => {
  const { autopilotState } = require('../../src/renderer/state/autopilot.state');
  return {
    proposalsForTab: (id) => Object.values(autopilotState.get().proposals || {}).filter((p) => p.plan && String(p.plan.tabId) === String(id)),
    confirm: jest.fn(),
    dismiss: jest.fn(),
  };
});

// PilotReports.childOf finds a session's pilot through TerminalManager: read from the real tabs.
jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({
  pilotOf: (topicId) => {
    const { terminalsState: ts } = require('../../src/renderer/state/terminals.state');
    return [...ts.get().terminals].find(([, td]) => td.topic?.id === topicId && td.topicRole === 'pilot')?.[0] ?? null;
  },
}));

const A = require('../../src/shared/autopilot');
const { autopilotState } = require('../../src/renderer/state/autopilot.state');
const { terminalsState } = require('../../src/renderer/state/terminals.state');
const Crew = require('../../src/renderer/services/AutopilotCrew');
const { createAutopilotSession } = require('../../src/renderer/ui/components/chat/autopilotSession');
const J = require('../../src/shared/autopilot-journal');
const { autopilotJournalState } = require('../../src/renderer/state/autopilotJournal.state');

let decisionSeq = 0;
/** An event in the journal's renderer copy, as main's push would bring it. */
function addEvent(entry, at = Date.now()) {
  const e = J.normalizeEvent({ decisionId: `d-${++decisionSeq}`, ...entry, at });
  autopilotJournalState.set({ events: [...autopilotJournalState.get().events, e] });
}

const project = { id: 'p1', name: 'acme', path: '/repo' };
const frame = () => new Promise((r) => setTimeout(r, 0));

let session;
let notices;

function storeWith({ enabled = ['navigator', 'mechanic'], onShift = true } = {}) {
  const store = A.emptyStore();
  store.onShift = onShift;
  for (const a of store.defaults.agents) a.enabled = enabled.includes(a.id);
  return store;
}

function mount() {
  document.body.innerHTML = '<div class="dock" hidden></div><button class="chip" hidden></button>';
  notices = [];
  session = createAutopilotSession({
    dockEl: document.querySelector('.dock'),
    chipEl: document.querySelector('.chip'),
    getTerminalId: () => 7,
    onNotice: (text) => notices.push(text),
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  window.electron_api.autopilot = { setAgentEnabled: jest.fn(), setMode: jest.fn(), setShift: jest.fn(), setRemoteFixes: jest.fn() };
  terminalsState.set({ terminals: new Map([[7, { project, mode: 'chat', name: 'ENG-12', tabId: 'tab-7' }]]), activeTerminal: 7 });
  autopilotState.set({ store: storeWith(), proposals: {}, handled: {} });
  autopilotJournalState.set({ events: [], labels: {}, loaded: true });
});

afterEach(() => session?.destroy());

test('the chip says who is on duty for the project, and stays when nobody is', async () => {
  mount();
  const chip = document.querySelector('.chip');
  expect(chip.hidden).toBe(false);
  expect(chip.textContent).toContain('Autopilot · 2');
  expect(chip.querySelectorAll('svg')).toHaveLength(2);

  autopilotState.set({ store: storeWith({ onShift: false }) });
  await frame();
  expect(chip.textContent).toContain('Autopilot off shift');
  expect(chip.dataset.offShift).toBe('true');

  // Every agent off: the chip is where they are switched back on, so it stays.
  autopilotState.set({ store: storeWith({ enabled: [] }) });
  await frame();
  expect(chip.hidden).toBe(false);
  expect(chip.textContent).toContain('Autopilot off');
  expect(chip.dataset.off).toBe('true');
  expect(chip.querySelectorAll('svg').length).toBeGreaterThan(0);

  autopilotState.set({ store: null });
  await frame();
  expect(chip.hidden).toBe(true);
});

test("the chip's pack switches an agent on or off, and its mode, for the session's project", async () => {
  mount();
  document.querySelector('.chip').click();
  const pop = document.querySelector('.chat-autopilot-pop');
  const row = (id) => pop.querySelector(`[data-agent-id="${id}"]`);
  // The whole pack is listed, the agents switched off too.
  const off = A.emptyStore().defaults.agents.map((a) => a.id).find((id) => !['navigator', 'mechanic'].includes(id));
  expect(row('navigator').querySelector('.autopilot-toggle').checked).toBe(true);
  expect(row(off).classList.contains('off')).toBe(true);
  expect(row(off).querySelector('.autopilot-toggle').checked).toBe(false);

  const toggle = row('navigator').querySelector('.autopilot-toggle');
  toggle.checked = false;
  toggle.dispatchEvent(new Event('change', { bubbles: true }));
  expect(window.electron_api.autopilot.setAgentEnabled).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'navigator', enabled: false });

  row('mechanic').querySelector('.autopilot-mode').click();
  expect(window.electron_api.autopilot.setMode).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'mechanic', mode: 'auto' });
  // Clicks inside keep it open.
  expect(document.querySelector('.chat-autopilot-pop')).not.toBeNull();

  // Main answers with the new store: the popover follows, and the keyboard stays on the switch.
  row('navigator').querySelector('.autopilot-toggle').focus();
  autopilotState.set({ store: storeWith({ enabled: ['mechanic'] }) });
  await frame();
  expect(row('navigator').classList.contains('off')).toBe(true);
  expect(document.activeElement).toBe(row('navigator').querySelector('.autopilot-toggle'));
});

test("the Mechanic's relay to remote sessions is switched here too, for the session's project", async () => {
  const store = storeWith();
  store.projects.p1 = { overrides: { mechanic: { remoteFixes: false } }, agents: [] };
  autopilotState.set({ store });
  mount();
  document.querySelector('.chip').click();
  const pop = document.querySelector('.chat-autopilot-pop');
  expect(pop.querySelectorAll('.autopilot-remote')).toHaveLength(1);
  const remote = pop.querySelector('[data-agent-id="mechanic"] .autopilot-remote-toggle');
  expect(remote.checked).toBe(false);
  expect(pop.querySelector('[data-agent-id="mechanic"] .autopilot-remote').textContent.trim()).toBe('Nudge remote sessions');
  remote.checked = true;
  remote.dispatchEvent(new Event('change', { bubbles: true }));
  expect(window.electron_api.autopilot.setRemoteFixes).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'mechanic', enabled: true });
  expect(window.electron_api.autopilot.setAgentEnabled).not.toHaveBeenCalled();
  // Main answers: the switch follows, and keeps the keyboard.
  remote.focus();
  autopilotState.set({ store: storeWith() });
  await frame();
  const again = pop.querySelector('[data-agent-id="mechanic"] .autopilot-remote-toggle');
  expect(again.checked).toBe(true);
  expect(document.activeElement).toBe(again);
});

test('off shift, the popover says so and resumes the shift', async () => {
  autopilotState.set({ store: storeWith({ onShift: false }) });
  mount();
  document.querySelector('.chip').click();
  const shift = document.querySelector('.chat-autopilot-pop-shift');
  expect(shift.textContent).toBe('Start shift');
  shift.click();
  expect(window.electron_api.autopilot.setShift).toHaveBeenCalledWith(true);
});

test("a worktree session's switches set its parent project's pack", () => {
  terminalsState.set({ terminals: new Map([[7, { project: { id: 'wt-1', name: 'acme-wt' }, parentProjectId: 'p1', mode: 'chat', tabId: 'tab-7' }]]), activeTerminal: 7 });
  mount();
  document.querySelector('.chip').click();
  document.querySelector('[data-agent-id="mechanic"] .autopilot-mode').click();
  expect(window.electron_api.autopilot.setMode).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'mechanic', mode: 'auto' });
});

test("the crew's proposals about this session sit above the composer, with Confirm", async () => {
  mount();
  const dock = document.querySelector('.dock');
  expect(dock.hidden).toBe(true);
  autopilotState.set({ proposals: { k1: { requestId: 'k1', kind: 'pr', template: 'mechanic', agentId: 'mechanic', status: 'ready', projectId: 'p1', proposal: { decision: 'send', code: 'conflicts', session: 'ENG-12', base: 'main', pr: { number: 212 } }, plan: { tabId: 7 } } } });
  await frame();
  expect(dock.hidden).toBe(false);
  expect(dock.textContent).toContain('Ask the session to resolve the conflicts with main');
  dock.querySelector('.autopilot-confirm').click();
  expect(Crew.confirm).toHaveBeenCalledWith('k1');
});

test("on the pilot, the Ground crew's unread session is a link until it is read", async () => {
  const terminals = new Map([[7, { project, mode: 'chat', name: 'Checkout plan', tabId: 'tab-7' }], [8, { project, mode: 'chat', name: 'ENG-13', unseenResultAt: 1000 }]]);
  terminalsState.set({ terminals, activeTerminal: 7 });
  mount();
  const dock = document.querySelector('.dock');
  autopilotState.set({ proposals: { f1: { requestId: 'f1', kind: 'landed', template: 'ground-crew', agentId: 'ground-crew', status: 'ready', projectId: 'p1', proposal: { decision: 'finish', topic: 'Checkout', sessions: ['ENG-13'] }, plan: { tabId: 7, topicId: 'tp1', sessions: [{ tabId: 8, name: 'ENG-13' }] } } } });
  await frame();
  expect(dock.querySelector('.autopilot-session-link').textContent).toBe('ENG-13');

  // Read: a change of the tabs alone, and the dock follows it.
  terminalsState.set({ terminals: new Map([...terminals].map(([id, td]) => [id, { ...td, unseenResultAt: null }])) });
  await frame();
  expect(dock.querySelector('.autopilot-session-link')).toBeNull();
  expect(dock.textContent).toContain('Sessions: ENG-13');
});

test('what an agent does to this session from now on is said in the conversation, once', async () => {
  const store = storeWith();
  addEvent({ projectId: 'p1', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'handled', proposal: { decision: 'send', code: 'ciFailed', session: 'ENG-12', check: 'test' }, tabId: 'tab-7' }, Date.now() - 60000);
  autopilotState.set({ store });
  mount();
  expect(notices).toEqual([]); // before this view: history, not news

  const next = { ...store };
  addEvent({ projectId: 'p1', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'handled', proposal: { decision: 'send', code: 'ciFailed', session: 'ENG-12', check: 'test' }, tabId: 'tab-7' }, Date.now() + 10);
  addEvent({ projectId: 'p1', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'waiting', proposal: { code: 'behind' }, tabId: 'tab-7' }, Date.now() + 20);
  addEvent({ projectId: 'p1', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'handled', proposal: { decision: 'send', code: 'conflicts' }, tabId: 'tab-other' }, Date.now() + 30);
  autopilotState.set({ store: next });
  await frame();
  autopilotState.set({ store: { ...next } });
  await frame();
  expect(notices).toEqual(['Mechanic did this alone: Ask the session to fix the failing check “test”']);
});

test('a report handed on with the user\'s Confirm is said as what became of it, not as a plan to revise', async () => {
  mount();
  const next = storeWith();
  addEvent({ projectId: 'p1', agentId: 'navigator', template: 'navigator', kind: 'report', event: 'unchanged', by: 'confirm', proposal: { decision: 'pilot' }, tabId: 'tab-7' }, Date.now() + 10);
  addEvent({ projectId: 'p1', agentId: 'navigator', template: 'navigator', kind: 'report', event: 'handled', proposal: { decision: 'ticket' }, tabId: 'tab-7' }, Date.now() + 20);
  autopilotState.set({ store: next });
  await frame();
  expect(notices).toEqual([
    'Navigator did this on your Confirm: Hand it to the pilot',
    'Navigator did this alone: New ticket and session',
  ]);
});

test('a question the user answered on the card is not said as the agent\'s doing, whatever the answer', async () => {
  mount();
  const next = storeWith();
  const asked = { projectId: 'p1', agentId: 'navigator', template: 'navigator', kind: 'question', tabId: 'tab-7' };
  addEvent({ ...asked, event: 'changed', by: 'user', proposal: { decision: 'answer', answers: { 'Which runner?': 'Jest' } } }, Date.now() + 10);
  addEvent({ ...asked, event: 'unchanged', by: 'user', proposal: { decision: 'answer', answers: { 'Which linter?': 'ESLint' } } }, Date.now() + 20);
  autopilotState.set({ store: next });
  await frame();
  expect(notices).toEqual([]);
});

test("a click on the chip lists who watches and what they did for this session", () => {
  const store = storeWith();
  addEvent({ projectId: 'p1', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'waiting', proposal: { code: 'conflicts', session: 'ENG-12' }, subject: '#212 Address form', tabId: 'tab-7' });
  autopilotState.set({ store });
  mount();
  document.querySelector('.chip').click();
  const pop = document.querySelector('.chat-autopilot-pop');
  expect(pop.textContent).toContain('Navigator');
  expect(pop.textContent).toContain('Mechanic');
  expect(pop.querySelectorAll('.ap-journal-row')).toHaveLength(1);
  expect(pop.textContent).toContain('#212 Address form');
  document.querySelector('.chip').click();
  expect(document.querySelector('.chat-autopilot-pop')).toBeNull();
});

test('in a pilot: a line when the Mechanic proposed, notified or sent a fix for one of its sessions, never another topic\'s', async () => {
  const topic = { id: 'tp1', name: 'Topic' };
  terminalsState.set({
    terminals: new Map([
      [7, { project, mode: 'chat', name: 'Topic', tabId: 'tab-7', topic, topicRole: 'pilot' }],
      [8, { project, mode: 'chat', name: 'ENG-13 Address form', tabId: 'tab-8', topic }],
      [9, { project, mode: 'chat', name: 'ENG-14 Elsewhere', tabId: 'tab-9', topic: { id: 'tp2', name: 'Other' } }],
    ]),
    activeTerminal: 7,
  });
  mount();
  const next = storeWith();
  const line = { projectId: 'p1', agentId: 'mechanic', template: 'mechanic', kind: 'pr' };
  const prop = (code, number, extra = {}) => ({ code, session: 'old name', check: 'test', base: 'main', pr: { number, title: 'Change', url: `https://github.com/o/r/pull/${number}` }, ...extra });
  addEvent({ ...line, event: 'proposed', proposal: prop('ciFailed', 240, { decision: 'send' }), tabId: 'tab-8' }, Date.now() + 10);
  addEvent({ ...line, event: 'notified', proposal: prop('conflicts', 241), tabId: 'tab-8' }, Date.now() + 20);
  addEvent({ ...line, event: 'handled', proposal: prop('behind', 242, { decision: 'send' }), tabId: 'tab-8' }, Date.now() + 30);
  addEvent({ ...line, event: 'waiting', proposal: prop('behind', 243), tabId: 'tab-8' }, Date.now() + 40);
  addEvent({ ...line, event: 'notified', proposal: prop('conflicts', 244), tabId: 'tab-9' }, Date.now() + 50);
  autopilotState.set({ store: next });
  await frame();
  autopilotState.set({ store: { ...next } });
  await frame();
  expect(notices).toEqual([
    'Mechanic suggests a fix in “ENG-13 Address form”: #240, check “test” failing',
    'Mechanic notified you about “ENG-13 Address form”: #241, conflicts with main',
    'Mechanic sent “ENG-13 Address form” back to work: #242, behind main',
  ]);
});
