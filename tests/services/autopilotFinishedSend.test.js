/**
 * A finished session is not woken by an agent (AutopilotCrew.refuseSend,
 * features/mcpTabSend.js).
 *
 * The case it comes from: after a restart, a topic's pilot was told to resume
 * its sessions and sent each one a message (tab_send), the finished ones
 * included. Each resumed a long conversation whose cache had expired, only to
 * find its work over. Now a session the Ground crew proposed to close is
 * refused: the agent is told why and to open a new session with a brief
 * instead, and the proposal is raised to the user, who still decides. The
 * tabs, the autopilot state and the crew are real; the bridge, the board's
 * pull request cache, TerminalManager and the toast are faked.
 */

jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({ closeTerminal: jest.fn(), revealTab: jest.fn(), sendToTab: jest.fn(), getTabByTabId: jest.fn() }));
jest.mock('../../src/renderer/ui/components/Toast', () => ({ showToast: jest.fn() }));
const overviews = {};
jest.mock('../../src/renderer/ui/components/MoveBoard', () => ({
  overviewOf: (td) => (td?.claudeSessionId ? overviews[td.claudeSessionId] || null : null),
  refreshOverviews: jest.fn().mockResolvedValue(0),
}));

const A = require('../../src/shared/autopilot');
const Crew = require('../../src/renderer/services/AutopilotCrew');
const { sendForMcp } = require('../../src/renderer/features/mcpTabSend');
const { suggestionHtml } = require('../../src/renderer/ui/components/chat/autopilotSuggestion');
const { autopilotState } = require('../../src/renderer/state/autopilot.state');
const { terminalsState } = require('../../src/renderer/state/terminals.state');
const TerminalManager = require('../../src/renderer/ui/components/TerminalManager');
const Toast = require('../../src/renderer/ui/components/Toast');

const topic = { id: 'tp1', name: 'Checkout redesign', color: 'blue' };
const project = { id: 'p1', name: 'acme-web', path: '/code/acme' };
const clean = { staged: 0, unstaged: 0, untracked: 0, conflicts: 0 };
const pr = (n, state = 'merged') => ({ pullRequest: { url: `https://github.com/o/r/pull/${n}`, number: n, repo: 'o/r', state, title: `Change ${n}` } });
const ws = (dir, n, extra = {}) => ({ dir, isRoot: false, branch: `feat/${n}`, dirty: clean, ahead: 0, pr: pr(n), ...extra });
const session = (workspaces = []) => ({ isRepo: true, mode: 'session', workspaces, createdPrs: [] });

let api;
let ticketStates;
let links;

function tab(id, extra = {}) {
  return [id, { project, mode: 'chat', status: 'ready', name: `Tab ${id}`, tabId: `tab-${id}`, claudeSessionId: `s${id}`, topic, ...extra }];
}

function setup({ mode = 'ask', tabs, active = 1 } = {}) {
  const store = A.emptyStore();
  const crew = store.defaults.agents.find((a) => a.id === 'ground-crew');
  crew.enabled = true;
  crew.mode = mode;
  autopilotState.set({ store, proposals: {}, handled: {} });
  terminalsState.set({ terminals: new Map(tabs), activeTerminal: active });
}

/**
 * The topic the morning after: its pilot (1); ENG-12 done and merged (2);
 * ENG-13 still on its open pull request (3); a session with no ticket that
 * reported its work done to the pilot and took no turn since (4).
 */
const morning = () => [
  tab(1, { topicRole: 'pilot', name: 'Checkout plan' }),
  tab(2, { name: 'ENG-12 Address form' }),
  tab(3, { name: 'ENG-13 Coupon field' }),
  tab(4, { name: 'Copy review', doneReportAt: 1_000 }),
];

/** What the pilot sent each of them after the restart, through tab_send. */
const resume = (n) => sendForMcp({ tabId: `tab-${n}`, content: 'The machine restarted: resume where you were.' }, { TerminalManager, crew: Crew });

beforeEach(() => {
  jest.clearAllMocks();
  Crew._reset();
  Crew._setCloseSettle(0);
  for (const k of Object.keys(overviews)) delete overviews[k];
  overviews.s1 = session();
  overviews.s2 = session([ws('/code/acme-eng-12', 41)]);
  overviews.s3 = session([ws('/code/acme-eng-13', 42, { pr: pr(42, 'open') })]);
  overviews.s4 = session();
  ticketStates = { 'ENG-12': 'done', 'ENG-13': 'started' };
  links = { s2: ['ENG-12'], s3: ['ENG-13'] };
  api = {
    autopilot: { crewRecord: jest.fn(), crewHandled: jest.fn(), setMode: jest.fn() },
    issueLinks: { get: jest.fn(async (key) => ({ ok: true, links: (links[key] || []).map((k) => ({ ref: `linear:${k}`, connectionId: 'c1', status: 'linked' })) })) },
    issueTrackers: { getIssue: jest.fn(async (_c, key) => ({ ok: true, issue: { key, state: { category: ticketStates[key] } } })) },
    git: {
      worktreeStopProcesses: jest.fn(async () => ({ success: true, stopped: [] })),
      worktreeComposeDown: jest.fn(async () => ({ success: true, projects: [] })),
      worktreeRemove: jest.fn(async () => ({ success: true })),
      deleteBranch: jest.fn(async () => ({ success: true })),
    },
  };
  window.electron_api = api;
  TerminalManager.getTabByTabId.mockImplementation((tabId) => {
    const entry = [...terminalsState.get().terminals.entries()].find(([, td]) => td.tabId === tabId);
    return entry ? { id: entry[0], data: entry[1] } : null;
  });
  TerminalManager.sendToTab.mockImplementation((tabId) => ({ ok: true, tabId, mode: 'chat' }));
});

