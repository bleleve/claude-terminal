/**
 * The Ground crew (services/AutopilotCrew.js), session by session: a session
 * of a topic whose work is over (its tickets all done, or with no ticket its
 * pull requests landed) is closed and its worktree cleaned (processes,
 * Compose stacks, the worktree, its merged branch); never the topic's pilot,
 * whose closing is only ever proposed once it is alone and its work is over.
 * A ticket moves only on Confirm of a session that reported its work done
 * over it. The tabs, the autopilot state and the move
 * board's model are real; the bridge, the board's pull request cache,
 * TerminalManager and the toast are faked.
 */

jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({ closeTerminal: jest.fn(), closeTopic: jest.fn(), revealTab: jest.fn(), confirmCloseTopic: jest.fn(), sendToTab: jest.fn(() => ({ ok: true })) }));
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
const pr = (n, state = 'merged') => ({ pullRequest: { url: `https://github.com/o/r/pull/${n}`, number: n, repo: 'o/r', state, title: `Change ${n}` } });
const ws = (dir, n, extra = {}) => ({ dir, isRoot: false, branch: `feat/${n}`, dirty: clean, ahead: 0, pr: pr(n), ...extra });
const session = (workspaces = [], createdPrs = []) => ({ isRepo: true, mode: 'session', workspaces, createdPrs });

let api;
let calls;
let ticketStates;
let links;

function tab(id, extra = {}) {
  return [id, { project, mode: 'chat', status: 'ready', name: `Tab ${id}`, claudeSessionId: `s${id}`, topic, ...extra }];
}

function setup({ mode = 'ask', tabs, active = null, log = [] } = {}) {
  const store = A.emptyStore();
  const crew = store.defaults.agents.find((a) => a.id === 'ground-crew');
  crew.enabled = true;
  crew.mode = mode;
  store.log = log;
  autopilotState.set({ store, proposals: {}, handled: {} });
  terminalsState.set({ terminals: new Map(tabs), activeTerminal: active });
  return store;
}

/** The pilot (1), a finished session in a worktree (2), one still on its pull request (3). */
const standard = () => [tab(1, { topicRole: 'pilot', name: 'Checkout plan' }), tab(2, { name: 'ENG-12 Address form' }), tab(3, { name: 'ENG-13 Coupon field' })];

beforeEach(() => {
  jest.clearAllMocks();
  Crew._reset();
  Crew._setCloseSettle(0);
  calls = [];
  for (const k of Object.keys(overviews)) delete overviews[k];
  overviews.s1 = session();
  overviews.s2 = session([ws('/code/acme-eng-12', 41)]);
  overviews.s3 = session([ws('/code/acme-eng-13', 42, { pr: pr(42, 'open') })]);
  // ENG-12 (session 2) is done; ENG-13 (session 3) and ENG-1 are still under way.
  ticketStates = { 'ENG-12': 'done', 'ENG-13': 'started', 'ENG-1': 'started' };
  links = { s1: ['ENG-12', 'ENG-13'], s2: ['ENG-12'], s3: ['ENG-13'] };
  api = {
    autopilot: { crewRecord: jest.fn(), crewHandled: jest.fn() },
    issueLinks: { get: jest.fn(async (key) => ({ ok: true, links: (links[key] || []).map((k) => ({ ref: `linear:${k}`, connectionId: 'c1', status: 'linked' })) })) },
    issueTrackers: {
      getIssue: jest.fn(async (_c, key) => ({ ok: true, issue: { key, state: { id: `st-${ticketStates[key]}`, category: ticketStates[key] } } })),
      metadata: jest.fn(async () => ({ ok: true, metadata: { states: [{ id: 'st-started', category: 'started', position: 0 }, { id: 'st-done', category: 'done', position: 0 }] } })),
      updateIssue: jest.fn(async (_c, key) => { calls.push(`ticket ${key}`); return { ok: true }; }),
    },
    git: {
      worktreeStopProcesses: jest.fn(async ({ worktreePath }) => { calls.push(`processes ${worktreePath}`); return { success: true, stopped: [{ pid: 9, command: 'vite' }], failed: [] }; }),
      worktreeComposeDown: jest.fn(async ({ worktreePath }) => { calls.push(`compose ${worktreePath}`); return { success: true, projects: ['acme-eng-12'], failed: [] }; }),
      worktreeRemove: jest.fn(async ({ worktreePath }) => { calls.push(`remove ${worktreePath}`); return { success: true }; }),
      deleteBranch: jest.fn(async ({ branch }) => { calls.push(`branch ${branch}`); return { success: true }; }),
    },
  };
  window.electron_api = api;
  TerminalManager.closeTerminal.mockImplementation((id) => { calls.push(`close ${id}`); });
});

