/**
 * What a ticket session sends up to its topic's pilot (services/PilotReports.js),
 * and the cards the pilot shows for it (ui/components/chat/pilotReports.js).
 * TerminalManager, the toast, the tracker and the session launcher are faked;
 * the tabs' state is real.
 */

jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({
  pilotOf: jest.fn(),
  listTopics: jest.fn(() => [{ id: 'tp1', name: 'Checkout', color: 'blue', tabIds: [1, 2, 4] }]),
  sendToTab: jest.fn(() => ({ ok: true })),
  revealTab: jest.fn(),
}));
jest.mock('../../src/renderer/ui/components/Toast', () => ({ showToast: jest.fn() }));
jest.mock('../../src/renderer/services/TicketSessions', () => ({ launch: jest.fn(async () => ({ id: 300, dir: '/code/acme-eng-20', branch: 'eng-20' })) }));
jest.mock('../../src/renderer/services/TerminalSessionService', () => ({ saveTerminalSessions: jest.fn() }));

const Reports = require('../../src/renderer/services/PilotReports');
const { createPilotReports } = require('../../src/renderer/ui/components/chat/pilotReports');
const { parseRelayed } = require('../../src/renderer/ui/components/chat/relayedReports');
const TM = require('../../src/renderer/ui/components/TerminalManager');
const { showToast } = require('../../src/renderer/ui/components/Toast');
const TicketSessions = require('../../src/renderer/services/TicketSessions');
const { terminalsState, getTerminal, updateTerminal } = require('../../src/renderer/state/terminals.state');
const projects = require('../../src/renderer/state/projects.state');

const project = { id: 'p1', name: 'acme', path: '/code/acme' };
const topic = { id: 'tp1', name: 'Checkout', color: 'blue' };
let api;

beforeEach(() => {
  jest.clearAllMocks();
  projects.projectsState.set({ projects: [project], folders: [], rootOrder: [] });
  terminalsState.set({ terminals: new Map([
    [1, { project, mode: 'chat', name: 'Checkout plan', tabId: 't-pilot', topic, topicRole: 'pilot' }],
    [2, { project, mode: 'chat', name: 'ENG-12 Fix the export', tabId: 't-12', topic, ticketRef: 'linear:ENG-12', ticketConnectionId: 'c1' }],
    [3, { project, mode: 'chat', name: 'Loose', tabId: 't-loose' }],
    // Relaunched after an update, then filed in the topic by hand: no ticket the pilot gave it.
    [4, { project, mode: 'chat', name: 'ENG-6765', tabId: 't-relaunched', topic }],
  ]) });
  TM.pilotOf.mockImplementation((topicId) => (topicId === 'tp1' ? 1 : null));
  api = {
    chat: { onPilotChildQuery: jest.fn(), onPilotReport: jest.fn(), answerPilotChild: jest.fn() },
    issueTrackers: {
      // One Linear workspace connected, which can file tickets.
      connections: jest.fn(async () => ({ ok: true, connections: [{ id: 'c1', provider: 'linear', available: true }] })),
      providers: jest.fn(async () => ({ ok: true, providers: [{ id: 'linear', capabilities: { write: ['state', 'comment', 'create'] } }] })),
      // The workspace has several teams; ENG-12, the reporting session's
      // ticket, is in Ops, which is not the first of them.
      metadata: jest.fn(async () => ({ ok: true, metadata: { containers: [{ id: 'team-eng', name: 'Engineering' }, { id: 'team-ops', name: 'Ops' }] } })),
      getIssue: jest.fn(async (_c, key) => ({ ok: true, issue: { key, ref: `linear:${key}`, container: { id: 'team-ops', name: 'Ops' } } })),
      createIssue: jest.fn(async (_c, input) => ({ ok: true, issue: { key: 'ENG-20', ref: 'linear:ENG-20', title: input.title } })),
    },
  };
  window.electron_api = api;
  Reports._reset();
});

const REPORT = { kind: 'report', title: 'parseDate is off by one', details: 'src/date.js:40' };

describe('who is whose', () => {
  test('every session of a topic with a pilot reports to that pilot; only one it started from a ticket is a ticket session', () => {
    expect(Reports.answerFor('t-12')).toEqual({ ticket: 'ENG-12', pilot: 'Checkout plan', pilotTab: 't-pilot', ticketSession: true });
    expect(Reports.answerFor('t-relaunched')).toEqual({ ticket: '', pilot: 'Checkout plan', pilotTab: 't-pilot', ticketSession: false });
    expect(Reports.answerFor('t-pilot')).toBeNull();
    expect(Reports.answerFor('t-loose')).toBeNull();
    expect(Reports.answerFor('t-gone')).toBeNull();
    TM.pilotOf.mockReturnValue(null);
    expect(Reports.answerFor('t-12')).toBeNull();
  });

  test('a session of the topic says whether it owes its pilot a word, and whether something will wake it', () => {
    const { updateTerminal } = require('../../src/renderer/state/terminals.state');
    updateTerminal(2, { owesPilotSince: 1_800_000_000_000 });
    expect(Reports.answerFor('t-12')).toEqual({ ticket: 'ENG-12', pilot: 'Checkout plan', pilotTab: 't-pilot', ticketSession: true, owes: true });
    const wakers = [
      { pendingPermission: { requestId: 'r1' } },
      { backgroundTasks: 1 },
      { wait: { at: 1_800_000_100_000 } },
      { crons: [{ id: 'c1' }] },
      { onHold: { kind: 'hold' } },
    ];
    for (const waker of wakers) {
      updateTerminal(2, waker);
      expect(Reports.answerFor('t-12')).toEqual({ ticket: 'ENG-12', pilot: 'Checkout plan', pilotTab: 't-pilot', ticketSession: true, owes: true, woken: true });
      updateTerminal(2, { pendingPermission: null, backgroundTasks: 0, wait: null, crons: [], onHold: null });
    }
    expect(Reports.answerFor('t-12')).toEqual({ ticket: 'ENG-12', pilot: 'Checkout plan', pilotTab: 't-pilot', ticketSession: true, owes: true });
    // Only a member of the topic: one outside it naming the topic owes its pilot nothing.
    updateTerminal(3, { owesPilotSince: 1_800_000_000_000 });
    expect(Reports.answerFor('t-loose', { topic: 'checkout' })).toEqual({ ticket: '', pilot: 'Checkout plan', pilotTab: 't-pilot', ticketSession: false });
  });

  test('a session it opened or wrote to, still at work, will wake it: what it sends back when done', () => {
    // A session waiting on sessions of its own was sent back at every turn end.
    updateTerminal(2, { owesPilotSince: 1_800_000_000_000 });
    const OWES = { ticket: 'ENG-12', pilot: 'Checkout plan', pilotTab: 't-pilot', ticketSession: true, owes: true };
    terminalsState.get().terminals.set(5, { project, mode: 'chat', name: 'Helper', tabId: 't-help', openedBy: 't-12', status: 'working' });
    expect(Reports.answerFor('t-12')).toEqual({ ...OWES, woken: true });
    // At rest, it will send nothing more on its own.
    updateTerminal(5, { status: 'ready' });
    expect(Reports.answerFor('t-12')).toEqual(OWES);
    // A prompt open, or a background task, is still at work.
    updateTerminal(5, { backgroundTasks: 1 });
    expect(Reports.answerFor('t-12')).toMatchObject({ woken: true });
    updateTerminal(5, { backgroundTasks: 0, openedBy: null, briefedBy: 't-12', status: 'loading' });
    expect(Reports.answerFor('t-12')).toMatchObject({ woken: true });
    // One another session wrote to says nothing about this one.
    updateTerminal(5, { briefedBy: 't-relaunched' });
    expect(Reports.answerFor('t-12')).toEqual(OWES);
  });

  test('main\'s questions are answered, its reports filed', () => {
    Reports.init();
    api.chat.onPilotChildQuery.mock.calls[0][0]({ requestId: 'q1', tabId: 't-12' });
    expect(api.chat.answerPilotChild).toHaveBeenCalledWith({ requestId: 'q1', child: { ticket: 'ENG-12', pilot: 'Checkout plan', pilotTab: 't-pilot', ticketSession: true } });
    api.chat.onPilotReport.mock.calls[0][0]({ tabId: 't-12', report: REPORT });
    expect(getTerminal(1).pilotReports).toHaveLength(1);
  });

  test('a topic nobody made a pilot of (the default): main hears there is none, and nothing reaches any tab', () => {
    TM.pilotOf.mockReturnValue(null);
    updateTerminal(1, { topicRole: null });
    Reports.init();
    api.chat.onPilotChildQuery.mock.calls[0][0]({ requestId: 'q2', tabId: 't-12', topic: 'Checkout' });
    expect(api.chat.answerPilotChild).toHaveBeenCalledWith({ requestId: 'q2', child: null });
    // No message, so no turn anywhere; no card, no hold, no toast.
    expect(TM.sendToTab).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    for (const id of [1, 2, 3, 4]) {
      expect(getTerminal(id).pilotReports).toBeUndefined();
      expect(getTerminal(id).onHold).toBeUndefined();
    }
  });
});

