/**
 * Sessions a session opens join its topic (MCP `terminal_create`).
 *
 * A session asked to relaunch a topic's work opened its tabs outside every
 * group: the MCP server cannot tell which session calls it. The app stamps
 * the calling tab on a chat session's call (PilotGuard), the tool forwards it
 * with the new `name`, `prompt` and `topic`, and the renderer files the new
 * tab in the caller's topic unless told otherwise. Covered here end to end
 * minus the processes: the tool against a real data dir, the renderer step
 * against a fake TerminalManager.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { createTabForMcp } = require('../../src/renderer/features/mcpTabCreate');
const topics = require('../../src/renderer/ui/components/terminal/topics');
const { parseRelayed } = require('../../src/renderer/ui/components/chat/relayedReports');

const project = { id: 'p1', name: 'acme-web', path: '/code/acme' };
const EVALS = { id: 'tp-evals', name: 'Evals', color: 'green' };

/** A TerminalManager stand-in: createTerminal adds a tab, files it in its topic, returns its id. */
function fakeTerminals(entries = []) {
  const terminals = new Map(entries);
  let next = 100;
  const TerminalManager = {
    // The pilot of a topic: the tab marked so, as TerminalManager.pilotOf reads it.
    pilotOf: (topicId) => [...terminals].find(([, td]) => td.topic?.id === topicId && td.topicRole === 'pilot')?.[0] ?? null,
    createTerminal: jest.fn(async (_project, options) => {
      const id = next++;
      const td = { tabId: `tab-${id}`, project: _project, mode: options.mode, name: options.name || _project.name };
      if (options.topic && td.mode !== 'basic') td.topic = topics.normalizeTopic(options.topic);
      terminals.set(id, td);
      return id;
    }),
  };
  const deps = { getProject: (id) => (id === 'p1' ? project : null), TerminalManager, getTerminals: () => terminals, skipPermissionsSetting: () => false };
  return { terminals, TerminalManager, deps };
}

const pilot = () => [1, { tabId: 'tab-pilot', project, mode: 'chat', name: 'Evals', topic: EVALS, topicRole: 'pilot' }];

describe('the topic of a spawned session (topics.topicForSpawn)', () => {
  const terminals = new Map([pilot(), [2, { tabId: 'tab-loose', project, mode: 'chat' }], [3, { tabId: 'tab-r', project, mode: 'chat', topic: { id: 'tp-r', name: 'Review', color: 'red', collapsed: true } }]]);

  test("by default the caller's own; none when the caller is in none or unknown", () => {
    expect(topics.topicForSpawn({ callerTabId: 'tab-pilot' }, terminals)).toEqual(EVALS);
    expect(topics.topicForSpawn({ callerTabId: 'tab-pilot', topic: 'inherit' }, terminals)).toEqual(EVALS);
    expect(topics.topicForSpawn({ callerTabId: 'tab-loose' }, terminals)).toBeNull();
    expect(topics.topicForSpawn({}, terminals)).toBeNull();
    expect(topics.topicForSpawn({ callerTabId: 'tab-gone' }, terminals)).toBeNull();
  });

  test('"none" keeps it out; a name joins the open topic of that name, without its fold, or starts one', () => {
    expect(topics.topicForSpawn({ callerTabId: 'tab-pilot', topic: 'None' }, terminals)).toBeNull();
    expect(topics.topicForSpawn({ callerTabId: 'tab-pilot', topic: 'review' }, terminals)).toEqual({ id: 'tp-r', name: 'Review', color: 'red' });
    const fresh = topics.topicForSpawn({ topic: 'Migration' }, terminals);
    expect(fresh).toMatchObject({ name: 'Migration' });
    expect(fresh.id).toMatch(/^topic-/);
  });
});

