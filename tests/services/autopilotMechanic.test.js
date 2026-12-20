/**
 * The Mechanic (services/AutopilotCrew.js): a resting session's pull request
 * that needs it gets the prompt its Git tab drafts, on Confirm in ASK or
 * alone in AUTO, once per state. The tabs, the autopilot state, the move
 * board's model and the prompts are real; the bridge, the board's pull
 * request cache, TerminalManager and the toast are faked.
 */

jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({ sendToTab: jest.fn(() => ({ ok: true })), closeTopic: jest.fn(), revealTab: jest.fn(), confirmCloseTopic: jest.fn() }));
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
const Board = require('../../src/renderer/ui/components/MoveBoard');

const project = { id: 'p1', name: 'acme-web', path: '/code/acme' };
const NO_REVIEWS = { approved: 0, changesRequested: 0, decisions: [] };
const GREEN = { total: 2, success: 2, failure: 0, pending: 0, failing: [], running: [] };

function pr(number, extra = {}) {
  return {
    url: `https://github.com/o/r/pull/${number}`, number, repo: 'o/r', title: `Change ${number}`, state: 'open',
    headSha: `sha${number}`, headRef: `feat/${number}`, baseRef: 'main', mergeableState: 'clean', checks: GREEN, reviews: NO_REVIEWS, ...extra,
  };
}
const red = (name = 'test') => ({ total: 2, success: 1, failure: 1, pending: 0, failing: [{ name, jobId: 77, url: 'https://github.com/o/r/runs/77' }], running: [] });
const wsOf = (p) => ({ dir: `/code/acme/.wt/${p.number}`, isRoot: false, branch: p.headRef, ahead: 0, upstream: `origin/${p.headRef}`, pr: { pullRequest: p } });

let api;

function tab(id, extra = {}) {
  return [id, { project, mode: 'chat', status: 'ready', name: `Tab ${id}`, tabId: `tab-${id}`, claudeSessionId: `s${id}`, ...extra }];
}

function setup({ mode = 'ask', enabled = true, tabs = [tab(1)], log = [], seen = {}, remoteFixes = true } = {}) {
  const store = A.emptyStore();
  const mech = store.defaults.agents.find((a) => a.id === 'mechanic');
  mech.enabled = enabled;
  mech.mode = mode;
  if (!remoteFixes) store.projects.p1 = { overrides: { mechanic: { remoteFixes: false } }, agents: [] };
  store.log = log;
  store.seen = seen;
  autopilotState.set({ store, proposals: {}, handled: {} });
  terminalsState.set({ terminals: new Map(tabs), activeTerminal: null });
  return store;
}

const session = (...prs) => ({ isRepo: true, mode: 'session', workspaces: prs.map(wsOf), createdPrs: [] });

beforeEach(() => {
  jest.clearAllMocks();
  Crew._reset();
  for (const k of Object.keys(overviews)) delete overviews[k];
  api = {
    autopilot: { crewRecord: jest.fn(), crewHandled: jest.fn(), crewWaiting: jest.fn(), crewNotified: jest.fn() },
    github: {
      checkRuns: jest.fn(async () => ({ success: true, authenticated: true, checkRuns: [{ name: 'test', conclusion: 'success' }, { name: 'lint', conclusion: 'failure' }] })),
      jobLogs: jest.fn(async () => ({ success: true, logs: 'FAIL src/form.test.js\n  expected 2, got 3' })),
      prComments: jest.fn(async () => ({ success: true, authenticated: true, comments: [{ path: 'src/form.js', line: 12, user: 'ada', body: 'Name this better', createdAt: '2026-12-08T10:00:00Z' }] })),
    },
  };
  window.electron_api = api;
});

