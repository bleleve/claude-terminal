/**
 * @jest-environment node
 *
 * What a topic's sessions send up to its pilot (src/main/services/PilotGuard.js),
 * and the MCP tool the session reports with
 * (resources/mcp-servers/tools/pilot.js). The renderer's answers and the
 * reports are faked; the hook is the one the SDK would call.
 */

const { createPilotGuard, MATCHER } = require('../../src/main/services/PilotGuard');
const pilotTool = require('../../resources/mcp-servers/tools/pilot');

const CHILD = { ticket: 'ENG-12', pilot: 'Checkout plan', ticketSession: true };

function setup({ child = CHILD, tabId = 't-12' } = {}) {
  const emitted = [];
  const askChild = jest.fn(async () => child);
  const guard = createPilotGuard({ askChild, emit: (d) => emitted.push(d), log: () => {} });
  const hooks = guard.hooksFor(() => ({ tabId, cwd: '/code/acme-eng-12' }));
  const pre = (tool_name, tool_input) => hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input, session_id: 'cli-1' });
  return { hooks, pre, emitted, askChild };
}

const bash = (command) => ({ command });

describe('a session\'s pull requests', () => {
  test('are none of the hook\'s business: as many as the work needs, nothing reported, nothing asked', async () => {
    const { hooks, pre, emitted, askChild } = setup();
    expect(hooks.PreToolUse[0].matcher).toBe(MATCHER);
    expect(MATCHER).toBe('mcp__.*');
    expect(hooks).not.toHaveProperty('PostToolUse');
    expect(await pre('Bash', bash('gh pr create --title "Second" --body x'))).toEqual({});
    expect(await pre('mcp__github__create_pull_request', { title: 'Third', head: 'h', base: 'main' })).toEqual({});
    expect(emitted).toEqual([]);
    expect(askChild).not.toHaveBeenCalled();
  });
});

describe('pilot_report', () => {
  test('from a ticket session: handed to the pilot, and the call goes through marked delivered', async () => {
    const { pre, emitted } = setup();
    const res = await pre('mcp__claude-terminal__pilot_report', { title: 'parseDate is off by one', details: 'src/date.js:40, dates at midnight UTC' });
    expect(res.hookSpecificOutput).toEqual({
      hookEventName: 'PreToolUse',
      permissionDecision: 'allow',
      updatedInput: { title: 'parseDate is off by one', details: 'src/date.js:40, dates at midnight UTC', delivered: true, pilot: 'Checkout plan' },
    });
    expect(emitted).toEqual([{ tabId: 't-12', report: { kind: 'report', title: 'parseDate is off by one', details: 'src/date.js:40, dates at midnight UTC' } }]);

    const reply = await pilotTool.handle('pilot_report', res.hookSpecificOutput.updatedInput);
    expect(reply.isError).toBeUndefined();
    expect(reply.content[0].text).toContain('Sent to the pilot session "Checkout plan"');
  });

  test('with done: the handoff, sent as such, and the tool says the pilot takes it from here', async () => {
    const { pre, emitted } = setup();
    const res = await pre('mcp__claude-terminal__pilot_report', { title: 'B45 deployed', details: 'PR #41 merged, apply run green', done: true });
    expect(emitted).toEqual([{ tabId: 't-12', report: { kind: 'done', title: 'B45 deployed', details: 'PR #41 merged, apply run green' } }]);
    const reply = await pilotTool.handle('pilot_report', res.hookSpecificOutput.updatedInput);
    expect(reply.content[0].text).toContain('takes the next step from here');
    expect(pilotTool.tools[0].inputSchema.properties.done.type).toBe('boolean');
  });

  test('from a session of the topic that the pilot did not start: delivered', async () => {
    const member = { ticket: '', pilot: 'Checkout plan', ticketSession: false };
    const { pre, emitted } = setup({ child: member });
    const res = await pre('mcp__claude-terminal__pilot_report', { title: 'B45 deployed', details: 'merged', done: true });
    expect(res.hookSpecificOutput.updatedInput.delivered).toBe(true);
    expect(emitted).toHaveLength(1);
  });

  test('naming a topic: the name goes with the question and the report', async () => {
    const { pre, emitted, askChild } = setup({ child: { ticket: '', pilot: 'Switch Desktop', ticketSession: false } });
    await pre('mcp__claude-terminal__pilot_report', { title: 'Factory run never dispatched', details: 'staging, session 3e4a036e', topic: 'Switch Desktop' });
    expect(askChild).toHaveBeenCalledWith('t-12', { topic: 'Switch Desktop' });
    expect(emitted[0].report.topic).toBe('Switch Desktop');
  });

  test('from any other session: nothing is sent, and the tool says so', async () => {
    const { pre, emitted } = setup({ child: null });
    expect(await pre('mcp__claude-terminal__pilot_report', { title: 'x', details: 'y' })).toEqual({});
    expect(emitted).toEqual([]);
    const reply = await pilotTool.handle('pilot_report', { title: 'x', details: 'y' });
    expect(reply.isError).toBe(true);
    expect(reply.content[0].text).toContain('Nothing was sent');
  });
});