describe('a report', () => {
  test('lands on the pilot, saved, with a toast that leads there', () => {
    const { targetId, entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    expect(targetId).toBe(1);
    expect(entry).toMatchObject({ kind: 'report', title: REPORT.title, details: REPORT.details, from: { tabId: 't-12', ticket: 'ENG-12', connectionId: 'c1', projectId: 'p1' } });
    expect(getTerminal(1).pilotReports).toEqual([entry]);
    expect(require('../../src/renderer/services/TerminalSessionService').saveTerminalSessions).toHaveBeenCalled();
    // The toast brings the pilot forward on its conversation, where the cards are.
    document.body.innerHTML = '<div class="terminal-wrapper" data-id="1"><button class="chat-tab" data-tab="conversation"></button></div>';
    const onConversation = jest.fn();
    document.querySelector('[data-tab="conversation"]').addEventListener('click', onConversation);
    showToast.mock.calls[0][0].onAction();
    expect(TM.revealTab).toHaveBeenCalledWith(1);
    expect(onConversation).toHaveBeenCalled();
    document.body.innerHTML = '';
  });

  test('from a session outside any topic, naming one: to that topic\'s pilot; a wrong name or a session in another topic gets nothing', () => {
    expect(Reports.answerFor('t-loose', { topic: 'checkout' })).toEqual({ ticket: '', pilot: 'Checkout plan', pilotTab: 't-pilot', ticketSession: false });
    expect(Reports.answerFor('t-loose', { topic: 'Billing' })).toBeNull();
    expect(Reports.answerFor('t-loose')).toBeNull();
    // A session in a topic reports to its own pilot, whatever name it gives.
    expect(Reports.answerFor('t-12', { topic: 'Billing' })).toMatchObject({ pilot: 'Checkout plan', ticketSession: true });
    // The pilot cannot report to itself.
    expect(Reports.answerFor('t-pilot', { topic: 'Checkout' })).toBeNull();
    const res = Reports.deliver({ tabId: 't-loose', report: { kind: 'done', title: 'Nightly export never ran', details: 'staging', topic: 'Checkout' } });
    expect(res).toMatchObject({ targetId: 1, sent: true });
    expect(TM.sendToTab.mock.calls[0][1]).toContain('<pilot-report kind="done" from="Loose"');
  });

  test('done: handed straight to the pilot as a message, no card, and the toast says the pilot takes over', () => {
    const res = Reports.deliver({ tabId: 't-relaunched', report: { kind: 'done', title: 'B45 is deployed: B15 can start', details: '#8841 merged, apply run green' } });
    expect(res).toMatchObject({ targetId: 1, sent: true });
    const [tabId, text, opts] = TM.sendToTab.mock.calls[0];
    expect(tabId).toBe('t-pilot');
    expect(opts).toEqual({ background: true });
    expect(text).toContain('<pilot-report kind="done" from="ENG-6765" tab="t-relaunched" title="B45 is deployed: B15 can start">');
    expect(text).toContain('#8841 merged, apply run green');
    expect(text).toContain('start what comes next');
    expect(getTerminal(1).pilotReports || []).toEqual([]);
    expect(showToast.mock.calls[0][0].title).toBe('ENG-6765 landed: Checkout plan takes the next step');
  });

  test('done: what the pilot acts on, short; links and proof apart, the account cut at 600 characters', () => {
    const account = `Unblocks B15. ${'Check run 42 green, review round 1 clean. '.repeat(40)}`;
    Reports.deliver({ tabId: 't-12', report: { kind: 'done', title: 'Export is live', details: account, prs: ['https://github.com/acme/web/pull/41'], proof: 'merge 1a2b3c4,\n deploy run 1234 green' } });
    const text = TM.sendToTab.mock.calls[0][1];
    expect(text).toContain('PR: https://github.com/acme/web/pull/41');
    expect(text).toContain('Proof: merge 1a2b3c4, deploy run 1234 green');
    expect(text).toContain('Unblocks B15.');
    expect(text).toContain('…');
    expect(text).toContain('Its full account (checks, review, logs) stays in its tab.');
    expect(text.length).toBeLessThan(1100);
    // Found work keeps what another session needs to pick it up.
    TM.sendToTab.mockClear();
    const { entry } = Reports.deliver({ tabId: 't-12', report: { ...REPORT, details: account } });
    expect(entry.details).toBe(account.trim());
  });

  test('a question: handed straight to the pilot, which asks the user and relays the answer; no card, never put to the Navigator', () => {
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn() };
    const res = Reports.deliver({ tabId: 't-12', report: { kind: 'question', title: 'Split the export change in three pull requests?', details: '30 files, over the limit of 20. Recommended: split.' } });
    expect(res).toMatchObject({ targetId: 1, sent: true });
    const [tabId, text, opts] = TM.sendToTab.mock.calls[0];
    expect(tabId).toBe('t-pilot');
    expect(opts).toEqual({ background: true });
    expect(text).toContain('<pilot-report kind="question" from="ENG-12 Fix the export" tab="t-12" title="Split the export change in three pull requests?">');
    expect(text).toContain('Recommended: split.');
    expect(text).toContain('send their answer to its tab with tab_send, in a line or two');
    expect(text).not.toContain('found-work');
    expect(getTerminal(1).pilotReports || []).toEqual([]);
    expect(getTerminal(2).doneReportAt).toBeUndefined();
    expect(api.autopilot.reportRaised).not.toHaveBeenCalled();
    expect(showToast.mock.calls[0][0].title).toBe('ENG-12 has a question for you: Checkout plan asks it');
    // The session waits for the answer: its tab says whose (terminal/sessionHold.js).
    expect(getTerminal(2).onHold).toEqual({ kind: 'question', reason: 'Split the export change in three pull requests?', by: 't-pilot', bySession: null, byName: 'Checkout plan', at: expect.any(Number) });
  });

  test('a report or a done report puts nothing on hold; a question with no pilot to take it neither', () => {
    Reports.deliver({ tabId: 't-12', report: REPORT });
    Reports.deliver({ tabId: 't-12', report: { kind: 'done', title: 'Landed', details: 'x' } });
    Reports.deliver({ tabId: 't-loose', report: { kind: 'question', title: 'Split?', details: 'x' } });
    expect(getTerminal(2).onHold).toBeUndefined();
    expect(getTerminal(3).onHold).toBeUndefined();
  });

  test('a question the pilot cannot take: a card that hands it to Claude, with no ticket, not put to the Navigator', async () => {
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn() };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const cards = createPilotReports({ hostEl: host, getTerminalId: () => 1 });
    TM.sendToTab.mockReturnValueOnce({ ok: false, error: 'busy' });
    const { entry } = Reports.deliver({ tabId: 't-12', report: { kind: 'question', title: 'Split?', details: 'x' } });
    await new Promise((r) => setTimeout(r, 0));
    expect(api.autopilot.reportRaised).not.toHaveBeenCalled();
    // On a card or not, the session waits for the pilot's answer.
    expect(getTerminal(2).onHold).toMatchObject({ kind: 'question', reason: 'Split?', by: 't-pilot' });
    const card = host.querySelector(`[data-id="${entry.id}"]`);
    expect(card.dataset.kind).toBe('question');
    expect(card.querySelector('.pilot-report-head').textContent).toContain('asks you a question');
    expect(card.querySelector('[data-act="session"]')).toBeNull();
    expect(card.querySelector('[data-act="send"]')).not.toBeNull();

    card.querySelector('[data-act="send"]').click();
    expect(TM.sendToTab.mock.calls[1][1]).toContain('kind="question"');
    expect(Reports.reportsOf(1)).toEqual([]);
    cards.destroy();
  });

  test('done, when the pilot cannot take the message: a card on the pilot instead', () => {
    TM.sendToTab.mockReturnValueOnce({ ok: false, error: 'busy' });
    const res = Reports.deliver({ tabId: 't-12', report: { kind: 'done', title: 'Landed', details: 'x' } });
    expect(res.sent).toBeUndefined();
    expect(getTerminal(1).pilotReports.map(r => r.kind)).toEqual(['done']);
  });

  test('done marks the session that made it, for the Ground crew; found work does not', () => {
    Reports.deliver({ tabId: 't-12', report: REPORT });
    expect(getTerminal(2).doneReportAt).toBeUndefined();
    const { entry } = Reports.deliver({ tabId: 't-12', report: { kind: 'done', title: 'Landed', details: 'x' } });
    expect(getTerminal(2).doneReportAt).toBe(entry.at);
    expect(require('../../src/renderer/services/TerminalSessionService').saveTerminalSessions).toHaveBeenCalled();
  });

  test('ready keeps the pull requests it waits on, for the Ground crew; done and a ready without links keep none', () => {
    const url = 'https://github.com/o/r/pull/50';
    const { entry } = Reports.deliver({ tabId: 't-12', report: { kind: 'ready', title: 'Review of #50', details: 'x', prs: [url] } });
    expect(getTerminal(2).readyPrs).toEqual([url]);
    expect(getTerminal(2).reportedAt).toBe(entry.at);
    Reports.deliver({ tabId: 't-12', report: { kind: 'done', title: 'Landed', details: 'x', prs: [url] } });
    expect(getTerminal(2).readyPrs).toBeNull();
    Reports.deliver({ tabId: 't-12', report: { kind: 'ready', title: 'Ready', details: 'x' } });
    expect(getTerminal(2).readyPrs).toBeNull();
  });

  test('done with no pilot to reach marks nothing: there is no topic to close it from', () => {
    TM.pilotOf.mockReturnValue(null);
    Reports.deliver({ tabId: 't-12', report: { kind: 'done', title: 'Landed', details: 'x' } });
    expect(getTerminal(2).doneReportAt).toBeUndefined();
  });

  test('whose pilot left meanwhile stays on the session that made it', () => {
    TM.pilotOf.mockReturnValue(null);
    expect(Reports.deliver({ tabId: 't-12', report: REPORT }).targetId).toBe(2);
    expect(getTerminal(2).pilotReports).toHaveLength(1);
  });

  test('handed to the pilot as a message, then gone from the list', () => {
    const { entry } = Reports.deliver({ tabId: 't-12', report: { kind: 'pr', title: 'Fix dates', details: 'Off by one', head: 'eng-12-dates' } });
    Reports.sendToPilot(1, entry.id);
    const [tabId, text] = TM.sendToTab.mock.calls[0];
    expect(tabId).toBe('t-pilot');
    expect(text).toContain('<pilot-report kind="second-pr" from="ENG-12 Fix the export" tab="t-12" title="Fix dates">');
    expect(text).toContain('`eng-12-dates`');
    // The pilot asks the user, it does not act on its own.
    expect(text).toContain('Ask the user what becomes of it before acting');
    expect(getTerminal(1).pilotReports).toEqual([]);
  });

  test('a ticket in the reporting session\'s tracker and its ticket\'s team, and a session on it in the topic', async () => {
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    const res = await Reports.openSession(1, entry.id);
    expect(api.issueTrackers.getIssue).toHaveBeenCalledWith('c1', 'ENG-12');
    expect(api.issueTrackers.createIssue).toHaveBeenCalledWith('c1', { title: REPORT.title, description: 'src/date.js:40\n\nFound by the session working on ENG-12.', containerId: 'team-ops' });
    // Nothing to choose from: the workspace's teams are never read.
    expect(api.issueTrackers.metadata).not.toHaveBeenCalled();
    expect(TicketSessions.launch).toHaveBeenCalledWith({ project, topic, connectionId: 'c1', ref: 'linear:ENG-20', issue: expect.objectContaining({ key: 'ENG-20' }), onStep: expect.any(Function) });
    expect(res).toMatchObject({ issue: { key: 'ENG-20' }, id: 300 });
    expect(getTerminal(1).pilotReports).toEqual([]);
  });

  test('a tracker that refuses keeps the report', async () => {
    api.issueTrackers.createIssue.mockResolvedValueOnce({ ok: false, error: 'A ticket needs a title' });
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    await expect(Reports.openSession(1, entry.id)).rejects.toThrow('A ticket needs a title');
    expect(TicketSessions.launch).not.toHaveBeenCalled();
    expect(getTerminal(1).pilotReports).toHaveLength(1);
  });

  test('when its ticket cannot be read, no ticket lands in a team picked by default', async () => {
    api.issueTrackers.getIssue.mockResolvedValue({ ok: false, error: 'Network error' });
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    await expect(Reports.openSession(1, entry.id)).rejects.toThrow('Ticket ENG-12 could not be read');
    expect(api.issueTrackers.createIssue).not.toHaveBeenCalled();
    expect(getTerminal(1).pilotReports).toHaveLength(1);
  });
});