describe('the Mechanic', () => {
  test('a red check: the Git tab\'s prompt with the end of its log, sent on Confirm in the background', async () => {
    overviews.s1 = session(pr(212, { checks: red(), mergeableState: 'unstable' }));
    setup();
    await Crew.evaluate();
    const p = Crew.proposalForPr('https://github.com/o/r/pull/212');
    expect(p).toMatchObject({ kind: 'pr', agentId: 'mechanic', status: 'ready', proposal: { decision: 'send', code: 'ciFailed', check: 'test', session: 'Tab 1' } });
    expect(p.plan.prompt).toContain('The CI check "test" failed on pull request #212 (branch `feat/212`) of o/r.');
    expect(p.plan.prompt).toContain('The branch is checked out in `/code/acme/.wt/212`.');
    expect(p.plan.prompt).toContain('expected 2, got 3');
    expect(api.github.checkRuns).toHaveBeenCalledWith({ remoteUrl: 'https://github.com/o/r', ref: 'main' });
    expect(api.autopilot.crewRecord).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1', agentId: 'mechanic', outcome: 'proposed', key: p.requestId }));

    expect(await Crew.confirm(p.requestId)).toBe(true);
    // Framed as the Autopilot's: sent bare, it read as the user's own message.
    expect(TerminalManager.sendToTab).toHaveBeenCalledWith('tab-1', expect.stringContaining(p.plan.prompt), { background: true });
    const sent = TerminalManager.sendToTab.mock.calls.at(-1)[1];
    expect(sent.startsWith('<session-message sender="agent" from="Mechanic">\n')).toBe(true);
    expect(require('../../src/renderer/ui/components/chat/relayedReports').parseRelayed(sent)).toEqual([expect.objectContaining({ kind: 'message', sender: 'agent', from: 'Mechanic', body: p.plan.prompt.trim() })]);
    expect(api.autopilot.crewRecord).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 'p1', agentId: 'mechanic', outcome: 'unchanged', key: p.requestId }));
    expect(Crew.proposalForPr('https://github.com/o/r/pull/212')).toBeNull();
  });

  test('main fails the same check: not this branch\'s to fix, nothing to send', async () => {
    api.github.checkRuns.mockResolvedValue({ success: true, authenticated: true, checkRuns: [{ name: 'test', conclusion: 'failure' }] });
    overviews.s1 = session(pr(212, { checks: red('test') }));
    setup({ mode: 'auto' });
    await Crew.evaluate();
    const p = Crew.proposalForPr('https://github.com/o/r/pull/212');
    expect(p).toMatchObject({ status: 'inherited', proposal: { inherited: { base: 'main', checks: ['test'] } } });
    expect(TerminalManager.sendToTab).not.toHaveBeenCalled();
    expect(api.autopilot.crewRecord).not.toHaveBeenCalled();
    const Suggestion = require('../../src/renderer/ui/components/chat/autopilotSuggestion');
    document.body.innerHTML = Suggestion.suggestionHtml(p);
    expect(document.body.textContent).toContain('Mechanic: test fails on main too, not this branch’s to fix');
    expect(document.querySelector('.autopilot-confirm')).toBeNull();
  });

  test('main unreadable: the failure is taken as the branch\'s own', async () => {
    api.github.checkRuns.mockResolvedValue({ success: false, error: 'offline' });
    overviews.s1 = session(pr(212, { checks: red() }));
    setup();
    await Crew.evaluate();
    expect(Crew.proposalForPr('https://github.com/o/r/pull/212').status).toBe('ready');
  });

  test('AUTO: conflicts first, one prompt at a time, logged; the next once the session rests again', async () => {
    overviews.s1 = session(pr(220, { mergeableState: 'behind' }), pr(221, { mergeableState: 'dirty' }));
    setup({ mode: 'auto' });
    await Crew.evaluate();
    expect(TerminalManager.sendToTab).toHaveBeenCalledTimes(1);
    expect(TerminalManager.sendToTab.mock.calls[0][1]).toContain('Pull request #221 (branch `feat/221`) of o/r has conflicts with its base `main`.');
    expect(api.autopilot.crewHandled).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1', agentId: 'mechanic', kind: 'pr', proposal: expect.objectContaining({ code: 'conflicts', pr: expect.objectContaining({ number: 221 }) }) }));
    // The second waits for the next pass.
    expect(Crew.proposalForPr('https://github.com/o/r/pull/220')).toMatchObject({ status: 'ready' });
    await Crew.evaluate();
    expect(TerminalManager.sendToTab).toHaveBeenCalledTimes(2);
    expect(TerminalManager.sendToTab.mock.calls[1][1]).toContain('is behind its base `main`');
  });

  test('AUTO past the hourly cap: it waits for the user and says why', async () => {
    overviews.s1 = session(pr(221, { mergeableState: 'dirty' }));
    const log = Array.from({ length: A.AUTO_CAP_PER_HOUR }, () => ({ at: Date.now(), projectId: 'p2', agentId: 'mechanic', kind: 'pr', proposal: null }));
    setup({ mode: 'auto', log });
    await Crew.evaluate();
    expect(TerminalManager.sendToTab).not.toHaveBeenCalled();
    expect(Crew.proposalForPr('https://github.com/o/r/pull/221').held).toEqual({ reason: 'cap', cap: A.AUTO_CAP_PER_HOUR });
  });

  test('changes requested: the reviewers\' words, asked once per review whatever the session pushes', async () => {
    const reviews = { approved: 0, changesRequested: 1, decisions: [{ user: 'ada', state: 'CHANGES_REQUESTED', body: 'Please rename', url: 'https://github.com/o/r/pull/230#pullrequestreview-1' }] };
    const before = pr(230, { reviews });
    overviews.s1 = session(before);
    setup();
    await Crew.evaluate();
    const p = Crew.proposalForPr(before.url);
    expect(p.plan.prompt).toContain('@ada wrote:\n> Please rename');
    expect(p.plan.prompt).toContain('`src/form.js:12`, @ada:');
    // A push: same review standing, same state.
    expect(Crew.prKey({ ...before, headSha: 'other' }, 'changesRequested')).toBe(p.requestId);
    // Another review: a new state.
    const again = { ...reviews, decisions: [{ ...reviews.decisions[0], url: 'https://github.com/o/r/pull/230#pullrequestreview-2' }] };
    expect(Crew.prKey({ ...before, reviews: again }, 'changesRequested')).not.toBe(p.requestId);
    // A red check is asked again on a new head commit only.
    expect(Crew.prKey(before, 'ciFailed')).not.toBe(Crew.prKey({ ...before, headSha: 'next' }, 'ciFailed'));
  });

  test('nothing for a session at work, a state already settled, or with the Mechanic off', async () => {
    overviews.s1 = session(pr(221, { mergeableState: 'dirty' }));
    setup({ tabs: [tab(1, { status: 'working' })] });
    await Crew.evaluate();
    expect(Crew.proposalForPr('https://github.com/o/r/pull/221')).toBeNull();

    setup({ enabled: false });
    await Crew.evaluate();
    expect(Crew.proposalForPr('https://github.com/o/r/pull/221')).toBeNull();

    setup({ seen: { [Crew.prKey(pr(221), 'conflicts')]: Date.now() } });
    await Crew.evaluate();
    expect(Crew.proposalForPr('https://github.com/o/r/pull/221')).toBeNull();
  });

  test('Dismiss: nothing sent, settled', async () => {
    overviews.s1 = session(pr(221, { mergeableState: 'dirty' }));
    setup();
    await Crew.evaluate();
    const { requestId } = Crew.proposalForPr('https://github.com/o/r/pull/221');
    expect(Crew.dismiss(requestId)).toBe(true);
    expect(TerminalManager.sendToTab).not.toHaveBeenCalled();
    expect(api.autopilot.crewRecord).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: 'p1', agentId: 'mechanic', outcome: 'rejected', key: requestId }));
  });

  test('on the board, under the pull request it is about', async () => {
    overviews.s1 = session(pr(212, { checks: red(), mergeableState: 'unstable' }));
    setup();
    await Crew.evaluate();
    const RealBoard = jest.requireActual('../../src/renderer/ui/components/MoveBoard');
    const cards = require('../../src/renderer/services/dashboard/moves').buildCards(terminalsState.get().terminals, Board.overviewOf);
    document.body.innerHTML = RealBoard.boardHtml(cards);
    const box = document.querySelector('.move-col[data-column="you"] .move-autopilot .autopilot-suggestion');
    expect(box.textContent.replace(/\s+/g, ' ')).toContain('Mechanic suggests: Ask the session to fix the failing check “test”');
    // Never the tab's name inside the sentence: often the first words of a prompt.
    expect(box.textContent).not.toContain('Tab 1');
    expect([...box.querySelectorAll('.autopilot-steps li')].map((li) => li.textContent)).toEqual(['#212 Change 212']);
  });

  test('a pass reads the chat sessions it watches, in a topic or not', async () => {
    setup({ tabs: [tab(1), [2, { project: { id: 'p9', name: 'other' }, mode: 'chat', status: 'ready', claudeSessionId: 's2' }]] });
    await Crew.tick();
    const only = Board.refreshOverviews.mock.calls[0][1].only;
    const terminals = terminalsState.get().terminals;
    expect(only(terminals.get(1))).toBe(true);
    // p9 inherits the default pack, Mechanic on: watched too.
    expect(only(terminals.get(2))).toBe(true);
    setup({ enabled: false, tabs: [tab(1)] });
    Board.refreshOverviews.mockClear();
    await Crew.tick();
    expect(Board.refreshOverviews).not.toHaveBeenCalled();
  });
});

