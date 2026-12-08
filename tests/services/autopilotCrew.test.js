/**
 * The Ground crew (services/AutopilotCrew.js): a topic whose pull requests
 * are all merged is landed, on Confirm in ASK or alone in AUTO. The tabs, the
 * autopilot state and the move board's model are real; the bridge, the
 * board's pull request cache, TerminalManager and the toast are faked.
 */

jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({ closeTopic: jest.fn(() => 2), revealTab: jest.fn(), confirmCloseTopic: jest.fn() }));
jest.mock('../../src/renderer/ui/components/Toast', () => ({ showToast: jest.fn() }));
const overviews = {};
jest.mock('../../src/renderer/ui/components/MoveBoard', () => ({
  overviewOf: (td) => (td?.claudeSessionId ? overviews[td.claudeSessionId] || null : null),
  refreshOverviews: jest.fn().mockResolvedValue(0),
}));

const A = require('../../src/shared/autopilot');
const Crew = require('../../src/renderer/services/AutopilotCrew');
const { autopilotState } = require('../../src/renderer/state/autopilot.state');
const { terminalsState } = require('../../src/renderer/state/terminals.state');
const TerminalManager = require('../../src/renderer/ui/components/TerminalManager');
const Toast = require('../../src/renderer/ui/components/Toast');
const Board = require('../../src/renderer/ui/components/MoveBoard');

const topic = { id: 'tp1', name: 'Checkout redesign', color: 'blue' };
const project = { id: 'p1', name: 'acme-web', path: '/code/acme' };
const clean = { staged: 0, unstaged: 0, untracked: 0, conflicts: 0 };
const merged = (n) => ({ pullRequest: { url: `https://github.com/o/r/pull/${n}`, number: n, repo: 'o/r', state: 'merged' } });
const ws = (dir, n, extra = {}) => ({ dir, isRoot: false, branch: `feat/${n}`, dirty: clean, ahead: 0, pr: merged(n), ...extra });

let api, calls;

function tab(id, extra = {}) {
  return [id, { project, mode: 'chat', status: 'ready', name: `Tab ${id}`, claudeSessionId: `s${id}`, topic, ...extra }];
}

function setup({ mode = 'ask', enabled = true, tabs = [tab(1), tab(2)], log = [] } = {}) {
  const store = A.emptyStore();
  const crew = store.defaults.agents.find((a) => a.id === 'ground-crew');
  crew.enabled = enabled;
  crew.mode = mode;
  store.log = log;
  autopilotState.set({ store, proposals: {}, handled: {} });
  terminalsState.set({ terminals: new Map(tabs), activeTerminal: null });
  return store;
}

beforeEach(() => {
  jest.clearAllMocks();
  Crew._reset();
  calls = [];
  for (const k of Object.keys(overviews)) delete overviews[k];
  overviews.s1 = { isRepo: true, mode: 'session', workspaces: [ws('/code/acme/.wt/form', 41)], createdPrs: [] };
  overviews.s2 = { isRepo: true, mode: 'session', workspaces: [], createdPrs: [merged(42)] };
  api = {
    autopilot: { crewRecord: jest.fn(), crewHandled: jest.fn() },
    issueLinks: { get: jest.fn(async (key) => ({ ok: true, links: key === 's1' ? [{ ref: 'linear:ACME-12', connectionId: 'c1', status: 'linked' }, { ref: 'linear:ACME-9', connectionId: 'c1', status: 'dismissed' }] : [] })) },
    issueTrackers: {
      getIssue: jest.fn(async (_c, key) => ({ ok: true, issue: { key, state: { id: 'st-prog', category: 'started' } } })),
      metadata: jest.fn(async () => ({ ok: true, metadata: { states: [{ id: 'st-todo', category: 'todo', position: 0 }, { id: 'st-done', category: 'done', position: 0 }, { id: 'st-prog', category: 'started', position: 0 }] } })),
      updateIssue: jest.fn(async (_c, key) => { calls.push(`ticket ${key}`); return { ok: true }; }),
    },
    git: { worktreeRemove: jest.fn(async ({ worktreePath }) => { calls.push(`remove ${worktreePath}`); return { success: true }; }) },
  };
  window.electron_api = api;
  TerminalManager.closeTopic.mockImplementation(() => { calls.push('close'); return 2; });
});