describe('the wait between the click and the session', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

  test('the team is read as the card lands, so the click does not wait on it', async () => {
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    expect(api.issueTrackers.getIssue).toHaveBeenCalledTimes(1);
    expect(api.issueTrackers.getIssue).toHaveBeenCalledWith('c1', 'ENG-12');
    await Reports.openSession(1, entry.id);
    expect(api.issueTrackers.getIssue).toHaveBeenCalledTimes(1);
    expect(api.issueTrackers.createIssue.mock.calls[0][1].containerId).toBe('team-ops');
  });

  test('an early read that failed is asked again on the click, not taken for "no team"', async () => {
    api.issueTrackers.getIssue.mockResolvedValueOnce({ ok: false, error: 'Network error' });
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    await Reports.openSession(1, entry.id);
    expect(api.issueTrackers.getIssue).toHaveBeenCalledTimes(2);
    expect(api.issueTrackers.createIssue.mock.calls[0][1].containerId).toBe('team-ops');
  });

  test('the card says which step it is at, in place of the Navigator\'s Confirm, and a second click makes no second ticket', async () => {
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn(), onApplyReport: jest.fn() };
    const created = deferred();
    api.issueTrackers.createIssue.mockImplementationOnce(() => created.promise);
    let step;
    const launched = deferred();
    TicketSessions.launch.mockImplementationOnce(async ({ onStep }) => { step = onStep; return launched.promise; });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const cards = createPilotReports({ hostEl: host, getTerminalId: () => 1 });
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    await flush();

    host.querySelector('[data-act="session"]').click();
    await flush();
    const progress = () => host.querySelector('.pilot-report-progress')?.textContent;
    expect(progress()).toBe('Creating the ticket…');
    expect([...host.querySelectorAll('.pilot-report-btn')].every((b) => b.disabled)).toBe(true);

    // The Navigator's Confirm arriving meanwhile, or a second click: nothing more is made.
    expect(await Reports.applyDecision({ tabId: 't-pilot', reportId: entry.id, decision: 'ticket' })).toBe(false);
    expect(await Reports.openSession(1, entry.id)).toBeNull();

    created.resolve({ ok: true, issue: { key: 'ENG-20', ref: 'linear:ENG-20', title: REPORT.title } });
    await flush();
    step('worktree');
    await flush();
    expect(progress()).toBe('Creating the worktree…');
    step('session');
    await flush();
    expect(progress()).toBe('Starting the session…');

    launched.resolve({ id: 300, dir: '/code/acme-eng-20', branch: 'eng-20' });
    await flush();
    await flush();
    expect(api.issueTrackers.createIssue).toHaveBeenCalledTimes(1);
    expect(TicketSessions.launch).toHaveBeenCalledTimes(1);
    expect(host.hidden).toBe(true);
    expect(Reports.stepOf(entry.id)).toBeNull();
    cards.destroy();
    host.remove();
  });

  test('a run that fails gives the card back, ready to try again', async () => {
    api.issueTrackers.createIssue.mockResolvedValueOnce({ ok: false, error: 'A ticket needs a title' });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const cards = createPilotReports({ hostEl: host, getTerminalId: () => 1 });
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    await flush();
    host.querySelector('[data-act="session"]').click();
    await flush();
    await flush();
    expect(showToast).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'error' }));
    expect(Reports.stepOf(entry.id)).toBeNull();
    expect(host.querySelector('.pilot-report-progress')).toBeNull();
    expect(host.querySelector('[data-act="session"]').disabled).toBe(false);
    cards.destroy();
    host.remove();
  });

  test('a ticket created, then a session that fails to open: the ticket is kept on the card and named, and a retry opens its session without filing another', async () => {
    TicketSessions.launch.mockRejectedValueOnce(new Error('fatal: not a git repository'));
    const host = document.createElement('div');
    document.body.appendChild(host);
    const cards = createPilotReports({ hostEl: host, getTerminalId: () => 1 });
    Reports.deliver({ tabId: 't-12', report: REPORT });
    await flush();
    host.querySelector('[data-act="session"]').click();
    await flush();
    await flush();
    expect(api.issueTrackers.createIssue).toHaveBeenCalledTimes(1);
    // The toast says which ticket now exists in the tracker.
    expect(showToast).toHaveBeenLastCalledWith({ type: 'error', title: 'ENG-20 was created, but its session did not open', message: 'fatal: not a git repository' });
    // The card keeps it, saved with the tab, and its button says what it does now.
    expect(getTerminal(1).pilotReports[0].filed).toEqual({ connectionId: 'c1', ref: 'linear:ENG-20', key: 'ENG-20', title: REPORT.title });
    const button = host.querySelector('[data-act="session"]');
    expect(button.textContent).toBe('Open the session for ENG-20');
    expect(button.disabled).toBe(false);

    // Restarted meanwhile, and the tracker gone: still offered, since the ticket exists.
    Reports._reset();
    api.issueTrackers.connections.mockResolvedValue({ ok: true, connections: [] });
    expect(Reports.offersTicket(Reports.reportsOf(1)[0])).toBe(true);

    host.querySelector('[data-act="session"]').click();
    await flush();
    await flush();
    expect(api.issueTrackers.createIssue).toHaveBeenCalledTimes(1);
    expect(TicketSessions.launch).toHaveBeenCalledTimes(2);
    const retry = TicketSessions.launch.mock.calls[1][0];
    // The ticket is read again by its ref: the card keeps only what names it.
    expect(retry).toMatchObject({ project, topic, connectionId: 'c1', ref: 'linear:ENG-20' });
    expect(retry).not.toHaveProperty('issue');
    expect(Reports.reportsOf(1)).toEqual([]);
    expect(showToast).toHaveBeenLastCalledWith({ type: 'success', message: 'The session for ENG-20 is starting' });
    cards.destroy();
    host.remove();
  });

  test('a filed ticket handed to Claude instead: the pilot is told it exists, and not to file another', async () => {
    TicketSessions.launch.mockRejectedValueOnce(new Error('worktree path already exists'));
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    const err = await Reports.openSession(1, entry.id).catch((e) => e);
    expect(err.message).toBe('worktree path already exists');
    expect(err.filed).toMatchObject({ key: 'ENG-20' });
    Reports.sendToPilot(1, entry.id);
    const text = TM.sendToTab.mock.calls[0][1];
    expect(text).toContain('It is filed already, as ticket ENG-20, but its session did not open.');
    expect(text).toContain('Do not file another ticket for it.');
    expect(text).not.toContain('a ticket and a session of its own');
  });

  test('confirmed from the Navigator, it says which ticket it made; done alone, the toast it already showed is enough', async () => {
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn(), onApplyReport: jest.fn() };
    const a = Reports.deliver({ tabId: 't-12', report: REPORT }).entry;
    expect(await Reports.applyDecision({ tabId: 't-pilot', reportId: a.id, decision: 'ticket', by: 'confirm' })).toBe(true);
    expect(showToast).toHaveBeenLastCalledWith({ type: 'success', message: 'ENG-20 created, its session is starting' });

    showToast.mockClear();
    const b = Reports.deliver({ tabId: 't-12', report: REPORT }).entry;
    showToast.mockClear();
    expect(await Reports.applyDecision({ tabId: 't-pilot', reportId: b.id, decision: 'ticket', by: 'auto' })).toBe(true);
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast.mock.calls[0][0].type).toBe('info');
  });
});