describe('the Mechanic and a session at work', () => {
  test('it waits for the session to rest, says so on the board and once in the journal, then proposes', async () => {
    overviews.s1 = session(pr(221, { mergeableState: 'dirty' }));
    setup({ tabs: [tab(1, { status: 'working' })] });
    await Crew.evaluate();
    await Crew.evaluate();
    expect(Crew.proposalForPr('https://github.com/o/r/pull/221')).toBeNull();
    expect(Crew.mechanicWaits('https://github.com/o/r/pull/221')).toMatchObject({ code: 'conflicts', agentId: 'mechanic', template: 'mechanic' });
    expect(api.autopilot.crewWaiting).toHaveBeenCalledTimes(1);
    expect(api.autopilot.crewWaiting.mock.calls[0][0]).toMatchObject({ projectId: 'p1', agentId: 'mechanic', entry: { kind: 'pr', tabId: 'tab-1', subject: '#221 Change 221', proposal: { code: 'conflicts' } } });

    // At rest: no more waiting, a proposal instead, written in the journal with its tab.
    setup({ tabs: [tab(1)] });
    await Crew.evaluate();
    expect(Crew.mechanicWaits('https://github.com/o/r/pull/221')).toBeNull();
    expect(Crew.proposalForPr('https://github.com/o/r/pull/221')).toMatchObject({ status: 'ready' });
    expect(api.autopilot.crewRecord).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'proposed', entry: expect.objectContaining({ kind: 'pr', tabId: 'tab-1' }) }));
  });
});

