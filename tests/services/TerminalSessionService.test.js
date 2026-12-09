/**
 * Restoring terminal sessions must not bring a CLI failure back as a tab title.
 *
 * Before the naming guard, a lapsed login was persisted as the tab's own name,
 * so the tab came back called "Not logged in · Please run /login" on every
 * launch — the guard stops new ones, it cannot undo the ones already on disk.
 *
 * Nor may it resume a tab on ChatService's handle, which names no transcript.
 */

jest.mock('../../src/renderer/state/settings.state', () => ({
  getSetting: () => true, // restoreTerminalSessions
}));

const { loadSessionData } = require('../../src/renderer/services/TerminalSessionService');

const readFile = window.electron_nodeModules.fs.promises.readFile;

const onDisk = (projects) =>
  readFile.mockResolvedValue(JSON.stringify({ version: 1, projects }));

beforeEach(() => {
  readFile.mockReset();
});

describe('loadSessionData name healing', () => {
  test('clears a generated name that is really a CLI failure', async () => {
    onDisk({
      p1: {
        tabs: [
          { cwd: '/repo', mode: 'chat', name: 'Not logged in · Please run /login', nameCustom: false },
          { cwd: '/repo', mode: 'chat', name: 'Refonte left menu', nameCustom: false },
        ],
      },
    });

    const data = await loadSessionData();

    // Cleared, not deleted — restore falls back to the project name.
    expect(data.projects.p1.tabs[0].name).toBeNull();
    expect(data.projects.p1.tabs[1].name).toBe('Refonte left menu');
  });

  test('keeps a name the user typed, whatever it says', async () => {
    onDisk({
      p1: {
        tabs: [{ cwd: '/repo', name: 'Not logged in · Please run /login', nameCustom: true }],
      },
    });

    const data = await loadSessionData();

    expect(data.projects.p1.tabs[0].name).toBe('Not logged in · Please run /login');
  });

  test('heals every project and tolerates one with no tabs', async () => {
    onDisk({
      p1: { tabs: [{ name: 'API Error: 401 Invalid API key · Please run /login', nameCustom: false }] },
      p2: { tabs: [{ name: 'Credit balance is too low', nameCustom: false }] },
      p3: {},
    });

    const data = await loadSessionData();

    expect(data.projects.p1.tabs[0].name).toBeNull();
    expect(data.projects.p2.tabs[0].name).toBeNull();
    expect(data.projects.p3.tabs).toBeUndefined();
  });

  test('returns null when there is nothing saved', async () => {
    readFile.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));

    expect(await loadSessionData()).toBeNull();
  });
});

describe('loadSessionData drops ChatService handles', () => {
  // A handle names no transcript: resuming it fails with "no conversation
  // found" on every restart, and the tab opens empty until the user closes it.
  test('a tab saved under a handle restores as a new conversation, keeping its name', async () => {
    onDisk({
      p1: {
        tabs: [
          { cwd: '/repo', mode: 'chat', claudeSessionId: 'chat-1793613128112-bylaf5', name: 'Design Ripple', nameCustom: true },
          { cwd: '/repo', mode: 'chat', claudeSessionId: '1612b7f8-fc55-4c2e-9a51-3f0e2d1c7b44', name: 'Sandbox startup' },
          { cwd: '/repo', mode: 'chat', claudeSessionId: null },
        ],
      },
    });

    const [handle, cli, none] = (await loadSessionData()).projects.p1.tabs;

    expect(handle.claudeSessionId).toBeNull();
    expect(handle.name).toBe('Design Ripple');
    expect(handle.nameCustom).toBe(true);
    expect(cli.claudeSessionId).toBe('1612b7f8-fc55-4c2e-9a51-3f0e2d1c7b44');
    expect(none.claudeSessionId).toBeNull();
  });
});

describe('isChatServiceHandle', () => {
  const { isChatServiceHandle } = require('../../src/renderer/services/TerminalSessionService');

  test('tells ChatService handles from CLI ids', () => {
    expect(isChatServiceHandle('chat-1793613128112-bylaf5')).toBe(true);
    expect(isChatServiceHandle('1612b7f8-fc55-4c2e-9a51-3f0e2d1c7b44')).toBe(false);
    expect(isChatServiceHandle(null)).toBe(false);
    expect(isChatServiceHandle(undefined)).toBe(false);
  });
});