describe('finished sessions', () => {
  test('a session whose ticket is done and pull request landed, never the pilot: one proposal naming it, counted once', async () => {
    setup({ tabs: standard() });
    await Crew.evaluate();
    await Crew.evaluate();
    const p = Crew.proposalForTopic('tp1');
    expect(p.proposal).toEqual({ decision: 'finish', topic: 'Checkout redesign', topicId: 'tp1', sessions: ['ENG-12 Address form'], worktrees: 1, kept: 0 });
    expect(api.autopilot.crewRecord).toHaveBeenCalledTimes(1);
  });

  test('not finished: at work, or a pull request still open', async () => {
    setup({ tabs: [tab(1, { topicRole: 'pilot' }), tab(2, { status: 'working' })] });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();

    // Its turn is over but a background task still runs for it (a wait, a
    // watcher): it wakes when that ends, so it is at work too.
    setup({ tabs: [tab(1, { topicRole: 'pilot' }), tab(2, { backgroundTasks: 1 })] });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();

    overviews.s2 = session([ws('/code/acme-eng-12', 41, { pr: pr(41, 'open') })]);
    setup({ tabs: [tab(1, { topicRole: 'pilot' }), tab(2)] });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();
  });

  test('not finished either: put on hold by its pilot, its next step is ahead of it whatever its ticket says', async () => {
    setup({ tabs: [tab(1, { topicRole: 'pilot' }), tab(2, { onHold: { kind: 'hold', reason: 'A review reads its worktree', by: 'tab-1', byName: 'Checkout plan', at: 1 } })] });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();
  });

  test('a merged pull request is not enough while a ticket stays open: nothing closes, no ticket moves', async () => {
    // A ticket held open on purpose (checks due on a date) keeps its session.
    ticketStates['ENG-12'] = 'started';
    setup({ mode: 'auto', tabs: standard(), active: 1 });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
    expect(api.issueTrackers.updateIssue).not.toHaveBeenCalled();

    // A state the tracker would not give is not done either.
    Crew._reset();
    ticketStates['ENG-12'] = undefined;
    setup({ tabs: standard() });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();
  });

  test('without a ticket, its pull requests decide: all done, one merged at least', async () => {
    links.s2 = [];
    overviews.s2 = session([ws('/code/acme-eng-12', 41, { pr: pr(41, 'closed') })]);
    setup({ tabs: standard() });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();

    overviews.s2 = session([ws('/code/acme-eng-12', 41)]);
    setup({ tabs: standard() });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1').proposal.sessions).toEqual(['ENG-12 Address form']);
  });

  test('without a ticket, a session that may open another pull request is only proposed while nothing says when its last one merged', async () => {
    links.s2 = [];
    setup({ mode: 'auto', tabs: standard(), active: 1 });
    await Crew.evaluate();
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
    expect(Crew.proposalForTopic('tp1').held).toEqual({ reason: 'noTicket', count: 1 });
    // With its ticket done, AUTO closes it as before.
    links.s2 = ['ENG-12'];
    Crew._reset();
    setup({ mode: 'auto', tabs: standard(), active: 1 });
    await Crew.evaluate();
    expect(calls).toContain('close 2');
  });

  describe('without a ticket, in AUTO: closed once quiet since its last merge', () => {
    const MIN = 60 * 1000;
    const NOW = Date.UTC(2026, 11, 13, 21, 0);
    const merged = (n, at) => ({ pullRequest: { ...pr(n).pullRequest, mergedAt: new Date(at).toISOString() } });
    const auto = (s2 = {}) => setup({ mode: 'auto', tabs: [tab(1, { topicRole: 'pilot', name: 'Checkout plan' }), tab(2, { name: 'Address form', ...s2 })], active: 1 });

    beforeEach(() => { links.s2 = []; });

    test('ten quiet minutes after its last merge, it closes by itself and says so', async () => {
      overviews.s2 = session([ws('/code/acme-address', 41, { pr: merged(41, NOW - 11 * MIN) })]);
      auto({ restedAt: NOW - 30 * MIN });
      await Crew.evaluate(NOW);
      expect(calls).toContain('close 2');
      expect(calls).toContain('remove /code/acme-address');
      expect(api.autopilot.crewHandled).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'ground-crew', kind: 'landed' }));
      expect(Crew.proposalForTopic('tp1')).toBeNull();
    });

    test('before that, only proposed; the same proposal lands once the time is up', async () => {
      overviews.s2 = session([ws('/code/acme-address', 41, { pr: merged(41, NOW - 4 * MIN) })]);
      auto({ restedAt: NOW - 30 * MIN });
      await Crew.evaluate(NOW);
      expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
      expect(Crew.proposalForTopic('tp1').held).toEqual({ reason: 'noTicket', count: 1 });
      await Crew.evaluate(NOW + 6 * MIN);
      expect(calls).toContain('close 2');
    });

    test('the latest of its merges counts, and a turn it took after it', async () => {
      overviews.s2 = session([
        ws('/code/acme-address', 41, { pr: merged(41, NOW - 60 * MIN) }),
        ws('/code/acme-address-2', 43, { pr: merged(43, NOW - 5 * MIN) }),
      ]);
      auto({ restedAt: NOW - 30 * MIN });
      await Crew.evaluate(NOW);
      expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();

      Crew._reset();
      overviews.s2 = session([ws('/code/acme-address', 41, { pr: merged(41, NOW - 60 * MIN) })]);
      // It answered something a few minutes ago: quiet only since then.
      auto({ restedAt: NOW - 3 * MIN });
      await Crew.evaluate(NOW);
      expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
      expect(Crew.proposalForTopic('tp1').held).toEqual({ reason: 'noTicket', count: 1 });
    });

    test('never by itself with a scheduled job of its own, nor without a merge time', async () => {
      overviews.s2 = session([ws('/code/acme-address', 41, { pr: merged(41, NOW - 120 * MIN) })]);
      auto({ restedAt: NOW - 120 * MIN, crons: [{ id: 'j1' }] });
      await Crew.evaluate(NOW);
      expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
      expect(Crew.proposalForTopic('tp1').held).toEqual({ reason: 'noTicket', count: 1 });

      Crew._reset();
      overviews.s2 = session([ws('/code/acme-address', 41)]);
      auto({ restedAt: NOW - 120 * MIN });
      await Crew.evaluate(NOW);
      expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
    });

    test('a result nobody read still holds it while the Navigator reads it', async () => {
      overviews.s2 = session([ws('/code/acme-address', 41, { pr: merged(41, NOW - 30 * MIN) })]);
      auto({ restedAt: NOW - 30 * MIN, unseenResultAt: NOW - 30 * MIN });
      await Crew.evaluate(NOW);
      expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
      expect(Crew.proposalForTopic('tp1').held).toEqual({ reason: 'unread', count: 1 });
    });
  });

  test('several pull requests: all merged and the ticket still open, it stays', async () => {
    ticketStates['ENG-12'] = 'started';
    overviews.s2 = session([ws('/code/acme-eng-12', 41), ws('/code/acme-eng-12b', 43)]);
    setup({ mode: 'auto', tabs: standard(), active: 1 });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
  });

  test('with its tickets done, it can go without a pull request of its own', async () => {
    overviews.s2 = session();
    setup({ tabs: standard() });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1').proposal.sessions).toEqual(['ENG-12 Address form']);
  });

  test("a ticket's state is read again only after five minutes", async () => {
    setup({ tabs: standard() });
    await Crew.evaluate(1_000_000);
    await Crew.evaluate(1_000_000 + 60_000);
    const reads = (key) => api.issueTrackers.getIssue.mock.calls.filter(([, k]) => k === key).length;
    expect(reads('ENG-12')).toBe(1);
  });

  test('the tab on screen closes last, so the screen never goes to a session about to close', async () => {
    overviews.s4 = session([ws('/code/acme-eng-14', 44)]);
    ticketStates['ENG-14'] = 'done';
    links.s4 = ['ENG-14'];
    setup({ tabs: [...standard(), tab(4, { name: 'ENG-14 Totals' })], active: 2 });
    await Crew.evaluate();
    const { requestId } = Crew.proposalForTopic('tp1');
    expect(await Crew.confirm(requestId)).toBe(true);
    expect(calls.filter((c) => c.startsWith('close '))).toEqual(['close 4', 'close 2']);
  });

  test('Confirm: its tab closed, then its worktree cleaned in order, its ticket left alone', async () => {
    setup({ tabs: standard() });
    await Crew.evaluate();
    const { requestId } = Crew.proposalForTopic('tp1');
    expect(await Crew.confirm(requestId)).toBe(true);
    expect(calls).toEqual(['close 2', 'processes /code/acme-eng-12', 'compose /code/acme-eng-12', 'remove /code/acme-eng-12', 'branch feat/41']);
    expect(api.issueTrackers.updateIssue).not.toHaveBeenCalled();
    // Said as the Ground crew's in the tab's trace, never as the user's.
    expect(TerminalManager.closeTerminal).toHaveBeenCalledWith(2, { background: true, closedBy: 'ground-crew' });
    expect(api.git.worktreeRemove).toHaveBeenCalledWith({ projectPath: '/code/acme', worktreePath: '/code/acme-eng-12', force: false });
    expect(api.git.deleteBranch).toHaveBeenCalledWith({ projectPath: '/code/acme', branch: 'feat/41', force: false });
    expect(api.autopilot.crewRecord).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 'p1', agentId: 'ground-crew', outcome: 'unchanged', key: requestId }));
    const toast = Toast.showToast.mock.calls[0][0];
    expect(toast).toMatchObject({ type: 'success', title: 'Ground crew closed the finished sessions of Checkout redesign' });
    expect(toast.message).toContain('Processes stopped: 1');
    expect(toast.message).toContain('Docker stacks down: acme-eng-12');
    expect(toast.message).toContain('Branches deleted: 1');
  });

  test('a session whose tab refuses to close keeps its worktree, and is said to be left open', async () => {
    setup({ tabs: standard() });
    TerminalManager.closeTerminal.mockImplementation((id) => { calls.push(`close ${id}`); return false; });
    await Crew.evaluate();
    expect(await Crew.confirm(Crew.proposalForTopic('tp1').requestId)).toBe(true);
    // Nothing of its worktree stopped or removed under the open tab.
    expect(calls).toEqual(['close 2']);
    expect(api.git.worktreeRemove).not.toHaveBeenCalled();
    const toast = Toast.showToast.mock.calls[0][0];
    expect(toast.message).not.toContain('Sessions closed');
    expect(toast.message).toContain('Left open: ENG-12 Address form');
    expect(toast.message).toContain('Kept: acme-eng-12');
    // The journal keeps it as not closed: nothing to reopen, no worktree removed.
    const { entry } = api.autopilot.crewRecord.mock.calls.at(-1)[0];
    expect(entry.effects.tabs).toEqual([expect.objectContaining({ closed: false })]);
    expect(entry.effects.worktrees).toEqual([]);
  });

  test('a branch git will not delete is kept and said; a worktree with changes or in use is left alone', async () => {
    overviews.s2 = session([ws('/code/acme-eng-12', 41), ws('/code/acme-eng-12b', 43, { dirty: { ...clean, unstaged: 1 } }), ws('/code/acme-shared', 44)]);
    api.git.deleteBranch.mockResolvedValue({ success: false, error: "error: the branch 'feat/41' is not fully merged" });
    setup({ tabs: [...standard(), [9, { project, mode: 'terminal', status: 'ready', cwd: '/code/acme-shared/src' }]] });
    await Crew.evaluate();
    await Crew.confirm(Crew.proposalForTopic('tp1').requestId);
    expect(api.git.worktreeStopProcesses.mock.calls.map(([a]) => a.worktreePath)).toEqual(['/code/acme-eng-12']);
    const toast = Toast.showToast.mock.calls[0][0];
    expect(toast.type).toBe('warning');
    expect(toast.message).toContain('Branches kept (not merged here): feat/41');
    expect(toast.message).toContain('Kept: acme-eng-12b, acme-shared');
  });

  test('a worktree on a remote host: removed, without process or Docker cleanup', async () => {
    overviews.s2 = session([ws('ssh-remote://box/home/me/acme-eng-12', 41)]);
    setup({ tabs: standard() });
    await Crew.evaluate();
    await Crew.confirm(Crew.proposalForTopic('tp1').requestId);
    expect(api.git.worktreeStopProcesses).not.toHaveBeenCalled();
    expect(api.git.worktreeComposeDown).not.toHaveBeenCalled();
    expect(api.git.worktreeRemove).toHaveBeenCalled();
  });

  test('AUTO closes them alone, but not over a result unread, nor the tab on screen', async () => {
    setup({ mode: 'auto', tabs: [tab(1, { topicRole: 'pilot' }), tab(2, { unseenResultAt: Date.now() })] });
    await Crew.evaluate();
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
    expect(Crew.proposalForTopic('tp1').held).toEqual({ reason: 'unread', count: 1 });

    setup({ mode: 'auto', tabs: [tab(1, { topicRole: 'pilot' }), tab(2)], active: 2 });
    await Crew.evaluate();
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
    expect(Crew.proposalForTopic('tp1').held).toEqual({ reason: 'active' });

    setup({ mode: 'auto', tabs: [tab(1, { topicRole: 'pilot' }), tab(2)], active: 1 });
    await Crew.evaluate();
    expect(calls).toContain('close 2');
    expect(calls).not.toContain('close 1');
    expect(api.autopilot.crewHandled).toHaveBeenCalledWith(expect.objectContaining({ kind: 'landed', proposal: expect.objectContaining({ decision: 'finish' }) }));
  });

  test('a topic without a pilot, all finished at once: one proposal closes them all', async () => {
    overviews.s3 = session([ws('/code/acme-eng-13', 42)]);
    ticketStates['ENG-13'] = 'done';
    setup({ tabs: [tab(2), tab(3)] });
    await Crew.evaluate();
    const p = Crew.proposalForTopic('tp1');
    expect(p.proposal.sessions).toEqual(['Tab 2', 'Tab 3']);
    await Crew.confirm(p.requestId);
    expect(calls.filter((c) => c.startsWith('close'))).toEqual(['close 2', 'close 3']);
  });

  describe('ticking the sessions to close', () => {
    // Sessions 2 and 3 both finished, the pilot (1) still at the helm.
    const both = () => {
      overviews.s3 = session([ws('/code/acme-eng-13', 42)]);
      ticketStates['ENG-13'] = 'done';
      return [tab(1, { topicRole: 'pilot' }), tab(2), tab(3)];
    };

    test('an unticked session stays open on Confirm, and is not proposed again in that state', async () => {
      setup({ tabs: both() });
      await Crew.evaluate();
      const { requestId } = Crew.proposalForTopic('tp1');
      expect(Crew.toggleSession(requestId, 3)).toBe(true);
      // The words follow what is ticked.
      expect(Crew.proposalForTopic('tp1').proposal).toMatchObject({ sessions: ['Tab 2'], worktrees: 1 });
      expect(await Crew.confirm(requestId)).toBe(true);
      expect(calls.filter((c) => c.startsWith('close') || c.startsWith('remove'))).toEqual(['close 2', 'remove /code/acme-eng-12']);
      const answer = api.autopilot.crewRecord.mock.calls.at(-1)[0];
      expect(answer).toMatchObject({ outcome: 'changed', key: requestId, entry: expect.objectContaining({ proposal: expect.objectContaining({ sessions: ['Tab 2'] }) }) });
      expect(answer.seenKeys).toHaveLength(1);
      expect(Toast.showToast.mock.calls[0][0].message).toContain('Left open: Tab 3');

      // Session 2 gone, 3 kept: nothing to propose.
      terminalsState.set({ terminals: new Map([tab(1, { topicRole: 'pilot' }), tab(3)]) });
      await Crew.evaluate();
      expect(Crew.proposalForTopic('tp1')).toBeNull();

      // Its state moved on (another pull request landed): proposed again.
      overviews.s3 = session([ws('/code/acme-eng-13', 42), ws('/code/acme-eng-13b', 43)]);
      await Crew.evaluate();
      expect(Crew.proposalForTopic('tp1').proposal.sessions).toEqual(['Tab 3']);
    });

    test('ticked again, it closes with the rest; everything unticked, Confirm does nothing', async () => {
      setup({ tabs: both() });
      await Crew.evaluate();
      const { requestId } = Crew.proposalForTopic('tp1');
      Crew.toggleSession(requestId, 2);
      Crew.toggleSession(requestId, 3);
      expect(Crew.proposalForTopic('tp1').proposal.sessions).toEqual([]);
      expect(await Crew.confirm(requestId)).toBe(false);
      expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
      Crew.toggleSession(requestId, 2);
      Crew.toggleSession(requestId, 3);
      await Crew.confirm(requestId);
      expect(calls.filter((c) => c.startsWith('close'))).toEqual(['close 2', 'close 3']);
      expect(api.autopilot.crewRecord).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'unchanged', seenKeys: [] }));
    });

    test('not on the pilot, nor a session outside the proposal', async () => {
      setup({ tabs: both() });
      await Crew.evaluate();
      const { requestId } = Crew.proposalForTopic('tp1');
      expect(Crew.toggleSession(requestId, 1)).toBe(false);
      expect(Crew.toggleSession('nope', 2)).toBe(false);
    });

    test('AUTO: what the user unticked while it was held stays open when it goes', async () => {
      setup({ mode: 'auto', tabs: [tab(1, { topicRole: 'pilot' }), tab(2, { unseenResultAt: Date.now() }), tab(3)], active: 1 });
      overviews.s3 = session([ws('/code/acme-eng-13', 42)]);
      ticketStates['ENG-13'] = 'done';
      await Crew.evaluate();
      const { requestId } = Crew.proposalForTopic('tp1');
      Crew.toggleSession(requestId, 3);
      // Held again for another reason: the untick holds.
      terminalsState.set({ terminals: new Map([tab(1, { topicRole: 'pilot' }), tab(2), tab(3)]), activeTerminal: 2 });
      await Crew.evaluate();
      expect(Crew.proposalForTopic('tp1')).toMatchObject({ held: { reason: 'active' }, excluded: ['3'] });
      // The hold clears: only the ticked one goes.
      terminalsState.set({ activeTerminal: 1 });
      await Crew.evaluate();
      expect(calls.filter((c) => c.startsWith('close'))).toEqual(['close 2']);
      expect(api.autopilot.crewHandled).toHaveBeenCalledWith(expect.objectContaining({ kind: 'landed', proposal: expect.objectContaining({ sessions: ['Tab 2'] }), seenKeys: [expect.any(String)] }));
    });
  });

  describe('on its own report of work done', () => {
    const { heldText } = require('../../src/renderer/ui/components/chat/autopilotSuggestion');
    const { updateTerminal } = require('../../src/renderer/state/terminals.state');
    const reported = () => [tab(1, { topicRole: 'pilot', name: 'Checkout plan' }), tab(2, { name: 'ENG-12 Address form', doneReportAt: 1000 }), tab(3, { name: 'ENG-13 Coupon field' })];

    test('its ticket still open: the user settles it, in AUTO too; Confirm moves the ticket to Done, then closes', async () => {
      ticketStates['ENG-12'] = 'started';
      setup({ mode: 'auto', tabs: reported(), active: 1 });
      await Crew.evaluate();
      expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
      expect(api.issueTrackers.updateIssue).not.toHaveBeenCalled();
      const p = Crew.proposalForTopic('tp1');
      expect(p.held).toEqual({ reason: 'ticketOpen', count: 1 });
      expect(heldText(p)).toBe('Waits for you: the session reported its work done, but its ticket is still open');
      expect(p.proposal).toEqual({ decision: 'finish', topic: 'Checkout redesign', topicId: 'tp1', sessions: ['ENG-12 Address form'], worktrees: 1, kept: 0, ticketsOpen: ['ENG-12'] });
      await Crew.confirm(p.requestId);
      expect(calls).toEqual(['ticket ENG-12', 'close 2', 'processes /code/acme-eng-12', 'compose /code/acme-eng-12', 'remove /code/acme-eng-12', 'branch feat/41']);
      expect(api.issueTrackers.updateIssue).toHaveBeenCalledWith('c1', 'ENG-12', { stateId: 'st-done' });
      expect(Toast.showToast.mock.calls[0][0].message).toContain('ENG-12 moved to Done');
    });

    test('the tracker refuses the move: the session stays open, its worktree too, and the result says so', async () => {
      ticketStates['ENG-12'] = 'started';
      api.issueTrackers.updateIssue.mockResolvedValue({ ok: false, error: 'Forbidden' });
      setup({ tabs: reported() });
      await Crew.evaluate();
      await Crew.confirm(Crew.proposalForTopic('tp1').requestId);
      expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
      expect(api.git.worktreeRemove).not.toHaveBeenCalled();
      const toast = Toast.showToast.mock.calls[0][0];
      expect(toast.type).toBe('warning');
      expect(toast.message).toContain('Could not move ENG-12 to Done: its session stays open');
    });

    test('Keep the session open: nothing moved, nothing closed', async () => {
      ticketStates['ENG-12'] = 'started';
      setup({ tabs: reported() });
      await Crew.evaluate();
      Crew.dismiss(Crew.proposalForTopic('tp1').requestId);
      expect(api.issueTrackers.updateIssue).not.toHaveBeenCalled();
      expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
    });

    test('its ticket done as well: AUTO closes it alone, as before', async () => {
      setup({ mode: 'auto', tabs: reported(), active: 1 });
      await Crew.evaluate();
      expect(calls).toContain('close 2');
      expect(api.autopilot.crewHandled).toHaveBeenCalledWith(expect.objectContaining({ proposal: expect.not.objectContaining({ ticketsOpen: expect.anything() }) }));
    });

    test('without a ticket: its word that nothing else is coming, so AUTO closes it, even with no pull request of its own', async () => {
      links.s2 = [];
      overviews.s2 = session();
      setup({ mode: 'auto', tabs: reported(), active: 1 });
      await Crew.evaluate();
      expect(calls).toContain('close 2');

      // Without the report, nothing said its work was over.
      Crew._reset();
      calls.length = 0;
      setup({ mode: 'auto', tabs: [tab(1, { topicRole: 'pilot' }), tab(2)], active: 1 });
      await Crew.evaluate();
      expect(Crew.proposalForTopic('tp1')).toBeNull();
      expect(calls).toEqual([]);
    });

    test('a pull request still open keeps it, whatever it reported', async () => {
      overviews.s2 = session([ws('/code/acme-eng-12', 41, { pr: pr(41, 'open') })]);
      setup({ mode: 'auto', tabs: reported(), active: 1 });
      await Crew.evaluate();
      expect(Crew.proposalForTopic('tp1')).toBeNull();
      expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
    });

    test('dismissed, it is not proposed again until the session reports done once more', async () => {
      ticketStates['ENG-12'] = 'started';
      setup({ tabs: reported() });
      await Crew.evaluate();
      Crew.dismiss(Crew.proposalForTopic('tp1').requestId);
      await Crew.evaluate();
      expect(Crew.proposalForTopic('tp1')).toBeNull();
      updateTerminal(2, { doneReportAt: 2000 });
      await Crew.evaluate();
      expect(Crew.proposalForTopic('tp1').proposal.ticketsOpen).toEqual(['ENG-12']);
    });
  });

  // A review reports the pull request it read as ready and its pilot merges
  // it: nobody tells the review, which waited for good (2026-12-18).
  describe('on a report of pull requests ready that it waits on', () => {
    const MIN = 60 * 1000;
    const NOW = Date.UTC(2026, 11, 18, 10, 0);
    const URL = 'https://github.com/o/r/pull/50';
    let prs;
    const review = (extra = {}) => [tab(1, { topicRole: 'pilot', name: 'Design plan' }), tab(2, { name: 'Review #50', reportedAt: NOW - 60 * MIN, restedAt: NOW - 60 * MIN, readyPrs: [URL], ...extra })];

    beforeEach(() => {
      links.s2 = [];
      // A review never left the project folder: no pull request of its own.
      overviews.s2 = { isRepo: true, mode: 'project' };
      prs = { 50: { number: 50, url: URL, state: 'merged', mergedAt: new Date(NOW - 30 * MIN).toISOString() } };
      api.github = { pullRequest: jest.fn(async ({ number }) => ({ authenticated: true, pullRequest: prs[number] || null })) };
    });

    test('merged since: finished, proposed in ASK, and an agent waking it is told why', async () => {
      setup({ tabs: review() });
      await Crew.evaluate(NOW);
      expect(Crew.proposalForTopic('tp1').proposal.sessions).toEqual(['Review #50']);
      expect(api.github.pullRequest).toHaveBeenCalledWith({ owner: 'o', repo: 'r', number: 50 });
      expect(Crew.refuseSend(2)).toMatch(/reported ready to its pilot have all landed/);
    });

    test('in AUTO it closes by itself once quiet ten minutes after the merge, as a session whose own pull requests landed', async () => {
      setup({ mode: 'auto', tabs: review(), active: 1 });
      await Crew.evaluate(NOW);
      expect(calls).toContain('close 2');

      Crew._reset();
      calls.length = 0;
      prs[50].mergedAt = new Date(NOW - 4 * MIN).toISOString();
      setup({ mode: 'auto', tabs: review(), active: 1 });
      await Crew.evaluate(NOW);
      expect(calls).toEqual([]);
      expect(Crew.proposalForTopic('tp1').held).toEqual({ reason: 'noTicket', count: 1 });
    });

    test('still open, closed unmerged, or unreadable: it waits; an unreadable one is asked again on the next pass', async () => {
      prs[50] = { number: 50, url: URL, state: 'open' };
      setup({ tabs: review() });
      await Crew.evaluate(NOW);
      expect(Crew.proposalForTopic('tp1')).toBeNull();

      Crew._reset();
      prs[50] = { number: 50, url: URL, state: 'closed' };
      setup({ tabs: review() });
      await Crew.evaluate(NOW);
      expect(Crew.proposalForTopic('tp1')).toBeNull();

      Crew._reset();
      delete prs[50];
      setup({ tabs: review() });
      await Crew.evaluate(NOW);
      expect(Crew.proposalForTopic('tp1')).toBeNull();
      api.github.pullRequest.mockClear();
      await Crew.evaluate(NOW + MIN);
      expect(api.github.pullRequest).toHaveBeenCalledTimes(1);
    });

    test('one of two still open keeps it; a state read is trusted five minutes', async () => {
      const URL2 = 'https://github.com/o/r/pull/51';
      prs[51] = { number: 51, url: URL2, state: 'open' };
      setup({ tabs: review({ readyPrs: [URL, URL2] }) });
      await Crew.evaluate(NOW);
      expect(Crew.proposalForTopic('tp1')).toBeNull();
      expect(api.github.pullRequest).toHaveBeenCalledTimes(2);

      prs[51] = { ...prs[51], state: 'merged', mergedAt: new Date(NOW).toISOString() };
      await Crew.evaluate(NOW + 2 * MIN);
      expect(api.github.pullRequest).toHaveBeenCalledTimes(2);
      expect(Crew.proposalForTopic('tp1')).toBeNull();
      await Crew.evaluate(NOW + 6 * MIN);
      expect(Crew.proposalForTopic('tp1').proposal.sessions).toEqual(['Review #50']);
    });

    test('nothing reported ready, a ticket still open, or a pull request of its own still open: not finished', async () => {
      setup({ tabs: review({ readyPrs: undefined }) });
      await Crew.evaluate(NOW);
      expect(Crew.proposalForTopic('tp1')).toBeNull();
      expect(api.github.pullRequest).not.toHaveBeenCalled();

      links.s2 = ['ENG-13'];
      setup({ tabs: review() });
      await Crew.evaluate(NOW);
      expect(Crew.proposalForTopic('tp1')).toBeNull();

      links.s2 = [];
      overviews.s2 = session([ws('/code/acme-fix', 42, { pr: pr(42, 'open') })]);
      setup({ tabs: review() });
      await Crew.evaluate(NOW);
      expect(Crew.proposalForTopic('tp1')).toBeNull();
    });

    test('dismissed, it is not proposed again until it reports ready once more', async () => {
      const { updateTerminal } = require('../../src/renderer/state/terminals.state');
      setup({ tabs: review() });
      await Crew.evaluate(NOW);
      const p = Crew.proposalForTopic('tp1');
      Crew.dismiss(p.requestId);
      await Crew.evaluate(NOW + MIN);
      expect(Crew.proposalForTopic('tp1')).toBeNull();
      updateTerminal(2, { reportedAt: NOW });
      await Crew.evaluate(NOW + 2 * MIN);
      expect(Crew.proposalForTopic('tp1').proposal.sessions).toEqual(['Review #50']);
    });
  });

  test('Dismiss: nothing touched, the state settled', async () => {
    setup({ tabs: standard() });
    await Crew.evaluate();
    const { requestId } = Crew.proposalForTopic('tp1');
    Crew.dismiss(requestId);
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
  });
});

