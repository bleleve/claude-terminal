/**
 * A session's Timeline (shared/session-timeline.js): its decision points read
 * from the transcript, joined to the agents' journal, with who decided.
 */

const T = require('../../src/shared/session-timeline');
const J = require('../../src/shared/autopilot-journal');

const line = (obj) => JSON.stringify(obj);
const ts = (s) => new Date(Date.UTC(2026, 11, 20, 10, 0, s)).toISOString();

const transcript = [
  line({ type: 'user', timestamp: ts(0), message: { role: 'user', content: 'go' } }),
  line({ type: 'assistant', uuid: 'u1', timestamp: ts(1), message: { content: [{ type: 'tool_use', id: 'toolu_q', name: 'AskUserQuestion', input: { questions: [
    { question: 'Which runner?', header: 'Tests', options: [{ label: 'Jest' }, { label: 'Vitest' }] },
    { question: 'Which checks?', multiSelect: true, options: [{ label: 'Lint' }, { label: 'Types' }, { label: 'E2E' }] },
  ] } }] } }),
  line({ type: 'user', timestamp: ts(5), toolUseResult: { answers: { 'Which runner?': 'Vitest', 'Which checks?': 'Lint, E2E' } }, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_q', content: 'User has answered your questions' }] } }),
  line({ type: 'assistant', timestamp: ts(6), message: { content: [{ type: 'tool_use', id: 'toolu_bash', name: 'Bash', input: { command: 'ls' } }] } }),
  line({ type: 'user', timestamp: ts(7), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bash', content: 'a b' }] } }),
  line({ type: 'assistant', timestamp: ts(8), message: { content: [{ type: 'tool_use', id: 'toolu_p', name: 'ExitPlanMode', input: { plan: '# Ship it\nthen test' } }] } }),
  line({ type: 'user', timestamp: ts(9), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_p', is_error: true, content: 'Add tests first' }] } }),
  line({ type: 'assistant', timestamp: ts(10), message: { content: [{ type: 'tool_use', id: 'toolu_a', name: 'mcp__claude-terminal__request_user_action', input: { title: 'Create a key', instructions: '1. Go there' } }] } }),
  line({ type: 'user', timestamp: ts(12), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_a', content: 'The user marked it done.\nTheir note: in 1Password' }] } }),
  'not json at all',
];

function read() {
  const c = T.createCollector();
  for (const l of transcript) c.onLine(l);
  return c.result();
}

test('the transcript gives each question with every option and what was picked, each plan and each action', () => {
  const [q, p, a] = read();
  expect(q).toMatchObject({ kind: 'question', toolUseId: 'toolu_q', uuid: 'u1', outcome: 'answered', answers: { 'Which runner?': 'Vitest', 'Which checks?': 'Lint, E2E' } });
  expect(q.questions[1]).toMatchObject({ multiSelect: true, options: [{ label: 'Lint' }, { label: 'Types' }, { label: 'E2E' }] });
  expect(p).toMatchObject({ kind: 'plan', outcome: 'revised', note: 'Add tests first' });
  expect(a).toMatchObject({ kind: 'action', title: 'Create a key', outcome: 'done', note: 'in 1Password' });
  expect(read()).toHaveLength(3); // the Bash call is no decision point
});

test('the undated copies the CLI logs of its requests do not replace the decision', () => {
  const c = T.createCollector();
  for (const l of transcript) c.onLine(l);
  c.onLine(line({ type: 'api-request-blob', sessionId: 's', hash: 'h', message: JSON.parse(transcript[1]).message }));
  expect(c.result()).toEqual(read());
});

test('a multiple choice picks each label it holds; what is left is a free answer', () => {
  const q = { multiSelect: true, options: [{ label: 'Lint' }, { label: 'Types' }, { label: 'E2E' }] };
  expect(T.pickedOptions(q, 'Lint, E2E')).toEqual({ picked: ['Lint', 'E2E'], other: '' });
  expect(T.pickedOptions(q, 'Lint, my own')).toEqual({ picked: ['Lint'], other: 'my own' });
  expect(T.pickedOptions({ options: [{ label: 'Jest' }] }, 'Something else')).toEqual({ picked: [], other: 'Something else' });
});

test('each moment says who decided: you, an agent alone, an agent on your confirm', () => {
  const items = read();
  const at = items[0].at;
  const decisions = J.decisionsOf([
    J.normalizeEvent({ at, decisionId: 'r1', projectId: 'p1', agentId: 'navigator', template: 'navigator', kind: 'question', event: 'proposed', toolUseId: 'toolu_q', tabId: 't7', proposal: { decision: 'answer', answers: { 'Which runner?': 'Vitest' } } }),
    J.normalizeEvent({ at: at + 1, decisionId: 'r1', projectId: 'p1', agentId: 'navigator', template: 'navigator', kind: 'question', event: 'unchanged', by: 'confirm', toolUseId: 'toolu_q', tabId: 't7' }),
    J.normalizeEvent({ at: at + 2, decisionId: 'crew:k', projectId: 'p1', agentId: 'mechanic', template: 'mechanic', kind: 'pr', event: 'handled', tabId: 't7', proposal: { decision: 'send' } }),
  ]);
  const list = T.timelineOf(items, decisions, { tabId: 't7', projectId: 'p1' });
  const byKind = Object.fromEntries(list.map((d) => [d.kind, d]));
  expect(byKind.question).toMatchObject({ id: 'r1', decider: 'confirm', template: 'navigator' });
  expect(byKind.question.item.toolUseId).toBe('toolu_q');
  expect(byKind.plan).toMatchObject({ agentId: 'user', decider: 'you' });
  expect(byKind.action).toMatchObject({ agentId: 'user', decider: 'you' });
  expect(byKind.pr).toMatchObject({ decider: 'auto' });
  expect(list).toHaveLength(4);
  expect(T.filterTimeline(list, { deciders: ['you'] }).map((d) => d.kind).sort()).toEqual(['action', 'plan']);
  expect(T.filterTimeline(list, { kinds: ['question'], query: 'e2e' })).toHaveLength(1);
});

test('an older dossier without the tool call is matched on its question and the time', () => {
  const items = read();
  const decisions = J.decisionsOf([
    J.normalizeEvent({ at: items[0].at + 1000, decisionId: 'legacy:1', projectId: 'p1', agentId: 'navigator', template: 'navigator', kind: 'question', event: 'handled', subject: 'Which runner?' }),
  ]);
  const list = T.timelineOf(items, decisions, { tabId: 't7' });
  expect(list.find((d) => d.kind === 'question')).toMatchObject({ id: 'legacy:1', decider: 'auto' });
  expect(list).toHaveLength(3);
});

describe('a session opened on a handoff summary names the one it continues', () => {
  // The writer lives in the renderer: read what it really writes.
  const { buildHandoffSeed } = require('../../src/renderer/ui/components/chat/contextHandoff');
  const seed = (reason) => buildHandoffSeed({ text: 'go on', summary: 'S', previousSessionId: 'cli-old', tokens: 412000, reason });
  const previousOf = (...objs) => {
    const c = T.createCollector();
    for (const o of objs) c.onLine(line(o));
    return c.previous();
  };

  test.each(['account', 'context', 'idle'])('whatever the reason: %s', (reason) => {
    expect(previousOf({ type: 'user', message: { role: 'user', content: seed(reason) } })).toBe('cli-old');
    expect(previousOf({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: seed(reason) }] } })).toBe('cli-old');
  });

  test('only its opening prompt counts, not a summary quoted later on', () => {
    expect(previousOf(
      { type: 'user', message: { role: 'user', content: 'go' } },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } },
      { type: 'user', message: { role: 'user', content: seed('account') } },
    )).toBeNull();
  });
});