describe('proposing a landing', () => {
  test('a topic all merged and at rest: one proposal for the topic, counted once', async () => {
    setup();
    await Crew.evaluate();
    await Crew.evaluate();
    const p = Crew.proposalForTopic('tp1');
    expect(p).toMatchObject({ kind: 'landed', agentId: 'ground-crew', status: 'ready', projectId: 'p1' });
    expect(p.proposal).toEqual({ decision: 'land', topic: 'Checkout redesign', topicId: 'tp1', sessions: 2, worktrees: 1, kept: 0, tickets: ['ACME-12'] });
    expect(api.autopilot.crewRecord).toHaveBeenCalledTimes(1);
    expect(api.autopilot.crewRecord).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'ground-crew', outcome: 'proposed', key: p.requestId });
  });

  test('nothing while a session works or waits, while a pull request is open, or with the crew off', async () => {
    setup({ tabs: [tab(1), tab(2, { status: 'working' })] });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();

    setup({ tabs: [tab(1), tab(2, { pendingPermission: { tool: 'ExitPlanMode', requestId: 'r', since: 1 } })] });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();

    setup({ enabled: false });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();

    setup();
    overviews.s2 = { ...overviews.s2, createdPrs: [{ pullRequest: { ...merged(42).pullRequest, state: 'open' } }] };
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();
  });

  test('a proposal goes when its topic gets busy again', async () => {
    setup();
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).not.toBeNull();
    terminalsState.set({ terminals: new Map([tab(1, { status: 'working' }), tab(2)]) });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();
  });

  test('worktrees kept: changes or commits not pushed, or a tab outside the topic in it; a ticket already done is left', async () => {
    overviews.s1.workspaces = [
      ws('/code/acme/.wt/form', 41),
      ws('/code/acme/.wt/dirty', 43, { dirty: { ...clean, unstaged: 2 } }),
      ws('/code/acme/.wt/ahead', 44, { ahead: 1 }),
      ws('/code/acme/.wt/shared', 45),
      ws('/code/acme/.wt/open', 46, { pr: { pullRequest: { ...merged(46).pullRequest, state: 'open' } } }),
    ];
    api.issueTrackers.getIssue.mockResolvedValue({ ok: true, issue: { key: 'ACME-12', state: { category: 'done' } } });
    const store = setup({ tabs: [tab(1), tab(2), [9, { project, mode: 'chat', status: 'ready', cwd: '/code/acme/.wt/shared/src' }]] });
    const terminals = terminalsState.get().terminals;
    const card = require('../../src/renderer/services/dashboard/moves').buildCards(terminals, Board.overviewOf).find((c) => c.topic);
    expect(store).toBeTruthy();
    const plan = await Crew.landingPlan(card, terminals, Board.overviewOf);
    expect(plan.worktrees).toEqual([{ dir: '/code/acme/.wt/form', branch: 'feat/41', projectPath: '/code/acme' }]);
    expect(plan.kept).toEqual([
      { dir: '/code/acme/.wt/dirty', reason: 'changes' },
      { dir: '/code/acme/.wt/ahead', reason: 'changes' },
      { dir: '/code/acme/.wt/shared', reason: 'inUse' },
    ]);
    expect(plan.tickets).toEqual([]);
  });
});

describe('landing', () => {
  test('Confirm: tickets to Done, then the topic closed, then its worktrees removed, never forced', async () => {
    setup();
    await Crew.evaluate();
    const { requestId } = Crew.proposalForTopic('tp1');
    expect(await Crew.confirm(requestId)).toBe(true);
    expect(calls).toEqual(['ticket ACME-12', 'close', 'remove /code/acme/.wt/form']);
    expect(api.issueTrackers.updateIssue).toHaveBeenCalledWith('c1', 'ACME-12', { stateId: 'st-done' });
    expect(api.git.worktreeRemove).toHaveBeenCalledWith({ projectPath: '/code/acme', worktreePath: '/code/acme/.wt/form', force: false });
    expect(TerminalManager.closeTopic).toHaveBeenCalledWith('tp1');
    expect(api.autopilot.crewRecord).toHaveBeenLastCalledWith({ projectId: 'p1', agentId: 'ground-crew', outcome: 'unchanged', key: requestId });
    expect(Crew.proposalForTopic('tp1')).toBeNull();
    expect(Toast.showToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'success', title: 'Ground crew landed Checkout redesign' }));
  });

  test('what git refuses is kept and said', async () => {
    setup();
    api.git.worktreeRemove.mockResolvedValue({ success: false, error: 'contains modified files' });
    await Crew.evaluate();
    await Crew.confirm(Crew.proposalForTopic('tp1').requestId);
    expect(Toast.showToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning', message: expect.stringContaining('Kept: form') }));
  });

  test('Dismiss: nothing touched, and the state is not proposed again', async () => {
    const store = setup();
    await Crew.evaluate();
    const { requestId } = Crew.proposalForTopic('tp1');
    expect(Crew.dismiss(requestId)).toBe(true);
    expect(TerminalManager.closeTopic).not.toHaveBeenCalled();
    expect(api.autopilot.crewRecord).toHaveBeenLastCalledWith({ projectId: 'p1', agentId: 'ground-crew', outcome: 'rejected', key: requestId });
    // Main marks it seen; the next pass reads that.
    autopilotState.set({ store: { ...store, seen: { [requestId]: Date.now() } } });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();
  });

  test('AUTO: lands alone once the topic rests, and logs it', async () => {
    setup({ mode: 'auto' });
    await Crew.evaluate();
    expect(calls).toEqual(['ticket ACME-12', 'close', 'remove /code/acme/.wt/form']);
    expect(api.autopilot.crewHandled).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1', agentId: 'ground-crew', kind: 'landed', proposal: expect.objectContaining({ decision: 'land', worktrees: 1 }) }));
    expect(Crew.proposalForTopic('tp1')).toBeNull();
  });

  test('AUTO past the hourly cap: it waits for the user and says why', async () => {
    const log = Array.from({ length: A.AUTO_CAP_PER_HOUR }, () => ({ at: Date.now(), projectId: 'p2', agentId: 'ground-crew', kind: 'landed', proposal: null }));
    setup({ mode: 'auto', log });
    await Crew.evaluate();
    expect(TerminalManager.closeTopic).not.toHaveBeenCalled();
    expect(Crew.proposalForTopic('tp1').held).toEqual({ reason: 'cap', cap: A.AUTO_CAP_PER_HOUR });
  });

  test('a pass reads only the sessions it watches', async () => {
    setup({ tabs: [tab(1), [5, { project, mode: 'chat', status: 'ready', claudeSessionId: 's5' }]] });
    await Crew.tick();
    const only = Board.refreshOverviews.mock.calls[0][1].only;
    const terminals = terminalsState.get().terminals;
    expect(only(terminals.get(1))).toBe(true);
    expect(only(terminals.get(5))).toBe(false); // in no topic
  });
});