describe('a session opening another (terminal_create)', () => {
  test('the call is stamped with the calling tab and decides nothing: permissions apply as before', async () => {
    const { pre, askChild } = setup();
    const out = await pre('mcp__claude-terminal__terminal_create', { project: 'acme-web', mode: 'chat' });
    expect(out).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { project: 'acme-web', mode: 'chat', callerTabId: 't-12' } } });
    expect(out.hookSpecificOutput).not.toHaveProperty('permissionDecision');
    expect(askChild).not.toHaveBeenCalled();
  });

  test('a caller the model wrote is replaced, and without a tab nothing is stamped', async () => {
    const { pre } = setup();
    const out = await pre('mcp__claude-terminal__terminal_create', { project: 'x', callerTabId: 'forged' });
    expect(out.hookSpecificOutput.updatedInput.callerTabId).toBe('t-12');
    const loose = setup({ tabId: null });
    expect(await loose.pre('mcp__claude-terminal__terminal_create', { project: 'x' })).toEqual({});
  });
});


describe('a ticket a topic\'s session files', () => {
  const LINEAR = 'mcp__claude_ai_Linear__save_issue';

  test('is the pilot\'s call: refused, and sent to the pilot as a report', async () => {
    const { pre, emitted, askChild } = setup();
    const res = await pre(LINEAR, { title: 'Intake gate judges automated prompts', description: 'Seen while proving #8845.', team: 'XCP' });
    expect(askChild).toHaveBeenCalledWith('t-12');
    expect(res.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
    expect(res.hookSpecificOutput.permissionDecisionReason).toMatch(/pilot's decision \(Checkout plan\)/);
    expect(res.hookSpecificOutput.permissionDecisionReason).toMatch(/do not file it again/);
    expect(emitted).toEqual([{ tabId: 't-12', report: { kind: 'report', title: 'Intake gate judges automated prompts', details: 'Seen while proving #8845.' } }]);
  });

  test('any tracker\'s "create an issue" tool; an update, or a session without a pilot, goes through', async () => {
    const { pre, emitted } = setup();
    for (const tool of ['mcp__github__create_issue', 'mcp__jira__jira_create_issue', 'mcp__atlassian__createIssue']) {
      expect((await pre(tool, { title: 'x', body: 'y' })).hookSpecificOutput?.permissionDecision).toBe('deny');
    }
    expect(await pre(LINEAR, { id: 'ENG-7263', state: 'Done' })).toEqual({});
    expect(await pre('mcp__claude_ai_Linear__list_issues', { query: 'gate' })).toEqual({});
    expect(emitted).toHaveLength(3);
    const loose = setup({ child: null });
    expect(await loose.pre(LINEAR, { title: 'x' })).toEqual({});
    expect(loose.emitted).toEqual([]);
  });
});