describe('the pilot', () => {
  test('alone and its tickets all done: only ever proposed, in AUTO too', async () => {
    ticketStates['ENG-12'] = 'done';
    ticketStates['ENG-13'] = 'canceled';
    setup({ mode: 'auto', tabs: [tab(1, { topicRole: 'pilot', name: 'Checkout plan' })] });
    await Crew.evaluate();
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
    const p = Crew.proposalForTopic('tp1');
    expect(p.held).toEqual({ reason: 'pilot' });
    expect(p.proposal).toMatchObject({ decision: 'close-pilot', why: 'tickets' });
    expect(p.proposal).not.toHaveProperty('tickets');
    await Crew.confirm(p.requestId);
    expect(calls).toEqual(['close 1']);
    expect(Toast.showToast.mock.calls[0][0].title).toBe('Ground crew closed the pilot of Checkout redesign');
  });

  test('with work left, or not alone yet: not proposed', async () => {
    setup({ tabs: [tab(1, { topicRole: 'pilot' })] }); // ENG-12, ENG-13 still started
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();

    ticketStates['ENG-12'] = 'done';
    ticketStates['ENG-13'] = 'done';
    overviews.s3 = session([ws('/code/acme-eng-13', 42, { pr: pr(42, 'open') })]);
    setup({ tabs: [tab(1, { topicRole: 'pilot' }), tab(3, { status: 'working' })] });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();

    links.s1 = []; // a pilot with nothing linked and no pull request has nothing to say it is done
    setup({ tabs: [tab(1, { topicRole: 'pilot' })] });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();
  });

  test('its own pull requests merged with a ticket still open: not proposed, the ticket left alone', async () => {
    overviews.s1 = session([], [pr(50)]);
    links.s1 = ['ENG-1'];
    setup({ mode: 'auto', tabs: [tab(1, { topicRole: 'pilot' })] });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeNull();
    expect(api.issueTrackers.updateIssue).not.toHaveBeenCalled();

    // With nothing linked, its pull requests are what says it is done.
    links.s1 = [];
    setup({ tabs: [tab(1, { topicRole: 'pilot' })] });
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1').proposal).toMatchObject({ decision: 'close-pilot', why: 'prs' });
  });
});