describe('on the board and the suggestion', () => {
  const RealBoard = jest.requireActual('../../src/renderer/ui/components/MoveBoard');
  const Suggestion = require('../../src/renderer/ui/components/chat/autopilotSuggestion');

  test("the all-merged card shows the landing instead of Close; Confirm goes to the crew", async () => {
    setup();
    await Crew.evaluate();
    const cards = require('../../src/renderer/services/dashboard/moves').buildCards(terminalsState.get().terminals, Board.overviewOf);
    document.body.innerHTML = RealBoard.boardHtml(cards);
    const suggestion = document.querySelector('.move-autopilot .autopilot-suggestion');
    expect(suggestion.querySelector('.autopilot-text').firstElementChild.parentElement.textContent.replace(/\s+/g, ' ')).toContain('Ground crew suggests: Land Checkout redesign');
    // The steps in a quiet list across the card: the board's column is narrow.
    expect([...suggestion.querySelectorAll('.autopilot-steps li')].map((li) => li.textContent)).toEqual(['ACME-12 → Done', 'Sessions to close: 2', 'Worktrees to remove: 1']);
    expect(document.querySelector('.move-card-close')).toBeNull();

    Suggestion.handleSuggestionClick({ target: document.querySelector('.autopilot-confirm'), stopPropagation() {} });
    await new Promise((r) => require('timers').setImmediate(r));
    expect(TerminalManager.closeTopic).toHaveBeenCalledWith('tp1');
    expect(Toast.showToast).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'Teach a rule' }));
  });

  test('no proposal: the plain Close stays', () => {
    setup({ enabled: false });
    const cards = require('../../src/renderer/services/dashboard/moves').buildCards(terminalsState.get().terminals, Board.overviewOf);
    document.body.innerHTML = RealBoard.boardHtml(cards);
    expect(document.querySelector('.move-card-close')).not.toBeNull();
  });
});

describe('an unread result', () => {
  const RealBoard = jest.requireActual('../../src/renderer/ui/components/MoveBoard');

  test('AUTO does not close a session over a result not read yet: it proposes, and the card shows it in "your move"', async () => {
    setup({ mode: 'auto', tabs: [tab(1, { unseenResultAt: Date.now() }), tab(2)] });
    await Crew.evaluate();
    expect(TerminalManager.closeTopic).not.toHaveBeenCalled();
    expect(Crew.proposalForTopic('tp1').held).toEqual({ reason: 'unread', count: 1 });
    const cards = require('../../src/renderer/services/dashboard/moves').buildCards(terminalsState.get().terminals, Board.overviewOf);
    expect(cards[0].column).toBe('you');
    document.body.innerHTML = RealBoard.boardHtml(cards);
    expect(document.querySelector('.move-col[data-column="you"] .move-autopilot').textContent).toContain('Waits for you: a result is still unread');

    // Read: it lands.
    terminalsState.set({ terminals: new Map([tab(1), tab(2)]) });
    await Crew.evaluate();
    expect(TerminalManager.closeTopic).toHaveBeenCalledWith('tp1');
  });
});