describe('saving a split layout', () => {
  const service = require('../../src/renderer/services/TerminalSessionService');
  const { terminalsState } = require('../../src/renderer/state/terminals.state');
  const writeFile = window.electron_nodeModules.fs.promises.writeFile;

  const project = { id: 'p1', name: 'P', path: '/repo' };
  const savedFile = () => JSON.parse(writeFile.mock.calls[writeFile.mock.calls.length - 1][1]);

  beforeEach(() => {
    writeFile.mockReset();
    readFile.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
  });

  afterEach(() => service.setSplitLayoutProvider(null));

  test('indices are computed from the tab ids at save time, so an earlier close cannot shift them', async () => {
    const terminals = new Map([
      [10, { project, mode: 'terminal' }],
      ['chat-a', { project, mode: 'chat' }],
      ['file-1', { project, type: 'file' }], // never saved
      [40, { project, mode: 'terminal' }],
    ]);
    terminalsState.set({ terminals, activeTerminal: 40 });
    service.setSplitLayoutProvider((pid, indexOf) => ({ chat: indexOf('chat-a'), last: indexOf(40), file: indexOf('file-1') }));

    await service.saveTerminalSessionsImmediate();
    expect(savedFile().projects.p1.split).toEqual({ chat: 1, last: 2, file: -1 });

    terminals.delete(10);
    terminalsState.set({ terminals, activeTerminal: 40 });
    await service.saveTerminalSessionsImmediate();
    expect(savedFile().projects.p1.split).toEqual({ chat: 0, last: 1, file: -1 });
    expect(savedFile().projects.p1.tabs).toHaveLength(2);
  });

  test('no layout, no split entry', async () => {
    terminalsState.set({ terminals: new Map([[1, { project, mode: 'terminal' }]]), activeTerminal: 1 });
    service.setSplitLayoutProvider(() => null);
    await service.saveTerminalSessionsImmediate();
    expect(savedFile().projects.p1).not.toHaveProperty('split');
  });

  test('a remote project not opened yet keeps the layout it was saved with', async () => {
    terminalsState.set({ terminals: new Map(), activeTerminal: null });
    const split = { root: { dir: 'row', ratio: 0.5, a: { tab: 0 }, b: { tab: 1 } }, focused: 1 };
    service.stashRemoteTabs('remote-1', { tabs: [{ cwd: 'ssh-remote://h/a' }, { cwd: 'ssh-remote://h/a' }], activeCwd: null, split });
    await service.saveTerminalSessionsImmediate();
    expect(savedFile().projects['remote-1'].split).toEqual(split);
    expect(service.takeRemoteTabs('remote-1').split).toEqual(split);
  });
});