describe('in the sessions', () => {
  test("above the composer of the session it closes and of its topic's pilot, not of a session it leaves", async () => {
    setup({ tabs: standard() });
    await Crew.evaluate();
    const p = Crew.proposalForTopic('tp1');
    expect(Crew.proposalsForTab(2)).toEqual([p]);
    expect(Crew.proposalsForTab(1)).toEqual([p]);
    expect(Crew.proposalsForTab(3)).toEqual([]);
  });

  test("not on another topic's pilot, nor on a session that pilots nothing", async () => {
    const other = { id: 'tp2', name: 'Search', color: 'green' };
    setup({ tabs: [...standard(), tab(4, { topic: other, topicRole: 'pilot', name: 'Search plan' }), tab(5, { topic: null, name: 'Loose' })] });
    overviews.s4 = session();
    await Crew.evaluate();
    expect(Crew.proposalForTopic('tp1')).toBeTruthy();
    expect(Crew.proposalsForTab(4)).toEqual([]);
    expect(Crew.proposalsForTab(5)).toEqual([]);
  });
});

describe('on the board', () => {
  const RealBoard = jest.requireActual('../../src/renderer/ui/components/MoveBoard');

  test("on the topic's card while another session still works", async () => {
    setup({ tabs: [tab(1, { topicRole: 'pilot', name: 'Checkout plan' }), tab(2, { name: 'ENG-12 Address form' }), tab(3, { status: 'working' })] });
    await Crew.evaluate();
    const cards = require('../../src/renderer/services/dashboard/moves').buildCards(terminalsState.get().terminals, Board.overviewOf);
    document.body.innerHTML = RealBoard.boardHtml(cards);
    const box = document.querySelector('.move-col[data-column="working"] .move-autopilot .autopilot-suggestion');
    expect(box.textContent.replace(/\s+/g, ' ')).toContain('Ground crew suggests: Close the finished sessions of Checkout redesign');
    expect([...box.querySelectorAll('.autopilot-steps li')].map((li) => li.textContent)).toEqual([
      'Sessions: ENG-12 Address form', 'Worktrees to remove: 1', 'Their processes, Docker stacks and merged branches go too',
    ]);
  });

  test('a session that reported done over an open ticket: the card names the ticket and both choices', async () => {
    ticketStates['ENG-12'] = 'started';
    setup({ tabs: [tab(1, { topicRole: 'pilot', name: 'Checkout plan' }), tab(2, { name: 'ENG-12 Address form', doneReportAt: 1000 }), tab(3, { status: 'working' })] });
    await Crew.evaluate();
    const cards = require('../../src/renderer/services/dashboard/moves').buildCards(terminalsState.get().terminals, Board.overviewOf);
    document.body.innerHTML = RealBoard.boardHtml(cards);
    const box = document.querySelector('.move-col[data-column="working"] .move-autopilot .autopilot-suggestion');
    expect([...box.querySelectorAll('.autopilot-steps li')].map((li) => li.textContent)).toEqual([
      'Sessions: ENG-12 Address form', 'Reported its work done, but ENG-12 is still open', 'Worktrees to remove: 1', 'Their processes, Docker stacks and merged branches go too',
    ]);
    // The two ways to settle it, named on the buttons.
    expect(box.querySelector('.autopilot-confirm').textContent).toBe('Mark ENG-12 Done and close');
    expect(box.querySelector('.autopilot-dismiss').textContent).toBe('Keep the session open');
  });

  test('two finished sessions: a box each, ticked; a click on one unticks it and stays in the card', async () => {
    const { handleSuggestionClick } = require('../../src/renderer/ui/components/chat/autopilotSuggestion');
    overviews.s3 = session([ws('/code/acme-eng-13', 42)]);
    ticketStates['ENG-13'] = 'done';
    setup({ tabs: [tab(1, { topicRole: 'pilot' }), tab(2, { name: 'ENG-12 Address form' }), tab(3, { name: 'ENG-13 Coupon field' })] });
    await Crew.evaluate();
    const draw = () => {
      const cards = require('../../src/renderer/services/dashboard/moves').buildCards(terminalsState.get().terminals, Board.overviewOf);
      document.body.innerHTML = RealBoard.boardHtml(cards);
      return document.querySelector('.move-autopilot .autopilot-suggestion');
    };
    let box = draw();
    const boxes = () => [...box.querySelectorAll('.autopilot-pick')].map((l) => [l.textContent, l.querySelector('input').checked]);
    expect(boxes()).toEqual([['ENG-12 Address form', true], ['ENG-13 Coupon field', true]]);
    // The names are the boxes now, not a line of the steps.
    expect([...box.querySelectorAll('.autopilot-steps li')].map((li) => li.textContent)[0]).toBe('Worktrees to remove: 2');

    const outer = jest.fn();
    document.body.addEventListener('click', outer);
    document.body.addEventListener('click', (e) => handleSuggestionClick(e), true);
    // On the name: the label hands the click to the box, which unticks once.
    box.querySelectorAll('.autopilot-pick span')[1].click();
    expect(Crew.proposalForTopic('tp1').excluded).toEqual(['3']);
    expect(outer).not.toHaveBeenCalled();
    box = draw();
    expect(boxes()).toEqual([['ENG-12 Address form', true], ['ENG-13 Coupon field', false]]);
    expect(box.querySelector('.autopilot-steps li').textContent).toBe('Worktrees to remove: 1');

    // Nothing ticked: Confirm is off.
    box.querySelectorAll('.autopilot-pick-box')[0].click();
    box = draw();
    expect(box.querySelector('.autopilot-confirm').disabled).toBe(true);
  });

  describe('a session whose result is still unread', () => {
    const { handleSuggestionClick } = require('../../src/renderer/ui/components/chat/autopilotSuggestion');
    let outer;
    const draw = () => {
      const cards = require('../../src/renderer/services/dashboard/moves').buildCards(terminalsState.get().terminals, Board.overviewOf);
      document.body.innerHTML = RealBoard.boardHtml(cards);
      return document.querySelector('.move-autopilot .autopilot-suggestion');
    };
    // A body of their own: an earlier test's listeners would handle each click twice.
    const freshBody = () => document.body.replaceWith(document.createElement('body'));
    beforeEach(() => {
      freshBody();
      outer = jest.fn();
      document.body.addEventListener('click', outer);
      document.body.addEventListener('click', (e) => handleSuggestionClick(e), true);
    });
    afterEach(freshBody);

    test('alone: its name in the steps opens it, and the card does not open another tab', async () => {
      setup({ tabs: [tab(1, { topicRole: 'pilot', name: 'Checkout plan' }), tab(2, { name: 'ENG-12 Address form', unseenResultAt: 1000 }), tab(3, { status: 'working' })] });
      await Crew.evaluate();
      const box = draw();
      const step = box.querySelector('.autopilot-steps li');
      expect(step.textContent).toBe('Sessions: ENG-12 Address form');
      const link = step.querySelector('.autopilot-session-link');
      expect(link.textContent).toBe('ENG-12 Address form');
      expect(link.title).toBe('Unread result: open the session');
      link.click();
      expect(TerminalManager.revealTab).toHaveBeenCalledWith(2);
      expect(outer).not.toHaveBeenCalled();

      // Read: a name again, nothing to open.
      terminalsState.get().terminals.get(2).unseenResultAt = null;
      expect(draw().querySelector('.autopilot-session-link')).toBeNull();
    });

    test('in the boxes: its name opens it and leaves the box as it was; the box still unticks', async () => {
      overviews.s3 = session([ws('/code/acme-eng-13', 42)]);
      ticketStates['ENG-13'] = 'done';
      setup({ tabs: [tab(1, { topicRole: 'pilot' }), tab(2, { name: 'ENG-12 Address form' }), tab(3, { name: 'ENG-13 Coupon field', unseenResultAt: 1000 })] });
      await Crew.evaluate();
      let box = draw();
      const links = box.querySelectorAll('.autopilot-picks .autopilot-session-link');
      expect([...links].map((a) => a.textContent)).toEqual(['ENG-13 Coupon field']);
      // The read one keeps its name on its box.
      expect(box.querySelectorAll('.autopilot-pick span')[0].textContent).toBe('ENG-12 Address form');
      expect(box.querySelectorAll('.autopilot-pick-box')[1].getAttribute('aria-label')).toBe('ENG-13 Coupon field');
      links[0].click();
      expect(TerminalManager.revealTab).toHaveBeenCalledWith(3);
      expect(Crew.proposalForTopic('tp1').excluded).toBeUndefined();
      expect(outer).not.toHaveBeenCalled();

      box.querySelectorAll('.autopilot-pick-box')[1].click();
      expect(Crew.proposalForTopic('tp1').excluded).toEqual(['3']);
      box = draw();
      expect(box.querySelectorAll('.autopilot-pick-box')[1].checked).toBe(false);
    });

    test('in AUTO, the line saying the crew waits for the read opens that session', async () => {
      setup({ mode: 'auto', tabs: [tab(1, { topicRole: 'pilot', name: 'Checkout plan' }), tab(2, { name: 'ENG-12 Address form', unseenResultAt: 1000 }), tab(3, { status: 'working' })], active: 1 });
      await Crew.evaluate();
      expect(Crew.proposalForTopic('tp1').held).toEqual({ reason: 'unread', count: 1 });
      const held = draw().querySelector('.autopilot-held');
      expect(held.tagName).toBe('BUTTON');
      expect(held.textContent).toBe('Waits for you: a result is still unread');
      held.click();
      expect(TerminalManager.revealTab).toHaveBeenCalledWith(2);
      expect(calls).toEqual([]);
    });
  });

  test('a pass reads only the sessions it watches', async () => {
    setup({ tabs: [tab(1), [5, { project, mode: 'chat', status: 'ready', claudeSessionId: 's5' }]] });
    await Crew.tick();
    const only = Board.refreshOverviews.mock.calls[0][1].only;
    const terminals = terminalsState.get().terminals;
    expect(only(terminals.get(1))).toBe(true);
    expect(only(terminals.get(5))).toBe(false);
  });
});