describe('the cards above the pilot\'s composer', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));

  test('one per report, with no team to pick; each button does its part', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const cards = createPilotReports({ hostEl: host, getTerminalId: () => 1 });
    expect(host.hidden).toBe(true);

    const a = Reports.deliver({ tabId: 't-12', report: REPORT }).entry;
    const b = Reports.deliver({ tabId: 't-12', report: { kind: 'pr', title: 'Fix dates', details: 'Off by one' } }).entry;
    await flush();
    expect(host.hidden).toBe(false);
    expect(host.querySelectorAll('.pilot-report')).toHaveLength(2);
    expect(host.querySelector(`[data-id="${b.id}"]`).dataset.kind).toBe('pr');
    // Who sent it and how, in a few words; the full sentence on hover.
    expect(host.querySelector(`[data-id="${b.id}"] .pilot-report-head`).textContent).toContain('tried a second pull request, refused');
    expect(host.querySelector(`[data-id="${b.id}"] .pilot-report-head`).title).toMatch(/What should the pilot do with it/);
    // The workspace has several teams, and the card still asks for none.
    expect(host.querySelector('select')).toBeNull();

    host.querySelector(`[data-id="${a.id}"] [data-act="session"]`).click();
    await flush();
    await flush();
    expect(api.issueTrackers.createIssue.mock.calls[0][1].containerId).toBe('team-ops');
    expect(host.querySelectorAll('.pilot-report')).toHaveLength(1);

    // Folded, the card shows no details and one button; unfolding shows the
    // details and every button, and does nothing else.
    const cardB = () => host.querySelector(`[data-id="${b.id}"]`);
    expect(cardB().querySelector('.pilot-report-details')).toBeNull();
    expect(cardB().querySelectorAll('.pilot-report-btn')).toHaveLength(1);
    cardB().querySelector('.pilot-report-toggle').click();
    expect(cardB().dataset.open).toBe('true');
    expect(cardB().querySelector('.pilot-report-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(cardB().querySelector('.pilot-report-toggle').getAttribute('aria-label')).toBe('Show less');
    expect(cardB().querySelector('.pilot-report-details').textContent).toBe('Off by one');
    expect(host.querySelectorAll('.pilot-report')).toHaveLength(1);

    cardB().querySelector('[data-act="dismiss"]').click();
    await flush();
    expect(host.hidden).toBe(true);
    expect(TM.sendToTab).not.toHaveBeenCalled();
    cards.destroy();
  });

  test('folded, a card is one line with the Navigator\'s proposal; unfolded, the report comes first and the proposal sits under it, beside the user\'s buttons', async () => {
    const { autopilotState } = require('../../src/renderer/state/autopilot.state');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const cards = createPilotReports({ hostEl: host, getTerminalId: () => 1 });
    const r = Reports.deliver({ tabId: 't-12', report: REPORT }).entry;
    autopilotState.set({ proposals: { [`report:${r.id}`]: {
      requestId: `report:${r.id}`, agentId: 'navigator', template: 'navigator', kind: 'report', status: 'ready', proposal: { decision: 'pilot' },
    } } });
    await flush();

    const card = () => host.querySelector(`[data-id="${r.id}"]`);
    // Folded: who, what, the Navigator's Confirm, and nothing of the user's.
    expect(card().dataset.open).toBe('false');
    expect([...card().children].map((el) => el.className)).toEqual(['pilot-report-line']);
    const line = card().querySelector('.pilot-report-line');
    expect([...line.children].map((el) => el.className)).toEqual(['pilot-report-summary', 'pilot-report-quick', 'pilot-report-toggle']);
    expect(line.querySelector('.pilot-report-title').textContent).toBe(REPORT.title);
    expect(line.querySelector('.pilot-report-quick .autopilot-confirm')).not.toBeNull();
    expect(card().querySelector('[data-act="send"]')).toBeNull();

    // Unfolded: the line loses its shortcut, the report reads first, then
    // one row with the proposal on the left and the user's buttons on the right.
    card().querySelector('.pilot-report-summary').click();
    expect(card().dataset.open).toBe('true');
    expect([...card().children].map((el) => el.className)).toEqual(['pilot-report-line', 'pilot-report-body']);
    expect(card().querySelector('.pilot-report-quick')).toBeNull();
    const body = card().querySelector('.pilot-report-body');
    expect([...body.children].map((el) => el.className)).toEqual(['pilot-report-details', 'pilot-report-foot']);
    const foot = body.querySelector('.pilot-report-foot');
    expect([...foot.children].map((el) => el.className)).toEqual(['pilot-report-autopilot', 'pilot-report-actions']);
    expect(foot.querySelectorAll('.autopilot-confirm')).toHaveLength(1);
    expect(foot.querySelector('[data-act="send"]')).not.toBeNull();
    expect(foot.querySelector('[data-act="dismiss"]')).not.toBeNull();
    // While the Navigator proposes, its Confirm is the filled button, not ours.
    expect(foot.querySelector('.pilot-report-btn.primary')).toBeNull();

    // A redraw from elsewhere leaves it unfolded; the chevron folds it back.
    autopilotState.set({ proposals: {} });
    await flush();
    expect(card().dataset.open).toBe('true');
    expect(card().querySelector('.pilot-report-autopilot')).toBeNull();
    card().querySelector('.pilot-report-toggle').click();
    expect(card().dataset.open).toBe('false');
    // No proposal left: the line offers the first action that takes it further.
    expect(card().querySelector('.pilot-report-quick .pilot-report-btn.primary').dataset.act).toBe('session');

    cards.destroy();
  });
});

