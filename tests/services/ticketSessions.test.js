/**
 * A session per ticket (services/TicketSessions.js): its branch, its worktree
 * (reused when it exists), what it is told first, and how a session hands
 * its tickets out, becoming its topic's pilot. TerminalManager and the bridge
 * are faked; the tabs' state is real.
 */

jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({
  createTerminal: jest.fn(),
  newTopicFromTab: jest.fn(),
  setTopicPilot: jest.fn(),
  pilotOf: jest.fn(() => null),
  revealTab: jest.fn(),
}));

const TicketSessions = require('../../src/renderer/services/TicketSessions');
const TM = require('../../src/renderer/ui/components/TerminalManager');
const { terminalsState, getTerminal } = require('../../src/renderer/state/terminals.state');
const projects = require('../../src/renderer/state/projects.state');

const project = { id: 'p1', name: 'acme', path: '/code/acme' };
// Where a worktree lands beside the project, joined as the app joins it: with
// backslashes on Windows, where a project path is a Windows one.
const beside = (name) => require('path').join('/code', name);
const issue = (over = {}) => ({ key: 'ENG-12', ref: 'linear:ENG-12', title: 'Fix the éxport: CSV!', url: 'https://linear.app/x/ENG-12', state: { name: 'Todo', category: 'todo' }, ...over });
let api;
let nextId;

beforeEach(() => {
  jest.clearAllMocks();
  nextId = 100;
  projects.projectsState.set({ projects: [project], folders: [], rootOrder: [] });
  terminalsState.set({ terminals: new Map([[1, { project, mode: 'chat', status: 'ready', name: 'Pilot', claudeSessionId: 's1' }]]), activeTerminal: 1 });
  TM.createTerminal.mockImplementation(async (proj, opts) => {
    const id = nextId++;
    const terminals = new Map(terminalsState.get().terminals);
    terminals.set(id, { project: proj, mode: 'chat', status: 'ready', name: opts.name, ...(opts.topic ? { topic: opts.topic } : {}) });
    terminalsState.set({ terminals });
    return id;
  });
  api = {
    git: {
      worktreeList: jest.fn(async () => ({ success: true, worktrees: [{ path: '/code/acme', branch: 'main' }] })),
      branches: jest.fn(async () => ({ local: ['main'], remote: ['origin/main'] })),
      worktreeCreate: jest.fn(async () => ({ success: true })),
    },
    issueTrackers: { getIssue: jest.fn(async (_c, key) => ({ ok: true, issue: issue({ key, ref: `linear:${key}` }) })) },
  };
  window.electron_api = api;
});

describe('a ticket\'s branch and worktree', () => {
  test('the tracker\'s branch name wins; otherwise the key and a plain slug of the title', () => {
    expect(TicketSessions.branchFor(issue({ branchName: 'ada/eng-12-export' }))).toBe('ada/eng-12-export');
    expect(TicketSessions.branchFor(issue())).toBe('eng-12-fix-the-export-csv');
  });

  test('beside the project, as the "New worktree" modal puts it', () => {
    expect(TicketSessions.worktreePathFor(project, 'ada/eng-12')).toBe(beside('acme-ada-eng-12'));
  });

  test('a remote project\'s worktree stays on its host, in POSIX form', () => {
    const remote = { id: 'p2', name: 'acme', path: 'ssh-remote://abcd1234/srv/acme' };
    expect(TicketSessions.worktreePathFor(remote, 'eng-12')).toBe('ssh-remote://abcd1234/srv/acme-eng-12');
  });

  test('a worktree already on the branch is reused; an existing branch is checked out, never recreated', async () => {
    api.git.worktreeList.mockResolvedValueOnce({ success: true, worktrees: [{ path: '/code/acme-old', branch: 'eng-12-x' }] });
    expect(await TicketSessions.ensureWorktree(project, 'eng-12-x')).toBe('/code/acme-old');
    expect(api.git.worktreeCreate).not.toHaveBeenCalled();

    api.git.branches.mockResolvedValueOnce({ local: ['main', 'eng-12-x'], remote: [] });
    await TicketSessions.ensureWorktree(project, 'eng-12-x');
    expect(api.git.worktreeCreate).toHaveBeenLastCalledWith({ projectPath: '/code/acme', worktreePath: beside('acme-eng-12-x'), branch: 'eng-12-x' });

    // A branch only on the remote is checked out by name too: git tracks it.
    api.git.branches.mockResolvedValueOnce({ local: ['main'], remote: ['eng-15-z'] });
    await TicketSessions.ensureWorktree(project, 'eng-15-z');
    expect(api.git.worktreeCreate).toHaveBeenLastCalledWith({ projectPath: '/code/acme', worktreePath: beside('acme-eng-15-z'), branch: 'eng-15-z' });

    await TicketSessions.ensureWorktree(project, 'eng-13-y');
    expect(api.git.worktreeCreate).toHaveBeenLastCalledWith({ projectPath: '/code/acme', worktreePath: beside('acme-eng-13-y'), newBranch: 'eng-13-y' });

    api.git.worktreeCreate.mockResolvedValueOnce({ success: false, error: 'fatal: not a git repository' });
    await expect(TicketSessions.ensureWorktree(project, 'eng-14')).rejects.toThrow('fatal: not a git repository');
  });
});

