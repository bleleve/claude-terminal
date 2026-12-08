/**
 * @jest-environment node
 *
 * One pull request per ticket session, the rest reported to its pilot
 * (src/main/services/PilotGuard.js), and the MCP tool the session reports with
 * (resources/mcp-servers/tools/pilot.js). The renderer's answers and the
 * transcript are faked; the hooks are the ones the SDK would call.
 */

const { createPilotGuard, prAttempt, prUrlsIn, MATCHER } = require('../../src/main/services/PilotGuard');
const pilotTool = require('../../resources/mcp-servers/tools/pilot');

const CHILD = { ticket: 'ENG-12', pilot: 'Checkout plan', ticketSession: true };
const PR1 = 'https://github.com/acme/web/pull/41';

function setup({ child = CHILD, transcript = [], tabId = 't-12' } = {}) {
  const emitted = [];
  const askChild = jest.fn(async () => child);
  const prsOf = jest.fn(async () => transcript);
  const guard = createPilotGuard({ askChild, prsOf, emit: (d) => emitted.push(d), log: () => {} });
  const hooks = guard.hooksFor(() => ({ tabId, cwd: '/code/acme-eng-12' }));
  const pre = (tool_name, tool_input) => hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input, session_id: 'cli-1' });
  const post = (tool_name, tool_input, tool_response) => hooks.PostToolUse[0].hooks[0]({ hook_event_name: 'PostToolUse', tool_name, tool_input, tool_response });
  return { hooks, pre, post, emitted, askChild, prsOf };
}

const bash = (command) => ({ command });

describe('what opens a pull request', () => {
  test('gh, glab and hub, with their own flags, and an MCP tool; not a mere mention', () => {
    const body = 'gh pr create --title "Fix the export" --body "$(cat <<\'EOF\'\n## What\n\nCSV quoting\nEOF\n)" --base main --head eng-12';
    expect(prAttempt('Bash', bash(body))).toMatchObject({ title: 'Fix the export', body: '## What\n\nCSV quoting', base: 'main', head: 'eng-12' });
    // -b is gh's body but glab's target branch; -d gh's draft but glab's description.
    expect(prAttempt('Bash', bash('cd web && gh pr create -d -t "Fix" -b "Body"'))).toMatchObject({ title: 'Fix', body: 'Body' });
    expect(prAttempt('Bash', bash('glab mr create -t "Fix" -d "Desc" -b develop'))).toMatchObject({ title: 'Fix', body: 'Desc', base: 'develop' });
    expect(prAttempt('Bash', bash('hub pull-request -m "Fix it" -b main -h eng-12'))).toMatchObject({ body: 'Fix it', base: 'main', head: 'eng-12' });
    expect(prAttempt('mcp__github__create_pull_request', { title: 'Fix', body: 'B', head: 'h', base: 'main' })).toMatchObject({ title: 'Fix', body: 'B', head: 'h' });
    for (const command of ['gh pr view 41', 'gh pr list', 'git push -u origin eng-12', 'grep "gh pr create" README.md']) {
      expect(prAttempt('Bash', bash(command))).toBeNull();
    }
    expect(prAttempt('Edit', { file_path: '/x' })).toBeNull();
    expect(MATCHER).toBe('Bash|mcp__.*');
  });

  test('pull request URLs out of any response shape', () => {
    expect(prUrlsIn({ stdout: `${PR1}\n`, stderr: '' })).toEqual([PR1]);
    expect(prUrlsIn([{ type: 'text', text: 'Created https://gitlab.com/a/b/-/merge_requests/7' }])).toEqual(['https://gitlab.com/a/b/-/merge_requests/7']);
    expect(prUrlsIn(null)).toEqual([]);
  });
});

describe('a ticket session\'s pull requests', () => {
  test('the first goes through', async () => {
    const { pre, emitted } = setup();
    expect(await pre('Bash', bash('gh pr create --title "Fix the export" --body x'))).toEqual({});
    expect(emitted).toEqual([]);
  });

  test('a second is refused, told why, and goes to the pilot once', async () => {
    const { pre, emitted } = setup({ transcript: [PR1] });
    const res = await pre('Bash', bash('gh pr create --title "Fix the date parser" --body "Off by one in parseDate" --head eng-12-dates'));
    expect(res.hookSpecificOutput).toMatchObject({ hookEventName: 'PreToolUse', permissionDecision: 'deny' });
    const reason = res.hookSpecificOutput.permissionDecisionReason;
    expect(reason).toContain('ENG-12');
    expect(reason).toContain(PR1);
    expect(reason).toContain('"Checkout plan"');
    expect(reason).toContain('pilot_report');
    expect(emitted).toEqual([{ tabId: 't-12', report: { kind: 'pr', title: 'Fix the date parser', details: 'Off by one in parseDate', head: 'eng-12-dates', base: '', prs: [PR1] } }]);

    // Tried again: refused again, the pilot is not told twice.
    expect((await pre('Bash', bash('gh pr create --title "Fix the date parser" --body "Off by one in parseDate" --head eng-12-dates'))).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(emitted).toHaveLength(1);
  });

  test('one this process saw it open counts too, before the transcript has it', async () => {
    const { pre, post, emitted } = setup();
    await post('Bash', bash('gh pr create --title A --body a'), { stdout: `${PR1}\n` });
    expect((await pre('mcp__github__create_pull_request', { title: 'B', body: 'b' })).hookSpecificOutput.permissionDecision).toBe('deny');
    expect(emitted[0].report).toMatchObject({ kind: 'pr', title: 'B', prs: [PR1] });
  });

  test('a session that is not a ticket session with a pilot opens as many as it likes', async () => {
    const { pre, emitted, prsOf } = setup({ child: null, transcript: [PR1] });
    expect(await pre('Bash', bash('gh pr create --title B --body b'))).toEqual({});
    expect(prsOf).not.toHaveBeenCalled();
    expect(emitted).toEqual([]);
  });

  test('never in the way: no tab, other tools, or a failure lets the call through', async () => {
    expect(await setup({ tabId: null }).pre('Bash', bash('gh pr create -t B'))).toEqual({});
    const { pre, askChild } = setup({ transcript: [PR1] });
    expect(await pre('Bash', bash('npm test'))).toEqual({});
    expect(askChild).not.toHaveBeenCalled();
    askChild.mockRejectedValueOnce(new Error('renderer gone'));
    expect(await pre('Bash', bash('gh pr create -t B'))).toEqual({});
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

  test('from a session of the topic that the pilot did not start: delivered, and free to open its pull requests', async () => {
    const member = { ticket: '', pilot: 'Checkout plan', ticketSession: false };
    const { pre, emitted } = setup({ child: member, transcript: [PR1] });
    const res = await pre('mcp__claude-terminal__pilot_report', { title: 'B45 deployed', details: 'merged', done: true });
    expect(res.hookSpecificOutput.updatedInput.delivered).toBe(true);
    expect(emitted).toHaveLength(1);
    // One pull request is a ticket session's rule only.
    expect(await pre('Bash', bash('gh pr create --title "Second" --body x'))).toEqual({});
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