describe('saving a tab topic', () => {
  // A topic lives on its tabs and nowhere else, so this file is what carries it
  // across a restart: a tab restored without it would end the topic.
  const service = require('../../src/renderer/services/TerminalSessionService');
  const { terminalsState } = require('../../src/renderer/state/terminals.state');
  const writeFile = window.electron_nodeModules.fs.promises.writeFile;

  const project = { id: 'p1', name: 'P', path: '/repo' };
  const savedFile = () => JSON.parse(writeFile.mock.calls[writeFile.mock.calls.length - 1][1]);

  beforeEach(() => {
    writeFile.mockReset();
    readFile.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
  });

  test('a tab in a topic is saved with it, a tab outside one without the key', async () => {
    terminalsState.set({
      terminals: new Map([
        ['chat-a', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' } }],
        [2, { project, mode: 'terminal' }],
      ]),
      activeTerminal: 2,
    });
    await service.saveTerminalSessionsImmediate();
    const [inTopic, outside] = savedFile().projects.p1.tabs;
    expect(inTopic.topic).toEqual({ id: 'topic-1', name: 'Export' });
    expect(outside).not.toHaveProperty('topic');
  });

  test("the pilot's role and a ticket session's ticket are saved; a role outside a topic is not", async () => {
    terminalsState.set({
      terminals: new Map([
        ['chat-a', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' }, topicRole: 'pilot' }],
        ['chat-b', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' }, ticketRef: 'linear:ENG-12' }],
        ['chat-c', { project, mode: 'chat', topicRole: 'pilot' }],
      ]),
      activeTerminal: 'chat-a',
    });
    await service.saveTerminalSessionsImmediate();
    const [pilot, worker, loose] = savedFile().projects.p1.tabs;
    expect(pilot.topicRole).toBe('pilot');
    expect(worker.ticketRef).toBe('linear:ENG-12');
    expect(worker).not.toHaveProperty('topicRole');
    expect(loose).not.toHaveProperty('topicRole');
  });

  test("what the ticket sessions reported to the pilot, and a ticket session's tracker, are saved; reports on a non-pilot are not", async () => {
    const report = { id: 'r-1', kind: 'report', title: 'Bug', details: 'Here', from: { tabId: 't-12', ticket: 'ENG-12' } };
    terminalsState.set({
      terminals: new Map([
        ['chat-a', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' }, topicRole: 'pilot', pilotReports: [report] }],
        ['chat-b', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' }, ticketRef: 'linear:ENG-12', ticketConnectionId: 'c1', pilotReports: [report], doneReportAt: 1234 }],
      ]),
      activeTerminal: 'chat-a',
    });
    await service.saveTerminalSessionsImmediate();
    const [pilot, worker] = savedFile().projects.p1.tabs;
    expect(pilot.pilotReports).toEqual([report]);
    expect(worker.ticketConnectionId).toBe('c1');
    expect(worker).not.toHaveProperty('pilotReports');
    // That it reported its work done: the Ground crew reads it after a restart too.
    expect(worker.doneReportAt).toBe(1234);
    expect(pilot).not.toHaveProperty('doneReportAt');
  });
});

describe('saving synchronously when the app quits', () => {
  // The debounced save never fires once the app quits, and an awaited write is
  // cut by the window unloading: the quit save writes in one synchronous step.
  const service = require('../../src/renderer/services/TerminalSessionService');
  const { terminalsState } = require('../../src/renderer/state/terminals.state');
  const nodeFs = window.electron_nodeModules.fs;
  const project = { id: 'p1', name: 'P', path: '/repo' };

  beforeEach(() => {
    nodeFs.writeFileSync.mockReset();
    nodeFs.renameSync.mockReset();
    nodeFs.readFileSync.mockReset();
    nodeFs.promises.writeFile.mockReset();
  });

  test('writes the tabs as they are, fold included, through a temp file', () => {
    nodeFs.readFileSync.mockImplementation(() => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); });
    terminalsState.set({
      terminals: new Map([['chat-a', { project, mode: 'chat', topic: { id: 't', name: 'Export', color: 'blue', collapsed: true } }]]),
      activeTerminal: null,
    });
    service.saveTerminalSessionsSync();

    expect(nodeFs.promises.writeFile).not.toHaveBeenCalled();
    const [tmpPath, json] = nodeFs.writeFileSync.mock.calls[0];
    expect(tmpPath).toMatch(/terminal-sessions\.json\.tmp$/);
    expect(JSON.parse(json).projects.p1.tabs[0].topic).toEqual({ id: 't', name: 'Export', color: 'blue', collapsed: true });
    expect(nodeFs.renameSync).toHaveBeenCalledWith(tmpPath, tmpPath.replace(/\.tmp$/, ''));
  });

  test("keeps another project's explorer state from the file on disk", () => {
    nodeFs.readFileSync.mockReturnValue(JSON.stringify({ version: 1, projects: { p2: { tabs: [], explorer: { expanded: ['src'] } } } }));
    terminalsState.set({ terminals: new Map([[1, { project, mode: 'terminal' }]]), activeTerminal: 1 });
    service.saveTerminalSessionsSync();
    const saved = JSON.parse(nodeFs.writeFileSync.mock.calls[0][1]);
    expect(saved.projects.p2.explorer).toEqual({ expanded: ['src'] });
    expect(saved.projects.p1.activeTabIndex).toBe(0);
  });
});