describe('launching a ticket\'s session', () => {
  test('in its worktree, in the topic, the ticket linked, its brief sent, in the background', async () => {
    const topic = { id: 'tp1', name: 'Checkout', color: 'blue' };
    const res = await TicketSessions.launch({ project, topic, connectionId: 'c1', ref: 'linear:ENG-12' });
    expect(res).toEqual({ id: 100, dir: beside('acme-eng-12-fix-the-export-csv'), branch: 'eng-12-fix-the-export-csv' });
    const [proj, opts] = TM.createTerminal.mock.calls[0];
    expect(proj).toBe(project);
    expect(opts).toMatchObject({ mode: 'chat', cwd: beside('acme-eng-12-fix-the-export-csv'), name: 'ENG-12 Fix the éxport: CSV!', nameCustom: true, topic, background: true,
      initialTickets: [{ ref: 'linear:ENG-12', connectionId: 'c1', title: 'Fix the éxport: CSV!' }] });
    expect(opts.draftPrompt).toBeUndefined();
    expect(opts.initialPrompt).toContain('This session works on ticket ENG-12 alone, one of the sessions of the topic "Checkout".');
    expect(opts.initialPrompt).toContain(`\`${beside('acme-eng-12-fix-the-export-csv')}\`, on the branch \`eng-12-fix-the-export-csv\``);
    expect(opts.initialPrompt).toContain('open a pull request');
    expect(opts.initialPrompt).toContain('ENG-12: Fix the éxport: CSV!');
    // What the topic's crew and the pilot read to know who works on what.
    expect(getTerminal(100).ticketRef).toBe('linear:ENG-12');
    // And the tracker it came from, where a report of its may become a ticket.
    expect(getTerminal(100).ticketConnectionId).toBe('c1');
    // No pilot in the topic: nothing to report to, no one-pull-request rule.
    expect(opts.initialPrompt).not.toContain('pilot_report');
  });

  test('in a topic with a pilot: as many pull requests as the ticket needs, its questions asked here, work outside it reported, the landing handed off', async () => {
    TM.pilotOf.mockReturnValueOnce(1);
    await TicketSessions.launch({ project, topic: { id: 'tp1', name: 'Checkout', color: 'blue' }, connectionId: 'c1', ref: 'linear:ENG-12' });
    const brief = TM.createTerminal.mock.calls[0][1].initialPrompt;
    expect(brief).toContain('Open as many pull requests as this ticket needs');
    expect(brief).not.toContain('refused');
    expect(brief).toContain('report it to the topic\'s pilot session with the `mcp__claude-terminal__pilot_report` tool');
    expect(brief).toContain('Ask the user what this ticket needs decided here, with AskUserQuestion');
    expect(brief).toContain('Only a decision that changes the topic\'s plan or another session\'s work');
    expect(brief).toContain('`question: true`');
    expect(brief).toContain('`done: true`');
    expect(brief).toContain('Keep the ticket open until then');
    expect(TM.pilotOf).toHaveBeenCalledWith('tp1');
  });

  test('left in the composer when asked, without a worktree when asked', async () => {
    await TicketSessions.launch({ project, topic: null, connectionId: 'c1', ref: 'linear:ENG-12', worktree: false, send: false });
    const opts = TM.createTerminal.mock.calls[0][1];
    expect(opts.cwd).toBeUndefined();
    expect(opts.initialPrompt).toBeUndefined();
    expect(opts.draftPrompt).toContain('This session works on ticket ENG-12 alone.');
    expect(api.git.worktreeCreate).not.toHaveBeenCalled();
  });

  test('says which of its two long steps it is at, each as it starts', async () => {
    const seen = [];
    api.git.worktreeCreate.mockImplementationOnce(async () => { seen.push('git worktree add'); return { success: true }; });
    TM.createTerminal.mockImplementationOnce(async () => { seen.push('createTerminal'); return 100; });
    await TicketSessions.launch({ project, topic: null, connectionId: 'c1', ref: 'linear:ENG-12', onStep: (step) => seen.push(step) });
    expect(seen).toEqual(['worktree', 'git worktree add', 'session', 'createTerminal']);

    // No worktree asked for: no worktree step announced.
    seen.length = 0;
    await TicketSessions.launch({ project, topic: null, connectionId: 'c1', ref: 'linear:ENG-12', worktree: false, onStep: (step) => seen.push(step) });
    expect(seen).toEqual(['session']);
  });

  test('a ticket that has a session already, in any topic, opens nothing: the error names it and carries its tab', async () => {
    terminalsState.set({ terminals: new Map([
      [7, { project, mode: 'chat', status: 'ready', name: 'ENG-12 Fix', topic: { id: 'tp9', name: 'Elsewhere' }, ticketRef: 'linear:ENG-12' }],
    ]) });
    const err = await TicketSessions.launch({ project, topic: { id: 'tp1', name: 'Checkout' }, connectionId: 'c1', issue: issue() }).catch((e) => e);
    expect(err).toMatchObject({ code: 'SESSION_EXISTS', tabId: 7, message: 'ENG-12 already has a session: ENG-12 Fix' });
    expect(api.git.worktreeCreate).not.toHaveBeenCalled();
    expect(TM.createTerminal).not.toHaveBeenCalled();
  });

  test('a worktree a Claude tab works in takes no second chat; a plain shell there does not count', async () => {
    // Listed by git with forward slashes, in another case than the tab's own path (Windows).
    api.git.worktreeList.mockResolvedValue({ success: true, worktrees: [{ path: 'E:/Code/acme-eng-12', branch: 'eng-12-fix-the-export-csv' }] });
    terminalsState.set({ terminals: new Map([
      [8, { project, mode: 'terminal', isBasic: true, status: 'ready', name: 'shell', cwd: 'E:\\code\\acme-eng-12' }],
    ]) });
    await TicketSessions.launch({ project, connectionId: 'c1', issue: issue() });
    expect(TM.createTerminal).toHaveBeenCalledTimes(1);

    TM.createTerminal.mockClear();
    terminalsState.set({ terminals: new Map([
      [9, { project, mode: 'terminal', isBasic: false, status: 'ready', name: 'claude', cwd: 'E:\\code\\acme-eng-12\\' }],
    ]) });
    const err = await TicketSessions.launch({ project, connectionId: 'c1', issue: issue() }).catch((e) => e);
    expect(err).toMatchObject({ code: 'SESSION_EXISTS', tabId: 9 });
    expect(err.message).toBe('A session already works in E:/Code/acme-eng-12: claude');
    expect(TM.createTerminal).not.toHaveBeenCalled();
  });
});

