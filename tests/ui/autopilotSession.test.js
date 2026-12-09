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

const A = require('../../src/shared/autopilot');
const { autopilotState } = require('../../src/renderer/state/autopilot.state');
const { terminalsState } = require('../../src/renderer/state/terminals.state');
const Crew = require('../../src/renderer/services/AutopilotCrew');
const { createAutopilotSession } = require('../../src/renderer/ui/components/chat/autopilotSession');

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
  terminalsState.set({ terminals: new Map([[7, { project, mode: 'chat', name: 'ENG-12', tabId: 'tab-7' }]]), activeTerminal: 7 });
  autopilotState.set({ store: storeWith(), proposals: {}, handled: {} });
});

afterEach(() => session?.destroy());

test('the chip says who is on duty for the project, and nothing when nobody is', async () => {
  mount();
  const chip = document.querySelector('.chip');
  expect(chip.hidden).toBe(false);
  expect(chip.textContent).toContain('Autopilot · 2');
  expect(chip.querySelectorAll('svg')).toHaveLength(2);

  autopilotState.set({ store: storeWith({ onShift: false }) });
  await frame();
  expect(chip.textContent).toContain('Autopilot off shift');
  expect(chip.dataset.offShift).toBe('true');

  autopilotState.set({ store: storeWith({ enabled: [] }) });
  await frame();
  expect(chip.hidden).toBe(true);
});

test("the crew's proposals about this session sit above the composer, with Confirm", async () => {
  mount();
  const dock = document.querySelector('.dock');
  expect(dock.hidden).toBe(true);
  autopilotState.set({ proposals: { k1: { requestId: 'k1', kind: 'pr', template: 'mechanic', agentId: 'mechanic', status: 'ready', projectId: 'p1', proposal: { decision: 'send', code: 'conflicts', session: 'ENG-12', base: 'main', pr: { number: 212 } }, plan: { tabId: 7 } } } });
  await frame();
  expect(dock.hidden).toBe(false);
  expect(dock.textContent).toContain('Ask ENG-12 to resolve the conflicts with main');
  dock.querySelector('.autopilot-confirm').click();
  expect(Crew.confirm).toHaveBeenCalledWith('k1');
});

test('what an agent does to this session from now on is said in the conversation, once', async () => {
  const store = storeWith();
  A.journalAdd(store, { projectId: 'p1', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'handled', proposal: { decision: 'send', code: 'ciFailed', session: 'ENG-12', check: 'test' }, tabId: 'tab-7' }, Date.now() - 60000);
  autopilotState.set({ store });
  mount();
  expect(notices).toEqual([]); // before this view: history, not news

  const next = { ...store, journal: [...store.journal] };
  A.journalAdd(next, { projectId: 'p1', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'handled', proposal: { decision: 'send', code: 'ciFailed', session: 'ENG-12', check: 'test' }, tabId: 'tab-7' }, Date.now() + 10);
  A.journalAdd(next, { projectId: 'p1', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'waiting', proposal: { code: 'behind' }, tabId: 'tab-7' }, Date.now() + 20);
  A.journalAdd(next, { projectId: 'p1', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'handled', proposal: { decision: 'send', code: 'conflicts' }, tabId: 'tab-other' }, Date.now() + 30);
  autopilotState.set({ store: next });
  await frame();
  autopilotState.set({ store: { ...next } });
  await frame();
  expect(notices).toEqual(['Mechanic did this alone: Ask ENG-12 to fix the failing check test']);
});

test('a report handed on with the user\'s Confirm is said as what became of it, not as a plan to revise', async () => {
  mount();
  const next = storeWith();
  A.journalAdd(next, { projectId: 'p1', agentId: 'navigator', template: 'navigator', kind: 'report', event: 'unchanged', proposal: { decision: 'pilot' }, tabId: 'tab-7' }, Date.now() + 10);
  A.journalAdd(next, { projectId: 'p1', agentId: 'navigator', template: 'navigator', kind: 'report', event: 'handled', proposal: { decision: 'ticket' }, tabId: 'tab-7' }, Date.now() + 20);
  autopilotState.set({ store: next });
  await frame();
  expect(notices).toEqual([
    'Navigator did this on your Confirm: Hand it to the pilot',
    'Navigator did this alone: New ticket and session',
  ]);
});

test("a click on the chip lists who watches and what they did for this session", () => {
  const store = storeWith();
  A.journalAdd(store, { projectId: 'p1', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'waiting', proposal: { code: 'conflicts', session: 'ENG-12' }, subject: '#212 Address form', tabId: 'tab-7' });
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