describe('where the ticket goes, whatever the session that reported', () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const cardsOn = () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const cards = createPilotReports({ hostEl: host, getTerminalId: () => 1 });
    return { host, done: () => { cards.destroy(); host.remove(); } };
  };
  const oneTeam = () => api.issueTrackers.metadata.mockResolvedValue({ ok: true, metadata: { containers: [{ id: 'team-eng', name: 'Engineering' }] } });

  afterEach(() => { require('../../src/renderer/ui/components/ContextMenu').hideContextMenu(); });

  test('a session opened by hand, in a tracker with one team: the ticket goes there, and the card offers it first', async () => {
    oneTeam();
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn(), onApplyReport: jest.fn() };
    const { host, done } = cardsOn();
    const { entry } = Reports.deliver({ tabId: 't-relaunched', report: REPORT });
    await flush();
    const button = host.querySelector('[data-act="session"]');
    expect(button.classList.contains('primary')).toBe(true);
    // No ticket of its own: the card does not say it went outside one.
    expect(host.querySelector('.pilot-report-head').textContent).toContain('outside its own work');
    expect(host.querySelector('.pilot-report-head').title).toBe('From ENG-6765, outside its own work. What should the pilot do with it?');
    // The Navigator may propose it: nothing is left to ask.
    expect(api.autopilot.reportRaised.mock.calls[0][0].canTicket).toBe(true);

    button.click();
    await flush();
    await flush();
    expect(api.issueTrackers.getIssue).not.toHaveBeenCalled();
    expect(api.issueTrackers.createIssue).toHaveBeenCalledWith('c1', { title: REPORT.title, description: 'src/date.js:40\n\nFound by the session "ENG-6765".', containerId: 'team-eng' });
    expect(TicketSessions.launch.mock.calls[0][0]).toMatchObject({ connectionId: 'c1', ref: 'linear:ENG-20', topic });
    expect(Reports.reportsOf(1).some((r) => r.id === entry.id)).toBe(false);
    done();
  });

  test('several teams and nothing to say which: the user picks one, never the first by default, and the Navigator cannot propose it', async () => {
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn(), onApplyReport: jest.fn() };
    const { host, done } = cardsOn();
    const { entry } = Reports.deliver({ tabId: 't-relaunched', report: REPORT });
    await flush();
    expect(api.autopilot.reportRaised.mock.calls[0][0].canTicket).toBe(false);
    // Confirmed anyway (a proposal from before): nothing is filed in a team picked for the user.
    expect(await Reports.applyDecision({ tabId: 't-pilot', reportId: entry.id, decision: 'ticket' })).toBe(false);
    expect(showToast).toHaveBeenLastCalledWith({ type: 'error', message: 'Could not do it: Choose where the ticket goes from the card\'s button' });

    host.querySelector('[data-act="session"]').click();
    await flush();
    await flush();
    expect(api.issueTrackers.createIssue).not.toHaveBeenCalled();
    const menu = document.querySelector('.context-menu');
    expect(menu.querySelector('.context-menu-header').textContent).toBe('New ticket in');
    expect([...menu.querySelectorAll('.context-menu-label')].map((el) => el.textContent)).toEqual(['Engineering', 'Ops']);
    menu.querySelectorAll('.context-menu-item')[1].click();
    await flush();
    await flush();
    expect(api.issueTrackers.createIssue.mock.calls[0]).toEqual(['c1', expect.objectContaining({ containerId: 'team-ops' })]);
    expect(Reports.reportsOf(1)).toEqual([]);
    done();
  });

  test('the team menu outlives the click that opened it', async () => {
    const { host, done } = cardsOn();
    Reports.deliver({ tabId: 't-relaunched', report: REPORT });
    await flush();
    // A real click runs the card's handler, then its microtasks, then goes on
    // bubbling to the document, where the menu's click-outside listener is.
    host.querySelector('[data-act="session"]').click();
    for (let i = 0; i < 30; i++) await null;
    document.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    // Past the 150 ms a closed menu takes to leave the page.
    await new Promise((r) => setTimeout(r, 250));
    const menu = document.querySelector('.context-menu[role="menu"]');
    expect(menu?.classList.contains('show')).toBe(true);
    expect([...menu.querySelectorAll('.context-menu-label')].map((el) => el.textContent)).toEqual(['Engineering', 'Ops']);
    done();
  });

  test('no tracker connected: no ticket offered anywhere, and the pilot is not told to offer one', async () => {
    api.issueTrackers.connections.mockResolvedValue({ ok: true, connections: [] });
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn(), onApplyReport: jest.fn() };
    const { host, done } = cardsOn();
    const { entry } = Reports.deliver({ tabId: 't-relaunched', report: REPORT });
    await flush();
    expect(host.querySelector('[data-act="session"]')).toBeNull();
    expect(host.querySelector('[data-act="send"]').classList.contains('primary')).toBe(true);
    expect(api.autopilot.reportRaised.mock.calls[0][0].canTicket).toBe(false);
    await expect(Reports.openSession(1, entry.id)).rejects.toThrow('No ticket tracker is connected');
    expect(api.issueTrackers.metadata).not.toHaveBeenCalled();

    Reports.sendToPilot(1, entry.id);
    const text = TM.sendToTab.mock.calls[0][1];
    expect(text).toContain('kind="found-work"');
    expect(text).not.toContain('a ticket and a session of its own');
    expect(text).toContain('The app has no ticket tracker to file it in');
    done();
  });

  test('no bridge to the trackers at all: the card still draws, without a ticket', async () => {
    delete api.issueTrackers;
    const { host, done } = cardsOn();
    Reports.deliver({ tabId: 't-relaunched', report: REPORT });
    await flush();
    expect(host.querySelector('.pilot-report')).not.toBeNull();
    expect(host.querySelector('[data-act="session"]')).toBeNull();
    done();
  });

  test('a ticket session whose tracker was disconnected: its card stops offering what can only fail', async () => {
    api.issueTrackers.connections.mockResolvedValue({ ok: true, connections: [] });
    const { host, done } = cardsOn();
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    await flush();
    await flush();
    expect(host.querySelector('[data-act="session"]')).toBeNull();
    await expect(Reports.openSession(1, entry.id)).rejects.toThrow('No ticket tracker is connected');
    expect(api.issueTrackers.createIssue).not.toHaveBeenCalled();
    done();
  });

  test('several trackers and a session without a ticket: none is guessed', async () => {
    api.issueTrackers.connections.mockResolvedValue({ ok: true, connections: [
      { id: 'c1', provider: 'linear', available: true },
      { id: 'c2', provider: 'linear', available: true },
    ] });
    const { host, done } = cardsOn();
    const { entry } = Reports.deliver({ tabId: 't-relaunched', report: REPORT });
    await flush();
    expect(host.querySelector('[data-act="session"]')).toBeNull();
    await expect(Reports.openSession(1, entry.id)).rejects.toThrow('Several ticket trackers are connected');
    // A ticket session among them still files in its own.
    const own = Reports.deliver({ tabId: 't-12', report: REPORT }).entry;
    await Reports.openSession(1, own.id);
    expect(api.issueTrackers.createIssue.mock.calls[0]).toEqual(['c1', expect.objectContaining({ containerId: 'team-ops' })]);
    done();
  });

  test('a tracker that cannot file tickets, or whose adapter this build lacks, is not one to file in', async () => {
    api.issueTrackers.providers.mockResolvedValue({ ok: true, providers: [{ id: 'linear', capabilities: { write: ['state'] } }] });
    const { entry } = Reports.deliver({ tabId: 't-relaunched', report: REPORT });
    await expect(Reports.openSession(1, entry.id)).rejects.toThrow('No ticket tracker is connected');
    api.issueTrackers.providers.mockResolvedValue({ ok: true, providers: [{ id: 'linear', capabilities: { write: ['create'] } }] });
    api.issueTrackers.connections.mockResolvedValue({ ok: true, connections: [{ id: 'c1', provider: 'linear', available: false }] });
    const other = Reports.deliver({ tabId: 't-relaunched', report: REPORT }).entry;
    await expect(Reports.openSession(1, other.id)).rejects.toThrow('No ticket tracker is connected');
  });

  test('a ticket session is raised to the Navigator as one it may file a ticket for', async () => {
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn(), onApplyReport: jest.fn() };
    Reports.deliver({ tabId: 't-12', report: REPORT });
    await flush();
    expect(api.autopilot.reportRaised.mock.calls[0][0].canTicket).toBe(true);
    expect(api.issueTrackers.metadata).not.toHaveBeenCalled();
  });
});