describe('passes', () => {
  test('a pass asked for while one runs is not lost: it runs right after', async () => {
    jest.useFakeTimers();
    try {
      setup({ mode: 'auto', tabs: [tab(1, { topicRole: 'pilot' }), tab(2)], active: 1 });
      let release;
      Board.refreshOverviews.mockImplementationOnce(() => new Promise((r) => { release = r; }));
      const first = Crew.tick();
      await Promise.resolve();
      Crew.tick(); // asked for while the first one reads the pull requests
      release(0);
      await first;
      expect(Board.refreshOverviews).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(3000);
      await Promise.resolve();
      expect(Board.refreshOverviews).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('a result nobody read, in AUTO', () => {
  const MIN = 60 * 1000;
  const NOW = Date.UTC(2026, 11, 13, 21, 0);
  const LAST = 'Review written to review-87.json: two LOW findings, both covered by the follow-up.';
  const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
  const pilotTab = (extra = {}) => tab(1, { topicRole: 'pilot', name: 'Checkout plan', tabId: 't-1', ...extra });
  const finishedTab = (extra = {}) => tab(2, { name: 'ENG-12 Review', tabId: 't-2', restedAt: NOW - 20 * MIN, unseenResultAt: NOW - 20 * MIN, ...extra });

  function autoUnread({ tabs = [pilotTab(), finishedTab()], navigator = true, log = [] } = {}) {
    const store = setup({ mode: 'auto', tabs, active: 1, log });
    const nav = store.defaults.agents.find((a) => a.id === 'navigator');
    nav.enabled = navigator;
    autopilotState.set({ store: { ...store } });
    return store;
  }

  beforeEach(() => {
    // Session 2's ticket is done: only its unread result could hold it.
    api.chat = { loadHistory: jest.fn(async () => ({ success: true, messages: [{ role: 'assistant', type: 'text', text: LAST }] })) };
    api.autopilot.triageResult = jest.fn(async () => ({ success: true, important: false, line: '' }));
  });

  test('a session that reported done or ready in that turn: its pilot has it, it closes', async () => {
    autoUnread({ tabs: [pilotTab(), finishedTab({ reportedAt: NOW - 21 * MIN })] });
    await Crew.evaluate(NOW);
    expect(calls).toContain('close 2');
    expect(api.autopilot.triageResult).not.toHaveBeenCalled();
  });

  test('routine: the Navigator reads it once, on its own, and it closes on the next pass', async () => {
    autoUnread();
    await Crew.evaluate(NOW);
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
    await flush();
    expect(api.autopilot.triageResult).toHaveBeenCalledTimes(1);
    expect(api.autopilot.triageResult).toHaveBeenCalledWith({ projectId: 'p1', agentId: 'navigator', session: 'ENG-12 Review', text: LAST });
    await Crew.evaluate(NOW + MIN);
    expect(calls).toContain('close 2');
    expect(api.autopilot.triageResult).toHaveBeenCalledTimes(1);
    expect(TerminalManager.sendToTab).not.toHaveBeenCalled();
  });

  test('important: the line goes to the pilot, logged as the Navigator\'s, then it closes', async () => {
    api.autopilot.triageResult.mockResolvedValue({ success: true, important: true, line: 'The retry test is skipped on CI, not fixed.' });
    autoUnread();
    await Crew.evaluate(NOW);
    await flush();
    await Crew.evaluate(NOW + MIN);
    expect(TerminalManager.sendToTab).toHaveBeenCalledTimes(1);
    const [to, text, opts] = TerminalManager.sendToTab.mock.calls[0];
    expect(to).toBe('t-1');
    expect(opts).toEqual({ background: true });
    expect(text).toContain('<pilot-report kind="unread-result" from="ENG-12 Review" tab="t-2">');
    expect(text).toContain('> The retry test is skipped on CI, not fixed.');
    expect(api.autopilot.crewHandled).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'navigator', kind: 'stalled', proposal: expect.objectContaining({ decision: 'result', sessions: ['ENG-12 Review'], line: 'The retry test is skipped on CI, not fixed.' }) }));
    expect(calls).toContain('close 2');
    // Told once.
    await Crew.evaluate(NOW + 2 * MIN);
    expect(TerminalManager.sendToTab).toHaveBeenCalledTimes(1);
  });

  test('a session a sub-pilot opened: the line goes to that sub-pilot, not to the topic\'s pilot', async () => {
    api.autopilot.triageResult.mockResolvedValue({ success: true, important: true, line: 'The dark theme still uses the old accent.' });
    const lead = tab(4, { name: 'Design lead', tabId: 't-4' });
    autoUnread({ tabs: [pilotTab(), lead, finishedTab({ ledBy: { tabId: 't-4', sessionId: 's4', name: 'Design lead' } })] });
    await Crew.evaluate(NOW);
    await flush();
    await Crew.evaluate(NOW + MIN);
    expect(TerminalManager.sendToTab).toHaveBeenCalledTimes(1);
    expect(TerminalManager.sendToTab.mock.calls[0][0]).toBe('t-4');
    expect(calls).toContain('close 2');
  });

  test('not while the pilot waits on the user, nor past the Navigator\'s hourly cap: it waits', async () => {
    api.autopilot.triageResult.mockResolvedValue({ success: true, important: true, line: 'A migration is left for after the release.' });
    autoUnread({ tabs: [pilotTab({ pendingPermission: { requestId: 'r1' } }), finishedTab()] });
    await Crew.evaluate(NOW);
    await flush();
    await Crew.evaluate(NOW + MIN);
    expect(TerminalManager.sendToTab).not.toHaveBeenCalled();
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
    expect(Crew.proposalForTopic('tp1').held).toEqual({ reason: 'unread', count: 1 });

    Crew._reset();
    const log = Array.from({ length: A.AUTO_CAP_PER_HOUR }, (_, i) => ({ at: NOW - i * 1000, projectId: 'p1', agentId: 'navigator', kind: 'question', proposal: null }));
    autoUnread({ log });
    await Crew.evaluate(NOW);
    await flush();
    await Crew.evaluate(NOW + MIN);
    expect(TerminalManager.sendToTab).not.toHaveBeenCalled();
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
  });

  test('the user\'s when there is no pilot, no Navigator, or the reading failed; a new turn is read again', async () => {
    autoUnread({ tabs: [finishedTab(), tab(3, { name: 'ENG-13 Coupon field' })] });
    await Crew.evaluate(NOW);
    await flush();
    expect(api.autopilot.triageResult).not.toHaveBeenCalled();
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();

    Crew._reset();
    autoUnread({ navigator: false });
    await Crew.evaluate(NOW);
    await flush();
    expect(api.autopilot.triageResult).not.toHaveBeenCalled();
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();

    Crew._reset();
    api.autopilot.triageResult.mockResolvedValue({ success: false, error: 'No reading came back' });
    autoUnread();
    await Crew.evaluate(NOW);
    await flush();
    await Crew.evaluate(NOW + MIN);
    await flush();
    expect(api.autopilot.triageResult).toHaveBeenCalledTimes(1);
    expect(TerminalManager.closeTerminal).not.toHaveBeenCalled();
    // Another turn ended unread: read again.
    autoUnread({ tabs: [pilotTab(), finishedTab({ restedAt: NOW - 2 * MIN, unseenResultAt: NOW - 2 * MIN })] });
    await Crew.evaluate(NOW + 2 * MIN);
    await flush();
    expect(api.autopilot.triageResult).toHaveBeenCalledTimes(2);
  });
});
