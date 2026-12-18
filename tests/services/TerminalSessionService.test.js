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

const { loadSessionData, setRestoreSettled } = require('../../src/renderer/services/TerminalSessionService');

// The startup restore is over in every test below but the ones about it, which
// load a module of their own.
setRestoreSettled();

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
        ['chat-a', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' }, topicRole: 'pilot', pilotNameLock: true }],
        ['chat-b', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' }, ticketRef: 'linear:ENG-12' }],
        ['chat-c', { project, mode: 'chat', topicRole: 'pilot' }],
        // Stopped piloting: the role and the lock went with it.
        ['chat-d', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' }, topicRole: null, pilotNameLock: null }],
      ]),
      activeTerminal: 'chat-a',
    });
    await service.saveTerminalSessionsImmediate();
    const [pilot, worker, loose, former] = savedFile().projects.p1.tabs;
    expect(pilot.topicRole).toBe('pilot');
    // Whose lock the name is, so Stop piloting after a restart still gives it back.
    expect(pilot.pilotNameLock).toBe(true);
    expect(worker.ticketRef).toBe('linear:ENG-12');
    expect(worker).not.toHaveProperty('topicRole');
    expect(worker).not.toHaveProperty('pilotNameLock');
    expect(loose).not.toHaveProperty('topicRole');
    expect(former).not.toHaveProperty('topicRole');
    expect(former).not.toHaveProperty('pilotNameLock');
  });

  test("what the ticket sessions reported to the pilot, and a ticket session's tracker, are saved, and so are the cards of a tab that stopped piloting", async () => {
    const report = { id: 'r-1', kind: 'report', title: 'Bug', details: 'Here', from: { tabId: 't-12', ticket: 'ENG-12' } };
    terminalsState.set({
      terminals: new Map([
        ['chat-a', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' }, topicRole: 'pilot', pilotReports: [report] }],
        ['chat-b', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' }, ticketRef: 'linear:ENG-12', ticketConnectionId: 'c1', doneReportAt: 1234, reportedAt: 1200, readyPrs: ['https://github.com/o/r/pull/50'] }],
        // Stopped piloting: its cards stay where the user meets them, a restart included.
        ['chat-c', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' }, pilotReports: [report] }],
      ]),
      activeTerminal: 'chat-a',
    });
    await service.saveTerminalSessionsImmediate();
    const [pilot, worker, former] = savedFile().projects.p1.tabs;
    expect(pilot.pilotReports).toEqual([report]);
    expect(worker.ticketConnectionId).toBe('c1');
    expect(worker).not.toHaveProperty('pilotReports');
    expect(former.pilotReports).toEqual([report]);
    // That it reported its work done: the Ground crew reads it after a restart too.
    expect(worker.doneReportAt).toBe(1234);
    expect(worker.reportedAt).toBe(1200);
    expect(worker.readyPrs).toEqual(['https://github.com/o/r/pull/50']);
    expect(pilot).not.toHaveProperty('doneReportAt');
    expect(pilot).not.toHaveProperty('readyPrs');
  });

  test('a session put on hold is saved with its hold, so it still says so after a restart; one not held without the key', async () => {
    const onHold = { kind: 'hold', reason: 'A review reads its worktree', by: 't-pilot', byName: 'Export plan', at: 1234 };
    terminalsState.set({
      terminals: new Map([
        ['chat-a', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' }, onHold }],
        ['chat-b', { project, mode: 'chat', topic: { id: 'topic-1', name: 'Export' }, onHold: null }],
      ]),
      activeTerminal: 'chat-a',
    });
    await service.saveTerminalSessionsImmediate();
    const [held, free] = savedFile().projects.p1.tabs;
    expect(held.onHold).toEqual(onHold);
    expect(free).not.toHaveProperty('onHold');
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
    expect(tmpPath).toMatch(/terminal-sessions\.json\.quit\.tmp$/);
    expect(JSON.parse(json).projects.p1.tabs[0].topic).toEqual({ id: 't', name: 'Export', color: 'blue', collapsed: true });
    expect(nodeFs.renameSync).toHaveBeenCalledWith(tmpPath, tmpPath.replace(/\.quit\.tmp$/, ''));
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

// renderer.js cannot be loaded in jsdom (it boots the whole app), so the two
// pieces of it below are cut out of the shipped source and run against fakes,
// as tests/features/McpTabNavigate.test.js does.
const nodePath = require('path');
const ROOT = nodePath.join(__dirname, '..', '..');
const RENDERER_SRC = require('fs').readFileSync(nodePath.join(ROOT, 'renderer.js'), 'utf8');

describe('quitting the app', () => {
  const service = require('../../src/renderer/services/TerminalSessionService');
  const { terminalsState } = require('../../src/renderer/state/terminals.state');
  const nodeFs = window.electron_nodeModules.fs;
  const project = { id: 'p1', name: 'P', path: '/repo' };

  /** The app-will-quit handler, as renderer.js registers it. */
  function runQuitHandler() {
    const anchor = RENDERER_SRC.indexOf('api.lifecycle.onWillQuit(');
    expect(anchor).toBeGreaterThan(-1);
    const open = RENDERER_SRC.indexOf('{', RENDERER_SRC.indexOf('=>', anchor));
    let depth = 0;
    let close = -1;
    for (let i = open; i < RENDERER_SRC.length; i++) {
      if (RENDERER_SRC[i] === '{') depth++;
      else if (RENDERER_SRC[i] === '}' && --depth === 0) { close = i; break; }
    }
    const handler = new Function('require', 'DashboardService', RENDERER_SRC.slice(open + 1, close));
    const fakeRequire = (p) => (p === './src/renderer' ? { saveAndShutdown: () => {} } : require(nodePath.join(ROOT, p)));
    handler(fakeRequire, { cleanup: () => {} });
  }

  const sessionWrite = () => nodeFs.writeFileSync.mock.calls.find(([p]) => /terminal-sessions\.json\.quit\.tmp$/.test(p));

  beforeEach(() => {
    nodeFs.writeFileSync.mockReset();
    nodeFs.renameSync.mockReset();
    nodeFs.readFileSync.mockReset();
    nodeFs.readFileSync.mockImplementation(() => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); });
    nodeFs.promises.writeFile.mockReset();
    jest.useFakeTimers();
  });

  afterEach(() => jest.useRealTimers());

  test('a tab change still waiting on the 2 s debounce is on disk when the quit handler returns', () => {
    terminalsState.set({
      terminals: new Map([[1, { project, mode: 'chat', name: 'Renamed just before quitting', nameCustom: true }]]),
      activeTerminal: 1,
    });
    service.saveTerminalSessions(); // what a rename, a pin or a new tab does

    runQuitHandler();

    // Synchronously: an awaited write does not outlive the window unloading.
    const write = sessionWrite();
    expect(write).toBeDefined();
    const [tmpPath, json] = write;
    expect(JSON.parse(json).projects.p1.tabs[0].name).toBe('Renamed just before quitting');
    expect(nodeFs.renameSync).toHaveBeenCalledWith(tmpPath, tmpPath.replace(/\.quit\.tmp$/, ''));
    // The pending debounced save is dropped rather than left to run later.
    jest.advanceTimersByTime(5000);
    expect(nodeFs.promises.writeFile).not.toHaveBeenCalled();
  });

  test('nothing is saved before the startup restore is over, so the tabs not restored yet stay on disk', async () => {
    // A module of its own, whose restore has not settled; the state it reads is
    // the shared one, required when it saves.
    let fresh;
    jest.isolateModules(() => {
      fresh = require('../../src/renderer/services/TerminalSessionService');
    });
    // Two of the eight saved tabs are back when the user quits.
    terminalsState.set({ terminals: new Map([[1, { project, mode: 'chat' }], [2, { project, mode: 'chat' }]]), activeTerminal: 1 });

    fresh.saveTerminalSessionsSync();
    await fresh.saveTerminalSessionsImmediate();
    expect(nodeFs.writeFileSync).not.toHaveBeenCalled();
    expect(nodeFs.promises.writeFile).not.toHaveBeenCalled();

    fresh.setRestoreSettled();
    fresh.saveTerminalSessionsSync();
    expect(JSON.parse(sessionWrite()[1]).projects.p1.tabs).toHaveLength(2);
  });

  test('the quit save has a temporary file of its own, so an async save still writing cannot tear it', async () => {
    terminalsState.set({ terminals: new Map([[1, { project, mode: 'terminal' }]]), activeTerminal: 1 });
    await service.saveTerminalSessionsImmediate();
    service.saveTerminalSessionsSync();
    const asyncTmp = nodeFs.promises.writeFile.mock.calls[0][0];
    const syncTmp = sessionWrite()[0];
    expect(asyncTmp).toMatch(/terminal-sessions\.json\.tmp$/);
    expect(syncTmp).not.toBe(asyncTmp);
  });

  test("the quit save keeps another project's explorer state from the file on disk", () => {
    nodeFs.readFileSync.mockReturnValue(JSON.stringify({ version: 1, projects: { p2: { tabs: [], explorer: { expanded: ['src'] } } } }));
    terminalsState.set({ terminals: new Map([[1, { project, mode: 'terminal' }]]), activeTerminal: 1 });

    service.saveTerminalSessionsSync();

    const saved = JSON.parse(sessionWrite()[1]);
    expect(saved.projects.p2.explorer).toEqual({ expanded: ['src'] });
    expect(saved.projects.p1.activeTabIndex).toBe(0);
  });
});

describe('restoring the active tab', () => {
  // One project's turn of the startup restore loop in renderer.js: its tabs,
  // then the one to make active.
  const START = "// restoredIds[i] is the tab saved at tabs[i]: the split layout's indices.";
  const END = '// After the active tab: a restored split focuses its own pane.';
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  const project = { id: 'p1', name: 'P', path: '/repo' };

  async function restore(saved, { missing = [] } = {}) {
    const start = RENDERER_SRC.indexOf(START);
    const end = RENDERER_SRC.indexOf(END, start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const loop = new AsyncFunction(
      'saved', 'project', 'projectId', 'fileExists', 'TerminalManager', 'settingsState', 'terminalsState',
      RENDERER_SRC.slice(start, end) + '\nreturn restoredIds;'
    );
    const terminals = new Map();
    let nextId = 100;
    let index = 0;
    const TerminalManager = {
      createTerminal: jest.fn(async (p, opts) => {
        if (missing.includes(index++)) return null;
        const id = nextId++;
        terminals.set(id, { project: p, cwd: opts.cwd });
        return id;
      }),
      restorePilot: jest.fn(),
      setTabPinned: jest.fn(),
      setActiveTerminal: jest.fn(),
    };
    const restoredIds = await loop(
      saved, project, project.id, async () => true, TerminalManager,
      { get: () => ({ skipPermissions: false }) }, { get: () => ({ terminals }) }
    );
    return { restoredIds, setActiveTerminal: TerminalManager.setActiveTerminal };
  }

  test('the tab that was active comes back active when several tabs share its folder', async () => {
    const { restoredIds, setActiveTerminal } = await restore({
      tabs: [{ cwd: '/repo', mode: 'chat' }, { cwd: '/repo', mode: 'chat' }, { cwd: '/repo', mode: 'chat' }],
      activeCwd: '/repo',
      activeTabIndex: 0,
    });

    expect(setActiveTerminal).toHaveBeenCalledTimes(1);
    expect(setActiveTerminal).toHaveBeenCalledWith(restoredIds[0]);
  });

  test('a file saved without activeTabIndex still finds the tab by its folder', async () => {
    const { restoredIds, setActiveTerminal } = await restore({
      tabs: [{ cwd: '/repo' }, { cwd: '/repo/packages/api' }],
      activeCwd: '/repo/packages/api',
    });

    expect(setActiveTerminal).toHaveBeenCalledWith(restoredIds[1]);
  });

  test('an active tab that did not come back falls back to its folder', async () => {
    const { restoredIds, setActiveTerminal } = await restore({
      tabs: [{ cwd: '/repo' }, { cwd: '/repo/packages/api' }, { cwd: '/repo/packages/api' }],
      activeCwd: '/repo/packages/api',
      activeTabIndex: 1,
    }, { missing: [1] });

    expect(restoredIds[1]).toBeNull();
    expect(setActiveTerminal).toHaveBeenCalledWith(restoredIds[2]);
  });
});