describe('a pilot holding reports waits on the user', () => {
  const { sessionMove, topicActivity } = require('../../src/renderer/services/dashboard/moves');

  test('on the board, in its chip, until each is dealt with; its own question comes first', () => {
    const at = Date.now() - 1000;
    const pilot = { mode: 'chat', status: 'ready', pilotReports: [{ id: 'r1', at }, { id: 'r2', at: at + 10 }] };
    expect(sessionMove(pilot)).toEqual({ column: 'you', reason: 'report', count: 2, since: at });
    expect(topicActivity(new Map([[1, pilot]]), [1]).waiting).toBe(1);
    // Working on something else does not settle a report.
    expect(sessionMove({ ...pilot, status: 'working' }).reason).toBe('report');
    expect(sessionMove({ ...pilot, pendingPermission: { tool: 'AskUserQuestion' } }).reason).toBe('question');
    expect(sessionMove({ ...pilot, pilotReports: [] }).column).toBe('resting');
  });
});

describe('the Navigator and the reports', () => {
  test('a new report is raised to it; whatever becomes of a report is said back, with what was done', async () => {
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn(), onApplyReport: jest.fn() };
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    await new Promise((r) => setTimeout(r, 0));
    expect(api.autopilot.reportRaised).toHaveBeenCalledWith(expect.objectContaining({ tabId: expect.any(String), report: expect.objectContaining({ id: entry.id, title: REPORT.title }) }));
    Reports.remove(1, entry.id);
    expect(api.autopilot.reportSettled).toHaveBeenCalledWith({ requestId: `report:${entry.id}`, decision: 'ignore' });
  });

  test('its decision is applied: handed to the pilot, or set aside', async () => {
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn(), onApplyReport: jest.fn() };
    const a = Reports.deliver({ tabId: 't-12', report: REPORT }).entry;
    const b = Reports.deliver({ tabId: 't-12', report: { ...REPORT, title: 'Other' } }).entry;
    const pilotTab = getTerminal(1).tabId;
    expect(await Reports.applyDecision({ tabId: pilotTab, reportId: a.id, decision: 'pilot' })).toBe(true);
    expect(TM.sendToTab).toHaveBeenCalled();
    expect(api.autopilot.reportSettled).toHaveBeenLastCalledWith({ requestId: `report:${a.id}`, decision: 'pilot' });
    expect(await Reports.applyDecision({ tabId: pilotTab, reportId: b.id, decision: 'ignore' })).toBe(true);
    expect(Reports.reportsOf(1)).toEqual([]);
  });

  test('a ticket it decides on goes in the reporting session\'s ticket\'s team, not the tracker\'s first', async () => {
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn(), onApplyReport: jest.fn() };
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    expect(await Reports.applyDecision({ tabId: getTerminal(1).tabId, reportId: entry.id, decision: 'ticket', by: 'auto' })).toBe(true);
    expect(api.issueTrackers.createIssue.mock.calls[0][1].containerId).toBe('team-ops');
    // With what it changed, for the journal: the ticket filed and the worktree opened for it.
    expect(api.autopilot.reportSettled).toHaveBeenLastCalledWith({
      requestId: `report:${entry.id}`,
      decision: 'ticket',
      effects: expect.objectContaining({
        tickets: [expect.objectContaining({ key: 'ENG-20', connectionId: 'c1', created: true })],
        worktrees: [expect.objectContaining({ dir: '/code/acme-eng-20', branch: 'eng-20', created: true })],
      }),
    });
  });
});

