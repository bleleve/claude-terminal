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
  // What the CLI streams back, fed by the test (streamOut): nothing unless it says so.
  const out = [];
  let waiter = null;
  const streamOut = async (message) => {
    if (waiter) { const w = waiter; waiter = null; w({ value: message, done: false }); } else out.push(message);
    await new Promise((r) => setImmediate(r));
  };
  const stream = {
    [Symbol.asyncIterator]() {
      return {
        next: () => (out.length ? Promise.resolve({ value: out.shift(), done: false }) : new Promise((r) => { waiter = r; })),
        return: async () => ({ done: true }),
      };
    },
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
  return { service, query, sent, streamOut };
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

test('a report from a tab whose topic has no pilot: the renderer is asked, and nothing else is sent anywhere', async () => {
  const { service, query, sent } = load();
  await service.startSession({ cwd: dir, prompt: 'hi', sessionId: 's1', tabId: 't-12' });
  const pre = query.mock.calls[0][0].options.hooks.PreToolUse[0].hooks[0];

  const before = sent.length;
  const pending = pre({ tool_name: 'mcp__claude-terminal__pilot_report', tool_input: { title: 'Bug', details: 'Here' }, session_id: 'cli-1' });
  await new Promise((r) => setImmediate(r));
  const q = sent.find((e) => e.channel === 'chat-pilot-child-query');
  service.resolveChildQuery(q.data.requestId, null);
  // Let through unmarked: the tool answers that nothing was reported.
  expect(await pending).toEqual({});
  // The question to the renderer and nothing after it: no report handed
  // over, so no card and no message, and no turn starts anywhere.
  expect(sent.slice(before).map((e) => e.channel)).toEqual(['chat-pilot-child-query']);
});

test('a renderer that does not answer, or no window: the tab has no pilot', async () => {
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

test('the answer carries the pilot\'s tab id, so a hold on it goes once it is gone: a string or nothing', async () => {
  const { service, sent } = load();
  const ask = async (child) => {
    const pending = service._askChild('t-3');
    await new Promise((r) => setImmediate(r));
    const q = sent.filter((e) => e.channel === 'chat-pilot-child-query').pop();
    service.resolveChildQuery(q.data.requestId, child);
    return pending;
  };
  expect(await ask({ ticket: '', pilot: 'Design pass', pilotTab: 't-2' })).toEqual({ ticket: '', pilot: 'Design pass', pilotTab: 't-2', ticketSession: false });
  expect(await ask({ ticket: '', pilot: 'Design pass', pilotTab: 2 })).toEqual({ ticket: '', pilot: 'Design pass', ticketSession: false });
});

test('a report naming a topic: the name goes to the renderer with the question', async () => {
  const { service, sent } = load();
  const pending = service._askChild('t-loose', { topic: 'Billing revamp' });
  await new Promise((r) => setImmediate(r));
  const q = sent.find((e) => e.channel === 'chat-pilot-child-query');
  expect(q.data).toMatchObject({ tabId: 't-loose', topic: 'Billing revamp' });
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

  await answered(pre({ tool_name: 'mcp__claude-terminal__pilot_report', tool_input: { title: 'Ship the export change first?', details: 'Recommended: export first.', question: true } }));
  expect(sent.find((e) => e.channel === 'chat-pilot-report').data.report.kind).toBe('question');
  expect((await answered(ask(ASK))).hookSpecificOutput.permissionDecision).toBe('deny');
  expect(await stop(WAIT)).toEqual({});

  // The pilot relays the user's answer: the session waits on nobody, so
  // neither hook needs to ask the renderer anything.
  service.sendMessage('s1', 'Pilot: the user chose export first.');
  const queries = sent.filter((e) => e.channel === 'chat-pilot-child-query').length;
  expect(await stop(WAIT)).toMatchObject({ decision: 'block' });
  expect(await ask(ASK)).toEqual({});
  expect(sent.filter((e) => e.channel === 'chat-pilot-child-query')).toHaveLength(queries);
});

test('a part reported ready: the tab asking the user for its next step is refused, and its prose wait left alone, until a message reaches the session', async () => {
  // The session reported its pull request ready and was sent back by the
  // Stop hook for "approve this head", then asked the user to approve it in
  // its own tab while the pilot asked the same in its tab: answered twice.
  const { service, query, sent } = load();
  await service.startSession({ cwd: dir, prompt: 'hi', sessionId: 's1', tabId: 't-12' });
  const { hooks } = query.mock.calls[0][0].options;
  const pre = hooks.PreToolUse[0].hooks[0];
  const ask = hooks.PreToolUse.find((m) => m.matcher === 'AskUserQuestion').hooks[0];
  const stop = hooks.Stop[0].hooks[0];
  const answered = async (promise) => {
    await new Promise((r) => setImmediate(r));
    const q = sent.filter((e) => e.channel === 'chat-pilot-child-query').pop();
    service.resolveChildQuery(q.data.requestId, { ticket: 'ENG-12', pilot: 'Checkout plan' });
    return promise;
  };
  const WAIT = { stop_hook_active: false, last_assistant_message: 'PR 87 is green at 4f1c2a9. Please approve this head on GitHub and I merge it.' };
  const ACTION = { tool_name: 'mcp__claude-terminal__request_user_action', tool_input: { title: 'Approve PR 87 on GitHub at head 4f1c2a9', instructions: 'Open the PR, then Approve.' } };
  const ASK = { tool_name: 'AskUserQuestion', tool_input: { questions: [] } };

  await answered(pre({ tool_name: 'mcp__claude-terminal__pilot_report', tool_input: { title: 'PR 87 ready: approve this head', details: 'Not merged.', ready: true, prs: ['https://github.com/acme/web/pull/87'], proof: 'head 4f1c2a9, 15 checks green' } }));
  expect(sent.find((e) => e.channel === 'chat-pilot-report').data.report.kind).toBe('ready');
  expect(await stop(WAIT)).toEqual({});
  const refused = await answered(pre(ACTION));
  expect(refused.hookSpecificOutput.permissionDecision).toBe('deny');
  expect(refused.hookSpecificOutput.permissionDecisionReason).toContain('that your part is ready: "PR 87 ready: approve this head"');
  expect((await answered(ask(ASK))).hookSpecificOutput.permissionDecision).toBe('deny');

  // The pilot writes back: the session asks the user again as it would.
  service.sendMessage('s1', 'Pilot: the user approved 4f1c2a9, merge it.');
  expect(await stop(WAIT)).toMatchObject({ decision: 'block' });
  expect(await pre(ACTION)).toEqual({});
  expect(await ask(ASK)).toEqual({});
});

describe('a session its pilot briefed, as its turn ends', () => {
  const { REPORT_REASON } = require('../../src/main/services/UserWaitGuard');
  const REPORT_TOOL = 'mcp__claude-terminal__pilot_report';
  const BRIEF = '<session-message sender="pilot" from="Checkout plan" tab="t-pilot">\nReview PR 87, write the findings to findings.md.\n</session-message>';
  const NEXT = '<session-message sender="pilot" from="Checkout plan" tab="t-pilot">\nLook at the follow-up head 9c0d1e2 too.\n</session-message>';
  const OWES = { pilot: 'Checkout plan', owes: true };
  const END = { stop_hook_active: false, last_assistant_message: 'Review written to findings.md: two LOW findings.' };
  const RESULT = { type: 'result', subtype: 'success', is_error: false, result: '' };
  const ASSISTANT = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'On it.' }] } };

  async function open(prompt = BRIEF) {
    const env = load();
    await env.service.startSession({ cwd: dir, prompt, sessionId: 's1', tabId: 't-12' });
    await new Promise((r) => setImmediate(r));
    const { hooks } = env.query.mock.calls[0][0].options;
    const queries = () => env.sent.filter((e) => e.channel === 'chat-pilot-child-query');
    const answered = async (promise, child = OWES) => {
      await new Promise((r) => setImmediate(r));
      const q = queries().pop();
      env.service.resolveChildQuery(q.data.requestId, child);
      return promise;
    };
    return { ...env, pre: hooks.PreToolUse[0].hooks[0], stop: hooks.Stop[0].hooks[0], queries, answered };
  }

  test('sent back once to report when its turn ends without a word, until it reports', async () => {
    // A review the pilot briefed wrote its findings to a file and stopped: the
    // pilot was never told, and nothing said its work was over.
    const { service, stop, pre, queries, answered, streamOut } = await open();
    expect(await answered(stop(END))).toEqual({ decision: 'block', reason: REPORT_REASON });
    // Something will wake it (a background task): it may rest.
    expect(await answered(stop(END), { ...OWES, woken: true })).toEqual({});
    // A topic without a pilot (any more), or a session the user took over: it rests.
    expect(await answered(stop(END), null)).toEqual({});
    expect(await answered(stop(END), { pilot: 'Checkout plan' })).toEqual({});
    // It reports done: its next stop is let through without asking the renderer,
    // which may not have taken the report in yet.
    await answered(pre({ tool_name: REPORT_TOOL, tool_input: { title: 'Review of PR 87: two LOW findings', details: 'findings.md', done: true } }));
    const asked = queries().length;
    expect(await stop(END)).toEqual({});
    expect(queries()).toHaveLength(asked);
    await streamOut(RESULT);

    // The pilot sends it more work, read by the turn it opens: it owes a word on that.
    service.sendMessage('s1', NEXT);
    expect(await answered(stop(END))).toEqual({ decision: 'block', reason: REPORT_REASON });
  });

  test('the pilot\'s next brief queued while the turn that reported done runs: that turn ends without being sent back, the next one owes', async () => {
    // It used to be sent back for a brief it had not read, and report done a
    // second time: the pilot started its next step twice.
    const { service, stop, pre, queries, answered, streamOut } = await open();
    await streamOut(ASSISTANT);
    await answered(pre({ tool_name: REPORT_TOOL, tool_input: { title: 'Review of PR 87', details: 'findings.md', done: true } }));
    service.sendMessage('s1', NEXT);
    const asked = queries().length;
    expect(await stop(END)).toEqual({});
    expect(queries()).toHaveLength(asked);
    // The turn's result, then the next turn, which reads the brief.
    await streamOut(RESULT);
    await streamOut(ASSISTANT);
    expect(await answered(stop(END))).toEqual({ decision: 'block', reason: REPORT_REASON });
  });

  test('a session no pilot\'s message reached ends its turns without a word to the renderer', async () => {
    const { stop, queries } = await open('Fix the export of empty carts.');
    expect(await stop(END)).toEqual({});
    expect(queries()).toHaveLength(0);
  });

  test.each([
    ['a context handoff\'s summary', () => require('../../src/renderer/ui/components/chat/contextHandoff').buildHandoffRequest(412000)],
    ['an account switch\'s summary', () => require('../../src/renderer/ui/components/chat/contextHandoff').buildHandoffRequest(412000, { reason: 'account' })],
    ['an idle compaction', () => require('../../src/renderer/ui/components/chat/idleCompact').IDLE_COMPACT_COMMAND],
  ])('%s, sent at the end of a turn that owes a word, is never sent back to report', async (_what, prompt) => {
    // Sent back, the summary turn ended without writing, and the handoff
    // took an empty result for its summary.
    const { service, stop, queries, answered, streamOut } = await open();
    await streamOut(RESULT);
    service.sendMessage('s1', prompt());
    const asked = queries().length;
    expect(await stop({ stop_hook_active: false, last_assistant_message: '## Goal\nReview PR 87.' })).toEqual({});
    expect(queries()).toHaveLength(asked);
    // The turn after is the session's own again.
    await streamOut(RESULT);
    service.sendMessage('s1', 'Carry on.');
    expect(await answered(stop(END))).toEqual({ decision: 'block', reason: REPORT_REASON });
  });

  test('the renderer\'s word reaches the guard: a ticket\'s brief owes, the user taking over settles', async () => {
    const { service, stop, queries, answered } = await open('Work on DEMO-102.');
    service.notePilotOwes('t-12', true);
    expect(await answered(stop(END))).toEqual({ decision: 'block', reason: REPORT_REASON });
    service.notePilotOwes('t-12', false);
    const asked = queries().length;
    expect(await stop(END)).toEqual({});
    expect(queries()).toHaveLength(asked);
  });
});

