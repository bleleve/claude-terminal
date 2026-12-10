/** @jest-environment node */
/**
 * A tab's chat session carries the pilot guard's hooks (main/services/PilotGuard.js),
 * and ChatService asks the renderer whether the tab is a ticket session with a
 * pilot only when a hook needs to know. The SDK is mocked; the guard is real.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const SERVICES_DIR = path.resolve(__dirname, '../../src/main/services');
const SOURCE = fs.readFileSync(path.join(SERVICES_DIR, 'ChatService.js'), 'utf8');

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-pilot-guard-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function load() {
  const module = { exports: {} };
  const stream = {
    [Symbol.asyncIterator]() { return { next: () => new Promise(() => {}), return: async () => ({ done: true }) }; },
    initializationResult: () => Promise.resolve({ models: [] }),
    interrupt() {},
    close() {},
  };
  const query = jest.fn(() => stream);
  const mocks = {
    electron: { app: { isPackaged: false, getAppPath: () => '/mock/app' }, BrowserWindow: { getAllWindows: () => [] } },
    './ModelCatalogService': { setFetcher() {}, setCliVersion() {}, ingestInitResult() {} },
    './AccountManager': { accountEnv: jest.fn(async () => null), listAccounts: jest.fn(async () => ({ accounts: [] })) },
    './ChromeBridgeService': { getSessionConfig: () => null },
    './RemoteControlService': { onSessionClosed() {} },
    './CostService': { noteSessionAccount() {} },
    '../utils/sdkCli': { getSdkCliPath: () => '/fake/claude', getSdkCliVersion: () => null },
    '../utils/paths': { settingsFile: path.join(dir, 'settings.json') },
  };
  const ctx = {
    module, exports: module.exports,
    require: (name) => {
      if (name in mocks) return mocks[name];
      if (name.startsWith('.')) return require(path.resolve(SERVICES_DIR, name));
      return require(name);
    },
    process: { env: { PATH: '/bin', HOME: '/home/local' }, platform: process.platform, on() {}, removeListener() {} },
    AbortController, console: { ...console, error() {}, warn() {}, log() {} },
    setTimeout, clearTimeout, setImmediate, Buffer,
  };
  vm.runInNewContext(
    `${SOURCE}\nmodule.exports.__inject = (sdk) => { sdkPromise = Promise.resolve(sdk); resolvedRuntime = { executable: 'node', pathDir: null }; };`,
    ctx, { filename: 'ChatService.js' }
  );
  module.exports.__inject({ query });
  const service = module.exports;
  const sent = [];
  service._send = (channel, data) => sent.push({ channel, data });
  service._emitEvent = () => {};
  service._emitLifecycle = () => {};
  service.mainWindow = { isDestroyed: () => false };
  return { service, query, sent };
}

test('a tab\'s session gets the hook, on MCP tools only; a session without a tab does not', async () => {
  const { service, query } = load();
  await service.startSession({ cwd: dir, prompt: 'hi', sessionId: 's1', tabId: 't-12' });
  const { hooks } = query.mock.calls[0][0].options;
  expect(hooks.PreToolUse[0].matcher).toBe('mcp__.*');
  expect(hooks).not.toHaveProperty('PostToolUse');

  await service.startSession({ cwd: dir, prompt: 'hi', sessionId: 's2' });
  expect(query.mock.calls[1][0].options).not.toHaveProperty('hooks');
});

test('a report: the renderer is asked about the tab, then handed the report', async () => {
  const { service, query, sent } = load();
  await service.startSession({ cwd: dir, prompt: 'hi', sessionId: 's1', tabId: 't-12' });
  const pre = query.mock.calls[0][0].options.hooks.PreToolUse[0].hooks[0];

  const pending = pre({ tool_name: 'mcp__claude-terminal__pilot_report', tool_input: { title: 'Bug', details: 'Here' }, session_id: 'cli-1' });
  await new Promise((r) => setImmediate(r));
  const query1 = sent.find((e) => e.channel === 'chat-pilot-child-query');
  expect(query1.data.tabId).toBe('t-12');
  expect(service.resolveChildQuery(query1.data.requestId, { ticket: 'ENG-12', pilot: 'Checkout plan' })).toBe(true);

  const res = await pending;
  expect(res.hookSpecificOutput).toMatchObject({ permissionDecision: 'allow', updatedInput: { delivered: true, pilot: 'Checkout plan' } });
  expect(sent.find((e) => e.channel === 'chat-pilot-report').data).toEqual({ tabId: 't-12', report: { kind: 'report', title: 'Bug', details: 'Here' } });
  // Answered once: a late second answer finds nothing waiting.
  expect(service.resolveChildQuery(query1.data.requestId, null)).toBe(false);
});

test('a renderer that does not answer, or no window: the tab is not a child', async () => {
  const { service } = load();
  expect(await service._askChild('t-12', { timeoutMs: 10 })).toBeNull();
  service.mainWindow = null;
  expect(await service._askChild('t-12')).toBeNull();
});

test('a member of the topic the pilot did not start from a ticket is answered too, as no ticket session', async () => {
  const { service, sent } = load();
  const pending = service._askChild('t-relaunched');
  await new Promise((r) => setImmediate(r));
  const q = sent.find((e) => e.channel === 'chat-pilot-child-query');
  service.resolveChildQuery(q.data.requestId, { ticket: '', pilot: 'Checkout plan', ticketSession: false });
  expect(await pending).toEqual({ ticket: '', pilot: 'Checkout plan', ticketSession: false });
});

test('a report naming a topic: the name goes to the renderer with the question', async () => {
  const { service, sent } = load();
  const pending = service._askChild('t-loose', { topic: 'Switch Desktop' });
  await new Promise((r) => setImmediate(r));
  const q = sent.find((e) => e.channel === 'chat-pilot-child-query');
  expect(q.data).toMatchObject({ tabId: 't-loose', topic: 'Switch Desktop' });
  service.resolveChildQuery(q.data.requestId, null);
  expect(await pending).toBeNull();
});

test('a question sent through the pilot: the tab\'s own AskUserQuestion is refused, and its prose wait left alone, until a message reaches the session', async () => {
  const { service, query, sent } = load();
  await service.startSession({ cwd: dir, prompt: 'hi', sessionId: 's1', tabId: 't-12' });
  const { hooks } = query.mock.calls[0][0].options;
  const pre = hooks.PreToolUse[0].hooks[0];
  const ask = hooks.PreToolUse.find((m) => m.matcher === 'AskUserQuestion').hooks[0];
  const stop = hooks.Stop[0].hooks[0];
  const CHILD = { ticket: 'ENG-12', pilot: 'Checkout plan' };
  // Each hook that needs the tab's topic asks the renderer: answer it.
  const answered = async (promise) => {
    await new Promise((r) => setImmediate(r));
    const q = sent.filter((e) => e.channel === 'chat-pilot-child-query').pop();
    service.resolveChildQuery(q.data.requestId, CHILD);
    return promise;
  };
  const WAIT = { stop_hook_active: false, last_assistant_message: 'On part sur le découpage ?' };
  const ASK = { tool_name: 'AskUserQuestion', tool_input: { questions: [] } };

  await answered(pre({ tool_name: 'mcp__claude-terminal__pilot_report', tool_input: { title: 'Split the export change?', details: 'Recommended: split.', question: true } }));
  expect(sent.find((e) => e.channel === 'chat-pilot-report').data.report.kind).toBe('question');
  expect((await answered(ask(ASK))).hookSpecificOutput.permissionDecision).toBe('deny');
  expect(await stop(WAIT)).toEqual({});

  // The pilot relays the user's answer: the session waits on nobody, so
  // neither hook needs to ask the renderer anything.
  service.sendMessage('s1', 'Pilot: the user chose the split.');
  const queries = sent.filter((e) => e.channel === 'chat-pilot-child-query').length;
  expect(await stop(WAIT)).toMatchObject({ decision: 'block' });
  expect(await ask(ASK)).toEqual({});
  expect(sent.filter((e) => e.channel === 'chat-pilot-child-query')).toHaveLength(queries);
});

describe('a tab session waits on the user through a tool (UserWaitGuard)', () => {
  test('its hooks add the Stop check and the request_user_action prompt, its system prompt says why', async () => {
    const { service, query } = load();
    await service.startSession({ cwd: dir, prompt: 'hi', sessionId: 's1', tabId: 't-12' });
    const { hooks, systemPrompt } = query.mock.calls[0][0].options;
    // PilotGuard (MCP tools, then AskUserQuestion), UserWaitGuard, then SessionWaitGuard (with its own Stop check).
    expect(hooks.PreToolUse.map((m) => m.matcher)).toEqual(['mcp__.*', 'AskUserQuestion', 'mcp__.*', 'mcp__.*']);
    expect(hooks.Stop).toHaveLength(2);
    expect(systemPrompt).toMatchObject({ type: 'preset', preset: 'claude_code' });
    expect(systemPrompt.append).toMatch(/request_user_action/);

    // A session without a tab has nobody to wait on: neither.
    await service.startSession({ cwd: dir, prompt: 'hi', sessionId: 's2' });
    expect(query.mock.calls[1][0].options.systemPrompt).toEqual({ type: 'preset', preset: 'claude_code' });
  });

  test("a tab's own system prompt keeps its text, the instruction comes after it", async () => {
    const { service, query } = load();
    await service.startSession({ cwd: dir, prompt: 'hi', sessionId: 's1', tabId: 't-12', systemPrompt: { type: 'preset', preset: 'claude_code', append: 'Project rules.' } });
    expect(query.mock.calls[0][0].options.systemPrompt.append).toMatch(/^Project rules\.\n\n# Waiting on the user/);
  });

  test('request_user_action is never auto-approved and never times out', async () => {
    const { service, sent } = load();
    service.sessions.set('s1', { alwaysAllow: true });
    jest.useFakeTimers();
    try {
      const pending = service._handlePermission('s1', 'mcp__claude-terminal__request_user_action', { title: 'Create a key', shown: true }, {});
      // alwaysAllow answers ordinary tools on the spot; this one reaches the user.
      const request = sent.find((e) => e.channel === 'chat-permission-request');
      expect(request.data.toolName).toBe('mcp__claude-terminal__request_user_action');
      jest.advanceTimersByTime(24 * 60 * 60 * 1000);
      expect(service.pendingPermissions.has(request.data.requestId)).toBe(true);
      expect(service.resolvePermission(request.data.requestId, { behavior: 'allow', updatedInput: { title: 'Create a key', shown: true, note: 'done' } })).toBe(true);
      await expect(pending).resolves.toMatchObject({ behavior: 'allow', updatedInput: { note: 'done' } });
    } finally {
      jest.useRealTimers();
    }
  });
});