describe('the renderer step (features/mcpTabCreate.js)', () => {
  test("a chat session's spawn joins its topic, named, started, in the background", async () => {
    const { deps, TerminalManager } = fakeTerminals([pilot()]);
    const res = await createTabForMcp({ projectId: 'p1', mode: 'chat', name: 'ENG-6595 relaunch', prompt: 'Pick up ENG-6595', callerTabId: 'tab-pilot' }, deps);
    expect(TerminalManager.createTerminal).toHaveBeenCalledWith(project, {
      mode: 'chat', runClaude: true, skipPermissions: false, background: true,
      name: 'ENG-6595 relaunch', nameCustom: true, initialPrompt: expect.any(String), topic: EVALS,
    });
    expect(res).toEqual({ ok: true, tabId: 'tab-100', mode: 'chat', projectId: 'p1', skipPermissions: false, topic: 'Evals' });
  });

  test('its brief is the calling session\'s message, framed with who sent it, never the user\'s', async () => {
    const { deps, TerminalManager } = fakeTerminals([pilot(), [2, { tabId: 'tab-loose', project, mode: 'chat', name: 'Loose' }]]);
    const briefOf = () => TerminalManager.createTerminal.mock.calls.at(-1)[1].initialPrompt;

    // From the pilot of the topic it joins.
    await createTabForMcp({ projectId: 'p1', mode: 'chat', prompt: 'Pick up ENG-6595', callerTabId: 'tab-pilot' }, deps);
    expect(briefOf()).toBe('<session-message sender="pilot" from="Evals" tab="tab-pilot">\nPick up ENG-6595\n</session-message>');
    expect(parseRelayed(briefOf())).toEqual([{ kind: 'message', sender: 'pilot', from: 'Evals', title: '', body: 'Pick up ENG-6595' }]);

    // From a session that pilots nothing, and from one the app cannot name.
    await createTabForMcp({ projectId: 'p1', mode: 'chat', prompt: 'Have a look', callerTabId: 'tab-loose' }, deps);
    expect(parseRelayed(briefOf())[0]).toMatchObject({ sender: 'session', from: 'Loose' });
    await createTabForMcp({ projectId: 'p1', mode: 'chat', prompt: 'Have a look' }, deps);
    expect(briefOf()).toBe('<session-message sender="session">\nHave a look\n</session-message>');

    // A command stays a command, and a terminal gets its prompt as typed.
    await createTabForMcp({ projectId: 'p1', mode: 'chat', prompt: '/compact', callerTabId: 'tab-pilot' }, deps);
    expect(briefOf()).toBe('/compact');
    await createTabForMcp({ projectId: 'p1', mode: 'terminal', prompt: 'npm test', callerTabId: 'tab-pilot' }, deps);
    expect(briefOf()).toBe('npm test');
  });

  test('outside a topic it is filed nowhere, and says why when the caller was unknown', async () => {
    const { deps, TerminalManager } = fakeTerminals([pilot()]);
    const res = await createTabForMcp({ projectId: 'p1', mode: 'chat' }, deps);
    expect(TerminalManager.createTerminal.mock.calls[0][1]).not.toHaveProperty('topic');
    expect(res.topic).toBeNull();
    expect(res.topicNote).toMatch(/only a chat session/);

    const none = await createTabForMcp({ projectId: 'p1', mode: 'chat', callerTabId: 'tab-pilot', topic: 'none' }, deps);
    expect(none.topic).toBeNull();
    expect(none).not.toHaveProperty('topicNote');
  });

  test('an unknown project is refused before anything opens', async () => {
    const { deps, TerminalManager } = fakeTerminals();
    expect(await createTabForMcp({ projectId: 'nope' }, deps)).toEqual({ ok: false, error: 'Project not found: nope' });
    expect(TerminalManager.createTerminal).not.toHaveBeenCalled();
  });
});