test('a ticket filed after the user answered the session\'s question goes through; after the Navigator answered alone in AUTO, it goes to the pilot', async () => {
  const { service, query, sent } = load();
  const LINEAR = 'mcp__claude_ai_Linear__save_issue';
  const TICKET = { title: 'Retry banner hides the error code', description: 'Found while testing the checkout flow.' };
  const QUESTION = { questions: [{ question: 'File a ticket for the retry banner?', options: [{ label: 'File it (Recommended)' }, { label: 'Not now' }] }] };
  const ANSWER = { behavior: 'allow', updatedInput: { ...QUESTION, answers: { 'File a ticket for the retry banner?': 'File it (Recommended)' } } };
  const preOf = async (sessionId, tabId) => {
    await service.startSession({ cwd: dir, prompt: 'hi', sessionId, tabId });
    return query.mock.calls.at(-1)[0].options.hooks.PreToolUse[0].hooks[0];
  };
  const askedRequest = () => sent.filter((e) => e.channel === 'chat-permission-request').pop().data.requestId;
  const childQueries = () => sent.filter((e) => e.channel === 'chat-pilot-child-query');

  // The user answers in the tab: the ticket is theirs, and the pilot is not even asked about.
  const pre = await preOf('s1', 't-12');
  const answered = service._handlePermission('s1', 'AskUserQuestion', QUESTION, {});
  expect(service.resolvePermission(askedRequest(), ANSWER)).toBe(true);
  await expect(answered).resolves.toEqual(ANSWER);
  expect(await pre({ tool_name: LINEAR, tool_input: TICKET })).toEqual({});
  expect(childQueries()).toHaveLength(0);
  expect(sent.find((e) => e.channel === 'chat-pilot-report')).toBeUndefined();

  // The Navigator answers alone: the ticket still goes to the pilot.
  const preAuto = await preOf('s2', 't-13');
  service._handlePermission('s2', 'AskUserQuestion', QUESTION, {});
  expect(service.resolvePermission(askedRequest(), ANSWER, { auto: true })).toBe(true);
  const pending = preAuto({ tool_name: LINEAR, tool_input: TICKET });
  await new Promise((r) => setImmediate(r));
  service.resolveChildQuery(childQueries().pop().data.requestId, { ticket: 'ENG-13', pilot: 'Checkout plan' });
  expect((await pending).hookSpecificOutput.permissionDecision).toBe('deny');
  expect(sent.find((e) => e.channel === 'chat-pilot-report').data).toMatchObject({ tabId: 't-13', report: { kind: 'report', title: TICKET.title } });

  // A permission granted is not a question answered.
  const preTool = await preOf('s3', 't-14');
  service._handlePermission('s3', 'Bash', { command: 'ls' }, {});
  service.resolvePermission(askedRequest(), { behavior: 'allow', updatedInput: { command: 'ls' } });
  const pendingTool = preTool({ tool_name: LINEAR, tool_input: TICKET });
  await new Promise((r) => setImmediate(r));
  service.resolveChildQuery(childQueries().pop().data.requestId, { ticket: 'ENG-14', pilot: 'Checkout plan' });
  expect((await pendingTool).hookSpecificOutput.permissionDecision).toBe('deny');
});

describe('a tab session waits on the user through a tool (UserWaitGuard)', () => {
  test('its hooks add the Stop check and the request_user_action prompt, its system prompt says why', async () => {
    const { service, query } = load();
    await service.startSession({ cwd: dir, prompt: 'hi', sessionId: 's1', tabId: 't-12' });
    const { hooks, systemPrompt } = query.mock.calls[0][0].options;
    // PilotGuard (MCP tools, then AskUserQuestion), UserWaitGuard, then SessionWaitGuard (with its own Stop check).
    expect(hooks.PreToolUse.map((m) => m.matcher)).toEqual(['mcp__.*', 'AskUserQuestion', 'mcp__.*', 'mcp__.*', 'CronCreate|CronList|CronDelete']);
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