describe('the Mechanic and a session its pilot put on hold (terminal/sessionHold.js)', () => {
  test('nothing is sent while it holds, even in AUTO: the fix would be the change it was told not to make', async () => {
    overviews.s1 = session(pr(221, { mergeableState: 'dirty' }));
    setup({ mode: 'auto', tabs: [tab(1, { onHold: { kind: 'hold', reason: 'A review reads its worktree', by: 'tab-9', byName: 'Pilot', at: 1 } })] });
    await Crew.evaluate();
    expect(TerminalManager.sendToTab).not.toHaveBeenCalled();
    expect(Crew.proposalForPr('https://github.com/o/r/pull/221')).toBeNull();
    expect(Crew.mechanicWaits('https://github.com/o/r/pull/221')).toMatchObject({ code: 'conflicts' });

    // Lifted (a message reached it): the Mechanic takes it up again.
    setup({ mode: 'auto', tabs: [tab(1)] });
    await Crew.evaluate();
    expect(TerminalManager.sendToTab).toHaveBeenCalledTimes(1);
  });
});


describe('the Mechanic and the pull requests of a session\'s tickets', () => {
  // As SessionGitService.overview returns them: no worktree, the pull request
  // found on a ticket linked to the session, which opened it elsewhere.
  const viaTicket = (p, source = 'tool', key = 'ENG-142') => ({
    isRepo: true, mode: 'session', workspaces: [],
    createdPrs: [{ url: p.url, number: p.number, repo: p.repo, authenticated: true, viaTicket: { key, source }, pullRequest: { ...p, viaTicket: { key, source } } }],
  });

  test('a red check on a ticket\'s pull request: proposed to the session, which is told where it comes from', async () => {
    overviews.s1 = viaTicket(pr(240, { checks: red(), mergeableState: 'unstable' }));
    setup();
    await Crew.evaluate();
    const p = Crew.proposalForPr('https://github.com/o/r/pull/240');
    expect(p).toMatchObject({ status: 'ready', proposal: { code: 'ciFailed', session: 'Tab 1' }, plan: { tabId: 1 } });
    expect(p.plan.prompt).toContain('The CI check "test" failed on pull request #240 (branch `feat/240`) of o/r.');
    expect(p.plan.prompt).toContain('It is attached to ENG-142, a ticket linked to this session, and was opened outside this session. If you started the session that opened it, ask that session to make the fix');
    expect(p.plan.prompt).not.toContain('checked out in');
  });

  test('two sessions show it: the one that opened it, else the one started from the ticket, never the pilot first', async () => {
    const red240 = pr(240, { checks: red(), mergeableState: 'unstable' });
    // Tab 1 created the ticket and handed it on; tab 2 was started from it; tab 3 opened the pull request.
    overviews.s1 = viaTicket(red240, 'tool');
    overviews.s2 = viaTicket(red240, 'start');
    overviews.s3 = session(red240);
    setup({ tabs: [tab(1), tab(2), tab(3)] });
    await Crew.evaluate();
    expect(Crew.proposalForPr(red240.url).plan.tabId).toBe(3);

    Crew._reset();
    setup({ tabs: [tab(1), tab(2)] });
    await Crew.evaluate();
    expect(Crew.proposalForPr(red240.url).plan.tabId).toBe(2);

    // The pilot that planned the topic, started from the ticket too: its session answers.
    Crew._reset();
    overviews.s1 = viaTicket(red240, 'start');
    setup({ tabs: [tab(1, { topicRole: 'pilot' }), tab(2)] });
    await Crew.evaluate();
    expect(Crew.proposalForPr(red240.url).plan.tabId).toBe(2);
  });

  test('a proposal made before the closer session\'s overview was read moves to it', async () => {
    const red240 = pr(240, { checks: red(), mergeableState: 'unstable' });
    overviews.s1 = viaTicket(red240, 'tool');
    setup({ tabs: [tab(1), tab(2)] });
    await Crew.evaluate();
    expect(Crew.proposalForPr(red240.url).plan.tabId).toBe(1);
    overviews.s2 = viaTicket(red240, 'start');
    await Crew.evaluate();
    expect(Crew.proposalForPr(red240.url).plan.tabId).toBe(2);
    expect(api.autopilot.crewRecord.mock.calls.filter(([c]) => c.outcome === 'proposed')).toHaveLength(1);
  });

  test('the closer session at work: the other one does not take the pull request meanwhile', async () => {
    const red240 = pr(240, { checks: red(), mergeableState: 'unstable' });
    overviews.s1 = viaTicket(red240, 'tool');
    overviews.s2 = viaTicket(red240, 'start');
    setup({ tabs: [tab(1), tab(2, { status: 'working' })] });
    await Crew.evaluate();
    expect(Crew.proposalForPr(red240.url)).toBeNull();
    expect(Crew.mechanicWaits(red240.url)).toMatchObject({ code: 'ciFailed' });
  });
});