describe('a pilot waiting on the user gets nothing in its conversation until it has its answer', () => {
  const { updateTerminal } = require('../../src/renderer/state/terminals.state');
  const { sessionMove } = require('../../src/renderer/services/dashboard/moves');
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const ACTION = { requestId: 'perm-1', tool: 'mcp__claude-terminal__request_user_action', since: Date.now() };

  beforeEach(() => {
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn(), onApplyReport: jest.fn() };
  });

  test('a report handed over is held on its card, the decision said at once; it goes once the prompt is settled', () => {
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    updateTerminal(1, { pendingPermission: ACTION });

    expect(Reports.sendToPilot(1, entry.id)).toBe(true);
    expect(TM.sendToTab).not.toHaveBeenCalled();
    expect(getTerminal(1).pilotReports).toEqual([{ ...entry, held: true }]);
    expect(api.autopilot.reportSettled).toHaveBeenCalledWith({ requestId: `report:${entry.id}`, decision: 'pilot' });
    // Decided: it asks nothing more of the user, on the board or anywhere.
    expect(sessionMove({ ...getTerminal(1), pendingPermission: null }).column).toBe('resting');

    // Still waiting: still held.
    Reports.releaseHeld();
    expect(TM.sendToTab).not.toHaveBeenCalled();

    updateTerminal(1, { pendingPermission: null });
    Reports.releaseHeld();
    expect(TM.sendToTab).toHaveBeenCalledTimes(1);
    const [tabId, text, opts] = TM.sendToTab.mock.calls[0];
    expect(tabId).toBe('t-pilot');
    expect(text).toContain('kind="found-work"');
    expect(opts).toEqual({ background: true });
    expect(getTerminal(1).pilotReports).toEqual([]);
    // Said once, when it was decided, not again when it went.
    expect(api.autopilot.reportSettled).toHaveBeenCalledTimes(1);
  });

  test('the Navigator\'s decision waits the same way', async () => {
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    updateTerminal(1, { pendingPermission: { ...ACTION, tool: 'AskUserQuestion' } });
    expect(await Reports.applyDecision({ tabId: 't-pilot', reportId: entry.id, decision: 'pilot', by: 'auto' })).toBe(true);
    expect(TM.sendToTab).not.toHaveBeenCalled();
    expect(Reports.reportsOf(1)[0].held).toBe(true);
  });

  test('once wired, the prompt settling is what sends it', async () => {
    Reports.init();
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    updateTerminal(1, { pendingPermission: ACTION });
    Reports.sendToPilot(1, entry.id);
    await flush();
    expect(TM.sendToTab).not.toHaveBeenCalled();

    updateTerminal(1, { pendingPermission: null });
    await flush();
    expect(TM.sendToTab).toHaveBeenCalledTimes(1);
    expect(Reports.reportsOf(1)).toEqual([]);
  });

  test('done: held for the pilot rather than sent, never put to the Navigator, then sent', () => {
    updateTerminal(1, { pendingPermission: ACTION });
    const res = Reports.deliver({ tabId: 't-relaunched', report: { kind: 'done', title: 'Export is live', details: 'PR merged, release green' } });
    expect(res).toMatchObject({ targetId: 1, held: true });
    expect(res.sent).toBeUndefined();
    expect(TM.sendToTab).not.toHaveBeenCalled();
    expect(getTerminal(1).pilotReports).toEqual([{ ...res.entry, held: true }]);
    // The decision was never the Navigator's to take: the handoff is automatic.
    expect(api.autopilot.reportRaised).not.toHaveBeenCalled();
    expect(showToast.mock.calls[0][0].title).toBe('ENG-6765 landed: Checkout plan takes the next step');

    updateTerminal(1, { pendingPermission: null });
    Reports.releaseHeld();
    expect(TM.sendToTab.mock.calls[0][1]).toContain('kind="done"');
    expect(getTerminal(1).pilotReports).toEqual([]);
  });

  test('a question: held for the pilot like the handoff, then sent', () => {
    updateTerminal(1, { pendingPermission: ACTION });
    const res = Reports.deliver({ tabId: 't-12', report: { kind: 'question', title: 'Split the export change?', details: 'Recommended: split.' } });
    expect(res).toMatchObject({ targetId: 1, held: true });
    expect(TM.sendToTab).not.toHaveBeenCalled();
    expect(getTerminal(1).pilotReports).toEqual([{ ...res.entry, held: true }]);
    expect(api.autopilot.reportRaised).not.toHaveBeenCalled();
    expect(showToast.mock.calls[0][0].title).toBe('ENG-12 has a question for you: Checkout plan asks it');

    updateTerminal(1, { pendingPermission: null });
    Reports.releaseHeld();
    expect(TM.sendToTab.mock.calls[0][1]).toContain('kind="question"');
    expect(getTerminal(1).pilotReports).toEqual([]);
  });

  test('a held question outlives a flood of found work past the card limit; the oldest found work goes', () => {
    updateTerminal(1, { pendingPermission: ACTION });
    const question = Reports.deliver({ tabId: 't-12', report: { kind: 'question', title: 'Ship the export before the billing change?', details: 'Recommended: export first.' } }).entry;
    const found = [];
    for (let i = 0; i < 25; i++) found.push(Reports.deliver({ tabId: 't-12', report: { ...REPORT, title: `Finding ${i}` } }).entry);

    const ids = Reports.reportsOf(1).map((r) => r.id);
    expect(ids).toHaveLength(20);
    expect(ids[0]).toBe(question.id);
    expect(ids.slice(1)).toEqual(found.slice(-19).map((r) => r.id));

    updateTerminal(1, { pendingPermission: null });
    Reports.releaseHeld();
    expect(TM.sendToTab.mock.calls[0][1]).toContain('title="Ship the export before the billing change?"');
  });

  test('several go as one message, in the order they came; a send that fails keeps them all held', () => {
    const a = Reports.deliver({ tabId: 't-12', report: REPORT }).entry;
    const b = Reports.deliver({ tabId: 't-12', report: { ...REPORT, title: 'Second finding' } }).entry;
    updateTerminal(1, { pendingPermission: ACTION });
    Reports.sendToPilot(1, a.id);
    Reports.sendToPilot(1, b.id);
    updateTerminal(1, { pendingPermission: null });

    TM.sendToTab.mockReturnValueOnce({ ok: false, error: 'Chat view not ready yet' });
    Reports.releaseHeld();
    expect(TM.sendToTab).toHaveBeenCalledTimes(1);
    expect(Reports.reportsOf(1).map((r) => [r.id, r.held])).toEqual([[a.id, true], [b.id, true]]);

    // One send: one turn of the pilot for all of them.
    Reports.releaseHeld();
    expect(TM.sendToTab).toHaveBeenCalledTimes(2);
    const text = TM.sendToTab.mock.calls[1][1];
    // The chat folds the message to one line per report.
    expect(parseRelayed(text).map((r) => r.title)).toEqual([REPORT.title, 'Second finding']);
    expect(Reports.reportsOf(1)).toEqual([]);
  });

  test('its card says it waits and offers only to drop it, which sends nothing', async () => {
    const { autopilotState } = require('../../src/renderer/state/autopilot.state');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const cards = createPilotReports({ hostEl: host, getTerminalId: () => 1 });
    const { entry } = Reports.deliver({ tabId: 't-12', report: REPORT });
    autopilotState.set({ proposals: { [`report:${entry.id}`]: {
      requestId: `report:${entry.id}`, agentId: 'navigator', template: 'navigator', kind: 'report', status: 'ready', proposal: { decision: 'pilot' },
    } } });
    updateTerminal(1, { pendingPermission: ACTION });
    Reports.sendToPilot(1, entry.id);
    await flush();

    const card = host.querySelector(`[data-id="${entry.id}"]`);
    expect(card.dataset.held).toBe('true');
    expect(card.querySelector('.pilot-report-held').textContent).toBe('Not sent to Claude yet: it is waiting for your answer first');
    expect(card.querySelector('[data-act="send"]')).toBeNull();
    expect(card.querySelector('[data-act="session"]')).toBeNull();
    expect(card.querySelector('.pilot-report-autopilot')).toBeNull();

    card.querySelector('[data-act="dismiss"]').click();
    await flush();
    expect(host.hidden).toBe(true);
    updateTerminal(1, { pendingPermission: null });
    Reports.releaseHeld();
    expect(TM.sendToTab).not.toHaveBeenCalled();

    autopilotState.set({ proposals: {} });
    cards.destroy();
  });
});