describe('the MCP tool (resources/mcp-servers/tools/terminal.js)', () => {
  let dataDir;
  let terminal;
  const triggerDir = () => path.join(dataDir, 'tabs', 'triggers');

  async function answerNextTrigger(payload) {
    for (let i = 0; i < 100; i++) {
      const [file] = fs.existsSync(triggerDir()) ? fs.readdirSync(triggerDir()) : [];
      if (file) {
        const trigger = JSON.parse(fs.readFileSync(path.join(triggerDir(), file), 'utf8'));
        const respDir = path.join(dataDir, 'tabs', 'responses');
        fs.mkdirSync(respDir, { recursive: true });
        fs.writeFileSync(path.join(respDir, `${trigger.requestId}.json`), JSON.stringify(payload));
        return trigger;
      }
      await new Promise(r => setTimeout(r, 20));
    }
    throw new Error('the tool never wrote a trigger');
  }

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-mcp-create-'));
    fs.writeFileSync(path.join(dataDir, 'projects.json'), JSON.stringify({ projects: [project], folders: [], rootOrder: ['p1'] }));
    process.env.CT_DATA_DIR = dataDir;
    jest.resetModules();
    terminal = require('../../resources/mcp-servers/tools/terminal.js');
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  test('it offers name, prompt and topic, and never asks the model for the caller', () => {
    const props = terminal.tools.find(t => t.name === 'terminal_create').inputSchema.properties;
    expect(Object.keys(props)).toEqual(expect.arrayContaining(['name', 'prompt', 'topic', 'ticket']));
    expect(props).not.toHaveProperty('callerTabId');
  });

  test('it forwards them with the stamped caller, and says which topic the tab joined', async () => {
    const call = terminal.handle('terminal_create', { project: 'acme-web', mode: 'chat', name: 'Relaunch', prompt: 'Go', topic: 'inherit', ticket: 'ENG-312', callerTabId: 'tab-pilot' });
    const trigger = await answerNextTrigger({ ok: true, tabId: 'tab-9', mode: 'chat', topic: 'Evals', ticket: 'ENG-312' });
    expect(trigger).toMatchObject({ action: 'create', projectId: 'p1', mode: 'chat', name: 'Relaunch', prompt: 'Go', topic: 'inherit', ticket: 'ENG-312', callerTabId: 'tab-pilot' });
    const res = await call;
    expect(JSON.parse(res.content[0].text)).toMatchObject({ tabId: 'tab-9', topic: 'Evals', ticket: 'ENG-312' });
  });
});