describe('the Mechanic and the remote session a pull request comes from', () => {
  const REMOTE = { server: 'builder', tool: 'run', sessionId: 'b298fbf0df91' };
  // A pull request of a remote session the tab drives, as the overview returns it.
  const viaRemote = (p, remote = REMOTE) => ({
    isRepo: true, mode: 'session', workspaces: [],
    createdPrs: [{ url: p.url, number: p.number, repo: p.repo, authenticated: true, viaRemote: remote, pullRequest: { ...p, remote } }],
  });
  const viaTicket = (p, source = 'start', extra = {}) => ({
    isRepo: true, mode: 'session', workspaces: [],
    createdPrs: [{ url: p.url, number: p.number, repo: p.repo, authenticated: true, viaTicket: { key: 'ENG-142', source }, pullRequest: { ...p, viaTicket: { key: 'ENG-142', source }, ...extra } }],
  });

  test('the fix is asked of the remote session, through the server the tab reaches it with', async () => {
    overviews.s1 = viaRemote(pr(250, { checks: red(), mergeableState: 'unstable' }));
    setup();
    await Crew.evaluate();
    const p = Crew.proposalForPr('https://github.com/o/r/pull/250');
    expect(p).toMatchObject({ status: 'ready', plan: { tabId: 1 } });
    expect(p.plan.prompt).toContain('It was opened outside this session. It comes from the remote session `b298fbf0df91`, which this session reaches through the `builder` MCP server: ask that session to make the fix');
  });

  test('a worktree here with its branch: fixed there, whoever opened it', async () => {
    overviews.s1 = viaTicket(pr(251, { checks: red(), mergeableState: 'unstable' }), 'start', { remote: REMOTE, localDir: '/repo/.claude/worktrees/eng-142' });
    setup();
    await Crew.evaluate();
    const { prompt } = Crew.proposalForPr('https://github.com/o/r/pull/251').plan;
    expect(prompt).toContain('The branch is checked out in `/repo/.claude/worktrees/eng-142`.');
    expect(prompt).toContain('was opened outside this session: fix it in that worktree.');
    expect(prompt).not.toContain('remote session');
  });

  test('the tab that drives the remote session answers before the one started from the ticket, a pilot included', async () => {
    const red252 = pr(252, { checks: red(), mergeableState: 'unstable' });
    overviews.s1 = viaTicket(red252, 'start');
    overviews.s2 = viaRemote(red252);
    setup({ tabs: [tab(1), tab(2, { topicRole: 'pilot' })] });
    await Crew.evaluate();
    expect(Crew.proposalForPr(red252.url).plan.tabId).toBe(2);

    // Both drive it: the session answers, not its pilot.
    Crew._reset();
    overviews.s1 = viaTicket(red252, 'start', { remote: REMOTE });
    setup({ tabs: [tab(1), tab(2, { topicRole: 'pilot' })] });
    await Crew.evaluate();
    expect(Crew.proposalForPr(red252.url).plan.tabId).toBe(1);
  });
});