describe('the stack over the pilot\'s composer stays short', () => {
  const { updateTerminal } = require('../../src/renderer/state/terminals.state');
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const QUESTION = { requestId: 'perm-7', tool: 'AskUserQuestion', since: Date.now() };

  beforeEach(() => {
    api.autopilot = { reportRaised: jest.fn(), reportSettled: jest.fn(), onApplyReport: jest.fn() };
  });

  const mount = (deps = {}) => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    return { host, cards: createPilotReports({ hostEl: host, getTerminalId: () => 1, ...deps }) };
  };

  test('held reports share one line that leads to the prompt they wait on; their cards unfold under it', async () => {
    const revealPrompt = jest.fn(() => true);
    const { host, cards } = mount({ revealPrompt });
    updateTerminal(1, { pendingPermission: QUESTION });
    Reports.deliver({ tabId: 't-relaunched', report: { kind: 'done', title: 'Step 1 live', details: 'x' } });
    Reports.deliver({ tabId: 't-relaunched', report: { kind: 'done', title: 'Step 2 live', details: 'y' } });
    Reports.deliver({ tabId: 't-12', report: { kind: 'question', title: 'Split it?', details: 'Recommended: split.' } });
    await flush();

    const group = () => host.querySelector('.pilot-report-group');
    expect(host.children).toHaveLength(1);
    expect(group().querySelector('.pilot-report-head').textContent).toBe('3 reports are waiting for your answer to Claude');
    expect(group().querySelector('.pilot-report-head').title).toBe('Not sent to Claude yet: it is waiting for your answer first');
    // Folded, none of the cards is drawn.
    expect(group().querySelector('[data-id]')).toBeNull();

    group().querySelector('[data-act="reveal-prompt"]').click();
    expect(revealPrompt).toHaveBeenCalledWith('perm-7');

    group().querySelector('.pilot-report-toggle').click();
    expect(group().dataset.open).toBe('true');
    expect(document.activeElement).toBe(group().querySelector(':scope > .pilot-report-line > .pilot-report-toggle'));
    const inner = group().querySelectorAll('.pilot-report-group-list > .pilot-report');
    expect([...inner].map((c) => c.querySelector('.pilot-report-title').textContent)).toEqual(['Step 1 live', 'Step 2 live', 'Split it?']);
    // The line already says they wait: each card offers only to drop it.
    expect(group().querySelector('.pilot-report-group-list .pilot-report-held')).toBeNull();
    expect([...inner].every((c) => c.querySelector('[data-act="dismiss"]') && !c.querySelector('[data-act="send"]'))).toBe(true);

    // One card dropped from inside the group.
    inner[0].querySelector('[data-act="dismiss"]').click();
    await flush();
    expect(group().querySelector('.pilot-report-head').textContent).toBe('2 reports are waiting for your answer to Claude');
    cards.destroy();
  });

  test('nothing to go to, no way there: no open prompt, or no view to bring it into', async () => {
    const revealPrompt = jest.fn();
    const { host, cards } = mount({ revealPrompt });
    updateTerminal(1, { pendingPermission: QUESTION });
    Reports.deliver({ tabId: 't-relaunched', report: { kind: 'done', title: 'A', details: 'x' } });
    Reports.deliver({ tabId: 't-relaunched', report: { kind: 'done', title: 'B', details: 'y' } });
    await flush();
    expect(host.querySelector('[data-act="reveal-prompt"]')).not.toBeNull();

    // A send that failed after a restart leaves them held with no prompt open.
    TM.sendToTab.mockReturnValue({ ok: false, error: 'Chat view not ready yet' });
    updateTerminal(1, { pendingPermission: null });
    await flush();
    expect(host.querySelector('.pilot-report-group')).not.toBeNull();
    expect(host.querySelector('[data-act="reveal-prompt"]')).toBeNull();
    cards.destroy();
    TM.sendToTab.mockReturnValue({ ok: true });

    const bare = mount();
    updateTerminal(1, { pendingPermission: QUESTION });
    await flush();
    expect(bare.host.querySelector('.pilot-report-group')).not.toBeNull();
    expect(bare.host.querySelector('[data-act="reveal-prompt"]')).toBeNull();
    bare.cards.destroy();
  });

  test('Ignore all drops every held report and sends none of them; the cards to act on stay', async () => {
    const { host, cards } = mount();
    const live = Reports.deliver({ tabId: 't-12', report: REPORT }).entry;
    updateTerminal(1, { pendingPermission: QUESTION });
    Reports.deliver({ tabId: 't-relaunched', report: { kind: 'done', title: 'A', details: 'x' } });
    Reports.deliver({ tabId: 't-relaunched', report: { kind: 'done', title: 'B', details: 'y' } });
    await flush();
    expect(host.querySelectorAll(':scope > .pilot-report')).toHaveLength(2);

    host.querySelector('[data-act="dismiss-held"]').click();
    await flush();
    expect(host.querySelector('.pilot-report-group')).toBeNull();
    expect(Reports.reportsOf(1).map((r) => r.id)).toEqual([live.id]);
    updateTerminal(1, { pendingPermission: null });
    Reports.releaseHeld();
    expect(TM.sendToTab).not.toHaveBeenCalled();
    cards.destroy();
  });

  test('a single held report keeps its own card', async () => {
    const { host, cards } = mount({ revealPrompt: jest.fn() });
    updateTerminal(1, { pendingPermission: QUESTION });
    Reports.deliver({ tabId: 't-relaunched', report: { kind: 'done', title: 'A', details: 'x' } });
    await flush();
    expect(host.querySelector('.pilot-report-group')).toBeNull();
    expect(host.querySelector('[data-held="true"] .pilot-report-held')).not.toBeNull();
    cards.destroy();
  });

  test('past a few cards to act on, the newest show and the older fold behind a line above them', async () => {
    const { host, cards } = mount();
    const titles = ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'];
    for (const title of titles) Reports.deliver({ tabId: 't-12', report: { ...REPORT, title } });
    await flush();

    const shown = () => [...host.querySelectorAll(':scope > .pilot-report .pilot-report-title')].map((el) => el.textContent);
    const others = () => host.querySelector(':scope > .pilot-report-others');
    expect(shown()).toEqual(['F4', 'F5', 'F6']);
    expect(host.firstElementChild).toBe(others());
    expect(others().textContent).toBe('+3 more');
    expect(others().getAttribute('aria-expanded')).toBe('false');

    others().click();
    expect(shown()).toEqual(titles);
    expect(others().textContent).toBe('Show less');
    expect(document.activeElement).toBe(others());

    others().click();
    expect(shown()).toEqual(['F4', 'F5', 'F6']);

    // Down to four, a line would hide a single card: all four show.
    for (const r of Reports.reportsOf(1).slice(0, 2)) Reports.remove(1, r.id);
    await flush();
    expect(others()).toBeNull();
    expect(shown()).toEqual(['F3', 'F4', 'F5', 'F6']);
    cards.destroy();
  });
});