describe('from a session\'s Tickets tab', () => {
  const links = [{ ref: 'linear:ENG-12', connectionId: 'c1' }, { ref: 'linear:ENG-13', connectionId: 'c1' }];

  test('a session in no topic makes one, as its pilot, then hands each ticket out', async () => {
    TM.newTopicFromTab.mockImplementation(async (id) => {
      const topic = { id: 'tp-new', name: 'Checkout', color: 'blue' };
      const terminals = new Map(terminalsState.get().terminals);
      terminals.set(id, { ...terminals.get(id), topic, topicRole: 'pilot' });
      terminalsState.set({ terminals });
      return topic;
    });
    const res = await TicketSessions.forTab(() => 1).open(links);
    expect(TM.newTopicFromTab).toHaveBeenCalledWith(1);
    expect(res).toEqual({ opened: 2, failed: [] });
    expect(TM.createTerminal.mock.calls.map(([, o]) => [o.name.split(' ')[0], o.topic.id])).toEqual([['ENG-12', 'tp-new'], ['ENG-13', 'tp-new']]);
  });

  test('the new topic\'s pilot box left unticked: handing tickets out makes the tab its pilot all the same', async () => {
    // The dialog made a topic and no pilot (a pilot is opt-in): opening its
    // tickets' sessions from here is the opting in, as the confirm says.
    TM.newTopicFromTab.mockImplementation(async (id) => {
      const topic = { id: 'tp-new', name: 'Checkout', color: 'blue' };
      const terminals = new Map(terminalsState.get().terminals);
      terminals.set(id, { ...terminals.get(id), topic });
      terminalsState.set({ terminals });
      return topic;
    });
    TM.pilotOf.mockReturnValue(null);
    const res = await TicketSessions.forTab(() => 1).open(links);
    expect(TM.setTopicPilot).toHaveBeenCalledWith(1);
    expect(res).toEqual({ opened: 2, failed: [] });
  });

  test('no name given for the topic: nothing opens', async () => {
    TM.newTopicFromTab.mockResolvedValue(null);
    expect(await TicketSessions.forTab(() => 1).open(links)).toEqual({ opened: 0, failed: [] });
    expect(TM.createTerminal).not.toHaveBeenCalled();
  });

  test('in a topic with no pilot it becomes the pilot; a ticket already worked on is skipped; failures are reported', async () => {
    const topic = { id: 'tp1', name: 'Checkout', color: 'blue' };
    terminalsState.set({ terminals: new Map([
      [1, { project, mode: 'chat', status: 'ready', name: 'Pilot', topic }],
      [2, { project, mode: 'chat', status: 'ready', name: 'ENG-12', topic, ticketRef: 'linear:ENG-12' }],
    ]) });
    api.git.worktreeCreate.mockResolvedValueOnce({ success: false, error: 'fatal: invalid reference' });
    const sessions = TicketSessions.forTab(() => 1);
    expect(sessions.sessionFor('linear:ENG-12')).toBe(2);
    const res = await sessions.open([...links, { ref: 'linear:ENG-14', connectionId: 'c1' }]);
    expect(TM.setTopicPilot).toHaveBeenCalledWith(1);
    expect(res.opened).toBe(1);
    expect(res.failed).toEqual([{ key: 'ENG-13', error: 'fatal: invalid reference' }]);
    expect(TM.createTerminal.mock.calls.map(([, o]) => o.name.split(' ')[0])).toEqual(['ENG-14']);

    sessions.reveal('2');
    expect(TM.revealTab).toHaveBeenCalledWith(2);
  });

  test('a ticket worked on in another topic counts as worked on; asked for it alone, that session is brought forward', async () => {
    const topic = { id: 'tp1', name: 'Checkout', color: 'blue' };
    terminalsState.set({ terminals: new Map([
      [1, { project, mode: 'chat', status: 'ready', name: 'Pilot', topic, topicRole: 'pilot' }],
      [5, { project, mode: 'chat', status: 'ready', name: 'ENG-12', topic: { id: 'tp9', name: 'Elsewhere' }, ticketRef: 'linear:ENG-12' }],
    ]) });
    TM.pilotOf.mockReturnValue(1);
    const sessions = TicketSessions.forTab(() => 1);
    expect(sessions.sessionFor('linear:ENG-12')).toBe(5);

    expect(await sessions.open([links[0]])).toEqual({ opened: 0, failed: [] });
    expect(TM.revealTab).toHaveBeenCalledWith(5);

    // Among several, it is skipped and the others open.
    const res = await sessions.open(links);
    expect(res).toEqual({ opened: 1, failed: [] });
    expect(TM.createTerminal.mock.calls.map(([, o]) => o.name.split(' ')[0])).toEqual(['ENG-13']);
  });
});