describe('the Mechanic with its relay to remote sessions off', () => {
  const REMOTE = { server: 'builder', tool: 'run', sessionId: 'b298fbf0df91' };
  const viaRemote = (p) => ({
    isRepo: true, mode: 'session', workspaces: [],
    createdPrs: [{ url: p.url, number: p.number, repo: p.repo, authenticated: true, viaRemote: REMOTE, pullRequest: { ...p, remote: REMOTE } }],
  });
  const viaTicket = (p, extra = {}) => ({
    isRepo: true, mode: 'session', workspaces: [],
    createdPrs: [{ url: p.url, number: p.number, repo: p.repo, authenticated: true, viaTicket: { key: 'ENG-142', source: 'start' }, pullRequest: { ...p, viaTicket: { key: 'ENG-142', source: 'start' }, ...extra } }],
  });
  let notify;
  beforeEach(() => {
    notify = jest.fn(() => true);
    Crew.start({ notify });
    Crew.stop();
  });

  test('what only a remote session could fix: the user is notified once, no session is asked', async () => {
    overviews.s1 = viaRemote(pr(260, { checks: red(), mergeableState: 'unstable' }));
    setup({ mode: 'auto', remoteFixes: false });
    await Crew.evaluate();
    expect(Crew.proposalForPr('https://github.com/o/r/pull/260')).toBeNull();
    expect(TerminalManager.sendToTab).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('info', expect.stringContaining('#260'), expect.stringContaining('b298fbf0'), 1);
    expect(api.autopilot.crewNotified).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1', agentId: 'mechanic', key: expect.stringMatching(/^notify:.*ciFailed/), entry: expect.objectContaining({ subject: '#260 Change 260', tabId: 'tab-1' }) }));
    await Crew.evaluate();
    expect(notify).toHaveBeenCalledTimes(1);
  });

  test('even while its session works: there is nothing to wait for', async () => {
    overviews.s1 = viaTicket(pr(261, { checks: red(), mergeableState: 'unstable' }));
    setup({ remoteFixes: false, tabs: [tab(1, { status: 'working' })] });
    await Crew.evaluate();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(Crew.mechanicWaits('https://github.com/o/r/pull/261')).toBeNull();
  });

  test('a failure main has too is nobody\'s to fix: no notification', async () => {
    overviews.s1 = viaRemote(pr(262, { checks: red('lint'), mergeableState: 'unstable' }));
    setup({ remoteFixes: false });
    await Crew.evaluate();
    expect(notify).not.toHaveBeenCalled();
  });

  test('a branch checked out here, or a pull request of its own: proposed as before', async () => {
    overviews.s1 = viaTicket(pr(263, { checks: red(), mergeableState: 'unstable' }), { localDir: '/code/acme/.wt/eng-142' });
    overviews.s2 = session(pr(264, { checks: red(), mergeableState: 'unstable' }));
    setup({ remoteFixes: false, tabs: [tab(1), tab(2)] });
    await Crew.evaluate();
    expect(notify).not.toHaveBeenCalled();
    expect(Crew.proposalForPr('https://github.com/o/r/pull/263')).toMatchObject({ status: 'ready', plan: { tabId: 1 } });
    expect(Crew.proposalForPr('https://github.com/o/r/pull/264')).toMatchObject({ status: 'ready', plan: { tabId: 2 } });
  });

  test('switched back on: the state the user was told about is proposed', async () => {
    overviews.s1 = viaRemote(pr(266, { checks: red(), mergeableState: 'unstable' }));
    const store = setup({ remoteFixes: false });
    await Crew.evaluate();
    expect(notify).toHaveBeenCalledTimes(1);
    const { key } = api.autopilot.crewNotified.mock.calls[0][0];
    // Main settles the notification's key, as crewNotified does.
    autopilotState.set({ ...autopilotState.get(), store: { ...store, seen: { [key]: Date.now() }, projects: {} } });
    await Crew.evaluate();
    expect(Crew.proposalForPr('https://github.com/o/r/pull/266')).toMatchObject({ status: 'ready', plan: { tabId: 1 } });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  test('on in another project: that project\'s pull requests are still relayed', async () => {
    overviews.s1 = viaRemote(pr(265, { checks: red(), mergeableState: 'unstable' }));
    setup({ remoteFixes: true });
    await Crew.evaluate();
    expect(notify).not.toHaveBeenCalled();
    expect(Crew.proposalForPr('https://github.com/o/r/pull/265')).toMatchObject({ status: 'ready' });
  });
});

describe('the Mechanic and the tab a ticket was started from', () => {
  // A pilot created ENG-142 and handed it to a session started from it; each
  // reads its tickets from the tracker on its own, so one may show the pull
  // request a pass before the other (2026-12-18: the pilot was told first).
  const viaTicket = (p, via) => ({
    isRepo: true, mode: 'session', workspaces: [],
    createdPrs: [{ url: p.url, number: p.number, repo: p.repo, authenticated: true, viaTicket: via, pullRequest: { ...p, viaTicket: via } }],
  });
  const CREATED = { key: 'ENG-142', source: 'tool' };
  const STARTED = { key: 'ENG-142', source: 'start' };
  const pilot = (id, extra = {}) => tab(id, { topicRole: 'pilot', topic: { id: 'tp1', name: 'Topic' }, ...extra });
  const child = (id, extra = {}) => tab(id, { topic: { id: 'tp1', name: 'Topic' }, ticketRef: 'linear:ENG-142', ...extra });
  let notify;
  beforeEach(() => {
    notify = jest.fn(() => true);
    Crew.start({ notify });
    Crew.stop();
  });

  test('its overview not read yet: nobody answers, the pilot holding the ticket included; then that tab does', async () => {
    const red240 = pr(240, { checks: red(), mergeableState: 'unstable' });
    overviews.s1 = viaTicket(red240, CREATED);
    setup({ tabs: [pilot(1), child(2)] });
    await Crew.evaluate();
    expect(Crew.proposalForPr(red240.url)).toBeNull();
    overviews.s2 = viaTicket(red240, STARTED);
    await Crew.evaluate();
    expect(Crew.proposalForPr(red240.url).plan.tabId).toBe(2);
  });

  test('relay off: the notification is the tab\'s, never the pilot\'s that read the tracker first', async () => {
    const red241 = pr(241, { checks: red(), mergeableState: 'unstable' });
    overviews.s1 = viaTicket(red241, CREATED);
    setup({ remoteFixes: false, tabs: [pilot(1), child(2)] });
    await Crew.evaluate();
    expect(notify).not.toHaveBeenCalled();
    overviews.s2 = viaTicket(red241, STARTED);
    await Crew.evaluate();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith('info', expect.stringContaining('#241'), expect.any(String), 2);
  });

  test('a closer hold still wins: the tab that opened it answers, not the one started from the ticket', async () => {
    const red242 = pr(242, { checks: red(), mergeableState: 'unstable' });
    overviews.s1 = session(red242);
    setup({ tabs: [tab(1), child(2)] });
    await Crew.evaluate();
    expect(Crew.proposalForPr(red242.url).plan.tabId).toBe(1);
  });

  test('the tab started from it is no chat the Mechanic watches: the others answer as before', async () => {
    const red243 = pr(243, { checks: red(), mergeableState: 'unstable' });
    overviews.s1 = viaTicket(red243, CREATED);
    setup({ tabs: [pilot(1), child(2, { mode: 'terminal' })] });
    await Crew.evaluate();
    expect(Crew.proposalForPr(red243.url).plan.tabId).toBe(1);
  });

  test('no tab started from it: a ticket only read comes last, after the pilot that created it', async () => {
    const red244 = pr(244, { checks: red(), mergeableState: 'unstable' });
    // Tab 1 pilots another topic and only read ENG-142; tab 2 pilots the topic that created it.
    overviews.s1 = viaTicket(red244, { ...CREATED, read: true });
    overviews.s2 = viaTicket(red244, CREATED);
    setup({ tabs: [pilot(1, { topic: { id: 'tp0', name: 'Other' } }), pilot(2)] });
    await Crew.evaluate();
    expect(Crew.proposalForPr(red244.url).plan.tabId).toBe(2);
  });
});