describe('a pilot resuming its sessions after a restart', () => {
  test('the finished ones are refused with the reason and what to do instead; the one still at work gets its message', async () => {
    setup({ tabs: morning() });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1').proposal.sessions).toEqual(['ENG-12 Address form', 'Copy review']);

    const done = resume(2);
    expect(done).toMatchObject({ ok: false, refused: 'finished' });
    expect(done.error).toContain('Not sent: "ENG-12 Address form" is finished: its tickets (ENG-12) are all done or canceled');
    expect(done.error).toContain('The Ground crew has proposed to the user to close it');
    expect(done.error).toContain('open a new session with a brief');

    expect(resume(4).error).toContain('"Copy review" is finished: it reported its work done to its pilot');

    expect(resume(3)).toEqual({ ok: true, tabId: 'tab-3', mode: 'chat' });
    expect(TerminalManager.sendToTab.mock.calls.map(([id]) => id)).toEqual(['tab-3']);
  });

  test('without a ticket, its pull requests merged: refused, and said so', async () => {
    links.s2 = [];
    setup({ tabs: morning() });
    await Crew.evaluate();
    expect(resume(2).error).toContain('it has no ticket and its pull requests are all merged or closed');
  });

  test('the refusal raises the proposal to the user, and leaves the deciding to them', async () => {
    setup({ tabs: morning() });
    await Crew.evaluate();
    resume(2);

    const p = Crew.proposalForTopic('tp1');
    expect(p.raised).toMatchObject({ sessions: ['ENG-12 Address form'] });
    // Its card (the session's, its pilot's, the board's) says it.
    expect(suggestionHtml(p)).toContain('An agent tried to resume ENG-12 Address form at');
    // Each session tried is named, once.
    resume(4);
    resume(2);
    expect(Crew.proposalForTopic('tp1').raised.sessions).toEqual(['ENG-12 Address form', 'Copy review']);
    const toast = Toast.showToast.mock.calls[0][0];
    expect(toast).toMatchObject({ type: 'warning', title: 'ENG-12 Address form is finished: nothing was sent to it', action: 'Show' });
    expect(toast.message).toBe('An agent tried to resume it. Ground crew proposes closing the finished sessions of Checkout redesign: confirm it on its proposal.');
    toast.onAction();
    expect(TerminalManager.revealTab).toHaveBeenCalledWith(2);

    // Nothing closed, nothing counted, the crew not switched to AUTO: the user decides.
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
    expect(api.autopilot.crewHandled).not.toHaveBeenCalled();
    expect(api.autopilot.crewRecord).toHaveBeenCalledTimes(1); // the proposal itself
    expect(api.autopilot.setMode).not.toHaveBeenCalled();

    // A pass that finds the same state keeps the reminder on the card.
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1').raised).toBeTruthy();
  });

  test('Confirm then closes them as before', async () => {
    setup({ tabs: morning() });
    await Crew.evaluate();
    resume(2);
    await Crew.confirm(Crew.proposalForTopic('tp1').requestId);
    expect(TerminalManager.closeTerminal.mock.calls.map(([id]) => id)).toEqual([2, 4]);
  });
});

describe('what the user kept open is theirs', () => {
  test('a session unticked on the proposal takes messages again', async () => {
    setup({ tabs: morning() });
    await Crew.evaluate();
    Crew.toggleSession(Crew.proposalForTopic('tp1').requestId, 2);
    expect(resume(2)).toMatchObject({ ok: true });
    expect(resume(4)).toMatchObject({ ok: false, refused: 'finished' });
  });

  test('a dismissed proposal refuses nothing', async () => {
    setup({ tabs: morning() });
    await Crew.evaluate();
    Crew.dismiss(Crew.proposalForTopic('tp1').requestId);
    await Crew.evaluate();
    expect(resume(2)).toMatchObject({ ok: true });
  });
});

describe('only what the crew found finished', () => {
  test('no Ground crew on the project: nothing says the session will close, so nothing is refused', async () => {
    setup({ tabs: morning() });
    const { store } = autopilotState.get();
    store.defaults.agents.find((a) => a.id === 'ground-crew').enabled = false;
    await Crew.evaluate();
    expect(resume(2)).toMatchObject({ ok: true });
  });

  test("a pilot proposed for closing still gets its sessions' messages", async () => {
    // Alone in its topic, its tickets done: its closing is proposed, never forced.
    links.s1 = ['ENG-12'];
    setup({ tabs: [tab(1, { topicRole: 'pilot', name: 'Checkout plan' })], active: 9 });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1').plan.pilot).toBe(true);
    expect(Crew.finishedSession(1)).toBeNull();
    expect(resume(1)).toMatchObject({ ok: true });
  });

  test('an unknown tab is left to sendToTab, which says so', () => {
    setup({ tabs: morning() });
    TerminalManager.sendToTab.mockReturnValueOnce({ ok: false, error: 'Tab not found: tab-9' });
    expect(resume(9)).toEqual({ ok: false, error: 'Tab not found: tab-9' });
  });
});
