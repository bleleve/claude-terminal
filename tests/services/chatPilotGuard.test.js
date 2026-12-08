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

test('a tab\'s session gets the hooks, on Bash and MCP tools only; a session without a tab does not', async () => {
  const { service, query } = load();
  await service.startSession({ cwd: dir, prompt: 'hi', sessionId: 's1', tabId: 't-12' });
  const { hooks } = query.mock.calls[0][0].options;
  expect(hooks.PreToolUse[0].matcher).toBe('Bash|mcp__.*');
  expect(hooks.PostToolUse[0].matcher).toBe('Bash|mcp__.*');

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