describe('the first message to a tab just opened (tabs.js tab_send)', () => {
  let dataDir;
  let tabs;
  const snapshotFile = () => path.join(dataDir, 'tabs.json');
  const writeSnapshot = (openTabs, closed = []) => fs.writeFileSync(snapshotFile(), JSON.stringify({ updatedAt: Date.now(), tabs: openTabs, closed }));
  const triggerDir = () => path.join(dataDir, 'tabs', 'triggers');

  async function answerNextTrigger(payload) {
    for (let i = 0; i < 200; i++) {
      const [file] = fs.existsSync(triggerDir()) ? fs.readdirSync(triggerDir()) : [];
      if (file) {
        const trigger = JSON.parse(fs.readFileSync(path.join(triggerDir(), file), 'utf8'));
        const respDir = path.join(dataDir, 'tabs', 'responses');
        fs.mkdirSync(respDir, { recursive: true });
        fs.writeFileSync(path.join(respDir, `${trigger.requestId}.json`), JSON.stringify(payload));
        return trigger;
      }
      await new Promise(r => setTimeout(r, 20));
    }
    throw new Error('the tool never wrote a trigger');
  }

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-tab-send-'));
    process.env.CT_DATA_DIR = dataDir;
    jest.resetModules();
    tabs = require('../../resources/mcp-servers/tools/tabs.js');
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  test('is sent once the snapshot lists the tab, instead of "Tab not found"', async () => {
    // The pilot sends its brief before the app rewrote tabs.json.
    writeSnapshot([]);
    const sending = tabs.handle('tab_send', { tabId: 'tab-new', content: 'Relaunch the nightly evals' });
    await new Promise(r => setTimeout(r, 400));
    writeSnapshot([{ tabId: 'tab-new', mode: 'chat', status: 'idle' }]);
    const trigger = await answerNextTrigger({ ok: true, mode: 'chat' });
    expect(trigger).toMatchObject({ action: 'send', tabId: 'tab-new', content: 'Relaunch the nightly evals' });
    const res = await sending;
    expect(res.isError).toBeUndefined();
    expect(res.content[0].text).toContain('Sent to tab tab-new');
  });

  test('a tab closed meanwhile is answered at once, without waiting', async () => {
    writeSnapshot([], [{ tabId: 'tab-gone', closedBy: 'user', closedAt: new Date().toISOString() }]);
    const started = Date.now();
    const res = await tabs.handle('tab_send', { tabId: 'tab-gone', content: 'x' });
    expect(res.isError).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('a session a pilot opens for a ticket has the ticket linked', () => {
  const issue = { ref: 'linear:ENG-312', key: 'ENG-312', title: 'Canary pin' };
  const trackers = (found = { 'conn-b': issue }) => ({
    connections: jest.fn(async () => ({ ok: true, connections: [{ id: 'conn-a', available: true }, { id: 'conn-b', available: true }] })),
    getIssue: jest.fn(async (connectionId, key) => (found[connectionId] && found[connectionId].key === key ? { ok: true, issue: found[connectionId] } : { ok: false })),
  });

  test('the key passed: looked up in the trackers, linked at creation, the tab a ticket session', async () => {
    const { deps, TerminalManager } = fakeTerminals([pilot()]);
    const issueTrackers = trackers();
    const updateTerminal = jest.fn();
    const res = await createTabForMcp({ projectId: 'p1', mode: 'chat', name: 'Canary pin', ticket: 'eng-312', callerTabId: 'tab-pilot' }, { ...deps, issueTrackers, updateTerminal });
    expect(TerminalManager.createTerminal).toHaveBeenCalledWith(project, expect.objectContaining({ initialTickets: [{ ref: 'linear:ENG-312', connectionId: 'conn-b', title: 'Canary pin' }] }));
    expect(updateTerminal).toHaveBeenCalledWith(100, { ticketRef: 'linear:ENG-312', ticketConnectionId: 'conn-b' });
    expect(res).toMatchObject({ ok: true, ticket: 'ENG-312', topic: 'Evals' });
  });

  test("without a key, the one the tab's name starts with; the caller's own tracker first", async () => {
    const { deps, TerminalManager } = fakeTerminals([[1, { ...pilot()[1], ticketConnectionId: 'conn-b' }]]);
    const issueTrackers = trackers();
    await createTabForMcp({ projectId: 'p1', mode: 'chat', name: 'ENG-312 Canary pin', callerTabId: 'tab-pilot' }, { ...deps, issueTrackers, updateTerminal: jest.fn() });
    expect(issueTrackers.getIssue.mock.calls[0]).toEqual(['conn-b', 'ENG-312']);
    expect(TerminalManager.createTerminal.mock.calls[0][1].initialTickets[0].ref).toBe('linear:ENG-312');
  });

  test('a key not found: opened all the same, and said; a name with no key, or a plain terminal: nothing to link', async () => {
    const { deps, TerminalManager } = fakeTerminals([pilot()]);
    const issueTrackers = trackers({});
    const res = await createTabForMcp({ projectId: 'p1', mode: 'chat', ticket: 'ENG-999', callerTabId: 'tab-pilot' }, { ...deps, issueTrackers, updateTerminal: jest.fn() });
    expect(res.ok).toBe(true);
    expect(res.ticket).toBeUndefined();
    expect(res.ticketNote).toMatch(/ENG-999 was not found/);
    expect(TerminalManager.createTerminal.mock.calls[0][1].initialTickets).toBeUndefined();
    await createTabForMcp({ projectId: 'p1', mode: 'chat', name: 'Release notes' }, { ...deps, issueTrackers });
    await createTabForMcp({ projectId: 'p1', mode: 'terminal', name: 'ENG-312 server' }, { ...deps, issueTrackers });
    expect(issueTrackers.getIssue).toHaveBeenCalledTimes(2); // only for ENG-999, in both trackers
  });

  test('no tracker connected: opened all the same, and the note says no tracker is connected rather than "not found"', async () => {
    const { deps, TerminalManager } = fakeTerminals([pilot()]);
    const issueTrackers = {
      // One whose adapter this build lacks counts as none, as on every other surface.
      connections: jest.fn(async () => ({ ok: true, connections: [{ id: 'conn-x', available: false }] })),
      getIssue: jest.fn(async () => ({ ok: false, code: 'NOT_FOUND' })),
    };
    const res = await createTabForMcp({ projectId: 'p1', mode: 'chat', ticket: 'ENG-142', callerTabId: 'tab-pilot' }, { ...deps, issueTrackers, updateTerminal: jest.fn() });
    expect(res.ok).toBe(true);
    expect(res.ticket).toBeUndefined();
    expect(res.ticketNote).toMatch(/No ticket tracker is connected/);
    expect(res.ticketNote).toMatch(/ENG-142/);
    expect(res.ticketNote).not.toMatch(/not found/);
    expect(issueTrackers.getIssue).not.toHaveBeenCalled();
    expect(TerminalManager.createTerminal.mock.calls[0][1].initialTickets).toBeUndefined();
  });

  test('the list of trackers unreadable: the note does not claim none is connected', async () => {
    const { deps } = fakeTerminals([pilot()]);
    const issueTrackers = { connections: jest.fn(async () => { throw new Error('EBUSY'); }), getIssue: jest.fn() };
    const res = await createTabForMcp({ projectId: 'p1', mode: 'chat', ticket: 'ENG-142' }, { ...deps, issueTrackers });
    expect(res.ticketNote).toMatch(/ENG-142 was not found/);
  });

  test('a tracker that never answers does not hold the tab back past the timeout', async () => {
    jest.useFakeTimers();
    try {
      const { ticketFor } = require('../../src/renderer/features/mcpTabCreate');
      const issueTrackers = trackers();
      issueTrackers.getIssue.mockImplementation(() => new Promise(() => {}));
      const pending = ticketFor({ ticket: 'ENG-312' }, null, issueTrackers, { timeoutMs: 5000 });
      await jest.advanceTimersByTimeAsync(5000);
      const res = await pending;
      expect(res).toMatchObject({ link: null, key: 'ENG-312' });
      expect(res.note).toMatch(/did not answer within 5 s\. The session was opened without it\./);
      // A key only read off the name is not worth a note, late or not.
      const named = ticketFor({ name: 'ENG-312 Canary pin' }, null, issueTrackers, { timeoutMs: 5000 });
      await jest.advanceTimersByTimeAsync(5000);
      expect((await named).note).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test('a plain terminal told to link a ticket says it did not; one only named like a ticket says nothing', async () => {
    const { deps } = fakeTerminals([pilot()]);
    const issueTrackers = trackers();
    const res = await createTabForMcp({ projectId: 'p1', mode: 'terminal', ticket: 'eng-312' }, { ...deps, issueTrackers });
    expect(res.ok).toBe(true);
    expect(res.ticket).toBeUndefined();
    expect(res.ticketNote).toMatch(/only linked to a Claude session \(mode "chat"\).*ENG-312/);
    const named = await createTabForMcp({ projectId: 'p1', mode: 'terminal', name: 'ENG-312 server' }, { ...deps, issueTrackers });
    expect(named.ticketNote).toBeUndefined();
    expect(issueTrackers.getIssue).not.toHaveBeenCalled();
  });
});
