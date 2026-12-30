/**
 * AutopilotService: from a prompt a session waits on to a proposal, and from
 * the user's answer to the agent's accuracy. ChatService is faked; the store
 * is a real file in a temp directory.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { AutopilotService } = require('../../src/main/services/AutopilotService');
const A = require('../../src/shared/autopilot');

const question = { questions: [{ question: 'Which runner?', options: [{ label: 'Jest' }, { label: 'Vitest' }] }] };
const session = { cwd: '/repo', projectId: 'p1', accountId: 'acc-1', cliSessionId: 'cli-1' };
const { setImmediate: tick } = require('timers');
const flush = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => tick(r)); };

let dir, file, chat, sent, service;

function makeService({ answer = { decision: 'answer', answers: [{ question: 'Which runner?', answer: 'Jest' }], reason: 'They use Jest' } } = {}) {
  sent = [];
  chat = {
    setPermissionObserver: jest.fn(),
    runSinglePrompt: jest.fn().mockResolvedValue({ success: true, output: '', ...answer }),
    resolvePermission: jest.fn().mockReturnValue(true),
  };
  const s = new AutopilotService();
  s.init({
    chatService: chat,
    mainWindow: { isDestroyed: () => false, webContents: { send: (channel, payload) => sent.push([channel, payload]) } },
    loadHistory: jest.fn().mockResolvedValue({ messages: [{ role: 'user', text: 'Keep Jest' }] }),
    file,
  });
  return s;
}

const ask = (s, requestId = 'r1', toolName = 'AskUserQuestion', input = question) =>
  s.onRequest({ requestId, sessionId: 'chat-1', toolName, input, session });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ct-autopilot-'));
  file = path.join(dir, 'autopilot.json');
  service = makeService();
});

afterEach(() => {
  service.destroy();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('proposing', () => {
  test('nothing runs while no agent of the pack is on', async () => {
    ask(service);
    await flush();
    expect(chat.runSinglePrompt).not.toHaveBeenCalled();
    expect(service.state().proposals).toEqual([]);
  });

  test('an agent on shift reads the session and proposes, without any tool that changes the project', async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    ask(service);
    expect(service.state().proposals[0]).toMatchObject({ requestId: 'r1', status: 'thinking', agentId: 'navigator' });
    await flush();

    const call = chat.runSinglePrompt.mock.calls[0][0];
    expect(call).toMatchObject({ cwd: '/repo', accountId: 'acc-1' });
    // Never the CLI's default (Opus): Sonnet, by id.
    expect(call.model).toBe(A.AGENT_DEFAULT_MODEL);
    expect(call.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Edit', 'Write']));
    expect(call.outputFormat.type).toBe('json_schema');
    expect(call.prompt).toContain('USER: Keep Jest');
    expect(service.state().proposals[0]).toMatchObject({ status: 'ready', proposal: { answers: { 'Which runner?': 'Jest' } } });
    expect(service.store.stats['p1:navigator'].proposed).toBe(1);
    expect(sent.filter(([c]) => c === 'autopilot-proposal').map(([, p]) => p.status)).toEqual(['thinking', 'ready']);
  });

  test('a prompt answered while the agent thinks gets no proposal and counts nothing', async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    ask(service);
    service.onResolved('r1', { behavior: 'allow', updatedInput: { answers: { 'Which runner?': 'Vitest' } } }, 'answered');
    await flush();
    expect(service.state().proposals).toEqual([]);
    expect(service.store.stats['p1:navigator']).toBeUndefined();
  });

  test('an agent that abstains says so and why, and proposes nothing', async () => {
    service.destroy();
    service = makeService({ answer: { decision: 'abstain', reason: 'no idea' } });
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    ask(service);
    await flush();
    expect(service.state().proposals[0]).toMatchObject({ status: 'abstained', reason: 'no idea' });
  });

  test('off shift, or switched off for this project, no agent runs', async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    service.setAgentEnabled({ projectId: 'p1', agentId: 'navigator', enabled: false });
    ask(service);
    service.setAgentEnabled({ projectId: 'p1', agentId: 'navigator', enabled: true });
    service.setOnShift(false);
    ask(service, 'r2');
    await flush();
    expect(chat.runSinglePrompt).not.toHaveBeenCalled();
  });

  test('a prompt no agent takes (a tool permission) is left alone', async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    ask(service, 'r1', 'Bash', { command: 'ls' });
    await flush();
    expect(chat.runSinglePrompt).not.toHaveBeenCalled();
  });
});

describe('the user on a proposal', () => {
  beforeEach(async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    ask(service);
    await flush();
  });

  test('Confirm applies it as the card would, and counts as taken unchanged', () => {
    expect(service.confirm('r1')).toEqual({ success: true });
    const result = chat.resolvePermission.mock.calls[0][1];
    expect(result).toEqual({ behavior: 'allow', updatedInput: { questions: question.questions, answers: { 'Which runner?': 'Jest' } } });
    service.onResolved('r1', result, 'answered'); // what ChatService does next
    expect(service.store.stats['p1:navigator']).toMatchObject({ acceptedUnchanged: 1, streak: 1 });
    expect(service.journal.events.at(-1)).toMatchObject({ event: 'unchanged', by: 'confirm' });
    // The renderer's copy follows: the strip shows the count without a reload.
    const last = sent.filter(([c]) => c === 'autopilot-changed').pop()[1];
    expect(last.store.stats['p1:navigator'].acceptedUnchanged).toBe(1);
    expect(sent.some(([c, p]) => c === 'autopilot-proposal-cleared' && p.requestId === 'r1')).toBe(true);
  });

  test('answered otherwise in the session, the run breaks', () => {
    service.onResolved('r1', { behavior: 'allow', updatedInput: { answers: { 'Which runner?': 'Vitest' } } }, 'answered');
    expect(service.store.stats['p1:navigator']).toMatchObject({ changed: 1, streak: 0 });
    // The user answered, not the agent: the session is not told it did.
    expect(service.journal.events.at(-1)).toMatchObject({ event: 'changed', by: 'user' });
  });

  test('answered on the card as the agent proposed, without Confirm, is still the user\'s answer', () => {
    service.onResolved('r1', { behavior: 'allow', updatedInput: { answers: { 'Which runner?': 'Jest' } } }, 'answered');
    expect(service.store.stats['p1:navigator']).toMatchObject({ acceptedUnchanged: 1 });
    expect(service.journal.events.at(-1)).toMatchObject({ event: 'unchanged', by: 'user' });
  });

  test('Dismiss leaves the prompt to the user and counts against the agent', () => {
    expect(service.dismiss('r1')).toEqual({ success: true });
    expect(chat.resolvePermission).not.toHaveBeenCalled();
    expect(service.store.stats['p1:navigator']).toMatchObject({ rejected: 1 });
    expect(service.confirm('r1').success).toBe(false);
  });

  test('a prompt that timed out is not an answer', () => {
    service.onResolved('r1', null, 'timeout');
    expect(service.store.stats['p1:navigator']).toMatchObject({ acceptedUnchanged: 0, changed: 0, rejected: 0 });
  });
});

describe('packs', () => {
  test('a custom agent joins one project; a bad one is refused; only an own agent is removed there', () => {
    expect(service.addAgent({ projectId: 'p1', agent: { name: 'Strict', instructions: '', kinds: ['plan'] } }).success).toBe(false);
    const res = service.addAgent({ projectId: 'p1', agent: { name: 'Strict', instructions: 'Refuse plans without tests', kinds: ['plan'] } });
    expect(res.success).toBe(true);
    expect(res.agent).toMatchObject({ enabled: true, mode: 'ask' });
    expect(service.removeAgent({ projectId: 'p1', agentId: 'navigator' }).success).toBe(false);
    expect(service.removeAgent({ projectId: 'p1', agentId: res.agent.id }).success).toBe(true);
  });

  test('saved to disk, and read back by the next start', () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    service.setOnShift(false);
    service.saveNow();
    service.destroy();
    service = makeService();
    expect(service.store.onShift).toBe(false);
    expect(service.store.defaults.agents[0].enabled).toBe(true);
  });

  test('an unreadable file is never written over', () => {
    service.destroy();
    fs.writeFileSync(file, '{"onShift": ');
    service = makeService();
    expect(service.loadFailed).toBe(true);
    service.setOnShift(false);
    service.saveNow();
    expect(fs.readFileSync(file, 'utf8')).toBe('{"onShift": ');
  });
});

describe('AUTO', () => {
  // ChatService settles the prompt synchronously and tells its observer.
  const settleLikeChat = (s) => chat.resolvePermission.mockImplementation((id, result) => { s.onResolved(id, result, 'answered'); return true; });
  const auto = (s) => {
    s.setAgentEnabled({ agentId: 'navigator', enabled: true });
    s.setAgentMode({ agentId: 'navigator', mode: 'auto' });
    settleLikeChat(s);
  };

  test('answers alone: the session gets the answer, the day logs it, accuracy is left alone', async () => {
    auto(service);
    ask(service);
    await flush();
    // Marked as the Navigator's: ChatService does not take it for the user's decision.
    expect(chat.resolvePermission).toHaveBeenCalledWith('r1', { behavior: 'allow', updatedInput: { questions: question.questions, answers: { 'Which runner?': 'Jest' } } }, { auto: true });
    expect(service.state().proposals).toEqual([]);
    expect(service.store.log).toEqual([expect.objectContaining({ projectId: 'p1', agentId: 'navigator', kind: 'question', proposal: expect.objectContaining({ answers: { 'Which runner?': 'Jest' } }) })]);
    expect(service.store.stats['p1:navigator']).toBeUndefined();
    // The session's card learns who answered from the cleared event.
    const cleared = sent.filter(([c]) => c === 'autopilot-proposal-cleared').map(([, p]) => p);
    expect(cleared).toEqual([{ requestId: 'r1', applied: expect.objectContaining({ appliedBy: 'auto', agentId: 'navigator' }) }]);
  });

  test('a gate holds it for the user: named by the agent, or found in the words', async () => {
    service.destroy();
    service = makeService({ answer: { decision: 'answer', answers: [{ question: 'Which runner?', answer: 'Jest' }], gate: 'billing', reason: 'r' } });
    auto(service);
    ask(service);
    await flush();
    expect(chat.resolvePermission).not.toHaveBeenCalled();
    expect(service.state().proposals[0]).toMatchObject({ status: 'ready', held: { reason: 'gate', gate: 'billing' } });
    expect(service.store.stats['p1:navigator'].proposed).toBe(1);

    service.destroy();
    service = makeService({ answer: { decision: 'approve', gate: 'none', reason: 'r' } });
    auto(service);
    ask(service, 'r2', 'ExitPlanMode', { plan: '1. Rotate the API keys\n2. Redeploy' });
    await flush();
    expect(chat.resolvePermission).not.toHaveBeenCalled();
    expect(service.state().proposals[0].held).toEqual({ reason: 'gate', gate: 'secrets' });
  });

  test('a gate word on an option it turned down holds nothing', async () => {
    const q = 'Main is red since the update. What do I do?';
    const input = { questions: [{ question: q, options: [
      { label: 'Repair on the new version', description: 'A small PR.' },
      { label: 'Go back to the old one', description: 'The security alerts come back.' },
    ] }] };
    service.destroy();
    service = makeService({ answer: { decision: 'answer', answers: [{ question: q, answer: 'Repair on the new version' }], gate: 'none', reason: 'r' } });
    auto(service);
    ask(service, 'r3', 'AskUserQuestion', input);
    await flush();
    expect(chat.resolvePermission).toHaveBeenCalledWith('r3', { behavior: 'allow', updatedInput: { questions: input.questions, answers: { [q]: 'Repair on the new version' } } }, { auto: true });
    expect(service.state().proposals).toEqual([]);
  });

  test('past its hourly cap an agent waits for the user', async () => {
    auto(service);
    // (A is the module's)
    for (let i = 0; i < A.AUTO_CAP_PER_HOUR; i++) A.logHandled(service.store, { projectId: 'p2', agentId: 'navigator', kind: 'plan' });
    ask(service);
    await flush();
    expect(chat.resolvePermission).not.toHaveBeenCalled();
    expect(service.state().proposals[0].held).toEqual({ reason: 'cap', cap: A.AUTO_CAP_PER_HOUR });
  });

  test('back to ASK while it thought: it proposes instead', async () => {
    auto(service);
    ask(service);
    service.setAgentMode({ agentId: 'navigator', mode: 'ask' });
    await flush();
    expect(chat.resolvePermission).not.toHaveBeenCalled();
    expect(service.state().proposals[0]).toMatchObject({ status: 'ready', held: null });
  });

  test('a mode set in a project overrides the default pack there only', () => {
    service.setAgentMode({ projectId: 'p1', agentId: 'navigator', mode: 'auto' });
    expect(service.store.projects.p1.overrides.navigator).toEqual({ mode: 'auto' });
    expect(service.store.defaults.agents[0].mode).toBe('ask');
    expect(service.setAgentMode({ agentId: 'navigator', mode: 'turbo' }).success).toBe(false);
  });
});

describe('confirm and the trust ladder', () => {
  test('Confirm counts as taken unchanged, and the card keeps who answered', async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    chat.resolvePermission.mockImplementation((id, result) => { service.onResolved(id, result, 'answered'); return true; });
    ask(service);
    await flush();
    expect(service.confirm('r1')).toEqual({ success: true });
    expect(service.store.stats['p1:navigator']).toMatchObject({ acceptedUnchanged: 1, streak: 1 });
    expect(sent.find(([c]) => c === 'autopilot-proposal-cleared')[1].applied).toMatchObject({ appliedBy: 'confirm' });
  });

  test('"Not now" waits for another run before suggesting AUTO again', () => {
    service.store.stats['p1:navigator'] = { proposed: 5, acceptedUnchanged: 5, changed: 0, rejected: 0, streak: 5 };
    expect(service.declineAuto({ projectId: 'p1', agentId: 'navigator' })).toEqual({ success: true });
    expect(service.store.stats['p1:navigator']).toMatchObject({ acceptedUnchanged: 5, streak: 0 });
    expect(service.declineAuto({ projectId: 'p9', agentId: 'navigator' }).success).toBe(false);
  });
});

describe('the session\'s recommendation, and answers in part', () => {
  const mixed = {
    questions: [
      { question: 'Squash before merging?', options: [{ label: 'Squash (Recommended)' }, { label: 'Keep the history' }] },
      { question: 'Which runner?', options: [{ label: 'Jest' }, { label: 'Vitest' }] },
    ],
  };
  const recommendedOnly = { questions: [mixed.questions[0]] };
  const on = (s) => s.setAgentEnabled({ agentId: 'navigator', enabled: true });

  test('every question recommended: the recommendation is the proposal, and no model runs', async () => {
    on(service);
    ask(service, 'r1', 'AskUserQuestion', recommendedOnly);
    await flush();
    expect(chat.runSinglePrompt).not.toHaveBeenCalled();
    expect(service.state().proposals[0]).toMatchObject({ status: 'ready', proposal: { answers: { 'Squash before merging?': 'Squash (Recommended)' } } });
    expect(service.confirm('r1')).toEqual({ success: true });
  });

  test('the model is asked only what the session did not recommend', async () => {
    on(service);
    ask(service, 'r1', 'AskUserQuestion', mixed);
    await flush();
    const { prompt } = chat.runSinglePrompt.mock.calls[0][0];
    expect(prompt).toContain('Q: Which runner?');
    expect(prompt).not.toContain('Squash before merging?');
    expect(service.state().proposals[0].proposal.answers).toEqual({ 'Squash before merging?': 'Squash (Recommended)', 'Which runner?': 'Jest' });
  });

  test('a rule without words reaches every question: the model sees them all, as a rule may go against a recommendation', async () => {
    service.destroy();
    service = makeService({ answer: { decision: 'answer', answers: [{ question: 'Squash before merging?', answer: 'Keep the history' }], reason: 'Their rule' } });
    on(service);
    service.addLesson({ projectId: 'p1', agentId: 'navigator', text: 'Never squash my commits' });
    ask(service, 'r1', 'AskUserQuestion', recommendedOnly);
    await flush();
    expect(chat.runSinglePrompt.mock.calls[0][0].prompt).toContain('Squash before merging?');
    expect(service.state().proposals[0].proposal.answers).toEqual({ 'Squash before merging?': 'Keep the history' });
  });

  test('answered in part: proposed, never confirmed whole nor applied alone', async () => {
    service.destroy();
    service = makeService({ answer: { decision: 'abstain', reason: 'Only they know which runner they use' } });
    on(service);
    service.setAgentMode({ agentId: 'navigator', mode: 'auto' });
    ask(service, 'r1', 'AskUserQuestion', mixed);
    await flush();
    expect(chat.resolvePermission).not.toHaveBeenCalled();
    expect(service.state().proposals[0]).toMatchObject({
      status: 'ready',
      held: { reason: 'partial' },
      proposal: { answers: { 'Squash before merging?': 'Squash (Recommended)' }, missing: ['Which runner?'] },
    });
    expect(service.confirm('r1').success).toBe(false);
    // The user completes the card: what the agent proposed still counts.
    service.onResolved('r1', { behavior: 'allow', updatedInput: { answers: { 'Squash before merging?': 'Squash (Recommended)', 'Which runner?': 'Vitest' } } }, 'answered');
    expect(service.store.stats['p1:navigator']).toMatchObject({ acceptedUnchanged: 1 });
  });
});

describe('rules scoped by their words', () => {
  const two = {
    questions: [
      { question: 'Freeze the old module?', options: [{ label: 'Freeze it (Recommended)' }, { label: 'Remove it' }] },
      { question: 'Squash before merging?', options: [{ label: 'Squash (Recommended)' }, { label: 'Keep the history' }] },
    ],
  };
  const on = (s) => s.setAgentEnabled({ agentId: 'navigator', enabled: true });

  test('only the question a rule reaches goes to the model, with that rule; the other keeps its recommendation for free', async () => {
    service.destroy();
    service = makeService({ answer: { decision: 'answer', answers: [{ question: 'Freeze the old module?', answer: 'Remove it' }], reason: 'Their rule' } });
    on(service);
    service.addLesson({ projectId: 'p1', agentId: 'navigator', text: 'Prefer removing over freezing', words: ['freeze'] });
    service.addLesson({ projectId: 'p1', agentId: 'navigator', text: 'About invoices', words: ['invoice*'] });
    ask(service, 'r1', 'AskUserQuestion', two);
    await flush();
    const { prompt } = chat.runSinglePrompt.mock.calls[0][0];
    expect(prompt).toContain('Q: Freeze the old module?');
    expect(prompt).not.toContain('Squash before merging?');
    expect(prompt).toContain('- Prefer removing over freezing');
    expect(prompt).not.toContain('About invoices');
    expect(service.state().proposals[0].proposal.answers).toEqual({ 'Freeze the old module?': 'Remove it', 'Squash before merging?': 'Squash (Recommended)' });
  });

  test('no rule reaches any question: no model at all, as without rules', async () => {
    on(service);
    service.addLesson({ projectId: 'p1', agentId: 'navigator', text: 'About invoices', words: ['invoice*'] });
    ask(service, 'r1', 'AskUserQuestion', two);
    await flush();
    expect(chat.runSinglePrompt).not.toHaveBeenCalled();
    expect(service.state().proposals[0]).toMatchObject({ status: 'ready', proposal: { answers: { 'Squash before merging?': 'Squash (Recommended)' } } });
  });

  test('a "leave it to me" rule keeps its questions for the user with no model, and says so when it keeps them all', async () => {
    on(service);
    service.setAgentMode({ agentId: 'navigator', mode: 'auto' });
    expect(service.addLesson({ projectId: 'p1', agentId: 'navigator', text: 'Everything is mine', handoff: true }).success).toBe(false);
    service.addLesson({ projectId: 'p1', agentId: 'navigator', text: 'Leave freezing to me', words: ['freeze'], handoff: true });
    ask(service, 'r1', 'AskUserQuestion', two);
    await flush();
    expect(chat.runSinglePrompt).not.toHaveBeenCalled();
    // In AUTO too: half an answer is held for the user.
    expect(chat.resolvePermission).not.toHaveBeenCalled();
    expect(service.state().proposals[0]).toMatchObject({
      status: 'ready', held: { reason: 'partial' },
      proposal: { answers: { 'Squash before merging?': 'Squash (Recommended)' }, missing: ['Freeze the old module?'] },
    });
    ask(service, 'r2', 'AskUserQuestion', { questions: [two.questions[0]] });
    await flush();
    expect(service.state().proposals.find((p) => p.requestId === 'r2')).toMatchObject({ status: 'abstained', rule: 'Leave freezing to me' });
    // A plan it reaches is left alone the same way.
    ask(service, 'r3', 'ExitPlanMode', { plan: '1. Freeze the module\n2. Ship' });
    await flush();
    expect(chat.runSinglePrompt).not.toHaveBeenCalled();
    expect(service.state().proposals.find((p) => p.requestId === 'r3')).toMatchObject({ status: 'abstained', rule: 'Leave freezing to me' });
  });
});

describe('learning from corrections', () => {
  const freeze = (n) => ({ questions: [{ question: `Freeze module ${n}?`, options: [{ label: 'Freeze it (Recommended)' }, { label: 'Remove it' }] }] });
  const answer = (requestId, n, given) => service.onResolved(requestId, { behavior: 'allow', updatedInput: { answers: { [`Freeze module ${n}?`]: given } } }, 'answered');
  const learnOffers = () => sent.filter(([c]) => c === 'autopilot-learn').map(([, p]) => p);

  test('an answer other than the proposal is kept with what was asked, and every 5 new ones the agent offers to learn', async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    for (let n = 1; n <= 6; n++) {
      ask(service, `r${n}`, 'AskUserQuestion', freeze(n));
      await flush();
      answer(`r${n}`, n, n === 3 ? 'Freeze it (Recommended)' : 'Remove it');
    }
    expect(service.store.corrections).toHaveLength(5);
    expect(service.store.corrections[0]).toMatchObject({
      projectId: 'p1', agentId: 'navigator', question: 'Freeze module 1?',
      options: ['Freeze it (Recommended)', 'Remove it'], recommended: 'Freeze it (Recommended)', proposed: 'Freeze it (Recommended)', given: 'Remove it',
    });
    expect(learnOffers()).toEqual([{ projectId: 'p1', agentId: 'navigator', template: 'navigator', agentName: null, count: 5 }]);
    service.saveNow();
    const again = makeService();
    expect(again.store.corrections).toHaveLength(5);
    again.destroy();
  });

  test('suggested rules come from the corrections alone, nothing is added, and the offer counts again from there', async () => {
    service.destroy();
    service = makeService({ answer: { rules: [{ text: 'Prefer removing over freezing', words: ['Freeze'], handoff: false, why: '1-5' }, { text: 'No words', words: [] }] } });
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    expect((await service.suggestLessons({ projectId: 'p1', agentId: 'navigator' })).success).toBe(false); // nothing to read yet
    for (let n = 1; n <= 2; n++) {
      ask(service, `r${n}`, 'AskUserQuestion', freeze(n));
      await flush();
      answer(`r${n}`, n, 'Remove it');
    }
    chat.runSinglePrompt.mockClear();
    const res = await service.suggestLessons({ projectId: 'p1', agentId: 'navigator' });
    expect(res).toEqual({ success: true, read: 2, rules: [{ text: 'Prefer removing over freezing', words: ['freeze'], handoff: false, everyProject: false, why: '1-5' }] });
    const call = chat.runSinglePrompt.mock.calls[0][0];
    // No transcript, no project folder: the corrections are all it reads.
    expect(call.cwd).toBe(dir);
    expect(call.prompt).toContain('Developer answered: Remove it');
    expect(call.prompt).not.toContain('USER:');
    expect(call.outputFormat.schema).toBe(A.LEARN_SCHEMA);
    expect(call.model).toBe(A.AGENT_DEFAULT_MODEL);
    expect(service.store.lessons).toEqual({});
    expect(A.newCorrections(service.store, 'p1', 'navigator')).toEqual([]);
    // From the default pack: every project's corrections.
    expect((await service.suggestLessons({ agentId: 'navigator' })).read).toBe(2);
    // A rule of the app's learns nothing.
    expect((await service.suggestLessons({ projectId: 'p1', agentId: 'ground-crew' })).success).toBe(false);
  });

  test('an unread result is read by the topic\'s Navigator: one call, no transcript, no project folder, its answer made safe', async () => {
    service.destroy();
    service = makeService({ answer: { important: true, line: '  The migration is left for after the release.  ' } });
    chat.runSinglePrompt.mockClear();
    const res = await service.triageResult({ projectId: 'p1', agentId: 'navigator', session: 'ENG-12 Review', text: 'Done. The migration is left for after the release.' });
    expect(res).toEqual({ success: true, important: true, line: 'The migration is left for after the release.' });
    const call = chat.runSinglePrompt.mock.calls[0][0];
    expect(call.cwd).toBe(dir);
    expect(call.prompt).toContain('Session: ENG-12 Review');
    expect(call.prompt).toContain('Done. The migration is left for after the release.');
    expect(call.outputFormat.schema).toBe(A.TRIAGE_SCHEMA);
    expect(call.model).toBe(A.AGENT_DEFAULT_MODEL);
    expect(call.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Edit', 'Write']));
    // Not for an agent that does not watch topics, nor with nothing to read.
    expect((await service.triageResult({ projectId: 'p1', agentId: 'ground-crew', text: 'x' })).success).toBe(false);
    expect((await service.triageResult({ projectId: 'p1', agentId: 'navigator', text: '  ' })).success).toBe(false);
    // An important answer without its line is no reading.
    service.destroy();
    service = makeService({ answer: { important: true, line: '' } });
    expect((await service.triageResult({ projectId: 'p1', agentId: 'navigator', text: 'Done.' })).success).toBe(false);
  });

  test('a rule kept from a suggestion carries its words and its handoff', () => {
    const { lesson } = service.addLesson({ agentId: 'navigator', text: 'Leave mockups to me', words: 'Mockup, screenshot*', handoff: true });
    expect(lesson).toMatchObject({ text: 'Leave mockups to me', words: ['mockup', 'screenshot*'], handoff: true });
    expect(service.store.lessons['*:navigator']).toHaveLength(1);
  });
});

describe('lessons learned', () => {
  test('a rule for the project and one for every project both reach the prompt', async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    service.addLesson({ projectId: 'p1', agentId: 'navigator', text: 'Keep Jest, never Vitest' });
    service.addLesson({ agentId: 'navigator', text: '  Never approve a plan without tests  ' });
    service.addLesson({ projectId: 'p2', agentId: 'navigator', text: 'Not this project' });
    ask(service);
    await flush();
    const { prompt } = chat.runSinglePrompt.mock.calls[0][0];
    expect(prompt).toContain('- Never approve a plan without tests\n- Keep Jest, never Vitest');
    expect(prompt).not.toContain('Not this project');
    // The rules come before the session's words, which stay data.
    expect(prompt.indexOf('Keep Jest, never Vitest')).toBeLessThan(prompt.indexOf('USER: Keep Jest'));
  });

  test('removed, kept across a restart, refused when empty', () => {
    const { lesson } = service.addLesson({ projectId: 'p1', agentId: 'navigator', text: 'One' });
    service.addLesson({ projectId: 'p1', agentId: 'navigator', text: 'Two' });
    expect(service.addLesson({ projectId: 'p1', agentId: 'navigator', text: '   ' }).success).toBe(false);
    expect(service.removeLesson({ projectId: 'p1', agentId: 'navigator', lessonId: lesson.id })).toEqual({ success: true });
    service.saveNow();
    const again = makeService();
    expect(again.store.lessons['p1:navigator'].map((l) => l.text)).toEqual(['Two']);
    again.destroy();
  });
});

describe('the crew reports', () => {
  test('a proposal, then how it was taken: stats like any agent, and the state settled', () => {
    expect(service.crewRecord({ projectId: 'p1', agentId: 'ground-crew', outcome: 'proposed', key: 'landed:tp1:a' })).toEqual({ success: true });
    expect(service.store.seen['landed:tp1:a']).toBeUndefined();
    service.crewRecord({ projectId: 'p1', agentId: 'ground-crew', outcome: 'unchanged', key: 'landed:tp1:a' });
    expect(service.store.stats['p1:ground-crew']).toMatchObject({ proposed: 1, acceptedUnchanged: 1, streak: 1 });
    expect(service.store.seen['landed:tp1:a']).toEqual(expect.any(Number));
    // Only the crew reports from the renderer: the Navigator only about a
    // topic that stalled, which is the one crew kind it takes.
    expect(service.crewRecord({ projectId: 'p1', agentId: 'navigator', outcome: 'unchanged' }).success).toBe(false);
    expect(service.crewRecord({ projectId: 'p1', agentId: 'navigator', outcome: 'unchanged', entry: { kind: 'question' } }).success).toBe(false);
    expect(service.crewRecord({ projectId: 'p1', agentId: 'navigator', outcome: 'unchanged', entry: { kind: 'pr' } }).success).toBe(false);
    expect(service.crewRecord({ projectId: 'p1', agentId: 'navigator', outcome: 'proposed', key: 'stalled:tp1:a', entry: { kind: 'stalled', proposal: { decision: 'relay', topic: 'Checkout', sessions: ['ENG-12'] } } })).toEqual({ success: true });
    expect(service.store.stats['p1:navigator']).toMatchObject({ proposed: 1 });
    expect(service.journal.events.at(-1)).toMatchObject({ agentId: 'navigator', kind: 'stalled', event: 'proposed', proposal: { decision: 'relay', sessions: ['ENG-12'] } });
    expect(service.crewHandled({ projectId: 'p1', agentId: 'navigator', kind: 'stalled', proposal: { decision: 'relay' }, key: 'stalled:tp1:a' }).success).toBe(true);
    expect(service.crewHandled({ projectId: 'p1', agentId: 'navigator', kind: 'question' }).success).toBe(false);
    expect(service.crewHandled({ projectId: 'p1', agentId: 'ground-crew', kind: 'stalled' }).success).toBe(false);
    expect(service.crewRecord({ projectId: 'p1', agentId: 'ground-crew', outcome: 'maybe' }).success).toBe(false);
  });

  test('done alone: the day logs it, the cap counts it, the state is settled', () => {
    service.crewHandled({ projectId: 'p1', agentId: 'ground-crew', kind: 'landed', proposal: { decision: 'land', topic: 'Checkout' }, key: 'landed:tp1:a' });
    expect(service.store.log).toEqual([expect.objectContaining({ agentId: 'ground-crew', template: 'ground-crew', kind: 'landed', proposal: { decision: 'land', topic: 'Checkout' } })]);
    expect(service.store.seen['landed:tp1:a']).toEqual(expect.any(Number));
    expect(service.crewHandled({ projectId: 'p1', agentId: 'ground-crew', kind: 'plan' }).success).toBe(false);
    expect(sent.some(([c]) => c === 'autopilot-changed')).toBe(true);
  });

  test('the sessions the user unticked to keep open are settled with the answer, never with the proposal', () => {
    service.crewRecord({ projectId: 'p1', agentId: 'ground-crew', outcome: 'proposed', key: 'finished:tp1:a', seenKeys: ['keep:tp1:x'] });
    expect(service.store.seen['keep:tp1:x']).toBeUndefined();
    service.crewRecord({ projectId: 'p1', agentId: 'ground-crew', outcome: 'changed', key: 'finished:tp1:a', seenKeys: ['keep:tp1:x', 'keep:tp1:y'] });
    expect(Object.keys(service.store.seen)).toEqual(expect.arrayContaining(['finished:tp1:a', 'keep:tp1:x', 'keep:tp1:y']));
    expect(service.store.stats['p1:ground-crew']).toMatchObject({ changed: 1, streak: 0 });
    service.crewHandled({ projectId: 'p1', agentId: 'ground-crew', kind: 'landed', proposal: { decision: 'finish', topic: 'Checkout' }, key: 'finished:tp1:b', seenKeys: ['keep:tp1:z'] });
    expect(service.store.seen['keep:tp1:z']).toEqual(expect.any(Number));
  });
});

describe("the Mechanic's relay to remote sessions", () => {
  test('switched off in a project alone, or for every project on the default pack; only the Mechanic has one', () => {
    expect(service.setRemoteFixes({ projectId: 'p1', agentId: 'mechanic', enabled: false })).toEqual({ success: true });
    expect(service.store.projects.p1.overrides.mechanic).toEqual({ remoteFixes: false });
    expect(A.relaysToRemote(A.agentIn(service.store, 'p1', 'mechanic'))).toBe(false);
    expect(A.relaysToRemote(A.agentIn(service.store, 'p2', 'mechanic'))).toBe(true);
    service.setRemoteFixes({ agentId: 'mechanic', enabled: false });
    expect(A.relaysToRemote(service.store.defaults.agents.find((a) => a.id === 'mechanic'))).toBe(false);
    expect(service.setRemoteFixes({ projectId: 'p1', agentId: 'navigator', enabled: false }).success).toBe(false);
    expect(service.setRemoteFixes({ agentId: 'nobody', enabled: false }).success).toBe(false);
  });

  test('told the user instead: a journal line and the state settled, no proposal counted', () => {
    const entry = { kind: 'pr', proposal: { code: 'ciFailed', session: 'Tab 1', pr: { number: 9, title: 'Fix', url: 'https://github.com/o/r/pull/9' } }, tabId: 'tab-1', subject: '#9 Fix' };
    expect(service.crewNotified({ projectId: 'p1', agentId: 'mechanic', key: 'pr:9:ciFailed', entry })).toEqual({ success: true });
    expect(service.store.seen['pr:9:ciFailed']).toEqual(expect.any(Number));
    expect(service.store.stats['p1:mechanic']).toBeUndefined();
    expect(service.journal.events.at(-1)).toMatchObject({ agentId: 'mechanic', event: 'notified', subject: '#9 Fix', tabId: 'tab-1' });
    expect(service.crewNotified({ projectId: 'p1', agentId: 'navigator', key: 'x' }).success).toBe(false);
  });
});

describe('the journal (Cockpit)', () => {
  const journal = () => service.journal.events.map((e) => [e.agentId, e.event, e.subject]);

  test('every prompt the Navigator takes leaves a line: proposed, then how the user took it', async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    service.onRequest({ requestId: 'r1', sessionId: 'chat-1', toolName: 'AskUserQuestion', input: question, session: { ...session, tabId: 'tab-7' } });
    await flush();
    service.dismiss('r1');
    expect(journal()).toEqual([['navigator', 'proposed', 'Which runner?'], ['navigator', 'rejected', 'Which runner?']]);
    expect(service.journal.events[0]).toMatchObject({ projectId: 'p1', tabId: 'tab-7', decisionId: 'r1', proposal: { decision: 'answer', answers: { 'Which runner?': 'Jest' } } });
    // Why it answered that, and what was asked, with every option.
    expect(service.journal.events[0].reason).toBe('They use Jest');
    expect(service.journal.events[0].questions).toEqual([{ question: 'Which runner?', options: ['Jest', 'Vitest'] }]);
  });

  test('an agent with nothing to say, or held by a gate, says so too', async () => {
    service = makeService({ answer: { decision: 'abstain', reason: 'no idea' } });
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    ask(service);
    await flush();
    expect(journal()).toEqual([['navigator', 'abstained', 'Which runner?']]);
  });

  test('the crew writes through main: its proposals, the answers, what it did alone, what it waits for', () => {
    service.setAgentEnabled({ projectId: 'p1', agentId: 'ground-crew', enabled: true });
    service.setAgentEnabled({ projectId: 'p1', agentId: 'mechanic', enabled: true });
    const entry = { kind: 'landed', proposal: { decision: 'finish', topic: 'Checkout', sessions: ['ENG-12'] }, tabId: 'tab-12', subject: 'Checkout' };
    service.crewRecord({ projectId: 'p1', agentId: 'ground-crew', outcome: 'proposed', key: 'k1', entry });
    service.crewRecord({ projectId: 'p1', agentId: 'ground-crew', outcome: 'proposed', key: 'k2', entry: { ...entry, held: { reason: 'noTicket' } } });
    service.crewRecord({ projectId: 'p1', agentId: 'ground-crew', outcome: 'unchanged', key: 'k1', entry });
    service.crewWaiting({ projectId: 'p1', agentId: 'mechanic', entry: { kind: 'pr', proposal: { code: 'conflicts', pr: { number: 160, title: 'Crew', url: 'https://x/160' } }, subject: '#160 Crew' } });
    expect(journal()).toEqual([
      ['ground-crew', 'proposed', 'Checkout'],
      ['ground-crew', 'held', 'Checkout'],
      ['ground-crew', 'unchanged', 'Checkout'],
      ['mechanic', 'waiting', '#160 Crew'],
    ]);
    expect(service.journal.events[1].held).toEqual({ reason: 'noTicket' });
    expect(service.journal.events[2].by).toBe('confirm');
    expect(service.journal.events[0].by).toBeUndefined();
    expect(service.crewWaiting({ projectId: 'p1', agentId: 'navigator' }).success).toBe(false);
  });

  test('its own file: appended line by line, read back, out of autopilot.json', () => {
    service.setAgentEnabled({ projectId: 'p1', agentId: 'ground-crew', enabled: true });
    service.crewRecord({ projectId: 'p1', agentId: 'ground-crew', outcome: 'proposed', key: 'k1', entry: { kind: 'landed', subject: 'Checkout' } });
    service.saveNow();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).journal).toEqual([]);
    const lines = fs.readFileSync(path.join(dir, 'autopilot-journal.jsonl'), 'utf8').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({ decisionId: 'crew:k1', event: 'proposed', subject: 'Checkout' });
    const again = makeService();
    expect(again.journal.events.map((e) => e.decisionId)).toEqual(['crew:k1']);
    again.destroy();
  });

  test('the lines autopilot.json held come over once, grouped into decisions', () => {
    service.destroy();
    const t0 = Date.now() - 60000;
    fs.writeFileSync(file, JSON.stringify({ ...A.emptyStore(), journal: [
      { at: t0, projectId: 'p1', agentId: 'navigator', kind: 'question', event: 'proposed', subject: 'Which runner?', tabId: 'tab-7' },
      { at: t0 + 1, projectId: 'p1', agentId: 'navigator', kind: 'question', event: 'unchanged', by: 'confirm', subject: 'Which runner?', tabId: 'tab-7' },
      { at: t0 + 2, projectId: 'p1', agentId: 'x', event: 'nonsense' },
    ] }));
    service = makeService();
    expect(service.journal.events).toHaveLength(2);
    expect(service.journal.events[0].decisionId).toBe(service.journal.events[1].decisionId);
    expect(service.store.journal).toEqual([]);
    service.saveNow();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).journal).toEqual([]);
  });

  test('what the user answered instead is kept on the decision', async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    ask(service);
    await flush();
    service.onResolved('r1', { behavior: 'allow', updatedInput: { answers: { 'Which runner?': 'Vitest' } } }, 'answered');
    expect(service.journal.events.at(-1)).toMatchObject({ event: 'changed', by: 'user', answer: { answers: { 'Which runner?': 'Vitest' } } });
  });

  test('a proposal whose prompt went away unanswered ends the dossier as without follow-up', async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    ask(service);
    await flush();
    service.onResolved('r1', null, 'aborted');
    expect(journal().at(-1)).toEqual(['navigator', 'expired', 'Which runner?']);
  });

  test('the Mechanic waiting again on the same state is not written twice', () => {
    service.setAgentEnabled({ projectId: 'p1', agentId: 'mechanic', enabled: true });
    const entry = { kind: 'pr', proposal: { code: 'conflicts' }, subject: '#160 Crew' };
    service.crewWaiting({ projectId: 'p1', agentId: 'mechanic', key: 'pr:160:conflicts', entry });
    service.crewWaiting({ projectId: 'p1', agentId: 'mechanic', key: 'pr:160:conflicts', entry });
    service.crewRecord({ projectId: 'p1', agentId: 'mechanic', outcome: 'proposed', key: 'pr:160:conflicts', entry });
    expect(journal()).toEqual([['mechanic', 'waiting', '#160 Crew'], ['mechanic', 'proposed', '#160 Crew']]);
    expect(new Set(service.journal.events.map((e) => e.decisionId))).toEqual(new Set(['crew:pr:160:conflicts']));
  });

  test("a tool's permission prompt is the user's: written once answered, with what it asked", () => {
    service.onRequest({ requestId: 'p-1', sessionId: 'chat-1', toolName: 'Bash', input: { command: 'npm test\nsecond line' }, session: { ...session, tabId: 'tab-7' }, toolUseId: 'toolu_1' });
    expect(service.journal.events).toHaveLength(0);
    service.onResolved('p-1', { behavior: 'deny', message: 'Not now' }, 'answered');
    expect(service.journal.events.at(-1)).toMatchObject({
      agentId: 'user', kind: 'permission', event: 'answered', by: 'user', subject: 'Bash: npm test',
      tabId: 'tab-7', toolUseId: 'toolu_1', answer: { allowed: false, feedback: 'Not now' },
    });
    // A question is the transcript's to tell, not a permission.
    service.onRequest({ requestId: 'q-1', sessionId: 'chat-1', toolName: 'AskUserQuestion', input: question, session: { ...session, tabId: 'tab-7' } });
    service.onResolved('q-1', { behavior: 'allow' }, 'answered');
    expect(service.journal.events).toHaveLength(1);
  });

  test('the tool call a prompt answers is kept, to tie it to the transcript', async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    service.onRequest({ requestId: 'r1', sessionId: 'chat-1', toolName: 'AskUserQuestion', input: question, session: { ...session, tabId: 'tab-7' }, toolUseId: 'toolu_9' });
    await flush();
    expect(service.journal.events[0].toolUseId).toBe('toolu_9');
  });

  test('a correction sent from a dossier is an event on that decision', async () => {
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    ask(service);
    await flush();
    expect(service.journalRedirected({ decisionId: 'r1', note: 'Use Vitest', target: 'ENG-12', tabId: 'tab-7', reopened: true })).toEqual({ success: true });
    expect(service.journal.events.at(-1)).toMatchObject({ decisionId: 'r1', event: 'redirected', by: 'user', note: 'Use Vitest', target: 'ENG-12', effects: { tabs: [{ tabId: 'tab-7', opened: true }] } });
    expect(service.journalRedirected({ decisionId: 'nope', note: 'x' }).success).toBe(false);
    expect(service.journalRedirected({ decisionId: 'r1', note: '  ' }).success).toBe(false);
  });

  test('a report filed as a ticket keeps the ticket, its session and its worktree, and the session that raised it', async () => {
    service.setAgentEnabled({ projectId: 'p1', agentId: 'navigator', enabled: true });
    service.onReport({ projectId: 'p1', tabId: 'tab-pilot', report: { id: 'rep1', title: 'Found a bug', details: 'parseDate is off', from: { name: 'ENG-12', tabId: 'tab-12' } }, canTicket: true });
    await flush();
    service.reportSettled({ requestId: 'report:rep1', decision: 'pilot', effects: { tickets: [{ key: 'ENG-20', created: true }] } });
    const last = service.journal.events.at(-1);
    expect(last).toMatchObject({ kind: 'report', sourceTabId: 'tab-12', tabId: 'tab-pilot' });
    expect(service.journal.events[0].detail).toBe('Found a bug\n\nparseDate is off');
  });
});

describe('real agents: instructions and model read from a file', () => {
  const agentsDir = () => path.join(dir, 'claude-agents');
  const fresh = () => {
    const s = new AutopilotService();
    s.init({
      chatService: chat,
      mainWindow: { isDestroyed: () => false, webContents: { send: () => {} } },
      loadHistory: jest.fn().mockResolvedValue({ messages: [] }),
      file,
      agentsDir: agentsDir(),
    });
    return s;
  };

  test('no model, inherit or default: Sonnet by id, for the template, its copy and an agent of the user\'s', () => {
    service.destroy();
    service = fresh();
    // A concrete id the app lists, not the `sonnet` alias.
    expect(A.AGENT_DEFAULT_MODEL).toMatch(/^claude-sonnet-\d/);
    expect(A.AGENT_MODEL_OPTIONS.map((o) => o.value)).toContain(A.AGENT_DEFAULT_MODEL);

    const navigator = A.templateAgent('navigator');
    expect(service.resolveAgent(navigator).model).toBe(A.AGENT_DEFAULT_MODEL);
    const copy = path.join(dir, 'agents', 'autopilot', 'navigator.md');
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    for (const head of ['model: inherit\n', 'model: Default\n', 'model:\n', '']) {
      fs.writeFileSync(copy, `---\nname: Navigator\n${head}---\n\nAnswer as I would.\n`);
      expect(service.resolveAgent(navigator)).toEqual({ instructions: 'Answer as I would.', model: A.AGENT_DEFAULT_MODEL });
    }
    fs.writeFileSync(copy, '---\nname: Navigator\nmodel: claude-opus-5-5\n---\n\nAnswer as I would.\n');
    expect(service.resolveAgent(navigator).model).toBe('claude-opus-5-5');

    fs.mkdirSync(agentsDir(), { recursive: true });
    fs.writeFileSync(path.join(agentsDir(), 'inherits.md'), '---\nname: Inherits\nmodel: inherit\n---\nCheck it.');
    fs.writeFileSync(path.join(agentsDir(), 'bare.md'), 'Check it, no header.');
    expect(service.resolveAgent({ agentRef: 'inherits' }).model).toBe(A.AGENT_DEFAULT_MODEL);
    expect(service.resolveAgent({ agentRef: 'bare' }).model).toBe(A.AGENT_DEFAULT_MODEL);
    // An older inline agent carries no model.
    expect(service.resolveAgent({ id: 'old', name: 'Old', instructions: 'Be terse.' }).model).toBe(A.AGENT_DEFAULT_MODEL);
  });

  test("the Navigator runs on the user's copy when there is one: its instructions, its model", async () => {
    service.destroy();
    service = fresh();
    service.setAgentEnabled({ agentId: 'navigator', enabled: true });
    expect(service.resolveAgent(A.templateAgent('navigator'))).toEqual({ instructions: A.TEMPLATES.navigator.instructions, model: A.AGENT_DEFAULT_MODEL });
    fs.mkdirSync(path.join(dir, 'agents', 'autopilot'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'agents', 'autopilot', 'navigator.md'), '---\nname: Navigator\nmodel: claude-haiku-4-5\n---\n\nAlways pick the smallest change.\n');
    ask(service);
    await flush();
    const call = chat.runSinglePrompt.mock.calls[0][0];
    expect(call.model).toBe('claude-haiku-4-5');
    expect(call.prompt).toContain('Always pick the smallest change.');
    expect(call.prompt).not.toContain('You are the navigator of the developer');
  });

  test("a custom agent is one of the user's agents, by name: read each time, a model of inherit is Sonnet", () => {
    service.destroy();
    service = fresh();
    fs.mkdirSync(path.join(agentsDir(), 'reviewer'), { recursive: true });
    fs.writeFileSync(path.join(agentsDir(), 'strict.md'), '---\nname: Strict\nmodel: inherit\n---\nRefuse plans without tests.');
    fs.writeFileSync(path.join(agentsDir(), 'reviewer', 'AGENT.md'), '---\nname: Reviewer\nmodel: opus\n---\nReview it.');
    expect(service.addAgent({ projectId: 'p1', agent: { agentRef: 'strict', kinds: ['plan'] } }).success).toBe(true);
    const added = A.packFor(service.store, 'p1').find((a) => a.agentRef === 'strict');
    expect(added).toMatchObject({ name: 'strict', kinds: ['plan'] });
    expect(service.resolveAgent(added)).toEqual({ instructions: 'Refuse plans without tests.', model: A.AGENT_DEFAULT_MODEL });
    expect(service.resolveAgent({ agentRef: 'reviewer' })).toEqual({ instructions: 'Review it.', model: 'opus' });
    expect(() => service.resolveAgent({ agentRef: 'gone' })).toThrow(/not in/);
    expect(service.addAgent({ projectId: 'p1', agent: { agentRef: '../../etc/passwd', kinds: ['plan'] } }).success).toBe(false);
    // The same agent of the user's joins a pack once.
    expect(service.addAgent({ projectId: 'p1', agent: { agentRef: 'strict', kinds: ['question'] } }).success).toBe(false);
  });

  test('no second agent of an Autopilot role, under any name', () => {
    const before = A.packFor(service.store, 'p1').length;
    expect(service.addAgent({ projectId: 'p1', agent: { template: 'mechanic', name: 'Mechanic 2' } }).success).toBe(false);
    expect(service.addAgent({ projectId: 'p1', agent: { template: 'ground-crew' } }).success).toBe(false);
    expect(service.addAgent({ projectId: 'p1', agent: { template: 'pilot', name: 'x', instructions: 'y', kinds: ['plan'] } }).success).toBe(false);
    expect(A.packFor(service.store, 'p1')).toHaveLength(before);
  });
});

describe("a topic's report to its pilot", () => {
  const report = { id: 'rep-1', kind: 'report', title: 'Stable moved by hand', details: 'Seen while checking #482.', from: { name: 'ENG-312', ticket: 'ENG-312' } };
  const raise = (s, extra = {}) => s.onReport({ projectId: 'p1', tabId: 'tab-pilot', cwd: '/repo', report, canTicket: true, ...extra });
  const applied = () => sent.filter(([c]) => c === 'autopilot-apply-report').map(([, p]) => p);
  const withAnswer = (answer) => { service.destroy(); service = makeService({ answer }); service.setAgentEnabled({ agentId: 'navigator', enabled: true }); };

  test('nothing without a Navigator on; with one, it reads the pilot\'s conversation and proposes', async () => {
    expect(raise(service)).toEqual({ success: true, requestId: null });
    withAnswer({ decision: 'pilot', gate: 'none', reason: 'The pilot owns the release plan' });
    chat.sessions = new Map([['chat-9', { tabId: 'tab-pilot', cwd: '/repo', accountId: 'acc-2', sdkSessionId: 'cli-9' }]]);
    expect(raise(service)).toEqual({ success: true, requestId: 'report:rep-1' });
    await flush();
    const call = chat.runSinglePrompt.mock.calls[0][0];
    expect(call.prompt).toMatch(/Stable moved by hand/);
    expect(call.accountId).toBe('acc-2');
    const p = service.state().proposals.find((x) => x.requestId === 'report:rep-1');
    expect(p).toMatchObject({ kind: 'report', status: 'ready', proposal: { decision: 'pilot' }, tabId: 'tab-pilot', reportId: 'rep-1' });
  });

  test('ASK: Confirm has the renderer apply it, which reports back; that counts as taken as proposed', async () => {
    withAnswer({ decision: 'pilot', gate: 'none', reason: 'r' });
    raise(service);
    await flush();
    expect(service.confirm('report:rep-1')).toEqual({ success: true });
    expect(applied()).toEqual([expect.objectContaining({ requestId: 'report:rep-1', tabId: 'tab-pilot', reportId: 'rep-1', decision: 'pilot', by: 'confirm' })]);
    service.reportSettled({ requestId: 'report:rep-1', decision: 'pilot' });
    expect(service.store.stats['p1:navigator']).toMatchObject({ proposed: 1, acceptedUnchanged: 1 });
    expect(service.state().proposals).toEqual([]);
  });

  test('the user doing something else with it counts against the agent', async () => {
    withAnswer({ decision: 'ignore', gate: 'none', reason: 'r' });
    raise(service);
    await flush();
    service.reportSettled({ requestId: 'report:rep-1', decision: 'ticket' });
    expect(service.store.stats['p1:navigator']).toMatchObject({ proposed: 1, rejected: 1 });
  });

  test('AUTO: handed to the pilot or set aside alone; a ticket is only ever proposed', async () => {
    withAnswer({ decision: 'pilot', gate: 'none', reason: 'r' });
    service.setAgentMode({ agentId: 'navigator', mode: 'auto' });
    raise(service);
    await flush();
    expect(applied()).toEqual([expect.objectContaining({ decision: 'pilot', by: 'auto' })]);
    expect(service.store.log.at(-1)).toMatchObject({ kind: 'report', agentId: 'navigator' });

    withAnswer({ decision: 'ticket', gate: 'none', reason: 'r' });
    service.setAgentMode({ agentId: 'navigator', mode: 'auto' });
    raise(service, { report: { ...report, id: 'rep-2' } });
    await flush();
    expect(applied()).toEqual([]);
    expect(service.state().proposals.find((x) => x.requestId === 'report:rep-2')).toMatchObject({ status: 'ready', held: { reason: 'ticket' } });
  });

  test('a report dealt with while the agent thought gets no proposal', async () => {
    withAnswer({ decision: 'pilot', gate: 'none', reason: 'r' });
    raise(service);
    service.reportSettled({ requestId: 'report:rep-1', decision: 'ignore' });
    await flush();
    expect(service.state().proposals).toEqual([]);
    expect(applied()).toEqual([]);
  });
});
